import { describe, expect, it } from 'vitest';
import { goalRoutineItemSchema, questionKey, type AutomationLogRecord, type Goal, type GoalTaskRef, type Manager, type ManagerMessage } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { goalRoutineInput, goalRoutineTasks, projectGoalRoutineWork, type RoutinePrOptions } from './goal-routine-checklist.ts';
import { resolveGoalTasks, summarizeGoal } from './routines.ts';

const opened = '2026-12-01T10:00:00.000Z';
const drafted = '2026-12-01T10:02:00.000Z';
const approved = '2026-12-01T10:03:00.000Z';
const rerun = '2026-12-01T10:05:00.000Z';
const prUrl = 'https://github.com/example/sample/pull/42';
const reviewUrl = `${prUrl}#pullrequestreview-17`;
const headSha = 'a'.repeat(40);
const projectId = 'sample';
const task = (runId: string) => ({ projectId, runId });
const manager = {
  id: 'manager', name: 'Workspace', instructions: '', avatar: 0, projects: [projectId],
  cronMinutes: 0, jobs: [{ id: 'job-1', name: 'Review requests', prompt: 'Review', everyMinutes: 60, enabled: true }],
  createdAt: opened, updatedAt: opened,
} satisfies Manager;
const goal = {
  id: 'reviews', managerId: manager.id, title: 'Review requests', kind: 'ongoing', status: 'active',
  taskRefs: [], routineRefs: [
    { kind: 'manager-job', jobId: 'job-1', linkedAt: opened },
    { kind: 'automation', projectId, automationId: 'auto-1', linkedAt: opened },
  ],
  checklist: { mine: [{ id: 'user-item', title: 'Read the release notes', done: false }] },
  createdAt: opened, updatedAt: opened,
} satisfies Goal;
const run = (id: string, patch: Partial<RunRecord> = {}): RunRecord => ({
  id, status: 'done', title: 'Review PR 42: Agent sign-in', workflow: 'review-pr',
  archived: false, steps: [], createdAt: opened, finishedAt: drafted,
  referencedPullRequestUrl: prUrl, subject: { kind: 'pr', number: 42, headSha },
  startedByManager: { id: manager.id, name: manager.name },
  ...patch,
} as RunRecord);
const linked = (runId: string, requestedAt = opened): GoalTaskRef =>
  ({ ...task(runId), linkedAt: opened, job: { id: 'job-1', requestedAt } });
const preview = { kind: 'review', prUrl, report: `${projectId}/review` } as const;
const requestId = 'draft-1';
const ask = {
  requestId, askedAt: drafted, questions: [{ header: 'Publish', question: 'What should go out?', options: [{ label: 'Post', description: '' }] }],
  preview,
};
const jobMessage = {
  id: 'job-message', kind: 'assistant', seq: 1, at: opened, turn: 'job', jobId: 'job-1',
  text: 'Started review.', streaming: false, commands: [],
  jobStartedTasks: [task('old-review'), task('other-review'), { projectId: 'other', runId: 'not-in-scope' }],
} satisfies ManagerMessage;
const publication = {
  action: 'approve', prNumber: 42, prUrl, reviewUrl, report: preview.report, headSha,
  taskQuestionKey: questionKey({ kind: 'task', projectId, runId: 'review', requestId }),
  attemptId: 'fd99cce1-ec36-4349-80e9-8926c647fe77', startedAt: approved, commentCount: 0,
} as const;
const receiptMessage = (receipt: NonNullable<Extract<ManagerMessage, { kind: 'assistant' }>['reviewPublishReceipt']>): ManagerMessage => ({
  id: 'question', seq: 2, at: drafted, kind: 'assistant', streaming: false, turn: 'chat',
  text: '', commands: [], ask: { about: [{ task: preview.report, ask: requestId }], preview, questions: ask.questions },
  reviewPublishReceipt: receipt, askAnswer: 'Post selected',
});

function project(entries: RunRecord[], current: Goal = goal, messages: ManagerMessage[] = [], logs?: AutomationLogRecord[], options?: RoutinePrOptions) {
  const runs = new Map([[projectId, new Map(entries.map((item) => [item.id, item]))]]);
  const input = goalRoutineInput(manager, current, messages);
  const routine = projectGoalRoutineWork(goalRoutineTasks(manager, input, runs, logs && new Map([[projectId, logs]])), input, runs, undefined, options);
  return { routine, runs, input };
}

