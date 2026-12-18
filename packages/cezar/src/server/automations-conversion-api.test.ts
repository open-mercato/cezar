import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AutomationProposalResponse } from '@open-mercato/cezar-contract';
import { PrepareLifecycle } from '../automations/prepare-lifecycle.ts';
import { AutomationConversionStore } from '../automations/conversion-store.ts';
import { runAutomationCommand } from '../automations/automation-cli.ts';
import { runGoalCommand } from '../managers/goal-cli.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';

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
      json(sampleProposal(created.id, created.revision), 'PUT', { 'x-cez-agent': 'task', 'x-cez-run': 'converter-run-1' }),
    );
    expect(putProp.status).toBe(200);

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

    // Another (non-converter) task CAN still update the routine
    const otherTaskUpdate = await apiRequest(
      server,
      `/api/v1/automations/${created.id}`,
      json({ ...baseSchedule, name: 'Renamed by normal task', expectedRevision: created.revision }, 'PUT', { 'x-cez-agent': 'task', 'x-cez-run': 'other-run-2' }),
    );
    expect(otherTaskUpdate.status).toBe(200);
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
      { CEZ_API_URL: 'http://127.0.0.1:4321', CEZ_TASK_ID: 'cli-conv-1' },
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
              { runId: 'old', title: 'Old task', updatedAt: '2026-12-10T00:00:00.000Z' },
              { runId: 'new', title: 'New task', updatedAt: '2026-12-16T00:00:00.000Z' },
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
    expect(parsed[0].runId).toBe('new');
  });
});
