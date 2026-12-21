import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagerMessage } from '@open-mercato/cezar-contract';
import { ManagerEngine } from './engine.ts';
import { GoalsStore } from './goals-store.ts';
import { ManagerStore } from './store.ts';

type CheckState = 'passing' | 'failing' | 'pending';

describe('Merges › Wait for checks to finish', () => {
  let home: string;
  let engine: ManagerEngine | undefined;
  let clock: number;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-merge-checks-'));
    vi.stubEnv('CEZ_HOME', home);
    clock = Date.parse('2026-12-01T10:00:00.000Z');
  });

  afterEach(async () => {
    await engine?.shutdown();
    engine = undefined;
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  async function setup(settings: { mergeProposals?: 'card' | 'auto'; mergeWaitForChecks?: boolean } = {}) {
    const store = new ManagerStore(() => {});
    const goalsStore = new GoalsStore(() => {});
    const pr = { checks: [] as CheckState[], optional: [] as number[], head: 'a'.repeat(40), state: 'open', calls: 0, failCall: 0 };
    const mergeCalls: number[] = [];
    engine = build(store, goalsStore, pr, mergeCalls);
    const created = await engine.create({ name: 'Workspace', instructions: 'Watch the demo workspace', projects: ['demo'], cronMinutes: 0, ...settings });
    if ('error' in created) throw new Error(created.error);
    const goal = goalsStore.create(created.id, { title: 'Synthetic goal', projects: ['demo'] }, new Date(clock).toISOString());
    return { engine, store, goalsStore, pr, mergeCalls, id: created.id, goal };
  }

  function build(store: ManagerStore, goalsStore: GoalsStore, pr: { checks: CheckState[]; optional?: number[]; head: string; state: string; calls?: number; failCall?: number }, mergeCalls: number[]) {
    return new ManagerEngine({
      store,
      goalsStore,
      emit: () => {},
      projects: async () => [{ id: 'demo', name: 'Demo', root: home, available: true, runs: () => [], automationFailures: () => [] }],
      github: {
        list: async () => ({ prs: [], issues: [], available: true }),
        refStatus: async () => ({ available: true, prs: {}, issues: {}, recheckAfterMs: null }),
      },
      defaultRunner: async () => 'claude',
      accountError: async () => null,
      request: async (path) => {
        if (path.includes('/github/prs/42/merge-state')) {
          pr.calls = (pr.calls ?? 0) + 1;
          if (pr.calls === pr.failCall) return Response.json({ error: 'GitHub is unavailable' }, { status: 502 });
          return Response.json({
            available: true,
            mergeState: {
              number: 42,
              title: 'Synthetic PR title',
              url: 'https://github.com/example-org/demo/pull/42',
              headSha: pr.head,
              state: pr.state,
              isDraft: false,
              mergeable: 'mergeable',
              checks: pr.checks.map((state, index) => ({ name: `check-${index}`, state, required: pr.optional?.includes(index) ? false : null })),
            },
          });
        }
        return Response.json({ ok: true });
      },
      merge: async (_projectId, number, input) => {
        if (pr.checks.some((state) => state !== 'passing')) throw new Error('required checks are not passing');
        mergeCalls.push(number);
        return { number, url: `https://github.com/example-org/demo/pull/${number}`, method: input.method, merged: true, outcome: 'merged', mergeCommitSha: 'b'.repeat(40) };
      },
      costVisible: () => false,
      now: () => clock,
    });
  }

  const mergeCards = (store: ManagerStore, id: string) =>
    store.messages(id).filter((message): message is Extract<ManagerMessage, { kind: 'action' }> => message.kind === 'action' && message.action.type === 'merge-pr');
  const merge42 = { type: 'merge-pr' as const, projectId: 'demo', number: 42, method: 'squash' as const };

  it('holds the card while checks run and proposes it once they finish', async () => {
    const { engine, store, pr, id } = await setup({ mergeWaitForChecks: true });
    pr.checks = ['passing', 'pending'];
    const proposed = await engine.propose(id, { action: merge42, reason: 'Ready' });
    expect(proposed).toMatchObject({ status: 'pending', waitingOnChecks: true });
    expect(mergeCards(store, id)).toHaveLength(0);

    await engine.checksTick();
    expect(mergeCards(store, id)).toHaveLength(0);

    pr.checks = ['passing', 'passing'];
    await engine.checksTick();
    const cards = mergeCards(store, id);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ status: 'pending', reason: 'Ready' });
  });

  it('proposes as today when the option is off, and when the PR has no checks', async () => {
    const off = await setup();
    off.pr.checks = ['pending'];
    expect(await off.engine.propose(off.id, { action: merge42 })).not.toHaveProperty('waitingOnChecks');
    expect(mergeCards(off.store, off.id)).toHaveLength(1);
    await off.engine.shutdown();

    const none = await setup({ mergeWaitForChecks: true });
    expect(await none.engine.propose(none.id, { action: merge42 })).not.toHaveProperty('waitingOnChecks');
    expect(mergeCards(none.store, none.id)).toHaveLength(1);
  });

  it('shows the ordinary card when checks fail', async () => {
    const { engine, store, pr, id } = await setup({ mergeWaitForChecks: true });
    pr.checks = ['pending'];
    await engine.propose(id, { action: merge42 });
    pr.checks = ['failing'];
    await engine.checksTick();
    expect(mergeCards(store, id).map((card) => card.status)).toEqual(['pending']);
  });

  it('under Merge automatically, merges once checks pass', async () => {
    const { engine, store, pr, mergeCalls, id } = await setup({ mergeProposals: 'auto', mergeWaitForChecks: true });
    pr.checks = ['pending'];
    expect(await engine.propose(id, { action: merge42 })).toMatchObject({ waitingOnChecks: true });
    expect(mergeCalls).toEqual([]);
    expect(store.messages(id).some((message) => message.kind === 'notice' && message.text.includes('Couldn’t merge'))).toBe(false);
    pr.checks = ['passing'];
    await engine.checksTick();
    expect(mergeCalls).toEqual([42]);
  });

  it('a held proposal waits for checks like any other, then stays a card through finished checks and watch passes', async () => {
    const { engine, store, pr, mergeCalls, id } = await setup({ mergeProposals: 'auto', mergeWaitForChecks: true });
    pr.checks = ['pending'];
    const hold = { holdAutoMerge: 'Approve this merge in the cockpit' };
    expect(await engine.propose(id, { action: merge42 }, undefined, hold)).toMatchObject({ status: 'pending', waitingOnChecks: true });
    expect(mergeCards(store, id)).toHaveLength(0);

    await engine.checksTick();
    pr.checks = ['passing'];
    await engine.checksTick();
    expect(mergeCards(store, id)).toEqual([expect.objectContaining({ status: 'pending', autoMergeHeld: true })]);
    await (engine as unknown as { mergeWaitingCards(id: string): Promise<void> }).mergeWaitingCards(id);
    expect(mergeCalls).toEqual([]);
    expect(mergeCards(store, id).filter((card) => card.status === 'pending')).toEqual([expect.objectContaining({ autoMergeHeld: true })]);
  });

  it('a click on the manager’s waiting card surfaces it unchanged, and the manager’s merge still happens', async () => {
    const { engine, store, pr, mergeCalls, id } = await setup({ mergeProposals: 'auto' });
    // GitHub refuses the manager's automatic merge: the card waits for the next watch pass.
    pr.checks = ['failing'];
    await engine.propose(id, { action: merge42 });
    const [card] = mergeCards(store, id);
    expect(card).toMatchObject({ status: 'pending' });
    pr.checks = ['passing'];
    expect(await engine.propose(id, { action: merge42 }, undefined, { holdAutoMerge: 'Approve this merge in the cockpit' })).toEqual({ actionId: card!.id, status: 'pending' });
    // Untouched, so a running resolve-then-merge or the manager's judgement carries on as before.
    expect(store.message(id, card!.id)).toEqual(card);
    await (engine as unknown as { mergeWaitingCards(id: string): Promise<void> }).mergeWaitingCards(id);
    expect(mergeCalls).toEqual([42]);
  });

  it('a click from a goal files a new card under it, and moves a waiting card or checks hold into it, changing nothing else', async () => {
    const { engine, store, goalsStore, pr, id, goal } = await setup({ mergeProposals: 'card', mergeWaitForChecks: true });
    const other = goalsStore.create(id, { title: 'Second synthetic goal', projects: ['demo'] }, new Date(clock).toISOString());
    const click = { holdAutoMerge: 'Approve this merge in the cockpit' };

    // Fresh: the card is filed under the clicked goal.
    const fresh = await engine.propose(id, { action: { ...merge42, goalId: goal.id } }, undefined, click);
    if ('error' in fresh) throw new Error(fresh.error);
    expect(store.message(id, fresh.actionId)).toMatchObject({ status: 'pending', action: { goalId: goal.id } });

    // Waiting under another goal: the click moves it, and only its goal changes.
    const before = store.message(id, fresh.actionId) as Extract<ManagerMessage, { kind: 'action' }>;
    expect(await engine.propose(id, { action: { ...merge42, goalId: other.id } }, undefined, click)).toEqual({ actionId: fresh.actionId, status: 'pending' });
    expect(store.message(id, fresh.actionId)).toEqual({ ...before, action: { ...before.action, goalId: other.id } });

    // A checks hold moves the same way, so its card comes back in the clicked goal.
    pr.checks = ['pending'];
    await engine.checksTick();
    expect(store.state(id).checksHolds).toHaveLength(1);
    expect(await engine.propose(id, { action: { ...merge42, goalId: goal.id } }, undefined, click)).toMatchObject({ waitingOnChecks: true });
    expect(store.state(id).checksHolds[0]!.action).toMatchObject({ goalId: goal.id });
  });

  it('a click after the PR moved replaces the stale card with a held one for the current head', async () => {
    const { engine, store, pr, mergeCalls, id } = await setup({ mergeProposals: 'auto' });
    pr.checks = ['failing'];
    await engine.propose(id, { action: merge42 });
    const [stale] = mergeCards(store, id);
    pr.head = 'c'.repeat(40);
    pr.checks = ['passing'];
    const clicked = await engine.propose(id, { action: merge42 }, undefined, { holdAutoMerge: 'Approve this merge in the cockpit' });
    if ('error' in clicked) throw new Error(clicked.error);
    expect(clicked.actionId).not.toBe(stale!.id);
    expect(store.message(id, stale!.id)).toMatchObject({ status: 'dismissed' });
    expect(store.message(id, clicked.actionId)).toMatchObject({ status: 'pending', autoMergeHeld: true, action: { headSha: 'c'.repeat(40) } });
    await (engine as unknown as { mergeWaitingCards(id: string): Promise<void> }).mergeWaitingCards(id);
    expect(mergeCalls).toEqual([]);
  });

  it('a click while the manager’s merge waits for checks leaves that hold as it is', async () => {
    const { engine, store, pr, mergeCalls, id } = await setup({ mergeProposals: 'auto', mergeWaitForChecks: true });
    pr.checks = ['pending'];
    const manager = await engine.propose(id, { action: merge42 });
    expect(manager).toMatchObject({ waitingOnChecks: true });
    const before = store.state(id).checksHolds;
    expect(await engine.propose(id, { action: merge42 }, undefined, { holdAutoMerge: 'Approve this merge in the cockpit' }))
      .toEqual({ actionId: (manager as { actionId: string }).actionId, status: 'pending', waitingOnChecks: true });
    expect(store.state(id).checksHolds).toEqual(before);
    pr.checks = ['passing'];
    await engine.checksTick();
    expect(mergeCalls).toEqual([42]);
  });

  it('a click holds its own card only under Merge automatically', async () => {
    const { engine, store, id } = await setup({ mergeProposals: 'card' });
    expect(await engine.propose(id, { action: merge42 }, undefined, { holdAutoMerge: 'Approve this merge in the cockpit' })).not.toHaveProperty('autoMerge');
    const [card] = mergeCards(store, id);
    expect(card).toMatchObject({ status: 'pending' });
    expect(card).not.toHaveProperty('autoMergeHeld');
  });

  it('a shown card steps back when checks restart, and new commits come back as a card, not a merge', async () => {
    const { engine, store, pr, mergeCalls, id } = await setup({ mergeProposals: 'auto', mergeWaitForChecks: true });
    pr.checks = ['failing'];
    const first = await engine.propose(id, { action: merge42 });
    if ('error' in first) throw new Error(first.error);
    expect(store.message(id, first.actionId)).toMatchObject({ status: 'pending' });

    pr.head = 'c'.repeat(40);
    pr.checks = ['pending'];
    await engine.checksTick();
    expect(store.message(id, first.actionId)).toMatchObject({ status: 'dismissed' });
    expect(mergeCards(store, id).filter((card) => card.status === 'pending')).toHaveLength(0);

    pr.checks = ['passing'];
    await engine.checksTick();
    const back = mergeCards(store, id).filter((card) => card.status === 'pending');
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ autoMergeHeld: true, action: { headSha: 'c'.repeat(40) } });
    expect(mergeCalls).toEqual([]);
  });

  it('polls a card proposed on green checks, so it steps back when a push restarts them', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { engine, store, pr, id } = await setup({ mergeWaitForChecks: true });
      const first = await engine.propose(id, { action: merge42 });
      if ('error' in first) throw new Error(first.error);
      pr.head = 'c'.repeat(40);
      pr.checks = ['pending'];
      await vi.advanceTimersByTimeAsync(60_000);
      expect(store.message(id, first.actionId)).toMatchObject({ status: 'dismissed' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('a pending check GitHub does not require holds nothing', async () => {
    const { engine, store, pr, id } = await setup({ mergeWaitForChecks: true });
    pr.checks = ['passing', 'pending'];
    pr.optional = [1];
    expect(await engine.propose(id, { action: merge42 })).not.toHaveProperty('waitingOnChecks');
    expect(mergeCards(store, id)).toHaveLength(1);
  });

  it('keeps the hold when proposing after the checks fails for a moment', async () => {
    const { engine, store, pr, id } = await setup({ mergeWaitForChecks: true });
    pr.checks = ['pending'];
    await engine.propose(id, { action: merge42 });
    pr.checks = ['passing'];
    pr.failCall = pr.calls + 2; // the tick's checks read passes, the proposal's own read fails
    await engine.checksTick();
    expect(mergeCards(store, id)).toHaveLength(0);
    await engine.checksTick();
    expect(mergeCards(store, id).map((card) => card.status)).toEqual(['pending']);
  });

  it('a goal override turns the wait on or off over the workspace', async () => {
    const { engine, store, goalsStore, pr, id, goal } = await setup({ mergeWaitForChecks: true });
    pr.checks = ['pending'];
    goalsStore.update(id, goal.id, { settings: { mergeWaitForChecks: 'off' } }, new Date(clock).toISOString());
    expect(await engine.propose(id, { action: { ...merge42, goalId: goal.id } })).not.toHaveProperty('waitingOnChecks');
    expect(mergeCards(store, id)).toHaveLength(1);
  });

  it('stops waiting after 6 hours with one notice', async () => {
    const { engine, store, pr, id } = await setup({ mergeWaitForChecks: true });
    pr.checks = ['pending'];
    await engine.propose(id, { action: merge42 });
    clock += 6 * 60 * 60_000 + 1;
    await engine.checksTick();
    expect(mergeCards(store, id)).toHaveLength(0);
    expect(store.messages(id).filter((message) => message.kind === 'notice' && message.text.includes('Stopped waiting for checks on #42'))).toHaveLength(1);
    pr.checks = ['passing'];
    await engine.checksTick();
    expect(mergeCards(store, id)).toHaveLength(0);
  });

  it('a card held on unjudged commits steps back and returns as a card, never an automatic merge', async () => {
    const { engine, store, pr, mergeCalls, id } = await setup({ mergeProposals: 'auto', mergeWaitForChecks: true });
    pr.checks = ['failing'];
    const first = await engine.propose(id, { action: merge42 });
    if ('error' in first) throw new Error(first.error);
    const card = store.message(id, first.actionId);
    if (card?.kind !== 'action' || card.action.type !== 'merge-pr') throw new Error('no card');
    // A push moved it to H2 and the auto-merge watch held it there (engine `movedTo`).
    pr.head = 'c'.repeat(40);
    store.persistMessage(id, { ...card, action: { ...card.action, headSha: pr.head }, autoMergeHeld: true });

    pr.checks = ['pending'];
    await engine.checksTick();
    expect(store.message(id, first.actionId)).toMatchObject({ status: 'dismissed' });
    pr.checks = ['passing'];
    await engine.checksTick();
    const back = mergeCards(store, id).filter((message) => message.status === 'pending');
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ autoMergeHeld: true, action: { headSha: 'c'.repeat(40) } });
    expect(mergeCalls).toEqual([]);
  });

  it('the auto-merge watch holds a waiting card whose checks run, without a “couldn’t merge” notice', async () => {
    const { engine, store, pr, mergeCalls, id } = await setup({ mergeWaitForChecks: true });
    pr.checks = ['failing'];
    const first = await engine.propose(id, { action: merge42 });
    if ('error' in first) throw new Error(first.error);
    pr.checks = ['pending'];
    await engine.update(id, { mergeProposals: 'auto' });
    await engine.pendingAutoMerges;
    expect(store.message(id, first.actionId)).toMatchObject({ status: 'dismissed' });
    expect(store.state(id).checksHolds).toHaveLength(1);
    expect(mergeCalls).toEqual([]);
    expect(store.messages(id).some((message) => message.kind === 'notice' && message.text.includes('Couldn’t merge'))).toBe(false);
  });

  it('a hold arms the poll, which proposes the merge once checks pass', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { engine, store, pr, id } = await setup({ mergeWaitForChecks: true });
      const tick = vi.spyOn(engine, 'checksTick');
      pr.checks = ['pending'];
      await engine.propose(id, { action: merge42 });
      pr.checks = ['passing'];
      await vi.advanceTimersByTimeAsync(59_000);
      expect(tick).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(tick).toHaveBeenCalledTimes(1);
      await tick.mock.results[0]?.value;
      expect(mergeCards(store, id).map((card) => card.status)).toEqual(['pending']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a goal set to On waits even when the workspace does not', async () => {
    const { engine, store, goalsStore, pr, id, goal } = await setup();
    pr.checks = ['pending'];
    goalsStore.update(id, goal.id, { settings: { mergeWaitForChecks: 'on' } }, new Date(clock).toISOString());
    expect(await engine.propose(id, { action: { ...merge42, goalId: goal.id } })).toMatchObject({ waitingOnChecks: true });
    expect(mergeCards(store, id)).toHaveLength(0);
  });

  it('turning the option off proposes a held merge on the next poll', async () => {
    const { engine, store, pr, id } = await setup({ mergeWaitForChecks: true });
    pr.checks = ['pending'];
    await engine.propose(id, { action: merge42 });
    await engine.update(id, { mergeWaitForChecks: false });
    await engine.checksTick();
    expect(mergeCards(store, id).map((card) => card.status)).toEqual(['pending']);
    expect(store.state(id).checksHolds).toHaveLength(0);
  });

  it('a PR closed while held is dropped quietly', async () => {
    const { engine, store, pr, id } = await setup({ mergeWaitForChecks: true });
    pr.checks = ['pending'];
    await engine.propose(id, { action: merge42 });
    const notices = store.messages(id).filter((message) => message.kind === 'notice').length;
    pr.state = 'closed';
    await engine.checksTick();
    expect(mergeCards(store, id)).toHaveLength(0);
    expect(store.state(id).checksHolds).toHaveLength(0);
    expect(store.messages(id).filter((message) => message.kind === 'notice')).toHaveLength(notices);
  });

  it('keeps held merges across a restart', async () => {
    const { engine, store, pr, id } = await setup({ mergeWaitForChecks: true });
    pr.checks = ['pending'];
    await engine.propose(id, { action: merge42, reason: 'Ready' });
    const reread = new ManagerStore(() => {});
    expect(reread.state(id).checksHolds).toEqual([expect.objectContaining({ action: expect.objectContaining({ number: 42 }), reason: 'Ready' })]);
  });

  it('a fresh engine releases a hold saved before the restart', async () => {
    const { engine: first, pr, mergeCalls, id } = await setup({ mergeWaitForChecks: true });
    pr.checks = ['pending'];
    await first.propose(id, { action: merge42, reason: 'Ready' });
    await first.shutdown();
    engine = undefined;

    const store = new ManagerStore(() => {});
    engine = build(store, new GoalsStore(() => {}), pr, mergeCalls);
    pr.checks = ['passing'];
    await engine.checksTick();
    expect(mergeCards(store, id).map((card) => ({ status: card.status, reason: card.reason }))).toEqual([{ status: 'pending', reason: 'Ready' }]);
    expect(store.state(id).checksHolds).toHaveLength(0);
  });

  it('drops a restored hold older than 6 hours even with the option turned off', async () => {
    const { engine: first, pr, mergeCalls, id } = await setup({ mergeProposals: 'auto', mergeWaitForChecks: true });
    pr.checks = ['pending'];
    await first.propose(id, { action: merge42 });
    await first.update(id, { mergeWaitForChecks: false });
    await first.shutdown();
    engine = undefined;

    clock += 3 * 24 * 60 * 60_000;
    const store = new ManagerStore(() => {});
    engine = build(store, new GoalsStore(() => {}), pr, mergeCalls);
    pr.checks = ['passing'];
    await engine.checksTick();
    expect(mergeCalls).toEqual([]);
    expect(mergeCards(store, id)).toHaveLength(0);
    expect(store.messages(id).filter((message) => message.kind === 'notice' && message.text.includes('Stopped waiting for checks on #42'))).toHaveLength(1);
  });

  it('a damaged saved hold drops only itself', async () => {
    const { engine: first, store, pr, id } = await setup({ mergeWaitForChecks: true });
    pr.checks = ['pending'];
    await first.propose(id, { action: merge42 });
    store.updateState(id, (state) => ({ ...state, checksHolds: [{ id: 'broken', since: 'yesterday' } as never, ...state.checksHolds] }));
    const reread = new ManagerStore(() => {});
    expect(reread.state(id).checksHolds.map((hold) => hold.action)).toEqual([expect.objectContaining({ number: 42 })]);
  });
});
