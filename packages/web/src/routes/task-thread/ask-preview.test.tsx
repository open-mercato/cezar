import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { parsePreviewKept, parseReviewThreadSelection, type QuestionPreview, type QuestionReviewState } from '@open-mercato/cezar-api-client'

import { AskForm } from './ask-card'
import { hunkFile, severitySummary } from './ask-preview'
import { resetAskSelections } from './ask-selections'
import { resetPublishRevise } from './publish-revise'
import { useReviewDraftDecisions } from './review-draft-decisions'
import { reduceThread } from './thread-state'

const PREVIEW: QuestionPreview = {
  kind: 'review',
  summary: 'Two real bugs and a nit in the checkout step.',
  recommendation: { state: 'comment', reason: 'The bugs need fixes, but nothing merged is at risk.' },
  items: [
    { file: 'src/checkout.ts', line: 42, body: 'Off by one: the last item is dropped.', hunk: '@@ -40,3 +40,3 @@\n-for (i < n - 1)\n+for (i < n)', severity: 'important' },
    { file: 'src/cart.ts', line: 7, body: 'Rename `x` to `count`.', severity: 'nit' },
    { file: 'src/api.ts', line: 90, body: 'Missing await on save().' },
  ],
  prUrl: 'https://github.com/o/r/pull/466',
  report: 'alpha/run1',
}
const QUESTIONS = [{ header: '466 POST', question: 'How should the re-review drafts go on the PR?', options: [{ label: 'Comment only, inline (recommended)' }, { label: 'Approve with inline comments' }, { label: 'Don’t post' }] }]

let send: ReturnType<typeof vi.fn<(text: string) => Promise<string | undefined>>>
beforeEach(() => {
  send = vi.fn(async () => undefined)
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
})
afterEach(() => {
  cleanup()
  resetAskSelections()
  resetPublishRevise()
  vi.unstubAllGlobals()
})

function form(preview: QuestionPreview | undefined, revise?: { askId: string; send: (text: string) => Promise<unknown> }, requestId = 'a1') {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AskForm ask={{ id: requestId, questions: QUESTIONS, ...(preview ? { preview } : {}) }} ownerId="run1" delivery={{ mode: 'live', isPending: false, send }} asker="The agent is asking" versionKey="run1:review-466" revise={revise} />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

let client = new QueryClient()
function mount(preview: QuestionPreview | undefined, revise?: { askId: string; send: (text: string) => Promise<unknown> }) {
  client = new QueryClient()
  return render(form(preview, revise))
}

const section = () => document.querySelector('[data-slot="ask-preview"]') as HTMLElement

it('posts only the selected GitHub threads directly from the labeled review button', async () => {
  const headSha = 'a'.repeat(40)
  const makeThread = (id: string, body: string) => ({
    id, path: 'src/checkout.ts', line: 42, originalLine: 30, side: 'RIGHT', outdated: false, resolved: false, canResolve: true,
    comments: [{ author: 'reviewer', fromPrAuthor: false, body }, { author: 'author', fromPrAuthor: true, body: 'Added the check.' }],
    moreReplies: false,
  })
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    available: true, prUrl: PREVIEW.prUrl, headSha,
    threads: [makeThread('PRRT_first', 'Check the timeout.'), makeThread('PRRT_second', 'Check the result.')],
  })))
  mount({ kind: 'review', report: PREVIEW.report, prUrl: PREVIEW.prUrl })
  const [first, second] = await screen.findAllByRole('checkbox', { name: 'Resolve after posting' })
  expect((first as HTMLInputElement).checked).toBe(false)
  expect((second as HTMLInputElement).checked).toBe(false)
  fireEvent.click(first!)
  fireEvent.click(screen.getByRole('radio', { name: 'Approve' }))
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Approve, no comments · resolve 1 thread' }))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  const posting = screen.getByRole('button', { name: 'Posting…' })
  expect((posting as HTMLButtonElement).disabled).toBe(true)
  const selected = within(screen.getByRole('region', { name: 'Threads to resolve after posting' }))
  expect(selected.getByText('Check the timeout.')).toBeTruthy()
  expect(selected.queryByText('Check the result.')).toBeNull()
  expect(send).toHaveBeenCalledOnce()
  const answer = send.mock.calls[0]![0]
  expect(parsePreviewKept(answer)).toMatchObject({ kept: [], state: 'approve', body: 'skip' })
  expect(parseReviewThreadSelection(answer)).toEqual({ report: PREVIEW.report, prUrl: PREVIEW.prUrl, headSha, ids: ['PRRT_first'] })
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Posting…' })).toBeNull())
})

