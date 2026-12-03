import type { SynToken } from '@/lib/highlighter'

import type { HunkLine } from './parse-patch'

/** A fresh line highlighter (lexer state at the start of a file), or null while the grammar is
 *  not loaded — `lineHighlighter` bound to a language. */
export type LineHighlighterFactory = () => LineHighlightFn | null

/** One line in, its tokens out; `cut` set once a line may have hit a time limit (`LineHighlight`). */
export type LineHighlightFn = ((text: string) => SynToken[]) & { readonly cut?: boolean }

/** A tokenize job's state: the tokens so far, and whether any may be cut short (never cache those). */
export interface DiffTokenizeJob {
  step: (deadline: number) => boolean
  tokens: SynToken[][]
  readonly cut: boolean
}

/** CPU one file may spend on highlighting; past it the rest of the file stays plain. */
export const FILE_HIGHLIGHT_BUDGET_MS = 1500

/**
 * A resumable tokenize job over `lines`: each contiguous run highlighted per side, so lexer state
 * never crosses hidden lines or a `-`/`+` pair. `step(deadline)` works until `performance.now()`
 * passes the deadline and says whether it finished — one file never needs one long task (a
 * 352-line file once took 3.4 s in a single call and froze the cockpit). Null while the grammar
 * is not loaded.
 */
export function diffTokenizeJob(
  lines: readonly HunkLine[],
  freshHighlighter: LineHighlighterFactory,
  budgetMs = FILE_HIGHLIGHT_BUDGET_MS,
): DiffTokenizeJob | null {
  if (freshHighlighter() === null) return null
  // The work list: every line once per side it sits on, with a fresh lexer at each run's start.
  const work: Array<{ index: number; fresh: boolean }> = []
  for (const segment of contiguousSegments(lines)) {
    for (const onSide of SIDES) {
      let fresh = true
      for (const index of segment) {
        if (!onSide(lines[index]!)) continue
        work.push({ index, fresh })
        fresh = false
      }
    }
  }
  const tokens: SynToken[][] = new Array(lines.length)
  let at = 0
  let spent = 0
  let highlight: LineHighlightFn = (text) => [{ content: text }]
  let cut = false
  const step = (deadline: number): boolean => {
    const started = performance.now()
    while (at < work.length) {
      const { index, fresh } = work[at]!
      if (fresh) highlight = freshHighlighter() ?? ((text) => [{ content: text }])
      // A context line sits on both sides; the new side, highlighted second, wins.
      tokens[index] = highlight(lines[index]!.text)
      if (highlight.cut) cut = true
      at++
      const now = performance.now()
      // The budget is checked per line too, so one unbounded step (render's) honors it as well.
      if (now >= deadline || spent + (now - started) > budgetMs) break
    }
    spent += performance.now() - started
    if (at < work.length && spent > budgetMs) {
      for (; at < work.length; at++) {
        const { index } = work[at]!
        tokens[index] ??= [{ content: lines[index]!.text }]
      }
    }
    return at >= work.length
  }
  return {
    step,
    tokens,
    get cut() {
      return cut
    },
  }
}

const SIDES: Array<(line: HunkLine) => boolean> = [(line) => line.kind !== 'add', (line) => line.kind !== 'del']

/** {@link diffTokenizeJob} run to completion in one go — for small inputs only, under the same
 *  per-file budget as the queue. */
export function runDiffTokenize(lines: readonly HunkLine[], freshHighlighter: LineHighlighterFactory): DiffTokenizeJob | null {
  const job = diffTokenizeJob(lines, freshHighlighter, FILE_HIGHLIGHT_BUDGET_MS)
  if (!job) return null
  job.step(Number.POSITIVE_INFINITY)
  return job
}

/** {@link runDiffTokenize}'s tokens. */
export function tokenizeDiffLines(lines: readonly HunkLine[], freshHighlighter: LineHighlighterFactory): SynToken[][] | null {
  return runDiffTokenize(lines, freshHighlighter)?.tokens ?? null
}

