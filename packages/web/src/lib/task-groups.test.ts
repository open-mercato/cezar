import { describe, expect, it } from 'vitest'

import type { RunRecord, RunStatus } from '@open-mercato/cezar-api-client'
import {
  BUCKET_ORDER,
  bucketOf,
  capBuckets,
  compareQueued,
  groupRuns,
  compareIsoDesc,
  groupTitle,
  lastActivityAt,
  listCounts,
  queuePositions,
  refPrefixMatches,
  runTitle,
  sortRuns,
  sortTableRuns,
  splitRefPrefix,
  type QuickListBucket,
} from '@/lib/task-groups'

/** A sign-in park: the wait that still needs the user (a turn-end park is off, `isOffPark`). */
const SIGN_IN = { kind: 'auth' as const, provider: 'claude' as const, profileId: 'main', at: '2026-07-14T05:00:00.000Z' }


let seq = 0

function run(over: Partial<RunRecord> = {}): RunRecord {
  seq += 1
  return {
    id: `r${seq}`,
    title: `Task ${seq}`,
    workflow: 'default',
    task: `task ${seq}`,
    status: 'done',
    createdAt: '2026-07-14T10:00:00.000Z',
    tokensUsed: 0,
    archived: false,
    steps: [],
    ...over,
  }
}

/** Flatten to `Bucket: id, id` lines — the assertions are about placement and order, and a
 *  structural `toEqual` of whole records buries that in noise. */
function shape(buckets: QuickListBucket[]): string[] {
  return buckets.map(
    (bucket) =>
      `${bucket.label}: ${bucket.rows
        .map((row) => (row.kind === 'group' ? `[${row.members.map((m) => m.variant).join('')}]` : row.run.id))
        .join(', ')}`
  )
}

/** `groupRuns(...)` rows for one bucket, asserted to exist — the tests are about their content,
 *  and `noUncheckedIndexedAccess` would otherwise put a `?.` on every line of that. */
function rowsOf(buckets: QuickListBucket[], index = 0) {
  const bucket = buckets[index]
  if (!bucket) throw new Error(`no bucket at ${index}`)
  return bucket.rows
}

/** The one group row a test expects, narrowed. */
function groupRow(buckets: QuickListBucket[], index = 0) {
  const row = rowsOf(buckets)[index]
  if (!row || row.kind !== 'group') throw new Error('expected a group row')
  return row
}

describe('bucketOf', () => {
  const cases: ReadonlyArray<[RunStatus, string]> = [
    ['waiting', 'Needs you'],
    ['review', 'Needs you'],
    ['running', 'Working'],
    ['queued', 'Working'],
    ['done', 'Recent'],
    ['failed', 'Recent'],
    ['cancelled', 'Recent'],
  ]

  it.each(cases)('%s → %s in the active view', (status, label) => {
    expect(bucketOf(run({ status }), 'active')).toBe(label)
  })

  it.each(cases)('%s → Archived in the archived view', (status) => {
    expect(bucketOf(run({ status, archived: true }), 'archived')).toBe('Archived')
  })

  it('a park its manager took sits with the finished work; a sign-in park is still Needs you', () => {
    const since = '2026-07-14T05:00:00.000Z'
    expect(bucketOf(run({ status: 'waiting', waitingSince: since, parkReportedAt: since }), 'active')).toBe('Recent')
    expect(bucketOf(run({ status: 'waiting', parked: SIGN_IN }), 'active')).toBe('Needs you')
  })

  it("a monitoring run stays in Working, not Needs you (#490)", () => {
    expect(bucketOf(run({ status: 'running', activity: 'monitoring' }), 'active')).toBe('Working')
  })

  it('a run waiting out a usage limit is Working, not Recent', () => {
    // Failed on the record, but it has an appointment to resume itself (spec
    // 2026-08-03-auto-resume-after-usage-limit) — it is work in flight, not an outcome. And it
    // asks for nothing, so never "Needs you".
    const scheduled = run({ status: 'failed', autoResumeAt: '2026-08-03T19:33:53.000Z' })
    expect(bucketOf(scheduled, 'active')).toBe('Working')
    expect(bucketOf(run({ status: 'failed' }), 'active')).toBe('Recent')
    // Archived still collapses everything, schedule or not.
    expect(bucketOf({ ...scheduled, archived: true }, 'archived')).toBe('Archived')
  })

  it('a run whose session closed on an unanswered question stays under Needs you', () => {
    const awaiting = run({ status: 'failed', awaitingAnswerSince: '2026-10-05T10:00:00.000Z' })
    expect(bucketOf(awaiting, 'active')).toBe('Needs you')
    expect(bucketOf({ ...awaiting, pinned: true }, 'active')).toBe('Pinned')
    expect(bucketOf({ ...awaiting, archived: true }, 'archived')).toBe('Archived')
  })
})

