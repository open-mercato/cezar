import { CheckIcon, CopyIcon, WrapTextIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { writeClipboard } from '@/lib/clipboard'
import type { SynToken } from '@/lib/highlighter'
import { cn } from '@/lib/utils'

import { useCodeTokens } from './code-editor'

/** Shared by CodeView and SyntaxDiff: the reading font, the height cap and the wrap preference. */
export const CODE_TEXT = 'font-mono text-[12.5px] leading-[1.7] [font-variant-ligatures:none] [tab-size:2]'
export const CODE_SURFACE = 'max-h-[30rem] overflow-auto rounded-md border border-border bg-muted'
/** The gutter number is CSS generated content, so a selection or copy never picks it up. */
export const GUTTER = 'shrink-0 select-none px-2 text-right tabular-nums text-muted-foreground/70 before:content-[attr(data-line)]'

const WRAP_KEY = 'cez-code-wrap'

function readWrap(): boolean {
  try {
    return globalThis.localStorage?.getItem(WRAP_KEY) !== '0'
  } catch {
    return true
  }
}

/** Soft wrap on by default; the choice is remembered across blocks and reloads. */
export function useCodeWrap(): [boolean, (next: boolean) => void] {
  const [wrap, setWrap] = useState(readWrap)
  const set = (next: boolean) => {
    setWrap(next)
    try {
      globalThis.localStorage?.setItem(WRAP_KEY, next ? '1' : '0')
    } catch {
      // Storage blocked: the choice lasts for this block only.
    }
  }
  return [wrap, set]
}

const LANG_LABELS: Record<string, string> = {
  typescript: 'TypeScript',
  tsx: 'TSX',
  javascript: 'JavaScript',
  jsx: 'JSX',
  shellscript: 'Shell',
  python: 'Python',
  json: 'JSON',
  jsonc: 'JSONC',
  yaml: 'YAML',
  toml: 'TOML',
  markdown: 'Markdown',
  css: 'CSS',
  html: 'HTML',
  sql: 'SQL',
  go: 'Go',
  rust: 'Rust',
  diff: 'Diff',
}

export function langLabel(lang: string | null | undefined): string {
  if (!lang) return 'Plain text'
  return LANG_LABELS[lang] ?? lang
}

const TOOL_BUTTON =
  'inline-flex h-6 items-center gap-1 rounded px-1.5 text-meta text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:text-foreground'

/** Top-right toolbar: shown on hover or focus, always on touch screens. */
export function CodeToolbar({ lang, wrap, onWrap, copyText }: { lang: string | null | undefined; wrap: boolean; onWrap: (next: boolean) => void; copyText?: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = () => {
    if (copyText === undefined) return
    writeClipboard(copyText).then(
      () => {
        setCopied(true)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(false), 1500)
      },
      () => {},
    )
  }
  return (
    <div
      data-slot="code-toolbar"
      className="absolute right-2 top-1.5 z-10 flex items-center gap-0.5 rounded-md border border-border bg-card/95 px-1 py-0.5 opacity-0 shadow-sm transition-opacity group-hover/code:opacity-100 group-focus-within/code:opacity-100 no-hover:opacity-100"
    >
      <span data-slot="code-lang" className="px-1.5 text-meta text-muted-foreground">{langLabel(lang)}</span>
      <button type="button" className={TOOL_BUTTON} aria-pressed={wrap} aria-label="Wrap lines" title={wrap ? 'Wrapping lines' : 'Scrolling sideways'} onClick={() => onWrap(!wrap)}>
        <WrapTextIcon className="size-3.5" aria-hidden="true" />
      </button>
      {copyText !== undefined ? (
        <button type="button" className={TOOL_BUTTON} onClick={copy} aria-label={copied ? 'Copied' : 'Copy'}>
          {copied ? <CheckIcon className="size-3.5" aria-hidden="true" /> : <CopyIcon className="size-3.5" aria-hidden="true" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      ) : null}
    </div>
  )
}

export function TokenLine({ tokens }: { tokens: SynToken[] }): ReactNode {
  return tokens.map((token, i) => (
    <span key={i} style={token.color !== undefined ? { color: token.color } : undefined}>
      {token.content}
    </span>
  ))
}

/** The row's text column: wraps, or keeps one line and lets the surface scroll sideways. */
export function lineClass(wrap: boolean): string {
  return cn('min-h-[1.7em] min-w-0 flex-1 pr-3', wrap ? 'whitespace-pre-wrap break-words [overflow-wrap:anywhere]' : 'whitespace-pre')
}

export interface CodeViewProps {
  text: string
  /** Highlighter language (see `langForScript`); null or unknown renders plain text. */
  lang: string | null | undefined
  slot?: string
  className?: string
}

/** A read-only code block: line numbers, soft wrap toggle, copy, language label (spec: Scripts page). */
export function CodeView({ text, lang, slot = 'code-view', className }: CodeViewProps) {
  const tokens = useCodeTokens(text, lang ?? '')
  const [wrap, setWrap] = useCodeWrap()
  const width = String(tokens.length).length
  return (
    <div data-slot={slot} data-wrap={wrap ? 'on' : 'off'} className={cn('group/code relative', className)}>
      <CodeToolbar lang={lang} wrap={wrap} onWrap={setWrap} copyText={text} />
      <div className={cn(CODE_SURFACE, CODE_TEXT)} tabIndex={0} role="region" aria-label={`${langLabel(lang)} code`}>
        <div className={cn('py-2', !wrap && 'w-max min-w-full')}>
          {tokens.map((line, i) => (
            <div key={i} className="flex">
              <span aria-hidden="true" data-line={i + 1} className={cn(GUTTER, 'bg-muted', !wrap && 'sticky left-0')} style={{ minWidth: `${width + 2}ch` }} />
              <span className={lineClass(wrap)}><TokenLine tokens={line} /></span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
