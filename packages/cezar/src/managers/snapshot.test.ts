import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { GithubData, ManagerSnapshot } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { buildSnapshot, cachedColdRunsReader, findRun, gateAttention, openTaskAskId, prAttention, readColdRuns, snapshotTasks, taskAttention, taskDetailRows, taskEventOf, type ManagerProjectSource } from './snapshot.ts';

const NOW = Date.parse('2026-10-31T12:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const run = (over: Partial<RunRecord> & { id: string }): RunRecord => ({
  title: over.id, status: 'done', archived: false, workflow: 'quick-task', createdAt: '2026-10-31T10:00:00.000Z', steps: [], ...over,
} as unknown as RunRecord);

describe('attention', () => {
  it('a task waiting for a follow-up, read cold, still waits instead of failing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cez-manager-cold-'));
    try {
      const waitingSince = '2026-10-31T11:00:00.000Z';
      writeFileSync(join(dir, 'runs.json'), JSON.stringify([
        { id: 'w1', title: 'Waiting', workflow: 'quick-task', task: 't', status: 'waiting', waitingSince, createdAt: '2026-10-31T10:00:00.000Z', tokensUsed: 0, archived: false, steps: [] },
      ]));
      const runs = readColdRuns(dir);
      expect(runs[0]?.status).toBe('waiting');
      expect(taskAttention('p', runs, NOW).map((item) => item.key)).toEqual([`task-needs-you:p:w1:${waitingSince}`]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('re-reads a cached cold store after its run file is atomically replaced', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cez-manager-cold-cache-'));
    const path = join(dir, 'runs.json');
    const read = cachedColdRunsReader();
    const saved = { ...run({ id: 'r1' }), task: 't', tokensUsed: 0 };
    try {
      writeFileSync(path, JSON.stringify([saved]));
      expect(read(dir)[0]?.status).toBe('done');
      writeFileSync(`${path}.tmp`, JSON.stringify([{ ...saved, status: 'waiting' }]));
      renameSync(`${path}.tmp`, path);
      expect(read(dir)[0]?.status).toBe('waiting');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keys are stable across snapshots and move with the event', () => {
    const failed = run({ id: 'r1', status: 'failed', finishedAt: '2026-10-31T11:00:00.000Z' });
    const first = taskAttention('p', [failed], NOW);
    expect(first.map((item) => item.kind)).toEqual(['task-failed']);
    expect(taskAttention('p', [failed], NOW + 60_000)[0]?.key).toBe(first[0]?.key);
    const again = taskAttention('p', [{ ...failed, finishedAt: '2026-10-31T11:30:00.000Z' }], NOW)[0];
    expect(again?.key).not.toBe(first[0]?.key);
  });

  it('drops what the user already saw and what is archived', () => {
    const at = '2026-10-31T11:00:00.000Z';
    expect(taskAttention('p', [run({ id: 'r', status: 'review', finishedAt: at, seenAt: '2026-10-31T11:10:00.000Z' })], NOW)).toEqual([]);
    expect(taskAttention('p', [run({ id: 'r', status: 'failed', finishedAt: at, archived: true })], NOW)).toEqual([]);
  });

  it('a dispatched child reaches the user only with a question', () => {
    const dispatch = { rootRunId: 'root', parentRunId: 'root' } as RunRecord['dispatch'];
    const finishedAt = '2026-10-31T11:00:00.000Z';
    expect(taskAttention('p', [run({ id: 'c', status: 'failed', finishedAt, dispatch })], NOW)).toEqual([]);
    const asked = taskAttention('p', [run({ id: 'c', status: 'failed', finishedAt, awaitingAnswerSince: finishedAt, dispatch })], NOW);
    expect(asked.map((item) => item.kind)).toEqual(['task-needs-you']);
  });

  it('flags a running task with no activity for hours', () => {
    const items = taskAttention('p', [run({ id: 'r', status: 'running', startedAt: '2026-10-31T01:00:00.000Z' })], NOW);
    expect(items.map((item) => item.kind)).toEqual(['task-stalled']);
  });

  it('reads pull requests, and a conflict beats ready', () => {
    const kinds = (pr: Parameters<typeof prAttention>[1][number]) => prAttention('p', [pr]).map((item) => item.kind);
    expect(kinds({ number: 1, title: 't', status: 'ready', mergeable: true })).toEqual(['pr-ready']);
    expect(kinds({ number: 1, title: 't', status: 'ready', mergeable: false })).toEqual(['pr-conflict']);
    expect(kinds({ number: 1, title: 't', status: 'checks-failing' })).toEqual(['pr-checks-failing']);
    expect(kinds({ number: 1, title: 't', status: 'review-required' })).toEqual(['pr-review-requested']);
    expect(kinds({ number: 1, title: 't', status: 'checks-failing', draft: true })).toEqual([]);
  });
});

describe('snapshotTasks', () => {
  it('reads a tree as its root and counts direct children', () => {
    const rows = snapshotTasks([
      run({ id: 'root' }),
      run({ id: 'child', dispatch: { rootRunId: 'root', parentRunId: 'root' } as RunRecord['dispatch'] }),
    ]);
    expect(rows.map((row) => [row.runId, row.childCount])).toEqual([['root', 1]]);
  });
});

describe('task rows (spec 2026-10-31-managers, Addendum 2026-11-12)', () => {
  it("lists the user's own tasks beside a manager's, and says which is which", () => {
    const rows = snapshotTasks([
      run({ id: 'mine', startedByManager: { id: 'm1', name: 'Coding Manager' } }),
      run({ id: 'users', status: 'failed', finishedAt: '2026-10-31T11:00:00.000Z' }),
    ]);
    expect(rows.map((row) => [row.runId, row.startedBy, row.startedByManager]).sort()).toEqual([
      ['mine', 'manager', 'Coding Manager'],
      ['users', 'user', undefined],
    ]);
    expect(taskAttention('p', [run({ id: 'users', status: 'failed', finishedAt: '2026-10-31T11:00:00.000Z' })], NOW).map((item) => item.runId)).toEqual(['users']);
  });

  it('carries the runner, the resolved model, the effort and the cancel reason', () => {
    const [row] = snapshotTasks([run({ id: 'r', runner: 'claude', model: 'opus', modelIdentity: 'anthropic/claude-opus-5', reasoningEffort: 'max', status: 'cancelled', cancelReason: 'review only', cancelledBy: 'Coding Manager' })]);
    expect(row).toMatchObject({ runner: 'claude', model: 'anthropic/claude-opus-5', effort: 'max', cancelReason: 'review only', cancelledBy: 'Coding Manager' });
    expect(snapshotTasks([run({ id: 'r', model: 'opus' })])[0]?.model).toBe('opus');
  });

  it('names the pull request a task opened, else the one it declared', () => {
    const url = 'https://github.com/o/r/pull/42';
    expect(snapshotTasks([run({ id: 'a', pullRequestUrl: url })])[0]).toMatchObject({ prNumber: 42, prUrl: url });
    expect(snapshotTasks([run({ id: 'b', prRefs: [{ number: 7, origin: 'derived', at: NOW_ISO }, { number: 9, url: 'https://github.com/o/r/pull/9', origin: 'created', at: NOW_ISO }] })])[0]).toMatchObject({ prNumber: 9 });
    expect(snapshotTasks([run({ id: 'c', markerRefs: { pr: 12 } })])[0]).toMatchObject({ prNumber: 12 });
    const none = snapshotTasks([run({ id: 'd' })])[0];
    expect(none && 'prNumber' in none).toBe(false);
  });

  it('finds a task by an unambiguous prefix of eight or more characters', () => {
    const runs = [run({ id: '0123abcd-1' }), run({ id: '0123abcd-2' }), run({ id: 'feedbeef-1' })];
    expect(findRun(runs, 'feedbeef')?.id).toBe('feedbeef-1');
    expect(findRun(runs, '0123abcd')).toBeUndefined();
    expect(findRun(runs, 'feed')).toBeUndefined();
    expect(taskDetailRows(runs, 'feedbeef')?.task.runId).toBe('feedbeef-1');
  });
});

describe('taskAttention', () => {
  it('reports a finished task once it is unseen, so a promise to report it can be kept', () => {
    const now = Date.parse('2026-10-31T12:00:00.000Z');
    const finished = { id: 'r', title: 't', status: 'done', archived: false, finishedAt: '2026-10-31T11:00:00.000Z' } as never;
    expect(taskAttention('p', [finished], now).map((item) => item.kind)).toEqual(['task-finished']);
  });
});

describe('task-needs-you', () => {
  const at = '2026-10-31T11:00:00.000Z';
  const question = { requestId: 'q1', askedAt: at, questions: [{ question: 'Ship it?' }] } as RunRecord['attentionRequest'];
  const dispatch = { rootRunId: 'root', parentRunId: 'root' } as RunRecord['dispatch'];
  const needsYou = (record: RunRecord) => taskAttention('p', [record], NOW).filter((item) => item.kind === 'task-needs-you');

  it.each<[string, Partial<RunRecord>]>([
    ['a CEZ:ASK or gate node', { askParked: true, attentionRequest: question }],
    ['a native question', { attentionRequest: question }],
    ['a monitor handed back', { askParked: true }],
    ['a turn that ended', {}],
    ['a child that asked', { askParked: true, attentionRequest: question, dispatch }],
    ['a child over budget', { dispatch: { ...dispatch, overBudget: true } as RunRecord['dispatch'] }],
  ])('reports a live park on %s', (_name, over) => {
    expect(needsYou(run({ id: 'r', status: 'waiting', waitingSince: at, ...over }))).toMatchObject([{ since: at, runId: 'r' }]);
  });

  it('says what is being asked', () => {
    expect(needsYou(run({ id: 'r', status: 'waiting', waitingSince: at, attentionRequest: question }))[0]?.detail).toBe('Ship it?');
  });

  it('says it in one line, without the text below a --- line (#2477)', () => {
    const long = { requestId: 'q1', askedAt: at, questions: [{ question: 'Ship it?\nTests pass.\n---\nStep 1: background' }] } as RunRecord['attentionRequest'];
    expect(needsYou(run({ id: 'r', status: 'waiting', waitingSince: at, attentionRequest: long }))[0]?.detail).toBe('Ship it? Tests pass.');
  });

  it('reports a question whose session closed instead of filing it as a failure', () => {
    const closed = run({ id: 'r', status: 'failed', finishedAt: at, awaitingAnswerSince: at });
    expect(taskAttention('p', [closed], NOW).map((item) => item.kind)).toEqual(['task-needs-you']);
  });

  it('keeps one key for one wait, across checks and the session closing, and a new one for the next wait', () => {
    const live = run({ id: 'r', status: 'waiting', waitingSince: at, askParked: true });
    const [key] = needsYou(live).map((item) => item.key);
    expect(needsYou(live)[0]?.key).toBe(key);
    const closed = run({ id: 'r', status: 'failed', finishedAt: '2026-10-31T11:30:00.000Z', awaitingAnswerSince: '2026-10-31T11:30:00.000Z', waitingSince: at });
    expect(needsYou(closed)[0]?.key).toBe(key);
    expect(needsYou({ ...live, waitingSince: '2026-10-31T11:45:00.000Z' })[0]?.key).not.toBe(key);
  });

  // spec 2026-11-04-idle-closed-attention-state § Revision: an idle close is not news.
  it('an idle close neither adds attention nor changes the wait it already reported', () => {
    const live = run({ id: 'r', status: 'waiting', waitingSince: at, askParked: true });
    const parked = { ...live, idleClosedAt: '2026-10-31T11:30:00.000Z' };
    expect(taskAttention('p', [parked], NOW)).toEqual(taskAttention('p', [live], NOW));
    expect(taskEventOf('p', parked)).toEqual(taskEventOf('p', live));
  });

  it('an idle close settled `failed` (older records, dispatched children) is never a failure to report', () => {
    const legacy = run({ id: 'r', status: 'failed', finishedAt: at, idleClosedAt: at, error: 'the session closed after inactivity' });
    expect(taskAttention('p', [legacy], NOW)).toEqual([]);
    expect(taskEventOf('p', legacy)).toBeUndefined();
    expect(taskEventOf('p', { ...legacy, idleClosedAt: undefined })?.state).toBe('failed');
  });

  it('a record with no stamp still has a stable key', () => {
    const legacy = run({ id: 'r', status: 'waiting', askParked: true, startedAt: at });
    expect(taskAttention('p', [legacy], NOW + 60_000)[0]?.key).toBe(needsYou(legacy)[0]?.key);
  });

  it.each<[string, Partial<RunRecord>]>([
    ['monitoring its own work', { status: 'running', activity: 'monitoring', startedAt: '2026-10-31T11:59:00.000Z' }],
    ['queued', { status: 'queued' }],
    ['waiting on worktree scripts still at work', { status: 'waiting', worktreeLifecycle: { worktreeId: 'w', generation: 1, activeOperationId: 'op', state: 'running', phase: 'setup', needsAttention: false } as RunRecord['worktreeLifecycle'] }],
    ['archived', { status: 'waiting', archived: true }],
  ])('stays quiet about a run %s', (_name, over) => {
    expect(taskAttention('p', [run({ id: 'r', ...over })], NOW)).toEqual([]);
  });

  it('reports worktree recovery once per failure, with what to do about it', () => {
    const gate = { worktreeId: 'w', generation: 1, activeOperationId: 'op1', state: 'needs_attention', revision: 3, needsAttention: true } as RunRecord['worktreeLifecycle'];
    const blocked = run({ id: 'r', status: 'waiting', worktreeLifecycle: gate, dispatch });
    const [item] = taskAttention('p', [blocked], NOW);
    expect(item).toMatchObject({ kind: 'task-needs-you', key: 'task-needs-you:p:r:worktree:op1:3' });
    expect(item?.detail).toContain('Worktrees settings');
    // A retry reuses the operation: only its revision moves.
    const retried = { ...gate, revision: 5 } as RunRecord['worktreeLifecycle'];
    expect(taskAttention('p', [{ ...blocked, worktreeLifecycle: retried }], NOW)[0]?.key).not.toBe(item?.key);
  });

  it('a closed question held for worktree recovery is not filed as a failure', () => {
    const gate = { worktreeId: 'w', generation: 2, needsAttention: true } as RunRecord['worktreeLifecycle'];
    const held = taskAttention('p', [run({ id: 'r', status: 'failed', finishedAt: at, awaitingAnswerSince: at, worktreeLifecycle: gate })], NOW);
    expect(held.map((item) => item.kind)).toEqual(['task-needs-you']);
  });

  it('a finished task held for worktree recovery keeps its own outcome too', () => {
    const gate = { worktreeId: 'w', generation: 2, needsAttention: true } as RunRecord['worktreeLifecycle'];
    const kept = taskAttention('p', [run({ id: 'r', status: 'done', finishedAt: at, worktreeLifecycle: gate })], NOW);
    expect(kept.map((item) => [item.kind, item.key])).toEqual([
      ['task-needs-you', 'task-needs-you:p:r:worktree:w:2'],
      ['task-finished', `task-finished:p:r:${at}`],
    ]);
  });
});

describe('buildSnapshot', () => {
  it('a missing PR status blinds the project, so the check keeps its keys', async () => {
    const source = { id: 'p', name: 'p', root: '/p', available: true, runs: () => [], automationFailures: () => [] } as unknown as ManagerProjectSource;
    const github = {
      list: async () => ({ available: true as const, prs: [{ number: 12, title: 't', author: 'a', url: 'u' }] }),
      refStatus: async () => ({ available: false as const, reason: 'offline' }),
    } as never;
    const blip = await buildSnapshot([source], github, 0);
    expect(gateAttention(blip, { 'pr-ready:p:12': 'then' }).kept).toEqual({ 'pr-ready:p:12': 'then' });
  });
});

describe('gateAttention', () => {
  const snapshot = (keys: string[], blind?: string): ManagerSnapshot => ({
    generatedAt: '',
    projects: blind ? [{ projectId: blind, name: blind, available: true, prsUnavailable: 'offline', tasks: [], prs: [] }] : [],
    attention: keys.map((key) => ({ key, kind: 'pr-ready', projectId: 'p', title: key })),
  });

  it('passes only unreported keys', () => {
    const { fresh } = gateAttention(snapshot(['a', 'b']), { a: 'then' });
    expect(fresh.map((item) => item.key)).toEqual(['b']);
  });

  it('reports one wait once, and the next wait on the same run again', () => {
    const at = (waitingSince: string): ManagerSnapshot => ({
      generatedAt: '',
      projects: [],
      attention: taskAttention('p', [run({ id: 'r', status: 'waiting', waitingSince })], NOW),
    });
    const first = at('2026-10-31T11:00:00.000Z');
    expect(gateAttention(first, {}).fresh).toHaveLength(1);
    const reported = Object.fromEntries(first.attention.map((item) => [item.key, 'then']));
    expect(gateAttention(first, reported).fresh).toEqual([]);
    expect(gateAttention(at('2026-10-31T11:30:00.000Z'), reported).fresh).toHaveLength(1);
  });

  it('forgets a key that went away, so a second occurrence is news again', () => {
    expect(gateAttention(snapshot([]), { 'pr-ready:p:1': 'then' }).kept).toEqual({});
  });

  it('keeps PR keys of a project it could not read, so an outage does not re-report them', () => {
    const { kept } = gateAttention(snapshot([], 'p'), { 'pr-ready:p:1': 'then', 'task-failed:p:r:t': 'then' });
    expect(Object.keys(kept)).toEqual(['pr-ready:p:1']);
  });
});

describe('buildSnapshot', () => {
  const source = (over: Partial<ManagerProjectSource> = {}): ManagerProjectSource => ({
    id: 'p', name: 'p', root: '/p', available: true, runs: () => [], automationFailures: () => [], ...over,
  });
  const empty: GithubData = { available: true, issues: [], prs: [] };

  it('degrades: GitHub unavailable still reports tasks, a missing folder reports nothing', async () => {
    const github = { list: async (): Promise<GithubData> => ({ ...empty, available: false, reason: 'no gh' }), refStatus: async () => { throw new Error('not reached'); } };
    const snapshot = await buildSnapshot(
      [source({ runs: () => [run({ id: 'r1' })] }), source({ id: 'gone', available: false })],
      github,
      NOW,
    );
    expect(snapshot.projects[0]).toMatchObject({ prsUnavailable: 'no gh', tasks: [{ runId: 'r1' }] });
    expect(snapshot.projects[1]).toMatchObject({ projectId: 'gone', available: false });
  });

  it('a throwing forge call is a degraded project, never a failed snapshot', async () => {
    const github = { list: async (): Promise<GithubData> => { throw new Error('boom'); }, refStatus: async () => { throw new Error('boom'); } };
    expect((await buildSnapshot([source()], github, NOW)).projects[0]?.prsUnavailable).toBe('boom');
  });

  it('absent conflict data is unknown, not mergeable', async () => {
    const pr = { kind: 'pr' as const, number: 7, title: 't', author: 'a', createdAt: '', labels: [], url: 'u', comments: 0 };
    const github = {
      list: async (): Promise<GithubData> => ({ ...empty, prs: [pr] }),
      refStatus: async () => ({ available: true as const, prs: { 7: 'ready' as const }, issues: {}, recheckAfterMs: null }),
    };
    const snapshot = await buildSnapshot([source()], github, NOW);
    expect(snapshot.projects[0]?.prs[0]?.mergeable).toBeUndefined();
    expect(snapshot.attention.map((item) => item.kind)).toEqual(['pr-ready']);
  });

  it('turns an erroring automation into a key that moves with the failure', async () => {
    const github = { list: async () => empty, refStatus: async () => { throw new Error('not reached'); } };
    const snapshot = await buildSnapshot([source({ automationFailures: () => [{ id: 'a', name: 'nightly', at: 't1', reason: 'x' }] })], github, NOW);
    expect(snapshot.attention[0]).toMatchObject({ key: 'automation-failing:p:a:t1', kind: 'automation-failing', detail: 'x' });
  });
});

describe('openTaskAskId (Questions inbox spec)', () => {
  const ask = (requestId: string, over: Record<string, unknown> = {}) => ({ requestId, askedAt: NOW_ISO, questions: [], ...over });
  it("names a waiting task's newest open question: its card id, else its requestId, else the Guard's", () => {
    expect(openTaskAskId(run({ id: 'a', asks: [ask('r1', { cardId: 'base' }), ask('r2', { closed: { reason: 'answered', at: NOW_ISO } })] } as never))).toBe('base');
    expect(openTaskAskId(run({ id: 'b', asks: [ask('r1')] } as never))).toBe('r1');
    expect(openTaskAskId(run({ id: 'c', asks: [{ bogus: true }], dispatch: { pendingAsk: { requestId: 'guard', questions: [], askedAt: NOW_ISO } } } as never))).toBe('guard');
    expect(openTaskAskId(run({ id: 'd' }))).toBeUndefined();
  });
});
