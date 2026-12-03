import { describe, expect, it, vi } from 'vitest';

import {
  BRIEF_CHANGE_LIMIT,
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
import { newViewRunRoutes } from './new-view-run-routes.ts';

const at = '2026-12-03T08:00:00.000Z';
const prior = '2026-12-02T08:00:00.000Z';
const run = (id: string, extra: Partial<RunRecord> = {}): RunRecord => ({
  id, title: id, workflow: 'quick-task', createdAt: at, status: 'done', archived: false, steps: [],
  ...extra,
} as RunRecord);

function setup() {
  const local = vi.fn(() => [
    run('same', { prNumber: 42, pullRequestUrl: 'https://github.com/example/local/pull/42' }),
    run('archived', { archived: true }),
    run('old', { createdAt: prior }),
    run('merged', {
      createdAt: prior, finishedAt: prior, prNumber: 52, pullRequestUrl: 'https://github.com/example/local/pull/52',
      prEnded: { number: 52, state: 'merged', at },
    }),
    run('pending-pr', { status: 'review', pullRequestUrl: 'https://github.com/example/local/pull/53' }),
    run('in-place', { createdAt: prior, landing: { status: 'landed', at } } as Partial<RunRecord>),
    run('auth', { status: 'waiting', titleSummary: 'Sign in', parked: { kind: 'auth', provider: 'codex', profileId: 'work', at } }),
    run('parked-but-archived', { status: 'waiting', archived: true, parked: { kind: 'auth', provider: 'codex', profileId: 'work', at } }),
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
  const jobResult = (jobName: string, seq: number, error?: string): ManagerMessage => ({
    kind: 'assistant', id: String(seq), at, seq, text: error ?? 'Passed',
    turn: 'job', jobName, streaming: false, commands: [], ...(error ? { error } : {}),
  });
  const goal = goalSchema.parse({
    id: 'goal', managerId: manager.id, title: 'Ship the change', kind: 'once', status: 'active', createdAt: at, updatedAt: at,
    taskRefs: ['same', 'old'].map((runId) => ({ projectId: 'local', runId, linkedAt: prior })),
    routineRefs: [{ kind: 'manager-job', jobId: 'disabled', linkedAt: prior }],
  });
  const app = newViewRunRoutes({
    projects: async () => [
      { id: 'local', runs: local },
      { id: 'external', runs: external },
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
    ],
    goalMessages: () => [
      ...Array.from({ length: 110 }, (_, i) => jobResult('Disabled job', i + 10)),
      ...[120, 121, 122].map((seq): ManagerMessage => ({
        kind: 'assistant', id: String(seq), at, seq, turn: 'chat', streaming: false, text: '', commands: [],
        ask: { id: seq === 122 ? 'answered' : 'go', questions: [{ header: 'Go', question: 'Ship the change?', options: [{ label: 'Yes' }, { label: 'No' }] }] },
        ...(seq === 122 ? { askAnswer: 'Yes' } : {}),
      })),
    ],
    goals: () => [goal],
    followed: () => ['external/followed'],
    tidy: () => undefined,
    indexEntry: (projectId, { id, title, createdAt, status, workflow, archived }) =>
      ({ projectId, id, title, createdAt, lastActivityAt: createdAt, status, workflow, archived } satisfies RunIndexEntry),
  });
  return { app, local, external, unrelated };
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
    expect(brief.changes).toEqual(expect.arrayContaining([
      { kind: 'task', projectId: 'local', runId: 'same', goalId: 'goal', goalTitle: 'Ship the change', title: 'same', at, taskState: 'done' },
      { kind: 'task', projectId: 'local', runId: 'merged', title: 'merged', at, taskState: 'landed', prNumber: 52 },
      { kind: 'task', projectId: 'local', runId: 'in-place', title: 'in-place', at, taskState: 'landed' },
      { kind: 'task', projectId: 'external', runId: 'followed', title: 'followed', at, taskState: 'done' },
      expect.objectContaining({ kind: 'routine', routineId: 'job:disabled', goalId: 'goal', outcome: 'done' }),
    ]));
    expect(brief.changes.some((change) => change.runId === 'pending-pr')).toBe(false);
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
    const after = briefRunsResponseSchema.parse(await seen.json());
    expect(after.changes).toEqual([]);
    expect(after.failedRoutines).toHaveLength(1);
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
