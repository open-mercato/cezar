import { describe, expect, it } from 'vitest';
import type { Goal, ManagerMessage, TaskAskRecord } from '@open-mercato/cezar-contract';

import type { RunRecord } from '../runs/store.ts';
import { openGoalDecisions, projectGoalAttention } from './goal-attention.ts';

const at = new Date().toISOString();
const prUrl = 'https://github.com/fixture-workshop/paper-sample/pull/16';
function run(id: string, fields: Partial<RunRecord> = {}): RunRecord {
  return { id, title: id, workflow: 'quick-task', status: 'done', createdAt: at, finishedAt: at, steps: [], ...fields } as RunRecord;
}
const link = (projectId: string, runId: string) => ({ projectId, runId, linkedAt: at });
const makeAsk = (id: string, seq: number): Extract<ManagerMessage, { kind: 'assistant' }> => ({
  kind: 'assistant', id, seq, at, text: '', commands: [], turn: 'chat', streaming: false,
  ask: { id: 'paper-stock', questions: [{ header: 'Stock', question: 'What paper?', options: [{ label: 'Matte' }, { label: 'Gloss' }] }] },
});
const question = [{ header: 'Finish', question: 'Which finish?', options: [{ label: 'Matte' }, { label: 'Gloss' }] }];

describe('goal attention projection', () => {
  it('uses only scoped linked work, read receipts, and real PR ownership', () => {
    const runs = [
      run('verdict', { status: 'waiting', workflow: 'review-pr', waitingSince: at, referencedPullRequestUrl: prUrl }),
      run('finished'),
      run('publication', { pullRequestUrl: prUrl, seenAt: at }),
      run('scheduled', { status: 'failed', autoResumeAt: at }),
      run('failure', { status: 'failed', seenAt: at }),
      run('archived', { archived: true }),
    ];
    const sources = new Map([
      ['paper', new Map(runs.map((r) => [r.id, r]))],
      ['stone', new Map([['failure', run('failure', { status: 'failed' })]])],
    ]);
    const taskRefs = [...runs.map((r) => link('paper', r.id)), link('stone', 'failure'), link('paper', 'missing')];
    const goal: Goal = {
      id: 'print', managerId: 'stamps', title: 'Print samples', kind: 'once', status: 'active', projects: ['paper'],
      taskRefs, routineRefs: [], createdAt: at, updatedAt: at,
    };
    const decisions = openGoalDecisions([makeAsk('old-ask', 0), makeAsk('open-ask', 1)], 'card');
    expect(projectGoalAttention(goal, taskRefs, sources, undefined, decisions)).toEqual({
      unread: true,
      tasks: [link('paper', 'verdict'), link('paper', 'finished'), link('paper', 'publication'), link('paper', 'scheduled'), link('paper', 'failure')]
        .map(({ projectId, runId }) => ({ projectId, runId, ...(runId === 'failure' ? { failure: 'failed' } : {}) })),
      pullRequests: [{ projectId: 'paper', number: 16, url: prUrl }],
      decisions: [{ messageId: 'open-ask', kind: 'question', title: 'What paper?' }],
      openCards: { questions: 1, approvals: 0, messageIds: ['open-ask'] },
    });
    sources.get('paper')!.set('finished', run('finished', { seenAt: at }));
    expect(projectGoalAttention(goal, taskRefs, sources, undefined, []).unread).toBe(false);
  });

  it('titles a question without the details under it', () => {
    const goal: Goal = {
      id: 'print', managerId: 'stamps', title: 'Print samples', kind: 'once', status: 'active', projects: ['paper'],
      taskRefs: [], routineRefs: [], createdAt: at, updatedAt: at,
    };
    const ask = makeAsk('details-ask', 1);
    const decisions = openGoalDecisions([{ ...ask, ask: { ...ask.ask!, questions: [{ ...question[0]!, question: 'Which\nfinish?\n---\nMatte hides fingerprints.' }] } }], 'card');
    expect(projectGoalAttention(goal, [], new Map(), undefined, decisions).decisions).toEqual([{ messageId: 'details-ask', kind: 'question', title: 'Which finish?' }]);
  });

  it('ignores a report, closed question and a withdrawn merge proposal', () => {
    const report: ManagerMessage = { kind: 'assistant', id: 'review-report', seq: 0, at, text: 'Approve. Review report complete.', commands: [], turn: 'chat', streaming: false };
    const ask: ManagerMessage = { ...makeAsk('closed-ask', 1), askClosed: { reason: 'dismissed', at } };
    const merge: ManagerMessage = { kind: 'action', id: 'merge-proposal', seq: 2, at, status: 'pending', action: { type: 'merge-pr', number: 16, projectId: 'paper' } };
    expect(openGoalDecisions([report, ask, merge], 'off')).toEqual([]);
    expect(openGoalDecisions([report, ask, merge], 'card')).toEqual([merge]);
  });

  it('counts a workspace review only when that card belongs in the goal chat', () => {
    const taskRefs = [link('paper', 'press')];
    const goal: Goal = {
      id: 'print', managerId: 'stamps', title: 'Print samples', kind: 'once', status: 'active', projects: ['paper'],
      taskRefs, routineRefs: [], createdAt: at, updatedAt: at,
    };
    const runs = new Map([['paper', new Map([['press', run('press', { pullRequestUrl: prUrl })]])]]);
    const count = (pr: string | undefined) => {
      const card: ManagerMessage = {
        ...makeAsk('publish', 1),
        ask: { about: [{ pr: 16 }], questions: question, preview: { kind: 'review', ...(pr ? { prUrl: pr } : {}) } },
      };
      return projectGoalAttention(goal, taskRefs, runs, undefined, [], undefined, {
        decisions: openGoalDecisions([card], 'card'), mergeStyle: 'card', projects: ['paper'],
      }).openCards;
    };

    expect(count(prUrl)).toEqual({ questions: 1, approvals: 0, messageIds: ['publish'] });
    expect(count('https://github.com/fixture-workshop/stone-sample/pull/16')?.questions).toBe(0);
    expect(count(undefined)?.questions).toBe(0);
  });

  it('counts goal-chat cards and exact task relays, without counting task waits or unrelated cards', () => {
    const goal: Goal = {
      id: 'print', managerId: 'stamps', title: 'Print samples', kind: 'once', status: 'active', projects: ['paper'],
      taskRefs: [link('paper', 'press'), link('paper', 'verdict')], routineRefs: [], createdAt: at, updatedAt: at,
    };
    const taskAsk: TaskAskRecord = { requestId: 'press-request', cardId: 'press-stock', askedAt: at, questions: question };
    const relay = (id: string, task: string, ask: string): ManagerMessage => ({
      kind: 'assistant', id, seq: 1, at, text: '', commands: [], turn: 'chat', streaming: false,
      ask: { id, about: [{ task, ask }], questions: [{ ...question[0]!, header: id }] },
    });
    const press = run('press', { status: 'waiting', asks: [taskAsk], pullRequestUrl: prUrl });
    const runs = new Map([
      ['paper', new Map([
        ['press', press],
        ['unlinked', run('unlinked', { status: 'waiting', asks: [taskAsk] })],
        ['verdict', run('verdict', { status: 'waiting', awaitingAnswerSince: at })],
      ])],
      ['stone', new Map([['press', press]])],
    ]);
    const askMessages: ManagerMessage[] = [
      { ...makeAsk('answered', 0), askAnswer: 'Matte' },
      makeAsk('direct', 1),
      relay('wrong-project', 'stone/press', 'press-stock'),
      relay('unlinked', 'paper/unlinked', 'press-stock'),
      relay('old-id', 'paper/press', 'old-stock'),
      relay('just-waiting', 'paper/verdict', 'press-stock'),
    ];
    const merge = {
      kind: 'action', id: 'merge', seq: 2, at, status: 'pending', action: { type: 'merge-pr', number: 16, projectId: 'paper' },
    } satisfies ManagerMessage;
    const workspaceMessages: ManagerMessage[] = [
      relay('linked', 'paper/press', 'press-stock'),
      { ...merge, id: 'other-project', action: { ...merge.action, projectId: 'stone' } },
      { ...merge, id: 'withdrawn', status: 'dismissed' },
      merge,
    ];
    const project = (mergeStyle: 'card' | 'off', messages = askMessages) => projectGoalAttention(
      goal, goal.taskRefs, runs, undefined, openGoalDecisions(messages, mergeStyle), undefined,
      { decisions: openGoalDecisions(workspaceMessages, 'card'), mergeStyle, projects: ['paper', 'stone'] },
    );

    expect(project('card').openCards).toEqual({ questions: 2, approvals: 1, messageIds: ['direct', 'linked', 'merge'] });
    expect(project('card').decisions.map(({ messageId }) => messageId)).toEqual(['direct']);
    press.asks = [{ ...taskAsk, closed: { reason: 'answered', at } }];
    expect(project('off').openCards).toEqual({ questions: 1, approvals: 0, messageIds: ['direct'] });
    expect(project('off', [{ ...makeAsk('direct', 1), askClosed: { reason: 'retracted', at } }]).openCards)
      .toEqual({ questions: 0, approvals: 0, messageIds: [] });
  });

  it('counts pending merge proposals matched via action.goalId, never through the removed checklist, and excludes ones homed to another goal', () => {
    const goal: Goal = {
      id: 'print', managerId: 'stamps', title: 'Print samples', kind: 'once', status: 'active', projects: ['paper'],
      taskRefs: [], routineRefs: [], createdAt: at, updatedAt: at,
      checklist: {
        mine: [{ id: 'item-1', title: 'Ship PR 22', done: false, fixedIn: { at, goalPr: { projectId: 'paper', number: 22 } } }],
      },
    };
    const runs = new Map<string, Map<string, RunRecord>>();
    const workspaceMessages: ManagerMessage[] = [
      { kind: 'action', id: 'by-goal-id', seq: 1, at, status: 'pending', action: { type: 'merge-pr', number: 99, projectId: 'paper', goalId: 'print' } },
      { kind: 'action', id: 'by-checklist', seq: 2, at, status: 'pending', action: { type: 'merge-pr', number: 22, projectId: 'paper' } },
      { kind: 'action', id: 'other-goal', seq: 3, at, status: 'pending', action: { type: 'merge-pr', number: 22, projectId: 'paper', goalId: 'other' } },
    ];
    const projected = projectGoalAttention(goal, [], runs, undefined, [], undefined, {
      decisions: openGoalDecisions(workspaceMessages, 'card'), mergeStyle: 'card', projects: ['paper'],
    });
    expect(projected.openCards).toEqual({ questions: 0, approvals: 1, messageIds: ['by-goal-id'] });
  });
});
