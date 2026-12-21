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
    refReady?: () => number[];
    refRecheckAfterMs?: number | null;
    /** A merge-state answer cached from before the merge: served until a `refresh=1` read. */
    stale?: Map<number, Partial<SyntheticPr>>;
    /** A standalone engine: no `deps.merge`, merges go through the project route. */
    viaRoute?: boolean;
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
    const mergeInputs: Array<{ number: number; admin?: boolean; userApproved?: boolean }> = [];
    const refStatusCheckedAfter: Array<number | undefined> = [];
    const routeMerges: number[] = [];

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
        refStatus: async (_root, prs, checkedAfter) => {
          refStatusCalls.push([...prs]);
          refStatusCheckedAfter.push(checkedAfter);
          return {
            available: true,
            prs: Object.fromEntries(prs.map((n) => [n, 'open' as const])),
            issues: {},
            conflicts: options.refConflicts?.() ?? [],
            mergeUnknown: prs.filter((n) => options.prs.get(n)?.state === 'open' && options.prs.get(n)?.mergeable === 'unknown'),
            ...(options.refReady ? { mergeReady: Object.fromEntries(options.refReady().map((n) => [n, `feat/pr-${n}`])) } : {}),
            recheckAfterMs: options.refRecheckAfterMs ?? null,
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
          const live = options.prs.get(number);
          if (!live) return Response.json({ available: false, reason: 'not found' });
          const cached = refresh ? undefined : options.stale?.get(number);
          if (refresh) options.stale?.delete(number);
          const pr = { ...live, ...cached };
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
        const routeMerge = /\/github\/prs\/(\d+)\/merge$/.exec(path);
        if (routeMerge) {
          const number = Number(routeMerge[1]);
          routeMerges.push(number);
          options.prs.get(number)!.state = 'merged';
          return Response.json({ outcome: 'merged', merged: true });
        }
        return Response.json({ ok: true });
      },
      merge: options.viaRoute ? undefined : async (_projectId, number, input) => {
        mergeCalls.push(number);
        mergeInputs.push({ number, ...(input.admin ? { admin: true } : {}), ...((input as { userApproved?: boolean }).userApproved ? { userApproved: true } : {}) });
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

    return { engine, store, goalsStore, mergeCalls, mergeInputs, mergeStateReads, refStatusCalls, refStatusCheckedAfter, routeMerges, tracked };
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

    const proposedHead = mergeCard(store, id, 102)?.action.type === 'merge-pr' ? (mergeCard(store, id, 102)!.action as { headSha?: string }).headSha : undefined;
    mergeStateReads.length = 0;
    const decided = await engine.decide(id, p101.actionId, 'approve');
    expect(decided).toEqual({ ok: true });
    await engine.pendingMergeFollowThrough;

    expect(mergeCard(store, id, 102)).toMatchObject({
      status: 'pending',
      mergeError: { reason: 'Blocked: conflicts' },
      conflictRearm: { headSha: '2'.repeat(40), retryMode: 'rearm-only' },
    });
    // The proposed head stays on the card, so its "new commits since" warning still counts from it.
    expect((mergeCard(store, id, 102)!.action as { headSha?: string }).headSha).toBe(proposedHead);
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
    clock += 61_000;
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

  it('re-arms an approved conflict-failed card on someone else\'s new head and waits for the user', async () => {
    const prs = new Map<number, SyntheticPr>([
      [301, { number: 301, baseRef: 'release/3.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'conflicting' }],
    ]);
    const { engine, store, mergeCalls, tracked } = buildHarness({ prs });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;

    const p301 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 301, method: 'squash' } });
    if ('error' in p301) throw new Error(p301.error);
    const proposedHead = (mergeCard(store, id, 301)!.action as { headSha?: string }).headSha;

    const refused = await engine.decide(id, p301.actionId, 'approve');
    expect('error' in refused).toBe(true);
    expect(mergeCalls).toEqual([301]);
    expect(mergeCard(store, id, 301)).toMatchObject({
      status: 'pending',
      mergeError: { reason: 'Merge conflict: resolve the conflicts before merging.' },
      conflictRearm: { headSha: '1'.repeat(40), retryMode: 'approved', method: 'squash' },
    });

    // A new head nobody approved: the card re-arms and waits, it does not merge on its own.
    prs.get(301)!.headSha = '2'.repeat(40);
    prs.get(301)!.mergeable = 'mergeable';
    await engine.checkConflictRearm(id, p301.actionId, false);
    await engine.pendingMergeFollowThrough;
    expect(mergeCalls).toEqual([301]);
    expect(mergeCard(store, id, 301)).toMatchObject({ status: 'pending' });
    expect(mergeCard(store, id, 301)?.mergeError).toBeUndefined();
    expect(mergeCard(store, id, 301)?.conflictRearm).toBeUndefined();
    expect((mergeCard(store, id, 301)!.action as { headSha?: string }).headSha).toBe(proposedHead);
    expect(store.messages(id).some((m) => m.kind === 'notice' && m.text.includes('#301 is mergeable again at a new head'))).toBe(true);

    // The user approves the new head.
    await engine.decide(id, p301.actionId, 'approve');
    expect(mergeCalls).toEqual([301, 301]);
    expect(mergeCard(store, id, 301)?.status).toBe('done');
    expect(tracked.filter((entry) => entry.startsWith('manager_action_decided:'))).toEqual(['manager_action_decided:merge:approve', 'manager_action_decided:merge:approve']);
  });

  it('retries an approved card on its own when the conflict clears at the same head, never as admin', async () => {
    const prs = new Map<number, SyntheticPr>([
      [311, { number: 311, baseRef: 'release/3.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'conflicting' }],
    ]);
    const { engine, store, mergeCalls, mergeInputs, tracked } = buildHarness({ prs });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    const p311 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 311, method: 'squash' } });
    if ('error' in p311) throw new Error(p311.error);
    await engine.decide(id, p311.actionId, 'approve');
    expect(mergeInputs).toEqual([{ number: 311, userApproved: true }]);

    // Still conflicting: nothing happens.
    await engine.checkConflictRearm(id, p311.actionId, false);
    expect(mergeCalls).toEqual([311]);

    // The conflicting change was reverted on the base: same head, mergeable again.
    prs.get(311)!.mergeable = 'mergeable';
    await engine.checkConflictRearm(id, p311.actionId, false);
    expect(mergeInputs).toEqual([{ number: 311, userApproved: true }, { number: 311 }]);
    expect(mergeCard(store, id, 311)?.status).toBe('done');
    // Only the user's click counts as a decision.
    expect(tracked.filter((entry) => entry.startsWith('manager_action_decided:'))).toEqual(['manager_action_decided:merge:approve']);
  });

  it('retries an approved card on its own at the resolving task\'s own pushed head', async () => {
    const prs = new Map<number, SyntheticPr>([
      [321, { number: 321, baseRef: 'release/3.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'conflicting' }],
    ]);
    const { engine, store, mergeInputs } = buildHarness({ prs });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    const p321 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 321, method: 'squash' } });
    if ('error' in p321) throw new Error(p321.error);
    await engine.decide(id, p321.actionId, 'approve');

    // The resolving task ended on its own commits (captured as `pushedHead`).
    const card = mergeCard(store, id, 321)!;
    store.persistMessage(id, { ...card, resolveConflicts: { projectId: 'demo', runId: 'fix-321', startedAt: '2026-12-01T09:30:00.000Z', resolvedAt: '2026-12-01T09:59:00.000Z', pushedHead: '2'.repeat(40) } });
    prs.get(321)!.headSha = '2'.repeat(40);
    prs.get(321)!.mergeable = 'mergeable';
    await engine.checkConflictRearm(id, p321.actionId, false);
    expect(mergeInputs.at(-1)).toEqual({ number: 321 });
    expect(mergeCard(store, id, 321)?.status).toBe('done');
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
    expect(mergeCard(store, id, 402)?.status).toBe('pending');
    expect((mergeCard(store, id, 402)!.action as { headSha?: string }).headSha).not.toBe('3'.repeat(40));
    expect(mergeCard(store, id, 402)?.mergeError).toBeUndefined();
    expect(mergeCard(store, id, 402)?.conflictRearm).toBeUndefined();
  });

  it('holds a conflict-blocked auto-mode card on a new mergeable head instead of merging it', async () => {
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
    expect(mergeCard(store, id, 501)).toMatchObject({ status: 'pending', autoMergeHeld: true });
    expect((mergeCard(store, id, 501)!.action as { headSha?: string }).headSha).not.toBe('a'.repeat(40));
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

    // A fix push makes it mergeable: blocked clears and it stays held.
    prs.get(701)!.headSha = '2'.repeat(40);
    prs.get(701)!.mergeable = 'mergeable';
    await engine.checkConflictRearm(id, p701.actionId, false);
    await engine.pendingMergeFollowThrough;
    expect(mergeCalls).toEqual([]);
    expect(mergeCard(store, id, 701)).toMatchObject({ status: 'pending', autoMergeHeld: true });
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

  it('re-checks a blocked card as soon as the task fixing its PR ends, and only then', async () => {
    const prs = new Map<number, SyntheticPr>([
      [901, { number: 901, baseRef: 'release/9.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'conflicting' }],
    ]);
    const { engine, store, mergeCalls, mergeStateReads } = buildHarness({ prs });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    const p901 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 901, method: 'squash' } });
    if ('error' in p901) throw new Error(p901.error);
    await engine.decide(id, p901.actionId, 'approve');
    expect(mergeCard(store, id, 901)?.conflictRearm?.retryMode).toBe('approved');
    const dataDir = join(home, '.ai', 'cezar');
    const reads = () => mergeStateReads.filter((r) => r.number === 901).length;

    // The fix lands; a still-running task, or an ended task with no PR of its own, reads nothing.
    prs.get(901)!.headSha = '2'.repeat(40);
    prs.get(901)!.mergeable = 'mergeable';
    const before = reads();
    engine.taskChanged('demo', dataDir, ownedRun('fix-901', 901, 'running'), () => undefined);
    engine.taskChanged('demo', dataDir, { ...ownedRun('other', 0, 'done'), prRefs: [] } as never, () => undefined);
    await engine.pendingMergeFollowThrough;
    expect(reads()).toBe(before);

    // The task ends: one fresh read re-arms the card at once; it waits for the user's approval of the new head.
    engine.taskChanged('demo', dataDir, ownedRun('fix-901', 901, 'done'), () => undefined);
    engine.taskChanged('demo', dataDir, ownedRun('fix-901', 901, 'done'), () => undefined);
    await engine.pendingMergeFollowThrough;
    expect(reads()).toBe(before + 1);
    expect(mergeCalls).toEqual([901]);
    expect(mergeCard(store, id, 901)?.status).toBe('pending');
    expect(mergeCard(store, id, 901)?.mergeError).toBeUndefined();
  });

  it('re-checks task-owned siblings without a card whose mergeability is still unknown after the merge', async () => {
    const prs = new Map<number, SyntheticPr>([
      [951, { number: 951, baseRef: 'release/9.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'mergeable' }],
      [952, { number: 952, baseRef: 'release/9.x', headSha: '2'.repeat(40), state: 'open', mergeable: 'mergeable' }],
      [953, { number: 953, baseRef: 'release/9.x', headSha: '3'.repeat(40), state: 'open', mergeable: 'mergeable' }],
    ]);
    let conflicts: number[] = [];
    let ready: number[] = [953];
    const { engine, store, refStatusCalls, refStatusCheckedAfter } = buildHarness({
      prs,
      runs: [ownedRun('task-952', 952), ownedRun('task-953', 953)],
      refConflicts: () => conflicts,
      refReady: () => ready,
      refRecheckAfterMs: 5_000,
      mergeImpl: async (number) => {
        // GitHub has not computed #952's mergeability yet.
        if (number === 951) prs.get(952)!.mergeable = 'unknown';
        return { ok: true };
      },
    });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    const sibling = () => store.state(id).followups.filter((f) => f.ledger.startsWith('sibling-conflicts:'));
    const p951 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 951, method: 'squash' } });
    if ('error' in p951) throw new Error(p951.error);

    const mergedAt = clock;
    await engine.decide(id, p951.actionId, 'approve');
    await engine.pendingMergeFollowThrough;
    expect(refStatusCalls).toEqual([[952, 953]]);
    // Cached answers from before the merge are not good enough.
    expect(refStatusCheckedAfter).toEqual([mergedAt]);
    expect(sibling()).toHaveLength(0);

    // GitHub settles on conflicting; the delayed re-check reads only the unsettled PR and wakes the manager.
    prs.get(952)!.mergeable = 'conflicting';
    conflicts = [952];
    ready = [];
    clock += 6_000;
    engine.tick();
    await engine.pendingMergeFollowThrough;
    expect(refStatusCalls).toEqual([[952, 953], [952]]);
    expect(refStatusCheckedAfter[1]).toBe(clock);
    expect(sibling()).toHaveLength(1);
    expect(sibling()[0]?.line).toContain('demo#952');
  });

  it('follows through once when one merge is reported twice', async () => {
    const prs = new Map<number, SyntheticPr>([
      [961, { number: 961, baseRef: 'release/9.x', headSha: '1'.repeat(40), state: 'merged', mergeable: 'mergeable' }],
      [962, { number: 962, baseRef: 'release/9.x', headSha: '2'.repeat(40), state: 'open', mergeable: 'mergeable' }],
    ]);
    const { engine, refStatusCalls } = buildHarness({ prs, runs: [ownedRun('task-962', 962)], refReady: () => [962] });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    engine.pullRequestMerged('demo', 961, 'release/9.x');
    engine.pullRequestMerged('demo', 961, 'release/9.x');
    await engine.pendingMergeFollowThrough;
    expect(refStatusCalls).toEqual([[962]]);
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

  it('never retries in a loop at the head a text-only conflict refusal was recorded at', async () => {
    const prs = new Map<number, SyntheticPr>([
      [331, { number: 331, baseRef: 'release/3.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'mergeable' }],
    ]);
    // GitHub's refusal reads like a conflict, yet its merge state still says mergeable.
    const { engine, store, mergeCalls } = buildHarness({ prs, mergeImpl: async () => ({ ok: false, error: 'Pull request is not mergeable: merge conflict detected.' }) });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    const p331 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 331, method: 'squash' } });
    if ('error' in p331) throw new Error(p331.error);
    await engine.decide(id, p331.actionId, 'approve');
    expect(mergeCard(store, id, 331)?.conflictRearm).toMatchObject({ retryMode: 'approved' });
    expect(mergeCard(store, id, 331)?.conflictRearm?.sawConflicting).toBeUndefined();

    for (let i = 0; i < 3; i++) {
      clock += 61_000;
      await engine.checkConflictRearm(id, p331.actionId, false);
      await engine.pendingMergeFollowThrough;
    }
    expect(mergeCalls).toEqual([331]);
    // Handed back to the user once; no stream of refusals.
    expect(mergeCard(store, id, 331)).toMatchObject({ status: 'pending' });
    expect(mergeCard(store, id, 331)?.conflictRearm).toBeUndefined();
    expect(store.messages(id).filter((m) => m.kind === 'notice' && m.text.startsWith('Couldn’t merge #331'))).toHaveLength(1);
  });

  it('confirms a card-less sibling conflict with a fresh read, not a cached pre-merge answer', async () => {
    const prs = new Map<number, SyntheticPr>([
      [971, { number: 971, baseRef: 'release/9.x', headSha: '1'.repeat(40), state: 'merged', mergeable: 'mergeable' }],
      [972, { number: 972, baseRef: 'release/9.x', headSha: '2'.repeat(40), state: 'open', mergeable: 'conflicting' }],
    ]);
    const { engine, store } = buildHarness({
      prs,
      runs: [ownedRun('task-972', 972)],
      refConflicts: () => [972],
      stale: new Map([[972, { mergeable: 'mergeable' }]]),
    });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    engine.pullRequestMerged('demo', 971, 'release/9.x');
    await engine.pendingMergeFollowThrough;
    const sibling = store.state(created.id).followups.filter((f) => f.ledger.startsWith('sibling-conflicts:'));
    expect(sibling).toHaveLength(1);
    expect(sibling[0]?.line).toContain('demo#972');
  });

  it('re-checks only siblings whose mergeability GitHub is still computing', async () => {
    const prs = new Map<number, SyntheticPr>([
      [975, { number: 975, baseRef: 'release/9.x', headSha: '1'.repeat(40), state: 'merged', mergeable: 'mergeable' }],
      [976, { number: 976, baseRef: 'release/9.x', headSha: '2'.repeat(40), state: 'open', mergeable: 'mergeable' }],
      [977, { number: 977, baseRef: 'release/9.x', headSha: '3'.repeat(40), state: 'open', mergeable: 'unknown' }],
    ]);
    // #976 is mergeable but not merge-ready (CI running): settled for this question.
    const { engine, refStatusCalls } = buildHarness({ prs, runs: [ownedRun('task-976', 976), ownedRun('task-977', 977)], refReady: () => [], refRecheckAfterMs: 5_000 });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    engine.pullRequestMerged('demo', 975, 'release/9.x');
    await engine.pendingMergeFollowThrough;
    clock += 6_000;
    engine.tick();
    await engine.pendingMergeFollowThrough;
    expect(refStatusCalls).toEqual([[976, 977], [977]]);
  });

  it('debounces task-end re-reads apart from timer reads', async () => {
    const prs = new Map<number, SyntheticPr>([
      [981, { number: 981, baseRef: 'release/9.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'conflicting' }],
    ]);
    const { engine, mergeStateReads } = buildHarness({ prs });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    const p981 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 981, method: 'squash' } });
    if ('error' in p981) throw new Error(p981.error);
    await engine.decide(id, p981.actionId, 'approve');
    const dataDir = join(home, '.ai', 'cezar');
    const fresh = () => mergeStateReads.filter((r) => r.number === 981 && r.refresh).length;

    // A timer read from the cache just before does not use up the task end's fresh read.
    await engine.checkConflictRearm(id, p981.actionId, false);
    const before = fresh();
    engine.taskChanged('demo', dataDir, ownedRun('fix-981', 981, 'done'), () => undefined);
    await engine.pendingMergeFollowThrough;
    expect(fresh()).toBe(before + 1);
    // A second end report within the window reads nothing more; after it, it reads again.
    engine.taskChanged('demo', dataDir, ownedRun('fix-981', 981, 'done'), () => undefined);
    await engine.pendingMergeFollowThrough;
    expect(fresh()).toBe(before + 1);
    clock += 11_000;
    engine.taskChanged('demo', dataDir, ownedRun('fix-981', 981, 'done'), () => undefined);
    await engine.pendingMergeFollowThrough;
    expect(fresh()).toBe(before + 2);
  });

  it('re-arms a card that was never approved when its conflict clears at the same head', async () => {
    const prs = new Map<number, SyntheticPr>([
      [991, { number: 991, baseRef: 'release/9.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'mergeable' }],
    ]);
    const { engine, store, mergeCalls } = buildHarness({ prs });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    const p991 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 991, method: 'squash' } });
    if ('error' in p991) throw new Error(p991.error);
    prs.get(991)!.mergeable = 'conflicting';
    engine.pullRequestMerged('demo', 990, 'release/9.x');
    await engine.pendingMergeFollowThrough;
    expect(mergeCard(store, id, 991)).toMatchObject({ mergeError: { reason: 'Blocked: conflicts' }, conflictRearm: { retryMode: 'rearm-only' } });

    prs.get(991)!.mergeable = 'mergeable';
    await engine.checkConflictRearm(id, p991.actionId, false);
    expect(mergeCalls).toEqual([]);
    expect(mergeCard(store, id, 991)?.status).toBe('pending');
    expect(mergeCard(store, id, 991)?.mergeError).toBeUndefined();
    expect(store.messages(id).some((m) => m.kind === 'notice' && m.text.includes('#991 no longer has merge conflicts'))).toBe(true);
  });

  it.each([['card', 'rearm-only'], ['auto', 'auto']] as const)('downgrades an approved card blocked again at a new head (%s mode → %s)', async (mergeProposals, retryMode) => {
    const prs = new Map<number, SyntheticPr>([
      [995, { number: 995, baseRef: 'release/9.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'conflicting' }],
    ]);
    const { engine, store } = buildHarness({ prs });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    const p995 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 995, method: 'squash' } });
    if ('error' in p995) throw new Error(p995.error);
    await engine.decide(id, p995.actionId, 'approve');
    expect(mergeCard(store, id, 995)?.conflictRearm?.retryMode).toBe('approved');
    await engine.update(id, { mergeProposals });

    // Someone pushes a new head that a later sibling merge leaves conflicting: the approval was for the old head.
    prs.get(995)!.headSha = '2'.repeat(40);
    engine.pullRequestMerged('demo', 994, 'release/9.x');
    await engine.pendingMergeFollowThrough;
    expect(mergeCard(store, id, 995)?.conflictRearm).toMatchObject({ headSha: '2'.repeat(40), retryMode });
  });

  it('leaves the base-branch lock to the merge route when the engine has no merge executor', async () => {
    const prs = new Map<number, SyntheticPr>([
      [999, { number: 999, baseRef: 'release/9.x', headSha: '1'.repeat(40), state: 'open', mergeable: 'mergeable' }],
    ]);
    const { engine, store, routeMerges } = buildHarness({ prs, viaRoute: true });
    const created = await engine.create({ name: 'Workspace', instructions: 'Manage synthetic PRs', projects: ['demo'], cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    const p999 = await engine.propose(id, { action: { type: 'merge-pr', projectId: 'demo', number: 999, method: 'squash' } });
    if ('error' in p999) throw new Error(p999.error);
    expect(mergeCard(store, id, 999)?.action).toMatchObject({ baseRef: 'release/9.x' });

    // The route holds the lock while it merges; the engine must not wait on it too.
    let release!: () => void;
    const held = engine.withBaseMergeLock('demo', 'release/9.x', () => new Promise<void>((resolve) => { release = resolve; }));
    // A regressed engine would wait on that lock forever: race it against a short deadline so it fails here, clearly.
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const first = await Promise.race([
      engine.decide(id, p999.actionId, 'approve').then(() => 'merged' as const),
      new Promise<'waited on the route lock'>((resolve) => { deadline = setTimeout(() => resolve('waited on the route lock'), 250); }),
    ]);
    clearTimeout(deadline);
    release();
    await held;
    expect(first).toBe('merged');
    expect(routeMerges).toEqual([999]);
    expect(mergeCard(store, id, 999)?.status).toBe('done');
  });
});
