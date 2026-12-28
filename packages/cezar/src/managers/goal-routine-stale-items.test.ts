import { describe, expect, it } from 'vitest';
import type { Goal, GoalRoutineItem, GoalTaskRef, Manager, ManagerMessage } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { goalRoutineInput, goalRoutineTasks, projectGoalRoutineWork, routinePrItemId, routinePrRef, type RoutinePrOptions } from './goal-routine-checklist.ts';
import { dismissedPrs } from './goal-routine-followups.ts';
import { summarizeGoal } from './routines.ts';

// A synthetic copy shaped like a real routine goal whose checklist kept stale rows (item-226b11).
const day1 = '2026-12-03T11:00:00.000Z';
const asked = '2026-12-03T11:48:00.000Z';
const parked = '2026-12-04T13:10:06.147Z';
const answered = '2026-12-04T21:15:53.118Z';
const later = '2026-12-07T13:40:42.000Z';
const projectId = 'acme';
const repo = 'https://github.com/acme/shop/pull';
const manager = {
  id: 'mgr', name: 'Shop Manager', instructions: '', avatar: 0, projects: [projectId], cronMinutes: 0,
  jobs: [{ id: 'job-1', name: 'Review PRs I am marked on', prompt: 'Review', everyMinutes: 1440, enabled: true }],
  createdAt: day1, updatedAt: day1,
} satisfies Manager;
const link = (runId: string): GoalTaskRef => ({ projectId, runId, linkedAt: day1, job: { id: 'job-1', requestedAt: day1 } });
const goalWith = (runIds: string[]): Goal => ({
  id: 'review-prs', managerId: manager.id, title: 'Review PRs I am marked on', kind: 'ongoing', status: 'active',
  taskRefs: runIds.map(link), routineRefs: [{ kind: 'manager-job', jobId: 'job-1', linkedAt: day1 }],
  createdAt: day1, updatedAt: day1,
});
const review = (id: string, number: number, patch: Partial<RunRecord> = {}): RunRecord => ({
  id, status: 'waiting', title: `${number}: review`, workflow: 'review-pr', archived: false, steps: [],
  createdAt: day1, referencedPullRequestUrl: `${repo}/${number}`, startedByManager: { id: manager.id, name: manager.name },
  ...patch,
} as RunRecord);
const taskAsk = (requestId: string, question: string, closed?: { reason: 'answered'; at: string; answer?: string }) => ({
  requestId, askedAt: parked, questions: [{ header: 'Post', question, options: [{ label: 'Post', description: '' }] }],
  ...(closed ? { closed } : {}),
});
type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>;
const assistant = (id: string, at: string, patch: Partial<Assistant>): ManagerMessage =>
  ({ id, seq: 0, at, kind: 'assistant', turn: 'chat', text: '', streaming: false, commands: [], ...patch } as ManagerMessage);

function project(runs: RunRecord[], messages: ManagerMessage[] = [], options?: RoutinePrOptions) {
  const goal = goalWith(runs.map((run) => run.id));
  const byProject = new Map([[projectId, new Map(runs.map((run) => [run.id, run]))]]);
  const input = goalRoutineInput(manager, goal, messages);
  const routine = projectGoalRoutineWork(goalRoutineTasks(manager, input, byProject), input, byProject, undefined, options);
  return { goal, routine, byProject, input };
}
const open = (items: readonly GoalRoutineItem[]) => items.filter((item) => item.state !== 'done');

