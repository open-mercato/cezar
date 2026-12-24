import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GoalProposal, Manager } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { GOAL_TASK_REFS_MAX, GoalsStore } from './goals-store.ts';
import {
  OTHER_GOAL_ID,
  SORT_ASK,
  SORT_BATCH,
  applyProposal,
  buildSortPrompt,
  mergeBatchGoals,
  askForGoals,
  collectItems,
  proposalByProject,
  proposalFromAnswer,
  saveEdits,
  taskItemId,
} from './migration-sort.ts';
import type { SetupProject } from './new-view-setup.ts';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const AT = NOW.toISOString();
const DAY = 24 * 60 * 60 * 1000;

const manager = (over: Partial<Manager> = {}): Manager => ({
  id: 'm1',
  name: 'Delivery',
  instructions: '',
  avatar: 0,
  projects: ['p1', 'p2'],
  cronMinutes: 15,
  jobs: [],
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...over,
});

const run = (id: string, over: Partial<RunRecord> = {}): RunRecord =>
  ({ id, title: `Task ${id}`, workflow: 'quick-task', status: 'running', archived: false, steps: [], createdAt: '2026-12-01T09:00:00.000Z', ...over }) as RunRecord;

const done = (id: string, daysAgo: number, over: Partial<RunRecord> = {}) =>
  run(id, { status: 'done', finishedAt: new Date(NOW.getTime() - daysAgo * DAY).toISOString(), ...over });

