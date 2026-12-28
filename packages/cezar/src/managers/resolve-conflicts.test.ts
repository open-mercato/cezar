import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

const PR = 'https://github.com/example-org/demo/pull/7';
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

/** A worktree whose HEAD is the commit the resolving task left behind. */
function worktree(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  // The task's own identity: the committer its commits carry.
  git('config', 'user.email', 'qa@example.com');
  git('config', 'user.name', 'QA');
  writeFileSync(join(dir, 'file.txt'), 'resolved\n');
  git('add', '.');
  git('commit', '-qm', 'Merge main');
  return git('rev-parse', 'HEAD');
}

/** One more commit on the tree's branch: the task's own unless `email` names someone else. */
function commit(dir: string, at: number, opts: { email?: string; merge?: boolean } = {}): string {
  const env = { ...process.env, GIT_COMMITTER_DATE: new Date(at).toISOString(), GIT_AUTHOR_DATE: new Date(at).toISOString() };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env }).trim();
  const who = opts.email ? ['-c', `user.email=${opts.email}`, '-c', 'user.name=Someone'] : [];
  if (opts.merge) {
    git('checkout', '-qb', 'side', 'HEAD~0');
    writeFileSync(join(dir, 'side.txt'), 'side\n');
    git('add', '.');
    git('commit', '-qm', 'Side work');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'Merge side', 'side');
  } else {
    writeFileSync(join(dir, 'file.txt'), `change ${at}\n`);
    git(...who, 'commit', '-qam', 'More work');
  }
  return git('rev-parse', 'HEAD');
}