describe('sortRuns', () => {
  it('ranks a run awaiting an answer with the waiting runs, above outcomes', () => {
    const runs = [
      run({ id: 'done', status: 'done', createdAt: '2026-07-14T12:00:00.000Z' }),
      run({ id: 'failed', status: 'failed', createdAt: '2026-07-14T11:00:00.000Z' }),
      run({ id: 'running', status: 'running', createdAt: '2026-07-14T10:00:00.000Z' }),
      run({
        id: 'awaiting',
        status: 'failed',
        awaitingAnswerSince: '2026-07-14T09:30:00.000Z',
        createdAt: '2026-07-14T09:00:00.000Z',
      }),
    ]
    expect(sortRuns(runs, 'active').map((r) => r.id)).toEqual(['awaiting', 'running', 'done', 'failed'])
  })

  it('orders by status priority, then newest first', () => {
    const runs = [
      run({ id: 'done-old', status: 'done', createdAt: '2026-07-14T09:00:00.000Z' }),
      run({ id: 'running', status: 'running', createdAt: '2026-07-14T08:00:00.000Z' }),
      run({ id: 'done-new', status: 'done', createdAt: '2026-07-14T11:00:00.000Z' }),
      run({ id: 'review', status: 'review', createdAt: '2026-07-14T07:00:00.000Z' }),
      run({ id: 'queued', status: 'queued', createdAt: '2026-07-14T12:00:00.000Z' }),
      run({ id: 'waiting', status: 'waiting', parked: SIGN_IN, createdAt: '2026-07-14T06:00:00.000Z' }),
    ]
    // Needs-you first even though it is the oldest run in the list; a fresh `done` never
    // outranks a run that is blocked on you.
    expect(sortRuns(runs, 'active').map((r) => r.id)).toEqual([
      'waiting',
      'review',
      'running',
      'queued',
      'done-new',
      'done-old',
    ])
  })

  it('orders scheduled runs by their appointment — soonest on top, not newest', () => {
    // "What happens next" has to hold INSIDE the rank too: a task resuming at 11:14 sits above
    // one resuming at 11:40 however old each is (spec 2026-08-03-auto-resume-after-usage-limit).
    // Creation order is deliberately the inverse of appointment order here.
    const runs = [
      run({ id: 'late', status: 'failed', autoResumeAt: '2026-08-03T11:40:00.000Z', createdAt: '2026-07-14T12:00:00.000Z' }),
      run({ id: 'soon', status: 'failed', autoResumeAt: '2026-08-03T11:14:00.000Z', createdAt: '2026-07-14T08:00:00.000Z' }),
      run({ id: 'mid', status: 'failed', autoResumeAt: '2026-08-03T11:20:00.000Z', createdAt: '2026-07-14T10:00:00.000Z' }),
    ]
    expect(sortRuns(runs, 'active').map((r) => r.id)).toEqual(['soon', 'mid', 'late'])
  })

  it('orders queued runs FIFO, so the row order matches the #N positions they print', () => {
    const runs = [
      run({ id: 'third', status: 'queued', createdAt: '2026-07-14T12:00:00.000Z' }),
      run({ id: 'first', status: 'queued', createdAt: '2026-07-14T10:00:00.000Z' }),
      run({ id: 'second', status: 'queued', createdAt: '2026-07-14T11:00:00.000Z' }),
    ]
    const sorted = sortRuns(runs, 'active')
    expect(sorted.map((r) => r.id)).toEqual(['first', 'second', 'third'])
    // …which is exactly the order `queuePositions` numbers them in.
    const positions = queuePositions(runs)
    expect(sorted.map((r) => positions.get(r.id))).toEqual([1, 2, 3])
  })

  it('orders outcomes purely by recency, never split by done/failed/cancelled', () => {
    const runs = [
      run({ id: 'cancelled', status: 'cancelled', createdAt: '2026-07-14T09:00:00.000Z' }),
      run({ id: 'failed', status: 'failed', createdAt: '2026-07-14T10:00:00.000Z' }),
      run({ id: 'done', status: 'done', createdAt: '2026-07-14T08:00:00.000Z' }),
      run({ id: 'done-newer', status: 'done', createdAt: '2026-07-14T11:00:00.000Z' }),
    ]
    expect(sortRuns(runs, 'active').map((r) => r.id)).toEqual(['done-newer', 'failed', 'cancelled', 'done'])
  })

  it('orders outcomes by when they finished — the age the row prints — not when they were created', () => {
    // An old task continued and finished minutes ago belongs at the top of Recent.
    const runs = [
      run({ id: 'new-done', status: 'done', createdAt: '2026-07-14T11:00:00.000Z', finishedAt: '2026-07-14T11:30:00.000Z' }),
      run({ id: 'old-failed', status: 'failed', createdAt: '2026-07-10T09:00:00.000Z', finishedAt: '2026-07-14T12:00:00.000Z' }),
      run({ id: 'no-finish', status: 'done', createdAt: '2026-07-14T11:45:00.000Z' }),
    ]
    expect(sortRuns(runs, 'active').map((r) => r.id)).toEqual(['old-failed', 'no-finish', 'new-done'])
  })

  it('puts a scheduled run between running and queued — the pipeline in the order it happens', () => {
    // A usage-limit wait is work with an appointment, not an outcome (spec
    // 2026-08-03-auto-resume-after-usage-limit), so it must never sink into the terminal block
    // with the plain failures. Reading top-down answers "what happens next".
    const runs = [
      run({ id: 'failed', status: 'failed', createdAt: '2026-07-14T12:00:00.000Z' }),
      run({ id: 'queued', status: 'queued', createdAt: '2026-07-14T11:00:00.000Z' }),
      run({
        id: 'scheduled',
        status: 'failed',
        autoResumeAt: '2026-08-03T19:33:53.000Z',
        createdAt: '2026-07-14T08:00:00.000Z',
      }),
      run({ id: 'running', status: 'running', createdAt: '2026-07-14T07:00:00.000Z' }),
      run({ id: 'waiting', status: 'waiting', parked: SIGN_IN, createdAt: '2026-07-14T06:00:00.000Z' }),
    ]
    expect(sortRuns(runs, 'active').map((r) => r.id)).toEqual([
      'waiting',
      'running',
      'scheduled',
      'queued',
      'failed',
    ])
  })

  it('filters to the view', () => {
    const runs = [run({ id: 'a' }), run({ id: 'b', archived: true })]
    expect(sortRuns(runs, 'active').map((r) => r.id)).toEqual(['a'])
    expect(sortRuns(runs, 'archived').map((r) => r.id)).toEqual(['b'])
  })

  it('does not reorder its input', () => {
    const runs = [run({ id: 'done', status: 'done' }), run({ id: 'waiting', status: 'waiting', parked: SIGN_IN })]
    sortRuns(runs, 'active')
    expect(runs.map((r) => r.id)).toEqual(['done', 'waiting'])
  })
})

