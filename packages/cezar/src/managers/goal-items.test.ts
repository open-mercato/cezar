import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { goalItemWorkSchema, type Goal, type GoalChecklistUserItem } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { childLandedInParent, clearChildLandedCache, detectFixedItems, itemWorkOf } from './goal-items.ts';
import type { GoalPrContext } from './goal-prs.ts';
import { withLandedChecklist } from './routines.ts';

function run(over: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'lead',
    title: 'New view lead shell and preview branch',
    workflow: 'quick-task',
    status: 'running',
    archived: false,
    steps: [],
    createdAt: '2026-12-01T09:00:00.000Z',
    ...over,
  } as RunRecord;
}

const lead = run({
  id: 'lead',
  branch: 'cez/lead',
  dispatch: { rootRunId: 'lead' },
  prRefs: [
    { number: 2597, url: 'https://github.com/o/r/pull/2597', origin: 'created', at: '2026-12-01T09:00:00.000Z' },
    { number: 2616, url: 'https://github.com/o/r/pull/2616', origin: 'marker', at: '2026-12-01T09:00:00.000Z' },
  ],
  prEnded: { number: 2597, state: 'closed', at: '2026-12-01T10:00:00.000Z' },
});
const child = (id: string, over: Partial<RunRecord> = {}) =>
  run({ id, title: `Child ${id}`, branch: `cez/${id}`, dispatch: { rootRunId: 'lead', parentRunId: 'lead' }, ...over });

const item = (id: string, runId: string | undefined, over: Partial<GoalChecklistUserItem> = {}): GoalChecklistUserItem => ({
  id,
  title: `Item ${id}`,
  done: false,
  ...(runId ? { task: { projectId: 'p1', runId } } : {}),
  ...over,
});

describe('itemWorkOf: an item reads its own work', () => {
  const runs = new Map([
    [
      'p1',
      new Map<string, RunRecord>([
        ['lead', { ...lead, status: 'done', finishedAt: '2026-12-01T11:00:00.000Z' } as RunRecord],
        ['q', child('q', { status: 'queued' })],
        ['w', child('w')],
        ['f', child('f', { status: 'done', finishedAt: '2026-12-01T11:00:00.000Z' })],
      ]),
    ],
  ]);

  it('queued, being worked on, finished but not merged, fixed in a sha, done', () => {
    expect(itemWorkOf(item('a', 'q'), runs)).toMatchObject({ state: 'queued', worker: { runId: 'q', title: 'Child q', taskState: 'queued' } });
    expect(itemWorkOf(item('b', 'w'), runs)).toMatchObject({ state: 'working', worker: { runId: 'w', taskState: 'in_progress' } });
    // The lead settled done; its child's item does not read done for it.
    expect(itemWorkOf(item('c', 'f'), runs).state).toBe('finished');
    expect(itemWorkOf(item('d', 'f', { fixedIn: { sha: 'abc1234def', at: '2026-12-01T12:00:00.000Z' } }), runs)).toMatchObject({ state: 'fixed', sha: 'abc1234def' });
    expect(itemWorkOf(item('e', undefined, { done: true, doneBy: 'user' }), runs).state).toBe('done');
    expect(itemWorkOf(item('n', undefined), runs)).toEqual({ state: 'none' });
  });

  it("lands in the nearest ancestor's PR, without the one closed unmerged", () => {
    expect(itemWorkOf(item('b', 'w'), runs).prs).toEqual([{ projectId: 'p1', number: 2616, url: 'https://github.com/o/r/pull/2616' }]);
  });

  it('inherits the parent PR when the child only referenced an unrelated PR', () => {
    const finished = child('ref-only', { status: 'done', prNumber: 2711, markerRefs: { pr: 2711 } });
    const tree = new Map([['p1', new Map([['lead', lead], [finished.id, finished]])]]);
    expect(itemWorkOf(item('a', finished.id), tree)).toMatchObject({ state: 'finished', prs: [{ projectId: 'p1', number: 2616 }] });
  });

  it("lists the linked task's dispatched children, grandchildren included, oldest first; none for a leaf", () => {
    const tree = new Map([
      [
        'p1',
        new Map<string, RunRecord>([
          ['lead', lead],
          ['b2', child('b2', { createdAt: '2026-12-01T09:20:00.000Z' })],
          ['b1', child('b1', { createdAt: '2026-12-01T09:10:00.000Z', status: 'done', finishedAt: '2026-12-01T10:00:00.000Z' })],
          ['g1', run({ id: 'g1', title: 'Grandchild', dispatch: { rootRunId: 'lead', parentRunId: 'b1' } as RunRecord['dispatch'] })],
        ]),
      ],
    ]);
    const work = itemWorkOf(item('a', 'lead'), tree);
    expect(work.children?.map((c) => [c.runId, c.taskState])).toEqual([['b1', 'done'], ['b2', 'in_progress'], ['g1', 'in_progress']]);
    expect(goalItemWorkSchema.parse(work)).toEqual(work);
    expect(work.children?.[0]).toMatchObject({ projectId: 'p1', title: 'Child b1', status: 'done', workflow: 'quick-task' });
    expect(itemWorkOf(item('b', 'b2'), tree).children).toBeUndefined();
  });
});

