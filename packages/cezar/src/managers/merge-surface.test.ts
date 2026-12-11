import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messageSkipCard, type ManagerMessage } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { ManagerEngine } from './engine.ts';
import { GoalsStore } from './goals-store.ts';
import { ManagerStore } from './store.ts';

describe('merge proposal re-homing and re-surfacing', () => {
  let home: string;
  let engine: ManagerEngine | undefined;
  let clock: number;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-merge-surface-'));
    vi.stubEnv('CEZ_HOME', home);
    clock = Date.parse('2026-12-01T10:00:00.000Z');
  });

  afterEach(async () => {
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
      accountError: async () => null,
      request: async (path) => {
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
    return { engine, store, goalsStore, events, clearedSkips, mergeCalls, id, goalA, goalB };
  }

  it('re-homes a workspace-chat pending merge card onto the requesting goal thread without duplicating approvals', async () => {
    const { engine, store, events, clearedSkips, id, goalA } = await setup();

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

    // Advance time and add an unrelated message so seq moves forward.
    clock += 2 * 60 * 60_000;
    store.persistMessage(id, {
      id: 'later-msg',
      seq: store.nextSeq(id),
      at: new Date(clock - 1000).toISOString(),
      kind: 'notice',
      text: 'Hours later',
    });
    events.length = 0;
    clearedSkips.length = 0;

    // Goal A calls cez-manager merge for the same PR.
    const second = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalA.id },
      reason: 'Ready in Goal A',
    });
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
    expect(surfaced.at > initial.at).toBe(true);

    // Emitted live update and cleared any skip for this merge card.
    expect(events.some((e) => e.event === 'manager-message' && (e.data as { message?: { id?: string } }).message?.id === first.actionId)).toBe(true);
    const expectedSkip = messageSkipCard(id, surfaced);
    expect(clearedSkips).toContainEqual({ key: expectedSkip!.key, managerId: id });
  });

  it('re-surfaces a skipped or scrolled-up pending merge card in the same thread and settles the single card on approval', async () => {
    const { engine, store, clearedSkips, mergeCalls, id, goalA } = await setup();

    const first = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalA.id },
    });
    if ('error' in first) throw new Error(first.error);
    const before = store.message(id, first.actionId)!;

    clock += 60 * 60_000;
    clearedSkips.length = 0;

    const again = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalA.id },
    });
    if ('error' in again) throw new Error(again.error);
    expect(again).toEqual({ actionId: first.actionId, status: 'pending', surfaced: true });

    const after = store.message(id, first.actionId)!;
    expect(after.seq).toBeGreaterThan(before.seq);
    expect(after.at > before.at).toBe(true);
    expect(clearedSkips).toHaveLength(1);

    const decided = await engine.decide(id, first.actionId, 'approve', undefined, false, undefined, undefined, 'squash');
    expect('error' in decided).toBe(false);
    expect(mergeCalls).toEqual([42]);
    expect(store.message(id, first.actionId)).toMatchObject({ status: 'done' });
  });

  it('re-homes a pending merge card from one goal thread to another when requested there', async () => {
    const { engine, store, id, goalA, goalB } = await setup();

    const first = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalA.id },
    });
    if ('error' in first) throw new Error(first.error);

    clock += 10_000;
    const moved = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalB.id },
    });
    if ('error' in moved) throw new Error(moved.error);
    expect(moved).toEqual({ actionId: first.actionId, status: 'pending', surfaced: true });

    const card = store.message(id, first.actionId);
    expect(card?.kind === 'action' && card.action.type === 'merge-pr' ? card.action.goalId : undefined).toBe(goalB.id);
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

  it("never takes merge policy from a card's goalId: a goal-less PR homed in an automatic goal still waits on its card", async () => {
    const { engine, store, goalsStore, mergeCalls, id, goalB } = await setup();
    goalsStore.update(id, goalB.id, { settings: { mergeProposals: 'auto', mergeWithoutReview: true } }, new Date(clock).toISOString());

    const proposed = await engine.propose(id, {
      action: { type: 'merge-pr', projectId: 'demo', number: 42, method: 'squash', goalId: goalB.id },
    });
    if ('error' in proposed) throw new Error(proposed.error);
    expect(proposed).toEqual({ actionId: proposed.actionId, status: 'pending' });
    expect(mergeCalls).toEqual([]);
    expect(store.message(id, proposed.actionId)).toMatchObject({ status: 'pending', action: { goalId: goalB.id } });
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
