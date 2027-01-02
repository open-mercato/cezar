import { describe, expect, it } from 'vitest'
import quotaFailure from './__fixtures__/codex-usage-limit.json'

import { RUNNER_IDS } from '@open-mercato/cezar-api-client'
import { isAwaitingAnswer, isIdleClosed } from '@/lib/attention'
import type { RunEvent } from '@open-mercato/cezar-api-client'
import type { UiMessageItem, UiToolItem } from '@open-mercato/cezar-api-client'

import bashAndScreenshot from '../../../../cezar/src/core/__fixtures__/claude/bash-and-screenshot.expected.json'
import failedAndDenied from '../../../../cezar/src/core/__fixtures__/claude/failed-and-denied.expected.json'
import textTurn from '../../../../cezar/src/core/__fixtures__/claude/text-turn.expected.json'
import thinkingEditWriteTodo from '../../../../cezar/src/core/__fixtures__/claude/thinking-edit-write-todo.expected.json'
import {
  latestPlanEntries,
  reduceThread,
  threadFilePaths,
  threadFooter,
  type ThreadEntry,
} from './thread-state'

/**
 * The reducer, table-driven against REAL event sequences:
 *  - the golden claude fixtures (`src/core/__fixtures__/claude/*.expected.json`) — the exact v2
 *    streams the R2 mappers are pinned to;
 *  - verbatim lines from actual NDJSON transcripts (a pre-v2 run and an R2 dry-run mixed file),
 *    because the v1 fallback and the mixed-file dedup rule are claims about what is really on
 *    disk, not about invented shapes.
 */

/** Golden fixtures are `UiEvent[]` — stamp the wire's seq/ts on them, as the store does. */
const asRunEvents = (events: object[]): RunEvent[] =>
  events.map((event, index) => ({ seq: index + 1, ts: '2026-07-14T12:00:00.000Z', ...event }) as RunEvent)

/** One stamped v1/v2 line, for hand-built sequences. */
const line = (seq: number, type: string, rest: Record<string, unknown> = {}): RunEvent =>
  ({ seq, ts: '2026-07-14T12:00:00.000Z', type, ...rest }) as RunEvent

const kinds = (items: ThreadEntry[]) => items.map((item) => item.kind)

describe('reduceThread — golden v2 fixtures', () => {
  it('text-turn: one turn, one assistant message, completion recorded', () => {
    const { turns, sessionEnded } = reduceThread(asRunEvents(textTurn))
    expect(turns).toHaveLength(1)
    expect(turns[0]!.turnId).toBe('turn_1')
    expect(kinds(turns[0]!.items)).toEqual(['message'])
    const message = turns[0]!.items[0] as UiMessageItem
    expect(message.role).toBe('assistant')
    expect(message.text).toBe("I'll fix the bug.")
    expect(turns[0]!.completed).toEqual({
      stopReason: 'end_turn',
      costUsd: 0.0021,
      ts: '2026-07-14T12:00:00.000Z',
    })
    expect(turns[0]!.userMessage).toBeUndefined() // the initial prompt is the run's task, not an event
    expect(sessionEnded).toBeUndefined()
  })

  it('thinking-edit-write-todo: reasoning + message + tools in order, plan snapshot on the turn', () => {
    const { turns } = reduceThread(asRunEvents(thinkingEditWriteTodo))
    expect(turns).toHaveLength(1)
    expect(kinds(turns[0]!.items)).toEqual(['reasoning', 'message', 'tool', 'tool', 'tool'])
    const [edit, write, todo] = turns[0]!.items.filter((i): i is UiToolItem => i.kind === 'tool')
    expect(edit!.title).toBe('Edit /repo/src/middleware.ts')
    expect(edit!.status).toBe('completed')
    expect(write!.diffs?.[0]?.oldText).toBeNull() // new file
    expect(todo!.toolKind).toBe('plan')
    expect(turns[0]!.planEntries).toHaveLength(3)
    expect(turns[0]!.planEntries?.[0]).toMatchObject({ status: 'completed' })
  })

  it('bash-and-screenshot: started→completed folds to ONE item per id; base64 v2 image is not rendered', () => {
    const { turns } = reduceThread(asRunEvents(bashAndScreenshot))
    expect(turns).toHaveLength(1)
    // 2 messages + 2 tools — and NO image entry: the v2 `image` event carries raw base64 with
    // no served URL, so there is nothing honest to render from it.
    expect(kinds(turns[0]!.items)).toEqual(['message', 'tool', 'tool', 'message'])
    const bash = turns[0]!.items[1] as UiToolItem
    expect(bash.status).toBe('completed')
    expect(bash.output).toContain('src/example.ts')
  })

  it('failed-and-denied: failed status survives; a completed-without-started item still lands', () => {
    const { turns } = reduceThread(asRunEvents(failedAndDenied))
    const tools = turns[0]!.items.filter((i): i is UiToolItem => i.kind === 'tool')
    expect(tools.map((t) => t.status)).toEqual(['failed', 'declined'])
    expect(tools[0]!.error).toBeTruthy()
  })
})

describe('reduceThread — item ids across workflow steps', () => {
  it('keeps earlier reasoning when a resumed step restarts its item ids', () => {
    const { turns } = reduceThread([
      line(1, 'turn.started', { turnId: 'turn_1', stepId: 'initial' }),
      line(2, 'item.started', {
        item: { kind: 'reasoning', id: 'item_1', text: 'Earlier thinking survives.' },
        stepId: 'initial',
      }),
      line(3, 'item.completed', {
        item: { kind: 'reasoning', id: 'item_1', text: 'Earlier thinking survives.' },
        stepId: 'initial',
      }),
      line(4, 'turn.completed', { turnId: 'turn_1', stopReason: 'end_turn', stepId: 'initial' }),
      line(5, 'turn.started', { turnId: 'turn_1', stepId: 'resume' }),
      line(6, 'item.started', {
        item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'Resumed response.' },
        stepId: 'resume',
      }),
      line(7, 'item.completed', {
        item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'Resumed response.' },
        stepId: 'resume',
      }),
    ])

    expect(turns).toHaveLength(2)
    expect(turns[0]!.items).toEqual([
      { kind: 'reasoning', id: 'item_1', text: 'Earlier thinking survives.' },
    ])
    expect(turns[1]!.items).toEqual([
      { kind: 'message', id: 'item_1', role: 'assistant', text: 'Resumed response.' },
    ])
  })

  // concurrent council reviewers share a step and each mints `item_1`/`turn_1`,
  // so one reviewer's text overwrote the other's and turns closed out of order.
  it('keeps interleaved council sessions in their own turns', () => {
    const at = (sessionKey: string) => ({ stepId: 'review', sessionKey })
    const { turns } = reduceThread([
      line(1, 'turn.started', { turnId: 'turn_1', ...at('a') }),
      line(2, 'turn.started', { turnId: 'turn_1', ...at('b') }),
      line(3, 'item.started', { item: { kind: 'message', id: 'item_1', role: 'assistant', text: '' }, ...at('a') }),
      line(4, 'item.started', { item: { kind: 'message', id: 'item_1', role: 'assistant', text: '' }, ...at('b') }),
      line(5, 'item.delta', { itemId: 'item_1', field: 'text', delta: 'Reviewer A.', ...at('a') }),
      line(6, 'item.delta', { itemId: 'item_1', field: 'text', delta: 'Reviewer B.', ...at('b') }),
      line(7, 'turn.completed', { turnId: 'turn_1', stopReason: 'end_turn', ...at('a') }),
    ])

    expect(turns).toHaveLength(2)
    expect(turns[0]!.items).toEqual([{ kind: 'message', id: 'item_1', role: 'assistant', text: 'Reviewer A.', sourceKey: 'review:a:item_1' }])
    expect(turns[1]!.items).toEqual([{ kind: 'message', id: 'item_1', role: 'assistant', text: 'Reviewer B.', sourceKey: 'review:b:item_1' }])
    expect(turns[0]!.completed).toBeDefined()
    expect(turns[1]!.completed).toBeUndefined()
  })

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['note', { message: 'A note' }, { kind: 'note', text: 'A note' }],
    ['lifecycle', { message: 'A lifecycle' }, { kind: 'note', text: 'A lifecycle' }],
    ['session.error', { message: 'A session error' }, { kind: 'note', text: 'A session error', tone: 'danger' }],
    ['error', { message: 'A error' }, { kind: 'note', text: 'A error', tone: 'danger' }],
    ['image', { url: '/images/a.png' }, { kind: 'image', url: '/images/a.png' }],
    ['ask.requested', { requestId: 'ask-a', questions: [{ id: 'q', header: 'Choice', question: 'Continue?', options: [] }] }, { kind: 'ask', id: 'ask-a' }],
    ['provider-auth-required', { provider: 'codex', authFailureId: 'auth-a' }, { kind: 'provider-auth-required', authFailureId: 'auth-a' }],
    ['check-output', { command: 'npm test', text: 'A check', exitCode: 1 }, { kind: 'tool', output: 'A check', status: 'failed' }],
    ['step-end', { status: 'failed', error: 'A failure' }, { kind: 'note', text: 'step review failed — A failure' }],
  ])('routes %s metadata to its concurrent reviewer', (type, payload, expected) => {
    const at = (sessionKey: string) => ({ stepId: 'review', sessionKey })
    const { turns } = reduceThread([
      line(1, 'turn.started', { turnId: 'turn_1', ...at('a') }),
      line(2, 'turn.started', { turnId: 'turn_1', ...at('b') }),
      line(3, 'item.completed', { item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'A' }, ...at('a') }),
      line(4, type, { ...payload, ...at('a') }),
      line(5, 'item.completed', { item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'B' }, ...at('b') }),
    ])
    expect(turns[0]!.items).toContainEqual(expect.objectContaining(expected))
    expect(turns[1]!.items).toEqual([{ kind: 'message', id: 'item_1', role: 'assistant', text: 'B', sourceKey: 'review:b:item_1' }])
  })

  it('routes plan snapshots to their concurrent reviewer', () => {
    const entries = [{ content: 'A plan', status: 'in_progress' }]
    const { turns } = reduceThread([
      line(1, 'turn.started', { turnId: 'turn_1', sessionKey: 'a' }),
      line(2, 'turn.started', { turnId: 'turn_1', sessionKey: 'b' }),
      line(3, 'plan.updated', { entries, sessionKey: 'a' }),
    ])
    expect(turns[0]!.planEntries).toEqual(entries)
    expect(turns[1]!.planEntries).toBeUndefined()
  })

  it('offers an agent update in each concurrent reviewer turn, deduplicating its error twins', () => {
    const message = 'OpenCode 1.18.0 or newer is required to use the free tier'
    const { turns } = reduceThread([
      line(1, 'turn.started', { turnId: 'turn_1', sessionKey: 'a' }),
      line(2, 'turn.started', { turnId: 'turn_1', sessionKey: 'b' }),
      line(3, 'session.error', { message, sessionKey: 'a' }),
      line(4, 'error', { message, sessionKey: 'a' }),
      line(5, 'error', { message, sessionKey: 'b' }),
    ], { runner: 'opencode' })
    expect(turns.map((turn) => turn.items.filter((item) => item.kind === 'agent-update-required'))).toEqual([
      [{ kind: 'agent-update-required', id: 'v2:3:update', provider: 'opencode' }],
      [{ kind: 'agent-update-required', id: 'v1:5:update', provider: 'opencode' }],
    ])
  })

  it('retains bare-id lifecycle updates for legacy events without stepId', () => {
    const { turns } = reduceThread([
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'item.started', {
        item: { kind: 'message', id: 'item_1', role: 'assistant', text: '' },
      }),
      line(3, 'item.delta', { itemId: 'item_1', field: 'text', delta: 'Legacy response.' }),
      line(4, 'item.completed', {
        item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'Legacy response.' },
      }),
    ])

    expect(turns[0]!.items).toEqual([
      { kind: 'message', id: 'item_1', role: 'assistant', text: 'Legacy response.' },
    ])
  })
})

