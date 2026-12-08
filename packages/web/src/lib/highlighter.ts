import type { HighlighterCore } from 'shiki/core'

import { LruCache } from './lru-cache'

/**
 * The ONE Shiki highlighter for the whole cockpit (spec, "Task thread" tech picks;
 * `.ai/analysis/cockpit-ui-redesign/diff-highlight-tech.md` §1). The thread's markdown code
 * blocks consume it now; R5's diff views share it — a second `createHighlighterCore` call
 * anywhere is a bug (it would instantiate the engine and re-fetch grammars twice).
 *
 * Bundle rules this module exists to enforce:
 *  - fine-grained core only (`shiki/core`), never the full `shiki` bundle — the full bundle
 *    lands every grammar in `dist/`;
 *  - the JavaScript regex engine, never the Oniguruma WASM blob (~600 KB it doesn't need);
 *  - core, engine and every grammar load through dynamic `import()`, so all of Shiki lives in
 *    lazy chunks off the main bundle — a thread with no code block downloads none of it;
 *  - grammars load on demand per fence language, from the explicit allowlist below (a fully
 *    dynamic `import(\`@shikijs/langs/${lang}\`)` would chunk-split all ~200 grammars);
 *  - every unknown language falls back to plaintext — LLMs invent fence infos (```console,
 *    ```jsonc-with-comments), and an unknown tag must cost highlighting, not a crash.
 *
 * Theming: ONE theme whose token colors are the `--syn-*` CSS variables from
 * `styles/index.css`. The variables flip with the `.light` class (Option B dual theme — not
 * `light-dark()`, which follows `color-scheme` rather than our class), so code highlighted once
 * re-themes instantly with zero JS — the opencode pattern the research singled out.
 */

/** A highlighted line: what both the markdown code blocks and R5's diffs render. */
export interface SynToken {
  content: string
  /** A `var(--syn-*)` reference, or undefined for plaintext runs. */
  color?: string
}

export interface SynHighlight {
  tokens: SynToken[][]
  fg: string
  bg: string
}

/**
 * The TextMate theme over the `--syn-*` tokens. Scope→variable mapping follows the mockup's
 * hand-highlighted snippet (docs/mockups/thread.html): keywords/storage violet, strings green,
 * functions/types blue, comments gray, numbers red, punctuation/operators dim, plain text
 * near-foreground. `type: 'dark'` is nominal — the variables carry both palettes.
 */
export const SYN_THEME = {
  name: 'cezar-syn',
  type: 'dark' as const,
  fg: 'var(--syn-var)',
  bg: 'transparent',
  settings: [
    {
      scope: [
        'keyword',
        'storage',
        'constant.language',
        'variable.language',
        'entity.other.attribute-name',
        'support.type.property-name',
      ],
      settings: { foreground: 'var(--syn-key)' },
    },
    { scope: ['string', 'punctuation.definition.string'], settings: { foreground: 'var(--syn-str)' } },
    {
      scope: [
        'entity.name.function',
        'support.function',
        'entity.name.tag',
        'entity.name.type',
        'entity.name.class',
        'support.class',
        'support.type',
      ],
      settings: { foreground: 'var(--syn-fn)' },
    },
    { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: 'var(--syn-com)' } },
    {
      scope: ['constant.numeric', 'constant.character', 'constant.other', 'support.constant', 'keyword.other.unit'],
      settings: { foreground: 'var(--syn-num)' },
    },
    {
      scope: ['punctuation', 'keyword.operator', 'meta.brace', 'punctuation.separator', 'punctuation.terminator'],
      settings: { foreground: 'var(--syn-punc)' },
    },
    { scope: ['variable', 'entity.name.variable'], settings: { foreground: 'var(--syn-var)' } },
  ],
}

