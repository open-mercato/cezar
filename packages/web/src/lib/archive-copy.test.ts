import { describe, expect, it } from 'vitest'

import {
  ARCHIVE_ACTIVE_IN_BACKGROUND,
  ARCHIVE_FREES_WORKTREE,
  activeArchiveStatus,
  archiveActionLabel,
  archiveDetail,
  archiveToggleTooltip,
} from './archive-copy'

describe('archive-copy helpers', () => {
  it('returns the live status label only for active runs', () => {
    expect(activeArchiveStatus({ status: 'running' })).toBe('running')
    expect(activeArchiveStatus({ status: 'running', activity: 'monitoring' })).toBe('monitoring')
    expect(activeArchiveStatus({ status: 'queued' })).toBe('queued')
    expect(activeArchiveStatus({ status: 'waiting' })).toBe('needs you')
    expect(activeArchiveStatus({ status: 'review' })).toBeUndefined()
    expect(activeArchiveStatus({ status: 'done' })).toBeUndefined()
    expect(activeArchiveStatus({ status: 'failed' })).toBeUndefined()
    expect(activeArchiveStatus({ status: 'cancelled' })).toBeUndefined()
  })

  it('formats Archive (<status>) for active runs and Unarchive when archived', () => {
    expect(archiveActionLabel({ status: 'running', archived: false })).toBe('Archive (running)')
    expect(archiveActionLabel({ status: 'running', activity: 'monitoring', archived: false })).toBe('Archive (monitoring)')
    expect(archiveActionLabel({ status: 'queued', archived: false })).toBe('Archive (queued)')
    expect(archiveActionLabel({ status: 'done', archived: false })).toBe('Archive')
    expect(archiveActionLabel({ status: 'running', archived: true })).toBe('Unarchive')
  })

  it('uses background-run copy for active tasks and preserves archive lifetime copy', () => {
    expect(archiveDetail()).toBe(ARCHIVE_FREES_WORKTREE)
    expect(archiveDetail(90)).toBe(`${ARCHIVE_FREES_WORKTREE}. Deleted after 90 days archived`)
    expect(archiveDetail(undefined, true)).toBe(ARCHIVE_ACTIVE_IN_BACKGROUND)
    expect(archiveDetail(1, true)).toBe(`${ARCHIVE_ACTIVE_IN_BACKGROUND}. Deleted after 1 day archived`)
  })

  it('formats row-level archive toggle tooltips', () => {
    expect(archiveToggleTooltip(true, 'running')).toBe('Move back to the active list')
    expect(archiveToggleTooltip(false, 'monitoring')).toBe(
      'Archive (monitoring) — keeps running in the background; frees its worktree once finished',
    )
    expect(archiveToggleTooltip(false)).toBe('Move to the archived list and free its worktree (branch kept)')
  })
})
