import { describe, expect, it } from 'vitest';
import { deriveTaskState, isOffPark, supersedingPrEnd, taskStateText, TASK_STATES, TASK_STATE_META } from '@open-mercato/cezar-contract';

describe('deriveTaskState', () => {
  it('exposes metadata for all 7 canonical task states', () => {
    expect(TASK_STATES).toEqual([
      'queued',
      'in_progress',
      'waiting_on_you',
      'done',
      'failed',
      'cancelled',
      'closed_after_inactivity',
    ]);
    for (const state of TASK_STATES) {
      expect(TASK_STATE_META[state].label).toBeTruthy();
      expect(TASK_STATE_META[state].description).toBeTruthy();
    }
  });

  it('maps basic run statuses', () => {
    expect(deriveTaskState({ status: 'queued' })).toBe('queued');
    expect(deriveTaskState({ status: 'running' })).toBe('in_progress');
    expect(deriveTaskState({ status: 'running', activity: 'monitoring' })).toBe('in_progress');
    expect(deriveTaskState({ status: 'review' })).toBe('waiting_on_you');
    expect(deriveTaskState({ status: 'waiting' })).toBe('waiting_on_you');
    // A turn-end park its manager took is off, whatever it asked; a stamp from an earlier park is not.
    const since = '2026-12-02T10:00:00.000Z';
    expect(deriveTaskState({ status: 'waiting', waitingSince: since, parkReportedAt: since })).toBe('done');
    expect(isOffPark({ status: 'waiting', waitingSince: since, parkReportedAt: since })).toBe(true);
    expect(isOffPark({ status: 'waiting', waitingSince: since, parkReportedAt: '2026-12-01T10:00:00.000Z' })).toBe(false);
    expect(isOffPark({ status: 'waiting' })).toBe(false);
    expect(isOffPark({ status: 'waiting', waitingSince: since, parkReportedAt: since, parked: { kind: 'auth' } })).toBe(false);
    expect(deriveTaskState({ status: 'done' })).toBe('done');
    expect(deriveTaskState({ status: 'failed' })).toBe('failed');
    expect(deriveTaskState({ status: 'cancelled' })).toBe('cancelled');
  });

  it('treats closed after inactivity as closed_after_inactivity, never failed', () => {
    const at = '2026-11-20T10:00:00.000Z';
    expect(deriveTaskState({ status: 'waiting', idleClosedAt: at })).toBe('closed_after_inactivity');
    expect(deriveTaskState({ status: 'failed', idleClosedAt: at })).toBe('closed_after_inactivity');
  });

  it('keeps a reaped wait waiting on you until it has been quiet for 7 days (prototype idle-close)', () => {
    const now = Date.parse('2026-12-02T12:00:00Z');
    const run = (days: number) => ({ status: 'waiting' as const, waitingSince: new Date(now - days * 86_400_000).toISOString(), idleClosedAt: new Date(now - days * 86_400_000 + 900_000).toISOString() });
    expect(deriveTaskState(run(1), { now })).toBe('waiting_on_you');
    expect(deriveTaskState(run(6.9), { now })).toBe('waiting_on_you');
    expect(deriveTaskState(run(7), { now })).toBe('closed_after_inactivity');
    expect(taskStateText('closed_after_inactivity', run(8))).toBe('Closed after 7 days · write to reopen it');
  });

  it('surfaces unanswered questions and auth sign-in as waiting_on_you', () => {
    const at = '2026-11-20T10:00:00.000Z';
    expect(deriveTaskState({ status: 'failed', awaitingAnswerSince: at })).toBe('waiting_on_you');
    expect(deriveTaskState({ status: 'failed', awaitingAnswerSince: at, idleClosedAt: at })).toBe('waiting_on_you');
    expect(deriveTaskState({ status: 'waiting', idleClosedAt: at }, { hasOpenQuestion: true })).toBe('waiting_on_you');
    expect(deriveTaskState({ status: 'done' }, { hasOpenQuestion: true })).toBe('waiting_on_you');
    expect(deriveTaskState({ status: 'waiting', idleClosedAt: at, parked: { kind: 'auth' } })).toBe('waiting_on_you');
    expect(deriveTaskState({ status: 'failed', parked: { kind: 'auth' } })).toBe('waiting_on_you');
  });

  it('treats auto-resuming usage-limit runs and restoring worktrees as in_progress', () => {
    expect(deriveTaskState({ status: 'failed', autoResumeAt: '2026-12-01T18:00:00.000Z' })).toBe('in_progress');
    expect(
      deriveTaskState({
        status: 'waiting',
        worktreeLifecycle: { operation: 'restore', phase: 'running' },
      }),
    ).toBe('in_progress');
  });
  it('surfaces a worktree setup or cleanup that needs attention as waiting on you, like the Classic lists', () => {
    const cleanupFailed = { worktreeLifecycle: { phase: 'cleanup', needsAttention: true } };
    expect(deriveTaskState({ status: 'done', ...cleanupFailed })).toBe('waiting_on_you');
    expect(deriveTaskState({ status: 'cancelled', ...cleanupFailed })).toBe('waiting_on_you');
    expect(deriveTaskState({ status: 'waiting', idleClosedAt: '2026-11-25T10:00:00Z', worktreeLifecycle: { phase: 'setup', needsAttention: true } })).toBe('waiting_on_you');
    expect(deriveTaskState({ status: 'done', worktreeLifecycle: { phase: 'cleanup', needsAttention: false } })).toBe('done');
  });

  describe('a merged or closed PR of its own', () => {
    const asked = '2026-10-14T10:00:00.000Z';
    const merged = { number: 17, state: 'merged' as const, at: '2026-12-02T09:00:00.000Z' };

    it('beats a stale open question, review or ask: the task is done', () => {
      expect(deriveTaskState({ status: 'waiting', waitingSince: asked, prEnded: merged })).toBe('done');
      expect(deriveTaskState({ status: 'waiting', waitingSince: asked, prEnded: merged }, { hasOpenQuestion: true })).toBe('done');
      expect(deriveTaskState({ status: 'failed', awaitingAnswerSince: asked, prEnded: merged })).toBe('done');
      expect(deriveTaskState({ status: 'review', finishedAt: asked, prEnded: { ...merged, state: 'closed' } })).toBe('done');
      expect(deriveTaskState({ status: 'failed', prEnded: merged })).toBe('done');
      expect(supersedingPrEnd({ status: 'waiting', waitingSince: asked, prEnded: merged })).toEqual({ number: 17, state: 'merged' });
    });

    it('leaves a wait that began after the PR ended, and working or cancelled runs, alone', () => {
      const later = '2026-12-02T10:00:00.000Z';
      expect(deriveTaskState({ status: 'waiting', waitingSince: later, prEnded: merged, parked: { kind: 'auth' } })).toBe('waiting_on_you');
      expect(deriveTaskState({ status: 'running', prEnded: merged })).toBe('in_progress');
      expect(deriveTaskState({ status: 'queued', prEnded: merged })).toBe('queued');
      expect(deriveTaskState({ status: 'cancelled', prEnded: merged })).toBe('cancelled');
      expect(deriveTaskState({ status: 'waiting', waitingSince: asked, parked: { kind: 'auth' } })).toBe('waiting_on_you');
    });
  });
});
