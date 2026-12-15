import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagerMessage } from '@open-mercato/cezar-contract';
import type { AgentRunner } from '../core/agent-runner.ts';
import type { RunRecord } from '../runs/store.ts';
import { ManagerEngine, resolveFailure, resolveOwnerRun } from './engine.ts';
import { GoalsStore } from './goals-store.ts';
import { ManagerStore } from './store.ts';

type Card = Extract<ManagerMessage, { kind: 'action' }>;

const run = (over: Partial<RunRecord>): RunRecord => ({
  id: 'run-1',
  task: 'Synthetic task',
  workflow: 'quick-task',
  status: 'review',
  createdAt: '2026-12-01T09:00:00.000Z',
  tokensUsed: 0,
  steps: [],
  ...over,
} as RunRecord);

describe('resolve conflicts on a merge card', () => {
  let home: string;
  let engine: ManagerEngine | undefined;
  let clock: number;
  let mergeable: 'MERGEABLE' | 'CONFLICTING' = 'CONFLICTING';
  let canMerge = true;
  let refuseMerge = false;
  let runs: RunRecord[] = [];
  const requests: Array<{ path: string; method: string; body?: unknown }> = [];
  const merges: Array<{ number: number; method: string; expectedHeadSha: string }> = [];

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-resolve-conflicts-'));
    vi.stubEnv('CEZ_HOME', home);
    clock = Date.parse('2026-12-01T10:00:00.000Z');
    mergeable = 'CONFLICTING';
    canMerge = true;
    refuseMerge = false;
    runs = [];
    requests.length = 0;
    merges.length = 0;
  });

  afterEach(async () => {
    await engine?.shutdown();
    engine = undefined;
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  async function setup() {
    const store = new ManagerStore(() => {});
    const goalsStore = new GoalsStore(() => {});
    engine = new ManagerEngine({
      store,
      goalsStore,
      emit: () => {},
      projects: async () => [{ id: 'demo', name: 'Demo', root: home, available: true, runs: () => runs, automationFailures: () => [] }],
      github: {
        list: async () => ({ prs: [], issues: [], available: true }),
        refStatus: async () => ({ available: true, prs: {}, issues: {}, recheckAfterMs: null }),
      },
      defaultRunner: async () => 'claude',
      runnerFor: () => ({ backend: 'claude' }) as unknown as AgentRunner,
      accountError: async () => null,
      request: async (path, init) => {
        requests.push({ path, method: init?.method ?? 'GET', ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) } : {}) });
        if (path.includes('/github/prs/7/merge-state')) {
          const resolved = mergeable === 'MERGEABLE';
          return Response.json({
            available: true,
            mergeState: {
              number: 7, title: 'Synthetic change', url: 'https://github.com/example-org/demo/pull/7', state: 'open',
              isDraft: false, headRef: 'feat/synthetic', baseRef: 'main', headSha: (resolved ? 'b' : 'a').repeat(40),
              mergeable: resolved ? 'mergeable' : 'conflicting', defaultMethod: 'squash', methods: ['squash', 'merge'],
              eligibility: resolved && canMerge ? 'ready' : 'blocked', blockers: [], canMerge: resolved && canMerge, canOverride: false,
            },
          });
        }
        if (path.startsWith('/api/v1/models')) return Response.json({ models: [] });
        if (path.endsWith('/runs')) return Response.json({ id: 'new-run' }, { status: 201 });
        return Response.json({ ok: true });
      },
      merge: async (_projectId, number, input) => {
        merges.push({ number, method: input.method, expectedHeadSha: input.expectedHeadSha });
        if (refuseMerge) return { merged: false, status: 409, error: 'Repository rule violations found' };
        return { number, url: `https://github.com/example-org/demo/pull/${number}`, method: input.method, merged: true, outcome: 'merged' };
      },
      costVisible: () => false,
      now: () => clock,
    });
    const created = await engine.create({ name: 'Workspace', instructions: 'Watch the demo workspace', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const goal = goalsStore.create(created.id, { title: 'Synthetic goal', projects: ['demo'] }, new Date(clock).toISOString());
    const proposed = await engine.propose(created.id, { action: { type: 'merge-pr', projectId: 'demo', number: 7, method: 'squash', goalId: goal.id, headSha: 'a'.repeat(40) }, reason: 'Checks pass' });
    if ('error' in proposed) throw new Error(proposed.error);
    const card = () => store.message(created.id, proposed.actionId) as Card;
    return { engine, store, goalsStore, id: created.id, actionId: proposed.actionId, goal, card };
  }

  it('continues the PR’s own task and stores the resolve on the card', async () => {
    runs = [run({ id: 'owner', pullRequestUrl: 'https://github.com/example-org/demo/pull/7' })];
    const { engine, id, actionId, card } = await setup();

    const result = await engine.resolveConflicts(id, actionId, {});
    if ('error' in result) throw new Error(result.error);

    expect(result.resolveConflicts).toMatchObject({ projectId: 'demo', runId: 'owner', continued: true });
    expect(result.resolveConflicts.mergeWhenResolved).toBeUndefined();
    const sent = requests.find((request) => request.path.endsWith('/runs/owner/messages'));
    expect((sent?.body as { text: string }).text).toContain('#7 has merge conflicts');
    expect(requests.some((request) => request.path.endsWith('/runs') && request.method === 'POST')).toBe(false);
    expect(card().resolveConflicts?.runId).toBe('owner');
    expect(card().status).toBe('pending');
  });

  it('starts a task in the card’s goal when no task owns the PR', async () => {
    const { engine, goalsStore, id, actionId, goal } = await setup();

    const result = await engine.resolveConflicts(id, actionId, { mergeWhenResolved: true, method: 'merge' });
    if ('error' in result) throw new Error(result.error);

    expect(result.resolveConflicts).toMatchObject({ runId: 'new-run', mergeWhenResolved: true, method: 'merge' });
    expect(result.resolveConflicts.continued).toBeUndefined();
    const created = requests.find((request) => request.path.endsWith('/runs') && request.method === 'POST');
    expect((created?.body as { task: string }).task).toContain('gh pr checkout 7');
    expect(goalsStore.get(id, goal.id)?.taskRefs.some((ref) => ref.runId === 'new-run')).toBe(true);
  });

  it('refuses a second start while one runs, and changes only the option with optionsOnly', async () => {
    runs = [run({ id: 'owner', pullRequestUrl: 'https://github.com/example-org/demo/pull/7' })];
    const { engine, id, actionId, card } = await setup();
    await engine.resolveConflicts(id, actionId, {});

    expect(await engine.resolveConflicts(id, actionId, {})).toMatchObject({ status: 409 });
    const toggled = await engine.resolveConflicts(id, actionId, { optionsOnly: true, mergeWhenResolved: true, method: 'squash' });
    if ('error' in toggled) throw new Error(toggled.error);
    expect(card().resolveConflicts).toMatchObject({ runId: 'owner', mergeWhenResolved: true, method: 'squash' });
    expect(requests.filter((request) => request.path.endsWith('/runs/owner/messages'))).toHaveLength(1);
  });

  it('marks it resolved once GitHub says mergeable, and merges only when asked', async () => {
    runs = [run({ id: 'owner', pullRequestUrl: 'https://github.com/example-org/demo/pull/7' })];
    const { engine, id, actionId, card } = await setup();
    await engine.resolveConflicts(id, actionId, {});

    mergeable = 'MERGEABLE';
    await engine.checkResolve(id, actionId, true);
    expect(card().resolveConflicts?.resolvedAt).toBeDefined();
    expect(card().status).toBe('pending');
    expect(merges).toHaveLength(0);

    await engine.resolveConflicts(id, actionId, { optionsOnly: true, mergeWhenResolved: true, method: 'merge' });
    await vi.waitFor(() => expect(merges).toEqual([{ number: 7, method: 'merge', expectedHeadSha: 'b'.repeat(40) }]));
    expect(card().status).toBe('done');
  });

  it('waits for checks before merging when resolved', async () => {
    runs = [run({ id: 'owner', pullRequestUrl: 'https://github.com/example-org/demo/pull/7' })];
    const { engine, id, actionId, card } = await setup();
    await engine.resolveConflicts(id, actionId, { mergeWhenResolved: true });

    mergeable = 'MERGEABLE';
    canMerge = false;
    await engine.checkResolve(id, actionId, true);
    expect(card().resolveConflicts?.resolvedAt).toBeDefined();
    expect(merges).toHaveLength(0);

    canMerge = true;
    await engine.checkResolve(id, actionId, true);
    expect(merges).toHaveLength(1);
    expect(card().status).toBe('done');
  });

  it('stops merging on its own once GitHub refuses the automatic merge', async () => {
    runs = [run({ id: 'owner', pullRequestUrl: 'https://github.com/example-org/demo/pull/7' })];
    const { engine, id, actionId, card } = await setup();
    await engine.resolveConflicts(id, actionId, { mergeWhenResolved: true });

    mergeable = 'MERGEABLE';
    refuseMerge = true;
    await engine.checkResolve(id, actionId, true);
    expect(merges).toHaveLength(1);
    expect(card()).toMatchObject({ status: 'pending', mergeError: { reason: expect.stringContaining('Repository rule') } });
    expect(card().resolveConflicts?.resolvedAt).toBeDefined();
    expect(card().resolveConflicts?.mergeWhenResolved).toBeUndefined();

    clock += 5 * 60_000;
    await engine.checkResolve(id, actionId, false);
    expect(merges).toHaveLength(1);
  });

  it('starts one resolve when two starts race', async () => {
    runs = [run({ id: 'owner', pullRequestUrl: 'https://github.com/example-org/demo/pull/7' })];
    const { engine, id, actionId } = await setup();

    const [first, second] = await Promise.all([engine.resolveConflicts(id, actionId, {}), engine.resolveConflicts(id, actionId, {})]);

    expect([first, second].filter((result) => 'error' in result)).toEqual([expect.objectContaining({ status: 409 })]);
    expect(requests.filter((request) => request.path.endsWith('/runs/owner/messages'))).toHaveLength(1);
  });

  it('fails once the task ended after the resolve began with the PR still conflicting', async () => {
    runs = [run({ id: 'owner', status: 'running', pullRequestUrl: 'https://github.com/example-org/demo/pull/7' })];
    const { engine, id, actionId, card } = await setup();
    await engine.resolveConflicts(id, actionId, {});

    // Still working: nothing to say yet.
    await engine.checkResolve(id, actionId, true);
    expect(card().resolveConflicts?.failed).toBeUndefined();

    clock += 60_000;
    runs = [run({ id: 'owner', status: 'review', finishedAt: new Date(clock).toISOString(), pullRequestUrl: 'https://github.com/example-org/demo/pull/7' })];
    await engine.checkResolve(id, actionId, true);
    expect(card().resolveConflicts?.failed?.reason).toBe('the task finished, but the pull request still has conflicts');

    // Try again starts it anew.
    const retried = await engine.resolveConflicts(id, actionId, {});
    if ('error' in retried) throw new Error(retried.error);
    expect(card().resolveConflicts?.failed).toBeUndefined();
  });

  it('asks again when the PR conflicts after it was resolved', async () => {
    runs = [run({ id: 'owner', pullRequestUrl: 'https://github.com/example-org/demo/pull/7' })];
    const { engine, id, actionId, card } = await setup();
    await engine.resolveConflicts(id, actionId, {});
    mergeable = 'MERGEABLE';
    await engine.checkResolve(id, actionId, true);
    expect(card().resolveConflicts?.resolvedAt).toBeDefined();

    mergeable = 'CONFLICTING';
    await engine.checkResolve(id, actionId, true);
    expect(card().resolveConflicts).toBeUndefined();
  });

  it('refuses a card that is not a pending merge', async () => {
    const { engine, id, store } = await setup();
    expect(await engine.resolveConflicts(id, 'missing', {})).toMatchObject({ status: 404 });
    const other = store.messages(id).find((message) => message.kind === 'action');
    if (other?.kind !== 'action') throw new Error('expected a card');
    await engine.decide(id, other.id, 'reject');
    expect(await engine.resolveConflicts(id, other.id, {})).toMatchObject({ status: 409 });
  });
});

