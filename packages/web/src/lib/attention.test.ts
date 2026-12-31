import { describe, expect, it } from 'vitest'

import type { RunRecord, RunStatus, StepStatus } from '@open-mercato/cezar-api-client'
import type { StatusDotTone } from '@/components/status-dot'
import {
  ATTENTION_RANK,
  budgetStop,
  closingStepId,
  deriveAttention,
  isAwaitingAnswer,
  isIdleClosed,
  isNeedsYouStatus,
  signInAccountKey,
  runClosure,
  wantsAttention,
  type Attention,
  type AttentionTone,
} from '@/lib/attention'

function run(over: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'r1',
    title: 'Normalize the agent-event protocol',
    workflow: 'default',
    task: 'normalize the protocol',
    status: 'running',
    createdAt: '2026-07-14T10:00:00.000Z',
    tokensUsed: 0,
    archived: false,
    steps: [],
    ...over,
  }
}

/** The whole `RunStatus` union, spelled out. If the server ever adds a status, this array stops
 *  type-checking — which is the point: a new status must get an explicit attention answer rather
 *  than silently falling into the chain's last `return`. */
const ALL_STATUSES: readonly RunStatus[] = [
  'queued',
  'running',
  'waiting',
  'review',
  'done',
  'failed',
  'cancelled',
]

describe('a task whose own PR merged or closed after its wait began', () => {
  const prEnded = { number: 17, state: 'merged' as const, at: '2026-12-02T09:00:00.000Z' }

  it('is done, not "needs you", whatever the stale wait said', () => {
    for (const stale of [
      run({ status: 'waiting', waitingSince: '2026-10-14T10:00:00.000Z', prEnded }),
      run({ status: 'failed', awaitingAnswerSince: '2026-10-14T10:00:00.000Z', prEnded }),
      run({ status: 'review', finishedAt: '2026-10-14T10:00:00.000Z', prEnded }),
    ]) {
      expect(deriveAttention(stale)).toEqual({ bucket: 'none', tone: 'success', pulse: false, label: 'PR merged' })
      expect(isNeedsYouStatus(stale)).toBe(false)
      expect(isAwaitingAnswer(stale)).toBe(false)
      expect(wantsAttention(stale)).toBe(false)
    }
  })

  it('a wait that began after the end still needs you', () => {
    const fresh = run({ status: 'waiting', waitingSince: '2026-12-02T10:00:00.000Z', prEnded })
    expect(deriveAttention(fresh)).toMatchObject({ bucket: 'waiting', label: 'needs you' })
  })
})

