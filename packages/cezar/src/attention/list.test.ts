import { describe, expect, it } from 'vitest';
import { attentionResponseSchema, type Goal, type ManagerMessage, type QuestionItem } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { buildAttentionList, currentTaskPr, managerNeedsYou, phoneBadgeCount, type AttentionSources, type PrEnd } from './list.ts';

const NOW = Date.parse('2026-11-20T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const run = (id: string, patch: Partial<RunRecord>): RunRecord => ({
  id, title: `Task ${id}`, workflow: 'quick-task', task: 't', steps: [], status: 'running',
  createdAt: ago(60), ...patch,
} as unknown as RunRecord);

const question = (key: string, patch: Partial<QuestionItem> = {}): QuestionItem => ({
  key,
  source: { kind: 'manager', managerId: 'mgr', name: 'Shop manager' },
  askedAt: ago(5),
  questions: [{ header: 'API', question: 'Which API?', options: [{ label: 'REST' }, { label: 'GraphQL' }] }],
  older: false,
  ...patch,
});

const action = (id: string): Extract<ManagerMessage, { kind: 'action' }> => ({
  id, seq: 1, at: ago(10), kind: 'action', status: 'pending',
  action: { type: 'merge-pr', projectId: 'app', number: 12 },
} as unknown as Extract<ManagerMessage, { kind: 'action' }>);

const sources = (patch: Partial<AttentionSources> = {}): AttentionSources => ({
  questions: [],
  managers: [{ id: 'mgr', name: 'Shop manager', important: 0 }],
  approvals: [],
  projects: [],
  now: NOW,
  ...patch,
});

/** A sign-in park: the one wait (besides a worktree gate) that still asks the user. */
const SIGN_IN = { kind: 'auth' as const, provider: 'claude' as const, profileId: 'main', at: ago(1) };

