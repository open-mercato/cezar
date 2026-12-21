import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GithubData, GithubPrMergeState, ManagerMessage } from '@open-mercato/cezar-contract';
import type { AgentRunner, AgentRunSpec, AgentSession, RunnerId } from '../core/agent-runner.ts';
import { ManagerEngine } from './engine.ts';
import { GoalsStore } from './goals-store.ts';
import { ManagerStore } from './store.ts';
import type { ManagerProjectSource } from './snapshot.ts';

function quietBackend() {
  const specs: AgentRunSpec[] = [];
  const runner = {
    backend: 'claude',
    startSession(spec: AgentRunSpec): AgentSession {
      specs.push(spec);
      return {
        result: Promise.resolve({ text: '', toolCalls: [], tokensUsed: 0 }),
        sendMessage: () => false,
        end: () => undefined,
        interrupt: () => undefined,
        open: true,
      } as unknown as AgentSession;
    },
    run: () => { throw new Error('unused'); },
    interrupt: async () => undefined,
  } as unknown as AgentRunner;
  return { runner, specs };
}

type Pr = Pick<GithubPrMergeState, 'state' | 'headSha' | 'mergeable' | 'reviewDecision' | 'checks' | 'checksTier'>;
const pending = (head: string): Pr => ({ state: 'open', headSha: head, mergeable: 'unknown', reviewDecision: 'review-required', checksTier: 'detailed', checks: [{ name: 'unit', state: 'pending', required: true }] });
const ready = (head: string): Pr => ({ ...pending(head), mergeable: 'mergeable', checks: [{ name: 'unit', state: 'passing', required: true }] });