describe('deriveAttention', () => {
  const cases: ReadonlyArray<[RunStatus, Attention]> = [
    ['waiting', { bucket: 'waiting', tone: 'info', pulse: true, label: 'needs you' }],
    ['review', { bucket: 'waiting', tone: 'info', pulse: true, label: 'needs review' }],
    ['running', { bucket: 'running', tone: 'violet', pulse: true, label: 'running' }],
    ['queued', { bucket: 'none', tone: 'neutral', pulse: false, label: 'queued' }],
    ['done', { bucket: 'none', tone: 'success', pulse: false, label: 'done' }],
    ['failed', { bucket: 'error', tone: 'danger', pulse: false, label: 'failed' }],
    ['cancelled', { bucket: 'none', tone: 'neutral', pulse: false, label: 'cancelled' }],
  ]

  it.each(cases)('maps %s', (status, expected) => {
    expect(deriveAttention(run({ status }))).toEqual(expected)
  })

  it('answers for every status the API can send', () => {
    expect(cases.map(([status]) => status).sort()).toEqual([...ALL_STATUSES].sort())
  })

  it('explains a waiting dispatch run stopped by its spend ceiling', () => {
    const stopped = run({
      status: 'waiting',
      costUsd: 20.83,
      dispatch: { rootRunId: 'root', budgetUsd: 10, overBudget: true },
    })
    expect(deriveAttention(stopped).label).toBe('budget reached')
    expect(budgetStop(stopped)).toEqual({ spent: 20.83, ceiling: 10 })
    expect(wantsAttention(stopped)).toBe(true)
  })

  it('a park its manager took is off: no needs you, no notification, out of Needs you lists', () => {
    const since = '2026-12-02T10:00:00.000Z'
    const taken = run({ status: 'waiting', waitingSince: since, parkReportedAt: since })
    expect(deriveAttention(taken)).toEqual({ bucket: 'none', tone: 'neutral', pulse: false, label: 'idle' })
    expect(wantsAttention(taken)).toBe(false)
    expect(isNeedsYouStatus(taken)).toBe(false)
    // A newer park than the one the manager took, and a park nobody took, are the user's.
    const reparked = run({ status: 'waiting', waitingSince: '2026-12-02T11:00:00.000Z', parkReportedAt: since })
    expect(deriveAttention(reparked)).toMatchObject({ bucket: 'waiting', label: 'needs you' })
    expect(isNeedsYouStatus(run({ status: 'waiting', waitingSince: since }))).toBe(true)
    // A sign-in park always needs the user.
    const signIn = run({ status: 'waiting', waitingSince: since, parkReportedAt: since, parked: { kind: 'auth', provider: 'claude', profileId: 'main', at: since } })
    expect(deriveAttention(signIn).bucket).toBe('waiting')
    expect(isNeedsYouStatus(signIn)).toBe(true)
  })

  it('pulses exactly the transitioning states', () => {
    // The spec's "pulsing while transitioning": something is happening, or something is waiting
    // on you. A finished or parked run is still — a list where everything pulses says nothing.
    const pulsing = ALL_STATUSES.filter((status) => deriveAttention(run({ status })).pulse)
    expect(pulsing).toEqual(['running', 'waiting', 'review'])
  })

  describe('permutations', () => {
    // `error` is a message, not a state: the server sets it *with* `status: 'failed'` (and with
    // 'cancelled' when a run was interrupted). The dot follows the status, so an error string
    // must not turn a done run red — and must not fail to turn a failed one red either.
    it.each(ALL_STATUSES)('ignores a stray error message on a %s run', (status) => {
      expect(deriveAttention(run({ status, error: 'interrupted — cezar process exited' }))).toEqual(
        deriveAttention(run({ status }))
      )
    })

    it.each(ALL_STATUSES)('is unchanged by archiving a %s run', (status) => {
      // Archiving files a run away; it does not change what happened to it. The list drops
      // archived runs into their own view (lib/task-groups.ts) — that is a list concern, not an
      // attention one, and a notification for an archived run is the list's to suppress.
      expect(deriveAttention(run({ status, archived: true, archivedAt: '2026-07-14T11:00:00.000Z' }))).toEqual(
        deriveAttention(run({ status }))
      )
    })

    it.each(ALL_STATUSES)('is unchanged by an open PR on a %s run', (status) => {
      expect(deriveAttention(run({ status, pullRequestUrl: 'https://github.com/o/r/pull/1' }))).toEqual(
        deriveAttention(run({ status }))
      )
    })

    it('does not read the steps', () => {
      // Attention is a property of the run's own status. A failed *step* inside a run that
      // recovered and finished must not leave a red dot on a green run.
      const withFailedStep = run({
        status: 'done',
        steps: [
          { id: 's1', name: 'implement', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 10 },
          { id: 's2', name: 'retry', kind: 'agent', status: 'done', iterations: 1, tokensUsed: 10 },
        ],
      })
      expect(deriveAttention(withFailedStep).tone).toBe('success')
    })
  })

  it('is pure — the same record twice is the same answer, and the record is untouched', () => {
    const record = run({ status: 'waiting' })
    const frozen = JSON.stringify(record)
    expect(deriveAttention(record)).toEqual(deriveAttention(record))
    expect(JSON.stringify(record)).toBe(frozen)
  })

  it('never claims a permission prompt — cezar emits none yet', () => {
    // The bucket exists (the spec ranks it first) but R2's `permission.*` events are what will
    // feed it. Until then no record can produce it: this test is the guard that nothing invented
    // a source in the meantime.
    for (const status of ALL_STATUSES) {
      expect(deriveAttention(run({ status })).bucket).not.toBe('permission')
    }
  })

  it('never claims unseen — there is no seen marker to compare against', () => {
    for (const status of ALL_STATUSES) {
      expect(deriveAttention(run({ status })).bucket).not.toBe('unseen')
    }
  })
})

