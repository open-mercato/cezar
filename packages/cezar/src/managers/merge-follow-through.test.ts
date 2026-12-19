import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagerMessage } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { ManagerEngine } from './engine.ts';
import { GoalsStore } from './goals-store.ts';
import { ManagerStore } from './store.ts';

type SyntheticPr = {
  number: number;
  baseRef: string;
  headSha: string;
  state: 'open' | 'merged' | 'closed';
  mergeable: 'mergeable' | 'conflicting' | 'unknown';
  checks?: Array<{ name: string; state: 'passing' | 'failing' | 'pending'; required: boolean | null }>;
};

describe('Merge-card follow-through', () => {
  let home: string;
  let engine: ManagerEngine | undefined;
  let clock: number;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-merge-follow-'));
    vi.stubEnv('CEZ_HOME', home);
    clock = Date.parse('2026-12-01T10:00:00.000Z');
  });

  afterEach(async () => {
    await engine?.shutdown();
    engine = undefined;
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  function buildHarness(options: {
    prs: Map<number, SyntheticPr>;
    listPrs?: number[];
    runs?: RunRecord[];
    refConflicts?: () => number[];
    mergeImpl?: (
      number: number,
      pr: SyntheticPr,
      input: { method: 'squash' | 'merge' | 'rebase'; expectedHeadSha: string },
    ) => Promise<{ ok: true } | { ok: false; error: string; code?: string }>;
  }) {
    const store = new ManagerStore(() => {});
    const goalsStore = new GoalsStore(() => {});
    const mergeCalls: number[] = [];
    const mergeStateReads: Array<{ number: number; refresh: boolean }> = [];
    const refStatusCalls: number[][] = [];
    const tracked: string[] = [];

    engine = new ManagerEngine({
      store,
      goalsStore,
      emit: () => {},
      projects: async () => [{ id: 'demo', name: 'Demo', root: home, available: true, runs: () => options.runs ?? [], automationFailures: () => [] }],
      github: {
        list: async () => ({
          available: true,
          issues: [],
          prs: (options.listPrs ?? []).map((number) => ({
            kind: 'pr' as const,
            number,
            title: `Synthetic PR #${number}`,
            author: 'synthetic-dev',
            createdAt: '2026-12-01T09:00:00.000Z',
            labels: [],
            url: `https://github.com/example-org/demo/pull/${number}`,
            comments: 0,
          })),
        }),
        refStatus: async (_root, prs) => {
          refStatusCalls.push([...prs]);
          return {
            available: true,
            prs: Object.fromEntries(prs.map((n) => [n, 'open' as const])),
            issues: {},
            conflicts: options.refConflicts?.() ?? [],
            recheckAfterMs: null,
          };
        },
      },
      defaultRunner: async () => 'claude',
      accountError: async () => null,
      request: async (path) => {
        const match = /\/github\/prs\/(\d+)\/merge-state(\?refresh=1)?$/.exec(path);
        if (match) {
          const number = Number(match[1]);
          const refresh = Boolean(match[2]);
          mergeStateReads.push({ number, refresh });
          const pr = options.prs.get(number);
          if (!pr) return Response.json({ available: false, reason: 'not found' });
          return Response.json({
            available: true,
            mergeState: {
              number: pr.number,
              title: `Synthetic PR #${pr.number}`,
              url: `https://github.com/example-org/demo/pull/${pr.number}`,
              state: pr.state,
              isDraft: false,
              headRef: `feat/pr-${pr.number}`,
              baseRef: pr.baseRef,
              headSha: pr.headSha,
              mergeable: pr.mergeable,
              reviewDecision: 'approved',
              checks: pr.checks ?? [],
              checksTier: 'detailed',
              methods: ['squash'],
              defaultMethod: 'squash',
              eligibility: pr.mergeable === 'conflicting' ? 'blocked' : 'ready',
              blockers: pr.mergeable === 'conflicting' ? [{ code: 'conflicts', message: 'Conflicts must be resolved before merging.' }] : [],
              canMerge: pr.mergeable === 'mergeable',
              canOverride: false,
            },
          });
        }
        return Response.json({ ok: true });
      },
      merge: async (_projectId, number, input) => {
        mergeCalls.push(number);
        const pr = options.prs.get(number)!;
        if (options.mergeImpl) {
          const res = await options.mergeImpl(number, pr, { method: input.method, expectedHeadSha: input.expectedHeadSha });
          if (!res.ok) return { merged: false, status: 409, error: res.error, ...(res.code ? { code: res.code } : {}) };
        } else if (pr.mergeable === 'conflicting') {
          return { merged: false, status: 409, error: 'Merge conflict: resolve the conflicts before merging.' };
        }
        pr.state = 'merged';
        return {
          number,
          url: `https://github.com/example-org/demo/pull/${number}`,
          method: input.method,
          merged: true,
          outcome: 'merged',
          mergeCommitSha: 'f'.repeat(40),
        };
      },
      telemetry: { track: (name: string, label?: string) => { tracked.push(`${name}:${label ?? ''}`); }, timing: () => {} } as never,
      costVisible: () => false,
      now: () => clock,
      followupCoalesceMs: 60_000,
    });

    return { engine, store, goalsStore, mergeCalls, mergeStateReads, refStatusCalls, tracked };
  }

  const ownedRun = (id: string, number: number, status = 'running') => ({
    id, title: `Synthetic task ${id}`, status, workflow: 'quick-task', createdAt: '2026-12-01T09:00:00.000Z', steps: [], tokensUsed: 0,
    prRefs: [{ number, origin: 'marker', at: '2026-12-01T09:00:00.000Z' }],
  }) as unknown as RunRecord;

  const mergeCard = (store: ManagerStore, id: string, number: number) =>
    store.messages(id).find((m): m is Extract<ManagerMessage, { kind: 'action' }> =>
      m.kind === 'action' && m.action.type === 'merge-pr' && m.action.number === number);

  it('marks sibling merge cards blocked: conflicts on the same base and wakes the manager once', async () => {
    const prs = new Map<number, SyntheticPr>([
      [101, { number: 101, baseRef: 'release/1.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'mergeable' }],
      [102, { number: 102, baseRef: 'release/1.x', headSha: '2'.repeat(40), state: 'open', mergeable: 'mergeable' }],
      [103, { number: 103, baseRef: 'release/1.x', headSha: '3'.repeat(40), state: 'open', mergeable: 'mergeable' }],
      [104, { number: 104, baseRef: 'main', headSha: '4'.repeat(40), state: 'open', mergeable: 'mergeable' }],
    ]);
    const { engine, store, mergeStateReads } = buildHarness({
      prs,
      mergeImpl: async (number) => {
        if (number === 101) {
          prs.get(102)!.mergeable = 'conflicting';
          prs.get(103)!.mergeable = 'conflicting';
        }
        return { ok: true };
      },
    });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;

    const p101 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 101, method: 'squash' } });
    await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 102, method: 'squash' } });
    await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 103, method: 'squash' } });
    await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 104, method: 'squash' } });
    if ('error' in p101) throw new Error(p101.error);

    mergeStateReads.length = 0;
    const decided = await engine.decide(id, p101.actionId, 'approve');
    expect(decided).toEqual({ ok: true });
    await engine.pendingMergeFollowThrough;

    expect(mergeCard(store, id, 102)).toMatchObject({
      status: 'pending',
      mergeError: { reason: 'Blocked: conflicts' },
      conflictRearm: { headSha: '2'.repeat(40), retryMode: 'rearm-only' },
    });
    expect(mergeCard(store, id, 103)).toMatchObject({
      status: 'pending',
      mergeError: { reason: 'Blocked: conflicts' },
      conflictRearm: { headSha: '3'.repeat(40), retryMode: 'rearm-only' },
    });
    // PR #104 is on a different base branch (`main`): untouched and never re-read.
    expect(mergeCard(store, id, 104)?.mergeError).toBeUndefined();
    expect(mergeStateReads.some((r) => r.number === 104)).toBe(false);

    // One coalesced sibling-conflicts follow-up entry naming both #102 and #103.
    const conflictFollowups = store.state(id).followups.filter((f) => f.ledger.startsWith('sibling-conflicts:'));
    expect(conflictFollowups).toHaveLength(1);
    expect(conflictFollowups[0]?.line).toContain('demo#102');
    expect(conflictFollowups[0]?.line).toContain('demo#103');
  });

  it('wakes the manager once per head for a task-owned PR without a merge card that conflicts on the same base', async () => {
    const prs = new Map<number, SyntheticPr>([
      [201, { number: 201, baseRef: 'release/2.x', headSha: 'a'.repeat(40), state: 'open', mergeable: 'mergeable' }],
      [202, { number: 202, baseRef: 'release/2.x', headSha: 'b'.repeat(40), state: 'open', mergeable: 'mergeable' }],
      [203, { number: 203, baseRef: 'main', headSha: 'c'.repeat(40), state: 'open', mergeable: 'conflicting' }],
      [204, { number: 204, baseRef: 'release/2.x', headSha: 'd'.repeat(40), state: 'open', mergeable: 'mergeable' }],
      [205, { number: 205, baseRef: 'release/2.x', headSha: 'e'.repeat(40), state: 'open', mergeable: 'conflicting' }],
    ]);
    let conflicts: number[] = [];
    const { engine, store, refStatusCalls } = buildHarness({
      prs,
      // #205 is a contributor's PR no workspace task owns: never swept.
      listPrs: [201, 202, 203, 204, 205],
      runs: [ownedRun('task-202', 202), ownedRun('task-203', 203)],
      refConflicts: () => conflicts,
      mergeImpl: async (number) => {
        if (number === 201) {
          prs.get(202)!.mergeable = 'conflicting';
          conflicts = [202, 203, 205];
        }
        return { ok: true };
      },
    });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;

    const p201 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 201, method: 'squash' } });
    if ('error' in p201) throw new Error(p201.error);

    await engine.decide(id, p201.actionId, 'approve');
    await engine.pendingMergeFollowThrough;

    expect(refStatusCalls).toEqual([[202, 203]]);
    const conflictFollowups = () => store.state(id).followups.filter((f) => f.ledger.startsWith('sibling-conflicts:'));
    expect(conflictFollowups()).toHaveLength(1);
    expect(conflictFollowups()[0]?.line).toContain('demo#202');
    expect(conflictFollowups()[0]?.line).not.toContain('demo#203');
    expect(conflictFollowups()[0]?.line).not.toContain('demo#205');

    // A later merge on the same base: #202 still conflicts at the same head, so it is not reported again.
    store.updateState(id, (current) => ({ ...current, followups: [] }));
    engine.pullRequestMerged('demo', 204, 'release/2.x');
    await engine.pendingMergeFollowThrough;
    expect(conflictFollowups()).toHaveLength(0);

    // A new head that conflicts again is news.
    prs.get(202)!.headSha = 'f'.repeat(40);
    engine.pullRequestMerged('demo', 204, 'release/2.x');
    await engine.pendingMergeFollowThrough;
    expect(conflictFollowups()).toHaveLength(1);
    expect(conflictFollowups()[0]?.line).toContain('demo#202');
  });

  it('reports a card-less conflicting sibling once per head, not again on the next merge', async () => {
    const prs = new Map<number, SyntheticPr>([
      [211, { number: 211, baseRef: 'release/2.x', headSha: 'a'.repeat(40), state: 'open', mergeable: 'mergeable' }],
      [212, { number: 212, baseRef: 'release/2.x', headSha: 'b'.repeat(40), state: 'open', mergeable: 'conflicting' }],
      [213, { number: 213, baseRef: 'release/2.x', headSha: 'c'.repeat(40), state: 'open', mergeable: 'mergeable' }],
    ]);
    const { engine, store } = buildHarness({ prs, runs: [ownedRun('task-212', 212)], refConflicts: () => [212] });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    const sibling = () => store.state(id).followups.filter((f) => f.ledger.startsWith('sibling-conflicts:'));

    const p211 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 211, method: 'squash' } });
    if ('error' in p211) throw new Error(p211.error);
    await engine.decide(id, p211.actionId, 'approve');
    await engine.pendingMergeFollowThrough;
    expect(sibling()).toHaveLength(1);
    expect(sibling()[0]?.line).toContain('demo#212');

    // The follow-up was delivered; #212 stays conflicting at the same head while #213 merges.
    store.updateState(id, (current) => ({ ...current, followups: [] }));
    const p213 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 213, method: 'squash' } });
    if ('error' in p213) throw new Error(p213.error);
    await engine.decide(id, p213.actionId, 'approve');
    await engine.pendingMergeFollowThrough;
    expect(sibling()).toHaveLength(0);

    // A new head on #212 that still conflicts is news again.
    prs.get(212)!.headSha = 'd'.repeat(40);
    engine.pullRequestMerged('demo', 999, 'release/2.x');
    await engine.pendingMergeFollowThrough;
    expect(sibling()).toHaveLength(1);
  });

  it('automatically retries an approved conflict-failed card once a new mergeable head lands', async () => {
    const prs = new Map<number, SyntheticPr>([
      [301, { number: 301, baseRef: 'release/3.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'conflicting' }],
    ]);
    const { engine, store, mergeCalls, tracked } = buildHarness({ prs });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;

    const p301 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 301, method: 'squash' } });
    if ('error' in p301) throw new Error(p301.error);

    const refused = await engine.decide(id, p301.actionId, 'approve');
    expect('error' in refused).toBe(true);
    expect(mergeCalls).toEqual([301]);
    expect(mergeCard(store, id, 301)).toMatchObject({
      status: 'pending',
      mergeError: { reason: 'Merge conflict: resolve the conflicts before merging.' },
      conflictRearm: { headSha: '1'.repeat(40), retryMode: 'approved', method: 'squash' },
    });

    // Same head, even if mergeable flips: does not retry without a new head.
    prs.get(301)!.mergeable = 'mergeable';
    await engine.checkConflictRearm(id, p301.actionId, false);
    expect(mergeCalls).toEqual([301]);
    expect(mergeCard(store, id, 301)?.status).toBe('pending');

    // New head lands and is mergeable: re-arms and automatically retries the approved merge.
    prs.get(301)!.headSha = '2'.repeat(40);
    await engine.checkConflictRearm(id, p301.actionId, false);
    await engine.pendingMergeFollowThrough;

    expect(mergeCalls).toEqual([301, 301]);
    expect(mergeCard(store, id, 301)).toMatchObject({ status: 'done' });
    expect(mergeCard(store, id, 301)?.mergeError).toBeUndefined();
    expect(mergeCard(store, id, 301)?.conflictRearm).toBeUndefined();
    // Only the user's one click counts as a decision.
    expect(tracked.filter((entry) => entry.startsWith('manager_action_decided:'))).toEqual(['manager_action_decided:merge:approve']);
  });

  it('re-arms an unapproved conflict-blocked card on a new mergeable head without bypassing approval', async () => {
    const prs = new Map<number, SyntheticPr>([
      [401, { number: 401, baseRef: 'release/4.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'mergeable' }],
      [402, { number: 402, baseRef: 'release/4.x', headSha: '2'.repeat(40), state: 'open', mergeable: 'mergeable' }],
    ]);
    const { engine, store, mergeCalls } = buildHarness({
      prs,
      mergeImpl: async (number) => {
        if (number === 401) prs.get(402)!.mergeable = 'conflicting';
        return { ok: true };
      },
    });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;

    const p401 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 401, method: 'squash' } });
    const p402 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 402, method: 'squash' } });
    if ('error' in p401 || 'error' in p402) throw new Error('propose failed');

    await engine.decide(id, p401.actionId, 'approve');
    await engine.pendingMergeFollowThrough;
    expect(mergeCard(store, id, 402)?.mergeError?.reason).toBe('Blocked: conflicts');

    // New mergeable head lands on #402: re-arms card cleanly, but NEVER bypasses required approval.
    prs.get(402)!.headSha = '3'.repeat(40);
    prs.get(402)!.mergeable = 'mergeable';
    await engine.checkConflictRearm(id, p402.actionId, false);

    expect(mergeCalls).toEqual([401]);
    expect(mergeCard(store, id, 402)).toMatchObject({
      status: 'pending',
      action: { headSha: '3'.repeat(40) },
    });
    expect(mergeCard(store, id, 402)?.mergeError).toBeUndefined();
    expect(mergeCard(store, id, 402)?.conflictRearm).toBeUndefined();
  });

  it('re-pins and holds a conflict-blocked auto-mode card on a new mergeable head instead of merging it', async () => {
    const prs = new Map<number, SyntheticPr>([
      [501, { number: 501, baseRef: 'release/5.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'conflicting' }],
    ]);
    const { engine, store, mergeCalls } = buildHarness({ prs });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0, mergeProposals: 'auto' });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;

    const p501 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 501, method: 'squash' } });
    if ('error' in p501) throw new Error(p501.error);
    expect(mergeCard(store, id, 501)?.conflictRearm?.retryMode).toBe('auto');

    // The fix push is a head nobody judged: the card points at it and waits, it never merges itself.
    prs.get(501)!.headSha = 'a'.repeat(40);
    prs.get(501)!.mergeable = 'mergeable';
    await engine.checkConflictRearm(id, p501.actionId, false);
    await engine.pendingMergeFollowThrough;
    expect(mergeCalls).toEqual([501]);
    expect(mergeCard(store, id, 501)).toMatchObject({ status: 'pending', autoMergeHeld: true, action: { headSha: 'a'.repeat(40) } });
    expect(mergeCard(store, id, 501)?.mergeError).toBeUndefined();
    expect(mergeCard(store, id, 501)?.conflictRearm).toBeUndefined();

    // Approving it merges.
    await engine.decide(id, p501.actionId, 'approve');
    expect(mergeCalls).toEqual([501, 501]);
    expect(mergeCard(store, id, 501)?.status).toBe('done');
  });

  it('keeps a held card held through a sibling conflict and its fix push', async () => {
    const prs = new Map<number, SyntheticPr>([
      [701, { number: 701, baseRef: 'release/7.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'mergeable' }],
    ]);
    const { engine, store, mergeCalls } = buildHarness({ prs });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0, mergeProposals: 'auto' });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;

    // New commits nobody judged: the card is held, not merged.
    const p701 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 701, method: 'squash' } }, undefined, { checksDone: { unjudged: true } });
    if ('error' in p701) throw new Error(p701.error);
    expect(mergeCard(store, id, 701)).toMatchObject({ status: 'pending', autoMergeHeld: true });

    // A sibling merges and #701 now conflicts.
    prs.get(701)!.mergeable = 'conflicting';
    engine.pullRequestMerged('demo', 700, 'release/7.x');
    await engine.pendingMergeFollowThrough;
    expect(mergeCard(store, id, 701)).toMatchObject({ mergeError: { reason: 'Blocked: conflicts' }, conflictRearm: { retryMode: 'auto' }, autoMergeHeld: true });

    // A fix push makes it mergeable: blocked clears, the head is re-pinned, and it stays held.
    prs.get(701)!.headSha = '2'.repeat(40);
    prs.get(701)!.mergeable = 'mergeable';
    await engine.checkConflictRearm(id, p701.actionId, false);
    await engine.pendingMergeFollowThrough;
    expect(mergeCalls).toEqual([]);
    expect(mergeCard(store, id, 701)).toMatchObject({ status: 'pending', autoMergeHeld: true, action: { headSha: '2'.repeat(40) } });
    expect(mergeCard(store, id, 701)?.mergeError).toBeUndefined();
  });

  it('re-checks a sibling whose mergeability is still unknown after the merge', async () => {
    const prs = new Map<number, SyntheticPr>([
      [801, { number: 801, baseRef: 'release/8.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'mergeable' }],
      [802, { number: 802, baseRef: 'release/8.x', headSha: '2'.repeat(40), state: 'open', mergeable: 'mergeable' }],
    ]);
    const { engine, store } = buildHarness({
      prs,
      mergeImpl: async (number) => {
        if (number === 801) prs.get(802)!.mergeable = 'unknown';
        return { ok: true };
      },
    });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    const p801 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 801, method: 'squash' } });
    await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 802, method: 'squash' } });
    if ('error' in p801) throw new Error(p801.error);

    await engine.decide(id, p801.actionId, 'approve');
    await engine.pendingMergeFollowThrough;
    expect(mergeCard(store, id, 802)?.mergeError).toBeUndefined();

    // Not due yet: nothing changes.
    engine.tick();
    await engine.pendingMergeFollowThrough;
    expect(mergeCard(store, id, 802)?.mergeError).toBeUndefined();

    // GitHub settles on conflicting; the delayed re-check marks the card and wakes the manager.
    prs.get(802)!.mergeable = 'conflicting';
    clock += 20_000;
    engine.tick();
    await engine.pendingMergeFollowThrough;
    expect(mergeCard(store, id, 802)).toMatchObject({ mergeError: { reason: 'Blocked: conflicts' }, conflictRearm: { headSha: '2'.repeat(40) } });
    const conflictFollowups = store.state(id).followups.filter((f) => f.ledger.startsWith('sibling-conflicts:'));
    expect(conflictFollowups).toHaveLength(1);
    expect(conflictFollowups[0]?.line).toContain('demo#802');
  });

  it('re-checks a conflict-failed card as soon as the task fixing its PR ends', async () => {
    const prs = new Map<number, SyntheticPr>([
      [901, { number: 901, baseRef: 'release/9.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'conflicting' }],
    ]);
    const { engine, store, mergeCalls } = buildHarness({ prs });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    const p901 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 901, method: 'squash' } });
    if ('error' in p901) throw new Error(p901.error);
    await engine.decide(id, p901.actionId, 'approve');
    expect(mergeCard(store, id, 901)?.conflictRearm?.retryMode).toBe('approved');

    // The fix lands; a still-running task triggers nothing.
    prs.get(901)!.headSha = '2'.repeat(40);
    prs.get(901)!.mergeable = 'mergeable';
    engine.taskChanged('demo', join(home, '.ai', 'cezar'), ownedRun('fix-901', 901, 'running'), () => undefined);
    await engine.pendingMergeFollowThrough;
    expect(mergeCalls).toEqual([901]);

    // The task ends: the card re-arms and the approved merge is retried without a tick.
    engine.taskChanged('demo', join(home, '.ai', 'cezar'), ownedRun('fix-901', 901, 'done'), () => undefined);
    await engine.pendingMergeFollowThrough;
    expect(mergeCalls).toEqual([901, 901]);
    expect(mergeCard(store, id, 901)?.status).toBe('done');
  });

  it('serializes concurrent merges on the same base branch while allowing different bases in parallel', async () => {
    const prs = new Map<number, SyntheticPr>([
      [601, { number: 601, baseRef: 'release/6.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'mergeable' }],
      [602, { number: 602, baseRef: 'release/6.x', headSha: '2'.repeat(40), state: 'open', mergeable: 'mergeable' }],
      [603, { number: 603, baseRef: 'main', headSha: '3'.repeat(40), state: 'open', mergeable: 'mergeable' }],
    ]);
    const events: string[] = [];
    let release601!: () => void;
    const gate601 = new Promise<void>((resolve) => { release601 = resolve; });
    let started601!: () => void;
    const wait601Started = new Promise<void>((resolve) => { started601 = resolve; });

    const { engine } = buildHarness({
      prs,
      mergeImpl: async (number) => {
        events.push(`start:${number}`);
        if (number === 601) {
          started601();
          await gate601;
        }
        events.push(`end:${number}`);
        return { ok: true };
      },
    });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;

    const p601 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 601, method: 'squash' } });
    const p602 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 602, method: 'squash' } });
    const p603 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 603, method: 'squash' } });
    if ('error' in p601 || 'error' in p602 || 'error' in p603) throw new Error('propose failed');

    const d601 = engine.decide(id, p601.actionId, 'approve');
    await wait601Started;
    const d602 = engine.decide(id, p602.actionId, 'approve');
    const d603 = engine.decide(id, p603.actionId, 'approve');

    // #603 is on `main`, so it finishes while #601 is still holding `release/6.x`.
    await d603;
    expect(events).toContain('end:603');
    expect(events).not.toContain('start:602');

    release601();
    await Promise.all([d601, d602]);
    await engine.pendingMergeFollowThrough;

    expect(events.indexOf('end:601')).toBeLessThan(events.indexOf('start:602'));
  });
});
