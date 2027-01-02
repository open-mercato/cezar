import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BRIEF_CHANGE_LIMIT,
  BRIEF_FACT_LIMIT,
  BRIEF_RETENTION_MS,
  BRIEF_RUN_LIMIT,
  briefRunsResponseSchema,
  goalSchema,
  managerSchema,
  nowRunsResponseSchema,
  runReferenceResponseSchema,
  type RunIndexEntry,
  type ManagerMessage,
} from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { readCachedPrStatus } from './forge/github.ts';
import { newViewRunRoutes } from './new-view-run-routes.ts';

vi.mock(import('./forge/github.ts'), async (original) => ({ ...await original(), readCachedPrStatus: vi.fn() }));
const snapshot = '2026-12-03T12:00:00.000Z';
beforeEach(() => { vi.spyOn(Date, 'now').mockReturnValue(Date.parse(snapshot)); });
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(readCachedPrStatus).mockReset();
});

const at = '2026-12-03T08:00:00.000Z';
const prior = '2026-12-02T08:00:00.000Z';
const after = '2026-12-03T09:00:00.000Z';
const mergedUrl = 'https://github.com/example/local/pull/52';
const run = (id: string, extra: Partial<RunRecord> = {}): RunRecord => ({
  id, title: id, workflow: 'quick-task', createdAt: at, status: 'done', archived: false, steps: [],
  ...extra,
} as RunRecord);

