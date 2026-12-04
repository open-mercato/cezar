import { memo, useEffect, useMemo, useState, type ComponentProps, type ComponentType } from 'react'
import {
  Streamdown,
  defaultRemarkPlugins,
  defaultRehypePlugins,
  parseMarkdownIntoBlocks,
  type CodeHighlighterPlugin,
  type Components,
  type DiagramPlugin,
  type LinkSafetyConfig,
  type UrlTransform,
} from 'streamdown'

import { SYN_THEME, highlight, highlightSync, supportedLanguages } from '@/lib/highlighter'
import { LruCache } from '@/lib/lru-cache'
import { completeIncompleteLink } from '@/lib/remend-links'

import { LinkSafetyDialog } from './link-safety-dialog'

/**
 * Assistant markdown for the thread — Streamdown (spec tech pick: stable-block memoization,
 * unterminated-block repair while streaming) with code fences highlighted by the ONE Shiki
 * singleton in `lib/highlighter.ts`.
 *
 * The seam is Streamdown's `CodeHighlighterPlugin`: without a plugin its code blocks render
 * plaintext, so the singleton is the only Shiki in the app — Streamdown 2.x core carries no
 * highlighter of its own (`@streamdown/code` is deliberately NOT installed; it would ship a
 * second Shiki). The plugin protocol is sync-when-resident / callback-when-loading, which maps
 * exactly onto `highlightSync`/`highlight`.
 *
 * Both theme slots get the one CSS-variable theme: light/dark is the `--syn-*` variables
 * flipping with the `.light` class, not two token sets.
 */
const shikiPlugin: CodeHighlighterPlugin = {
  name: 'shiki',
  type: 'code-highlighter',
  getThemes: () => [SYN_THEME, SYN_THEME],
  // The truthful list — Streamdown falls back to its plaintext body for anything else, which
  // is the required behavior for the fence infos LLMs invent (```wat, ```output, …).
  getSupportedLanguages: () => supportedLanguages() as never[],
  supportsLanguage: (language) => supportedLanguages().includes(String(language).toLowerCase()),
  highlight: ({ code, language }, callback) => {
    const resident = highlightSync(code, String(language))
    if (resident) return resident
    void highlight(code, String(language)).then((result) => callback?.(result))
    return null
  },
}

// Keep Streamdown's controls and error fallback; load Pele only for visible diagrams.
// Memoize the dynamic import promise so concurrent renders (e.g. a streaming fence updating
// while the first render is still resolving) share one in-flight load instead of re-entering
// `import('pele/lazy')`. Clear on rejection so a transient chunk failure can retry.
let peleModule: Promise<typeof import('pele/lazy')> | null = null
function loadPele(): Promise<typeof import('pele/lazy')> {
  if (!peleModule) {
    peleModule = import('pele/lazy').catch((error: unknown) => {
      peleModule = null
      throw error
    })
  }
  return peleModule
}

const mermaidPlugin: DiagramPlugin = {
  name: 'mermaid',
  type: 'diagram',
  language: 'mermaid',
  getMermaid: () => ({
    initialize: () => {},
    render: async (id, source) => {
      const { renderAsync } = await loadPele()
      return renderAsync(source, { idPrefix: id, links: false, images: false })
    },
  }),
}

interface MdastNode {
  type: string
  value?: string
  children?: MdastNode[]
}

/**
 * Turn every newline inside a text node into a hard `break` — CommonMark's "a single newline is
 * just a space" rule, disabled.
 *
 * Needed only for text a HUMAN typed (#524). An LLM writes real markdown and means the CommonMark
 * reading; a person hitting Enter in a textarea means a line break, and collapsing those would
 * reflow their message into one paragraph. `remark-breaks` does exactly this, but it is not a
 * dependency here and `unist-util-visit` is only a transitive one — an mdast tree is plain
 * objects, so the walk is cheaper to inline than either import is to take on.
 *
 * Only `text` nodes are split, which is what keeps it safe: `code` and `inlineCode` carry their
 * content in `value` with no children, so fences and spans are never touched.
 */
