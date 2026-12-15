import { describe, expect, it } from 'vitest';
import type { RunRecord } from '../runs/store.ts';
import { automationInFlightRun, automationWork, launchingAutomationId, pausedAutomationHold, pauseHoldsDispatch, queuedToCancel } from './paused-work.ts';
import type { AutomationDefinition } from './types.ts';

const at = '2026-11-04T15:00:00.000Z';
const trigger = (automationId: string, kind: 'schedule' | 'catch-up' | 'manual' = 'schedule') =>
  ({ automationId, automationRevision: 1, receiptId: `r-${automationId}`, trigger: kind, occurrenceAt: at });

function run(id: string, extra: Partial<RunRecord> = {}): RunRecord {
  return { id, title: `task ${id}`, workflow: '(planned)', task: 't', status: 'queued', createdAt: at, steps: [], ...extra } as RunRecord;
}

describe('paused automation work (#1980)', () => {
  it('attributes schedule, GitHub and tracker launches, never a by-hand Run now', () => {
    expect(launchingAutomationId(run('a', { automationTrigger: trigger('s') }))).toBe('s');
    expect(launchingAutomationId(run('b', { automationTrigger: trigger('s', 'catch-up') }))).toBe('s');
    expect(launchingAutomationId(run('c', { automationTrigger: trigger('s', 'manual') }))).toBeUndefined();
    expect(launchingAutomationId(run('d', { automation: { automationId: 'g', automationRevision: 1, receiptId: 'r', event: 'pull_request', githubUrl: 'https://github.com/o/r/pull/1' } }))).toBe('g');
    expect(launchingAutomationId(run('e', { automationTracker: { automationId: 't', automationRevision: 1, receiptId: 'r', provider: 'jira', key: 'K-1', url: 'https://x.atlassian.net/browse/K-1' } }))).toBe('t');
    expect(launchingAutomationId(run('f'))).toBeUndefined();
  });

  const runs = [
    run('root', { status: 'running', automationTrigger: trigger('s'), dispatch: { rootRunId: 'root' } }),
    run('fresh', { dispatch: { rootRunId: 'root', parentRunId: 'root' } }),
    run('resume', { dispatch: { rootRunId: 'root', parentRunId: 'root' }, steps: [{ id: 'task', name: 'Task', status: 'done', sessionId: 'sess' }] as RunRecord['steps'] }),
    run('kid', { status: 'waiting', dispatch: { rootRunId: 'root', parentRunId: 'resume' } }),
    run('done', { status: 'cancelled', dispatch: { rootRunId: 'root', parentRunId: 'root' } }),
    run('queued-root', { automationTrigger: trigger('s') }),
    run('by-hand', { automationTrigger: trigger('s', 'manual') }),
    run('other', { automationTrigger: trigger('x') }),
  ];

  it('splits a tree into never-started and continuation queued work, and active work', () => {
    const work = automationWork(runs, 's');
    expect(work.queued).toEqual([
      { id: 'fresh', title: 'task fresh', status: 'queued', rootRunId: 'root', kind: 'never-started' },
      { id: 'resume', title: 'task resume', status: 'queued', rootRunId: 'root', kind: 'continuation' },
      { id: 'queued-root', title: 'task queued-root', status: 'queued', kind: 'never-started' },
    ]);
    expect(work.active.map((r) => r.id)).toEqual(['root', 'kid']);
    expect(automationWork(runs, 'nobody')).toEqual({ queued: [], active: [] });
  });

  it('keeps a queued parent whose children still run — cancelling it would stop them', () => {
    expect(queuedToCancel(runs, 's')).toEqual({ cancel: ['fresh', 'queued-root'], keep: ['resume'] });
  });

  it('holds dispatch anywhere in a paused tree, and only there', () => {
    const paused = (id: string) => id === 's';
    for (const id of ['root', 'kid', 'queued-root']) expect(pausedAutomationHold(runs, runs.find((r) => r.id === id)!, paused)).toMatch(/paused/);
    expect(pausedAutomationHold(runs, runs.find((r) => r.id === 'kid')!, () => false)).toBeUndefined();
    expect(pausedAutomationHold(runs, runs.find((r) => r.id === 'by-hand')!, paused)).toBeUndefined();
    expect(pausedAutomationHold(runs, runs.find((r) => r.id === 'other')!, paused)).toBeUndefined();
  });

  it('holds dispatch only for a pause the user chose, not a retired once or a scheduled task', () => {
    const base = { id: 's', name: 'n', revision: 2, createdAt: at, updatedAt: at, kind: 'schedule', task: { prompt: 'p' } };
    const def = (extra: object) => ({ ...base, ...extra }) as unknown as AutomationDefinition;
    expect(pauseHoldsDispatch(def({ enabled: false, schedule: { type: 'daily', hour: 4, minute: 0 } }))).toBe(true);
    expect(pauseHoldsDispatch(def({ enabled: true, schedule: { type: 'daily', hour: 4, minute: 0 } }))).toBe(false);
    expect(pauseHoldsDispatch(def({ enabled: false, schedule: { type: 'once', at: '2026-11-05T22:00:00' } }))).toBe(false);
    expect(pauseHoldsDispatch(def({ enabled: false, schedule: { type: 'daily', hour: 4, minute: 0 }, deferredStart: { creationKey: 'k' } }))).toBe(false);
    expect(pauseHoldsDispatch(def({ enabled: false, kind: 'github', events: ['issue.opened'] }))).toBe(true);
    expect(pauseHoldsDispatch(undefined)).toBe(false);
  });
});

