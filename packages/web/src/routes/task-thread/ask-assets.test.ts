import { describe, expect, it } from 'vitest'

import { cardTask, declaredAsset, inferredAsset } from './ask-assets'

const questions = [{ question: 'Pick a layout?' }, { question: 'Pick tokens?', asset: 2 }]

describe('ask assets', () => {
  it('a question takes its own asset, else the first, with the asking task by default', () => {
    const card = { questions, assets: [{ file: 'layouts.html' }, { file: 'tokens.html', task: 'p2/r2' }] }
    expect(declaredAsset(card, 0, 'p1/r1')).toEqual({ kind: 'asset', task: { projectId: 'p1', runId: 'r1' }, file: 'layouts.html' })
    expect(declaredAsset(card, 1, 'p1/r1')).toEqual({ kind: 'asset', task: { projectId: 'p2', runId: 'r2' }, file: 'tokens.html' })
  })

  it('0 or an index past the list names no asset, never the card’s first (#2924 review)', () => {
    const card = { questions: [{ question: 'Plain?', asset: 0 }, { question: 'Gone?', asset: 4 }], assets: [{ file: 'other-card.html' }] }
    expect(declaredAsset(card, 0, 'p1/r1')).toBeUndefined()
    expect(declaredAsset(card, 1, 'p1/r1')).toBeUndefined()
  })

  it('without an asking task, the first task the card is about', () => {
    expect(cardTask({ questions, about: [{ pr: 3 }, { task: 'p3/r3', ask: 'a' }] }, undefined)).toEqual({ projectId: 'p3', runId: 'r3' })
    expect(declaredAsset({ questions, assets: [{ file: 'a.html' }] }, 0, undefined)).toBeUndefined()
  })

  it('infers a named file first, then the newest page from before the question', () => {
    const listing = [
      { name: 'report.md', kind: 'markdown' as const, updatedAt: '2026-01-01T00:00:00Z' },
      { name: 'a.html', kind: 'html' as const, updatedAt: '2026-01-02T00:00:00Z' },
      { name: 'b.html', kind: 'html' as const, updatedAt: '2026-01-09T00:00:00Z' },
    ]
    expect(inferredAsset(listing, 'See report.md. Which one?', '2026-01-03T00:00:00Z')).toEqual({ file: 'report.md', guessed: false })
    expect(inferredAsset(listing, 'Which one?', '2026-01-03T00:00:00Z')).toEqual({ file: 'a.html', guessed: true })
    expect(inferredAsset(listing, 'Which one?', '2025-01-01T00:00:00Z')).toBeUndefined()
    expect(inferredAsset(listing, 'In xa.html?', undefined)).toEqual({ file: 'b.html', guessed: true })
  })
})
