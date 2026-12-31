import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ProjectScopeProvider } from '@/api/project-scope-context'
import { lifecycleQueryKeys } from '@/api/worktree-lifecycle'
import { queryKeys } from '@/api/queries'
import type { RunHistoryState } from '@/api/run-history'
import { Toaster, resetToasts } from '@/components/ui/toaster'
import { createQueryClient } from '@/api/query-client'
import type {
  ApiRun,
  HealthResponse,
  ProviderStatusResponse,
  RunEvent,
  RunStatus,
} from '@open-mercato/cezar-api-client'

import { TaskThreadRoute, ThreadView, liveTurnStart } from './task-thread'
import { buildTranscriptRows, mainTranscriptSections } from './session-transcript'
import { reduceThread, type ThreadTurn } from './thread-state'
import quotaFailure from './__fixtures__/codex-usage-limit.json'
import { clearThreadScrollCaches, saveThreadScroll } from './thread-scroll'
import { addPendingMessage, resetPendingMessages } from './pending-messages'
import { resetChatDraftMemory } from '@/lib/chat-drafts'

afterEach(() => {
  act(() => resetToasts())
  act(() => resetPendingMessages())
  cleanup()
  // A composer's unsynced draft backup outlives the mount by design; never into the next case.
  localStorage.clear()
  resetChatDraftMemory()
  vi.unstubAllGlobals()
})

/** ThreadView now hosts the run header, whose hooks need a query client (mutations, the runs
 *  list) and a router (tabs, delete-navigates-home). Data assertions still drive the reduced
 *  fixture states directly — the providers are plumbing, not fixtures.
 *
 *  `health` is served on `/api/v1/health`: the footer's issue link is synthesized against the
 *  project's own repo remote (#526), so a test that wants one must say which repo this is. */
function renderView(
  ui: ReactElement,
  providerStatus: ProviderStatusResponse = {
    providers: [
      { provider: 'claude', status: 'connected', enabled: true },
      { provider: 'codex', status: 'not-installed', enabled: true },
      { provider: 'opencode', status: 'not-installed', enabled: true },
    { provider: 'cursor', status: 'not-installed', enabled: true },
    ],
  },
  health: Partial<HealthResponse> = {},
) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const path = String(input)
      const body =
        path === '/api/v1/providers/status' ? providerStatus
        : path === '/api/v1/health' ? health
        : []
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
    }),
  )
  // The client is handed back so a test can await a specific query landing in the cache —
  // the only honest barrier for asserting that something is absent *after* data arrived.
  const queryClient = createQueryClient()
  return {
    ...render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>{ui}</MemoryRouter>
      </QueryClientProvider>,
    ),
    queryClient,
  }
}

const run = (status: RunStatus, extra: Partial<ApiRun> = {}): ApiRun =>
  ({
    id: 'r1',
    title: 'do the thing plz',
    titleSummary: 'Do the thing',
    workflow: 'quick-task',
    task: 'Summarize what this project does.',
    status,
    createdAt: '2026-07-14T12:00:00.000Z',
    tokensUsed: 0,
    archived: false,
    steps: [],
    ...extra,
  }) as ApiRun

const line = (seq: number, type: string, rest: Record<string, unknown> = {}): RunEvent =>
  ({ seq, ts: '2026-07-14T12:00:00.000Z', type, ...rest }) as RunEvent

/** A small real-shaped transcript: dim lines, a v2 message, a tool, a v1 user reply. */
const EVENTS: RunEvent[] = [
  line(1, 'lifecycle', { message: 'run started — workflow "quick-task" (runner: claude)' }),
  line(2, 'note', { message: 'worktree ready — branch cez/r1 (base main)' }),
  line(3, 'turn.started', { turnId: 'turn_1' }),
  line(4, 'item.completed', {
    item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'It is a **cockpit** for agents.' },
  }),
  line(5, 'item.completed', {
    item: { kind: 'tool', id: 'toolu_1', name: 'Bash', toolKind: 'execute', title: 'Ran npm test', status: 'completed', output: 'ok' },
  }),
  line(6, 'item.completed', { item: { kind: 'reasoning', id: 'item_2', text: 'Considering the layout…' } }),
  line(7, 'user-message', { text: 'Thanks!', imageCount: 2 }),
]

const transcriptRows = (fixture: ApiRun, thread = reduceThread(EVENTS)) =>
  buildTranscriptRows(mainTranscriptSections(fixture, thread), fixture.id)