describe('resolve helpers', () => {
  it('picks the task that created the PR over one that only declared it', () => {
    const runs = [
      run({ id: 'declared', markerRefs: { pr: 7 }, createdAt: '2026-12-01T11:00:00.000Z' }),
      run({ id: 'created', pullRequestUrl: 'https://github.com/example-org/demo/pull/7' }),
      run({ id: 'mentioned', prRefs: [{ number: 7, origin: 'conversation' } as never] }),
    ];
    expect(resolveOwnerRun(runs, 7)?.id).toBe('created');
    expect(resolveOwnerRun([runs[2]!], 7)).toBeUndefined();
  });

  it('says nothing while the task works or ended before the resolve began', () => {
    const startedAt = '2026-12-01T10:00:00.000Z';
    expect(resolveFailure(run({ status: 'running' }), startedAt)).toBeUndefined();
    expect(resolveFailure(run({ status: 'review', finishedAt: '2026-12-01T09:00:00.000Z' }), startedAt)).toBeUndefined();
    expect(resolveFailure(run({ status: 'failed', finishedAt: '2026-12-01T10:05:00.000Z' }), startedAt)).toBe('the task failed');
    expect(resolveFailure(run({ status: 'waiting', waitingSince: '2026-12-01T10:05:00.000Z' }), startedAt)).toBe('the task needs your answer');
    expect(resolveFailure(undefined, startedAt)).toBe('its task is gone');
  });
});
