import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MERGE_PROPOSALS_OFF_RESULT, messageSkipCard, type ManagerMessage } from '@open-mercato/cezar-contract';
import type { AgentEvent, AgentRunner, AgentRunSpec, AgentSession } from '../core/agent-runner.ts';
import type { RunRecord } from '../runs/store.ts';
import { ManagerEngine } from './engine.ts';
import { GoalsStore } from './goals-store.ts';
import { ManagerStore } from './store.ts';

/** The goal page orders its thread by `at` (goal-page.tsx `byTime`). */
const byTime = (a: ManagerMessage, b: ManagerMessage) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);

/** A turn spawns through the whole engine path; a loaded CI runner can take seconds (run 50764869965). */
const SLOW_CI = { timeout: 10_000 };

describe('merge proposal re-homing and re-surfacing', { timeout: 30_000 }, () => {
  let home: string;
  let engine: ManagerEngine | undefined;
  let clock: number;
  let holdTurn = false;
  const heldTurns: Array<{ finish: () => void }> = [];
  const turnSpecs: AgentRunSpec[] = [];
  const runner = {
    backend: 'claude',
    startSession(spec: AgentRunSpec, onEvent?: (event: AgentEvent) => void): AgentSession {
      turnSpecs.push(spec);
      let settle!: () => void;
      const result = new Promise<never>((resolve) => {
        settle = () => resolve({ text: '', toolCalls: [], tokensUsed: 0 } as never);
      });
      const handle = { finish: settle };
      heldTurns.push(handle);
      queueMicrotask(() => {
        onEvent?.({ type: 'text', text: 'ok' });
        onEvent?.({ type: 'cost', usd: 0 });
        if (!holdTurn) settle();
      });
      return {
        result,
        sendMessage: () => false,
        end: () => settle(),
        interrupt: () => settle(),
        open: true,
      } as unknown as AgentSession;
    },
    run: () => { throw new Error('unused'); },
    interrupt: async () => undefined,
  } as unknown as AgentRunner;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-merge-surface-'));
    vi.stubEnv('CEZ_HOME', home);
    clock = Date.parse('2026-12-01T10:00:00.000Z');
  });

  afterEach(async () => {
    holdTurn = false;
    for (const turn of heldTurns) turn.finish();
    heldTurns.length = 0;
    turnSpecs.length = 0;
    await engine?.shutdown();
    engine = undefined;
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  async function setup(runs: RunRecord[] = []) {
    const store = new ManagerStore(() => {});
    const goalsStore = new GoalsStore(() => {});
    const events: Array<{ event: string; data: unknown }> = [];
    const clearedSkips: Array<{ key: string; managerId: string }> = [];
    const mergeCalls: number[] = [];
    const mergeAdmins: Array<boolean | undefined> = [];

    engine = new ManagerEngine({
      store,
      goalsStore,
      emit: (event, data) => events.push({ event, data }),
      projects: async () => [{
        id: 'demo',
        name: 'Demo',
        root: home,
        available: true,
        runs: () => runs,
        automationFailures: () => [],
      }],
      github: {
        list: async () => ({ prs: [], issues: [], available: true }),
        refStatus: async () => ({ available: true, prs: {}, issues: {}, recheckAfterMs: null }),
      },
      defaultRunner: async () => 'claude',
      runnerFor: () => runner,
      accountError: async () => null,
      request: async (path) => {
        if (path.startsWith('/api/v1/models')) return Response.json({ models: [] });
        if (path.includes('/github/prs/42/merge-state')) {
          return Response.json({
            available: true,
            mergeState: {
              number: 42,
              title: 'Synthetic PR title',
              url: 'https://github.com/example-org/demo/pull/42',
              headSha: 'a'.repeat(40),
              state: 'open',
              isDraft: false,
              mergeable: 'MERGEABLE',
            },
          });
        }
        return Response.json({ ok: true });
      },
      merge: async (_projectId, number, input) => {
        mergeCalls.push(number);
        mergeAdmins.push(input.admin);
        return {
          number,
          url: `https://github.com/example-org/demo/pull/${number}`,
          method: input.method,
          merged: true,
          outcome: 'merged',
          mergeCommitSha: 'b'.repeat(40),
        };
      },
      costVisible: () => false,
      now: () => clock,
      clearAttentionSkip: async (key, managerId) => {
        clearedSkips.push({ key, managerId });
        return true;
      },
    });

    const created = await engine.create({ name: 'Workspace', instructions: 'Watch the demo workspace', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    const goalA = goalsStore.create(id, { title: 'Goal A', projects: ['demo'] }, new Date(clock).toISOString());
    const goalB = goalsStore.create(id, { title: 'Goal B', projects: ['demo'] }, new Date(clock).toISOString());
    return { engine, store, goalsStore, events, clearedSkips, mergeCalls, mergeAdmins, id, goalA, goalB };
  }

  async function openTurn(start: () => void | Promise<unknown>): Promise<AgentRunSpec> {
    holdTurn = true;
    const before = turnSpecs.length;
    await start();
    await vi.waitFor(() => expect(turnSpecs.length).toBeGreaterThan(before), SLOW_CI);
    const spec = turnSpecs.at(-1);
    if (!spec?.env?.CEZ_MANAGER_TURN_TOKEN) throw new Error('turn has no token');
    return spec;
  }

  it('re-homes a workspace-chat pending merge card onto the requesting goal thread without duplicating approvals', async () => {
    const { engine, store, goalsStore, events, clearedSkips, id, goalA } = await setup();

    const first = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash' },
      reason: 'Proposed earlier in main chat',
    });
    if ('error' in first) throw new Error(first.error);
    expect(first).toEqual({ actionId: first.actionId, status: 'pending' });
    const initial = store.message(id, first.actionId);
    expect(initial?.kind).toBe('action');
    if (initial?.kind !== 'action' || initial.action.type !== 'merge-pr') throw new Error('expected merge-pr');
    expect(initial.action.goalId).toBeUndefined();

    // Advance time and add a later line in the goal thread.
    clock += 2 * 60 * 60_000;
    const later = goalsStore.appendUserMessage(id, goalA.id, 'Hours later', new Date(clock).toISOString());
    events.length = 0;
    clearedSkips.length = 0;

    // The user asks in Goal A; that turn calls cez-manager merge for the same PR.
    const turn = await openTurn(() => { engine.sendGoalMessage(id, goalA.id, 'Merge the pull request'); });
    expect(turn.env?.CEZ_TURN_TRIGGER).toBe('user');
    clock += 1_000;
    const second = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalA.id },
      reason: 'Ready in Goal A',
    }, turn.env?.CEZ_MANAGER_TURN_TOKEN);
    if ('error' in second) throw new Error(second.error);
    expect(second).toEqual({ actionId: first.actionId, status: 'pending', surfaced: true });

    // No duplicate pending approval was created.
    const pendingMerges = store.messages(id).filter((m): m is Extract<ManagerMessage, { kind: 'action' }> =>
      m.kind === 'action' && m.status === 'pending' && m.action.type === 'merge-pr');
    expect(pendingMerges).toHaveLength(1);
    const surfaced = pendingMerges[0]!;
    expect(surfaced.id).toBe(first.actionId);
    expect(surfaced.action.type === 'merge-pr' ? surfaced.action.goalId : undefined).toBe(goalA.id);
    expect(surfaced.reason).toBe('Ready in Goal A');
    expect(surfaced.seq).toBeGreaterThan(initial.seq);
    expect(surfaced.proposedAt).toBe(initial.at);
    expect(surfaced.at > later.at).toBe(true);
    const thread = [...goalsStore.allMessages(id, goalA.id), surfaced].sort(byTime);
    expect(thread.at(-1)?.id).toBe(surfaced.id);

    // Emitted live update and cleared any skip for this merge card.
    expect(events.some((e) => e.event === 'manager-message' && (e.data as { message?: { id?: string } }).message?.id === first.actionId)).toBe(true);
    const expectedSkip = messageSkipCard(id, surfaced);
    expect(clearedSkips).toContainEqual({ key: expectedSkip!.key, managerId: id });
    heldTurns.at(-1)?.finish();
    await vi.waitFor(() => expect(engine.inFlight()).toBe(0), SLOW_CI);
  });

  it('re-surfaces a skipped or scrolled-up pending merge card on the user\'s turn and keeps the proposal time', async () => {
    const { engine, store, clearedSkips, mergeCalls, id, goalA } = await setup();

    const first = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalA.id },
    });
    if ('error' in first) throw new Error(first.error);
    const before = store.message(id, first.actionId)!;

    clock += 60 * 60_000;
    clearedSkips.length = 0;

    const turn = await openTurn(() => { engine.send(id, 'Merge the pull request'); });
    expect(turn.env?.CEZ_TURN_TRIGGER).toBe('user');
    const again = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalA.id },
      reason: 'Ready now',
    }, turn.env?.CEZ_MANAGER_TURN_TOKEN);
    if ('error' in again) throw new Error(again.error);
    expect(again).toEqual({ actionId: first.actionId, status: 'pending', surfaced: true });

    const after = store.message(id, first.actionId)!;
    expect(after.kind).toBe('action');
    if (after.kind !== 'action') throw new Error('expected action');
    expect(after.seq).toBeGreaterThan(before.seq);
    expect(after.proposedAt).toBe(before.at);
    expect(after.at > before.at).toBe(true);
    expect(after).toMatchObject({ reason: 'Ready now' });
    expect(clearedSkips).toHaveLength(1);
    heldTurns.at(-1)?.finish();
    await vi.waitFor(() => expect(engine.inFlight()).toBe(0), SLOW_CI);

    const decided = await engine.decide(id, first.actionId, 'approve', undefined, false, undefined, undefined, 'squash');
    expect('error' in decided).toBe(false);
    expect(mergeCalls).toEqual([42]);
    expect(store.message(id, first.actionId)).toMatchObject({ status: 'done' });
  });

  it('a surfaced card lands last in the goal thread and keeps the original proposal time', async () => {
    const { engine, store, goalsStore, id, goalA } = await setup();
    const first = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalA.id },
      reason: 'Asked earlier',
    });
    if ('error' in first) throw new Error(first.error);
    const before = store.message(id, first.actionId)!;

    clock += 2 * 60 * 60_000;
    const later = goalsStore.appendUserMessage(id, goalA.id, 'Hours later', new Date(clock).toISOString());
    const turn = await openTurn(() => { engine.sendGoalMessage(id, goalA.id, 'Merge it'); });
    expect(turn.env?.CEZ_TURN_TRIGGER).toBe('user');
    clock += 1_000;
    const again = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalA.id },
    }, turn.env?.CEZ_MANAGER_TURN_TOKEN);
    if ('error' in again) throw new Error(again.error);
    expect(again).toEqual({ actionId: first.actionId, status: 'pending', surfaced: true });

    const card = store.message(id, first.actionId)!;
    expect(card.kind).toBe('action');
    if (card.kind !== 'action') throw new Error('expected action');
    expect(card.proposedAt).toBe(before.at);
    expect(card.at > later.at).toBe(true);
    const thread = [...goalsStore.allMessages(id, goalA.id), card].sort(byTime);
    expect(thread.at(-1)?.id).toBe(card.id);
    heldTurns.at(-1)?.finish();
    await vi.waitFor(() => expect(engine.inFlight()).toBe(0), SLOW_CI);
  });

  it('a routine or job turn does not un-skip, move, or re-home a merge card', async () => {
    const { engine, store, clearedSkips, id, goalA, goalB } = await setup();
    const first = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalA.id },
      reason: 'Asked earlier',
    });
    if ('error' in first) throw new Error(first.error);
    const before = store.message(id, first.actionId)!;
    clock += 60 * 60_000;
    clearedSkips.length = 0;

    await engine.update(id, { jobs: [{ name: 'Sweep', prompt: 'Check open pull requests', everyMinutes: 60, enabled: true }] });
    const jobId = store.get(id)?.jobs[0]?.id;
    if (!jobId) throw new Error('no job');
    const turn = await openTurn(() => engine.runJob(id, jobId));
    expect(turn.env?.CEZ_TURN_TRIGGER).toBe('job');
    const token = turn.env?.CEZ_MANAGER_TURN_TOKEN;

    const again = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalA.id },
      reason: 'Routine looked again',
    }, token);
    if ('error' in again) throw new Error(again.error);
    expect(again).toEqual({ actionId: first.actionId, status: 'pending' });
    const stayed = store.message(id, first.actionId)!;
    expect(stayed.seq).toBe(before.seq);
    expect(stayed.at).toBe(before.at);
    expect(stayed).toMatchObject({ reason: 'Asked earlier' });
    expect(clearedSkips).toHaveLength(0);

    const moved = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalB.id },
      reason: 'Other routine',
    }, token);
    if ('error' in moved) throw new Error(moved.error);
    expect(moved).toEqual({ actionId: first.actionId, status: 'pending' });
    const card = store.message(id, first.actionId)!;
    expect(card.seq).toBe(before.seq);
    expect(card.at).toBe(before.at);
    expect(card).toMatchObject({ reason: 'Asked earlier' });
    expect(card.kind === 'action' && card.action.type === 'merge-pr' ? card.action.goalId : undefined).toBe(goalA.id);
    expect(clearedSkips).toHaveLength(0);
    heldTurns.at(-1)?.finish();
    await vi.waitFor(() => expect(engine.inFlight()).toBe(0), SLOW_CI);
  });

  it('a routine follow-up turn does not un-skip a merge card', async () => {
    const { engine, store, clearedSkips, id, goalA } = await setup();
    const first = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalA.id },
      reason: 'Asked earlier',
    });
    if ('error' in first) throw new Error(first.error);
    const before = store.message(id, first.actionId)!;
    clock += 60_000;
    clearedSkips.length = 0;

    const turn = await openTurn(() => {
      engine.reportGoalRoutineRun({
        managerId: id,
        goalId: goalA.id,
        mode: 'post-result',
        projectId: 'demo',
        automationId: 'sweep',
        automationName: 'Nightly sweep',
        runId: 'run-routine',
        outcome: 'failure',
        reason: 'checks failed',
        attentionKeys: [],
      });
    });
    expect(turn.env?.CEZ_TURN_TRIGGER).toBe('followup');
    const again = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalA.id },
      reason: 'The routine looked again',
    }, turn.env?.CEZ_MANAGER_TURN_TOKEN);
    if ('error' in again) throw new Error(again.error);
    expect(again).toEqual({ actionId: first.actionId, status: 'pending' });
    const stayed = store.message(id, first.actionId)!;
    expect(stayed.seq).toBe(before.seq);
    expect(stayed.at).toBe(before.at);
    expect(stayed).toMatchObject({ reason: 'Asked earlier' });
    expect(clearedSkips).toHaveLength(0);
    heldTurns.at(-1)?.finish();
    await vi.waitFor(() => expect(engine.inFlight()).toBe(0), SLOW_CI);
  });

  it('a goal routine re-calling merge leaves seq, at, reason and the skip untouched', async () => {
    const { engine, store, goalsStore, clearedSkips, id, goalA } = await setup();
    const first = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalA.id },
      reason: 'Asked earlier',
    });
    if ('error' in first) throw new Error(first.error);
    const before = store.message(id, first.actionId)!;
    clock += 60_000;
    clearedSkips.length = 0;

    await engine.update(id, { jobs: [{ name: 'Sweep', prompt: 'Check open pull requests', everyMinutes: 60, enabled: true }] });
    const jobId = store.get(id)?.jobs[0]?.id;
    if (!jobId) throw new Error('no job');
    const linked = goalsStore.linkRoutine(id, goalA.id, { kind: 'manager-job', jobId }, new Date(clock).toISOString());
    if (!linked || 'error' in linked) throw new Error('routine not linked');

    const turn = await openTurn(() => engine.runJob(id, jobId));
    expect(turn.env?.CEZ_GOAL_ID).toBe(goalA.id);
    expect(turn.env?.CEZ_TURN_TRIGGER).toBe('job');
    const again = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalA.id },
      reason: 'Routine looked again',
    }, turn.env?.CEZ_MANAGER_TURN_TOKEN);
    if ('error' in again) throw new Error(again.error);
    expect(again).toEqual({ actionId: first.actionId, status: 'pending' });
    const stayed = store.message(id, first.actionId)!;
    expect(stayed.seq).toBe(before.seq);
    expect(stayed.at).toBe(before.at);
    expect(stayed).toMatchObject({ reason: 'Asked earlier' });
    expect(stayed).not.toHaveProperty('proposedAt');
    expect(clearedSkips).toHaveLength(0);
    heldTurns.at(-1)?.finish();
    await vi.waitFor(() => expect(engine.inFlight()).toBe(0), SLOW_CI);
  });

  it('re-homes a pending merge card from one goal thread to another when the user asks there', async () => {
    const { engine, store, id, goalA, goalB } = await setup();

    const first = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalA.id },
    });
    if ('error' in first) throw new Error(first.error);
    const proposedAt = store.message(id, first.actionId)?.at;

    clock += 10_000;
    const turn = await openTurn(() => { engine.sendGoalMessage(id, goalB.id, 'Merge it here'); });
    expect(turn.env?.CEZ_TURN_TRIGGER).toBe('user');
    clock += 1_000;
    const moved = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalB.id },
    }, turn.env?.CEZ_MANAGER_TURN_TOKEN);
    if ('error' in moved) throw new Error(moved.error);
    expect(moved).toEqual({ actionId: first.actionId, status: 'pending', surfaced: true });

    const card = store.message(id, first.actionId);
    expect(card?.kind).toBe('action');
    if (card?.kind !== 'action') throw new Error('expected action');
    expect(card.action.type === 'merge-pr' ? card.action.goalId : undefined).toBe(goalB.id);
    expect(card.proposedAt).toBe(proposedAt);
    expect(card.at > (proposedAt ?? '')).toBe(true);
    heldTurns.at(-1)?.finish();
    await vi.waitFor(() => expect(engine.inFlight()).toBe(0), SLOW_CI);
  });

  it("keeps the merge settings of the goal holding the PR's task when another goal's thread asks", async () => {
    const run = { id: 'run-a', task: 'Fix it', status: 'review', createdAt: new Date(clock).toISOString(), pullRequestUrl: 'https://github.com/example-org/demo/pull/42' } as unknown as RunRecord;
    const { engine, store, goalsStore, id, goalA, goalB } = await setup([run]);
    const at = new Date(clock).toISOString();
    goalsStore.linkTask(id, goalA.id, { projectId: 'demo', runId: 'run-a' }, at);
    goalsStore.update(id, goalA.id, { settings: { mergeProposals: 'off' } }, at);

    const refused = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalB.id },
    });
    expect(refused).toMatchObject({ status: 409, error: expect.stringContaining('merge proposals are off') });
    expect(store.messages(id).filter((m) => m.kind === 'action')).toHaveLength(0);
  });

  it("uses the calling goal's merge settings only when no goal holds the PR", async () => {
    const { engine, goalsStore, mergeCalls, mergeAdmins, id, goalB } = await setup();
    goalsStore.update(id, goalB.id, { settings: { mergeProposals: 'auto', mergeWithoutReview: true } }, new Date(clock).toISOString());

    const proposed = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalB.id },
    });
    if ('error' in proposed) throw new Error(proposed.error);
    expect(proposed).toMatchObject({ status: 'done' });
    expect(mergeCalls).toEqual([42]);
    expect(mergeAdmins).toEqual([true]);
  });

  it("keeps an owning goal's card mode when the PR is homed in an automatic goal's thread", async () => {
    const run = { id: 'run-a', task: 'Fix it', status: 'review', createdAt: new Date(clock).toISOString(), pullRequestUrl: 'https://github.com/example-org/demo/pull/42' } as unknown as RunRecord;
    const { engine, goalsStore, mergeCalls, id, goalA, goalB } = await setup([run]);
    const at = new Date(clock).toISOString();
    goalsStore.linkTask(id, goalA.id, { projectId: 'demo', runId: 'run-a' }, at);
    goalsStore.update(id, goalA.id, { settings: { mergeProposals: 'card' } }, at);
    goalsStore.update(id, goalB.id, { settings: { mergeProposals: 'auto' } }, at);

    const proposed = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalB.id },
    });
    if ('error' in proposed) throw new Error(proposed.error);
    expect(proposed.status).toBe('pending');
    expect(mergeCalls).toEqual([]);
  });

  const ownedRun = (at: string) => ({ id: 'run-a', task: 'Fix it', status: 'review', createdAt: at, pullRequestUrl: 'https://github.com/example-org/demo/pull/42' } as unknown as RunRecord);

  it('withdraws a card homed on another goal when the goal that owns the PR turns proposals off', async () => {
    const at = new Date(clock).toISOString();
    const { engine, store, goalsStore, id, goalA, goalB } = await setup([ownedRun(at)]);
    goalsStore.linkTask(id, goalA.id, { projectId: 'demo', runId: 'run-a' }, at);
    goalsStore.update(id, goalB.id, { settings: { mergeProposals: 'auto' } }, at);

    const proposed = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalB.id },
    });
    if ('error' in proposed) throw new Error(proposed.error);
    expect(store.message(id, proposed.actionId)).toMatchObject({ status: 'pending', action: { goalId: goalB.id } });

    goalsStore.update(id, goalA.id, { settings: { mergeProposals: 'off' } }, at);
    expect(engine.withdrawMergeProposals(id)).toEqual([proposed.actionId]);
    expect(store.message(id, proposed.actionId)).toMatchObject({ status: 'dismissed', result: MERGE_PROPOSALS_OFF_RESULT });
  });

  it('withdraws a card with no owning goal when the goal it is homed in turns proposals off', async () => {
    const { engine, store, goalsStore, id, goalB } = await setup();
    const at = new Date(clock).toISOString();
    const proposed = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalB.id },
    });
    if ('error' in proposed) throw new Error(proposed.error);
    expect(store.message(id, proposed.actionId)).toMatchObject({ status: 'pending' });

    goalsStore.update(id, goalB.id, { settings: { mergeProposals: 'off' } }, at);
    expect(engine.withdrawMergeProposals(id)).toEqual([proposed.actionId]);
    expect(store.message(id, proposed.actionId)).toMatchObject({ status: 'dismissed', result: MERGE_PROPOSALS_OFF_RESULT });
  });

  it('does not withdraw an owned card when only the thread it was moved to turns proposals off', async () => {
    const at = new Date(clock).toISOString();
    const { engine, store, goalsStore, id, goalA, goalB } = await setup([ownedRun(at)]);
    goalsStore.linkTask(id, goalA.id, { projectId: 'demo', runId: 'run-a' }, at);
    goalsStore.update(id, goalB.id, { settings: { mergeProposals: 'off' } }, at);

    const proposed = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalB.id },
    });
    if ('error' in proposed) throw new Error(proposed.error);
    expect(store.message(id, proposed.actionId)).toMatchObject({ status: 'pending', action: { goalId: goalB.id } });
    expect(engine.withdrawMergeProposals(id)).toEqual([]);
    expect(store.message(id, proposed.actionId)).toMatchObject({ status: 'pending' });
  });

  it('does not bypass a review for the thread that shows the card when the owning goal does not allow it', async () => {
    const at = new Date(clock).toISOString();
    const { engine, goalsStore, mergeCalls, mergeAdmins, id, goalA, goalB } = await setup([ownedRun(at)]);
    goalsStore.linkTask(id, goalA.id, { projectId: 'demo', runId: 'run-a' }, at);
    goalsStore.update(id, goalA.id, { settings: { mergeProposals: 'auto' } }, at);
    goalsStore.update(id, goalB.id, { settings: { mergeProposals: 'auto', mergeWithoutReview: true } }, at);

    const proposed = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalB.id },
    });
    if ('error' in proposed) throw new Error(proposed.error);
    expect(proposed).toMatchObject({ status: 'done' });
    expect(mergeCalls).toEqual([42]);
    expect(mergeAdmins).toEqual([undefined]);
  });

  it('drops a goalId naming no goal of this workspace', async () => {
    const { engine, store, id } = await setup();
    const proposed = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: 'no-such-goal' },
    });
    if ('error' in proposed) throw new Error(proposed.error);
    const card = store.message(id, proposed.actionId);
    expect(card?.kind === 'action' && card.action.type === 'merge-pr' ? card.action.goalId : 'missing').toBeUndefined();
  });
});