describe('ThreadView', () => {
  it.each([
    [{}, 'showing the complete session'],
    [{ isFetchingOlder: true }, 'loading earlier items'],
    [{ isFetchingOlder: true, olderError: 'Could not load earlier items' }, 'earlier items could not be loaded'],
  ])('claims a complete fallback session only once nothing is left to refill (#882): %j', (state, copy) => {
    const history = {
      fallback: true,
      hasOlder: false,
      isFetchingOlder: false,
      retainedPages: 0,
      ...state,
    } as unknown as RunHistoryState
    renderView(<ThreadView run={run('done')} thread={reduceThread([])} history={history} />)

    expect(document.querySelector('[data-slot="history-fallback"]')?.textContent).toContain(copy)
  })

  it('keeps provider authorization recovery visible after the run reaches done', () => {
    const authRequired = [
      line(1, 'provider-auth-required', { provider: 'codex', authFailureId: 'incident-1' }),
      line(2, 'done'),
    ]
    renderView(<ThreadView run={run('done')} thread={reduceThread(authRequired)} />)

    // The inline reconnect card (spec 2026-11-18-inline-account-reconnect) outlives the run.
    const card = screen.getByRole('group', { name: /Codex · .* is signed out/ })
    expect(card.closest('[data-slot="provider-auth-required"]')).not.toBeNull()
    expect(screen.getByRole('button', { name: /^Reconnect/ })).toBeTruthy()
    // Not parked, so a reconnect resumes nothing by itself: the card says to Continue.
    expect(card.textContent).toContain('Reconnect, then Continue the task.')
    expect(card.textContent).not.toContain('continues from the same session')
  })

  it('a run parked on an expired login carries the reconnect card in its dock when the transcript has none', () => {
    const parked = { kind: 'auth' as const, provider: 'claude' as const, profileId: 'default', at: '2026-11-18T10:00:00Z' }
    renderView(<ThreadView run={run('waiting', { parked })} thread={reduceThread([line(1, 'done')])} />)
    expect(screen.getByRole('group', { name: /Claude Code · .* is signed out/ })).toBeTruthy()
    expect(document.querySelector('[data-slot="sign-in-hint"]')).toBeNull()
  })

  it('a parked run whose transcript already shows the card gets only the dock hint', () => {
    const parked = { kind: 'auth' as const, provider: 'claude' as const, profileId: 'default', at: '2026-11-18T10:00:00Z' }
    const events = [line(1, 'provider-auth-required', { provider: 'claude', authFailureId: 'incident-1' })]
    renderView(<ThreadView run={run('waiting', { parked })} thread={reduceThread(events)} />)
    expect(screen.getAllByRole('group', { name: /Claude Code · .* is signed out/ })).toHaveLength(1)
    expect(document.querySelector('[data-slot="sign-in-hint"]')).not.toBeNull()
  })

  it('a running run clocks its open turn and last activity on the Working… line; a closed run shows none', () => {
    // Only `Date` is faked: the header's queries and the indicator's interval keep real timers.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-07-14T12:01:00.000Z'))
      const events = [
        { ...line(1, 'turn.started', { turnId: 'turn_1' }), ts: '2026-07-14T12:00:00.000Z' },
        {
          ...line(2, 'item.completed', {
            item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'Working on it.' },
          }),
          ts: '2026-07-14T12:00:40.000Z',
        },
      ]
      renderView(<ThreadView run={run('running')} thread={reduceThread(events, { activeTurn: true })} />)
      expect(document.querySelector('[data-slot="working-elapsed"]')?.textContent).toBe('1m 00s')
      expect(document.querySelector('[data-slot="working-last-activity"]')?.textContent).toContain('last activity 20s ago')

      cleanup()
      renderView(<ThreadView run={run('done')} thread={reduceThread(events)} />)
      expect(document.querySelector('[data-slot="working-indicator"]')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('an issue-subject closed run links its DISCOVERED issue URL, never the incidental PR (#526)', () => {
    const issueRun = run('done', {
      markerRefs: { issue: 524 },
      referencedIssueUrl: 'https://github.com/o/r/issues/524',
      // An unrelated PR that only appeared in the transcript — it must not surface.
      referencedPullRequestUrl: 'https://github.com/o/r/pull/454',
    })
    renderView(<ThreadView run={issueRun} thread={reduceThread([line(1, 'done')])} />)

    const issueLink = document.querySelector('[data-slot="issue-link"]')
    expect(issueLink?.getAttribute('href')).toBe('https://github.com/o/r/issues/524')
    // Defect B: the incidental PR is not linked in the footer.
    expect(document.querySelector('[data-slot="thread-footer"] [data-slot="pr-link"]')).toBeNull()
  })

  it('renders the task as the leading user bubble and the v1 reply as another', () => {
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />)
    const bubbles = document.querySelectorAll('[data-slot="user-bubble"]')
    expect(bubbles).toHaveLength(2)
    expect(bubbles[0]!.textContent).toContain('Summarize what this project does.')
    expect(bubbles[1]!.textContent).toContain('Thanks!')
    expect(bubbles[1]!.textContent).toContain('2 images attached')
  })

  it('turns the screenshot-shaped provisional marker into option cards without exposing JSON', () => {
    const questions = [
      {
        header: 'Who books',
        question: 'Who should be able to create bookings in v1?',
        multiSelect: false,
        options: [
          { label: 'Staff only', description: 'Backend/admin CRUD only for v1' },
          { label: 'Staff + customer self-service', description: 'Also let customers book through the portal' },
        ],
      },
    ]
    const raw = `later:\n\nCEZ:ASK ${JSON.stringify({ questions })}`
    const events = [
      line(1, 'item.completed', {
        item: { kind: 'message', id: 'ask-message', role: 'assistant', text: raw },
      }),
    ]
    renderView(<ThreadView run={run('running')} thread={reduceThread(events, { activeTurn: true })} />)
    expect(document.body.textContent).toContain('later:')
    expect(document.body.textContent).not.toContain('CEZ:ASK')

    cleanup()
    const settled = [...events, line(2, 'ask.requested', { requestId: 'ask-screenshot', questions })]
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(settled)} />)
    expect(document.body.textContent).not.toContain('CEZ:ASK')
    expect(screen.getByText('Staff only')).not.toBeNull()
    expect(screen.getByText('Staff + customer self-service')).not.toBeNull()
  })

  it('renders assistant messages as markdown, not raw text', async () => {
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />)
    // The ** marks became a strong element (Streamdown spells it as a data-tagged span) —
    // the renderer parsed, it didn't echo.
    await waitFor(() => {
      const strong = document.querySelector('[data-slot="assistant-message"] [data-streamdown="strong"]')
      expect(strong?.textContent).toBe('cockpit')
    })
    expect(document.querySelector('[data-slot="assistant-message"]')?.textContent).not.toContain('**')
  })

  it('renders USER messages as markdown too, not raw text (#524)', async () => {
    // A GitHub hand-off prompt is markdown — a `#N` line, a bare link, a `---` rule — so the
    // bubble that echoes it back must parse it, exactly as the assistant side does. Rendering
    // one side raw made the same document look broken going in and fine coming out.
    const events = [
      line(1, 'user-message', { text: 'Fix **now**: see https://github.com/acme/demo/issues/142' }),
    ]
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(events)} />)

    await waitFor(() => {
      const strong = document.querySelector('[data-slot="user-bubble"] [data-streamdown="strong"]')
      expect(strong?.textContent).toBe('now')
    })
    const bubble = [...document.querySelectorAll('[data-slot="user-bubble"]')].at(-1)
    expect(bubble?.textContent).not.toContain('**')
  })

  it('folds lifecycle lines into one setup row and shows the tool card + folded reasoning', () => {
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />)
    expect(document.querySelector('[data-slot="note-group-summary"]')?.textContent)
      .toBe('Set up: worktree cez/r1 from main · runner Claude')
    fireEvent.click(screen.getByRole('button', { name: /^Set up: / }))
    const notes = [...document.querySelectorAll('[data-slot="note-line"]')]
    expect(notes.map((n) => n.getAttribute('data-tone'))).toEqual(['dim', 'dim'])
    expect(notes[1]!.textContent).toContain('worktree ready')

    const toolCard = document.querySelector('[data-slot="tool-card"]')
    expect(toolCard?.textContent).toContain('Ran')
    expect(toolCard?.textContent).toContain('npm test')
    expect(toolCard?.getAttribute('data-status')).toBe('completed')

    expect(document.querySelector('[data-slot="reasoning"]')?.textContent).toContain('Thinking — Considering the layout…')
  })

  it('shows the header title (auto-summary, never the raw title) and the status pill', () => {
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Do the thing')
    expect(document.querySelector('[data-slot="pill"]')?.textContent).toContain('Asked')
  })

  it('waiting → the paused hint (pulsing dot) in the dock, right above an ENABLED composer', () => {
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />)
    const hint = document.querySelector('[data-slot="thread-dock"] [data-slot="paused-hint"]')
    expect(document.querySelector('[data-slot="thread-dock"]')?.className).toContain('min-w-0')
    expect(hint?.textContent).toContain('The agent is paused, waiting for your reply')
    expect(hint?.querySelector('[data-slot="status-dot"]')).not.toBeNull()
    // A phone wraps the hint text in its own column; End session stays one line and finger-sized.
    const end = hint?.querySelector('[data-slot="end-session"]')
    expect(end?.className).toContain('whitespace-nowrap')
    expect(end?.className).toContain('pointer-coarse:max-md:min-h-11')
    expect(hint?.querySelector('[aria-hidden="true"].max-sm\\:hidden')?.textContent).toBe('·')
    // No body footer for waiting — the dock owns that state now.
    expect(document.querySelector('[data-slot="thread-footer"]')).toBeNull()
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    expect(textarea.disabled).toBe(false)
    expect(textarea.placeholder).toBe('Reply — / for skills, @ for files…')
  })

  it('budget-stopped waiting → explains the spend brake with spent and ceiling', () => {
    renderView(
      <ThreadView
        run={run('waiting', {
          costUsd: 20.83,
          dispatch: { rootRunId: 'root', budgetUsd: 10, overBudget: true },
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    expect(document.querySelector('[data-slot="budget-hint"]')?.textContent).toContain(
      'Budget reached — spent $20.83 of $10.00; send a message to continue.',
    )
    expect(document.querySelector('[data-slot="paused-hint"]')).toBeNull()
    expect(document.querySelector('[data-slot="pill"]')?.textContent).toContain('Budget reached')
  })

  it('failed by a transient provider error → the dock says it retries, not that a limit was hit', () => {
    renderView(
      <ThreadView
        run={run('failed', {
          error: 'step "work" failed: API Error: 529 Overloaded',
          autoResumeAt: '2026-08-03T17:00:30.000Z',
          autoResumeReason: 'transient',
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    const hint = document.querySelector('[data-slot="thread-dock"] [data-slot="auto-resume-hint"]')
    expect(hint?.textContent).toContain('Temporary provider failure — this task retries automatically at')
    expect(hint?.textContent).not.toContain('Usage limit')
  })

  it('failed by a usage limit → the dock says when it resumes itself, and links the setting', () => {
    renderView(
      <ThreadView
        run={run('failed', {
          error: 'step "work" failed: Claude AI usage limit reached|1754236800',
          autoResumeAt: '2026-08-03T17:00:30.000Z',
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    const hint = document.querySelector('[data-slot="thread-dock"] [data-slot="auto-resume-hint"]')
    expect(hint?.textContent).toContain('Usage limit reached — this task resumes automatically at')
    // To the SECOND: "6:41 PM" cannot tell a wait that is nearly over from one that just
    // started. Matched as a pattern because the rendered zone is the reader's own.
    expect(hint?.querySelector('time')?.textContent).toMatch(/:\d{2}:30\b/)
    // The absolute instant is the source of truth, not a countdown (spec
    // 2026-08-03-auto-resume-after-usage-limit).
    expect(hint?.querySelector('time')?.getAttribute('datetime')).toBe('2026-08-03T17:00:30.000Z')
    // The other half of an automation nobody opted into: one click to switch it off.
    // Straight to the auto-resume row (Settings → Behaviour), not the resources page.
    expect(screen.getByRole('link', { name: 'Auto-resume settings' }).getAttribute('href')).toBe(
      '/settings/global/behaviour#auto-resume',
    )
  })

  it('offers a per-task opt-out that hits DELETE /auto-resume for THIS run only', async () => {
    const calls: Array<{ url: string; method: string }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), method: init?.method ?? 'GET' })
        const body = String(input).endsWith('/auto-resume') ? { cancelled: true } : []
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        )
      }),
    )
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <ThreadView
            run={run('failed', { autoResumeAt: '2026-08-03T17:00:30.000Z' })}
            thread={reduceThread(EVENTS)}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Don’t resume' }))
    await waitFor(() =>
      expect(calls.some((call) => call.method === 'DELETE' && call.url.endsWith('/runs/r1/auto-resume'))).toBe(true),
    )
  })

  it('an ordinary failure has no resume hint — the promise is only made when the server armed one', () => {
    renderView(<ThreadView run={run('failed', { error: 'boom' })} thread={reduceThread(EVENTS)} />)
    expect(document.querySelector('[data-slot="auto-resume-hint"]')).toBeNull()
  })

  it('running → the composer stays enabled with the "message" placeholder, no paused hint', () => {
    renderView(<ThreadView run={run('running')} thread={reduceThread(EVENTS)} />)
    expect(document.querySelector('[data-slot="paused-hint"]')).toBeNull()
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    expect(textarea.disabled).toBe(false)
    expect(textarea.placeholder).toBe('Message the agent — / for skills, @ for files…')
  })

  it('running → the chat box still names its engine, read-only — a live session cannot switch', () => {
    renderView(<ThreadView run={run('running', { runner: 'claude', model: 'opus' })} thread={reduceThread(EVENTS)} />)
    const engine = document.querySelector('[data-slot="run-engine"]') as HTMLElement
    expect(engine).not.toBeNull()
    expect(engine.querySelector('[data-slot="run-engine-runner"]')?.textContent).toBe('claude')
    // Read-only chips, not pickers: nothing here opens a menu.
    expect(engine.querySelector('button')).toBeNull()
    expect(document.querySelector('[data-slot="follow-up-engine"]')).toBeNull()
  })

  it('a continuable run swaps the read-only engine for the editable pills', async () => {
    renderView(
      <ThreadView
        run={run('done', {
          steps: [
            { id: 'task', name: 'Do the task', kind: 'agent', status: 'done', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
          ],
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    await waitFor(() => expect(document.querySelector('[data-slot="follow-up-engine"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="run-engine"]')).toBeNull()
  })

  it('running → an empty box shows only ■ Stop; typing adds Send beside it', () => {
    renderView(<ThreadView run={run('running')} thread={reduceThread(EVENTS)} />)
    const stop = screen.getByRole('button', { name: 'Stop the run' })
    expect(stop.getAttribute('data-slot')).toBe('composer-stop')
    // One button in that slot, not two side by side.
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()

    fireEvent.change(screen.getByLabelText('Reply to the agent'), { target: { value: 'also check the tests' } })
    // A message to a busy agent still queues — Send joins Stop, it does not replace it.
    const send = screen.getByRole('button', { name: 'Send' })
    const stillStop = screen.getByRole('button', { name: 'Stop the run' })
    expect(stillStop.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect((send as HTMLButtonElement).disabled).toBe(false)
  })

  it('the Stop button names itself in a tooltip, on hover and on keyboard focus', async () => {
    // Radix's tooltip arrow measures itself with a ResizeObserver; jsdom has no layout observer.
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    renderView(<ThreadView run={run('running')} thread={reduceThread(EVENTS)} />)
    fireEvent.focus(screen.getByRole('button', { name: 'Stop the run' }))
    expect((await screen.findByRole('tooltip')).textContent).toBe('Stop the run')
  })

  it('waiting → End session sits beside the "waiting for your reply" hint and finishes the run', async () => {
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />)
    const hint = document.querySelector('[data-slot="paused-hint"]') as HTMLElement
    const end = within(hint).getByRole('button', { name: 'End session' })
    fireEvent.click(end)
    await waitFor(() =>
      expect(
        vi.mocked(fetch).mock.calls.some(
          ([input, init]) => String(input) === '/api/v1/runs/r1/finish' && init?.method === 'POST',
        ),
      ).toBe(true),
    )
  })

  it('waiting → no Stop: the agent is waiting on you, so the button stays a reply', () => {
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />)
    expect(screen.queryByRole('button', { name: 'Stop the run' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Send' })).not.toBeNull()
  })

  it('running → ■ Stop confirms before it cancels', async () => {
    renderView(<ThreadView run={run('running')} thread={reduceThread(EVENTS)} />)
    // The composer's ■ is the one exercised here; the header's companion button is the same confirm.
    fireEvent.click(screen.getByRole('button', { name: 'Stop the run' }))
    const cancelled = () =>
      vi.mocked(fetch).mock.calls.some(
        ([input, init]) => String(input) === '/api/v1/runs/r1/cancel' && init?.method === 'POST',
      )
    expect(cancelled()).toBe(false)
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop the run' }))
    await waitFor(() => expect(cancelled()).toBe(true))
  })

  it('a finished run has no Stop — there is nothing live to stop', () => {
    renderView(<ThreadView run={run('done')} thread={reduceThread(EVENTS)} />)
    expect(screen.queryByRole('button', { name: 'Stop the run' })).toBeNull()
  })

  it.each([
    ['disabled', { provider: 'claude', status: 'connected', enabled: false }],
    ['disconnected', { provider: 'claude', status: 'disconnected', enabled: true }],
  ] as const)('keeps a queued Codex prompt authorable when fallback Claude is %s', async (_case, claude) => {
    renderView(
      // Before the run starts, an omitted runner means the server will use its configured
      // default (Codex in the reported case). The active-provider helper used to guess Claude
      // here and block a mutation that invokes no provider at all.
      <ThreadView run={run('queued', { runner: undefined })} thread={reduceThread([])} />,
      {
        providers: [
          claude,
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
        ],
      },
    )

    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    await waitFor(() => expect(textarea.disabled).toBe(false))
    expect(textarea.placeholder).toBe('Add to the prompt — sent when the run starts…')
    expect(screen.queryByRole('link', { name: 'Configure providers' })).toBeNull()
  })

  it('keeps a waiting composer enabled when a retrying current step uses a usable provider', async () => {
    renderView(
      <ThreadView
        run={run('waiting', {
          runner: 'claude',
          currentStepId: 'retry',
          steps: [{ id: 'retry', name: 'Retry', kind: 'agent', status: 'waiting', iterations: 2, tokensUsed: 0, backend: 'codex' }],
        })}
        thread={reduceThread(EVENTS)}
      />,
      {
        providers: [
          { provider: 'claude', status: 'connected', enabled: false },
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
        { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    )

    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    await waitFor(() => expect(textarea.disabled).toBe(false))
  })

  it('monitoring → no paused hint, "message" placeholder, and a "monitoring" pill (#490)', () => {
    renderView(<ThreadView run={run('running', { activity: 'monitoring' })} thread={reduceThread(EVENTS)} />)
    // Still working on downstream work, not on you: never the "paused, waiting for your reply" banner.
    expect(document.querySelector('[data-slot="paused-hint"]')).toBeNull()
    expect(document.querySelector('[data-slot="pill"]')?.textContent).toContain('Monitoring')
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    expect(textarea.disabled).toBe(false)
    expect(textarea.placeholder).toBe('Message the agent — / for skills, @ for files…')
  })

  /** A closed run with a session to resume is still AUTHORABLE: Continue takes a prompt, so
   *  the composer stays live and its send is that Continue. */
  it('a failure whose advice is "continue to resume it" makes Continue a button that continues', async () => {
    const IDLE = 'the session closed after inactivity before the task declared completion — continue to resume it'
    renderView(
      <ThreadView
        run={run('failed', {
          error: IDLE,
          steps: [
            { id: 'task', name: 'Do the task', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
          ],
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    // The composer's send is also named Continue in this state — target the footer's own.
    // Enabled once the provider check has answered (greyed until then — see the next test).
    const button = await waitFor(() => {
      const el = document.querySelector('[data-slot="footer-continue"]') as HTMLButtonElement | null
      expect(el).not.toBeNull()
      expect(el!.disabled).toBe(false)
      return el!
    })
    const footer = document.querySelector('[data-slot="thread-footer"]') as HTMLElement
    expect(button.textContent).toBe('Continue')
    // The sentence still reads the same — only the word became the action.
    expect(footer.textContent).toContain(
      'Session failed — the session closed after inactivity before the task declared completion — Continue to resume it',
    )
    fireEvent.click(button)
    await waitFor(() =>
      expect(
        vi.mocked(fetch).mock.calls.some(
          ([input, init]) => String(input) === '/api/v1/runs/r1/continue' && init?.method === 'POST',
        ),
      ).toBe(true),
    )
  })

  it('with the provider disconnected the Continue is still there — greyed, saying why', async () => {
    renderView(
      <ThreadView
        run={run('failed', {
          error: 'the session closed after inactivity before the task declared completion — continue to resume it',
          steps: [
            { id: 'task', name: 'Do the task', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
          ],
        })}
        thread={reduceThread(EVENTS)}
      />,
      {
        providers: [
          { provider: 'claude', status: 'disconnected', enabled: true },
          { provider: 'codex', status: 'not-installed', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    )
    // Present from the first paint (the provider check is still loading then) and after it
    // answers — never silently plain text while there is a session to resume.
    const button = await waitFor(() => {
      const el = document.querySelector('[data-slot="footer-continue"]') as HTMLButtonElement | null
      expect(el).not.toBeNull()
      expect(el!.disabled).toBe(true)
      expect(el!.title).not.toBe('Checking the agent provider…')
      return el!
    })
    expect(button.title.length).toBeGreaterThan(0)
  })

  it('any failure with a session to continue offers Continue after its message', async () => {
    const MISSING = 'continue failed: claude CLI exited with code 1 — No conversation found with session ID: s-1'
    renderView(
      <ThreadView
        run={run('failed', {
          error: MISSING,
          steps: [
            { id: 'task', name: 'Do the task', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
          ],
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    const button = await waitFor(() => {
      const el = document.querySelector('[data-slot="footer-continue"]') as HTMLButtonElement | null
      expect(el).not.toBeNull()
      expect(el!.disabled).toBe(false)
      return el!
    })
    expect(document.querySelector('[data-slot="thread-footer"]')?.textContent).toBe(
      `Session failed — ${MISSING} · Continue`,
    )
    fireEvent.click(button)
    await waitFor(() =>
      expect(
        vi.mocked(fetch).mock.calls.some(
          ([input, init]) => String(input) === '/api/v1/runs/r1/continue' && init?.method === 'POST',
        ),
      ).toBe(true),
    )
  })

  it('telemetry 77117b95: a footer Continue on a record that has drifted live refetches instead of toasting', async () => {
    const sent: { path: string; method: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
        const path = String(input)
        const method = init.method ?? 'GET'
        sent.push({ path, method })
        const json = (body: unknown, status = 200) =>
          Promise.resolve(
            new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
          )
        if (path === '/api/v1/providers/status')
          return json({ providers: [{ provider: 'claude', status: 'connected', enabled: true }] })
        // The record said `failed`; the server has the run active — a resume it never saw.
        if (path === '/api/v1/runs/r1/continue' && method === 'POST') return json({ error: 'run is still active' }, 409)
        if (path === '/api/v1/runs/r1' && method === 'GET') return json(run('running'))
        return json([])
      }),
    )
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <ThreadView
            run={run('failed', {
              error: 'the session closed after inactivity before the task declared completion — continue to resume it',
              steps: [{ id: 'task', name: 'Do the task', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 0, sessionId: 's-1' }],
            })}
            thread={reduceThread(EVENTS)}
          />
        </MemoryRouter>
        <Toaster />
      </QueryClientProvider>,
    )

    const button = await waitFor(() => {
      const el = document.querySelector('[data-slot="footer-continue"]') as HTMLButtonElement | null
      expect(el).not.toBeNull()
      expect(el!.disabled).toBe(false)
      return el!
    })
    fireEvent.click(button)

    // The refusal is answered by one authoritative refetch, not a red toast naming it...
    await waitFor(() => expect(sent.some((r) => r.method === 'GET' && r.path === '/api/v1/runs/r1')).toBe(true))
    // ...and nothing went out: an empty one-click Continue has no message to deliver.
    expect(sent.some((r) => r.path === '/api/v1/runs/r1/messages')).toBe(false)
    const toastEl = document.querySelector('[data-slot="toast"]')
    expect(toastEl?.textContent ?? '').not.toContain('run is still active')
  })

  it('renders the recorded Codex quota error once across the transcript and footer', () => {
    const message = quotaFailure[0]!.message!
    const { container } = renderView(
      <ThreadView
        run={run('failed', {
          error: `continue failed: ${message}`,
          autoResumeAt: '2026-10-16T14:39:30.000Z',
        })}
        thread={reduceThread(quotaFailure as RunEvent[])}
      />,
    )
    expect(container.textContent!.split(message)).toHaveLength(2)
    expect(document.querySelector('[data-slot="thread-footer"]')?.textContent).toBe('Session failed')
    expect(screen.getByText(/this task resumes automatically at/)).toBeTruthy()
  })

  it('a failure already scheduled to resume itself offers no extra Continue', () => {
    renderView(
      <ThreadView
        run={run('failed', {
          error: 'Claude AI usage limit reached',
          autoResumeAt: new Date(Date.now() + 60 * 60_000).toISOString(),
          steps: [
            { id: 'task', name: 'Do the task', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
          ],
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    expect(document.querySelector('[data-slot="thread-footer"]')?.textContent).toBe(
      'Session failed — Claude AI usage limit reached',
    )
    expect(document.querySelector('[data-slot="footer-continue"]')).toBeNull()
  })

  it('a legacy idle-closed run reads as a quiet closed session, not a failure', () => {
    renderView(
      <ThreadView
        run={run('failed', {
          error: 'the session closed after inactivity before the task declared completion — continue to resume it',
          idleClosedAt: '2026-11-04T10:00:00.000Z',
          steps: [
            { id: 'task', name: 'Do the task', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
          ],
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    const footer = document.querySelector('[data-slot="thread-footer"]') as HTMLElement
    expect(footer.textContent).toContain('Session closed')
    expect(footer.textContent).not.toContain('Session failed')
    expect(footer.textContent).not.toContain('inactivity')
    expect(document.querySelector('[data-slot="outcome-card"]')?.getAttribute('data-kind')).toBe('idle')
  })

  it('the same advice stays plain text when there is no session to continue', () => {
    renderView(
      <ThreadView
        run={run('failed', { error: 'the session closed after inactivity — continue to resume it' })}
        thread={reduceThread(EVENTS)}
      />,
    )
    expect(document.querySelector('[data-slot="footer-continue"]')).toBeNull()
    expect(document.querySelector('[data-slot="thread-footer"]')?.textContent).toContain('continue to resume it')
  })

  it('an idle-parked wait reads quietly closed, and its composer invites writing to reopen it', () => {
    renderView(
      <ThreadView
        run={run('waiting', { waitingSince: '2026-07-14T13:00:00.000Z', idleClosedAt: '2026-07-14T13:15:00.000Z' })}
        thread={reduceThread(EVENTS)}
      />,
    )
    const hint = document.querySelector('[data-slot="thread-dock"] [data-slot="paused-hint"]')
    expect(hint?.textContent).toContain('Closed after 7 days · write to reopen it')
    expect(hint?.textContent).not.toContain('waiting for your reply')
    expect(hint?.querySelector('[data-slot="status-dot"]')?.className).not.toContain('animate-pulse')
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    expect(textarea.disabled).toBe(false)
    expect(textarea.placeholder).toBe('Closed after 7 days · write to reopen it…')
  })

  it('a legacy idle close continues from the composer, with the same quiet invitation', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    renderView(
      <ThreadView
        run={run('failed', {
          idleClosedAt: '2026-07-14T13:15:00.000Z',
          steps: [
            { id: 'task', name: 'Do the task', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
          ],
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    await waitFor(() => expect(textarea.disabled).toBe(false))
    expect(textarea.placeholder).toBe('Closed after inactivity · write to reopen it…')
  })

  it('closed but resumable → the composer stays enabled, and sending is Continue', async () => {
    // Closing the usage popover hands focus back to its chip, whose tooltip arrow measures itself.
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    renderView(
      <ThreadView
        run={run('done', {
          steps: [
            { id: 'task', name: 'Do the task', kind: 'agent', status: 'done', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
          ],
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    await waitFor(() => expect(textarea.disabled).toBe(false))
    expect(textarea.placeholder).toBe('Continue — add a prompt, or send to just reopen the session…')
    // Empty is still the one-click Continue, so send is live with nothing typed.
    expect((screen.getByLabelText('Continue') as HTMLButtonElement).disabled).toBe(false)
    // The engine pills ride along, so the prompt and the picked backend go in one request.
    expect(document.querySelector('[data-slot="follow-up-engine"]')).not.toBeNull()

    // The header badge is now a second, discoverable entrance to that SAME picker. Exercise the
    // real nested controls: a decorative test node would miss the Radix-menu interaction that
    // matters here (opening the model catalog without dismissing the agent badge first).
    // The usage chip's popover carries the picker under the run's own runner/model facts.
    fireEvent.click(screen.getByRole('button', { name: /^Agent:/ }))
    const badgeMenu = await screen.findByRole('dialog')
    const headerModel = badgeMenu.querySelector(
      '[data-slot="agent-badge-engine-picker"] [data-slot="follow-up-model-pill"]',
    ) as HTMLElement
    expect(headerModel).not.toBeNull()
    fireEvent.pointerDown(headerModel)
    let opus: HTMLElement | undefined
    await waitFor(() => {
      opus = screen.getAllByRole('menuitemradio').find((option) => option.textContent?.includes('opus'))
      expect(opus).toBeDefined()
    })
    fireEvent.click(opus as HTMLElement)
    // Both entrances are renderings of one hook state. Once the popover closes, the dock's model
    // pill reflects the header pick, which is therefore what its eventual /continue POST sends.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Model' }).textContent).toContain('opus'))
  })

  it('the usage chip sits in the dock, right-aligned under the composer, carrying the continuation picker', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    renderView(
      <ThreadView
        run={run('done', {
          runner: 'codex',
          model: 'gpt-5.2-codex',
          inputTokens: 24_600,
          outputTokens: 2_400,
          costUsd: 0.83,
          steps: [
            { id: 'task', name: 'Do the task', kind: 'agent', status: 'done', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
          ],
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    const dock = document.querySelector('[data-slot="thread-dock"]') as HTMLElement
    const badge = dock.querySelector('[data-slot="session-usage"] [data-slot="agent-badge"]') as HTMLElement
    expect(badge).not.toBeNull()
    expect(badge.querySelector('[data-slot="usage-summary"]')?.textContent).toBe('24.6k in · 2.4k out · $0.83')
    // Under the composer, not above it — and nowhere in the header.
    const composer = dock.querySelector('[data-slot="composer"]') as HTMLElement
    expect(composer.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.querySelector('[data-slot="run-header"] [data-slot="agent-badge"]')).toBeNull()
    // The picker rides inside the chip's popover once the run is continuable.
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    await waitFor(() => expect(textarea.disabled).toBe(false))
    fireEvent.click(badge)
    const details = await screen.findByRole('dialog')
    expect(details.querySelector('[data-slot="agent-badge-engine-picker"] [data-slot="follow-up-model-pill"]')).not.toBeNull()
  })

  it('shows a legacy run’s reported model from the current context without its start on the visible page', () => {
    const session = line(1, 'session.started', { sessionId: 's1', backend: 'claude', model: 'claude-opus-5' })
    renderView(
      <ThreadView
        run={run('done', { runner: 'claude' })}
        thread={reduceThread(EVENTS.slice(2))}
        currentThread={reduceThread([session])}
      />,
    )

    expect(screen.getByRole('button', { name: 'Agent: claude, model auto → claude-opus-5' })).toBeTruthy()
  })

  /** #472 — stacked messages render as their own bubbles, after the task. */
  it('renders one bubble per stacked message, in order, with their images', () => {
    renderView(
      <ThreadView
        run={run('queued', {
          queuedMessages: [
            { id: 'm1', text: 'also update the changelog', createdAt: '2026-07-21T10:00:00.000Z' },
            {
              id: 'm2',
              text: 'and bump the version',
              images: ['/api/v1/runs/r1/images/pasted-1.png'],
              createdAt: '2026-07-21T10:01:00.000Z',
            },
          ],
        })}
        thread={reduceThread([])}
      />,
    )
    const bubbles = [...document.querySelectorAll('[data-slot="user-bubble"]')].map(
      (b) => b.textContent ?? '',
    )
    expect(bubbles[0]).toContain('Summarize what this project does.')
    expect(bubbles[1]).toContain('also update the changelog')
    expect(bubbles[2]).toContain('and bump the version')
    expect(
      document.querySelector('img[src="/api/v1/runs/r1/images/pasted-1.png"]'),
    ).not.toBeNull()
  })

  /**
   * The no-regression assertion, at the row-builder level rather than the DOM:
   * an absent stack and an empty one must produce the same rows, and a run with
   * no stack must produce exactly today's rows. Asserting on the shared row builder's
   * keys keeps this free of Radix's per-render generated ids.
   */
  it('builds the same rows whether the stack is absent or empty', () => {
    const keys = (extra: Partial<ApiRun>) =>
      transcriptRows(run('queued', extra)).map((r) => r.key)

    const absent = keys({})
    expect(absent[0]).toBe('task')
    // No `queued:` row is invented for a run that has none.
    expect(absent.some((k) => k.startsWith('queued:'))).toBe(false)
    expect(keys({ queuedMessages: [] })).toEqual(absent)
  })

  it('inserts the stacked rows directly after the task row, in order', () => {
    const keys = transcriptRows(
      run('queued', {
        // Stacked a week after the run and its transcript: the stack stays out of the thread's
        // day sequence (#941), so no separator is invented between the rows this test is about.
        queuedMessages: [
          { id: 'm1', text: 'one', createdAt: '2026-07-21T10:00:00.000Z' },
          { id: 'm2', text: 'two', createdAt: '2026-07-21T10:01:00.000Z' },
        ],
      }),
    ).map((r) => r.key)

    expect(keys.slice(0, 3)).toEqual(['task', 'queued:m1', 'queued:m2'])
    // …and the rest of the transcript is untouched behind them.
    expect(keys.slice(3)).toEqual(
      transcriptRows(run('queued')).map((r) => r.key).slice(1),
    )
  })

  /**
   * Review fix: the affordance callbacks are memoized on the mutations' `mutateAsync`
   * functions, not on the mutation RESULT objects — TanStack returns a fresh result object
   * every render, which would rebuild every thread row each time and defeat the memo that
   * exists because these threads get big enough to virtualize.
   *
   * Asserted as the observable consequence: re-rendering with identical inputs neither
   * duplicates nor loses the affordances, and the row builder is pure.
   */
  it('re-renders a queued run without duplicating or losing the affordances', () => {
    const fixture = run('queued', {
      queuedMessages: [{ id: 'm1', text: 'stacked', createdAt: '2026-07-21T10:00:00.000Z' }],
    })
    const thread = reduceThread(EVENTS)

    // The row builder is pure: same inputs, same rows.
    expect(transcriptRows(fixture, thread).map((r) => r.key)).toEqual(
      transcriptRows(fixture, thread).map((r) => r.key),
    )

    const { rerender } = renderView(<ThreadView run={fixture} thread={thread} />)
    expect(screen.getAllByLabelText('Remove message')).toHaveLength(1)
    rerender(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <ThreadView run={fixture} thread={thread} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.getAllByLabelText('Remove message')).toHaveLength(1)
    expect(screen.getAllByLabelText('Edit message')).toHaveLength(1)
  })

  /**
   * #939 — the thread is the draft store's first host. What is asserted here is the WIRING (the
   * composer and the inline editors read the run's own drafts); the hook's own rules — debounce,
   * seed-once, flush, clear-on-send — live in thread-draft.test.tsx.
   */
  describe('in-task drafts', () => {
    const withDrafts = (surfaces: Record<string, { text: string }>) => {
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL) => {
          const path = String(input)
          const body =
            path === '/api/v1/runs/r1/drafts'
              ? {
                  surfaces: Object.fromEntries(
                    Object.entries(surfaces).map(([surface, entry]) => [
                      surface,
                      { ...entry, images: [], updatedAt: '2026-08-30T00:00:00.000Z' },
                    ]),
                  ),
                }
              : path === '/api/v1/providers/status'
                ? { providers: [{ provider: 'claude', status: 'connected', enabled: true }] }
                : []
          return Promise.resolve(
            new Response(JSON.stringify(body), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          )
        }),
      )
      const queryClient = createQueryClient()
      render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />
          </MemoryRouter>
        </QueryClientProvider>,
      )
      return queryClient
    }

    it('puts the stored reply back in the composer on arrival', async () => {
      withDrafts({ composer: { text: 'the correction I was half-way through' } })

      const composer = (await screen.findByLabelText('Reply to the agent')) as HTMLTextAreaElement
      await waitFor(() => expect(composer.value).toBe('the correction I was half-way through'))
    })

    it('keeps the draft under the one-row composer: text, then attach · engine chip · send', async () => {
      withDrafts({ composer: { text: 'still here after the redesign' } })

      const composer = (await screen.findByLabelText('Reply to the agent')) as HTMLTextAreaElement
      await waitFor(() => expect(composer.value).toBe('still here after the redesign'))
      // The engine chip is ONE value on the control row (design Proposal 5), after the paperclip.
      const row = document.querySelector('[data-slot="composer-footer-start"]') as HTMLElement
      expect(row.querySelector('[data-slot="run-engine"]')?.textContent).toBe('claude·auto')
      expect(row.querySelector('[data-slot="run-engine"] button')).toBeNull()
      expect(screen.getByLabelText('Attach files').compareDocumentPosition(row.querySelector('[data-slot="run-engine"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      // The send chord is a kbd hint beside Send; a live session has no Options to offer.
      expect(document.querySelector('[data-slot="composer-send-hint"]')?.textContent).toBe('↵')
      expect(screen.queryByRole('button', { name: 'Options' })).toBeNull()
    })

    /**
     * The seam between the draft store (#939) and the composer's delivery re-route
     * (deliver-prompt.ts): the draft is held open across the send, so the ONE thing that must
     * not happen is a recovered send leaving the message sitting in the box as though it had
     * failed. The record here says `done` while the run is actually running — the reported
     * drift — so `POST /continue` is refused, the record is refetched, and the reply goes to
     * the live session instead. The draft clears because the message landed.
     */
    it('clears the draft when a refused Continue is re-routed to the live session', async () => {
      const sent: { path: string; method: string; body: unknown }[] = []
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
          const path = String(input)
          const method = init.method ?? 'GET'
          sent.push({ path, method, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
          const json = (body: unknown, status = 200) =>
            Promise.resolve(
              new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
            )
          if (path === '/api/v1/runs/r1/continue') return json({ error: 'run is still active' }, 409)
          // The truth the stale record was missing: the run is live again.
          if (path === '/api/v1/runs/r1' && method === 'GET') return json(run('running'))
          if (path === '/api/v1/runs/r1/messages') return json({ delivered: true })
          if (path === '/api/v1/providers/status')
            return json({ providers: [{ provider: 'claude', status: 'connected', enabled: true }] })
          if (path === '/api/v1/runs/r1/drafts') return json({ surfaces: {} })
          return json([])
        }),
      )
      render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter>
            <ThreadView
              run={run('done', { steps: [{ id: 'task', kind: 'agent', sessionId: 'sess-1' }] as ApiRun['steps'] })}
              thread={reduceThread(EVENTS)}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      )

      const composer = (await screen.findByLabelText('Reply to the agent')) as HTMLTextAreaElement
      // The composer's OWN send — on a continuable run the header offers a `Continue` button too,
      // and this test is about the one the typed reply rides.
      const send = () =>
        composer.closest('[data-slot="composer"]')?.querySelector<HTMLButtonElement>(
          'button[aria-label="Continue"]',
        )
      await waitFor(() => expect(send()?.disabled).toBe(false))
      fireEvent.change(composer, { target: { value: 'one more thing' } })
      fireEvent.click(send() as HTMLButtonElement)

      await waitFor(() =>
        expect(sent.find((r) => r.method === 'POST' && r.path === '/api/v1/runs/r1/messages')?.body)
          .toMatchObject({ text: 'one more thing' }),
      )
      // Landed, so the box is empty — not restored as a failed send would be.
      await waitFor(() => expect(composer.value).toBe(''))
    })

    /** #2668: the thread renders only server events, so a send used to show nothing until the
     *  server wrote its `user-message`. It shows at once now, and a refusal takes it away again. */
    it('shows a sent message at once as a pending bubble, and drops it when the send fails', async () => {
      let answer!: (response: Response) => void
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL) => {
          const path = String(input)
          const json = (body: unknown) =>
            Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }))
          if (path === '/api/v1/runs/r1/messages') return new Promise<Response>((resolve) => { answer = resolve })
          if (path === '/api/v1/providers/status')
            return json({ providers: [{ provider: 'claude', status: 'connected', enabled: true }] })
          if (path === '/api/v1/runs/r1/drafts') return json({ surfaces: {} })
          return json([])
        }),
      )
      render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter>
            <ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />
            <Toaster />
          </MemoryRouter>
        </QueryClientProvider>,
      )
      const composer = (await screen.findByLabelText('Reply to the agent')) as HTMLTextAreaElement
      const send = () =>
        composer.closest('[data-slot="composer"]')!.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!
      fireEvent.change(composer, { target: { value: 'please also update the docs' } })
      await waitFor(() => expect(send().disabled).toBe(false))
      fireEvent.click(send())

      const pending = await waitFor(() => {
        const bubble = document.querySelector('[data-slot="pending-user-message"]')
        expect(bubble).not.toBeNull()
        return bubble!
      })
      expect(pending.textContent).toContain('please also update the docs')
      expect(pending.textContent).toContain('Sending…')

      await act(async () => {
        answer(new Response(JSON.stringify({ error: 'session closed' }), { status: 409, headers: { 'content-type': 'application/json' } }))
      })
      await waitFor(() => expect(document.querySelector('[data-slot="pending-user-message"]')).toBeNull())
    })

    describe('pending bubbles (#2668)', () => {
      function mountThread(record: ApiRun, response: unknown, thread = reduceThread(EVENTS)) {
        vi.stubGlobal(
          'fetch',
          vi.fn((input: RequestInfo | URL) => {
            const path = String(input)
            const json = (body: unknown) =>
              Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }))
            if (path === '/api/v1/runs/r1/messages') return json(response)
            if (path === '/api/v1/providers/status')
              return json({ providers: [{ provider: 'claude', status: 'connected', enabled: true }] })
            if (path === '/api/v1/runs/r1/drafts') return json({ surfaces: {} })
            return json([])
          }),
        )
        const client = createQueryClient()
        const tree = (next: ApiRun) => (
          <QueryClientProvider client={client}>
            <MemoryRouter>
              <main data-slot="main">
                <ThreadView run={next} thread={thread} />
              </main>
            </MemoryRouter>
          </QueryClientProvider>
        )
        const view = render(tree(record))
        return { rerender: (next: ApiRun) => view.rerender(tree(next)) }
      }
      async function sendReply(text: string) {
        const composer = (await screen.findByLabelText(/Reply to the agent|Message/)) as HTMLTextAreaElement
        const button = () =>
          composer.closest('[data-slot="composer"]')!.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!
        fireEvent.change(composer, { target: { value: text } })
        await waitFor(() => expect(button().disabled).toBe(false))
        fireEvent.click(button())
      }
      const bubbles = () => [...document.querySelectorAll<HTMLElement>('[data-slot="pending-user-message"]')]
      const expectLabel = (label: string) =>
        waitFor(() => expect(bubbles().map((bubble) => bubble.textContent).join()).toContain(label))

      it('sits in a right-aligned column and re-pins a reader at the bottom', async () => {
        mountThread(run('waiting'), { delivered: true })
        const scroller = document.querySelector<HTMLElement>('[data-slot="main"]')!
        // A thread that is exactly one bubble taller once the bubble is drawn.
        Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 400 })
        Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => 1000 + bubbles().length * 100 })
        await sendReply('and the docs')
        await expectLabel('Sent — waiting for the session…')
        expect(bubbles()[0]!.className).toContain('flex flex-col items-end')
        expect(scroller.scrollTop).toBe(700)
      })

      /** The dock is inside the scroller, and typing grows it: pressing Send must not unpin. */
      it('stays pinned when Send is pressed after the composer grew', async () => {
        mountThread(run('waiting'), { delivered: true })
        const scroller = document.querySelector<HTMLElement>('[data-slot="main"]')!
        Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 400 })
        // 200px short of the tail, as after a seven-line draft.
        Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => 1200 + bubbles().length * 100 })
        scroller.scrollTop = 600
        await screen.findByLabelText('Reply to the agent')
        fireEvent.pointerDown(document.querySelector('[data-slot="composer"] button[aria-label="Send"]')!)
        await sendReply('seven lines')
        await expectLabel('Sent — waiting for the session…')
        expect(scroller.scrollTop).toBe(900)
      })

      it('says a deferred send waits for the current turn, then for the session', async () => {
        const view = mountThread(run('running'), { deferred: true })
        await sendReply('after this turn')
        await expectLabel('Queued — waiting for current turn…')
        view.rerender(run('waiting'))
        await expectLabel('Queued — waiting for the session…')
        view.rerender(run('cancelled'))
        await waitFor(() => expect(bubbles()).toEqual([]))
      })

      it('draws the server deferred list once, instead of its own copy', async () => {
        const view = mountThread(run('running'), { deferred: true })
        await sendReply('after this turn')
        await expectLabel('Queued — waiting for current turn…')
        view.rerender({
          ...run('running'),
          deferredMessages: [{ id: 'd1', text: 'after this turn', imageCount: 0, createdAt: '2026-01-01T00:00:00Z' }],
        } as ApiRun)
        await waitFor(() => expect(bubbles()).toHaveLength(1))
        expect(bubbles()[0]!.textContent).toContain('Queued — waiting for current turn…')
      })

      it('keeps the queued placeholder while a send to a queued run is in flight', () => {
        addPendingMessage('r1', 'one more thing', 0)
        mountThread(run('queued'), { queued: true }, reduceThread([]))
        expect(bubbles()).toHaveLength(1)
        expect(document.querySelector('[data-slot="queued-state"]')).not.toBeNull()
      })
    })

    // ---- diff comments (self-review) ------------------------------------------------------

    const DIFF_COMMENTS = [
      { id: 'c1', path: 'src/app/page.tsx', side: 'new', line: 11, body: 'use the shared import', excerpt: 'import {' },
      { id: 'c2', path: 'src/lib/util.ts', side: 'old', line: 4, body: 'why drop this?', excerpt: 'export const x = 1' },
    ]
    const ok = () =>
      new Response(JSON.stringify({ delivered: true }), { status: 200, headers: { 'content-type': 'application/json' } })

    /** The one fetch stub for the diff-comment cases: two stored comments, a `/messages` answer
     *  the case picks, an optional skill catalog, and a recorded request log. */
    const withDiffCommentDraft = (messages: () => Response, skills: { name: string }[] = []) => {
      const sent: { path: string; method: string; body: unknown }[] = []
      // Typing `/` opens the skill autocomplete, whose popover measures itself — jsdom has no observer.
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      )
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
          const path = String(input)
          const method = init.method ?? 'GET'
          sent.push({ path, method, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
          const json = (body: unknown) =>
            Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }))
          if (path === '/api/v1/runs/r1/messages') return Promise.resolve(messages())
          if (path === '/api/v1/providers/status')
            return json({ providers: [{ provider: 'claude', status: 'connected', enabled: true }] })
          if (path.includes('/api/v1/skills'))
            return json(skills.map((skill) => ({ ...skill, description: '', path: `/s/${skill.name}.md`, source: 'project' })))
          if (path === '/api/v1/runs/r1/drafts') {
            return json({
              surfaces: {
                'diff-comments': { text: JSON.stringify(DIFF_COMMENTS), images: [], updatedAt: '2026-10-02T00:00:00.000Z' },
              },
            })
          }
          if (path.startsWith('/api/v1/runs/r1/drafts/'))
            return json({ text: '', images: [], updatedAt: '2026-10-02T00:00:00.000Z' })
          return json([])
        }),
      )
      render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter>
            <ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />
            <Toaster />
          </MemoryRouter>
        </QueryClientProvider>,
      )
      const commentWrites = () =>
        sent
          .filter((r) => r.method === 'PUT' && r.path === '/api/v1/runs/r1/drafts/diff-comments')
          .map((r) => (r.body as { text: string }).text)
      const posted = () => sent.find((r) => r.method === 'POST' && r.path === '/api/v1/runs/r1/messages')?.body as
        | { text: string }
        | undefined
      const composer = () => screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
      const sendButton = () =>
        composer().closest('[data-slot="composer"]')!.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!
      return { commentWrites, posted, composer, sendButton }
    }

    /**
     * Self-review: comments left on the Changes tab are draft items in the composer (one chip
     * each), are a sendable message on their own, ride the reply as one review block, and are
     * dropped from the draft store once it landed.
     */
    it('sends the diff comments drafted on the Changes tab with the next message', async () => {
      const { commentWrites, posted, sendButton } = withDiffCommentDraft(ok)

      const chip = await screen.findByText('page.tsx +11')
      expect(chip.closest('[data-slot="composer"]')).not.toBeNull()
      expect(screen.getByText('util.ts −4')).not.toBeNull()
      // Nothing typed — the comments alone make it a message.
      await waitFor(() => expect(sendButton().disabled).toBe(false))
      fireEvent.click(sendButton())

      await waitFor(() =>
        expect(posted()?.text).toContain('`src/app/page.tsx` line 11:\n\n  ```\n  import {\n  ```\n\n  use the shared import'),
      )
      expect(posted()?.text).toContain('`src/lib/util.ts` line 4 (removed line):')
      await waitFor(() => expect(screen.queryByText('page.tsx +11')).toBeNull())
      await waitFor(() => expect(commentWrites()).toContain(''))
    })

    it('keeps the diff comments when the send is rejected', async () => {
      const { commentWrites, posted, sendButton } = withDiffCommentDraft(
        () => new Response(JSON.stringify({ error: 'session gone' }), { status: 500, headers: { 'content-type': 'application/json' } }),
      )
      await screen.findByText('page.tsx +11')
      await waitFor(() => expect(sendButton().disabled).toBe(false))
      fireEvent.click(sendButton())

      await waitFor(() => expect(posted()).toBeDefined())
      // Let the rejection settle, then: the chips are still there and nothing emptied the store.
      await waitFor(() => expect(sendButton().disabled).toBe(false))
      expect(screen.getByText('page.tsx +11')).not.toBeNull()
      expect(commentWrites()).toEqual([])
    })

    it('never folds the diff comments into an Alt quick reply', async () => {
      const { commentWrites, posted } = withDiffCommentDraft(ok)
      await screen.findByText('page.tsx +11')

      fireEvent.keyDown(window, { code: 'KeyC', key: 'c', altKey: true })

      await waitFor(() => expect(posted()).toMatchObject({ text: 'Continue.' }))
      expect(screen.getByText('page.tsx +11')).not.toBeNull()
      expect(commentWrites()).toEqual([])
    })

    /** A backend's own command takes what follows it as ARGUMENTS — appended comments would be
     *  swallowed by it and then cleared as though the agent had read them. */
    it('keeps the diff comments out of a backend slash command, and says so', async () => {
      const { commentWrites, posted, composer, sendButton } = withDiffCommentDraft(ok)
      await screen.findByText('page.tsx +11')

      fireEvent.change(composer(), { target: { value: '/compact' } })
      fireEvent.click(sendButton())

      await waitFor(() => expect(posted()).toMatchObject({ text: '/compact' }))
      expect(await screen.findByText(/Diff comments kept — \/compact is a command/)).not.toBeNull()
      expect(screen.getByText('page.tsx +11')).not.toBeNull()
      expect(commentWrites()).toEqual([])
    })

    it('adds a passage of the reply as ONE quote chip, however often Add to chat is pressed', async () => {
      const { commentWrites, posted, composer, sendButton } = withDiffCommentDraft(ok)
      await screen.findByText('page.tsx +11')
      const box = Range.prototype.getBoundingClientRect
      Range.prototype.getBoundingClientRect = () =>
        ({ top: 300, bottom: 320, left: 100, width: 200, height: 20, right: 300, x: 100, y: 300, toJSON: () => ({}) }) as DOMRect
      try {
        const paragraph = screen.getByText('cockpit').closest('p')!
        const addTwice = async () => {
          for (let i = 0; i < 2; i++) {
            const range = document.createRange()
            range.selectNodeContents(paragraph)
            window.getSelection()!.removeAllRanges()
            window.getSelection()!.addRange(range)
            await act(async () => {
              fireEvent.pointerUp(paragraph)
              await new Promise((resolve) => setTimeout(resolve, 0))
            })
            fireEvent.click(await screen.findByRole('button', { name: /Add to chat/ }))
          }
        }
        await addTwice()
        await waitFor(() => expect(document.querySelectorAll('[data-slot="diff-comment-chip"][data-kind="quote"]')).toHaveLength(1))
        await waitFor(() => expect(commentWrites().at(-1)).toContain('"kind":"quote"'))
        expect(JSON.parse(commentWrites().at(-1)!).filter((c: { kind?: string }) => c.kind === 'quote')).toHaveLength(1)

        // Held back from a backend command with the line comments — and named for what they are.
        fireEvent.change(composer(), { target: { value: '/compact' } })
        fireEvent.click(sendButton())
        await waitFor(() => expect(posted()).toMatchObject({ text: '/compact' }))
        expect(await screen.findByText(/^Comments kept — \/compact is a command/)).not.toBeNull()
      } finally {
        Range.prototype.getBoundingClientRect = box
      }
    })

    it('lets the diff comments ride a registry skill, which the server expands', async () => {
      const { commentWrites, posted, composer, sendButton } = withDiffCommentDraft(ok, [{ name: 'fix-review' }])
      await screen.findByText('page.tsx +11')
      // The catalog decides it — wait until it has arrived.
      await waitFor(() => expect(document.querySelector('[data-slot="composer"]')).not.toBeNull())
      await new Promise((resolve) => setTimeout(resolve, 50))

      fireEvent.change(composer(), { target: { value: '/fix-review please' } })
      fireEvent.click(sendButton())

      await waitFor(() => expect(posted()?.text.startsWith('/fix-review please\n\nReview comments on the diff:')).toBe(true))
      await waitFor(() => expect(commentWrites()).toContain(''))
    })

    it('drops one comment from its chip and keeps the others; the last one empties the stored list', async () => {
      const { commentWrites } = withDiffCommentDraft(ok)
      await screen.findByText('page.tsx +11')

      fireEvent.click(screen.getByRole('button', { name: 'Remove comment on page.tsx line 11' }))
      expect(screen.queryByText('page.tsx +11')).toBeNull()
      expect(screen.getByText('util.ts −4')).not.toBeNull()
      await waitFor(() => expect(commentWrites().length).toBeGreaterThan(0))
      expect(JSON.parse(commentWrites().at(-1)!)).toEqual([DIFF_COMMENTS[1]])

      fireEvent.click(screen.getByRole('button', { name: 'Remove comment on util.ts removed line 4' }))
      await waitFor(() => expect(commentWrites().at(-1)).toBe(''))
    })

    it('leaves the composer empty when this task has no draft — including another surface\'s', async () => {
      const queryClient = withDrafts({ 'review-notes': { text: 'notes, not a reply' } })

      const composer = (await screen.findByLabelText('Reply to the agent')) as HTMLTextAreaElement
      // Wait for the answer to actually land — asserting "empty" before it arrives proves nothing.
      await waitFor(() =>
        expect(queryClient.getQueryData(queryKeys.runs.drafts('r1'))).toBeDefined(),
      )
      expect(composer.value).toBe('')
    })

    it('re-opens a queued message\'s editor holding its unsaved edit, and only that one', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL) => {
          const path = String(input)
          const body =
            path === '/api/v1/runs/r1/drafts'
              ? {
                  surfaces: {
                    'message:m1': {
                      text: 'the edit I never saved',
                      images: [],
                      updatedAt: '2026-08-30T00:00:00.000Z',
                    },
                  },
                }
              : []
          return Promise.resolve(
            new Response(JSON.stringify(body), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          )
        }),
      )
      render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter>
            <ThreadView
              run={run('queued', {
                queuedMessages: [
                  { id: 'm1', text: 'first', createdAt: '2026-07-21T10:00:00.000Z' },
                  { id: 'm2', text: 'second', createdAt: '2026-07-21T10:01:00.000Z' },
                ],
              })}
              thread={reduceThread([])}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      )

      const editors = await screen.findAllByLabelText('Edit the message')
      expect(editors).toHaveLength(1)
      expect((editors[0] as HTMLTextAreaElement).value).toBe('the edit I never saved')
      // The other message's bubble stays closed and untouched.
      expect(screen.getByText('second')).toBeTruthy()
    })

    it('does not carry a restored prompt draft into the next task', async () => {
      // The transcript keys the prompt row by the constant 'task', so walking from one task to
      // another swaps `UserBubble`'s props instead of unmounting it. Before the reset in
      // `thread-items.tsx`, task A's restored editor stayed open over task B's prompt and the
      // first keystroke filed A's text under B — the leak `thread-draft.ts` promises against.
      const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input)
        const body =
          path === '/api/v1/runs/r1/drafts'
            ? {
                surfaces: {
                  'task-prompt': {
                    text: 'DRAFT OF TASK ONE',
                    images: [],
                    updatedAt: '2026-08-30T00:00:00.000Z',
                  },
                },
              }
            : path === '/api/v1/runs/r2/drafts'
              ? { surfaces: {} }
              : path === '/api/v1/providers/status'
                ? { providers: [{ provider: 'claude', status: 'connected', enabled: true }] }
                : []
        void init
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        )
      })
      vi.stubGlobal('fetch', fetchMock)

      const view = (id: string) => (
        <ThreadView run={run('queued', { id })} thread={reduceThread([])} />
      )
      const queryClient = createQueryClient()
      const { rerender } = render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>{view('r1')}</MemoryRouter>
        </QueryClientProvider>,
      )

      // Task one's prompt editor opens by itself holding the stored draft — the feature working.
      const opened = await screen.findAllByLabelText('Edit the message')
      expect((opened[0] as HTMLTextAreaElement).value).toBe('DRAFT OF TASK ONE')

      rerender(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>{view('r2')}</MemoryRouter>
        </QueryClientProvider>,
      )

      await waitFor(() =>
        expect(queryClient.getQueryData(queryKeys.runs.drafts('r2'))).toBeDefined(),
      )
      // Task two has no draft, so nothing should be open and nothing should be written to it.
      expect(screen.queryAllByLabelText('Edit the message')).toHaveLength(0)
      expect(
        fetchMock.mock.calls.filter(
          ([input, init]) =>
            String(input).startsWith('/api/v1/runs/r2/drafts/') &&
            (init as RequestInit | undefined)?.method === 'PUT',
        ),
      ).toHaveLength(0)
    })
  })

  /** #472 — the edit/remove affordances exist only while the run is queued. */
  it('offers edit + remove on stacked bubbles and edit-only on the prompt, while queued', () => {
    renderView(
      <ThreadView
        run={run('queued', {
          queuedMessages: [{ id: 'm1', text: 'stacked', createdAt: '2026-07-21T10:00:00.000Z' }],
        })}
        thread={reduceThread([])}
      />,
    )
    // The prompt is editable but never removable — a run with no prompt is not a run.
    expect(screen.getByLabelText('Edit the prompt')).toBeTruthy()
    expect(screen.getAllByLabelText('Edit message')).toHaveLength(1)
    expect(screen.getAllByLabelText('Remove message')).toHaveLength(1)
  })

  it('renders the bubbles read-only once the run is running', () => {
    renderView(
      <ThreadView
        run={run('running', {
          queuedMessages: [{ id: 'm1', text: 'stacked', createdAt: '2026-07-21T10:00:00.000Z' }],
        })}
        thread={reduceThread([])}
      />,
    )
    expect(screen.queryByLabelText('Edit the prompt')).toBeNull()
    expect(screen.queryByLabelText('Edit message')).toBeNull()
    expect(screen.queryByLabelText('Remove message')).toBeNull()
  })

  it('PATCHes the edited text, and Escape cancels without writing', async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = []

    renderView(
      <ThreadView
        run={run('queued', {
          queuedMessages: [{ id: 'm1', text: 'typo here', createdAt: '2026-07-21T10:00:00.000Z' }],
        })}
        thread={reduceThread([])}
      />,
    )
    // Stubbed AFTER render: renderView installs its own fetch stub, and the mutations
    // only fire on the clicks below.
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          method: init?.method ?? 'GET',
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        })
        // GET answers `[]`: our own invalidateQueries refetches the runs LIST, and the
        // header's queuePositions would choke on a non-array.
        const body = (init?.method ?? 'GET') === 'GET' ? '[]' : '{}'
        return Promise.resolve(
          new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }),
        )
      }),
    )

    // Escape first: opens the editor, changes the text, cancels — nothing is written.
    fireEvent.click(screen.getAllByLabelText('Edit message')[0]!)
    fireEvent.change(screen.getByLabelText('Edit the message'), { target: { value: 'discarded' } })
    fireEvent.keyDown(screen.getByLabelText('Edit the message'), { key: 'Escape' })
    expect(screen.queryByLabelText('Edit the message')).toBeNull()
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false)

    // Then a real edit.
    fireEvent.click(screen.getAllByLabelText('Edit message')[0]!)
    fireEvent.change(screen.getByLabelText('Edit the message'), { target: { value: 'fixed now' } })
    fireEvent.click(screen.getByText('Save'))

    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true))
    const patch = calls.find((c) => c.method === 'PATCH')!
    expect(patch.url).toContain('/queued-messages/m1')
    expect(patch.body).toMatchObject({ text: 'fixed now' })
  })

  it('keeps a failed edit open and surfaces the server error', async () => {
    renderView(
      <ThreadView
        run={run('queued', {
          queuedMessages: [{ id: 'm1', text: 'typo here', createdAt: '2026-07-21T10:00:00.000Z' }],
        })}
        thread={reduceThread([])}
      />,
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(
        new Response(JSON.stringify({ error: 'run already started' }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        }),
      )),
    )

    fireEvent.click(screen.getAllByLabelText('Edit message')[0]!)
    fireEvent.change(screen.getByLabelText('Edit the message'), { target: { value: 'fixed now' } })
    fireEvent.click(screen.getByText('Save'))

    expect((await screen.findByRole('alert')).textContent).toContain('run already started')
    expect((screen.getByLabelText('Edit the message') as HTMLTextAreaElement).value).toBe('fixed now')
  })

  it('DELETEs a removed message', async () => {
    const calls: string[] = []

    renderView(
      <ThreadView
        run={run('queued', {
          queuedMessages: [{ id: 'm1', text: 'remove me', createdAt: '2026-07-21T10:00:00.000Z' }],
        })}
        thread={reduceThread([])}
      />,
    )
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET') === 'DELETE') calls.push(String(input))
        // GET answers `[]`: our own invalidateQueries refetches the runs LIST, and the
        // header's queuePositions would choke on a non-array.
        const body = (init?.method ?? 'GET') === 'GET' ? '[]' : '{}'
        return Promise.resolve(
          new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }),
        )
      }),
    )
    fireEvent.click(screen.getAllByLabelText('Remove message')[0]!)
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toContain('/queued-messages/m1')
  })

  it('PATCHes the run itself when the initial prompt is edited', async () => {
    const bodies: unknown[] = []

    renderView(<ThreadView run={run('queued')} thread={reduceThread([])} />)
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET') === 'PATCH' && !String(input).includes('queued-messages')) {
          bodies.push(init?.body ? JSON.parse(String(init.body)) : undefined)
        }
        // GET answers `[]`: our own invalidateQueries refetches the runs LIST, and the
        // header's queuePositions would choke on a non-array.
        const body = (init?.method ?? 'GET') === 'GET' ? '[]' : '{}'
        return Promise.resolve(
          new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }),
        )
      }),
    )
    fireEvent.click(screen.getByLabelText('Edit the prompt'))
    fireEvent.change(screen.getByLabelText('Edit the message'), { target: { value: 'a better prompt' } })
    fireEvent.click(screen.getByText('Save'))

    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({ task: 'a better prompt' })
  })

  /** #472 — a queued run has not started, so its prompt is still authorable. */
  it('queued → the composer is ENABLED with its own placeholder and hint, and no Continue', () => {
    renderView(<ThreadView run={run('queued')} thread={reduceThread(EVENTS)} />)
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    expect(textarea.disabled).toBe(false)
    expect(textarea.placeholder).toBe('Add to the prompt — sent when the run starts…')
    expect(document.querySelector('[data-slot="queued-hint"]')?.textContent).toContain(
      'folded into the prompt before the run starts',
    )
    // Continue is meaningless for a run that has not run, so no engine pills either.
    expect(document.querySelector('[data-slot="follow-up-engine"]')).toBeNull()
  })

  /**
   * The scope boundary: the queued branch is `queued` ONLY, and the composer only stays live
   * on a closed run that HAS a session to resume. This `done` run has none, so it is the one
   * remaining genuinely-disabled state — and it is told so honestly, without offering a
   * Continue it cannot perform.
   */
  it('closed with no resumable session → disabled composer, and no Continue invented', () => {
    renderView(<ThreadView run={run('done')} thread={reduceThread(EVENTS)} />)
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    expect(textarea.disabled).toBe(true)
    expect(textarea.placeholder).toBe('Session closed — no session to resume.')
    expect(document.querySelector('[data-slot="follow-up-engine"]')).toBeNull()
    expect(document.querySelector('[data-slot="queued-hint"]')).toBeNull()
  })

  it('done → the closed footer; failed → the danger footer carrying the run error', () => {
    renderView(<ThreadView run={run('done')} thread={reduceThread(EVENTS)} />)
    expect(document.querySelector('[data-slot="thread-footer"]')?.textContent).toBe('Session closed')
    cleanup()

    renderView(<ThreadView run={run('failed', { error: 'checks failed' })} thread={reduceThread(EVENTS)} />)
    const footer = document.querySelector('[data-slot="thread-footer"]')
    expect(footer?.textContent).toBe('Session failed — checks failed')
    expect(footer?.className).toContain('text-danger')
  })

  /**
   * #526 at the surface the user actually reported: run `6ab44452` (`om-prepare-issue`) created
   * issue #524, declared `CEZ:ISSUE` and no `CEZ:PR`, and had one incidental PR (#454) scraped
   * out of its duplicate-search output. The footer linked #454 and never linked #524. Asserting
   * on the rendered anchors — not just the helpers — is what makes deleting or miswiring the
   * JSX fail.
   */
  it('an issue-subject closed run SYNTHESIZES its issue link from the project repo (#526)', async () => {
    renderView(
      <ThreadView
        run={run('done', {
          issueNumber: 524,
          markerRefs: { issue: 524 },
          referencedPullRequestUrl: 'https://github.com/open-mercato/cezar/pull/454',
          referencedPrCandidates: ['https://github.com/open-mercato/cezar/pull/454'],
        })}
        thread={reduceThread(EVENTS)}
      />,
      undefined,
      { repo: { root: '/repo', branch: 'main', remote: 'git@github.com:open-mercato/cezar.git' } },
    )
    await waitFor(() => {
      expect(document.querySelector('[data-slot="issue-link"]')).not.toBeNull()
    })
    const footer = document.querySelector('[data-slot="thread-footer"]')
    expect(footer?.querySelector('[data-slot="issue-link"]')?.getAttribute('href')).toBe(
      'https://github.com/open-mercato/cezar/issues/524',
    )
    expect(footer?.querySelector('[data-slot="issue-link"]')?.textContent).toContain('Issue')
    expect(footer?.querySelector('[data-slot="pr-link"]')).toBeNull()
  })

  /**
   * `/health` is workspace-level — the server builds it from the BOOT project's root whatever
   * the URL is scoped to. So a task belonging to another registered project must synthesize
   * nothing: a link built from the boot project's remote would name a completely different
   * repository, which is #526's defect wearing a different hat.
   */
  it('a task in a non-boot project synthesizes no issue link — health names the wrong repo (#526)', async () => {
    const issueRun = run('done', { markerRefs: { issue: 524 } })
    const health = {
      bootProject: 'cezar',
      repo: { root: '/repo', branch: 'main', remote: 'git@github.com:open-mercato/cezar.git' },
    }

    // Control — unscoped IS the boot project, so health's remote really is this task's repo.
    renderView(<ThreadView run={issueRun} thread={reduceThread(EVENTS)} />, undefined, health)
    await waitFor(() => {
      expect(document.querySelector('[data-slot="issue-link"]')?.getAttribute('href')).toBe(
        'https://github.com/open-mercato/cezar/issues/524',
      )
    })
    cleanup()

    // Scoped to a DIFFERENT registered project: same health, and the link must stay away.
    const { queryClient } = renderView(
      <ProjectScopeProvider projectId="other-project">
        <ThreadView run={issueRun} thread={reduceThread(EVENTS)} />
      </ProjectScopeProvider>,
      undefined,
      health,
    )
    // Health HAS arrived under this scope — the missing link is a refusal, not a slow render.
    await waitFor(() => expect(queryClient.getQueryData(queryKeys.health)).toBeDefined())
    expect(document.querySelector('[data-slot="issue-link"]')).toBeNull()
  })

  it('a PR-subject closed run still gets its PR link and no invented issue link (#526)', () => {
    renderView(
      <ThreadView
        run={run('done', { pullRequestUrl: 'https://github.com/open-mercato/cezar/pull/900' })}
        thread={reduceThread(EVENTS)}
      />,
      undefined,
      { repo: { root: '/repo', branch: 'main', remote: 'git@github.com:open-mercato/cezar.git' } },
    )
    const footer = document.querySelector('[data-slot="thread-footer"]')
    expect(footer?.querySelector('[data-slot="pr-link"]')?.getAttribute('href')).toBe(
      'https://github.com/open-mercato/cezar/pull/900',
    )
    expect(footer?.querySelector('[data-slot="issue-link"]')).toBeNull()
  })

  it('running → no footer (the stream itself is the status), and no invented empty state', () => {
    renderView(<ThreadView run={run('running')} thread={reduceThread(EVENTS)} />)
    expect(document.querySelector('[data-slot="thread-footer"]')).toBeNull()
    expect(document.querySelector('[data-slot="thread-empty"]')).toBeNull()
  })

  it('an eventless run says so instead of rendering blank space', () => {
    renderView(<ThreadView run={run('running')} thread={reduceThread([])} />)
    expect(document.querySelector('[data-slot="thread-empty"]')?.textContent).toBe('No session events yet.')
  })

  it('an eventless QUEUED run gets the queued placeholder, not the generic empty line (#351)', () => {
    renderView(<ThreadView run={run('queued')} thread={reduceThread([])} />)
    const placeholder = document.querySelector('[data-slot="queued-state"]')
    expect(placeholder?.textContent).toContain('Waiting for a free agent slot')
    expect(placeholder?.textContent).toContain('quick-task · starts automatically')
    expect(document.querySelector('[data-slot="thread-empty"]')).toBeNull()
  })

  it('a queued run waiting for a worktree slot says so and keeps Start now (spec 2026-12-04-machine-resource-caps)', () => {
    renderView(<ThreadView run={run('queued', { queueWaitReason: { kind: 'worktree-slot', limit: 6 } })} thread={reduceThread([])} />)
    const placeholder = document.querySelector('[data-slot="queued-state"]')
    expect(placeholder?.textContent).toContain('Waiting for a worktree slot: 6 active on this computer')
    expect(placeholder?.textContent).toContain('starts automatically when a task session ends or idles out')
    expect(document.querySelector('[data-slot="start-now"]')).not.toBeNull()
  })

  it('a queued run on a full slot cap says how many run and keeps Start now', () => {
    renderView(<ThreadView run={run('queued', { queueWaitReason: { kind: 'parallel-slot', running: 3, limit: 3, scope: 'workspace' } })} thread={reduceThread([])} />)
    const placeholder = document.querySelector('[data-slot="queued-state"]')
    expect(placeholder?.textContent).toContain('Waiting for a free agent slot: 3 of 3 running across projects')
    expect(placeholder?.textContent).toContain('quick-task · starts automatically when a slot frees up')
    expect(document.querySelector('[data-slot="start-now"]')).not.toBeNull()
  })

  it('a queued run held for a pending restart says so and offers no Start now', () => {
    renderView(<ThreadView run={run('queued', { queueWaitReason: { kind: 'restart-pending' } })} thread={reduceThread([])} />)
    const placeholder = document.querySelector('[data-slot="queued-state"]')
    expect(placeholder?.textContent).toContain('Held for a pending restart: starts once cezar restarts')
    expect(placeholder?.textContent).toContain('quick-task · starts automatically after the restart')
    expect(document.querySelector('[data-slot="start-now"]')).toBeNull()
  })

  it('Start now posts start-now even after a pre-start note; a usage-limit hold hides it', async () => {
    const urlOf = (input: RequestInfo | URL) => (input instanceof Request ? input.url : String(input))
    const fetchMock = vi.fn((input: RequestInfo | URL) =>
      Promise.resolve(
        new Response(urlOf(input).endsWith('/start-now') ? '{"started":true}' : '[]', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    )
    const thread = reduceThread([line(1, 'note', { message: 'model naming unavailable' })])
    const { unmount } = renderView(<ThreadView run={run('queued')} thread={thread} />)
    expect(document.querySelector('[data-slot="note-line"]')?.textContent).toContain('model naming unavailable')
    vi.stubGlobal('fetch', fetchMock) // after renderView, which stubs its own
    fireEvent.click(document.querySelector('[data-slot="start-now"]') as HTMLElement)
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => urlOf(url).endsWith('/start-now'))).toBe(true))
    unmount()

    renderView(<ThreadView run={run('queued', { queueWaitReason: { kind: 'account-resume' } })} thread={thread} />)
    expect(document.querySelector('[data-slot="start-now"]')).toBeNull()
  })

  it('the queued placeholder\'s Run First posts promote, also under a usage-limit hold', async () => {
    const urlOf = (input: RequestInfo | URL) => (input instanceof Request ? input.url : String(input))
    const fetchMock = vi.fn((_input: RequestInfo | URL) =>
      Promise.resolve(new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })),
    )
    renderView(<ThreadView run={run('queued', { queueWaitReason: { kind: 'account-resume' } })} thread={reduceThread([])} />)
    vi.stubGlobal('fetch', fetchMock)
    fireEvent.click(document.querySelector('[data-slot="promote-run"]') as HTMLElement)
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => urlOf(url).endsWith('/promote'))).toBe(true))
  })

  it('keeps queue controls when a task is re-queued with existing history', () => {
    const thread = reduceThread([...EVENTS, line(EVENTS.length + 1, 'lifecycle', { message: 'cezar restarted — task re-queued' })])
    const { unmount } = renderView(<ThreadView run={run('queued')} thread={thread} />)
    expect(document.querySelector('[data-slot="queued-state"]')).not.toBeNull()

    unmount()
    renderView(<ThreadView run={run('running')} thread={thread} />)
    expect(document.querySelector('[data-slot="queued-state"]')).toBeNull()
  })

  it('no plan → no dock, no header mirror; steps present → the rail renders in the header', () => {
    renderView(
      <ThreadView
        run={run('running', {
          steps: [
            { id: 'task', name: 'Do the task', kind: 'agent', status: 'running', iterations: 1, tokensUsed: 0 },
            { id: 'verify', name: 'Verify', kind: 'check', status: 'pending', iterations: 1, tokensUsed: 0 },
          ],
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    expect(document.querySelector('[data-slot="plan-dock"]')).toBeNull()
    expect(document.querySelector('[data-slot="plan-mirror"]')).toBeNull()
    // The header shows the compact one-line summary (collapsed by default): a dot per step and
    // the active step's name + position. The full rows only mount once it's expanded.
    const summary = document.querySelector('[data-slot="workflow-steps"]')
    expect(summary).not.toBeNull()
    expect(summary!.textContent).toContain('Do the task')
    expect(summary!.textContent).toContain('step 1 of 2')
    const dots = [...document.querySelectorAll('[data-slot="step-dot"]')]
    expect(dots.map((dot) => dot.getAttribute('data-visual'))).toEqual(['active', 'pending'])
    expect(document.querySelector('[data-slot="step-row"]')).toBeNull()
  })

  it('a plan in the stream → the dock above the composer area + the compact header mirror', () => {
    const withPlan: RunEvent[] = [
      ...EVENTS,
      line(8, 'plan.updated', {
        entries: [
          { content: 'Read the docs', status: 'completed' },
          { content: 'Summarize', status: 'in_progress', activeForm: 'Summarizing' },
          { content: 'Reply', status: 'pending' },
        ],
      }),
    ]
    renderView(<ThreadView run={run('running')} thread={reduceThread(withPlan)} />)
    expect(document.querySelector('[data-slot="plan-dock"]')).not.toBeNull()
    expect(document.querySelector('[data-slot="plan-count"]')?.textContent).toBe('· 1/3')
    expect(document.querySelector('[data-slot="plan-mirror"]')?.textContent).toBe('Plan 1/3')
    // No steps on this run — the rail knows to stay away.
    expect(document.querySelector('[data-slot="step-rail"]')).toBeNull()
  })

  // Regression (run 4eb1a980): codex ended its last turn at "1/4" without a final
  // `plan.updated`, and the finished run kept pulsing "in progress" above a closed session.
  it.each([
    ['running', false],
    ['done', true],
    ['review', true],
  ] as const)('a %s run → the plan dock settled=%s', (status, settled) => {
    const withPlan: RunEvent[] = [
      ...EVENTS,
      line(8, 'plan.updated', {
        entries: [
          { content: 'Merge main', status: 'completed' },
          { content: 'Resolve conflicts', status: 'in_progress' },
          { content: 'Push', status: 'pending' },
        ],
      }),
    ]
    renderView(<ThreadView run={run(status)} thread={reduceThread(withPlan)} />)
    const dock = document.querySelector('[data-slot="plan-dock"]')!
    expect(dock.getAttribute('data-settled')).toBe(settled ? 'true' : null)
    expect(dock.querySelector('[data-slot="plan-tag"]') === null).toBe(settled)
    expect(dock.querySelector('.animate-pulse') === null).toBe(settled)
    expect(dock.querySelector('[data-slot="plan-unfinished"]') !== null).toBe(settled)
  })

  it('plan-kind tool cards stay out of the thread — the dock is their surface (#382)', () => {
    const todoInput = {
      todos: [
        { content: 'Read the docs', status: 'completed', activeForm: 'Reading the docs' },
        { content: 'Summarize', status: 'in_progress', activeForm: 'Summarizing' },
      ],
    }
    const events: RunEvent[] = [
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'item.started', {
        item: { kind: 'tool', id: 'toolu_todo', name: 'TodoWrite', toolKind: 'plan', title: 'Update plan', status: 'running', input: todoInput },
      }),
      line(3, 'plan.updated', { entries: todoInput.todos }),
      line(4, 'item.completed', {
        item: { kind: 'tool', id: 'toolu_todo', name: 'TodoWrite', toolKind: 'plan', title: 'Update plan', status: 'completed', input: todoInput },
      }),
    ]
    renderView(<ThreadView run={run('running')} thread={reduceThread(events)} />)
    expect(document.querySelector('[data-slot="tool-card"]')).toBeNull()
    expect(document.querySelector('[data-slot="plan-dock"]')).not.toBeNull()
  })
})

/** The bounded-history routes the thread route hydrates from (progressive-history spec): the
 *  newest page and the compact current-state context. The route-level suites below are about the
 *  RECORD — the auto-resume hint, the read receipt — not the transcript, so they answer both with
 *  an honest empty session. A catch-all `{}` would not do: these are typed payloads the hook
 *  reads directly, so an unmodelled route makes the whole thread fail for a reason that has
 *  nothing to do with what the test is proving. */
const EMPTY_HISTORY_PAGE = {
  events: [],
  itemCount: 0,
  liveCursor: 'live-0',
  asOfSeq: 0,
  hasOlder: false,
}
const EMPTY_HISTORY_CONTEXT = { contextEvents: [], asOfSeq: 0 }

/** The history payload for `path`, or `undefined` when it is not a history route — so each fetch
 *  stub below keeps its own routing table and only defers the two shared shapes to here. */
function historyBodyFor(path: string, id: string): unknown {
  if (path === `/api/v1/runs/${id}/history`) return EMPTY_HISTORY_PAGE
  if (path === `/api/v1/runs/${id}/history-context`) return EMPTY_HISTORY_CONTEXT
  return undefined
}

/** Route-level: loading and 404 — driven through the real fetch boundary. jsdom has no
 *  EventSource, which `useRunEvents` treats as "no stream" — honest for these states. */
function renderRoute(id: string) {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[`/tasks/${id}`]}>
        <Routes>
          <Route path="/tasks/:id" element={<TaskThreadRoute />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('TaskThreadRoute', () => {
  it('is honestly loading while /api/v1/runs/:id has not answered', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
    renderRoute('r1')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Loading task…')
    expect(document.querySelector('[data-route="task-thread"]')).not.toBeNull()
  })

  it('renders the auto-resume hint from what GET /runs/:id actually answers', async () => {
    // The whole path, not just the component: the record shape is copied verbatim from a live
    // `GET /api/v1/runs/:id` after a `mock:limit` run, so a field that survives the server but
    // gets lost between fetch, cache and dock fails here (spec
    // 2026-08-03-auto-resume-after-usage-limit).
    const record = {
      id: 'r1',
      title: 'mock:limit ship it',
      workflow: 'quick-task',
      task: 'mock:limit ship it',
      status: 'failed',
      error: 'step "task" failed: Claude AI usage limit reached|1785785603',
      autoResumeAt: '2026-08-03T19:33:53.000Z',
      createdAt: '2026-08-03T19:23:00.000Z',
      finishedAt: '2026-08-03T19:23:13.000Z',
      tokensUsed: 0,
      archived: false,
      steps: [{ id: 'task', name: 'Do the task', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 0, sessionId: 's1' }],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const path = String(input)
        const history = historyBodyFor(path, 'r1')
        const body =
          history !== undefined ? history : path === '/api/v1/runs/r1' ? record : path === '/api/v1/health' ? {} : []
        return Promise.resolve(
          new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
        )
      }),
    )
    renderRoute('r1')
    const hint = await waitFor(() => {
      const found = document.querySelector('[data-slot="auto-resume-hint"]')
      expect(found).not.toBeNull()
      return found
    })
    expect(hint?.textContent).toContain('Usage limit reached — this task resumes automatically at')
  })

  it('unknown run id → the 404-style CenteredState with a way home', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: { 'content-type': 'application/json' } })),
      ),
    )
    renderRoute('nope')
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Task not found')
    })
    // `/` is the Now page; the task list is `/tasks`.
    expect(screen.getByRole('link', { name: 'Back to tasks' }).getAttribute('href')).toBe('/tasks')
    expect(document.querySelector('[data-slot="centered-state"]')?.getAttribute('data-tone')).toBe('neutral')
  })
})

