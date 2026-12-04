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

  it('keeps only the current target choices through remounts and switches without edits', () => {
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
    // Visiting another target invalidates the first target even without a user edit.
    hook.unmount()
    hook = mount(linked)
    expect([...hook.result.current.decisions.values()]).toEqual([{ status: 'pending' }, { status: 'pending' }])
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

  it('ignores a stale draft update after a different target takes over the report', () => {
    const preview: QuestionPreview = { kind: 'review', report: 'fixture/stale-view', prUrl: taskUrl, items }
    const old = renderHook(useReviewDraftDecisions, { initialProps: preview })
    const staleUpdate = old.result.current.update
    const next = renderHook(useReviewDraftDecisions, { initialProps: { ...preview, prUrl: referencedUrl } })
    act(() => next.result.current.update(new Map([['first', { status: 'dismissed' }]])))
    act(() => staleUpdate(new Map([['first', { status: 'accepted', body: 'Old edit' }]])))
    expect(old.result.current.decisions.get('first')).toEqual({ status: 'pending' })
    expect(next.result.current.decisions.get('first')).toEqual({ status: 'dismissed' })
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
})