describe('ATTENTION_RANK', () => {
  it('is the spec ladder: permission > error > waiting > running > unseen', () => {
    const order = Object.entries(ATTENTION_RANK)
      .sort(([, a], [, b]) => a - b)
      .map(([bucket]) => bucket)
    expect(order).toEqual(['permission', 'error', 'waiting', 'running', 'unseen', 'none'])
  })

  it('ranks error above waiting — an error can never be masked by a gate', () => {
    expect(ATTENTION_RANK.error).toBeLessThan(ATTENTION_RANK.waiting)
    expect(ATTENTION_RANK.permission).toBeLessThan(ATTENTION_RANK.error)
  })
})

describe('a run waiting out a usage limit', () => {
  const scheduled = run({ status: 'failed', autoResumeAt: '2026-08-03T19:33:53.000Z' })

  it('reads as scheduled and parked, never as a red failure', () => {
    // It IS `failed` on the record, but the failure is about to undo itself (spec
    // 2026-08-03-auto-resume-after-usage-limit) — amber and still, like `queued`.
    expect(deriveAttention(scheduled)).toEqual({
      bucket: 'none',
      tone: 'pending',
      pulse: false,
      label: 'scheduled',
    })
  })

  it('asks for nothing — no notification, no attention bucket', () => {
    expect(wantsAttention(scheduled)).toBe(false)
    // …while a failure with no schedule is unchanged.
    expect(deriveAttention(run({ status: 'failed' })).label).toBe('failed')
    expect(wantsAttention(run({ status: 'failed' }))).toBe(true)
  })

  it('only applies to a FAILED run — a live run with a stale stamp is still live', () => {
    expect(deriveAttention(run({ status: 'running', autoResumeAt: '2026-08-03T19:33:53.000Z' })).label)
      .toBe('running')
  })
})

describe('a run whose session closed on an unanswered question', () => {
  const awaiting = run({ status: 'failed', awaitingAnswerSince: '2026-10-05T10:00:00.000Z' })

  it('still needs you — the question was never answered', () => {
    // `failed` on the record because the idle close ended the process, but the user still owns
    // the next move; neither "done" nor a red failure is true.
    expect(deriveAttention(awaiting)).toEqual({
      bucket: 'waiting',
      tone: 'info',
      pulse: true,
      label: 'needs you',
    })
    expect(wantsAttention(awaiting)).toBe(true)
  })

  it('only applies to a FAILED run — any other status reads as itself', () => {
    expect(deriveAttention(run({ status: 'done', awaitingAnswerSince: '2026-10-05T10:00:00.000Z' })).label)
      .toBe('done')
    expect(deriveAttention(run({ status: 'failed' })).label).toBe('failed')
  })
})

describe('a run the inactivity timer closed (spec 2026-11-04-idle-closed-attention-state)', () => {
  const AT = '2026-11-04T10:00:00.000Z'
  const idle = run({ status: 'failed', idleClosedAt: AT })

  it('a legacy failed record is a quiet neutral "idle": not an error, not "needs you", no notification', () => {
    expect(deriveAttention(idle)).toEqual({ bucket: 'none', tone: 'neutral', pulse: false, label: 'idle' })
    expect(wantsAttention(idle)).toBe(false)
    expect(isNeedsYouStatus(idle)).toBe(false)
    expect(isIdleClosed(idle)).toBe(true)
  })

  it('a waiting run the timer closed stays plain "needs you" — no idle special case', () => {
    const parked = run({ status: 'waiting', idleClosedAt: AT })
    expect(deriveAttention(parked)).toEqual(deriveAttention(run({ status: 'waiting' })))
    expect(deriveAttention(parked)).toMatchObject({ bucket: 'waiting', label: 'needs you' })
    expect(isIdleClosed(parked)).toBe(false)
    expect(runClosure(parked)).toBeUndefined()
    expect(isNeedsYouStatus(parked)).toBe(true)
  })

  it('an unanswered question stays yellow "needs you"', () => {
    const asked = run({ status: 'failed', idleClosedAt: AT, awaitingAnswerSince: AT })
    expect(deriveAttention(asked).label).toBe('needs you')
    expect(isIdleClosed(asked)).toBe(false)
  })

  it('a plain failure is still red, and the marker means nothing off a failed run', () => {
    expect(deriveAttention(run({ status: 'failed' }))).toMatchObject({ bucket: 'error', tone: 'danger' })
    expect(deriveAttention(run({ status: 'done', idleClosedAt: AT })).label).toBe('done')
  })
})

