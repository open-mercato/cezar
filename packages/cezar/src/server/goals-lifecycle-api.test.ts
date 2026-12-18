import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationDefinition, ManagerSummary } from '@open-mercato/cezar-contract';
import type { ManagerEngine } from '../managers/engine.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp, WorkspaceEventBus } from './server.ts';

const JSON_HEADERS = { 'content-type': 'application/json', host: '127.0.0.1' };

/** Goal pause/resume must go through the automation routes' own enable path and re-arm the manager timer. */
describe('goal lifecycle against the real server', () => {
  let root: string;
  let home: string;
  let store: RunStore;
  let engine: ManagerEngine;
  let app: ReturnType<typeof createApp>;
  let automationsChanged: ReturnType<typeof vi.fn<() => void>>;
  const saved = { CEZ_HOME: process.env.CEZ_HOME, CEZ_DRY_RUN: process.env.CEZ_DRY_RUN, CEZ_MANAGERS: process.env.CEZ_MANAGERS, CEZ_AUTOMATIONS: process.env.CEZ_AUTOMATIONS };

  const request = (path: string, init?: { method?: string; body?: unknown }) => app.request(`/api/v1${path}`, {
    method: init?.method ?? 'GET',
    headers: JSON_HEADERS,
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const baselines = (automationId: string): number => {
    const path = join(root, '.ai/cezar/automation-log.ndjson');
    if (!existsSync(path)) return 0;
    return readFileSync(path, 'utf8').split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { automationId: string; result: string })
      .filter((row) => row.automationId === automationId && row.result === 'baseline').length;
  };

  it.each(['project', 'worktree'] as const)('leaves a changed %s script paused when its goal resumes', async (cwd) => {
    const script = join(root, 'audit.sh');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, timeout: 10_000 });
    const writeScript = (contents: string) => {
      writeFileSync(script, contents);
      git('add', 'audit.sh');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgSign=false', 'commit', '-qm', contents.trim());
    };
    writeScript('echo approved\n');
    const created = await request('/automations', { method: 'POST', body: {
      name: 'Nightly audit', kind: 'schedule', schedule: { type: 'daily', hour: 5 },
      task: { prompt: '' }, prepare: { run: 'bash audit.sh', cwd, agentWhen: 'never' }, enable: true,
    } });
    expect(created.status).toBe(201);
    const { automation } = await created.json() as { automation: AutomationDefinition };
    const manager = await request('/workspace/managers', { method: 'POST', body: { instructions: 'Watch', projects: 'all', cronMinutes: 0 } });
    const { id: managerId } = await manager.json() as ManagerSummary;
    const projects = await request('/projects');
    const projectId = (await projects.json() as { projects: Array<{ id: string }> }).projects[0]!.id;
    const goal = await request(`/workspace/managers/${managerId}/goals`, { method: 'POST', body: { title: 'Triage' } });
    const path = `/workspace/managers/${managerId}/goals/${(await goal.json() as { goal: { id: string } }).goal.id}`;
    expect((await request(`${path}/routines`, { method: 'POST', body: { kind: 'automation', projectId, automationId: automation.id } })).status).toBe(200);
    expect((await request(`${path}/pause`, { method: 'POST' })).status).toBe(200);
    writeScript('echo changed\n');
    expect((await request(`${path}/resume`, { method: 'POST', body: { resumeRoutines: true } })).status).toBe(200);
    expect(await (await request(`/automations/${automation.id}`)).json()).toMatchObject({
      automation: { enabled: false, prepare: { pins: automation.prepare?.pins } },
      state: { scriptChange: { path: 'audit.sh', currentSha256: expect.any(String) } },
    });
  });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cez-goals-lifecycle-'));
    home = mkdtempSync(join(tmpdir(), 'cez-goals-lifecycle-home-'));
    process.env.CEZ_HOME = home;
    process.env.CEZ_DRY_RUN = '1';
    delete process.env.CEZ_MANAGERS;
    delete process.env.CEZ_AUTOMATIONS;
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    store = RunStore.open(join(root, '.ai/cezar'));
    automationsChanged = vi.fn<() => void>();
    app = createApp({
      repoRoot: root,
      version: 'test',
      store,
      manager: { startRun: vi.fn(), isActive: () => false } as unknown as RunManager,
      workspaceEvents: new WorkspaceEventBus(),
      automationsChanged,
      onManagerEngine: (built) => { engine = built; },
    });
  });

  afterEach(async () => {
    await engine.shutdown();
    store.flush();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  it('resuming a goal re-arms a paused poll from a fresh baseline and re-arms the manager timer for its job', async () => {
    const created = await request('/workspace/managers', { method: 'POST', body: { instructions: 'Watch', projects: 'all', cronMinutes: 0 } });
    expect(created.status).toBe(201);
    const managerId = ((await created.json()) as ManagerSummary).id;
    const withJob = await request(`/workspace/managers/${managerId}`, {
      method: 'PATCH',
      body: { jobs: [{ name: 'Hourly check', prompt: 'Check PRs', everyMinutes: 60, enabled: true }] },
    });
    expect(withJob.status).toBe(200);
    const poll = await request('/automations', {
      method: 'POST',
      body: { name: 'Review new issues', kind: 'github', events: ['issue.opened'], intervalSeconds: 300, filters: { lookbackDays: 7, maxRecords: 25 }, task: { prompt: 'Review {{github.url}}' }, enable: true },
    });
    expect(poll.status).toBe(201);
    const automation = ((await poll.json()) as { automation: AutomationDefinition }).automation;
    expect(baselines(automation.id)).toBe(1);

    const projectId = ((await (await request('/projects')).json()) as { projects: Array<{ id: string }> }).projects[0]!.id;
    const goal = await request(`/workspace/managers/${managerId}/goals`, { method: 'POST', body: { title: 'Triage' } });
    const goalId = ((await goal.json()) as { goal: { id: string } }).goal.id;
    const jobId = (await (await request(`/workspace/managers/${managerId}/routines`)).json() as { routines: Array<{ source: { kind: string; jobId?: string } }> })
      .routines.find((routine) => routine.source.kind === 'manager-job')!.source.jobId!;
    expect((await request(`/workspace/managers/${managerId}/goals/${goalId}/routines`, { method: 'POST', body: { kind: 'automation', projectId, automationId: automation.id } })).status).toBe(200);
    expect((await request(`/workspace/managers/${managerId}/goals/${goalId}/routines`, { method: 'POST', body: { kind: 'manager-job', jobId } })).status).toBe(200);

    const jobsChanged = vi.spyOn(engine, 'jobsChanged');
    automationsChanged.mockClear();
    const paused = await request(`/workspace/managers/${managerId}/goals/${goalId}/pause`, { method: 'POST' });
    expect(((await paused.json()) as { pausedRoutineIds: string[] }).pausedRoutineIds.sort()).toEqual([`automation:${projectId}:${automation.id}`, `job:${jobId}`]);
    expect(automationsChanged).toHaveBeenCalled();
    expect(jobsChanged).toHaveBeenCalledWith(managerId);

    automationsChanged.mockClear();
    jobsChanged.mockClear();
    const resumed = await request(`/workspace/managers/${managerId}/goals/${goalId}/resume`, { method: 'POST', body: { resumeRoutines: true } });
    expect(resumed.status).toBe(200);
    const after = ((await (await request(`/automations/${automation.id}`)).json()) as { automation: AutomationDefinition }).automation;
    expect(after.enabled).toBe(true);
    // The enable route's arming: a new current-time baseline, so nothing seen while paused launches.
    expect(baselines(automation.id)).toBe(2);
    expect(automationsChanged).toHaveBeenCalled();
    expect(jobsChanged).toHaveBeenCalledWith(managerId);
  });
});