describe('buildAttentionList', () => {
  it('marks a review draft without carrying its comments, and leaves other previews off', () => {
    const response = buildAttentionList(sources({
      questions: [
        question('m:mgr:review', { preview: {
          recommendation: { state: 'approve', reason: 'Looks right' }, summary: 'One nit', prUrl: 'https://github.com/x/app/pull/12',
          items: [{ id: 'n1', file: 'src/a.ts', line: 3, body: 'Rename this' }], links: [{ label: 'Diff', url: 'https://github.com/x/app/pull/12/files' }],
        } }),
        question('m:mgr:note', { preview: { kind: 'release-note', body: 'Shipped' } }),
      ],
    }));
    const items = attentionResponseSchema.parse(response).items;
    expect(items.find((item) => item.questionKey === 'm:mgr:review')?.preview).toEqual({
      kind: 'review', summary: 'One nit', recommendation: { state: 'approve', reason: 'Looks right' }, prUrl: 'https://github.com/x/app/pull/12',
    });
    expect(items.find((item) => item.questionKey === 'm:mgr:note')?.preview).toBeUndefined();
  });

  it('leaves a park its manager took off For you: an untaken park and a sign-in park stay rows', () => {
    const asked = { requestId: 'q1', askedAt: ago(5), questions: [{ header: 'Next', question: 'Which way?', options: [] }] };
    const list = buildAttentionList(sources({
      projects: [{ id: 'app', runs: [
        run('managed', { status: 'waiting', waitingSince: ago(5), parkReportedAt: ago(5) }),
        run('managed-asking', { status: 'waiting', askParked: true, waitingSince: ago(5), parkReportedAt: ago(5), asks: [asked] } as Partial<RunRecord>),
        // A stamp from an earlier park does not take this one.
        run('reparked', { status: 'waiting', waitingSince: ago(2), parkReportedAt: ago(9) }),
        run('mine', { status: 'waiting', waitingSince: ago(5) }),
        run('sign-in', { status: 'waiting', waitingSince: ago(5), parkReportedAt: ago(5), parked: SIGN_IN } as Partial<RunRecord>),
      ] }],
    }));
    expect(list.items.filter((item) => item.kind === 'task').map((item) => item.runId).sort()).toEqual(['mine', 'reparked', 'sign-in']);
    expect(list.counts.task).toBe(3);
  });

  it('drops a parked task whose question was answered after the park began, before and after a restart (item-226b11)', () => {
    const answeredAsk = { requestId: 'q1', askedAt: ago(60), questions: [{ header: 'Post', question: 'Post it?', options: [] }], closed: { reason: 'answered' as const, at: ago(30) } };
    const list = buildAttentionList(sources({ projects: [{ id: 'app', runs: [
      run('stale', { status: 'waiting', askParked: true, waitingSince: ago(60), asks: [answeredAsk] } as Partial<RunRecord>),
      run('restarted', { status: 'failed', waitingSince: ago(60), awaitingAnswerSince: ago(1), finishedAt: ago(1), asks: [answeredAsk] } as Partial<RunRecord>),
      run('legacy', { status: 'failed', waitingSince: ago(10), awaitingAnswerSince: ago(1), finishedAt: ago(1), asks: [] } as Partial<RunRecord>),
    ] }] }));
    expect(list.items.filter((item) => item.kind === 'task').map((item) => item.runId)).toEqual(['legacy']);
  });

  it('keeps goal locations on the wire for linked asks, merge and move approvals', () => {
    const first = { id: 'release', taskRefs: [{ projectId: 'app', runId: 'ship', linkedAt: ago(60) }] };
    const other = { id: 'docs', taskRefs: [{ projectId: 'docs', runId: 'edit', linkedAt: ago(60) }] };
    const response = buildAttentionList(sources({
      projects: [
        { id: 'app', runs: [run('ship', { status: 'done', pullRequestUrl: 'https://github.com/x/app/pull/12' })] },
        { id: 'docs', runs: [run('edit', { status: 'done', pullRequestUrl: 'https://github.com/x/docs/pull/12' })] },
      ],
      goals: (managerId) => managerId === 'mgr' ? [other, first] as Goal[] : [],
      questions: [
        question('m:mgr:run-ask', { cardId: 'replaceable', about: [{ task: 'app/ship' }] }),
        question('m:mgr:workspace-ask'),
        question('m:mgr:ambiguous-pr', { about: [{ pr: 12 }] }),
        question('m:another:unowned', { source: { kind: 'manager', managerId: 'another', name: 'Another manager' }, about: [{ task: 'app/ship' }] }),
      ],
      approvals: [
        { managerId: 'mgr', title: 'Merge app', message: action('merge-app') },
        { managerId: 'mgr', title: 'Move a task', message: { ...action('move'), action: { type: 'split', goalId: 'docs', targetGoalId: 'release', title: 'Move', projectId: 'docs', runId: 'edit' } } },
        { managerId: 'mgr', title: 'Add a job', message: { ...action('job'), action: { type: 'add-job', name: 'Brief', everyMinutes: 30, prompt: 'Summarize' } } },
      ],
    }));
    const items = attentionResponseSchema.parse(response).items;
    expect(Object.fromEntries(items.map((item) => [item.actionId ?? item.questionKey, item.goalId]))).toEqual({
      'm:mgr:run-ask': 'release',
      'm:mgr:workspace-ask': undefined,
      'm:mgr:ambiguous-pr': undefined,
      'm:another:unowned': undefined,
      'merge-app': 'release',
      move: 'docs',
      job: undefined,
    });
    expect(response.counts).toMatchObject({ total: 7, question: 4, approval: 3 });
  });

  it('a goal-chat question carries its own goal and title, counts once, and a skip moves it to skipped (item-cfec0d)', () => {
    const goalCard = question('m:mgr:g1:footer-year', { cardId: 'footer', goalId: 'footer-year', goalTitle: 'Footer year', about: [{ task: 'app/ship' }] });
    const base = {
      projects: [{ id: 'app', runs: [run('ship', { status: 'done' })] }],
      // Another goal owns the task the card names: the chat the card lives in still wins.
      goals: () => [{ id: 'release', taskRefs: [{ projectId: 'app', runId: 'ship', linkedAt: ago(60) }] }] as Goal[],
      questions: [goalCard, question('m:mgr:w1')],
    };
    const response = attentionResponseSchema.parse(buildAttentionList(sources(base)));
    expect(response.items.map((item) => [item.questionKey, item.goalId, item.goalTitle])).toEqual([
      ['m:mgr:g1:footer-year', 'footer-year', 'Footer year'],
      ['m:mgr:w1', undefined, undefined],
    ]);
    expect(response.counts).toMatchObject({ total: 2, question: 2 });
    const skipped = buildAttentionList(sources({ ...base, skips: [{ key: 'ask:mgr:id:footer', at: ago(1) }] }));
    expect(skipped.items.map((item) => item.questionKey)).toEqual(['m:mgr:w1']);
    expect(skipped.skipped?.map((item) => [item.questionKey, item.goalTitle, item.skipKey])).toEqual([['m:mgr:g1:footer-year', 'Footer year', 'ask:mgr:id:footer']]);
    expect(skipped.counts).toMatchObject({ total: 1, question: 1 });
  });

  it('uses a unique declared PR when no linked task is named', () => {
    const response = buildAttentionList(sources({
      projects: [{ id: 'app', runs: [run('ship', { status: 'done', markerRefs: { pr: 12 } })] }],
      goals: () => [{ id: 'release', taskRefs: [{ projectId: 'app', runId: 'ship', linkedAt: ago(60) }] }] as Goal[],
      questions: [question('m:mgr:pr-ask', { about: [{ pr: 12 }] })],
    }));
    expect(response.items[0]?.goalId).toBe('release');
  });

  it('maps merge approvals to a goal via action.goalId, never through the removed checklist', () => {
    const goals: Goal[] = [
      { id: 'goal-a', taskRefs: [], checklist: { mine: [{ id: 'i1', title: 'Checklist PR', done: false, fixedIn: { at: ago(5), goalPr: { projectId: 'app', number: 33 } } }] } } as unknown as Goal,
      { id: 'goal-b', taskRefs: [] } as unknown as Goal,
    ];
    const byGoalId: ManagerMessage = {
      id: 'a-homed', seq: 1, at: ago(1), kind: 'action', status: 'pending',
      action: { type: 'merge-pr', projectId: 'app', number: 77, goalId: 'goal-b' },
    };
    const byChecklist: ManagerMessage = {
      id: 'a-checklist', seq: 2, at: ago(2), kind: 'action', status: 'pending',
      action: { type: 'merge-pr', projectId: 'app', number: 33 },
    };
    const response = buildAttentionList(sources({
      goals: () => goals,
      approvals: [
        { managerId: 'mgr', message: byGoalId, title: 'Merge of app#77' },
        { managerId: 'mgr', message: byChecklist, title: 'Merge of app#33' },
      ],
    }));
    expect(response.items.find((item) => item.actionId === 'a-homed')?.goalId).toBe('goal-b');
    expect(response.items.find((item) => item.actionId === 'a-checklist')?.goalId).toBeUndefined();
  });

  it('lists every kind, each with the manager or project it belongs to', () => {
    const list = buildAttentionList(sources({
      questions: [question('m:mgr:q1')],
      approvals: [{ managerId: 'mgr', message: action('a1'), title: 'Merge of app#12' }],
      managers: [{ id: 'mgr', name: 'Shop manager', important: 2, headline: 'Deploy is blocked', lastActivityAt: ago(1) }],
      projects: [{ id: 'app', runs: [
        run('wait', { status: 'waiting', parked: SIGN_IN, waitingSince: ago(3) }),
        run('rev', { status: 'review', finishedAt: ago(4) }),
        run('bad', { status: 'failed', finishedAt: ago(2) }),
        run('busy', { status: 'running', startedAt: ago(1) }),
      ] }],
    }));
    // Blocking decisions first, then the review gate, then waits, then failures.
    expect(list.items.map((item) => [item.kind, item.managerName ?? item.projectId])).toEqual([
      ['approval', 'Shop manager'],
      ['question', 'Shop manager'],
      ['message', 'Shop manager'],
      ['review', 'app'],
      ['task', 'app'],
      ['failed', 'app'],
    ]);
    expect(list.items[1]).toMatchObject({ questionKey: 'm:mgr:q1', options: ['REST', 'GraphQL'], header: 'API' });
    expect(list.items[0]).toMatchObject({ actionId: 'a1', title: 'Merge of app#12' });
    expect(list.items[2]).toMatchObject({ title: 'Deploy is blocked', detail: '2 important messages' });
    expect(list.overrides).toEqual([]);
    // Failed tasks show but do not count (owner decision 2026-11-20).
    expect(list.counts).toEqual({ total: 5, question: 1, approval: 1, task: 1, review: 1, failed: 1, message: 1 });
  });

  it('drops a task whose own PR merged after its wait began from the list and every count', () => {
    const merged = { number: 17, state: 'merged' as const, at: ago(1) };
    const list = buildAttentionList(sources({
      questions: [question('r:app:wait:req', { source: { kind: 'task', projectId: 'app', runId: 'wait', title: 'Task wait', status: 'waiting' }, askedAt: ago(70) })],
      projects: [{ id: 'app', runs: [
        run('wait', { status: 'waiting', parked: SIGN_IN, waitingSince: ago(70), prEnded: merged }),
        run('rev', { status: 'review', finishedAt: ago(70), prEnded: { ...merged, number: 16, state: 'closed' } }),
      ] }],
    }));
    expect(list.items.filter((item) => item.kind === 'task' || item.kind === 'review')).toEqual([]);
    expect(list.items.find((item) => item.kind === 'question')?.settled).toEqual({ why: 'pr-merged', detail: 'PR #17 merged' });
    expect(list.counts.total).toBe(0);
  });

  it('shows a task that asked a question once, as the question', () => {
    const list = buildAttentionList(sources({
      questions: [question('r:app:wait:req', { source: { kind: 'task', projectId: 'app', runId: 'wait', title: 'Task wait', status: 'waiting' } })],
      projects: [{ id: 'app', runs: [run('wait', { status: 'waiting', parked: SIGN_IN, waitingSince: ago(3) })] }],
    }));
    expect(list.items.map((item) => item.kind)).toEqual(['question']);
    expect(list.items[0]).toMatchObject({ projectId: 'app', runId: 'wait' });
  });

  it('leaves out a wait its session closed on for inactivity: housekeeping, not news (user, 2026-12-02)', () => {
    const list = buildAttentionList(sources({
      projects: [{ id: 'app', runs: [
        run('idle', { status: 'waiting', waitingSince: ago(8 * 24 * 60), idleClosedAt: ago(8 * 24 * 60 - 15) }),
        // Reaped 15 minutes in, but not yet quiet for 7 days: still a wait.
        run('reaped', { status: 'waiting', waitingSince: ago(30), idleClosedAt: ago(15) }),
        run('asked', { status: 'waiting', waitingSince: ago(30), idleClosedAt: ago(15), awaitingAnswerSince: ago(30) }),
        run('live', { status: 'waiting', waitingSince: ago(3) }),
      ] }],
    }));
    expect(list.items.map((item) => item.runId).sort()).toEqual(['asked', 'live', 'reaped']);
    expect(list.counts.task).toBe(3);
  });

  it('titles a question with its one-line summary, without the text below its --- line (#2477)', () => {
    const list = buildAttentionList(sources({
      questions: [question('m:mgr:long', { questions: [{ header: 'Plan', question: 'Approve the plan?\nTwo tables change.\n---\nStep 1: background', options: [] }] })],
    }));
    expect(list.items[0]).toMatchObject({ kind: 'question', title: 'Approve the plan? Two tables change.' });
  });

  it('leaves out closed questions, and an inactive manager’s cards and messages', () => {
    const list = buildAttentionList(sources({
      questions: [question('m:mgr:shut', { closed: { reason: 'answered', at: ago(1) } }), question('m:off:q', { source: { kind: 'manager', managerId: 'off', name: 'Off' } })],
      managers: [{ id: 'mgr', name: 'Shop manager', important: 0 }, { id: 'off', name: 'Off', important: 3, inactive: { since: ago(100) } }],
    }));
    expect(list.items).toEqual([]);
    expect(list.counts.total).toBe(0);
  });

  it('shows a muted manager’s items without counting them', () => {
    const list = buildAttentionList(sources({
      questions: [question('m:mgr:q1')],
      managers: [{ id: 'mgr', name: 'Shop manager', important: 1, notify: false }],
    }));
    expect(list.items.map((item) => [item.kind, item.counted])).toEqual([['question', false], ['message', false]]);
    expect(list.counts.total).toBe(0);
    expect(phoneBadgeCount(list.items, ['question', 'message'])).toBe(0);
  });

  it('moves its revision when the list changes, and only then', () => {
    const one = buildAttentionList(sources({ questions: [question('m:mgr:q1')] }));
    expect(buildAttentionList(sources({ questions: [question('m:mgr:q1')] })).revision).toBe(one.revision);
    expect(buildAttentionList(sources({ questions: [question('m:mgr:q2')] })).revision).not.toBe(one.revision);
  });
});