describe('queuePositions', () => {
  it('numbers queued runs 1..n by creation order, not list order', () => {
    const runs = [
      run({ id: 'third', status: 'queued', createdAt: '2026-07-14T12:00:00.000Z' }),
      run({ id: 'first', status: 'queued', createdAt: '2026-07-14T10:00:00.000Z' }),
      run({ id: 'second', status: 'queued', createdAt: '2026-07-14T11:00:00.000Z' }),
    ]
    expect(queuePositions(runs)).toEqual(
      new Map([
        ['first', 1],
        ['second', 2],
        ['third', 3],
      ])
    )
  })

  it('counts only active queued runs', () => {
    const runs = [
      run({ id: 'running', status: 'running' }),
      run({ id: 'archived-queued', status: 'queued', archived: true, createdAt: '2026-07-14T09:00:00.000Z' }),
      run({ id: 'queued', status: 'queued', createdAt: '2026-07-14T10:00:00.000Z' }),
    ]
    // The archived one is not in the engine's queue, so it must not push the real one to #2.
    expect(queuePositions(runs)).toEqual(new Map([['queued', 1]]))
  })

  it('numbers "Run First" promotions first, newest promotion first — the engine\'s start order', () => {
    const runs = [
      run({ id: 'oldest', status: 'queued', createdAt: '2026-07-14T09:00:00.000Z' }),
      run({ id: 'promoted-early', status: 'queued', createdAt: '2026-07-14T12:00:00.000Z', promotedAt: '2026-07-14T13:00:00.000Z' }),
      run({ id: 'middle', status: 'queued', createdAt: '2026-07-14T10:00:00.000Z' }),
      run({ id: 'promoted-late', status: 'queued', createdAt: '2026-07-14T11:00:00.000Z', promotedAt: '2026-07-14T14:00:00.000Z' }),
    ]
    expect([...queuePositions(runs)]).toEqual([
      ['promoted-late', 1],
      ['promoted-early', 2],
      ['oldest', 3],
      ['middle', 4],
    ])
    // The list sort and the numbers it prints agree.
    const sorted = sortRuns(runs, 'active')
    expect(sorted.map((r) => r.id)).toEqual(['promoted-late', 'promoted-early', 'oldest', 'middle'])
  })
})