describe('a publishing question shows what it would post', () => {
  it('shows the count, summary, recommendation and its reason, and links to the PR diff and the report', () => {
    mount(PREVIEW)
    expect(within(section()).getByText('3 comments')).toBeTruthy()
    expect(section().querySelector('[data-slot="ask-preview-summary"]')?.textContent).toBe(PREVIEW.summary)
    expect(section().querySelector('[data-slot="ask-preview-recommendation"]')?.textContent).toBe('Recommended: Comment — The bugs need fixes, but nothing merged is at risk.')
    expect(within(section()).getByRole('link', { name: /PR diff/ }).getAttribute('href')).toBe('https://github.com/o/r/pull/466/files')
    expect(within(section()).getByRole('link', { name: 'Review report' }).getAttribute('href')).toBe('/p/alpha/tasks/run1/chat')
  })

  it('lists each item with file:line, its exact text, its severity, and the hunk collapsed', async () => {
    mount(PREVIEW)
    const items = [...section().querySelectorAll('[data-slot="ask-preview-item"]')] as HTMLElement[]
    expect(items).toHaveLength(3)
    expect(items.map((item) => item.querySelector('[data-slot="ask-preview-where"]')?.textContent)).toEqual(['src/checkout.ts:42', 'src/cart.ts:7', 'src/api.ts:90'])
    expect(items[0]!.querySelector('[data-slot="ask-preview-text"]')?.textContent).toBe('Off by one: the last item is dropped.')
    expect(items.map((item) => item.querySelector('[data-slot="ask-preview-severity"]')?.textContent ?? null)).toEqual(['important', 'nit', null])
    const hunk = items[0]!.querySelector('details[data-slot="ask-preview-hunk"]') as HTMLDetailsElement
    expect(hunk.open).toBe(false)
    // The Changes tab's renderer: a removed and an added row, each with its own tint and gutter.
    await waitFor(() => expect(hunk.querySelector('.bg-diff-add')).not.toBeNull())
    expect(hunk.querySelector('.bg-diff-del')?.textContent).toContain('for (i < n - 1)')
    expect(hunk.querySelector('.bg-diff-add')?.textContent).toContain('for (i < n)')
    expect(items[1]!.querySelector('[data-slot="ask-preview-hunk"]')).toBeNull()
  })

  it('a skipped item leaves the answer: the chosen option acts on the kept subset', () => {
    mount(PREVIEW)
    const boxes = [...section().querySelectorAll('[data-slot="ask-preview-keep"]')] as HTMLInputElement[]
    fireEvent.click(boxes[1]!)
    expect(boxes[1]!.checked).toBe(false)
    expect(within(section()).getByText('2 of 3 comments kept')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Comment with 2 comments' }))
    expect(send).toHaveBeenCalledWith('466 POST: Post selected\nPost items: 1, 3 · skip: 2 · state: comment · body: skip')
  })

  it('dims an unselected draft without striking it through, so it stays readable', () => {
    mount(PREVIEW)
    const boxes = [...section().querySelectorAll('[data-slot="ask-preview-keep"]')] as HTMLInputElement[]
    fireEvent.click(boxes[1]!)
    const items = [...section().querySelectorAll('[data-slot="ask-preview-item"]')] as HTMLElement[]
    const skipped = items[1]!.querySelector('[data-slot="ask-preview-text"]') as HTMLElement
    expect(items[1]!.dataset.kept).toBe('false')
    expect(skipped.className).not.toContain('line-through')
    expect(skipped.className).toContain('text-muted-foreground')
    expect(items[1]!.className).not.toContain('opacity-')
    expect(items[0]!.querySelector('[data-slot="ask-preview-text"]')?.className).not.toContain('text-muted-foreground')
  })

  it('a skip survives the row unmounting (a virtualized thread, #1247)', () => {
    mount(PREVIEW)
    fireEvent.click(section().querySelectorAll('[data-slot="ask-preview-keep"]')[1]!)
    cleanup()
    mount(PREVIEW)
    expect((section().querySelectorAll('[data-slot="ask-preview-keep"]')[1] as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Comment with 2 comments' }))
    expect(send).toHaveBeenLastCalledWith('466 POST: Post selected\nPost items: 1, 3 · skip: 2 · state: comment · body: skip')
  })

  it('explains a changed review target and opens its cleared selections for review', () => {
    const original = {
      kind: 'review', report: 'fixture/changed-target', prUrl: 'https://github.com/fixture/widget/pull/42',
      body: 'Review summary', items: [{ body: 'Name the default.' }, { body: 'Cover the empty result.' }],
    } satisfies QuestionPreview
    const moved = { ...original, prUrl: 'https://github.com/fixture/widget/pull/43' }
    const controls = () => within(screen.getByRole('group', { name: 'What to include' })).getAllByRole<HTMLInputElement>('checkbox')
    const hint = 'The review target changed, so your selections were cleared.'

    const { rerender } = mount(original)
    expect(controls().map((box) => box.checked)).toEqual([true, true, true])
    expect(screen.queryByText(hint)).toBeNull()
    rerender(form(moved, undefined, 'replacement'))
    expect(controls().map((box) => box.checked)).toEqual([false, false, false])
    expect(screen.getByText(hint).getAttribute('role')).toBe('status')
    fireEvent.click(screen.getByRole('button', { name: /What would be posted/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Review selections' }))
    expect(document.activeElement).toBe(controls()[0])
    expect(controls().map((box) => box.checked)).toEqual([false, false, false])
    expect(send).not.toHaveBeenCalled()

    cleanup()
    mount(moved)
    expect(screen.getByText(hint)).toBeTruthy()
    fireEvent.click(controls()[1]!)
    expect(screen.queryByText(hint)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Comment with 1 comment' }))
    expect(parsePreviewKept(send.mock.lastCall![0])).toEqual({ kept: ['1'], skipped: ['2'], body: 'skip', state: 'comment' })
  })

  it('starts a new card with normal defaults when another view has choices for a different commit', () => {
    const original = {
      kind: 'review', report: 'fixture/other-preview', prUrl: 'https://github.com/fixture/widget/pull/42',
      reviewHeadSha: 'a'.repeat(40), body: 'Review summary', items: [{ body: 'Name the default.' }, { body: 'Cover the empty result.' }],
    } satisfies QuestionPreview
    const prior = renderHook(useReviewDraftDecisions, { initialProps: original })
    act(() => prior.result.current.update(new Map([['1', { status: 'dismissed' }]])))
    mount({ ...original, reviewHeadSha: 'b'.repeat(40) })

    const controls = within(screen.getByRole('group', { name: 'What to include' })).getAllByRole<HTMLInputElement>('checkbox')
    expect(controls.map((box) => box.checked)).toEqual([true, true, true])
    expect(screen.queryByText(/your selections were cleared/)).toBeNull()
    fireEvent.click(controls[2]!)
    expect(prior.result.current.decisions.get('1')).toEqual({ status: 'dismissed' })
    fireEvent.click(screen.getByRole('button', { name: 'Comment with summary and 1 comment' }))
    expect(parsePreviewKept(send.mock.lastCall![0])).toMatchObject({ kept: ['1'], skipped: ['2'], body: 'keep' })
  })

  it('keeps discard available after a target change and does not restore old keeps after recovery', () => {
    const first = { file: 'widget.ts', line: 42, body: 'Name the default.' }
    const second = { file: 'widget.ts', line: 43, body: 'Cover the empty result.' }
    const original = { kind: 'review', report: 'fixture/recovered-selection', body: 'Review summary', items: [first, second] } satisfies QuestionPreview
    const moved = { ...original, prUrl: 'https://github.com/fixture/widget/pull/43' }
    const controls = () => within(screen.getByRole('group', { name: 'What to include' })).getAllByRole<HTMLInputElement>('checkbox')
    const { rerender } = mount(original)
    fireEvent.click(controls()[2]!)
    rerender(form(moved))
    expect(controls().map((box) => box.checked)).toEqual([false, false, false])
    fireEvent.click(controls()[1]!)

    const recovered = { ...moved, recoveredItems: true, items: [
      { ...second, id: 'draft-22222222222222222222222222222222' },
      { ...first, id: 'draft-11111111111111111111111111111111' },
    ] } satisfies QuestionPreview
    rerender(form(recovered))
    expect(controls().map((box) => box.checked)).toEqual([false, false, true])
    rerender(form(original))
    expect(controls().map((box) => box.checked)).toEqual([false, false, false])
    fireEvent.click(screen.getByRole('button', { name: 'Discard review (post nothing)' }))
    expect(send).toHaveBeenCalledExactlyOnceWith('466 POST: Don’t post. Publish nothing; keep the drafts local.')
  })

  it('sends the kept recovered draft with its exact location and identity after a reorder', () => {
    const restore = { id: 'draft-11111111111111111111111111111111', file: 'src/checkout.ts', line: 42, body: 'Restore the saved value.' }
    const check = { ...restore, id: 'draft-22222222222222222222222222222222', body: 'Check the saved value first.' }
    mount({ ...PREVIEW, recoveredItems: true, items: [restore, check] })
    fireEvent.click(section().querySelectorAll('[data-slot="ask-preview-keep"]')[1]!)
    cleanup()
    mount({ ...PREVIEW, recoveredItems: true, items: [check, restore] })
    fireEvent.click(screen.getByRole('button', { name: 'Comment with 1 comment' }))

    const answer = send.mock.lastCall![0]
    expect(parsePreviewKept(answer)).toEqual({ kept: [restore.id], skipped: [check.id], state: 'comment', body: 'skip' })
    expect(answer).toContain(`${restore.id} → "src/checkout.ts:42", body "Restore the saved value."`)
    expect(answer).not.toContain(check.body)
    expect(answer).toContain('If an ID cannot be matched exactly, ask for a fresh preview before posting.')
    expect(answer.endsWith(`Post items: ${restore.id} · skip: ${check.id} · state: comment · body: skip`)).toBe(true)
  })

  it('keeps every item by default, and asking for more info decides nothing', () => {
    // A review card asks for more through Revise; a plain drafts card keeps Need more info.
    mount({ ...PREVIEW, kind: 'comment', recommendation: undefined })
    fireEvent.click(screen.getByRole('button', { name: 'Need more info' }))
    expect(send).toHaveBeenLastCalledWith(expect.not.stringContaining('Post items:'))
    cleanup()
    mount(PREVIEW)
    fireEvent.click(screen.getByRole('button', { name: 'Comment with 3 comments' }))
    expect(send).toHaveBeenLastCalledWith('466 POST: Post selected\nPost items: 1, 2, 3 · state: comment · body: skip')
  })

  it('names the PR chip by the question alone, never the details under it', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <AskForm ownerId="chip-details" asker="The agent" delivery={{ mode: 'live', isPending: false, send: vi.fn() }} ask={{
            id: 'chip-details', preview: PREVIEW,
            questions: [{ header: 'Publish', question: 'Post the\nwidget review?\n---\nTwo sample comments.', options: [{ label: 'Post' }] }],
          }} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const label = document.querySelector('[data-slot="pr-chip"]')?.getAttribute('aria-label')
    expect(label).toContain('for Post the widget review?')
    expect(label).not.toContain('sample comments')
  })

  it('an old card without a preview renders and answers as before', () => {
    mount(undefined)
    expect(section()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Don’t post' }))
    expect(send).toHaveBeenCalledWith('466 POST: Don’t post')
  })

  it('a body-only preview (a PR body, a release note) shows the exact text', () => {
    mount({ kind: 'pr-body', body: '## Summary\nFixes the cart.' })
    expect(section().querySelector('[data-slot="ask-preview-body"]')?.textContent).toBe('## Summary\nFixes the cart.')
    expect(screen.queryByRole('checkbox', { name: 'Post review summary' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Comment only, inline (recommended)' }))
    expect(send).toHaveBeenCalledWith('466 POST: Comment only, inline (recommended)')
  })

  it('can skip the review body independently of the inline comments and review state', () => {
    mount({ ...PREVIEW, body: 'Two bugs, details inline.' })
    const body = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Post review summary' })
    expect(body.checked).toBe(true)
    fireEvent.click(body)
    fireEvent.click(section().querySelectorAll('[data-slot="ask-preview-keep"]')[1]!)
    fireEvent.click(screen.getByRole('radio', { name: 'Request changes' }))
    fireEvent.click(screen.getByRole('button', { name: 'Request changes with 2 comments' }))
    expect(send).toHaveBeenCalledWith('466 POST: Post selected\nPost items: 1, 3 · skip: 2 · state: request-changes · body: skip')
  })

  it('approves a review with only a body and can skip the body explicitly', () => {
    mount({ kind: 'review', body: 'Ready to merge.' })
    const post = screen.getByRole<HTMLButtonElement>('button', { name: 'Comment with summary' })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Post review summary' }))
    expect(post.disabled).toBe(true)
    expect(post.textContent).toBe('Comment')
    fireEvent.click(screen.getByRole('radio', { name: 'Approve' }))
    expect(post.disabled).toBe(false)
    expect(post.textContent).toBe('Approve, no comments')
    fireEvent.click(post)
    expect(send).toHaveBeenCalledWith('466 POST: Post selected\nPost items: none · state: approve · body: skip')
  })

  it('keeps the body of a review with no inline comments by default', () => {
    mount({ kind: 'review', body: 'Ready to merge.' })
    fireEvent.click(screen.getByRole('button', { name: 'Comment with summary' }))
    expect(send).toHaveBeenCalledWith('466 POST: Post selected\nPost items: none · state: comment · body: keep')
  })
})

describe('the task thread keeps the ask.requested preview', () => {
  it('reduces it onto the card', () => {
    const thread = reduceThread([
      { seq: 1, ts: '2026-12-01T10:00:00.000Z', type: 'ask.requested', requestId: 'q1', questions: QUESTIONS, preview: PREVIEW },
    ] as never)
    const ask = thread.turns.flatMap((turn) => turn.items).find((entry) => entry.kind === 'ask')
    expect(ask).toMatchObject({ kind: 'ask', id: 'q1', preview: PREVIEW })
  })
})

describe('the drafts fold to one line', () => {
  it('opens in full, folds to the severity counts, and a tick survives folding', () => {
    mount(PREVIEW)
    expect(section().dataset.collapsed).toBe('false')
    fireEvent.click(section().querySelectorAll('[data-slot="ask-preview-keep"]')[1]!)
    fireEvent.click(within(section()).getByRole('button', { name: /What would be posted/ }))
    expect(section().dataset.collapsed).toBe('true')
    expect(section().querySelector('[data-slot="ask-preview-items"]')).toBeNull()
    expect(section().querySelector('[data-slot="ask-preview-fold-summary"]')?.textContent).toBe('3 comments · 1 important · 1 nit')
    expect(section().querySelector('[data-slot="ask-preview-kept"]')?.textContent).toBe('2 of 3 kept')
    // The actions stay where they are while the drafts are folded.
    expect(screen.getByRole('button', { name: 'Comment with 2 comments' })).toBeTruthy()
    fireEvent.click(within(section()).getByRole('button', { name: /What would be posted/ }))
    expect((section().querySelectorAll('[data-slot="ask-preview-keep"]')[1] as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Comment with 2 comments' }))
    expect(send).toHaveBeenCalledWith(expect.stringContaining('Post items: 1, 3 · skip: 2'))
  })

  it('counts severities in the 466 shape, nouns plural and adjectives not', () => {
    const items = [{ severity: 'important' }, { severity: 'important' }, { severity: 'nit' }, { severity: 'nit' }, { severity: 'nit' }]
    expect(severitySummary(items)).toBe('5 comments · 2 important · 3 nits')
    expect(severitySummary([{}])).toBe('1 comment')
  })
})

describe('the publish actions sit in a sticky footer', () => {
  it('after every draft, holding the publish action, discard and review state', () => {
    mount({ ...PREVIEW, items: Array.from({ length: 12 }, (_, index) => ({ file: `f${index}.ts`, line: index + 1, body: `Draft ${index + 1}` })) })
    const footer = document.querySelector('[data-slot="ask-publish-footer"]') as HTMLElement
    expect(footer.className).toContain('sticky')
    expect(footer.className).toContain('-bottom-2.5')
    const items = section().querySelectorAll('[data-slot="ask-preview-item"]')
    expect(items).toHaveLength(12)
    expect(items[11]!.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(footer).getByRole('button', { name: 'Comment with 12 comments' })).toBeTruthy()
    expect(within(footer).getByRole('button', { name: 'Discard review (post nothing)' })).toBeTruthy()
    expect(within(footer).getByRole('radiogroup', { name: 'Review state' })).toBeTruthy()
  })
})

describe('on a phone a publishing card is the same card', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 767px)', media: query, addEventListener: () => {}, removeEventListener: () => {} }))
  })

  it('drafts open with the fold, actions in the sticky footer after them', () => {
    mount(PREVIEW)
    expect(section().dataset.collapsed).toBe('false')
    const footer = document.querySelector('[data-slot="ask-publish-footer"]') as HTMLElement
    expect(section().compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(within(section()).getByRole('button', { name: /What would be posted/ }))
    expect(section().querySelector('[data-slot="ask-preview-fold-summary"]')?.textContent).toBe('3 comments · 1 important · 1 nit')
  })
})

describe('a draft header on a phone', () => {
  const LONG = 'src/Fixes/SEC2024a1b2/AuthContextCompilerPass.php'
  const header = () => section().querySelector('[data-slot="ask-preview-item-header"]') as HTMLElement

  it('keeps Post, severity and a worded Revise on one row and puts the middle-truncated path on its own row below', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 767px)', media: query, addEventListener: () => {}, removeEventListener: () => {} }))
    mount({ ...PREVIEW, items: [{ file: LONG, line: 39, body: 'x', severity: 'important' }] }, { askId: 'review-466', send: vi.fn(async () => undefined) })
    expect(header().className).toContain('flex-nowrap')
    expect(header().querySelector('[data-slot="ask-preview-where"]')).toBeNull()
    const row = section().querySelector('[data-slot="ask-preview-where-row"]') as HTMLElement
    expect(header().compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const where = row.querySelector('[data-slot="ask-preview-where"]') as HTMLElement
    expect(where.dataset.truncate).toBe('middle')
    expect(where.title).toBe(`${LONG}:39`)
    expect(where.textContent).toBe(`${LONG}:39`)
    // The directories truncate in the middle; the file name and :line stay in sight.
    expect(where.querySelector('[data-slot="ask-preview-where-head"]')?.textContent).toBe('src/Fixes/SEC2024a1b2/')
    const tail = where.querySelector('[data-slot="ask-preview-where-tail"]') as HTMLElement
    expect(tail.textContent).toBe('AuthContextCompilerPass.php:39')
    expect(tail.className).toContain('[direction:rtl]')
    const revise = within(header()).getByRole('button', { name: 'Revise item 1' })
    expect(revise.textContent).toBe('Revise')
    expect(revise.className).toContain('whitespace-nowrap')
    expect(revise.className).toContain('shrink-0')
  })

  it('keeps the path compact and shows a worded Revise on desktop', () => {
    mount({ ...PREVIEW, items: [{ file: LONG, line: 39, body: 'x', severity: 'important' }] }, { askId: 'review-466', send: vi.fn(async () => undefined) })
    expect(header().className).toContain('flex-nowrap')
    const where = header().querySelector('[data-slot="ask-preview-where"]') as HTMLElement
    expect(where.dataset.truncate).toBe('middle')
    expect(where.title).toBe(`${LONG}:39`)
    expect(within(header()).getByRole('button', { name: 'Revise item 1' }).textContent).toBe('Revise')
  })
})

describe('a bare hunk', () => {
  it('gets an @@ header at the item line so every row renders', () => {
    expect(hunkFile('-a\n+b\n c', 'x.ts', 12)).toEqual({ path: 'x.ts', status: 'modified', adds: 1, dels: 1, patch: '@@ -12,2 +12,2 @@\n-a\n+b\n c' })
    expect(hunkFile('@@ -1 +1 @@\n-a\n+b', undefined, undefined).patch).toBe('@@ -1 +1 @@\n-a\n+b')
  })
})

describe('a publishing card answers with fixed actions', () => {
  it('replaces the task-written options with a publish action, discard and the review state, without Other… or Need more info', () => {
    mount(PREVIEW)
    for (const label of ['Comment only, inline (recommended)', 'Approve with inline comments']) {
      expect(screen.queryByRole('button', { name: label })).toBeNull()
    }
    expect(document.querySelectorAll('[data-slot="ask-choice"]')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Comment with 3 comments' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Discard review (post nothing)' }).dataset.slot).toBe('ask-dont-post')
    // The reply field answers in words and Revise asks for more (#2818).
    expect(screen.queryByRole('button', { name: 'Other…' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Need more info' })).toBeNull()
    // The header chip gives way to the pull request's own chip.
    expect(document.querySelector('[data-slot="ask-header"]')).toBeNull()
    expect(screen.getByRole('link', { name: /pull request/i }).getAttribute('href')).toBe('https://github.com/o/r/pull/466')
    const group = screen.getByRole('radiogroup', { name: 'Review state' })
    expect(within(group).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['Comment', 'Approve', 'Request changes'])
    // Preset to the recommendation.
    expect(within(group).getByRole('radio', { name: 'Comment' }).getAttribute('aria-checked')).toBe('true')
  })

  it('the review state moves with the arrow keys and rides the answer', () => {
    mount(PREVIEW)
    const group = screen.getByRole('radiogroup', { name: 'Review state' })
    fireEvent.keyDown(within(group).getByRole('radio', { name: 'Comment' }), { key: 'ArrowRight' })
    expect(within(group).getByRole('radio', { name: 'Approve' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(section().querySelectorAll('[data-slot="ask-preview-keep"]')[1]!)
    fireEvent.click(screen.getByRole('button', { name: 'Approve with 2 comments' }))
    expect(send).toHaveBeenCalledWith('466 POST: Post selected\nPost items: 1, 3 · skip: 2 · state: approve · body: skip')
  })

  const states = [
    { state: 'comment', radio: 'Comment', labels: ['Comment', 'Comment with summary', 'Comment with 2 comments', 'Comment with summary and 2 comments'] },
    { state: 'approve', radio: 'Approve', labels: ['Approve, no comments', 'Approve with summary', 'Approve with 2 comments', 'Approve with summary and 2 comments'] },
    { state: 'request-changes', radio: 'Request changes', labels: ['Request changes', 'Request changes with summary', 'Request changes with 2 comments', 'Request changes with summary and 2 comments'] },
  ] satisfies Array<{ state: QuestionReviewState; radio: string; labels: string[] }>
  const contents = [
    { name: 'nothing', summary: false, inline: false },
    { name: 'summary only', summary: true, inline: false },
    { name: 'comments only', summary: false, inline: true },
    { name: 'summary and comments', summary: true, inline: true },
  ]
  const preview = { ...PREVIEW, body: 'Two fixes verified.', items: [{ id: 'first', body: 'First draft.' }, { id: 'second', body: 'Second draft.' }] }
  const invalidHint = 'Select the review summary or a comment to submit this review.'

  it.each(states.flatMap(({ state, radio, labels }) => contents.map((content, index) => ({ state, radio, ...content, label: labels[index]! }))))(
    '$radio with $name labels the action and sends only the selected content when valid',
    ({ state, radio, summary, inline, label }) => {
      mount(preview)
      const inclusion = screen.getByRole('group', { name: 'What to include' })
      const summaryBox = within(inclusion).getByRole<HTMLInputElement>('checkbox', { name: 'Post review summary' })
      const itemBoxes = within(inclusion).getAllByRole<HTMLInputElement>('checkbox', { name: /^Post$/ })
      const stateGroup = screen.getByRole('radiogroup', { name: 'Review state' })
      expect(inclusion.contains(stateGroup)).toBe(false)
      expect(screen.getByRole('button', { name: 'Comment with summary and 2 comments' })).toBeTruthy()
      fireEvent.click(within(stateGroup).getByRole('radio', { name: radio }))
      if (!summary) fireEvent.click(summaryBox)
      if (!inline) for (const item of itemBoxes) fireEvent.click(item)
      expect(summaryBox.checked).toBe(summary)
      expect(itemBoxes.map((item) => item.checked)).toEqual([inline, inline])

      const post = screen.getByRole<HTMLButtonElement>('button', { name: label })
      const invalid = state !== 'approve' && !summary && !inline
      expect(post.disabled).toBe(invalid)
      fireEvent.click(post)
      if (invalid) {
        expect(screen.getByText(invalidHint).id).toBe(post.getAttribute('aria-describedby'))
        expect(send).not.toHaveBeenCalled()
        return
      }

      expect(screen.queryByText(invalidHint)).toBeNull()
      const items = inline ? 'first, second' : 'none · skip: first, second'
      const body = summary ? 'keep' : 'skip'
      const answer = `466 POST: Post selected\nPost items: ${items} · state: ${state} · body: ${body}`
      expect(send).toHaveBeenCalledExactlyOnceWith(answer)
      expect(parsePreviewKept(answer)).toEqual({ kept: inline ? ['first', 'second'] : [], skipped: inline ? [] : ['first', 'second'], state, body })
    },
  )

  it('Select all and Select none change every checkbox without changing the state or sending', () => {
    mount(preview)
    const inclusion = screen.getByRole('group', { name: 'What to include' })
    const boxes = within(inclusion).getAllByRole<HTMLInputElement>('checkbox')
    fireEvent.click(screen.getByRole('radio', { name: 'Approve' }))
    fireEvent.click(within(inclusion).getByRole('button', { name: 'Select none' }))
    expect(boxes.map((box) => box.checked)).toEqual([false, false, false])
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Approve, no comments' }).disabled).toBe(false)
    fireEvent.click(boxes[1]!)
    expect(screen.getByRole('button', { name: 'Approve with 1 comment' })).toBeTruthy()
    fireEvent.click(boxes[0]!)
    expect(screen.getByRole('button', { name: 'Approve with summary and 1 comment' })).toBeTruthy()
    fireEvent.click(within(inclusion).getByRole('button', { name: 'Select all' }))
    expect(boxes.map((box) => box.checked)).toEqual([true, true, true])
    expect(screen.getByRole('button', { name: 'Approve with summary and 2 comments' })).toBeTruthy()
    expect(send).not.toHaveBeenCalled()
  })

  it.each(states)('discard sends no posting selection with $radio selected', ({ radio }) => {
    mount(preview)
    fireEvent.click(screen.getByRole('radio', { name: radio }))
    fireEvent.click(screen.getByRole('button', { name: 'Discard review (post nothing)' }))
    expect(send).toHaveBeenCalledExactlyOnceWith('466 POST: Don’t post. Publish nothing; keep the drafts local.')
    expect(parsePreviewKept(send.mock.lastCall![0])).toBeUndefined()
  })

  it('shows a discard failure at the action and keeps Discard available for retry', async () => {
    send.mockResolvedValueOnce('The review is still open. Try again.')
    mount(preview)
    const discard = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Discard review (post nothing)' })
    fireEvent.click(discard())
    expect((await screen.findByText('The review is still open. Try again.')).getAttribute('role')).toBe('alert')
    expect(discard().disabled).toBe(false)
  })

  it('an Other reply on a plain drafts card carries the drafts it keeps', () => {
    mount({ ...preview, kind: 'comment', recommendation: undefined })
    fireEvent.click(screen.getByRole('button', { name: 'Other…' }))
    fireEvent.change(screen.getByRole('textbox', { name: /Your own answer/ }), { target: { value: 'Hold this until tomorrow.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }))
    expect(send).toHaveBeenCalledExactlyOnceWith('466 POST: Hold this until tomorrow.\nPost items: first, second')
  })

  it('does not count the preview description or a blank body as selected review content', () => {
    mount({ ...PREVIEW, body: '  \n' })
    expect(screen.queryByRole('checkbox', { name: 'Post review summary' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Select none' }))
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Comment' }).disabled).toBe(true)
    expect(screen.getByText(invalidHint)).toBeTruthy()
  })
})

describe('revising the drafts', () => {
  it('revises only the body on the same card and keeps the user’s picks across request ids', async () => {
    const revise = { askId: 'review-466', send: vi.fn(async (_text: string) => undefined) }
    const preview = { ...PREVIEW, body: 'Two bugs, details inline.', items: [{ id: 'review-body', body: 'An inline item.' }, ...PREVIEW.items!.slice(1)] }
    const view = mount(preview, revise)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Post review summary' }))
    fireEvent.click(section().querySelectorAll('[data-slot="ask-preview-keep"]')[1]!)
    fireEvent.click(screen.getByRole('radio', { name: 'Request changes' }))
    fireEvent.click(screen.getByRole('button', { name: 'Revise review body' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'What should change in the review body' }), { target: { value: 'Describe the checkout bug.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask for a revision' }))
    expect(await screen.findByText('Revising…')).toBeTruthy()
    const request = revise.send.mock.lastCall![0]
    expect(request).toContain('SAME card id "review-466"')
    expect(request).toContain('- Review body (preview.body): Describe the checkout bug.')
    expect(request).not.toContain('- Item review-body')
    expect(send).not.toHaveBeenCalled()

    view.rerender(form({ ...preview, body: 'Checkout drops the last item.' }, revise, 'a2'))
    expect(screen.queryByText('Revising…')).toBeNull()
    expect(document.querySelectorAll('[data-slot="ask-card"]')).toHaveLength(1)
    expect(section().querySelector('[data-slot="ask-preview-body"]')?.textContent).toBe('Checkout drops the last item.')
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Post review summary' }).checked).toBe(false)
    expect([...section().querySelectorAll<HTMLInputElement>('[data-slot="ask-preview-keep"]')].map((box) => box.checked)).toEqual([true, false, true])
    fireEvent.click(screen.getByRole('button', { name: 'Request changes with 2 comments' }))
    expect(send).toHaveBeenCalledWith('466 POST: Post selected\nPost items: review-body, 3 · skip: 2 · state: request-changes · body: skip')
  })

  it('can request a revision for a review with no inline comments', async () => {
    const revise = { askId: 'review-466', send: vi.fn(async (_text: string) => undefined) }
    mount({ kind: 'review', body: 'Ready to merge.' }, revise)
    fireEvent.click(screen.getByRole('button', { name: 'Revise review body' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'What should change in the review body' }), { target: { value: 'Say what passed.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask for a revision' }))
    expect(await screen.findByText('Revising…')).toBeTruthy()
    expect(revise.send).toHaveBeenCalledWith(expect.stringContaining('- Review body (preview.body): Say what passed.'))
    expect(send).not.toHaveBeenCalled()
  })

  it('sends the card id, the item numbers and the notes, then shows a calm Revising… that survives leaving', async () => {
    const revise = vi.fn(async () => undefined)
    mount(PREVIEW, { askId: 'review-466', send: revise })
    fireEvent.click(screen.getByRole('button', { name: 'Revise item 2' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'What should change in item 2' }), { target: { value: 'Drop the rename, keep it.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Redo drafts' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'A revision note for all drafts' }), { target: { value: 'Shorter, please.' } })
    fireEvent.click(screen.getByRole('button', { name: /Ask for a revision \(2 notes\)/ }))
    await waitFor(() => expect(revise).toHaveBeenCalledTimes(1))
    const text = (revise.mock.calls[0] as unknown as [string])[0]
    expect(text).toContain('card id "review-466"')
    expect(text).toContain('SAME card id "review-466"')
    expect(text).toContain('- Item 2 (src/cart.ts:7): Drop the rename, keep it.')
    expect(text).toContain('- All items: Shorter, please.')
    expect(text).toContain('Change only what these notes ask')
    expect(await screen.findByText('Revising…')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'What should change in item 2' })).toBeNull()
    // Nothing else is locked.
    expect((screen.getByRole('button', { name: 'Comment with 3 comments' }) as HTMLButtonElement).disabled).toBe(false)
    cleanup()
    mount(PREVIEW, { askId: 'review-466', send: revise })
    expect(screen.getByText('Revising…')).toBeTruthy()
  })

  it('a new preview on the same card id replaces the card in place, and v1 stays reachable read-only', async () => {
    const revise = vi.fn(async () => undefined)
    const view = mount(PREVIEW, { askId: 'review-466', send: revise })
    fireEvent.click(screen.getByRole('button', { name: 'Revise item 1' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'What should change in item 1' }), { target: { value: 'Name the line.' } })
    fireEvent.click(screen.getByRole('button', { name: /Ask for a revision/ }))
    expect(await screen.findByText('Revising…')).toBeTruthy()
    const v2: QuestionPreview = { ...PREVIEW, items: [{ ...PREVIEW.items![0]!, body: 'Off by one on line 42: the last item is dropped.' }, ...PREVIEW.items!.slice(1)] }
    view.rerender(form(v2, { askId: 'review-466', send: revise }))
    expect(screen.queryByText('Revising…')).toBeNull()
    expect(document.querySelectorAll('[data-slot="ask-card"]')).toHaveLength(1)
    expect(section().querySelector('[data-slot="ask-preview-text"]')?.textContent).toBe('Off by one on line 42: the last item is dropped.')
    const versions = within(section()).getAllByRole('button', { name: /^v\d$/ })
    expect(versions.map((button) => button.textContent)).toEqual(['v1', 'v2'])
    expect(versions[1]!.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(versions[0]!)
    expect(section().querySelector('[data-slot="ask-preview-older"]')?.textContent).toBe('Earlier version · read only')
    expect(section().querySelector('[data-slot="ask-preview-text"]')?.textContent).toBe('Off by one: the last item is dropped.')
    expect([...section().querySelectorAll<HTMLInputElement>('[data-slot="ask-preview-keep"]')].every((box) => box.disabled)).toBe(true)
    expect(within(section()).queryByRole('button', { name: /Revise/ })).toBeNull()
    const post = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Comment with 3 comments' })
    expect(post().disabled).toBe(true)
    fireEvent.click(post())
    expect(send).not.toHaveBeenCalled()
    fireEvent.click(within(section()).getByRole('button', { name: 'v2' }))
    expect(section().querySelector('[data-slot="ask-preview-text"]')?.textContent).toBe('Off by one on line 42: the last item is dropped.')
    expect(post().disabled).toBe(false)
    fireEvent.click(post())
    await waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Post items: 1, 2, 3 · state: comment')))
  })
})

describe('revision status in sight (item-69c7b5)', () => {
  it('marks the noted draft while revising, then says Revised · N drafts updated with a per-draft v1 · v2', async () => {
    const revise = vi.fn(async () => undefined)
    const view = mount(PREVIEW, { askId: 'review-466', send: revise })
    fireEvent.click(screen.getByRole('button', { name: 'Revise item 1' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'What should change in item 1' }), { target: { value: 'Name the line.' } })
    fireEvent.click(screen.getByRole('button', { name: /Ask for a revision/ }))
    const status = () => document.querySelector('[data-slot="ask-revision-status"]')
    await waitFor(() => expect(status()?.getAttribute('data-state')).toBe('revising'))
    expect(status()?.textContent).toContain('1 draft')
    const items = () => [...section().querySelectorAll('[data-slot="ask-preview-item"]')]
    expect(items().map((item) => item.getAttribute('data-revision'))).toEqual(['revising', null, null])
    const v2: QuestionPreview = { ...PREVIEW, items: [{ ...PREVIEW.items![0]!, body: 'Off by one on line 42.' }, ...PREVIEW.items!.slice(1)] }
    view.rerender(form(v2, { askId: 'review-466', send: revise }))
    expect(status()?.getAttribute('data-state')).toBe('revised')
    expect(status()?.textContent).toBe('Revised · 1 draft updated')
    expect(items().map((item) => item.getAttribute('data-revision'))).toEqual(['revised', null, null])
    const first = items()[0] as HTMLElement
    expect(within(first).getByText('Revised')).toBeTruthy()
    expect(first.querySelector('[data-slot="ask-preview-text"]')?.textContent).toBe('Off by one on line 42.')
    fireEvent.click(within(first).getByRole('button', { name: 'Show the earlier version' }))
    expect(first.querySelector('[data-slot="ask-preview-earlier"]')?.textContent).toBe(PREVIEW.items![0]!.body)
    fireEvent.click(within(first).getByRole('button', { name: 'Show the revised version' }))
    expect(first.querySelector('[data-slot="ask-preview-text"]')?.textContent).toBe('Off by one on line 42.')
  })

  it('a body revision counts the summary as the updated draft', async () => {
    const revise = vi.fn(async () => undefined)
    const preview: QuestionPreview = { kind: 'review', body: 'Ready to merge.' }
    const view = mount(preview, { askId: 'review-466', send: revise })
    fireEvent.click(screen.getByRole('button', { name: 'Revise review body' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'What should change in the review body' }), { target: { value: 'Say what passed.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask for a revision' }))
    expect(await screen.findByText('Revising…')).toBeTruthy()
    view.rerender(form({ kind: 'review', body: 'Ready to merge: the tests pass.' }, { askId: 'review-466', send: revise }))
    expect(document.querySelector('[data-slot="ask-revision-status"]')?.textContent).toBe('Revised · 1 draft updated')
    expect(section().querySelector('[data-slot="ask-preview-review-body"]')?.getAttribute('data-revision')).toBe('revised')
  })
})

describe('review fixes: a revision, a failed send and the kinds of card', () => {
  const revised: QuestionPreview = { ...PREVIEW, items: [{ ...PREVIEW.items![0]!, body: 'Off by one on line 42.' }, ...PREVIEW.items!.slice(1)] }

  it('revised drafts start unjudged: the old review state goes, and only skips of unchanged items stay', () => {
    const view = mount(PREVIEW)
    fireEvent.click(screen.getByRole('radio', { name: 'Approve' }))
    const boxes = () => section().querySelectorAll<HTMLInputElement>('[data-slot="ask-preview-keep"]')
    fireEvent.click(boxes()[0]!)
    fireEvent.click(boxes()[1]!)
    view.rerender(form(revised))
    // Back to the recommendation, never the Approve picked for the old drafts.
    expect(screen.getByRole('radio', { name: 'Comment' }).getAttribute('aria-checked')).toBe('true')
    // Item 1 was rewritten, so its skip is gone; item 2 is the same draft, still skipped.
    expect([...boxes()].map((box) => box.checked)).toEqual([true, false, true])
    fireEvent.click(screen.getByRole('button', { name: 'Comment with 2 comments' }))
    expect(send).toHaveBeenCalledWith('466 POST: Post selected\nPost items: 1, 3 · skip: 2 · state: comment · body: skip')
  })

  it('a failed answer keeps the Revising… mark; a delivered one clears it', async () => {
    const revise = vi.fn(async () => undefined)
    mount(PREVIEW, { askId: 'review-466', send: revise })
    fireEvent.click(screen.getByRole('button', { name: 'Revise item 1' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'What should change in item 1' }), { target: { value: 'Name the line.' } })
    fireEvent.click(screen.getByRole('button', { name: /Ask for a revision/ }))
    expect(await screen.findByText('Revising…')).toBeTruthy()
    send.mockResolvedValueOnce('offline')
    fireEvent.click(screen.getByRole('button', { name: 'Comment with 3 comments' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    expect(screen.getByText('Revising…')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Comment with 3 comments' }))
    await waitFor(() => expect(screen.queryByText('Revising…')).toBeNull())
  })

  it('a review with a body posts with every draft skipped, as Comment or Request changes', () => {
    mount({ ...PREVIEW, body: 'Two bugs, details inline.' })
    for (const box of section().querySelectorAll('[data-slot="ask-preview-keep"]')) fireEvent.click(box)
    fireEvent.click(screen.getByRole('radio', { name: 'Request changes' }))
    const post = screen.getByRole('button', { name: 'Request changes with summary' }) as HTMLButtonElement
    expect(post.disabled).toBe(false)
    fireEvent.click(post)
    expect(send).toHaveBeenCalledWith('466 POST: Post selected\nPost items: none · skip: 1, 2, 3 · state: request-changes · body: keep')
  })

  it('uses the review actions for legacy previews that recommend a review state and keeps other publishing cards as written', () => {
    const { kind: _kind, recommendation: _recommendation, ...bare } = PREVIEW
    mount(bare)
    expect(screen.queryByRole('radiogroup', { name: 'Review state' })).toBeNull()
    cleanup()
    mount({ ...bare, kind: 'comment' })
    expect(screen.queryByRole('radiogroup', { name: 'Review state' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'What to include' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Post selected' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Don’t post' })).toBeTruthy()
    cleanup()
    mount({ ...bare, kind: 'review' })
    expect(screen.getByRole('radiogroup', { name: 'Review state' })).toBeTruthy()
    cleanup()
    mount({ ...bare, recommendation: PREVIEW.recommendation! })
    expect(screen.getByRole('radiogroup', { name: 'Review state' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Comment with 3 comments' }))
    expect(send).toHaveBeenCalledExactlyOnceWith('466 POST: Post selected\nPost items: 1, 2, 3 · state: comment · body: skip')
  })

  it('keeps the item checkbox label as Post when unchecked on non-review previews', () => {
    const { kind: _kind, recommendation: _recommendation, ...bare } = PREVIEW
    mount({ ...bare, kind: 'comment' })
    const boxes = within(section()).getAllByRole<HTMLInputElement>('checkbox', { name: 'Post' })
    expect(boxes).toHaveLength(3)
    fireEvent.click(boxes[1]!)
    expect(boxes[1]!.checked).toBe(false)
    expect(within(section()).getAllByRole('checkbox', { name: 'Post' })).toHaveLength(3)
    expect(within(section()).queryByRole('checkbox', { name: 'Skip' })).toBeNull()
  })
})