// ---- the token cache ----------------------------------------------------------------------------
// Shiki was ~80% of the CPU of re-opening the Changes tab (profiled on a 46-file diff): every mount
// re-highlighted every visible file. Tokens are a pure function of (grammar, lines), so they are
// cached by content, across mounts and tasks, bounded by the characters the keys hold. A cached
// character also costs its share of token objects (~16 bytes), so 2M characters is ~40 MB at most.

const TOKEN_CACHE_MAX_CHARS = 2_000_000
const tokenCache = new Map<string, SynToken[][]>()
let tokenCacheChars = 0

/** The cache key: everything `tokenizeDiffLines` reads — grammar, side, line numbers, text. */
export function diffTokensKey(lang: string, lines: readonly HunkLine[]): string {
  let key = lang
  for (const line of lines) key += `\n${line.kind[0]}${line.oldLine ?? ''},${line.newLine ?? ''}\t${line.text}`
  return key
}

export function cachedDiffTokens(key: string): SynToken[][] | undefined {
  const tokens = tokenCache.get(key)
  if (tokens !== undefined) {
    // Least recently used goes first: re-insert on every hit.
    tokenCache.delete(key)
    tokenCache.set(key, tokens)
  }
  return tokens
}

export function storeDiffTokens(key: string, tokens: SynToken[][]): void {
  if (key.length > TOKEN_CACHE_MAX_CHARS / 4 || tokenCache.has(key)) return
  tokenCache.set(key, tokens)
  tokenCacheChars += key.length
  for (const oldest of tokenCache.keys()) {
    if (tokenCacheChars <= TOKEN_CACHE_MAX_CHARS) break
    tokenCacheChars -= oldest.length
    tokenCache.delete(oldest)
  }
}

/** Test-only: the cache is module-level, so one case's tokens would leak into the next. */
export function resetDiffTokenCache(): void {
  tokenCache.clear()
  tokenCacheChars = 0
}

// ---- the tokenize queue -------------------------------------------------------------------------
// Highlighting runs after paint, a few files per macrotask, so opening a big diff never blocks the
// main thread in one long task (it did: 330–480 ms per tab switch).

const SLICE_MS = 8
/** A job returns `false` when it stopped at the deadline with work left; anything else is done. */
type TokenizeRun = (deadline: number) => boolean | unknown
const queue: Array<{ run: TokenizeRun; cancelled: boolean }> = []
let draining = false

function drain(): void {
  const deadline = performance.now() + SLICE_MS
  while (queue.length > 0 && performance.now() < deadline) {
    const job = queue.shift()!
    // An unfinished job goes to the back, so one big file never holds up the small ones.
    if (!job.cancelled && job.run(deadline) === false) queue.push(job)
  }
  if (queue.length > 0) setTimeout(drain, 0)
  else draining = false
}

/** Queue one tokenize job, resumed slice by slice until it reports done; returns its cancel. */
export function scheduleTokenize(run: TokenizeRun): () => void {
  const job = { run, cancelled: false }
  queue.push(job)
  if (!draining) {
    draining = true
    setTimeout(drain, 0)
  }
  return () => {
    job.cancelled = true
  }
}

/** Index runs of `lines` whose old/new line numbers follow on from the previous line. */
function contiguousSegments(lines: readonly HunkLine[]): number[][] {
  const segments: number[][] = []
  let current: number[] = []
  let lastOld: number | undefined
  let lastNew: number | undefined
  lines.forEach((line, index) => {
    const follows =
      current.length > 0 &&
      (line.oldLine === undefined || lastOld === undefined || line.oldLine === lastOld + 1) &&
      (line.newLine === undefined || lastNew === undefined || line.newLine === lastNew + 1)
    if (!follows && current.length > 0) {
      segments.push(current)
      current = []
      lastOld = undefined
      lastNew = undefined
    }
    current.push(index)
    if (line.oldLine !== undefined) lastOld = line.oldLine
    if (line.newLine !== undefined) lastNew = line.newLine
  })
  if (current.length > 0) segments.push(current)
  return segments
}