/** The grammar allowlist: what agent transcripts actually fence, one lazy chunk each. */
const LANG_LOADERS: Record<string, () => Promise<unknown>> = {
  typescript: () => import('@shikijs/langs/typescript'),
  tsx: () => import('@shikijs/langs/tsx'),
  javascript: () => import('@shikijs/langs/javascript'),
  jsx: () => import('@shikijs/langs/jsx'),
  json: () => import('@shikijs/langs/json'),
  jsonc: () => import('@shikijs/langs/jsonc'),
  shellscript: () => import('@shikijs/langs/shellscript'),
  python: () => import('@shikijs/langs/python'),
  markdown: () => import('@shikijs/langs/markdown'),
  css: () => import('@shikijs/langs/css'),
  html: () => import('@shikijs/langs/html'),
  diff: () => import('@shikijs/langs/diff'),
  yaml: () => import('@shikijs/langs/yaml'),
  toml: () => import('@shikijs/langs/toml'),
  go: () => import('@shikijs/langs/go'),
  rust: () => import('@shikijs/langs/rust'),
  sql: () => import('@shikijs/langs/sql'),
}

/** Fence spellings for the grammars above (what `@shikijs/langs` registers as aliases, spelled
 *  out so support can be answered without loading anything). */
const ALIASES: Record<string, string> = {
  ts: 'typescript',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  bash: 'shellscript',
  sh: 'shellscript',
  shell: 'shellscript',
  zsh: 'shellscript',
  console: 'shellscript',
  py: 'python',
  md: 'markdown',
  yml: 'yaml',
  golang: 'go',
  rs: 'rust',
  vue: 'html',
  xml: 'html',
}

/** Languages that mean "no grammar" — rendered as plaintext without touching Shiki at all. */
const PLAIN = new Set(['', 'plaintext', 'text', 'txt', 'plain'])

/** The canonical grammar id for a fence language, or null when we don't carry one. */
export function canonicalLang(lang: string): string | null {
  const key = lang.trim().toLowerCase()
  if (key in LANG_LOADERS) return key
  return ALIASES[key] ?? null
}

export function isPlainLang(lang: string): boolean {
  return PLAIN.has(lang.trim().toLowerCase())
}

/** Every fence spelling the singleton will highlight (canonical ids + aliases + plaintext). */
export function supportedLanguages(): string[] {
  return [...Object.keys(LANG_LOADERS), ...Object.keys(ALIASES), ...PLAIN].filter((l) => l !== '')
}

/** Extension → the highlighter's fence language, or null for "don't highlight". Shared by the
 *  diff facade's per-file tokens and the Files tab's preview (R5). */
export function langForPath(path: string): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return null
  const ext = name.slice(dot + 1).toLowerCase()
  const extra: Record<string, string> = { mts: 'typescript', cts: 'typescript', htm: 'html' }
  return canonicalLang(extra[ext] ?? ext)
}

// ---- singleton state --------------------------------------------------------------------------

let core: HighlighterCore | null = null
let corePromise: Promise<HighlighterCore> | null = null
const loadedLangs = new Set<string>()
const langPromises = new Map<string, Promise<void>>()

// Re-mounting settled content (re-opening a chat or thread) re-asks for the same blocks; serve
// them without Shiki. Bounded by entries and by code chars (tokens cost ~20 bytes per char).
const resultCache = new LruCache<string, SynHighlight>(300, 400_000)
/** The last stored key: a streaming fence grows by appends, so its previous prefix is evicted. */
let lastStored: string | null = null
const DEFAULT_TOKENIZE_LIMIT = 500

function storeResult(key: string, code: string, result: SynHighlight): void {
  if (lastStored !== null && key.startsWith(lastStored)) resultCache.delete(lastStored)
  resultCache.set(key, result, code.length)
  lastStored = key
}

/** Boot the core exactly once: `shiki/core` + the JS regex engine, both as lazy chunks. */
function ensureCore(): Promise<HighlighterCore> {
  corePromise ??= Promise.all([import('shiki/core'), import('shiki/engine/javascript')]).then(
    async ([{ createHighlighterCore }, { createJavaScriptRegexEngine }]) => {
      core = await createHighlighterCore({
        themes: [SYN_THEME],
        langs: [],
        // `forgiving`: a grammar rule the JS engine cannot compile degrades that rule to
        // plaintext instead of throwing — the documented safety valve for the no-WASM setup.
        engine: createJavaScriptRegexEngine({ forgiving: true }),
      })
      return core
    },
  )
  return corePromise
}