function setup(dataDir?: string, externalDataDir?: string) {
  const local = vi.fn(() => [
    run('same', { prNumber: 42, pullRequestUrl: 'https://github.com/example/local/pull/42' }),
    run('archived', { archived: true }),
    run('old', { createdAt: prior }),
    run('merged', {
      createdAt: prior, finishedAt: prior, prNumber: 52, pullRequestUrl: mergedUrl,
      prEnded: { number: 52, state: 'merged', at },
    }),
    run('same-merge', {
      createdAt: prior, finishedAt: after, prNumber: 52, pullRequestUrl: `${mergedUrl}/?from=brief`,
      prEnded: { number: 52, state: 'merged', at: after },
    }),
    run('reviewed-existing', {
      createdAt: prior, finishedAt: prior, referencedPullRequestUrl: 'https://github.com/example/local/pull/71',
      workflow: 'review-pr', prEnded: { number: 71, state: 'merged', at: after },
    }),
    run('other-workspace-landing', {
      startedByManager: { id: 'foreign-workspace', name: 'Other workspace' },
      createdAt: prior, landing: { status: 'landed', at: after },
    }),
    run('pending-pr', { status: 'review', pullRequestUrl: 'https://github.com/example/local/pull/53' }),
    run('in-place', { createdAt: prior, landing: { status: 'landed', at } } as Partial<RunRecord>),
    run('auth', { status: 'waiting', titleSummary: 'Sign in', parked: { kind: 'auth', provider: 'codex', profileId: 'work', at } }),
    run('parked-but-archived', { status: 'waiting', archived: true, parked: { kind: 'auth', provider: 'codex', profileId: 'work', at } }),
    ...(dataDir ? [run('sweep', { createdAt: prior, finishedAt: after })] : []),
    ...Array.from({ length: BRIEF_RUN_LIMIT }, (_, n) => run(`candidate-${n}`)),
  ]);
  const external = vi.fn(() => [run('same', { prNumber: 42 }), run('followed')]);
  const unrelated = vi.fn(() => [run('same', { prNumber: 42 })]);
  const manager = managerSchema.parse({
    id: 'manager', name: 'Manager', projects: ['local'], instructions: '', avatar: 0,
    cronMinutes: 0, createdAt: at, updatedAt: at,
    jobs: [
      { id: 'failed', name: 'Failed job', prompt: 'Check the repo', everyMinutes: 5, enabled: true },
      { id: 'recovered', name: 'Recovered job', prompt: 'Check the repo', everyMinutes: 5, enabled: true },
      { id: 'disabled', name: 'Disabled job', prompt: 'Check the repo', everyMinutes: 5, enabled: false },
    ],
  });
  const jobResult = (jobName: string, seq: number, error?: string): Extract<ManagerMessage, { kind: 'assistant' }> => ({
    kind: 'assistant', id: String(seq), at, seq, text: error ?? 'Passed',
    turn: 'job', jobName, streaming: false, commands: [], ...(error ? { error } : {}),
  });
  const goal = goalSchema.parse({
    id: 'goal', managerId: manager.id, title: 'Ship the change', kind: 'once', status: 'active', createdAt: at, updatedAt: at,
    taskRefs: ['same', 'old', 'same-merge', ...(dataDir ? ['sweep'] : [])].map((runId) => ({ projectId: 'local', runId, linkedAt: prior })),
    routineRefs: [
      { kind: 'manager-job', jobId: 'disabled', linkedAt: prior },
      ...(dataDir ? [{ kind: 'automation', projectId: 'local', automationId: 'sweep-job', linkedAt: prior }] : []),
    ],
  });
  const app = newViewRunRoutes({
    projects: async () => [
      { id: 'local', runs: local, ...(dataDir ? { dataDir } : {}) },
      { id: 'external', runs: external, ...(externalDataDir ? { dataDir: externalDataDir } : {}) },
      { id: 'unrelated', runs: unrelated },
    ].map((project) => ({ ...project, name: project.id, root: '/tmp', available: true, automationFailures: () => [] })),
    requireManagers: async (_c, next) => { await next(); },
    manager: (id) => id === manager.id ? manager : undefined,
    managers: () => [manager],
    messages: () => [
      jobResult('Failed job', 1, 'Check failed'),
      jobResult('Recovered job', 2, 'Check failed'),
      jobResult('Recovered job', 3),
      jobResult('Disabled job', 4, 'Check failed'),
      { ...jobResult('Disabled job', 5), kind: 'assistant', resumeAt: after },
    ],
    goalMessages: () => [
      ...Array.from({ length: 110 }, (_, i) => ({ ...jobResult('Disabled job', i + 10), at: '2026-12-03T07:30:00.000Z' })),
      {
        ...jobResult('Disabled job', 123), kind: 'assistant', turn: 'job', jobName: 'Disabled job',
        text: '', commands: [], streaming: false, askAnswer: 'Here',
        ask: { questions: [{ header: 'Scope', question: 'Where next?', options: [{ label: 'Here' }, { label: 'Later' }] }] },
      },
      ...[120, 121, 122].map((seq): ManagerMessage => ({
        kind: 'assistant', id: String(seq), at, seq, turn: 'chat', streaming: false, text: '', commands: [],
        ask: { id: seq === 122 ? 'answered' : 'go', questions: [{ header: 'Go', question: 'Ship the\nchange?\n---\nThe sample checks passed.', options: [{ label: 'Yes' }, { label: 'No' }] }] },
        ...(seq === 122 ? { askAnswer: 'Yes' } : {}),
      })),
    ],
    goals: () => [goal],
    followed: () => ['external/followed'],
    tidy: () => undefined,
    indexEntry: (projectId, { id, title, createdAt, status, workflow, archived }) =>
      ({ projectId, id, title, createdAt, lastActivityAt: createdAt, status, workflow, archived } satisfies RunIndexEntry),
  });
  return { app, local, external, unrelated, manager, goal };
}