describe('migration sort (AI-SORTING.md § 1)', () => {
  let home: string;
  let prevHome: string | undefined;
  let goals: GoalsStore;
  let projects: SetupProject[];

  const source = (managers: Manager[] = [manager()]) => ({ managers, projects, goalsStore: goals, messages: () => [], now: NOW });

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-sort-'));
    prevHome = process.env.CEZ_HOME;
    process.env.CEZ_HOME = home;
    goals = new GoalsStore(() => {});
    projects = [
      { projectId: 'p1', name: 'storefront', dataDir: join(home, 'a/.ai/cezar'), runs: [run('r1', { title: 'Checkout one-page flow' }), run('r2', { title: 'Checkout copy' }), done('r3', 3, { title: 'Bump vite' }), done('old', 60)] },
      { projectId: 'p2', name: 'orders-api', dataDir: join(home, 'b/.ai/cezar'), runs: [run('r4', { title: 'Bump undici' }), run('child', { dispatch: { parentRunId: 'r4' } } as Partial<RunRecord>)] },
    ];
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
  });

  it('reads open and recent work, counts older finished work as earlier, skips children and linked tasks', () => {
    const g = goals.create('m1', { title: 'Existing' }, AT);
    goals.linkTask('m1', g.id, { projectId: 'p1', runId: 'r2' }, AT);
    const { items, earlier } = collectItems(source());
    expect(items.map((i) => i.id)).toEqual([taskItemId('p1', 'r1'), taskItemId('p1', 'r3'), taskItemId('p2', 'r4')]);
    expect(earlier).toBe(1);
    expect(items[0]).toMatchObject({ where: 'storefront', managerId: 'm1', notSure: false });
  });

  it('puts every item in a goal: unassigned ones in Other work, low confidence ones marked not sure', () => {
    const { items, earlier } = collectItems(source());
    const answer: GoalProposal = {
      goals: [
        { id: 'checkout', title: 'Ship the checkout redesign', why: 'All in src/checkout.', confidence: 0.9 },
        { id: 'deps', title: 'Keep dependencies current', why: 'Bumps.', confidence: 0.4 },
      ],
      assignments: [
        { itemId: taskItemId('p1', 'r1'), goalId: 'checkout', confidence: 0.95 },
        { itemId: taskItemId('p1', 'r2'), goalId: 'checkout', confidence: 0.5 },
        { itemId: taskItemId('p1', 'r3'), goalId: 'deps', confidence: 0.9 },
        { itemId: taskItemId('p2', 'r4'), goalId: null, confidence: 0.2 },
      ],
    };
    const proposal = proposalFromAnswer(answer, items, earlier, AT)!;
    expect(proposal.source).toBe('ai');
    expect(proposal.goals.map((g) => [g.id, g.sure, g.itemIds.length])).toEqual([
      ['checkout', true, 2],
      ['deps', false, 1],
      [OTHER_GOAL_ID, false, 1],
    ]);
    const notSure = proposal.items.filter((i) => i.notSure).map((i) => i.id);
    expect(notSure).toEqual([taskItemId('p1', 'r2'), taskItemId('p1', 'r3'), taskItemId('p2', 'r4')]);
    expect(proposal.unsure).toBe(true);
    expect(proposal.goals.every((g) => g.managerId === 'm1')).toBe(true);
    expect(proposal.goals.flatMap((g) => g.itemIds).sort()).toEqual(items.map((i) => i.id).sort());
  });

  it('answers null when nothing clears the threshold, so the caller falls back to projects', () => {
    const { items } = collectItems(source());
    const answer: GoalProposal = { goals: [{ id: 'a', title: 'Something', why: '', confidence: 0.3 }], assignments: items.map((i) => ({ itemId: i.id, goalId: 'a', confidence: 0.3 })) };
    expect(proposalFromAnswer(answer, items, 0, AT)).toBeNull();
  });

  it('guesses by project without AI, every item not sure', () => {
    const { items } = collectItems(source());
    const proposal = proposalByProject(items, 0, 'no-agent', AT);
    expect(proposal).toMatchObject({ source: 'project', fallback: 'no-agent' });
    expect(proposal.goals.map((g) => [g.title, g.itemIds.length])).toEqual([['storefront work', 3], ['orders-api work', 1]]);
    expect(proposal.items.every((i) => i.notSure)).toBe(true);
  });

  it('maps short ids back, batches by SORT_BATCH and merges goals by title', async () => {
    const many = Array.from({ length: SORT_BATCH + 5 }, (_, i) => run(`x${i}`));
    projects = [{ projectId: 'p1', name: 'storefront', dataDir: join(home, 'a/.ai/cezar'), runs: many }];
    const { items } = collectItems(source());
    const prompts: string[] = [];
    const answer = await askForGoals(items, source(), async (_system, user) => {
      prompts.push(user);
      const ids = [...user.matchAll(/^(i\d+) \|/gm)].map((m) => m[1]!);
      return JSON.stringify({ goals: [{ id: 'g', title: 'Same goal', why: '', confidence: 0.9 }], assignments: ids.map((itemId) => ({ itemId, goalId: 'g', confidence: 0.9 })) });
    });
    expect(prompts).toHaveLength(2);
    expect(answer!.goals).toHaveLength(1);
    expect(answer!.assignments).toHaveLength(items.length);
    expect(new Set(answer!.assignments.map((a) => a.itemId))).toEqual(new Set(items.map((i) => i.id)));
  });

  it('answers null when a call fails or does not parse', async () => {
    const { items } = collectItems(source());
    expect(await askForGoals(items, source(), async () => null)).toBeNull();
    expect(await askForGoals(items, source(), async () => 'not json')).toBeNull();
    expect(await askForGoals(items, source(), async () => { throw new Error('signed out'); })).toBeNull();
  });

  it('saves edits only when every item is in exactly one goal; a moved item is no longer not sure', () => {
    const { items } = collectItems(source());
    const proposal = proposalByProject(items, 0, 'manual', AT);
    const [a, b] = proposal.goals;
    expect(saveEdits(proposal, { goals: [{ id: a!.id, title: 'A', itemIds: a!.itemIds }] }, AT)).toEqual({ error: 'every item must be in a goal' });
    const moved = b!.itemIds[0]!;
    const next = saveEdits(proposal, { goals: [{ id: a!.id, title: 'Renamed', itemIds: [...a!.itemIds, moved] }, { id: b!.id, title: b!.title, itemIds: [] }, { id: 'n1', title: 'New one', itemIds: [] }] }, AT);
    if ('error' in next) throw new Error(next.error);
    expect(next.goals[0]!.title).toBe('Renamed');
    expect(next.goals[2]).toMatchObject({ why: 'Added by you.', sure: true, managerId: 'm1' });
    expect(next.items.find((i) => i.id === moved)!.notSure).toBe(false);
    expect(next.items.find((i) => i.id === a!.itemIds[0])!.notSure).toBe(true);
  });

  it('applies by creating each non-empty goal and linking its runs', () => {
    const { items } = collectItems(source());
    const proposal = proposalByProject(items, 0, 'manual', AT);
    const result = applyProposal({ ...proposal, goals: [...proposal.goals, { id: 'empty', title: 'Empty', why: '', sure: true, kind: 'once', managerId: 'm1', itemIds: [] }] }, { goalsStore: goals, managerExists: () => true, now: NOW });
    expect(result.skipped).toBe(0);
    expect(result.created.map((c) => [c.title, c.tasks])).toEqual([['storefront work', 3], ['orders-api work', 1]]);
    const made = goals.list('m1');
    expect(made).toHaveLength(2);
    expect(made[1]!.taskRefs.map((r) => r.runId)).toEqual(['r4']);
  });

  it('merges the batches’ goals with one call, keeping the title merge when the answer does not cover every id', async () => {
    const proposal = {
      goals: [
        { id: 'a', title: 'Faster search', why: 'search titles', confidence: 0.8 },
        { id: 'b1-x', title: 'Make search faster', why: 'more search', confidence: 0.9 },
        { id: 'b1-y', title: 'Green CI', why: 'ci', confidence: 0.7 },
      ],
      assignments: [
        { itemId: 'i1', goalId: 'a', confidence: 0.8 },
        { itemId: 'i2', goalId: 'b1-x', confidence: 0.9 },
        { itemId: 'i3', goalId: 'b1-y', confidence: 0.7 },
      ],
    };
    const merged = await mergeBatchGoals(proposal, async () => JSON.stringify({ goals: [{ title: 'Make search faster', why: 'search work', ids: ['a', 'b1-x'] }, { title: 'Keep CI green', why: 'ci', ids: ['b1-y'] }] }));
    expect(merged.goals.map((g) => [g.id, g.title, g.confidence])).toEqual([['a', 'Make search faster', 0.9], ['b1-y', 'Keep CI green', 0.7]]);
    expect(merged.assignments.map((a) => a.goalId)).toEqual(['a', 'a', 'b1-y']);
    const partial = await mergeBatchGoals(proposal, async () => JSON.stringify({ goals: [{ title: 'Search', why: '', ids: ['a'] }] }));
    expect(partial).toBe(proposal);
    expect(await mergeBatchGoals(proposal, async () => null)).toBe(proposal);
  });

  it('puts older finished work, unread, in a done Earlier work goal (prototype sort-list)', () => {
    const { items, earlierRuns } = collectItems(source());
    expect(earlierRuns).toHaveLength(1);
    const result = applyProposal(proposalByProject(items, earlierRuns.length, 'manual', AT), { goalsStore: goals, managerExists: () => true, now: NOW, earlierRuns });
    expect(result.created.at(-1)).toMatchObject({ title: 'Earlier work', tasks: 1 });
    const earlier = goals.list(result.created.at(-1)!.managerId).find((g) => g.title === 'Earlier work')!;
    expect(earlier.status).toBe('done');
    expect(earlier.taskRefs.map((r) => r.runId)).toEqual([earlierRuns[0]!.runId]);
  });

  it('splits Earlier work over several goals when it holds more than a goal can', () => {
    const earlierRuns = Array.from({ length: GOAL_TASK_REFS_MAX + 1 }, (_, i) => ({ projectId: 'p1', runId: `old${i}`, managerId: 'm1' }));
    const result = applyProposal(proposalByProject([], earlierRuns.length, 'manual', AT), { goalsStore: goals, managerExists: () => true, now: NOW, earlierRuns });
    expect(result.skipped).toBe(0);
    expect(result.created.map((c) => [c.title, c.tasks])).toEqual([['Earlier work', GOAL_TASK_REFS_MAX], ['Earlier work', 1]]);
  });

  it('files work from a project no workspace sees in the new All projects workspace, older work included', () => {
    const scoped = [manager({ projects: ['p1'] })];
    const { items, earlierRuns } = collectItems(source(scoped));
    expect(items.find((i) => i.id === taskItemId('p2', 'r4'))).toMatchObject({ managerId: null });
    const proposal = proposalByProject(items, earlierRuns.length, 'manual', AT);
    expect(proposal.goals.find((g) => g.title === 'orders-api work')?.managerId).toBeNull();
    // A goal of seen work still takes an unseen item: that item alone goes to the new workspace.
    proposal.goals[0]!.itemIds.push(taskItemId('p2', 'r4'));
    proposal.goals[1]!.itemIds = proposal.goals[1]!.itemIds.filter((id) => id !== taskItemId('p2', 'r4'));
    const result = applyProposal(proposal, { goalsStore: goals, managerExists: () => true, newWorkspaceId: 'all', now: NOW, earlierRuns });
    expect(result.skipped).toBe(0);
    expect(goals.list('all').flatMap((g) => g.taskRefs.map((r) => r.runId))).toEqual(['r4']);
    expect(goals.list('m1').flatMap((g) => g.taskRefs.map((r) => r.runId)).sort()).toEqual(['old', 'r1', 'r2', 'r3']);
  });

  it('puts goals in the new workspace when there was none', () => {
    const { items } = collectItems(source([]));
    const proposal = proposalByProject(items, 0, 'manual', AT);
    expect(proposal.goals.every((g) => g.managerId === null)).toBe(true);
    const result = applyProposal(proposal, { goalsStore: goals, managerExists: (id) => id === 'all', newWorkspaceId: 'all', now: NOW });
    expect(result.created.every((c) => c.managerId === 'all')).toBe(true);
  });

  it('gives a job from another workspace a goal of the same name in its own workspace', () => {
    const { items } = collectItems(source());
    const job = { id: 'routine:job:j1', kind: 'routine' as const, title: 'Nightly', where: 'Every day', routine: { kind: 'manager-job' as const, jobId: 'j1' }, notSure: true, managerId: 'm2' };
    const proposal = proposalByProject(items, 0, 'manual', AT);
    proposal.items.push(job);
    proposal.goals[0]!.itemIds.push(job.id);
    const result = applyProposal(proposal, { goalsStore: goals, managerExists: () => true, now: NOW });
    expect(result.skipped).toBe(0);
    expect(result.created.map((c) => [c.managerId, c.title, c.tasks, c.routines])).toEqual([['m1', 'storefront work', 3, 0], ['m2', 'storefront work', 0, 1], ['m1', 'orders-api work', 1, 0]]);
    expect(goals.list('m2')[0]!.routineRefs).toMatchObject([{ kind: 'manager-job', jobId: 'j1' }]);
  });
});