describe('routine checklist: stale rows settle themselves (item-226b11)', () => {
  it('drops the reply row of a parked run whose card was answered after the park began', () => {
    const run = review('a1', 23632, { askParked: true, waitingSince: parked, asks: [taskAsk('q1', 'Post this review on PR #23632?', { reason: 'answered', at: answered })] });
    expect(open(project([run]).routine.items)).toEqual([]);
  });

  it('keeps that row gone after a restart re-stamps the park as failed and awaiting an answer', () => {
    const run = review('a3', 22945, {
      status: 'failed', waitingSince: parked, awaitingAnswerSince: '2026-12-10T12:00:00.000Z',
      asks: [taskAsk('q3', 'Post this review on PR 22945?', { reason: 'answered', at: answered })],
    });
    expect(open(project([run]).routine.items)).toEqual([]);
  });

  it('titles a reply row with the question alone, never the details under it', () => {
    const run = review('a4', 23331, { askParked: true, waitingSince: parked, asks: [], attentionRequest: {
      requestId: 'q4', questions: [{ header: 'Colour', question: 'Which widget\ncolour?\n---\nBlue matches the sample page.', options: [{ label: 'Red' }] }],
    } } as never);
    expect(open(project([run]).routine.items).map((item) => item.title)).toEqual(['Which widget colour?']);
  });

  it('names the PR on a reply row that truly waits, never "the routine task"', () => {
    const run = review('a2', 23331, { askParked: true, waitingSince: parked, asks: [] });
    const rows = open(project([run]).routine.items);
    expect(rows.map((item) => [item.title, item.state, item.decision?.kind])).toEqual([
      ['Reply to the task on PR 23331', 'awaiting-you', 'task-reply'],
    ]);
  });

  it('matches a review card whose report spells the project by another id, so Don’t post with approve ticks it', () => {
    const run = review('b1', 23579, { asks: [{ ...taskAsk('q2', 'Post this review on PR #23579?', { reason: 'answered', at: asked, answer: 'Post review: Don’t post.' }), askedAt: asked }] });
    const card = assistant('card', asked, {
      ask: {
        about: [{ task: `${projectId}/b1`, ask: 'q2' }],
        preview: { kind: 'review', prUrl: `${repo}/23579`, report: 'ab294db76c400f08/b1', recommendation: { state: 'approve', reason: 'clean' } },
        questions: [{ header: '23579 post', question: 'How should I post your review on #23579?', multiSelect: false, options: [{ label: 'Post', description: '' }, { label: 'Don’t post', description: '' }] }],
      },
      askAnswer: '23579 post: Don’t post. Publish nothing; keep the drafts local.',
    });
    const rows = project([run], [card]).routine.items.filter((item) => item.subject?.kind === 'pr');
    expect(rows.map((item) => [item.state, item.reviewNotPosted])).toEqual([['done', 'nothing-to-post']]);
  });

  it('ticks a review row once its PR is approved and no card asks', () => {
    const run = review('c1', 23580, { status: 'done', finishedAt: asked });
    const card = assistant('c-card', asked, {
      ask: { about: [{ task: `${projectId}/c1` }], preview: { kind: 'review', prUrl: `${repo}/23580` }, questions: [{ header: 'Post', question: 'Post it?', multiSelect: false, options: [{ label: 'Post', description: '' }, { label: 'Skip', description: '' }] }] },
      askClosed: { reason: 'retracted', at: answered },
    });
    const observe: RoutinePrOptions['observe'] = (_project, pr) => ({ status: 'ready', approved: true, url: pr.url, checkedAt: Date.parse(later) } as never);
    const rows = project([run], [card], { observe }).routine.items.filter((item) => item.subject?.kind === 'pr');
    expect(rows.map((item) => [item.state, item.prOutcome])).toEqual([['done', 'approved']]);
  });

  it('names a row waiting on a review card as the post it asks for', () => {
    const run = review('d1', 22945, { status: 'done', finishedAt: asked });
    const card = assistant('d-card', asked, {
      ask: { about: [{ task: `${projectId}/d1` }], preview: { kind: 'review', prUrl: `${repo}/22945` }, questions: [{ header: 'Post', question: 'Post it?', multiSelect: false, options: [{ label: 'Post', description: '' }, { label: 'Skip', description: '' }] }] },
    });
    const rows = open(project([run], [card]).routine.items);
    expect(rows.map((item) => [item.title, item.state, item.decision])).toEqual([
      ['Post your review of PR 22945', 'awaiting-you', { kind: 'goal-message', messageId: 'd-card' }],
    ]);
  });

  describe('declared follow-ups', () => {
    const job = (id: string, at: string, patch: Partial<Assistant>) => assistant(id, at, { turn: 'job', jobId: 'job-1', ...patch });
    const declare = (key: string, title: string, number: number) => ({ key, state: 'action' as const, title, evidence: 'still open', url: `${repo}/${number}` });

    it('closes an action whose PR has since closed', () => {
      const message = job('j1', asked, { routineFollowUps: [declare('post-22426', 'Post the approval on 22426', 22426)] });
      const pr = routinePrRef(`${repo}/22426`)!;
      const saved = { [routinePrItemId(pr)]: { status: 'closed' as const, url: pr.url, checkedAt: Date.parse(later) } };
      expect(open(project([], [message], { saved }).routine.items)).toEqual([]);
      expect(open(project([], [message]).routine.items).map((item) => item.title)).toEqual(['Post the approval on 22426']);
    });

    it('closes an action a goal-chat turn resolved with its key', () => {
      const message = job('j2', asked, { routineFollowUps: [declare('5857-fix', 'Decide on a follow-up fix for 5857', 5857)] });
      const reply = assistant('r2', later, { text: 'I will leave it.\n\nCEZ:ROUTINE-FOLLOW-UP {"state":"resolved","key":"5857-fix","evidence":"User chose to leave it"}' });
      expect(open(project([], [message, reply]).routine.items)).toEqual([]);
    });

    it('closes an action its own card dismissed with “Leave it”, but not on an unrelated “None for now”', () => {
      const questions = [
        { header: 'New reviews', question: 'Which review requests should get a review?', multiSelect: true, options: [{ label: 'None for now', description: '' }] },
        { header: '5857 fix', question: '[[pr:acme/5857]] merged with schema bugs. Start a fix?', multiSelect: false, options: [{ label: 'Leave it', description: '' }] },
      ];
      const declared = [declare('5857-fix', 'Decide on a follow-up fix for 5857', 5857), declare('post-22426', 'Post the approval on 22426', 22426)];
      const message = job('j3', asked, { routineFollowUps: declared, ask: { questions }, askAnswer: 'New reviews: None for now\n5857 fix: Leave it' });
      expect(open(project([], [message]).routine.items).map((item) => item.title)).toEqual(['Post the approval on 22426']);
    });

    it('keeps real work worded like a card action', () => {
      const message = job('j4', asked, { routineFollowUps: [
        declare('answer-review-401', 'Answer the reviewer\'s questions on #401', 401),
        declare('confirm-402', 'Confirm the merge conflict fix on #402', 402),
      ] });
      expect(open(project([], [message]).routine.items).map((item) => item.title).sort())
        .toEqual(['Answer the reviewer\'s questions on #401', 'Confirm the merge conflict fix on #402']);
    });

    it('keeps different items apart when they share a verb and a date, or a verb and a PR in one pass', () => {
      const plain = (key: string, title: string) => ({ key, state: 'action' as const, title, evidence: 'noted' });
      const dates = job('j10', asked, { routineFollowUps: [
        plain('invoice-acme', 'Send invoice to Acme by 2026-12-15'),
        plain('deck-bob', 'Send deck to Bob by 2026-12-15'),
      ] });
      expect(open(project([], [dates]).routine.items)).toHaveLength(2);
      const samePr = job('j11', asked, { routineFollowUps: [
        declare('lint-403', 'Fix lint on #403', 403),
        declare('flaky-403', 'Fix flaky test on #403', 403),
      ] });
      const rows = open(project([], [samePr]).routine.items);
      expect(rows.map((item) => item.title).sort()).toEqual(['Fix flaky test on #403', 'Fix lint on #403']);
      const reply = assistant('r11', later, { text: 'CEZ:ROUTINE-FOLLOW-UP {"state":"resolved","key":"lint-403","evidence":"lint is green"}' });
      expect(open(project([], [samePr, reply]).routine.items).map((item) => item.title)).toEqual(['Fix flaky test on #403']);
    });

    it('keeps an action a routine task declared when a newer job pass leaves it out', () => {
      const first = job('j14', asked, { routineFollowUps: [declare('fix-701', 'Fix the build on #701', 701)] });
      const task = review('t14', 701, { status: 'done', createdAt: parked, finishedAt: parked, routineFollowUps: [declare('fix-701', 'Fix the build on #701', 701)] });
      const second = job('j15', later, { routineFollowUps: [] });
      expect(open(project([task], []).routine.items).map((item) => item.title)).toEqual(['Fix the build on #701']);
      expect(open(project([task], [first, second]).routine.items).map((item) => item.title)).toEqual(['Fix the build on #701']);
    });

    it('keeps a re-keyed row a newer job pass re-listed after a chat turn resolved the task key', () => {
      const task = review('t20', 701, { status: 'done', createdAt: parked, finishedAt: parked, routineFollowUps: [declare('task-701', 'Fix the build on #701', 701)] });
      const reply = assistant('r20', answered, { text: 'CEZ:ROUTINE-FOLLOW-UP {"state":"resolved","key":"task-701","evidence":"fixed"}' });
      const relisted = job('j20', later, { routineFollowUps: [declare('job-701', 'Fix the build on #701', 701)] });
      expect(open(project([task], [reply, relisted]).routine.items)).toHaveLength(1);
    });

    it('never lets two rows sharing a signature trade ids when a later pass re-keys both', () => {
      const first = job('j14', asked, { routineFollowUps: [
        declare('lint-403', 'Fix lint on PR 403', 403),
        declare('flaky-403', 'Fix flaky test on PR 403', 403),
      ] });
      const second = job('j15', later, { routineFollowUps: [
        declare('flaky-403-b', 'Fix flaky test on PR 403 again', 403),
        declare('lint-403-b', 'Fix lint on PR 403 again', 403),
      ] });
      const firstIds = new Set(open(project([], [first]).routine.items).map((item) => item.id));
      const rows = open(project([], [first, second]).routine.items);
      expect(rows).toHaveLength(2);
      expect(rows.some((item) => firstIds.has(item.id))).toBe(false);
      const reply = assistant('r15', '2026-12-08T09:00:00.000Z', { text: 'CEZ:ROUTINE-FOLLOW-UP {"state":"resolved","key":"lint-403","evidence":"lint is green"}' });
      expect(open(project([], [first, second, reply]).routine.items).map((item) => item.title).sort())
        .toEqual(['Fix flaky test on PR 403 again', 'Fix lint on PR 403 again']);
    });

    it('reads PR references, never a bare #N that may be an issue', () => {
      const plain = (key: string, title: string) => ({ key, state: 'action' as const, title, evidence: 'noted' });
      const id = (messages: ManagerMessage[]) => open(project([], messages).routine.items).map((item) => item.id);
      const issue1 = job('j16', asked, { routineFollowUps: [plain('crash-77', 'Fix the crash in #77')] });
      const issue2 = job('j17', later, { routineFollowUps: [plain('crash-77-b', 'Fix the crash in #77')] });
      expect(id([issue1, issue2])).not.toEqual(id([issue1]));
      const pr1 = job('j16', asked, { routineFollowUps: [plain('rebase-78', 'Rebase pull request #78')] });
      const pr2 = job('j17', later, { routineFollowUps: [plain('rebase-78-b', 'Rebase PR 78 on main')] });
      expect(id([pr1, pr2])).toEqual(id([pr1]));
    });

    it('closes a re-keyed item when a chat turn resolves its first key', () => {
      const first = job('j12', asked, { routineFollowUps: [declare('cla-601', 'Get the agreement signed on #601', 601)] });
      const second = job('j13', later, { routineFollowUps: [declare('agreement-601', 'Get agreement signed: #601', 601)] });
      expect(open(project([], [first, second]).routine.items)).toHaveLength(1);
      const reply = assistant('r13', '2026-12-08T09:00:00.000Z', { text: 'CEZ:ROUTINE-FOLLOW-UP {"state":"resolved","key":"cla-601","evidence":"signed"}' });
      expect(open(project([], [first, second, reply]).routine.items)).toEqual([]);
    });

    it('keeps one row for the same work when later passes reword or re-key it', () => {
      const first = job('j5', asked, { routineFollowUps: [
        declare('sign-401', 'Get the contributor agreement signed on #401 and #402', 401),
        declare('fix-403', 'Fix the lint failure on 403', 403),
      ] });
      const second = job('j6', later, { routineFollowUps: [
        declare('agreement-401-402', 'Get agreement signed: #401, #402', 401),
        declare('fix-403', 'Fix lint on 403 (rebased)', 403),
      ] });
      const rows = open(project([], [first, second]).routine.items);
      expect(rows.map((item) => item.title).sort()).toEqual(['Fix lint on 403 (rebased)', 'Get agreement signed: #401, #402']);
      const firstRows = open(project([], [first]).routine.items);
      expect(rows.map((item) => item.id).sort()).toEqual(firstRows.map((item) => item.id).sort());
    });

    it('drops an action the newest pass no longer lists, even with no markers at all', () => {
      const first = job('j7', asked, { routineFollowUps: [declare('fix-501', 'Fix the build on 501', 501), declare('fix-502', 'Fix the build on 502', 502)] });
      const second = job('j8', later, { routineFollowUps: [declare('fix-502', 'Fix the build on 502', 502)] });
      expect(open(project([], [first, second]).routine.items).map((item) => item.title)).toEqual(['Fix the build on 502']);
      const quiet = job('j9', '2026-12-08T09:00:00.000Z', {});
      expect(open(project([], [first, second, quiet]).routine.items)).toEqual([]);
      const failed = job('j9', '2026-12-08T09:00:00.000Z', { error: 'boom' });
      expect(open(project([], [first, second, failed]).routine.items).map((item) => item.title)).toContain('Fix the build on 502');
    });

    it('reads which PRs a dismissive answer settles', () => {
      const questions = [{ header: 'Fix', question: 'Fix [[pr:acme/12]] and #13?' }];
      expect([...dismissedPrs(questions, 'Fix: Leave it')]).toEqual([12, 13]);
      expect([...dismissedPrs(questions, 'Fix: Now, please')]).toEqual([]);
      expect([...dismissedPrs(questions, 'Fix: Start a fix')]).toEqual([]);
    });
  });

  it('settles a row whose goal-chat card the user skipped', () => {
    const run = review('e1', 23700, { status: 'done', finishedAt: asked });
    const card = assistant('e-card', asked, {
      ask: { about: [{ task: `${projectId}/e1` }], preview: { kind: 'review', prUrl: `${repo}/23700` }, questions: [{ header: 'Post', question: 'Post it?', multiSelect: false, options: [{ label: 'Post', description: '' }, { label: 'Skip', description: '' }] }] },
    });
    const { goal, routine, byProject, input } = project([run], [card]);
    const store = { memoryCount: () => 0, allMessages: () => input.goalMessages.slice() };
    const skipped = (message: ManagerMessage) => message.id === 'e-card';
    const rows = (skip?: typeof skipped) => open(summarizeGoal(manager, goal, store, byProject, undefined, routine, undefined, skip).routineItems ?? []);
    expect(rows().map((item) => item.state)).toEqual(['awaiting-you']);
    expect(rows(skipped)).toEqual([]);
  });

  it('reconciles a stale goal shaped like the reported one to only its truly pending row', () => {
    const runs = [
      review('r-approved', 23579, { asks: [{ ...taskAsk('q-a', 'Post this review on PR #23579?', { reason: 'answered', at: asked, answer: 'Post review: Don’t post.' }), askedAt: asked }] }),
      review('r-answered-1', 22945, { askParked: true, waitingSince: parked, asks: [taskAsk('q-b', 'Post this request-changes review on PR 22945?', { reason: 'answered', at: answered })] }),
      review('r-answered-2', 23632, { askParked: true, waitingSince: parked, asks: [taskAsk('q-c', 'Post this review on PR #23632?', { reason: 'answered', at: answered })] }),
      review('r-pending', 23713, { status: 'done', finishedAt: asked }),
    ];
    const messages = [
      assistant('card-approved', asked, {
        ask: { about: [{ task: `${projectId}/r-approved`, ask: 'q-a' }], preview: { kind: 'review', prUrl: `${repo}/23579`, report: 'hash/r-approved', recommendation: { state: 'approve', reason: 'ok' } }, questions: [{ header: 'P', question: 'Post?', multiSelect: false, options: [{ label: 'Post', description: '' }, { label: 'Don’t post', description: '' }] }] },
        askAnswer: 'P: Don’t post. Publish nothing; keep the drafts local.',
      }),
      assistant('card-pending', asked, {
        ask: { about: [{ task: `${projectId}/r-pending` }], preview: { kind: 'review', prUrl: `${repo}/23713` }, questions: [{ header: 'P', question: 'Post?', multiSelect: false, options: [{ label: 'Post', description: '' }, { label: 'Skip', description: '' }] }] },
      }),
      assistant('job-1', later, {
        turn: 'job', jobId: 'job-1',
        routineFollowUps: [
          { key: '5857-fix', state: 'action', title: 'Decide on a follow-up fix for 5857', evidence: 'merged', url: `${repo}/5857` },
          { key: 'post-22426', state: 'action', title: 'Post the approval on 22426', evidence: 'open', url: `${repo}/22426` },
        ],
        ask: { questions: [{ header: '5857 fix', question: '[[pr:acme/5857]] merged. Fix it?', multiSelect: false, options: [{ label: 'Leave it', description: '' }] }] },
        askAnswer: '5857 fix: Leave it',
      }),
    ];
    const pr = routinePrRef(`${repo}/22426`)!;
    const saved = { [routinePrItemId(pr)]: { status: 'closed' as const, url: pr.url, checkedAt: Date.parse(later) } };
    const rows = open(project(runs, messages, { saved }).routine.items);
    expect(rows.map((item) => [item.title, item.state])).toEqual([['Post your review of PR 23713', 'awaiting-you']]);
    expect(rows.some((item) => /routine task/.test(item.title))).toBe(false);
  });
});