describe('reduceThread — stable source identities under history prepend', () => {
  it('keeps a harness window’s first turn key after an older phase is prepended', () => {
    const stepNames = new Map([['spec', 'Specify'], ['review', 'Review']])
    const tail = [
      line(100, 'turn.started', { turnId: 'review-turn', stepId: 'review' }),
      line(101, 'item.completed', { stepId: 'review', item: { kind: 'tool', id: 'tool', name: 'Bash', toolKind: 'execute', title: 'Ran npm test', status: 'completed' } }),
    ]
    const window = reduceThread(tail, { stepNames })
    const prepended = reduceThread([
      line(10, 'turn.started', { turnId: 'spec-turn', stepId: 'spec' }),
      line(11, 'turn.completed', { turnId: 'spec-turn', stepId: 'spec' }),
      ...tail,
    ], { stepNames })
    expect(window.turns[0]!.id).toBe('turn-seq-100')
    expect(window.turns[0]!.items.map((item) => item.id)).toEqual(['tool'])
    expect(prepended.turns.find((turn) => turn.turnId === 'review-turn')!.id).toBe(window.turns[0]!.id)
  })

  it('seeds a harness window from its first stamped event without a top divider', () => {
    const thread = reduceThread([
      line(90, 'token-usage', { tokensUsed: 1 }),
      line(100, 'turn.started', { turnId: 'review-turn', stepId: 'review', sessionKey: 'a' }),
      line(101, 'note', { message: 'reviewing', stepId: 'review', sessionKey: 'a' }),
    ], { stepNames: new Map([['review', 'Review']]) })
    expect(thread.turns.map((turn) => turn.id)).toEqual(['turn-seq-100'])
    expect(thread.turns[0]!.items.map((item) => item.id)).toEqual(['v1:101'])
  })

  it('keeps re-entered harness divider keys after history prepend', () => {
    const stepNames = new Map([['spec', 'Specify'], ['implement', 'Implement']])
    const tail = [
      line(100, 'note', { message: 'spec', stepId: 'spec' }),
      line(101, 'note', { message: 'implement', stepId: 'implement' }),
      line(102, 'note', { message: 'retry', stepId: 'spec' }),
    ]
    const markers = (events: RunEvent[]) => reduceThread(events, { stepNames }).turns
      .flatMap((turn) => turn.items)
      .filter((item) => item.kind === 'note' && item.marker === 'step-start')
      .map((item) => item.id)
    const windowIds = markers(tail)
    expect(windowIds).toEqual(['step-start:101', 'step-start:102'])
    expect(markers([
      line(10, 'note', { message: 'older spec', stepId: 'spec' }),
      line(11, 'note', { message: 'older implement', stepId: 'implement' }),
      ...tail,
    ]).filter((id) => windowIds.includes(id))).toEqual(windowIds)
  })

  it('keeps an existing turn key when an older page is prepended', () => {
    const tail = [
      line(100, 'turn.started', { turnId: 'tail' }),
      line(101, 'item.completed', {
        item: { kind: 'message', id: 'm-tail', role: 'assistant', text: 'tail' },
      }),
    ]
    const tailId = reduceThread(tail).turns[0]!.id
    const withOlder = reduceThread([
      line(10, 'turn.started', { turnId: 'older' }),
      line(11, 'item.completed', {
        item: { kind: 'message', id: 'm-old', role: 'assistant', text: 'old' },
      }),
      ...tail,
    ])
    expect(tailId).toBe('turn-seq-100')
    expect(withOlder.turns[1]!.id).toBe(tailId)
  })
})

describe('reduceThread — v1-only fallback (pre-v2 transcripts)', () => {
  it('hides Codex collaboration bookkeeping that protocol v2 renders as grouped agents', () => {
    const { turns } = reduceThread([
      line(1, 'tool-call', { id: 'activity', tool: 'subAgentActivity', input: { kind: 'started' } }),
      line(2, 'tool-call', { id: 'wait', tool: 'collabAgentToolCall', input: { tool: 'wait' } }),
      line(3, 'tool-call', { id: 'wait-new', tool: 'collabToolCall', input: { tool: 'wait' } }),
    ])
    expect(turns.flatMap((turn) => turn.items)).toEqual([])
  })

  // Verbatim shapes from a real pre-R2 transcript (.ai/cezar/runs/2d012907….ndjson), trimmed.
  const v1Only: RunEvent[] = [
    line(1, 'lifecycle', { message: 'run started — workflow "quick-task" (runner: claude)' }),
    line(2, 'note', { message: 'worktree ready — branch cez/2d012907 (base main)' }),
    line(3, 'step-start', { stepId: 'task', name: 'Do the task', kind: 'agent', iteration: 1 }),
    line(4, 'token-usage', { tokensUsed: 8993, stepId: 'task' }),
    line(5, 'text', { text: "Hi! I'm Claude Code, working in your **cezar** project.", stepId: 'task' }),
    line(7, 'tool-call', {
      id: 'toolu_01WJ',
      tool: 'Bash',
      input: { command: 'cat README.md | head -40', description: 'Read README' },
      stepId: 'task',
    }),
    line(9, 'tool-result', { toolCallId: 'toolu_01WJ', result: '# cezar ⚡\n\nParallel coding agents…', stepId: 'task' }),
    line(10, 'user-message', { text: 'Now summarize it.', imageCount: 0, stepId: 'task' }),
    line(11, 'text', { text: 'It orchestrates coding agents in worktrees.', stepId: 'task' }),
    line(12, 'error', { message: 'claude exited with code 1' }),
  ]

  it('synthesizes turns and items from v1 lines alone — nothing invented, 2-state tool status', () => {
    const { turns } = reduceThread(v1Only)
    expect(turns).toHaveLength(2)

    // Turn 1: dim lines, the assistant text, the completed tool.
    expect(kinds(turns[0]!.items)).toEqual(['note', 'note', 'message', 'tool'])
    const tool = turns[0]!.items[3] as UiToolItem
    expect(tool.id).toBe('toolu_01WJ')
    expect(tool.title).toBe('Ran cat README.md | head -40') // via the shared toolDisplay model
    expect(tool.status).toBe('completed') // v1 has no failure signal — none is invented
    expect(tool.output).toContain('# cezar ⚡')

    // Turn 2: opened by the user-message, then the reply and the danger line.
    expect(turns[1]!.userMessage).toEqual({
      text: 'Now summarize it.',
      imageCount: 0,
      images: [],
      ts: '2026-07-14T12:00:00.000Z',
    })
    expect(kinds(turns[1]!.items)).toEqual(['message', 'note'])
    expect(turns[1]!.items[1]).toMatchObject({ tone: 'danger', text: 'claude exited with code 1' })
  })

  it('a tool with no result stays honestly running', () => {
    const { turns } = reduceThread(v1Only.slice(0, 6)) // everything up to (not including) the tool-result
    const tool = turns[0]!.items.at(-1) as UiToolItem
    expect(tool.status).toBe('running')
    expect(tool.output).toBeUndefined()
  })
})

