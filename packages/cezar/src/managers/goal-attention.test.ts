import { describe, expect, it } from 'vitest';
import type { Goal, ManagerMessage } from '@open-mercato/cezar-contract';

import type { RunRecord } from '../runs/store.ts';
import { openGoalDecisions, projectGoalAttention } from './goal-attention.ts';

const at = new Date().toISOString();
const prUrl = 'https://github.com/fixture-workshop/paper-sample/pull/16';
function run(id: string, fields: Partial<RunRecord> = {}): RunRecord {
  return { id, title: id, workflow: 'quick-task', status: 'done', createdAt: at, finishedAt: at, steps: [], ...fields } as RunRecord;
}
const link = (projectId: string, runId: string) => ({ projectId, runId, linkedAt: at });
const makeAsk = (id: string, seq: number): ManagerMessage => ({
  kind: 'assistant', id, seq, at, text: '', commands: [],
  ask: { id: 'paper-stock', questions: [{ header: 'Stock', question: 'What paper?', options: [{ label: 'Matte' }, { label: 'Gloss' }] }] },
});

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
    });
    sources.get('paper')!.set('finished', run('finished', { seenAt: at }));
    expect(projectGoalAttention(goal, taskRefs, sources, undefined, []).unread).toBe(false);
  });

  it('ignores a report, closed question and a withdrawn merge proposal', () => {
    const report: ManagerMessage = { kind: 'assistant', id: 'review-report', seq: 0, at, text: 'Approve. Review report complete.', commands: [] };
    const ask = { ...makeAsk('closed-ask', 1), askClosed: { reason: 'dismissed', at } } as ManagerMessage;
    const merge: ManagerMessage = { kind: 'action', id: 'merge-proposal', seq: 2, at, status: 'pending', action: { type: 'merge-pr', number: 16, projectId: 'paper' } };
    expect(openGoalDecisions([report, ask, merge], 'off')).toEqual([]);
    expect(openGoalDecisions([report, ask, merge], 'card')).toEqual([merge]);
  });
});
