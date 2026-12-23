import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Manager } from '@open-mercato/cezar-contract';
import type { RunnerId } from '../core/agent-runner.ts';
import { ManagerEngine } from '../managers/engine.ts';
import { GoalsStore } from '../managers/goals-store.ts';
import { ManagerStore } from '../managers/store.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager, StartRunInput } from '../workflows/run.ts';
import type { WorkflowDef } from '../workflows/types.ts';
import { launchScheduledRun } from './task-template.ts';
import type { AutomationDefinition, ScheduleAutomationDefinition } from './types.ts';

/** Automations follow their workspace's task accounts unless they pin a runner or account. */
const PROJECT_ID = 'demo';
const AT = '2026-12-01T10:00:00.000Z';
const workflow: WorkflowDef = { name: 'quick-task', source: 'built-in', steps: [{ id: 'work', name: 'Work', prompt: '{{task}}' }] };

type SchedulePatch = Omit<Partial<AutomationDefinition>, 'task'> & { task?: Partial<AutomationDefinition['task']> };
const schedule = (patch: SchedulePatch = {}): ScheduleAutomationDefinition => ({
  id: 'auto-1', revision: 1, name: 'Nightly check', enabled: true, kind: 'schedule',
  schedule: { kind: 'cron', expressions: ['0 4 * * *'] },
  createdAt: AT, updatedAt: AT,
  ...patch,
  task: { prompt: 'Run the nightly check', workflow: 'quick-task', ...patch.task },
} as unknown as ScheduleAutomationDefinition);

