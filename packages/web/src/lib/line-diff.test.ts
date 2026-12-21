import { describe, expect, it } from 'vitest'

import { lineDiff as original } from '@/routes/new-view/routine-scripts-ui'

import { lineDiff } from './line-diff'

describe('lineDiff', () => {
  it('keeps equal texts as context', () => {
    expect(lineDiff('a\nb', 'a\nb')).toEqual([{ kind: ' ', text: 'a' }, { kind: ' ', text: 'b' }])
  })

  it('marks removals before additions', () => {
    expect(lineDiff('a\nb\nc', 'a\nx\nc')).toEqual([
      { kind: ' ', text: 'a' },
      { kind: '-', text: 'b' },
      { kind: '+', text: 'x' },
      { kind: ' ', text: 'c' },
    ])
  })

  it('handles an empty before', () => {
    expect(lineDiff('', 'a')).toEqual([{ kind: '-', text: '' }, { kind: '+', text: 'a' }])
  })

  it('falls back to all-removed, all-added past the size cap', () => {
    const big = Array.from({ length: 700 }, (_, i) => `l${i}`).join('\n')
    const out = lineDiff(big, `${big}\nend`)
    expect(out.filter((l) => l.kind === '-')).toHaveLength(700)
    expect(out.filter((l) => l.kind === '+')).toHaveLength(701)
  })

  it('matches the Scripts page copy byte for byte', () => {
    const cases: Array<[string, string]> = [['', ''], ['a\nb\nc', 'c\nb\na'], ['x\ny\n', 'x\nz\ny\n'], ['one', 'two\nthree']]
    for (const [before, after] of cases) expect(lineDiff(before, after)).toEqual(original(before, after))
  })
})