/** Load one grammar (idempotent). Resolves even on failure — failure means plaintext, not error. */
export function ensureLang(lang: string): Promise<void> {
  const canonical = canonicalLang(lang)
  if (canonical === null || loadedLangs.has(canonical)) return Promise.resolve()
  let pending = langPromises.get(canonical)
  if (!pending) {
    pending = ensureCore()
      .then(async (highlighter) => {
        await highlighter.loadLanguage((await LANG_LOADERS[canonical]!()) as never)
        warmGrammar(highlighter, canonical)
        loadedLangs.add(canonical)
      })
      .catch(() => {
        // A failed grammar fetch must not wedge the promise cache in a rejected state forever —
        // drop it so a later render can retry, and let the caller fall back to plaintext now.
        langPromises.delete(canonical)
      })
    langPromises.set(canonical, pending)
  }
  return pending
}

/** A few lines touching the rules most code hits first: strings, comments, tags, numbers. */
const WARMUP_SAMPLE = 'const a = "b" // c\n/* d */ <e f="g">{1}</e>\n# h: [i, 2]'
/** Shorter, language-shaped samples where the C-like one above would barely touch the grammar. */
const WARMUP_SAMPLES: Record<string, string> = {
  python: 'def f(a: int = 1) -> str:\n    return f"{a}"  # c',
  rust: 'fn f(a: &str) -> u8 { let b = 1; b } // c',
  go: 'func f(a string) int { return 1 } // c',
  sql: "SELECT a, COUNT(*) FROM t WHERE b = 'c' -- d",
  yaml: 'a: "b"\nc: [1, d] # e',
  toml: '[a]\nb = "c" # d',
  shellscript: 'if [ -n "$a" ]; then echo "${b}"; fi # c',
  css: '.a > b { color: inherit; margin: 1px; }',
  markdown: '# a\n- b `c` [d](e)\n```js\nconst f = 1\n```',
  html: '<a href="b"><script>const c = 1</script><style>.d { e: 1 }</style></a>',
}

/**
 * The JS regex engine compiles a grammar's rules during their first scan, which cost ~110 ms
 * inside one line's call. Paying part of that here, unbudgeted, makes a cut first line unlikely:
 * rules compile lazily, so a sample warms only the rules it reaches.
 */
function warmGrammar(highlighter: HighlighterCore, lang: string): void {
  try {
    highlighter.codeToTokens(WARMUP_SAMPLES[lang] ?? WARMUP_SAMPLE, { lang: lang as never, theme: SYN_THEME.name, tokenizeTimeLimit: 0 })
  } catch {
    // A grammar that cannot tokenize the sample still loads; the real text degrades on its own.
  }
}

function plaintext(code: string): SynHighlight {
  return {
    tokens: code.split('\n').map((line) => [{ content: line }]),
    fg: 'var(--syn-var)',
    bg: 'transparent',
  }
}

export interface HighlightOptions {
  /**
   * Shiki's per-line wall-clock budget in milliseconds (its `tokenizeTimeLimit`, default 500;
   * `0` disables it). When a line's tokenization exceeds the budget — the JS regex engine
   * compiles grammar rules lazily DURING the first scan, so a cold grammar on a busy CPU can
   * eat it — Shiki stops mid-line and the rest of the line comes back as plain text.
   *
   * The app keeps the default: a pathological line degrading to plaintext beats a wedged main
   * thread. Tests that assert full tokenization of known-small inputs must pass `0`, because
   * their wall clock is shared with every parallel worker vitest spawned — under full-suite
   * load the budget trips on trivial lines and the assertion flakes.
   */
  tokenizeTimeLimit?: number
}

/**
 * Highlight synchronously when the core and grammar are already resident, else null.
 * Streaming markdown re-highlights the growing tail block on every chunk — after the first
 * async load this is the path every subsequent chunk takes.
 */
