import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import type {
  ApiRun,
  ChangedFile,
  ChangesPayload,
  GithubReviewComment,
  GithubReviewCommentsData,
  HealthResponse,
} from '@open-mercato/cezar-api-client'

import { groupReviewThreads, placeReviewThreads, reviewThreadComment, reviewThreadNote } from './github-review-comments'
import { TaskChangesRoute } from './task-changes'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const NOTES: ChangedFile = {
  path: 'notes.md',
  status: 'added',
  adds: 2,
  dels: 0,
  binary: false,
  patch: 'diff --git a/notes.md b/notes.md\n--- /dev/null\n+++ b/notes.md\n@@ -0,0 +1,2 @@\n+one\n+two\n',
}
const UTIL: ChangedFile = {
  path: 'src/a.ts',
  status: 'modified',
  adds: 2,
  dels: 1,
  binary: false,
  patch: 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,3 @@\n context\n-gone\n+one\n+two\n',
}
const FILES = [NOTES, UTIL]

let nextId = 100
const comment = (over: Partial<GithubReviewComment>): GithubReviewComment => {
  const id = over.id ?? nextId++
  return {
    id,
    author: 'ada',
    createdAt: '2026-11-01T00:00:00Z',
    body: 'a note',
    url: `https://github.com/acme/demo/pull/9#discussion_r${id}`,
    path: 'notes.md',
    side: 'new',
    line: 1,
    outdated: false,
    subjectType: 'line',
    ...over,
  }
}

describe('groupReviewThreads', () => {
  it('nests replies under their root and keeps an orphan reply as its own thread', () => {
    const threads = groupReviewThreads([
      comment({ id: 1 }),
      comment({ id: 2, inReplyTo: 1 }),
      comment({ id: 3, inReplyTo: 404 }),
    ])
    expect(threads.map((t) => [t.root.id, t.replies.map((r) => r.id)])).toEqual([[1, [2]], [3, []]])
  })
})

describe('placeReviewThreads', () => {
  const place = (comments: GithubReviewComment[]) => placeReviewThreads(groupReviewThreads(comments), FILES)

  it('anchors RIGHT on the new line and LEFT on the removed line', () => {
    const placed = place([comment({ id: 1, line: 2 }), comment({ id: 2, path: 'src/a.ts', side: 'old', line: 2 })])
    expect(placed.anchored.get('gh-1')?.anchor).toMatchObject({ path: 'notes.md', side: 'new', line: 2 })
    expect(placed.anchored.get('gh-2')?.anchor).toMatchObject({ path: 'src/a.ts', side: 'old', line: 2 })
    expect(placed.offDiff).toEqual([])
  })

  it('maps an old-side comment on a context line to the row the diff draws', () => {
    const placed = place([comment({ id: 1, path: 'src/a.ts', side: 'old', line: 1 })])
    expect(placed.anchored.get('gh-1')?.anchor).toMatchObject({ side: 'new', line: 1 })
  })

  it('carries the start of a range', () => {
    const placed = place([comment({ id: 1, line: 2, startLine: 1, startSide: 'new' })])
    expect(placed.anchored.get('gh-1')?.anchor.start).toEqual({ side: 'new', line: 1 })
  })

  it('lists outdated, file-level and off-hunk threads instead of dropping them', () => {
    const placed = place([
      comment({ id: 1, line: undefined, originalLine: 3, outdated: true }),
      comment({ id: 2, subjectType: 'file', line: undefined }),
      comment({ id: 3, line: 40 }),
      comment({ id: 4, path: 'elsewhere.ts', line: 1 }),
    ])
    expect(placed.anchored.size).toBe(0)
    expect(placed.offDiff.map((o) => [o.thread.root.id, o.reason])).toEqual([
      [1, 'outdated'],
      [2, 'file'],
      [3, 'not-in-diff'],
      [4, 'not-in-diff'],
    ])
  })
})