describe('reduceThread — mixed v1+v2 files (the dedup rule)', () => {
  // Verbatim from an R2 dry-run transcript (CEZ_DRY_RUN=1, seq/ts as persisted): the v2 items
  // land FIRST, their v1 `text` twin one line later — the order the rule is grounded in.
  const md = '## Markdown fixture\n```ts\nconst answer: number = 42;\n```'
  const mixed: RunEvent[] = [
    line(1, 'lifecycle', { message: 'run started — workflow "quick-task" (runner: claude)' }),
    line(2, 'note', { message: 'worktree ready — branch cez/01ec2e8c (base main)' }),
    line(3, 'step-start', { stepId: 'task', name: 'Do the task', kind: 'agent', iteration: 1 }),
    line(4, 'session.started', { sessionId: 'b3440f00', backend: 'claude', stepId: 'task' }),
    line(5, 'turn.started', { turnId: 'turn_1', stepId: 'task' }),
    line(6, 'item.started', { item: { kind: 'message', id: 'item_1', role: 'assistant', text: md }, stepId: 'task' }),
    line(7, 'item.completed', { item: { kind: 'message', id: 'item_1', role: 'assistant', text: md }, stepId: 'task' }),
    line(8, 'text', { text: md, stepId: 'task' }), // the v1 twin of item_1
    line(10, 'turn.completed', { turnId: 'turn_1', stopReason: 'end_turn', costUsd: 0.001, stepId: 'task' }),
    line(15, 'user-message', { text: 'Thanks — now list the components.', imageCount: 0, stepId: 'task' }),
    line(16, 'turn.started', { turnId: 'turn_2', stepId: 'task' }),
    line(17, 'item.started', { item: { kind: 'message', id: 'item_2', role: 'assistant', text: 'Follow-up #1 received.' }, stepId: 'task' }),
    line(18, 'item.completed', { item: { kind: 'message', id: 'item_2', role: 'assistant', text: 'Follow-up #1 received.' }, stepId: 'task' }),
    line(19, 'text', { text: 'Follow-up #1 received.', stepId: 'task' }), // the v1 twin of item_2
    line(21, 'turn.completed', { turnId: 'turn_2', stopReason: 'end_turn', stepId: 'task' }),
    line(26, 'lifecycle', { message: 'session closed by user' }),
    line(28, 'session.ended', { reason: 'end_turn', stepId: 'task' }),
  ]

  it('v2 wins per turn: each message renders once, notes and user bubbles still render', () => {
    const { turns, sessionEnded } = reduceThread(mixed)
    expect(turns).toHaveLength(2)

    // Turn 1 wears the v2 id and holds the two dim lines + exactly ONE copy of the message.
    expect(turns[0]!.turnId).toBe('turn_1')
    expect(kinds(turns[0]!.items)).toEqual(['note', 'note', 'message'])
    expect((turns[0]!.items[2] as UiMessageItem).id).toBe('item_1')

    // Turn 2: the v1 user-message opened it, the v2 turn.started attached to it (no phantom
    // extra turn), and the v1 text twin was dropped.
    expect(turns[1]!.turnId).toBe('turn_2')
    expect(turns[1]!.userMessage?.text).toBe('Thanks — now list the components.')
    expect(kinds(turns[1]!.items)).toEqual(['message', 'note'])

    expect(sessionEnded).toEqual({ reason: 'end_turn' })
  })

  it('does not render a provider failure twice when v1 error and v2 settle are both present', () => {
    const { turns, sessionEnded } = reduceThread([
      line(1, 'error', { message: "You've hit your usage limit. [usageLimitExceeded]" }),
      line(2, 'session.ended', { reason: 'error' }),
    ])

    expect(turns).toHaveLength(1)
    expect(turns[0]!.items).toEqual([
      {
        kind: 'note',
        id: 'v1:1',
        text: "You've hit your usage limit. [usageLimitExceeded]",
        tone: 'danger',
      },
    ])
    expect(sessionEnded).toEqual({ reason: 'error' })
  })

  it.each(['mixed', 'reversed', 'v2-only'] as const)('preserves failure details once in a %s stream', (mode) => {
    const message = "You've hit your usage limit. Try again in 60 minutes. [usageLimitExceeded]"
    const v1 = line(1, 'error', { message, stepId: 'task' })
    const v2 = line(2, 'session.error', { message, fatal: true, stepId: 'task' })
    const events = mode === 'mixed' ? [v1, v2] : mode === 'reversed' ? [v2, v1] : [v2]
    const { turns, sessionEnded } = reduceThread([
      ...events,
      line(3, 'session.ended', { reason: 'error', message, stepId: 'task' }),
    ])
    expect(turns.flatMap((turn) => turn.items)).toHaveLength(1)
    expect(turns[0]!.items[0]).toMatchObject({ kind: 'note', text: message, tone: 'danger' })
    expect(sessionEnded).toEqual({ reason: 'error', message })
  })

  it('retains distinct errors, repeated same-channel errors and errors from different steps', () => {
    const { turns } = reduceThread([
      line(1, 'error', { message: 'quota', stepId: 'one' }),
      line(2, 'error', { message: 'quota', stepId: 'one' }),
      line(3, 'session.error', { message: 'quota', fatal: true, stepId: 'two' }),
      line(4, 'session.error', { message: 'other', fatal: true, stepId: 'one' }),
      line(5, 'session.error', { message: 'quota', fatal: false, stepId: 'one' }),
    ])
    expect(turns.flatMap((turn) => turn.items)).toHaveLength(5)
  })

  it('shows a refusal repeated by every step before any model turn once, run summary included (#2330)', () => {
    const refusal = 'codex: tool-policy enforcement unavailable — the installed Codex protocol has not been verified. Refusing this restricted step; no model turn was started. Pick Claude Code or Pi for unsupported grants.'
    const steps = ['correctness', 'security', 'tests', 'judge']
    const { turns } = reduceThread([
      line(1, 'lifecycle', { message: 'run started — workflow "review-pr" (runner: codex)' }),
      ...steps.flatMap((stepId, n) => [
        line(10 + n * 2, 'error', { message: refusal, stepId }),
        line(11 + n * 2, 'step-end', { stepId, status: 'failed', error: refusal }),
      ]),
      line(30, 'lifecycle', { message: `run failed — step "judge" failed: ${refusal}` }),
    ])
    const items = turns.flatMap((turn) => turn.items)
    expect(items.filter((item) => item.kind === 'note' && item.text.includes('tool-policy'))).toHaveLength(1)
    expect(items).toHaveLength(2)
  })

  it('keeps the newest session.started model for runs recorded before RunRecord.actualModel', () => {
    expect(reduceThread([line(1, 'session.started', { sessionId: 'a', backend: 'claude' })]).sessionModel).toBeUndefined()
    const { sessionModel } = reduceThread([
      line(1, 'session.started', { sessionId: 'a', backend: 'claude', model: 'claude-sonnet-5-5' }),
      line(2, 'session.started', { sessionId: 'b', backend: 'claude', model: 'claude-opus-5-5' }),
      line(3, 'session.started', { sessionId: 'c', backend: 'claude' }),
      line(4, 'session.started', { sessionId: 'd', backend: 'claude', model: '  ' }),
    ])
    expect(sessionModel).toBe('claude-opus-5-5')
  })

  it('does not pair identical errors across turns or sessions', () => {
    const { turns } = reduceThread([
      line(1, 'error', { message: 'quota' }),
      line(2, 'session.started', { sessionId: 'next', backend: 'codex' }),
      line(3, 'session.error', { message: 'quota', fatal: true }),
      line(4, 'user-message', { text: 'try again' }),
      line(5, 'error', { message: 'quota' }),
    ])
    expect(turns.flatMap((turn) => turn.items)).toHaveLength(3)
  })

  it('keeps a long historical harness failure expandable while ordinary notes remain unchanged', () => {
    const message = `run failed — ${'full validation evidence '.repeat(30)}`
    const events = [line(1, 'lifecycle', { message, stepId: 'validate' })]
    const harness = reduceThread(events, { stepNames: new Map([['validate', 'Validate']]) })
    expect(harness.turns.flatMap((turn) => turn.items)).toContainEqual(expect.objectContaining({ kind: 'note', text: message, detailsLabel: 'Recorded failure details' }))
    expect(reduceThread(events).turns.flatMap((turn) => turn.items).some((item) => item.kind === 'note' && item.detailsLabel)).toBe(false)
  })

  it('pairs error twins within each concurrent council session', () => {
    const { turns } = reduceThread([
      line(1, 'error', { message: 'quota', stepId: 'review-3', sessionKey: 'a' }),
      line(2, 'session.error', { message: 'quota', fatal: true, stepId: 'review-3', sessionKey: 'b' }),
      line(3, 'session.error', { message: 'quota', fatal: true, stepId: 'review-3', sessionKey: 'a' }),
      line(4, 'error', { message: 'quota', stepId: 'review-3', sessionKey: 'b' }),
    ])
    expect(turns.map((turn) => ({ session: turn.sessionKey, notes: turn.items.filter((item) => item.kind === 'note').length })))
      .toEqual([{ session: 'a', notes: 1 }, { session: 'b', notes: 1 }])
  })

  it('replays the actual Codex quota failure with one error and its scheduling note', () => {
    const thread = reduceThread(quotaFailure as RunEvent[])
    const message = quotaFailure[0]!.message!
    const notes = thread.turns.flatMap((turn) => turn.items).filter((item) => item.kind === 'note')
    expect(notes.map((note) => note.text)).toEqual([
      message,
      'usage limit reached — resuming automatically at Oct 16, 2026, 2:39:30 PM UTC',
    ])
    expect(threadFooter('failed', `continue failed: ${message}`, false, false, thread))
      .toEqual({ state: 'closed', tone: 'danger', label: 'Session failed' })
    // The protocol keeps its full v2 failure payload.
    expect(thread.sessionEnded?.message).toBe(message)
  })

  it('deduplicates a failure summary even if it arrives before its provider error', () => {
    const thread = reduceThread([
      line(1, 'lifecycle', { message: 'continue failed — quota' }),
      line(2, 'session.error', { message: 'quota', fatal: true, stepId: 'work' }),
      line(3, 'step-end', { stepId: 'work', status: 'failed', error: 'quota' }),
      line(4, 'step-end', { stepId: 'work', status: 'failed', error: 'different error' }),
    ])
    expect(thread.turns.flatMap((turn) => turn.items).map((item) => item.kind === 'note' ? item.text : item.kind))
      .toEqual(['quota', 'step work failed — different error'])
  })

  it('keeps failure summaries without a matching error and failures from other steps or turns', () => {
    const thread = reduceThread([
      line(1, 'error', { message: 'quota', stepId: 'one' }),
      line(2, 'step-end', { stepId: 'two', status: 'failed', error: 'quota' }),
      line(3, 'user-message', { text: 'try again' }),
      line(4, 'lifecycle', { message: 'continue failed — quota' }),
    ])
    expect(thread.turns.flatMap((turn) => turn.items)).toHaveLength(3)
    expect(threadFooter('failed', 'another failure', false, false, thread)?.state).toBe('closed')
    expect(threadFooter('failed', 'another failure', false, false, thread))
      .toEqual({ state: 'closed', tone: 'danger', label: 'Session failed — another failure' })
    expect(threadFooter('failed', 'continue failed: quota', false, false, thread))
      .toEqual({ state: 'closed', tone: 'danger', label: 'Session failed' })
    const previousFailure = reduceThread([
      line(1, 'error', { message: 'quota' }),
      line(2, 'user-message', { text: 'try again' }),
    ])
    expect(threadFooter('failed', 'quota', false, false, previousFailure))
      .toEqual({ state: 'closed', tone: 'danger', label: 'Session failed — quota' })
  })

  it('the drop also works when a v1 line slips in BEFORE its v2 twin', () => {
    const reordered = [...mixed]
    // Swap the v1 text (index 7) ahead of the two item events (indices 5,6).
    const [started, completed, v1text] = [reordered[5]!, reordered[6]!, reordered[7]!]
    reordered[5] = v1text
    reordered[6] = started
    reordered[7] = completed
    const { turns } = reduceThread(reordered)
    expect(kinds(turns[0]!.items)).toEqual(['note', 'note', 'message'])
    expect((turns[0]!.items[2] as UiMessageItem).id).toBe('item_1')
  })

  it('v1 tool lines are skipped in a v2-covered turn, matched by the shared toolu id', () => {
    const withTools: RunEvent[] = [
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'item.started', {
        item: { kind: 'tool', id: 'toolu_A', name: 'Bash', toolKind: 'execute', title: 'Ran npm test', status: 'running' },
      }),
      line(3, 'tool-call', { id: 'toolu_A', tool: 'Bash', input: { command: 'npm test' } }), // v1 twin
      line(4, 'item.completed', {
        item: { kind: 'tool', id: 'toolu_A', name: 'Bash', toolKind: 'execute', title: 'Ran npm test', status: 'completed', output: 'ok' },
      }),
      line(5, 'tool-result', { toolCallId: 'toolu_A', result: 'ok' }), // v1 twin
    ]
    const { turns } = reduceThread(withTools)
    expect(kinds(turns[0]!.items)).toEqual(['tool'])
    expect((turns[0]!.items[0] as UiToolItem).status).toBe('completed')
  })

  // The vanishing-message regression: a turn can be v2-covered for TOOLS while its prose exists
  // only as a v1 `text` line (claude's `msg.result` fallback — see claude-ui-mapper's mapResult).
  // The old blanket "drop every v1 item once the latch flips" deleted that message a moment
  // after it rendered, leaving tool cards with no prose. Membership in v2 is now decided by
  // text, so an untwinned line survives.
  it('keeps a v1 text that has NO v2 message twin, even in a v2-covered turn', () => {
    const resultFallback: RunEvent[] = [
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'text', { text: 'Prose that only v1 ever described.' }),
      line(3, 'item.started', {
        item: { kind: 'tool', id: 'toolu_A', name: 'Bash', toolKind: 'execute', title: 'Ran npm test', status: 'running' },
      }),
      line(4, 'item.completed', {
        item: { kind: 'tool', id: 'toolu_A', name: 'Bash', toolKind: 'execute', title: 'Ran npm test', status: 'completed' },
      }),
    ]
    const { turns } = reduceThread(resultFallback)
    expect(kinds(turns[0]!.items)).toEqual(['message', 'tool'])
    expect((turns[0]!.items[0] as UiMessageItem).text).toBe('Prose that only v1 ever described.')
  })

  // The two vocabularies normalize markers differently — the server strips `CEZ:` from v1 `text`
  // before persisting, v2 items carry it raw — so the twin match has to strip both sides or
  // every final message in a run would render twice.
  it('matches a v1 twin against a v2 message whose text still carries its CEZ marker', () => {
    const finalTurn: RunEvent[] = [
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'item.started', {
        item: { kind: 'tool', id: 'toolu_A', name: 'Bash', toolKind: 'execute', title: 'Ran x', status: 'completed' },
      }),
      line(3, 'item.completed', { item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'All done.\n\nCEZ:DONE' } }),
      line(4, 'text', { text: 'All done.' }), // the server-stripped v1 twin
    ]
    const { turns } = reduceThread(finalTurn)
    expect(kinds(turns[0]!.items)).toEqual(['tool', 'message'])
    expect((turns[0]!.items[1] as UiMessageItem).text).toBe('All done.')
  })

  // #2310 strips `CEZ:ASK-CLOSE` from the v1 twin only; the reply rendered twice (run 619ccfa2).
  it('matches a v1 twin against a v2 message that still carries CEZ:ASK-CLOSE before CEZ:DONE', () => {
    const { turns } = reduceThread([
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'item.completed', {
        item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'PR opened.\n\nCEZ:ASK-CLOSE agents-md-pr answered: PR opened\nCEZ:DONE' },
      }),
      line(3, 'text', { text: 'PR opened.' }),
    ])
    expect(kinds(turns[0]!.items)).toEqual(['message'])
    expect((turns[0]!.items[0] as UiMessageItem).text).toBe('PR opened.')
  })

  it('matches a v1 twin when CEZ:ASK-CLOSE precedes a new CEZ:ASK card', () => {
    const ask = '{"id":"next","questions":[{"header":"Next","question":"Which way?","multiSelect":false,"options":[{"label":"A","description":"a"},{"label":"B","description":"b"}]}]}'
    const { turns } = reduceThread([
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'item.completed', {
        item: { kind: 'message', id: 'item_1', role: 'assistant', text: `Analysis.\n\nCEZ:ASK-CLOSE old-card superseded\nCEZ:ASK ${ask}` },
      }),
      line(3, 'text', { text: 'Analysis.' }),
    ])
    expect(kinds(turns[0]!.items)).toEqual(['message'])
  })

  // #2921: CEZ:VERDICT and other hidden directives must also deduplicate between v2 and v1.
  it('matches a v1 twin against a v2 message carrying CEZ:VERDICT clean', () => {
    const { turns } = reduceThread([
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'item.completed', {
        item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'All good.\nCEZ:VERDICT clean' },
      }),
      line(3, 'text', { text: 'All good.' }),
    ])
    expect(kinds(turns[0]!.items)).toEqual(['message'])
    expect((turns[0]!.items[0] as UiMessageItem).text).toBe('All good.')
  })

  it('matches a v1 twin against a v2 message carrying other hidden directives (CEZ:REVIEW-RESULT, MANAGER:QUIET)', () => {
    const { turns } = reduceThread([
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'item.completed', {
        item: {
          kind: 'message',
          id: 'item_1',
          role: 'assistant',
          text: 'Review finished.\nCEZ:REVIEW-RESULT {"ok":true}\nMANAGER:QUIET',
        },
      }),
      line(3, 'text', { text: 'Review finished.' }),
    ])
    expect(kinds(turns[0]!.items)).toEqual(['message'])
    expect((turns[0]!.items[0] as UiMessageItem).text).toBe('Review finished.')
  })
})

