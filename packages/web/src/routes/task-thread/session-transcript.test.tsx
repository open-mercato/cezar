import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ApiRun, RunEvent, UiToolItem } from '@open-mercato/cezar-api-client'
import { createQueryClient } from '@/api/query-client'
import { sameData } from '@/lib/same-data'

import claudeSubagent from '../../../../cezar/src/core/__fixtures__/claude/subagent-task.expected.json'
import codexReview from '../../../../cezar/src/core/__fixtures__/codex/review-mode.expected.json'
import opencodeSubtask from '../../../../cezar/src/core/__fixtures__/opencode/subtask-nested.expected.json'

import {
  SessionTranscript,
  agentTranscriptSections,
  buildTranscriptRows,
  mainTranscriptSections,
  type TranscriptSection,
} from './session-transcript'
import { clearThreadScrollCaches } from './thread-scroll'
import { collectSubagents, subagentChildren } from './subagent-dock'
import { reduceThread, type ThreadEntry, type ThreadState } from './thread-state'

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  clearThreadScrollCaches()
})

const tool = (id: string, overrides: Partial<UiToolItem> = {}): UiToolItem => ({
  kind: 'tool',
  id,
  name: 'Read',
  toolKind: 'read',
  title: `Read ${id}.ts`,
  status: 'completed',
  ...overrides,
})

const run = (overrides: Partial<ApiRun> = {}): ApiRun => ({
  id: 'r1',
  title: 'Shared transcript',
  workflow: 'quick-task',
  task: 'Initial prompt',
  status: 'running',
  createdAt: '2026-07-31T00:00:00.000Z',
  tokensUsed: 0,
  archived: false,
  steps: [],
  ...overrides,
}) as ApiRun

const asRunEvents = (events: object[]): RunEvent[] =>
  events.map((event, index) => ({
    seq: index + 1,
    ts: '2026-07-31T00:00:00.000Z',
    ...event,
  })) as RunEvent[]