describe('new-view run reads', () => {
  it('only returns sign-in blockers and enabled routines whose last check failed for Now', async () => {
    const { app } = setup();
    const res = await app.request('/workspace/new-view/now-runs');
    expect(res.status).toBe(200);
    expect(nowRunsResponseSchema.strict().parse(await res.json())).toEqual({
      failingRoutines: [{ managerId: 'manager', id: 'job:failed', name: 'Failed job', at, summary: 'Check failed' }],
      signIns: [{ projectId: 'local', id: 'auth', title: 'Sign in', provider: 'codex', profileId: 'work' }],
    });
  });

  it('projects scoped landings, followed work and routine outcomes with totals beyond the cap', async () => {
    const { app, external, unrelated } = setup();
    const res = await app.request('/workspace/managers/manager/brief-runs?since=2026-12-03T00:00:00.000Z');
    expect(res.status).toBe(200);
    const brief = briefRunsResponseSchema.strict().parse(await res.json());
    expect(brief.candidates).toHaveLength(BRIEF_RUN_LIMIT);
    expect(brief.candidates.every((candidate) => candidate.id !== 'archived' && (candidate.projectId === 'local' || candidate.id === 'followed'))).toBe(true);
    expect(brief.changes).toHaveLength(BRIEF_CHANGE_LIMIT);
    expect(brief.newFacts).toHaveLength(116);
    expect(brief.changes).toEqual(expect.arrayContaining([
      { kind: 'task', projectId: 'local', runId: 'same', goalId: 'goal', goalTitle: 'Ship the change', title: 'same', at, taskState: 'done' },
      { kind: 'task', projectId: 'local', runId: 'same-merge', goalId: 'goal', goalTitle: 'Ship the change', title: 'same-merge', at, taskState: 'landed', prNumber: 52, prUrl: mergedUrl },
      { kind: 'task', projectId: 'local', runId: 'in-place', title: 'in-place', at, taskState: 'landed' },
      { kind: 'task', projectId: 'external', runId: 'followed', title: 'followed', at, taskState: 'done' },
      expect.objectContaining({ kind: 'routine', runId: '4', goalId: null, destination: {
        kind: 'message', label: 'Posted in Manager', managerId: 'manager', messageId: '4',
      } }),
      expect.objectContaining({ kind: 'routine', routineId: 'job:disabled', goalId: 'goal', goalTitle: 'Ship the change', outcome: 'done' }),
    ]));
    expect(brief.changes.some((change) => ['pending-pr', 'reviewed-existing', 'other-workspace-landing', 'merged', '5', '123'].includes(change.runId))).toBe(false);
    expect(brief.changeCounts).toEqual({ done: 2, landed: 2, routine: 114, failed: 0, in_progress: 0, waiting_on_you: 0 });
    expect(brief.enabledRoutineCount).toBe(2);
    expect(brief.goalDecisionCount).toBe(1);
    expect(brief.goalDecisions).toEqual([{ goalId: 'goal', goalTitle: 'Ship the change', messageId: '121', title: 'Ship the change?', at }]);
    expect(brief.failedRoutineCount).toBe(1);
    expect(brief.failedRoutines).toEqual([expect.objectContaining({ routineId: 'job:failed', summary: 'Check failed', canRerun: true })]);
    expect(external).toHaveBeenCalledOnce();
    expect(unrelated).not.toHaveBeenCalled();
    expect((await app.request('/workspace/managers/manager/brief-runs?since=invalid')).status).toBe(400);
    const seen = await app.request(`/workspace/managers/manager/brief-runs?since=${at}`);
    const marked = briefRunsResponseSchema.parse(await seen.json());
    expect(marked.changes).toEqual([]);
    expect(marked.failedRoutines).toHaveLength(1);
  });

  it('keeps a late cached merge at its true time and shows it until that fact is acknowledged', async () => {
    const { app, local, external } = setup();
    const since = '2026-12-03T00:00:00.000Z';
    const readAt = '2026-12-03T10:03:00.000Z';
    const mergedAt = '2026-12-03T10:00:00.000Z';
    const finishedAt = '2026-12-03T10:02:00.000Z';
    const prUrl = 'https://github.com/example/local/pull/81';
    const olderPr = run('older-cache', { createdAt: '2026-09-01T08:00:00.000Z', pullRequestUrl: prUrl, finishedAt: '2026-09-02T08:00:00.000Z' });
    const ongoing = run('ongoing', { status: 'running', createdAt: prior, startedAt: at });
    local.mockReturnValue([olderPr, ongoing]);
    external.mockReturnValue([run('followed', { finishedAt })]);
    const path = '/workspace/managers/manager/brief-runs';
    const select = async (tasksSeenThrough: string, seenFacts: string[]) => {
      const res = await app.request(path, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ since, tasksSeenThrough, seenFacts }),
      });
      expect(res.status).toBe(200);
      return briefRunsResponseSchema.strict().parse(await res.json());
    };

    vi.mocked(Date.now).mockReturnValue(Date.parse(readAt));
    const initially = briefRunsResponseSchema.parse(await (await app.request(`${path}?since=${since}`)).json());
    expect(initially.changes[0]).toMatchObject({ runId: 'followed', at: finishedAt });
    expect(initially.changes.some((change) => change.runId === 'older-cache')).toBe(false);
    const seenFacts = initially.newFacts.map(({ id }) => id);
    expect((await select(initially.asOf, seenFacts)).changes).toEqual([]);

    vi.mocked(readCachedPrStatus).mockImplementation((_root, number) => number === 81
      ? { status: 'merged', endedAt: mergedAt, checkedAt: Date.parse('2026-12-03T10:05:00.000Z') }
      : undefined);
    vi.mocked(Date.now).mockReturnValue(Date.parse(snapshot));
    const late = await select(initially.asOf, seenFacts);
    expect(late.changes).toEqual([expect.objectContaining({ runId: 'older-cache', taskState: 'landed', at: mergedAt, prUrl })]);
    expect(late.newFacts).toEqual([{ id: expect.any(String), at: mergedAt }]);
    expect((await select(late.asOf, [...seenFacts, ...late.newFacts.map(({ id }) => id)])).changes).toEqual([]);
    const separateRead = briefRunsResponseSchema.parse(await (await app.request(`${path}?since=${since}`)).json());
    expect(separateRead.changes).toContainEqual(expect.objectContaining({ runId: 'older-cache', taskState: 'landed' }));
  });

  it('uses the fetched server watermark when a task changes before a skewed browser clicks', async () => {
    const { app, local, external } = setup();
    const since = '2026-12-03T00:00:00.000Z';
    const path = '/workspace/managers/manager/brief-runs';
    local.mockReturnValue([]);
    external.mockReturnValue([run('followed', { status: 'running', startedAt: at })]);
    const before = briefRunsResponseSchema.parse(await (await app.request(`${path}?since=${since}`)).json());
    expect(before.asOf).toBe(snapshot);
    expect(before.changes).toContainEqual(expect.objectContaining({ runId: 'followed', taskState: 'in_progress' }));

    const finishedAt = '2026-12-03T12:03:00.000Z';
    external.mockReturnValue([run('followed', { status: 'done', finishedAt })]);
    vi.mocked(Date.now).mockReturnValue(Date.parse('2026-12-03T12:05:00.000Z'));
    const res = await app.request(path, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ since: before.since, tasksSeenThrough: before.asOf, seenAt: '2026-12-04T12:05:00.000Z',
        seenFacts: before.newFacts.map(({ id }) => id) }),
    });
    expect(res.status).toBe(200);
    expect(briefRunsResponseSchema.parse(await res.json()).changes).toEqual([
      expect.objectContaining({ runId: 'followed', taskState: 'done', at: finishedAt }),
    ]);
  });

  it('bounds facts and advances the effective history floor for old cursors and bursts', async () => {
    const { app, local, external } = setup();
    const path = '/workspace/managers/manager/brief-runs';
    const since = '2026-09-01T00:00:00.000Z';
    const now = Date.parse(snapshot);
    const floor = new Date(now - BRIEF_RETENTION_MS).toISOString();
    const old = run('expired', { createdAt: prior, landing: { status: 'landed', at: prior } });
    const serverTime = '2026-12-20T12:00:00.000Z';
    vi.mocked(Date.now).mockReturnValue(Date.parse(serverTime));
    external.mockReturnValue([]);
    local.mockReturnValue([old]);
    const filtered = briefRunsResponseSchema.parse(await (await app.request(`${path}?since=${since}`)).json());
    expect(filtered.since).toBe(new Date(Date.parse(serverTime) - BRIEF_RETENTION_MS).toISOString());
    expect(filtered.changes).toEqual([]);
    expect(filtered.newFacts).toEqual([]);
    expect(filtered.failedRoutines).toEqual([expect.objectContaining({ routineId: 'job:failed', at })]);

    vi.mocked(Date.now).mockReturnValue(now);
    const landed = Array.from({ length: BRIEF_FACT_LIMIT + 1 }, (_, index) => run(`landing-${index}`, {
      createdAt: floor, landing: { status: 'landed', at: new Date(now - index).toISOString() },
    }));
    // Omit job activity in this sub-window, leaving exactly one fact past capacity.
    local.mockReturnValue(landed);
    const recent = '2026-12-03T11:00:00.000Z';
    const burst = briefRunsResponseSchema.parse(await (await app.request(`${path}?since=${recent}`)).json());
    expect(burst.since).toBe(landed.at(-1)?.landing?.at);
    expect(burst.changes).toHaveLength(BRIEF_CHANGE_LIMIT);
    expect(burst.newFacts).toHaveLength(BRIEF_FACT_LIMIT);
    const select = (seenFacts: string[]) => app.request(path, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ since: burst.since, tasksSeenThrough: burst.asOf, seenFacts }),
    });
    const ids = burst.newFacts.map(({ id }) => id);
    expect((await select([...ids, 'x'.repeat(22)])).status).toBe(400);
    expect(briefRunsResponseSchema.parse(await (await select(ids)).json()).changes).toEqual([]);
  });

  it('ignores running-step chatter and reports a new wait alongside the original landing', async () => {
    const { app, local, external } = setup();
    const tasksSeenThrough = '2026-12-03T08:30:00.000Z';
    const since = '2026-12-03T00:00:00.000Z';
    const step: RunRecord['steps'][number] = {
      id: 'check', name: 'Check the fixtures', kind: 'check', status: 'running', startedAt: after, iterations: 1, tokensUsed: 0,
    };
    const owner = { id: 'manager', name: 'Manager' };
    const active = run('active', { status: 'running', startedByManager: owner, startedAt: at, steps: [step] });
    const landed = run('landed-and-continued', {
      createdAt: prior, startedAt: prior, startedByManager: owner,
      landing: { status: 'landed', at }, status: 'waiting', waitingSince: after,
    });
    local.mockReturnValue([active, landed]);
    external.mockReturnValue([]);
    const path = '/workspace/managers/manager/brief-runs';
    const initial = briefRunsResponseSchema.parse(await (await app.request(`${path}?since=${since}`)).json());
    expect(initial.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ runId: 'active', taskState: 'in_progress', at }),
      expect.objectContaining({ runId: 'landed-and-continued', taskState: 'landed', at }),
      expect.objectContaining({ runId: 'landed-and-continued', taskState: 'waiting_on_you', at: after }),
    ]));
    const res = await app.request(path, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ since, tasksSeenThrough, seenFacts: initial.newFacts.map(({ id }) => id) }),
    });
    expect(briefRunsResponseSchema.parse(await res.json()).changes).toEqual([
      expect.objectContaining({ runId: 'landed-and-continued', taskState: 'waiting_on_you', at: after }),
    ]);
  });

  it('uses the automation task finish, deduplicates receipts, and leaves launch-only and foreign reports out of the brief', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'cez-brief-'));
    try {
      const automations = ['sweep-job', 'foreign-job'].map((id) => ({
        id, name: id, enabled: true, kind: 'schedule', revision: 1, createdAt: prior, updatedAt: prior,
        schedule: { type: 'daily', hour: 2, minute: 0 },
        task: { workflow: 'quick-task', prompt: 'Check the fixtures' },
        ...(id === 'foreign-job' ? { report: { managerId: 'foreign-workspace', mode: 'post-result' } } : {}),
      }));
      writeFileSync(join(dataDir, 'automations.json'), JSON.stringify({ version: 1, automations }));
      const logs = [
        { seq: 1, automationId: 'sweep-job', result: 'launched', runId: 'sweep' },
        { seq: 2, automationId: 'sweep-job', result: 'launched', runId: 'sweep' },
        { seq: 3, automationId: 'sweep-job', result: 'launched', runId: 'never-recorded' },
        { seq: 4, automationId: 'foreign-job', result: 'failed', reason: 'Failed in another workspace' },
      ].map((log) => JSON.stringify({ ...log, ts: at, revision: 1 }));
      writeFileSync(join(dataDir, 'automation-log.ndjson'), logs.join('\n'));

      const { app } = setup(dataDir);
      const res = await app.request(`/workspace/managers/manager/brief-runs?since=${at}`);
      expect(res.status).toBe(200);
      const brief = briefRunsResponseSchema.strict().parse(await res.json());
      expect(brief.changes).toEqual([expect.objectContaining({
        kind: 'routine', name: 'sweep-job', outcome: 'done', at: after, goalTitle: 'Ship the change',
        destination: expect.objectContaining({ kind: 'task', projectId: 'local', runId: 'sweep', goalId: 'goal' }),
      })]);
      expect(brief.changeCounts).toEqual({ done: 0, landed: 0, routine: 1, failed: 0, in_progress: 0, waiting_on_you: 0 });
      const before = await app.request(`/workspace/managers/manager/brief-runs?since=${prior}`);
      const history = briefRunsResponseSchema.parse(await before.json());
      expect(history.changes.some((row) => row.kind === 'routine' && (row.name === 'foreign-job' || row.runId === 'run:never-recorded'))).toBe(false);
      expect(history.changeCounts.routine).toBe(115);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('keeps linked routine context and safe event URLs for verified outcomes outside workspace connections', async () => {
    const localDir = mkdtempSync(join(tmpdir(), 'cez-brief-'));
    const externalDir = mkdtempSync(join(tmpdir(), 'cez-brief-'));
    try {
      const { app, manager, goal, local, external, unrelated } = setup(localDir, externalDir);
      manager.access = 'read';
      goal.routineRefs.push(
        { kind: 'automation', projectId: 'local', automationId: 'dispatch', linkedAt: prior },
        { kind: 'automation', projectId: 'external', automationId: 'checks', linkedAt: prior },
      );
      const definition = (id: string) => ({
        id, name: id, enabled: true, kind: 'github', revision: 1, createdAt: prior, updatedAt: prior,
        events: ['pull_request.opened', 'issue.opened'], intervalSeconds: 300, filters: { lookbackDays: 2, maxRecords: 20 },
        task: { workflow: 'quick-task', prompt: 'Check the fixtures' },
      });
      const prUrl = 'https://github.example.com/paper/source/pull/42';
      const issueUrl = 'https://github.example.com/paper/source/issues/17';
      const writeAutomation = (dir: string, ids: string[], logs: object[]) => {
        writeFileSync(join(dir, 'automations.json'), JSON.stringify({ version: 1, automations: ids.map(definition) }));
        writeFileSync(join(dir, 'automation-log.ndjson'), logs.map((log, i) => JSON.stringify({
          seq: i + 1, ts: at, revision: 1, ...log,
        })).join('\n'));
      };
      writeAutomation(localDir, ['dispatch'], [
        { automationId: 'dispatch', result: 'launched', runId: 'dispatch-task', receiptId: 'dispatch-receipt', event: 'pull_request.opened', githubNumber: 42, githubUrl: prUrl },
        { automationId: 'dispatch', result: 'failed', event: 'issue.opened', githubNumber: 1, githubUrl: 'https://alice:secret@example.com/issues/1' },
        { automationId: 'dispatch', result: 'launched', runId: 'unverified', receiptId: 'missing-receipt' },
      ]);
      writeAutomation(externalDir, ['checks', 'unrelated'], [
        { automationId: 'checks', result: 'launched', runId: 'check-issue', event: 'issue.opened', githubNumber: 17, githubUrl: issueUrl },
        { automationId: 'checks', result: 'failed', event: 'issue.opened', githubNumber: 18, githubUrl: 'data:text/plain,unsafe' },
        { automationId: 'unrelated', result: 'failed', reason: 'Unrelated error' },
      ]);
      local.mockReturnValue([]);
      external.mockReturnValue([
        run('dispatch-task', { finishedAt: after, automation: {
          automationId: 'dispatch', automationRevision: 1, receiptId: 'dispatch-receipt', event: 'pull_request.opened', githubUrl: prUrl,
        } }),
        run('check-issue', { finishedAt: after }),
        run('unverified', { finishedAt: after }),
        run('unrelated-task', { startedByManager: { id: 'manager', name: 'Manager' }, finishedAt: after }),
      ]);
      unrelated.mockReturnValue([run('dispatch-task', { finishedAt: after, automation: {
        automationId: 'dispatch', automationRevision: 1, receiptId: 'another-receipt', event: 'pull_request.opened', githubUrl: prUrl,
      } })]);

      const res = await app.request(`/workspace/managers/manager/brief-runs?since=2026-12-03T07:59:00.000Z`);
      expect(res.status).toBe(200);
      const brief = briefRunsResponseSchema.strict().parse(await res.json());
      const automations = brief.changes.filter((change) => change.kind === 'routine')
        .filter((change) => !change.routineId.startsWith('job:'));
      expect(automations).toHaveLength(4);
      expect(automations).toEqual(expect.arrayContaining([
        expect.objectContaining({
          name: 'dispatch', runId: 'run:dispatch-task', goalId: goal.id, outcome: 'done', at: after,
          destination: expect.objectContaining({ kind: 'task', projectId: 'external', runId: 'dispatch-task', goalId: goal.id }),
          subject: { kind: 'pr', label: '#42', url: prUrl },
        }),
        expect.objectContaining({
          name: 'checks', runId: 'run:check-issue', goalId: goal.id, outcome: 'done', at: after,
          destination: expect.objectContaining({ kind: 'task', projectId: 'external', runId: 'check-issue', goalId: goal.id }),
          subject: { kind: 'issue', label: '#17', url: issueUrl },
        }),
      ]));
      expect(automations.filter((row) => row.outcome === 'failed').every((row) => !row.destination.url && !row.subject)).toBe(true);
      expect(brief.candidates).toEqual([]);
      expect(brief.changes.some((change) => change.kind === 'task')).toBe(false);
    } finally {
      rmSync(localDir, { recursive: true, force: true });
      rmSync(externalDir, { recursive: true, force: true });
    }
  });

  it('reads one project for an exact run or a PR', async () => {
    const { app, local, external, unrelated } = setup();
    for (const selector of ['runId=same', 'pr=42']) {
      const res = await app.request(`/workspace/new-view/run-reference?projectId=external&${selector}`);
      expect(res.status).toBe(200);
      const data = runReferenceResponseSchema.strict().parse(await res.json());
      expect(data.runs.map((entry) => [entry.projectId, entry.id])).toEqual([['external', 'same']]);
    }
    expect(local).not.toHaveBeenCalled();
    expect(external).toHaveBeenCalledTimes(2);
    expect(unrelated).not.toHaveBeenCalled();
    expect((await app.request('/workspace/new-view/run-reference?projectId=external&runId=same&pr=42')).status).toBe(400);
  });
});