describe('compareQueued', () => {
  it('is plain FIFO when nothing is promoted', () => {
    const a = { createdAt: '2026-07-14T09:00:00.000Z' }
    const b = { createdAt: '2026-07-14T10:00:00.000Z' }
    expect(compareQueued(a, b)).toBeLessThan(0)
    expect(compareQueued(b, a)).toBeGreaterThan(0)
  })
})

describe('splitRefPrefix', () => {
  it.each([
    // Exactly what `postValidateTitle` writes.
    ['775: implementing comment threads', 775, 'implementing comment threads'],
    ['1: a', 1, 'a'],
    ['123456789: nine digits still parse', 123_456_789, 'nine digits still parse'],
    // Not the shape: no space, no digits, nothing after the colon, or a colon that is prose.
    ['775:implementing comment threads', null, '775:implementing comment threads'],
    ['fix: the login bug', null, 'fix: the login bug'],
    ['775: ', null, '775: '],
    ['775', null, '775'],
    ['#775: hash-prefixed is not our shape', null, '#775: hash-prefixed is not our shape'],
    [' 775: leading space is not our shape', null, ' 775: leading space is not our shape'],
    ['1234567890: ten digits is not a tracker number', null, '1234567890: ten digits is not a tracker number'],
    // A second `NNN: ` inside the rest is left alone — only the leading one is the prefix.
    ['775: 776: nested', 775, '776: nested'],
  ])('%s → %s / %s', (title, ref, rest) => {
    expect(splitRefPrefix(title)).toEqual({ ref, rest })
  })
})

describe('refPrefixMatches', () => {
  it('agrees only when the prefix IS the reference the chip will show', () => {
    expect(refPrefixMatches('775: implementing comment threads', 775)).toBe(true)
    // Opened on issue #788, shipped as PR #790 — two numbers, two facts. Neither may be hidden.
    expect(refPrefixMatches('788: implementing comment threads', 790)).toBe(false)
    // A title that legitimately begins with a number is never mistaken for a reference.
    expect(refPrefixMatches('2026: the year in review', 2026)).toBe(true)
    expect(refPrefixMatches('2026: the year in review', 790)).toBe(false)
    // Nothing to match against, or nothing to strip.
    expect(refPrefixMatches('775: implementing comment threads', undefined)).toBe(false)
    expect(refPrefixMatches('implementing comment threads', 775)).toBe(false)
  })
})

describe('groupTitle', () => {
  it.each([
    ['Add skills autocomplete (A)', 'Add skills autocomplete'],
    ['Add skills autocomplete (C)', 'Add skills autocomplete'],
    ['Add skills autocomplete', 'Add skills autocomplete'],
    // Only the server's own ` (A)`…` (C)` suffix — a title that happens to end in parentheses
    // keeps them.
    ['Bump zod to v4 (draft)', 'Bump zod to v4 (draft)'],
    ['Rename the (D) flag', 'Rename the (D) flag'],
  ])('%s → %s', (title, expected) => {
    expect(groupTitle(run({ title }))).toBe(expected)
  })
})