describe('probably done (spec 2026-11-23-needs-you-triage)', () => {
  const DAY = 24 * 60;

  it('lists a question flagged stale as probably done, uncounted and last', () => {
    const list = buildAttentionList(sources({
      questions: [
        question('m:mgr:stale', { askedAt: ago(1), stale: { why: 'mentioned-work-ended', detail: 'PR #2428 it mentions was merged', since: ago(1) } }),
        question('m:mgr:live', { askedAt: ago(30) }),
        question('m:mgr:chat', { askedAt: ago(2), stale: { why: 'replied-in-chat', detail: 'you replied 4m after it was asked', since: ago(1) } }),
      ],
    }));
    expect(list.items.map((item) => [item.key, item.settled?.why, item.counted])).toEqual([
      ['question:m:mgr:live', undefined, true],
      ['question:m:mgr:stale', 'work-ended', true],
      ['question:m:mgr:chat', 'overtaken', true],
    ]);
    expect(list.items[1]!.settled!.detail).toBe('PR #2428 it mentions was merged');
    expect(list.counts).toMatchObject({ total: 1, question: 1 });
  });

  it('folds an Older question and a paused task quiet past the Older days', () => {
    const list = buildAttentionList(sources({
      olderAfterDays: 3,
      questions: [question('m:mgr:old', { older: true, askedAt: ago(4 * DAY) })],
      projects: [{ id: 'app', runs: [
        run('old', { status: 'waiting', parked: SIGN_IN, waitingSince: ago(4 * DAY) }),
        run('new', { status: 'waiting', parked: SIGN_IN, waitingSince: ago(2 * DAY) }),
      ] }],
    }));
    expect(list.items.map((item) => [item.runId ?? item.key, item.settled?.detail])).toEqual([
      ['new', undefined],
      // The age itself, never the threshold.
      ['question:m:mgr:old', 'Quiet for 4 days'],
      ['old', 'Quiet for 4 days'],
    ]);
    expect(list.counts.total).toBe(1);
  });

  it('never folds a task for age when Older is off', () => {
    const list = buildAttentionList(sources({ olderAfterDays: 0, projects: [{ id: 'app', runs: [run('old', { status: 'waiting', parked: SIGN_IN, waitingSince: ago(40 * DAY) })] }] }));
    expect(list.items[0]!.settled).toBeUndefined();
  });

  it('folds a paused task, and its question, once its own PR merged or closed', () => {
    const list = buildAttentionList(sources({
      questions: [question('r:app:asks:req', { source: { kind: 'task', projectId: 'app', runId: 'asks', title: 'Task asks', status: 'waiting' } })],
      projects: [{ id: 'app', runs: [
        run('merged', { status: 'waiting', parked: SIGN_IN, waitingSince: ago(3), markerRefs: { pr: 2317 } }),
        run('asks', { status: 'waiting', parked: SIGN_IN, waitingSince: ago(3), pullRequestUrl: 'https://github.com/o/r/pull/9' }),
        run('open', { status: 'review', finishedAt: ago(4), markerRefs: { pr: 5 } }),
      ] }],
      prEnded: (_projectId, r) => (r.id === 'merged' ? { number: 2317, state: 'merged', endedAt: ago(1) } : r.id === 'asks' ? { number: 9, state: 'closed', endedAt: ago(1) } : undefined),
    }));
    expect(list.items.map((item) => [item.runId, item.kind, item.settled?.detail])).toEqual([
      ['open', 'review', undefined],
      ['asks', 'question', 'PR #9 closed'],
      ['merged', 'task', 'PR #2317 merged'],
    ]);
    expect(list.items[1]!.settled!.why).toBe('pr-closed');
    expect(phoneBadgeCount(list.items, ['question', 'task', 'review'])).toBe(1);
  });

  it('folds a question card once its declared or mentioned PR merged or closed', () => {
    const card = (key: string, text: string, patch: Partial<QuestionItem> = {}) =>
      question(key, { questions: [{ header: 'Merge', question: text, options: [{ label: 'Yes' }, { label: 'No' }] }], ...patch });
    const states: Record<string, PrEnd> = {
      'cezar/2428': { state: 'merged', endedAt: ago(1) },
      'app/7': { state: 'closed', endedAt: ago(1) },
      'app/8': { state: 'merged', endedAt: ago(1) },
    };
    const list = buildAttentionList(sources({
      questions: [
        card('m:mgr:mention', 'Earlier reviews of [[pr:cezar/2428]] read nothing. How now?'),
        card('m:mgr:about', 'Merge it?', { about: [{ pr: 7 }, { task: 'app/r1' }] }),
        card('m:mgr:source', 'Ship it?', { about: [{ pr: 8 }], sourceTasks: [{ projectId: 'app', runId: 'r2' }] }),
        card('m:mgr:open', 'Review [[pr:cezar/5]]?', { about: [{ pr: 5 }] }),
        // A bare declared PR with no project to look it up in stays open.
        card('m:mgr:nowhere', 'Merge #8?', { about: [{ pr: 8 }] }),
      ],
      prState: (projectId, number) => states[`${projectId}/${number}`],
    }));
    const settled = Object.fromEntries(list.items.map((item) => [item.key, item.settled]));
    expect(settled['question:m:mgr:mention']).toEqual({ why: 'pr-merged', detail: 'PR #2428 it mentions was merged' });
    expect(settled['question:m:mgr:about']).toEqual({ why: 'pr-closed', detail: 'PR #7 closed' });
    expect(settled['question:m:mgr:source']).toEqual({ why: 'pr-merged', detail: 'PR #8 merged' });
    expect(settled['question:m:mgr:open']).toBeUndefined();
    expect(settled['question:m:mgr:nowhere']).toBeUndefined();
    expect(list.counts.total).toBe(2);
  });

  it('sorts an item past half the quiet threshold below fresh ones of its kind', () => {
    const list = buildAttentionList(sources({
      olderAfterDays: 4,
      questions: [
        question('m:mgr:old', { askedAt: ago(3 * DAY) }),
        question('m:mgr:new', { askedAt: ago(4 * DAY - 1) }),
      ],
      approvals: [{ managerId: 'mgr', message: { ...action('a1'), at: ago(3 * DAY) }, title: 'Merge' }],
    }));
    // All three are past half of 4 days: approvals before questions, then newest first.
    expect(list.items.map((item) => item.key)).toEqual(['approval:mgr:a1', 'question:m:mgr:old', 'question:m:mgr:new']);
    const mixed = buildAttentionList(sources({
      olderAfterDays: 4,
      questions: [question('m:mgr:fresh', { askedAt: ago(DAY) })],
      approvals: [{ managerId: 'mgr', message: { ...action('a1'), at: ago(3 * DAY) }, title: 'Merge' }],
    }));
    // A fresh question goes above an approval waiting 3 of 4 days; the review gate stays below the tier.
    expect(mixed.items.map((item) => item.key)).toEqual(['question:m:mgr:fresh', 'approval:mgr:a1']);
    expect(mixed.olderAfterDays).toBe(4);
  });

  it('only a PR that ended after the wait or question began settles it (review finding 2)', () => {
    const list = buildAttentionList(sources({
      questions: [
        question('m:mgr:before', { askedAt: ago(10), questions: [{ header: 'M', question: 'Follow up on [[pr:app/4]]?', options: [] }] }),
        question('m:mgr:after', { askedAt: ago(10), questions: [{ header: 'M', question: 'Merge [[pr:app/5]]?', options: [] }] }),
        question('m:mgr:when', { askedAt: ago(10), questions: [{ header: 'M', question: 'Merge [[pr:app/6]]?', options: [] }] }),
      ],
      projects: [{ id: 'app', runs: [
        // Continued after its PR merged: the new wait is live.
        run('continued', { status: 'waiting', parked: SIGN_IN, waitingSince: ago(5), markerRefs: { pr: 3 } }),
        run('waiting', { status: 'waiting', parked: SIGN_IN, waitingSince: ago(5), markerRefs: { pr: 2 } }),
      ] }],
      prEnded: (_projectId, r) => (r.id === 'continued' ? { number: 3, state: 'merged', endedAt: ago(60) } : { number: 2, state: 'merged', endedAt: ago(1) }),
      prState: (_projectId, number) => (number === 4 ? { state: 'merged', endedAt: ago(30) } : number === 5 ? { state: 'merged', endedAt: ago(2) } : { state: 'merged' }),
    }));
    const settled = Object.fromEntries(list.items.map((item) => [item.runId ?? item.key, item.settled?.detail]));
    expect(settled).toEqual({
      continued: undefined,
      waiting: 'PR #2 merged',
      'question:m:mgr:before': undefined,
      'question:m:mgr:after': 'PR #5 it mentions was merged',
      // No end time known: nothing is settled on a guess.
      'question:m:mgr:when': undefined,
    });
  });

  it('settles on the task’s current PR, never a superseded one (review finding 1)', () => {
    const at = (minutes: number) => ago(minutes);
    expect(currentTaskPr({ prRefs: [{ number: 10, origin: 'created', at: at(60) }, { number: 12, origin: 'created', at: at(5) }, { number: 99, origin: 'derived', at: at(1) }] })).toBe(12);
    expect(currentTaskPr({ pullRequestUrl: 'https://github.com/o/r/pull/7', markerRefs: { pr: 3 } })).toBe(7);
    expect(currentTaskPr({ markerRefs: { pr: 3 } })).toBe(3);
    expect(currentTaskPr({ prRefs: [{ number: 99, origin: 'derived', at: at(1) }] })).toBeUndefined();
    // Legacy refs share the run's createdAt: a tie goes to created over marker (review 2, finding 4).
    const same = at(30);
    expect(currentTaskPr({ prRefs: [{ number: 7, origin: 'created', at: same }, { number: 8, origin: 'marker', at: same }] })).toBe(7);
    expect(currentTaskPr({ prRefs: [{ number: 8, origin: 'marker', at: same }, { number: 7, origin: 'created', at: same }] })).toBe(7);
  });

  it('keeps a task dismissed after its dismissed question’s card closes (review finding 3)', () => {
    const waiting = run('wait', { status: 'waiting', parked: SIGN_IN, waitingSince: ago(30) });
    const asked = question('r:app:wait:req', { askedAt: ago(20), source: { kind: 'task', projectId: 'app', runId: 'wait', title: 'Task wait', status: 'waiting' } });
    const dismissal = { key: 'question:r:app:wait:req', mode: 'dismiss' as const, at: ago(10), projectId: 'app', runId: 'wait' };
    // While asking: one row, the question, dismissed.
    expect(buildAttentionList(sources({ questions: [asked], projects: [{ id: 'app', runs: [waiting] }], overrides: [dismissal] })).items).toEqual([]);
    // The card closed: the run's wait comes back under its task key, and stays dismissed.
    const closed = buildAttentionList(sources({ projects: [{ id: 'app', runs: [waiting] }], overrides: [dismissal] }));
    expect(closed.items).toEqual([]);
    expect(closed.overrides[0]).toMatchObject({ projectId: 'app', runId: 'wait' });
    // A new wait after the dismissal is news again.
    const again = buildAttentionList(sources({ projects: [{ id: 'app', runs: [run('wait', { status: 'waiting', parked: SIGN_IN, waitingSince: ago(1) })] }], overrides: [dismissal] }));
    expect(again.items.map((item) => item.kind)).toEqual(['task']);
  });

  it('counts a manager’s live approvals and questions for the notch (review finding 6)', () => {
    const list = buildAttentionList(sources({
      questions: [question('m:mgr:q1'), question('m:mgr:q2', { stale: { why: 'manager-acted', detail: 'x', since: ago(1) } }), question('m:mgr:q3')],
      approvals: [{ managerId: 'mgr', message: action('a1'), title: 'Merge' }],
      overrides: [{ key: 'question:m:mgr:q3', mode: 'dismiss', at: ago(1) }],
    }));
    expect(managerNeedsYou(list.items, 'mgr')).toEqual({ approvals: 1, questions: 1 });
    // Muted: still listed for the notch, out of the badges only (review 2, finding 3).
    const muted = buildAttentionList(sources({ questions: [question('m:mgr:q1')], managers: [{ id: 'mgr', name: 'Shop manager', important: 0, notify: false }] }));
    expect(managerNeedsYou(muted.items, 'mgr')).toEqual({ approvals: 0, questions: 1 });
    expect(muted.counts.total).toBe(0);
  });

  it('hides a dismissed item until its key changes, and "keep" overrides the detection', () => {
    const base = {
      questions: [question('m:mgr:q1', { stale: { why: 'manager-acted' as const, detail: 'the manager acted', since: ago(1) } })],
      projects: [{ id: 'app', runs: [run('wait', { status: 'waiting', parked: SIGN_IN, waitingSince: ago(3) })] }],
    };
    const first = buildAttentionList(sources(base));
    const taskKey = first.items.find((item) => item.kind === 'task')!.key;
    const dismissed = buildAttentionList(sources({ ...base, overrides: [{ key: taskKey, mode: 'dismiss', at: ago(1) }, { key: 'question:m:mgr:q1', mode: 'keep', at: ago(1) }] }));
    expect(dismissed.items.map((item) => [item.kind, item.settled, item.counted])).toEqual([['question', undefined, true]]);
    expect(dismissed.counts.total).toBe(1);
    expect(dismissed.revision).not.toBe(first.revision);
    // A new wait is a new key: it shows again.
    const raised = buildAttentionList(sources({ ...base, projects: [{ id: 'app', runs: [run('wait', { status: 'waiting', parked: SIGN_IN, waitingSince: ago(1) })] }], overrides: [{ key: taskKey, mode: 'dismiss', at: ago(1) }] }));
    expect(raised.items.some((item) => item.kind === 'task')).toBe(true);
  });

  it('brings a snoozed item back once its snooze ends', () => {
    const base = { projects: [{ id: 'app', runs: [run('wait', { status: 'waiting', parked: SIGN_IN, waitingSince: ago(3) })] }] };
    const key = buildAttentionList(sources(base)).items[0]!.key;
    const snoozed = (until: number) => buildAttentionList(sources({ ...base, overrides: [{ key, mode: 'dismiss', at: ago(1), until: new Date(NOW + until * 60_000).toISOString() }] }));
    expect(snoozed(30).items).toEqual([]);
    expect(snoozed(-1).items.map((item) => item.key)).toEqual([key]);
    expect(snoozed(-1).overrides).toEqual([]);
  });
});