/**
 * Read receipts through the real route (#unread-done-items, #775). These drive the whole loop —
 * fetch → cache → the auto-mark-read effect → the header's Mark unread → fetch again — because
 * the interesting behavior only exists at that junction: the effect and the action pull the
 * receipt in opposite directions on the very same record.
 */
describe('TaskThreadRoute — read receipts', () => {
  const FINISHED_AT = '2026-07-14T13:00:00.000Z'
  const SEEN_AT = '2026-07-14T13:05:00.000Z'
  const RE_SEEN_AT = '2026-07-14T14:00:00.000Z'

  const jsonResponse = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

  /** A fetch stub that actually MODELS the receipt: `/read` stamps it, `/unread` clears it, and
   *  `GET /runs/:id` answers the current record. A stub that always replayed the initial record
   *  would hide the exact bug this suite exists for — the effect re-firing on a cleared receipt. */
  function stubReceiptServer(initial: ApiRun) {
    const sent: Array<{ path: string; method: string }> = []
    let current: ApiRun = { ...initial }
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
        const path = String(input)
        const method = init.method ?? 'GET'
        sent.push({ path, method })
        if (method === 'POST' && path === `/api/v1/runs/${initial.id}/read`) {
          current = { ...current, seenAt: RE_SEEN_AT }
          return Promise.resolve(jsonResponse(current))
        }
        if (method === 'POST' && path === `/api/v1/runs/${initial.id}/unread`) {
          const { seenAt: _cleared, ...rest } = current
          current = rest as ApiRun
          return Promise.resolve(jsonResponse(current))
        }
        const history = historyBodyFor(path, initial.id)
        if (history !== undefined) return Promise.resolve(jsonResponse(history))
        if (path === `/api/v1/runs/${initial.id}`) return Promise.resolve(jsonResponse(current))
        // A neighbour to navigate to and back from — already read, so it never posts a receipt.
        if (path === '/api/v1/runs/r2') {
          return Promise.resolve(jsonResponse({ ...initial, id: 'r2', seenAt: RE_SEEN_AT }))
        }
        const neighbourHistory = historyBodyFor(path, 'r2')
        if (neighbourHistory !== undefined) return Promise.resolve(jsonResponse(neighbourHistory))
        if (path === '/api/v1/runs') return Promise.resolve(jsonResponse([]))
        if (path === '/api/v1/providers/status') {
          return Promise.resolve(
            jsonResponse({
              providers: [
                { provider: 'claude', status: 'connected', enabled: true },
                { provider: 'codex', status: 'not-installed', enabled: true },
                { provider: 'opencode', status: 'not-installed', enabled: true },
              ],
            }),
          )
        }
        return Promise.resolve(jsonResponse({}))
      }),
    )
    return { sent, currentRecord: () => current }
  }

  /** A fresh visit to `/tasks/:id` — a NEW route instance every time, which is what makes the
   *  suppression's per-visit reset observable. The query client is shared across visits on
   *  purpose: navigating away and back inside the cockpit does not empty the cache. */
  function visit(id: string, queryClient = createQueryClient()) {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/tasks/${id}`]}>
          <Routes>
            <Route path="/tasks/:id" element={<TaskThreadRoute />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    return { ...view, queryClient }
  }

  const posted = (sent: Array<{ path: string; method: string }>, path: string) =>
    sent.filter((r) => r.method === 'POST' && r.path === path).length

  it('opening an unread finished task marks it read', async () => {
    const { sent } = stubReceiptServer(run('done', { finishedAt: FINISHED_AT }))
    visit('r1')
    await waitFor(() => expect(posted(sent, '/api/v1/runs/r1/read')).toBe(1))
  })

  it('marking unread inside the open thread is NOT re-stamped by the auto-read effect', async () => {
    // The regression this feature lives or dies on: clearing the receipt makes `isUnread` true
    // again, and the auto-mark-read effect re-runs on exactly that change. Without the per-visit
    // suppression it would immediately POST /read and the action would look broken.
    const { sent, currentRecord } = stubReceiptServer(
      run('done', { finishedAt: FINISHED_AT, seenAt: SEEN_AT }),
    )
    visit('r1')

    await clickMarkUnread()
    await waitFor(() => expect(posted(sent, '/api/v1/runs/r1/unread')).toBe(1))

    // Let every settled mutation, cache write and re-render drain before judging.
    await waitFor(() => expect(currentRecord().seenAt).toBeUndefined())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(posted(sent, '/api/v1/runs/r1/read')).toBe(0)
    expect(currentRecord().seenAt).toBeUndefined()
  })

  it('a later fresh visit marks it read again — reopening the mail still counts', async () => {
    // The suppression is per-visit, not sticky: the email grammar this is modelled on says a
    // task you deliberately put back to unread goes read again the next time you open it.
    const { sent, currentRecord } = stubReceiptServer(
      run('done', { finishedAt: FINISHED_AT, seenAt: SEEN_AT }),
    )
    const first = visit('r1')

    await clickMarkUnread()
    await waitFor(() => expect(currentRecord().seenAt).toBeUndefined())
    expect(posted(sent, '/api/v1/runs/r1/read')).toBe(0)
    first.unmount()

    visit('r1', first.queryClient)
    await waitFor(() => expect(posted(sent, '/api/v1/runs/r1/read')).toBe(1))
    expect(currentRecord().seenAt).toBe(RE_SEEN_AT)
  })

  it('going to another task and back inside the cockpit marks it read again', async () => {
    // The route element is REUSED across /tasks/A → /tasks/B → /tasks/A (React reconciles, it does
    // not remount), so a suppression that only reset on remount survived the round trip and the
    // task stayed bold in the sidebar however often it was reopened.
    const { sent, currentRecord } = stubReceiptServer(
      run('done', { finishedAt: FINISHED_AT, seenAt: SEEN_AT }),
    )
    let go: (to: string) => void = () => {}
    function Navigator() {
      const navigate = useNavigate()
      go = (to) => void navigate(to)
      return null
    }
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/tasks/r1']}>
          <Navigator />
          <Routes>
            <Route path="/tasks/:id" element={<TaskThreadRoute />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    await clickMarkUnread()
    await waitFor(() => expect(currentRecord().seenAt).toBeUndefined())
    expect(posted(sent, '/api/v1/runs/r1/read')).toBe(0)

    act(() => go('/tasks/r2'))
    await waitFor(() => expect(sent.some((r) => r.path === '/api/v1/runs/r2')).toBe(true))
    act(() => go('/tasks/r1'))
    await waitFor(() => expect(posted(sent, '/api/v1/runs/r1/read')).toBe(1))
    expect(currentRecord().seenAt).toBe(RE_SEEN_AT)
  })

  it('an unread finished task offers Mark read, and it marks it read', async () => {
    const { sent, currentRecord } = stubReceiptServer(
      run('done', { finishedAt: FINISHED_AT, seenAt: SEEN_AT }),
    )
    visit('r1')
    await clickMarkUnread()
    await waitFor(() => expect(currentRecord().seenAt).toBeUndefined())
    // The row flips rather than disappearing — the way back is right where the click was.
    fireEvent.click(await headerMenuItem('Mark read'))
    await waitFor(() => expect(posted(sent, '/api/v1/runs/r1/read')).toBe(1))
    expect(await headerMenuItem('Mark unread')).not.toBeNull()
  })

  it('the control appears as soon as opening the task has marked it read', async () => {
    // Opening an unread task is what makes the action meaningful in the first place: the auto-read
    // effect stamps the receipt, and the header immediately offers the way back. (The
    // still-unread case cannot be reached from this route — it is covered where the header's flag
    // is driven directly, in run-header.test.tsx.)
    const { sent } = stubReceiptServer(run('done', { finishedAt: FINISHED_AT }))
    visit('r1')
    await waitFor(() => expect(posted(sent, '/api/v1/runs/r1/read')).toBe(1))
    expect(await headerMenuItem('Mark unread')).not.toBeNull()
  })
})

/** A row of the header's ⋯ menu (the palette's actions), the menu opened on the way. */
async function headerMenuItem(name: string): Promise<HTMLElement> {
  fireEvent.pointerDown(await screen.findByRole('button', { name: 'More actions' }))
  const menu = await screen.findByRole('menu')
  return waitFor(() => within(menu).getByRole('menuitem', { name }))
}

/** Mark unread is a row of the header's ⋯ menu. */
async function clickMarkUnread(): Promise<void> {
  fireEvent.click(await headerMenuItem('Mark unread'))
}

describe('liveTurnStart — where the Working… counter starts', () => {
  const run = { startedAt: '2026-09-23T09:00:00.000Z' } as ApiRun
  const turn = (extra: Partial<ThreadTurn>): ThreadTurn => ({ id: 't', items: [], ...extra })

  it('uses the open turn’s start', () => {
    expect(liveTurnStart(run, { turns: [turn({ startedAt: '2026-09-23T10:00:00.000Z' })] })).toBe(
      '2026-09-23T10:00:00.000Z',
    )
  })

  it('between turns, counts from when the last one closed', () => {
    const closed = turn({
      startedAt: '2026-09-23T10:00:00.000Z',
      completed: { stopReason: 'end_turn', ts: '2026-09-23T10:05:00.000Z' },
    })
    expect(liveTurnStart(run, { turns: [closed] })).toBe('2026-09-23T10:05:00.000Z')
  })

  it('falls back to the run’s own start', () => {
    expect(liveTurnStart(run, { turns: [] })).toBe(run.startedAt)
    expect(liveTurnStart(run, { turns: [turn({})] })).toBe(run.startedAt)
  })
})


it('shows lifecycle recovery before agent activity and prevents misleading reply controls', async () => {
  const operationId = '11111111-1111-4111-8111-111111111111'
  const queryClient = createQueryClient()
  queryClient.setQueryData(lifecycleQueryKeys.operation(operationId), {operation:{id:operationId,worktreeId:operationId,generation:1,phase:'setup',intent:'create',state:'needs_attention',revision:1,createdAt:'now',updatedAt:'now',history:[],entries:[],allowedActions:['retry','start-anyway','cancel-task']}})
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('[]', {status:200,headers:{'content-type':'application/json'}}))))
  const fixture = run('waiting', {worktreeLifecycle:{worktreeId:operationId,generation:1,activeOperationId:operationId,phase:'setup',state:'needs_attention',needsAttention:true}})
  render(<QueryClientProvider client={queryClient}><MemoryRouter><ThreadView run={fixture} thread={reduceThread([])} /></MemoryRouter></QueryClientProvider>)
  // Once beside the title, once on the phone's chip line — CSS shows one.
  expect((await screen.findAllByText('Setup needs attention')).length).toBeGreaterThan(0)
  expect(document.querySelector('[data-slot="paused-hint"]')).toBeNull()
  expect(document.querySelector('[data-slot="working-indicator"]')).toBeNull()
  expect(screen.getByText('Resolve the worktree operation above before continuing this task.')).toBeTruthy()
  expect(screen.queryByRole('textbox')).toBeNull()
  // No composer, no usage line under it either.
  expect(document.querySelector('[data-slot="session-usage"]')).toBeNull()
})

describe('Manager source task arrivals', () => {
  const questions = [{ header: 'Publish', question: 'Publish this report?', options: [{ label: 'Publish report' }, { label: 'Hold report' }] }]

  function renderSourceTask(events: RunEvent[]) {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(2000)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500)
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    saveThreadScroll('r1:main', { top: 640, atBottom: false })
    return render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/p/alpha/tasks/r1/chat#ask']}>
          <main data-slot="main"><ThreadView run={run('waiting')} thread={reduceThread(events)} /></main>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  afterEach(() => {
    cleanup()
    clearThreadScrollCaches()
    vi.restoreAllMocks()
  })

  it.each([false, true])('opens a plain-text waiting request at latest (historical answered card: %s)', (answeredCard) => {
    const earlier = answeredCard ? [
      line(8, 'ask.requested', { requestId: 'old-ask', questions }),
      line(9, 'user-message', { text: 'Publish: Hold report' }),
      line(9.5, 'ask.closed', { requestId: 'old-ask', reason: 'answered', answer: 'Publish: Hold report' }),
    ] : []
    renderSourceTask([...EVENTS, ...earlier, line(10, 'text', { text: 'Please review the updated report before I publish it.' })])
    expect(screen.queryByRole('button', { name: 'Publish report' })).toBeNull()
    expect((document.querySelector('[data-slot="main"]') as HTMLElement).scrollTop).toBe(1500)
  })

  it('still reveals and focuses an unanswered structured question', () => {
    const reveal = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: reveal })
    try {
      renderSourceTask([...EVENTS, line(8, 'ask.requested', { requestId: 'open-ask', questions })])
      const choice = screen.getByRole('button', { name: 'Publish report' })
      expect(document.activeElement).toBe(choice)
      expect(reveal).toHaveBeenCalledWith({ block: 'center' })
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    }
  })
})
