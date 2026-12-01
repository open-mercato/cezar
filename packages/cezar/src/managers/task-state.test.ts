import { describe, expect, it } from 'vitest';
import { deriveTaskState, TASK_STATES, TASK_STATE_META } from '@open-mercato/cezar-contract';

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
    expect(deriveTaskState({ status: 'done' })).toBe('done');
    expect(deriveTaskState({ status: 'failed' })).toBe('failed');
    expect(deriveTaskState({ status: 'cancelled' })).toBe('cancelled');
  });

  it('treats closed after inactivity as closed_after_inactivity, never failed', () => {
    const at = '2026-11-20T10:00:00.000Z';
    expect(deriveTaskState({ status: 'waiting', idleClosedAt: at })).toBe('closed_after_inactivity');
    expect(deriveTaskState({ status: 'failed', idleClosedAt: at })).toBe('closed_after_inactivity');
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
});
