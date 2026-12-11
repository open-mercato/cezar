import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunStore } from '../runs/store.ts';
import { GoalsStore } from './goals-store.ts';
import { createGoalRunWatch } from './goal-run-watch.ts';

describe('goal-run watch: a linked run settling re-announces its goal (live checklist auto-tick)', () => {
  let home: string;
  let prevHome: string | undefined;
  let runs: RunStore;
  let goals: GoalsStore;
  let emitted: string[];
  let watch: ReturnType<typeof createGoalRunWatch>;

  beforeEach(() => {
    vi.useFakeTimers();
    home = mkdtempSync(join(tmpdir(), 'cez-goal-run-watch-'));
    prevHome = process.env.CEZ_HOME;
    process.env.CEZ_HOME = home;
    goals = new GoalsStore(() => {});
    runs = RunStore.open(join(home, 'project', '.ai', 'cezar'));
    emitted = [];
    watch = createGoalRunWatch({
      managerIds: () => ['m1', 'm2'],
      goals: (managerId) => goals.list(managerId),
      emit: (managerId) => emitted.push(managerId),
      debounceMs: 50,
    });
    runs.on('run', (run) => watch.onRun('p1', run));
  });

  afterEach(() => {
    watch.dispose();
    vi.useRealTimers();
    if (prevHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
  });

  it('emits once per burst when a checklist-linked run settles and later sees its PR merged', () => {
    const run = runs.createRun({ title: 'Fix it', workflow: 'quick-task', task: 'fix', steps: [] });
    const goal = goals.create('m1', { title: 'Ship it' }, '2026-12-01T10:00:00Z');
    goals.addChecklistItem('m1', goal.id, { title: 'Fix the bug', task: { projectId: 'p1', runId: run.id } }, '2026-12-01T10:01:00Z');
    runs.updateRun(run.id, { status: 'running' });
    // Same state again, a token tick: publish only on change.
    runs.updateRun(run.id, { costUsd: 0.1 });
    runs.updateRun(run.id, { status: 'done', finishedAt: '2026-12-01T10:05:00Z', pullRequestUrl: 'https://github.com/o/r/pull/7' });
    vi.advanceTimersByTime(60);
    expect(emitted).toEqual(['m1']);

    runs.updateRun(run.id, { costUsd: 0.2 });
    vi.advanceTimersByTime(60);
    expect(emitted).toEqual(['m1']);

    runs.updateRun(run.id, { prEnded: { number: 7, state: 'merged', at: '2026-12-01T11:00:00Z' } });
    vi.advanceTimersByTime(60);
    expect(emitted).toEqual(['m1', 'm1']);
  });

  it('announces a goal that lists the run in its tasks, and stays quiet for an unlinked run', () => {
    const linked = runs.createRun({ title: 'Linked', workflow: 'quick-task', task: 'a', steps: [] });
    const other = runs.createRun({ title: 'Other', workflow: 'quick-task', task: 'b', steps: [] });
    const goal = goals.create('m2', { title: 'Grow' }, '2026-12-01T10:00:00Z');
    goals.linkTask('m2', goal.id, { projectId: 'p1', runId: linked.id }, '2026-12-01T10:01:00Z');
    runs.updateRun(other.id, { status: 'done', finishedAt: '2026-12-01T10:05:00Z' });
    vi.advanceTimersByTime(60);
    expect(emitted).toEqual([]);
    runs.updateRun(linked.id, { status: 'done', finishedAt: '2026-12-01T10:05:00Z' });
    vi.advanceTimersByTime(60);
    expect(emitted).toEqual(['m2']);
  });

  it('announces a linked automation as soon as its queued run gets provenance', () => {
    const goal = goals.create('m1', { title: 'Review requests', kind: 'ongoing' }, '2026-12-01T10:00:00Z');
    goals.linkRoutine('m1', goal.id, { kind: 'automation', projectId: 'p1', automationId: 'review-requests' }, '2026-12-01T10:01:00Z');
    const run = runs.createRun({ title: 'Review PR 42', workflow: 'review-pr', task: 'Review PR 42', steps: [] });
    runs.updateRun(run.id, {
      status: 'queued',
      automation: { automationId: 'review-requests', automationRevision: 1, receiptId: 'launch', event: 'pull_request.review_requested', githubUrl: 'https://github.com/example/sample/pull/42' },
    });
    vi.advanceTimersByTime(60);
    expect(emitted).toEqual(['m1']);

    runs.updateRun(run.id, { status: 'running' });
    vi.advanceTimersByTime(60);
    expect(emitted).toEqual(['m1', 'm1']);
  });
});
