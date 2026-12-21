import { describe, expect, it } from 'vitest'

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

  it('gives fixed answers for known pairs', () => {
    const at = (kind: ' ' | '-' | '+', text: string) => ({ kind, text })
    expect(lineDiff('', '')).toEqual([at(' ', '')])
    expect(lineDiff('x\ny\n', 'x\nz\ny\n')).toEqual([at(' ', 'x'), at('+', 'z'), at(' ', 'y'), at(' ', '')])
    expect(lineDiff('one', 'two\nthree')).toEqual([at('-', 'one'), at('+', 'two'), at('+', 'three')])
    expect(lineDiff('a\nb\nc', 'c\nb\na')).toEqual([at('-', 'a'), at('-', 'b'), at(' ', 'c'), at('+', 'b'), at('+', 'a')])
  })
})
