import { afterEach, describe, expect, it } from 'vitest'

import { clusterItems, DISMISSED_MAX, findHints, isDismissed, mergeDismissed, readLegacyDismissed, titleWords, type HintItem } from './workspace-hints'

let seq = 0
function item(title: string, extra: Partial<HintItem> = {}): HintItem {
  const runId = `r${++seq}`
  const projectId = extra.projectId ?? 'shop'
  return { key: `${projectId}/${runId}`, projectId, runId, title, projectName: projectId, createdAt: `2026-12-0${(seq % 3) + 1}T10:00:00Z`, state: 'done', ...extra }
}

const search = () => [item('Boost exact matches in product search'), item('Rank in-stock products first in search'), item('Search: synonyms for sizes')]

describe('title words', () => {
  it('drops stop words, numbers and verbs and keeps how a word was written', () => {
    expect([...titleWords('Fix the docs build on Node 22').entries()]).toEqual([['doc', 'docs'], ['build', 'build'], ['node', 'Node']])
    expect(titleWords('Cache node_modules in CI').get('ci')).toBe('CI')
  })

  it('strips activity words, PR numbers, and commit hashes', () => {
    expect([...titleWords('Re-review PR #2463 at c07881ab8').keys()]).toEqual([])
    expect([...titleWords('2491: fix review findings, retry rebase and post approved').keys()]).toEqual([])
    expect([...titleWords('QA follow-up test merge PR 2517 at 9a3f0bc12d').keys()]).toEqual([])
    expect([...titleWords('Address findings on #2500 checkout form').keys()]).toEqual(['checkout', 'form'])
  })
})

describe('clusters', () => {
  it('groups three tasks of one project on one shared word', () => {
    const clusters = clusterItems([...search(), item('Rename the order export job')])
    expect(clusters).toHaveLength(1)
    expect(clusters[0]!.topic).toBe('search')
    expect(clusters[0]!.items).toHaveLength(3)
  })

  it('needs two shared words across projects', () => {
    expect(clusterItems([item('Search box', { projectId: 'a' }), item('Search page', { projectId: 'b' }), item('Search API', { projectId: 'c' })])).toEqual([])
    const docs = clusterItems([item('Docs build fails on Node 22', { projectId: 'a' }), item('Pin the docs build to Node 20', { projectId: 'b' }), item('Cache the docs build', { projectId: 'c' })])
    expect(docs[0]!.topic).toBe('docs build')
  })

  it('prefers the tighter cluster', () => {
    const clusters = clusterItems([
      item('Export worker runs out of memory'),
      item('Cap the export worker heap'),
      item('Profile memory in the export worker'),
      item('Rename the order export job'),
    ])
    expect(clusters[0]!.topic).toBe('export worker')
    expect(clusters[0]!.items).toHaveLength(3)
  })

  it('proposes nothing below three tasks', () => {
    expect(clusterItems(search().slice(0, 2))).toEqual([])
  })
})