describe('cez-manager watch: PR watch subscriptions wake the manager without a user message', () => {
  let home: string;
  let store: ManagerStore;
  let backend: ReturnType<typeof quietBackend>;
  let engine: ManagerEngine;
  let github: Map<number, Pr>;
  let reads: number[];
  let goals: GoalsStore;
  let build: () => ManagerEngine;
  const previous = process.env.CEZ_HOME;
  const project: ManagerProjectSource = { id: 'alpha', name: 'alpha', root: '/alpha', available: true, runs: () => [], automationFailures: () => [] };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-pr-watch-'));
    process.env.CEZ_HOME = home;
    store = new ManagerStore(() => undefined);
    backend = quietBackend();
    github = new Map();
    reads = [];
    goals = new GoalsStore(() => undefined);
    build = () => new ManagerEngine({
      goalsStore: goals,
      store,
      emit: () => undefined,
      projects: async () => [project],
      github: {
        list: async (): Promise<GithubData> => ({ available: true, issues: [], prs: [] }),
        refStatus: async () => ({ available: true, prs: {}, issues: {}, recheckAfterMs: null }),
      },
      defaultRunner: async (): Promise<RunnerId> => 'claude',
      accountError: async () => null,
      costVisible: () => true,
      runnerFor: () => backend.runner,
      retryDelayMs: 0,
      request: async (path) => {
        const match = /\/github\/prs\/(\d+)\/merge-state$/.exec(path);
        if (!match) return Response.json({ ok: true });
        const pr = Number(match[1]);
        reads.push(pr);
        const state = github.get(pr);
        return Response.json(state ? { available: true, mergeState: state } : { available: false, reason: 'synthetic offline' });
      },
    });
    engine = build();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await engine.shutdown();
    process.env.CEZ_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });

  const manager = async () => {
    const created = await engine.create({ instructions: 'Merge ready PRs', projects: 'all', cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    return created.id;
  };
  const prompts = () => backend.specs.map((spec) => spec.userPrompt ?? '');
  const cards = (id: string) => store.messages(id).filter((message): message is Extract<ManagerMessage, { kind: 'assistant' }> => message.kind === 'assistant' && message.prWatch !== undefined);

  it('two PRs turning green and mergeable five minutes apart each get a manager turn within 60 s, with no user input', async () => {
    const id = await manager();
    github.set(301, pending('aaaa0301'));
    github.set(302, pending('bbbb0302'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (const pr of [301, 302]) {
      const added = await engine.addPrWatch(id, { projectId: 'alpha', pr, conditions: ['ci-green', 'mergeable'] });
      expect(added).toMatchObject({ holdsNow: [] });
    }
    // Quiet for a while: reads back off, nothing wakes the manager.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(backend.specs).toHaveLength(0);

    github.set(301, ready('aaaa0301'));
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(backend.specs).toHaveLength(1));
    expect(prompts()[0]).toContain('[cez-manager:followup]');
    expect(prompts()[0]).toContain('PR #301');
    expect(prompts()[0]).toContain('ci-green, mergeable at head aaaa0301');
    expect(cards(id).map((card) => card.prWatch)).toEqual([expect.objectContaining({ pr: 301, conditions: ['ci-green', 'mergeable'], head: 'aaaa0301' })]);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(backend.specs).toHaveLength(1);
    github.set(302, ready('bbbb0302'));
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(backend.specs).toHaveLength(2));
    expect(prompts()[1]).toContain('PR #302');
    expect(prompts()[1]).not.toContain('PR #301');
    expect(store.messages(id).some((message) => message.kind === 'user')).toBe(false);
  });

  it('fires once per (PR, head, condition): a flap on the same head is quiet, a new head fires again', async () => {
    const id = await manager();
    github.set(401, pending('cccc0401'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await engine.addPrWatch(id, { projectId: 'alpha', pr: 401, conditions: ['ci-green'] });
    github.set(401, ready('cccc0401'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cards(id)).toHaveLength(1);
    // A re-run of the checks on the same head turns green again: already reported.
    github.set(401, pending('cccc0401'));
    await vi.advanceTimersByTimeAsync(60_000);
    github.set(401, ready('cccc0401'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cards(id)).toHaveLength(1);
    // New commits, green again: news.
    github.set(401, pending('dddd0401'));
    await vi.advanceTimersByTimeAsync(60_000);
    github.set(401, ready('dddd0401'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cards(id).map((card) => card.prWatch?.head)).toEqual(['cccc0401', 'dddd0401']);
  });

  it('ends the subscription when the PR merges, and stops reading it', async () => {
    const id = await manager();
    github.set(501, pending('eeee0501'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await engine.addPrWatch(id, { projectId: 'alpha', pr: 501, conditions: ['ci-green', 'merged-or-closed'] });
    github.set(501, { ...ready('eeee0501'), state: 'merged' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cards(id).map((card) => card.prWatch)).toEqual([expect.objectContaining({ pr: 501, conditions: ['merged-or-closed'], ended: 'merged' })]);
    expect(engine.listPrWatches(id)).toEqual({ watches: [] });
    const seen = reads.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(reads.length).toBe(seen);
  });

  it('a watch without merged-or-closed still ends on a merge, leaving a note instead of a card', async () => {
    const id = await manager();
    github.set(502, pending('ffff0502'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await engine.addPrWatch(id, { projectId: 'alpha', pr: 502, conditions: ['conflicting'] });
    github.set(502, { ...pending('ffff0502'), state: 'closed' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cards(id)).toHaveLength(0);
    expect(engine.listPrWatches(id)).toEqual({ watches: [] });
    expect(store.state(id).notes.some((note) => note.includes('PR #502') && note.includes('closed'))).toBe(true);
  });

  it('reports conditions that already hold instead of firing them, and refuses a PR already merged', async () => {
    const id = await manager();
    github.set(601, ready('abcd0601'));
    github.set(602, { ...ready('abcd0602'), state: 'merged' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const added = await engine.addPrWatch(id, { projectId: 'alpha', pr: 601, conditions: ['ci-green', 'conflicting'] });
    expect(added).toMatchObject({ holdsNow: ['ci-green'], watch: { pr: 601, conditions: ['ci-green', 'conflicting'], head: 'abcd0601' } });
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(cards(id)).toHaveLength(0);
    expect(await engine.addPrWatch(id, { projectId: 'alpha', pr: 602, conditions: ['ci-green'] })).toMatchObject({ status: 409 });
    expect(await engine.addPrWatch(id, { projectId: 'beta', pr: 1, conditions: ['ci-green'] })).toMatchObject({ status: 403 });
  });

  it('a removed watch stops waking the manager', async () => {
    const id = await manager();
    github.set(701, pending('aaaa0701'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const added = await engine.addPrWatch(id, { projectId: 'alpha', pr: 701, conditions: ['ci-green'] });
    if ('error' in added) throw new Error(added.error);
    expect(await engine.removePrWatch(id, added.watch.id)).toEqual({ removed: true });
    github.set(701, ready('aaaa0701'));
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(cards(id)).toHaveLength(0);
  });

  it('a main-chat watch and a goal watch on the same PR each get their own card', async () => {
    const id = await manager();
    const goal = goals.create(id, { title: 'Ship the widget sync' }, new Date().toISOString());
    github.set(801, pending('aaaa0801'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const main = await engine.addPrWatch(id, { projectId: 'alpha', pr: 801, conditions: ['ci-green'], noGoal: true });
    const inGoal = await engine.addPrWatch(id, { projectId: 'alpha', pr: 801, conditions: ['ci-green'], goalId: goal.id });
    if ('error' in main || 'error' in inGoal) throw new Error('watch refused');
    expect(main.watch.id).not.toBe(inGoal.watch.id);
    github.set(801, ready('aaaa0801'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cards(id).map((card) => card.prWatch?.watchId)).toEqual([main.watch.id]);
    const goalCards = goals.allMessages(id, goal.id).filter((message) => message.kind === 'assistant' && message.prWatch !== undefined);
    expect(goalCards.map((card) => card.kind === 'assistant' ? card.prWatch?.watchId : undefined)).toEqual([inGoal.watch.id]);
    await vi.waitFor(() => expect(backend.specs.length).toBeGreaterThanOrEqual(1));
  });

  it('caps wakes at 12 an hour per watch', async () => {
    const id = await manager();
    github.set(901, pending('head0000'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await engine.addPrWatch(id, { projectId: 'alpha', pr: 901, conditions: ['ci-green'] });
    for (let n = 1; n <= 14; n += 1) {
      github.set(901, ready(`head${String(n).padStart(4, '0')}`));
      await vi.advanceTimersByTimeAsync(31_000);
    }
    expect(cards(id)).toHaveLength(12);
    expect(store.state(id).prWatches[0]?.turns).toHaveLength(12);
  });

  it('ends a watch after 7 days without a merge or close', async () => {
    const id = await manager();
    github.set(902, pending('aaaa0902'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await engine.addPrWatch(id, { projectId: 'alpha', pr: 902, conditions: ['ci-green'] });
    const old = new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString();
    store.updateState(id, (state) => ({ ...state, prWatches: state.prWatches.map((watch) => ({ ...watch, createdAt: old })) }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(engine.listPrWatches(id)).toEqual({ watches: [] });
    expect(store.state(id).notes.some((note) => note.includes('PR #902') && note.includes('7 days'))).toBe(true);
    const seen = reads.length;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(reads.length).toBe(seen);
  });

  it('refuses a 31st watch', async () => {
    const id = await manager();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (let pr = 1; pr <= 30; pr += 1) expect(await engine.addPrWatch(id, { projectId: 'alpha', pr, conditions: ['ci-green'] })).toMatchObject({ unread: true });
    expect(await engine.addPrWatch(id, { projectId: 'alpha', pr: 31, conditions: ['ci-green'] })).toMatchObject({ status: 409 });
    // Adding to a PR already watched is not a new watch.
    expect(await engine.addPrWatch(id, { projectId: 'alpha', pr: 30, conditions: ['mergeable'] })).toMatchObject({ watch: { conditions: ['ci-green', 'mergeable'] } });
  });

  it('resubscribes stored watches at boot and salvages a corrupt entry', async () => {
    const id = await manager();
    github.set(903, pending('aaaa0903'));
    await engine.addPrWatch(id, { projectId: 'alpha', pr: 903, conditions: ['ci-green'] });
    store.updateState(id, (state) => ({ ...state, prWatches: [...state.prWatches, { id: 'broken', pr: 'not a number' } as never] }));
    await engine.shutdown();
    const reread = new ManagerStore(() => undefined);
    expect(reread.state(id).prWatches.map((watch) => watch.pr)).toEqual([903]);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    store = reread;
    engine = build();
    engine.start();
    github.set(903, ready('aaaa0903'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cards(id).map((card) => card.prWatch?.pr)).toEqual([903]);
  });
});
