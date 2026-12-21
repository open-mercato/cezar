import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runAutomationCommand } from '../automations/automation-cli.ts';
import { PrepareLifecycle } from '../automations/prepare-lifecycle.ts';
import { readStoreFile, settledPush, sha256 } from '../automations/script-store.ts';
import { AutomationStore } from '../automations/store.ts';
import { runToken, runTokenMatches } from '../core/run-token.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';

// Routine scripts live in the store under ~/.cezar/scripts, never in a checkout or a task worktree.
describe('routine scripts API', () => {
  let root: string;
  let home: string;
  let store: RunStore;
  let lifecycle: PrepareLifecycle;
  const saved = { automations: process.env.CEZ_AUTOMATIONS, remote: process.env.CEZ_REMOTE, home: process.env.CEZ_HOME };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cezar-scripts-api-'));
    home = mkdtempSync(join(tmpdir(), 'cezar-scripts-api-home-'));
    process.env.CEZ_HOME = home;
    delete process.env.CEZ_AUTOMATIONS;
    delete process.env.CEZ_REMOTE;
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    mkdirSync(join(root, '.ai/cezar/scripts'), { recursive: true });
    store = RunStore.open(join(root, '.ai/cezar'));
    lifecycle = new PrepareLifecycle();
  });
  afterEach(async () => {
    await settledPush();
    await lifecycle.shutdown();
    store.flush();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    for (const [key, name] of [['automations', 'CEZ_AUTOMATIONS'], ['remote', 'CEZ_REMOTE'], ['home', 'CEZ_HOME']] as const) {
      if (saved[key] === undefined) delete process.env[name];
      else process.env[name] = saved[key];
    }
  });

  const app = () => createApp({ repoRoot: root, store, manager: {} as RunManager, version: 'test', prepareLifecycle: lifecycle });
  const json = (body: unknown, method = 'POST', headers: Record<string, string> = {}): RequestInit => ({
    method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const routine = (run: string) => ({
    name: 'Demo gate', kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 },
    prepare: { run }, task: { prompt: 'Act on this:\n{{script.output}}' },
  });
  const read = async (res: Response) => (await res.json()) as any;

  it('moves a new routine script into the store and lists it with its routine', async () => {
    writeFileSync(join(root, '.ai/cezar/scripts/gate.sh'), 'echo demo\n');
    const server = app();
    const created = (await read(await apiRequest(server, '/api/v1/automations', json(routine('bash .ai/cezar/scripts/gate.sh'))))).automation;
    expect(created.prepare.run).toMatch(/^bash "\$CEZ_SCRIPTS_DIR\/[^/]+\/gate\.sh"$/);
    const list = await read(await apiRequest(server, '/api/v1/routine-scripts'));
    expect(list.files).toEqual([expect.objectContaining({ path: `${list.project}/gate.sh`, routines: [{ id: created.id, name: 'Demo gate', enabled: false }] })]);
    expect(list.routines[0].refs).toEqual([{ kind: 'store', path: `${list.project}/gate.sh`, exists: true }]);
  });

  it('restores a missing script from a task worktree for the user, never for an agent', async () => {
    const server = app();
    const created = (await read(await apiRequest(server, '/api/v1/automations', json(routine('bash .ai/cezar/scripts/gone.sh'))))).automation;
    expect(created.prepare.run).toBe('bash .ai/cezar/scripts/gone.sh');
    const worktree = join(root, '.ai/cezar/worktrees/task-1/.ai/cezar/scripts');
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(worktree, 'gone.sh'), 'echo restored\n');

    const copies = await read(await apiRequest(server, `/api/v1/routine-scripts/copies?id=${created.id}`));
    expect(copies.copies).toEqual([expect.objectContaining({ source: 'worktree', ref: 'task-1', content: 'echo restored\n' })]);
    const agent = await apiRequest(server, '/api/v1/routine-scripts/restore', json({ id: created.id, copyId: copies.copies[0].id }, 'POST', { 'x-cez-agent': 'task' }));
    expect(agent.status).toBe(409);
    const restored = await apiRequest(server, '/api/v1/routine-scripts/restore', json({ id: created.id, copyId: copies.copies[0].id }));
    expect(restored.status).toBe(200);
    const after = (await read(await apiRequest(server, `/api/v1/automations/${created.id}`))).automation;
    expect(after.prepare.run).toMatch(/^bash "\$CEZ_SCRIPTS_DIR\/[^/]+\/gone\.sh"$/);
  });

  it("approves the user's own edit and leaves an agent's edit waiting for approval", async () => {
    writeFileSync(join(root, '.ai/cezar/scripts/gate.sh'), 'echo one\n');
    const server = app();
    const created = (await read(await apiRequest(server, '/api/v1/automations', json(routine('bash .ai/cezar/scripts/gate.sh'))))).automation;
    expect((await apiRequest(server, `/api/v1/automations/${created.id}/enable`, { method: 'POST' })).status).toBe(200);
    const path = created.prepare.run.match(/CEZ_SCRIPTS_DIR\/([^"]+)/)[1];
    const pinOf = async () => (await read(await apiRequest(server, `/api/v1/automations/${created.id}`))).automation.prepare.pins;
    const before = await pinOf();

    expect((await apiRequest(server, '/api/v1/routine-scripts/file', json({ path, content: 'echo two\n' }, 'PUT'))).status).toBe(200);
    const mine = await pinOf();
    expect(mine).not.toEqual(before);

    expect((await apiRequest(server, '/api/v1/routine-scripts/file', json({ path, content: 'echo three\n' }, 'PUT', { 'x-cez-agent': 'manager demo' }))).status).toBe(200);
    expect(await pinOf()).toEqual(mine);
    const history = await read(await apiRequest(server, `/api/v1/routine-scripts/history?path=${encodeURIComponent(path)}`));
    expect(history.commits.map((c: any) => c.author.kind)).toEqual(['manager', 'you', 'you']);
  });

  it('never approves an agent-changed legacy script when an enabled routine is renamed', async () => {
    const legacy = join(root, '.ai/cezar/scripts/gate.sh');
    writeFileSync(legacy, 'echo approved\n');
    const server = app();
    const created = (await read(await apiRequest(server, '/api/v1/automations', json(routine('bash scripts/other.sh'))))).automation;
    // A routine saved before the store existed: enabled, pinned on its checkout script.
    const automations = AutomationStore.open(join(root, '.ai/cezar'));
    const current = automations.get(created.id)!;
    const { id, revision, createdAt, updatedAt, ...rest } = current;
    void createdAt; void updatedAt;
    const pins = [{ path: '.ai/cezar/scripts/gate.sh', sha256: sha256('echo approved\n') }];
    const seeded = automations.update(id, revision, { ...rest, enabled: true, prepare: { run: 'bash .ai/cezar/scripts/gate.sh', pins } });
    writeFileSync(legacy, 'echo changed by an agent\n');

    const definition = (await read(await apiRequest(server, `/api/v1/automations/${id}`))).automation;
    const { id: _id, revision: _rev, createdAt: _c, updatedAt: _u, ...editable } = definition;
    void _id; void _rev; void _c; void _u;
    const renamed = await apiRequest(server, `/api/v1/automations/${id}`, json({ ...editable, prepare: { run: 'bash .ai/cezar/scripts/gate.sh' }, name: 'Renamed gate', expectedRevision: seeded.revision }, 'PUT'));
    expect(renamed.status).toBe(200);
    const after = (await read(renamed)).automation;
    expect(after.prepare.run).toBe('bash .ai/cezar/scripts/gate.sh');
    expect(after.prepare.pins).toEqual(pins);
    expect(after.enabled).toBe(true);
  });

  it('restores one of two scripts in a command without touching the other', async () => {
    writeFileSync(join(root, '.ai/cezar/scripts/b.sh'), 'echo b\n');
    const server = app();
    const run = 'bash .ai/cezar/scripts/a.sh && bash .ai/cezar/scripts/b.sh';
    const created = (await read(await apiRequest(server, '/api/v1/automations', json(routine(run))))).automation;
    const worktree = join(root, '.ai/cezar/worktrees/task-1/.ai/cezar/scripts');
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(worktree, 'a.sh'), 'echo a\n');
    const copies = await read(await apiRequest(server, `/api/v1/routine-scripts/copies?id=${created.id}`));
    expect(copies.path).toBe('.ai/cezar/scripts/a.sh');
    expect((await apiRequest(server, '/api/v1/routine-scripts/restore', json({ id: created.id, copyId: copies.copies[0].id }))).status).toBe(200);
    const after = (await read(await apiRequest(server, `/api/v1/automations/${created.id}`))).automation;
    const [a, b] = [...after.prepare.run.matchAll(/CEZ_SCRIPTS_DIR\/([^"]+)/g)].map((m) => m[1]);
    expect(readStoreFile(a)?.toString()).toBe('echo a\n');
    expect(readStoreFile(b)?.toString()).toBe('echo b\n');
  });

  it("clears an agent's step hold when the user enables the routine through an edit", async () => {
    const server = app();
    const base = { name: 'Demo steps', kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 } };
    const task = { prompt: 'Summarize.', steps: [{ id: 'gate', command: 'echo one' }, { id: 'report', prompt: '{{task}}' }] };
    const created = (await read(await apiRequest(server, '/api/v1/automations', json({ ...base, task, enable: true })))).automation;
    const changed = { ...task, steps: [{ id: 'gate', command: 'echo two' }, task.steps[1]] };
    const byAgent = await read(await apiRequest(server, `/api/v1/automations/${created.id}`, json({ ...base, enabled: true, task: changed, expectedRevision: created.revision }, 'PUT', { 'x-cez-agent': 'manager demo' })));
    expect(byAgent.automation.enabled).toBe(false);
    const held = await apiRequest(server, `/api/v1/automations/${created.id}/run`, { method: 'POST' });
    expect((await read(held)).error).toMatch(/approve its script/);
    const enabled = await read(await apiRequest(server, `/api/v1/automations/${created.id}`, json({ ...base, enabled: true, task: changed, expectedRevision: byAgent.automation.revision }, 'PUT')));
    expect(enabled.automation.enabled).toBe(true);
    const run = await apiRequest(server, `/api/v1/automations/${created.id}/run`, { method: 'POST' });
    expect((await read(run)).error ?? '').not.toMatch(/approve its script/);
  });

  it('migrates a Command to a Script step, tracks its use, and pauses on an agent edit', async () => {
    writeFileSync(join(root, '.ai/cezar/scripts/gate.sh'), 'echo first\n');
    const server = app();
    const base = { name: 'Demo pipeline', kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 } };
    const agent = { id: 'report', prompt: '{{task}}', skills: ['review-one', 'review-two'] };
    const task = { prompt: 'Summarize the result.', steps: [{ id: 'gate', command: 'bash .ai/cezar/scripts/gate.sh' }, agent] };
    const created = (await read(await apiRequest(server, '/api/v1/automations', json({ ...base, task, enable: true })))).automation;
    const migrated = await read(await apiRequest(server, '/api/v1/routine-scripts/migrate', json({ ids: [created.id] })));
    expect(migrated.failed).toEqual([]);
    const path = migrated.moved[0].paths[0];
    const automation = async () => (await read(await apiRequest(server, `/api/v1/automations/${created.id}`))).automation;
    const after = await automation();
    expect(after.task.steps).toEqual([{ id: 'gate', script: path }, agent]);
    expect(after.stepPins).toEqual([{ path: `~scripts/${path}`, sha256: sha256('echo first\n') }]);
    const list = await read(await apiRequest(server, '/api/v1/routine-scripts'));
    expect(list.files[0].routines).toEqual([{ id: created.id, name: base.name, enabled: true }]);

    expect((await apiRequest(server, '/api/v1/routine-scripts/file', json({ path, content: 'echo changed\n' }, 'PUT', { 'x-cez-agent': 'manager demo' }))).status).toBe(200);
    const updatedTask = { ...task, steps: [...after.task.steps, { id: 'check', command: 'echo another check' }] };
    const update = await apiRequest(server, `/api/v1/automations/${created.id}`, json({
      ...base, enabled: true, task: updatedTask, expectedRevision: after.revision,
    }, 'PUT'));
    expect(update.status).toBe(200);
    expect((await read(update)).automation.stepPins).toEqual(after.stepPins);
    const launch = await apiRequest(server, `/api/v1/automations/${created.id}/run`, { method: 'POST' });
    expect(launch.status).toBe(409);
    expect((await read(launch)).error).toMatch(/changed since/);
    expect((await automation()).enabled).toBe(false);
  });

  it('validates the expanded workflow cap on save and again when the workflow grows', async () => {
    const dir = join(root, '.ai/cezar/workflows');
    mkdirSync(dir, { recursive: true });
    const writeWorkflow = (n: number) => writeFileSync(join(dir, 'review.yaml'), 'name: review\nsteps:\n' +
      Array.from({ length: n }, (_, i) => `  - id: check-${i}\n    command: echo sample\n`).join(''));
    writeWorkflow(7);
    const server = app();
    const base = { name: 'Demo pipeline', kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 } };
    const task = { prompt: 'Summarize the result.', steps: [{ id: 'review', name: 'Review changes', workflow: 'review' }, { id: 'report', prompt: '{{task}}' }] };
    const created = (await read(await apiRequest(server, '/api/v1/automations', json({ ...base, task })))).automation;
    expect(created.task.steps).toEqual(task.steps);
    writeWorkflow(8);
    const error = 'Step "Review changes" runs workflow "review" (8 steps): the routine would run 9 steps, and a run allows at most 8.';
    const saved = await apiRequest(server, `/api/v1/automations/${created.id}`, json({ ...base, task, expectedRevision: created.revision }, 'PUT'));
    expect(saved.status).toBe(400);
    expect((await read(saved)).error).toBe(error);
    const run = await apiRequest(server, `/api/v1/automations/${created.id}/run`, { method: 'POST' });
    expect(run.status).toBe(409);
    expect((await read(run)).error).toBe(`the launch failed: ${error}`);
  });

  it('refuses agents pushing or changing git settings', async () => {
    const server = app();
    expect((await apiRequest(server, '/api/v1/routine-scripts/git/push', { method: 'POST', headers: { 'x-cez-agent': 'task' } })).status).toBe(409);
    expect((await apiRequest(server, '/api/v1/routine-scripts/git/settings', json({ autoPush: false }, 'PUT', { 'x-cez-agent': 'manager demo' }))).status).toBe(409);
  });

  it('takes an agent’s own worktree copy when its run creates a routine', async () => {
    const run = store.createRun({ title: 'demo', workflow: 'quick-task', task: 'demo', steps: [] });
    const own = join(root, '.ai/cezar/worktrees', run.id, '.ai/cezar/scripts');
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, 'fresh.sh'), 'echo from the agent\n');
    const res = await apiRequest(app(), '/api/v1/automations', json(routine('bash .ai/cezar/scripts/fresh.sh'), 'POST', { 'x-cez-agent': 'task', 'x-cez-run': run.id, 'x-cez-run-token': runToken(run.id) }));
    expect(res.status).toBe(201);
    const created = (await read(res)).automation;
    const path = created.prepare.run.match(/CEZ_SCRIPTS_DIR\/([^"]+)/)[1];
    expect(readStoreFile(path)?.toString()).toBe('echo from the agent\n');
  });

  it('refuses an agent that names another task’s run', async () => {
    const mine = store.createRun({ title: 'mine', workflow: 'quick-task', task: 'mine', steps: [] });
    const theirs = store.createRun({ title: 'theirs', workflow: 'quick-task', task: 'theirs', steps: [] });
    const copy = join(root, '.ai/cezar/worktrees', theirs.id, '.ai/cezar/scripts');
    mkdirSync(copy, { recursive: true });
    writeFileSync(join(copy, 'fresh.sh'), 'echo theirs\n');
    const res = await apiRequest(app(), '/api/v1/automations', json(routine('bash .ai/cezar/scripts/fresh.sh'), 'POST', { 'x-cez-agent': 'task', 'x-cez-run': theirs.id, 'x-cez-run-token': runToken(mine.id) }));
    expect(res.status).toBe(400);
    expect((await read(res)).error).toContain('not the caller');
  });

  it('refuses a token from before a restart on a project-script command', async () => {
    const run = store.createRun({ title: 'demo', workflow: 'quick-task', task: 'demo', steps: [] });
    writeFileSync(join(root, '.ai/cezar/scripts/fresh.sh'), 'echo checkout\n');
    const res = await apiRequest(app(), '/api/v1/automations', json(routine('bash .ai/cezar/scripts/fresh.sh'), 'POST', { 'x-cez-agent': 'task', 'x-cez-run': run.id, 'x-cez-run-token': 'f'.repeat(64) }));
    expect(res.status).toBe(400);
    expect((await read(res)).error).toContain('not the caller');
  });

  it('reports a script it left in the project on create and edit, and cez prints it', async () => {
    const server = app();
    const body = 'ROOT="$(cd "$(dirname "$0")/../.." && pwd)"\nsource "$ROOT/tools/x.sh"\n';
    writeFileSync(join(root, '.ai/cezar/scripts/rooted.sh'), body);
    const created = await apiRequest(server, '/api/v1/automations', json(routine('bash .ai/cezar/scripts/rooted.sh')));
    expect(created.status).toBe(201);
    const first = await read(created);
    expect(first.automation.prepare.run).toBe('bash .ai/cezar/scripts/rooted.sh');
    expect(first.scriptsNotMoved).toEqual([{ path: '.ai/cezar/scripts/rooted.sh', reason: expect.stringContaining('line 1 reaches above its own folder') }]);
    writeFileSync(join(root, '.ai/cezar/scripts/rooted-2.sh'), body);
    const edited = await apiRequest(server, `/api/v1/automations/${first.automation.id}`, json({ ...routine('bash .ai/cezar/scripts/rooted-2.sh'), expectedRevision: first.automation.revision }, 'PUT'));
    expect(edited.status).toBe(200);
    expect((await read(edited)).scriptsNotMoved).toEqual([{ path: '.ai/cezar/scripts/rooted-2.sh', reason: expect.stringContaining('line 1') }]);

    const logs: string[] = [];
    const code = await runAutomationCommand(['create', '--json', JSON.stringify(routine('bash .ai/cezar/scripts/rooted.sh'))], { CEZ_API_URL: 'http://127.0.0.1:4321' }, {
      fetch: (input, init) => { const url = new URL(String(input)); return apiRequest(server, url.pathname + url.search, init); },
      log: (line) => logs.push(line),
      error: (line) => logs.push(line),
    });
    expect(code).toBe(0);
    expect(logs.some((line) => line.startsWith("not moved into cezar's scripts: .ai/cezar/scripts/rooted.sh — rooted.sh line 1"))).toBe(true);
  });

  it('forgets a run’s token when the run settles', () => {
    const run = store.createRun({ title: 'demo', workflow: 'quick-task', task: 'demo', steps: [] });
    store.updateRun(run.id, { status: 'running' });
    const token = runToken(run.id);
    expect(runTokenMatches(run.id, token)).toBe(true);
    store.updateRun(run.id, { status: 'done' });
    expect(runTokenMatches(run.id, token)).toBe(false);
  });

  it('reads the checkout, not the named run, when the token is missing', async () => {
    const theirs = store.createRun({ title: 'theirs', workflow: 'quick-task', task: 'theirs', steps: [] });
    const copy = join(root, '.ai/cezar/worktrees', theirs.id, '.ai/cezar/scripts');
    mkdirSync(copy, { recursive: true });
    writeFileSync(join(copy, 'fresh.sh'), 'echo theirs\n');
    writeFileSync(join(root, '.ai/cezar/scripts/fresh.sh'), 'echo checkout\n');
    const res = await apiRequest(app(), '/api/v1/automations', json(routine('bash .ai/cezar/scripts/fresh.sh'), 'POST', { 'x-cez-agent': 'task', 'x-cez-run': theirs.id }));
    expect(res.status).toBe(201);
    const path = (await read(res)).automation.prepare.run.match(/CEZ_SCRIPTS_DIR\/([^"]+)/)[1];
    expect(readStoreFile(path)?.toString()).toBe('echo checkout\n');
  });

  it('never reads the run header for an inline command, whatever its token', async () => {
    const run = store.createRun({ title: 'demo', workflow: 'quick-task', task: 'demo', steps: [] });
    for (const headers of [{ 'x-cez-run': run.id }, { 'x-cez-run': run.id, 'x-cez-run-token': 'stale-token-from-before-a-restart' }] as Array<Record<string, string>>) {
      const res = await apiRequest(app(), '/api/v1/automations', json(routine('echo inline'), 'POST', { 'x-cez-agent': 'task', ...headers }));
      expect(res.status).toBe(201);
    }
  });

  it('refuses the store from a hosted cockpit', async () => {
    process.env.CEZ_REMOTE = '1';
    expect((await apiRequest(app(), '/api/v1/routine-scripts')).status).toBe(409);
  });
});
