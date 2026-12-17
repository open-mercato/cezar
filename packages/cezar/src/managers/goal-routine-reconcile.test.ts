import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Goal, Manager, RunRecord } from '@open-mercato/cezar-contract';
import { reportPrObservation } from '../server/forge/pr-closed.ts';
import { type GithubRepoRef, type readExactPrStatus } from '../server/forge/github.ts';
import { cachedGoalPrContext } from './goal-prs.ts';
import { createGoalRoutineReconciler } from './goal-routine-reconcile.ts';
import { createGoalRunWatch } from './goal-run-watch.ts';
import { goalRoutineReads } from './goal-routine-reads.ts';
import { GoalsStore } from './goals-store.ts';

const createdAt = '2026-12-01T10:00:00.000Z';
const endedAt = '2026-12-01T10:07:00.000Z';
const checkedAt = '2026-12-01T10:08:00.000Z';
const romePr = 'https://github.com/example/Rome/pull/16';
const bootPr = 'https://github.com/example/Boot/pull/16';
const manager: Manager = {
  id: 'm', name: 'Workspace', instructions: '', avatar: 0, projects: ['boot', 'rome'],
  cronMinutes: 0, jobs: [], createdAt, updatedAt: createdAt,
};
function routineRun(id: string, url?: string, patch: Partial<RunRecord> = {}): RunRecord {
  return {
    id, status: 'done', title: 'Work on PR 16', task: 'Review the changes', workflow: 'quick-task',
    archived: false, steps: [], tokensUsed: 0, createdAt, finishedAt: endedAt, prNumber: 16,
    ...(url ? { pullRequestUrl: url } : {}),
    ...patch,
  };
}

type Observation = NonNullable<ReturnType<typeof readExactPrStatus>>;
const stamp = (url: string, status: Observation['status'], title?: string): Observation => ({
  kind: 'pr', url, status, checkedAt: Date.now(), ...(title ? { title } : {}),
  ...(status === 'merged' || status === 'closed' ? { endedAt } : {}),
});