export function highlightSync(code: string, lang: string, options: HighlightOptions = {}): SynHighlight | null {
  if (isPlainLang(lang)) return plaintext(code)
  const canonical = canonicalLang(lang)
  if (canonical === null) return plaintext(code) // unknown fence info — honest plaintext, sync
  if (!core || !loadedLangs.has(canonical)) return null
  const key = `${SYN_THEME.name}\0${canonical}\0${code}`
  const cached = resultCache.get(key)
  if (cached) return cached
  try {
    const limit = options.tokenizeTimeLimit ?? DEFAULT_TOKENIZE_LIMIT
    const started = performance.now()
    const result = core.codeToTokens(code, {
      lang: canonical as never,
      theme: SYN_THEME.name,
      tokenizeTimeLimit: options.tokenizeTimeLimit,
    })
    const out: SynHighlight = {
      tokens: result.tokens.map((line) => line.map(({ content, color }) => ({ content, color }))),
      fg: result.fg ?? 'var(--syn-var)',
      bg: 'transparent',
    }
    // A run that may have hit the per-line budget may hold a plain tail: never pin it.
    if (limit === 0 || (limit > 0 && performance.now() - started < limit)) storeResult(key, code, out)
    return out
  } catch {
    return plaintext(code)
  }
}

/** Lines of this many characters or more stay plain in {@link lineHighlighter}: the JS regex
 *  engine's cost grows with line length, and a minified 2,000-char line alone took ~200 ms. */
export const LINE_MAX_CHARS = 500
/** Per-line budget for {@link lineHighlighter} — a pathological line degrades, not the frame. */
export const LINE_TIME_LIMIT_MS = 50

/** One file's line-at-a-time highlighter (see {@link lineHighlighter}). */
export interface LineHighlight {
  (text: string): SynToken[]
  /** The per-line limit it applies, in ms (0 = none). */
  readonly timeLimit: number
  /** Whether any line so far may have hit that limit — its tokens, and the lexer state carried
   *  from it, may then be cut short, so the result must not be cached. */
  readonly cut: boolean
}

/**
 * Highlight one line at a time, carrying the lexer state from call to call, so a caller can stop
 * after any line and resume in a later task: a big file never needs one long task. Null while
 * the core or grammar is not resident.
 */
export function lineHighlighter(lang: string, options: HighlightOptions = {}): LineHighlight | null {
  const canonical = canonicalLang(lang)
  const limit = options.tokenizeTimeLimit ?? LINE_TIME_LIMIT_MS
  if (isPlainLang(lang) || canonical === null) return withMeta((text) => [{ content: text }], limit, () => false)
  if (!core || !loadedLangs.has(canonical)) return null
  const highlighter = core
  let grammarState: ReturnType<HighlighterCore['codeToTokens']>['grammarState']
  let cut = false
  const line = (text: string): SynToken[] => {
    const started = performance.now()
    try {
      const result = highlighter.codeToTokens(text, {
        lang: canonical as never,
        theme: SYN_THEME.name,
        tokenizeMaxLineLength: LINE_MAX_CHARS,
        tokenizeTimeLimit: limit,
        ...(grammarState ? { grammarState } : {}),
      })
      grammarState = result.grammarState ?? grammarState
      return (result.tokens[0] ?? []).map(({ content, color }) => (color ? { content, color } : { content }))
    } catch {
      return [{ content: text }]
    } finally {
      // The same rule as `highlightSync`'s cache guard.
      if (limit !== 0 && !(limit > 0 && performance.now() - started < limit)) cut = true
    }
  }
  return withMeta(line, limit, () => cut)
}

function withMeta(line: (text: string) => SynToken[], timeLimit: number, cut: () => boolean): LineHighlight {
  return Object.defineProperties(line, {
    timeLimit: { value: timeLimit },
    cut: { get: cut },
  }) as LineHighlight
}

/** Highlight, loading the core and the grammar on the way when needed. Never rejects. */
export async function highlight(code: string, lang: string, options: HighlightOptions = {}): Promise<SynHighlight> {
  const sync = highlightSync(code, lang, options)
  if (sync) return sync
  await ensureLang(lang)
  return highlightSync(code, lang, options) ?? plaintext(code)
}

/** Test seam: drop the singleton so a suite can assert cold-boot behavior. */
export function resetHighlighterForTests(): void {
  core = null
  corePromise = null
  loadedLangs.clear()
  langPromises.clear()
  resultCache.clear()
  lastStored = null
}

/** Test seam: how many highlighted results are cached. */
export function highlightCacheSizeForTests(): number {
  return resultCache.size
}