describe('reviewThreadComment (Add to chat)', () => {
  const thread = groupReviewThreads([
    comment({ id: 1, author: 'ada', line: 2, body: 'Use **bold**\nhere', diffHunk: '@@ -0,0 +1,2 @@\n+one\n+two' }),
    comment({ id: 2, author: 'lin', inReplyTo: 1, line: 2, body: 'Agreed' }),
  ])[0]!

  it('quotes the thread with its authors and link', () => {
    expect(reviewThreadNote(thread)).toBe(
      'GitHub review comment by @ada (https://github.com/acme/demo/pull/9#discussion_r1):\n\n> Use **bold**\n> here\n\n@lin replied:\n\n> Agreed',
    )
  })

  it('anchors on the placed row, with the commented code from the hunk', () => {
    expect(reviewThreadComment(thread, { id: 'gh-1', path: 'notes.md', side: 'new', line: 2 })).toMatchObject({
      path: 'notes.md',
      side: 'new',
      line: 2,
      excerpt: 'two',
      github: { author: 'ada', url: 'https://github.com/acme/demo/pull/9#discussion_r1' },
    })
  })

  it('keeps a range and falls back to the original line for an outdated thread', () => {
    const [range] = groupReviewThreads([comment({ id: 7, line: 2, startLine: 1, diffHunk: '@@ -0,0 +1,2 @@\n+one\n+two' })])
    expect(reviewThreadComment(range!)).toMatchObject({ line: 2, start: { side: 'new', line: 1 }, excerpt: 'one\ntwo' })
    const [stale] = groupReviewThreads([comment({ id: 8, line: undefined, originalLine: 7, outdated: true, diffHunk: '@@ -0,0 +1 @@\n+old' })])
    expect(reviewThreadComment(stale!)).toMatchObject({ line: 7, excerpt: 'old' })
  })

  it('offers nothing for a whole-file comment', () => {
    const [file] = groupReviewThreads([comment({ id: 9, line: undefined, subjectType: 'file' })])
    expect(reviewThreadComment(file!)).toBeUndefined()
  })
})

// ---- the Changes tab -------------------------------------------------------------------------

const RUN: ApiRun = {
  id: 'r1',
  title: 'with a PR',
  workflow: 'quick-task',
  task: 'x',
  status: 'review',
  createdAt: '2026-07-15T08:00:00.000Z',
  tokensUsed: 0,
  archived: false,
  worktreePath: '/tmp/wt/r1',
  branch: 'cez/abc12345',
  baseBranch: 'main',
  pullRequestUrl: 'https://github.com/acme/demo/pull/9',
  steps: [],
}
const HEALTH: HealthResponse = {
  version: '0.0.0-test',
  runtimeId: '00000000-0000-4000-8000-000000000001',
  projects: [],
  bootProject: 'default',
  repoRoot: '/repo',
  repo: { root: '/repo', branch: 'main', remote: 'git@github.com:acme/demo.git' },
  checks: [],
  defaultRunner: 'claude',
  forge: { kind: 'github', available: true },
  capabilities: { localHandoff: true, terminal: false, designMode: false, tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true, followups: false, phonePairing: false, singleProject: false, automations: false, webhooks: false, dispatch: false, fileEdit: false },
}
const CHANGES: ChangesPayload = { files: FILES, stat: { adds: 4, dels: 1, files: 2 } }

const REVIEW: GithubReviewCommentsData = {
  available: true,
  recheckAfterMs: null,
  comments: [
    comment({ id: 1, author: 'ada', line: 2, body: 'Use **bold** here', resolved: false }),
    comment({ id: 2, author: 'lin', inReplyTo: 1, line: 2, body: 'Agreed' }),
    comment({ id: 3, path: 'src/a.ts', side: 'old', line: 2, body: 'why removed?' }),
    comment({ id: 4, line: undefined, originalLine: 7, outdated: true, body: 'stale', diffHunk: '@@ -0,0 +1 @@\n+old' }),
    comment({ id: 5, path: 'other.ts', line: 3, body: 'not here' }),
  ],
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Each PUT of the run's diff comments, as the stored list. */
let savedComments: unknown[][] = []
/** Each reply POSTed to a GitHub thread. */
let postedReplies: { path: string; body: string }[] = []

function stubFetch(run: ApiRun, review: GithubReviewCommentsData = REVIEW): string[] {
  const paths: string[] = []
  savedComments = []
  postedReplies = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      paths.push(path)
      if (path.endsWith('/replies') && init?.method === 'POST') {
        const { body } = JSON.parse(String(init.body)) as { body: string }
        postedReplies.push({ path, body })
        if (body === 'refuse') return json({ error: 'gh: Resource not accessible by integration (HTTP 403)' }, 502)
        return json({ comment: comment({ id: 77, author: 'me', line: 2, inReplyTo: 1, body }) })
      }
      if (path.includes('/review-comments')) return json(review)
      if (path === '/api/v1/runs/r1/drafts') return json({ surfaces: {} })
      if (path === '/api/v1/runs/r1/drafts/diff-comments' && init?.method === 'PUT') {
        const { text } = JSON.parse(String(init.body)) as { text: string }
        savedComments.push(JSON.parse(text) as unknown[])
        return json({ ok: true })
      }
      if (path === '/api/v1/runs/r1') return json(run)
      if (path === '/api/v1/runs/r1/changes') return json(CHANGES)
      if (path === '/api/v1/health') return json(HEALTH)
      if (path === '/api/v1/runs') return json([])
      return json({})
    }),
  )
  return paths
}

