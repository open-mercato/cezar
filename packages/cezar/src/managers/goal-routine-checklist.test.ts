import { describe, expect, it } from 'vitest';
import { goalChecklistDueState, goalRoutineItemSchema, questionKey, type AutomationLogRecord, type Goal, type GoalTaskRef, type Manager, type ManagerMessage } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { goalRoutineInput, goalRoutineTasks, projectGoalRoutineWork, type RoutinePrOptions } from './goal-routine-checklist.ts';
import { resolveGoalTasks, summarizeGoal } from './routines.ts';
import { mergeRoutineFollowUps, readRoutineFollowUps } from './routine-follow-up.ts';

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
type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>;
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
  it('ignores a referenced PR and deduplicates a created PR under its own coordinates', () => {
    const first = run('first', { pullRequestUrl: prUrl, title: 'comparing dependency versions', status: 'done' });
    const referenced = run('referenced', { automation: undefined, createdAt: rerun });
    const createdAgain = run('created-again', {
      pullRequestUrl: prUrl, referencedPullRequestUrl: 'https://github.com/example/sample/pull/90',
      createdAt: rerun, status: 'done',
    });
    const current = { ...goal, taskRefs: [linked(first.id), linked(referenced.id, rerun), linked(createdAgain.id, rerun)] };
    const initial = project([first], current).routine.items;
    expect(initial).toEqual([{
      id: expect.stringMatching(/^routine:pr:/), title: 'Review changes in PR 42', state: 'open', task: task(first.id),
      routineId: 'job:job-1', subject: { kind: 'pr', number: 42, url: prUrl },
    }]);
    expect(goalRoutineItemSchema.parse(initial[0])).toEqual(initial[0]);
    const { routine, runs } = project([first, referenced, createdAgain], current);
    expect(routine.items).toMatchObject([{ id: initial[0]?.id, task: task(createdAgain.id), state: 'open' }]);
    expect(resolveGoalTasks(current, runs, undefined, routine.tasks)).toHaveLength(3);
  });

  it('awaits the exact draft or approval and leaves a bare worktree review out of the checklist', () => {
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
    expect(project([run('review', { status: 'review' })], current).routine.items).toEqual([]);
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
    // A posted review closes a review item while its PR stays open (item-57061c).
    expect(stillOpen).toMatchObject({ state: 'done', prOutcome: 'approved', resultUrl: reviewUrl });
    const commentUrl = `${prUrl}#issuecomment-18`;
    const comment = { ...posted, publication: 'pr-comment' as const, reviewUrl: commentUrl };
    expect(project([item], current, [receiptMessage(comment)]).routine.items[0]?.state).toBe('unconfirmed');
    expect(project([item], current, [receiptMessage({ ...comment, submittedAt })]).routine.items[0]).toMatchObject({
      state: 'done', resultUrl: commentUrl, doneAt: submittedAt,
    });
    const again = { ...goal, taskRefs: [linked('review', rerun)] };
    expect(project([item], again, [receiptMessage(posted)]).routine.items).toEqual([]);
    const receiptSeenAfterDiscard = run('review', { prEnded: { number: 42, state: 'merged', at: rerun } });
    expect(project([receiptSeenAfterDiscard], current, [receiptMessage({ status: 'discarded', prNumber: 42 })]).routine.items).toEqual([]);
  });

  it('makes a review linked to a routine goal by hand that routine’s PR item, closed by its posted chat card', () => {
    const hand = { ...task('hand-review'), linkedAt: rerun };
    const current = { ...goal, taskRefs: [hand] };
    const review = run('hand-review', { createdAt: rerun, subject: undefined, graphState: { loops: {}, taken: [], outputs: { checkout: { number: 42, head: headSha } } } } as Partial<RunRecord>);
    const open = project([review], current);
    expect(open.routine.items).toMatchObject([{ id: expect.stringMatching(/^routine:pr:/), title: 'Review PR 42', state: 'open', task: task('hand-review') }]);
    expect(resolveGoalTasks(current, open.runs, undefined, open.routine.tasks)[0]).toMatchObject({ viaRoutine: true });
    // The goal chat's card names only the PR: no task report, no task question.
    const card = {
      id: 'chat-card', seq: 4, at: '2026-12-01T10:06:00.000Z', kind: 'assistant', streaming: false, turn: 'chat', text: '', commands: [],
      ask: { about: [{ pr: 42 }], preview: { kind: 'review', prUrl }, questions: ask.questions }, askAnswer: 'Post selected',
      reviewPublishReceipt: {
        status: 'posted', action: 'approve', prNumber: 42, prUrl, reviewUrl, headSha, projectId, commentCount: 1, includesBody: false,
        attemptId: '2b0d7c2e-9f8a-4c5e-8d1b-3a4f5e6d7c8b', startedAt: '2026-12-01T10:07:00.000Z', submittedAt: '2026-12-01T10:07:05Z',
      },
    } satisfies ManagerMessage;
    expect(project([review], current, [card]).routine.items).toMatchObject([{ state: 'done', resultUrl: reviewUrl, doneAt: '2026-12-01T10:07:05Z' }]);
    const otherHead = { ...card, reviewPublishReceipt: { ...card.reviewPublishReceipt, headSha: 'c'.repeat(40) } };
    expect(project([review], current, [otherHead]).routine.items[0]?.state).not.toBe('done');
    // A task that opened its own PR stays a merge item, outside the routine.
    const work = run('hand-review', { createdAt: rerun, workflow: 'quick-task', subject: undefined, referencedPullRequestUrl: undefined, pullRequestUrl: prUrl, title: 'Fix sign-in' });
    expect(project([work], current).routine.tasks).toEqual([]);
  });

  it('closes a review settled with Don’t post only when its verdict was approve or no changes', () => {
    const hand = { ...task('hand-review'), linkedAt: rerun };
    const current = { ...goal, taskRefs: [hand] };
    const review = run('hand-review', { createdAt: rerun, subject: undefined, graphState: { loops: {}, taken: [], outputs: { checkout: { number: 42, head: headSha } } } } as Partial<RunRecord>);
    const at = '2026-12-01T10:06:00.000Z';
    const options = (recommended: string) => [{ header: 'Post', question: 'How should it go out?', options: [
      { label: recommended, description: '' }, { label: 'Don’t post', description: '' }] }];
    const card = (state: 'approve' | 'comment' | 'request-changes' | undefined, questions = ask.questions, extra: Partial<Assistant> = {}) => ({
      id: 'chat-card', seq: 4, at, kind: 'assistant', streaming: false, turn: 'chat', text: '', commands: [],
      ask: { about: [{ pr: 42 }], preview: { kind: 'review', prUrl, items: [{ body: 'Nit' }], ...(state ? { recommendation: { state, reason: 'Read it' } } : {}) }, questions },
      askAnswer: 'Publish: Don’t post. Publish nothing; keep the drafts local.',
      reviewPublishReceipt: { status: 'discarded', prNumber: 42, prUrl },
      ...extra,
    }) satisfies ManagerMessage;
    const item = (message: ManagerMessage, runs = [review]) => project(runs, current, [message]).routine.items[0];
    const nothing = { state: 'done', reviewNotPosted: 'nothing-to-post', doneAt: at };
    const open = { state: 'open', reviewNotPosted: 'needs-decision' };

    expect(item(card('approve'))).toMatchObject(nothing);
    expect(item(card('approve'))?.resultUrl).toBeUndefined();
    expect(goalRoutineItemSchema.parse(item(card('approve')))).toMatchObject(nothing);
    expect(item(card(undefined, options('No changes needed (recommended)')))).toMatchObject(nothing);
    expect(item(card('comment'))).toMatchObject(open);
    expect(item(card('request-changes'))).toMatchObject(open);
    // The user's real card had no state, only its recommended option.
    expect(item(card(undefined, options('Request changes (recommended)')))).toMatchObject(open);
    expect(item(card(undefined))).toMatchObject(open);
    // A job's review stays on the list until its PR ends.
    const byJob = { ...goal, taskRefs: [linked('review')] };
    expect(project([run('review')], byJob, [card('request-changes')]).routine.items[0]).toMatchObject(open);
    expect(project([run('review')], byJob, [card('approve')]).routine.items[0]).toMatchObject(nothing);
    expect(project([run('review', { prEnded: { number: 42, state: 'merged', at: rerun } })], byJob, [card('request-changes')]).routine.items).toEqual([]);
    // An older card answered with no items, no state and no body wrote no receipt.
    const older = card('approve', ask.questions, { reviewPublishReceipt: undefined, askAnswer: 'Publish: Post selected\nPost items: none · body: skip' });
    expect(item(older)).toMatchObject(nothing);
    // The task's own card keeps its publication after it closes.
    const answer = 'Publish: Don’t post. Publish nothing; keep the drafts local.';
    const closedAsk = (state: 'approve' | 'request-changes') => ({
      requestId, askedAt: at, questions: ask.questions, closed: { reason: 'answered' as const, at, answer },
      reviewPublication: { answer, preview: { kind: 'review' as const, prUrl, recommendation: { state, reason: 'Read it' } }, receipt: { status: 'discarded' as const, prNumber: 42 } },
    });
    const viaTask = (state: 'approve' | 'request-changes') =>
      project([{ ...review, asks: [closedAsk(state)] }], current).routine.items[0];
    expect(viaTask('approve')).toMatchObject(nothing);
    expect(viaTask('request-changes')).toMatchObject(open);
  });

  it('ticks exact forge endings even after a re-review and leaves number-only task stamps unconfirmed', () => {
    const current = { ...goal, taskRefs: [linked('review')] };
    for (const state of ['merged', 'closed'] as const) {
      const match = run('review', { pullRequestUrl: prUrl, autonomous: true, prEnded: { number: 42, state, at: rerun }, asks: [ask] });
      const observed = { kind: 'pr', status: state, url: prUrl, checkedAt: Date.parse(rerun), endedAt: drafted, title: 'fix: agent sign-in' } as const;
      const afterEnd = { ...goal, taskRefs: [linked('review', rerun)] };
      const projection = project([match], afterEnd, [], undefined, { observe: () => observed });
      expect(projection.routine.items[0]).toMatchObject({
        state: 'done', resultUrl: prUrl, doneAt: drafted, prOutcome: state, title: 'agent sign-in',
      });
      expect(projection.routine.checks).toMatchObject([{ end: { status: state, url: prUrl, endedAt: drafted } }]);
      expect(project([{ ...match, asks: [] }], current).routine.items[0]?.state).toBe('open');
    }
    const posted = run('review', { autonomous: true, routineResults: [{ kind: 'review-posted', url: reviewUrl, at: rerun, headSha }] });
    expect(project([posted], current).routine.items[0]).toMatchObject({ state: 'done', resultUrl: reviewUrl, doneAt: rerun });
    const guarded = { ...posted, asks: [ask] };
    expect(project([guarded], current).routine.items[0]?.state).toBe('awaiting-you');
    expect(project([run('review')], current).routine.items).toEqual([]);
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
    const old = run('old', { pullRequestUrl: prUrl });
    const latest = run('new', { title: 'Work on PR 42', pullRequestUrl: 'https://github.com/Example/Sample/pull/42/', createdAt: rerun });
    const other = run('other', { pullRequestUrl: 'https://github.com/example/other/pull/42' });
    const { routine } = project([old, latest, other], current);
    expect(routine.items).toMatchObject([
      { task: task(latest.id), title: 'Review changes in PR 42' },
      { task: task(other.id), subject: { url: other.pullRequestUrl } },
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
    expect(routine.items).toEqual([]);
    expect(routine.legacy).toEqual(expect.arrayContaining([
      expect.objectContaining({ task: task(old.id) }),
      expect.objectContaining({ task: task(issue.id), state: 'done', subject: { kind: 'issue', label: '#7', url: issueUrl } }),
    ]));
    expect(resolveGoalTasks(goal, runs, undefined, routine.tasks)).toMatchObject([
      { runId: old.id, viaRoutine: true }, { runId: issue.id, viaRoutine: true },
    ]);
    const goalStore = { memoryCount: () => 0, allMessages: () => input.goalMessages.slice() };
    const summary = summarizeGoal(manager, goal, goalStore, runs, undefined, routine);
    expect(summary.taskCount).toBe(2);
    expect(summary.checklist?.mine).toEqual(goal.checklist.mine);
  });

  it('shows a combined routine’s task that started in another covered project (spec 2026-12-16 § 5)', () => {
    const other = 'second';
    const wide = { ...manager, projects: [projectId, other] } satisfies Manager;
    const current = { ...goal, routineRefs: [{ kind: 'automation', projectId, automationId: 'auto-1', projectIds: [projectId, other], linkedAt: opened }] } satisfies Goal;
    const item = run('item-task', { automationTrigger: { automationId: 'auto-1', automationRevision: 1, receiptId: 'rc-1', trigger: 'schedule', occurrenceAt: opened } } as Partial<RunRecord>);
    const stray = run('stray-task');
    const logs = [
      { seq: 1, ts: opened, automationId: 'auto-1', revision: 1, result: 'launched', runId: item.id, receiptId: 'rc-1', projectId: other, itemKey: prUrl },
      { seq: 2, ts: opened, automationId: 'auto-1', revision: 1, result: 'launched', runId: stray.id, projectId: other, itemKey: 'k' },
    ] satisfies AutomationLogRecord[];
    const input = goalRoutineInput(wide, current, []);
    expect([...input.projectIds]).toEqual(expect.arrayContaining([projectId, other]));
    const runs = new Map([[projectId, new Map<string, RunRecord>()], [other, new Map([[item.id, item], [stray.id, stray]])]]);
    const matches = goalRoutineTasks(wide, input, runs, new Map([[projectId, logs]]));
    expect(matches.map((match) => match.ref)).toEqual([{ projectId: other, runId: item.id }]);
  });

  it('updates repeated concrete evidence and resolves only an explicitly verified action from the same routine', () => {
    const action = { state: 'action', key: 'library-renewal', title: 'Renew the community library card', evidence: 'The card expires Friday.' } as const;
    const occurred = (minutes: number) => new Date(Date.parse(opened) + minutes * 60_000).toISOString();
    const recorded = (id: string, minutes: number, patch: Partial<RunRecord> = {}) => run(id, {
      workflow: 'quick-task', title: 'compiling daily tasks brief', subject: undefined, referencedPullRequestUrl: undefined,
      createdAt: occurred(minutes), finishedAt: occurred(minutes + 1), readOnly: true, ...patch,
    });
    const origin = { automationId: 'auto-1', automationRevision: 1, receiptId: 'receipt', trigger: 'schedule', occurrenceAt: opened } as const;
    const entries = [
      recorded('first', 0, { routineFollowUps: [action], finishedAt: occurred(40) }),
      recorded('repeat', 5, { routineFollowUps: [{ ...action, evidence: 'The library portal shows an active renewal form.' }] }),
      recorded('report-only', 10),
      recorded('skipped', 15, { status: 'cancelled' }),
      recorded('failed', 20, { status: 'failed', routineFollowUps: [{ key: action.key, state: 'resolved', evidence: 'Unconfirmed' }] }),
      recorded('other-routine', 25, { automationTrigger: origin, routineFollowUps: [action] }),
    ];
    const goalFor = (runs: RunRecord[]) => ({
      ...goal,
      taskRefs: runs.filter((entry) => !entry.automationTrigger).map((entry) => linked(entry.id, entry.createdAt)),
    });
    const first = project(entries.slice(0, 1), goalFor(entries.slice(0, 1))).routine.items[0]!;
    const seen = project(entries, goalFor(entries)).routine.items;
    expect(seen.find((item) => item.id === first.id)).toMatchObject({
      routineId: 'job:job-1', task: task('repeat'), title: action.title, state: 'open',
      evidence: 'The library portal shows an active renewal form.',
    });
    const other = seen.find((item) => item.routineId === 'automation:sample:auto-1')!;
    expect(other.id).not.toBe(first.id);
    expect(other.state).toBe('open');

    const checked = recorded('checked', 30, { routineFollowUps: [
      { key: action.key, state: 'resolved', evidence: 'The library portal shows a new expiry date.' },
      { key: 'nothing-open', state: 'resolved', evidence: 'No previous action exists.' },
    ] });
    const result = project([checked, ...entries], goalFor([checked, ...entries])).routine.items;
    expect(result.find((item) => item.id === first.id)).toMatchObject({
      title: action.title, state: 'done', doneAt: checked.finishedAt, task: task(checked.id),
      evidence: 'The library portal shows a new expiry date.',
    });
    expect(result.find((item) => item.id === other.id)?.state).toBe('open');
    expect(result).toHaveLength(3);
  });

  it('keeps direct job reports out and uses an actual goal-chat answer to settle a recurring question', () => {
    const base = { ...jobMessage, jobStartedTasks: [], text: 'Today’s read-only notes brief.' };
    const asking = { ...base, id: 'ask-date', seq: 2, at: drafted, ask: { id: 'date', questions: [
      { header: 'Date', question: 'Choose a date for the library pickup?', options: [{ label: 'Friday', description: '' }] },
    ] } };
    expect(project([], goal, [base]).routine.items).toEqual([]);
    const [item] = project([], goal, [base, asking]).routine.items;
    expect(item).toMatchObject({ title: 'Choose a date for the library pickup?', state: 'awaiting-you', decision: {
      kind: 'goal-message', messageId: asking.id,
    } });
    expect(project([], goal, [base, { ...asking, askAnswer: 'Friday' }]).routine.items).toMatchObject([
      { id: item?.id, state: 'done' },
    ]);
  });

  describe('a question the chat shows as replaced (#2616 item-3f0607)', () => {
    const base = { ...jobMessage, jobStartedTasks: [], text: 'Today’s review digest.' };
    const card = (id: string, seq: number, question: string, patch: Partial<Extract<ManagerMessage, { kind: 'assistant' }>> = {}) => ({
      ...base, id, seq, at: new Date(Date.parse(drafted) + seq * 60_000).toISOString(),
      ask: { questions: [{ header: '23632 post', question, options: [{ label: 'Post', description: '' }] }] }, ...patch,
    }) satisfies ManagerMessage;
    const older = card('re-review', 2, 'How should I handle the re-review of #23632?');
    const awaiting = (items: readonly { state: string; decision?: unknown }[]) => items.filter((item) => item.state === 'awaiting-you');

    it('drops the older row when the newer card has its own row, without a stored closure', () => {
      const newer = card('post', 3, 'How should I post your review on #23632?');
      const items = project([], goal, [base, older, newer]).routine.items;
      expect(items.map((item) => item.title)).not.toContain('How should I handle the re-review of #23632?');
      expect(awaiting(items)).toMatchObject([{ decision: { kind: 'goal-message', messageId: newer.id } }]);
    });

    it('follows the chain to the live card when nothing else waits on it, and reloads the same way', () => {
      const chatCard = { ...card('post', 3, 'Post the review on #23632?'), turn: 'chat' as const, jobId: undefined };
      const live = awaiting(project([], goal, [base, older, chatCard]).routine.items);
      expect(live).toMatchObject([{ title: chatCard.ask.questions[0]!.question, decision: { kind: 'goal-message', messageId: chatCard.id } }]);
      const persisted = { ...older, askClosed: { reason: 'replaced' as const, at: chatCard.at, replacedBy: chatCard.id } };
      expect(awaiting(project([], goal, [base, persisted, chatCard]).routine.items)).toEqual(live);
    });

    it('leaves nothing awaiting once the replacing card is answered or withdrawn', () => {
      for (const settle of [{ askAnswer: 'Post' }, { askClosed: { reason: 'withdrawn' as const, at: rerun } }]) {
        const chatCard = { ...card('post', 3, 'Post the review on #23632?', settle as Partial<Extract<ManagerMessage, { kind: 'assistant' }>>), turn: 'chat' as const, jobId: undefined };
        expect(awaiting(project([], goal, [base, older, chatCard]).routine.items)).toEqual([]);
      }
    });

    it('settles a task question once the run’s PR merged', () => {
      const current = { ...goal, taskRefs: [linked('review')] };
      const plain = { requestId: 'scope', askedAt: drafted, questions: [{ header: 'Scope', question: 'Review the tests too?', options: [{ label: 'Yes', description: '' }] }] };
      const match = run('review', { status: 'review', pullRequestUrl: prUrl, asks: [plain] });
      const question = (options?: RoutinePrOptions) => project([match], current, [], undefined, options).routine.items
        .find((item) => item.title === 'Review the tests too?');
      expect(question()).toMatchObject({ state: 'awaiting-you' });
      const merged = { kind: 'pr', status: 'merged', url: prUrl, checkedAt: Date.parse(rerun), endedAt: rerun } as const;
      expect(question({ observe: () => merged })).toMatchObject({ state: 'done' });
    });
  });

  it('leaves 24 finished read-only briefs out of the live checklist and archives them once', () => {
    const briefs = Array.from({ length: 24 }, (_, i) => run(`brief-${i}`, {
      title: 'compiling daily tasks brief', task: 'Read the notes and report due dates.',
      workflow: 'quick-task', subject: undefined, referencedPullRequestUrl: undefined, readOnly: true,
      createdAt: new Date(Date.parse(opened) + i * 86_400_000).toISOString(),
      finishedAt: new Date(Date.parse(opened) + i * 86_400_000 + 60_000).toISOString(),
      automationTrigger: { automationId: 'auto-1', automationRevision: 1, receiptId: `receipt-${i}`, trigger: 'schedule', occurrenceAt: opened },
    }));
    const current = { ...goal, checklist: undefined, taskRefs: briefs.map((entry) => ({ ...task(entry.id), linkedAt: entry.createdAt })) };
    const first = project(briefs, current);
    expect(first.routine.items).toEqual([]);
    expect(first.routine.legacy).toHaveLength(24);
    expect(first.routine.legacy.every((item) => item.state === 'done' && item.title === 'Routine run completed')).toBe(true);
    expect(first.routine.legacy.map((item) => item.task?.runId).sort()).toEqual(briefs.map((entry) => entry.id).sort());
    const migrated = { ...current, routineChecklistHistory: { version: 1 as const, items: first.routine.legacy } };
    const again = project(briefs, migrated);
    expect(again.routine.items).toEqual([]);
    expect(again.routine.legacy).toEqual([]);
  });

  describe('brief and ingestion action items (#2616 item-ebb93d)', () => {
    const day = (n: number) => new Date(Date.parse('2026-12-01T07:45:00.000Z') + n * 86_400_000).toISOString();
    const brief = (n: number, lines: string[]) => {
      const { text, followUps } = readRoutineFollowUps(['Due today: Finish the API contract tests (12-03)', ...lines].join('\n'));
      return {
        ...jobMessage, id: `brief-${n}`, seq: n + 1, at: day(n), jobStartedTasks: [], text,
        ...(followUps.length ? { routineFollowUps: followUps } : {}),
      } satisfies ManagerMessage;
    };
    const marker = (entry: Record<string, unknown>) => `CEZ:ROUTINE-FOLLOW-UP ${JSON.stringify(entry)}`;
    const contract = marker({
      state: 'action', key: 'notes/2026-11-28.md:api-tests', title: 'Finish the API contract tests',
      evidence: 'notes/2026-11-28.md lists it unchecked', due: '2026-12-03', owner: 'me', source: 'notes/2026-11-28.md', snapshot: true,
    });
    const followUp = marker({
      state: 'action', key: 'meeting/2026-11-11:follow-up-ana', title: 'Follow up with Ana on the invoice',
      evidence: 'Action item from the 11 Nov sync', due: '2026-11-11', source: 'Weekly sync 2026-11-11', snapshot: true,
    });
    const open = <T extends { state: string }>(items: readonly T[]) => items.filter((item) => item.state !== 'done');

    it('reads due, owner, source and snapshot and keeps the brief text as it is', () => {
      const message = brief(0, [contract]);
      expect(message.text).toBe('Due today: Finish the API contract tests (12-03)');
      expect(message.routineFollowUps).toEqual([expect.objectContaining({
        key: 'notes/2026-11-28.md:api-tests', due: '2026-12-03', owner: 'me', source: 'notes/2026-11-28.md', snapshot: true,
      })]);
      const [item] = project([], goal, [message]).routine.items;
      expect(item).toMatchObject({
        title: 'Finish the API contract tests', state: 'open', due: '2026-12-03', owner: 'me',
        source: 'notes/2026-11-28.md', routineId: 'job:job-1', messageId: message.id,
      });
      expect(goalRoutineItemSchema.parse(item)).toEqual(item);
    });

    it('updates one row per item across two runs, and due turns overdue on the same row', () => {
      const first = project([], goal, [brief(0, [contract, followUp])]).routine.items;
      const again = project([], goal, [brief(0, [contract, followUp]), brief(1, [contract, followUp])]).routine.items;
      expect(open(again)).toHaveLength(2);
      expect(again.map((item) => item.id).sort()).toEqual(first.map((item) => item.id).sort());
      const row = again.find((item) => item.title === 'Finish the API contract tests')!;
      expect(row.messageId).toBe('brief-1');
      expect(goalChecklistDueState(row.due, '2026-12-03')).toBe('today');
      expect(goalChecklistDueState(row.due, '2026-12-04')).toBe('overdue');
      expect(goalChecklistDueState(row.due, '2026-12-01')).toBe('upcoming');
    });

    it('ticks an item the source marks done and drops one a later snapshot leaves out', () => {
      const done = marker({ state: 'resolved', key: 'notes/2026-11-28.md:api-tests', evidence: 'Checked off in notes/2026-11-28.md' });
      const items = project([], goal, [brief(0, [contract, followUp]), brief(1, [followUp, done])]).routine.items;
      expect(items.find((item) => item.title === 'Finish the API contract tests')).toMatchObject({
        state: 'done', doneAt: day(1), due: '2026-12-03',
      });
      const dropped = project([], goal, [brief(0, [contract, followUp]), brief(1, [contract])]).routine.items;
      expect(dropped.map((item) => item.title)).toEqual(['Finish the API contract tests']);
    });

    it('adds no row per run: 24 brief runs give one row per item, a bare brief gives none', () => {
      const days = Array.from({ length: 24 }, (_, n) => brief(n, [contract, followUp]));
      expect(project([], goal, days).routine.items).toHaveLength(2);
      expect(project([], goal, [brief(0, [])]).routine.items).toEqual([]);
    });

    it('keeps the open items on a task run, replacing the previous snapshot between turns', () => {
      const turn1 = readRoutineFollowUps([contract, followUp].join('\n')).followUps;
      const turn2 = readRoutineFollowUps(contract).followUps;
      expect(mergeRoutineFollowUps(mergeRoutineFollowUps(undefined, turn1), turn2).map((entry) => entry.key))
        .toEqual(['notes/2026-11-28.md:api-tests']);
      const entry = run('brief-run', {
        workflow: 'quick-task', subject: undefined, referencedPullRequestUrl: undefined, readOnly: true,
        routineFollowUps: mergeRoutineFollowUps(undefined, turn1),
      });
      const current = { ...goal, checklist: undefined, taskRefs: [linked(entry.id)] };
      const { routine, runs, input } = project([entry], current);
      const summary = summarizeGoal(manager, current, { memoryCount: () => 0, allMessages: () => input.goalMessages.slice() }, runs, undefined, routine);
      expect(open(summary.routineItems ?? []).map((item) => item.title).sort()).toEqual([
        'Finish the API contract tests', 'Follow up with Ana on the invoice',
      ]);
    });
  });

});