describe('automation workspace agent routing', () => {
  let home: string;
  let root: string;
  let store: ManagerStore;
  let goals: GoalsStore;
  let engine: ManagerEngine;
  const holds = new Map<string, number>();

  const seed = (patch: Partial<Manager>): Manager => {
    const manager: Manager = { id: `m${store.list().length + 1}`, name: 'Demo', instructions: '', avatar: 0, projects: [PROJECT_ID], cronMinutes: 0, jobs: [], createdAt: AT, updatedAt: AT, ...patch };
    store.mutate((list) => [...list, manager]);
    return manager;
  };
  const resolve = (definition: AutomationDefinition) => engine.resolveAutomationAgent({ projectId: PROJECT_ID, root, definition, workflow });

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-automation-routing-'));
    root = join(home, 'repo');
    mkdirSync(root, { recursive: true });
    vi.stubEnv('CEZ_HOME', join(home, 'cezar-home'));
    holds.clear();
    store = new ManagerStore(() => {});
    goals = new GoalsStore(() => {});
    engine = new ManagerEngine({
      store,
      goalsStore: goals,
      emit: () => {},
      projects: async () => [{ id: PROJECT_ID, name: 'Demo', root, available: true, runs: () => [], automationFailures: () => [] }],
      github: {
        list: async () => ({ prs: [], issues: [], available: true }),
        refStatus: async () => ({ available: true, prs: {}, issues: {}, recheckAfterMs: null }),
      },
      defaultRunner: async () => 'claude',
      accountError: async () => null,
      accountLimit: async (runner: RunnerId, agentProfile: string | undefined) => {
        const account = agentProfile ?? 'default';
        const until = holds.get(`${runner}:${account}`);
        return { account, label: account, ...(until !== undefined ? { until } : {}) };
      },
      request: async () => Response.json({ models: [] }),
      costVisible: () => false,
      now: () => Date.parse(AT),
    } as unknown as ConstructorParameters<typeof ManagerEngine>[0]);
  });

  afterEach(async () => {
    await engine.shutdown();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it('routes an unpinned automation reporting to a workspace through its accounts, each with its own model', async () => {
    const manager = seed({
      taskAgents: [
        { runner: 'claude', agentProfile: 'acct-a', model: 'sonnet', role: 'main' },
        { runner: 'codex', agentProfile: 'acct-c', model: 'gpt-5.4', role: 'backup' },
      ],
    });
    holds.set('claude:acct-a', Date.parse(AT) + 3_600_000);
    const resolved = await resolve(schedule({ report: { managerId: manager.id, mode: 'post-result' } }));
    expect(resolved).toMatchObject({ runner: 'codex', agentProfile: 'acct-c', model: 'gpt-5.4' });
    expect(resolved?.managerAgent).toMatchObject({ managerId: manager.id, routed: true, modelExplicit: false });
    expect(resolved?.managerAgent?.fallback).toEqual([
      { provider: 'claude', profileId: 'acct-a', model: 'sonnet' },
      { provider: 'codex', profileId: 'acct-c', model: 'gpt-5.4' },
    ]);
  });

  it('finds the workspace through a goal routine link', async () => {
    const manager = seed({ taskAgents: [{ runner: 'claude', agentProfile: 'acct-a', model: 'sonnet' }, { runner: 'claude', agentProfile: 'acct-b', model: 'opus' }] });
    const goal = goals.create(manager.id, { title: 'Keep CI green' }, AT);
    goals.linkRoutine(manager.id, goal.id, { kind: 'automation', projectId: PROJECT_ID, automationId: 'auto-goal' }, AT);
    const resolved = await resolve(schedule({ id: 'auto-goal' }));
    expect(resolved).toMatchObject({ runner: 'claude', agentProfile: 'acct-a', model: 'sonnet', managerAgent: { managerId: manager.id } });
    expect(resolved?.managerAgent?.fallback?.map((entry) => entry.profileId)).toEqual(['acct-a', 'acct-b']);
  });

  it('keeps a model the automation names over the account’s own', async () => {
    const manager = seed({ taskAgents: [{ runner: 'claude', agentProfile: 'acct-a', model: 'sonnet' }] });
    const resolved = await resolve(schedule({ report: { managerId: manager.id, mode: 'none' }, task: { model: 'opus' } }));
    expect(resolved).toMatchObject({ model: 'opus', managerAgent: { modelExplicit: true } });
  });

  it('honours the workspace limit switch and its agent chain', async () => {
    const wait = seed({ taskAgents: [{ runner: 'claude', agentProfile: 'acct-a' }, { runner: 'codex', agentProfile: 'acct-c' }], taskLimitSwitch: 'wait' });
    const same = seed({ taskAgents: [{ runner: 'claude', agentProfile: 'acct-a' }, { runner: 'claude', agentProfile: 'acct-b' }, { runner: 'codex', agentProfile: 'acct-c' }], taskLimitSwitch: 'same-agent' });
    const chain = seed({ runner: 'claude', agentProfile: 'acct-a', backups: [{ runner: 'codex', agentProfile: 'acct-c' }] });
    expect((await resolve(schedule({ report: { managerId: wait.id, mode: 'none' } })))?.managerAgent?.fallback).toEqual([]);
    expect((await resolve(schedule({ report: { managerId: same.id, mode: 'none' } })))?.managerAgent?.fallback?.map((e) => `${e.provider}:${e.profileId}`))
      .toEqual(['claude:acct-a', 'claude:acct-b']);
    const chained = await resolve(schedule({ report: { managerId: chain.id, mode: 'none' } }));
    expect(chained).toMatchObject({ runner: 'claude', agentProfile: 'acct-a' });
    expect(chained?.managerAgent?.fallback?.map((e) => `${e.provider}:${e.profileId}`)).toEqual(['claude:acct-a', 'codex:acct-c']);
  });

  it('leaves a pinned runner or account, a deferred start and an unlinked automation alone', async () => {
    const manager = seed({ taskAgents: [{ runner: 'claude', agentProfile: 'acct-a' }] });
    const report = { managerId: manager.id, mode: 'none' as const };
    expect(await resolve(schedule({ report, task: { runner: 'codex' } }))).toBeUndefined();
    expect(await resolve(schedule({ report, task: { agentProfile: 'acct-b' } }))).toBeUndefined();
    expect(await resolve(schedule({ report, deferredStart: { kind: 'composer' } } as unknown as SchedulePatch))).toBeUndefined();
    expect(await resolve(schedule())).toBeUndefined();
  });

  it('launches a scheduled run with the workspace choice, and a pinned one without asking', async () => {
    const manager = seed({ taskAgents: [{ runner: 'claude', agentProfile: 'acct-a', model: 'sonnet' }] });
    const runs = RunStore.open(join(root, '.ai/cezar'));
    const seen: StartRunInput[] = [];
    const runManager = {
      startRun: (wf: WorkflowDef, input: StartRunInput) => {
        seen.push(input);
        return runs.createRun({ title: 'auto', workflow: wf.name, task: input.task, steps: [] } as never);
      },
    } as unknown as RunManager;
    const resolveAgent = vi.fn(({ definition }: { definition: AutomationDefinition }) => resolve(definition));
    const launch = (definition: ScheduleAutomationDefinition, receiptId: string) => launchScheduledRun({
      root, manager: runManager, store: runs, definition, occurrence: { at: AT, trigger: 'schedule' } as never, receiptId,
      projectName: 'demo', timeZone: 'UTC', resolveAgent,
    });
    await launch(schedule({ report: { managerId: manager.id, mode: 'none' } }), 'r1');
    await launch(schedule({ report: { managerId: manager.id, mode: 'none' }, task: { runner: 'codex' } }), 'r2');
    expect(seen[0]).toMatchObject({ runner: 'claude', agentProfile: 'acct-a', model: 'sonnet', managerAgent: { managerId: manager.id } });
    expect(seen[0]?.startedByManager).toBeUndefined();
    expect(seen[1]).toMatchObject({ runner: 'codex' });
    expect(seen[1]?.managerAgent).toBeUndefined();
    expect(resolveAgent).toHaveBeenCalledTimes(1);
  });
});