function renderRoute() {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={['/tasks/r1/changes']}>
        <Routes>
          <Route path="/tasks/:id/changes" element={<TaskChangesRoute />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const rowThread = (path: string, attr: 'data-new-line' | 'data-old-line', line: number) => {
  const row = document.querySelector(`[data-slot="diff-file"][data-path="${path}"] [data-slot="diff-line"][${attr}="${line}"]`)
  return row?.nextElementSibling ?? null
}

describe('GitHub review comments on the Changes tab', () => {
  it('draws a thread under its line with its reply, read-only and linked to GitHub', async () => {
    const paths = stubFetch(RUN)
    renderRoute()
    await waitFor(() => expect(rowThread('notes.md', 'data-new-line', 2)?.querySelector('[data-slot="gh-review-thread"]')).toBeTruthy())
    const thread = rowThread('notes.md', 'data-new-line', 2)!.querySelector('[data-slot="gh-review-thread"]')!
    await waitFor(() => expect(thread.querySelector('[data-slot="gh-review-body"]')?.textContent).toContain('Use bold here'))
    expect(thread.querySelectorAll('[data-slot="gh-review-replies"] [data-slot="gh-review-comment"]')).toHaveLength(1)
    expect(thread.querySelector('a[href="https://github.com/acme/demo/pull/9#discussion_r1"]')).not.toBeNull()
    // No edit or remove: its buttons reply on GitHub or copy it into the user's own review.
    expect([...thread.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Reply', 'Add to chat'])
    // Nothing on line 1, and the GitHub thread is not one of the user's own comments.
    expect(rowThread('notes.md', 'data-new-line', 1)?.querySelector('[data-slot="gh-review-thread"]') ?? null).toBeNull()
    expect(document.querySelector('[data-slot="diff-line-comment"]')).toBeNull()
    expect(document.querySelector('[data-slot="diff-line"][data-new-line="2"]')?.getAttribute('data-mark')).toBe('external')
    expect(paths.some((p) => p.includes('/github/prs/9/review-comments'))).toBe(true)
  })

  it('adds a thread to the chat as a chip, once, without a card in the diff', async () => {
    stubFetch(RUN)
    renderRoute()
    const button = () =>
      rowThread('notes.md', 'data-new-line', 2)?.querySelector<HTMLButtonElement>('[data-slot="gh-review-add-to-chat"]') ?? null
    await waitFor(() => expect(button()).toBeTruthy())
    fireEvent.click(button()!)
    await waitFor(() => expect(savedComments.length).toBe(1))
    expect(savedComments[0]).toEqual([
      expect.objectContaining({
        path: 'notes.md',
        side: 'new',
        line: 2,
        body: expect.stringContaining('> Use **bold** here'),
        github: { author: 'ada', url: 'https://github.com/acme/demo/pull/9#discussion_r1' },
      }),
    ])
    // It joins the message box as a GitHub chip, and the diff draws no extra card for it.
    await waitFor(() => expect(document.querySelector('[data-slot="diff-comment-chip"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="diff-comment-chip"]')?.textContent).toContain('notes.md +2')
    expect(document.querySelector('[data-slot="diff-line-comment"]')).toBeNull()
    expect(document.querySelector('[data-slot="tree-file"][data-path="notes.md"] [data-slot="comment-count"]')).toBeNull()
    // A second press keeps just the one.
    fireEvent.click(button()!)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(savedComments).toHaveLength(1)
  })

  it('replies on GitHub under the thread root and shows the reply in the thread', async () => {
    stubFetch(RUN)
    renderRoute()
    const thread = () => rowThread('notes.md', 'data-new-line', 2)?.querySelector('[data-slot="gh-review-thread"]') ?? null
    await waitFor(() => expect(thread()?.querySelector('[data-slot="gh-review-reply"]')).toBeTruthy())
    fireEvent.click(thread()!.querySelector('[data-slot="gh-review-reply"]')!)
    const box = await waitFor(() => {
      const found = thread()?.querySelector<HTMLTextAreaElement>('[data-slot="gh-review-reply-editor"] textarea')
      expect(found).toBeTruthy()
      return found!
    })
    fireEvent.change(box, { target: { value: '  Fixed in the next push  ' } })
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true })
    await waitFor(() => expect(postedReplies).toEqual([{ path: '/api/v1/github/prs/9/review-comments/1/replies', body: 'Fixed in the next push' }]))
    await waitFor(() => expect(thread()?.querySelector('[data-slot="gh-review-reply-editor"]') ?? null).toBeNull())
    await waitFor(() => expect(thread()?.querySelectorAll('[data-slot="gh-review-replies"] [data-slot="gh-review-comment"]')).toHaveLength(2))
    // Nothing was added to the user's own review.
    expect(savedComments).toEqual([])
  })

  it('keeps the reply text when GitHub refuses it', async () => {
    stubFetch(RUN)
    renderRoute()
    const thread = () => rowThread('notes.md', 'data-new-line', 2)?.querySelector('[data-slot="gh-review-thread"]') ?? null
    await waitFor(() => expect(thread()?.querySelector('[data-slot="gh-review-reply"]')).toBeTruthy())
    fireEvent.click(thread()!.querySelector('[data-slot="gh-review-reply"]')!)
    const box = await waitFor(() => {
      const found = thread()?.querySelector<HTMLTextAreaElement>('[data-slot="gh-review-reply-editor"] textarea')
      expect(found).toBeTruthy()
      return found!
    })
    fireEvent.change(box, { target: { value: 'refuse' } })
    fireEvent.submit(box.closest('form')!)
    await waitFor(() => expect(postedReplies).toHaveLength(1))
    await waitFor(() => expect(box.disabled).toBe(false))
    expect(thread()?.querySelector<HTMLTextAreaElement>('[data-slot="gh-review-reply-editor"] textarea')?.value).toBe('refuse')
  })

  it('offers no Reply when GitHub is unavailable', async () => {
    stubFetch(RUN, { available: false, reason: 'gh missing', comments: REVIEW.comments, recheckAfterMs: null })
    renderRoute()
    await waitFor(() => expect(document.querySelector('[data-slot="diff-file"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="gh-review-reply"]')).toBeNull()
  })

  it('counts GitHub comments per file in the tree and on the file header', async () => {
    stubFetch(RUN)
    renderRoute()
    // notes.md: a thread of two plus the outdated one; src/a.ts: one.
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="tree-file"][data-path="notes.md"] [data-slot="github-comment-count"]')?.textContent,
      ).toBe('3'),
    )
    expect(
      document.querySelector('[data-slot="tree-file"][data-path="src/a.ts"] [data-slot="github-comment-count"]')?.getAttribute('aria-label'),
    ).toBe('1 GitHub review comment')
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="diff-file"][data-path="notes.md"] [data-slot="diff-file-header"] [data-slot="github-comment-count"]')
          ?.textContent,
      ).toBe('3'),
    )
  })

  it('places a LEFT comment under the removed line', async () => {
    stubFetch(RUN)
    renderRoute()
    await waitFor(() =>
      expect(rowThread('src/a.ts', 'data-old-line', 2)?.querySelector('[data-slot="gh-review-thread"]')).not.toBeNull(),
    )
  })

  it('lists outdated and off-diff threads in their own group, with the original line and a link', async () => {
    stubFetch(RUN)
    renderRoute()
    const group = await waitFor(() => {
      const el = document.querySelector('[data-slot="gh-review-off-diff"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(group.querySelector('summary')?.textContent).toContain('2 GitHub comments not on this diff')
    const notes = group.querySelector('[data-slot="gh-review-off-diff-file"][data-path="notes.md"]')!
    expect(notes.textContent).toContain('originally line 7')
    expect(notes.querySelector('[data-slot="gh-review-hunk"]')?.textContent).toContain('+old')
    expect(notes.querySelector('a[href="https://github.com/acme/demo/pull/9#discussion_r4"]')).not.toBeNull()
    expect(group.querySelector('[data-slot="gh-review-off-diff-file"][data-path="other.ts"]')).not.toBeNull()
  })

  it('collapses a resolved thread to its summary', async () => {
    stubFetch(RUN, { recheckAfterMs: null, available: true, comments: [comment({ id: 1, line: 1, resolved: true })] })
    renderRoute()
    const thread = await waitFor(() => {
      const el = rowThread('notes.md', 'data-new-line', 1)?.querySelector('[data-slot="gh-review-thread"]')
      expect(el).toBeTruthy()
      return el as HTMLDetailsElement
    })
    expect(thread.open).toBe(false)
    expect(thread.querySelector('summary')?.textContent).toContain('Resolved')
  })

  it('says so quietly when GitHub is unavailable', async () => {
    stubFetch(RUN, { recheckAfterMs: null, available: false, reason: 'gh CLI not found', comments: [] })
    renderRoute()
    await waitFor(() =>
      expect(document.querySelector('[data-slot="gh-review-unavailable"]')?.textContent).toContain('gh CLI not found'),
    )
  })

  it('says when GitHub returned only part of the comments, and links the PR', async () => {
    stubFetch(RUN, { recheckAfterMs: null, available: true, truncated: true, comments: [comment({ id: 1, line: 1 })] })
    renderRoute()
    const note = await waitFor(() => {
      const el = document.querySelector('[data-slot="gh-review-truncated"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(note.textContent).toContain('Showing the first 1 GitHub review comments')
    expect(note.querySelector('a[href="https://github.com/acme/demo/pull/9"]')).not.toBeNull()
  })

  it('shows no truncation note for a complete list', async () => {
    stubFetch(RUN)
    renderRoute()
    await waitFor(() => expect(document.querySelector('[data-slot="gh-review-thread"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="gh-review-truncated"]')).toBeNull()
  })

  it('skips a PR the task only declared when its head is another branch (a reviewed PR)', async () => {
    const reviewer: ApiRun = { ...RUN, pullRequestUrl: undefined, markerRefs: { pr: 9 } }
    const paths = stubFetch(reviewer, { ...REVIEW, headRef: 'feature/someone-else' })
    renderRoute()
    // The task branch rides along, so the server checks the head before fetching any comment.
    await waitFor(() => expect(paths.some((p) => p.includes('/github/prs/9/review-comments?head=cez%2Fabc12345'))).toBe(true))
    await waitFor(() => expect(document.querySelector('[data-slot="diff-file"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="gh-review-thread"]')).toBeNull()
    expect(document.querySelector('[data-slot="gh-review-off-diff"]')).toBeNull()
    expect(document.querySelector('[data-slot="github-comment-count"]')).toBeNull()
  })

  it('shows a declared PR whose head is the task branch', async () => {
    const own: ApiRun = { ...RUN, pullRequestUrl: undefined, markerRefs: { pr: 9 } }
    stubFetch(own, { ...REVIEW, headRef: 'cez/abc12345' })
    renderRoute()
    await waitFor(() => expect(rowThread('notes.md', 'data-new-line', 2)?.querySelector('[data-slot="gh-review-thread"]')).toBeTruthy())
  })

  it('asks for nothing when the task has no PR', async () => {
    const paths = stubFetch({ ...RUN, pullRequestUrl: undefined })
    renderRoute()
    await waitFor(() => expect(document.querySelectorAll('[data-slot="diff-file"]')).toHaveLength(2))
    expect(paths.some((p) => p.includes('review-comments'))).toBe(false)
    expect(document.querySelector('[data-slot="gh-review-thread"]')).toBeNull()
  })

  it('asks again when the server says to, and draws what GitHub answers then', async () => {
    let review: GithubReviewCommentsData = {
      available: true,
      recheckAfterMs: 50,
      comments: [comment({ id: 1, line: 1, body: 'first' })],
    }
    const paths: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input)
        paths.push(path)
        if (path.includes('/review-comments')) return json(review)
        if (path === '/api/v1/runs/r1') return json(RUN)
        if (path === '/api/v1/runs/r1/changes') return json(CHANGES)
        if (path === '/api/v1/health') return json(HEALTH)
        if (path === '/api/v1/runs') return json([])
        return json({})
      }),
    )
    renderRoute()
    await waitFor(() => expect(rowThread('notes.md', 'data-new-line', 1)?.querySelector('[data-slot="gh-review-thread"]')).toBeTruthy())
    review = { available: true, recheckAfterMs: null, comments: [comment({ id: 2, line: 2, body: 'second' })] }
    await waitFor(() => expect(rowThread('notes.md', 'data-new-line', 2)?.querySelector('[data-slot="gh-review-thread"]')).toBeTruthy())
    expect(rowThread('notes.md', 'data-new-line', 1)?.querySelector('[data-slot="gh-review-thread"]') ?? null).toBeNull()
    // That `null` then schedules nothing is pinned by `reviewCommentsRefetchAfter`'s own test.
  })
})