describe('transcript adapters and row building', () => {
  it('preserves initial images, queued messages, turn messages, and established row keys', () => {
    const state: ThreadState = {
      turns: [
        {
          id: 'turn-1',
          userMessage: { text: 'Follow up', imageCount: 1, images: ['/turn.png'] },
          items: [{ kind: 'message', id: 'answer', role: 'assistant', text: 'Done' }],
        },
      ],
    }
    const sections = mainTranscriptSections(
      run({
        taskImages: ['/task.png'],
        queuedMessages: [
          { id: 'm1', text: 'Queued note', images: ['/queued.png'], createdAt: '2026-07-31T00:00:01.000Z' },
        ],
      }),
      state,
    )

    expect(sections.map((section) => section.id)).toEqual(['task', 'queued:m1', 'turn-1'])
    expect(sections[0]?.userMessage?.images).toEqual(['/task.png'])
    expect(sections[2]?.userMessage).toMatchObject({ text: 'Follow up', imageCount: 1 })
    expect(buildTranscriptRows(sections, 'r1').map((row) => row.key)).toEqual([
      'task',
      'queued:m1',
      'turn-1:user',
      'turn-1:answer',
    ])
  })

  it('re-folds equal events into value-equal rows and changes only the live tail', () => {
    const events = (tail: string): RunEvent[] =>
      asRunEvents([
        { type: 'item.completed', item: { kind: 'message', id: 'm1', role: 'assistant', text: 'Settled prose' } },
        { type: 'item.completed', item: { kind: 'tool', id: 't1', name: 'Bash', toolKind: 'execute', title: 'Ran npm test', status: 'completed', output: 'all green' } },
        { type: 'item.updated', item: { kind: 'message', id: 'm2', role: 'assistant', text: tail } },
      ])
    const rowsFor = (tail: string) =>
      buildTranscriptRows(mainTranscriptSections(run(), reduceThread(events(tail))), 'r1')

    const before = rowsFor('Wri')
    const same = rowsFor('Wri')
    expect(same).not.toBe(before)
    expect(same.every((row, index) => sameData(row, before[index]))).toBe(true)

    const grown = rowsFor('Writing')
    expect(grown).toHaveLength(before.length)
    expect(grown.filter((row, index) => !sameData(row, before[index]))).toHaveLength(1)
  })

  /**
   * Per-turn timestamps (#941): the adapters carry the stamps that already exist — the run
   * record's `createdAt` for the initial prompt, a queued message's own `createdAt`, and the
   * turn's event stamps — and the row builder turns the day changes and the turn completions
   * into rows OF THEIR OWN, so no existing row changes height.
   */
  describe('per-turn timestamps (#941)', () => {
    /** Built from local components so the local-day assertions hold in any timezone. */
    const localIso = (year: number, month: number, day: number, hour = 12, minute = 0): string =>
      new Date(year, month - 1, day, hour, minute).toISOString()

    const turn = (id: string, stamps: { user?: string; startedAt?: string; completedAt?: string }) => ({
      id,
      items: [{ kind: 'message', id: `${id}-answer`, role: 'assistant', text: 'Done' }],
      ...(stamps.user !== undefined
        ? { userMessage: { text: 'Follow up', imageCount: 0, images: [], ts: stamps.user } }
        : {}),
      ...(stamps.startedAt !== undefined ? { startedAt: stamps.startedAt } : {}),
      ...(stamps.completedAt !== undefined
        ? { completed: { stopReason: 'end_turn' as const, ts: stamps.completedAt } }
        : {}),
    })

    it('stamps the initial prompt, the queued messages and the turns from what is persisted', () => {
      const sections = mainTranscriptSections(
        run({
          createdAt: '2026-07-31T08:00:00.000Z',
          queuedMessages: [{ id: 'm1', text: 'Queued note', createdAt: '2026-07-31T08:00:30.000Z' }],
        }),
        {
          turns: [
            turn('turn-1', {
              user: '2026-07-31T08:01:00.000Z',
              startedAt: '2026-07-31T08:01:00.000Z',
              completedAt: '2026-07-31T08:05:12.000Z',
            }),
          ],
        } as ThreadState,
      )
      expect(sections[0]?.userMessage?.ts).toBe('2026-07-31T08:00:00.000Z')
      // A queued message is stamped with when it was QUEUED — the turn's own ts takes over once sent.
      expect(sections[1]?.userMessage?.ts).toBe('2026-07-31T08:00:30.000Z')
      expect(sections[2]?.userMessage?.ts).toBe('2026-07-31T08:01:00.000Z')
      expect(sections[2]?.startedAt).toBe('2026-07-31T08:01:00.000Z')
      expect(sections[2]?.completedAt).toBe('2026-07-31T08:05:12.000Z')
    })

    it('opens an attachment-only task with its attachments (telemetry 18c930de)', () => {
      const sections = mainTranscriptSections(run({ task: '', taskImages: ['/task.png'] }), { turns: [] } as unknown as ThreadState)
      expect(sections[0]?.userMessage).toMatchObject({ text: '', images: ['/task.png'] })
    })

    it('leaves an unstamped turn and an attributed agent section without a clock', () => {
      const sections = mainTranscriptSections(run({ task: '' }), {
        turns: [{ id: 'turn-1', userMessage: { text: 'Follow up', imageCount: 0, images: [] }, items: [] }],
      } as ThreadState)
      expect(sections[0]?.userMessage?.ts).toBeUndefined()
      expect(sections[0]?.startedAt).toBeUndefined()
      expect(sections[0]?.completedAt).toBeUndefined()
      expect(agentTranscriptSections('a1', [])[0]?.completedAt).toBeUndefined()
    })

    it('closes a completed turn with its own row, and leaves a live turn alone', () => {
      const keys = (section: TranscriptSection) => buildTranscriptRows([section], 'r1').map((r) => r.key)
      expect(keys(mainTranscriptSections(run({ task: '' }), {
        turns: [turn('turn-1', { startedAt: localIso(2026, 7, 31, 9), completedAt: localIso(2026, 7, 31, 9, 4) })],
      } as ThreadState)[0]!)).toEqual(['turn-1:turn-1-answer', 'turn-1:turn-time'])
      // Still running: no completion stamp, and therefore no placeholder row to jump later.
      expect(keys(mainTranscriptSections(run({ task: '' }), {
        turns: [turn('turn-1', { startedAt: localIso(2026, 7, 31, 9) })],
      } as ThreadState)[0]!)).toEqual(['turn-1:turn-1-answer'])
    })

    it('separates local days between turns, and only between them', () => {
      const rows = (turns: object[]) =>
        buildTranscriptRows(
          mainTranscriptSections(run({ task: '' }), { turns } as ThreadState),
          'r1',
        ).map((r) => r.key)

      // One day: no separator anywhere, not even above the first turn.
      expect(
        rows([
          turn('turn-1', { user: localIso(2026, 7, 31, 9) }),
          turn('turn-2', { user: localIso(2026, 7, 31, 17) }),
        ]).filter((key) => key.endsWith(':day-separator')),
      ).toEqual([])

      // Resumed the next morning: exactly one separator, and it opens the later turn.
      const multiDay = rows([
        turn('turn-1', { user: localIso(2026, 7, 31, 23) }),
        turn('turn-2', { user: localIso(2026, 8, 1, 9) }),
        turn('turn-3', { user: localIso(2026, 8, 1, 10) }),
      ])
      expect(multiDay.filter((key) => key.endsWith(':day-separator'))).toEqual(['turn-2:day-separator'])
      expect(multiDay.indexOf('turn-2:day-separator')).toBeLessThan(multiDay.indexOf('turn-2:user'))

      // Partly missing stamps never break the run of dates — the undated turn is just skipped.
      expect(
        rows([
          turn('turn-1', { user: localIso(2026, 7, 31, 9) }),
          turn('turn-2', {}),
          turn('turn-3', { user: localIso(2026, 7, 31, 18) }),
        ]).filter((key) => key.endsWith(':day-separator')),
      ).toEqual([])
    })

    /**
     * The stack renders directly under the task bubble but is queued LAST: a message stacked onto
     * a run that was continued days later is NEWER than the whole transcript beneath it. Letting
     * it move the day cursor put an "Aug 1" rule over July turns and, because the cursor only ever
     * advances, swallowed the genuine boundary inside the conversation — the one thing the
     * separator exists to show.
     */
    it('keeps a message stacked after the turns out of the day sequence', () => {
      const rows = buildTranscriptRows(
        mainTranscriptSections(
          run({
            createdAt: localIso(2026, 7, 30, 9),
            queuedMessages: [{ id: 'm1', text: 'Stacked later', createdAt: localIso(2026, 8, 1, 9) }],
          }),
          {
            turns: [
              turn('turn-1', { user: localIso(2026, 7, 30, 10) }),
              turn('turn-2', { user: localIso(2026, 7, 31, 10) }),
            ],
          } as ThreadState,
        ),
        'r1',
      ).map((r) => r.key)

      // It still renders where it always did, above the turns it will be sent after…
      expect(rows.indexOf('queued:m1')).toBeLessThan(rows.indexOf('turn-1:user'))
      // …with no rule above it claiming the July transcript below happened on Aug 1…
      expect(rows).not.toContain('queued:m1:day-separator')
      // …and the real Jul 30 → Jul 31 boundary between the turns intact.
      expect(rows.filter((key) => key.endsWith(':day-separator'))).toEqual(['turn-2:day-separator'])
    })

    it('draws the day rule as an announced separator through the real component tree', () => {
      render(
        <QueryClientProvider client={createQueryClient()}><SessionTranscript
          runId="r1"
          viewId="main"
          mode="document"
          sections={mainTranscriptSections(run({ task: '' }), {
            turns: [
              turn('turn-1', { user: localIso(2026, 7, 31, 23) }),
              turn('turn-2', { user: localIso(2026, 8, 1, 9) }),
            ],
          } as ThreadState)}
        /></QueryClientProvider>,
      )
      const separator = document.querySelector('[data-slot="day-separator"]')!
      expect(separator.getAttribute('role')).toBe('separator')
      // Assistive tech gets the same anchor a sighted reader has, not just the two decorative rules.
      expect(separator.getAttribute('aria-label')).toContain('2026')
      expect(separator.querySelector('time')?.getAttribute('datetime')).toBe('2026-08-01')
    })

    it('renders the bubble time and the turn duration through the shared transcript', () => {
      const startedAt = localIso(2026, 7, 31, 14, 32)
      render(
        <QueryClientProvider client={createQueryClient()}><SessionTranscript
          runId="r1"
          viewId="main"
          mode="document"
          sections={mainTranscriptSections(run({ task: '' }), {
            turns: [
              turn('turn-1', {
                user: startedAt,
                startedAt,
                completedAt: new Date(new Date(startedAt).getTime() + 252_000).toISOString(),
              }),
            ],
          } as ThreadState)}
        /></QueryClientProvider>,
      )
      expect(document.querySelector('[data-slot="user-bubble"] [data-slot="message-time"]')).not.toBeNull()
      expect(document.querySelector('[data-slot="turn-time"]')?.textContent).toContain('· 4m 12s')
    })
  })

  it('groups the same normalized entries for an agent section', () => {
    const entries = [tool('read-1'), tool('read-2')]
    const rows = buildTranscriptRows(agentTranscriptSections('agent-1', entries), 'r1')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.key).toBe('agent:agent-1:activity:read-1')
    expect(rows[0]?.content).toMatchObject({ kind: 'block', block: { kind: 'activity' } })
  })
})