describe('phoneBadgeCount', () => {
  it('counts the kinds a phone chose; failed tasks only when it chose them', () => {
    const { items } = buildAttentionList(sources({
      questions: [question('m:mgr:q1')],
      projects: [{ id: 'app', runs: [run('rev', { status: 'review', finishedAt: ago(4) }), run('bad', { status: 'failed', finishedAt: ago(2) })] }],
    }));
    expect(phoneBadgeCount(items, ['question', 'review'])).toBe(2);
    expect(phoneBadgeCount(items, ['question'])).toBe(1);
    expect(phoneBadgeCount(items, ['failed'])).toBe(1);
    expect(phoneBadgeCount(items, [])).toBe(0);
  });

  it('attaches a manager\'s failure call only to the failure it was made on (item-a18b49)', () => {
    const failed = run('bad', { status: 'failed', finishedAt: ago(2) });
    const key = `task-failed:app:bad:${failed.finishedAt}`;
    const call = { projectId: 'app', runId: 'bad', managerId: 'mgr', call: 'needs-you' as const, why: 'Sign in to the registry', at: ago(1) };
    const base = sources({ projects: [{ id: 'app', runs: [failed] }] });
    const without = buildAttentionList(base);
    const marked = buildAttentionList({ ...base, failureCalls: [{ ...call, key }] });
    const item = attentionResponseSchema.parse(marked).items.find((entry) => entry.kind === 'failed');
    expect(item?.key).toBe(key);
    expect(item?.failureCall).toEqual({ call: 'needs-you', why: 'Sign in to the registry', at: call.at });
    expect(marked.revision).not.toBe(without.revision);
    // The same run failed again later: a new key, so the old call is stale and dropped.
    const stale = buildAttentionList({ ...base, failureCalls: [{ ...call, key: `task-failed:app:bad:${ago(30)}` }] });
    expect(stale.items.find((entry) => entry.kind === 'failed')?.failureCall).toBeUndefined();
    expect(stale.revision).toBe(without.revision);
  });
});
