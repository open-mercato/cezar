import { beforeEach, describe, expect, it } from 'vitest'

import { readAskDraftSelection, rememberAskDraftTarget, resetAskSelections, writeAskSkipped } from './ask-selections'
import { REVIEW_BODY_DRAFT } from './publish-revise'

const ask = { id: 'review', questions: [] }
const first = { body: 'First draft' }
const second = { body: 'Second draft' }
const preview = { kind: 'review' as const, prUrl: 'https://github.com/fixture/widget/pull/42', items: [first, second] }
const readAskSkipped = (...args: Parameters<typeof readAskDraftSelection>) => readAskDraftSelection(...args).skipped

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

  it('remembers a target reset and carries only exact keeps into a new revision', () => {
    writeAskSkipped('run', ask, ['2'], preview)
    const changed = { ...preview, prUrl: 'https://github.com/fixture/widget/pull/43', body: 'Review summary' }
    rememberAskDraftTarget('run', ask, changed)
    expect(readAskDraftSelection('run', ask, changed)).toMatchObject({
      skipped: ['1', '2', REVIEW_BODY_DRAFT], reason: 'target-changed',
    })
    writeAskSkipped('run', ask, ['1'], changed)
    expect(readAskDraftSelection('run', ask, changed)).toMatchObject({ skipped: ['1'], reason: undefined })
    const revised = { ...changed, body: 'New summary', items: [second, { body: 'New comment' }] }
    expect(readAskSkipped('run', ask, revised)).toEqual(['2', REVIEW_BODY_DRAFT])
    rememberAskDraftTarget('run', ask, preview)
    expect(readAskSkipped('run', ask, preview)).toEqual(['2'])
  })

  it('keeps a skipped legacy draft out after recovery assigns a wire id', () => {
    writeAskSkipped('run', ask, ['2'], preview)
    const id = 'draft-11111111111111111111111111111111'
    expect(readAskSkipped('run', ask, { ...preview, recoveredItems: true, items: [{ ...second, id }, first] }))
      .toEqual([id])
  })

  it('requires a new keep for a rerun of the same PR at a different commit', () => {
    const reviewed = { ...preview, reviewHeadSha: 'a'.repeat(40) }
    writeAskSkipped('run', ask, ['2'], reviewed)
    expect(readAskSkipped('run', ask, { ...reviewed, reviewHeadSha: 'A'.repeat(40) })).toEqual(['2'])
    expect(readAskSkipped('run', ask, { ...reviewed, reviewHeadSha: 'b'.repeat(40) }))
      .toEqual(['1', '2', REVIEW_BODY_DRAFT])
  })

  it('does not count another preview’s unchanged defaults as a selection', () => {
    rememberAskDraftTarget('run', ask, { ...preview, reviewHeadSha: 'a'.repeat(40) })
    expect(readAskDraftSelection('run', ask, { ...preview, reviewHeadSha: 'b'.repeat(40) })).toMatchObject({
      skipped: [], reason: undefined,
    })
  })

  it('fails closed when a card’s saved skips are evicted and never evicts on observation alone', () => {
    writeAskSkipped('run', ask, ['1', REVIEW_BODY_DRAFT], preview)
    for (let index = 0; index < 101; index += 1) rememberAskDraftTarget(`observed-${index}`, ask, preview)
    expect(readAskSkipped('run', ask, preview)).toEqual(['1', REVIEW_BODY_DRAFT])

    writeAskSkipped('another-run', ask, ['1'], preview)
    expect(readAskDraftSelection('run', ask, preview)).toMatchObject({
      skipped: ['1', '2', REVIEW_BODY_DRAFT], reason: 'unavailable',
    })
  })
})