describe('automationInFlightRun', () => {
  it('finds the newest queued or running run of the automation, by-hand runs included, never a waiting one', () => {
    const later = '2026-11-04T16:00:00.000Z';
    expect(automationInFlightRun([run('a', { status: 'queued', automationTrigger: trigger('auto') })], 'auto')).toMatchObject({ runId: 'a', status: 'queued', occurrenceAt: at });
    expect(automationInFlightRun([run('a', { status: 'queued', automationTrigger: trigger('auto') })], 'other')).toBeUndefined();
    expect(automationInFlightRun([run('b', { status: 'running', automationTrigger: trigger('auto', 'manual') })], 'auto')).toMatchObject({ runId: 'b', trigger: 'manual' });
    expect(automationInFlightRun([run('c', { status: 'waiting', automationTrigger: trigger('auto') })], 'auto')).toBeUndefined();
    expect(automationInFlightRun([run('d', { status: 'review', automationTrigger: trigger('auto') })], 'auto')).toBeUndefined();
    // A fresh run mid-turn has a session and still holds the schedule…
    const fresh = [{ id: 'task', name: 'Task', status: 'running', sessionId: 'sess' }] as RunRecord['steps'];
    expect(automationInFlightRun([run('e', { status: 'running', automationTrigger: trigger('auto'), steps: fresh })], 'auto')).toMatchObject({ runId: 'e' });
    // …but a Continue of an old run never does, queued or running.
    const continued = [{ id: 'task', name: 'Task', status: 'done', sessionId: 'sess' }, { id: 'continue-1', name: 'Continue', status: 'running' }] as RunRecord['steps'];
    expect(automationInFlightRun([run('f', { status: 'running', automationTrigger: trigger('auto'), steps: continued })], 'auto')).toBeUndefined();
    expect(automationInFlightRun([run('g', { status: 'queued', automationTrigger: trigger('auto'), steps: [{ id: 'task', name: 'Task', status: 'done', sessionId: 'sess' }] as RunRecord['steps'] })], 'auto')).toBeUndefined();
    expect(automationInFlightRun([
      run('old', { status: 'running', automationTrigger: trigger('auto') }),
      run('new', { status: 'running', automationTrigger: { ...trigger('auto'), occurrenceAt: later } }),
    ], 'auto')).toMatchObject({ runId: 'new', occurrenceAt: later });
  });
});
