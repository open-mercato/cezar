import { describe, expect, it } from 'vitest'
import { queueWaitAction, queueWaitLabel, queueWaitShort } from './queue-wait-label'

const reason = { kind: 'usage-reset' as const, until: '2099-01-01T17:30:00Z' }

it('names the server time zone when it is known', () => {
  expect(queueWaitLabel(reason, 'Europe/Warsaw')).toBe('Waiting for usage limit reset · 18:30 · Europe/Warsaw')
})

it('says when a task resumes once every account it may move to is out of limits', () => {
  expect(queueWaitLabel({ ...reason, anyAccount: true }, 'Europe/Warsaw'))
    .toBe('Waiting for limits on every allowed account · resumes 18:30 · Europe/Warsaw')
})

it('does not call a merely busy allowed account limited', () => {
  expect(queueWaitLabel({ ...reason, othersBusy: true }, 'Europe/Warsaw'))
    .toBe('Waiting for usage limit reset · 18:30 · Europe/Warsaw, or a busy allowed account to free up')
})

it('names the browser zone when the server zone is unknown', () => {
  const label = queueWaitLabel(reason)!
  const zone = new Date(reason.until).toLocaleTimeString([], { timeZoneName: 'short' }).split(' ').pop()!
  expect(label.endsWith(zone)).toBe(true)
})

it('keeps the account-resume wording and passes no reason through', () => {
  expect(queueWaitLabel({ kind: 'account-resume' })).toBe("Waiting for this account's automatic resume")
  expect(queueWaitLabel(undefined)).toBeUndefined()
})

it('uses the server zone carried with a reset reason at both default call sites', () => {
  expect(queueWaitLabel({ ...reason, timeZone: 'Europe/Warsaw' })).toBe('Waiting for usage limit reset · 18:30 · Europe/Warsaw')
})

it('names the wait for a free account (spec 2026-11-25-manager-task-routing)', () => {
  expect(queueWaitLabel({ kind: 'account-busy' })).toBe('Waiting for a free account: every account its manager may use is busy')
})

it('names the machine-wide worktree and heavy-run waits (spec 2026-12-04-machine-resource-caps)', () => {
  expect(queueWaitLabel({ kind: 'worktree-slot', limit: 6 })).toBe('Waiting for a worktree slot: 6 active on this computer')
  expect(queueWaitLabel({ kind: 'heavy-slot', limit: 2 })).toBe('Waiting for a heavy-run slot: 2 at a time on this computer')
})

it('gives an account recovery action for an API-key hold', () => {
  expect(queueWaitLabel({ kind: 'api-key-hold', reason: 'no-credit' })).toBe('API account needs credit. Add credit, then recheck in Settings → Agent accounts.')
  expect(queueWaitLabel({ kind: 'api-key-hold', reason: 'key-rejected' })).toBe('API key was rejected. Replace it in Settings → Agent accounts.')
})

describe('queueWaitShort / queueWaitAction', () => {
  it('names each wait in a few words, and the one action that can lift it', () => {
    const cases: Array<[Parameters<typeof queueWaitShort>[0], string, ReturnType<typeof queueWaitAction>]> = [
      [undefined, 'starting soon', 'start-now'],
      [{ kind: 'parallel-slot', running: 4, limit: 4, scope: 'workspace' }, '4/4 slots busy', 'start-now'],
      [{ kind: 'worktree-slot', limit: 2 }, '2/2 worktrees open', 'start-now'],
      [{ kind: 'restart-pending' }, 'restart pending', undefined],
      [{ kind: 'account-resume' }, 'account resuming', undefined],
      [{ kind: 'account-busy' }, 'every account busy', 'accounts'],
      [{ kind: 'api-key-hold', reason: 'no-credit' }, 'API account needs credit', 'accounts'],
      [{ kind: 'usage-reset', until: '2026-12-14T15:40:00.000Z', timeZone: 'UTC' }, 'account at limit · resets 15:40', 'accounts'],
      [{ kind: 'usage-reset', until: '2026-12-14T15:40:00.000Z', timeZone: 'UTC', anyAccount: true }, 'accounts at limit · resets 15:40', 'accounts'],
    ]
    for (const [reason, short, action] of cases) {
      expect(queueWaitShort(reason)).toBe(short)
      expect(queueWaitAction(reason)).toBe(action)
    }
  })

  it('a full slot cap says how many run and where', () => {
    expect(queueWaitLabel({ kind: 'parallel-slot', running: 2, limit: 2, scope: 'project' })).toBe('Waiting for a free agent slot: 2 of 2 running in this project')
  })
})