describe('goal routine checklist', () => {
  it('creates one queued PR item, then updates its task in place on re-review', () => {
    const first = run('review', { status: 'queued' });
    const firstGoal = { ...goal, taskRefs: [linked(first.id)] };
    const initial = project([first], firstGoal).routine.items;
    expect(initial).toEqual([{
      id: expect.stringMatching(/^routine:pr:/), title: 'Review PR 42: Agent sign-in', state: 'queued', task: task(first.id),
      subject: { kind: 'pr', number: 42, url: prUrl },
    }]);
    expect(goalRoutineItemSchema.parse(initial[0])).toEqual(initial[0]);

    const second = run('review-again', { createdAt: rerun, status: 'running' });
    const current = { ...goal, taskRefs: [linked(first.id), linked(second.id, rerun)] };
    const { routine, runs } = project([first, second], current);
    expect(routine.items).toMatchObject([{ id: initial[0]?.id, task: task(second.id), state: 'working' }]);
    expect(resolveGoalTasks(current, runs, undefined, routine.tasks)).toHaveLength(2);
  });

  it('awaits the exact draft or approval, fails explicitly, and keeps an unconfirmed verdict open', () => {
    const current = { ...goal, taskRefs: [linked('review')] };
    const review = run('review', { status: 'review', asks: [ask] });
    expect(project([review], current).routine.items[0]).toMatchObject({
      state: 'awaiting-you', decision: { kind: 'task-question', requestId },
    });
    const approval = {
      id: 'merge-choice', kind: 'action', seq: 3, at: drafted, status: 'pending',
      action: { type: 'merge-pr', projectId, number: 42 },
    } satisfies ManagerMessage;
    expect(project([review], current, [approval]).routine.items[0]).toMatchObject({
      state: 'awaiting-you', decision: { kind: 'goal-message', messageId: approval.id },
    });
    expect(project([run('review', { status: 'failed' })], current).routine.items[0]?.state).toBe('failed');
    expect(project([run('review', { status: 'review' })], current).routine.items[0]?.state).toBe('unconfirmed');
  });

  it('ticks a semi-auto draft only after the current task, PR and head join a verified posted attempt', () => {
    const item = run('review', { status: 'review', asks: [ask] });
    const current = { ...goal, taskRefs: [linked('review')] };
    const badHead = { ...publication, status: 'posted', headSha: 'b'.repeat(40) } as const;
    const badRepo = { ...publication, status: 'posted', prUrl: 'https://github.com/example/other/pull/42' } as const;
    const badTask = { ...publication, status: 'posted', report: 'sample/older-review' } as const;
    const badResult = { ...publication, status: 'posted', reviewUrl: `${prUrl}/files` } as const;
    for (const receipt of [
      { ...publication, status: 'posting' },
      { ...publication, status: 'failed', error: 'Refused', retryable: true },
      { status: 'discarded', prNumber: 42 },
      badHead, badRepo, badTask, badResult,
    ] as const) {
      expect(project([item], current, [receiptMessage(receipt)]).routine.items[0]?.state).not.toBe('done');
    }
    const posted = { ...publication, status: 'posted' } as const;
    const legacy = project([item], current, [receiptMessage(posted)]).routine.items[0];
    expect(legacy).toMatchObject({ state: 'done', resultUrl: reviewUrl });
    expect(legacy?.doneAt).toBeUndefined();
    const submittedAt = '2026-12-01T10:04:00.000Z';
    expect(project([item], current, [receiptMessage({ ...posted, submittedAt })]).routine.items[0]).toMatchObject({
      state: 'done', resultUrl: reviewUrl, doneAt: submittedAt,
    });
    const stillOpen = project([item], current, [receiptMessage({ ...posted, submittedAt })], undefined, {
      observe: () => ({ status: 'ready', approved: true, kind: 'pr', url: prUrl, checkedAt: Date.parse(submittedAt) }),
    }).routine.items[0];
    expect(stillOpen).toMatchObject({ state: 'open', prOutcome: 'approved' });
    const commentUrl = `${prUrl}#issuecomment-18`;
    const comment = { ...posted, publication: 'pr-comment' as const, reviewUrl: commentUrl };
    expect(project([item], current, [receiptMessage(comment)]).routine.items[0]?.state).toBe('unconfirmed');
    expect(project([item], current, [receiptMessage({ ...comment, submittedAt })]).routine.items[0]).toMatchObject({
      state: 'done', resultUrl: commentUrl, doneAt: submittedAt,
    });
    const again = { ...goal, taskRefs: [linked('review', rerun)] };
    expect(project([item], again, [receiptMessage(posted)]).routine.items[0]?.state).toBe('unconfirmed');
    const receiptSeenAfterDiscard = run('review', { prEnded: { number: 42, state: 'merged', at: rerun } });
    expect(project([receiptSeenAfterDiscard], current, [receiptMessage({ status: 'discarded', prNumber: 42 })]).routine.items[0]?.state).toBe('unconfirmed');
  });

  it('ticks exact forge endings even after a re-review and leaves number-only task stamps unconfirmed', () => {
    const current = { ...goal, taskRefs: [linked('review')] };
    for (const state of ['merged', 'closed'] as const) {
      const match = run('review', { autonomous: true, prEnded: { number: 42, state, at: rerun }, asks: [ask] });
      const observed = { kind: 'pr', status: state, url: prUrl, checkedAt: Date.parse(rerun), endedAt: drafted, title: 'fix: agent sign-in' } as const;
      const afterEnd = { ...goal, taskRefs: [linked('review', rerun)] };
      const projection = project([match], afterEnd, [], undefined, { observe: () => observed });
      expect(projection.routine.items[0]).toMatchObject({
        state: 'done', resultUrl: prUrl, doneAt: drafted, prOutcome: state, title: 'agent sign-in',
      });
      expect(projection.routine.checks).toMatchObject([{ end: { status: state, url: prUrl, endedAt: drafted } }]);
      expect(project([{ ...match, asks: [] }], current).routine.items[0]?.state).toBe('unconfirmed');
    }
    const posted = run('review', { autonomous: true, routineResults: [{ kind: 'review-posted', url: reviewUrl, at: rerun, headSha }] });
    expect(project([posted], current).routine.items[0]).toMatchObject({ state: 'done', resultUrl: reviewUrl, doneAt: rerun });
    const guarded = { ...posted, asks: [ask] };
    expect(project([guarded], current).routine.items[0]?.state).toBe('awaiting-you');
    expect(project([run('review')], current).routine.items[0]?.state).toBe('unconfirmed');
  });

  it('keeps verified open review and check states open and preserves a live decision', () => {
    const current = { ...goal, taskRefs: [linked('review')] };
    const match = run('review', { status: 'review', asks: [ask] });
    for (const [status, prOutcome] of [
      ['review-required', 'review-pending'], ['changes-requested', 'changes-requested'],
      ['ready', 'approved'], ['checks-failing', 'ci-failing'], ['draft', 'draft'], ['checks-pending', 'ci-pending'],
    ] as const) {
      expect(project([match], current, [], undefined, {
        observe: () => ({ status, ...(status === 'ready' ? { approved: true } : {}), kind: 'pr', url: prUrl, checkedAt: Date.parse(rerun) }),
      }).routine.items[0]).toMatchObject({ state: 'awaiting-you', prOutcome, decision: { kind: 'task-question', requestId } });
    }
  });

  it('deduplicates case and trailing-slash aliases but preserves another repository with the same number', () => {
    const current = { ...goal, taskRefs: [linked('old'), linked('new', rerun), linked('other')] };
    const old = run('old');
    const latest = run('new', { title: 'Work on PR 42', referencedPullRequestUrl: 'https://github.com/Example/Sample/pull/42/', createdAt: rerun });
    const other = run('other', { referencedPullRequestUrl: 'https://github.com/example/other/pull/42' });
    const { routine } = project([old, latest, other], current);
    expect(routine.items).toMatchObject([
      { task: task(latest.id), title: 'Review PR 42: Agent sign-in' },
      { task: task(other.id), subject: { url: other.referencedPullRequestUrl } },
    ]);
    expect(routine.items[0]?.id).not.toBe(routine.items[1]?.id);
    expect(routine.aliases.size).toBe(0);
  });

  it('includes scoped historic job runs and automation logs, preserving explicit items', () => {
    const old = run('old-review');
    const foreign = run('other-review', { startedByManager: { id: 'different', name: 'Other' } });
    const issueUrl = 'https://github.com/example/sample/issues/7';
    const issue = run('issue-work', {
      workflow: 'quick-task', subject: undefined, referencedPullRequestUrl: undefined,
      routineResults: [{ kind: 'issue-fixed', url: issueUrl, at: drafted }],
    });
    const logged = {
      seq: 1, ts: opened, automationId: 'auto-1', revision: 1, result: 'launched', runId: issue.id,
      githubUrl: issueUrl, githubTitle: 'Repair the export', githubNumber: 7,
    } satisfies AutomationLogRecord;
    const { routine, runs, input } = project([old, foreign, issue], goal, [jobMessage], [logged]);
    expect([...input.projectIds]).toEqual([projectId]);
    expect(routine.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ task: task(old.id) }),
      expect.objectContaining({ task: task(issue.id), title: 'Repair the export', state: 'done', subject: { kind: 'issue', label: '#7', url: issueUrl } }),
    ]));
    expect(resolveGoalTasks(goal, runs, undefined, routine.tasks)).toMatchObject([
      { runId: old.id, viaRoutine: true }, { runId: issue.id, viaRoutine: true },
    ]);
    const goalStore = { memoryCount: () => 0, allMessages: () => input.goalMessages.slice() };
    const summary = summarizeGoal(manager, goal, goalStore, runs, undefined, routine);
    expect(summary.taskCount).toBe(2);
    expect(summary.checklist?.mine).toEqual(goal.checklist.mine);
  });
});
