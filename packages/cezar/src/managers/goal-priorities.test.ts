import { sortGoalChecklistItems, type Goal } from '@open-mercato/cezar-contract';
import { describe, expect, it } from 'vitest';
import type { RunRecord } from '../runs/store.ts';
import { __seedRefStatusCacheForTests, forgetRefStatus } from '../server/forge/github.ts';
import { formatGoalChecklistContext, goalChecklistPriorities, reorderableGoalChecklistIds } from './goal-priorities.ts';

const at = '2026-12-01T10:00:00Z';
const ref = (runId: string) => ({ projectId: 'p', runId, linkedAt: at });
const run = (id: string, title: string, changes: Partial<RunRecord> = {}): RunRecord => ({
  id, title, createdAt: at, workflow: 'quick-task', task: title, status: 'running', archived: false,
  steps: [], tokensUsed: 0, ...changes,
});

describe('goal priority context', () => {
  it('labels an in-goal-PR tick apart from landed work', () => {
    const goal = { id: 'g', managerId: 'm', title: 'Ship', kind: 'once', status: 'active', taskRefs: [], routineRefs: [], createdAt: 'x', updatedAt: 'x' } satisfies Goal;
    const context = formatGoalChecklistContext(goal, [
      { id: 'in-pr', title: 'Pushed', done: true, doneBy: 'goal-pr' },
      { id: 'landed', title: 'Merged', done: true, doneBy: 'landed' },
    ]);
    expect(context).toContain('in-pr (done, in goal PR) Pushed; landed (done, work landed) Merged');
  });

  it('lists every open item and collapses only older done items past the prompt budget', () => {
    const goal = { id: 'g', managerId: 'm', title: 'Ship', kind: 'once', status: 'active', taskRefs: [], routineRefs: [], createdAt: 'x', updatedAt: 'x' } satisfies Goal;
    const open = Array.from({ length: 150 }, (_, i) => ({ id: `open-${i}`, title: `Open ${i}`, done: false }));
    const done = Array.from({ length: 30 }, (_, i) => ({ id: `done-${i}`, title: `Done ${i}`, done: true, doneAt: `2026-12-01T10:${String(i).padStart(2, '0')}:00Z` }));
    const context = formatGoalChecklistContext(goal, [...open, ...done])!;
    for (let i = 0; i < 150; i += 1) expect(context).toContain(`open-${i} (open) Open ${i};`);
    expect(context).not.toContain('done-9 ');
    expect(context).toContain('done-10 (done) Done 10');
    expect(context).toContain('done-29 (done) Done 29');
    expect(context).toContain('10 earlier-finished done items not shown');
  });

  it('hides the earliest-finished done items by tick time, not list position', () => {
    const minute = (i: number) => `2026-12-01T10:${String(i).padStart(2, '0')}:00Z`;
    // List order is the reverse of finish order: done-0 finished last.
    const done = Array.from({ length: 25 }, (_, i) => ({ id: `done-${i}`, title: `Done ${i}`, done: true }));
    const tickedAt = Object.fromEntries(done.map((item, i) => [item.id, minute(59 - i)]));
    const goal = { id: 'g', managerId: 'm', title: 'Ship', kind: 'once', status: 'active', taskRefs: [], routineRefs: [], createdAt: 'x', updatedAt: 'x', checklist: { tickedAt } } satisfies Goal;
    const context = formatGoalChecklistContext(goal, [{ id: 'open-0', title: 'Open 0', done: false }, ...done])!;
    for (let i = 0; i < 20; i += 1) expect(context).toContain(`done-${i} (done) Done ${i}`);
    for (let i = 20; i < 25; i += 1) expect(context).not.toContain(`done-${i} `);
    expect(context).toContain('5 earlier-finished done items not shown');
  });

  it('joins live rows by id and lists the open priorities in the order of the user’s checklist', () => {
    const runsByProject = new Map([['p', new Map([
      ['pr', run('pr', '#7: Implement checkout', { pullRequestUrl: 'https://github.com/o/r/pull/7' })],
      ['task', run('task', 'Investigate retries', { status: 'failed' })],
      ['merged', run('merged', 'Already merged', { pullRequestUrl: 'https://github.com/o/r/pull/9', prEnded: { number: 9, state: 'merged', at } })],
      ['covered', run('covered', 'Check the banner')],
      ['fixed', run('fixed', 'Landing labels', { status: 'done', landing: {status: 'landed', at} })],
      ['finished-pr', run('finished-pr', 'Finished, PR status unresolved', { status: 'done', pullRequestUrl: 'https://github.com/o/r/pull/8' })],
    ])]]);
    const goal: Goal = {
      id: 'g', managerId: 'm', title: 'Release checkout', kind: 'once', status: 'active', createdAt: at, updatedAt: at,
      taskRefs: ['task', 'pr', 'merged', 'covered', 'finished-pr'].map(ref), routineRefs: [],
      checklist: {
        gaps: [{ id: 'acceptance', title: 'Confirm acceptance' }],
        mine: [
          { id: 'item-later', title: 'Previously lowest priority', done: false },
          { id: 'item-urgent', title: 'Fix the banner', done: false, task: { projectId: 'p', runId: 'covered' } },
          { id: 'item-landed', title: 'Update labels', done: false, task: { projectId: 'p', runId: 'fixed' } },
          { id: 'item-new', title: 'New addition', done: false },
          { id: 'item-hidden', title: 'Hidden', done: false },
        ],
        dismissed: { 'item-hidden': true },
      },
      checklistOrder: ['item-urgent', 'pr:p#7', 'gap:acceptance', 'task:p/task', 'item-hidden', 'item-landed', 'pr:p#9', 'item-later', 'stale'],
    };

    const priorities = goalChecklistPriorities(goal, runsByProject);
    expect(priorities.map(({ id }) => id)).toEqual([
      'item-urgent', 'pr:p#7', 'gap:acceptance', 'task:p/task', 'item-later', 'item-new', 'pr:p#8', 'item-landed',
    ]);
    const context = formatGoalChecklistContext(goal, priorities);
    expect(context).toContain('priority order, highest first');
    expect(context).toContain('item-urgent (open) Fix the banner [[task:p/covered]]; pr:p#7 (open) Implement checkout [[task:p/pr]] (final: merge); gap:acceptance (open) Confirm acceptance; task:p/task (open) Investigate retries');
    expect(context).toContain('item-landed (done, work landed)');
    expect(context).toContain('work the user requested');
    expect(reorderableGoalChecklistIds(goal, runsByProject)).toEqual(new Set([
      'pr:p#7', 'pr:p#8', 'task:p/task', 'gap:acceptance', 'item-urgent', 'item-later', 'item-new',
    ]));
  });

  it('defaults to ordinary work, verify and audit, review, then real PR merge rows', () => {
    const goal: Goal = {
      id: 'g', managerId: 'm', title: 'Release checkout', kind: 'once', status: 'active', createdAt: at, updatedAt: at,
      taskRefs: ['pr', 'review'].map(ref), routineRefs: [],
      checklist: {
        gaps: [{ id: 'audit', title: 'Final integration audit' }],
        mine: [
          { id: 'review', title: 'Final review of checkout', done: false },
          { id: 'ordinary', title: 'Fix review findings', done: false },
          { id: 'verify', title: 'Verify checkout retries', done: false },
          { id: 'follow-up', title: 'Review follow-up on retry copy', done: false },
        ],
      },
    };
    const runsByProject = new Map([['p', new Map([
      ['pr', run('pr', 'Audit history loads after refresh', { pullRequestUrl: 'https://github.com/o/r/pull/42' })],
      ['review', run('review', 'Check the retry copy', { workflow: 'review' })],
    ])]]);
    expect(goalChecklistPriorities(goal, runsByProject).map(({ id, finalRole }) => [id, finalRole])).toEqual([
      ['ordinary', undefined], ['follow-up', undefined], ['gap:audit', 'verify'], ['verify', 'verify'],
      ['task:p/review', 'review'], ['review', 'review'], ['pr:p#42', 'merge'],
    ]);
  });

  it('does not add a duplicate PR merge row when an open item already links the task or carries the PR', () => {
    const goal: Goal = {
      id: 'g', managerId: 'm', title: 'Release billing', kind: 'once', status: 'active', createdAt: at, updatedAt: at,
      taskRefs: ['linked-pr', 'standalone-pr'].map(ref), routineRefs: [],
      checklist: {
        mine: [
          { id: 'item-linked', title: 'Fix invoice totals', done: false, task: { projectId: 'p', runId: 'linked-pr' } },
        ],
      },
    };
    const runsByProject = new Map([['p', new Map([
      ['linked-pr', run('linked-pr', 'Fix invoice totals', { pullRequestUrl: 'https://github.com/o/r/pull/51' })],
      ['standalone-pr', run('standalone-pr', 'Clean up webhook retries', { pullRequestUrl: 'https://github.com/o/r/pull/52' })],
    ])]]);
    expect(goalChecklistPriorities(goal, runsByProject).map(({ id, finalRole }) => [id, finalRole])).toEqual([
      ['item-linked', 'merge'],
      ['pr:p#52', 'merge'],
    ]);
    expect(reorderableGoalChecklistIds(goal, runsByProject)).toEqual(new Set(['item-linked', 'pr:p#52']));
  });

  it('does not produce an open goal-titled pr: row for a merged PR whose only linked goal task is a review run', () => {
    const goal: Goal = {
      id: 'g', managerId: 'm', title: 'Ship quarterly reports', kind: 'once', status: 'active', createdAt: at, updatedAt: at,
      taskRefs: [ref('rev-64')], routineRefs: [],
    };
    const runsByProject = new Map([['p', new Map([
      ['rev-64', run('rev-64', 'Review PR #64', { status: 'done', workflow: 'review-pr', readOnly: true, markerRefs: { pr: 64 } })],
      ['impl-64', run('impl-64', 'Generate CSV export', { status: 'done', pullRequestUrl: 'https://github.com/o/r/pull/64', prEnded: { number: 64, state: 'merged', at } })],
    ])]]);
    expect(goalChecklistPriorities(goal, runsByProject)).toEqual([]);
    expect(reorderableGoalChecklistIds(goal, runsByProject)).toEqual(new Set());
  });

  it('keeps an explicitly open PR row visible next to an item landed through fixedIn, and ticks it only on merge', () => {
    const root = '/synthetic/fixedin-open-pr-test';
    const goal: Goal = {
      id: 'g', managerId: 'm', title: 'Ship invoice fixes', kind: 'once', status: 'active', createdAt: at, updatedAt: at,
      taskRefs: [ref('pr-65')], routineRefs: [],
      checklist: {
        mine: [{ id: 'item-fixed', title: 'Fix rounding', done: false, task: { projectId: 'p', runId: 'pr-65' }, fixedIn: { sha: 'abc1234', at }, addedBy: 'user' }],
      },
    };
    const runsByProject = new Map([['p', new Map([
      ['pr-65', run('pr-65', 'Ship invoice fixes', { status: 'done', pullRequestUrl: 'https://github.com/o/r/pull/65' })],
    ])]]);
    __seedRefStatusCacheForTests(root, [
      [65, { kind: 'pr', status: 'open', title: 'fix: Ship invoice fixes (#65)', url: 'https://github.com/o/r/pull/65' }],
    ]);
    try {
      const source = { projectRoots: new Map([['p', root]]) };
      expect(goalChecklistPriorities(goal, runsByProject, source).map(({ id, finalRole, done }) => [id, finalRole, done])).toEqual([
        ['pr:p#65', 'merge', false],
        ['item-fixed', undefined, true],
      ]);
      __seedRefStatusCacheForTests(root, [
        [65, { kind: 'pr', status: 'merged', title: 'fix: Ship invoice fixes (#65)', url: 'https://github.com/o/r/pull/65', endedAt: at }],
      ]);
      expect(goalChecklistPriorities(goal, runsByProject, source).map(({ id, done }) => [id, done])).toEqual([
        ['item-fixed', true],
      ]);
    } finally {
      forgetRefStatus(root, 65);
    }
  });

  it('does not turn finished routine runs into generic open rows', () => {
    const goal: Goal = {
      id: 'g', managerId: 'm', title: 'Track personal tasks with daily briefs', kind: 'ongoing',
      status: 'active', createdAt: at, updatedAt: at, taskRefs: [ref('brief'), ref('live')], routineRefs: [],
      checklist: { mine: [{ id: 'user-item', title: 'Buy garden soil', done: false }] },
    };
    const runsByProject = new Map([['p', new Map([
      ['brief', run('brief', 'compiling daily tasks brief', { status: 'done', automationTrigger: { automationId: 'a1', automationRevision: 1, receiptId: 'r', trigger: 'schedule', occurrenceAt: at } })],
      ['live', run('live', 'Update the confirmation copy', { status: 'failed' })],
    ])]]);
    expect(goalChecklistPriorities(goal, runsByProject).map(({ id, done }) => [id, done])).toEqual([
      ['task:p/live', false], ['user-item', false],
    ]);
  });

  it('keeps the existing order when the goal has no saved ranks', () => {
    const rows = [{ id: 'second' }, { id: 'first' }];
    expect(sortGoalChecklistItems(rows)).toEqual(rows);
    expect(sortGoalChecklistItems(rows, ['missing', 'first'])).toEqual([rows[1], rows[0]]);
  });

  it('uses the cached forge status for finished tasks whose PRs are still open or have since closed', () => {
    const root = '/synthetic/priority-test';
    const goal: Goal = {
      id: 'g', managerId: 'm', title: 'Release checkout', kind: 'once', status: 'active', createdAt: at, updatedAt: at,
      taskRefs: [ref('open'), ref('closed')], routineRefs: [], checklistOrder: ['pr:p#10', 'pr:p#11'],
    };
    const runsByProject = new Map([['p', new Map([
      ['open', run('open', 'Finished, PR still open', { status: 'done', pullRequestUrl: 'https://github.com/o/r/pull/10' })],
      ['closed', run('closed', 'Closed PR', { pullRequestUrl: 'https://github.com/o/r/pull/11' })],
    ])]]);
    __seedRefStatusCacheForTests(root, [
      [10, { kind: 'pr', status: 'ready', title: 'fix: Recover checkout retries (#10)', url: 'https://github.com/o/r/pull/10' }],
      [11, { kind: 'pr', status: 'closed' }],
    ]);
    try {
      const source = { projectRoots: new Map([['p', root]]) };
      expect(goalChecklistPriorities(goal, runsByProject, source)).toEqual([
        expect.objectContaining({ id: 'pr:p#10', title: 'Recover checkout retries' }),
      ]);
      expect(reorderableGoalChecklistIds(goal, runsByProject, source)).toEqual(new Set(['pr:p#10']));
    } finally {
      forgetRefStatus(root, 10);
      forgetRefStatus(root, 11);
    }
  });
});
