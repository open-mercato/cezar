import type { QueueWaitReason } from '@open-mercato/cezar-api-client'
/** The zone is always named (spec 2026-10-07 § times): the server's when known, else the browser's. */
export function queueWaitLabel(reason: QueueWaitReason | undefined, timeZone?: string): string | undefined {
  if (!reason) return undefined
  if (reason.kind === 'account-resume') return "Waiting for this account's automatic resume"
  if (reason.kind === 'account-busy') return 'Waiting for a free account: every account its manager may use is busy'
  // Machine-wide caps (spec 2026-12-04-machine-resource-caps).
  if (reason.kind === 'worktree-slot') return `Waiting for a worktree slot: ${reason.limit} active on this computer`
  if (reason.kind === 'heavy-slot') return `Waiting for a heavy-run slot: ${reason.limit} at a time on this computer`
  if (reason.kind === 'api-key-hold') {
    if (reason.reason === 'no-credit') return 'API account needs credit. Add credit, then recheck in Settings → Agent accounts.'
    if (reason.reason === 'key-rejected') return 'API key was rejected. Replace it in Settings → Agent accounts.'
    return 'API account is signed out. Reconnect it in Settings → Agent accounts.'
  }
  timeZone ??= reason.timeZone
  const until = new Date(reason.until)
  const time = timeZone
    ? `${until.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone })} · ${timeZone}`
    : until.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' })
  if (reason.anyAccount) return `Waiting for limits on every allowed account · resumes ${time}`
  if (reason.othersBusy) return `Waiting for usage limit reset · ${time}, or a busy allowed account to free up`
  return `Waiting for usage limit reset · ${time}`
}
