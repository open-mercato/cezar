import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { goalItemWorkSchema, type Goal, type GoalChecklistUserItem } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { applyDetectedFixes, childLandedInParent, clearChildLandedCache, createFairLimiter, dedupeGoalChecklist, detectFixedItems, itemWorkOf, type GitRunner } from './goal-items.ts';
import { goalChecklistPriorities } from './goal-priorities.ts';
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

/** Real git that records every call; `fail` makes a call fail as a timeout would (no exit code). */
function countingGit(fail?: (args: string[]) => boolean) {
  const calls: string[][] = [];
  const runner: GitRunner = async (cwd, args) => {
    calls.push(args);
    if (fail?.(args)) return { ok: false, stdout: '', code: null };
    try {
      return { ok: true, stdout: execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 5_000, stdio: ['ignore', 'pipe', 'pipe'] }), code: 0 };
    } catch (error) {
      const failed = error as { stdout?: unknown; status?: unknown };
      return { ok: false, stdout: String(failed.stdout ?? ''), code: typeof failed.status === 'number' ? failed.status : null };
    }
  };
  return { calls, runner, commands: () => calls.map(([command]) => command) };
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

  const landChild = () => {
    git('checkout', '-q', 'cez/child');
    commitFile('b.txt');
    git('checkout', '-q', 'cez/lead');
    git('merge', '-q', '--no-ff', '-m', 'merge child', 'cez/child');
    return git('rev-parse', 'HEAD');
  };

  it('shares one check between reads that ask at once', async () => {
    git('checkout', '-q', 'cez/child');
    commitFile('b.txt');
    git('checkout', '-q', 'cez/lead');
    const alone = countingGit();
    expect(await childLandedInParent(repo, 'cez/child', 'cez/lead', alone.runner, 0)).toEqual({ landed: false });
    clearChildLandedCache();
    const both = countingGit();
    const answers = await Promise.all([
      childLandedInParent(repo, 'cez/child', 'cez/lead', both.runner, 0),
      childLandedInParent(repo, 'cez/child', 'cez/lead', both.runner, 0),
    ]);
    expect(answers).toEqual([{ landed: false }, { landed: false }]);
    expect(both.calls).toEqual(alone.calls);
  });

  it('reuses a landed answer past the TTL while the tips and the reflog stay, and checks again once a tip moves', async () => {
    const merge = landChild();
    expect(await childLandedInParent(repo, 'cez/child', 'cez/lead', countingGit().runner, 0)).toEqual({ landed: true, sha: merge });
    const later = countingGit();
    expect(await childLandedInParent(repo, 'cez/child', 'cez/lead', later.runner, 60_000)).toEqual({ landed: true, sha: merge });
    expect(later.commands().sort()).toEqual(['reflog', 'rev-parse', 'rev-parse']);
    commitFile('lead-more.txt');
    const moved = countingGit();
    expect(await childLandedInParent(repo, 'cez/child', 'cez/lead', moved.runner, 120_000)).toEqual({ landed: true, sha: merge });
    expect(moved.commands()).toContain('merge-base');
  });

  it('keeps no answer from a failed git call: a read past the TTL sees the landing', async () => {
    const merge = landChild();
    let failures = 1;
    const flaky = countingGit((args) => args[0] === 'merge-base' && failures-- > 0);
    expect(await childLandedInParent(repo, 'cez/child', 'cez/lead', flaky.runner, 0)).toEqual({ landed: false });
    expect(await childLandedInParent(repo, 'cez/child', 'cez/lead', flaky.runner, 60_000)).toEqual({ landed: true, sha: merge });
  });

  it('checks again when the child branch is recreated at the same commit (a new reflog)', async () => {
    const merge = landChild();
    expect(await childLandedInParent(repo, 'cez/child', 'cez/lead', countingGit().runner, 0)).toEqual({ landed: true, sha: merge });
    const tip = git('rev-parse', 'cez/child');
    git('branch', '-D', 'cez/child');
    git('branch', 'cez/child', tip);
    // A fresh check finds no commit the child made, so the old "landed" must not come back.
    expect(await childLandedInParent(repo, 'cez/child', 'cez/lead', countingGit().runner, 60_000)).toEqual({ landed: false });
  });

  it('reads no reflog for a deleted child branch: a missing tip is "not landed" already', async () => {
    const counted = countingGit();
    expect(await childLandedInParent(repo, 'cez/gone', 'cez/lead', counted.runner, 0)).toEqual({ landed: false });
    expect(counted.commands()).toEqual(['rev-parse', 'rev-parse']);
    const listed = countingGit();
    const refs = new Map([['refs/heads/cez/lead', git('rev-parse', 'cez/lead')]]);
    expect(await childLandedInParent(repo, 'cez/gone', 'cez/lead', listed.runner, 0, 'x', async () => refs)).toEqual({ landed: false });
    expect(listed.commands()).toEqual([]);
  });

  it('reads both tips from the shared ref list, and falls back to rev-parse without one', async () => {
    const merge = landChild();
    const refs = new Map([['refs/heads/cez/child', git('rev-parse', 'cez/child')], ['refs/heads/cez/lead', merge]]);
    const listed = countingGit();
    expect(await childLandedInParent(repo, 'cez/child', 'cez/lead', listed.runner, 0, undefined, async () => refs)).toEqual({ landed: true, sha: merge });
    expect(listed.commands()).not.toContain('rev-parse');
    clearChildLandedCache();
    const fallback = countingGit();
    expect(await childLandedInParent(repo, 'cez/child', 'cez/lead', fallback.runner, 0, undefined, async () => undefined)).toEqual({ landed: true, sha: merge });
    expect(fallback.commands().filter((command) => command === 'rev-parse')).toHaveLength(2);
  });

  it.each([
    ['one for-each-ref per repository', undefined, 'for-each-ref'],
    ['rev-parse when for-each-ref fails', (args: string[]) => args[0] === 'for-each-ref', 'rev-parse'],
  ])('detects a fix reading the tips with %s', async (_label, fail, tipCommand) => {
    const merge = landChild();
    git('branch', 'cez/other', 'cez/child');
    const goal = {
      id: 'g1', managerId: 'm1', title: 'Ship', kind: 'once', status: 'active', taskRefs: [], routineRefs: [],
      createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
      checklist: { mine: [item('done-child', 'child'), item('other-child', 'other')] },
    } satisfies Goal;
    const runs = new Map([['p1', new Map<string, RunRecord>([
      ['lead', lead], ['child', child('child', { status: 'done' })], ['other', child('other', { status: 'done' })],
    ])]]);
    const counted = countingGit(fail);
    expect(await detectFixedItems(goal, runs, () => repo, counted.runner)).toEqual([{ itemId: 'done-child', runId: 'child', sha: merge }]);
    expect(counted.commands().filter((command) => command === 'for-each-ref')).toHaveLength(1);
    expect(counted.commands()).toContain(tipCommand);
    if (!fail) expect(counted.commands()).not.toContain('rev-parse');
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

describe('createFairLimiter', () => {
  it('runs at most its limit at once and answers each call with its own result, in order', async () => {
    const limit = createFairLimiter(2)({});
    let active = 0;
    let peak = 0;
    const releases: Array<() => void> = [];
    const results = Promise.all([0, 1, 2, 3, 4].map((n) => limit(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => releases.push(resolve));
      active--;
      return n * 10;
    })));
    // Release out of order, one at a time, until all five have run.
    for (let done = 0; done < 5; done++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(active).toBeLessThanOrEqual(2);
      releases.splice(releases.length - 1, 1)[0]!();
    }
    expect(await results).toEqual([0, 10, 20, 30, 40]);
    expect(peak).toBe(2);
  });

  it('frees the slot when a function rejects, so the next waiter still starts', async () => {
    const limit = createFairLimiter(1)({});
    let fail!: (error: Error) => void;
    const first = limit(() => new Promise<never>((_, reject) => { fail = reject; }));
    let started = false;
    const second = limit(async () => { started = true; return 'second'; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toBe(false);
    fail(new Error('synthetic git failure'));
    await expect(first).rejects.toThrow('synthetic git failure');
    expect(await second).toBe('second');
    expect(started).toBe(true);
  });

  it('gives a caller who arrives behind a long backlog the next free slot, within the same total', async () => {
    const limit = createFairLimiter(2);
    const list = limit({});
    const page = limit({});
    const started: string[] = [];
    const releases = new Map<string, () => void>();
    let active = 0;
    let peak = 0;
    const task = (name: string) => async () => {
      started.push(name);
      peak = Math.max(peak, ++active);
      await new Promise<void>((resolve) => releases.set(name, resolve));
      active--;
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const all = [...Array.from({ length: 6 }, (_, n) => list(task(`list-${n}`))), page(task('page'))];
    await settle();
    expect(started).toEqual(['list-0', 'list-1']);
    releases.get('list-0')!();
    await settle();
    // First come, first served would start list-2 here; the page's turn comes first.
    expect(started).toEqual(['list-0', 'list-1', 'page']);
    // Drain the rest: every task runs once, never more than two at a time.
    while (releases.size) {
      for (const [name, release] of releases) {
        releases.delete(name);
        release();
      }
      await settle();
    }
    await Promise.all(all);
    expect(started.slice(3)).toEqual(['list-2', 'list-3', 'list-4', 'list-5']);
    expect(peak).toBe(2);
  });
});

describe('a goal shipped as one PR ticks items once their work is pushed into it (#2616)', () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', timeout: 5_000 }).trim();
  const commitFile = (name: string) => {
    writeFileSync(join(repo, name), `${name}\n`);
    git('add', name);
    git('commit', '-qm', name);
  };
  const at = '2026-12-01T12:00:00.000Z';
  const goalPrUrl = 'https://github.com/o/r/pull/2616';
  const separateUrl = 'https://github.com/o/r/pull/2700';
  const leadRun = run({ id: 'lead', status: 'running', branch: 'cez/lead', dispatch: { rootRunId: 'lead' }, pullRequestUrl: goalPrUrl });
  const separate = run({ id: 'separate', title: 'Stacked feature', status: 'done', branch: 'cez/separate', pullRequestUrl: separateUrl });
  const runsOf = (...extra: RunRecord[]) => new Map([['p1', new Map([leadRun, separate, ...extra].map((r) => [r.id, r]))]]);
  const contextOf = (goalPr: { status?: 'open' | 'merged' | 'closed'; headSha?: string } = {}, separatePr: { status?: 'open' | 'merged'; headSha?: string } = {}): GoalPrContext => {
    const status = goalPr.status ?? 'open';
    const pr = { number: 2616, url: goalPrUrl, status, checkedAt: 1, updatedAt: at, ...(status !== 'open' ? { endedAt: '2026-12-02T09:00:00.000Z' } : {}), ...(goalPr.headSha ? { headSha: goalPr.headSha } : {}) };
    const other = { number: 2700, url: separateUrl, status: separatePr.status ?? 'open', checkedAt: 1, updatedAt: at, ...(separatePr.status === 'merged' ? { endedAt: '2026-12-02T10:00:00.000Z' } : {}), ...(separatePr.headSha ? { headSha: separatePr.headSha } : {}) };
    return new Map([['p1', { root: repo, prs: new Map([['cez/lead', [pr]], ['cez/separate', [other]]]), byNumber: new Map([[2616, pr], [2700, other]]) }]]);
  };
  const goalWith = (mine: GoalChecklistUserItem[]): Goal => ({
    id: 'g1', managerId: 'm1', title: 'Ship the new view', kind: 'once', status: 'active', routineRefs: [],
    taskRefs: [{ projectId: 'p1', runId: 'lead', linkedAt: at }, { projectId: 'p1', runId: 'separate', linkedAt: at }],
    createdAt: at, updatedAt: at, checklist: { mine },
  });
  const stamp = (goal: Goal, fixes: Awaited<ReturnType<typeof detectFixedItems>>): Goal => {
    const byId = new Map(fixes.map((fix) => [fix.itemId, fix]));
    return { ...goal, checklist: { mine: goal.checklist!.mine!.map((entry) => {
      const fix = byId.get(entry.id);
      return fix ? { ...entry, fixedIn: { ...(fix.sha ? { sha: fix.sha } : {}), at: fix.at ?? at, ...(fix.goalPr ? { goalPr: fix.goalPr } : {}) } } : entry;
    }) } };
  };
  const ticks = (goal: Goal, runs: ReturnType<typeof runsOf>, context: GoalPrContext) =>
    withLandedChecklist(goal, runs, context).checklist!.mine!.map(({ id, done, doneBy }) => [id, done, doneBy]);

  beforeEach(() => {
    clearChildLandedCache();
    repo = mkdtempSync(join(tmpdir(), 'cez-goal-pr-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    git('add', '.');
    git('commit', '-qm', 'init');
    for (const branch of ['cez/lead', 'cez/child', 'cez/review', 'cez/separate']) git('branch', branch);
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it('ticks a child the lead integrated, once that merge is pushed onto the goal PR head', async () => {
    const before = git('rev-parse', 'cez/lead');
    git('checkout', '-q', 'cez/child');
    commitFile('child.ts');
    git('checkout', '-q', 'cez/lead');
    git('merge', '-q', '--no-ff', '-m', 'merge child', 'cez/child');
    const merge = git('rev-parse', 'HEAD');
    const integrated = child('child', { status: 'done' });
    const runs = runsOf(integrated);
    const goal = goalWith([item('child-item', 'child')]);
    // Integrated locally but not pushed yet: no tick, not even the old "landed" one.
    expect(await detectFixedItems(goal, runs, () => repo, undefined, contextOf({ headSha: before }))).toEqual([]);
    clearChildLandedCache();
    const context = contextOf({ headSha: merge });
    const fixes = await detectFixedItems(goal, runs, () => repo, undefined, context);
    expect(fixes).toEqual([{ itemId: 'child-item', runId: 'child', sha: merge, goalPr: { projectId: 'p1', number: 2616 } }]);
    const shown = withLandedChecklist(stamp(goal, fixes), runs, context);
    expect(shown.checklist!.mine![0]).toMatchObject({ done: true, doneBy: 'goal-pr', doneAt: at });
    expect(itemWorkOf(shown.checklist!.mine![0]!, runs, context).state).toBe('done');
  });

  it('never ticks an item merely linked to the lead, whatever the lead pushed (item-1ff524)', async () => {
    git('checkout', '-q', 'cez/lead');
    commitFile('lead.ts');
    const head = git('rev-parse', 'HEAD');
    const runs = runsOf();
    const goal = goalWith([item('lead-item', 'lead')]);
    const context = contextOf({ headSha: head });
    expect(await detectFixedItems(goal, runs, () => repo, undefined, context)).toEqual([]);
    expect(ticks(goal, runs, context)).toEqual([['lead-item', false, undefined]]);
  });

  it('ticks the item linked to a child once the lead’s --no-ff merge of it is the pushed head', async () => {
    git('checkout', '-q', 'cez/lead');
    commitFile('lead.ts');
    git('checkout', '-q', 'cez/child');
    commitFile('child-fix.ts');
    git('checkout', '-q', 'cez/lead');
    git('merge', '-q', '--no-ff', '-m', 'merge child', 'cez/child');
    const merge = git('rev-parse', 'HEAD');
    const runs = runsOf(child('child', { status: 'done' }));
    const goal = goalWith([item('child-item', 'child'), item('lead-item', 'lead')]);
    const context = contextOf({ headSha: merge });
    const fixes = await detectFixedItems(goal, runs, () => repo, undefined, context);
    expect(fixes).toEqual([{ itemId: 'child-item', runId: 'child', sha: merge, goalPr: { projectId: 'p1', number: 2616 } }]);
    expect(ticks(stamp(goal, fixes), runs, context)).toEqual([['child-item', true, 'goal-pr'], ['lead-item', false, undefined]]);
  });

  it.each([
    ['goal/item', 'Goal-Item: g1/lead-item'],
    ['item id alone', 'goal-item: lead-item'],
  ])('ticks a lead item whose fix carries a Goal-Item trailer (%s), not its untagged sibling', async (_label, trailer) => {
    git('checkout', '-q', 'cez/lead');
    commitFile('unrelated.ts');
    writeFileSync(join(repo, 'fix.ts'), 'fix\n');
    git('add', 'fix.ts');
    git('commit', '-qm', `fix: the lead item\n\n${trailer}`);
    const fix = git('rev-parse', 'HEAD');
    commitFile('later.ts');
    const head = git('rev-parse', 'HEAD');
    const runs = runsOf();
    const goal = goalWith([item('lead-item', 'lead'), item('sibling', 'lead'), item('lead-item-2', 'lead')]);
    // Not pushed yet: nothing.
    expect(await detectFixedItems(goal, runs, () => repo, undefined, contextOf({ headSha: git('rev-parse', 'main') }))).toEqual([]);
    const context = contextOf({ headSha: head });
    const fixes = await detectFixedItems(goal, runs, () => repo, undefined, context);
    expect(fixes).toEqual([{ itemId: 'lead-item', runId: 'lead', sha: fix, goalPr: { projectId: 'p1', number: 2616 } }]);
    expect(ticks(stamp(goal, fixes), runs, context)).toEqual([['lead-item', true, 'goal-pr'], ['sibling', false, undefined], ['lead-item-2', false, undefined]]);
  });

  it('reads the trailers of one pushed head once for all the items on it', async () => {
    git('checkout', '-q', 'cez/lead');
    writeFileSync(join(repo, 'fix.ts'), 'fix\n');
    git('add', 'fix.ts');
    git('commit', '-qm', 'fix: the lead item\n\nGoal-Item: g1/lead-item');
    const fix = git('rev-parse', 'HEAD');
    const goal = goalWith([item('lead-item', 'lead'), item('sibling', 'lead'), item('lead-item-2', 'lead')]);
    const counted = countingGit();
    const fixes = await detectFixedItems(goal, runsOf(), () => repo, counted.runner, contextOf({ headSha: fix }));
    expect(fixes).toEqual([{ itemId: 'lead-item', runId: 'lead', sha: fix, goalPr: { projectId: 'p1', number: 2616 } }]);
    expect(counted.calls.filter(([command, flag]) => command === 'log' && flag === '--regexp-ignore-case')).toHaveLength(1);
  });

  it('reopens a lead item the old rule stamped from untagged lead commits, and keeps a trailer-proven one', async () => {
    git('checkout', '-q', 'cez/lead');
    commitFile('lead.ts');
    writeFileSync(join(repo, 'fix.ts'), 'fix\n');
    git('add', 'fix.ts');
    git('commit', '-qm', 'fix: proven\n\nGoal-Item: g1/proven');
    const head = git('rev-parse', 'HEAD');
    const runs = runsOf(child('child', { status: 'done' }));
    const goalPr = { projectId: 'p1', number: 2616 };
    let goal = goalWith([
      item('wrong', 'lead', { fixedIn: { sha: head, at, goalPr } }),
      item('proven', 'lead', { fixedIn: { sha: head, at, goalPr } }),
      item('child-item', 'child', { fixedIn: { sha: 'abc1234', at, goalPr } }),
      item('landed', 'lead', { fixedIn: { sha: 'def5678', at } }),
    ]);
    const context = contextOf({ headSha: head });
    expect(await detectFixedItems(goal, runs, () => repo, undefined, context)).toEqual([{ itemId: 'wrong', runId: 'lead', clear: true }]);
    // A git failure is no evidence either way: keep the stamp.
    clearChildLandedCache();
    expect(await detectFixedItems(goal, runs, () => repo, async () => ({ ok: false, stdout: '' }), context)).toEqual([]);
    const calls: string[] = [];
    const store = {
      get: () => goal,
      markItemFixed: () => false,
      clearItemFixed: (_m: string, _g: string, itemId: string, runId: string) => {
        calls.push(`${itemId}:${runId}`);
        goal = { ...goal, checklist: { mine: goal.checklist!.mine!.map((entry) => {
          if (entry.id !== itemId) return entry;
          const { fixedIn: _wrong, ...open } = entry;
          return open;
        }) } };
        return true;
      },
    };
    const shown = await applyDetectedFixes(store, 'm1', goal, runs, () => repo, at, context);
    expect(calls).toEqual(['wrong:lead']);
    expect(ticks(shown, runs, context)).toEqual([
      ['wrong', false, undefined], ['proven', true, 'goal-pr'], ['child-item', true, 'goal-pr'], ['landed', true, 'landed'],
    ]);
  });

  it('upgrades in-goal-PR ticks to landed when the goal PR merges, and reopens them when it closes unmerged', () => {
    const runs = runsOf(child('child', { status: 'done' }));
    const goalPr = { projectId: 'p1', number: 2616 };
    const goal = goalWith([
      item('child-item', 'child', { fixedIn: { sha: 'abc1234', at, goalPr } }),
      item('lead-item', 'lead', { fixedIn: { sha: 'def5678', at, goalPr } }),
    ]);
    expect(ticks(goal, runs, contextOf())).toEqual([['child-item', true, 'goal-pr'], ['lead-item', true, 'goal-pr']]);
    const merged = withLandedChecklist(goal, runs, contextOf({ status: 'merged' })).checklist!.mine!;
    expect(merged.map(({ id, done, doneBy, doneAt }) => [id, done, doneBy, doneAt])).toEqual([
      ['child-item', true, 'landed', '2026-12-02T09:00:00.000Z'], ['lead-item', true, 'landed', '2026-12-02T09:00:00.000Z'],
    ]);
    const closed = withLandedChecklist(goal, runs, contextOf({ status: 'closed' })).checklist!.mine!;
    expect(closed.map(({ id, done, doneBy, fixedIn }) => [id, done, doneBy, fixedIn])).toEqual([
      ['child-item', false, undefined, undefined], ['lead-item', false, undefined, undefined],
    ]);
  });

  it('keeps manager, user and landed-on-main ticks done while the goal PR is open or after it closes (item-1c6d34)', () => {
    const runs = runsOf(child('child', { status: 'done' }));
    const goal = goalWith([
      item('by-user', 'child', { done: true, doneBy: 'user', doneAt: at }),
      item('by-manager', 'lead', { done: true, doneBy: 'manager', doneAt: at }),
      item('landed', 'child', { fixedIn: { sha: 'abc1234', at } }),
    ]);
    for (const status of ['open', 'closed'] as const) {
      expect(ticks(goal, runs, contextOf({ status }))).toEqual([['by-user', true, 'user'], ['by-manager', true, 'manager'], ['landed', true, 'landed']]);
    }
  });

  it('leaves an item whose task has its own separate PR on the merge rule', async () => {
    git('checkout', '-q', 'cez/separate');
    commitFile('separate.ts');
    const separateHead = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'cez/child');
    commitFile('child.ts');
    git('checkout', '-q', 'cez/lead');
    git('merge', '-q', '--no-ff', '-m', 'merge child', 'cez/child');
    const merge = git('rev-parse', 'HEAD');
    const runs = runsOf(child('child', { status: 'done' }));
    const goal = goalWith([item('child-item', 'child'), item('separate-item', 'separate')]);
    const open = contextOf({ headSha: merge }, { headSha: separateHead });
    const fixes = await detectFixedItems(goal, runs, () => repo, undefined, open);
    expect(fixes.map((fix) => fix.itemId)).toEqual(['child-item']);
    expect(ticks(stamp(goal, fixes), runs, open)).toEqual([['child-item', true, 'goal-pr'], ['separate-item', false, undefined]]);
    const merged = contextOf({ headSha: merge }, { status: 'merged', headSha: separateHead });
    expect(ticks(stamp(goal, fixes), runs, merged)).toEqual([['child-item', true, 'goal-pr'], ['separate-item', true, 'landed']]);
  });

  it('keeps the manager merge gate while a child item that lands in the goal PR is still open', () => {
    const runs = runsOf(child('child', { status: 'running' }));
    const goal = goalWith([
      item('child-item', 'child', { addedBy: 'manager' }),
      item('merge-gate', 'lead', { title: 'Merge the goal PR', finalRole: 'merge', addedBy: 'manager' }),
    ]);
    expect(ticks(goal, runs, contextOf()).map(([id]) => id)).toEqual(['child-item', 'merge-gate']);
  });

  it('never ticks review or merge gates from the goal PR', async () => {
    git('checkout', '-q', 'cez/review');
    commitFile('review-fix.ts');
    git('checkout', '-q', 'cez/lead');
    commitFile('lead.ts');
    git('merge', '-q', '--no-ff', '-m', 'merge review', 'cez/review');
    const head = git('rev-parse', 'HEAD');
    const reviewer = child('review', { status: 'done', title: 'Review the new view' });
    const runs = runsOf(reviewer);
    const goal = goalWith([
      item('review-gate', 'review', { title: 'Review the new view', finalRole: 'review' }),
      item('merge-gate', 'lead', { title: 'Merge the goal PR', finalRole: 'merge' }),
    ]);
    const context = contextOf({ headSha: head });
    expect(await detectFixedItems(goal, runs, () => repo, undefined, context)).toEqual([]);
    expect(ticks(goal, runs, context)).toEqual([['review-gate', false, undefined], ['merge-gate', false, undefined]]);
    // The merge gate ticks only on the real merge.
    expect(ticks(goal, runs, contextOf({ status: 'merged', headSha: head }))).toEqual([['review-gate', false, undefined], ['merge-gate', true, 'landed']]);
  });
});

describe('dedupeGoalChecklist', () => {
  const at = '2026-12-01T10:00:00Z';
  const baseGoal = (overrides: Partial<Goal> = {}): Goal => ({
    id: 'g-syn', managerId: 'm1', title: 'Synthetic release', kind: 'once', status: 'active',
    taskRefs: [], routineRefs: [], createdAt: at, updatedAt: at, ...overrides,
  });

  it('merges a pure duplicate pr: item into the open item carrying the same PR and keeps order', () => {
    const task = { projectId: 'p1', runId: 'r1' };
    const runs = new Map([['p1', new Map([
      ['r1', run({ id: 'r1', pullRequestUrl: 'https://github.com/acme/repo/pull/77' })],
    ])]]);
    const goal = baseGoal({
      checklistOrder: ['pr:p1#77', 'item-other'],
      checklist: {
        mine: [
          { id: 'item-work', title: 'Fix billing export', done: false, task, addedBy: 'user' },
          { id: 'pr:p1#77', title: 'Fix billing export', done: false, finalRole: 'merge', addedBy: 'manager' },
          { id: 'item-other', title: 'Update release notes', done: false, addedBy: 'user' },
        ],
      },
    });
    const deduped = dedupeGoalChecklist(goal, runs);
    expect(deduped.checklist?.mine?.map((entry) => entry.id)).toEqual(['item-work', 'item-other']);
    expect(deduped.checklistOrder).toEqual(['item-work', 'item-other']);
  });

  it('keeps user-added pr: items, reopened pr: items, items with their own history, and standalone pr: items', () => {
    const task = { projectId: 'p1', runId: 'r1' };
    const runs = new Map([['p1', new Map([
      ['r1', run({ id: 'r1', pullRequestUrl: 'https://github.com/acme/repo/pull/88' })],
      ['r2', run({ id: 'r2', pullRequestUrl: 'https://github.com/acme/repo/pull/89' })],
    ])]]);
    const goal = baseGoal({
      checklist: {
        mine: [
          { id: 'item-work', title: 'Refactor ledger', done: false, task, addedBy: 'user' },
          { id: 'pr:p1#88', title: 'User-added PR row', done: false, task, addedBy: 'user' },
          { id: 'pr:p1#89', title: 'Standalone PR', done: false, finalRole: 'merge', task: { projectId: 'p1', runId: 'r2' }, addedBy: 'manager' },
        ],
      },
    });
    expect(dedupeGoalChecklist(goal, runs).checklist?.mine?.map((entry) => entry.id)).toEqual([
      'item-work', 'pr:p1#88', 'pr:p1#89',
    ]);

    const reopenedGoal = baseGoal({
      checklist: {
        mine: [
          { id: 'item-work', title: 'Refactor ledger', done: false, task, addedBy: 'user' },
          { id: 'pr:p1#88', title: 'Reopened PR row', done: false, task, reopened: true, addedBy: 'manager' },
        ],
      },
    });
    expect(dedupeGoalChecklist(reopenedGoal, runs).checklist?.mine?.map((entry) => entry.id)).toEqual([
      'item-work', 'pr:p1#88',
    ]);
    // Also preserved on load without runsByProject.
    expect(dedupeGoalChecklist(reopenedGoal).checklist?.mine?.map((entry) => entry.id)).toEqual([
      'item-work', 'pr:p1#88',
    ]);

    const withHistoryGoal = baseGoal({
      checklist: {
        mine: [
          { id: 'item-work', title: 'Refactor ledger', done: false, task, addedBy: 'user' },
          { id: 'pr:p1#88', title: 'Raised in chat', done: false, task, fromMessageId: 'msg-1', addedBy: 'manager' },
        ],
      },
    });
    expect(dedupeGoalChecklist(withHistoryGoal, runs).checklist?.mine?.map((entry) => entry.id)).toEqual([
      'item-work', 'pr:p1#88',
    ]);
  });

  it('keeps a goal-PR merge gate on the load path, where no runs are known', () => {
    const goal = baseGoal({
      checklist: {
        mine: [
          { id: 'pr:p1#90', title: 'PR #90', done: false, task: { projectId: 'p1', runId: 'lead' }, addedBy: 'manager' },
          { id: 'item-merge-gate', title: 'Merge goal PR', done: false, task: { projectId: 'p1', runId: 'child' }, finalRole: 'merge', addedBy: 'manager', fixedIn: { at, goalPr: { projectId: 'p1', number: 90 } } },
        ],
      },
    });
    expect(dedupeGoalChecklist(goal).checklist?.mine?.map((entry) => entry.id)).toEqual(['pr:p1#90', 'item-merge-gate']);
  });

  it('never folds a manager merge gate for the goal PR into a child item or review gate', () => {
    const leadRun = run({ id: 'lead', pullRequestUrl: 'https://github.com/acme/repo/pull/90' });
    const childRun = run({
      id: 'child-1',
      dispatch: { rootRunId: 'lead', parentRunId: 'lead' },
    });
    const reviewRun = run({ id: 'rev-1', workflow: 'review-pr', readOnly: true });
    const runs = new Map([['p1', new Map([
      ['lead', leadRun],
      ['child-1', childRun],
      ['rev-1', reviewRun],
    ])]]);
    const goal = baseGoal({
      taskRefs: [{ projectId: 'p1', runId: 'lead', linkedAt: at }],
      checklist: {
        mine: [
          { id: 'item-child', title: 'Fix billing retry', done: false, task: { projectId: 'p1', runId: 'child-1' }, fixedIn: { at, goalPr: { projectId: 'p1', number: 90 } }, addedBy: 'user' },
          { id: 'item-review', title: 'Review PR #90', done: false, task: { projectId: 'p1', runId: 'rev-1' }, finalRole: 'review', addedBy: 'manager' },
          { id: 'item-merge-gate', title: 'Merge goal PR', done: false, task: { projectId: 'p1', runId: 'lead' }, finalRole: 'merge', addedBy: 'manager' },
        ],
      },
    });
    const shown = withLandedChecklist(goal, runs);
    expect(shown.checklist?.mine?.map((entry) => entry.id)).toEqual(['item-child', 'item-review', 'item-merge-gate']);
    expect(shown.checklist?.mine?.find((entry) => entry.id === 'item-merge-gate')?.done).toBe(false);

    // Once the goal PR merges, the manager merge gate ticks as landed.
    const mergedRuns = new Map([['p1', new Map([
      ['lead', run({ id: 'lead', pullRequestUrl: 'https://github.com/acme/repo/pull/90', prEnded: { number: 90, state: 'merged', at } })],
      ['child-1', childRun],
      ['rev-1', reviewRun],
    ])]]);
    const merged = withLandedChecklist(goal, mergedRuns);
    expect(merged.checklist?.mine?.find((entry) => entry.id === 'item-merge-gate')).toMatchObject({ done: true, doneBy: 'landed' });
  });

  it('keeps the standalone pr: row for a review run linked to the PR, and lets an implementing item take over and tick on merge', () => {
    const url = 'https://github.com/acme/repo/pull/95';
    const reviewRun = run({ id: 'rev-95', title: 'Review PR #95', workflow: 'review-pr', readOnly: true, pullRequestUrl: url });
    const implRun = run({ id: 'impl-95', title: 'Implement invoice export', workflow: 'quick-task', pullRequestUrl: url });
    const reviewGoal = baseGoal({
      taskRefs: [{ projectId: 'p1', runId: 'rev-95', linkedAt: at }],
      checklist: {
        mine: [{ id: 'item-rev', title: 'Check invoice export PR', done: false, task: { projectId: 'p1', runId: 'rev-95' }, addedBy: 'user' }],
      },
    });
    const reviewRunsOpen = new Map([['p1', new Map([['rev-95', reviewRun]])]]);
    expect(goalChecklistPriorities(reviewGoal, reviewRunsOpen).map(({ id, finalRole, done }) => [id, finalRole, done])).toEqual([
      ['item-rev', undefined, false],
      ['pr:p1#95', 'merge', false],
    ]);
    const reviewRunsMerged = new Map([['p1', new Map([['rev-95', { ...reviewRun, prEnded: { number: 95, state: 'merged' as const, at } }]])]]);
    // Once PR #95 merges, pr:p1#95 settles out of open priorities while the review item stays open.
    expect(goalChecklistPriorities(reviewGoal, reviewRunsMerged).map(({ id, done }) => [id, done])).toEqual([
      ['item-rev', false],
    ]);
    expect(withLandedChecklist(reviewGoal, reviewRunsMerged).checklist?.mine?.[0]?.done).toBe(false);

    // An implementing item takes over pr:p1#95, keeps finalRole: 'merge', and ticks when the PR merges.
    const implGoal = baseGoal({
      taskRefs: [{ projectId: 'p1', runId: 'impl-95', linkedAt: at }],
      checklist: {
        mine: [{ id: 'item-impl', title: 'Implement invoice export', done: false, task: { projectId: 'p1', runId: 'impl-95' }, addedBy: 'user' }],
      },
    });
    const implRunsOpen = new Map([['p1', new Map([['impl-95', implRun]])]]);
    expect(goalChecklistPriorities(implGoal, implRunsOpen).map(({ id, finalRole, done }) => [id, finalRole, done])).toEqual([
      ['item-impl', 'merge', false],
    ]);
    const implRunsMerged = new Map([['p1', new Map([['impl-95', { ...implRun, prEnded: { number: 95, state: 'merged' as const, at } }]])]]);
    expect(withLandedChecklist(implGoal, implRunsMerged).checklist?.mine?.[0]).toMatchObject({ id: 'item-impl', done: true, doneBy: 'landed' });
    expect(goalChecklistPriorities(implGoal, implRunsMerged).map(({ id, done }) => [id, done])).toEqual([
      ['item-impl', true],
    ]);
  });
});