function remarkHardBreaks() {
  const walk = (node: MdastNode): void => {
    if (!node.children) return
    const out: MdastNode[] = []
    for (const child of node.children) {
      if (child.type === 'text' && child.value?.includes('\n')) {
        const parts = child.value.split(/\r?\n/)
        parts.forEach((part, index) => {
          // A trailing newline would otherwise emit a dangling `break`, padding every message
          // that ends in Enter with a blank line.
          if (index > 0 && !(part === '' && index === parts.length - 1)) out.push({ type: 'break' })
          if (part) out.push({ type: 'text', value: part })
        })
      } else {
        walk(child)
        out.push(child)
      }
    }
    node.children = out
  }
  return walk
}

/**
 * Streamdown's `remarkPlugins` prop REPLACES its defaults rather than extending them, so passing
 * a bare `[remarkHardBreaks]` would silently drop remark-gfm (links, tables, strikethrough, task
 * lists) and its code-meta plugin — user text would lose the very autolinking this whole change
 * exists to make consistent between the two sides. Compose onto the defaults instead.
 */
const HARD_BREAKS = [...Object.values(defaultRemarkPlugins), remarkHardBreaks]

/**
 * A compact preview still uses the real Markdown parser, but it cannot expose links or block
 * structure: ReasoningItem places an invisible collapsible trigger over this text, so a nested
 * focusable anchor would create a second control under the button. Disallowed block elements are
 * unwrapped to their text while the inline vocabulary (emphasis, strong, strike and code) stays.
 */
const INLINE_ELEMENTS = ['p', 'strong', 'em', 'del', 'code', 'a'] as const
const INLINE_COMPONENTS = { p: 'span', a: 'span' } as const
const LOCAL_ONLY_DESTINATION_PREFIX = 'cezar-local-only:'

/**
 * Transcript links are untrusted agent output. A leading slash is not enough to identify a
 * cockpit-relative URL: `/tmp/report.md` is a local filesystem path which a remotely viewed
 * cockpit cannot serve. Keep the known operating-system roots blocked while allowing the
 * cockpit's own relative routes (`/p/…`, `/api/…`, `/settings/…`, etc.) through.
 */
export function isLocalFilesystemDestination(destination: string): boolean {
  const normalized = destination.trim()
  if (
    normalized.startsWith(LOCAL_ONLY_DESTINATION_PREFIX) ||
    /^file:/i.test(normalized) ||
    /^[A-Za-z]:[\\/]/.test(normalized) ||
    /^\\\\/.test(normalized)
  ) {
    return true
  }

  return /^\/(?:tmp|Users|home|var|etc|opt|root|mnt|Volumes|private|bin|boot|dev|lib|proc|run|sbin|sys|usr)(?:\/|$)/i.test(
    normalized,
  )
}

/** #1923: ignored files are missing from the Files tab, so never point there as if it always worked. */
const LOCAL_FILE_HINT =
  "File links are not clickable. Ask the agent to put the content in the message or in a tracked file; gitignored files are not in the Files tab."

interface LinkTreeNode {
  type: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: LinkTreeNode[]
}

/** Run after sanitization but before harden: bare paths otherwise become `[blocked]`
 * before TranscriptLink or urlTransform can inspect them. Paths are text, never URLs
 * relative to the cockpit page. Leave schemes, network URLs and cockpit routes to
 * the existing sanitizer and link policy. Document previews keep their own resolver.
 */
