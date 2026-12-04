import { beforeEach, describe, expect, it } from 'vitest'

import { readAskSkipped, resetAskSelections, writeAskSkipped } from './ask-selections'
import { REVIEW_BODY_DRAFT } from './publish-revise'

const ask = { id: 'review', questions: [] }
const first = { body: 'First draft' }
const second = { body: 'Second draft' }
const preview = { kind: 'review', prUrl: 'https://github.com/fixture/widget/pull/42', items: [first, second] } as const

beforeEach(resetAskSelections)

describe('stored skipped drafts', () => {
  it('keeps an unchanged legacy draft skipped under its new wire position', () => {
    writeAskSkipped('run', ask, ['2', REVIEW_BODY_DRAFT], preview, 'review')
    expect(readAskSkipped('run', ask, { ...preview, items: [second] }, 'review')).toEqual(['1', REVIEW_BODY_DRAFT])
    expect(readAskSkipped('run', ask, { ...preview, items: [{ ...second, body: 'Edited draft' }] }, 'review'))
      .toEqual([REVIEW_BODY_DRAFT])
  })

  it('preserves individual skips on remount and skips ambiguous copies after a revision', () => {
    const duplicates = { ...preview, items: [first, second, second] }
    writeAskSkipped('run', ask, ['3'], duplicates)
    expect(readAskSkipped('run', ask, duplicates)).toEqual(['3'])
    expect(readAskSkipped('run', ask, preview)).toEqual(['2'])
    expect(readAskSkipped('run', ask, { ...duplicates, items: [second, second] })).toEqual(['1', '2'])
  })

  it('keeps an authored numeric id distinct from a legacy wire position', () => {
    writeAskSkipped('run', ask, ['2'], preview)
    expect(readAskSkipped('run', ask, { ...preview, items: [{ ...second, id: '2' }] })).toEqual([])
  })

  it('requires fresh keeps after a change of pull request', () => {
    writeAskSkipped('run', ask, ['2'], preview)
    expect(readAskSkipped('run', ask, { ...preview, prUrl: `${preview.prUrl}/` })).toEqual(['2'])
    expect(readAskSkipped('run', ask, { ...preview, prUrl: 'https://github.com/fixture/widget/pull/43' }))
      .toEqual(['1', '2', REVIEW_BODY_DRAFT])
  })
})
