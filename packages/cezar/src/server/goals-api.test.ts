import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatMessageLocationSchema, GOAL_CHECKLIST_REMOVED, goalDetailResponseSchema, goalListResponseSchema, goalReviewReceiptResponseSchema, MANAGER_TURN_TOKEN_HEADER, type Manager, type ManagerMessage } from '@open-mercato/cezar-contract';
import type { AgentRunner, AgentRunSpec } from '../core/agent-runner.ts';
import { ManagerEngine } from '../managers/engine.ts';
import { GoalsStore } from '../managers/goals-store.ts';
import { ManagerStore } from '../managers/store.ts';
import { createReviewPublishReceipts, type ReviewPublishDeps } from '../managers/review-publish-receipts.ts';
import type { RunRecord } from '../runs/store.ts';
import { relayDeviceId, runInRelayScope } from '../relay/scope.ts';
import { goalsRoutinesRoutes, type GoalsRoutesDeps } from './goals-routes.ts';
import { AutomationStore } from '../automations/store.ts';
import { routinesResponseSchema } from '@open-mercato/cezar-contract';
import { fetchGithubBranchPrs } from './forge/github.ts';

vi.mock('./forge/github.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('./forge/github.ts')>(),
  fetchGithubBranchPrs: vi.fn(async () => new Map()),
}));