describe('groupRuns', () => {
  it('emits the buckets in the mockup order, and omits empty ones', () => {
    const runs = [
      run({ id: 'done', status: 'done' }),
      run({ id: 'waiting', status: 'waiting', parked: SIGN_IN }),
      run({ id: 'running', status: 'running' }),
    ]
    expect(shape(groupRuns(runs, 'active'))).toEqual(['Needs you: waiting', 'Working: running', 'Recent: done'])

    // Nothing waiting → no "Needs you" header at all.
    expect(shape(groupRuns([run({ id: 'done', status: 'done' })], 'active'))).toEqual(['Recent: done'])
  })

  it('declares the bucket order it renders in', () => {
    expect(BUCKET_ORDER).toEqual(['Pinned', 'Needs you', 'Working', 'Recent', 'Archived'])
  })

  it('puts every archived run under one Archived bucket regardless of status', () => {
    const runs = [
      run({ id: 'w', status: 'waiting', parked: SIGN_IN, archived: true }),
      run({ id: 'd', status: 'done', archived: true, createdAt: '2026-07-14T11:00:00.000Z' }),
      run({ id: 'active', status: 'running' }),
    ]
    expect(shape(groupRuns(runs, 'archived'))).toEqual(['Archived: w, d'])
  })

  it('carries queue positions onto the rows', () => {
    const runs = [
      run({ id: 'q2', status: 'queued', createdAt: '2026-07-14T11:00:00.000Z' }),
      run({ id: 'q1', status: 'queued', createdAt: '2026-07-14T10:00:00.000Z' }),
      run({ id: 'r', status: 'running' }),
    ]
    const rows = rowsOf(groupRuns(runs, 'active'))
    expect(
      rows.map((row) => (row.kind === 'run' ? [row.run.id, row.queuePosition] : null))
    ).toEqual([
      // FIFO now (the sort), so the rows run in the same order as the numbers they carry —
      // the engine's start order, top to bottom.
      ['r', null],
      ['q1', 1],
      ['q2', 2],
    ])
  })

  describe('variant groups (spec 010)', () => {
    const group = (over: Partial<RunRecord>[]): RunRecord[] =>
      over.map((o) => run({ groupId: 'g1', title: 'Add autocomplete (X)', ...o }))

    it('collapses a groupId into one tile, members ordered by letter', () => {
      const runs = group([
        { id: 'b', variant: 'B', status: 'running', title: 'Add autocomplete (B)' },
        { id: 'c', variant: 'C', status: 'running', title: 'Add autocomplete (C)' },
        { id: 'a', variant: 'A', status: 'running', title: 'Add autocomplete (A)' },
      ])
      const buckets = groupRuns(runs, 'active')
      expect(shape(buckets)).toEqual(['Working: [ABC]'])

      const row = groupRow(buckets)
      expect(row.groupId).toBe('g1')
      // The shared title, without any variant's suffix.
      expect(row.title).toBe('Add autocomplete')
      expect(row.members).toHaveLength(3)
    })

    it('places the tile where its best-ranked member would sit — the group moves as a unit', () => {
      const runs = [
        ...group([
          { id: 'a', variant: 'A', status: 'running', title: 'Add autocomplete (A)' },
          { id: 'b', variant: 'B', status: 'waiting', parked: SIGN_IN, title: 'Add autocomplete (B)' },
        ]),
        run({ id: 'other', status: 'running' }),
      ]
      // B is waiting, so the whole tile is under "Needs you" — it does not tear in half with A
      // left behind under Working.
      expect(shape(groupRuns(runs, 'active'))).toEqual(['Needs you: [AB]', 'Working: other'])
    })

    it('renders a lone survivor as a plain row, not a one-member group', () => {
      // What the "pick a winner" flow leaves behind: the winner keeps its groupId forever.
      const runs = group([{ id: 'winner', variant: 'A', status: 'done', title: 'Add autocomplete (A)' }])
      expect(shape(groupRuns(runs, 'active'))).toEqual(['Recent: winner'])
    })

    it('does not pull members across the view filter', () => {
      const runs = group([
        { id: 'a', variant: 'A', status: 'done', title: 'Add autocomplete (A)' },
        { id: 'b', variant: 'B', status: 'done', title: 'Add autocomplete (B)', archived: true },
      ])
      // One active member left → a plain row, and the archived one is not smuggled into its tile.
      expect(shape(groupRuns(runs, 'active'))).toEqual(['Recent: a'])
      expect(shape(groupRuns(runs, 'archived'))).toEqual(['Archived: b'])
    })

    it('emits each group once, however many members it has', () => {
      const runs = [
        ...group([
          { id: 'a', variant: 'A', status: 'done', title: 'Add autocomplete (A)' },
          { id: 'b', variant: 'B', status: 'done', title: 'Add autocomplete (B)' },
          { id: 'c', variant: 'C', status: 'done', title: 'Add autocomplete (C)' },
        ]),
      ]
      expect(rowsOf(groupRuns(runs, 'active'))).toHaveLength(1)
    })

    it('keeps separate groups separate', () => {
      const runs = [
        run({ id: 'a1', groupId: 'g1', variant: 'A', status: 'running', title: 'One (A)' }),
        run({ id: 'a2', groupId: 'g1', variant: 'B', status: 'running', title: 'One (B)' }),
        run({ id: 'b1', groupId: 'g2', variant: 'A', status: 'running', title: 'Two (A)' }),
        run({ id: 'b2', groupId: 'g2', variant: 'B', status: 'running', title: 'Two (B)' }),
      ]
      const rows = rowsOf(groupRuns(runs, 'active'))
      expect(rows).toHaveLength(2)
      expect(rows.map((row) => (row.kind === 'group' ? row.title : row.run.id))).toEqual(['One', 'Two'])
    })
  })

  it('handles an empty list', () => {
    expect(groupRuns([], 'active')).toEqual([])
    expect(groupRuns([], 'archived')).toEqual([])
  })
})