describe('buildSortPrompt', () => {
  it('ends with the request, so a coding agent does not read the data as chat to answer in prose', () => {
    const item = { id: 'a', kind: 'task', title: 'Fix checkout', where: 'shop', taskState: 'done' } as unknown as Parameters<typeof buildSortPrompt>[0][number];
    const prompt = buildSortPrompt([item], { managers: [], messages: () => [] }, new Map([['a', 'i1']]));
    expect(prompt.endsWith(SORT_ASK)).toBe(true);
    expect(prompt).toContain('i1 | task | Fix checkout');
  });
});

describe('goalProposalSchema & parse failure recovery', () => {
  it('takes an answer whose goals leave out confidence, omits goalId, or exceeds field lengths', async () => {
    const { goalProposalSchema } = await import('@open-mercato/cezar-contract');
    const longTitle = 'A'.repeat(220);
    const longWhy = 'W'.repeat(500);
    const parsed = goalProposalSchema.parse({
      goals: [{ id: 'g1', title: longTitle, why: longWhy }],
      assignments: [
        { itemId: 'i1', goalId: 'g1' },
        { itemId: 'i2' },
        { itemId: 'i3', goalId: '   ' },
      ],
    });
    expect(parsed.goals[0]?.title.length).toBe(160);
    expect(parsed.goals[0]?.why.length).toBe(400);
    expect(parsed.goals[0]?.confidence).toBe(0.5);
    expect(parsed.assignments[0]?.confidence).toBe(0.5);
    expect(parsed.assignments[1]?.goalId).toBeNull();
    expect(parsed.assignments[2]?.goalId).toBeNull();
  });

  it('describes prose, truncated JSON, and schema mismatches in plain words', async () => {
    const { describeSortParseFailure } = await import('./migration-sort.ts');
    expect(describeSortParseFailure('')).toContain('empty response');
    expect(describeSortParseFailure('Sure, I can help you sort those tasks!')).toContain('replied with text instead of JSON');
    expect(describeSortParseFailure('{"goals":[{"id":"g1","title":"Cut')).toContain('cut off before finishing');
    expect(describeSortParseFailure('{"goals":"not-an-array"}')).toContain('expected goal format');
  });

  it('retries a malformed batch once and reports the exact parse reason when both attempts fail', async () => {
    const { askForGoals } = await import('./migration-sort.ts');
    const items = [
      { id: 'task:p1/r1', kind: 'task' as const, title: 'Ship checkout', where: 'Shop', notSure: false, managerId: null },
    ];
    let calls = 0;
    const recovered = await askForGoals(items, { managers: [], messages: () => [] }, async () => {
      calls++;
      if (calls === 1) return 'Let me think about this first.';
      return JSON.stringify({
        goals: [{ id: 'g1', title: 'Ship checkout', why: 'Checkout tasks', confidence: 0.9 }],
        assignments: [{ itemId: 'i1', goalId: 'g1', confidence: 0.9 }],
      });
    });
    expect(calls).toBe(2);
    expect(recovered?.goals[0]?.title).toBe('Ship checkout');

    let reported = '';
    const failed = await askForGoals(
      items,
      { managers: [], messages: () => [] },
      async () => '{"goals":[{"id":"g1","title":"Cut off',
      { onError: (reason) => { reported = reason; } },
    );
    expect(failed).toBeNull();
    expect(reported).toContain('cut off before finishing');
  });

  it('emits real batch, goal placement, and merge progress events and files finished goals + stale workspaces at apply', async () => {
    const { askForGoals, applyProposal, applySortProgressEvent, initialSortJob, placeNewItemsIntoProposal, SORT_BATCH } = await import('./migration-sort.ts');
    const items = Array.from({ length: SORT_BATCH + 2 }, (_, idx) => ({
      id: `task:p1/r${idx + 1}`,
      kind: 'task' as const,
      title: idx < SORT_BATCH ? `Checkout step ${idx + 1}` : `Search speed ${idx}`,
      projectId: 'p1',
      runId: `r${idx + 1}`,
      where: 'Shop',
      taskState: 'done' as const,
      notSure: false,
      managerId: 'm1',
    }));
    const events: string[] = [];
    let job = initialSortJob(items.length, 2, { id: 'claude:default', label: 'Claude · Default' }, '2026-12-02T12:00:00.000Z');
    const answer = await askForGoals(
      items,
      { managers: [], messages: () => [] },
      async (sys, user) => {
        if (sys.includes('merge goal lists')) {
          return JSON.stringify({
            goals: [{ title: 'Ship checkout and search', why: 'Combined.', ids: ['g1', 'b1-g1'] }],
          });
        }
        const ids = [...user.matchAll(/^(i\d+) \|/gm)].map((m) => m[1]!);
        return JSON.stringify({
          goals: [{ id: 'g1', title: ids.includes('i1') ? 'Ship checkout' : 'Make search faster', why: 'Batch.', confidence: 0.9 }],
          assignments: ids.map((itemId) => ({ itemId, goalId: 'g1', confidence: 0.9 })),
        });
      },
      {
        parallel: 2,
        onProgress: (ev) => {
          events.push(ev.type);
          job = applySortProgressEvent(job, ev);
        },
      },
    );
    expect(answer?.goals).toHaveLength(1);
    expect(events).toContain('batch');
    expect(events).toContain('place');
    expect(events).toContain('merge');
    expect(job.readUpto).toBe(items.length);
    expect(job.notes.some((n) => n.includes('Merged 2 goals into Ship checkout and search'))).toBe(true);

    // Post-sort task placement matches best goal by title words.
    const { proposal: withNew, placedAfter } = placeNewItemsIntoProposal(
      {
        version: 1,
        createdAt: '2026-12-02T12:00:00.000Z',
        updatedAt: '2026-12-02T12:00:00.000Z',
        source: 'ai',
        unsure: false,
        goals: [
          { id: 'g1', title: 'Ship checkout', why: 'Checkout', sure: true, kind: 'once', managerId: 'm1', itemIds: [items[0]!.id] },
        ],
        items: [items[0]!],
        earlier: 0,
      },
      [
        items[0]!,
        { id: 'task:p1/r-new', kind: 'task', title: 'Fix checkout button', projectId: 'p1', runId: 'r-new', where: 'Shop', taskState: 'in_progress', notSure: false, managerId: 'm1' },
      ],
    );
    expect(placedAfter).toBe(1);
    expect(withNew.goals[0]?.itemIds).toContain('task:p1/r-new');

    // Finished goal gets filed as Done; workspace quiet since a past month gets closed.
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { GoalsStore } = await import('./goals-store.ts');
    const dir = mkdtempSync(join(tmpdir(), 'cez-tidy-'));
    const prevHome = process.env.CEZ_HOME;
    process.env.CEZ_HOME = dir;
    try {
      const store = new GoalsStore();
      const closed: Array<{ id: string; reason: string }> = [];
      const res = applyProposal(
        {
          version: 1,
          createdAt: '2026-12-02T12:00:00.000Z',
          updatedAt: '2026-12-02T12:00:00.000Z',
          source: 'ai',
          unsure: false,
          goals: [
            { id: 'g1', title: 'Upgrade payment SDK', why: 'All merged', sure: true, kind: 'once', managerId: 'm1', itemIds: [items[0]!.id] },
          ],
          items: [items[0]!],
          earlier: 0,
        },
        {
          goalsStore: store,
          managerExists: (id) => id === 'm1',
          now: new Date('2026-12-02T12:00:00.000Z'),
          workspaceLastActivity: new Map([['m1', '2026-08-15T10:00:00.000Z']]),
          closeWorkspace: (id, info) => closed.push({ id, reason: info.reason }),
        },
      );
      expect(res.filedGoals).toBe(1);
      expect(res.closedWorkspaces).toBe(1);
      expect(store.list('m1')[0]?.status).toBe('done');
      expect(closed[0]?.reason).toContain('August');
    } finally {
      if (prevHome === undefined) delete process.env.CEZ_HOME;
      else process.env.CEZ_HOME = prevHome;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