describe('reduceThread — legacy per-delta transcripts (codex/opencode runs recorded before v1 text coalescing)', () => {
  // Verbatim shape from a real broken recording: the codex runner used to emit one v1 `text`
  // per streaming delta, so the file holds one line per token — and the exact-match dedup
  // never fired, rendering one paragraph per token. The v2 item carries the whole message.
  const full = 'QA done — see github.com/open-mercato/cezar/pull/628\n\nCEZ:DONE'
  // Per-token persistence: the server stripped markers per event (a split marker slips
  // through: CE / Z / :D / ONE) and dropped whitespace-only deltas entirely.
  const tokens = ['QA', ' done', ' —', ' see', ' github', '.com', '/open', '-merc', 'ato', '/ce', 'zar', '/p', 'ull', '/', '628', 'CE', 'Z', ':D', 'ONE']

  it('drops a token run that reassembles the v2 message — including the split CEZ:DONE', () => {
    const events: RunEvent[] = [
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'item.started', { item: { kind: 'message', id: 'item_1', role: 'assistant', text: '' } }),
      line(3, 'item.completed', { item: { kind: 'message', id: 'item_1', role: 'assistant', text: full } }),
      ...tokens.map((text, i) => line(4 + i, 'text', { text })),
      line(40, 'turn.completed', { turnId: 'turn_1', stopReason: 'end_turn' }),
    ]
    const { turns } = reduceThread(events)
    expect(kinds(turns[0]!.items)).toEqual(['message'])
    expect((turns[0]!.items[0] as UiMessageItem).id).toBe('item_1')
    expect((turns[0]!.items[0] as UiMessageItem).text).toBe('QA done — see github.com/open-mercato/cezar/pull/628')
  })

  it('drops one run spanning TWO v2 messages (v1 tool suppression made them adjacent)', () => {
    const events: RunEvent[] = [
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'item.completed', { item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'First thought.' } }),
      line(3, 'item.completed', { item: { kind: 'message', id: 'item_2', role: 'assistant', text: 'Second thought.' } }),
      line(4, 'text', { text: 'First' }),
      line(5, 'text', { text: ' thought.' }),
      line(6, 'text', { text: 'Second' }),
      line(7, 'text', { text: ' thought.' }),
    ]
    const { turns } = reduceThread(events)
    expect(kinds(turns[0]!.items)).toEqual(['message', 'message'])
  })

  it('keeps a run that reassembles NOTHING — v1-only prose never vanishes', () => {
    const events: RunEvent[] = [
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'item.completed', { item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'Unrelated v2 prose.' } }),
      line(3, 'text', { text: 'Two separate' }),
      line(4, 'text', { text: 'v1-only messages.' }),
    ]
    const { turns } = reduceThread(events)
    expect(kinds(turns[0]!.items)).toEqual(['message', 'message', 'message'])
  })

  it('does not touch v1-only transcripts (no v2 items — nothing to reassemble against)', () => {
    const events: RunEvent[] = [
      line(1, 'text', { text: 'First paragraph.' }),
      line(2, 'text', { text: 'Second paragraph.' }),
    ]
    const { turns } = reduceThread(events)
    expect(kinds(turns[0]!.items)).toEqual(['message', 'message'])
  })
})

describe('reduceThread — live-stream mechanics', () => {
  it('item.delta appends to the right field; a later snapshot replaces the accumulation', () => {
    const events: RunEvent[] = [
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'item.started', { item: { kind: 'message', id: 'm1', role: 'assistant', text: '' } }),
      line(3, 'item.delta', { itemId: 'm1', field: 'text', delta: 'Hel' }),
      line(4, 'item.delta', { itemId: 'm1', field: 'text', delta: 'lo' }),
      line(5, 'item.started', { item: { kind: 'tool', id: 't1', name: 'Bash', toolKind: 'execute', title: 'Ran x', status: 'running' } }),
      line(6, 'item.delta', { itemId: 't1', field: 'output', delta: 'line 1\n' }),
      line(7, 'item.delta', { itemId: 't1', field: 'output', delta: 'line 2' }),
      line(8, 'item.completed', { item: { kind: 'message', id: 'm1', role: 'assistant', text: 'Hello!' } }),
    ]
    const { turns } = reduceThread(events)
    const [message, tool] = turns[0]!.items as [UiMessageItem, UiToolItem]
    expect(message.text).toBe('Hello!') // snapshot wins over the delta accumulation
    expect(tool.output).toBe('line 1\nline 2')
    expect(tool.status).toBe('running')
  })

  it('does not mutate the input events (deltas land on clones)', () => {
    const started = line(2, 'item.started', { item: { kind: 'message', id: 'm1', role: 'assistant', text: '' } })
    reduceThread([line(1, 'turn.started', { turnId: 't' }), started, line(3, 'item.delta', { itemId: 'm1', field: 'text', delta: 'x' })])
    expect((started.item as { text: string }).text).toBe('')
  })

  it('strips a trailing CEZ:DONE from assistant messages — v2 carries it raw', () => {
    const events: RunEvent[] = [
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'item.completed', { item: { kind: 'message', id: 'm1', role: 'assistant', text: 'All done.\n\nCEZ:DONE' } }),
    ]
    const { turns } = reduceThread(events)
    expect((turns[0]!.items[0] as UiMessageItem).text).toBe('All done.')
  })

  it('strips a trailing CEZ:MONITORING from assistant messages too (#490)', () => {
    const events: RunEvent[] = [
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'item.completed', {
        item: { kind: 'message', id: 'm1', role: 'assistant', text: 'Spawned the reviewer, waiting on it.\n\nCEZ:MONITORING' },
      }),
    ]
    const { turns } = reduceThread(events)
    expect((turns[0]!.items[0] as UiMessageItem).text).toBe('Spawned the reviewer, waiting on it.')
  })

  it('strips CEZ:PR/CEZ:ISSUE/CEZ:TITLE marker lines but keeps prose mentions (spec 2026-07-18-task-ref-markers)', () => {
    const events: RunEvent[] = [
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'item.completed', {
        item: {
          kind: 'message',
          id: 'm1',
          role: 'assistant',
          text: 'Opened the PR.\nCEZ:PR=442\nCEZ:ISSUE=433\nCEZ:TITLE=implementing marker refs\nI will keep CEZ:PR=442 updated.',
        },
      }),
    ]
    const { turns } = reduceThread(events)
    expect((turns[0]!.items[0] as UiMessageItem).text).toBe('Opened the PR.\nI will keep CEZ:PR=442 updated.')
  })

  it('a malformed line costs itself, not the fold', () => {
    const events: RunEvent[] = [
      line(1, 'item.delta', { itemId: 'ghost', field: 'text', delta: 'x' }), // delta before any item
      line(2, 'item.started', { item: null }), // broken payload
      line(3, 'tool-result', { toolCallId: 'nobody', result: 'orphan' }),
      line(4, 'text', { text: 'still here' }),
    ]
    const { turns } = reduceThread(events)
    expect(kinds(turns[0]!.items)).toEqual(['message'])
  })

  it('a failed step surfaces as a danger line; a passing one stays out of the thread', () => {
    const { turns } = reduceThread([
      line(1, 'step-end', { stepId: 'task', status: 'done' }),
      line(2, 'step-end', { stepId: 'check', status: 'failed', error: 'tests failed' }),
    ])
    expect(turns[0]!.items).toEqual([
      { kind: 'note', id: 'v1:2', text: 'step check failed — tests failed', tone: 'danger' },
    ])
  })

  it('renders v1 image lines (served URL) and skips everything without one', () => {
    const { turns } = reduceThread([
      line(1, 'image', { name: 'shot.png', url: '/api/v1/runs/r1/images/shot.png' }),
      line(2, 'image', { mediaType: 'image/png', data: 'aGk=' }), // v2 shape: raw base64, no URL
    ])
    expect(turns[0]!.items).toEqual([
      { kind: 'image', id: 'v1:1', url: '/api/v1/runs/r1/images/shot.png', name: 'shot.png' },
    ])
  })
})

