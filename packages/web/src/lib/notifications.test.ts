import type { ManagerSummary } from '@open-mercato/cezar-api-client'
import { describeManagerNotification, diffManagerAttention } from './notifications'
import { managerFixture } from '@/routes/manager/manager-fixtures'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { RunRecord, RunStatus } from '@open-mercato/cezar-api-client'
import { wantsAttention } from '@/lib/attention'
import {
  DEFAULT_NOTIFICATIONS,
  describeRunNotification,
  diffRunTransitions,
  normalizeNotifications,
  notificationSupport,
  shouldNotify,
  type NotificationSupport,
} from '@/lib/notifications'

/**
 * The pure half of R6 Step 1.7: attention→notify transition mapping, the off-by-default
 * preference, and the enabled/hidden/permission gate. The impure sliver (constructing the
 * `Notification`, the cache subscription) is pinned in components/run-notifications.test.tsx.
 */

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

afterEach(() => vi.unstubAllGlobals())

describe('normalizeNotifications (the ui-state `notifications` key)', () => {
  it('is OFF by default — an absent key, and the exported default, both say so', () => {
    expect(DEFAULT_NOTIFICATIONS).toEqual({ enabled: false })
    expect(normalizeNotifications(undefined)).toEqual({ enabled: false })
    expect(normalizeNotifications({})).toEqual({ enabled: false })
  })

  it('only the literal true enables', () => {
    expect(normalizeNotifications({ enabled: true })).toEqual({ enabled: true })
    // The server schema is a passthrough, so any shape can come back — none of these count.
    for (const raw of [{ enabled: 'true' }, { enabled: 1 }, { enabled: null }, 'yes', 42, []]) {
      expect(normalizeNotifications(raw)).toEqual({ enabled: false })
    }
  })
})

describe('diffRunTransitions (attention → notify mapping)', () => {
  const seen = (entries: Array<[string, RunStatus]>) => new Map<string, RunStatus>(entries)

  it('a run ENTERING review/failed notifies — the spec set, via wantsAttention', () => {
    for (const status of ['review', 'failed'] as const) {
      const { entering } = diffRunTransitions(seen([['r1', 'running']]), [run({ status })])
      expect(entering.map((r) => r.id)).toEqual(['r1'])
    }
    // A turn-end park reported to its manager: it is off, and notifies nothing.
    expect(diffRunTransitions(seen([['r1', 'running']]), [run({ status: 'waiting' })]).entering).toEqual([])
  })

  it('the entering set IS wantsAttention — never a second status list', () => {
    const all: readonly RunStatus[] = ['queued', 'running', 'waiting', 'review', 'done', 'failed', 'cancelled']
    for (const status of all) {
      const record = run({ status })
      const { entering } = diffRunTransitions(seen([['r1', 'queued']]), [record])
      // status change from 'queued' in every case except 'queued' itself; notify iff attention.
      expect(entering.includes(record)).toBe(status !== 'queued' && wantsAttention(record))
    }
  })

  it('first sight never notifies, whatever the status — boot and reconnect seed silently', () => {
    const { entering, statuses } = diffRunTransitions(new Map(), [
      run({ id: 'a', status: 'waiting' }),
      run({ id: 'b', status: 'failed' }),
    ])
    expect(entering).toEqual([])
    expect(statuses).toEqual(seen([['a', 'waiting'], ['b', 'failed']]))
  })

  it('an unchanged status never notifies — token ticks re-announce the same state', () => {
    const { entering } = diffRunTransitions(seen([['r1', 'waiting']]), [run({ status: 'waiting' })])
    expect(entering).toEqual([])
  })

  it('a transition BETWEEN attention states still notifies (waiting → failed is news)', () => {
    const { entering } = diffRunTransitions(seen([['r1', 'waiting']]), [run({ status: 'failed' })])
    expect(entering.map((r) => r.id)).toEqual(['r1'])
  })

  it('leaving attention notifies nothing (waiting → done)', () => {
    const { entering } = diffRunTransitions(seen([['r1', 'waiting']]), [run({ status: 'done' })])
    expect(entering).toEqual([])
  })

  it('entering monitoring never notifies — it is a running sub-state, not attention (#490)', () => {
    const monitoring = run({ status: 'running', activity: 'monitoring' })
    // From active running (no status change) and from waiting (leaving attention): neither notifies.
    expect(diffRunTransitions(seen([['r1', 'running']]), [monitoring]).entering).toEqual([])
    expect(diffRunTransitions(seen([['r1', 'waiting']]), [monitoring]).entering).toEqual([])
  })

  it('rebuilds the status map each observation, so deleted runs fall out', () => {
    const { statuses } = diffRunTransitions(seen([['gone', 'running'], ['r1', 'running']]), [
      run({ id: 'r1', status: 'running' }),
    ])
    expect(statuses.has('gone')).toBe(false)
  })

  it('an undefined list (cache never fetched) observes nothing', () => {
    const { entering, statuses } = diffRunTransitions(seen([['r1', 'running']]), undefined)
    expect(entering).toEqual([])
    expect(statuses.size).toBe(0)
  })
})

