import type { RunRecord } from '@open-mercato/cezar-api-client'
import { deriveAttention, type AttentionInput } from '@/lib/attention'
import { isRunActive } from '@/lib/run-status'

/** Archiving reclaims the task's worktree (spec 2026-11-19-worktree-disk-usage §2): one line the
 *  Archive controls share so the cockpit says it the same way everywhere. */
export const ARCHIVE_FREES_WORKTREE = 'Frees its worktree on disk; the branch is kept and Continue restores it'

/** Archiving an active task lets it finish in the background and reclaims its worktree once it settles. */
export const ARCHIVE_ACTIVE_IN_BACKGROUND = 'Keeps running in the background; frees its worktree once finished'

/** The live status label shown on an active task's Archive control (e.g. `running`, `monitoring`),
 *  or undefined when the run is already settled. */
export function activeArchiveStatus(run: Pick<RunRecord, 'status'> & Partial<AttentionInput>): string | undefined {
  if (!isRunActive(run.status)) return undefined
  return deriveAttention(run).label
}

/** The Archive action's button/menu label — names the live status while the task is still active. */
export function archiveActionLabel(run: Pick<RunRecord, 'status' | 'archived'> & Partial<AttentionInput>): string {
  if (run.archived) return 'Unarchive'
  const active = activeArchiveStatus(run)
  return active ? `Archive (${active})` : 'Archive'
}

/** The Archive hint, plus the archived-task lifetime when the project's is known (0 = never). */
export function archiveDetail(deleteDays?: number, active = false): string {
  const base = active ? ARCHIVE_ACTIVE_IN_BACKGROUND : ARCHIVE_FREES_WORKTREE
  if (!deleteDays) return base
  return `${base}. Deleted after ${deleteDays} day${deleteDays === 1 ? '' : 's'} archived`
}

/** Tooltip for the row-level Archive / Unarchive icon button. */
export function archiveToggleTooltip(archived: boolean, activeStatus?: string): string {
  if (archived) return 'Move back to the active list'
  if (activeStatus) return `Archive (${activeStatus}) — keeps running in the background; frees its worktree once finished`
  return 'Move to the archived list and free its worktree (branch kept)'
}