describe('latestPlanEntries — the dock takes the newest snapshot across turns', () => {
  const plan = (content: string, status: 'pending' | 'in_progress' | 'completed') => ({ content, status })

  it('latest wins across turns (full-replacement semantics)', () => {
    const state = reduceThread([
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'plan.updated', { entries: [plan('a', 'in_progress'), plan('b', 'pending')] }),
      line(3, 'user-message', { text: 'go on', imageCount: 0 }),
      line(4, 'turn.started', { turnId: 'turn_2' }),
      line(5, 'plan.updated', { entries: [plan('a', 'completed'), plan('b', 'in_progress')] }),
    ])
    expect(state.turns).toHaveLength(2)
    expect(latestPlanEntries(state)).toEqual([plan('a', 'completed'), plan('b', 'in_progress')])
  })

  it('within one turn the later snapshot replaces the earlier one', () => {
    const state = reduceThread([
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'plan.updated', { entries: [plan('a', 'pending')] }),
      line(3, 'plan.updated', { entries: [plan('a', 'in_progress'), plan('b', 'pending')] }),
    ])
    expect(latestPlanEntries(state)).toEqual([plan('a', 'in_progress'), plan('b', 'pending')])
  })

  it('an emptied latest snapshot still wins (it replaced the plan with nothing)', () => {
    const state = reduceThread([
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'plan.updated', { entries: [plan('a', 'pending')] }),
      line(3, 'user-message', { text: 'scrap it', imageCount: 0 }),
      line(4, 'plan.updated', { entries: [] }),
    ])
    expect(latestPlanEntries(state)).toEqual([])
  })

  it('no plan.updated anywhere → undefined (the dock stays hidden)', () => {
    expect(latestPlanEntries(reduceThread([line(1, 'text', { text: 'hi' })]))).toBeUndefined()
  })

  it('v1-only fallback: a TodoWrite tool-call input yields the plan for old transcripts', () => {
    const todos = [
      { content: 'Patch middleware redirect', status: 'completed', activeForm: 'Patching middleware redirect' },
      { content: 'Run tests', status: 'in_progress', activeForm: 'Running tests' },
    ]
    const state = reduceThread([
      line(1, 'tool-call', { id: 'toolu_01EF', tool: 'TodoWrite', input: { todos }, stepId: 'task' }),
    ])
    expect(latestPlanEntries(state)).toEqual(todos)
    // The plan-kind tool item itself is still synthesized — hiding it is the grouping's job.
    expect((state.turns[0]!.items[0] as UiToolItem).toolKind).toBe('plan')
  })

  it('v1 fallback is all-or-nothing: a malformed todos array yields no plan', () => {
    const state = reduceThread([
      line(1, 'tool-call', { id: 't1', tool: 'TodoWrite', input: { todos: [{ status: 'pending' }] } }), // no content
      line(2, 'tool-call', { id: 't2', tool: 'TodoWrite', input: { notTodos: true } }),
    ])
    expect(latestPlanEntries(state)).toBeUndefined()
  })
})

describe('reduceThread — check-output (check steps, v1-only by nature)', () => {
  it('a passing check becomes a completed execute card with the exit code and output', () => {
    // Verbatim shape from src/workflows/run.ts runCheckStep().
    const { turns } = reduceThread([
      line(1, 'note', { message: '$ npm test', stepId: 'verify' }),
      line(2, 'check-output', { stepId: 'verify', command: 'npm test', text: '72 passing (1.2s)', exitCode: 0 }),
    ])
    expect(kinds(turns[0]!.items)).toEqual(['note', 'tool'])
    expect(turns[0]!.items[1]).toEqual({
      kind: 'tool',
      id: 'v1:2',
      name: 'check',
      toolKind: 'execute',
      title: 'Ran npm test',
      status: 'completed',
      output: '72 passing (1.2s)',
      exitCode: 0,
    })
  })

  it('a failing check is a failed card; a spawn failure (exitCode -1) too', () => {
    const { turns } = reduceThread([
      line(1, 'check-output', { stepId: 'verify', command: 'npm test', text: '1 failing', exitCode: 2 }),
      line(2, 'check-output', { stepId: 'verify', command: 'nope', text: 'failed to spawn: ENOENT', exitCode: -1 }),
    ])
    const [failed, spawn] = turns[0]!.items as [UiToolItem, UiToolItem]
    expect(failed).toMatchObject({ status: 'failed', exitCode: 2, output: '1 failing' })
    expect(spawn).toMatchObject({ status: 'failed', exitCode: -1 })
  })

  it('survives inside a v2-covered turn (it is meta, not an agent item twin)', () => {
    const { turns } = reduceThread([
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'item.completed', { item: { kind: 'message', id: 'm1', role: 'assistant', text: 'done' } }),
      line(3, 'check-output', { stepId: 'verify', command: 'npm test', text: 'ok', exitCode: 0 }),
    ])
    expect(kinds(turns[0]!.items)).toEqual(['message', 'tool'])
  })
})

describe('reduceThread — provider authorization recovery', () => {
  it('persists a valid provider authorization incident in its failure turn', () => {
    expect(reduceThread([
      line(1, 'provider-auth-required', {
        provider: 'claude',
        authFailureId: 'incident-1',
        stepId: 'work',
      }),
    ]).turns[0]?.items).toEqual([{
      kind: 'provider-auth-required',
      at: expect.any(String),
      id: 'v1:1',
      provider: 'claude',
      authFailureId: 'incident-1',
    }])
  })

  it('keeps the named agent account a rejection came from (telemetry 9e4a95db)', () => {
    expect(reduceThread([
      line(1, 'provider-auth-required', { provider: 'claude', authFailureId: 'incident-1', profileId: 'work' }),
    ]).turns[0]?.items).toEqual([{
      kind: 'provider-auth-required',
      at: expect.any(String),
      id: 'v1:1',
      provider: 'claude',
      authFailureId: 'incident-1',
      profileId: 'work',
    }])
  })

  it('keeps one live card per account: older rejections collapse, a reconnect quiets them all', () => {
    const items = reduceThread([
      line(1, 'provider-auth-required', { provider: 'claude', authFailureId: 'a', profileId: 'work' }),
      line(2, 'provider-auth-required', { provider: 'codex', authFailureId: 'b' }),
      line(3, 'provider-auth-required', { provider: 'claude', authFailureId: 'c', profileId: 'work' }),
    ]).turns.flatMap((turn) => turn.items)
    expect(items.map((item) => item.kind === 'provider-auth-required' ? item.state : 'x')).toEqual(['older', undefined, undefined])

    const after = reduceThread([
      line(1, 'provider-auth-required', { provider: 'claude', authFailureId: 'a', profileId: 'work' }),
      line(2, 'provider-auth-required', { provider: 'codex', authFailureId: 'b' }),
      { ...line(3, 'account-reconnected', { provider: 'claude', profileId: 'work' }), ts: '2026-07-14T12:05:00.000Z' } as RunEvent,
    ]).turns.flatMap((turn) => turn.items)
    expect(after[0]).toMatchObject({ state: 'reconnected', reconnectedAt: '2026-07-14T12:05:00.000Z' })
    // Another account's card stays live.
    expect(after[1]).not.toHaveProperty('state')
  })

  it.each(RUNNER_IDS)('persists an incident for the %s runner', (provider) => {
    expect(reduceThread([
      line(1, 'provider-auth-required', { provider, authFailureId: 'incident-1' }),
    ]).turns[0]?.items).toEqual([{
      kind: 'provider-auth-required',
      at: expect.any(String),
      id: 'v1:1',
      provider,
      authFailureId: 'incident-1',
    }])
  })

  it.each([
    ['an unknown provider', { provider: 'future', authFailureId: 'incident-1' }],
    ['a blank incident id', { provider: 'claude', authFailureId: '' }],
    ['an overlong incident id', { provider: 'claude', authFailureId: 'x'.repeat(129) }],
    ['a malformed payload', { provider: ['claude'], authFailureId: 'incident-1' }],
  ])('ignores %s without losing surrounding transcript entries', (_name, payload) => {
    const { turns } = reduceThread([
      line(1, 'note', { message: 'before' }),
      line(2, 'provider-auth-required', payload),
      line(3, 'note', { message: 'after' }),
    ])
    expect(turns[0]?.items).toEqual([
      { kind: 'note', id: 'v1:1', text: 'before', tone: 'dim' },
      { kind: 'note', id: 'v1:3', text: 'after', tone: 'dim' },
    ])
  })

  it('replays the persisted incident deterministically', () => {
    const events = [
      line(1, 'turn.started', { turnId: 'turn-1' }),
      line(2, 'provider-auth-required', { provider: 'codex', authFailureId: 'incident-2' }),
      line(3, 'turn.completed', { turnId: 'turn-1', stopReason: 'error' }),
    ]
    expect(reduceThread(events)).toEqual(reduceThread(events))
  })
})

describe('reduceThread — outdated agent CLI', () => {
  const OUTDATED = 'OpenCode 1.18.0 or newer is required to use the free tier'

  it('offers the update once per turn, after the error, for the session\'s backend', () => {
    const { turns } = reduceThread([
      line(1, 'session.started', { sessionId: 's', backend: 'opencode' }),
      line(2, 'session.error', { message: OUTDATED, fatal: false }),
      line(3, 'error', { message: `opencode: ${OUTDATED}` }),
    ])
    expect(turns[0]?.items).toEqual([
      { kind: 'note', id: 'v2:2', text: OUTDATED, tone: 'danger' },
      { kind: 'agent-update-required', id: 'v2:2:update', provider: 'opencode' },
      { kind: 'note', id: 'v1:3', text: `opencode: ${OUTDATED}`, tone: 'danger' },
    ])
  })

  it.each([false, true])('retains one update card while deduplicating fatal error twins (reversed=%s)', (reversed) => {
    const twins = [
      line(2, 'error', { message: OUTDATED }),
      line(3, 'session.error', { message: OUTDATED, fatal: true }),
    ]
    const { turns } = reduceThread([
      line(1, 'session.started', { sessionId: 's', backend: 'opencode' }),
      ...(reversed ? twins.reverse() : twins),
    ])
    expect(turns[0]?.items.filter((item) => item.kind === 'note')).toHaveLength(1)
    expect(turns[0]?.items.filter((item) => item.kind === 'agent-update-required'))
      .toEqual([expect.objectContaining({ provider: 'opencode' })])
  })

  it('offers nothing for other errors, or without a known backend', () => {
    const items = (events: RunEvent[]) => reduceThread(events).turns.flatMap((turn) => turn.items)
    expect(items([
      line(1, 'session.started', { sessionId: 's', backend: 'opencode' }),
      line(2, 'session.error', { message: 'Invalid API key', fatal: false }),
    ]).some((item) => item.kind === 'agent-update-required')).toBe(false)
    expect(items([line(1, 'session.error', { message: OUTDATED, fatal: false })])
      .some((item) => item.kind === 'agent-update-required')).toBe(false)
  })

  it('names the run\'s runner when the error comes before any session started (OpenCode bootstrap)', () => {
    const { turns } = reduceThread([line(1, 'error', { message: `opencode: ${OUTDATED}` })], { runner: 'opencode' })
    expect(turns[0]?.items).toContainEqual({ kind: 'agent-update-required', id: 'v1:1:update', provider: 'opencode' })
  })
})

