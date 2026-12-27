import type { AttentionItem, GoalTaskEntry } from '@open-mercato/cezar-contract';
import { describe, expect, it } from 'vitest';

import { buildForYou, type ForYouGoal } from './for-you.ts';

const ws = { id: 'w1', name: 'Storefront' };
const task = (over: Partial<GoalTaskEntry> & Pick<GoalTaskEntry, 'runId'>): GoalTaskEntry => ({
  projectId: 'p1', linkedAt: '2026-01-01T08:00:00.000Z', title: `Task ${over.runId}`, status: 'review', taskState: 'done',
  workflow: 'quick-task', lastActivityAt: '2026-01-01T09:00:00.000Z', createdAt: '2026-01-01T08:00:00.000Z', ...over,
});
const goal = (id: string, tasks: GoalTaskEntry[], over: Partial<ForYouGoal['goal']> = {}): ForYouGoal => ({
  workspace: ws, goal: { id, title: `Goal ${id}`, status: 'active', ...over }, tasks,
});
const item = (over: Partial<AttentionItem> & Pick<AttentionItem, 'key' | 'kind'>): AttentionItem => ({
  title: over.key, since: '2026-01-01T09:00:00.000Z', counted: true, ...over,
});
const since = '2026-01-01T00:00:00.000Z';