describe('hints', () => {
  it('turns loose work into a goal hint, with reasons', () => {
    const [hint] = findHints(search(), [])
    expect(hint).toMatchObject({ kind: 'loose', title: 'Search', text: 'Three tasks without a goal are about “search”.' })
    expect(hint!.why).toContain('None of them belongs to a goal yet.')
    expect(hint!.why[0]).toBe('All three titles mention “search”.')
  })

  it('reads Quick tasks as loose work', () => {
    const [hint] = findHints([], [{ goal: { id: 'q', title: 'Quick tasks' }, items: search() }])
    expect(hint).toMatchObject({ kind: 'loose', from: { id: 'q' }, text: 'Three quick tasks are about “search”.' })
  })

  it('finds a second topic in a goal, and not its own topic', () => {
    const items = [item('Bump Playwright'), item('Refactor the image loader'), item('Cache node_modules in CI'), item('Split the e2e suite in CI'), item('Measure CI time per job')]
    const [hint] = findHints([], [{ goal: { id: 'g', title: 'Keep main green' }, items }])
    expect(hint).toMatchObject({ kind: 'split', title: 'CI', text: '“Keep main green” has grown a second topic: CI.' })
    expect(findHints([], [{ goal: { id: 'g', title: 'Faster CI' }, items }])).toEqual([])
  })

  it('does not split a goal that would keep too little', () => {
    const items = [item('Bump Playwright'), item('Cache node_modules in CI'), item('Split the e2e suite in CI'), item('Measure CI time per job')]
    expect(findHints([], [{ goal: { id: 'g', title: 'Keep main green' }, items }])).toEqual([])
  })

  it('splits Other work', () => {
    const items = [item('Export worker runs out of memory'), item('Cap the export worker heap'), item('Profile memory in the export worker')]
    const [hint] = findHints([], [{ goal: { id: 'o', title: 'Other work' }, items }])
    expect(hint).toMatchObject({ kind: 'other', title: 'Export worker', text: '“Other work” has three tasks about export worker.' })
  })

  it('never proposes splitting PR review/re-review/fix tasks away from their goal (regression: PRs 2463-2517)', () => {
    const items: HintItem[] = [
      // Non-PR feature work in the goal
      item('Add fallback agent chain settings for managers', { projectId: 'cezar' }),
      item('Publish usage-limit holds from manager turns to task queue', { projectId: 'cezar' }),
      item('Surface active backup agent in manager header', { projectId: 'cezar' }),
      // 17 review / re-review / fix tasks for PRs 2463-2517
      item('Review PR #2463 at c07881ab8', { projectId: 'cezar', prNumber: 2463 }),
      item('Re-review PR #2463 after addressing findings', { projectId: 'cezar', prNumber: 2463 }),
      item('2463: fix review findings and post approved', { projectId: 'cezar', prNumber: 2463 }),
      item('Review PR #2471 at 7d2f1a8b9', { projectId: 'cezar', prNumber: 2471 }),
      item('Fix follow-up comments on PR #2471', { projectId: 'cezar', prNumber: 2471 }),
      item('Re-review PR #2471 and post approved comment', { projectId: 'cezar', prNumber: 2471 }),
      item('Review PR #2480: manager limit fallback', { projectId: 'cezar', prNumber: 2480 }),
      item('Address findings on PR #2480', { projectId: 'cezar', prNumber: 2480 }),
      item('Re-review PR #2480 at 4b9e2c11f', { projectId: 'cezar', prNumber: 2480 }),
      item('Review PR #2492', { projectId: 'cezar', prNumber: 2492 }),
      item('Retry rebase and test PR #2492', { projectId: 'cezar', prNumber: 2492 }),
      item('QA follow-up for PR #2499', { projectId: 'cezar', prNumber: 2499 }),
      item('Review PR #2504 at e112a9bc0', { projectId: 'cezar', prNumber: 2504 }),
      item('Fix merge conflicts on PR #2504', { projectId: 'cezar', prNumber: 2504 }),
      item('Re-review PR #2510', { projectId: 'cezar', prNumber: 2510 }),
      item('2515: review and QA limit fallback', { projectId: 'cezar', prNumber: 2515 }),
      item('Review PR #2517 at f8901c2a3', { projectId: 'cezar', prNumber: 2517 }),
    ]
    const hints = findHints([], [{ goal: { id: 'g-switch', title: 'Let managers switch agents with limit fallback' }, items }])
    expect(hints).toEqual([])
  })

  it('never creates a hint solely from activity words even without PR numbers', () => {
    const items = [
      item('Implement OAuth token refresh', { projectId: 'cezar' }),
      item('Add session expiry banner', { projectId: 'cezar' }),
      item('Re-review and post approved', { projectId: 'cezar' }),
      item('Fix follow-up QA findings', { projectId: 'cezar' }),
      item('Retry rebase and test merge', { projectId: 'cezar' }),
      item('Address review findings at c07881ab8', { projectId: 'cezar' }),
    ]
    expect(findHints(items, [])).toEqual([])
    expect(findHints([], [{ goal: { id: 'g-auth', title: 'Ship auth refresh' }, items }])).toEqual([])
  })
})

describe('dismissals', () => {
  afterEach(() => localStorage.clear())

  it('hides the same set, and any part of it, for good', () => {
    const [hint] = findHints(search(), [])
    const dismissed = [hint!.items.map((entry) => entry.key)]
    expect(isDismissed(hint!, dismissed)).toBe(true)
    expect(isDismissed({ items: hint!.items.slice(0, 2) }, dismissed)).toBe(true)
    expect(isDismissed({ items: [...hint!.items, item('Search filters')] }, dismissed)).toBe(false)
  })

  it('merges sets once each, in any key order, and keeps the newest past the cap', () => {
    expect(mergeDismissed([['a', 'b']], [['b', 'a'], ['c']])).toEqual([['a', 'b'], ['c']])
    const many = Array.from({ length: DISMISSED_MAX + 5 }, (_, i) => [`p/${i}`])
    expect(mergeDismissed(many)).toHaveLength(DISMISSED_MAX)
    expect(mergeDismissed(many).at(-1)).toEqual([`p/${DISMISSED_MAX + 4}`])
  })

  it('reads an older build\'s browser copy, and survives a corrupt one', () => {
    localStorage.setItem('cez-new-view-hints-dismissed:ws', JSON.stringify([['p/1', 'p/2'], 'junk']))
    expect(readLegacyDismissed('ws')).toEqual([['p/1', 'p/2']])
    expect(readLegacyDismissed('other-ws')).toEqual([])
    localStorage.setItem('cez-new-view-hints-dismissed:ws', '{nope')
    expect(readLegacyDismissed('ws')).toEqual([])
  })
})
