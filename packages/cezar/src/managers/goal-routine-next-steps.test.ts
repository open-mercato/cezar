import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Goal, GoalChecklistUserItem, GoalTaskRef, Manager, ManagerMessage, RoutineFollowUp } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { goalRoutineInput, goalRoutineTasks, projectGoalRoutineWork, type RoutinePrOptions } from './goal-routine-checklist.ts';
import { GoalsStore } from './goals-store.ts';
import { summarizeGoal } from './routines.ts';

// Synthetic data shaped like a real review routine goal whose checklist stayed full (item-e188be).
const day1 = '2026-12-05T09:00:00.000Z';
const job = '2026-12-05T09:00:10.000Z';
const posted = '2026-12-05T10:00:00.000Z';
const projectId = 'acme';
const repo = 'https://github.com/acme/shop/pull';
const head = 'a'.repeat(40);
const manager = {
  id: 'mgr', name: 'Shop Manager', instructions: '', avatar: 0, projects: [projectId], cronMinutes: 0,
  jobs: [{ id: 'job-1', name: 'Schema PR reviews', prompt: 'Review', everyMinutes: 1440, enabled: true, lastRunAt: day1 }],
  createdAt: day1, updatedAt: day1,
} satisfies Manager;
const link = (runId: string): GoalTaskRef => ({ projectId, runId, linkedAt: day1, job: { id: 'job-1', requestedAt: day1 } });
const goalWith = (runIds: string[], mine?: GoalChecklistUserItem[]): Goal => ({
  id: 'schema-reviews', managerId: manager.id, title: 'Schema PR reviews', kind: 'ongoing', status: 'active',
  taskRefs: runIds.map(link), routineRefs: [{ kind: 'manager-job', jobId: 'job-1', linkedAt: day1 }],
  ...(mine ? { checklist: { mine } } : {}),
  createdAt: day1, updatedAt: day1,
});
const review = (id: string, number: number, patch: Partial<RunRecord> = {}): RunRecord => ({
  id, status: 'done', title: `${number}: review`, workflow: 'review-pr', archived: false, steps: [], finishedAt: day1,
  createdAt: day1, referencedPullRequestUrl: `${repo}/${number}`, startedByManager: { id: manager.id, name: manager.name },
  ...patch,
} as RunRecord);
type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>;
const assistant = (id: string, at: string, patch: Partial<Assistant>): ManagerMessage =>
  ({ id, seq: 0, at, kind: 'assistant', turn: 'chat', text: '', streaming: false, commands: [], ...patch } as ManagerMessage);
const questions = (number: number) => [{ header: `${number} post`, question: `Post the review of #${number}?`, multiSelect: false, options: [{ label: 'Post', description: '' }, { label: 'Don’t post', description: '' }] }];
const card = (id: string, runId: string, number: number, patch: Partial<Assistant> = {}) => assistant(id, day1, {
  ask: { id: `pr-${number}-review`, about: [{ task: `${projectId}/${runId}` }], preview: { kind: 'review', prUrl: `${repo}/${number}` }, questions: questions(number) },
  ...patch,
});
const postedReceipt = (number: number, extra: Record<string, unknown> = {}) => ({
  status: 'posted', action: 'comment', prNumber: number, prUrl: `${repo}/${number}`, reviewUrl: `${repo}/${number}#pullrequestreview-${number}1`,
  projectId, commentCount: 1, includesBody: false, attemptId: '2b0d7c2e-9f8a-4c5e-8d1b-3a4f5e6d7c8b',
  startedAt: posted, submittedAt: posted, ...extra,
}) as unknown as NonNullable<Assistant['reviewPublishReceipt']>;
// The daily job re-lists what it thinks is left: "Decide on PR N review drafts".
const decide = (numbers: number[]): RoutineFollowUp[] => numbers.map((number) => ({
  key: `assess-${number}`, state: 'action', title: `Decide on PR ${number} review drafts`, evidence: `Assessment of ${number} started`, url: `${repo}/${number}`,
}) as RoutineFollowUp);
const jobTurn = (followUps: RoutineFollowUp[]) => assistant('job-turn', job, { turn: 'job', jobId: 'job-1', routineFollowUps: followUps });

function summarize(runs: RunRecord[], messages: ManagerMessage[], options: { mine?: GoalChecklistUserItem[]; skipped?: (m: ManagerMessage) => boolean; pr?: RoutinePrOptions } = {}) {
  const goal = goalWith(runs.map((run) => run.id), options.mine);
  const byProject = new Map([[projectId, new Map(runs.map((run) => [run.id, run]))]]);
  const input = goalRoutineInput(manager, goal, messages);
  const routine = projectGoalRoutineWork(goalRoutineTasks(manager, input, byProject), input, byProject, undefined, options.pr);
  const store = { memoryCount: () => 0, allMessages: () => messages };
  return summarizeGoal(manager, goal, store, byProject, undefined, routine, undefined, options.skipped);
}
const openRows = (summary: ReturnType<typeof summarize>) =>
  (summary.routineItems ?? []).filter((item) => item.state !== 'done').map((item) => item.title);

