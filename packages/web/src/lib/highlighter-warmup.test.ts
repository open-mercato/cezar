import { describe, expect, it, vi } from 'vitest'

const calls: Array<{ lang: unknown; tokenizeTimeLimit: unknown }> = []

// Wrap the real core so the warm-up call is observable; tokenization itself stays real.
vi.mock('shiki/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('shiki/core')>()
  return {
    ...actual,
    createHighlighterCore: async (...args: Parameters<typeof actual.createHighlighterCore>) => {
      const core = await actual.createHighlighterCore(...args)
      const real = core.codeToTokens.bind(core)
      core.codeToTokens = ((code: string, options: { lang: unknown; tokenizeTimeLimit?: unknown }) => {
        calls.push({ lang: options.lang, tokenizeTimeLimit: options.tokenizeTimeLimit })
        return real(code, options as never)
      }) as typeof core.codeToTokens
      return core
    },
  }
})

const { ensureLang } = await import('./highlighter')

describe('grammar warm-up', () => {
  it('tokenizes once with no time limit when a grammar loads, so the first real line is not cut', async () => {
    await ensureLang('typescript')
    expect(calls).toEqual([{ lang: 'typescript', tokenizeTimeLimit: 0 }])
    await ensureLang('ts')
    expect(calls).toHaveLength(1)
  })
})