describe('runClosure — how a failed run closed without failing (#2022, #2025)', () => {
  const AT = '2026-11-04T10:00:00.000Z'

  it('an unanswered question is `answer`, even when the idle timer closed the session', () => {
    expect(runClosure(run({ status: 'failed', awaitingAnswerSince: AT }))).toBe('answer')
    expect(runClosure(run({ status: 'failed', idleClosedAt: AT, awaitingAnswerSince: AT }))).toBe('answer')
  })

  it('an idle-closed run is `idle`', () => {
    expect(runClosure(run({ status: 'failed', idleClosedAt: AT }))).toBe('idle')
  })

  it('a plain failure, and either marker off a failed run, is no closure at all', () => {
    expect(runClosure(run({ status: 'failed' }))).toBeUndefined()
    expect(runClosure(run({ status: 'done', idleClosedAt: AT }))).toBeUndefined()
    expect(runClosure(run({ status: 'done', awaitingAnswerSince: AT }))).toBeUndefined()
  })
})

describe('closingStepId — the step that closed the run (#2022, #2025)', () => {
  const step = (id: string, status: StepStatus, finishedAt?: string) => ({
    id,
    status,
    ...(finishedAt === undefined ? {} : { finishedAt }),
  })

  it('picks the failed step that finished last, not the last one in order', () => {
    expect(
      closingStepId([
        step('a', 'failed', '2026-11-04T10:05:00.000Z'),
        step('b', 'failed', '2026-11-04T10:01:00.000Z'),
        step('c', 'done', '2026-11-04T10:09:00.000Z'),
      ]),
    ).toBe('a')
  })

  it('falls back to the last failed step in order when none carries a finish time', () => {
    expect(closingStepId([step('a', 'failed'), step('b', 'done'), step('c', 'failed'), step('d', 'pending')])).toBe('c')
  })

  it('prefers a timestamped failure over an untimestamped one, and a tie goes to the later step', () => {
    expect(closingStepId([step('a', 'failed', '2026-11-04T10:00:00.000Z'), step('b', 'failed')])).toBe('a')
    const at = '2026-11-04T10:00:00.000Z'
    expect(closingStepId([step('a', 'failed', at), step('b', 'failed', at)])).toBe('b')
  })

  it('only failed steps qualify — cancelled ones keep their own meaning', () => {
    expect(closingStepId([step('a', 'cancelled', '2026-11-04T10:09:00.000Z'), step('b', 'failed', '2026-11-04T10:00:00.000Z')])).toBe('b')
    expect(closingStepId([step('a', 'cancelled'), step('b', 'done')])).toBeUndefined()
    expect(closingStepId([])).toBeUndefined()
  })
})

describe('a monitoring hand-off (#1945)', () => {
  const since = '2026-11-05T10:00:00.000Z'

  it('a closed hand-off is an amber outcome, never an unanswered question', () => {
    const settled = run({ status: 'failed', monitorHandoff: { reason: 'wake-cap', owner: 'user', since } })
    expect(deriveAttention(settled)).toEqual({ bucket: 'error', tone: 'pending', pulse: false, label: 'monitoring stopped' })
    expect(isNeedsYouStatus(settled)).toBe(false)
  })

  it('a live hand-off names its owner instead of "needs you"', () => {
    expect(deriveAttention(run({ status: 'waiting', monitorHandoff: { reason: 'liveness', owner: 'user', since } })).label)
      .toBe('monitoring paused')
    expect(deriveAttention(run({ status: 'waiting', monitorHandoff: { reason: 'wake-cap', owner: 'parent', since } })).label)
      .toBe('waiting on parent')
  })

  it('a legacy unanswered stamp without the field still reads as a question', () => {
    const legacy = run({ status: 'failed', awaitingAnswerSince: since })
    expect(deriveAttention(legacy).label).toBe('needs you')
    expect(isNeedsYouStatus(legacy)).toBe(true)
  })
})

describe('wantsAttention', () => {
  it.each(ALL_STATUSES)('%s', (status) => {
    // The spec's notification trigger (Phase R6): "waiting/review/failed".
    const expected = status === 'waiting' || status === 'review' || status === 'failed'
    expect(wantsAttention(run({ status }))).toBe(expected)
  })
})