describe('runTitle — the one name every surface shows', () => {
  it.each([
    {
      label: 'the auto-summary wins over the raw title once a turn produced one',
      over: { title: 'fix the login bug plz', titleSummary: 'Catch AuthError in the login handler' },
      expected: 'Catch AuthError in the login handler',
    },
    {
      label: 'no summary yet (or a pre-R2 record) → the raw title, honestly',
      over: { title: 'fix the login bug plz' },
      expected: 'fix the login bug plz',
    },
    {
      label: 'a user edit set BOTH fields (PATCH /api/v1/runs/:id), so the edit is what shows',
      over: { title: 'Login 500 fix', titleSummary: 'Login 500 fix' },
      expected: 'Login 500 fix',
    },
    {
      label: 'legacy concatenated narration falls back without rewriting persisted state',
      over: {
        title: '469: /om-auto-review-pr',
        titleSummary: 'Loading the pipeline config and tracker descriptor, then claim PR #469.Config loaded',
      },
      expected: '469: /om-auto-review-pr',
    },
    {
      label: 'user-owned titles preserve punctuation byte-for-byte',
      over: {
        title: 'Release v2.Config migration',
        titleSummary: 'Release v2.Config migration',
        titleOrigin: 'user' as const,
      },
      expected: 'Release v2.Config migration',
    },
    {
      label: 'marker-owned titles preserve punctuation byte-for-byte',
      over: {
        title: 'raw task',
        titleSummary: 'Testing SDK.Config support',
        titleOrigin: 'marker' as const,
      },
      expected: 'Testing SDK.Config support',
    },
    {
      label: 'well-formed identifiers and acronyms remain untouched',
      over: { title: 'raw task', titleSummary: 'updating README.md for OAuth2' },
      expected: 'updating README.md for OAuth2',
    },
  ])('$label', ({ over, expected }) => {
    expect(runTitle(run(over))).toBe(expected)
  })
})

describe('listCounts', () => {
  it('counts active, archived, and the runs that want you', () => {
    const runs = [
      run({ status: 'running' }),
      run({ status: 'waiting', parked: SIGN_IN }),
      run({ status: 'review' }),
      run({ status: 'failed' }),
      run({ status: 'done', archived: true }),
      run({ status: 'waiting', parked: SIGN_IN, archived: true }),
    ]
    // The archived `waiting` counts as archived only — an archived run is not asking for you.
    expect(listCounts(runs)).toEqual({ active: 4, archived: 2, waiting: 2 })
  })

  it('counts a run awaiting an answer among the runs that want you', () => {
    const runs = [
      run({ status: 'failed', awaitingAnswerSince: '2026-10-05T10:00:00.000Z' }),
      run({ status: 'failed' }),
    ]
    expect(listCounts(runs)).toEqual({ active: 2, archived: 0, waiting: 1 })
  })

  it('is all zeroes for an empty list', () => {
    expect(listCounts([])).toEqual({ active: 0, archived: 0, waiting: 0 })
  })
})

