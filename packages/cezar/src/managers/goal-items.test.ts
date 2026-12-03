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
      checklist: { mine: [item('done-child', 'child'), item('running-child', 'running'), item('lead-item', 'lead')] },
    } satisfies Goal;
    const runs = new Map([[
      'p1',
      new Map<string, RunRecord>([
        ['lead', lead],
        ['child', child('child', { status: 'done' })],
        ['running', child('running', { branch: 'cez/child' })],
      ]),
    ]]);
    const found = await detectFixedItems(goal, runs, () => repo);
    expect(found).toEqual([{ itemId: 'done-child', runId: 'child', sha: git('rev-parse', 'cez/lead') }]);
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