describe('SessionTranscript', () => {
  const entries: ThreadEntry[] = [
    { kind: 'message', id: 'm1', role: 'assistant', text: 'Shared prose' },
    { kind: 'reasoning', id: 'r1', text: 'Shared reasoning' },
    tool('exec', {
      name: 'Bash',
      toolKind: 'execute',
      title: 'Ran npm test',
      output: 'all green',
      exitCode: 0,
    }),
    { kind: 'note', id: 'n1', text: 'Lifecycle note', tone: 'dim' },
    { kind: 'image', id: 'i1', url: '/shot.png', name: 'agent screenshot' },
  ]
  const sections: TranscriptSection[] = [{ id: 'shared', entries }]

  it.each(['document', 'panel'] as const)(
    'renders the canonical entry primitives in %s mode',
    (mode) => {
      render(
        <SessionTranscript runId="r1" viewId={mode} sections={sections} mode={mode} />,
      )
      expect(document.querySelector('[data-slot="assistant-message"]')?.textContent).toContain('Shared prose')
      expect(document.querySelectorAll('button[aria-label="Copy message"]')).toHaveLength(1)
      expect(document.querySelector('[data-slot="reasoning"]')?.textContent).toContain('Shared reasoning')
      expect(document.querySelector('[data-slot="tool-card"]')?.textContent).toContain('npm test')
      expect(document.querySelector('[data-slot="note-line"]')?.textContent).toContain('Lifecycle note')
      expect(document.querySelector('img[alt="agent screenshot"]')).not.toBeNull()
    },
  )

  it('updates a memoized entry block when its text changes', () => {
    const sections = (text: string): TranscriptSection[] => [{
      id: 'shared',
      entries: [{ kind: 'note', id: 'note-1', text, tone: 'dim' }],
    }]
    const { rerender } = render(
      <SessionTranscript
        runId="r1"
        viewId="memo-entry"
        sections={sections('Initial response')}
        mode="document"
        renderMode="flat"
      />,
    )

    expect(document.querySelector('[data-slot="note-line"]')?.textContent).toContain('Initial response')
    rerender(
      <SessionTranscript
        runId="r1"
        viewId="memo-entry"
        sections={sections('Updated response')}
        mode="document"
        renderMode="flat"
      />,
    )

    const note = document.querySelector('[data-slot="note-line"]')
    expect(note?.textContent).toContain('Updated response')
    expect(note?.textContent).not.toContain('Initial response')
  })

  it('renders the install action when it arrives on an existing danger note', () => {
    const client = createQueryClient()
    const transcript = (action?: 'install-skills') => {
      const events = asRunEvents([{ type: 'note', message: 'Shared skill unavailable', tone: 'danger', action }])
      return (
        <QueryClientProvider client={client}>
          <SessionTranscript
            runId="r1"
            viewId="memo-note-action"
            sections={mainTranscriptSections(run(), reduceThread(events))}
            mode="document"
            renderMode="flat"
          />
        </QueryClientProvider>
      )
    }

    const { rerender } = render(transcript())
    expect(screen.queryByRole('button', { name: 'Install skills' })).toBeNull()
    rerender(transcript('install-skills'))
    expect(screen.getByRole('button', { name: 'Install skills' }).closest('[data-slot="note-line"]')?.textContent)
      .toContain('Shared skill unavailable')
  })

  it('updates a memoized tool block when its live output and status change', () => {
    const sections = (status: UiToolItem['status'], output: string): TranscriptSection[] => [{
      id: 'shared',
      entries: [tool('exec', {
        name: 'Bash',
        toolKind: 'execute',
        title: 'Ran npm test',
        status,
        output,
      })],
    }]
    const { rerender } = render(
      <SessionTranscript
        runId="r1"
        viewId="memo-tool"
        sections={sections('running', 'partial output')}
        mode="document"
        renderMode="flat"
      />,
    )

    expect(document.querySelector('[data-slot="tool-card"]')?.getAttribute('data-status')).toBe('running')
    expect(document.querySelector('[data-slot="tool-output"]')?.textContent).toContain('partial output')
    rerender(
      <SessionTranscript
        runId="r1"
        viewId="memo-tool"
        sections={sections('running', 'complete output')}
        mode="document"
        renderMode="flat"
      />,
    )
    expect(document.querySelector('[data-slot="tool-output"]')?.textContent).toContain('complete output')
    expect(document.querySelector('[data-slot="tool-output"]')?.textContent).not.toContain('partial output')

    rerender(
      <SessionTranscript
        runId="r1"
        viewId="memo-tool"
        sections={sections('completed', 'complete output')}
        mode="document"
        renderMode="flat"
      />,
    )
    expect(document.querySelector('[data-slot="tool-card"]')?.getAttribute('data-status')).toBe('completed')
  })

  it('updates an ask block when the injected renderer changes', () => {
    const sections: TranscriptSection[] = [{
      id: 'shared',
      entries: [{
        kind: 'ask',
        id: 'ask-1',
        resolved: false,
        questions: [{
          id: 'q1',
          header: 'Choice',
          question: 'Continue?',
          options: [{ label: 'Yes', description: 'Keep going' }],
        }],
      }],
    }]
    const { rerender } = render(
      <SessionTranscript
        runId="r1"
        viewId="memo-ask"
        sections={sections}
        mode="document"
        renderMode="flat"
        renderAsk={() => <span data-slot="custom-ask">First renderer</span>}
      />,
    )

    expect(document.querySelector('[data-slot="custom-ask"]')?.textContent).toBe('First renderer')
    rerender(
      <SessionTranscript
        runId="r1"
        viewId="memo-ask"
        sections={sections}
        mode="document"
        renderMode="flat"
        renderAsk={() => <span data-slot="custom-ask">Second renderer</span>}
      />,
    )

    expect(document.querySelector('[data-slot="custom-ask"]')?.textContent).toBe('Second renderer')
  })

  it('uses one recursive renderer for task-card children', () => {
    const parent = tool('task', {
      name: 'Task',
      toolKind: 'task',
      title: 'Task: audit auth',
    })
    const child = tool('child', {
      parentItemId: 'task',
      name: 'Bash',
      toolKind: 'execute',
      title: 'Ran npm test',
      output: 'passed',
    })
    render(
      <SessionTranscript
        runId="r1"
        viewId="agent:one"
        sections={[{ id: 'agent:one', entries: [parent, child] }]}
        mode="panel"
      />,
    )
    fireEvent.click(document.querySelector('[data-slot="tool-card"] button')!)
    expect(document.querySelector('[data-slot="tool-nested"]')?.textContent).toContain('npm test')
  })

  it('keeps canonical output, errors, diffs, and exit codes in the agent panel', () => {
    render(
      <SessionTranscript
        runId="r1"
        viewId="agent:details"
        sections={agentTranscriptSections('details', [
          tool('failed-command', {
            name: 'Bash',
            toolKind: 'execute',
            title: 'Ran npm test',
            status: 'failed',
            output: '1 test passed',
            error: '1 test failed',
            exitCode: 1,
            diffs: [{ path: 'src/session.ts', oldText: 'old\n', newText: 'new\n' }],
          }),
        ])}
        mode="panel"
      />,
    )
    const trigger = document.querySelector('[data-slot="tool-card"] button')!
    expect(trigger.textContent).toContain('1')
    fireEvent.click(trigger)
    const card = document.querySelector('[data-slot="tool-card"]')!
    expect(card.textContent).toContain('1 test passed')
    expect(card.textContent).toContain('1 test failed')
    expect(card.textContent).toContain('src/session.ts')
  })

  it('renders an attributed ask instead of silently dropping the entry', () => {
    render(
      <SessionTranscript
        runId="r1"
        viewId="agent:ask"
        sections={agentTranscriptSections('ask', [
          {
            kind: 'ask',
            id: 'ask-1',
            resolved: false,
            questions: [
              {
                id: 'q1',
                header: 'Choice',
                question: 'Continue?',
                options: [{ label: 'Yes', description: 'Keep going' }],
              },
            ],
          },
        ])}
        mode="panel"
      />,
    )
    expect(document.querySelector('[data-slot="ask-card"]')?.textContent).toContain(
      'Open the main session',
    )
  })

  it('leaves settled rows alone when a live frame only grows the last one', () => {
    const renderAsk = vi.fn(() => <p data-slot="test-ask">ask</p>)
    const sections = (tail: string): TranscriptSection[] => [{
      id: 'agent:memo',
      entries: [
        { kind: 'ask', id: 'ask-1', resolved: false, questions: [{ id: 'q1', header: 'Choice', question: 'Continue?', options: [{ label: 'Yes' }] }] },
        { kind: 'message', id: 'm1', role: 'assistant', text: tail },
      ],
    }]
    const view = render(
      <SessionTranscript runId="r1" viewId="memo" sections={sections('Wri')} mode="panel" renderAsk={renderAsk} />,
    )
    expect(renderAsk).toHaveBeenCalledTimes(1)

    view.rerender(
      <SessionTranscript runId="r1" viewId="memo" sections={sections('Writing')} mode="panel" renderAsk={renderAsk} />,
    )

    expect(renderAsk).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-slot="assistant-message"]')?.textContent).toContain('Writing')
  })

  it('provides a bounded, keyboard-scrollable panel with a stable scrollbar gutter', () => {
    render(<SessionTranscript runId="r1" viewId="agent:one" sections={sections} mode="panel" />)
    const viewport = document.querySelector('[data-slot="transcript-viewport"]')!
    expect(viewport.getAttribute('aria-label')).toBe('Agent transcript')
    expect(viewport.getAttribute('tabindex')).toBe('0')
    expect(viewport.className).toContain('overflow-y-auto')
    expect(viewport.className).toContain('min-w-0')
    expect(viewport.className).toContain('[scrollbar-gutter:stable]')
  })

  it('switches a long agent transcript to the shared virtualized rows', () => {
    const longEntries = Array.from({ length: 301 }, (_, index): ThreadEntry => ({
      kind: 'message',
      id: `message-${index}`,
      role: 'assistant',
      text: `message ${index}`,
    }))
    render(
      <SessionTranscript
        runId="r1"
        viewId="agent:long"
        sections={agentTranscriptSections('long', longEntries)}
        mode="panel"
      />,
    )
    expect(document.querySelector('[data-slot="thread-rows"]')?.getAttribute('data-virtualized')).toBe('true')
  })

  it.each([
    ['Claude', claudeSubagent as object[], 'Scanning the auth middleware.'],
    ['OpenCode', opencodeSubtask as object[], 'Two callers: router.ts and session.ts.'],
  ])('renders %s attributed fixture output through the same component', (_backend, fixture, expected) => {
    const thread = reduceThread(asRunEvents(fixture))
    const selected = collectSubagents(thread.turns)[0]
    expect(selected).toBeDefined()
    render(
      <SessionTranscript
        runId="r1"
        viewId={`agent:${selected!.id}`}
        sections={agentTranscriptSections(selected!.id, subagentChildren(thread.turns, selected!.id))}
        mode="panel"
      />,
    )
    expect(document.querySelector('[data-slot="subagent-stream"]')?.textContent).toContain(expected)
  })

  it('keeps the Codex review fixture honest when it has no attributed children', () => {
    const thread = reduceThread(asRunEvents(codexReview as object[]))
    const selected = collectSubagents(thread.turns)[0]
    expect(selected).toBeDefined()
    const entries = subagentChildren(thread.turns, selected!.id)
    expect(entries).toEqual([])
    render(
      <SessionTranscript
        runId="r1"
        viewId={`agent:${selected!.id}`}
        sections={agentTranscriptSections(selected!.id, entries)}
        mode="panel"
        empty={<p data-slot="codex-empty">No attributed output</p>}
      />,
    )
    expect(document.querySelector('[data-slot="codex-empty"]')?.textContent).toBe('No attributed output')
  })
})

