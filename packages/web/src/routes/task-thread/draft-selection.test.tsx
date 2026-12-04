import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { QuestionPreview } from '@open-mercato/cezar-api-client'

import { formatDraftSelection, reviewDraftVersion, withTaskReport } from './draft-selection'
import { useReviewDraftDecisions, type ReviewDraftDecision } from './review-draft-decisions'

const taskUrl = 'https://github.com/fixture/widget/pull/42'
const referencedUrl = 'https://github.com/fixture/widget/pull/43'
const items = [{ id: 'first', body: 'First draft' }, { id: 'second', body: 'Second draft' }]

describe('review draft selection', () => {
  it('uses the task pull request before the referenced pull request, as the server does', () => {
    const run = { id: 'run', pullRequestUrl: taskUrl, referencedPullRequestUrl: referencedUrl }
    const preview = { kind: 'review', items } as const
    expect(reviewDraftVersion(withTaskReport(preview, 'fixture', run))).toBe(
      reviewDraftVersion({ ...preview, report: 'fixture/run', prUrl: taskUrl }),
    )
    expect(withTaskReport(preview, 'fixture', { ...run, pullRequestUrl: 'invalid' }).prUrl).toBe(referencedUrl)
    expect(withTaskReport({ ...preview, prUrl: referencedUrl, report: 'fixture/other' }, 'fixture', run))
      .toMatchObject({ prUrl: referencedUrl, report: 'fixture/other' })
  })

  it('requires fresh choices when the same report is presented under another pull request', () => {
    const preview: QuestionPreview = { kind: 'review', report: 'fixture/switch', prUrl: taskUrl, items }
    const { result, rerender } = renderHook(useReviewDraftDecisions, { initialProps: preview })
    act(() => result.current.update(new Map([
      ['first', { status: 'dismissed' }], ['second', { status: 'pending' }],
    ])))
    rerender({ ...preview, prUrl: `${taskUrl}/` })
    expect(result.current.decisions.get('first')).toEqual({ status: 'dismissed' })
    for (const prUrl of [referencedUrl, undefined]) {
      rerender({ ...preview, prUrl })
      expect([...result.current.decisions]).toEqual([
        ['first', { status: 'pending' }], ['second', { status: 'pending' }],
      ])
    }
    rerender({ ...preview, prUrl: referencedUrl })
    act(() => result.current.update(new Map([['second', { status: 'accepted', body: 'Reviewed again' }]])))
    expect([...result.current.decisions]).toEqual([
      ['first', { status: 'pending' }], ['second', { status: 'accepted', body: 'Reviewed again' }],
    ])
    rerender(preview)
    expect(result.current.decisions.get('second')).toEqual({ status: 'pending' })
  })

  it('restores a target’s exact choices on remount and requires fresh selections on an in-place switch', () => {
    const preview: QuestionPreview = { kind: 'review', report: 'fixture/remount', items }
    const linked: QuestionPreview = { ...preview, prUrl: taskUrl }
    const third = { id: 'third', body: 'New comment' }
    const mount = (initialProps: QuestionPreview) => renderHook(useReviewDraftDecisions, { initialProps })
    let hook = mount(preview)
    act(() => hook.result.current.update(new Map([['first', { status: 'dismissed' }]])))
    hook.rerender(linked)
    const edited = { status: 'accepted', body: 'Exact edit.\n\nSecond paragraph.  ' } as const
    act(() => hook.result.current.update(new Map<string, ReviewDraftDecision>([
      ['first', edited], ['second', { status: 'dismissed' }],
    ])))
    hook.unmount()
    hook = mount({ ...linked, items: [items[1]!, third] })
    expect([...hook.result.current.decisions]).toEqual([
      ['second', { status: 'dismissed' }], ['third', { status: 'pending' }],
    ])
    hook.rerender(linked)
    expect(hook.result.current.decisions.get('first')).toEqual(edited)
    hook.rerender({ ...linked, prUrl: referencedUrl })
    // A separate mount at the first target can still use the choices made there.
    hook.unmount()
    hook = mount(linked)
    expect([...hook.result.current.decisions.values()]).toEqual([edited, { status: 'dismissed' }])
    hook.rerender(preview)
    expect(hook.result.current.decisions.get('first')).toEqual({ status: 'pending' })
  })

  it('keeps an exact dismissal when a legacy draft is recovered with a generated id', () => {
    const draft = { file: 'widget.ts', line: 42, body: 'Name the default.' }
    const preview: QuestionPreview = { kind: 'review', report: 'fixture/recovery', prUrl: taskUrl, items: [draft] }
    const { result, rerender } = renderHook(useReviewDraftDecisions, { initialProps: preview })
    act(() => result.current.update(new Map([['1', { status: 'dismissed' }]])))
    const id = 'draft-11111111111111111111111111111111'
    rerender({ ...preview, recoveredItems: true, items: [{ ...draft, id }] })
    expect(result.current.decisions.get(id)).toEqual({ status: 'dismissed' })
  })

  it('keeps concurrent previews of one report independent by reviewed commit', () => {
    const preview: QuestionPreview = { kind: 'review', report: 'fixture/concurrent', prUrl: taskUrl, reviewHeadSha: 'a'.repeat(40), items }
    const nextPreview: QuestionPreview = { ...preview, reviewHeadSha: 'b'.repeat(40) }
    const old = renderHook(useReviewDraftDecisions, { initialProps: preview })
    const passiveUpdate = old.result.current.update
    const edited = { status: 'accepted', body: 'Exact edit.\n\nSecond paragraph.  ' } as const
    act(() => old.result.current.update(new Map([['first', edited]])))
    const next = renderHook(useReviewDraftDecisions, { initialProps: nextPreview })
    expect(next.result.current.decisions.size).toBe(0)
    act(() => next.result.current.update(new Map([['first', { status: 'dismissed' }]])))
    act(() => passiveUpdate(new Map([['first', { status: 'pending' }]]), true))
    expect(old.result.current.decisions.get('first')).toEqual(edited)
    expect(next.result.current.decisions.get('first')).toEqual({ status: 'dismissed' })
    expect(reviewDraftVersion(preview)).not.toBe(reviewDraftVersion(nextPreview))
    expect(reviewDraftVersion(preview)).toBe(reviewDraftVersion({ ...preview, reviewHeadSha: 'A'.repeat(40) }))

    next.rerender(preview)
    expect(next.result.current.decisions.get('first')).toEqual({ status: 'pending' })
    expect(old.result.current.decisions.get('first')).toEqual(edited)
  })

  it('keeps a legacy draft decision with its exact text after earlier drafts are removed', () => {
    const preview: QuestionPreview = {
      kind: 'review', report: 'fixture/legacy', prUrl: taskUrl, items: [{ body: 'Remove this' }, { body: 'Keep dismissed' }],
    }
    const { result, rerender } = renderHook(useReviewDraftDecisions, { initialProps: preview })
    act(() => result.current.update(new Map([['2', { status: 'dismissed' }]])))
    rerender({ ...preview, items: preview.items?.slice(1) })
    expect([...result.current.decisions]).toEqual([['1', { status: 'dismissed' }]])
  })

  it('requires an explicit keep for legacy duplicates that shift positions', () => {
    const item = { body: 'Repeated draft' }
    const preview: QuestionPreview = {
      kind: 'review', report: 'fixture/duplicates', prUrl: taskUrl, items: [{ body: 'Remove this' }, item, item],
    }
    const { result, rerender } = renderHook(useReviewDraftDecisions, { initialProps: preview })
    act(() => result.current.update(new Map([['2', { status: 'dismissed' }]])))
    expect([...result.current.decisions]).toEqual([['2', { status: 'dismissed' }]])
    rerender({ ...preview, items: [item, item] })
    expect([...result.current.decisions]).toEqual([
      ['1', { status: 'pending' }], ['2', { status: 'pending' }],
    ])
    act(() => result.current.update(new Map([['2', { status: 'accepted' }]])))
    expect([...result.current.decisions]).toEqual([
      ['1', { status: 'pending' }], ['2', { status: 'accepted' }],
    ])
  })

  it('includes distinct text and source positions for recovered drafts with the same excerpt', () => {
    const prefix = 'Shared introduction. '.repeat(8)
    const item = (id: string, suffix: string) => ({ id, file: 'widget.ts', line: 42, body: `${prefix}${suffix}` })
    const preview: QuestionPreview = {
      kind: 'review', recoveredItems: true, report: 'fixture/run',
      items: [item('first', 'Red widget'), item('second', 'Blue widget'), item('third', 'Red widget')],
    }
    const answer = formatDraftSelection(preview, new Set(['first', 'second', 'third']), 'approve', 'skip')!
    expect(answer).toMatch(/- first → .*draft 1.*Red widget/)
    expect(answer).toMatch(/- second → .*draft 2.*Blue widget/)
    expect(answer).toMatch(/- third → .*draft 3.*Red widget/)
    const selected = formatDraftSelection(preview, new Set(['second']), 'approve', 'skip')!
    expect(selected).toMatch(/- second → .*draft 2.*Blue widget/)
    expect(selected).not.toContain('Red widget')
    expect(selected).toContain('Post items: second · skip: first, third · state: approve · body: skip')
  })

  it('keeps exact dismissals through passive loads and requires a keep when decisions are evicted', () => {
    const preview: QuestionPreview = { kind: 'review', report: 'fixture/bounded', prUrl: taskUrl, items }
    const current = renderHook(useReviewDraftDecisions, { initialProps: preview })
    act(() => current.result.current.update(new Map([['first', { status: 'dismissed' }]])))
    const other = renderHook(useReviewDraftDecisions, { initialProps: { ...preview, report: 'fixture/other' } })
    for (let index = 0; index < 101; index += 1) {
      other.rerender({ ...preview, report: `fixture/observed-${index}` })
      act(() => other.result.current.update(new Map([['first', { status: 'pending' }]]), true))
    }
    expect(current.result.current.decisions.get('first')).toEqual({ status: 'dismissed' })

    for (let index = 0; index < 101; index += 1) {
      other.rerender({ ...preview, report: `fixture/chosen-${index}` })
      act(() => other.result.current.update(new Map([['first', { status: 'accepted' }]])))
    }
    expect([...current.result.current.decisions.values()]).toEqual([{ status: 'pending' }, { status: 'pending' }])
    act(() => current.result.current.update(new Map([['second', { status: 'accepted' }]])))
    expect([...current.result.current.decisions.values()]).toEqual([{ status: 'pending' }, { status: 'accepted' }])
  })
})
