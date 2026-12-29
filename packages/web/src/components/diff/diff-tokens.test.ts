import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { ensureLang, lineHighlighter, type SynToken } from '@/lib/highlighter'

import {
  cachedDiffTokens,
  diffTokenizeJob,
  diffTokensKey,
  resetDiffTokenCache,
  runDiffTokenize,
  scheduleTokenize,
  storeDiffTokens,
} from './diff-tokens'
import { contextLinesForGap, parsePatch } from './parse-patch'

// Full tokenization of known-small input: no wall-clock budget (see highlighter.test.ts).
const ts = () => lineHighlighter('typescript', { tokenizeTimeLimit: 0 })

function tokensOf(patch: string) {
  const lines = parsePatch(patch).hunks.flatMap((hunk) => hunk.lines)
  return { lines, tokens: runDiffTokenize(lines, ts)!.tokens }
}

const colorOf = (line: SynToken[] | undefined, word: string) => line?.find((t) => t.content.includes(word))?.color

describe('runDiffTokenize', () => {
  beforeAll(() => ensureLang('typescript'))

  it('does not carry a comment opened at the end of one hunk into the next', () => {
    const { lines, tokens } = tokensOf(
      [
        '@@ -1,2 +1,2 @@',
        ' const a = 1',
        ' /**',
        '@@ -40,1 +40,1 @@',
        '-const b = 2',
        '+const b = 3',
      ].join('\n'),
    )
    expect(colorOf(tokens[1], '/**')).toBe('var(--syn-com)')
    for (const index of [2, 3]) {
      expect(lines[index]!.text).toContain('const b')
      expect(colorOf(tokens[index], 'const')).toBe('var(--syn-key)')
    }
  })

  it('does not carry state from a removed line into its added replacement', () => {
    const { tokens } = tokensOf(['@@ -1,1 +1,1 @@', '-const s = `open', '+const s = 1'].join('\n'))
    expect(colorOf(tokens[1], 'const')).toBe('var(--syn-key)')
  })

  it('keeps state within one contiguous run, so a multi-line comment still reads as one', () => {
    const { tokens } = tokensOf(['@@ -1,3 +1,3 @@', ' /**', '  * doc', ' */'].join('\n'))
    expect(colorOf(tokens[1], 'doc')).toBe('var(--syn-com)')
  })

  it('joins hunks bridged by expanded context into one run', () => {
    const [first, second] = parsePatch(
      ['@@ -1,1 +1,1 @@', ' /**', '@@ -4,1 +4,1 @@', ' const c = 4'].join('\n'),
    ).hunks
    const gap = contextLinesForGap({ beforeHunk: 1, oldStart: 2, newStart: 2, count: 2 }, ['/**', ' * doc', ' */', 'const c = 4'])
    const lines = [...first!.lines, ...gap, ...second!.lines]
    const tokens = runDiffTokenize(lines, ts)!.tokens
    expect(colorOf(tokens[1], 'doc')).toBe('var(--syn-com)')
    expect(colorOf(tokens[3], 'const')).toBe('var(--syn-key)')
  })

  it('returns null while the grammar is not loaded', () => {
    const lines = parsePatch('@@ -1,1 +1,1 @@\n x').hunks[0]!.lines
    expect(runDiffTokenize(lines, () => null)?.tokens).toBeUndefined()
  })
})

describe('diffTokenizeJob', () => {
  beforeAll(() => ensureLang('typescript'))
  const linesOf = (count: number) =>
    parsePatch([`@@ -0,0 +1,${count} @@`, ...Array.from({ length: count }, (_, i) => `+const v${i} = ${i}`)].join('\n'))
      .hunks[0]!.lines

  it('stops at its deadline and resumes where it left off, with the same tokens as one pass', () => {
    const lines = linesOf(40)
    const job = diffTokenizeJob(lines, ts)!
    // A deadline already past still does one line, so every step makes progress.
    let steps = 0
    while (!job.step(0)) steps++
    expect(steps).toBe(39)
    expect(job.tokens).toEqual(runDiffTokenize(lines, ts)?.tokens)
  })

  it('leaves the rest of a file plain once its CPU budget is spent', () => {
    const lines = linesOf(5)
    const slow = () => (text: string) => {
      const until = performance.now() + 3
      while (performance.now() < until);
      return [{ content: text, color: 'var(--syn-key)' }]
    }
    const job = diffTokenizeJob(lines, slow, 1)!
    expect(job.step(0)).toBe(true)
    expect(job.tokens[0]![0]!.color).toBe('var(--syn-key)')
    expect(job.tokens.slice(1).every((line) => line.length === 1 && line[0]!.color === undefined)).toBe(true)
  })

  it('reports a result that may be cut short by a line time limit, so it is never cached', () => {
    const lines = linesOf(3)
    expect(diffTokenizeJob(lines, ts)!.cut).toBe(false)
    const job = diffTokenizeJob(lines, ts)!
    job.step(Number.POSITIVE_INFINITY)
    expect(job.cut).toBe(false)
    const cutting = () => Object.assign((text: string) => [{ content: text }], { cut: true })
    const cutJob = diffTokenizeJob(lines, cutting)!
    cutJob.step(Number.POSITIVE_INFINITY)
    expect(cutJob.cut).toBe(true)
  })
})