describe('threadFooter', () => {
  const cases = [
    ['waiting', undefined, { state: 'waiting' }],
    ['done', undefined, { state: 'closed', tone: 'dim', label: 'Session closed' }],
    ['cancelled', undefined, { state: 'closed', tone: 'dim', label: 'Session closed' }],
    ['review', undefined, { state: 'closed', tone: 'dim', label: 'Session closed — waiting for your review' }],
    ['failed', 'checks failed', { state: 'closed', tone: 'danger', label: 'Session failed — checks failed' }],
    ['failed', undefined, { state: 'closed', tone: 'danger', label: 'Session failed' }],
    ['running', undefined, null],
    ['queued', undefined, null],
  ] as const

  for (const [status, error, expected] of cases) {
    it(`${status}${error ? ` (${error})` : ''} → ${expected ? expected.state : 'nothing'}`, () => {
      expect(threadFooter(status, error)).toEqual(expected)
    })
  }

  it('a failed run awaiting an answer says so instead of announcing a failure', () => {
    expect(threadFooter('failed', 'the session closed before the question was answered', true)).toEqual({
      state: 'closed',
      tone: 'dim',
      label: 'Session closed — waiting for your answer, which reopens it',
    })
    // The flag means nothing on any other status.
    expect(threadFooter('done', undefined, true)).toEqual({ state: 'closed', tone: 'dim', label: 'Session closed' })
  })

  it('a cancelled run says who stopped it and why (spec 2026-10-31-managers)', () => {
    expect(threadFooter('cancelled', undefined, false, false, undefined, { reason: 'review only', by: 'Coding Manager' })).toEqual({
      state: 'closed',
      tone: 'dim',
      label: 'Cancelled by Coding Manager — review only',
    })
    expect(threadFooter('cancelled', undefined, false, false, undefined, {})).toEqual({ state: 'closed', tone: 'dim', label: 'Session closed' })
  })

  it('a legacy idle-closed run reads like done, not failed (spec 2026-11-04-idle-closed-attention-state)', () => {
    const IDLE = 'the session closed after inactivity before the task declared completion — continue to resume it'
    expect(threadFooter('failed', IDLE, false, true)).toEqual(threadFooter('done'))
    expect(threadFooter('failed', IDLE, false, true)).toEqual({ state: 'closed', tone: 'dim', label: 'Session closed' })
    // Without the marker (an old record) it is still the red failure it always was.
    expect(threadFooter('failed', IDLE)).toMatchObject({ tone: 'danger' })
    // An unanswered question wins: the answer, not Continue, is the way forward.
    expect(threadFooter('failed', IDLE, true, true)).toMatchObject({
      label: 'Session closed — waiting for your answer, which reopens it',
    })
  })

  it('a waiting run the timer closed keeps the plain waiting footer — no idle special case', () => {
    const parked = { status: 'waiting', idleClosedAt: '2026-11-04T10:00:00.000Z' } as const
    expect(threadFooter(parked.status, undefined, isAwaitingAnswer(parked), isIdleClosed(parked))).toEqual({ state: 'waiting' })
  })
})

describe('an idle close in the transcript (spec 2026-11-04-idle-closed-attention-state)', () => {
  const texts = (events: RunEvent[]) =>
    reduceThread(events).turns.flatMap((t) => t.items).flatMap((i) => (i.kind === 'note' ? [[i.text, i.tone]] : []))

  it('drops the red step failure for a flagged idle close, keeping the dim lines', () => {
    const notes = texts([
      line(1, 'lifecycle', { message: 'session closed after 1m of inactivity' }),
      line(2, 'step-end', { stepId: 'task', status: 'failed', error: 'closed', idleClosed: true }),
    ])
    expect(notes).toEqual([['session closed after 1m of inactivity', 'dim']])
  })

  it('still shows an unflagged step failure in red (old records, real failures)', () => {
    expect(texts([line(1, 'step-end', { stepId: 'task', status: 'failed', error: 'boom' })])).toEqual([
      ['step task failed — boom', 'danger'],
    ])
  })
})

describe('threadFilePaths — the @ mention source (today: what the tools touched)', () => {
  const tool = (id: string, extra: Record<string, unknown>): RunEvent =>
    line(Number(id.replace(/\D/g, '')), 'item.completed', {
      item: {
        kind: 'tool',
        id,
        name: 'Edit',
        toolKind: 'edit',
        title: 'Edit file',
        status: 'completed',
        ...extra,
      },
    })

  it('collects locations and diff paths, deduped, most recently touched first', () => {
    const state = reduceThread([
      line(1, 'turn.started', { turnId: 't1' }),
      tool('i1', { locations: [{ path: 'src/a.ts' }, { path: 'src/b.ts', line: 3 }] }),
      tool('i2', { diffs: [{ path: 'src/c.ts', oldText: null }] }),
      tool('i3', { locations: [{ path: 'src/a.ts' }] }), // a.ts touched again — moves to front
    ])
    expect(threadFilePaths(state)).toEqual(['src/a.ts', 'src/c.ts', 'src/b.ts'])
  })

  it('non-tool items and tools without locations contribute nothing', () => {
    const state = reduceThread([
      line(1, 'turn.started', { turnId: 't1' }),
      line(2, 'item.completed', { item: { kind: 'message', id: 'm1', role: 'assistant', text: 'hi' } }),
      tool('i3', {}),
    ])
    expect(threadFilePaths(state)).toEqual([])
  })
})

describe('the v1 vocabulary sweep (cezar-code-map §3.2) — every persisted type renders or is a documented suppression', () => {
  const allItems = (events: RunEvent[]): ThreadEntry[] =>
    reduceThread(events).turns.flatMap((turn) => turn.items)

  // -- types that RENDER ------------------------------------------------------------------

  it('text → an assistant message', () => {
    const items = allItems([line(1, 'text', { text: 'hello' })])
    expect(items).toEqual([{ kind: 'message', id: 'v1:1', role: 'assistant', text: 'hello' }])
  })

  it('tool-call + tool-result → one tool card, honest 2-state status', () => {
    const items = allItems([
      line(1, 'tool-call', { id: 't1', tool: 'Bash', input: { command: 'ls' } }),
      line(2, 'tool-result', { toolCallId: 't1', result: 'a.ts' }),
    ])
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ kind: 'tool', status: 'completed', output: 'a.ts' })
  })

  it('note / lifecycle → dim lines', () => {
    const items = allItems([
      line(1, 'note', { message: 'worktree ready' }),
      line(2, 'lifecycle', { message: 'run started' }),
    ])
    expect(items).toEqual([
      { kind: 'note', id: 'v1:1', text: 'worktree ready', tone: 'dim' },
      { kind: 'note', id: 'v1:2', text: 'run started', tone: 'dim' },
    ])
  })

  // #936 — a note that reports something the user LOST (a discarded CEZ:ASK
  // question) opts into `tone: 'danger'` so it is not the dimmest line in the
  // thread. Anything else — including every note written before the field
  // existed — stays dim.
  it('note with tone: danger → a danger line; an unknown tone stays dim', () => {
    expect(
      allItems([
        line(1, 'note', { message: 'structured question ignored', tone: 'danger' }),
        line(2, 'note', { message: 'worktree ready', tone: 'loud' }),
      ]),
    ).toEqual([
      { kind: 'note', id: 'v1:1', text: 'structured question ignored', tone: 'danger' },
      { kind: 'note', id: 'v1:2', text: 'worktree ready', tone: 'dim' },
    ])
  })

  it('keeps the install-skills action on notes and ignores unsupported actions', () => {
    expect(allItems([
      line(1, 'note', { message: 'Shared skill unavailable', tone: 'danger', action: 'install-skills', skillNames: ['om-review'] }),
      line(2, 'note', { message: 'Unknown action', tone: 'danger', action: 'unknown' }),
      line(3, 'lifecycle', { message: 'Run started', action: 'install-skills' }),
    ])).toEqual([
      { kind: 'note', id: 'v1:1', text: 'Shared skill unavailable', tone: 'danger', action: 'install-skills', skillNames: ['om-review'] },
      { kind: 'note', id: 'v1:2', text: 'Unknown action', tone: 'danger' },
      { kind: 'note', id: 'v1:3', text: 'Run started', tone: 'dim' },
    ])
  })

  it('error → a danger line', () => {
    expect(allItems([line(1, 'error', { message: 'claude exited with code 1' })])).toEqual([
      { kind: 'note', id: 'v1:1', text: 'claude exited with code 1', tone: 'danger' },
    ])
  })

  it('user-message → opens a turn with the bubble', () => {
    const { turns } = reduceThread([line(1, 'user-message', { text: 'do it', imageCount: 1 })])
    expect(turns).toHaveLength(1)
    expect(turns[0]!.userMessage).toEqual({
      text: 'do it',
      imageCount: 1,
      images: [],
      ts: '2026-07-14T12:00:00.000Z',
    })
  })

  it('user-message carries attached image URLs for the bubble (#image-display)', () => {
    const { turns } = reduceThread([
      line(1, 'user-message', {
        text: "there's still error",
        imageCount: 1,
        images: ['/api/v1/runs/r1/images/screenshot-1.png'],
      }),
    ])
    expect(turns[0]!.userMessage?.images).toEqual(['/api/v1/runs/r1/images/screenshot-1.png'])
  })

  it('image (the URL-bearing v1 line) → a thread image', () => {
    expect(allItems([line(1, 'image', { url: '/api/v1/runs/r/images/s.png', name: 's.png' })])).toEqual([
      { kind: 'image', id: 'v1:1', url: '/api/v1/runs/r/images/s.png', name: 's.png' },
    ])
  })

  it('check-output → an execute card carrying the exit-code verdict', () => {
    const items = allItems([
      line(1, 'check-output', { stepId: 'verify', command: 'npm test', exitCode: 1, text: '1 failed' }),
    ])
    expect(items[0]).toMatchObject({ kind: 'tool', toolKind: 'execute', status: 'failed', exitCode: 1 })
  })

  it('step-end failed → the one step fact the transcript must not hide', () => {
    expect(allItems([line(1, 'step-end', { stepId: 'task', status: 'failed', error: 'boom' })])).toEqual([
      { kind: 'note', id: 'v1:1', text: 'step task failed — boom', tone: 'danger' },
    ])
  })

  // -- DOCUMENTED suppressions (the surface that owns each is named in the reducer) ---------

  it.each([
    ['step-start', { stepId: 'task', name: 'Do the task', kind: 'agent', iteration: 1 }], // step rail
    ['step-end', { stepId: 'task', status: 'done' }], // step rail (non-failed)
    ['token-usage', { tokensUsed: 4200 }], // header meta (record totals)
    ['cost', { usd: 0.03 }], // header meta
    ['turn-end', {}], // engine control flow
    ['done', {}], // shadowed by its lifecycle line
    ['session', { sessionId: 'abc-123' }], // header resume hint (record sessionId)
  ])('%s → deliberately nothing in the thread body', (type, rest) => {
    const state = reduceThread([line(1, type, rest)])
    expect(state.turns.flatMap((turn) => turn.items)).toEqual([])
  })

  it('unknown future types → nothing, never a guessed rendering (divergence from the legacy raw-JSON note, on purpose)', () => {
    expect(allItems([line(1, 'telemetry.fancy', { whatever: true })])).toEqual([])
  })
})

