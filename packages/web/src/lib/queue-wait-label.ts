import type { QueueWaitReason } from '@open-mercato/cezar-api-client'

function resetTime(until: string, timeZone: string | undefined): string {
  const at = new Date(until)
  return timeZone
    ? at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone })
    : at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** The zone is always named (spec 2026-10-07 § times): the server's when known, else the browser's. */
export function queueWaitLabel(reason: QueueWaitReason | undefined, timeZone?: string): string | undefined {
  if (!reason) return undefined
  if (reason.kind === 'account-resume') return "Waiting for this account's automatic resume"
  if (reason.kind === 'account-busy') return 'Waiting for a free account: every account its manager may use is busy'
  // Machine-wide caps (spec 2026-12-04-machine-resource-caps).
  if (reason.kind === 'worktree-slot') return `Waiting for a worktree slot: ${reason.limit} active on this computer`
  if (reason.kind === 'heavy-slot') return `Waiting for a heavy-run slot: ${reason.limit} at a time on this computer`
  if (reason.kind === 'parallel-slot') {
    return `Waiting for a free agent slot: ${reason.running} of ${reason.limit} running ${reason.scope === 'project' ? 'in this project' : 'across projects'}`
  }
  if (reason.kind === 'restart-pending') return 'Held for a pending restart: starts once cezar restarts'
  if (reason.kind === 'api-key-hold') {
    if (reason.reason === 'no-credit') return 'API account needs credit. Add credit, then recheck in Settings → Agent accounts.'
    if (reason.reason === 'key-rejected') return 'API key was rejected. Replace it in Settings → Agent accounts.'
    return 'API account is signed out. Reconnect it in Settings → Agent accounts.'
  }
  timeZone ??= reason.timeZone
  const time = timeZone
    ? `${resetTime(reason.until, timeZone)} · ${timeZone}`
    : new Date(reason.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' })
  if (reason.anyAccount) return `Waiting for limits on every allowed account · resumes ${time}`
  if (reason.othersBusy) return `Waiting for usage limit reset · ${time}, or a busy allowed account to free up`
  return `Waiting for usage limit reset · ${time}`
}

/**
 * The few words after "Queued ·" wherever a queued task shows (footer, chips, rows, routine cards).
 * No reason yet means the engine has not swept it: it is about to start.
 */
export function queueWaitShort(reason: QueueWaitReason | undefined, timeZone?: string): string {
  if (!reason) return 'starting soon'
  switch (reason.kind) {
    case 'parallel-slot': return `${reason.running}/${reason.limit} slots busy`
    case 'worktree-slot': return `${reason.limit}/${reason.limit} worktrees open`
    case 'heavy-slot': return `${reason.limit}/${reason.limit} heavy runs busy`
    case 'restart-pending': return 'restart pending'
    case 'account-resume': return 'account resuming'
    case 'account-busy': return 'every account busy'
    case 'api-key-hold':
      return reason.reason === 'no-credit' ? 'API account needs credit' : reason.reason === 'key-rejected' ? 'API key rejected' : 'API account signed out'
    case 'usage-reset':
      return `${reason.anyAccount ? 'accounts' : 'account'} at limit · resets ${resetTime(reason.until, timeZone ?? reason.timeZone)}`
  }
}

/** What can lift this wait from the user's side, if anything: Start now goes over a soft cap; an
 *  account wait is the user's to fix in Agent accounts; a restart or resume needs nothing. */
export function queueWaitAction(reason: QueueWaitReason | undefined): 'start-now' | 'accounts' | undefined {
  if (!reason || reason.kind === 'parallel-slot' || reason.kind === 'worktree-slot') return 'start-now'
  if (reason.kind === 'usage-reset' || reason.kind === 'account-busy' || reason.kind === 'api-key-hold') return 'accounts'
  return undefined
}