describe('childLandedInParent against a real repository', () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', timeout: 5_000 }).trim();

  function commitFile(name: string) {
    writeFileSync(join(repo, name), `${name}\n`);
    git('add', name);
    git('commit', '-qm', name);
  }

  beforeEach(() => {
    clearChildLandedCache();
    repo = mkdtempSync(join(tmpdir(), 'cez-goal-items-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    git('add', '.');
    git('commit', '-qm', 'init');
    git('branch', 'cez/lead');
    git('branch', 'cez/child', 'cez/lead');
    git('branch', 'cez/idle', 'cez/lead');
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it('is not landed before the merge, landed in the merge commit after it; a child with no commits never lands', async () => {
    git('checkout', '-q', 'cez/child');
    writeFileSync(join(repo, 'b.txt'), 'b\n');
    git('add', '.');
    git('commit', '-qm', 'fix');
    expect(await childLandedInParent(repo, 'cez/child', 'cez/lead')).toEqual({ landed: false });
    clearChildLandedCache();
    git('checkout', '-q', 'cez/lead');
    git('merge', '-q', '--no-ff', '-m', 'merge child', 'cez/child');
    const merge = git('rev-parse', 'HEAD');
    expect(await childLandedInParent(repo, 'cez/child', 'cez/lead')).toEqual({ landed: true, sha: merge });
    expect(await childLandedInParent(repo, 'cez/idle', 'cez/lead')).toEqual({ landed: false });
    expect(await childLandedInParent(repo, '--evil', 'cez/lead')).toEqual({ landed: false });
  });

  it('detects the fixed items of finished children only', async () => {
    git('checkout', '-q', 'cez/child');
    writeFileSync(join(repo, 'b.txt'), 'b\n');
    git('add', '.');
    git('commit', '-qm', 'fix');
    git('checkout', '-q', 'cez/lead');
    git('merge', '-q', '--no-ff', '-m', 'merge child', 'cez/child');
    const goal = {
      id: 'g1', managerId: 'm1', title: 'Ship', kind: 'once', status: 'active', taskRefs: [], routineRefs: [],
      createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
      checklist: { mine: [
        item('done-child', 'child'), item('running-child', 'running'), item('lead-item', 'lead'),
        item('no-op', 'idle'), item('reopened', 'child', { reopened: true }),
      ] },
    } satisfies Goal;
    const runs = new Map([[
      'p1',
      new Map<string, RunRecord>([
        ['lead', lead],
        ['child', child('child', { status: 'done', titleSummary: 'verifying pr ui' })],
        ['running', child('running', { branch: 'cez/child' })],
        ['idle', child('idle', {
          status: 'done',
          dispatch: { rootRunId: 'lead', parentRunId: 'lead', report: { status: 'done', result: 'Done', evidence: [], side_effects: [], errors: [], suggestions: [] } },
        })],
      ]),
    ]]);
    const found = await detectFixedItems(goal, runs, () => repo);
    expect(found).toEqual([{ itemId: 'done-child', runId: 'child', sha: git('rev-parse', 'cez/lead') }]);
  });

  it('keeps already-linked verification and read-only children open, even with landed evidence', async () => {
    git('checkout', '-q', 'cez/child');
    commitFile('source.ts');
    git('checkout', '-q', 'cez/lead');
    git('merge', '-q', '--no-ff', '-m', 'merge child', 'cez/child');
    const at = lead.createdAt;
    const fixedIn = { at, sha: git('rev-parse', 'HEAD') };
    const parentLink = { rootRunId: 'lead', parentRunId: 'lead' };
    const completed = { branch: 'cez/child', title: 'Update the source', status: 'done' } as const;
    const runs = [
      lead,
      child('review', { ...completed, dispatch: { ...parentLink, kind: 'review' } }),
      child('verify', { ...completed, dispatch: { ...parentLink, verification: true } }),
      child('ask', { ...completed, readOnly: true }),
      child('check', { ...completed, workflowDef: { name: 'quality-gate', source: 'file', steps: [{ id: 'check', command: 'true' }] } }),
      child('tools', { ...completed, workflowDef: { name: '(planned)', source: 'built-in', steps: [{ id: 'task', allowedTools: ['Read', 'Grep'], prompt: '{{task}}' }] } }),
      child('verdict', { ...completed, dispatch: { ...parentLink, report: { status: 'done', result: 'Looks good', verdict: 'approve', evidence: [], side_effects: [], errors: [], suggestions: [] } } }),
    ];
    const manual = [
      item('user', 'verify', { done: true, doneBy: 'user', fixedIn }),
      item('manager', 'review', { done: true, doneBy: 'manager' }),
    ];
    const goal = {
      id: 'g1', managerId: 'm1', title: 'Ship', kind: 'once', status: 'active', taskRefs: [], routineRefs: [],
      createdAt: at, updatedAt: at,
      checklist: { mine: [
        ...runs.slice(1).map((run) => item(run.id, run.id)),
        item('stamped', 'ask', { fixedIn }),
        item('old-done', 'review', { done: true, doneBy: 'landed', doneAt: at }),
        ...manual,
      ] },
    } satisfies Goal;
    const byProject = new Map([['p1', new Map(runs.map((run) => [run.id, run]))]]);
    expect(await detectFixedItems(goal, byProject, () => repo)).toEqual([]);
    const mine = withLandedChecklist(goal, byProject).checklist?.mine ?? [];
    expect(mine.filter(({ done }) => done).map(({ id, doneBy }) => [id, doneBy])).toEqual([['user', 'user'], ['manager', 'manager']]);
    expect(itemWorkOf(mine.find(({ id }) => id === 'stamped')!, byProject).state).toBe('finished');
  });

  it.each(['empty', 'test-only', 'already-on-parent', 'merge-discarded'] as const)('rejects landed-looking %s changes', async (scenario) => {
    git('checkout', '-q', 'cez/child');
    if (scenario === 'empty') git('commit', '-q', '--allow-empty', '-m', 'done');
    if (scenario === 'test-only') commitFile('source.test.ts');
    if (scenario === 'merge-discarded') commitFile('source.ts');
    git('checkout', '-q', 'cez/lead');
    if (scenario === 'already-on-parent') {
      commitFile('unrelated.ts');
      git('checkout', '-q', 'cez/child');
      git('merge', '-q', '--ff-only', 'cez/lead');
    } else {
      git('merge', '-q', '--no-ff', ...(scenario === 'merge-discarded' ? ['-s', 'ours'] : []), '-m', 'merge child', 'cez/child');
    }
    expect(await childLandedInParent(repo, 'cez/child', 'cez/lead')).toEqual({ landed: false });
  });

  it('uses the verified merged PR head and ignores work committed after that head', async () => {
    const fork = git('rev-parse', 'cez/lead');
    git('checkout', '-q', 'cez/child');
    commitFile('source.ts');
    const head = git('rev-parse', 'HEAD');
    const worker = child('child', { status: 'done', titleSummary: 'verifying pr ui' });
    const runs = new Map([['p1', new Map([[lead.id, lead], [worker.id, worker]])]]);
    const goal = {
      id: 'g1', managerId: 'm1', title: 'Ship', kind: 'once', status: 'active', taskRefs: [], routineRefs: [],
      createdAt: lead.createdAt, updatedAt: lead.createdAt,
      checklist: { mine: [item('badge', worker.id)] },
    } satisfies Goal;
    const at = new Date().toISOString();
    const pr = { number: 8, url: 'https://github.com/o/r/pull/8', status: 'merged', checkedAt: 1, updatedAt: at, endedAt: at } as const;
    const detect = (headSha?: string) => {
      const context: GoalPrContext = new Map([['p1', { root: repo, prs: new Map([['cez/child', [{ ...pr, ...(headSha ? { headSha } : {}) }]]]) }]]);
      return detectFixedItems(goal, runs, () => repo, undefined, context);
    };
    expect(await detect()).toEqual([]);
    expect(await detect(fork)).toEqual([]);
    expect(await detect(head)).toEqual([{ itemId: 'badge', runId: worker.id, at }]);
  });

  it('keeps equivalent work attributable after rebasing the child', async () => {
    git('checkout', '-q', 'cez/child');
    commitFile('source.ts');
    git('checkout', '-q', 'cez/lead');
    commitFile('parent.ts');
    git('checkout', '-q', 'cez/child');
    git('rebase', '-q', 'cez/lead');
    const head = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'cez/lead');
    git('merge', '-q', '--ff-only', 'cez/child');
    expect(await childLandedInParent(repo, 'cez/child', 'cez/lead')).toEqual({ landed: true, sha: head });
  });

  it('does not attribute commits already on a branch when the run started', async () => {
    git('checkout', '-q', 'cez/child');
    commitFile('preexisting.ts');
    git('checkout', '-q', 'cez/lead');
    git('merge', '-q', '--ff-only', 'cez/child');
    const startedLater = new Date(Date.now() + 10_000).toISOString();
    expect(await childLandedInParent(repo, 'cez/child', 'cez/lead', undefined, undefined, startedLater)).toEqual({ landed: false });
  });

  it.each([
    ['number', { prNumber: 7 }],
    ['URL', { pullRequestUrl: 'https://github.com/o/r/pull/7' }],
  ] as const)('ticks an integrated child that inherited its parent’s open PR %s', async (_label, inheritedRef) => {
    git('branch', 'cez/independent', 'cez/lead');
    git('checkout', '-q', 'cez/child');
    commitFile('child.txt');
    git('checkout', '-q', 'cez/independent');
    commitFile('independent.txt');
    git('checkout', '-q', 'cez/idle');
    commitFile('idle.txt');
    git('checkout', '-q', 'cez/lead');
    // Both integrated children are in the parent's checkout, whose goal PR is still open.
    git('checkout', '-qb', 'integration');
    git('merge', '-q', '--no-ff', '-m', 'merge child', 'cez/child');
    const merge = git('rev-parse', 'HEAD');
    git('merge', '-q', '--no-ff', '-m', 'merge independent', 'cez/independent');
    const pr = { number: 7, url: 'https://github.com/o/r/pull/7', status: 'open', checkedAt: 1, updatedAt: lead.createdAt } as const;
    const ownPr = { ...pr, number: 8, url: 'https://github.com/o/r/pull/8' };
    const leadRun = run({ id: 'lead', status: 'done', branch: 'cez/lead', worktreePath: repo, pullRequestUrl: pr.url });
    const integrated = child('child', { status: 'done', ...inheritedRef });
    const independent = child('independent', { status: 'done', pullRequestUrl: ownPr.url });
    const idle = child('idle', { status: 'done', ...inheritedRef });
    const runs = new Map([['p1', new Map([leadRun, integrated, independent, idle].map((r) => [r.id, r]))]]);
    // The inherited reference still has to work when the child's head lookup is unavailable.
    const context: GoalPrContext = new Map([['p1', {
      root: repo,
      branches: new Map([[repo, 'integration']]),
      prs: new Map([['integration', [pr]], ['cez/independent', [ownPr]]]),
      byNumber: new Map([[pr.number, pr], [ownPr.number, ownPr]]),
    }]]);
    const goal = {
      id: 'g1', managerId: 'm1', title: 'Ship', kind: 'once', status: 'active', taskRefs: [], routineRefs: [],
      createdAt: lead.createdAt, updatedAt: lead.createdAt,
      checklist: { mine: [
        item('integrated', integrated.id), item('independent', independent.id),
        item('unintegrated', idle.id), item('merge-goal-pr', leadRun.id),
      ] },
    } satisfies Goal;
    const fixes = await detectFixedItems(goal, runs, () => repo, undefined, context);
    expect(fixes).toEqual([{ itemId: 'integrated', runId: integrated.id, sha: merge }]);
    // Mirror the detail route applying the detected evidence before projecting the checklist.
    const fixed = new Map(fixes.map((fix) => [fix.itemId, fix.sha]));
    const at = '2026-12-01T12:00:00.000Z';
    const stamped = { ...goal, checklist: { mine: goal.checklist.mine.map((entry) => (
      fixed.has(entry.id) ? { ...entry, fixedIn: { sha: fixed.get(entry.id), at } } : entry
    )) } };
    const mine = withLandedChecklist(stamped, runs, context).checklist?.mine;
    expect(mine?.map(({ id, done, doneBy }) => [id, done, doneBy])).toEqual([
      ['integrated', true, 'landed'], ['independent', false, undefined],
      ['unintegrated', false, undefined], ['merge-goal-pr', false, undefined],
    ]);
  });

  it('only considers the child’s own patches when the fork history diverged', async () => {
    git('checkout', '-qb', 'prior-fork', 'main');
    commitFile('prior.txt');
    git('checkout', '-qb', 'dispatched');
    commitFile('child.txt');
    const childTip = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'cez/lead');
    commitFile('parent.txt');
    git('cherry-pick', childTip);
    expect(await childLandedInParent(repo, 'dispatched', 'cez/lead')).toEqual({ landed: true });
    expect(await childLandedInParent(repo, 'prior-fork', 'cez/lead')).toEqual({ landed: false });
  });
});
