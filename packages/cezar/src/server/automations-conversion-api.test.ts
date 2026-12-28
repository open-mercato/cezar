import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { AutomationProposalResponse, Manager } from '@open-mercato/cezar-contract';
import { PrepareLifecycle } from '../automations/prepare-lifecycle.ts';
import { AutomationConversionStore } from '../automations/conversion-store.ts';
import { AutomationStore } from '../automations/store.ts';
import { runAutomationCommand } from '../automations/automation-cli.ts';
import { runGoalCommand } from '../managers/goal-cli.ts';
import { buildWorkspaceRoutines } from '../managers/routines.ts';
import { ManagerStore } from '../managers/store.ts';
import { GoalsStore } from '../managers/goals-store.ts';
import { JobConversionHosts } from '../automations/conversion-store.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { inspectScriptFile } from '../automations/conversion-script-file.ts';
import { readStoreFile } from '../automations/script-store.ts';
import { runToken } from '../core/run-token.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';
import { jobRevision } from './automation-conversion-routes.ts';
import { agentAccountsPath } from '../paths.ts';

describe('automation API — conversion to script', () => {
  let root: string;
  let home: string;
  let store: RunStore;
  let lifecycle: PrepareLifecycle;
  const saved = { automations: process.env.CEZ_AUTOMATIONS, remote: process.env.CEZ_REMOTE };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cezar-conv-api-'));
    home = mkdtempSync(join(tmpdir(), 'cezar-conv-api-home-'));
    process.env.CEZ_HOME = home;
    delete process.env.CEZ_AUTOMATIONS;
    delete process.env.CEZ_REMOTE;
    mkdirSync(join(root, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(root, '.ai/cezar'));
    lifecycle = new PrepareLifecycle();
  });

  afterEach(async () => {
    await lifecycle.shutdown();
    store.flush();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    delete process.env.CEZ_HOME;
    for (const [key, name] of [['automations', 'CEZ_AUTOMATIONS'], ['remote', 'CEZ_REMOTE']] as const) {
      if (saved[key] === undefined) delete process.env[name];
      else process.env[name] = saved[key];
    }
  });

  const app = () => createApp({ repoRoot: root, store, manager: {} as RunManager, version: 'test', prepareLifecycle: lifecycle });
  const json = (body: unknown, method = 'POST', headers: Record<string, string> = {}): RequestInit => ({
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

  const baseSchedule = {
    name: 'Nightly dependency audit',
    kind: 'schedule',
    schedule: { type: 'daily', hour: 3, minute: 0 },
    task: { prompt: 'Run npm audit and open a PR for high advisories.', model: 'claude-sonnet-4-5' },
  };

  const create = async (server: ReturnType<typeof app>, body: unknown = baseSchedule) =>
    ((await (await apiRequest(server, '/api/v1/automations', json(body))).json()) as any).automation;

  const sampleProposal = (automationId: string, baseRevision: number, overrides: Record<string, unknown> = {}) => ({
    automationId,
    baseRevision,
    choice: 'gate',
    summary: 'Run npm audit first; start the agent only when high advisories exist.',
    change: {
      prepare: { run: 'echo "advisory"', output: 'text', agentWhen: 'always' },
      prompt: 'Fix these advisories:\n{{script.output}}',
    },
    replay: [{ occurrenceAt: '2026-12-17T03:00:00.000Z', actual: 'nothing', predicted: 'nothing' }],
    estimate: {
      tokensPerOccurrenceNow: 40000,
      tokensPerOccurrenceAfter: [5000, 10000],
      agentRunsPerWeekAfter: 1,
      confidence: 'high',
      dependsOn: 'how often advisories appear',
    },
    risks: ['Needs registry access.'],
    sideEffects: false,
    ...overrides,
  });

  it('refuses automation writes from a converter run while allowing proposal submission and normal task updates', async () => {
    const server = app();
    const created = await create(server);

    const convStore = new AutomationConversionStore(join(root, '.ai/cezar'));
    convStore.setActiveConverter(created.id, {
      runId: 'converter-run-1',
      projectId: 'default',
      startedAt: new Date().toISOString(),
    });

    // Converter run CAN submit a proposal
    const putProp = await apiRequest(
      server,
      `/api/v1/automations/${created.id}/proposal`,
      json(sampleProposal(created.id, created.revision), 'PUT', { 'x-cez-agent': 'task', 'x-cez-run': 'converter-run-1', 'x-cez-run-token': runToken('converter-run-1') }),
    );
    expect(putProp.status).toBe(200);
    // Naming the converter with another run's token is refused.
    const wrong = await apiRequest(server, `/api/v1/automations/${created.id}/proposal`,
      json(sampleProposal(created.id, created.revision), 'PUT', { 'x-cez-agent': 'task', 'x-cez-run': 'converter-run-1', 'x-cez-run-token': runToken('other-run-2') }));
    expect(wrong.status).toBe(409);

    // Converter run CANNOT update, pause, apply, or revert the routine
    const convUpdate = await apiRequest(
      server,
      `/api/v1/automations/${created.id}`,
      json({ ...baseSchedule, name: 'Hacked', expectedRevision: created.revision }, 'PUT', { 'x-cez-agent': 'task', 'x-cez-run': 'converter-run-1' }),
    );
    expect(convUpdate.status).toBe(409);

    const convPause = await apiRequest(
      server,
      `/api/v1/automations/${created.id}/pause`,
      { method: 'POST', headers: { 'x-cez-agent': 'task', 'x-cez-run': 'converter-run-1' } },
    );
    expect(convPause.status).toBe(409);

    const convApply = await apiRequest(
      server,
      `/api/v1/automations/${created.id}/proposal/apply`,
      json({}, 'POST', { 'x-cez-agent': 'task', 'x-cez-run': 'converter-run-1' }),
    );
    expect(convApply.status).toBe(409);

    // Converter run CANNOT create new automations or delete proposals
    const convCreate = await apiRequest(
      server,
      '/api/v1/automations',
      json(baseSchedule, 'POST', { 'x-cez-agent': 'task', 'x-cez-run': 'converter-run-1' }),
    );
    expect(convCreate.status).toBe(409);

    const convDeleteProp = await apiRequest(
      server,
      `/api/v1/automations/${created.id}/proposal`,
      { method: 'DELETE', headers: { 'x-cez-agent': 'task', 'x-cez-run': 'converter-run-1' } },
    );
    expect(convDeleteProp.status).toBe(409);

    // Another (non-converter) task CAN still update the routine
    const otherTaskUpdate = await apiRequest(
      server,
      `/api/v1/automations/${created.id}`,
      json({ ...baseSchedule, name: 'Renamed by normal task', expectedRevision: created.revision }, 'PUT', { 'x-cez-agent': 'task', 'x-cez-run': 'other-run-2' }),
    );
    expect(otherTaskUpdate.status).toBe(200);
  });

  it('reads the whole week for Cost, not only the newest 100 log rows', async () => {
    const server = app();
    const created = await create(server);
    const automations = AutomationStore.open(join(root, '.ai/cezar'));
    const now = Date.now();
    const run = store.createRun({ title: 'Sample review', workflow: 'quick-task', task: 'prompt', steps: [] });
    store.updateRun(run.id, { status: 'done', tokensUsed: 120_000 });
    // The agent run sits behind 150 quiet checks, all within the week.
    automations.appendLog({ automationId: created.id, revision: created.revision, result: 'launched', runId: run.id, ts: new Date(now - 2 * 24 * 60 * 60_000).toISOString() });
    for (let i = 150; i > 0; i -= 1) {
      automations.appendLog({ automationId: created.id, revision: created.revision, result: 'nothing-to-do', ts: new Date(now - i * 5 * 60_000).toISOString() });
    }
    const body = (await (await apiRequest(server, `/api/v1/automations/${created.id}/proposal`)).json()) as AutomationProposalResponse;
    expect(body.cost.tokensThisWeek).toBe(120_000);
    expect(body.cost.tokensPerRun).toBe(120_000);
    expect(body.cost.perWeek).toBe(151);
  });

  it('gives the converter the same tokens as Cost: each run with its dispatched sub-tasks', async () => {
    let brief = '';
    const fakeManager = {
      startRun: (_wf: unknown, input: { task?: string }) => {
        brief = input.task ?? '';
        return store.createRun({ title: 'temp', workflow: 'quick-task', task: 'prompt', steps: [] });
      },
    } as unknown as RunManager;
    const server = createApp({ repoRoot: root, store, manager: fakeManager, version: 'test', prepareLifecycle: lifecycle });
    const created = await create(server);
    const automations = AutomationStore.open(join(root, '.ai/cezar'));
    const run = store.createRun({ title: 'Sample review', workflow: 'quick-task', task: 'prompt', steps: [] });
    store.updateRun(run.id, { status: 'done', tokensUsed: 70_000 });
    const child = store.createRun({ title: 'Sample sub-task', workflow: 'quick-task', task: 'prompt', steps: [] });
    store.updateRun(child.id, { status: 'done', tokensUsed: 30_000, dispatch: { parentRunId: run.id } } as never);
    automations.appendLog({ automationId: created.id, revision: created.revision, result: 'launched', runId: run.id, ts: new Date(Date.now() - 24 * 60 * 60_000).toISOString() });

    const cost = ((await (await apiRequest(server, `/api/v1/automations/${created.id}/proposal`)).json()) as AutomationProposalResponse).cost;
    expect(cost.tokensThisWeek).toBe(100_000);
    expect((await apiRequest(server, `/api/v1/automations/${created.id}/convert`, json({}))).status).toBe(201);
    expect(brief).toContain('- Total tokens: 100000');
    expect(brief).toContain('- Tokens: 100000');
  });

  it('counts a round whose polling lease was held elsewhere as quiet, in Cost and the Runs list', async () => {
    const server = app();
    const created = await create(server);
    const automations = AutomationStore.open(join(root, '.ai/cezar'));
    const row = { automationId: created.id, revision: created.revision };
    const run = store.createRun({ title: 'Sample review', workflow: 'quick-task', task: 'prompt', steps: [] });
    store.updateRun(run.id, { status: 'done', tokensUsed: 40_000, titleSummary: 'Opened a pull request.' });
    automations.appendLog({ ...row, result: 'launched', runId: run.id, ts: new Date(Date.now() - 3 * 60 * 60_000).toISOString() });
    // What the runner writes when another process held the lease after the script ran (`skipPrepared`).
    automations.appendLog({ ...row, result: 'skipped', reason: 'Another launch held the automation lease after the script finished. Retry it from the log.', script: { verdict: 'work', exitCode: 0, durationMs: 40, agentStarted: false }, ts: new Date(Date.now() - 2 * 60 * 60_000).toISOString() });

    const cost = ((await (await apiRequest(server, `/api/v1/automations/${created.id}/proposal`)).json()) as AutomationProposalResponse).cost;
    expect(cost.nothingShare).toBe(50);
    const [routine] = buildWorkspaceRoutines({
      manager: { id: 'mgr-1', name: 'Workspace', jobs: [], projects: ['default'] } as unknown as Manager,
      projects: [{ projectId: 'default', root, dataDir: join(root, '.ai/cezar'), runs: store.listRuns() }],
      goals: [],
      messages: [],
    });
    expect(routine?.week).toMatchObject({ runs: 2, nothing: 1 });
  });

  it('leaves out a run another automation started, in Cost and the Runs list alike', async () => {
    const server = app();
    const created = await create(server);
    const automations = AutomationStore.open(join(root, '.ai/cezar'));
    const row = { automationId: created.id, revision: created.revision };
    const own = store.createRun({ title: 'Sample review', workflow: 'quick-task', task: 'prompt', steps: [] });
    store.updateRun(own.id, { status: 'done', tokensUsed: 40_000 });
    const foreign = store.createRun({ title: 'Other routine', workflow: 'quick-task', task: 'prompt', steps: [] });
    store.updateRun(foreign.id, { status: 'done', tokensUsed: 900_000, automation: { automationId: 'other-routine', receiptId: 'rcpt-other' } } as never);
    automations.appendLog({ ...row, result: 'launched', runId: own.id, ts: new Date(Date.now() - 3 * 60 * 60_000).toISOString() });
    automations.appendLog({ ...row, result: 'launched', runId: foreign.id, ts: new Date(Date.now() - 2 * 60 * 60_000).toISOString() });

    const cost = ((await (await apiRequest(server, `/api/v1/automations/${created.id}/proposal`)).json()) as AutomationProposalResponse).cost;
    expect(cost).toMatchObject({ tokensThisWeek: 40_000, perWeek: 1 });
    // No `findAutomationRun` lookup passed: the Runs list still skips it.
    const [routine] = buildWorkspaceRoutines({
      manager: { id: 'mgr-1', name: 'Workspace', jobs: [], projects: ['default'] } as unknown as Manager,
      projects: [{ projectId: 'default', root, dataDir: join(root, '.ai/cezar'), runs: store.listRuns() }],
      goals: [],
      messages: [],
    });
    expect(routine?.week.runs).toBe(cost.perWeek);
    expect(routine?.runs).toHaveLength(1);
  });

  it('keeps an infrequent routine\'s older runs in Cost', async () => {
    const server = app();
    const created = await create(server);
    const automations = AutomationStore.open(join(root, '.ai/cezar'));
    const run = store.createRun({ title: 'Monthly report', workflow: 'quick-task', task: 'prompt', steps: [] });
    store.updateRun(run.id, { status: 'done', tokensUsed: 90_000 });
    automations.appendLog({ automationId: created.id, revision: created.revision, result: 'launched', runId: run.id, ts: new Date(Date.now() - 30 * 24 * 60 * 60_000).toISOString() });
    const body = (await (await apiRequest(server, `/api/v1/automations/${created.id}/proposal`)).json()) as AutomationProposalResponse;
    expect(body.cost.tokensPerRun).toBe(90_000);
    expect(body.cost.trend.runs).toHaveLength(1);
  });

  it('shows a script gate per agent run and counts the same rounds as the Runs list', async () => {
    const server = app();
    const created = await create(server, { ...baseSchedule, prepare: { run: 'node scripts/sample-gate.mjs', output: 'json', agentWhen: 'output' } });
    expect(created.prepare?.agentWhen).toBe('output');
    const automations = AutomationStore.open(join(root, '.ai/cezar'));
    const now = Date.now();
    const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
    const row = { automationId: created.id, revision: created.revision };
    const run = store.createRun({ title: 'Sample review', workflow: 'quick-task', task: 'prompt', steps: [] });
    store.updateRun(run.id, { status: 'done', tokensUsed: 80_000 });
    automations.appendLog({ ...row, result: 'launched', runId: run.id, ts: at(300), script: { verdict: 'work', exitCode: 0, durationMs: 40, agentStarted: true } });
    for (let i = 0; i < 12; i += 1) automations.appendLog({ ...row, result: 'nothing-to-do', ts: at(290 - i * 5) });
    // Rounds Cost used to drop: a skip with no task, and a failed script round.
    automations.appendLog({ ...row, result: 'skipped', reason: 'The previous round is still running.', ts: at(200) });
    automations.appendLog({ ...row, result: 'error', reason: 'Sample failure.', ts: at(100) });

    const cost = ((await (await apiRequest(server, `/api/v1/automations/${created.id}/proposal`)).json()) as AutomationProposalResponse).cost;
    expect(cost).toMatchObject({ perAgentRun: true, agentRunsSampled: 1, tokensPerRun: 80_000, tokensThisWeek: 80_000, perWeek: 15 });
    expect(cost.signal).toBeNull();

    const fakeManager = { id: 'mgr-1', name: 'Workspace', jobs: [], projects: ['default'] } as unknown as Manager;
    const [routine] = buildWorkspaceRoutines({
      manager: fakeManager,
      projects: [{ projectId: 'default', root, dataDir: join(root, '.ai/cezar'), runs: store.listRuns() }],
      goals: [],
      messages: [],
    });
    // The Runs list: 15 rounds, 13 quiet checks (12 + the skip), 1 failed, 1 that did something.
    expect(routine?.week).toMatchObject({ runs: 15, nothing: 13, failed: 1, done: 1 });
    expect(cost.perWeek).toBe(routine?.week.runs);
    expect(cost.nothingShare).toBe(Math.round((routine!.week.nothing / routine!.week.runs) * 100));
    expect(routine?.conversion?.nothingShare).toBe(cost.nothingShare);
  });

  it('refuses stale baseRevision and secret-named env keys in proposals', async () => {
    const server = app();
    const created = await create(server);

    const stale = await apiRequest(
      server,
      `/api/v1/automations/${created.id}/proposal`,
      json(sampleProposal(created.id, created.revision + 5), 'PUT'),
    );
    expect(stale.status).toBe(409);

    const secretEnv = await apiRequest(
      server,
      `/api/v1/automations/${created.id}/proposal`,
      json(sampleProposal(created.id, created.revision, {
        change: {
          prepare: { run: 'echo hi', env: { GITHUB_TOKEN: 'plain' } },
          prompt: 'Fix {{script.output}}',
        },
      }), 'PUT'),
    );
    expect(secretEnv.status).toBe(400);
    expect(((await secretEnv.json()) as any).error).toContain('secret-named');
  });

  it('refuses a script inlined into the command, on propose and on apply of a stored proposal', async () => {
    const server = app();
    const created = await create(server);
    const put = (run: string) => apiRequest(server, `/api/v1/automations/${created.id}/proposal`, json(sampleProposal(created.id, created.revision, {
      change: { prepare: { run, output: 'json' }, prompt: 'Handle {{script.output}}' },
    }), 'PUT'));
    for (const run of [
      `node --input-type=module-typescript -e 'console.log("[]")'`,
      `python3 -c 'print("[]")'`,
      `bash -c '${'echo sample; '.repeat(30)}'`,
      `bash <<'EOF'\necho '[]'\nEOF`,
    ]) {
      const res = await put(run);
      expect(res.status, run).toBe(400);
      expect(((await res.json()) as any).error).toMatch(/inline/);
    }
    for (const run of ['bash .ai/cezar/scripts/sample.sh', 'node .ai/cezar/scripts/sample.ts', `bash -c 'echo "[]"'`, 'gh pr list --json number | jq -c .']) {
      expect((await put(run)).status, run).toBe(200);
    }

    // A proposal stored before the rule: Apply refuses it and says to ask for a file.
    const conversions = new AutomationConversionStore(join(root, '.ai/cezar'));
    conversions.setProposal({
      ...sampleProposal(created.id, created.revision, { change: { prepare: { run: `node -e 'console.log(1)'`, output: 'text' }, prompt: 'Go' } }),
      converterRunId: 'manual', createdAt: new Date().toISOString(),
    } as any);
    const applied = await apiRequest(server, `/api/v1/automations/${created.id}/proposal/apply`, json({}));
    expect(applied.status).toBe(409);
    expect(((await applied.json()) as any).error).toMatch(/Ask for changes/);
  });

  it('refuses a script file the converter run has neither in its worktree nor on its own branch', async () => {
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: root, stdio: 'pipe' });
    const commitOn = (branch: string, path: string) => {
      git('checkout', '-qb', branch, 'main');
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), 'echo "[]"\n');
      git('add', '-f', path);
      git('commit', '-qm', 'script');
      git('checkout', '-q', 'main');
    };
    git('init', '-q', '-b', 'main');
    writeFileSync(join(root, '.gitignore'), '.ai/\n');
    git('add', '.gitignore');
    git('commit', '-qm', 'init');
    git('branch', 'cez/sample-conv');
    // Another branch has the file: the proposal may name it, but only the run's own branch counts.
    commitOn('cez/other-task', '.ai/cezar/scripts/sample.sh');
    const server = app();
    const created = await create(server);
    const run = store.createRun({ title: 'Sample converter', workflow: 'quick-task', task: 'prompt', steps: [] });
    store.updateRun(run.id, { branch: 'cez/sample-conv' });
    // A submitted proposal ends the converter's turn; each try comes from it running again.
    const put = (path = '.ai/cezar/scripts/sample.sh') => (new AutomationConversionStore(join(root, '.ai/cezar')).setActiveConverter(created.id, { runId: run.id, projectId: 'default', startedAt: new Date().toISOString() }), apiRequest(server, `/api/v1/automations/${created.id}/proposal`, json(sampleProposal(created.id, created.revision, {
      change: { prepare: { run: `bash ${path}`, output: 'json' }, prompt: 'Handle {{script.output}}' },
      scriptFiles: [{ path, branch: 'cez/other-task' }],
      converterRunId: run.id,
    }), 'PUT')));

    const nowhere = await put();
    expect(nowhere.status).toBe(400);
    expect(((await nowhere.json()) as any).error).toMatch(/not in your worktree or committed on cez\/sample-conv.*git add -f \.ai\/cezar\/scripts\/sample\.sh/);

    // A store-bound script need not be committed: apply takes it from the converter's worktree.
    const inWorktree = join(root, '.ai/cezar/worktrees', run.id, '.ai/cezar/scripts/sample.sh');
    mkdirSync(dirname(inWorktree), { recursive: true });
    writeFileSync(inWorktree, 'echo "[]"\n');
    expect((await put()).status).toBe(200);
    rmSync(join(root, '.ai/cezar/worktrees', run.id), { recursive: true, force: true });
    expect((await put()).status).toBe(400);
    git('branch', '-q', '-D', 'cez/sample-conv');
    commitOn('cez/sample-conv', '.ai/cezar/scripts/sample.sh');
    expect((await put()).status).toBe(200);

    // A file outside the store folder must land, so it must be committed on the run's branch.
    commitOn('cez/other-task-2', 'scripts/gate.sh');
    const landing = await put('scripts/gate.sh');
    expect(landing.status).toBe(400);
  });

  it('applies a proposal paused with conversion.previous, and reverts back to previous exactly', async () => {
    const server = app();
    const created = await create(server);
    // Enable first so we can verify Apply pauses a script conversion
    const enabledRes = await apiRequest(server, `/api/v1/automations/${created.id}/enable`, json({}));
    expect(enabledRes.status).toBe(200);
    const enabled = ((await enabledRes.json()) as any).automation;
    expect(enabled.enabled).toBe(true);

    const propRes = await apiRequest(
      server,
      `/api/v1/automations/${created.id}/proposal`,
      json(sampleProposal(created.id, enabled.revision), 'PUT'),
    );
    expect(propRes.status).toBe(200);

    const getRes = await apiRequest(server, `/api/v1/automations/${created.id}/proposal`);
    expect(getRes.status).toBe(200);
    const detail = (await getRes.json()) as AutomationProposalResponse;
    expect(detail.proposal?.choice).toBe('gate');
    expect(detail.stale).toBe(false);

    // Apply
    const applyRes = await apiRequest(server, `/api/v1/automations/${created.id}/proposal/apply`, json({}));
    expect(applyRes.status).toBe(200);
    const applied = (await applyRes.json()) as any;
    expect(applied.needsApproval).toBe(true);
    expect(applied.automation.enabled).toBe(false);
    expect(applied.automation.prepare.run).toBe('echo "advisory"');
    expect(applied.automation.conversion.previous.prompt).toBe(baseSchedule.task.prompt);
    expect(applied.automation.conversion.previous.model).toBe('claude-sonnet-4-5');

    // Revert restores previous exactly
    const revertRes = await apiRequest(server, `/api/v1/automations/${created.id}/revert`, { method: 'POST' });
    expect(revertRes.status).toBe(200);
    const reverted = ((await revertRes.json()) as any).automation;
    expect(reverted.task.prompt).toBe(baseSchedule.task.prompt);
    expect(reverted.task.model).toBe('claude-sonnet-4-5');
    expect(reverted.prepare).toBeUndefined();
    expect(reverted.conversion.revertedAt).toBeTruthy();
  });

  describe('revert guard on the applied prompt', () => {
    const trim = (id: string, revision: number) => json(sampleProposal(id, revision, { choice: 'trim', change: { prompt: 'Trimmed sample prompt' } }), 'PUT');
    const applyTrim = async (server: ReturnType<typeof app>) => {
      const created = await create(server);
      expect((await apiRequest(server, `/api/v1/automations/${created.id}/proposal`, trim(created.id, created.revision))).status).toBe(200);
      const applied = ((await (await apiRequest(server, `/api/v1/automations/${created.id}/proposal/apply`, json({}))).json()) as any).automation;
      expect(applied.conversion.appliedPrompt).toBe('Trimmed sample prompt');
      return applied;
    };
    const revert = (server: ReturnType<typeof app>, id: string) => apiRequest(server, `/api/v1/automations/${id}/revert`, { method: 'POST' });

    it('reverts a trim when nothing changed since the apply', async () => {
      const server = app();
      const applied = await applyTrim(server);
      const res = await revert(server, applied.id);
      expect(res.status).toBe(200);
      expect(((await res.json()) as any).automation.task.prompt).toBe(baseSchedule.task.prompt);
    });

    it('refuses to revert over a prompt edited after the apply', async () => {
      const server = app();
      const applied = await applyTrim(server);
      const edited = await apiRequest(server, `/api/v1/automations/${applied.id}`, json({ ...baseSchedule, task: { ...applied.task, prompt: 'Hand-edited sample prompt' }, expectedRevision: applied.revision }, 'PUT'));
      expect(edited.status).toBe(200);
      const res = await revert(server, applied.id);
      expect(res.status).toBe(409);
      expect(((await res.json()) as any).error).toMatch(/prompt changed/i);
      const after = ((await (await apiRequest(server, `/api/v1/automations/${applied.id}`)).json()) as any).automation;
      expect(after.task.prompt).toBe('Hand-edited sample prompt');
      expect(after.conversion.revertedAt).toBeUndefined();
    });

    it('reverts a conversion recorded before appliedPrompt existed', async () => {
      const server = app();
      const applied = await applyTrim(server);
      const automations = AutomationStore.open(join(root, '.ai/cezar'));
      const { appliedPrompt: _applied, ...older } = automations.get(applied.id)!.conversion!;
      const stored = automations.update(applied.id, applied.revision, { ...automations.get(applied.id)!, conversion: older });
      expect(stored.conversion?.appliedPrompt).toBeUndefined();
      const res = await revert(server, applied.id);
      expect(res.status).toBe(200);
      expect(((await res.json()) as any).automation.task.prompt).toBe(baseSchedule.task.prompt);
    });

    it('still reverts after enabling the routine or approving its script', async () => {
      const server = app();
      const applied = await applyTrim(server);
      expect((await apiRequest(server, `/api/v1/automations/${applied.id}/enable`, json({}))).status).toBe(200);
      const trimRevert = await revert(server, applied.id);
      expect(trimRevert.status).toBe(200);
      expect(((await trimRevert.json()) as any).automation.task.prompt).toBe(baseSchedule.task.prompt);

      // A script conversion is applied paused; approving its script bumps the revision too.
      const created = await create(server);
      await apiRequest(server, `/api/v1/automations/${created.id}/proposal`, json(sampleProposal(created.id, created.revision), 'PUT'));
      const scripted = ((await (await apiRequest(server, `/api/v1/automations/${created.id}/proposal/apply`, json({}))).json()) as any).automation;
      const { files } = (await (await apiRequest(server, `/api/v1/automations/${created.id}/script`)).json()) as any;
      const approved = await apiRequest(server, `/api/v1/automations/${created.id}/enable`, json({ scriptReview: { revision: scripted.revision, pins: files.map(({ path, sha256 }: any) => ({ path, sha256 })) } }));
      expect(approved.status).toBe(200);
      expect(((await approved.json()) as any).automation.revision).toBeGreaterThan(scripted.revision);
      const scriptRevert = await revert(server, created.id);
      expect(scriptRevert.status).toBe(200);
      expect(((await scriptRevert.json()) as any).automation.task.prompt).toBe(baseSchedule.task.prompt);
    });
  });

  it('applies a trigger-to-schedule proposal for a pull request poll and reverts to the poll', async () => {
    const server = app();
    const poll = await create(server, {
      name: 'Review opened pull requests',
      kind: 'github',
      events: ['pull_request.opened'],
      intervalSeconds: 300,
      filters: {},
      task: { prompt: 'Review the opened pull request and leave comments.', checkout: 'pr-head' },
    });
    expect(poll?.kind).toBe('github');
    // The poll's progress before the conversion: Revert must not resume from it.
    const oldCursor = '2026-01-01T00:00:00.000Z';
    AutomationStore.open(join(root, '.ai/cezar')).setState(poll.id, (state) => ({ ...state, revision: poll.revision, baselineAt: oldCursor, cursor: { timestamp: oldCursor } }));
    const gate = (overrides: Record<string, unknown> = {}) => sampleProposal(poll.id, poll.revision, {
      summary: 'Check new pull requests on weekday mornings; start the agent only for ones that need review.',
      change: {
        prepare: { run: 'gh pr list --json number,title --search "review:none"', output: 'json', agentWhen: 'always', fanOut: 'items' },
        prompt: 'Review this pull request: {{script.output}}',
        schedules: [{ type: 'cron', expr: '0 9 * * 1-5' }],
      },
      ...overrides,
    });

    // A script on a poll without a schedule to move onto is refused.
    const bare = await apiRequest(server, `/api/v1/automations/${poll.id}/proposal`, json(gate({ change: { prepare: { run: 'true', output: 'text' } } }), 'PUT'));
    expect(bare.status).toBe(400);
    // A schedule without a script would run the per-item prompt with no item.
    const unscripted = await apiRequest(server, `/api/v1/automations/${poll.id}/proposal`, json(gate({ choice: 'trim', change: { prompt: 'Review.', schedules: [{ type: 'cron', expr: '0 9 * * 1-5' }] } }), 'PUT'));
    expect(unscripted.status).toBe(400);

    const put = await apiRequest(server, `/api/v1/automations/${poll.id}/proposal`, json(gate(), 'PUT'));
    expect(put.status).toBe(200);

    const applyRes = await apiRequest(server, `/api/v1/automations/${poll.id}/proposal/apply`, json({}));
    expect(applyRes.status).toBe(200);
    const applied = ((await applyRes.json()) as any).automation;
    expect(applied.kind).toBe('schedule');
    expect(applied.schedules).toEqual([{ type: 'cron', expr: '0 9 * * 1-5' }]);
    expect(applied.events).toBeUndefined();
    expect(applied.intervalSeconds).toBeUndefined();
    expect(applied.task.checkout).toBeUndefined();
    expect(applied.prepare.run).toContain('gh pr list');
    expect(applied.enabled).toBe(false);
    expect(JSON.parse(applied.conversion.previous.trigger)).toMatchObject({ kind: 'github', events: ['pull_request.opened'], checkout: 'pr-head' });

    const revertRes = await apiRequest(server, `/api/v1/automations/${poll.id}/revert`, { method: 'POST' });
    expect(revertRes.status).toBe(200);
    const reverted = ((await revertRes.json()) as any).automation;
    expect(reverted.kind).toBe('github');
    expect(reverted.events).toEqual(['pull_request.opened']);
    expect(reverted.intervalSeconds).toBe(300);
    expect(reverted.schedule).toBeUndefined();
    expect(reverted.schedules).toBeUndefined();
    expect(reverted.prepare).toBeUndefined();
    expect(reverted.task.checkout).toBe('pr-head');
    expect(reverted.task.prompt).toBe('Review the opened pull request and leave comments.');
    const automations = AutomationStore.open(join(root, '.ai/cezar'));
    const state = automations.state(poll.id);
    expect(Date.parse(state?.cursor?.timestamp ?? '')).toBeGreaterThan(Date.parse(oldCursor));
    expect(state?.baselineAt).not.toBe(oldCursor);
    expect(automations.logs({ automationId: poll.id, result: 'baseline' }).length).toBeGreaterThan(0);
  });

  it('refuses a proposed schedule that runs too often, an unknown time zone, or a trim that moves the trigger', async () => {
    const server = app();
    const created = await create(server);
    const withChange = (change: Record<string, unknown>, choice = 'gate') => sampleProposal(created.id, created.revision, {
      choice,
      change: { prepare: { run: 'echo "advisory"', output: 'text', agentWhen: 'always' }, prompt: 'Fix these advisories.', ...change },
    });
    const put = (body: unknown) => apiRequest(server, `/api/v1/automations/${created.id}/proposal`, json(body, 'PUT'));

    const everyMinute = await put(withChange({ schedules: [{ type: 'cron', expr: '* * * * *' }] }));
    expect(everyMinute.status).toBe(400);
    expect(((await everyMinute.json()) as any).error).toMatch(/^change\.schedules: /);

    const badZone = await put(withChange({ schedules: [{ type: 'cron', expr: '0 9 * * 1-5' }], timeZone: 'Mars/Olympus_Mons' }));
    expect(badZone.status).toBe(400);
    expect(((await badZone.json()) as any).error).toMatch(/not a known IANA time zone/);

    const trimMove = await put(sampleProposal(created.id, created.revision, { choice: 'trim', change: { prompt: 'Shorter.', schedules: [{ type: 'cron', expr: '0 9 * * 1-5' }] } }));
    expect(trimMove.status).toBe(400);

    expect((await put(withChange({ schedules: [{ type: 'cron', expr: '0 9 * * 1-5' }], timeZone: 'Europe/Warsaw' }))).status).toBe(200);

    // Apply re-checks a stored proposal: one written past the route (an older cezar) is refused.
    const convStore = new AutomationConversionStore(join(root, '.ai/cezar'));
    const stored = convStore.getProposal(created.id)!;
    convStore.setProposal({ ...stored, change: { ...stored.change, schedules: [{ type: 'cron', expr: '*/2 * * * *' }] } });
    const apply = await apiRequest(server, `/api/v1/automations/${created.id}/proposal/apply`, json({}));
    expect(apply.status).toBe(400);
    convStore.setProposal({ ...stored, change: { ...stored.change, timeZone: 'Nowhere/Invalid' } });
    expect((await apiRequest(server, `/api/v1/automations/${created.id}/proposal/apply`, json({}))).status).toBe(400);
  });

  it('passes CEZ_REPLAY=1 and occurrenceAt on /automations/prepare/try when replay is true', async () => {
    const server = app();
    const res = await apiRequest(
      server,
      '/api/v1/automations/prepare/try',
      json({
        prepare: { run: 'echo "replay=$CEZ_REPLAY at=$CEZ_OCCURRENCE_AT"' },
        occurrenceAt: '2026-12-15T03:00:00.000Z',
        replay: true,
      }),
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.stdout.trim()).toBe('replay=1 at=2026-12-15T03:00:00.000Z');
  });

  it('CLI `cez automation propose` submits proposal with x-cez-run and `cez goal tasks` filters by --since', async () => {
    const server = app();
    const created = await create(server);
    const proposalFile = join(root, 'proposal.json');
    writeFileSync(proposalFile, JSON.stringify(sampleProposal(created.id, created.revision)), 'utf8');

    const logs: string[] = [];
    const errors: string[] = [];
    const code = await runAutomationCommand(
      ['propose', created.id, '--file', proposalFile],
      { CEZ_API_URL: 'http://127.0.0.1:4321', CEZ_TASK_ID: 'cli-conv-1', CEZ_RUN_TOKEN: runToken('cli-conv-1') },
      {
        fetch: (input, init) => {
          const url = new URL(String(input));
          return apiRequest(server, url.pathname + url.search, init);
        },
        log: (l) => logs.push(l),
        error: (e) => errors.push(e),
      },
    );
    expect(errors).toEqual([]);
    expect(code).toBe(0);
    expect(logs[0]).toContain(`filed gate proposal for automation ${created.id}`);

    // Test `cez goal tasks` filtering
    const goalLogs: string[] = [];
    const goalCode = await runGoalCommand(
      ['tasks', 'goal-1', '--since', '2026-12-15T00:00:00.000Z', '--json'],
      {
        env: { CEZ_API_URL: 'http://127.0.0.1:4321' },
        fetch: async (input) => {
          const url = String(input);
          if (url.endsWith('/managers')) {
            return new Response(JSON.stringify({ managers: [{ id: 'mgr-1' }] }), { status: 200 });
          }
          return new Response(JSON.stringify({
            tasks: [
              { runId: 'old', title: 'Old task', lastActivityAt: '2026-12-10T00:00:00.000Z' },
              { runId: 'active-waiting', title: 'Waiting task', lastActivityAt: '2026-12-16T00:00:00.000Z' },
            ],
          }), { status: 200 });
        },
        log: (l) => goalLogs.push(l),
        error: () => {},
      },
    );
    expect(goalCode).toBe(0);
    const parsed = JSON.parse(goalLogs[0]!);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].runId).toBe('active-waiting');
  });

  it('enforces inspectScriptFile containment (symlink, traversal, .git, size cap, remote mode)', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'cezar-outside-'));
    try {
      writeFileSync(join(outside, 'secret.txt'), 'secret', 'utf8');
      mkdirSync(join(root, '.git'), { recursive: true });
      writeFileSync(join(root, '.git/config'), '[core]', 'utf8');
      mkdirSync(join(root, '.ai/cezar/scripts'), { recursive: true });
      writeFileSync(join(root, '.ai/cezar/scripts/ok.sh'), '#!/bin/sh\necho ok\n', 'utf8');
      writeFileSync(join(root, '.ai/cezar/scripts/huge.sh'), 'x'.repeat(70 * 1024), 'utf8');
      symlinkSync(join(outside, 'secret.txt'), join(root, '.ai/cezar/scripts/escape.sh'));

      expect(inspectScriptFile(root, '../secret.txt', 'b').landed).toBe(false);
      expect(inspectScriptFile(root, '.git/config', 'b').landed).toBe(false);
      expect(inspectScriptFile(root, '.ai/cezar/scripts/escape.sh', 'b').landed).toBe(false);
      expect(inspectScriptFile(root, '.ai/cezar/scripts/huge.sh', 'b').landed).toBe(false);
      expect(inspectScriptFile(root, '.ai/cezar/scripts', 'b').landed).toBe(false);

      const okLocal = inspectScriptFile(root, '.ai/cezar/scripts/ok.sh', 'b', { includeContent: true });
      expect(okLocal.landed).toBe(true);
      expect(okLocal.content).toContain('echo ok');

      const okRemote = inspectScriptFile(root, '.ai/cezar/scripts/ok.sh', 'b', { includeContent: false });
      expect(okRemote.landed).toBe(true);
      expect(okRemote.content).toBeUndefined();

      // Remote mode refuses scriptFiles in PUT /proposal and omits content in GET /proposal
      const server = app();
      const created = await create(server);
      await apiRequest(
        server,
        `/api/v1/automations/${created.id}/proposal`,
        json(sampleProposal(created.id, created.revision, {
          scriptFiles: [{ path: '.ai/cezar/scripts/ok.sh', branch: 'cez/conv' }],
        }), 'PUT'),
      );
      process.env.CEZ_REMOTE = '1';
      const remoteGet = await apiRequest(app(), `/api/v1/automations/${created.id}/proposal`);
      const remoteData = (await remoteGet.json()) as AutomationProposalResponse;
      expect(remoteData.scriptFilesStatus[0]?.landed).toBe(true);
      expect(remoteData.scriptFilesStatus[0]?.content).toBeUndefined();

      const remotePut = await apiRequest(
        app(),
        `/api/v1/automations/${created.id}/proposal`,
        json(sampleProposal(created.id, created.revision, {
          scriptFiles: [{ path: '.ai/cezar/scripts/ok.sh', branch: 'cez/conv' }],
        }), 'PUT'),
      );
      expect(remotePut.status).toBe(409);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('covers POST /convert, DELETE /proposal (keep 90d), dismiss-suggestion, and trim/useGate/keep apply branches', async () => {
    let startedTitle = '';
    const fakeManager = {
      startRun: (_wf: unknown, _input: unknown) => store.createRun({ title: 'temp', workflow: 'quick-task', task: 'prompt', steps: [] }),
    } as unknown as RunManager;
    const server = createApp({ repoRoot: root, store, manager: fakeManager, version: 'test', prepareLifecycle: lifecycle });
    const created = await create(server);
    await apiRequest(server, `/api/v1/automations/${created.id}/enable`, json({}));
    const enabled = ((await (await apiRequest(server, `/api/v1/automations/${created.id}`)).json()) as any).automation;

    // POST /convert
    const convRes = await apiRequest(server, `/api/v1/automations/${created.id}/convert`, json({ note: 'Check audit only' }));
    expect(convRes.status).toBe(201);
    const convBody = (await convRes.json()) as any;
    expect(convBody.runId).toBeTruthy();
    startedTitle = store.getRun(convBody.runId)?.title ?? '';
    expect(startedTitle).toContain(created.name);

    // A second start while that converter is still running is refused, not a second paid run
    const again = await apiRequest(server, `/api/v1/automations/${created.id}/convert`, json({}));
    expect(again.status).toBe(409);
    // A converter parked at the review gate without proposing no longer blocks a new start
    store.updateRun(convBody.runId, { status: 'review' });
    const afterReview = await apiRequest(server, `/api/v1/automations/${created.id}/convert`, json({}));
    expect(afterReview.status).toBe(201);
    store.updateRun(((await afterReview.json()) as any).runId, { status: 'done' });

    // DELETE /proposal on a `keep` proposal sets 90-day dismissal
    await apiRequest(server, `/api/v1/automations/${created.id}/proposal`, json(sampleProposal(created.id, enabled.revision, { choice: 'keep', change: undefined }), 'PUT'));
    const keepApply = await apiRequest(server, `/api/v1/automations/${created.id}/proposal/apply`, json({}));
    expect(keepApply.status).toBe(400);
    const delKeep = await apiRequest(server, `/api/v1/automations/${created.id}/proposal`, { method: 'DELETE' });
    expect(delKeep.status).toBe(200);
    const convStore = new AutomationConversionStore(join(root, '.ai/cezar'));
    expect(convStore.getDismissedUntil(created.id)).toBeTruthy();

    // POST /conversion/dismiss-suggestion
    const dismissRes = await apiRequest(server, `/api/v1/automations/${created.id}/conversion/dismiss-suggestion`, { method: 'POST' });
    expect(dismissRes.status).toBe(200);
    expect(((await dismissRes.json()) as any).dismissedUntil).toBeTruthy();

    // Apply `trim` in remote mode succeeds and keeps enabled: true
    await apiRequest(server, `/api/v1/automations/${created.id}/proposal`, json(sampleProposal(created.id, enabled.revision, {
      choice: 'trim',
      change: { prompt: 'Shorter prompt', model: 'claude-haiku-4-5' },
    }), 'PUT'));
    process.env.CEZ_REMOTE = '1';
    const remoteTrimApply = await apiRequest(
      createApp({ repoRoot: root, store, manager: fakeManager, version: 'test', prepareLifecycle: lifecycle }),
      `/api/v1/automations/${created.id}/proposal/apply`,
      json({ applyModel: true }),
    );
    expect(remoteTrimApply.status).toBe(200);
    const trimmed = (await remoteTrimApply.json()) as any;
    expect(trimmed.needsApproval).toBe(false);
    expect(trimmed.automation.enabled).toBe(true);
    expect(trimmed.automation.task.prompt).toBe('Shorter prompt');
    expect(trimmed.automation.task.model).toBe('claude-haiku-4-5');

    // A trim never touched the script, so the remote cockpit that applied it can revert it
    const remoteTrimRevert = await apiRequest(
      createApp({ repoRoot: root, store, manager: fakeManager, version: 'test', prepareLifecycle: lifecycle }),
      `/api/v1/automations/${created.id}/revert`,
      { method: 'POST' },
    );
    expect(remoteTrimRevert.status).toBe(200);
    const reverted = (await remoteTrimRevert.json()) as any;
    expect(reverted.automation.task.prompt).toBe(baseSchedule.task.prompt);
    expect(reverted.automation.task.model).toBe(baseSchedule.task.model);
    delete process.env.CEZ_REMOTE;

    // Apply `script` with `useGate: true` switches to gate + gatePrompt
    const revAfterTrim = reverted.automation.revision;
    await apiRequest(server, `/api/v1/automations/${created.id}/proposal`, json(sampleProposal(created.id, revAfterTrim, {
      choice: 'script',
      change: {
        prepare: { run: 'echo work', output: 'text', agentWhen: 'failure' },
        prompt: 'Fallback only',
        gatePrompt: 'Gate prompt with {{script.output}}',
      },
    }), 'PUT'));
    const useGateApply = await apiRequest(server, `/api/v1/automations/${created.id}/proposal/apply`, json({ useGate: true }));
    expect(useGateApply.status).toBe(200);
    const gated = (await useGateApply.json()) as any;
    expect(gated.automation.prepare.agentWhen).toBe('always');
    expect(gated.automation.task.prompt).toBe('Gate prompt with {{script.output}}');
    expect(gated.automation.conversion.choice).toBe('gate');

    // Reverting a script conversion still needs the local cockpit
    process.env.CEZ_REMOTE = '1';
    const remoteScriptRevert = await apiRequest(
      createApp({ repoRoot: root, store, manager: fakeManager, version: 'test', prepareLifecycle: lifecycle }),
      `/api/v1/automations/${created.id}/revert`,
      { method: 'POST' },
    );
    expect(remoteScriptRevert.status).toBe(409);
    delete process.env.CEZ_REMOTE;
  });

  it('runs the converter on the workspace’s task accounts and their models, with the list as its limit fallback', async () => {
    const inputs: Array<Record<string, any>> = [];
    const fakeManager = {
      startRun: (_wf: unknown, input: Record<string, any>) => {
        inputs.push(input);
        return store.createRun({ title: 'temp', workflow: 'quick-task', task: 'prompt', steps: [], runner: input.runner, model: input.model } as never);
      },
    } as unknown as RunManager;
    const server = createApp({ repoRoot: root, store, manager: fakeManager, version: 'test', prepareLifecycle: lifecycle });
    const created = await create(server);
    const managers = new ManagerStore(() => {});
    managers.mutate(() => [{
      id: 'm1', name: 'Sample workspace', instructions: '', avatar: 0, projects: 'all', cronMinutes: 0, mergeProposals: 'chip', jobs: [], runner: 'codex',
      taskAgents: [{ runner: 'codex', model: 'gpt-5.2' }, { runner: 'claude', model: 'claude-opus-4-5' }],
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }] as unknown as Manager[]);

    const res = await apiRequest(server, `/api/v1/automations/${created.id}/convert`, json({}));
    expect(res.status).toBe(201);
    const input = inputs[0]!;
    // The routine's own model (claude-sonnet-4-5) is for its runs, not for the converter.
    expect(input).toMatchObject({ runner: 'codex', model: 'gpt-5.2' });
    expect(input.managerAgent.managerId).toBe('m1');
    expect(input.managerAgent.fallback.map((entry: any) => [entry.provider, entry.model])).toEqual([['codex', 'gpt-5.2'], ['claude', 'claude-opus-4-5']]);
    const body = (await (await apiRequest(server, `/api/v1/automations/${created.id}/proposal`)).json()) as AutomationProposalResponse;
    expect(body.analysing).toMatchObject({ runner: 'codex', model: 'gpt-5.2' });
  });

  describe('which workspace the converter runs on', () => {
    const iso = () => new Date().toISOString();
    const workspace = (id: string, runner: string, model: string, projects: 'all' | string[] = 'all') => ({
      id, name: `Sample workspace ${id}`, instructions: '', avatar: 0, projects, cronMinutes: 0, mergeProposals: 'chip', jobs: [], runner,
      taskAgents: [{ runner, model }], createdAt: iso(), updatedAt: iso(),
    });
    const harness = () => {
      const inputs: Array<Record<string, any>> = [];
      const fakeManager = {
        startRun: (_wf: unknown, input: Record<string, any>) => {
          inputs.push(input);
          return store.createRun({ title: 'temp', workflow: 'quick-task', task: 'prompt', steps: [] });
        },
      } as unknown as RunManager;
      return { inputs, server: createApp({ repoRoot: root, store, manager: fakeManager, version: 'test', prepareLifecycle: lifecycle }) };
    };
    /** A synthetic account, so the routine may pin it. */
    const seedAccount = () => {
      mkdirSync(dirname(agentAccountsPath()), { recursive: true });
      writeFileSync(agentAccountsPath(), JSON.stringify({ accounts: [{ id: 'sample-account', provider: 'claude', configDir: '~/.claude-sample', label: 'Sample' }] }), 'utf8');
    };
    const convert = async (server: ReturnType<typeof app>, id: string) =>
      expect((await apiRequest(server, `/api/v1/automations/${id}/convert`, json({}))).status).toBe(201);

    it('prefers the workspace whose goal links the routine over the first connected one', async () => {
      const { inputs, server } = harness();
      const created = await create(server);
      new ManagerStore(() => {}).mutate(() => [workspace('first', 'codex', 'gpt-5.2'), workspace('owner', 'claude', 'claude-opus-4-5')] as unknown as Manager[]);
      const goals = new GoalsStore(() => {});
      const goal = goals.create('owner', { title: 'Keep audits cheap' }, iso());
      const projectId = ((await (await apiRequest(server, '/api/v1/projects')).json()) as any).projects?.[0]?.id ?? 'default';
      goals.linkRoutine('owner', goal.id, { kind: 'automation', projectId, automationId: created.id }, iso());
      await convert(server, created.id);
      expect(inputs[0]).toMatchObject({ runner: 'claude', model: 'claude-opus-4-5' });
      expect(inputs[0]!.managerAgent.managerId).toBe('owner');
    });

    it('prefers the routine’s report workspace over the first connected one', async () => {
      const { inputs, server } = harness();
      new ManagerStore(() => {}).mutate(() => [workspace('first', 'codex', 'gpt-5.2'), workspace('owner', 'claude', 'claude-opus-4-5')] as unknown as Manager[]);
      const created = await create(server, { ...baseSchedule, report: { managerId: 'owner', mode: 'post-result' } });
      await convert(server, created.id);
      expect(inputs[0]).toMatchObject({ runner: 'claude', model: 'claude-opus-4-5' });
      expect(inputs[0]!.managerAgent.managerId).toBe('owner');
    });

    it('runs on another workspace’s accounts when none connects the project, never one pinned account', async () => {
      const { inputs, server } = harness();
      new ManagerStore(() => {}).mutate(() => [workspace('elsewhere', 'codex', 'gpt-5.2', ['another-project'])] as unknown as Manager[]);
      seedAccount();
      const created = await create(server, { ...baseSchedule, task: { ...baseSchedule.task, runner: 'claude', agentProfile: 'sample-account' } });
      await convert(server, created.id);
      expect(inputs[0]).toMatchObject({ runner: 'codex', model: 'gpt-5.2' });
      expect(inputs[0]!.managerAgent.managerId).toBe('elsewhere');
    });

    it('re-routes a converter queued on one pinned account the first time the card reads it', async () => {
      const reroutes: Array<{ runId: string; input: Record<string, any> }> = [];
      const fakeManager = {
        startRun: () => store.createRun({ title: 'temp', workflow: 'quick-task', task: 'prompt', steps: [] }),
        rerouteQueued: (runId: string, input: Record<string, any>) => { reroutes.push({ runId, input }); return true; },
      } as unknown as RunManager;
      const server = createApp({ repoRoot: root, store, manager: fakeManager, version: 'test', prepareLifecycle: lifecycle });
      const created = await create(server);
      // Queued before the converter ran on workspace accounts: one account, no list to fall back on.
      const stale = store.createRun({ title: 'temp', workflow: 'quick-task', task: 'prompt', steps: [], runner: 'claude', agentProfile: 'sample-account' } as never);
      store.updateRun(stale.id, { status: 'queued' });
      new AutomationConversionStore(join(root, '.ai', 'cezar')).setActiveConverter(created.id, { runId: stale.id, projectId: 'default', startedAt: iso() });
      new ManagerStore(() => {}).mutate(() => [workspace('first', 'codex', 'gpt-5.2')] as unknown as Manager[]);
      await apiRequest(server, `/api/v1/automations/${created.id}/proposal`);
      await apiRequest(server, `/api/v1/automations/${created.id}/proposal`);
      await vi.waitFor(() => expect(reroutes).toHaveLength(1));
      expect(reroutes[0]!.runId).toBe(stale.id);
      expect(reroutes[0]!.input).toMatchObject({ runner: 'codex', model: 'gpt-5.2' });
      expect(reroutes[0]!.input.managerAgent.managerId).toBe('first');
    });

    it('leaves a queued converter on the account the user picked by hand when the card reads it', async () => {
      const reroutes: string[] = [];
      const fakeManager = {
        startRun: () => store.createRun({ title: 'temp', workflow: 'quick-task', task: 'prompt', steps: [] }),
        rerouteQueued: (runId: string) => { reroutes.push(runId); return true; },
      } as unknown as RunManager;
      const server = createApp({ repoRoot: root, store, manager: fakeManager, version: 'test', prepareLifecycle: lifecycle });
      const created = await create(server);
      const pinned = store.createRun({ title: 'temp', workflow: 'quick-task', task: 'prompt', steps: [], runner: 'claude', agentProfile: 'sample-account' } as never);
      store.updateRun(pinned.id, { status: 'queued', accountPinnedByUser: true } as never);
      new AutomationConversionStore(join(root, '.ai', 'cezar')).setActiveConverter(created.id, { runId: pinned.id, projectId: 'default', startedAt: iso() });
      new ManagerStore(() => {}).mutate(() => [workspace('first', 'codex', 'gpt-5.2')] as unknown as Manager[]);
      expect((await apiRequest(server, `/api/v1/automations/${created.id}/proposal`)).status).toBe(200);
      await new Promise((r) => setTimeout(r, 50));
      expect(reroutes).toEqual([]);
    });

    it('starts a queued converter now on a listed account, and refuses when every account is held', async () => {
      const reroutes: string[] = [];
      let outcome: 'started' | 'held' = 'started';
      const fakeManager = {
        startRun: () => store.createRun({ title: 'temp', workflow: 'quick-task', task: 'prompt', steps: [] }),
        rerouteQueued: (runId: string) => { reroutes.push(runId); return true; },
        startNow: async () => outcome,
      } as unknown as RunManager;
      const server = createApp({ repoRoot: root, store, manager: fakeManager, version: 'test', prepareLifecycle: lifecycle });
      const created = await create(server);
      const queued = store.createRun({ title: 'temp', workflow: 'quick-task', task: 'prompt', steps: [] });
      store.updateRun(queued.id, { status: 'queued' });
      new AutomationConversionStore(join(root, '.ai', 'cezar')).setActiveConverter(created.id, { runId: queued.id, projectId: 'default', startedAt: iso() });
      new ManagerStore(() => {}).mutate(() => [workspace('first', 'codex', 'gpt-5.2')] as unknown as Manager[]);
      const started = await apiRequest(server, `/api/v1/automations/${created.id}/convert/start-now`, { method: 'POST' });
      expect(started.status).toBe(200);
      expect(await started.json()).toEqual({ started: true });
      expect(reroutes).toContain(queued.id);
      outcome = 'held';
      expect((await apiRequest(server, `/api/v1/automations/${created.id}/convert/start-now`, { method: 'POST' })).status).toBe(409);
      // Already started (double click / stale card): idempotent, not a 409.
      store.updateRun(queued.id, { status: 'running' });
      const again = await apiRequest(server, `/api/v1/automations/${created.id}/convert/start-now`, { method: 'POST' });
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual({ started: true });
      store.updateRun(queued.id, { status: 'cancelled' });
      expect((await apiRequest(server, `/api/v1/automations/${created.id}/convert/start-now`, { method: 'POST' })).status).toBe(409);
    });

    it('keeps the routine’s own agent when managers are off', async () => {
      const saved = process.env.CEZ_MANAGERS;
      process.env.CEZ_MANAGERS = '0';
      onTestFinished(() => { if (saved === undefined) delete process.env.CEZ_MANAGERS; else process.env.CEZ_MANAGERS = saved; });
      const { inputs, server } = harness();
      new ManagerStore(() => {}).mutate(() => [workspace('first', 'codex', 'gpt-5.2')] as unknown as Manager[]);
      seedAccount();
      const created = await create(server, { ...baseSchedule, task: { ...baseSchedule.task, runner: 'claude', agentProfile: 'sample-account' } });
      await convert(server, created.id);
      expect(inputs[0]).toMatchObject({ runner: 'claude', model: 'claude-sonnet-4-5', agentProfile: 'sample-account' });
      expect(inputs[0]!.managerAgent).toBeUndefined();
    });
  });

  it('never waits for a store-bound script to land: ready while the converter has it, flagged when it does not', async () => {
    const server = app();
    const created = await create(server);
    const run = store.createRun({ title: 'Sample converter', workflow: 'quick-task', task: 'prompt', steps: [] });
    await apiRequest(server, `/api/v1/automations/${created.id}/proposal`, json(sampleProposal(created.id, created.revision, {
      change: { prepare: { run: 'node .ai/cezar/scripts/sample.ts', output: 'json' }, prompt: 'Handle {{script.output}}' },
      scriptFiles: [{ path: '.ai/cezar/scripts/sample.ts', branch: 'cez/conv' }],
    }), 'PUT'));
    const conversions = new AutomationConversionStore(join(root, '.ai/cezar'));
    conversions.setProposal({ ...conversions.getProposal(created.id)!, converterRunId: run.id });
    const status = async () => ((await (await apiRequest(server, `/api/v1/automations/${created.id}/proposal`)).json()) as AutomationProposalResponse).scriptFilesStatus[0];
    expect(await status()).toMatchObject({ landed: false, movesToStore: true });
    const fakeManager = { id: 'mgr-1', name: 'Workspace', jobs: [], projects: ['default'] } as unknown as Manager;
    const listed = () => buildWorkspaceRoutines({ manager: fakeManager, projects: [{ projectId: 'default', root, dataDir: join(root, '.ai/cezar'), runs: [] }], goals: [], messages: [] })[0]?.conversion?.status;
    // The routine list follows the card: the converter has no copy, so it waits.
    expect(listed()).toBe('waitfile');
    const inWorktree = join(root, '.ai/cezar/worktrees', run.id, '.ai/cezar/scripts/sample.ts');
    mkdirSync(dirname(inWorktree), { recursive: true });
    writeFileSync(inWorktree, 'console.log("[]")\n');
    expect(await status()).toMatchObject({ landed: true, movesToStore: true });

    expect(listed()).toBe('proposal');

    // Apply moves it into the store and keeps its own interpreter, not only bash.
    const applied = await apiRequest(server, `/api/v1/automations/${created.id}/proposal/apply`, json({}));
    expect(applied.status).toBe(200);
    expect(((await applied.json()) as any).automation.prepare.run).toMatch(/^node "\$CEZ_SCRIPTS_DIR\/[^"]+\/sample\.ts"$/);
  });

  it('transitions routine read model from waitfile to proposal once script file lands', async () => {
    const server = app();
    const created = await create(server);
    await apiRequest(
      server,
      `/api/v1/automations/${created.id}/proposal`,
      json(sampleProposal(created.id, created.revision, {
        scriptFiles: [{ path: 'scripts/landed.sh', branch: 'cez/conv' }],
      }), 'PUT'),
    );

    const fakeManager = { id: 'mgr-1', name: 'Workspace', jobs: [], projects: ['default'] } as unknown as Manager;
    const before = buildWorkspaceRoutines({
      manager: fakeManager,
      projects: [{ projectId: 'default', root, dataDir: join(root, '.ai/cezar'), runs: [] }],
      goals: [],
      messages: [],
    });
    expect(before[0]?.conversion?.status).toBe('waitfile');

    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(join(root, 'scripts/landed.sh'), '#!/bin/sh\necho ok\n', 'utf8');

    const after = buildWorkspaceRoutines({
      manager: fakeManager,
      projects: [{ projectId: 'default', root, dataDir: join(root, '.ai/cezar'), runs: [] }],
      goals: [],
      messages: [],
    });
    expect(after[0]?.conversion?.status).toBe('proposal');
  });
  it('compares against the job’s last week of runs when it had stopped running before the switch', async () => {
    const managers = new ManagerStore(() => {});
    const now = new Date().toISOString();
    const lastRun = new Date(Date.now() - 20 * 24 * 60 * 60_000).toISOString();
    managers.mutate(() => [{
      id: 'm1', name: 'Sample workspace', instructions: '', avatar: 0, projects: 'all', cronMinutes: 0, mergeProposals: 'chip',
      jobs: [{ id: 'j1', name: 'Sample check-in', prompt: 'Summarise sample releases.', everyMinutes: 240, enabled: false }],
      createdAt: lastRun, updatedAt: now,
    }] as unknown as Manager[]);
    for (const [seq, tokensUsed] of [[1, 90_000], [2, 110_000]] as const) {
      managers.persistMessage('m1', { kind: 'assistant', id: `turn-${seq}`, seq, at: lastRun, text: 'No new releases.', turn: 'job', jobId: 'j1', jobName: 'Sample check-in', tokensUsed, streaming: false } as never);
    }
    const fakeManager = { startRun: () => store.createRun({ title: 'temp', workflow: 'quick-task', task: 'prompt', steps: [] }) } as unknown as RunManager;
    const server = createApp({ repoRoot: root, store, manager: fakeManager, version: 'test', prepareLifecycle: lifecycle });
    const id = 'job~m1~j1';
    const base = `/api/v1/automations/${encodeURIComponent(id)}`;
    const { runId } = (await (await apiRequest(server, `${base}/convert`, json({}))).json()) as { runId: string };
    const rev = jobRevision({ ...managers.get('m1')!.jobs[0]!, schedules: undefined, timeZone: undefined });
    expect((await apiRequest(server, `${base}/proposal`, json(sampleProposal(id, rev, {
      change: { prepare: { run: 'echo "release"', output: 'text', agentWhen: 'always' }, prompt: 'Summarise:\n{{script.output}}', schedules: [{ type: 'cron', expr: '0 9 * * 1-5' }] },
    }), 'PUT', { 'x-cez-agent': 'task', 'x-cez-run': runId, 'x-cez-run-token': runToken(runId) }))).status).toBe(200);
    const { automation: replacement } = (await (await apiRequest(server, `${base}/proposal/apply`, json({}))).json()) as { automation: { id: string } };

    // No run in the week before the switch: the job's week ending at its last run, never an empty row.
    const jobCard = (await (await apiRequest(server, `${base}/proposal`)).json()) as AutomationProposalResponse;
    expect(jobCard.comparison?.agent).toMatchObject({ tokens: 200_000, runs: 2, tokensPerRun: 100_000, to: lastRun });
    const routineCard = (await (await apiRequest(server, `/api/v1/automations/${replacement.id}/proposal`)).json()) as AutomationProposalResponse;
    expect(routineCard.comparison?.agent).toMatchObject({ runs: 2, tokensPerRun: 100_000, to: lastRun });
  });

  it('converts a manager job through a real converter task: live steps, a script routine on apply, and revert', async () => {
    const managers = new ManagerStore(() => {});
    const at = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
    managers.mutate(() => [{
      id: 'm1', name: 'Sample workspace', instructions: '', avatar: 0, projects: 'all', cronMinutes: 0, mergeProposals: 'chip',
      jobs: [{ id: 'j1', name: 'Dependency check-in', prompt: 'Summarise new dependency releases.', everyMinutes: 240, enabled: true }],
      createdAt: at, updatedAt: at,
    }] as unknown as Manager[]);
    for (const [seq, tokensUsed] of [[1, 90_000], [2, 110_000]] as const) {
      managers.persistMessage('m1', { kind: 'assistant', id: `turn-${seq}`, seq, at, text: 'No new releases.', turn: 'job', jobId: 'j1', jobName: 'Dependency check-in', tokensUsed, streaming: false } as never);
    }
    const fakeManager = {
      startRun: () => store.createRun({ title: 'temp', workflow: 'quick-task', task: 'prompt', steps: [] }),
    } as unknown as RunManager;
    const server = createApp({ repoRoot: root, store, manager: fakeManager, version: 'test', prepareLifecycle: lifecycle });
    const id = 'job~m1~j1';
    const base = `/api/v1/automations/${encodeURIComponent(id)}`;

    const idle = (await (await apiRequest(server, `${base}/proposal`)).json()) as AutomationProposalResponse;
    expect(idle.job).toEqual({ managerId: 'm1', jobId: 'j1', goalId: null });
    expect(idle.cost.tokensThisWeek).toBe(200_000);
    expect(idle.converterEstimate).toBe(26_000);

    const started = await apiRequest(server, `${base}/convert`, json({}));
    expect(started.status).toBe(201);
    const { runId } = (await started.json()) as { runId: string };
    expect(store.getRun(runId)?.title).toBe('Make “Dependency check-in” cheaper');
    expect(store.getRun(runId)?.task ?? '').not.toContain('Optimize the manager job');

    // A converter held in the queue (its account at its limit) says why, so the card shows it waiting.
    const until = new Date(Date.now() + 60 * 60_000).toISOString();
    store.updateRun(runId, { status: 'queued', queueWaitReason: { kind: 'usage-reset', until } });
    const queued = (await (await apiRequest(server, `${base}/proposal`)).json()) as AutomationProposalResponse;
    expect(queued.analysing).toMatchObject({ runId, status: 'queued', queueWaitReason: { kind: 'usage-reset', until } });
    // Started: the run keeps its stale wait reason, which the route no longer sends.
    store.updateRun(runId, { status: 'running' });
    expect(store.getRun(runId)?.queueWaitReason).toEqual({ kind: 'usage-reset', until });
    const running = ((await (await apiRequest(server, `${base}/proposal`)).json()) as AutomationProposalResponse).analysing;
    expect(running).toMatchObject({ runId, status: 'running' });
    expect(running?.queueWaitReason).toBeUndefined();

    // Only the converter itself reports a step; the Cost section reads it back.
    expect((await apiRequest(server, `${base}/proposal/progress`, json({ step: 3 }))).status).toBe(409);
    expect((await apiRequest(server, `${base}/proposal/progress`, json({ step: 3 }, 'POST', { 'x-cez-agent': 'task', 'x-cez-run': runId, 'x-cez-run-token': runToken(runId) }))).status).toBe(200);
    const working = (await (await apiRequest(server, `${base}/proposal`)).json()) as AutomationProposalResponse;
    expect(working.analysing).toMatchObject({ runId, step: 3 });
    // The routine card reads the same state: which project hosts it, and the step.
    const [jobRoutine] = buildWorkspaceRoutines({
      manager: managers.get('m1')!, goals: [], messages: managers.messages('m1'),
      projects: [{ projectId: working.analysing!.projectId, dataDir: join(root, '.ai/cezar'), runs: store.listRuns() }],
    });
    expect(jobRoutine?.conversion).toMatchObject({ status: 'analysing', hostProjectId: working.analysing!.projectId, converterStep: 3, tokensThisWeek: 200_000 });

    const jobRev = () => jobRevision({ ...managers.get('m1')!.jobs[0]!, schedules: undefined, timeZone: undefined });
    const put = await apiRequest(server, `${base}/proposal`, json(sampleProposal(id, jobRev(), {
      change: { prepare: { run: 'echo "release"', output: 'text', agentWhen: 'always' }, prompt: 'Summarise:\n{{script.output}}', schedules: [{ type: 'cron', expr: '0 9 * * 1-5' }] },
    }), 'PUT', { 'x-cez-agent': 'task', 'x-cez-run': runId, 'x-cez-run-token': runToken(runId) }));
    expect(put.status).toBe(200);

    const applied = await apiRequest(server, `${base}/proposal/apply`, json({}));
    expect(applied.status).toBe(200);
    const { automation: replacement, needsApproval } = (await applied.json()) as { automation: { id: string; enabled: boolean; kind: string; conversion: { previous: { replacedJob?: unknown } } }; needsApproval: boolean };
    expect(needsApproval).toBe(true);
    expect(replacement).toMatchObject({ enabled: false, kind: 'schedule', conversion: { previous: { replacedJob: { managerId: 'm1', jobId: 'j1' } } } });
    expect(managers.get('m1')?.jobs[0]?.enabled).toBe(false);
    const after = (await (await apiRequest(server, `${base}/proposal`)).json()) as AutomationProposalResponse;
    expect(after.job?.replacedBy?.automationId).toBe(replacement.id);
    expect(after.conversion?.choice).toBe('gate');
    // The paused job keeps the cost it had when the routine took over; a later turn does not move it.
    managers.persistMessage('m1', { kind: 'assistant', id: 'turn-late', seq: 3, at: new Date(Date.now() + 60_000).toISOString(), text: 'Late.', turn: 'job', jobId: 'j1', jobName: 'Dependency check-in', tokensUsed: 5_000_000, streaming: false } as never);
    const frozen = (await (await apiRequest(server, `${base}/proposal`)).json()) as AutomationProposalResponse;
    expect(frozen.job?.costAsOf).toBe(after.conversion?.appliedAt);
    expect(frozen.cost).toMatchObject({ tokensThisWeek: 200_000, tokensPerRun: 100_000 });
    // The routine that replaced it compares against that per-run figure.
    const routineCard = (await (await apiRequest(server, `/api/v1/automations/${replacement.id}/proposal`)).json()) as AutomationProposalResponse;
    expect(routineCard.replacedJob).toEqual({ managerId: 'm1', jobId: 'j1', tokensPerRun: 100_000 });
    // Both cards set the job's last agent week beside the routine's, in the same units.
    const since = after.conversion!.appliedAt;
    const agentWeek = { tokens: 200_000, runs: 2, tokensPerRun: 100_000, to: since };
    const noRuns = { tokens: 0, runs: 0, tokensPerRun: 0, from: since };
    expect(frozen.comparison).toMatchObject({ job: { managerId: 'm1', jobId: 'j1' }, routine: { automationId: replacement.id }, since, agent: agentWeek, script: noRuns });
    expect(Date.parse(frozen.comparison!.agent.to) - Date.parse(frozen.comparison!.agent.from)).toBe(7 * 24 * 60 * 60_000);
    expect(routineCard.comparison).toMatchObject({ since, agent: agentWeek, script: noRuns });
    // A later trim of that routine keeps the comparison; reverting the trim keeps it too, and the job stays paused.
    const routineBase = `/api/v1/automations/${replacement.id}`;
    const routineRev = () => apiRequest(server, routineBase).then(async (res) => ((await res.json()) as { automation: { revision: number } }).automation.revision);
    expect((await apiRequest(server, `${routineBase}/proposal`, json(sampleProposal(replacement.id, await routineRev(), { choice: 'trim', change: { prompt: 'Summarise in one line.' } }), 'PUT'))).status).toBe(200);
    expect((await apiRequest(server, `${routineBase}/proposal/apply`, json({}))).status).toBe(200);
    const trimmed = (await (await apiRequest(server, `${routineBase}/proposal`)).json()) as AutomationProposalResponse;
    expect(trimmed.conversion?.choice).toBe('trim');
    expect(trimmed.replacedJob).toEqual({ managerId: 'm1', jobId: 'j1', tokensPerRun: 100_000 });
    expect((await apiRequest(server, `${routineBase}/revert`, json({}))).status).toBe(200);
    expect(managers.get('m1')?.jobs[0]?.enabled).toBe(false);
    expect(((await (await apiRequest(server, `${routineBase}/proposal`)).json()) as AutomationProposalResponse).replacedJob?.tokensPerRun).toBe(100_000);

    const reverted = await apiRequest(server, `${base}/revert`, json({}));
    expect(reverted.status).toBe(200);
    expect(managers.get('m1')?.jobs[0]?.enabled).toBe(true);
    const back = (await (await apiRequest(server, `${base}/proposal`)).json()) as AutomationProposalResponse;
    expect(back.conversion?.revertedAt).toBeTruthy();
    expect(back.job?.replacedBy).toBeUndefined();
    expect(back.job?.costAsOf).toBeUndefined();
    // Reverted, the routine no longer stands in for the job: no comparison line.
    const afterRevert = (await (await apiRequest(server, `/api/v1/automations/${replacement.id}/proposal`)).json()) as AutomationProposalResponse;
    expect(afterRevert.replacedJob).toBeUndefined();
    expect(afterRevert.comparison).toBeUndefined();
    expect(back.comparison).toBeUndefined();

    // A trim rewrites the job's own prompt, and its revert restores it.
    await apiRequest(server, `${base}/proposal`, json(sampleProposal(id, jobRev(), { choice: 'trim', change: { prompt: 'List new releases in one line each.' } }), 'PUT'));
    expect((await apiRequest(server, `${base}/proposal/apply`, json({}))).status).toBe(200);
    expect(managers.get('m1')?.jobs[0]?.prompt).toBe('List new releases in one line each.');
    expect((await apiRequest(server, `${base}/revert`, json({}))).status).toBe(200);
    expect(managers.get('m1')?.jobs[0]?.prompt).toBe('Summarise new dependency releases.');

    // A job edited after the proposal was made: the proposal is stale and cannot overwrite the edit.
    await apiRequest(server, `${base}/proposal`, json(sampleProposal(id, jobRev(), { choice: 'trim', change: { prompt: 'Shorter.' } }), 'PUT'));
    managers.mutate((all) => all.map((m) => ({ ...m, jobs: m.jobs.map((j) => ({ ...j, prompt: 'Edited by hand.' })) })));
    const stale = (await (await apiRequest(server, `${base}/proposal`)).json()) as AutomationProposalResponse;
    expect(stale.stale).toBe(true);
    expect((await apiRequest(server, `${base}/proposal/apply`, json({}))).status).toBe(409);
    expect(managers.get('m1')?.jobs[0]?.prompt).toBe('Edited by hand.');
  });
  describe('a manager job (review of #2982)', () => {
    const jobId = 'job~m1~j1';
    const base = `/api/v1/automations/${encodeURIComponent(jobId)}`;
    const at = () => new Date(Date.now() - 60 * 60_000).toISOString();
    const seed = (over: { enabled?: boolean; projects?: 'all' | string[]; agents?: boolean } = {}) => {
      const managers = new ManagerStore(() => {});
      managers.mutate(() => [{
        id: 'm1', name: 'Sample workspace', instructions: '', avatar: 0, projects: over.projects ?? 'all', cronMinutes: 0, mergeProposals: 'chip',
        ...(over.agents ? { runner: 'codex', taskAgents: [{ runner: 'codex', model: 'gpt-5.2' }] } : {}),
        jobs: [{ id: 'j1', name: 'Release digest', prompt: 'Summarise new releases.', everyMinutes: 240, enabled: over.enabled ?? true }],
        createdAt: at(), updatedAt: at(),
      }] as unknown as Manager[]);
      managers.persistMessage('m1', { kind: 'assistant', id: 'turn-1', seq: 1, at: at(), text: 'Nothing new.', turn: 'job', jobId: 'j1', jobName: 'Release digest', tokensUsed: 80_000, streaming: false } as never);
      return managers;
    };
    const startInputs: Array<Record<string, any>> = [];
    const server = () => createApp({
      repoRoot: root, store, version: 'test', prepareLifecycle: lifecycle,
      manager: { startRun: (_wf: unknown, input: Record<string, any>) => {
        startInputs.push(input);
        return store.createRun({ title: 'temp', workflow: 'quick-task', task: 'prompt', steps: [] });
      } } as unknown as RunManager,
    });
    beforeEach(() => { startInputs.length = 0; });

    it('starts a job converter with no goal on the job workspace’s account and model', async () => {
      seed({ agents: true });
      const app = server();
      expect((await apiRequest(app, `${base}/convert`, json({}))).status).toBe(201);
      expect(startInputs[0]).toMatchObject({ runner: 'codex', model: 'gpt-5.2' });
      expect(startInputs[0]!.managerAgent.managerId).toBe('m1');
      expect((await revisionOf(app)).job?.goalId).toBeNull();
    });
    const gate = (revision: number, extra: Record<string, unknown> = {}) => sampleProposal(jobId, revision, {
      change: { prepare: { run: 'echo "release"', output: 'text', agentWhen: 'always' }, prompt: 'Summarise:\n{{script.output}}', schedules: [{ type: 'cron', expr: '0 9 * * 1-5' }] },
      ...extra,
    });
    const revisionOf = async (app: ReturnType<typeof server>) => {
      const body = (await (await apiRequest(app, `${base}/proposal`)).json()) as AutomationProposalResponse;
      return body;
    };
    const startAndPropose = async (app: ReturnType<typeof server>, extra: Record<string, unknown> = {}, prompt = 'Summarise new releases.', withToken = true) => {
      const { runId } = (await (await apiRequest(app, `${base}/convert`, json({}))).json()) as { runId: string };
      const converter: Record<string, string> = { 'x-cez-agent': 'task', 'x-cez-run': runId, ...(withToken ? { 'x-cez-run-token': runToken(runId) } : {}) };
      // The converter's revision is the one in its prompt: read it back from the stand-in definition.
      const revision = jobRevision({ prompt, everyMinutes: 240 });
      const put = await apiRequest(app, `${base}/proposal`, json(gate(revision, extra), 'PUT', converter));
      return { runId, converter, revision, put };
    };

    it('has one host: a start from another project is refused, and a disconnected project cannot see the job', async () => {
      seed();
      new JobConversionHosts().claim(jobId, 'another-project');
      const app = server();
      expect((await apiRequest(app, `${base}/convert`, json({}))).status).toBe(409);
      expect((await apiRequest(app, `${base}/proposal`)).status).toBe(409);
      new JobConversionHosts().release(jobId);
      seed({ projects: ['another-project'] });
      expect((await apiRequest(app, `${base}/proposal`)).status).toBe(404);
    });

    it('files the converter under the job’s goal, reports steps through the CLI, and refuses another run’s step', async () => {
      seed();
      const goal = new GoalsStore(() => {}).create('m1', { title: 'Keep releases visible' }, at());
      new GoalsStore(() => {}).linkRoutine('m1', goal.id, { kind: 'manager-job', jobId: 'j1' }, at());
      const app = server();
      const { runId } = (await (await apiRequest(app, `${base}/convert`, json({}))).json()) as { runId: string };
      expect(new GoalsStore(() => {}).list('m1').find((g) => g.id === goal.id)?.taskRefs.some((ref) => ref.runId === runId)).toBe(true);
      expect((await revisionOf(app)).job?.goalId).toBe(goal.id);

      expect((await apiRequest(app, `${base}/proposal/progress`, json({ step: 2 }, 'POST', { 'x-cez-agent': 'task', 'x-cez-run': 'some-other-run' }))).status).toBe(409);
      // No token (an older cez) still reports for this routine's own converter; another run's token is refused.
      expect((await apiRequest(app, `${base}/proposal/progress`, json({ step: 2 }, 'POST', { 'x-cez-agent': 'task', 'x-cez-run': runId }))).status).toBe(200);
      expect((await apiRequest(app, `${base}/proposal/progress`, json({ step: 2 }, 'POST', { 'x-cez-agent': 'task', 'x-cez-run': runId, 'x-cez-run-token': runToken('some-other-run') }))).status).toBe(409);
      const errors: string[] = [];
      const code = await runAutomationCommand(['progress', jobId, '4'], { CEZ_API_URL: 'http://127.0.0.1:4321', CEZ_TASK_ID: runId, CEZ_RUN_TOKEN: runToken(runId) }, {
        fetch: (input, init) => { const url = new URL(String(input)); return apiRequest(app, url.pathname + url.search, init); },
        log: () => {},
        error: (line) => errors.push(line),
      });
      expect(errors).toEqual([]);
      expect(code).toBe(0);
      expect((await revisionOf(app)).analysing?.step).toBe(4);
    });

    it('refuses a stale proposal after the job changed, and waits for a script file like an automation', async () => {
      const managers = seed();
      const app = server();
      const { put } = await startAndPropose(app);
      expect(put.status).toBe(200);
      managers.update('m1', (m) => ({ ...m, jobs: m.jobs.map((j) => ({ ...j, prompt: 'Summarise new releases and security notes.' })) }));
      expect((await apiRequest(app, `${base}/proposal/apply`, json({}))).status).toBe(409);

      store.updateRun((await revisionOf(app)).proposal!.converterRunId, { status: 'done' });
      const { put: withFile } = await startAndPropose(app, { scriptFiles: [{ path: '.ai/cezar/scripts/release-digest.sh', branch: 'cez/missing' }] }, 'Summarise new releases and security notes.');
      expect(withFile.status).toBe(200);
      const waiting = await apiRequest(app, `${base}/proposal/apply`, json({}));
      expect(waiting.status).toBe(409);
      expect(((await waiting.json()) as { error: string }).error).toContain('release-digest.sh');
    });

    it('applies a script that never landed from the converter’s worktree into the scripts store', async () => {
      seed();
      const app = server();
      const inner = '.ai/cezar/scripts/release-digest.sh';
      const { put, runId } = await startAndPropose(app, {
        scriptFiles: [{ path: inner, branch: 'cez/converter' }],
        change: { prepare: { run: `bash ${inner}`, output: 'text', agentWhen: 'always' }, prompt: 'Summarise:\n{{script.output}}', schedules: [{ type: 'cron', expr: '0 9 * * 1-5' }] },
      });
      expect(put.status).toBe(200);
      const copy = join(root, '.ai/cezar/worktrees', runId, inner);
      mkdirSync(dirname(copy), { recursive: true });
      writeFileSync(copy, 'echo "release"\n');
      // A stale checkout file and another task's copy never win over the converter's own.
      mkdirSync(join(root, '.ai/cezar/scripts'), { recursive: true });
      writeFileSync(join(root, inner), 'echo "stale"\n');
      const other = join(root, '.ai/cezar/worktrees/other-task', inner);
      mkdirSync(dirname(other), { recursive: true });
      writeFileSync(other, 'echo "other"\n');
      const applied = await apiRequest(app, `${base}/proposal/apply`, json({}));
      expect(applied.status).toBe(200);
      const { automation } = (await applied.json()) as { automation: { prepare: { run: string } } };
      expect(automation.prepare.run).toMatch(/^bash "\$CEZ_SCRIPTS_DIR\/[^/]+\/release-digest\.sh"$/);
      const stored = readStoreFile(automation.prepare.run.match(/CEZ_SCRIPTS_DIR\/([^"]+)/)![1]!);
      expect(stored?.toString()).toBe('echo "release"\n');
    });

    it('answers 409 with the reason when the scripts store refuses the converter’s script', async () => {
      seed();
      const app = server();
      const inner = '.ai/cezar/scripts/release-digest.sh';
      const { put, runId } = await startAndPropose(app, {
        scriptFiles: [{ path: inner, branch: 'cez/converter' }],
        change: { prepare: { run: `bash ${inner}`, output: 'text', agentWhen: 'always' }, prompt: 'Summarise:\n{{script.output}}', schedules: [{ type: 'cron', expr: '0 9 * * 1-5' }] },
      });
      expect(put.status).toBe(200);
      const copy = join(root, '.ai/cezar/worktrees', runId, inner);
      mkdirSync(dirname(copy), { recursive: true });
      writeFileSync(copy, 'source "$(dirname "$0")/lib/gone.sh"\n');
      const refused = await apiRequest(app, `${base}/proposal/apply`, json({}));
      expect(refused.status).toBe(409);
      expect(((await refused.json()) as { error: string }).error).toContain('lib/gone.sh');
    });

    it('files a converter’s proposal without a token under its run, so apply takes its worktree copy', async () => {
      seed();
      const app = server();
      const inner = '.ai/cezar/scripts/release-digest.sh';
      const { put, runId } = await startAndPropose(app, {
        scriptFiles: [{ path: inner, branch: 'cez/converter' }],
        change: { prepare: { run: `bash ${inner}`, output: 'text', agentWhen: 'always' }, prompt: 'Summarise:\n{{script.output}}', schedules: [{ type: 'cron', expr: '0 9 * * 1-5' }] },
      }, undefined, false);
      expect(put.status).toBe(200);
      expect(((await put.json()) as { proposal: { converterRunId: string } }).proposal.converterRunId).toBe(runId);
      const copy = join(root, '.ai/cezar/worktrees', runId, inner);
      mkdirSync(dirname(copy), { recursive: true });
      writeFileSync(copy, 'echo "release"\n');
      const applied = await apiRequest(app, `${base}/proposal/apply`, json({}));
      expect(applied.status).toBe(200);
      const { automation } = (await applied.json()) as { automation: { prepare: { run: string } } };
      expect(readStoreFile(automation.prepare.run.match(/CEZ_SCRIPTS_DIR\/([^"]+)/)![1]!)?.toString()).toBe('echo "release"\n');
    });

    it('waits for a never-landed script when only another task has a copy', async () => {
      seed();
      const app = server();
      const inner = '.ai/cezar/scripts/release-digest.sh';
      const { put } = await startAndPropose(app, {
        scriptFiles: [{ path: inner, branch: 'cez/converter' }],
        change: { prepare: { run: `bash ${inner}`, output: 'text', agentWhen: 'always' }, prompt: 'Summarise:\n{{script.output}}', schedules: [{ type: 'cron', expr: '0 9 * * 1-5' }] },
      });
      expect(put.status).toBe(200);
      const other = join(root, '.ai/cezar/worktrees/other-task', inner);
      mkdirSync(dirname(other), { recursive: true });
      writeFileSync(other, 'echo "other"\n');
      expect((await apiRequest(app, `${base}/proposal/apply`, json({}))).status).toBe(409);
    });

    it('reverts both sides from the replacement routine, unlinks it from the goal, and leaves a paused job paused', async () => {
      const managers = seed({ enabled: false });
      const goal = new GoalsStore(() => {}).create('m1', { title: 'Keep releases visible' }, at());
      new GoalsStore(() => {}).linkRoutine('m1', goal.id, { kind: 'manager-job', jobId: 'j1' }, at());
      const app = server();
      await startAndPropose(app);
      const applied = (await (await apiRequest(app, `${base}/proposal/apply`, json({}))).json()) as { automation: { id: string } };
      const replacementId = applied.automation.id;
      const linked = () => new GoalsStore(() => {}).list('m1').find((g) => g.id === goal.id)!.routineRefs.some((ref) => 'automationId' in ref && ref.automationId === replacementId);
      expect(linked()).toBe(true);

      expect((await apiRequest(app, `/api/v1/automations/${replacementId}/revert`, json({}))).status).toBe(200);
      expect(managers.get('m1')?.jobs[0]?.enabled).toBe(false);
      expect(linked()).toBe(false);
      expect((await revisionOf(app)).conversion?.revertedAt).toBeTruthy();
      const replacement = ((await (await apiRequest(app, `/api/v1/automations/${replacementId}`)).json()) as { automation: { enabled: boolean; prepare?: unknown; conversion?: { revertedAt?: string } } }).automation;
      expect(replacement).toMatchObject({ enabled: false });
      expect(replacement.prepare).toBeUndefined();
      expect(replacement.conversion?.revertedAt).toBeTruthy();
      // Already reverted from the other side: the job's own Revert has nothing left to do.
      expect((await apiRequest(app, `${base}/revert`, json({}))).status).toBe(409);
    });

    it('answers 503 and keeps everything when the job cannot be read, and cleans up only a deleted job', async () => {
      const managers = seed();
      const app = server();
      await startAndPropose(app);
      const read = vi.spyOn(ManagerStore.prototype, 'messages').mockImplementation(() => { throw new Error('disk busy'); });
      try {
        expect((await apiRequest(app, `${base}/proposal`)).status).toBe(503);
      } finally {
        read.mockRestore();
      }
      const kept = await revisionOf(app);
      expect(kept.proposal).toBeTruthy();
      expect(new JobConversionHosts().get(jobId)).toBeTruthy();

      managers.update('m1', (m) => ({ ...m, jobs: [] }));
      expect((await apiRequest(app, `${base}/proposal`)).status).toBe(404);
      expect(new JobConversionHosts().get(jobId)).toBeUndefined();
      seed();
      expect((await revisionOf(app)).proposal).toBeNull();
    });

    it('refuses a trim revert over a later prompt edit, and a revert answers the restored revision', async () => {
      const managers = seed();
      const app = server();
      const trim = (revision: number) => sampleProposal(jobId, revision, { choice: 'trim', change: { prompt: 'One line per release.' } });
      const { converter } = await startAndPropose(app);
      expect((await apiRequest(app, `${base}/proposal`, json(trim(jobRevision({ prompt: 'Summarise new releases.', everyMinutes: 240 })), 'PUT', converter))).status).toBe(200);
      expect((await apiRequest(app, `${base}/proposal/apply`, json({}))).status).toBe(200);
      managers.update('m1', (m) => ({ ...m, jobs: m.jobs.map((j) => ({ ...j, prompt: 'Edited after the trim.' })) }));
      expect((await apiRequest(app, `${base}/revert`, json({}))).status).toBe(409);
      expect(managers.get('m1')?.jobs[0]?.prompt).toBe('Edited after the trim.');

      managers.update('m1', (m) => ({ ...m, jobs: m.jobs.map((j) => ({ ...j, prompt: 'One line per release.' })) }));
      const reverted = await apiRequest(app, `${base}/revert`, json({}));
      expect(reverted.status).toBe(200);
      const { automation } = (await reverted.json()) as { automation: { revision: number } };
      expect(automation.revision).toBe(jobRevision({ prompt: 'Summarise new releases.', everyMinutes: 240 }));
      expect(managers.get('m1')?.jobs[0]?.prompt).toBe('Summarise new releases.');
    });

    it('lets a host the job no longer connects read and drop its proposal, but not start or apply', async () => {
      seed();
      const app = server();
      await startAndPropose(app);
      seed({ projects: ['another-project'] });
      expect((await apiRequest(app, `${base}/proposal`)).status).toBe(200);
      expect((await apiRequest(app, `${base}/convert`, json({}))).status).toBe(404);
      expect((await apiRequest(app, `${base}/proposal/apply`, json({}))).status).toBe(404);
      expect((await apiRequest(app, `${base}/conversion/dismiss-suggestion`, json({}))).status).toBe(404);
      expect((await apiRequest(app, `${base}/proposal`, json({}, 'DELETE'))).status).toBe(200);
    });

    it('drops the conversion state and host claim when the job is deleted', async () => {
      seed();
      const app = server();
      await startAndPropose(app);
      expect(new JobConversionHosts().get(jobId)).toBeTruthy();
      expect((await apiRequest(app, '/api/v1/workspace/managers/m1/jobs/j1', { method: 'DELETE' })).status).toBe(200);
      expect(new JobConversionHosts().get(jobId)).toBeUndefined();
      expect(new AutomationConversionStore(join(root, '.ai/cezar')).getProposal(jobId)).toBeNull();
    });

    it('refuses the job revert when the replacement routine\'s prompt was edited, and leaves the job paused', async () => {
      const managers = seed();
      const app = server();
      await startAndPropose(app);
      const applied = (await (await apiRequest(app, `${base}/proposal/apply`, json({}))).json()) as { automation: { id: string; revision: number; conversion?: { appliedPrompt?: string } } };
      expect(applied.automation.conversion?.appliedPrompt).toBe('Summarise:\n{{script.output}}');
      const automations = AutomationStore.open(join(root, '.ai/cezar'));
      const current = automations.get(applied.automation.id)!;
      automations.update(current.id, current.revision, { ...current, task: { ...current.task, prompt: 'Hand-edited sample summary.' } });

      const res = await apiRequest(app, `${base}/revert`, json({}));
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toMatch(/prompt changed/i);
      expect(managers.get('m1')?.jobs[0]).toMatchObject({ prompt: 'Summarise new releases.', enabled: false });
      expect((await revisionOf(app)).conversion?.revertedAt).toBeUndefined();
      const replacement = automations.get(applied.automation.id)!;
      expect(replacement.task.prompt).toBe('Hand-edited sample summary.');
      expect(replacement.conversion?.revertedAt).toBeUndefined();
    });

    it('reverts the replacement routine too when the job side starts it', async () => {
      const managers = seed();
      const app = server();
      await startAndPropose(app);
      const applied = (await (await apiRequest(app, `${base}/proposal/apply`, json({}))).json()) as { automation: { id: string } };
      expect((await apiRequest(app, `${base}/revert`, json({}))).status).toBe(200);
      expect(managers.get('m1')?.jobs[0]?.enabled).toBe(true);
      const replacement = ((await (await apiRequest(app, `/api/v1/automations/${applied.automation.id}`)).json()) as { automation: { conversion?: { revertedAt?: string }; prepare?: unknown } }).automation;
      expect(replacement.conversion?.revertedAt).toBeTruthy();
      expect(replacement.prepare).toBeUndefined();
    });
  });
});