describe('buildForYou', () => {
  it('ranks merges and questions before publishing, waits, tries and branch needs, oldest first', () => {
    const goals = [goal('g1', [
      task({ runId: 'r-try', tryIt: { target: '/ws/x', at: '2026-01-01T07:00:00.000Z' }, fromMessageIds: ['m-try'] }),
      task({ runId: 'r-ci', branch: 'b', prNumber: 4, prStatus: 'checks-failing', hasBranchChanges: true, fromMessageIds: ['m-ci'] }),
    ])];
    const attention = { items: [
      item({ key: 'q2', kind: 'question', since: '2026-01-01T10:00:00.000Z', questionKey: 'm:w1:msg-q2:g1', managerId: 'w1', goalId: 'g1' }),
      item({ key: 'pub', kind: 'question', questionKey: 'm:w1:msg-pub:g1', managerId: 'w1', goalId: 'g1', preview: { kind: 'review', body: 'Draft' } }),
      item({ key: 'a1', kind: 'approval', actionId: 'msg-a1', managerId: 'w1', goalId: 'g1' }),
      item({ key: 'q1', kind: 'question', since: '2026-01-01T08:00:00.000Z', questionKey: 'm:w1:msg-q1:g1', managerId: 'w1', goalId: 'g1' }),
      item({ key: 'news', kind: 'message', managerId: 'w1' }),
    ] };
    const { items } = buildForYou({ attention, goals, managers: [ws], since });
    expect(items.map((entry) => [entry.kind, entry.key])).toEqual([
      ['approve', 'a1'], ['ask', 'q1'], ['ask', 'q2'], ['publish', 'pub'],
      ['try', 'try:w1/g1/p1/r-try'], ['branch', 'branch:w1/g1/p1/r-ci'],
    ]);
    expect(items.map((entry) => entry.source?.messageId)).toEqual(['msg-a1', 'msg-q1', 'msg-q2', 'msg-pub', 'm-try', 'm-ci']);
    expect(items.find((entry) => entry.kind === 'branch')).toMatchObject({ branchNeed: 'fix-checks', handBack: 'fix-checks', goal: { id: 'g1' } });
  });

  it('keeps failures the manager has, handed-back needs and requested restarts out, and counts them as moving', () => {
    const goals = [goal('g1', [
      task({ runId: 'r-ci', branch: 'b', prNumber: 4, prStatus: 'checks-failing', hasBranchChanges: true, handedBack: { need: 'fix-checks', at: '2026-01-01T09:30:00.000Z' } }),
      task({ runId: 'r-prev', previewReady: { at: '2026-01-01T09:00:00.000Z', restartRequestedAt: '2026-01-01T09:10:00.000Z' } }),
      task({ runId: 'r-live', status: 'running', taskState: 'in_progress' }),
    ])];
    const attention = { items: [
      item({ key: 'f1', kind: 'failed', projectId: 'p1', runId: 'r-x', failureCall: { call: 'retrying', at: since } }),
    ] };
    const out = buildForYou({ attention, goals, managers: [ws], since });
    expect(out.items).toEqual([]);
    expect(out.moving).toEqual({ running: 1, retrying: 3 });
    expect(out.briefing.goalsMoving).toBe(1);
  });

  it('lists a failure nobody is retrying, escalated or not, with a hand-back when it sits in a goal', () => {
    const goals = [goal('g1', [task({ runId: 'r-y', status: 'failed', taskState: 'failed', fromMessageIds: ['m-y'] })])];
    const attention = { items: [
      item({ key: 'f-plain', kind: 'failed', projectId: 'p1', runId: 'r-y', since: '2026-01-01T09:00:00.000Z' }),
      item({ key: 'f-esc', kind: 'failed', projectId: 'p1', runId: 'r-z', since: '2026-01-01T09:05:00.000Z', failureCall: { call: 'needs-you', why: 'Login expired', at: since } }),
      item({ key: 'f-retry', kind: 'failed', projectId: 'p1', runId: 'r-w', failureCall: { call: 'retrying', at: since } }),
    ] };
    const out = buildForYou({ attention, goals, managers: [ws], since });
    expect(out.items.map((entry) => [entry.kind, entry.key])).toEqual([['failed', 'f-plain'], ['failed', 'f-esc']]);
    expect(out.items[0]).toMatchObject({ handBack: 'failed', goal: { id: 'g1' }, source: { messageId: 'm-y' } });
    expect(out.items[1]).toMatchObject({ detail: 'Login expired' });
    expect(out.moving.retrying).toBe(1);
  });

  it('offers Restart preview, then nothing else for that task', () => {
    const goals = [goal('g1', [task({ runId: 'r1', previewReady: { at: since, label: 'Preview with dark mode' }, tryIt: { target: '/x', at: since } })])];
    const { items } = buildForYou({ attention: { items: [] }, goals, managers: [ws], since });
    expect(items.map((entry) => [entry.kind, entry.title])).toEqual([['restart', 'Preview with dark mode']]);
  });

  it('builds the briefing from merged PRs and finished goals since the mark', () => {
    const goals = [
      goal('g1', [task({ runId: 'r1', prNumber: 409, prStatus: 'merged', prEndedAt: '2026-01-01T09:00:00.000Z', prTitle: 'Image sizes' })]),
      goal('g2', [], { status: 'done', doneAt: '2026-01-01T09:00:00.000Z' }),
      goal('g3', [task({ runId: 'r2', prNumber: 300, prStatus: 'merged', prEndedAt: '2025-12-30T09:00:00.000Z' })]),
    ];
    const { briefing } = buildForYou({ attention: { items: [] }, goals, managers: [ws], since });
    expect(briefing).toEqual({ since, merged: [{ projectId: 'p1', number: 409, title: 'Image sizes' }], goalsDone: 1, goalsMoving: 0 });
  });

  it('titles a reopened answer with its question, without the details under it', () => {
    const history = [{
      id: 'h1', at: since, itemKey: 'question:q', kind: 'ask', title: 'Pick a colour', workspace: ws, reopened: true, outcomes: [],
      decision: { question: 'Which widget\ncolour?\n---\nBlue matches the sample page.', text: 'Red' }, change: { changeable: true },
    }] as unknown as Parameters<typeof buildForYou>[0]['history'];
    expect(buildForYou({ attention: { items: [] }, goals: [], managers: [ws], since, history }).items).toEqual([
      expect.objectContaining({ title: 'Which widget colour?', questionDetails: 'Blue matches the sample page.' }),
    ]);
  });

  it('splits the briefing per workspace, listing a workspace with nothing for the user too', () => {
    const docs = { id: 'w2', name: 'Docs site' };
    const quiet = { id: 'w3', name: 'Infra' };
    const goals = [
      goal('g1', [task({ runId: 'r1', prNumber: 409, prStatus: 'merged', prEndedAt: '2026-01-01T09:00:00.000Z', prTitle: 'Image sizes' })]),
      { ...goal('g2', [task({ runId: 'r2', taskState: 'in_progress' })]), workspace: docs },
    ];
    const history = [{ id: 'h1', at: new Date().toISOString(), workspace: docs, change: { changeable: false } }] as unknown as Parameters<typeof buildForYou>[0]['history'];
    const out = buildForYou({ attention: { items: [] }, goals, managers: [ws, docs, quiet], since, history });
    expect(out.briefing).toMatchObject({ merged: [{ number: 409 }], goalsMoving: 1 });
    expect(out.workspaces).toEqual([
      { id: 'w1', name: 'Storefront', briefing: { since, merged: [{ projectId: 'p1', number: 409, title: 'Image sizes' }], goalsDone: 0, goalsMoving: 0 }, running: 0, retrying: 0, today: 0 },
      { id: 'w2', name: 'Docs site', briefing: { since, merged: [], goalsDone: 0, goalsMoving: 1 }, running: 1, retrying: 0, today: 1 },
      { id: 'w3', name: 'Infra', briefing: { since, merged: [], goalsDone: 0, goalsMoving: 0 }, running: 0, retrying: 0, today: 0 },
    ]);
  });

  it('splits done goals and retrying work per workspace, and counts an unlisted workspace overall only', () => {
    const docs = { id: 'w2', name: 'Docs site' };
    const gone = { id: 'w9', name: 'Removed' };
    const goals = [
      goal('g1', [], { status: 'done', doneAt: '2026-01-01T09:00:00.000Z' }),
      goal('g2', [], { status: 'done', doneAt: '2026-01-01T10:00:00.000Z' }),
      { ...goal('g3', [task({ runId: 'r3', previewReady: { at: since, restartRequestedAt: since } })]), workspace: docs },
      { ...goal('g4', [task({ runId: 'r4', taskState: 'in_progress' })], { status: 'done', doneAt: '2026-01-01T11:00:00.000Z' }), workspace: gone },
      { ...goal('g5', [task({ runId: 'r5', taskState: 'in_progress' })]), workspace: gone },
    ];
    const attention = { items: [item({ key: 'f1', kind: 'failed', managerId: 'w1', failureCall: { call: 'retrying', at: since } })] };
    const out = buildForYou({ attention, goals, managers: [ws, docs], since });
    expect(out.briefing).toMatchObject({ goalsDone: 3, goalsMoving: 1 });
    expect(out.moving).toEqual({ running: 1, retrying: 2 });
    expect(out.workspaces.map(({ id, briefing, running, retrying }) => ({ id, goalsDone: briefing.goalsDone, goalsMoving: briefing.goalsMoving, running, retrying }))).toEqual([
      { id: 'w1', goalsDone: 2, goalsMoving: 0, running: 0, retrying: 1 },
      { id: 'w2', goalsDone: 0, goalsMoving: 0, running: 0, retrying: 1 },
    ]);
  });
});