describe('phase completion rows', () => {
  it('places real gate headings after the completed phase time', () => {
    const phase = (id: string) => ({ id, name: id, kind: 'op', status: 'running', attempts: 1, artifacts: {} })
    const thread = reduceThread(asRunEvents([
      { type: 'turn.started', stepId: 'implement', turnId: 'implement' },
      { type: 'item.completed', stepId: 'implement', item: { kind: 'message', id: 'answer', role: 'assistant', text: 'Done' } },
      { type: 'turn.completed', stepId: 'implement', turnId: 'implement' },
      { type: 'harness.phase.updated', stepId: 'validate', phase: phase('validate') },
      { type: 'harness.phase.updated', stepId: 'review', phase: phase('review') },
    ]), { stepNames: new Map([['implement', 'Implement'], ['validate', 'Validate'], ['review', 'Review']]) })
    const rows = buildTranscriptRows(mainTranscriptSections(run({ task: '' }), thread), 'r1')
    expect(rows.map((row) => row.content.kind === 'block' ? row.content.block.id : row.content.kind)).toEqual([
      'answer', 'turn-time', 'step-start:4', 'step-start:5',
    ])
    expect(thread.turns[0]?.items.filter((entry) => entry.kind === 'note')).toMatchObject([
      { text: 'Validate', afterTurnEnd: true }, { text: 'Review', afterTurnEnd: true },
    ])
  })

  it('guard: keeps divider timing and keys after removing unused first-heading metadata', () => {
    const thread = reduceThread(asRunEvents([
      { type: 'step-start', stepId: 'spec' },
      { type: 'turn.started', stepId: 'spec', turnId: 'spec' },
      { type: 'turn.completed', stepId: 'spec', turnId: 'spec' },
      { type: 'step-start', stepId: 'review' },
    ]), { stepNames: new Map([['spec', 'Specify'], ['review', 'Review']]), atHistoryStart: true })
    expect(buildTranscriptRows(mainTranscriptSections(run({ task: '' }), thread), 'r1').map((row) => row.key)).toEqual([
      'turn-fallback-1:step-start:1', 'turn-fallback-1:turn-time', 'turn-fallback-1:step-start:4',
    ])
  })

  it('puts the previous phase finish before the next divider without changing keys', () => {
    const thread = reduceThread(asRunEvents([
      { type: 'turn.started', stepId: 'spec', turnId: 'spec-turn' },
      { type: 'item.completed', stepId: 'spec', item: { kind: 'message', id: 'answer', role: 'assistant', text: 'Specified' } },
      { type: 'turn.completed', stepId: 'spec', turnId: 'spec-turn', ts: '2026-07-31T00:04:00.000Z' },
      { type: 'step-start', stepId: 'review' },
      { type: 'turn.started', stepId: 'review', turnId: 'review-turn' },
      { type: 'item.completed', stepId: 'review', item: { kind: 'message', id: 'review', role: 'assistant', text: 'Reviewing' } },
    ]), { stepNames: new Map([['spec', 'Specify'], ['review', 'Review']]) })
    const rows = buildTranscriptRows(mainTranscriptSections(run({ task: '' }), thread), 'r1')
    expect(rows.map((row) => row.key)).toEqual([
      'turn-seq-1:answer', 'turn-seq-1:turn-time', 'turn-seq-1:step-start:4', 'turn-seq-5:review',
    ])
    expect(rows[1]?.content).toMatchObject({ kind: 'turn-time', completedAt: '2026-07-31T00:04:00.000Z' })
  })

  it('guard: keeps an ordinary turn finish after all entries', () => {
    const sections: TranscriptSection[] = [{
      id: 'ordinary', completedAt: '2026-07-31T00:04:00.000Z',
      entries: [
        { kind: 'message', id: 'answer', role: 'assistant', text: 'Done' },
        { kind: 'note', id: 'note', tone: 'dim', text: 'Session finished' },
      ],
    }]
    expect(buildTranscriptRows(sections, 'r1').map((row) => row.key)).toEqual([
      'ordinary:answer', 'ordinary:note', 'ordinary:turn-time',
    ])
  })

  it('guard: keeps the first phase heading above its own finish', () => {
    const thread = reduceThread(asRunEvents([
      { type: 'step-start', stepId: 'spec' },
      { type: 'turn.started', stepId: 'spec', turnId: 'spec-turn' },
      { type: 'item.completed', stepId: 'spec', item: { kind: 'message', id: 'answer', role: 'assistant', text: 'Specified' } },
      { type: 'turn.completed', stepId: 'spec', turnId: 'spec-turn' },
    ]), { stepNames: new Map([['spec', 'Specify']]), atHistoryStart: true })
    const rows = buildTranscriptRows(mainTranscriptSections(run({ task: '' }), thread), 'r1')
    expect(rows.map((row) => row.content.kind === 'block' ? row.content.block.id : row.content.kind)).toEqual([
      'step-start:1', 'answer', 'turn-time',
    ])
  })

  it('keeps a complete history finish between its first heading and the next phase divider', () => {
    const thread = reduceThread(asRunEvents([
      { type: 'step-start', stepId: 'spec' },
      { type: 'turn.started', stepId: 'spec', turnId: 'spec-turn' },
      { type: 'item.completed', stepId: 'spec', item: { kind: 'message', id: 'answer', role: 'assistant', text: 'Specified' } },
      { type: 'turn.completed', stepId: 'spec', turnId: 'spec-turn' },
      { type: 'step-start', stepId: 'review' },
      { type: 'turn.started', stepId: 'review', turnId: 'review-turn' },
    ]), { stepNames: new Map([['spec', 'Specify'], ['review', 'Review']]), atHistoryStart: true })
    const rows = buildTranscriptRows(mainTranscriptSections(run({ task: '' }), thread), 'r1')
    expect(rows.map((row) => row.content.kind === 'block' ? row.content.block.id : row.content.kind)).toEqual([
      'step-start:1', 'answer', 'turn-time', 'step-start:5',
    ])
  })
})