describe('runDiffTokenize (the in-render path)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('stops at the same per-file budget as the queue, leaving the rest plain', () => {
    // Every clock read moves 100 ms on: the 1.5 s budget is spent after ~15 lines of 40.
    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 100))
    const colored = () => (text: string) => [{ content: text, color: 'var(--syn-key)' }]
    const lines = parsePatch(['@@ -0,0 +1,40 @@', ...Array.from({ length: 40 }, (_, i) => `+v${i}`)].join('\n')).hunks[0]!.lines
    const tokens = runDiffTokenize(lines, colored)!.tokens
    const done = tokens.filter((line) => line[0]!.color !== undefined).length
    expect(done).toBeGreaterThan(0)
    expect(done).toBeLessThan(20)
    expect(tokens[39]).toEqual([{ content: 'v39' }])
  })
})

describe('the diff token cache', () => {
  const lines = (patch: string) => parsePatch(patch).hunks.flatMap((hunk) => hunk.lines)
  const tokens: SynToken[][] = [[{ content: 'x' }]]
  afterEach(() => resetDiffTokenCache())

  it('keys on everything the tokens depend on — grammar, side, line numbers and text', () => {
    const base = diffTokensKey('typescript', lines(['@@ -1,1 +1,1 @@', '-a', '+b'].join('\n')))
    expect(diffTokensKey('typescript', lines(['@@ -1,1 +1,1 @@', '-a', '+b'].join('\n')))).toBe(base)
    expect(diffTokensKey('javascript', lines(['@@ -1,1 +1,1 @@', '-a', '+b'].join('\n')))).not.toBe(base)
    expect(diffTokensKey('typescript', lines(['@@ -9,1 +9,1 @@', '-a', '+b'].join('\n')))).not.toBe(base)
    expect(diffTokensKey('typescript', lines(['@@ -1,1 +1,1 @@', '+a', '-b'].join('\n')))).not.toBe(base)
  })

  it('serves a stored file back to a later mount', () => {
    storeDiffTokens('k', tokens)
    expect(cachedDiffTokens('k')).toBe(tokens)
    expect(cachedDiffTokens('other')).toBeUndefined()
  })

  it('stays bounded, evicting the least recently used first', () => {
    const big = (tag: string) => tag + 'x'.repeat(300_000)
    storeDiffTokens(big('a'), tokens)
    for (const tag of ['b', 'c', 'd', 'e']) storeDiffTokens(big(tag), tokens)
    // Touching `a` makes `b` the oldest.
    expect(cachedDiffTokens(big('a'))).toBe(tokens)
    storeDiffTokens(big('f'), tokens)
    storeDiffTokens(big('g'), tokens)
    expect(cachedDiffTokens(big('a'))).toBe(tokens)
    expect(cachedDiffTokens(big('b'))).toBeUndefined()
  })
})

describe('scheduleTokenize', () => {
  it('resumes an unfinished job after the others, until it reports done', async () => {
    const ran: string[] = []
    let left = 2
    scheduleTokenize(() => {
      ran.push('big')
      return --left === 0
    })
    scheduleTokenize(() => ran.push('small'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ran).toEqual(['big', 'small', 'big'])
  })

  it('runs queued work after the current task, and skips a cancelled job', async () => {
    const ran: string[] = []
    scheduleTokenize(() => ran.push('a'))
    const cancel = scheduleTokenize(() => ran.push('b'))
    scheduleTokenize(() => ran.push('c'))
    cancel()
    expect(ran).toEqual([])
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ran).toEqual(['a', 'c'])
  })
})