describe('shouldNotify (toggle gating + permission degradation)', () => {
  it('fires only with the toggle on, the tab hidden AND permission granted', () => {
    expect(shouldNotify({ enabled: true, hidden: true, permission: 'granted' })).toBe(true)
  })

  it('the toggle gates: off means silence even when everything else lines up', () => {
    expect(shouldNotify({ enabled: false, hidden: true, permission: 'granted' })).toBe(false)
  })

  it('a visible tab is silent — the pulsing dot already says it', () => {
    expect(shouldNotify({ enabled: true, hidden: false, permission: 'granted' })).toBe(false)
  })

  it('denied/default/unsupported permission all degrade to silence, never a throw', () => {
    for (const permission of ['denied', 'default', 'unsupported'] as NotificationSupport[]) {
      expect(shouldNotify({ enabled: true, hidden: true, permission })).toBe(false)
    }
  })
})

describe('notificationSupport', () => {
  it('answers unsupported when there is no Notification constructor at all', () => {
    vi.stubGlobal('Notification', undefined)
    expect(notificationSupport()).toBe('unsupported')
  })

  it('reads the constructor’s permission without calling anything', () => {
    for (const permission of ['granted', 'denied', 'default'] as const) {
      const N = vi.fn()
      ;(N as unknown as { permission: string }).permission = permission
      vi.stubGlobal('Notification', N)
      expect(notificationSupport()).toBe(permission)
      expect(N).not.toHaveBeenCalled()
    }
  })

  it('coerces an unknown permission value to default', () => {
    const N = vi.fn()
    ;(N as unknown as { permission: string }).permission = 'prompt-with-chooser'
    vi.stubGlobal('Notification', N)
    expect(notificationSupport()).toBe('default')
  })
})

describe('describeRunNotification', () => {
  it('titles with the display title (#389: titleSummary ?? title) and bodies with the attention label', () => {
    expect(describeRunNotification(run({ status: 'review' }))).toEqual({
      title: 'Normalize the agent-event protocol',
      body: 'Task needs review',
      tag: 'cezar-run-r1',
      path: '/p/default/tasks/r1',
    })
    expect(
      describeRunNotification(run({ status: 'review', titleSummary: 'Protocol cleanup' })).title,
    ).toBe('Protocol cleanup')
    expect(describeRunNotification(run({ status: 'failed' })).body).toBe('Task failed')
  })

  it('tags stay stable per run, so a later transition replaces rather than piles up', () => {
    const a = describeRunNotification(run({ status: 'waiting' }))
    const b = describeRunNotification(run({ status: 'failed' }))
    expect(a.tag).toBe(b.tag)
  })
})

describe('diffManagerAttention', () => {
  const manager = (overrides: Partial<ManagerSummary>) => managerFixture(overrides)

  it('records silently on first sight', () => {
    const { entering, counts } = diffManagerAttention(null, [manager({ important: 3 })])
    expect(entering).toEqual([])
    expect(counts.get('global')).toBe(3)
  })

  it('fires when the count rises, not when it falls or holds', () => {
    const before = new Map([['global', 1]])
    expect(diffManagerAttention(before, [manager({ unread: 2 })]).entering).toHaveLength(0)
    expect(diffManagerAttention(before, [manager({ unread: 2, important: 2 })]).entering).toHaveLength(1)
    expect(diffManagerAttention(before, [manager({ pendingActions: 2 })]).entering).toHaveLength(1)
    expect(diffManagerAttention(before, [manager({ unread: 1 })]).entering).toHaveLength(0)
    expect(diffManagerAttention(before, [manager({})]).entering).toHaveLength(0)
    expect(diffManagerAttention(before, [manager({ important: 2, notify: false })]).entering).toHaveLength(0)
  })

  it('counts a manager born since from zero', () => {
    expect(diffManagerAttention(new Map(), [manager({ id: 'new', important: 1 })]).entering).toHaveLength(1)
  })
})

describe('describeManagerNotification', () => {
  it('leads with an approval, then the preview', () => {
    expect(describeManagerNotification(managerFixture({ pendingActions: 1, preview: 'x' }))).toEqual({
      title: 'Global Manager',
      body: 'Needs your approval',
      tag: 'cezar-manager-global',
      path: '/manager/global',
    })
    expect(describeManagerNotification(managerFixture({ preview: 'Inbox at zero' })).body).toBe('Inbox at zero')
    expect(describeManagerNotification(managerFixture()).body).toBe('New message')
  })
})

it('silences fallback selection and notifies once only if selection ends in failure', () => {
  const pending = run({ status: 'queued', fallbackEpisode: { pending: true, attempted: ['claude:default'] } })
  const selection = diffRunTransitions(new Map([['r1', 'running']]), [pending])
  expect(selection.entering).toEqual([])
  expect(diffRunTransitions(selection.statuses, [run({ status: 'running' })]).entering).toEqual([])
  const failed = run({ status: 'failed', fallbackEpisode: { attempted: ['claude:default'], done: true } })
  const stopped = diffRunTransitions(selection.statuses, [failed])
  expect(stopped.entering).toEqual([failed])
  expect(diffRunTransitions(stopped.statuses, [failed]).entering).toEqual([])
})