describe('reduceThread — AskUser cards (#473)', () => {
  const allItems = (events: RunEvent[]): ThreadEntry[] =>
    reduceThread(events).turns.flatMap((turn) => turn.items)

  const ASK = {
    requestId: 'ask_1',
    questions: [
      { header: 'Library', question: 'Which?', options: [{ label: 'date-fns' }, { label: 'Luxon' }] },
    ],
  }

  it('ask.requested → an unresolved ask entry in the current turn', () => {
    const ask = allItems([
      line(1, 'text', { text: 'Here are the options.' }),
      line(2, 'ask.requested', ASK),
    ]).find((i) => i.kind === 'ask')
    expect(ask).toMatchObject({ kind: 'ask', id: 'ask_1', resolved: false })
  })

  // Questions inbox: the card closes on the server's `ask.closed`, never on a reply alone.
  it('a typed reply leaves the ask open; ask.closed answered resolves it with the answer', () => {
    const events = [
      line(1, 'text', { text: 'options' }),
      line(2, 'ask.requested', ASK),
      line(3, 'user-message', { text: 'Library: date-fns', imageCount: 0 }),
    ]
    expect(allItems(events).find((i) => i.kind === 'ask')).toMatchObject({ resolved: false })
    const ask = allItems([...events, line(4, 'ask.closed', { requestId: ASK.requestId, reason: 'answered', answer: 'Library: date-fns' })])
      .find((i) => i.kind === 'ask')
    expect(ask).toMatchObject({ resolved: true, answer: 'Library: date-fns', closed: { reason: 'answered' } })
  })

  it.each(['dismissed', 'replaced', 'retracted', 'expired', 'ended'] as const)('ask.closed %s closes the card with its reason', (reason) => {
    const ask = allItems([
      line(1, 'ask.requested', ASK),
      line(2, 'ask.closed', { requestId: ASK.requestId, reason, detail: 'why', replacedBy: 'ask_9', ts: '2026-11-18T10:00:00.000Z' }),
    ]).find((i) => i.kind === 'ask')
    expect(ask).toMatchObject({ resolved: true, closed: { reason, detail: 'why', replacedBy: 'ask_9' } })
    expect(ask).not.toHaveProperty('answer')
  })

  it('ignores an ask.closed for another card or with an unknown reason', () => {
    const items = allItems([
      line(1, 'ask.requested', ASK),
      line(2, 'ask.closed', { requestId: 'someone-else', reason: 'dismissed' }),
      line(3, 'ask.closed', { requestId: ASK.requestId, reason: 'vanished' }),
    ])
    expect(items.find((i) => i.kind === 'ask')).toMatchObject({ resolved: false })
  })

  // A recording made before `ask.closed` existed keeps the rule it was made under: the reply that
  // followed an ask was its answer. Decided per ask from the record's `asks`, whatever the run status.
  const askOf = (events: RunEvent[], options: Parameters<typeof reduceThread>[1], id = ASK.requestId) =>
    reduceThread(events, options).turns.flatMap((turn) => turn.items).find((i) => i.kind === 'ask' && i.id === id)
  const legacyEvents = [
    line(1, 'text', { text: 'options', stepId: 'task' }),
    line(2, 'ask.requested', { ...ASK, stepId: 'task' }),
    line(3, 'lifecycle', { message: 'session closed by user' }),
    line(4, 'step-start', { stepId: 'continue-1', name: 'Continue', kind: 'agent', iteration: 1 }),
    line(5, 'user-message', { text: 'Library: date-fns', imageCount: 0, stepId: 'continue-1' }),
  ]

  it('a pre-upgrade recording (record tracks no asks) reads the next user-message as the answer, whatever the run status', () => {
    expect(askOf(legacyEvents, { trackedAsks: [] })).toMatchObject({ resolved: true, answer: 'Library: date-fns' })
  })

  it('a tracked ask stays open after a typed reply; an unloaded record reads nothing as legacy', () => {
    expect(askOf(legacyEvents, { trackedAsks: [{ requestId: ASK.requestId }] })).toMatchObject({ resolved: false })
    expect(askOf(legacyEvents, {})).toMatchObject({ resolved: false })
  })

  it('a run spanning the upgrade keeps the legacy rule for asks before it and the new one after', () => {
    const NEW = { ...ASK, requestId: 'ask_2' }
    const NEWER = { ...ASK, requestId: 'ask_3' }
    const events = [
      ...legacyEvents,
      line(6, 'ask.requested', NEW),
      line(7, 'ask.closed', { requestId: NEW.requestId, reason: 'dismissed' }),
      line(8, 'ask.requested', NEWER),
      line(9, 'user-message', { text: 'something else', imageCount: 0 }),
    ]
    // The record keeps only post-upgrade asks; the cap may already have dropped ask_2.
    const options = { trackedAsks: [{ requestId: NEWER.requestId }] }
    expect(askOf(events, options)).toMatchObject({ resolved: true, answer: 'Library: date-fns' })
    expect(askOf(events, options, NEW.requestId)).toMatchObject({ resolved: true, closed: { reason: 'dismissed' } })
    expect(askOf(events, options, NEWER.requestId)).toMatchObject({ resolved: false })
  })

  it('a graph gate asked after a closed CEZ:ASK card still closes on the next reply', () => {
    const CARD = { ...ASK, requestId: 'ask_2' }
    const GATE = { ...ASK, requestId: 'gate_1', source: 'workflow' }
    const events = [
      line(1, 'ask.requested', CARD),
      line(2, 'ask.closed', { requestId: CARD.requestId, reason: 'answered', answer: 'Library: date-fns' }),
      line(3, 'ask.requested', GATE),
      line(4, 'user-message', { text: 'Library: luxon', imageCount: 0 }),
    ]
    // The record tracks CEZ:ASK cards only; the server never closes a gate.
    expect(askOf(events, { trackedAsks: [{ requestId: CARD.requestId }] }, GATE.requestId)).toMatchObject({ resolved: true, answer: 'Library: luxon' })
  })

  it('drops an ask.requested with no valid questions', () => {
    expect(
      allItems([line(1, 'ask.requested', { requestId: 'x', questions: [] })]).some(
        (i) => i.kind === 'ask',
      ),
    ).toBe(false)
  })

  it('drops a corrupt ask.requested preview instead of keeping invalid fields', () => {
    const ask = allItems([
      line(1, 'ask.requested', { ...ASK, preview: { kind: 'review', prUrl: 42 } }),
    ]).find((i) => i.kind === 'ask')
    expect(ask).toMatchObject({ kind: 'ask', id: 'ask_1' })
    expect(ask).not.toHaveProperty('preview')
  })

  it('strips a CEZ:ASK marker from a v2 assistant message when its turn holds the ask card', () => {
    const markerJson = JSON.stringify({ questions: ASK.questions })
    const msg = allItems([
      line(1, 'item.completed', {
        item: { kind: 'message', id: 'm1', role: 'assistant', text: `Pick one.\n\nCEZ:ASK ${markerJson}` },
      }),
      line(2, 'ask.requested', ASK),
    ]).find((i) => i.kind === 'message') as { text: string } | undefined
    expect(msg?.text).toBe('Pick one.')
  })

  it('strips stacked and broken card lines while keeping a prose mention', () => {
    const card = (id: string) => `CEZ:ASK ${JSON.stringify({ id, questions: ASK.questions })}`
    const raw = `As CEZ:ASK {"id":"x"} rules say, two cards follow.\n\n${card('a')}\nCEZ:ASK {broken\n${card('b')}`
    const msg = allItems([
      line(1, 'item.completed', { item: { kind: 'message', id: 'm1', role: 'assistant', text: raw } }),
      line(2, 'ask.requested', ASK),
    ]).find((i) => i.kind === 'message') as { text: string } | undefined
    expect(msg?.text).toBe('As CEZ:ASK {"id":"x"} rules say, two cards follow.')
  })

  it('suppresses a complete provisional marker during the active turn', () => {
    const markerJson = JSON.stringify({ questions: ASK.questions })
    const events = [
      line(1, 'item.completed', {
        item: { kind: 'message', id: 'm1', role: 'assistant', text: `Pick one.\n\nCEZ:ASK ${markerJson}` },
      }),
    ]
    const msg = reduceThread(events, { activeTurn: true }).turns[0]!.items.find(
      (item) => item.kind === 'message',
    ) as { text: string } | undefined
    expect(msg?.text).toBe('Pick one.')
  })

  it('hides a legacy v1 ask with no structured event and keeps adjacent prose and code', () => {
    // A fence with real code stays literal; one that only wraps a directive would go (item-c466d0).
    const raw = 'Before.\n\n```text\n# declare it\nCEZ:PR=2616\n```\n\nCEZ:ASK {"questions":[]}\nAfter.'
    const msg = allItems([line(1, 'text', { text: raw })]).find((i) => i.kind === 'message')
    expect(msg).toMatchObject({ text: 'Before.\n\n```text\n# declare it\nCEZ:PR=2616\n```\n\nAfter.' })
  })

  it('keeps the raw marker hidden when the active turn settles without a card', () => {
    const raw = 'Pick one.\n\nCEZ:ASK {"questions":[]}'
    const events = [
      line(1, 'item.completed', {
        item: { kind: 'message', id: 'm1', role: 'assistant', text: raw },
      }),
    ]
    const active = reduceThread(events, { activeTurn: true }).turns[0]!.items.find(
      (item) => item.kind === 'message',
    ) as { text: string } | undefined
    const settled = reduceThread(events).turns[0]!.items.find(
      (item) => item.kind === 'message',
    ) as { text: string } | undefined
    expect(active?.text).toBe('Pick one.')
    expect(settled?.text).toBe('Pick one.')
  })

  it('keeps a prior turn’s ask card when the current turn streams a partial directive', () => {
    const { turns } = reduceThread([
      line(1, 'text', { text: 'options' }),
      line(2, 'ask.requested', ASK),
      line(3, 'user-message', { text: 'Library: date-fns', imageCount: 0 }),
      line(4, 'item.updated', {
        item: { kind: 'message', id: 'm2', role: 'assistant', text: 'Second turn.\n\nCEZ:AS' },
      }),
    ], { activeTurn: true })
    expect(turns[0]!.items).toContainEqual(expect.objectContaining({ kind: 'ask', id: ASK.requestId }))
    expect(turns.at(-1)!.items.find((i) => i.kind === 'message')).toMatchObject({ text: 'Second turn.' })
  })
})