describe('routine goal next steps (item-e188be)', () => {
  it('settles a declared “decide” once that PR’s review is posted, even if the job declared it after', () => {
    const run = review('r1', 101);
    const answered = card('c1', 'r1', 101, { askAnswer: '101 post: Post selected', reviewPublishReceipt: postedReceipt(101) });
    const summary = summarize([run], [answered, jobTurn(decide([101]))]);
    expect(openRows(summary)).toEqual([]);
    expect(summary.attention?.routineSteps).toBeUndefined();
  });

  it('settles a declared “decide” once the user skipped that PR’s review card', () => {
    const run = review('r2', 102);
    const pending = card('c2', 'r2', 102);
    const summary = summarize([run], [pending, jobTurn(decide([102]))], { skipped: (message) => message.id === 'c2' });
    expect(openRows(summary)).toEqual([]);
  });

  it('ticks a review a pin-less assess run’s own card posted, at a recorded head', () => {
    const run = review('r3', 103, { workflow: 'quick-task', status: 'waiting' });
    const answered = card('c3', 'r3', 103, {
      ask: { id: 'pr-103-review', about: [{ task: `${projectId}/r3`, ask: 'q3' }, { pr: 103 }], preview: { kind: 'review', prUrl: `${repo}/103`, report: `${projectId}/r3` }, questions: questions(103) },
      askAnswer: '103 post: Post selected',
      reviewPublishReceipt: postedReceipt(103, { report: `${projectId}/r3`, headSha: head, taskQuestionKey: `r:${projectId}:r3:q3` }),
    });
    const summary = summarize([run], [answered, jobTurn(decide([103]))]);
    expect(openRows(summary)).toEqual([]);
  });

  it('keeps a real pending review decision as the one next step, in the rows and the sidebar steps', () => {
    const done = review('r4', 104);
    const answered = card('c4', 'r4', 104, { askAnswer: '104 post: Post selected', reviewPublishReceipt: postedReceipt(104) });
    const waiting = review('r5', 105);
    const pending = card('c5', 'r5', 105);
    const summary = summarize([done, waiting], [answered, pending, jobTurn(decide([104, 105]))]);
    expect(openRows(summary)).toEqual(['Post your review of PR 105', 'Decide on PR 105 review drafts']);
    expect(summary.attention?.routineSteps?.map((step) => step.title)).toEqual(['Post your review of PR 105', 'Decide on PR 105 review drafts']);
  });

  it('says what to do when posting a review failed, as a step that needs the user', () => {
    const run = review('r6', 106);
    const failed = card('c6', 'r6', 106, {
      askAnswer: '106 post: Post selected',
      reviewPublishReceipt: { ...postedReceipt(106), status: 'failed', error: 'Validation Failed', retryable: false, reviewUrl: undefined, submittedAt: undefined } as unknown as NonNullable<Assistant['reviewPublishReceipt']>,
    });
    const summary = summarize([run], [failed]);
    const row = summary.routineItems?.find((item) => item.subject?.kind === 'pr');
    expect(row).toMatchObject({ state: 'failed', needsYou: true, title: 'Posting your review of PR 106 failed: check it on GitHub, then retry or dismiss' });
    expect(summary.attention?.routineSteps).toHaveLength(1);
  });

  it('ticks a manager-added item that restates the routine review its reply started', () => {
    const run = review('r7', 107);
    const ask = assistant('ask', day1, {});
    const user = { id: 'u1', seq: 1, at: day1, kind: 'user', text: 'Review 107 now', sourceTasks: [] } as unknown as ManagerMessage;
    const reply = assistant('reply', day1, { sourceTasks: [{ projectId, runId: 'r7' }] });
    const answered = card('c7', 'r7', 107, { askAnswer: '107 post: Post selected', reviewPublishReceipt: postedReceipt(107) });
    const mine: GoalChecklistUserItem[] = [{ id: 'item-dup', title: 'review the generator PR', done: false, fromMessageId: 'u1', addedBy: 'manager', addedAt: day1 }];
    const summary = summarize([run], [ask, user, reply, answered], { mine });
    expect(summary.checklist?.mine?.[0]).toMatchObject({ id: 'item-dup', done: true });
  });

  it('tells the goal when the routine runs next', () => {
    expect(summarize([], []).nextRoutineRunAt).toBe('2026-12-06T09:00:00.000Z');
  });
});

describe('routine step notifications are deduped (item-e188be)', () => {
  let home: string;
  let prevHome: string | undefined;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-steps-'));
    prevHome = process.env.CEZ_HOME;
    process.env.CEZ_HOME = home;
  });
  afterEach(() => {
    if (prevHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
  });

  it('records the existing backlog silently, then announces each new step once', () => {
    const store = new GoalsStore(() => {});
    expect(store.claimRoutineSteps('mgr', 'g1', ['a', 'b'])).toEqual([]);
    expect(store.claimRoutineSteps('mgr', 'g1', ['a', 'b', 'c'])).toEqual(['c']);
    expect(store.claimRoutineSteps('mgr', 'g1', ['b', 'c'])).toEqual([]);
    // A fresh store (a restart) still knows what it announced.
    expect(new GoalsStore(() => {}).claimRoutineSteps('mgr', 'g1', ['a', 'c', 'd'])).toEqual(['d']);
  });
});