function rehypeLocalFileLinks() {
  const walk = (node: LinkTreeNode): void => {
    const href = node.properties?.href
    if (
      node.tagName === 'a' &&
      typeof href === 'string' &&
      href.length > 0 &&
      !/^(?:[a-z][a-z\d+.-]*:|[/#?])/i.test(href)
    ) {
      node.tagName = 'span'
      node.properties = {
        'data-local-only-link': '',
        title: `Local file: ${href}. ${LOCAL_FILE_HINT}`,
      }
    }
    node.children?.forEach(walk)
  }
  return walk
}

const TRANSCRIPT_REHYPE_PLUGINS = Object.entries(defaultRehypePlugins).flatMap(
  ([name, plugin]) => name === 'harden' ? [rehypeLocalFileLinks, plugin] : [plugin],
)

type TranscriptLinkProps = ComponentProps<'a'>

/** A markdown link with the transcript's local-only destination policy applied. */
export function TranscriptLink({ href, children, className, ...props }: TranscriptLinkProps) {
  const [isOpen, setIsOpen] = useState(false)

  if (!href || isLocalFilesystemDestination(href)) {
    return (
      <span
        {...props}
        data-local-only-link={isLocalFilesystemDestination(href ?? '') ? '' : undefined}
        title={
          isLocalFilesystemDestination(href ?? '')
            ? `This is a local filesystem path and cannot be opened here. ${LOCAL_FILE_HINT}`
            : undefined
        }
        className={className}
      >
        {children}
      </span>
    )
  }

  return (
    <>
      <a
        {...props}
        href={href}
        className={className}
        data-streamdown="link"
        onClick={(event) => {
          event.preventDefault()
          setIsOpen(true)
        }}
      >
        {children}
      </a>
      <LinkSafetyDialog
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        onConfirm={() => window.open(href, '_blank', 'noreferrer')}
        url={href}
      />
    </>
  )
}

const MARKDOWN_COMPONENTS = { a: TranscriptLink } as const

const transcriptUrlTransform = (url: string) =>
  isLocalFilesystemDestination(url) ? `${LOCAL_ONLY_DESTINATION_PREFIX}${url}` : url

/**
 * Streamdown's link confirm, rendered by US so it portals out of the thread's contained rows —
 * see link-safety-dialog.tsx for the whole story. Module-level, not built per render: Streamdown
 * memoizes on `linkSafety` by identity, so a fresh object here would re-render every message on
 * every parent render.
 */
const LINK_SAFETY: LinkSafetyConfig = {
  enabled: true,
  renderModal: (props) => <LinkSafetyDialog {...props} />,
}

/*
 * Every object prop below is module-level for the same reason: Streamdown rebuilds its context
 * from `controls`/`plugins`/`shikiTheme`, and a fresh context re-highlights EVERY code block of
 * a streaming reply on every delta, not just the growing one.
 */
const FULL_PLUGINS = { code: shikiPlugin, mermaid: mermaidPlugin }
const INLINE_PLUGINS = { code: shikiPlugin }
const SHIKI_THEMES: [typeof SYN_THEME, typeof SYN_THEME] = [SYN_THEME, SYN_THEME]
// Copy + language chip on every fence (the deliverable); download is file-manager noise
// in a chat, and table export dropdowns are R5-territory chrome.
const CONTROLS = {
  code: { copy: true, download: false },
  table: false,
  // Thread rows contain paint, which would clip Streamdown's inline fullscreen overlay.
  mermaid: { copy: true, download: false, fullscreen: false, panZoom: true },
} as const

type RemendOptions = NonNullable<ComponentProps<typeof Streamdown>['remend']>

/**
 * While a reply grows, remend's quadratic `links` step is swapped for the linear port. Unlike
 * remend's own it does not stop the later steps after closing a half-typed link, so a growing
 * reply may briefly differ in that corner — which is why the settled render goes back to
 * Streamdown's defaults (`useGrowing`).
 */
const GROWING_REMEND: RemendOptions = {
  links: false,
  images: false,
  handlers: [{ name: 'links-linear', handle: completeIncompleteLink, priority: 20 }],
}
// Streamdown's memo ignores `remend`; `translations` it compares by JSON, and `{}` renders the
// same text as `undefined`. Flipping it is what makes the settle render happen at all.
const GROWING_TRANSLATIONS = {}

// Settled text re-mounts (re-opening a chat or thread) re-split the same string with marked;
// serve the blocks from a bounded cache instead. Not used while growing: every delta is new.
const blockCache = new LruCache<string, string[]>(400, 1_000_000)
function cachedParseBlocks(markdown: string): string[] {
  const hit = blockCache.get(markdown)
  if (hit) return hit.slice()
  const blocks = parseMarkdownIntoBlocks(markdown)
  blockCache.set(markdown, blocks.slice(), markdown.length)
  return blocks
}

/** Quiet time after the last append before the reply is re-rendered exactly as settled. */
const SETTLE_MS = 400

/** True while `text` keeps arriving by appends; false on first render and after SETTLE_MS. */
function useGrowing(text: string): boolean {
  const [previous, setPrevious] = useState(text)
  const [growing, setGrowing] = useState(false)
  if (text !== previous) {
    setPrevious(text)
    setGrowing(text.startsWith(previous))
  }
  useEffect(() => {
    if (!growing) return
    const timer = setTimeout(() => setGrowing(false), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [growing, text])
  return growing
}

/**
 * Memoized per message (Streamdown additionally memoizes per block): during streaming only the
 * message whose `children` string actually grew re-renders — the research doc's one hard rule
 * for markdown in chat threads.
 *
 * `breaks` opts into hard line breaks — set it for user-authored text, leave it off for the
 * assistant's (see `remarkHardBreaks`).
 *
 * `variant="document"` switches chat-scale typography for reading-scale (`.markdown-document` in
 * index.css) — the diff's Markdown preview, where the text is a whole file, not a reply.
 *
 * `urlTransform` rewrites every link/image URL — the diff's Markdown preview resolves a file's
 * relative links against its own directory. Pass a stable function: the memo compares by identity.
 */
export const Markdown = memo(function Markdown({
  children,
  breaks = false,
  inline = false,
  variant = 'chat',
  urlTransform,
  components,
  imageComponent,
}: {
  children: string
  breaks?: boolean
  inline?: boolean
  variant?: 'chat' | 'document'
  urlTransform?: UrlTransform
  /** Replaces the transcript's element overrides. Pass a stable object, like `urlTransform`. */
  components?: { a: ComponentType<ComponentProps<'a'>> }
  imageComponent?: ComponentType<ComponentProps<'img'>>
}) {
  const elementComponents = useMemo(
    () =>
      (inline
        ? INLINE_COMPONENTS
        : imageComponent
          ? { ...(components ?? MARKDOWN_COMPONENTS), img: imageComponent }
          : (components ?? MARKDOWN_COMPONENTS)) as Components,
    [inline, imageComponent, components],
  )
  const growing = useGrowing(children)
  return (
    <Streamdown
      className={
        inline
          ? 'thread-markdown thread-markdown-inline'
          : variant === 'document'
            ? 'thread-markdown markdown-document'
            : 'thread-markdown'
      }
      plugins={inline ? INLINE_PLUGINS : FULL_PLUGINS}
      shikiTheme={SHIKI_THEMES}
      remarkPlugins={breaks ? HARD_BREAKS : undefined}
      rehypePlugins={urlTransform ? undefined : TRANSCRIPT_REHYPE_PLUGINS}
      allowedElements={inline ? INLINE_ELEMENTS : undefined}
      unwrapDisallowed={inline || undefined}
      components={elementComponents}
      urlTransform={transcriptUrlTransform}
      linkSafety={LINK_SAFETY}
      // Spread, not `urlTransform={undefined}`: an explicit undefined could displace
      // Streamdown's own sanitizing default for every other caller.
      {...(urlTransform ? { urlTransform } : {})}
      controls={CONTROLS}
      lineNumbers={false}
      {...(growing
        ? { remend: GROWING_REMEND, translations: GROWING_TRANSLATIONS }
        : { parseMarkdownIntoBlocksFn: cachedParseBlocks })}
    >
      {children}
    </Streamdown>
  )
})