describe('resolve conflicts on a merge card', () => {
  let home: string;
  let engine: ManagerEngine | undefined;
  let clock: number;
  let mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN' = 'CONFLICTING';
  let canMerge = true;
  let githubHead = 'a'.repeat(40);
  let refuse: string | undefined;
  let runs: RunRecord[] = [];
  const requests: Array<{ path: string; method: string; body?: unknown }> = [];
  const merges: Array<{ number: number; method: string; expectedHeadSha: string }> = [];

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-resolve-conflicts-'));
    vi.stubEnv('CEZ_HOME', home);
    clock = Date.parse('2026-12-01T10:00:00.000Z');
    mergeable = 'CONFLICTING';
    canMerge = true;
    githubHead = 'a'.repeat(40);
    refuse = undefined;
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
              number: 7, title: 'Synthetic change', url: PR, state: 'open',
              isDraft: false, headRef: 'feat/synthetic', baseRef: 'main', headSha: githubHead,
              mergeable: resolved ? 'mergeable' : mergeable === 'UNKNOWN' ? 'unknown' : 'conflicting', defaultMethod: 'squash', methods: ['squash', 'merge'],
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
        if (refuse) return { error: refuse, code: 'blocked' } as never;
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

  /** The owning task ends after the resolve began, sitting on the commit it pushed. */
  function ownerEnded(): string {
    const tree = join(home, 'tree');
    const head = worktree(tree);
    clock += 60_000;
    runs = [run({ id: 'owner', pullRequestUrl: PR, worktreePath: tree, finishedAt: new Date(clock).toISOString() })];
    return head;
  }

  it('continues the PR’s own task and stores the resolve on the card', async () => {
    runs = [run({ id: 'owner', pullRequestUrl: PR })];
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

  it('never asks a review, read-only, archived, failed or cancelled task to push', async () => {
    runs = [
      run({ id: 'review', workflow: 'pr-review', pullRequestUrl: PR }),
      run({ id: 'read-only', readOnly: true, enforceReadOnly: true, markerRefs: { pr: 7 } }),
      run({ id: 'archived', archived: true, pullRequestUrl: PR }),
      run({ id: 'failed', status: 'failed', pullRequestUrl: PR }),
      run({ id: 'cancelled', status: 'cancelled', pullRequestUrl: PR }),
    ];
    const { engine, id, actionId } = await setup();
    const result = await engine.resolveConflicts(id, actionId, {});
    if ('error' in result) throw new Error(result.error);
    expect(result.resolveConflicts.runId).toBe('new-run');
    expect(requests.some((request) => /\/runs\/[^/]+\/messages$/.test(request.path))).toBe(false);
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
    runs = [run({ id: 'owner', pullRequestUrl: PR })];
    const { engine, id, actionId, card } = await setup();
    await engine.resolveConflicts(id, actionId, {});

    expect(await engine.resolveConflicts(id, actionId, {})).toMatchObject({ status: 409 });
    const toggled = await engine.resolveConflicts(id, actionId, { optionsOnly: true, mergeWhenResolved: true, method: 'squash' });
    if ('error' in toggled) throw new Error(toggled.error);
    expect(card().resolveConflicts).toMatchObject({ runId: 'owner', mergeWhenResolved: true, method: 'squash' });
    expect(requests.filter((request) => request.path.endsWith('/runs/owner/messages'))).toHaveLength(1);
  });

  it('marks it resolved once GitHub says mergeable, and merges the pushed head only when asked', async () => {
    runs = [run({ id: 'owner', status: 'running', pullRequestUrl: PR })];
    const { engine, id, actionId, card } = await setup();
    await engine.resolveConflicts(id, actionId, {});
    const pushed = ownerEnded();

    mergeable = 'MERGEABLE';
    githubHead = pushed;
    await engine.checkResolve(id, actionId, true);
    expect(card().resolveConflicts).toMatchObject({ pushedHead: pushed });
    expect(card().resolveConflicts?.resolvedAt).toBeDefined();
    expect(card().action).toMatchObject({ headSha: pushed });
    expect(card().status).toBe('pending');
    expect(merges).toHaveLength(0);

    await engine.resolveConflicts(id, actionId, { optionsOnly: true, mergeWhenResolved: true, method: 'merge' });
    await vi.waitFor(() => expect(merges).toEqual([{ number: 7, method: 'merge', expectedHeadSha: pushed }]));
    expect(card().status).toBe('done');
  });

  it('a Propose merge click during a resolve-then-merge surfaces the card and the merge still happens', async () => {
    runs = [run({ id: 'owner', status: 'running', pullRequestUrl: PR })];
    const { engine, store, id, actionId, card } = await setup();
    await engine.resolveConflicts(id, actionId, { mergeWhenResolved: true, method: 'merge' });
    const pushed = ownerEnded();
    // The task pushed: GitHub's head moved, so the click stamps a newer head than the card's.
    githubHead = pushed;
    const before = card();
    const clicked = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 7 } }, undefined, { holdAutoMerge: 'Approve this merge in the cockpit' });
    expect(clicked).toEqual({ actionId, status: 'pending' });
    expect(card()).toEqual(before);
    expect(store.messages(id).filter((message) => message.kind === 'action' && message.status === 'pending')).toHaveLength(1);

    mergeable = 'MERGEABLE';
    await engine.checkResolve(id, actionId, true);
    await vi.waitFor(() => expect(merges).toEqual([{ number: 7, method: 'merge', expectedHeadSha: pushed }]));
    expect(card().status).toBe('done');
  });

  it('holds the card instead of merging a head the task did not push (#2769)', async () => {
    runs = [run({ id: 'owner', status: 'running', pullRequestUrl: PR })];
    const { engine, store, id, actionId, card } = await setup();
    await engine.resolveConflicts(id, actionId, { mergeWhenResolved: true });
    const pushed = ownerEnded();

    mergeable = 'MERGEABLE';
    githubHead = 'c'.repeat(40);
    await engine.checkResolve(id, actionId, true);

    expect(merges).toHaveLength(0);
    expect(card().autoMergeHeld).toBe(true);
    // The card stays pinned at what the task pushed, so its moved-head warning shows the extra commits.
    expect(card().action).toMatchObject({ headSha: pushed });
    expect(store.messages(id).some((message) => message.kind === 'notice' && message.text.includes('won’t merge by itself'))).toBe(true);
    await engine.checkResolve(id, actionId, true);
    expect(merges).toHaveLength(0);
  });

  it('waits for the task to end and for checks before merging when resolved', async () => {
    runs = [run({ id: 'owner', status: 'running', pullRequestUrl: PR })];
    const { engine, id, actionId, card } = await setup();
    await engine.resolveConflicts(id, actionId, { mergeWhenResolved: true });

    // GitHub already merges cleanly, but the task is still working: no head to merge yet.
    mergeable = 'MERGEABLE';
    await engine.checkResolve(id, actionId, true);
    expect(card().resolveConflicts?.resolvedAt).toBeDefined();
    expect(merges).toHaveLength(0);

    githubHead = ownerEnded();
    canMerge = false;
    await engine.checkResolve(id, actionId, true);
    expect(merges).toHaveLength(0);

    canMerge = true;
    await engine.checkResolve(id, actionId, true);
    expect(merges).toHaveLength(1);
    expect(card().status).toBe('done');
  });

  it('tries the merge once: GitHub’s refusal leaves the card for the user', async () => {
    runs = [run({ id: 'owner', status: 'running', pullRequestUrl: PR })];
    const { engine, store, id, actionId, card } = await setup();
    await engine.resolveConflicts(id, actionId, { mergeWhenResolved: true });
    githubHead = ownerEnded();
    mergeable = 'MERGEABLE';
    refuse = 'Blocked: a required check is failing.';

    await engine.checkResolve(id, actionId, true);
    expect(merges).toHaveLength(1);
    expect(card().status).toBe('pending');
    expect(card().mergeError?.reason).toContain('required check');
    expect(card().resolveConflicts?.mergeWhenResolved).toBeUndefined();
    const lines = store.messages(id).filter((message) => message.kind === 'notice').length;

    clock += 5 * 60_000;
    engine.tick();
    await engine.checkResolve(id, actionId, true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(merges).toHaveLength(1);
    expect(store.messages(id).filter((message) => message.kind === 'notice')).toHaveLength(lines);
  });

  it('switches Merge when resolved off, once, when the ended task’s head cannot be read', async () => {
    runs = [run({ id: 'owner', status: 'running', pullRequestUrl: PR })];
    const { engine, store, id, actionId, card } = await setup();
    await engine.resolveConflicts(id, actionId, { mergeWhenResolved: true });
    clock += 60_000;
    runs = [run({ id: 'owner', pullRequestUrl: PR, worktreePath: join(home, 'reclaimed'), finishedAt: new Date(clock).toISOString() })];
    mergeable = 'MERGEABLE';

    await engine.checkResolve(id, actionId, true);
    expect(merges).toHaveLength(0);
    expect(card().resolveConflicts?.mergeWhenResolved).toBeUndefined();
    expect(card().resolveConflicts?.resolvedAt).toBeDefined();
    const notices = () => store.messages(id).filter((message) => message.kind === 'notice' && message.text.includes('won’t merge by itself'));
    expect(notices()).toHaveLength(1);
    // Nothing left to watch: no check a minute later, and no second note.
    const nextDue = (engine as unknown as { nextDue(manager: unknown, now: number): number | undefined }).nextDue(store.get(id), clock);
    expect(nextDue).toBeUndefined();
    await engine.checkResolve(id, actionId, true);
    expect(notices()).toHaveLength(1);
  });

  /** Captured at the task's end, then held for a head it did not end on; returns what each case needs. */
  async function heldPastTheEnd(next: (tree: string) => string) {
    runs = [run({ id: 'owner', status: 'running', pullRequestUrl: PR })];
    const ctx = await setup();
    const { engine, id, actionId, card } = ctx;
    await engine.resolveConflicts(id, actionId, { mergeWhenResolved: true });
    const first = ownerEnded();
    const tree = join(home, 'tree');
    const dataDir = join(home, '.ai', 'cezar');

    // Read at the end, while GitHub still computes mergeability.
    mergeable = 'UNKNOWN';
    engine.taskChanged('demo', dataDir, runs[0]!, () => runs[0]);
    await vi.waitFor(() => expect(card().resolveConflicts?.pushedHead).toBe(first));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(card().resolveConflicts?.resolvedAt).toBeUndefined();

    // The branch got another commit the task did not end on: held, not merged.
    const second = next(tree);
    githubHead = second;
    mergeable = 'MERGEABLE';
    await engine.checkResolve(id, actionId, true);
    expect(card().autoMergeHeld).toBe(true);
    expect(merges).toHaveLength(0);

    // The same task was continued and ended again on that commit.
    clock += 60_000;
    runs = [run({ id: 'owner', pullRequestUrl: PR, worktreePath: tree, finishedAt: new Date(clock).toISOString() })];
    engine.taskChanged('demo', dataDir, runs[0]!, () => runs[0]);
    return { ...ctx, first, second };
  }

  it('takes the pushed head when the task ends, and the task’s own later commit lifts the hold', async () => {
    const { card, second } = await heldPastTheEnd((tree) => commit(tree, clock + 1_000));
    await vi.waitFor(() => expect(merges).toEqual([{ number: 7, method: 'squash', expectedHeadSha: second }]));
    expect(card().status).toBe('done');
  });

  it('keeps the card held when the continued task pulled in someone else’s commit', async () => {
    const { engine, store, id, actionId, card, first } = await heldPastTheEnd((tree) => commit(tree, clock + 1_000, { email: 'someone@example.com' }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await engine.checkResolve(id, actionId, true);
    expect(merges).toHaveLength(0);
    expect(card().autoMergeHeld).toBe(true);
    expect(card().resolveConflicts?.pushedHead).toBe(first);
    expect(store.messages(id).filter((message) => message.kind === 'notice' && message.text.includes('won’t merge by itself'))).toHaveLength(1);
  });

  it('keeps the card held when the continued task ended on a merge commit', async () => {
    const { engine, id, actionId, card, first } = await heldPastTheEnd((tree) => commit(tree, clock + 1_000, { merge: true }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await engine.checkResolve(id, actionId, true);
    expect(merges).toHaveLength(0);
    expect(card().autoMergeHeld).toBe(true);
    expect(card().resolveConflicts?.pushedHead).toBe(first);
  });

  it('lets its own hold go once GitHub is back at the pushed head', async () => {
    runs = [run({ id: 'owner', status: 'running', pullRequestUrl: PR })];
    const { engine, id, actionId, card } = await setup();
    await engine.resolveConflicts(id, actionId, { mergeWhenResolved: true });
    const pushed = ownerEnded();
    mergeable = 'MERGEABLE';
    canMerge = false;

    githubHead = 'c'.repeat(40);
    await engine.checkResolve(id, actionId, true);
    expect(card()).toMatchObject({ autoMergeHeld: true, resolveConflicts: { held: true } });

    // Someone force-pushed the branch back to what the task pushed.
    githubHead = pushed;
    await engine.checkResolve(id, actionId, true);
    expect(card().autoMergeHeld).toBeUndefined();
    expect(card().resolveConflicts?.held).toBeUndefined();

    canMerge = true;
    await engine.checkResolve(id, actionId, true);
    expect(merges).toEqual([{ number: 7, method: 'squash', expectedHeadSha: pushed }]);
  });

  it('starts one resolve when two starts race', async () => {
    runs = [run({ id: 'owner', pullRequestUrl: 'https://github.com/example-org/demo/pull/7' })];
    const { engine, id, actionId } = await setup();

    const [first, second] = await Promise.all([engine.resolveConflicts(id, actionId, {}), engine.resolveConflicts(id, actionId, {})]);

    expect([first, second].filter((result) => 'error' in result)).toEqual([expect.objectContaining({ status: 409 })]);
    expect(requests.filter((request) => request.path.endsWith('/runs/owner/messages'))).toHaveLength(1);
  });

  it('fails once the task ended after the resolve began with the PR still conflicting', async () => {
    runs = [run({ id: 'owner', status: 'running', pullRequestUrl: PR })];
    const { engine, id, actionId, card } = await setup();
    await engine.resolveConflicts(id, actionId, {});

    // Still working: nothing to say yet.
    await engine.checkResolve(id, actionId, true);
    expect(card().resolveConflicts?.failed).toBeUndefined();

    clock += 60_000;
    runs = [run({ id: 'owner', status: 'review', finishedAt: new Date(clock).toISOString(), pullRequestUrl: PR })];
    await engine.checkResolve(id, actionId, true);
    expect(card().resolveConflicts?.failed?.reason).toBe('the task finished, but the pull request still has conflicts');

    // Try again starts it anew.
    const retried = await engine.resolveConflicts(id, actionId, {});
    if ('error' in retried) throw new Error(retried.error);
    expect(card().resolveConflicts?.failed).toBeUndefined();
  });

  it('starting a resolve clears a stored merge refusal', async () => {
    runs = [run({ id: 'owner', pullRequestUrl: PR })];
    const { engine, id, actionId, card } = await setup();
    refuse = 'Blocked: the branch has conflicts.';
    await engine.decide(id, actionId, 'approve', {}, false, undefined, undefined, 'squash');
    expect(card().mergeError?.reason).toContain('conflicts');

    const result = await engine.resolveConflicts(id, actionId, {});
    if ('error' in result) throw new Error(result.error);
    expect(card().mergeError).toBeUndefined();
    expect(card().resolveConflicts?.runId).toBe('owner');
  });

  it('asks again when the PR conflicts after it was resolved', async () => {
    runs = [run({ id: 'owner', pullRequestUrl: PR })];
    const { engine, id, actionId, card } = await setup();
    await engine.resolveConflicts(id, actionId, {});
    mergeable = 'MERGEABLE';
    await engine.checkResolve(id, actionId, true);
    expect(card().resolveConflicts?.resolvedAt).toBeDefined();

    mergeable = 'CONFLICTING';
    await engine.checkResolve(id, actionId, true);
    expect(card().resolveConflicts).toBeUndefined();
  });

  it('a settling task, the timer tick and the timer schedule all reach a resolving card', async () => {
    runs = [run({ id: 'owner', status: 'running', pullRequestUrl: PR })];
    const { engine, store, id, actionId, card } = await setup();
    const nextDue = (now: number) => (engine as unknown as { nextDue(manager: unknown, now: number): number | undefined }).nextDue(store.get(id), now);
    // A manager with no watch or job has nothing due, until a card resolves.
    expect(nextDue(clock)).toBeUndefined();
    await engine.resolveConflicts(id, actionId, {});
    expect(nextDue(clock)).toBe(clock);

    // tick → checkResolves: GitHub is asked, and the card is next due a minute later.
    const resolveReads = () => requests.filter((request) => request.path.includes('/merge-state?refresh=1')).length;
    const reads = () => requests.filter((request) => request.path.endsWith('/merge-state')).length;
    const before = reads();
    engine.tick();
    await vi.waitFor(() => expect(reads()).toBe(before + 1));
    expect(nextDue(clock)).toBe(clock + 60_000);
    engine.tick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reads()).toBe(before + 1);

    // taskChanged → checkResolvesOf: the task ended, the PR is mergeable.
    mergeable = 'MERGEABLE';
    const ended = run({ id: 'owner', status: 'review', finishedAt: new Date(clock + 1).toISOString(), pullRequestUrl: PR });
    runs = [ended];
    engine.taskChanged('demo', join(home, '.ai', 'cezar'), ended, () => ended);
    await vi.waitFor(() => expect(card().resolveConflicts?.resolvedAt).toBeDefined());
    expect(resolveReads()).toBe(1);
    // Resolved and no merge owed: nothing left on the timer.
    expect(nextDue(clock)).toBeUndefined();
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
      run({ id: 'created', pullRequestUrl: PR }),
      run({ id: 'mentioned', prRefs: [{ number: 7, origin: 'conversation' } as never] }),
    ];
    expect(resolveOwnerRun(runs, 7)?.id).toBe('created');
    expect(resolveOwnerRun([runs[2]!], 7)).toBeUndefined();
    expect(resolveOwnerRun([run({ id: 'review', workflow: 'pr-review', pullRequestUrl: PR }), runs[0]!], 7)?.id).toBe('declared');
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