describe('pinned tasks (#935)', () => {
  const pinned = (over: Partial<RunRecord> = {}) => run({ pinned: true, pinnedAt: '2026-08-29T10:00:00.000Z', ...over })

  describe('bucketOf', () => {
    it.each(['waiting', 'review', 'running', 'queued', 'done', 'failed', 'cancelled'] as RunStatus[])(
      'a pinned %s run is Pinned, and nothing else',
      (status) => {
        expect(bucketOf(pinned({ status }), 'active')).toBe('Pinned')
      },
    )

    it('the archived view still collapses everything, pin or no pin', () => {
      // Archiving retires the pin server-side, so this is a hand-edited record — and in that
      // view the answer is history either way.
      expect(bucketOf(pinned({ status: 'waiting', parked: SIGN_IN, archived: true }), 'archived')).toBe('Archived')
    })
  })

  describe('sortRuns', () => {
    it('puts pinned runs first, ahead of every status weight', () => {
      const runs = [
        run({ id: 'waiting', status: 'waiting', parked: SIGN_IN }),
        pinned({ id: 'pinned-done', status: 'done' }),
        run({ id: 'running', status: 'running' }),
      ]
      expect(sortRuns(runs, 'active').map((r) => r.id)).toEqual(['pinned-done', 'waiting', 'running'])
    })

    it('keeps the ordinary rules INSIDE the pinned block', () => {
      const runs = [
        pinned({ id: 'pinned-done', status: 'done' }),
        pinned({ id: 'pinned-waiting', status: 'waiting', parked: SIGN_IN }),
        run({ id: 'plain-waiting', status: 'waiting', parked: SIGN_IN }),
      ]
      expect(sortRuns(runs, 'active').map((r) => r.id)).toEqual([
        'pinned-waiting',
        'pinned-done',
        'plain-waiting',
      ])
    })

    it('ignores the pin in the archived view', () => {
      const runs = [
        run({ id: 'newer', archived: true, createdAt: '2026-07-14T12:00:00.000Z' }),
        pinned({ id: 'older-pinned', archived: true, createdAt: '2026-07-14T09:00:00.000Z' }),
      ]
      expect(sortRuns(runs, 'archived').map((r) => r.id)).toEqual(['newer', 'older-pinned'])
    })
  })

  describe('groupRuns', () => {
    it('emits Pinned at the head, and each pinned run exactly once', () => {
      const runs = [
        run({ id: 'waiting', status: 'waiting', parked: SIGN_IN }),
        pinned({ id: 'p-waiting', status: 'waiting', parked: SIGN_IN }),
        run({ id: 'running', status: 'running' }),
        pinned({ id: 'p-done', status: 'done' }),
      ]
      expect(shape(groupRuns(runs, 'active'))).toEqual([
        'Pinned: p-waiting, p-done',
        'Needs you: waiting',
        'Working: running',
      ])
    })

    it('omits the bucket entirely when nothing is pinned', () => {
      expect(shape(groupRuns([run({ id: 'done', status: 'done' })], 'active'))).toEqual(['Recent: done'])
    })

    it('lifts a whole variant tile when any member is pinned', () => {
      // The existing best-ranked-member rule, applied to the new bucket: the tile moves as a
      // unit rather than tearing in half across Pinned and Recent.
      const runs = [
        run({ id: 'a', groupId: 'g1', variant: 'A', status: 'done' }),
        pinned({ id: 'b', groupId: 'g1', variant: 'B', status: 'done' }),
        run({ id: 'other', status: 'done' }),
      ]
      expect(shape(groupRuns(runs, 'active'))).toEqual(['Pinned: [AB]', 'Recent: other'])
    })
  })

  describe('capBuckets', () => {
    const bucketRows = (n: number, prefix: string) =>
      Array.from({ length: n }, (_, index) => ({
        kind: 'run' as const,
        run: run({ id: `${prefix}${index}` }),
        queuePosition: null,
      }))

    it('trims across buckets in order and drops the ones the cap empties', () => {
      const capped = capBuckets(
        [
          { label: 'Needs you', rows: bucketRows(2, 'n') },
          { label: 'Working', rows: bucketRows(3, 'w') },
          { label: 'Recent', rows: bucketRows(4, 'r') },
        ],
        4,
      )
      expect(capped.map((bucket) => `${bucket.label}:${bucket.rows.length}`)).toEqual([
        'Needs you:2',
        'Working:2',
      ])
    })

    it('never trims Pinned, and spends none of the budget on it', () => {
      // A pin is an explicit request for that row to be on screen — and the ten rows still go
      // to the other buckets, so pinning three tasks cannot hide what needs you.
      const capped = capBuckets(
        [
          { label: 'Pinned', rows: bucketRows(12, 'p') },
          { label: 'Needs you', rows: bucketRows(3, 'n') },
        ],
        10,
      )
      expect(capped.map((bucket) => `${bucket.label}:${bucket.rows.length}`)).toEqual([
        'Pinned:12',
        'Needs you:3',
      ])
    })
  })

  it('does not change the tab counts — those count by status, never by bucket', () => {
    const runs = [pinned({ status: 'waiting', parked: SIGN_IN }), run({ status: 'done' }), run({ archived: true })]
    expect(listCounts(runs)).toEqual({ active: 2, archived: 1, waiting: 1 })
  })
})