describe('divider arrival order', () => {
  const stepNames = new Map([['spec', 'Specify'], ['review', 'Review'], ['implement', 'Implement']])
  const rowsFor = (events: object[], harness = true) => {
    const thread = reduceThread(asRunEvents(events), harness ? { stepNames } : {})
    return { thread, rows: buildTranscriptRows(mainTranscriptSections(run({ task: '' }), thread), 'r1') }
  }
  const ids = (rows: ReturnType<typeof buildTranscriptRows>) => rows.map((row) =>
    row.content.kind === 'block' ? row.content.block.id : row.content.kind,
  )

  it('keeps a Continue reply finish below its heading and output', () => {
    const { thread, rows } = rowsFor([
      { type: 'turn.started', stepId: 'spec', turnId: 'spec' },
      { type: 'turn.completed', stepId: 'spec', turnId: 'spec' },
      { type: 'user-message', text: 'Please revise' },
      { type: 'harness.feedback.applied', stepId: 'implement' },
      { type: 'note', stepId: 'implement', message: 'Applying operator feedback' },
      { type: 'turn.started', stepId: 'implement', turnId: 'implement' },
      { type: 'item.completed', stepId: 'implement', item: { kind: 'message', id: 'answer', role: 'assistant', text: 'Revised' } },
      { type: 'turn.completed', stepId: 'implement', turnId: 'implement' },
    ])
    const reply = thread.turns.find((turn) => turn.userMessage !== undefined)
    expect(reply?.turnId).toBe('implement')
    expect(reply?.items.find((entry) => entry.kind === 'note' && entry.marker === 'step-start')).not.toHaveProperty('afterTurnEnd')
    expect(ids(rows.filter((row) => row.scope === reply?.id))).toEqual([
      'user-message', 'step-start:5', 'v1:5', 'answer', 'turn-time',
    ])
  })

  it.each([false, true])('does not adopt council commentary into the next phase (advisors=%s)', (advisors) => {
    const { thread, rows } = rowsFor([
      { type: 'turn.started', sessionKey: 'a', stepId: 'review', turnId: 'review' },
      { type: 'note', stepId: 'review', message: 'Reviewer B produced no review' },
      ...(advisors ? [{ type: 'harness.invocation.updated', stepId: 'impl-review-1' }] : []),
      { type: 'turn.completed', sessionKey: 'a', stepId: 'review', turnId: 'review' },
      { type: 'step-start', stepId: 'implement' },
      { type: 'turn.started', stepId: 'implement', turnId: 'implement' },
      { type: 'item.completed', stepId: 'implement', item: { kind: 'message', id: 'answer', role: 'assistant', text: 'Fixed' } },
      { type: 'turn.completed', stepId: 'implement', turnId: 'implement' },
    ])
    expect(thread.turns).toHaveLength(3)
    expect(thread.turns[1]?.turnId).toBeUndefined()
    expect(thread.turns[1]?.completed).toBeUndefined()
    const phase = thread.turns[2]
    expect(phase?.turnId).toBe('implement')
    expect(ids(rows.filter((row) => row.scope === phase?.id))).toEqual(['answer', 'turn-time'])
  })

  it('guard: keeps a completed phase finish above a later divider', () => {
    const { thread, rows } = rowsFor([
      { type: 'turn.started', stepId: 'spec', turnId: 'spec' },
      { type: 'item.completed', stepId: 'spec', item: { kind: 'message', id: 'answer', role: 'assistant', text: 'Done' } },
      { type: 'turn.completed', stepId: 'spec', turnId: 'spec' },
      { type: 'step-start', stepId: 'implement' },
    ])
    expect(ids(rows)).toEqual(['answer', 'turn-time', 'step-start:4'])
    expect(thread.turns[0]?.turnId).toBe('spec')
  })

  it('guard: preserves ordinary note adoption, user turns and closing rows', () => {
    const { thread, rows } = rowsFor([
      { type: 'note', message: 'Loading' },
      { type: 'turn.started', turnId: 'first' },
      { type: 'turn.completed', turnId: 'first' },
      { type: 'user-message', text: 'Continue' },
      { type: 'turn.started', turnId: 'next' },
      { type: 'item.completed', item: { kind: 'message', id: 'answer', role: 'assistant', text: 'Done' } },
      { type: 'turn.completed', turnId: 'next' },
    ], false)
    expect(thread.turns.map((turn) => [turn.id, turn.turnId])).toEqual([['turn-fallback-1', 'first'], ['turn-seq-4', 'next']])
    expect(ids(rows)).toEqual(['v1:1', 'turn-time', 'user-message', 'answer', 'turn-time'])
  })

  it('guard: still adopts a user reply after a council', () => {
    const { thread } = rowsFor([
      { type: 'turn.started', sessionKey: 'a', stepId: 'review', turnId: 'review' },
      { type: 'turn.completed', sessionKey: 'a', stepId: 'review', turnId: 'review' },
      { type: 'user-message', text: 'Continue' },
      { type: 'turn.started', stepId: 'implement', turnId: 'implement' },
    ])
    expect(thread.turns).toHaveLength(2)
    expect(thread.turns[1]).toMatchObject({ userMessage: { text: 'Continue' }, turnId: 'implement' })
  })
})