describe('goalsRoutinesRoutes HTTP API', () => {
  let home: string;
  let prevHome: string | undefined;
  let managerStore: ManagerStore;
  let goalsStore: GoalsStore;
  let automationEnabled: Record<string, boolean>;
  let app: ReturnType<typeof goalsRoutinesRoutes>;
  let baseDeps: GoalsRoutesDeps;
  const goalWriteRefusal = vi.fn<GoalsRoutesDeps['goalWriteRefusal']>();
  const projectSources = vi.fn<GoalsRoutesDeps['projectSources']>();
  const deliverReview = vi.fn<NonNullable<ReviewPublishDeps['deliver']>>();
  const reviewEvidence = vi.fn<NonNullable<ReviewPublishDeps['evidence']>>();

  const jsonReq = async (path: string, init?: { method?: string; body?: unknown; token?: string; paired?: boolean }) => {
    const headers: Record<string, string> = {
      ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(init?.token !== undefined ? { [MANAGER_TURN_TOKEN_HEADER]: init.token } : {}),
    };
    const request = () => app.request(path, {
      method: init?.method ?? 'GET',
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const res = await (init?.paired ? runInRelayScope({ deviceId: 'fixture-phone' }, request) : request());
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-goals-api-'));
    prevHome = process.env.CEZ_HOME;
    process.env.CEZ_HOME = home;
    managerStore = new ManagerStore(() => {});
    goalsStore = new GoalsStore(() => {});
    automationEnabled = { 'p1:a1': true };

    const manager: Manager = {
      id: 'm1',
      name: 'Delivery',
      instructions: 'Watch storefront',
      avatar: 0,
      projects: ['p1'],
      cronMinutes: 15,
      mergeProposals: 'chip',
      jobs: [
        {
          id: 'j1',
          name: 'Hourly check',
          prompt: 'Check PRs',
          everyMinutes: 60,
          enabled: true,
        },
      ],
      createdAt: '2026-12-01T08:00:00.000Z',
      updatedAt: '2026-12-01T08:00:00.000Z',
    };
    managerStore.mutate(() => [manager]);

    const runs: RunRecord[] = [
      {
        id: 'r1',
        title: 'Idle task',
        task: 'Idle task',
        workflow: 'quick-task',
        status: 'waiting',
        idleClosedAt: '2026-11-25T10:00:00.000Z',
        archived: false,
        steps: [],
        tokensUsed: 0,
        createdAt: '2026-11-18T10:00:00.000Z',
      } as RunRecord,
    ];

    goalWriteRefusal.mockReset();
    deliverReview.mockReset().mockResolvedValue(undefined);
    reviewEvidence.mockReset().mockResolvedValue({});
    projectSources.mockReset().mockResolvedValue([{ projectId: 'p1', dataDir: join(home, 'p1-data'), runs }]);
    baseDeps = {
      requireManagers: async (_c, next) => {
        await next();
      },
      managerStore,
      goalsStore,
      projectSources,
      setAutomationEnabled: async (projectId, automationId, enabled) => {
        const key = `${projectId}:${automationId}`;
        if (automationEnabled[key] === enabled) return false;
        automationEnabled[key] = enabled;
        return true;
      },
      goalWriteRefusal,
      reviewApproval: {
        authority: async () => relayDeviceId() ? async () => undefined : undefined,
        canWrite: async () => Boolean(relayDeviceId()),
      },
      reviewReceipts: createReviewPublishReceipts({
        goalMessage: ({ managerId, goalId, messageId }) => goalsStore.message(managerId, goalId, messageId),
        workspaceMessage: ({ managerId, messageId }) => managerStore.message(managerId, messageId),
        decorate: async (_id, message) => message,
        taskQuestions: async () => [],
        nextSeq: ({ managerId, goalId }) => goalsStore.nextSeq(managerId, goalId),
        persist: ({ managerId, goalId }, message) => goalsStore.persistMessage(managerId, goalId!, message),
        closeWorkspace: () => undefined,
        closeTask: async () => ({ ok: false, status: 404, error: 'Question not found' }),
        deliver: deliverReview,
        evidence: reviewEvidence,
        verify: async (_receipt, url) => url,
      }),
      now: () => new Date('2026-12-01T12:00:00.000Z'),
    };
    app = goalsRoutinesRoutes(baseDeps);
  });

  describe('routines across projects (spec 2026-12-16-multi-project-automations)', () => {
    it('refuses Combine in a read-only watch turn before combining anything', async () => {
      const combineRoutines = vi.fn<NonNullable<GoalsRoutesDeps['combineRoutines']>>();
      app = goalsRoutinesRoutes({ ...baseDeps, combineRoutines });
      const goal = goalsStore.create('m1', { title: 'Ship it' }, '2026-12-01T10:00:00Z');
      goalWriteRefusal.mockReturnValueOnce({ error: 'a watch check is read-only', status: 409 });
      const refused = await jsonReq(`/workspace/managers/m1/goals/${goal.id}/routines/combine`, { method: 'POST', body: { routineIds: ['automation:p1:a1', 'automation:p2:b1'], script: 'template' }, token: 'watch-token' });
      expect(refused).toEqual({ status: 409, body: { error: 'a watch check is read-only' } });
      expect(combineRoutines).not.toHaveBeenCalled();
    });

    it('makes the goal the report target when a project routine is filed under it', async () => {
      const routineLinked = vi.fn<NonNullable<GoalsRoutesDeps['routineLinked']>>(async () => {});
      app = goalsRoutinesRoutes({ ...baseDeps, routineLinked });
      const goal = goalsStore.create('m1', { title: 'Ship it' }, '2026-12-01T10:00:00Z');
      const linked = await jsonReq(`/workspace/managers/m1/goals/${goal.id}/routines`, { method: 'POST', body: { kind: 'automation', projectId: 'p1', automationId: 'a1' } });
      expect(linked.status).toBe(200);
      expect(routineLinked).toHaveBeenCalledWith('m1', 'p1', 'a1');
      await jsonReq(`/workspace/managers/m1/goals/${goal.id}/routines`, { method: 'POST', body: { kind: 'manager-job', jobId: 'j1' } });
      expect(routineLinked).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps a deleted routine\'s runs in its goal, under the name it had', async () => {
    const store = AutomationStore.open(join(home, 'p1-data'));
    const automation = store.create({ name: 'Sample routine', enabled: false, kind: 'schedule', schedule: { type: 'daily', hour: 9, minute: 0 }, task: { workflow: 'quick-task', prompt: 'Do the sample work' } } as Parameters<AutomationStore['create']>[0]);
    store.appendLog({ automationId: automation.id, revision: 1, result: 'no-match', reason: 'Nothing new', ts: '2026-12-01T09:00:00.000Z' });
    const goal = goalsStore.create('m1', { title: 'Ship it' }, '2026-12-01T08:00:00Z');
    goalsStore.linkRoutine('m1', goal.id, { kind: 'automation', projectId: 'p1', automationId: automation.id }, '2026-12-01T08:00:00.000Z');
    // The cockpit's delete: unlink from the goal, then delete the automation.
    const routineId = `automation:p1:${automation.id}`;
    expect((await jsonReq(`/workspace/managers/m1/goals/${goal.id}/routines/${encodeURIComponent(routineId)}`, { method: 'DELETE' })).status).toBe(200);
    store.delete(automation.id);

    const read = await jsonReq(`/workspace/managers/m1/routines`);
    const body = routinesResponseSchema.parse(read.body);
    expect(body.routines.some((routine) => routine.id === routineId)).toBe(false);
    expect(body.pastRoutines).toEqual([expect.objectContaining({ id: routineId, goalId: goal.id, name: 'Sample routine', projectId: 'p1' })]);
    expect(body.pastRoutines![0]!.runs).toHaveLength(1);
  });

  afterEach(() => {
    vi.mocked(fetchGithubBranchPrs).mockReset();
    if (prevHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
  });

  it('lists no catch-all goal, and any goal can be finished or deleted', async () => {
    const first = await jsonReq('/workspace/managers/m1/goals');
    expect(first.status).toBe(200);
    expect(first.body.goals).toEqual([]);

    const small = goalsStore.create('m1', { title: 'Bump the footer year', kind: 'once' }, '2026-12-01T12:00:00.000Z');
    expect((await jsonReq(`/workspace/managers/m1/goals/${small.id}/done`, { method: 'POST', body: {} })).status).toBe(200);
    expect((await jsonReq(`/workspace/managers/m1/goals/${small.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(goalsStore.get('m1', small.id)).toBeUndefined();
  });

  it('a Move to the old Quick tasks id is an unknown goal, not a new one', async () => {
    const moved = await jsonReq('/workspace/managers/m1/goals/quick-tasks/tasks', { method: 'POST', body: { projectId: 'p1', runId: 'moved' } });
    expect(moved.status).toBe(404);
    expect(goalsStore.list('m1')).toEqual([]);
  });

  it('projects only open cards for the scoped chat in both goal reads', async () => {
    const at = '2026-12-01T12:00:00.000Z';
    const goal = goalsStore.create('m1', { title: 'Print a sample' }, at);
    const other = goalsStore.create('m1', { title: 'Mix ink' }, at);
    goalsStore.linkTask('m1', goal.id, { projectId: 'p1', runId: 'r1' }, at);
    const approval: ManagerMessage = {
      id: 'split', seq: 1, at, kind: 'action', status: 'pending', action: { type: 'split', goalId: goal.id, title: 'Sort the samples' },
    };
    managerStore.persistMessage('m1', approval);
    const ask: ManagerMessage = {
      id: 'stock', seq: 1, at, kind: 'assistant', turn: 'chat', streaming: false, text: '', commands: [],
      ask: { questions: [{ header: 'Stock', question: 'Which stock?', options: [{ label: 'Matte' }, { label: 'Gloss' }] }] },
    };
    goalsStore.persistMessage('m1', goal.id, ask);
    const path = '/workspace/managers/m1/goals';
    const list = async () => goalListResponseSchema.parse((await jsonReq(path)).body).goals;
    const detail = async () => goalDetailResponseSchema.parse((await jsonReq(`${path}/${goal.id}`)).body).goal;

    expect((await list()).find(({ id }) => id === goal.id)?.attention?.openCards).toEqual({ questions: 1, approvals: 1, messageIds: ['stock', 'split'] });
    expect((await list()).find(({ id }) => id === other.id)?.attention?.openCards).toEqual({ questions: 0, approvals: 0, messageIds: [] });
    expect((await detail()).attention?.openCards).toEqual({ questions: 1, approvals: 1, messageIds: ['stock', 'split'] });
    expect((await jsonReq(`${path}/${goal.id}/messages`, { method: 'POST', body: { text: 'Matte', askId: ask.id } })).status).toBe(201);
    managerStore.persistMessage('m1', { ...approval, status: 'dismissed' });
    expect((await list()).find(({ id }) => id === goal.id)?.attention?.openCards).toEqual({ questions: 0, approvals: 0, messageIds: [] });
    expect((await detail()).attention?.openCards).toEqual({ questions: 0, approvals: 0, messageIds: [] });
  });

  it('accepts a user review approval and reads the confirmed receipt in the same transcript slot', async () => {
    const at = '2026-12-01T12:00:00.000Z';
    const goal = goalsStore.create('m1', { title: 'Review receipt' }, at);
    const prUrl = 'https://github.com/acme/widget/pull/42';
    goalsStore.persistMessage('m1', goal.id, {
      id: 'review', at, seq: 2, kind: 'assistant', turn: 'chat', streaming: false, text: '', commands: [],
      ask: {
        questions: [{ header: 'Publish', question: 'Approve the review?', options: [{ label: 'Yes' }, { label: 'No' }] }],
        preview: { kind: 'review', prUrl, body: 'Review body' },
      },
    });
    const base = `/workspace/managers/m1/goals/${goal.id}`;
    const path = `${base}/review-receipts/review`;
    const body = { operation: 'submit', answer: 'Publish: Post selected\nPost items: none · state: approve · body: keep' };
    expect(await jsonReq(path, { method: 'POST', body, token: 'agent' })).toMatchObject({ status: 403 });
    expect(await jsonReq(path, { method: 'POST', body })).toMatchObject({ status: 403 });
    expect(deliverReview).not.toHaveBeenCalled();
    const submitted = await jsonReq(path, { method: 'POST', body, paired: true });
    expect(submitted.status).toBe(200);
    const { message } = goalReviewReceiptResponseSchema.parse(submitted.body);
    const receipt = message.kind === 'assistant' && message.reviewPublishReceipt;
    if (!receipt || receipt.status !== 'posting') throw new Error('Expected the persisted posting receipt');
    expect(receipt).toMatchObject({ action: 'approve', prNumber: 42, commentCount: 0 });

    const reviewUrl = `${prUrl}#pullrequestreview-88`;
    reviewEvidence.mockResolvedValue({ text: `CEZ:REVIEW-RESULT ${receipt.attemptId} ${reviewUrl}` });
    const page = await jsonReq(`${base}/messages`);
    expect(page.body.messages).toMatchObject([{ id: 'review', seq: 2, reviewPublishReceipt: { status: 'posted', reviewUrl } }]);
    expect(await jsonReq(path, { method: 'POST', body, paired: true })).toMatchObject({ status: 200, body: { message: { reviewPublishReceipt: { status: 'posted', reviewUrl } } } });
    expect(deliverReview).toHaveBeenCalledTimes(1);
  });

  it('delivers the shared discard choice for non-review proposals through ordinary goal chat', async () => {
    const at = '2026-12-01T12:00:00.000Z';
    const goal = goalsStore.create('m1', { title: 'Release notes fixture' }, at);
    for (const [seq, kind] of (['release-note', 'pr-body', 'comment'] as const).entries()) {
      goalsStore.persistMessage('m1', goal.id, {
        id: kind, at, seq, kind: 'assistant', turn: 'chat', streaming: false, text: '', commands: [],
        ask: {
          questions: [{ header: 'Publish', question: 'Publish the draft?', options: [{ label: 'Yes' }, { label: 'No' }] }],
          preview: { kind, body: 'Proposed text.' },
        },
      });
      const text = 'Publish: Don’t post. Publish nothing; keep the drafts local.';
      expect(await jsonReq(`/workspace/managers/m1/goals/${goal.id}/messages`, {
        method: 'POST', body: { text, askId: kind },
      })).toMatchObject({ status: 201 });
      expect(goalsStore.message('m1', goal.id, kind)).toMatchObject({ askAnswer: text });
    }
  });

  it('resolves a goal task against its actual worktree head before stale refs or child PRs', async () => {
    const root = mkdtempSync(join(home, 'repo-'));
    const worktreePath = join(root, '.ai', 'cezar', 'worktrees', 'lead');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, timeout: 5000, stdio: 'ignore' });
    git('init', '-q', '-b', 'main');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', 'Initial');
    git('worktree', 'add', '-qb', 'cez/new-view', worktreePath);
    const at = '2026-12-01T10:00:00Z';
    const run = { workflow: 'quick-task', task: 't', status: 'done' as const, archived: false, steps: [], tokensUsed: 0, createdAt: at };
    const pr = (number: number) => `https://github.com/o/r/pull/${number}`;
    const runs: RunRecord[] = [
      { ...run, id: 'lead', title: 'Implement new view', branch: 'cez/old', worktreePath, prNumber: 2610, markerRefs: { pr: 2610 },
        referencedPullRequestUrl: pr(2610), prRefs: [{ number: 2610, origin: 'marker', url: pr(2610), at }],
        prEnded: { number: 2610, state: 'merged', at } },
      { ...run, id: 'child', title: 'Child with its own PR', pullRequestUrl: pr(2617), dispatch: { rootRunId: 'lead', parentRunId: 'lead' } as RunRecord['dispatch'] },
      { ...run, id: 'review', title: 'Review PR #2616', workflow: 'review', prNumber: 2616 },
    ];
    projectSources.mockResolvedValue([{ projectId: 'p1', dataDir: join(root, '.ai', 'cezar'), runs }]);
    const checkedAt = Date.now();
    vi.mocked(fetchGithubBranchPrs).mockResolvedValue(new Map([['cez/new-view', [
      { number: 2589, url: pr(2589), status: 'open', updatedAt: '2026-12-01T10:00:00Z', checkedAt },
      { number: 2616, url: pr(2616), status: 'draft', updatedAt: '2026-12-01T11:00:00Z', checkedAt, basePr: { number: 2589, url: pr(2589) } },
      { number: 2590, url: pr(2590), status: 'merged', updatedAt: '2026-12-02T10:00:00Z', endedAt: at, checkedAt },
    ]]]));
    const goal = goalsStore.create('m1', { title: 'New view' }, at);
    goalsStore.linkTask('m1', goal.id, { projectId: 'p1', runId: 'lead' }, at);
    goalsStore.linkTask('m1', goal.id, { projectId: 'p1', runId: 'review' }, at);

    const detail = await jsonReq(`/workspace/managers/m1/goals/${goal.id}`);
    expect(detail).toMatchObject({ status: 200, body: {
      tasks: expect.arrayContaining([
        expect.objectContaining({ runId: 'lead', branch: 'cez/new-view', prNumber: 2616, prUrl: pr(2616), prStatus: 'draft', prBase: { number: 2589, url: pr(2589) } }),
        expect.objectContaining({ runId: 'review', prNumber: 2616, taskState: 'done' }),
      ]),
    } });
    expect(goalDetailResponseSchema.parse(detail.body).tasks.find((task) => task.runId === 'review')).not.toHaveProperty('prBase');
    expect(fetchGithubBranchPrs).toHaveBeenCalledTimes(1);
    expect(fetchGithubBranchPrs).toHaveBeenCalledWith(expect.any(String), ['cez/new-view']);

    vi.mocked(fetchGithubBranchPrs).mockResolvedValue(new Map([['cez/new-view', [
      { number: 2616, url: pr(2616), status: 'merged', updatedAt: at, checkedAt, endedAt: at },
    ]]]));
    const landed = goalDetailResponseSchema.parse((await jsonReq(`/workspace/managers/m1/goals/${goal.id}`)).body);
    expect(landed.tasks.find((task) => task.runId === 'lead')).toMatchObject({ prNumber: 2616, prStatus: 'merged' });
    expect(landed.goal).not.toHaveProperty('checklist');
  });

  it('a task whose own PR merged after its wait began is done in the goal detail and out of the needs-you count', async () => {
    const wait = { workflow: 'quick-task', status: 'waiting', waitingSince: '2026-10-14T10:00:00.000Z', archived: false, steps: [], tokensUsed: 0, createdAt: '2026-10-14T09:00:00.000Z' };
    const runs = [
      { ...wait, id: 'merged', title: 'Shepherd #17', task: 't', pullRequestUrl: 'https://github.com/o/r/pull/17', prEnded: { number: 17, state: 'merged', at: '2026-12-01T09:00:00.000Z' } },
      // A sign-in park still needs the user; a turn-end park would read done (off) either way.
      { ...wait, id: 'open', title: 'Shepherd #18', task: 't', pullRequestUrl: 'https://github.com/o/r/pull/18', parked: { kind: 'auth', provider: 'claude', profileId: 'main', at: '2026-10-14T10:00:00.000Z' } },
    ] as RunRecord[];
    app = goalsRoutinesRoutes({
      requireManagers: async (_c, next) => { await next(); },
      managerStore,
      goalsStore,
      projectSources: async () => [{ projectId: 'p1', dataDir: join(home, 'p1-data'), runs }],
      setAutomationEnabled: async () => false,
      goalWriteRefusal,
      now: () => new Date('2026-12-01T12:00:00.000Z'),
    });
    const goal = goalsStore.create('m1', { title: 'Shepherd telemetry PRs' }, '2026-12-01T09:00:00.000Z');
    for (const runId of ['merged', 'open']) {
      expect((await jsonReq(`/workspace/managers/m1/goals/${goal.id}/tasks`, { method: 'POST', body: { projectId: 'p1', runId } })).status).toBe(200);
    }
    const detail = await jsonReq(`/workspace/managers/m1/goals/${goal.id}`);
    const states = Object.fromEntries((detail.body.tasks as Array<{ runId: string; taskState: string }>).map((t) => [t.runId, t.taskState]));
    expect(states).toEqual({ merged: 'done', open: 'waiting_on_you' });
    expect((detail.body.goal as { waitingTaskCount: number }).waitingTaskCount).toBe(1);
  });

  it('lists each open goal’s branches — the detail’s own task rows — without a detail read', async () => {
    const base = { workflow: 'quick-task', archived: false, steps: [], tokensUsed: 0, createdAt: '2026-11-30T09:00:00.000Z', task: 't' };
    const runs = [
      { ...base, id: 'pr', title: 'Tab bar', status: 'done', pullRequestUrl: 'https://github.com/o/r/pull/21' },
      { ...base, id: 'live', title: 'Paging', status: 'running' },
      { ...base, id: 'quiet', title: 'Finished without a PR', status: 'done', finishedAt: '2026-11-30T10:00:00.000Z' },
      { ...base, id: 'other', title: 'Other goal', status: 'running' },
    ] as RunRecord[];
    projectSources.mockResolvedValue([{ projectId: 'p1', dataDir: join(home, 'p1-data'), runs }]);
    const goal = goalsStore.create('m1', { title: 'Phones' }, '2026-12-01T09:00:00.000Z');
    const done = goalsStore.create('m1', { title: 'Shipped' }, '2026-12-01T09:00:00.000Z');
    for (const runId of ['pr', 'live', 'quiet']) {
      expect((await jsonReq(`/workspace/managers/m1/goals/${goal.id}/tasks`, { method: 'POST', body: { projectId: 'p1', runId } })).status).toBe(200);
    }
    expect((await jsonReq(`/workspace/managers/m1/goals/${done.id}/tasks`, { method: 'POST', body: { projectId: 'p1', runId: 'other' } })).status).toBe(200);
    expect((await jsonReq(`/workspace/managers/m1/goals/${done.id}/done`, { method: 'POST', body: {} })).status).toBe(200);

    const list = await jsonReq('/workspace/managers/m1/goals');
    const tasks = list.body.checklistTasks as Record<string, Array<{ runId: string; prNumber?: number; taskState: string }>>;
    expect(Object.keys(tasks)).toEqual([goal.id]);
    expect(tasks[goal.id]!.map((task) => task.runId).sort()).toEqual(['live', 'pr', 'quiet']);
    expect(tasks[goal.id]!.find((task) => task.runId === 'pr')?.prNumber).toBe(21);
    // The same entries the goal page reads from its detail.
    const detail = await jsonReq(`/workspace/managers/m1/goals/${goal.id}`);
    expect(tasks[goal.id]).toEqual(expect.arrayContaining(detail.body.tasks as Array<{ runId: string }>));
  });

  it('a goal message carries pictures and files to the engine, read like the workspace chat’s', async () => {
    const goal = goalsStore.create('m1', { title: 'Fix checkout' }, '2026-12-01T09:00:00.000Z');
    const handed: unknown[] = [];
    const png = { mediaType: 'image/png', data: Buffer.from('png').toString('base64'), name: 'shot.png' };
    app = goalsRoutinesRoutes({
      requireManagers: async (_c, next) => { await next(); },
      managerStore,
      goalsStore,
      projectSources: async () => [],
      setAutomationEnabled: async () => false,
      goalWriteRefusal,
      readAttachments: (entries) => entries.map((entry) => ('data' in entry ? entry : { mediaType: 'image/png', data: 'staged' })),
      sendGoalMessage: (_managerId, _goalId, text, _askId, attachments) => {
        handed.push(attachments);
        return { id: 'u1', seq: 0, at: '2026-12-01T09:00:00.000Z', kind: 'user', text };
      },
    });
    const post = (body: unknown) => jsonReq(`/workspace/managers/m1/goals/${goal.id}/messages`, { method: 'POST', body });
    expect((await post({ text: '', images: [png] })).status).toBe(201);
    expect(handed).toEqual([[png]]);
    expect((await post({ text: '' })).status).toBe(400);
  });

  it('supports goal CRUD, linking tasks & routines, pausing/resuming routines, memory, chat, and unified routines', async () => {
    const created = await jsonReq('/workspace/managers/m1/goals', {
      method: 'POST',
      body: { title: 'Ship checkout', purpose: 'One-page checkout' },
    });
    expect(created.status).toBe(201);
    const goal = created.body.goal as { id: string; effectiveMergeProposals: string };
    expect(goal.id).toBe('ship-checkout');
    expect(goal.effectiveMergeProposals).toBe('chip');

    // Link task + both routine kinds
    expect(
      (await jsonReq(`/workspace/managers/m1/goals/${goal.id}/tasks`, { method: 'POST', body: { projectId: 'p1', runId: 'r1' } })).status,
    ).toBe(200);
    expect(
      (await jsonReq(`/workspace/managers/m1/goals/${goal.id}/routines`, { method: 'POST', body: { kind: 'manager-job', jobId: 'j1' } })).status,
    ).toBe(200);
    expect(
      (
        await jsonReq(`/workspace/managers/m1/goals/${goal.id}/routines`, {
          method: 'POST',
          body: { kind: 'automation', projectId: 'p1', automationId: 'a1' },
        })
      ).status,
    ).toBe(200);

    // Goal detail resolves taskState via deriveTaskState
    const detail = await jsonReq(`/workspace/managers/m1/goals/${goal.id}`);
    expect(detail.status).toBe(200);
    const tasks = detail.body.tasks as Array<{ runId: string; taskState: string }>;
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.taskState).toBe('closed_after_inactivity');

    // Pause goal pauses its linked manager job and automation
    const paused = await jsonReq(`/workspace/managers/m1/goals/${goal.id}/pause`, { method: 'POST' });
    expect(paused.status).toBe(200);
    expect(paused.body.pausedRoutineIds).toEqual(['job:j1', 'automation:p1:a1']);
    expect(managerStore.get('m1')?.jobs[0]?.enabled).toBe(false);
    expect(automationEnabled['p1:a1']).toBe(false);

    // Resume goal with resumeRoutines: true turns them back on
    const resumed = await jsonReq(`/workspace/managers/m1/goals/${goal.id}/resume`, {
      method: 'POST',
      body: { resumeRoutines: true },
    });
    expect(resumed.status).toBe(200);
    expect(resumed.body.resumedRoutineIds).toEqual(['job:j1', 'automation:p1:a1']);
    expect(managerStore.get('m1')?.jobs[0]?.enabled).toBe(true);
    expect(automationEnabled['p1:a1']).toBe(true);

    // Goal memory
    const memPut = await jsonReq(`/workspace/managers/m1/goals/${goal.id}/memory/squash`, {
      method: 'PUT',
      body: { kind: 'preference', text: 'Use one squash commit', source: 'user' },
    });
    expect(memPut.status).toBe(200);
    expect((memPut.body.entries as unknown[]).length).toBe(1);

    // Goal chat
    const sent = await jsonReq(`/workspace/managers/m1/goals/${goal.id}/messages`, {
      method: 'POST',
      body: { text: 'Land checkout this week' },
    });
    expect(sent.status).toBe(201);
    const msgs = await jsonReq(`/workspace/managers/m1/goals/${goal.id}/messages`);
    expect((msgs.body.messages as unknown[]).length).toBe(1);

    // Unified routines endpoint
    goalsStore.persistMessage('m1', goal.id, {
      kind: 'assistant', id: 'job-reply', seq: goalsStore.nextSeq('m1', goal.id),
      at: '2026-12-01T10:00:00.000Z', turn: 'job', jobId: 'j1', jobName: 'Hourly check',
      text: 'Finished the check.', streaming: false, commands: [], manual: true,
    });
    const routines = await jsonReq(`/workspace/managers/m1/routines?goalId=${goal.id}`);
    expect(routines.status).toBe(200);
    expect((routines.body.routines as Array<{ id: string }>).map((r) => r.id)).toEqual(['job:j1']);
    expect(routines.body.routines).toMatchObject([{ runs: [{ id: 'job-reply', manual: true, destination: { goalId: goal.id } }] }]);
  });

  it('sets, keeps and clears a goal color through PATCH, refusing a color outside the presets', async () => {
    const goal = goalsStore.create('m1', { title: 'Tint me' }, '2026-12-01T10:00:00Z');
    const path = `/workspace/managers/m1/goals/${goal.id}`;
    const set = await jsonReq(path, { method: 'PATCH', body: { color: 'teal' } });
    expect(set.status).toBe(200);
    expect((set.body.goal as { color?: string }).color).toBe('teal');
    expect((await jsonReq(path, { method: 'PATCH', body: { title: 'Tinted' } })).body.goal).toMatchObject({ title: 'Tinted', color: 'teal' });
    expect((await jsonReq(path, { method: 'PATCH', body: { color: 'chartreuse' } })).status).toBe(400);
    const cleared = await jsonReq(path, { method: 'PATCH', body: { color: null } });
    expect(cleared.body.goal).not.toHaveProperty('color');
    expect(goalsStore.get('m1', goal.id)).not.toHaveProperty('color');
  });

  it.each([
    { method: 'PATCH', suffix: '', body: { title: 'Updated goal' }, success: 200 },
    { method: 'POST', suffix: '/tasks/p1/r1/try', body: { tryIt: { target: '/search' } }, success: 200 },
  ])('guards goal writes at $method …$suffix (#2616)', async ({ method, suffix, body, success }) => {
    const at = '2026-12-01T10:00:00Z';
    const goal = goalsStore.create('m1', { title: 'Ship it' }, at);
    const linked = goalsStore.linkTask('m1', goal.id, { projectId: 'p1', runId: 'r1' }, at);
    const path = `/workspace/managers/m1/goals/${goal.id}${suffix}?turn=chat`;
    const write = (token?: string) => jsonReq(path, { method, body, ...(token !== undefined ? { token } : {}) });
    const refused = [
      { token: undefined, status: 409, error: 'a watch check is running: try again in a moment' },
      { token: 'watch-token', status: 409, error: 'a watch check is read-only' },
      { token: 'ended-token', status: 403, error: 'this manager turn has ended' },
      { token: '', status: 403, error: 'this manager turn has ended' },
    ] as const;
    for (const { token, status, error } of refused) {
      goalWriteRefusal.mockReturnValueOnce({ error, status });
      expect(await write(token)).toEqual({ status, body: { error } });
      expect(goalWriteRefusal).toHaveBeenLastCalledWith('m1', token);
    }
    expect(goalsStore.get('m1', goal.id)).toEqual(linked);
    expect((await write('chat-token')).status).toBe(success);
    expect(goalWriteRefusal).toHaveBeenLastCalledWith('m1', 'chat-token');
  });

  it('answers 410 on every removed checklist route (spec 2026-12-17-goal-checklist-removal)', async () => {
    const goal = goalsStore.create('m1', { title: 'Ship it' }, '2026-12-01T10:00:00Z');
    const base = `/workspace/managers/m1/goals/${goal.id}`;
    const gone = { status: 410, body: { error: GOAL_CHECKLIST_REMOVED } };
    expect(await jsonReq(`${base}/items`, { method: 'POST', body: { title: 'New item' } })).toEqual(gone);
    expect(await jsonReq(`${base}/items/i1`, { method: 'PATCH', body: { done: true } })).toEqual(gone);
    expect(await jsonReq(`${base}/items/i1`, { method: 'DELETE' })).toEqual(gone);
    expect(await jsonReq(`${base}/items/i1/try-verdict`, { method: 'POST', body: { verdict: 'good' } })).toEqual(gone);
    expect(await jsonReq(`${base}/checklist-order`, { method: 'PATCH', body: { ids: [] } })).toEqual(gone);
    expect(await jsonReq(`${base}/items/i1/removal`, { method: 'POST', body: {} })).toEqual(gone);
    expect(await jsonReq(`${base}/items/i1/mark-done`, { method: 'POST', body: {} })).toEqual(gone);
    expect(await jsonReq(`${base}/items/i1/reopen`, { method: 'POST', body: {} })).toEqual(gone);
    expect(await jsonReq(`${base}/items/i1/tick`, { method: 'POST', body: {} })).toEqual(gone);
    expect(await jsonReq(`${base}/complete-item-removal`, { method: 'POST', body: {} })).toEqual(gone);
    expect(await jsonReq('/workspace/goal-items')).toEqual(gone);
    expect(await jsonReq('/workspace/goal-items/link', { method: 'POST', body: {} })).toEqual(gone);
  });

  it('PATCH ignores a pre-removal client’s checklist, and done takes the open branches', async () => {
    const goal = goalsStore.create('m1', { title: 'Ship it' }, '2026-12-01T10:00:00Z');
    const base = `/workspace/managers/m1/goals/${goal.id}`;
    const patched = await jsonReq(base, { method: 'PATCH', body: { title: 'Ship it now', checklist: { mine: [{ id: 'x', title: 'Old', done: false }] } } });
    expect(patched.status).toBe(200);
    expect(goalsStore.get('m1', goal.id)).not.toHaveProperty('checklist');
    const done = await jsonReq(`${base}/done`, { method: 'POST', body: { openBranches: ['cez/one', 'cez/two'], openChecklistItems: ['Old'] } });
    expect(done.status).toBe(200);
    const note = goalsStore.allMessages('m1', goal.id).at(-1);
    const text = note && 'text' in note ? note.text : '';
    expect(text).toContain('2 branches still open');
    expect(text).toContain('cez/one');
    expect(text).not.toContain('Old');
  });

  it('keeps 24 read-only briefs as routine tasks without any open routine steps', async () => {
    const at = '2026-11-01T10:00:00.000Z';
    const goal = goalsStore.create('m1', { title: 'Track personal tasks with daily briefs', kind: 'ongoing' }, at);
    goalsStore.linkRoutine('m1', goal.id, { kind: 'automation', projectId: 'p1', automationId: 'a1' }, at);
    const runs: RunRecord[] = Array.from({ length: 24 }, (_, i) => ({
      id: `brief-${i}`, title: 'compiling daily tasks brief', task: 'Read the notes and report due dates.',
      workflow: 'quick-task', status: 'done', readOnly: true, steps: [], tokensUsed: 0, archived: false,
      createdAt: new Date(Date.parse(at) + i * 86_400_000).toISOString(),
      finishedAt: new Date(Date.parse(at) + i * 86_400_000 + 60_000).toISOString(),
      automationTrigger: { automationId: 'a1', automationRevision: 1, receiptId: `receipt-${i}`, trigger: 'schedule', occurrenceAt: at },
    }));
    for (const run of runs) goalsStore.linkTask('m1', goal.id, { projectId: 'p1', runId: run.id }, run.createdAt);
    projectSources.mockResolvedValue([{ projectId: 'p1', dataDir: join(home, 'p1-data'), runs }]);

    const fresh = goalDetailResponseSchema.parse((await jsonReq(`/workspace/managers/m1/goals/${goal.id}`)).body);
    expect(fresh.tasks).toHaveLength(24);
    expect(fresh.tasks.every((task) => task.viaRoutine)).toBe(true);
    expect(fresh.goal.routineItems ?? []).toEqual([]);
    expect(goalsStore.get('m1', goal.id)).not.toHaveProperty('routineChecklistHistory');
  });

  it('keeps referenced-only routine PRs in task history on both goal reads', async () => {
    const at = '2026-12-01T10:00:00.000Z';
    const prUrl = 'https://github.com/example/sample/pull/42';
    const goal = goalsStore.create('m1', { title: 'Review requests', kind: 'ongoing' }, at);
    goalsStore.linkRoutine('m1', goal.id, { kind: 'manager-job', jobId: 'j1' }, at);
    goalsStore.linkRoutine('m1', goal.id, { kind: 'automation', projectId: 'p1', automationId: 'a1' }, at);
    goalsStore.persistMessage('m1', goal.id, {
      id: 'old-job', seq: 1, at, kind: 'assistant', turn: 'job', jobId: 'j1',
      jobStartedTasks: [{ projectId: 'p1', runId: 'first' }], streaming: false, text: '', commands: [],
    });
    const first = {
      id: 'first', title: 'Review PR 42: Agent sign-in', task: '', workflow: 'review-pr', status: 'done',
      archived: false, steps: [], tokensUsed: 0, createdAt: at, startedByManager: { id: 'm1', name: 'Workspace' },
      referencedPullRequestUrl: prUrl,
    } satisfies RunRecord;
    const second = {
      ...first, id: 'second', status: 'queued', createdAt: '2026-12-01T11:00:00.000Z',
      automation: { automationId: 'a1', automationRevision: 1, receiptId: 'launch', event: 'pull_request.review_requested', githubUrl: prUrl },
    } satisfies RunRecord;
    projectSources.mockResolvedValue([{ projectId: 'p1', dataDir: join(home, 'p1-data'), runs: [first, second] }]);
    const list = goalListResponseSchema.parse((await jsonReq('/workspace/managers/m1/goals')).body);
    const detail = goalDetailResponseSchema.parse((await jsonReq(`/workspace/managers/m1/goals/${goal.id}`)).body);
    expect(projectSources).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'm1' }), new Set(['p1']));
    expect(list.goals[0]).toMatchObject({ taskCount: 2 });
    expect(detail.goal.routineItems).toEqual(list.goals[0]?.routineItems);
    expect(detail.tasks.map((task) => task.runId)).toEqual(['second', 'first']);
  });

  it('refuses a link past the schema cap instead of writing a goal that no longer parses', async () => {
    const created = await jsonReq('/workspace/managers/m1/goals', { method: 'POST', body: { title: 'Full goal' } });
    const goalId = (created.body.goal as { id: string }).id;
    goalsStore.mutate('m1', (goals) => goals.map((goal) => ({
      ...goal,
      taskRefs: Array.from({ length: 2000 }, (_, i) => ({ projectId: 'p1', runId: `r-${i}`, linkedAt: '2026-12-01T00:00:00.000Z' })),
    })));
    const refused = await jsonReq(`/workspace/managers/m1/goals/${goalId}/tasks`, { method: 'POST', body: { projectId: 'p1', runId: 'one-more' } });
    expect(refused.status).toBe(409);
    // Re-linking a task already on the goal is still fine at the cap.
    expect((await jsonReq(`/workspace/managers/m1/goals/${goalId}/tasks`, { method: 'POST', body: { projectId: 'p1', runId: 'r-5' } })).status).toBe(200);
    expect(goalsStore.get('m1', goalId)?.taskRefs).toHaveLength(2000);
  });

  it('scopes goal detail tasks strictly to that goal and its dispatched children across goals sharing a project and PR', async () => {
    const at = '2026-12-01T10:00:00.000Z';
    const prUrl = 'https://github.com/acme/widgets/pull/42';
    const makeBranchRun = (id: string, extra: Partial<RunRecord> = {}): RunRecord => ({
      id,
      title: `Task ${id}`,
      task: `Task ${id}`,
      workflow: 'quick-task',
      status: 'done',
      archived: false,
      branch: `cez/${id}`,
      pullRequestUrl: prUrl,
      diffStat: { files: 2, adds: 10, dels: 1 },
      steps: [],
      tokensUsed: 0,
      createdAt: at,
      finishedAt: at,
      ...extra,
    });
    const runs: RunRecord[] = [
      makeBranchRun('task-a'),
      makeBranchRun('child-a', { pullRequestUrl: undefined, dispatch: { rootRunId: 'task-a', parentRunId: 'task-a' } }),
      makeBranchRun('task-b'),
      makeBranchRun('task-small'),
      makeBranchRun('task-unfiled'),
    ];
    app = goalsRoutinesRoutes({
      requireManagers: async (_c, next) => { await next(); },
      managerStore,
      goalsStore,
      projectSources: async () => [{ projectId: 'p1', dataDir: join(home, 'p1-data'), runs }],
      setAutomationEnabled: async () => false,
      goalWriteRefusal,
      now: () => new Date('2026-12-01T12:00:00.000Z'),
    });

    const goalA = goalsStore.create('m1', { title: 'Example goal A' }, at);
    const goalB = goalsStore.create('m1', { title: 'Example goal B' }, at);
    const small = goalsStore.create('m1', { title: 'Example small goal' }, at);
    goalsStore.linkTask('m1', goalA.id, { projectId: 'p1', runId: 'task-a' }, at);
    goalsStore.linkTask('m1', goalB.id, { projectId: 'p1', runId: 'task-b' }, at);
    goalsStore.linkTask('m1', small.id, { projectId: 'p1', runId: 'task-small' }, at);
    goalsStore.linkTask('m1', goalA.id, { projectId: 'p1', runId: 'child-a' }, at);

    const detailA = goalDetailResponseSchema.parse((await jsonReq(`/workspace/managers/m1/goals/${goalA.id}`)).body);
    const detailB = goalDetailResponseSchema.parse((await jsonReq(`/workspace/managers/m1/goals/${goalB.id}`)).body);

    expect(detailA.tasks.map((task) => task.runId).sort()).toEqual(['child-a', 'task-a']);
    expect(detailA.tasks.find((task) => task.runId === 'child-a')).toMatchObject({ leadRunId: 'task-a' });
    expect(detailB.tasks.map((task) => task.runId)).toEqual(['task-b']);
  });

  it('wakes the workspace manager with goal context, streams live goal-scoped events, and keeps Classic manager chat clean', async () => {
    const capturedSpecs: AgentRunSpec[] = [];
    const emitted: Array<{ event: string; data: unknown }> = [];

    const mockRunner: AgentRunner = {
      backend: 'claude',
      async run() {
        return { exitCode: 0, text: '', toolCalls: [], tokensUsed: 0 };
      },
      async interrupt() {},
      startSession(spec, onEvent, options) {
        capturedSpecs.push(spec);
        const result = (async () => {
          onEvent?.({ type: 'session', sessionId: 'goal-sess-1' });
          options?.onUiEvent?.({ type: 'item.delta', itemId: 'msg-1', field: 'text', delta: 'On it — ' });
          await new Promise((r) => setTimeout(r, 130));
          onEvent?.({ type: 'text', text: 'On it — shipping checkout now.' });
          onEvent?.({ type: 'done' });
          return { exitCode: 0, text: 'On it — shipping checkout now.', toolCalls: [], tokensUsed: 0 };
        })();
        return {
          open: true,
          sendMessage: () => true,
          end: () => {},
          interrupt: () => {},
          result,
        };
      },
    };

    const engine = new ManagerEngine({
      store: managerStore,
      goalsStore,
      emit: (event, data) => emitted.push({ event, data }),
      projects: async () => [],
      github: {
        list: async () => ({ available: false, prs: [], issues: [] }),
        refStatus: async () => ({ available: false, reason: 'offline', recheckAfterMs: null }),
      },
      defaultRunner: async () => 'claude',
      accountError: async () => null,
      request: () => new Response('{}', { status: 200 }),
      costVisible: () => false,
      runnerFor: () => mockRunner,
    });

    app = goalsRoutinesRoutes({
      requireManagers: async (_c, next) => {
        await next();
      },
      managerStore,
      goalsStore,
      projectSources: async () => [],
      setAutomationEnabled: async () => false,
      goalWriteRefusal: (managerId, token) => engine.goalWriteRefusal(managerId, token),
      sendGoalMessage: (managerId, goalId, text) => engine.sendGoalMessage(managerId, goalId, text),
      now: () => new Date('2026-12-01T12:00:00.000Z'),
    });

    try {
      const created = await jsonReq('/workspace/managers/m1/goals', {
        method: 'POST',
        body: { title: 'Ship checkout', purpose: 'One-page checkout flow' },
      });
      const goalId = (created.body.goal as { id: string }).id;
      await jsonReq(`/workspace/managers/m1/goals/${goalId}/memory/squash`, {
        method: 'PUT',
        body: { kind: 'preference', text: 'Always squash merge checkout PRs', source: 'user' },
      });

      const sent = await jsonReq(`/workspace/managers/m1/goals/${goalId}/messages`, {
        method: 'POST',
        body: { text: 'What is left for checkout?' },
      });
      expect(sent.status).toBe(201);
      expect((sent.body.message as ManagerMessage).kind).toBe('user');

      // Wait for the turn to settle
      const deadline = Date.now() + 5_000;
      let goalMessages: ManagerMessage[] = [];
      while (Date.now() < deadline) {
        const res = await jsonReq(`/workspace/managers/m1/goals/${goalId}/messages`);
        goalMessages = res.body.messages as ManagerMessage[];
        const reply = goalMessages.find((m) => m.kind === 'assistant');
        if (reply && reply.kind === 'assistant' && !reply.streaming) break;
        await new Promise((r) => setTimeout(r, 25));
      }

      // 1. Manager woke with goal context + goal memory + CEZ_GOAL_ID
      expect(capturedSpecs).toHaveLength(1);
      expect(capturedSpecs[0]!.userPrompt).toContain('Goal: Ship checkout');
      expect(capturedSpecs[0]!.userPrompt).toContain('Purpose: One-page checkout flow');
      expect(capturedSpecs[0]!.userPrompt).toContain('What is left for checkout?');
      expect(capturedSpecs[0]!.systemPrompt).toContain('Always squash merge checkout PRs');
      expect(capturedSpecs[0]!.env?.CEZ_GOAL_ID).toBe(goalId);

      // 2. Goal thread has both the user message and the settled assistant reply
      expect(goalMessages.map((m) => m.kind)).toEqual(['user', 'assistant']);
      const reply = goalMessages[1]!;
      expect(reply.kind === 'assistant' && reply.text).toBe('On it — shipping checkout now.');
      expect(reply.kind === 'assistant' && reply.streaming).toBe(false);

      // 3. Live events carried goalId (both manager-message and manager-delta)
      const messageEvents = emitted.filter((e) => e.event === 'manager-message');
      expect(messageEvents.length).toBeGreaterThanOrEqual(3); // user, streaming assistant, final assistant
      for (const e of messageEvents) {
        expect((e.data as { managerId: string; goalId?: string }).managerId).toBe('m1');
        expect((e.data as { managerId: string; goalId?: string }).goalId).toBe(goalId);
      }
      const deltaEvents = emitted.filter((e) => e.event === 'manager-delta');
      expect(deltaEvents.length).toBeGreaterThanOrEqual(1);
      for (const e of deltaEvents) {
        expect((e.data as { managerId: string; goalId?: string }).goalId).toBe(goalId);
      }

      // 4. Classic manager chat and Classic session state were NOT touched
      expect(managerStore.messages('m1')).toEqual([]);
      expect(managerStore.state('m1').sessionId).toBeUndefined();
      expect(goalsStore.session('m1', goalId).sessionId).toBe('goal-sess-1');

      // 5. Inactive manager returns 409
      managerStore.update('m1', (m) => ({ ...m, inactive: { since: '2026-12-01T12:00:00.000Z' } }));
      const blocked = await jsonReq(`/workspace/managers/m1/goals/${goalId}/messages`, {
        method: 'POST',
        body: { text: 'Hello while inactive' },
      });
      expect(blocked.status).toBe(409);
    } finally {
      engine.dispose();
    }
  });
  describe('answering a goal question by id (#2179)', () => {
    const askCard = (id: string, seq: number, header: string): ManagerMessage => ({
      id, seq, at: `2026-12-01T10:0${seq}:00.000Z`, kind: 'assistant', turn: 'chat', text: header, commands: [], streaming: false,
      ask: { questions: [{ header, question: `${header}?`, options: [{ label: 'A' }, { label: 'B' }] }] },
    });
    const seed = () => {
      const goal = goalsStore.create('m1', { title: 'Ship checkout' }, '2026-12-01T10:00:00.000Z');
      goalsStore.persistMessage('m1', goal.id, askCard('ask-1', 0, 'Scope'));
      goalsStore.persistMessage('m1', goal.id, askCard('ask-2', 1, 'Deadline'));
      return goal.id;
    };
    const card = (goalId: string, id: string) => goalsStore.message('m1', goalId, id) as Extract<ManagerMessage, { kind: 'assistant' }>;
    const post = (goalId: string, body: unknown) => jsonReq(`/workspace/managers/m1/goals/${goalId}/messages`, { method: 'POST', body });

    it('closes that card alone and leaves the other open', async () => {
      const goalId = seed();
      expect((await post(goalId, { text: 'Scope: A', askId: 'ask-1' })).status).toBe(201);
      expect(card(goalId, 'ask-1').askAnswer).toBe('Scope: A');
      expect(card(goalId, 'ask-2').askAnswer).toBeUndefined();
      // A closed card takes no second answer; an unknown id is a plain message.
      expect((await post(goalId, { text: 'Scope: B', askId: 'ask-1' })).status).toBe(409);
      expect(card(goalId, 'ask-1').askAnswer).toBe('Scope: A');
      expect((await post(goalId, { text: 'hello', askId: 'nope' })).status).toBe(201);
      expect(card(goalId, 'ask-2').askAnswer).toBeUndefined();
      // Composer text without an id answers nothing.
      expect((await post(goalId, { text: 'more' })).status).toBe(201);
      expect(card(goalId, 'ask-2').askAnswer).toBeUndefined();
    });

    it('answers a resend with the same idempotency key once', async () => {
      const goalId = seed();
      const idempotencyKey = '6f1c2a5e-8f0b-4c1d-9e2a-3b4c5d6e7f80';
      const first = await post(goalId, { text: 'Deadline: A', askId: 'ask-2', idempotencyKey });
      const again = await post(goalId, { text: 'Deadline: A', askId: 'ask-2', idempotencyKey });
      expect(again.status).toBe(201);
      expect(again.body).toEqual(first.body);
      expect(goalsStore.allMessages('m1', goalId).filter((m) => m.kind === 'user')).toHaveLength(1);
    });

    it('routes the id through the engine and refuses a closed card there too', async () => {
      const goalId = seed();
      const engine = new ManagerEngine({
        store: managerStore, goalsStore, emit: () => {}, projects: async () => [],
        github: { list: async () => ({ available: false, prs: [], issues: [] }), refStatus: async () => ({ available: false, reason: 'offline', recheckAfterMs: null }) },
        defaultRunner: async () => 'claude', accountError: async () => null, request: () => new Response('{}', { status: 200 }), costVisible: () => false,
        runnerFor: () => ({ backend: 'claude', run: async () => ({ exitCode: 0, text: '', toolCalls: [], tokensUsed: 0 }), interrupt: async () => {},
          startSession: () => ({ open: true, sendMessage: () => true, end: () => {}, interrupt: () => {}, result: new Promise(() => {}) }) }),
      });
      try {
        expect(engine.sendGoalMessage('m1', goalId, 'Scope: B', 'ask-1')).toMatchObject({ kind: 'user', text: 'Scope: B' });
        expect(card(goalId, 'ask-1').askAnswer).toBe('Scope: B');
        expect(card(goalId, 'ask-2').askAnswer).toBeUndefined();
        expect(engine.sendGoalMessage('m1', goalId, 'Scope: A', 'ask-1')).toEqual({ error: 'question already closed', status: 409 });
      } finally {
        engine.dispose();
      }
    });
  });

  it('settles a goal reply a restart cut off, like the Classic chat', () => {
    const goal = goalsStore.create('m1', { title: 'Ship checkout' }, '2026-12-01T10:00:00.000Z');
    goalsStore.appendUserMessage('m1', goal.id, 'What is left?', '2026-12-01T10:01:00.000Z');
    goalsStore.persistMessage('m1', goal.id, {
      id: 'cut', seq: 1, at: '2026-12-01T10:01:01.000Z', kind: 'assistant', turn: 'chat', text: 'Half a rep', commands: [], streaming: true,
    });

    // A fresh store: the process that streamed it is gone, and its live overlay with it.
    const reloaded = new GoalsStore(() => {});
    const engine = new ManagerEngine({
      store: managerStore,
      goalsStore: reloaded,
      emit: () => {},
      projects: async () => [],
      github: {
        list: async () => ({ available: false, prs: [], issues: [] }),
        refStatus: async () => ({ available: false, reason: 'offline', recheckAfterMs: null }),
      },
      defaultRunner: async () => 'claude',
      accountError: async () => null,
      request: () => new Response('{}', { status: 200 }),
      costVisible: () => false,
    });
    try {
      expect(engine.recover()).toBe(true);
      const messages = reloaded.allMessages('m1', goal.id);
      const cut = messages.find((message) => message.id === 'cut');
      expect(cut?.kind === 'assistant' && cut.streaming).toBe(false);
      expect(cut?.kind === 'assistant' && cut.stopped).toBe(true);
      expect(messages.at(-1)).toMatchObject({ kind: 'notice', text: 'cezar restarted during this reply.' });
      expect(managerStore.messages('m1')).toEqual([]);
    } finally {
      engine.dispose();
    }
  });

  it('refuses linking tasks or automation routines from projects outside manager scope', async () => {
    const goal = goalsStore.create('m1', { title: 'Scoped goal' }, '2026-12-01T12:00:00.000Z');

    const badTask = await jsonReq(`/workspace/managers/m1/goals/${goal.id}/tasks`, {
      method: 'POST',
      body: { projectId: 'p2', runId: 'r-outside' },
    });
    expect(badTask.status).toBe(403);
    expect(badTask.body).toEqual({ error: 'this manager is not connected to project p2' });

    const badAutomation = await jsonReq(`/workspace/managers/m1/goals/${goal.id}/routines`, {
      method: 'POST',
      body: { kind: 'automation', projectId: 'p2', automationId: 'a2' },
    });
    expect(badAutomation.status).toBe(403);
    expect(badAutomation.body).toEqual({ error: 'this manager is not connected to project p2' });

    // Manager jobs have no projectId and still link normally.
    const okJob = await jsonReq(`/workspace/managers/m1/goals/${goal.id}/routines`, {
      method: 'POST',
      body: { kind: 'manager-job', jobId: 'j1' },
    });
    expect(okJob.status).toBe(200);

    // Nothing from p2 was persisted on the goal.
    const stored = goalsStore.get('m1', goal.id);
    expect(stored?.taskRefs).toEqual([]);
    expect(stored?.routineRefs).toEqual([expect.objectContaining({ kind: 'manager-job', jobId: 'j1' })]);

    // Even when manager.projects === 'all', a project absent from projectSources is refused.
    managerStore.update('m1', (current) => ({ ...current, projects: 'all' }));
    const unknownProjectTask = await jsonReq(`/workspace/managers/m1/goals/${goal.id}/tasks`, {
      method: 'POST',
      body: { projectId: 'missing-project', runId: 'r-x' },
    });
    expect(unknownProjectTask.status).toBe(403);
    expect(goalsStore.get('m1', goal.id)?.taskRefs).toEqual([]);
  });

  it('loads a chat message by id from a goal thread or the workspace chat', async () => {
    const at = '2026-12-01T12:00:00.000Z';
    const goal = goalsStore.create('m1', { title: 'Checkout notes' }, at);
    const other = goalsStore.create('m1', { title: 'Billing notes' }, at);
    const user = (id: string, seq: number, text: string): ManagerMessage => ({ id, seq, at, kind: 'user', text });
    goalsStore.persistMessage('m1', goal.id, user('raised-here', 4, 'The totals drift on retry'));
    goalsStore.persistMessage('m1', other.id, user('raised-there', 1, 'Round the invoice'));
    managerStore.persistMessage('m1', user('raised-workspace', 2, 'File this on the workspace chat'));

    const here = await jsonReq('/workspace/managers/m1/chat-messages/raised-here');
    expect(here.status).toBe(200);
    expect(chatMessageLocationSchema.parse(here.body)).toMatchObject({
      message: { id: 'raised-here', text: 'The totals drift on retry' },
      thread: { kind: 'goal', goalId: goal.id },
    });
    const there = await jsonReq('/workspace/managers/m1/chat-messages/raised-there');
    expect(chatMessageLocationSchema.parse(there.body).thread).toEqual({ kind: 'goal', goalId: other.id });
    const workspace = await jsonReq('/workspace/managers/m1/chat-messages/raised-workspace');
    expect(chatMessageLocationSchema.parse(workspace.body).thread).toEqual({ kind: 'workspace' });
    expect((await jsonReq('/workspace/managers/m1/chat-messages/missing-message')).status).toBe(404);
    expect((await jsonReq('/workspace/managers/m1/chat-messages/missing-message')).body).toEqual({ error: 'message not found' });
    expect((await jsonReq('/workspace/managers/nobody/chat-messages/raised-here')).status).toBe(404);
  });
});
