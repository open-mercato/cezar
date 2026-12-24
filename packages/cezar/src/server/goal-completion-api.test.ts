import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MANAGER_TURN_TOKEN_HEADER, type GoalDetailResponse, type ManagerMessagesResponse, type ManagerSummary } from '@open-mercato/cezar-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunner, AgentRunResult, AgentRunSpec } from '../core/agent-runner.ts';
import { runManagerCommand } from '../managers/manager-cli.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp, WorkspaceEventBus } from './server.ts';

const evidence = 'Search p95 held at 205 ms for 24 hours, below the 300 ms target. Source: hourly load-test report.';
const completedTurn: AgentRunResult = { text: 'The result is ready.', toolCalls: [], tokensUsed: 0 };

describe('goal completion proposal', () => {
  let scratch: string;
  let app: ReturnType<typeof createApp>;
  let dispose: Array<() => void | Promise<void>>;
  let spec: AgentRunSpec | undefined;
  let workspace: string;
  let goal: string;
  let runs: RunStore;

  const startSession: AgentRunner['startSession'] = (runSpec) => {
    spec = runSpec;
    let resolve!: (value: AgentRunResult) => void;
    const result = new Promise<AgentRunResult>((settle) => { resolve = settle; });
    const end = () => resolve(completedTurn);
    return { result, end, interrupt: end, sendMessage: () => false, open: true };
  };
  const path = (suffix = '', id = goal) => `/workspace/managers/${workspace}/goals/${id}${suffix}`;
  const api = (path: string, body?: unknown, token?: string) => app.request(`/api/v1${path}`, {
    headers: {
      host: '127.0.0.1',
      'content-type': 'application/json',
      ...(token ? { [MANAGER_TURN_TOKEN_HEADER]: token } : {}),
    },
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  });
  const createGoal = async (title: string) => {
    const response = await api(`/workspace/managers/${workspace}/goals`, { title, purpose: 'Search p95 under 300 ms for 24 hours.' });
    expect(response.status).toBe(201);
    return ((await response.json()) as GoalDetailResponse).goal.id;
  };
  const detail = async () => (await (await api(path())).json()) as GoalDetailResponse;
  const messages = async (query = '') => ((await (await api(path(`/messages${query}`))).json()) as ManagerMessagesResponse).messages;
  const propose = (token?: string, id = goal, source = evidence) => api(path('/completion-proposals', id), { evidence: source }, token);
  const settle = (actionId: string, input: unknown, token?: string, id = goal) =>
    api(path(`/completion-proposals/${actionId}/decision`, id), input, token);
  const turn = async () => {
    expect((await api(path('/messages'), { text: 'Search looks done.' })).status).toBe(201);
    await vi.waitFor(() => expect(spec?.env?.CEZ_MANAGER_TURN_TOKEN).toBeTruthy());
    return spec!.env!.CEZ_MANAGER_TURN_TOKEN!;
  };
  const proposeFromTurn = async (token: string) => {
    const response = await propose(token);
    expect(response.status).toBe(201);
    return ((await response.json()) as { actionId: string }).actionId;
  };

  beforeEach(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'cezar-goal-completion-'));
    vi.stubEnv('CEZ_HOME', join(scratch, 'cezar-home'));
    vi.stubEnv('CEZ_DRY_RUN', '1');
    vi.stubEnv('CEZ_MANAGERS', undefined);
    vi.stubEnv('CEZ_SKILLS_AUTO_UPDATE', '0');
    spec = undefined;
    dispose = [];
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: scratch, timeout: 5000 });
    runs = RunStore.open(join(scratch, '.ai/cezar'));
    app = createApp({
      repoRoot: scratch,
      version: 'test',
      store: runs,
      manager: { isActive: () => false } as unknown as RunManager,
      managerRunnerFor: () => ({ backend: 'claude', startSession }) as AgentRunner,
      workspaceEvents: new WorkspaceEventBus(),
      onDispose: (fn) => dispose.push(fn),
    });
    const created = await api('/workspace/managers', {
      name: 'Search', instructions: '', projects: 'all', cronMinutes: 0,
    });
    expect(created.status).toBe(201);
    workspace = ((await created.json()) as ManagerSummary).id;
    expect((await app.request(`/api/v1/workspace/managers/${workspace}`, {
      method: 'PATCH',
      headers: { host: '127.0.0.1', 'content-type': 'application/json' },
      body: JSON.stringify({ jobs: [{ name: 'Search check', prompt: 'Check search latency', everyMinutes: 60, enabled: true }] }),
    })).status).toBe(200);
    goal = await createGoal('Make search faster');
  });

  afterEach(async () => {
    for (const fn of dispose.reverse()) await fn();
    vi.unstubAllEnvs();
    rmSync(scratch, { recursive: true, force: true });
  });

  it('proposes through the CLI only for its active goal, then closes and reopens through the existing lifecycle', async () => {
    const token = await turn();
    const other = await createGoal('Other goal');
    expect((await propose()).status).toBe(403);
    expect((await propose('expired')).status).toBe(403);
    expect((await propose(token, other)).status).toBe(403);
    expect((await propose(token, goal, ' ')).status).toBe(400);
    expect((await messages()).some((message) => message.kind === 'action')).toBe(false);
    expect((await detail()).goal.status).toBe('active');

    const output = vi.fn();
    const error = vi.fn();
    const exitCode = await runManagerCommand(['goal', 'propose-completion', '--file', 'files/search.md'], {
      CEZ_API_URL: 'http://127.0.0.1', CEZ_MANAGER_ID: workspace, CEZ_GOAL_ID: goal, CEZ_MANAGER_TURN_TOKEN: token,
    }, {
      fetch: async (url, init) => {
        const headers = new Headers(init?.headers);
        headers.set('host', '127.0.0.1');
        return app.request(String(url), { ...init, headers });
      },
      readFile: async () => evidence, log: output, error,
    });
    expect(error).not.toHaveBeenCalled();
    expect(exitCode).toBe(0);
    const actionId = await proposeFromTurn(token);
    expect(output).toHaveBeenCalledWith(expect.stringContaining(actionId));
    expect((await api(path('/messages'), { text: 'Does that cover every region?' })).status).toBe(201);
    expect((await messages('?limit=1'))).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: actionId, action: { type: 'complete-goal', goalTitle: 'Make search faster', evidence }, status: 'pending' }),
    ]));
    expect((await api(path('/done'), {}, token)).status).toBe(403);
    expect((await settle(actionId, { decision: 'approve' }, token)).status).toBe(403);
    expect((await settle(actionId, { decision: 'approve' }, undefined, other)).status).toBe(404);

    const routines = (await (await api(`/workspace/managers/${workspace}/routines`)).json()) as { routines: GoalDetailResponse['routines'] };
    const source = routines.routines[0]?.source;
    expect(source).toMatchObject({ kind: 'manager-job' });
    if (source?.kind !== 'manager-job') throw new Error('Expected the search check job.');
    expect((await api(path('/routines'), { kind: 'manager-job', jobId: source.jobId })).status).toBe(200);

    const replies = await Promise.all([
      settle(actionId, { decision: 'approve', openBranches: ['cez/regional-load'], openChecklistItems: ['Ignored item'] }),
      settle(actionId, { decision: 'reject' }),
    ]);
    expect(replies.map((reply) => reply.status)).toEqual([200, 409]);
    expect((await detail()).goal).toMatchObject({ status: 'done', routineRefs: [{ pausedWithGoal: true }] });
    expect((await detail()).routines[0]?.enabled).toBe(false);
    expect(await messages()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: actionId, status: 'done', result: 'Marked done' }),
      expect.objectContaining({ kind: 'notice', text: 'Marked done with 1 branch still open: cez/regional-load.' }),
    ]));

    expect((await api(path('/resume'), { resumeRoutines: true })).status).toBe(200);
    expect((await detail()).goal.status).toBe('active');
    expect((await detail()).routines[0]?.enabled).toBe(true);
    expect((await settle(actionId, { decision: 'approve' })).status).toBe(409);
  });

  it.each([undefined, 'Verify regional load first.'])('keeps the goal open and records the explicit answer %s', async (remaining) => {
    const token = await turn();
    const actionId = await proposeFromTurn(token);
    expect((await settle(actionId, { decision: 'reject', ...(remaining ? { remaining } : {}) })).status).toBe(200);
    expect((await detail()).goal.status).toBe('active');
    const history = await messages();
    expect(history).toEqual(expect.arrayContaining([expect.objectContaining({ id: actionId, status: 'rejected', result: 'Kept open' })]));
    expect(history.filter((message) => message.kind === 'user').map((message) => message.text)).toEqual(
      ['Search looks done.', ...(remaining ? [remaining] : [])],
    );
  });

  it('clears a pending card when the goal is marked done manually', async () => {
    const actionId = await proposeFromTurn(await turn());
    expect((await api(path('/done'), {})).status).toBe(200);
    expect((await api(path('/resume'), {})).status).toBe(200);
    expect((await detail()).goal.status).toBe('active');
    expect(await messages()).toEqual(expect.arrayContaining([expect.objectContaining({ id: actionId, status: 'dismissed' })]));
    expect((await settle(actionId, { decision: 'approve' })).status).toBe(409);
  });

  it('marks a goal done anyway with its open branches named, ignoring a pre-removal checklist list', async () => {
    const open = Array.from({ length: 75 }, (_, i) => `cez/open-${i}`);
    expect((await api(path('/done'), { openBranches: open, openChecklistItems: ['Old item'] })).status).toBe(200);
    expect((await detail()).goal.status).toBe('done');
    const texts = (await messages()).flatMap((message) => ('text' in message && typeof message.text === 'string' ? [message.text] : []));
    expect(texts.some((text) => text.includes('75 branches still open') && text.includes('cez/open-74'))).toBe(true);
    expect(texts.some((text) => text.includes('Old item'))).toBe(false);
  });

  it('names the goal\'s merged pull requests in the proposal evidence, once', async () => {
    const projects = (await (await api('/projects')).json()) as { projects: Array<{ id: string }> };
    const projectId = projects.projects[0]!.id;
    const merged = runs.createRun({ title: 'Speed up search', workflow: 'quick-task', task: 't', steps: [] });
    runs.updateRun(merged.id, { status: 'done', prEnded: { number: 41, state: 'merged', at: '2026-12-01T10:00:00.000Z' } });
    const open = runs.createRun({ title: 'Cache results', workflow: 'quick-task', task: 't', steps: [] });
    runs.updateRun(open.id, { status: 'done', prEnded: { number: 42, state: 'closed', at: '2026-12-01T10:00:00.000Z' } });
    for (const runId of [merged.id, open.id]) expect((await api(path('/tasks'), { projectId, runId })).status).toBe(200);
    const actionId = await proposeFromTurn(await turn());
    const card = (await messages()).find((message) => message.id === actionId);
    const written = card?.kind === 'action' && card.action.type === 'complete-goal' ? card.action.evidence : '';
    expect(written).toBe(`${evidence}\n\nMerged pull requests: [[pr:${projectId}/41]]`);
  });

  it('merging a goal via the merge route dismisses pending completion and split cards on the source', async () => {
    const other = await createGoal('Target goal');
    const token = await turn();
    const completionId = await proposeFromTurn(token);
    const splitRes = await api(`/workspace/managers/${workspace}/actions`, {
      action: { type: 'split', goalId: goal, title: 'Separate work', text: 'Separate work' },
      reason: 'belongs elsewhere',
    }, token);
    expect(splitRes.status).toBe(201);
    const { actionId: splitId } = (await splitRes.json()) as { actionId: string };

    const mergeRes = await api(path('/merge'), { targetGoalId: other });
    expect(mergeRes.status).toBe(200);
    expect(await messages()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: completionId, status: 'dismissed', result: 'Goal merged' }),
    ]));
    const wsMsgs = (await (await api(`/workspace/managers/${workspace}/messages`)).json()) as ManagerMessagesResponse;
    expect(wsMsgs.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: splitId, status: 'dismissed', result: 'Goal merged' }),
    ]));
  });
});