describe('lastActivityAt', () => {
  it('counts the newest step, because a Continue never moves the run’s own startedAt (#2h-ago)', () => {
    const continued = run({
      status: 'waiting', parked: SIGN_IN,
      createdAt: '2026-10-13T17:54:44.000Z',
      startedAt: '2026-10-13T17:54:44.000Z',
      steps: [
        { id: 'task', name: 'task', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 0, startedAt: '2026-10-13T17:54:46.000Z', finishedAt: '2026-10-13T18:12:50.000Z' },
        { id: 'continue-1', name: 'continue', kind: 'agent', status: 'waiting', iterations: 1, tokensUsed: 0, startedAt: '2026-10-13T20:48:02.000Z' },
      ],
    })
    expect(lastActivityAt(continued)).toBe('2026-10-13T20:48:02.000Z')
  })

  it('prefers the server’s precomputed value on a slim index row', () => {
    expect(lastActivityAt({ createdAt: '2026-01-01T00:00:00.000Z', lastActivityAt: '2026-10-13T20:00:00.000Z' })).toBe(
      '2026-10-13T20:00:00.000Z',
    )
  })

  it('sorts a long-lived task continued just now above a fresher one that went quiet', () => {
    const quiet = run({ id: 'quiet', status: 'waiting', parked: SIGN_IN, createdAt: '2026-10-13T20:00:00.000Z' })
    const continued = run({
      id: 'continued',
      status: 'waiting', parked: SIGN_IN,
      createdAt: '2026-10-13T10:00:00.000Z',
      steps: [{ id: 's', name: 's', kind: 'agent', status: 'waiting', iterations: 1, tokensUsed: 0, startedAt: '2026-10-13T20:30:00.000Z' }],
    })
    expect(sortRuns([quiet, continued], 'active').map((r) => r.id)).toEqual(['continued', 'quiet'])
  })
})

describe('sortTableRuns', () => {
  it('keeps pins on top, then orders strictly by the chosen time', () => {
    const runs = [
      run({ id: 'running', status: 'running', createdAt: '2026-07-14T09:00:00.000Z', startedAt: '2026-07-14T09:00:00.000Z' }),
      run({ id: 'done-new', status: 'done', createdAt: '2026-07-14T08:00:00.000Z', finishedAt: '2026-07-14T11:00:00.000Z' }),
      run({ id: 'pinned', pinned: true, status: 'done', createdAt: '2026-07-01T08:00:00.000Z', finishedAt: '2026-07-02T08:00:00.000Z' }),
    ]
    expect(sortTableRuns(runs, 'active', 'recent').map((r) => r.id)).toEqual(['pinned', 'done-new', 'running'])
    expect(sortTableRuns(runs, 'active', 'created').map((r) => r.id)).toEqual(['pinned', 'running', 'done-new'])
  })

  it('ignores pins in the archived view, like sortRuns', () => {
    const runs = [
      run({ id: 'older-pinned', archived: true, pinned: true, createdAt: '2026-07-01T08:00:00.000Z' }),
      run({ id: 'newer', archived: true, createdAt: '2026-07-14T08:00:00.000Z' }),
    ]
    expect(sortTableRuns(runs, 'archived', 'created').map((r) => r.id)).toEqual(['newer', 'older-pinned'])
  })
})

describe('compareIsoDesc', () => {
  it('orders instants, not text — mixed precision within one second', () => {
    // As text, '…00Z' sorts above '…00.500Z' although it is half a second EARLIER.
    expect(['2026-07-14T10:00:00Z', '2026-07-14T10:00:00.500Z'].sort(compareIsoDesc)).toEqual([
      '2026-07-14T10:00:00.500Z',
      '2026-07-14T10:00:00Z',
    ])
  })

  it('falls back to text for an unparseable value rather than returning NaN', () => {
    expect(Number.isNaN(compareIsoDesc('not-a-date', '2026-07-14T10:00:00Z'))).toBe(false)
  })
})