// Regression (user reports 2026-07-27 and 2026-07-28, same complaint twice): a
// harness phase session ends its turn with a CEZ:ASK no card will ever render
// (phase sessions are non-interactive), and the thread showed ~1.5 KB of raw
// protocol JSON where four questions should be. In a harness run, ask-shaped payloads without a
// card render as the questions themselves; only a payload too broken to read as questions stays
// raw. An ordinary run keeps main's raw fallback (#757).
describe('cardless CEZ:ASK rendering', () => {
  const allItems = (events: RunEvent[], askAsProse = true): ThreadEntry[] =>
    reduceThread(events, { askAsProse }).turns.flatMap((turn) => turn.items)
  const payload = JSON.stringify({
    questions: [
      {
        header: 'Navigation',
        question: 'Should email and proposal inboxes share unified tabbed navigation or remain separate?',
        multiSelect: false,
        options: [
          { label: 'Unified tabs', description: 'Group both under one navigation model' },
          { label: 'Keep separate', description: 'Maintain separate browsable sections' },
        ],
      },
      {
        header: 'Progress Indicator',
        question: 'Add visual proposal lifecycle indicator?',
        multiSelect: false,
        options: [{ label: 'Yes, auto-advance' }, { label: 'No indicator' }],
      },
    ],
  })

  it('renders the questions as readable markdown instead of raw JSON', () => {
    const msg = allItems([
      line(1, 'item.completed', {
        item: {
          kind: 'message',
          id: 'm1',
          role: 'assistant',
          text: `Before I write the spec:\n\nCEZ:ASK ${payload}`,
        },
      }),
    ]).find((i) => i.kind === 'message') as { text: string } | undefined
    expect(msg?.text).not.toContain('CEZ:ASK')
    expect(msg?.text).not.toContain('{"questions"')
    expect(msg?.text).toContain('Before I write the spec:')
    expect(msg?.text).toContain(
      '**Navigation** — Should email and proposal inboxes share unified tabbed navigation or remain separate?',
    )
    expect(msg?.text).toContain('- Unified tabs — Group both under one navigation model')
    expect(msg?.text).toContain('**Progress Indicator** — Add visual proposal lifecycle indicator?')
    expect(msg?.text).toContain('- Yes, auto-advance')
  })

  it('hides an invalid control line when no question can be rendered', () => {
    const raw = 'Done.\n\nCEZ:ASK {"questions":[{"options":[{"label":"a"}]}]}'
    const msg = allItems([
      line(1, 'item.completed', {
        item: { kind: 'message', id: 'm1', role: 'assistant', text: raw },
      }),
    ]).find((i) => i.kind === 'message') as { text: string } | undefined
    expect(msg?.text).toBe('Done.')
  })

  it('keeps ordinary runs on the shared control-line parser', () => {
    const text = `Before I write the spec:\n\nCEZ:ASK ${payload}`
    const msg = allItems(
      [line(1, 'item.completed', { item: { kind: 'message', id: 'm1', role: 'assistant', text } })],
      false,
    ).find((i) => i.kind === 'message') as { text: string } | undefined
    expect(msg?.text).toBe('Before I write the spec:')
  })

  it('keeps replacement patterns in the question literal', () => {
    const literal = JSON.stringify({
      questions: [{ header: 'Price', question: "Charge $& or $' per seat?", options: [{ label: 'a' }] }],
    })
    const msg = allItems([
      line(1, 'item.completed', {
        item: { kind: 'message', id: 'm1', role: 'assistant', text: `Q:\n\nCEZ:ASK ${literal}` },
      }),
    ]).find((i) => i.kind === 'message') as { text: string } | undefined
    expect(msg?.text).toBe("Q:\n\n**Price** — Charge $& or $' per seat?\n- a")
  })
})

/**
 * Phase dividers (2026-07-29) belong to harness runs, whose phases share turns. An ordinary
 * run's transcript carries none (a quick-task run grew "TASK" and "VERIFY" rows).
 */
describe('step-start markers', () => {
  const stepNames = new Map([
    ['spec', 'Specify'],
    ['spec-review', 'Spec review'],
    ['implement', 'Implement'],
  ])
  const markersOf = (state: ReturnType<typeof reduceThread>) =>
    state.turns.flatMap((turn) =>
      turn.items.filter(
        (item): item is Extract<typeof item, { kind: 'note' }> =>
          item.kind === 'note' && (item as { marker?: string }).marker === 'step-start',
      ),
    )

  it('pushes one named marker per step transition, none for same-step events', () => {
    const thread = reduceThread(
      [
        { seq: 1, type: 'item.started', stepId: 'spec', item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'a' } },
        { seq: 2, type: 'item.completed', stepId: 'spec', item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'ab' } },
        { seq: 3, type: 'item.started', stepId: 'implement', item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'c' } },
      ] as never[],
      { stepNames },
    )
    expect(markersOf(thread).map((marker) => [marker.id, marker.text])).toEqual([
      ['step-start:3', 'Implement'],
    ])
    // The marker precedes the step's first item in the turn.
    expect(thread.turns[0]!.items[1]).toMatchObject({ kind: 'note', id: 'step-start:3' })
  })

  it('names a council round after its phase, and an unlisted step by its id', () => {
    const thread = reduceThread(
      [
        line(0, 'step-start', { stepId: 'spec' }),
        line(1, 'note', { message: 'round one', stepId: 'spec-review-1' }),
        line(2, 'note', { message: 'packet', stepId: 'packet-PK-01' }),
      ],
      { stepNames },
    )
    expect(markersOf(thread).map((marker) => marker.text)).toEqual(['Spec review · round 1', 'packet-PK-01'])
  })

  it('keeps divider ids unique when a retry loop re-enters an earlier step', () => {
    const { turns } = reduceThread(
      [
        line(1, 'note', { message: 'setting up', stepId: 'spec' }),
        line(2, 'note', { message: 'testing', stepId: 'implement' }),
        line(3, 'note', { message: 'setting up again', stepId: 'spec' }),
      ],
      { stepNames },
    )
    const ids = turns.flatMap((turn) => turn.items.map((item) => item.id))
    expect(ids.filter((id) => id.startsWith('step-start:'))).toEqual([
      'step-start:2',
      'step-start:3',
    ])
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('pushes no markers for an ordinary run, however many steps its stream crosses', () => {
    const thread = reduceThread([
      line(1, 'step-start', { stepId: 'task', name: 'Do the task', kind: 'agent', iteration: 1 }),
      line(2, 'item.completed', { stepId: 'task', item: { kind: 'message', id: 'm1', role: 'assistant', text: 'done' } }),
      line(3, 'check-output', { stepId: 'verify', command: 'npm test', text: 'ok', exitCode: 0 }),
      line(4, 'note', { message: 'continuing', stepId: 'continue-1' }),
    ])
    expect(markersOf(thread)).toEqual([])
  })
})

/**
 * Per-turn timestamps (#941). The reducer only THREADS the stamps that were already on the
 * wire — no new persisted field, no new API — so what these pin is that it threads exactly the
 * three (`userMessage.ts`, `startedAt`, `completed.ts`), and that a transcript with no usable
 * stamps still folds into the same turns it always did.
 */
describe('reduceThread — turn timestamps (#941)', () => {
  /** A line with an explicit (or deliberately broken) `ts`, bypassing `line`'s default stamp. */
  const at = (seq: number, type: string, ts: unknown, rest: Record<string, unknown> = {}): RunEvent =>
    ({ seq, ts, type, ...rest }) as RunEvent

  it('keeps ONE coherent start when the v1 line and the v2 event open the same turn', () => {
    // The observed wire order: `user-message` is persisted first, `turn.started` a beat later.
    // The user's own send time is the honest start, and the turn must not carry two.
    const { turns } = reduceThread([
      at(1, 'user-message', '2026-07-14T12:00:00.000Z', { text: 'Now summarize it.' }),
      at(2, 'turn.started', '2026-07-14T12:00:00.400Z', { turnId: 'turn_2' }),
      at(3, 'turn.completed', '2026-07-14T12:04:12.000Z', { turnId: 'turn_2', stopReason: 'end_turn' }),
    ])
    expect(turns).toHaveLength(1)
    expect(turns[0]!.turnId).toBe('turn_2')
    expect(turns[0]!.userMessage?.ts).toBe('2026-07-14T12:00:00.000Z')
    expect(turns[0]!.startedAt).toBe('2026-07-14T12:00:00.000Z')
    expect(turns[0]!.completed?.ts).toBe('2026-07-14T12:04:12.000Z')
  })

  it('starts an agent-opened turn from turn.started, with no user message', () => {
    const { turns } = reduceThread([
      at(1, 'turn.started', '2026-07-14T12:00:00.000Z', { turnId: 'turn_1' }),
      at(2, 'turn.completed', '2026-07-14T12:00:12.000Z', { turnId: 'turn_1', stopReason: 'end_turn' }),
    ])
    expect(turns[0]!.userMessage).toBeUndefined()
    expect(turns[0]!.startedAt).toBe('2026-07-14T12:00:00.000Z')
    expect(turns[0]!.completed?.ts).toBe('2026-07-14T12:00:12.000Z')
  })

  it('stamps the completion on the turn it names, not on the newest one', () => {
    const { turns } = reduceThread([
      at(1, 'turn.started', '2026-07-14T12:00:00.000Z', { turnId: 'turn_1' }),
      at(2, 'user-message', '2026-07-14T12:01:00.000Z', { text: 'more' }),
      at(3, 'turn.started', '2026-07-14T12:01:00.100Z', { turnId: 'turn_2' }),
      at(4, 'turn.completed', '2026-07-14T12:02:00.000Z', { turnId: 'turn_1', stopReason: 'end_turn' }),
    ])
    expect(turns).toHaveLength(2)
    expect(turns[0]!.completed?.ts).toBe('2026-07-14T12:02:00.000Z')
    expect(turns[1]!.completed).toBeUndefined()
  })

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['unparseable', 'yesterday-ish'],
    ['not a string', 1_752_494_400_000],
  ])('folds a %s ts into no timestamp at all, never a throw', (_label, ts) => {
    const { turns } = reduceThread([
      at(1, 'user-message', ts, { text: 'do it' }),
      at(2, 'turn.started', ts, { turnId: 'turn_1' }),
      at(3, 'item.completed', ts, { item: { kind: 'message', id: 'm1', role: 'assistant', text: 'ok' } }),
      at(4, 'turn.completed', ts, { turnId: 'turn_1', stopReason: 'end_turn' }),
    ])
    // The turn itself is untouched — only its clock is missing.
    expect(turns).toHaveLength(1)
    expect(turns[0]!.userMessage?.text).toBe('do it')
    expect(kinds(turns[0]!.items)).toEqual(['message'])
    expect(turns[0]!.completed?.stopReason).toBe('end_turn')
    expect(turns[0]!.userMessage?.ts).toBeUndefined()
    expect(turns[0]!.startedAt).toBeUndefined()
    expect(turns[0]!.completed?.ts).toBeUndefined()
  })

  it('recovers the start from turn.started when the user-message line has none', () => {
    const { turns } = reduceThread([
      at(1, 'user-message', 'garbage', { text: 'go' }),
      at(2, 'turn.started', '2026-07-14T12:00:00.400Z', { turnId: 'turn_1' }),
    ])
    expect(turns[0]!.userMessage?.ts).toBeUndefined()
    expect(turns[0]!.startedAt).toBe('2026-07-14T12:00:00.400Z')
  })
})

describe('reduceThread — lastEventAt (the Working… indicator\'s last activity)', () => {
  it('is the newest stamped event of any kind, and skips unstamped ones', () => {
    const state = reduceThread([
      { ...line(1, 'turn.started', { turnId: 't1' }), ts: '2026-07-14T12:00:00.000Z' },
      { ...line(2, 'item.delta', { itemId: 'i1', delta: { text: 'hi' } }), ts: '2026-07-14T12:00:09.000Z' },
      { ...line(3, 'item.delta', { itemId: 'i1', delta: { text: '!' } }), ts: 'garbage' },
    ] as RunEvent[])
    expect(state.lastEventAt).toBe('2026-07-14T12:00:09.000Z')
  })

  it('is absent for an empty stream', () => {
    expect(reduceThread([]).lastEventAt).toBeUndefined()
  })
})
