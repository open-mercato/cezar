import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AutomationScriptFilesResponse } from '@open-mercato/cezar-contract';
import { PrepareLifecycle } from '../automations/prepare-lifecycle.ts';
import { AutomationStore } from '../automations/store.ts';
import { GoalsStore } from '../managers/goals-store.ts';
import { ManagerStore } from '../managers/store.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { listProjects, registerProject } from '../workspace/projects.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { ProjectContexts } from './project-context.ts';
import { createApp } from './server.ts';

// A routine across projects through the real routes (spec 2026-12-16-multi-project-automations § 5, § 6).
describe('automation API: a routine across projects', () => {
  const dirs: string[] = [];
  const cleanups: Array<() => Promise<void> | void> = [];
  const saved = { home: process.env.CEZ_HOME, automations: process.env.CEZ_AUTOMATIONS, remote: process.env.CEZ_REMOTE, dryRun: process.env.CEZ_DRY_RUN };
  let web: string;
  let api: string;
  let webId: string;
  let apiId: string;
  let store: RunStore;
  let lifecycle: PrepareLifecycle;

  const temp = (prefix: string) => { const dir = mkdtempSync(join(tmpdir(), prefix)); dirs.push(dir); return dir; };
  const project = (dir: string, script: string) => {
    mkdirSync(join(dir, '.ai/cezar'), { recursive: true });
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    writeFileSync(join(dir, 'scripts/items.sh'), script);
  };

  beforeEach(async () => {
    process.env.CEZ_HOME = temp('cezar-fan-out-home-');
    delete process.env.CEZ_AUTOMATIONS;
    delete process.env.CEZ_REMOTE;
    // A launched item task must never reach a real agent CLI.
    process.env.CEZ_DRY_RUN = '1';
    web = temp('cezar-fan-out-web-');
    api = temp('cezar-fan-out-api-');
    project(web, 'echo \'[{"key":"w1"}]\'\n');
    project(api, 'echo \'[{"key":"a1"}]\'\n');
    webId = (await registerProject(web)).id;
    apiId = (await registerProject(api)).id;
    store = RunStore.open(join(web, '.ai/cezar'));
    lifecycle = new PrepareLifecycle();
  });
  afterEach(async () => {
    await lifecycle.shutdown();
    // Drains every task a test started before its folders go (a dry-run item task may still be writing).
    for (const cleanup of cleanups.splice(0)) await cleanup();
    store.flush();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    for (const [key, name] of [['home', 'CEZ_HOME'], ['automations', 'CEZ_AUTOMATIONS'], ['remote', 'CEZ_REMOTE'], ['dryRun', 'CEZ_DRY_RUN']] as const) {
      if (saved[key] === undefined) delete process.env[name];
      else process.env[name] = saved[key];
    }
  });

  /** One routine across both projects, stored in the first, paused until its script is approved. */
  const routine = () => AutomationStore.open(join(web, '.ai/cezar')).create({
    name: 'Self-review', enabled: false, kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 },
    task: { prompt: 'Review {{item.key}}' },
    prepare: { run: 'bash scripts/items.sh', output: 'json', fanOut: 'items', maxItemsPerRound: 2 },
    projects: [webId, apiId],
  }, 'self-review');
  let contexts: ProjectContexts;
  const app = () => {
    contexts = new ProjectContexts({ listProjects });
    const built = contexts;
    cleanups.push(() => built.shutdownAll());
    return createApp({ repoRoot: web, bootProjectId: webId, store, manager: {} as RunManager, version: 'test', contexts, prepareLifecycle: lifecycle });
  };
  const json = (body: unknown, method = 'POST'): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const read = async (server: ReturnType<typeof app>, path: string, init?: RequestInit) => {
    const res = await apiRequest(server, path, init);
    return { status: res.status, body: (await res.json()) as any };
  };

  it('shows each project\'s files, approves only what was shown, and starts from now', async () => {
    routine();
    const server = app();
    const files = (await read(server, '/api/v1/automations/self-review/script')).body as AutomationScriptFilesResponse;
    expect(files.files.map((file) => file.path)).toEqual(['scripts/items.sh']);
    expect(files.projects).toEqual([expect.objectContaining({ projectId: apiId, files: [expect.objectContaining({ path: 'scripts/items.sh', content: 'echo \'[{"key":"a1"}]\'\n' })] })]);
    const pins = (list: AutomationScriptFilesResponse['files']) => list.map(({ path, sha256 }) => ({ path, sha256 }));
    const review = { revision: 1, pins: pins(files.files), pinsByProject: { [apiId]: pins(files.projects![0]!.files) } };

    // The other project's file changed after it was shown: approval is refused.
    writeFileSync(join(api, 'scripts/items.sh'), 'echo \'[{"key":"a2"}]\'\n');
    const stale = await read(server, '/api/v1/automations/self-review/enable', json({ scriptReview: review }));
    expect(stale.status).toBe(409);
    expect(stale.body.error).toContain('Review the current script');

    const fresh = (await read(server, '/api/v1/automations/self-review/script')).body as AutomationScriptFilesResponse;
    const approved = await read(server, '/api/v1/automations/self-review/enable', json({
      scriptReview: { revision: 1, pins: pins(fresh.files), pinsByProject: { [apiId]: pins(fresh.projects![0]!.files) } },
    }));
    expect(approved.status).toBe(200);
    expect(approved.body.automation.prepare.pinsByProject[apiId]).toEqual(pins(fresh.projects![0]!.files));
    const detail = await read(server, '/api/v1/automations/self-review');
    expect(detail.body.state.itemsBaseline).toBe('pending');
  });

  it('reads a script in the project the scoped URL names, not the boot project', async () => {
    AutomationStore.open(join(api, '.ai/cezar')).create({
      name: 'Api audit', enabled: false, kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 },
      task: { prompt: 'Audit the sample' }, prepare: { run: 'bash scripts/items.sh' },
    }, 'api-audit');
    const server = app();
    const scoped = await read(server, `/api/v1/p/${apiId}/automations/api-audit/script`);
    expect(scoped.status).toBe(200);
    expect(scoped.body.files).toEqual([expect.objectContaining({ path: 'scripts/items.sh', content: 'echo \'[{"key":"a1"}]\'\n' })]);
    // The boot project has no such automation; the unscoped alias still answers for it alone.
    expect((await read(server, '/api/v1/automations/api-audit/script')).status).toBe(404);
    // "Try it" shares the scope: it finds the automation in the project the URL names.
    const tried = await read(server, `/api/v1/p/${apiId}/automations/prepare/try`, json({ prepare: { run: 'bash scripts/items.sh' }, automationId: 'api-audit' }));
    expect(tried.status).toBe(200);
    expect(tried.body.stdout).toContain('a1');
  });

  it('keeps the per-item tasks through an edit that omits them, and starts from now when the edit turns it on', async () => {
    routine();
    const server = app();
    const current = (await read(server, '/api/v1/automations/self-review')).body.automation;
    const edited = await read(server, '/api/v1/automations/self-review', json({
      expectedRevision: current.revision, name: 'Self-review my PRs', enabled: true, kind: 'schedule', schedule: current.schedule,
      task: current.task, prepare: { run: 'bash scripts/items.sh' },
    }, 'PUT'));
    expect(edited.status).toBe(200);
    expect(edited.body.automation.prepare).toMatchObject({ fanOut: 'items', output: 'json', maxItemsPerRound: 2, pinsByProject: { [apiId]: [expect.objectContaining({ path: 'scripts/items.sh' })] } });
    expect((await read(server, '/api/v1/automations/self-review')).body.state.itemsBaseline).toBe('pending');
  });

  it('lets an edit that turns it on start with the backlog when asked', async () => {
    routine();
    const server = app();
    const current = (await read(server, '/api/v1/automations/self-review')).body.automation;
    const edited = await read(server, '/api/v1/automations/self-review', json({
      expectedRevision: current.revision, name: current.name, enabled: true, kind: 'schedule', schedule: current.schedule,
      task: current.task, prepare: { run: 'bash scripts/items.sh' }, startFromNow: false,
    }, 'PUT'));
    expect(edited.status).toBe(200);
    expect(edited.body.automation).not.toHaveProperty('startFromNow');
    expect((await read(server, '/api/v1/automations/self-review')).body.state?.itemsBaseline).toBeUndefined();
  });

  it('starts each item\'s task in the project that printed it', async () => {
    routine();
    const server = app();
    const files = (await read(server, '/api/v1/automations/self-review/script')).body as AutomationScriptFilesResponse;
    const pins = (list: AutomationScriptFilesResponse['files']) => list.map(({ path, sha256 }) => ({ path, sha256 }));
    expect((await read(server, '/api/v1/automations/self-review/enable', json({
      scriptReview: { revision: 1, pins: pins(files.files), pinsByProject: { [apiId]: pins(files.projects![0]!.files) } }, startFromNow: false,
    }))).status).toBe(200);
    expect((await read(server, '/api/v1/automations/self-review/run', { method: 'POST' })).status).toBe(202);
    let launched: { runId?: string } | undefined;
    for (let i = 0; i < 200 && !launched; i += 1) {
      const rows = (await read(server, '/api/v1/automation-log?automationId=self-review')).body.records as Array<{ projectId?: string; runId?: string; itemKey?: string }>;
      launched = rows.find((row) => row.projectId === apiId && row.itemKey === 'a1' && row.runId);
      if (!launched) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(launched?.runId).toBeDefined();
    // The task belongs to the api project's own store, not the one that stores the routine.
    expect(contexts.peek(apiId)?.store.getRun(launched!.runId!)).toBeDefined();
    expect(store.getRun(launched!.runId!)).toBeUndefined();
    // Settle the dry-run task before afterEach removes its project folder.
    expect(await contexts.peek(apiId)!.manager.cancelAndWait(launched!.runId!)).toBe(true);
  }, 20_000);

  it('settles a crash-left item receipt from the runs of a project that is not open yet', async () => {
    routine();
    // api's task for the item exists on its disk only; no context for api is ever built here.
    writeFileSync(join(api, '.ai/cezar/runs.json'), JSON.stringify([{
      id: 'api-run', title: 'Self-review', task: 'Review a1', workflow: 'quick-task', status: 'done', steps: [], tokensUsed: 0,
      createdAt: '2026-12-01T04:00:00.000Z', automationTrigger: { automationId: 'self-review', automationRevision: 1, receiptId: 'in-api', occurrenceAt: '2026-12-01T04:00:00.000Z', trigger: 'schedule' },
    }]));
    const eventId = `item:${apiId}:a1`;
    AutomationStore.open(join(web, '.ai/cezar')).appendReceipt({ receiptId: 'in-api', receiptKey: `self-review:${eventId}`, eventId, automationId: 'self-review', revision: 1, status: 'reserved', observedAt: '2026-12-01T04:00:00.000Z', updatedAt: '2026-12-01T04:00:00.000Z' });
    const server = app();
    await read(server, '/api/v1/automation-log/in-api/retry', { method: 'POST' });
    expect(contexts.peek(apiId)).toBeUndefined();
    expect(AutomationStore.open(join(web, '.ai/cezar')).receiptFor('self-review', eventId)).toMatchObject({ status: 'launched', runId: 'api-run' });
  });

  /** A task the routine started in `dir`'s project, with optional Bash commands and parent. */
  const seedRuns = (dir: string, runs: Array<{ id: string; tokensUsed: number; commands?: string[]; parent?: string }>) => {
    mkdirSync(join(dir, '.ai/cezar/runs'), { recursive: true });
    writeFileSync(join(dir, '.ai/cezar/runs.json'), JSON.stringify(runs.map(({ id, tokensUsed, parent }) => ({
      id, title: 'Self-review', task: 'Review an item', workflow: 'quick-task', status: 'done', steps: [], tokensUsed,
      createdAt: new Date(Date.now() - 60 * 60_000).toISOString(), ...(parent ? { dispatch: { rootRunId: parent, parentRunId: parent } } : {}),
    }))));
    for (const { id, commands = [] } of runs) {
      writeFileSync(join(dir, '.ai/cezar/runs', `${id}.ndjson`), commands.map((command, index) => JSON.stringify({ seq: index + 1, ts: new Date().toISOString(), type: 'tool-call', id: `${id}-${index}`, tool: 'Bash', input: { command } })).join('\n'));
    }
  };
  /** A gate round in web's log whose task ran in `projectId`. */
  const gateRound = (seq: number, runId: string, projectId: string) => AutomationStore.open(join(web, '.ai/cezar')).appendLog({
    automationId: 'self-review', revision: 1, result: 'launched', runId, projectId, itemKey: `item-${seq}`,
    script: { verdict: 'work', exitCode: 0, durationMs: 40, agentStarted: true }, ts: new Date(Date.now() - seq * 60 * 60_000).toISOString(),
  });

  it('reads the commands of an agent run in the project where it ran, so Cost can nudge', async () => {
    routine();
    seedRuns(api, [1, 2, 3].map((n) => ({ id: `api-review-${n}`, tokensUsed: 20_000, commands: ['npm outdated --json', 'git status'] })));
    for (const n of [1, 2, 3]) gateRound(n, `api-review-${n}`, apiId);
    const cost = (await read(app(), '/api/v1/automations/self-review/proposal')).body.cost;
    expect(cost.agentRunsSampled).toBe(3);
    expect(cost.signal?.kind).toBe('repeated-collection');
  });

  it('samples a gone project’s rows from this project, as Cost and /convert do, and loads no project it does not need', async () => {
    routine();
    seedRuns(web, [1, 2, 3].map((n) => ({ id: `web-review-${n}`, tokensUsed: 20_000, commands: ['npm outdated --json', 'git status'] })));
    for (const n of [1, 2, 3]) gateRound(n, `web-review-${n}`, 'gone-project');
    // api is covered by the routine, but no row's task ran there.
    AutomationStore.open(join(web, '.ai/cezar')).appendLog({ automationId: 'self-review', revision: 1, result: 'nothing-to-do', projectId: apiId, ts: new Date().toISOString() });
    store = RunStore.open(join(web, '.ai/cezar'));
    const cost = (await read(app(), '/api/v1/automations/self-review/proposal')).body.cost;
    expect(cost.agentRunsSampled).toBe(3);
    expect(cost.signal?.kind).toBe('repeated-collection');
    expect(contexts.peek(apiId)).toBeUndefined();
  });

  it('counts sub-tasks in the row’s own project, even one since removed from the routine, and never this one’s', async () => {
    routine();
    const third = temp('cezar-fan-out-third-');
    project(third, 'echo []\n');
    const thirdId = (await registerProject(third)).id;
    seedRuns(third, [{ id: 'third-review', tokensUsed: 10_000 }, { id: 'third-child', tokensUsed: 5_000, parent: 'third-review' }]);
    gateRound(1, 'third-review', thirdId);
    // A row naming a project that no longer exists: its run id also sits here, with a child that is not its own.
    const here = store.createRun({ title: 'Local review', workflow: 'quick-task', task: 'prompt', steps: [] });
    store.updateRun(here.id, { status: 'done', tokensUsed: 7_000 });
    const child = store.createRun({ title: 'Local child', workflow: 'quick-task', task: 'prompt', steps: [] });
    store.updateRun(child.id, { status: 'done', tokensUsed: 900_000, dispatch: { parentRunId: here.id } } as never);
    gateRound(2, here.id, 'gone-project');
    store.flush();
    let brief = '';
    contexts = new ProjectContexts({ listProjects });
    const built = contexts;
    cleanups.push(() => built.shutdownAll());
    const manager = { startRun: (_wf: unknown, input: { task?: string }) => { brief = input.task ?? ''; return store.createRun({ title: 'temp', workflow: 'quick-task', task: 'prompt', steps: [] }); } } as unknown as RunManager;
    const server = createApp({ repoRoot: web, bootProjectId: webId, store, manager, version: 'test', contexts, prepareLifecycle: lifecycle });
    expect((await read(server, '/api/v1/automations/self-review/convert', json({}))).status).toBe(201);
    expect(brief).toContain('- Tokens: 15000');
    expect(brief).toContain('- Tokens: 7000');
    expect(brief).toContain('- Total tokens: 22000');
  });

  it('adds and removes a repo on a routine, and its routine row shows the repo joining next round', async () => {
    AutomationStore.open(join(web, '.ai/cezar')).create({
      name: 'Self-review', enabled: false, kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 },
      task: { prompt: 'Review {{item.key}}' }, prepare: { run: 'bash scripts/items.sh', output: 'json', fanOut: 'items' },
    }, 'solo');
    const managers = new ManagerStore(() => {});
    managers.mutate(() => [{
      id: 'm1', name: 'Sample workspace', instructions: '', avatar: 0, projects: [webId, apiId], cronMinutes: 0, mergeProposals: 'chip', jobs: [],
      createdAt: '2026-12-01T08:00:00.000Z', updatedAt: '2026-12-01T08:00:00.000Z',
    }]);
    const server = app();
    const added = await read(server, '/api/v1/workspace/managers/m1/routines/repos', json({ projectId: webId, automationId: 'solo', add: apiId }, 'PUT'));
    expect(added).toEqual({ status: 200, body: { projects: [webId, apiId] } });
    const routines = (await read(server, '/api/v1/workspace/managers/m1/routines?goalId=__workspace')).body.routines as Array<{ source: { automationId?: string }; target: { repos?: unknown; reposRunIn?: string } }>;
    expect(routines.find((routine) => routine.source.automationId === 'solo')?.target).toMatchObject({
      repos: [{ projectId: webId }, { projectId: apiId, state: 'joining' }], reposRunIn: 'once',
    });
    const both = await read(server, '/api/v1/workspace/managers/m1/routines/repos', json({ projectId: webId, automationId: 'solo', add: apiId, remove: apiId }, 'PUT'));
    expect(both.status).toBe(400);
    const removed = await read(server, '/api/v1/workspace/managers/m1/routines/repos', json({ projectId: webId, automationId: 'solo', remove: apiId }, 'PUT'));
    expect(removed).toEqual({ status: 200, body: { projects: [webId] } });
  });

  it('refuses Combine from a hosted cockpit, where scripts cannot be written', async () => {
    const managers = new ManagerStore(() => {});
    managers.mutate(() => [{
      id: 'm1', name: 'Sample workspace', instructions: '', avatar: 0, projects: [webId, apiId], cronMinutes: 0, mergeProposals: 'chip', jobs: [],
      createdAt: '2026-12-01T08:00:00.000Z', updatedAt: '2026-12-01T08:00:00.000Z',
    }]);
    const goal = new GoalsStore(() => {}).create('m1', { title: 'Review ready PRs' }, '2026-12-01T09:00:00.000Z');
    const server = app();
    process.env.CEZ_REMOTE = '1';
    const refused = await read(server, `/api/v1/workspace/managers/m1/goals/${goal.id}/routines/combine`, json({ routineIds: [`automation:${webId}:a`, `automation:${apiId}:b`], script: 'template' }));
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain('local cockpit');
  });
});