describe('routine PR reconciliation', () => {
  let home: string;
  let store: GoalsStore;
  let goal: Goal;
  let root: string;
  let runs: Map<string, Map<string, RunRecord>>;
  let reconciler: ReturnType<typeof createGoalRoutineReconciler>;
  const roots = () => new Map([['boot', join(root, 'boot')], ['rome', join(root, 'rome')]]);
  const answers = new Map<string, Observation>();
  const cache = new Map<string, Observation>();
  const key = (cwd: string, url: string) => `${cwd}/${url.toLowerCase()}`;
  const emit = vi.fn();
  const notify = vi.fn();
  const read = (cwd: string, pr: GithubRepoRef & { number: number }) =>
    cache.get(key(cwd, `https://${pr.host}/${pr.owner}/${pr.repo}/pull/${pr.number}`));
  const resolve = vi.fn(async (_cwd: string) => ({ host: 'github.com', owner: 'example', repo: 'Rome' }));
  const fetch = vi.fn(async (cwd: string, { prs }: { prs?: number[] }, repo?: GithubRepoRef) => {
    for (const number of prs ?? []) {
      const url = `https://${repo!.host}/${repo!.owner}/${repo!.repo}/pull/${number}`;
      const observation = answers.get(key(cwd, url));
      if (!observation) continue;
      cache.set(key(cwd, url), { ...observation, checkedAt: Date.now() });
      reportPrObservation(cwd, url);
    }
    const available = (prs ?? []).some((number) => read(cwd, { ...repo!, number }));
    return available
      ? { available: true as const, prs: {}, issues: {}, recheckAfterMs: 60_000 }
      : { available: false as const, reason: 'fixture unavailable', recheckAfterMs: 300_000 };
  });
  const makeReconciler = () => createGoalRoutineReconciler({
    store, managers: () => [manager], messages: () => [], enabled: () => true, emit, notify,
    sources: async (_manager, ids) => [...roots()].filter(([id]) => ids.has(id)).map(([projectId, cwd]) => ({
      projectId, dataDir: join(cwd, '.ai', 'cezar'), runs: [...(runs.get(projectId)?.values() ?? [])],
    })),
    forge: {
      fetch, read, resolve,
      forget: (cwd, pr) => { cache.delete(key(cwd, `https://${pr.host}/${pr.owner}/${pr.repo}/pull/${pr.number}`)); },
    },
  });
  const observe = (project: string, url: string, status: Observation['status'], title?: string) =>
    answers.set(key(roots().get(project)!, url), stamp(url, status, title));
  const link = (projectId: string, run: RunRecord) => {
    runs.get(projectId)!.set(run.id, run);
    store.mutate(manager.id, (goals) => goals.map((entry) => ({
      ...entry, taskRefs: [...entry.taskRefs, { projectId, runId: run.id, linkedAt: createdAt, job: { id: 'job', requestedAt: run.createdAt } }],
    })));
  };
  const path = () => join(store.goalDir(manager.id, goal.id), 'tick-history.json');
  const history = () => JSON.parse(readFileSync(path(), 'utf8'));
  const detail = () => {
    const current = store.get(manager.id, goal.id)!;
    const match = goalRoutineReads(manager, [current], store, () => []).match([], runs).get(goal.id)!;
    return reconciler.project(current, match, runs, cachedGoalPrContext(roots())).items;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(checkedAt));
    home = mkdtempSync(join(tmpdir(), 'cez-routine-reconcile-'));
    vi.stubEnv('CEZ_HOME', home);
    root = join(home, 'projects');
    store = new GoalsStore(() => {});
    goal = store.create(manager.id, { title: 'Self-review routine', kind: 'ongoing' }, createdAt);
    runs = new Map([['boot', new Map()], ['rome', new Map()]]);
    cache.clear();
    answers.clear();
    vi.clearAllMocks();
    reconciler = makeReconciler();
  });

  afterEach(() => {
    reconciler.dispose();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it('backfills connected repositories separately and persists one dated tick per exact PR across re-runs and restart', async () => {
    link('rome', routineRun('rome-first', romePr));
    link('boot', routineRun('boot-first', bootPr));
    observe('rome', romePr, 'merged', 'fix: Handle agent sign-in');
    observe('boot', bootPr, 'closed', 'docs: Clarify the launch guide');
    store.mutate(manager.id, (goals) => goals.map((entry) => ({ ...entry,
      checklistOrder: ['routine:rome/pr:16', 'manual'],
      checklist: { ticked: { 'routine:rome/pr:16': true }, tickedAt: { 'routine:rome/pr:16': endedAt } },
    })));
    reconciler.schedule();
    await vi.advanceTimersByTimeAsync(200);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledWith(roots().get('rome'), { prs: [16] }, expect.objectContaining({ repo: 'Rome' }));
    expect(fetch).toHaveBeenCalledWith(roots().get('boot'), { prs: [16] }, expect.objectContaining({ repo: 'Boot' }));
    expect(emit).toHaveBeenCalledWith(manager.id);
    expect(detail()).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Handle agent sign-in', prOutcome: 'merged', state: 'done', doneAt: endedAt }),
      expect.objectContaining({ title: 'Clarify the launch guide', prOutcome: 'closed', state: 'done', doneAt: endedAt }),
    ]));
    const first = detail().find((item) => item.task?.projectId === 'rome')!;
    expect(store.get(manager.id, goal.id)).toMatchObject({
      checklistOrder: [first.id, 'manual'], checklist: { ticked: { [first.id]: true }, tickedAt: { [first.id]: endedAt } },
    });
    expect(history().events).toEqual(expect.arrayContaining([
      expect.objectContaining({ done: true, itemId: first.id, projectId: 'rome', prUrl: romePr, prEnd: 'merged', endedAt, source: 'forge' }),
      expect.objectContaining({ done: true, projectId: 'boot', prUrl: bootPr, prEnd: 'closed', endedAt, source: 'forge' }),
    ]));
    const snapshot = history();
    link('rome', routineRun('rome-second', romePr, { createdAt: checkedAt }));
    reconciler.schedule(manager.id);
    await vi.advanceTimersByTimeAsync(200);
    expect(detail().find((item) => item.id === first.id)).toMatchObject({ task: { runId: 'rome-second' }, state: 'done' });
    expect(detail()).toHaveLength(2);
    expect(history()).toEqual(snapshot);

    reconciler.dispose();
    cache.clear();
    reconciler = makeReconciler();
    reconciler.schedule();
    await vi.advanceTimersByTimeAsync(200);
    expect(detail().every((item) => item.state === 'done')).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(history()).toEqual(snapshot);
  });

  it('reconciles from reads, quietly retries unavailable data, and refreshes on exact poll and cache observations', async () => {
    link('rome', routineRun('legacy', undefined, { prEnded: { number: 16, state: 'merged', at: endedAt }, asks: [{
      requestId: 'approval', askedAt: createdAt, questions: [{ header: 'Publish', question: 'Publish these drafts?', options: [] }],
      preview: { kind: 'review' },
    }] }));
    expect(detail()[0]).toMatchObject({ state: 'awaiting-you', prOutcome: 'checking' });
    await vi.advanceTimersByTimeAsync(300);
    expect(detail()[0]?.state).toBe('awaiting-you');
    expect(detail()[0]?.prOutcome).toBeUndefined();
    expect(resolve).toHaveBeenCalledWith(roots().get('rome'));
    expect(fetch).toHaveBeenCalledTimes(1);

    observe('rome', romePr, 'review-required', 'Agent account handling');
    await vi.advanceTimersByTimeAsync(300_000);
    expect(detail()[0]).toMatchObject({ prOutcome: 'review-pending', state: 'awaiting-you' });
    const id = detail()[0]!.id;
    const calls = fetch.mock.calls.length;
    reportPrObservation(roots().get('boot')!, romePr, { at: new Date().toISOString() });
    await vi.advanceTimersByTimeAsync(101);
    expect(fetch).toHaveBeenCalledTimes(calls);
    const poll = { at: new Date().toISOString() };
    observe('rome', romePr, 'closed', 'Agent account handling');
    reportPrObservation(roots().get('rome')!, romePr, poll);
    reportPrObservation(roots().get('rome')!, romePr, poll);
    await vi.advanceTimersByTimeAsync(200);
    expect(detail()[0]).toMatchObject({ id, state: 'done', prOutcome: 'closed', doneAt: endedAt });
    expect(fetch).toHaveBeenCalledTimes(calls + 1);

    cache.set(key(roots().get('rome')!, romePr), stamp(romePr, 'checks-failing'));
    reportPrObservation(roots().get('rome')!, romePr);
    await vi.advanceTimersByTimeAsync(200);
    expect(detail()[0]).toMatchObject({ id, state: 'awaiting-you', prOutcome: 'ci-failing' });
    expect(history().events).toMatchObject([
      { reason: 'routine-pr-ended', done: true }, { reason: 'routine-pr-reopened', done: false },
    ]);
  });

  it('refreshes a fresh PR cache after a linked routine run settles', async () => {
    const run = routineRun('rome-active', romePr, { status: 'running' });
    delete run.finishedAt;
    link('rome', run);
    observe('rome', romePr, 'review-required', 'Agent account handling');
    reconciler.schedule();
    await vi.advanceTimersByTimeAsync(200);
    expect(detail()[0]?.prOutcome).toBe('review-pending');
    expect(fetch).toHaveBeenCalledTimes(1);

    const watch = createGoalRunWatch({
      managerIds: () => [manager.id], goals: () => store.list(manager.id), emit: reconciler.schedule, debounceMs: 1,
    });
    try {
      watch.onRun('rome', run);
      observe('rome', romePr, 'merged', 'Agent account handling');
      const settled = { ...run, status: 'done' as const, finishedAt: new Date().toISOString() };
      runs.get('rome')!.set(run.id, settled);
      watch.onRun('rome', settled);
      await vi.advanceTimersByTimeAsync(200);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(detail()[0]).toMatchObject({ state: 'done', prOutcome: 'merged' });
      expect(history().events).toMatchObject([{ source: 'forge', reason: 'routine-pr-ended', runId: run.id }]);
    } finally {
      watch.dispose();
    }
  });

  it('points a step that waits on the user at its manager chat', async () => {
    // An existing baseline: the first pass otherwise only records what is open.
    mkdirSync(store.goalDir(manager.id, goal.id), { recursive: true });
    writeFileSync(join(store.goalDir(manager.id, goal.id), 'notified-steps.json'), JSON.stringify({ seen: [] }));
    link('rome', routineRun('needs-you', undefined, { prEnded: { number: 16, state: 'merged', at: endedAt }, asks: [{
      requestId: 'approval', askedAt: createdAt, questions: [{ header: 'Publish', question: 'Publish these drafts?', options: [] }],
      preview: { kind: 'review' },
    }] }));
    reconciler.schedule();
    await vi.advanceTimersByTimeAsync(300);
    expect(detail()[0]?.state).toBe('awaiting-you');
    expect(notify).toHaveBeenCalled();
    for (const call of notify.mock.calls) expect(call).toEqual([goal.title, expect.any(String), `/manager/${manager.id}`]);
  });

  it('migrates an existing derived tick without duplicating its history', async () => {
    link('rome', routineRun('rome-first', romePr));
    observe('rome', romePr, 'merged');
    const itemId = 'routine:rome/pr:16';
    const oldEvent = { at: checkedAt, itemId, done: true, source: 'goal-write', reason: 'saved-tick' };
    mkdirSync(store.goalDir(manager.id, goal.id), { recursive: true });
    writeFileSync(path(), JSON.stringify({ ticked: [itemId], events: [oldEvent] }));
    reconciler.schedule();
    await vi.advanceTimersByTimeAsync(250);
    const item = detail()[0]!;
    expect(history()).toMatchObject({ ticked: [item.id], events: [oldEvent], routinePrs: { [item.id]: { url: romePr, status: 'merged' } } });
    expect(history().events).toHaveLength(1);
  });
});
