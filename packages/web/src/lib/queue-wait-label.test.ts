import { expect, it } from 'vitest'
import { queueWaitLabel } from './queue-wait-label'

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