describe("running activity: 'monitoring' (#490)", () => {
  it('is a distinct, non-attention sub-state of running', () => {
    expect(deriveAttention(run({ status: 'running', activity: 'monitoring' }))).toEqual({
      bucket: 'running',
      tone: 'violet',
      pulse: true,
      label: 'monitoring',
    })
  })

  it('does not want attention — no notification, not "Needs you"', () => {
    expect(wantsAttention(run({ status: 'running', activity: 'monitoring' }))).toBe(false)
  })

  it('leaves plain running untouched and is inert on non-running statuses', () => {
    expect(deriveAttention(run({ status: 'running' })).label).toBe('running')
    // `activity` is only read while running — a stale value on a terminal record is ignored.
    expect(deriveAttention(run({ status: 'done', activity: 'monitoring' })).label).toBe('done')
  })
})

describe('tone vocabulary', () => {
  it('is exactly the StatusDot tones', () => {
    // attention.ts names its tones itself to stay UI-free, so the two lists can drift. These
    // assignments are the drift alarm: they only compile while the unions are identical.
    const toDot = (tone: AttentionTone): StatusDotTone => tone
    const fromDot = (tone: StatusDotTone): AttentionTone => tone
    expect(toDot('violet')).toBe('violet')
    expect(toDot('info')).toBe('info')
    expect(fromDot('neutral')).toBe('neutral')
  })

  it('every status yields a tone StatusDot can paint', () => {
    const tones = new Set(ALL_STATUSES.map((status) => deriveAttention(run({ status })).tone))
    expect([...tones].sort()).toEqual(['danger', 'info', 'neutral', 'success', 'violet'])
  })

  it('paints every state that waits on a person blue, and never violet', () => {
    // The grammar's one hard rule: violet means cezar is working, blue means it is your turn.
    for (const status of ['waiting', 'review'] as const) {
      expect(deriveAttention(run({ status })).tone).toBe('info')
    }
    expect(deriveAttention(run({ status: 'failed', awaitingAnswerSince: '2026-01-01T00:00:00.000Z' })).tone).toBe('info')
    expect(deriveAttention(run({ status: 'running' })).tone).toBe('violet')
  })
})

describe('lifecycle attention', () => {
  it('keeps finished tasks visible when cleanup needs action', () => {
    const record = run({status:'done',worktreeLifecycle:{worktreeId:'worktree',generation:1,activeOperationId:'operation',phase:'teardown',state:'needs_attention',needsAttention:true}})
    expect(deriveAttention(record)).toEqual({bucket:'waiting',tone:'pending',pulse:false,label:'cleanup needs attention'})
    expect(wantsAttention(record)).toBe(true)
  })
  it('identifies setup independently of agent activity', () => {
    expect(deriveAttention(run({worktreeLifecycle:{worktreeId:'worktree',generation:1,activeOperationId:'operation',phase:'setup',state:'running',needsAttention:false}})).label).toBe('preparing worktree')
  })
})

it('shows a pending fallback as switching agent without asking for attention', () => {
  const record = run({ status: 'queued', fallbackEpisode: { pending: true, attempted: ['claude:default'] } })
  expect(deriveAttention(record)).toEqual({ bucket: 'running', tone: 'violet', pulse: true, label: 'switching agent' })
  expect(wantsAttention(record)).toBe(false)
})

describe('parked on an expired login (spec 2026-11-18-inline-account-reconnect)', () => {
  const parked = run({ status: 'waiting', parked: { kind: 'auth', provider: 'claude', profileId: 'work', at: '2026-07-14T10:00:00.000Z' } })

  it('needs you for a sign-in: amber, still', () => {
    expect(deriveAttention(parked)).toEqual({ bucket: 'waiting', tone: 'pending', pulse: false, label: 'sign-in needed' })
    expect(wantsAttention(parked)).toBe(true)
  })

  it('names its account only while it waits', () => {
    expect(signInAccountKey(parked)).toBe('claude:work')
    expect(signInAccountKey({ ...parked, status: 'running' })).toBeUndefined()
    expect(signInAccountKey(run({ status: 'waiting' }))).toBeUndefined()
  })
})
