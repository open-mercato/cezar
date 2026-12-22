import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PrepareLifecycle } from '../automations/prepare-lifecycle.ts';
import { readStoreFile, settledPush } from '../automations/script-store.ts';
import { scriptRunsDir, SCRIPT_RUNS_KEPT } from '../automations/script-runs.ts';
import { ManagerStore } from '../managers/store.ts';
import type { Manager } from '@open-mercato/cezar-contract';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';

// Run and Edit with agent on the Scripts page (design 2026-12-21 scripts-run-improve).
describe('routine script runs and agent edits API', () => {
  let root: string;
  let home: string;
  let store: RunStore;
  let lifecycle: PrepareLifecycle;
  let started: Array<{ task: string; autonomous?: boolean; runner?: string; agentProfile?: string; model?: string; managerAgent?: any }>;
  let switched: Array<{ runId: string; input: { runner: string; agentProfile?: string; changedBy: string }; byUser?: boolean }>;
  let finished: string[];
  let cancelled: string[];
  const saved = { automations: process.env.CEZ_AUTOMATIONS, remote: process.env.CEZ_REMOTE, home: process.env.CEZ_HOME, dryRun: process.env.CEZ_DRY_RUN };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cezar-script-runs-'));
    home = mkdtempSync(join(tmpdir(), 'cezar-script-runs-home-'));
    process.env.CEZ_HOME = home;
    delete process.env.CEZ_AUTOMATIONS;
    delete process.env.CEZ_REMOTE;
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    store = RunStore.open(join(root, '.ai/cezar'));
    lifecycle = new PrepareLifecycle();
    started = [];
    switched = [];
    finished = [];
    cancelled = [];
  });
  afterEach(async () => {
    await settledPush();
    await lifecycle.shutdown();
    store.flush();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    for (const [key, name] of [['automations', 'CEZ_AUTOMATIONS'], ['remote', 'CEZ_REMOTE'], ['home', 'CEZ_HOME'], ['dryRun', 'CEZ_DRY_RUN']] as const) {
      if (saved[key] === undefined) delete process.env[name];
      else process.env[name] = saved[key];
    }
  });

  const manager = {
    startRun: (_workflow: unknown, input: { task: string; autonomous?: boolean; runner?: 'claude'; managerAgent?: unknown }) => {
      started.push(input);
      return store.createRun({ title: 'Edit', workflow: 'quick-task', task: input.task, steps: [], ...(input.runner ? { runner: input.runner } : {}) });
    },
    switchAgent: (runId: string, input: { runner: string; agentProfile?: string; changedBy: string }, _runner: unknown, _handoff: unknown, origin: { byUser?: boolean }) => {
      switched.push({ runId, input, byUser: origin.byUser });
      if (input.runner === 'opencode') { store.deleteRun(runId); return { error: 'task not found' }; }
      return { summary: `Switched to ${input.runner}` };
    },
    finish: (id: string) => { finished.push(id); return true; },
    cancel: (id: string) => { cancelled.push(id); return true; },
  } as unknown as RunManager;
  const app = () => createApp({ repoRoot: root, store, manager, version: 'test', prepareLifecycle: lifecycle });
  const json = (body: unknown, method = 'POST', headers: Record<string, string> = {}): RequestInit => ({
    method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const read = async (res: Response) => (await res.json()) as any;
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  /** Settle a task with this draft in its worktree. */
  function draft(taskId: string, content: string, name = 'gate.sh') {
    const worktree = join(root, `.ai/cezar/worktrees/${taskId}`);
    mkdirSync(join(worktree, '.cezar-script'), { recursive: true });
    writeFileSync(join(worktree, '.cezar-script', name), content);
    store.updateRun(taskId, { status: 'review', worktreePath: worktree });
    return worktree;
  }
  const improvements = async (server: ReturnType<typeof app>) => (await read(await apiRequest(server, '/api/v1/routine-scripts/improvements'))).improvements;

  /** A stored script, and optionally a routine gated by it. */
  async function setup(server: ReturnType<typeof app>, content: string, gate = true) {
    const project = (await read(await apiRequest(server, '/api/v1/routine-scripts'))).project as string;
    const path = `${project}/gate.sh`;
    expect((await apiRequest(server, '/api/v1/routine-scripts/file', json({ path, content }, 'PUT'))).status).toBe(200);
    const routine = gate ? (await read(await apiRequest(server, '/api/v1/automations', json({
      name: 'Sample gate', kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 },
      prepare: { run: `bash "$CEZ_SCRIPTS_DIR/${path}"` }, task: { prompt: 'Act on this:\n{{script.output}}' },
    })))).automation : undefined;
    return { path, routine };
  }

  async function settle(server: ReturnType<typeof app>, path: string, runId: string) {
    for (let i = 0; i < 200; i++) {
      const run = await read(await apiRequest(server, `/api/v1/routine-scripts/runs/${runId}?path=${encodeURIComponent(path)}`));
      if (run.status !== 'running') return run;
      await new Promise((done) => setTimeout(done, 25));
    }
    throw new Error('the run did not settle');
  }

  it('runs a gate script as its routine and says whether the agent would start', async () => {
    const server = app();
    const { path, routine } = await setup(server, 'echo "work item"\necho "token ghp_abcdefghijklmnopqrstuvwxyz0123456789" >&2\n');
    const res = await apiRequest(server, '/api/v1/routine-scripts/run', json({ path }));
    expect(res.status).toBe(200);
    const run = await settle(server, path, (await read(res)).runId);
    expect(run).toMatchObject({ status: 'done', gate: true, draft: false, automationId: routine.id, automationName: 'Sample gate' });
    expect(run.result).toMatchObject({ verdict: 'work', agentStarts: true, exitCode: 0, timedOut: false, stdout: 'work item\n' });
    expect(run.result.durationMs).toBeGreaterThanOrEqual(0);
    expect(run.result.stderr).toContain('token ');
    expect(run.result.stderr).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789');
    // Kept outside the scripts repository.
    expect(existsSync(scriptRunsDir())).toBe(true);
    expect(scriptRunsDir().startsWith(join(home, 'scripts'))).toBe(false);
  });

  it('runs an unsaved draft without changing the stored script, and keeps only the newest runs', async () => {
    const server = app();
    const { path } = await setup(server, 'echo stored\n', false);
    for (let i = 0; i < SCRIPT_RUNS_KEPT + 1; i++) {
      const res = await read(await apiRequest(server, '/api/v1/routine-scripts/run', json({ path, content: `echo draft ${i}\n` })));
      const run = await settle(server, path, res.runId);
      expect(run).toMatchObject({ status: 'done', draft: true, gate: false });
      expect(run.result.stdout).toBe(`draft ${i}\n`);
    }
    expect(readStoreFile(path)?.toString()).toBe('echo stored\n');
    const runs = (await read(await apiRequest(server, `/api/v1/routine-scripts/runs?path=${encodeURIComponent(path)}`))).runs;
    expect(runs).toHaveLength(SCRIPT_RUNS_KEPT);
    expect(runs[0].result.stdout).toBe(`draft ${SCRIPT_RUNS_KEPT}\n`);
  });

  it('refuses a run from an agent and a run of a missing script', async () => {
    const server = app();
    const { path } = await setup(server, 'echo x\n', false);
    expect((await apiRequest(server, '/api/v1/routine-scripts/run', json({ path }, 'POST', { 'x-cez-agent': 'task' }))).status).toBe(409);
    expect((await apiRequest(server, '/api/v1/routine-scripts/run', json({ path: `${path}.missing` }))).status).toBe(404);
  });

  it('stops a running script', async () => {
    const server = app();
    const { path } = await setup(server, 'sleep 30\n', false);
    const { runId } = await read(await apiRequest(server, '/api/v1/routine-scripts/run', json({ path })));
    await new Promise((done) => setTimeout(done, 100));
    expect((await read(await apiRequest(server, `/api/v1/routine-scripts/runs/${runId}/stop`, { method: 'POST' }))).ok).toBe(true);
    expect((await settle(server, path, runId)).status).toBe('stopped');
  });

  it('edits with an agent as an ordinary task, then keeps the change as you', async () => {
    const server = app();
    const { path } = await setup(server, 'echo one\n');
    const res = await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Also print two' }));
    expect(res.status).toBe(200);
    const { taskId } = await read(res);
    expect(started[0]).toMatchObject({ autonomous: true });
    expect(started[0]!.task).toContain('Also print two');
    expect(started[0]!.task).toContain('.cezar-script/gate.sh');
    // A second request for the same script waits for this one.
    expect((await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Another' }))).status).toBe(409);

    let list = (await read(await apiRequest(server, '/api/v1/routine-scripts/improvements'))).improvements;
    expect(list).toEqual([expect.objectContaining({ taskId, path, status: 'working', base: 'echo one\n' })]);

    const worktree = join(root, '.ai/cezar/worktrees/edit');
    mkdirSync(join(worktree, '.cezar-script'), { recursive: true });
    writeFileSync(join(worktree, '.cezar-script/gate.sh'), 'echo one\necho two\n');
    store.updateRun(taskId, { status: 'review', worktreePath: worktree });
    list = (await read(await apiRequest(server, '/api/v1/routine-scripts/improvements'))).improvements;
    expect(list).toEqual([expect.objectContaining({ status: 'ready', draft: 'echo one\necho two\n' })]);

    expect(list[0].draftSha256).toBe(hash('echo one\necho two\n'));
    const kept = await apiRequest(server, `/api/v1/routine-scripts/improve/${taskId}/keep`, json({ message: 'Print two as well', draftSha256: list[0].draftSha256 }));
    expect(kept.status).toBe(200);
    expect(readStoreFile(path)?.toString()).toBe('echo one\necho two\n');
    expect(finished).toEqual([taskId]);
    const history = (await read(await apiRequest(server, `/api/v1/routine-scripts/history?path=${encodeURIComponent(path)}`))).commits;
    expect(history[0]).toMatchObject({ message: 'Print two as well', author: { kind: 'you' } });
    expect((await read(await apiRequest(server, '/api/v1/routine-scripts/improvements'))).improvements).toEqual([]);
  });

  it('starts on the agent the user picked, on its account', async () => {
    process.env.CEZ_DRY_RUN = '1';
    const server = app();
    const { path } = await setup(server, 'echo one\n');
    const res = await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Print two', agent: { runner: 'claude' } }));
    expect(res.status).toBe(200);
    expect(started[0]).toMatchObject({ runner: 'claude', agentProfile: 'default' });
    expect(started[0]!.model).toBeUndefined();
    expect(await improvements(server)).toEqual([expect.objectContaining({ status: 'working', agent: { runner: 'claude' } })]);
  });

  /** A workspace listing two task accounts, each with its own model. */
  const seedWorkspace = () => new ManagerStore(() => {}).mutate(() => [{
    id: 'm1', name: 'Sample workspace', instructions: '', avatar: 0, projects: 'all', cronMinutes: 0, mergeProposals: 'chip', jobs: [], runner: 'codex',
    taskAgents: [{ runner: 'codex', model: 'gpt-5.2' }, { runner: 'claude', model: 'claude-opus-4-5' }],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }] as unknown as Manager[]);

  it('routes an unpinned edit like a workspace task, with the list as its limit fallback', async () => {
    seedWorkspace();
    const server = app();
    const { path } = await setup(server, 'echo one\n');
    expect((await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Print two' }))).status).toBe(200);
    expect(started[0]).toMatchObject({ runner: 'codex', model: 'gpt-5.2' });
    expect(started[0]!.managerAgent.fallback.map((entry: any) => [entry.provider, entry.model])).toEqual([['codex', 'gpt-5.2'], ['claude', 'claude-opus-4-5']]);
  });

  it('runs a picked account on the model its workspace configured', async () => {
    process.env.CEZ_DRY_RUN = '1';
    seedWorkspace();
    const server = app();
    const { path } = await setup(server, 'echo one\n');
    expect((await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Print two', agent: { runner: 'claude' } }))).status).toBe(200);
    expect(started[0]).toMatchObject({ runner: 'claude', model: 'claude-opus-4-5' });
    expect(started[0]!.managerAgent).toBeUndefined();
  });

  it('switches a live round to another agent from the cockpit only', async () => {
    process.env.CEZ_DRY_RUN = '1';
    const server = app();
    const { path } = await setup(server, 'echo one\n');
    const { taskId } = await read(await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Print two' })));
    const res = await apiRequest(server, `/api/v1/routine-scripts/improve/${taskId}/agent`, json({ runner: 'codex' }));
    expect(res.status).toBe(200);
    expect(await read(res)).toEqual({ summary: 'Switched to codex' });
    expect(switched).toEqual([{ runId: taskId, input: expect.objectContaining({ runner: 'codex', agentProfile: 'default', changedBy: 'you' }), byUser: true }]);
    expect((await apiRequest(server, '/api/v1/routine-scripts/improve/unknown/agent', json({ runner: 'codex' }))).status).toBe(404);
    expect((await apiRequest(server, `/api/v1/routine-scripts/improve/${taskId}/agent`, json({ runner: 'codex' }, 'POST', { 'x-cez-agent': 'task' }))).status).toBe(409);
    expect(switched).toHaveLength(1);
  });

  it('refuses to switch a finished round and treats the current account as a no-op', async () => {
    process.env.CEZ_DRY_RUN = '1';
    const server = app();
    const { path } = await setup(server, 'echo one\n');
    const { taskId } = await read(await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Print two' })));
    store.updateRun(taskId, { runner: 'claude' });
    const same = await apiRequest(server, `/api/v1/routine-scripts/improve/${taskId}/agent`, json({ runner: 'claude' }));
    expect(same.status).toBe(200);
    expect((await read(same)).summary).toMatch(/^Already on claude/);
    expect(switched).toEqual([]);
    await apiRequest(server, `/api/v1/routine-scripts/improve/${taskId}/discard`, { method: 'POST' });
    const { taskId: done } = await read(await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Print three' })));
    store.updateRun(done, { status: 'review' });
    const finished = await apiRequest(server, `/api/v1/routine-scripts/improve/${done}/agent`, json({ runner: 'codex' }));
    expect(finished.status).toBe(409);
    expect((await read(finished)).error).toMatch(/finished/);
  });

  it('answers 404 when the run disappears mid-switch', async () => {
    process.env.CEZ_DRY_RUN = '1';
    const server = app();
    const { path } = await setup(server, 'echo one\n');
    const { taskId } = await read(await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Print two' })));
    // The engine's switch finds the run gone (it deletes it, then fails), past the route's own lookup.
    const res = await apiRequest(server, `/api/v1/routine-scripts/improve/${taskId}/agent`, json({ runner: 'opencode' }));
    expect(switched).toEqual([expect.objectContaining({ runId: taskId })]);
    expect(store.getRun(taskId)).toBeUndefined();
    expect(res.status).toBe(404);
  });

  it('says what Automatic would pick now, and skips it when only the limits are asked for', async () => {
    const server = app();
    await setup(server, 'echo one\n');
    const choices = await read(await apiRequest(server, '/api/v1/routine-scripts/agents'));
    expect(choices).toMatchObject({ automatic: { runner: 'claude', agentProfile: 'default' }, limits: [] });
    expect(await read(await apiRequest(server, '/api/v1/routine-scripts/agents?automatic=0'))).toEqual({ limits: [] });
  });

  it('shows a passing retry as a retry, not as out of limits', async () => {
    const server = app();
    const { path } = await setup(server, 'echo one\n');
    const { taskId } = await read(await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Print two' })));
    const at = new Date(Date.now() + 60_000).toISOString();
    store.updateRun(taskId, { status: 'failed', autoResumeAt: at, autoResumeReason: 'transient' });
    const [row] = await improvements(server);
    expect(row).toMatchObject({ status: 'waiting', retryAt: at });
    expect(row.limitResetsAt).toBeUndefined();
  });

  it('shows a round parked on a usage limit as waiting, with its reset, and cancels it on discard', async () => {
    const server = app();
    const { path } = await setup(server, 'echo one\n');
    const { taskId } = await read(await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Print two' })));
    const resetAt = new Date(Date.now() + 3_600_000).toISOString();
    store.updateRun(taskId, { status: 'failed', autoResumeAt: resetAt, runner: 'claude', agentProfile: 'work' });
    expect(await improvements(server)).toEqual([expect.objectContaining({ status: 'waiting', limitResetsAt: resetAt, agent: { runner: 'claude', agentProfile: 'work' } })]);
    expect((await apiRequest(server, `/api/v1/routine-scripts/improve/${taskId}/discard`, { method: 'POST' })).status).toBe(200);
    expect(cancelled).toEqual([taskId]);
  });

  it('changes it further: the earlier round is set aside, so only the new one stays open', async () => {
    const server = app();
    const { path } = await setup(server, 'echo one\n');
    const first = (await read(await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Print two' })))).taskId as string;
    const worktree = join(root, '.ai/cezar/worktrees/first');
    mkdirSync(join(worktree, '.cezar-script'), { recursive: true });
    writeFileSync(join(worktree, '.cezar-script/gate.sh'), 'echo one\necho two\n');
    store.updateRun(first, { status: 'review', worktreePath: worktree });

    const res = await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'And three', fromTaskId: first }));
    expect(res.status).toBe(200);
    const second = (await read(res)).taskId as string;
    expect(started[1]!.task).toContain('echo two');
    expect(finished).toEqual([first]);
    expect((await read(await apiRequest(server, '/api/v1/routine-scripts/improvements'))).improvements.map((row: { taskId: string }) => row.taskId)).toEqual([second]);

    // Once the new round is discarded, the script is free for another request.
    expect((await apiRequest(server, `/api/v1/routine-scripts/improve/${second}/discard`, { method: 'POST' })).status).toBe(200);
    expect((await read(await apiRequest(server, '/api/v1/routine-scripts/improvements'))).improvements).toEqual([]);
    expect((await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Fresh start' }))).status).toBe(200);
  });

  it('discards a change: the task is cancelled and the script is untouched', async () => {
    const server = app();
    const { path } = await setup(server, 'echo one\n');
    const { taskId } = await read(await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Change it' })));
    store.updateRun(taskId, { status: 'running' });
    expect((await apiRequest(server, `/api/v1/routine-scripts/improve/${taskId}/discard`, { method: 'POST' })).status).toBe(200);
    expect(cancelled).toEqual([taskId]);
    expect(readStoreFile(path)?.toString()).toBe('echo one\n');
    expect((await read(await apiRequest(server, '/api/v1/routine-scripts/improvements'))).improvements).toEqual([]);
    expect(readFileSync(join(home, 'script-runs/improvements.json'), 'utf8')).toBe('[]\n');
  });

  it('changes it further from the earlier draft, as one round, and improves again after Keep', async () => {
    const server = app();
    const { path } = await setup(server, 'echo one\n');
    const first = (await read(await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Add two' })))).taskId;
    draft(first, 'echo one\necho two\n');
    const second = (await read(await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Add three', fromTaskId: first })))).taskId;
    expect(finished).toEqual([first]);
    let list = await improvements(server);
    expect(list).toEqual([expect.objectContaining({ taskId: second, base: 'echo one\necho two\n', status: 'working' })]);
    draft(second, 'echo one\necho two\necho three\n');
    list = await improvements(server);
    expect((await apiRequest(server, `/api/v1/routine-scripts/improve/${second}/keep`, json({ draftSha256: list[0].draftSha256 }))).status).toBe(200);
    expect(readStoreFile(path)?.toString()).toBe('echo one\necho two\necho three\n');
    expect(await improvements(server)).toEqual([]);
    expect((await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Add four' }))).status).toBe(200);
  });

  it('keeps only the draft the user reviewed', async () => {
    const server = app();
    const { path } = await setup(server, 'echo one\n');
    const { taskId } = await read(await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Add two' })));
    const worktree = draft(taskId, 'echo one\necho two\n');
    const reviewed = (await improvements(server))[0].draftSha256;
    writeFileSync(join(worktree, '.cezar-script/gate.sh'), 'echo one\necho surprise\n');
    const res = await apiRequest(server, `/api/v1/routine-scripts/improve/${taskId}/keep`, json({ draftSha256: reviewed }));
    expect(res.status).toBe(409);
    expect((await read(res)).error).toMatch(/not the one you reviewed/);
    expect(readStoreFile(path)?.toString()).toBe('echo one\n');
  });

  it('refuses Keep when the script changed since the agent started', async () => {
    const server = app();
    const { path } = await setup(server, 'echo one\n');
    const { taskId } = await read(await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Add two' })));
    expect((await apiRequest(server, '/api/v1/routine-scripts/file', json({ path, content: 'echo edited by hand\n' }, 'PUT'))).status).toBe(200);
    draft(taskId, 'echo one\necho two\n');
    const res = await apiRequest(server, `/api/v1/routine-scripts/improve/${taskId}/keep`, json({ draftSha256: hash('echo one\necho two\n') }));
    expect(res.status).toBe(409);
    expect((await read(res)).error).toMatch(/changed since the agent started/);
    expect(readStoreFile(path)?.toString()).toBe('echo edited by hand\n');
  });

  it('refuses a draft that is a FIFO instead of blocking on it', async () => {
    const server = app();
    const { path } = await setup(server, 'echo one\n');
    const { taskId } = await read(await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Add two' })));
    const worktree = join(root, '.ai/cezar/worktrees/fifo');
    mkdirSync(join(worktree, '.cezar-script'), { recursive: true });
    execFileSync('mkfifo', [join(worktree, '.cezar-script/gate.sh')]);
    store.updateRun(taskId, { status: 'review', worktreePath: worktree });
    expect(await improvements(server)).toEqual([expect.objectContaining({ status: 'unchanged' })]);
  });

  it('never reads a draft through a symlink', async () => {
    const server = app();
    const { path } = await setup(server, 'echo one\n');
    const { taskId } = await read(await apiRequest(server, '/api/v1/routine-scripts/improve', json({ path, request: 'Add two' })));
    const outside = join(root, 'outside.txt');
    writeFileSync(outside, 'echo outside\n');
    const worktree = join(root, '.ai/cezar/worktrees/link');
    mkdirSync(join(worktree, '.cezar-script'), { recursive: true });
    symlinkSync(outside, join(worktree, '.cezar-script/gate.sh'));
    store.updateRun(taskId, { status: 'review', worktreePath: worktree });
    expect(await improvements(server)).toEqual([expect.objectContaining({ status: 'unchanged' })]);
    expect((await apiRequest(server, `/api/v1/routine-scripts/improve/${taskId}/keep`, json({ draftSha256: hash('echo outside\n') }))).status).toBe(409);
  });
});
