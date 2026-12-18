import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ENDPOINT_REVISION } from '../core/api-key-endpoint.ts';
import { cezarHomeDir } from '../paths.ts';
import { RunStore } from '../runs/store.ts';
import { managerFallbackPolicy, putAgentFallbackPolicy, setManagerTaskAccountsLookup, type AgentFallbackPolicy } from '../workspace/agent-fallback.ts';
import { applyEndpointAuth, recordApiKeyFailure, removeApiKeyAccount, saveApiKeyAccount } from '../workspace/agent-api-keys.ts';
import { loadAgentAccounts, mergeWriteAgentAccounts } from '../workspace/agent-accounts.ts';
import { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import { RunManager, setFallbackProviderCheck } from './run.ts';
import { managerAccountLimit } from '../managers/account-limit.ts';
import { REVIEW_PR } from './templates.ts';
import type { WorkflowDef } from './types.ts';
import { setAntigravityEffortCatalog } from '../core/antigravity-effort.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];
const ACCOUNT_ADDED_AT = '2026-10-21T00:00:00.000Z';
const ACCOUNT_INCARNATION = 'c1218533-3605-4975-aa15-1e955b6717aa';
const REPLACEMENT_INCARNATION = '5eb4a489-0fde-4916-9791-ecf20f493511';

/**
 * Automatic agent fallback through the real engine (spec 2026-10-20-agent-usage-limit-fallback).
 * The trigger is the bundled mock's `mock:limit` reply — Claude Code's own exhaustion envelope.
 * The successor is a second Claude ACCOUNT, because that is a distinct budget the dry run can drive.
 */

/** The account half of a queued run's reason: a full slot cap is the pump's own reason, not an account wait. */
const accountWait = (run: { queueWaitReason?: { kind: string } | undefined } | undefined) =>
  run?.queueWaitReason?.kind === 'parallel-slot' ? undefined : run?.queueWaitReason;

describe('automatic agent fallback', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager | undefined;
  const savedEnv: Record<string, string | undefined> = {};

  const workflow: WorkflowDef = { name: 'quick-task', source: 'built-in', steps: [{ id: 'work', name: 'Work', prompt: '{{task}}' }] };

  async function until(check: () => boolean, label: string): Promise<void> {
    const deadline = Date.now() + 20_000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  const settled = (id: string) => ['done', 'review', 'failed', 'cancelled'].includes(store.getRun(id)?.status ?? '');
  const messages = (id: string) => store.readEvents(id).map((event) => String(event.message ?? ''));

  function registerAccounts(ids: string[]): void {
    const home = cezarHomeDir();
    mkdirSync(home, { recursive: true });
    const accounts = ids.map((id) => {
      const configDir = join(home, `claude-${id}`);
      mkdirSync(configDir, { recursive: true });
      writeFileSync(join(configDir, '.claude.json'), '{}');
      return { id, provider: 'claude', configDir, label: id === 'second' ? 'Second' : id, addedAt: ACCOUNT_ADDED_AT };
    });
    writeFileSync(join(home, 'agent-accounts.json'), JSON.stringify({ version: 1, accounts, selections: {}, defaults: {} }));
  }

  async function enable(candidates: AgentFallbackPolicy['candidates']): Promise<AgentFallbackPolicy> {
    const saved = await putAgentFallbackPolicy(repoRoot, { expectedRevision: 0, expectedIncarnation: null, enabled: true, candidates });
    if ('conflict' in saved) throw new Error('conflict');
    return saved;
  }

  beforeEach(async () => {
    savedEnv.CEZ_DRY_RUN = process.env.CEZ_DRY_RUN;
    savedEnv.CEZ_MOCK_LIMIT_RESET_SECONDS = process.env.CEZ_MOCK_LIMIT_RESET_SECONDS;
    process.env.CEZ_DRY_RUN = '1';
    process.env.CEZ_MOCK_LIMIT_RESET_SECONDS = '3600';
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-fallback-run-'));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    rmSync(join(cezarHomeDir(), 'agent-fallback.json'), { force: true });
    rmSync(join(cezarHomeDir(), 'agent-usage-holds'), { recursive: true, force: true });
    rmSync(join(cezarHomeDir(), 'agent-accounts.json'), { force: true });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    setFallbackProviderCheck(undefined);
    setManagerTaskAccountsLookup(undefined);
    if (manager) {
      for (const { id } of store.listRuns()) manager.cancel(id);
      await until(() => store.listRuns().every(({ id }) => !manager?.isActive(id)), 'runs to stop');
      manager.dispose();
      manager = undefined;
    }
    await store.flush?.();
    rmSync(join(cezarHomeDir(), 'agent-usage-holds'), { recursive: true, force: true });
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(repoRoot, { recursive: true, force: true });
  });

  it('hands an exhausted task to the next configured account, in the same run, and holds the exhausted account', async () => {
    registerAccounts(['second']);
    await enable([{ provider: 'claude', profileId: 'second' }]);
    manager = new RunManager(store, repoRoot);
    const states: Array<{ status: string; pending?: boolean }> = [];
    store.on('run', (record) => states.push({ status: record.status, pending: record.fallbackEpisode?.pending }));
    const started = manager.startRun(workflow, { task: 'fix the bug mock:limit', worktree: false });
    await until(() => (store.getRun(started.id)?.fallbackEpisode?.current !== undefined), 'fallback to reserve its successor');
    const record = store.getRun(started.id);
    expect(record?.agentProfile).toBe('second');
    expect(states.some((state) => state.status === 'failed')).toBe(false);
    expect(states).toContainEqual({ status: 'queued', pending: true });
    expect(record?.fallbackEpisode?.attempted).toEqual(['claude:default', 'claude:second']);
    expect(record?.usageLimitHolds?.map((hold) => hold.account)).toEqual(['claude:default']);
    expect(record?.autoResumeAt).toBeUndefined();
    expect(messages(started.id)).toContain('claude · Default reached its usage limit — claude · Second · auto model continues this task');
    expect(manager.accountHolds().deadline.has('claude:default')).toBe(true);
    expect(store.listRuns()).toHaveLength(1);
  }, 40_000);

  it('falls back on API endpoint credit failure and skips an unavailable API-key backup', async () => {
    registerAccounts(['primary', 'held', 'second']);
    await mergeWriteAgentAccounts((accounts) => {
      for (const account of accounts.accounts) {
        if (account.id === 'primary' || account.id === 'held') account.apiKeyAccount = true;
      }
    });
    const endpoint = 'https://gateway.example.test';
    const account = (id: string) => ({ provider: 'claude' as const, id, path: join(cezarHomeDir(), `claude-${id}`) });
    await saveApiKeyAccount(account('primary'), { endpoint, key: 'synthetic-primary-key' }, {
      endpoint, auth: 'bearer', state: 'connected', models: [],
    });
    await saveApiKeyAccount(account('held'), { endpoint, key: 'synthetic-held-key' }, {
      endpoint, auth: 'bearer', state: 'no-credit', models: [],
    });
    await enable([{ provider: 'claude', profileId: 'held' }, { provider: 'claude', profileId: 'second' }]);
    manager = new RunManager(store, repoRoot);
    const started = manager.startRun(workflow, { task: 'fix the bug mock:credit', agentProfile: 'primary', worktree: false });
    await until(() => store.getRun(started.id)?.agentProfile === 'second', 'working backup to take over');
    expect(store.getRun(started.id)?.fallbackEpisode?.attempted).toEqual(['claude:primary', 'claude:held', 'claude:second']);
    expect(messages(started.id)).toContain('fallback skipped claude · held — API-key account is unavailable');
    expect(messages(started.id).join('\n')).toContain('lost access to its API endpoint');
  }, 40_000);

  it('records startup fallback and refuses a backup removed before launch', async () => {
    registerAccounts(['second']);
    let occupied = true;
    const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 1 } });
    semaphore.register({ busySlots: () => occupied ? 1 : 0, oldestQueuedAt: () => null, pump: () => {} });
    manager = new RunManager(store, repoRoot, { semaphore });
    const started = manager.startRun(workflow, {
      task: 'finish the task mock:done', runner: 'claude', agentProfile: 'second', model: 'opus',
      startupFallback: { from: 'claude · Primary', to: 'claude · Second' }, worktree: false,
    });
    expect(store.getRun(started.id)).toMatchObject({ status: 'queued', requireAgentProfile: true });
    expect(messages(started.id)).toContain(
      'Automatic fallback: claude · Primary is unavailable. Starting on claude · Second with opus and default reasoning effort.',
    );
    await mergeWriteAgentAccounts((accounts) => { accounts.accounts = []; });
    occupied = false;
    await semaphore.release();
    await until(() => settled(started.id), 'the deleted backup to be rejected');
    expect(store.getRun(started.id)).toMatchObject({ status: 'failed', agentProfile: 'second', error: expect.stringContaining('account no longer exists') });
    expect(store.getRun(started.id)?.steps.some((step) => step.profileId === 'default')).toBe(false);
  }, 40_000);

  it.each([
    { source: 'explicit account', recreate: false, startupFallback: undefined, error: 'account no longer exists' },
    { source: 'startup fallback', recreate: true, startupFallback: { from: 'claude · Primary', to: 'claude · Second' }, error: 'account was replaced' },
  ])('refuses to start a queued $source after restart if its account has changed', async ({ recreate, startupFallback, error }) => {
    registerAccounts(['second']);
    const dataDir = join(repoRoot, '.ai/cezar');
    const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 1 } });
    semaphore.register({ busySlots: () => 1, oldestQueuedAt: () => null, pump: () => {} });
    manager = new RunManager(store, repoRoot, { semaphore });
    const started = manager.startRun(workflow, {
      task: 'finish the task mock:done', runner: 'claude', agentProfile: 'second', agentProfileAddedAt: ACCOUNT_ADDED_AT,
      worktree: false, startupFallback,
    });
    expect(store.getRun(started.id)?.status).toBe('queued');
    manager.dispose();
    await store.flush();
    const { accounts: [original] } = await loadAgentAccounts();
    await mergeWriteAgentAccounts((accounts) => { accounts.accounts = []; });
    if (recreate) {
      await mergeWriteAgentAccounts((accounts) => {
        accounts.accounts.push({ ...original!, addedAt: '2026-10-22T00:00:00.000Z' });
      });
    }
    store = RunStore.open(dataDir, { keepLive: true });
    manager = new RunManager(store, repoRoot);
    await manager.recover();
    await until(() => settled(started.id), 'the unavailable account to be rejected');
    expect(store.getRun(started.id)).toMatchObject({
      status: 'failed', agentProfile: 'second', agentProfileAddedAt: ACCOUNT_ADDED_AT,
      error: expect.stringContaining(error),
    });
    expect(store.getRun(started.id)?.steps[0]?.profileId).toBeUndefined();
  }, 40_000);

  it('keeps the previous default resolution for legacy runs with a missing account ID', async () => {
    manager = new RunManager(store, repoRoot);
    const started = manager.startRun(workflow, {
      task: 'finish the legacy task mock:done', runner: 'claude', agentProfile: 'removed', worktree: false,
    });
    await until(() => settled(started.id), 'the legacy task to settle');
    expect(store.getRun(started.id)?.status).toBe('done');
    expect(store.getRun(started.id)?.steps[0]?.profileId).toBe('default');
  }, 40_000);

  it('binds a manually switched queued task to the newly selected account', async () => {
    registerAccounts(['second', 'third']);
    const addedAt = '2026-10-22T00:00:00.000Z';
    await mergeWriteAgentAccounts(({ accounts }) => { accounts.find(({ id }) => id === 'third')!.addedAt = addedAt; });
    let occupied = true;
    const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 1 } });
    semaphore.register({ busySlots: () => occupied ? 1 : 0, oldestQueuedAt: () => null, pump: () => {} });
    manager = new RunManager(store, repoRoot, { semaphore });
    const queued = manager.startRun(workflow, {
      task: 'finish the task mock:done', worktree: false, runner: 'claude', agentProfile: 'second', agentProfileAddedAt: ACCOUNT_ADDED_AT,
    });
    expect(manager.switchAgent(queued.id, {
      runner: 'claude', agentProfile: 'third', agentProfileAddedAt: addedAt, model: 'opus', changedBy: 'test',
    })).toHaveProperty('summary');
    occupied = false;
    await semaphore.release();
    await until(() => settled(queued.id), 'the switched task to settle');
    expect(store.getRun(queued.id)).toMatchObject({ status: 'done', agentProfile: 'third', agentProfileAddedAt: addedAt, model: 'opus' });
    expect(store.getRun(queued.id)?.steps[0]?.profileId).toBe('third');
  }, 40_000);

  it('returns a fallback successor to the native effort instead of carrying the previous choice', async () => {
    registerAccounts(['second']);
    await enable([{ provider: 'claude', profileId: 'second' }]);
    manager = new RunManager(store, repoRoot);
    const started = manager.startRun(workflow, { task: 'fix the bug mock:limit', worktree: false });
    // The dry run only drives Claude's exhaustion, so the Codex selection is seeded on the record.
    store.updateRun(started.id, { reasoningEffort: 'high' });
    await until(() => (store.getRun(started.id)?.fallbackEpisode?.current !== undefined), 'fallback to reserve its successor');
    const record = store.getRun(started.id);
    expect(record?.reasoningEffort).toBeUndefined();
    expect(record?.steps.find((step) => step.id === record.fallbackEpisode?.current?.stepId)?.reasoningEffort).toBeUndefined();
  }, 40_000);

  it('a handover onto antigravity carries the effort as the closest model variant, with a note', async () => {
    setAntigravityEffortCatalog({ get: async () => ({ runner: 'antigravity', source: 'live', stale: false, models: ['gemini-4-neon-low', 'gemini-4-neon-high'].map((id) => ({ id, label: id, description: '' })) }) });
    try {
      await enable([{ provider: 'antigravity', profileId: 'default', model: 'gemini-4-neon-high' }]);
      manager = new RunManager(store, repoRoot);
      const started = manager.startRun(workflow, { task: 'fix the bug mock:limit', worktree: false });
      store.updateRun(started.id, { reasoningEffort: 'medium' });
      await until(() => (store.getRun(started.id)?.fallbackEpisode?.current !== undefined), 'fallback to reserve its successor');
      expect(messages(started.id)).toContain('effort medium: no exact variant on antigravity, using gemini-4-neon-low');
      expect(messages(started.id).some((m) => m.includes('gemini-4-neon-low continues this task'))).toBe(true);
    } finally {
      setAntigravityEffortCatalog(undefined);
    }
  }, 40_000);

  it('re-checks fallback consent after the antigravity model lookup, and starts nothing once it is off', async () => {
    const policy = await enable([{ provider: 'antigravity', profileId: 'default', model: 'gemini-4-neon-high' }]);
    // The user switches fallback off while the model list is being read.
    setAntigravityEffortCatalog({
      get: async () => {
        await putAgentFallbackPolicy(repoRoot, { expectedRevision: policy.revision, expectedIncarnation: policy.incarnation, enabled: false, candidates: policy.candidates });
        return { runner: 'antigravity', source: 'live', stale: false, models: ['gemini-4-neon-low', 'gemini-4-neon-high'].map((id) => ({ id, label: id, description: '' })) };
      },
    });
    try {
      manager = new RunManager(store, repoRoot);
      const started = manager.startRun(workflow, { task: 'fix the bug mock:limit', worktree: false });
      store.updateRun(started.id, { reasoningEffort: 'medium' });
      await until(() => messages(started.id).some((m) => m.includes('automatic fallback was switched off before the next agent started')), 'admission to stop');
      expect(store.getRun(started.id)?.runner).not.toBe('antigravity');
      expect(messages(started.id).some((m) => m.includes('continues this task') || m.includes('no exact variant'))).toBe(false);
    } finally {
      setAntigravityEffortCatalog(undefined);
    }
  }, 40_000);

  it('uses the project checkout default and retains it across fallback after the trunk-based merge', async () => {
    registerAccounts(['second']);
    await enable([{ provider: 'claude', profileId: 'second' }]);
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    writeFileSync(join(repoRoot, '.ai/cezar/config.json'), JSON.stringify({ taskWorkspace: 'in-place', landing: 'manual' }));
    manager = new RunManager(store, repoRoot);
    const started = manager.startRun(workflow, { task: 'mock:limit' });
    await until(() => store.getRun(started.id)?.fallbackEpisode?.current !== undefined, 'checkout fallback reserved');
    const record = store.getRun(started.id)!;
    expect(record.worktree).toBe(false);
    expect(record.worktreePath).toBeUndefined();
    expect(record.agentProfile).toBe('second');
    expect(record.steps.some((step) => step.id === record.fallbackEpisode?.current?.stepId)).toBe(true);
    expect(record.landing).toBeUndefined();
    expect(store.listRuns()).toHaveLength(1);
    expect((await run('git', ['branch', '--show-current'], { cwd: repoRoot })).stdout.trim()).toBe('main');
  }, 40_000);

  it('stops with one clear reason when no configured agent can continue, and never returns to the starting agent', async () => {
    registerAccounts([]);
    // Listing the starting agent itself and a removed account: both must be skipped, not used.
    await enable([{ provider: 'claude', profileId: 'default' }, { provider: 'claude', profileId: 'removed' }]);
    manager = new RunManager(store, repoRoot);
    const states: string[] = [];
    store.on('run', (record) => states.push(record.status));
    const started = manager.startRun(workflow, { task: 'mock:limit', worktree: false });
    await until(() => messages(started.id).some((m) => m.startsWith('no fallback agent could continue')), 'exhaustion summary');
    const record = store.getRun(started.id);
    expect(record?.status).toBe('failed');
    expect(states.filter((status) => status === 'failed')).toHaveLength(1);
    expect(record?.autoResumeAt).toBeUndefined();
    expect(record?.steps.some((step) => step.id.startsWith('continue-'))).toBe(false);
    expect(messages(started.id)).toContain("fallback skipped claude · removed — account no longer exists");
    const summary = store.readEvents(started.id).find((e) => String(e.message ?? '').startsWith('no fallback agent could continue'));
    expect(summary?.tone).toBe('danger');
  }, 40_000);

  describe('a manager-started task falls back within the manager’s allowed accounts', () => {
    const startedByManager = { id: 'm1', name: 'Coding Manager' };

    it('moves to the next allowed account with capacity, with project fallback off, and records why', async () => {
      registerAccounts(['second']);
      manager = new RunManager(store, repoRoot);
      const started = manager.startRun(workflow, {
        task: 'fix the bug mock:limit', worktree: false, startedByManager,
        managerAgent: { note: 'Agent chosen by manager Coding Manager: claude · Default — default from manager settings', fallback: [{ provider: 'claude', profileId: 'second' }] },
      });
      expect(store.getRun(started.id)?.fallbackPolicy).toMatchObject({ enabled: true, source: 'manager' });
      await until(() => store.getRun(started.id)?.fallbackEpisode?.current !== undefined, 'manager fallback to reserve its successor');
      const record = store.getRun(started.id);
      expect(record?.agentProfile).toBe('second');
      expect(store.listRuns()).toHaveLength(1);
      expect(messages(started.id)).toContain('Agent chosen by manager Coding Manager: claude · Default — default from manager settings');
      expect(messages(started.id)).toContain('claude · Default reached its usage limit — claude · Second · auto model continues this task');
    }, 40_000);

    it('falls back within the workspace list for an automation run the workspace routed but did not start', async () => {
      registerAccounts(['second']);
      manager = new RunManager(store, repoRoot);
      const started = manager.startRun(workflow, {
        task: 'nightly check mock:limit', worktree: false,
        managerAgent: { managerId: 'm1', note: 'Agent chosen by workspace Demo: claude · Default', fallback: [{ provider: 'claude', profileId: 'second' }] },
      });
      expect(store.getRun(started.id)).toMatchObject({ fallbackPolicy: { enabled: true, source: 'manager', managerId: 'm1' } });
      expect(store.getRun(started.id)?.startedByManager).toBeUndefined();
      await until(() => store.getRun(started.id)?.fallbackEpisode?.current !== undefined, 'workspace fallback to reserve its successor');
      expect(store.getRun(started.id)?.agentProfile).toBe('second');
      expect(messages(started.id)).toContain('Agent chosen by workspace Demo: claude · Default');
    }, 40_000);

    it('keeps the reset-time auto-resume when every other allowed account is out of limits', async () => {
      registerAccounts(['second']);
      manager = new RunManager(store, repoRoot);
      // `second` is already waiting out its own limit.
      const first = manager.startRun(workflow, { task: 'mock:limit', worktree: false, agentProfile: 'second' });
      await until(() => store.getRun(first.id)?.autoResumeAt !== undefined, 'second account held');
      expect(manager.accountHolds().deadline.has('claude:second')).toBe(true);
      const started = manager.startRun(workflow, {
        task: 'mock:limit', worktree: false, startedByManager,
        managerAgent: { note: 'chosen', fallback: [{ provider: 'claude', profileId: 'second' }] },
      });
      await until(() => store.getRun(started.id)?.autoResumeAt !== undefined, 'auto-resume to arm');
      expect(store.getRun(started.id)?.fallbackEpisode).toBeUndefined();
      expect(store.getRun(started.id)?.status).toBe('failed');
    }, 40_000);

    it('keeps the reset-time auto-resume when the only other allowed account is signed out', async () => {
      registerAccounts(['second']);
      setFallbackProviderCheck(async (_provider, profileId) => (profileId === 'second' ? 'not signed in' : null));
      manager = new RunManager(store, repoRoot);
      const started = manager.startRun(workflow, {
        task: 'mock:limit', worktree: false, startedByManager,
        managerAgent: { note: 'chosen', fallback: [{ provider: 'claude', profileId: 'second' }] },
      });
      await until(() => store.getRun(started.id)?.autoResumeAt !== undefined, 'auto-resume to arm');
      const record = store.getRun(started.id);
      expect(record?.status).toBe('failed');
      expect(record?.agentProfile).toBeUndefined();
      expect(messages(started.id)).toContain('fallback skipped claude · Second — not signed in');
      expect(messages(started.id).some((m) => m.startsWith('no fallback agent could continue'))).toBe(false);
      expect(messages(started.id).some((m) => m.startsWith('usage limit reached — resuming automatically'))).toBe(true);
    }, 40_000);

    it('reports the account limit under the key the queue holds, named and automatic accounts alike', async () => {
      registerAccounts(['second']);
      manager = new RunManager(store, repoRoot);
      const named = manager.startRun(workflow, { task: 'mock:limit', worktree: false, agentProfile: 'second' });
      const automatic = manager.startRun(workflow, { task: 'mock:limit', worktree: false });
      await until(() => Boolean(store.getRun(named.id)?.autoResumeAt && store.getRun(automatic.id)?.autoResumeAt), 'both accounts held');
      const holds = () => manager!.accountHolds();
      const second = await managerAccountLimit(holds, 'claude', 'second', repoRoot);
      expect(second).toMatchObject({ account: 'second', label: 'Second' });
      expect(second.until).toBe(holds().deadlines?.get('claude:second'));
      expect(second.until).toBeGreaterThan(Date.now());
      const discovered = await managerAccountLimit(holds, 'claude', undefined, repoRoot);
      expect(discovered).toMatchObject({ account: 'default', label: 'default account' });
      expect(discovered.until).toBeGreaterThan(Date.now());
      expect(await managerAccountLimit(holds, 'codex', undefined, repoRoot)).not.toHaveProperty('until');
    }, 40_000);

    const managerTask = (fallback: Array<{ provider: 'claude' | 'opencode'; profileId: string; model?: string }>, task = 'mock:limit') => manager!.startRun(workflow, {
      task, worktree: false, startedByManager, managerAgent: { note: 'chosen', fallback },
    });
    const resumesAtReset = async (id: string) => {
      await until(() => store.getRun(id)?.autoResumeAt !== undefined, 'auto-resume to arm');
      expect(store.getRun(id)?.status).toBe('failed');
      expect(store.getRun(id)?.agentProfile).toBeUndefined();
      expect(messages(id).some((m) => m.startsWith('no fallback agent could continue'))).toBe(false);
    };

    it('keeps the reset-time auto-resume when the only other allowed account was deleted', async () => {
      registerAccounts([]);
      manager = new RunManager(store, repoRoot);
      const started = managerTask([{ provider: 'claude', profileId: 'default' }, { provider: 'claude', profileId: 'removed' }]);
      await resumesAtReset(started.id);
      // The removed account was never started on: no continuation, and the run still names no account.
      const record = store.getRun(started.id)!;
      expect(record.steps.some((step) => step.id.startsWith('continue-'))).toBe(false);
      expect(record.fallbackEpisode?.current).toBeUndefined();
      expect(messages(started.id).some((m) => m.includes('· removed') && m.includes('continues this task'))).toBe(false);
    }, 40_000);

    it('a list holding only the task’s own account waits for the reset, never claims a fallback', async () => {
      manager = new RunManager(store, repoRoot);
      const started = managerTask([{ provider: 'claude', profileId: 'default' }]);
      await resumesAtReset(started.id);
      expect(store.getRun(started.id)?.fallbackEpisode).toBeUndefined();
    }, 40_000);

    it('keeps the reset-time auto-resume when the only other allowed account is on a disabled provider', async () => {
      writeFileSync(join(cezarHomeDir(), 'config.json'), JSON.stringify({ disabledProviders: ['opencode'] }));
      try {
        manager = new RunManager(store, repoRoot);
        const started = managerTask([{ provider: 'opencode', profileId: 'default' }]);
        await resumesAtReset(started.id);
        expect(messages(started.id)).toContain('fallback skipped opencode · Default — provider is disabled in Settings');
      } finally {
        rmSync(join(cezarHomeDir(), 'config.json'), { force: true });
      }
    }, 40_000);

    it('a same-runner fallback keeps the model the manager asked for', async () => {
      registerAccounts(['second']);
      manager = new RunManager(store, repoRoot);
      const started = managerTask([{ provider: 'claude', profileId: 'second', model: 'opus' }], 'fix the bug mock:limit');
      await until(() => store.getRun(started.id)?.fallbackEpisode?.current !== undefined, 'successor reserved');
      expect(store.getRun(started.id)).toMatchObject({ agentProfile: 'second', model: 'opus' });
      expect(messages(started.id)).toContain('claude · Default reached its usage limit — claude · Second · opus continues this task');
    }, 40_000);

    it('is withdrawn when the manager is deleted after the task started', async () => {
      registerAccounts(['second']);
      setManagerTaskAccountsLookup(() => null);
      manager = new RunManager(store, repoRoot);
      await resumesAtReset(managerTask([{ provider: 'claude', profileId: 'second' }]).id);
    }, 40_000);

    it('skips an account the manager removed from its list after the task started', async () => {
      registerAccounts(['second']);
      setManagerTaskAccountsLookup((id) => (id === 'm1' ? [{ runner: 'claude', agentProfile: 'default' }] : null));
      manager = new RunManager(store, repoRoot);
      const started = managerTask([{ provider: 'claude', profileId: 'second' }]);
      await resumesAtReset(started.id);
      // The pre-check already sees the current list, so fallback never claims the failure.
      expect(store.getRun(started.id)?.fallbackEpisode).toBeUndefined();
    }, 40_000);

    it('a bare { runner } left in the list is the default account only, so a removed named account is not a target', async () => {
      registerAccounts(['second']);
      setManagerTaskAccountsLookup(() => [{ runner: 'claude' }]);
      manager = new RunManager(store, repoRoot);
      const started = managerTask([{ provider: 'claude', profileId: 'second' }]);
      await resumesAtReset(started.id);
      expect(store.getRun(started.id)?.fallbackEpisode).toBeUndefined();
    }, 40_000);

    it('still falls back while the account is in the manager’s current list', async () => {
      registerAccounts(['second']);
      setManagerTaskAccountsLookup(() => [{ runner: 'claude', agentProfile: 'default' }, { runner: 'claude', agentProfile: 'second' }]);
      manager = new RunManager(store, repoRoot);
      const started = managerTask([{ provider: 'claude', profileId: 'second' }]);
      await until(() => store.getRun(started.id)?.fallbackEpisode?.current !== undefined, 'successor reserved');
      expect(store.getRun(started.id)?.agentProfile).toBe('second');
    }, 40_000);

    it('a dispatched child of a workspace-routed automation run keeps the workspace policy', async () => {
      registerAccounts(['second']);
      await enable([{ provider: 'claude', profileId: 'second' }]);
      manager = new RunManager(store, repoRoot);
      const parent = manager.startRun(workflow, {
        task: 'mock:monitoring waiting on my tasks',
        managerAgent: { managerId: 'm1', note: 'chosen', fallback: [{ provider: 'claude', profileId: 'second' }] },
      });
      expect(store.getRun(parent.id)?.startedByManager).toBeUndefined();
      store.updateRun(parent.id, { dispatch: { rootRunId: parent.id } });
      await until(() => store.getRun(parent.id)?.activity === 'monitoring', 'parent parked');
      const child = manager.dispatch(parent.id, { objective: 'mock:done child' });
      if ('refused' in child) throw new Error(child.refused);
      expect(store.getRun(child.id)?.fallbackPolicy).toEqual(store.getRun(parent.id)?.fallbackPolicy);
      expect(store.getRun(child.id)?.fallbackPolicy).toMatchObject({ source: 'manager', managerId: 'm1', enabled: true });
    }, 40_000);

    it.each([
      { modelExplicit: undefined, expected: 'opus' },
      { modelExplicit: true, expected: 'opus' },
      { modelExplicit: false, expected: 'sonnet' },
    ])('a mid-run handover takes the live row model only when the model was not explicit ($modelExplicit)', async ({ modelExplicit, expected }) => {
      registerAccounts(['second']);
      setManagerTaskAccountsLookup(() => [{ runner: 'claude', agentProfile: 'default' }, { runner: 'claude', agentProfile: 'second', model: 'sonnet' }]);
      manager = new RunManager(store, repoRoot);
      const started = manager.startRun(workflow, {
        task: 'fix the bug mock:limit', worktree: false, model: 'opus', startedByManager,
        managerAgent: { note: 'chosen', fallback: [{ provider: 'claude', profileId: 'second', model: 'opus' }], ...(modelExplicit !== undefined ? { modelExplicit } : {}) },
      });
      await until(() => store.getRun(started.id)?.fallbackEpisode?.current !== undefined, 'successor reserved');
      expect(store.getRun(started.id)).toMatchObject({ agentProfile: 'second', model: expected });
    }, 40_000);

    it('a dispatched child keeps the manager policy, never the project one', async () => {
      registerAccounts(['second']);
      await enable([{ provider: 'claude', profileId: 'second' }]);
      manager = new RunManager(store, repoRoot);
      for (const fallback of [[{ provider: 'claude' as const, profileId: 'second' }], []]) {
        const parent = manager.startRun(workflow, { task: 'mock:monitoring waiting on my tasks', startedByManager, managerAgent: { note: 'chosen', fallback } });
        store.updateRun(parent.id, { dispatch: { rootRunId: parent.id } });
        await until(() => store.getRun(parent.id)?.activity === 'monitoring', 'parent parked');
        const child = manager.dispatch(parent.id, { objective: 'mock:done child' });
        if ('refused' in child) throw new Error(child.refused);
        const policy = store.getRun(child.id)?.fallbackPolicy;
        expect(policy).toEqual(store.getRun(parent.id)?.fallbackPolicy);
        expect(policy).toMatchObject({ source: 'manager', managerId: 'm1', enabled: fallback.length > 0 });
      }
    }, 40_000);

    it('a dispatched child with its own model keeps it on a same-runner fallback, not the parent’s', async () => {
      registerAccounts(['second']);
      manager = new RunManager(store, repoRoot);
      const parent = manager.startRun(workflow, {
        task: 'mock:monitoring waiting on my tasks', model: 'opus', startedByManager,
        managerAgent: { note: 'chosen', fallback: [{ provider: 'claude', profileId: 'second', model: 'opus' }] },
      });
      store.updateRun(parent.id, { dispatch: { rootRunId: parent.id } });
      await until(() => store.getRun(parent.id)?.activity === 'monitoring', 'parent parked');
      const own = manager.dispatch(parent.id, { objective: 'mock:done child', model: 'sonnet' });
      if ('refused' in own) throw new Error(own.refused);
      expect(store.getRun(own.id)?.fallbackPolicy?.candidates).toEqual([{ provider: 'claude', profileId: 'second', model: 'sonnet' }]);
      // A child that names no model inherits the parent's on the same runner, and its fallback with it.
      const inherited = manager.dispatch(parent.id, { objective: 'mock:done child two' });
      if ('refused' in inherited) throw new Error(inherited.refused);
      expect(store.getRun(inherited.id)?.model).toBe('opus');
      expect(store.getRun(inherited.id)?.fallbackPolicy?.candidates).toEqual([{ provider: 'claude', profileId: 'second', model: 'opus' }]);
    }, 40_000);

    it('a child on another listed account falls back to the parent’s account, never to itself', async () => {
      registerAccounts(['second']);
      manager = new RunManager(store, repoRoot);
      const parent = manager.startRun(workflow, {
        task: 'mock:monitoring waiting on my tasks', startedByManager,
        managerAgent: { note: 'chosen', fallback: [{ provider: 'claude', profileId: 'default' }, { provider: 'claude', profileId: 'second' }] },
      });
      store.updateRun(parent.id, { dispatch: { rootRunId: parent.id } });
      await until(() => store.getRun(parent.id)?.activity === 'monitoring', 'parent parked');
      const child = manager.dispatch(parent.id, { objective: 'fix the bug mock:limit', account: 'second' });
      if ('refused' in child) throw new Error(child.refused);
      await until(() => store.getRun(child.id)?.fallbackEpisode?.current !== undefined, 'child successor reserved');
      expect(store.getRun(child.id)?.agentProfile).toBe('default');
      expect(store.getRun(child.id)?.fallbackEpisode?.attempted).toEqual(['claude:second', 'claude:default']);
      expect(messages(child.id)).toContain('claude · Second reached its usage limit — claude · Default · auto model continues this task');
      // The manager list holds the child's own account; skipping it is expected, so no note says so.
      expect(messages(child.id).some((m) => m.includes('it is the agent that just reached its limit'))).toBe(false);
    }, 40_000);

    it('a child’s copy: its own model on its runner, the engine-checked model on another runner', async () => {
      manager = new RunManager(store, repoRoot);
      const parent = manager.startRun(workflow, {
        task: 'mock:monitoring waiting on my tasks', model: 'opus', startedByManager,
        managerAgent: { note: 'chosen', fallback: [
          { provider: 'claude', profileId: 'default', model: 'opus' },
          { provider: 'codex', profileId: 'default', model: 'gpt-5.1-codex' },
          { provider: 'opencode', profileId: 'default' },
        ] },
      });
      store.updateRun(parent.id, { dispatch: { rootRunId: parent.id } });
      await until(() => store.getRun(parent.id)?.activity === 'monitoring', 'parent parked');
      const child = manager.dispatch(parent.id, { objective: 'mock:done child', model: 'sonnet' });
      if ('refused' in child) throw new Error(child.refused);
      expect(store.getRun(child.id)?.fallbackPolicy?.candidates).toEqual([
        { provider: 'claude', profileId: 'default', model: 'sonnet' },
        { provider: 'codex', profileId: 'default', model: 'gpt-5.1-codex' },
        { provider: 'opencode', profileId: 'default' },
      ]);
    }, 40_000);

    it('a child on another runner than its parent: the parent’s model stays on parent-runner entries, the child’s on its own', async () => {
      manager = new RunManager(store, repoRoot);
      const parent = manager.startRun(workflow, {
        task: 'mock:monitoring waiting on my tasks', model: 'opus', startedByManager,
        managerAgent: { note: 'chosen', fallback: [
          { provider: 'claude', profileId: 'default', model: 'opus' },
          { provider: 'codex', profileId: 'default' },
          { provider: 'codex', profileId: 'team', model: 'gpt-5.1-codex' },
        ] },
      });
      store.updateRun(parent.id, { dispatch: { rootRunId: parent.id } });
      await until(() => store.getRun(parent.id)?.activity === 'monitoring', 'parent parked');
      const child = manager.dispatch(parent.id, { objective: 'mock:done child', runner: 'codex', model: 'gpt-5.1-codex-mini' });
      if ('refused' in child) throw new Error(child.refused);
      expect(store.getRun(child.id)).toMatchObject({ runner: 'codex', model: 'gpt-5.1-codex-mini' });
      expect(store.getRun(child.id)?.fallbackPolicy?.candidates).toEqual([
        { provider: 'claude', profileId: 'default', model: 'opus' },
        { provider: 'codex', profileId: 'default', model: 'gpt-5.1-codex-mini' },
        { provider: 'codex', profileId: 'team', model: 'gpt-5.1-codex-mini' },
      ]);
    }, 40_000);

    it('the limit a manager sees is the semaphore’s merged deadline under the queue’s own key', async () => {
      registerAccounts(['second']);
      const semaphore = new WorkspaceSemaphore();
      manager = new RunManager(store, repoRoot, { semaphore });
      const named = manager.startRun(workflow, { task: 'mock:limit', worktree: false, agentProfile: 'second' });
      await until(() => store.getRun(named.id)?.autoResumeAt !== undefined, 'second held');
      const own = manager.accountHolds().deadlines!.get('claude:second')!;
      expect((await managerAccountLimit(() => semaphore.accountHolds(), 'claude', 'second', repoRoot)).until).toBe(own);
      // Another project holding the same account resets sooner: the earliest reset wins.
      const sooner = Date.now() + 60_000;
      const off = semaphore.register({
        busy: () => 0, pump: async () => undefined, oldestQueuedAt: () => null,
        accountHolds: () => ({ deadline: new Set(['claude:second']), inFlight: new Set(), deadlines: new Map([['claude:second', sooner]]) }),
      } as unknown as Parameters<WorkspaceSemaphore['register']>[0]);
      expect((await managerAccountLimit(() => semaphore.accountHolds(), 'claude', 'second', repoRoot)).until).toBe(sooner);
      off();
      expect((await managerAccountLimit(() => semaphore.accountHolds(), 'claude', 'second', repoRoot)).until).toBe(own);
    }, 40_000);

    it('an empty allowed remainder never falls back outside the list, even with project fallback on', async () => {
      registerAccounts(['second']);
      await enable([{ provider: 'claude', profileId: 'second' }]);
      manager = new RunManager(store, repoRoot);
      const started = manager.startRun(workflow, { task: 'mock:limit', worktree: false, startedByManager, managerAgent: { note: 'chosen', fallback: [] } });
      expect(store.getRun(started.id)?.fallbackPolicy).toMatchObject({ enabled: false, source: 'manager', managerId: 'm1' });
      await until(() => store.getRun(started.id)?.autoResumeAt !== undefined, 'auto-resume to arm');
      expect(store.getRun(started.id)?.agentProfile).toBeUndefined();
    }, 40_000);
  });

  it('leaves the zero-config path untouched: no policy means the reset-time auto-resume, exactly as before', async () => {
    manager = new RunManager(store, repoRoot);
    const started = manager.startRun(workflow, { task: 'mock:limit', worktree: false });
    await until(() => settled(started.id), 'run to fail');
    await until(() => store.getRun(started.id)?.autoResumeAt !== undefined, 'auto-resume to arm');
    expect(store.getRun(started.id)?.fallbackEpisode).toBeUndefined();
    expect(store.getRun(started.id)?.fallbackPolicy).toBeUndefined();
  }, 40_000);

  it('keeps graph workflows on the reset-time auto-resume even with fallback enabled', async () => {
    registerAccounts(['second']);
    await enable([{ provider: 'claude', profileId: 'second' }]);
    manager = new RunManager(store, repoRoot);
    const { getAgentFallbackPolicy } = await import('../workspace/agent-fallback.ts');
    const graphRun = store.createRun({ title: 'g', workflow: 'graph', task: 't', runner: 'claude', steps: [{ id: 'work', name: 'Work', kind: 'agent' }] });
    store.updateRun(graphRun.id, {
      status: 'failed',
      error: 'Claude AI usage limit reached|' + String(Math.floor(Date.now() / 1000) + 3600),
      fallbackPolicy: await getAgentFallbackPolicy(repoRoot),
      workflowDef: { name: 'graph', source: 'built-in', steps: [{ id: 'work', name: 'Work', prompt: '{{task}}' }], graph: { start: 'work', nodes: { work: { step: 'work' } } } } as unknown as WorkflowDef,
    });
    store.updateStep(graphRun.id, 'work', { status: 'failed', sessionId: 'sess-1' });
    (manager as unknown as { scheduleAutoResumeIfLimited(id: string): void }).scheduleAutoResumeIfLimited(graphRun.id);
    expect(store.getRun(graphRun.id)?.fallbackEpisode).toBeUndefined();
    expect(store.getRun(graphRun.id)?.autoResumeAt).toBeDefined();
  }, 40_000);

  it('does not switch providers on a transient rate limit', async () => {
    registerAccounts(['second']);
    await enable([{ provider: 'claude', profileId: 'second' }]);
    manager = new RunManager(store, repoRoot);
    const record = store.createRun({ title: 't', workflow: 'quick-task', task: 't', runner: 'claude', steps: [{ id: 'work', name: 'Work', kind: 'agent' }] });
    const snapshot = await import('../workspace/agent-fallback.ts').then((m) => m.getAgentFallbackPolicy(repoRoot));
    store.updateRun(record.id, { status: 'failed', error: 'rate_limit_error: exceeded your per-minute rate limit', fallbackPolicy: snapshot, workflowDef: workflow });
    store.updateStep(record.id, 'work', { status: 'failed', sessionId: 'sess-1' });
    (manager as unknown as { scheduleAutoResumeIfLimited(id: string): void }).scheduleAutoResumeIfLimited(record.id);
    expect(store.getRun(record.id)?.fallbackEpisode).toBeUndefined();
    expect(store.getRun(record.id)?.runner).toBe('claude');
  });

  it('a run created before the policy existed never picks it up later', async () => {
    manager = new RunManager(store, repoRoot);
    const record = store.createRun({ title: 't', workflow: 'quick-task', task: 't', runner: 'claude', steps: [{ id: 'work', name: 'Work', kind: 'agent' }] });
    registerAccounts(['second']);
    await enable([{ provider: 'claude', profileId: 'second' }]);
    store.updateRun(record.id, { status: 'failed', error: 'Claude AI usage limit reached|' + String(Math.floor(Date.now() / 1000) + 3600), workflowDef: workflow });
    store.updateStep(record.id, 'work', { status: 'failed', sessionId: 'sess-1' });
    (manager as unknown as { scheduleAutoResumeIfLimited(id: string): void }).scheduleAutoResumeIfLimited(record.id);
    expect(store.getRun(record.id)?.fallbackEpisode).toBeUndefined();
    expect(store.getRun(record.id)?.autoResumeAt).toBeDefined();
  });

  it('re-queues a reserved sessionless successor after a restart instead of restarting the workflow', async () => {
    const record = store.createRun({ title: 't', workflow: 'quick-task', task: 't', runner: 'claude', steps: [{ id: 'work', name: 'Work', kind: 'agent' }] });
    store.addStep(record.id, { id: 'continue-1', name: 'Continue', kind: 'agent' });
    store.updateStep(record.id, 'work', { status: 'failed' });
    store.updateRun(record.id, {
      status: 'queued',
      workflowDef: workflow,
      fallbackEpisode: { attempted: ['codex:default', 'claude:default'], current: { key: 'claude:default', stepId: 'continue-1' } },
    });
    manager = new RunManager(store, repoRoot);
    await manager.recover();
    expect(messages(record.id).some((m) => m.endsWith('interrupted continuation re-queued'))).toBe(true);
    expect(store.getRun(record.id)?.steps.map((step) => step.id)).toEqual(['work', 'continue-1']);
  }, 40_000);

  const LIMIT = () => 'Claude AI usage limit reached|' + String(Math.floor(Date.now() / 1000) + 3600);
  const decide = (id: string) =>
    (manager as unknown as { scheduleAutoResumeIfLimited(id: string): void }).scheduleAutoResumeIfLimited(id);
  async function failedRun(patch: Record<string, unknown>, step: Record<string, unknown> = {}) {
    const { getAgentFallbackPolicy } = await import('../workspace/agent-fallback.ts');
    const record = store.createRun({ title: 't', workflow: 'quick-task', task: 't', runner: 'claude', steps: [{ id: 'work', name: 'Work', kind: 'agent' }] });
    store.updateRun(record.id, { status: 'failed', error: LIMIT(), workflowDef: workflow, fallbackPolicy: await getAgentFallbackPolicy(repoRoot), ...patch });
    store.updateStep(record.id, 'work', { status: 'failed', sessionId: 'sess-1', ...step });
    return record.id;
  }

  it("switches on Claude's everyday session-limit message", async () => {
    registerAccounts(['second']);
    await enable([{ provider: 'claude', profileId: 'second' }]);
    manager = new RunManager(store, repoRoot);
    const id = await failedRun({ error: "You've hit your session limit · resets 3:10pm (UTC)" });
    decide(id);
    await until(() => store.getRun(id)?.fallbackEpisode?.current !== undefined, 'successor reserved');
    expect(store.getRun(id)?.agentProfile).toBe('second');
  }, 40_000);

  it('moves to the next agent when a successor fails before doing anything, even with its session id pinned', async () => {
    registerAccounts(['second', 'third']);
    await enable([{ provider: 'claude', profileId: 'second' }, { provider: 'claude', profileId: 'third' }]);
    manager = new RunManager(store, repoRoot);
    const id = await failedRun({ error: 'Claude account "Second" is not signed in.' });
    store.addStep(id, { id: 'continue-1', name: 'Continue', kind: 'agent' });
    store.updateStep(id, 'continue-1', { status: 'failed', sessionId: 'pinned-up-front', backend: 'claude', profileId: 'second' });
    store.updateRun(id, {
      runner: 'claude', agentProfile: 'second',
      fallbackEpisode: { attempted: ['claude:default', 'claude:second'], current: { key: 'claude:second', stepId: 'continue-1' } },
    });
    decide(id);
    await until(() => store.getRun(id)?.agentProfile === 'third', 'third account takes over');
    expect(messages(id).some((m) => m.startsWith('claude · Second could not start'))).toBe(true);
  }, 40_000);

  it('a successor whose login is rejected stays with fallback instead of parking for a reconnect', async () => {
    registerAccounts(['second', 'third']);
    await enable([{ provider: 'claude', profileId: 'second' }, { provider: 'claude', profileId: 'third' }]);
    manager = new RunManager(store, repoRoot);
    const id = await failedRun({ status: 'running', error: undefined });
    store.addStep(id, { id: 'continue-1', name: 'Continue', kind: 'agent' });
    store.updateStep(id, 'continue-1', { status: 'failed', sessionId: 'pinned-up-front', backend: 'claude', profileId: 'second' });
    store.updateRun(id, {
      runner: 'claude', agentProfile: 'second',
      fallbackEpisode: { attempted: ['claude:default', 'claude:second'], current: { key: 'claude:second', stepId: 'continue-1' } },
    });
    const parked = (manager as unknown as { publishRunFailure(id: string, patch: object): boolean }).publishRunFailure(id, {
      status: 'failed', error: 'Failed to authenticate. API Error: 401 OAuth access token has been revoked.',
    });
    expect(parked).toBe(false);
    expect(store.getRun(id)).toMatchObject({ status: 'queued', fallbackEpisode: { pending: true } });
    expect(store.getRun(id)?.parked).toBeUndefined();
  }, 40_000);

  it('skips a provider the user disabled in Settings instead of sending it the task', async () => {
    writeFileSync(join(cezarHomeDir(), 'config.json'), JSON.stringify({ disabledProviders: ['opencode'] }));
    await enable([{ provider: 'opencode', profileId: 'default' }]);
    manager = new RunManager(store, repoRoot);
    const id = await failedRun({});
    decide(id);
    await until(() => messages(id).some((m) => m.startsWith('no fallback agent could continue')), 'exhaustion');
    expect(messages(id)).toContain('fallback skipped opencode · Default — provider is disabled in Settings');
    expect(store.getRun(id)?.runner).toBe('claude');
    rmSync(join(cezarHomeDir(), 'config.json'), { force: true });
  }, 40_000);

  it('identifies the starting agent by the account that actually ran, not the run-level override', async () => {
    registerAccounts(['second']);
    await enable([{ provider: 'claude', profileId: 'second' }, { provider: 'claude', profileId: 'default' }]);
    manager = new RunManager(store, repoRoot);
    // The project selected `second`; the run itself records no override.
    const id = await failedRun({}, { backend: 'claude', profileId: 'second' });
    decide(id);
    await until(() => store.getRun(id)?.fallbackEpisode?.current !== undefined, 'successor reserved');
    expect(store.getRun(id)?.fallbackEpisode?.attempted).toEqual(['claude:second', 'claude:default']);
    expect(store.getRun(id)?.usageLimitHolds?.map((hold) => hold.account)).toEqual(['claude:second']);
    expect(messages(id)).toContain('fallback skipped claude · Second — it is the agent that just reached its limit');
  }, 40_000);

  it('does not launch a successor after the manager is disposed during admission', async () => {
    registerAccounts(['second']);
    await enable([{ provider: 'claude', profileId: 'second' }]);
    manager = new RunManager(store, repoRoot);
    const id = await failedRun({});
    decide(id);
    manager.dispose();
    await until(() => !(manager as unknown as { fallbackPending: Set<string> }).fallbackPending.has(id), 'admission exits');
    expect(store.getRun(id)?.status).toBe('queued');
    expect(store.getRun(id)?.fallbackEpisode?.pending).toBe(true);
    expect(store.getRun(id)?.steps).toHaveLength(1);
  });

  it('does not treat a successor failure after tool use as a failure to start', async () => {
    registerAccounts(['second', 'third']);
    await enable([{ provider: 'claude', profileId: 'third' }]);
    manager = new RunManager(store, repoRoot);
    const id = await failedRun({ error: 'command failed' });
    store.addStep(id, { id: 'continue-1', name: 'Continue', kind: 'agent' });
    store.updateStep(id, 'continue-1', { status: 'failed', sessionId: 's', backend: 'claude', profileId: 'second' });
    store.updateRun(id, { fallbackEpisode: { attempted: ['claude:default', 'claude:second'], current: { key: 'claude:second', stepId: 'continue-1' } } });
    store.appendEvent(id, { type: 'tool', stepId: 'continue-1', name: 'Bash' });
    decide(id);
    expect(store.getRun(id)?.steps).toHaveLength(2);
    expect((manager as unknown as { fallbackPending: Set<string> }).fallbackPending.has(id)).toBe(false);
  });

  it('skips a named account removed while its successor was queued, without using the default login', async () => {
    registerAccounts(['third']);
    await enable([{ provider: 'claude', profileId: 'second' }, { provider: 'claude', profileId: 'third' }]);
    const id = await failedRun({});
    store.addStep(id, { id: 'continue-1', name: 'Continue', kind: 'agent' });
    store.updateRun(id, {
      status: 'queued', agentProfile: 'second',
      fallbackEpisode: { attempted: ['claude:default', 'claude:second'], current: { key: 'claude:second', stepId: 'continue-1' } },
    });
    manager = new RunManager(store, repoRoot);
    await manager.recover();
    await until(() => store.getRun(id)?.agentProfile === 'third', 'removed account skipped at spawn');
    expect(store.getRun(id)?.steps.find((step) => step.id === 'continue-1')?.error).toBe('fallback account no longer exists');
    expect(messages(id).some((message) => message.includes('could not start'))).toBe(true);
  }, 40_000);

  it('keeps a revoked pending selection stopped across repeated recovery', async () => {
    registerAccounts(['second']);
    const policy = await enable([{ provider: 'claude', profileId: 'second' }]);
    const id = await failedRun({ status: 'queued', fallbackEpisode: { pending: true, attempted: ['claude:default'] } });
    await putAgentFallbackPolicy(repoRoot, { expectedRevision: policy.revision, expectedIncarnation: policy.incarnation, enabled: false, candidates: policy.candidates });
    manager = new RunManager(store, repoRoot);
    await manager.recover();
    expect(store.getRun(id)?.status).toBe('failed');
    expect(store.getRun(id)?.autoResumeAt).toBeUndefined();
    manager.dispose();
    manager = new RunManager(store, repoRoot);
    await manager.recover();
    expect(store.getRun(id)?.autoResumeAt).toBeUndefined();
  });

  it('preserves ordinary reset-time resume when consent was revoked before a later failure', async () => {
    registerAccounts(['second']);
    const policy = await enable([{ provider: 'claude', profileId: 'second' }]);
    const id = await failedRun({});
    await putAgentFallbackPolicy(repoRoot, { expectedRevision: policy.revision, expectedIncarnation: policy.incarnation, enabled: false, candidates: policy.candidates });
    manager = new RunManager(store, repoRoot);
    decide(id);
    expect(store.getRun(id)?.autoResumeAt).toBeDefined();
    expect(store.getRun(id)?.fallbackEpisode).toBeUndefined();
  });

  it('retains exhausted-account holds after deleting the completed task and restarting', async () => {
    const untilAt = Date.now() + 3600000;
    const id = await failedRun({ status: 'done', runner: 'codex', error: undefined, usageLimitHolds: [{ account: 'claude:default', until: new Date(untilAt).toISOString() }] });
    manager = new RunManager(store, repoRoot);
    expect(manager.accountHolds().deadline.has('claude:default')).toBe(true);
    expect(manager.accountHolds().deadlines?.get('claude:default')).toBe(untilAt);
    store.deleteRun(id);
    expect(manager.accountHolds().deadline.has('claude:default')).toBe(true);
    expect(manager.accountHolds().deadlines?.get('claude:default')).toBe(untilAt);
    manager.dispose();
    manager = new RunManager(store, repoRoot);
    expect(manager.accountHolds().deadline.has('claude:default')).toBe(true);
    expect(manager.accountHolds().deadlines?.get('claude:default')).toBe(untilAt);
    expect(manager.accountHolds(untilAt + 1).deadline.has('claude:default')).toBe(false);
  });

  it('restores the expiry wakeup after the source task was deleted', async () => {
    const id = await failedRun({ status: 'done', error: undefined, usageLimitHolds: [{ account: 'claude:default', until: new Date(Date.now() + 10000).toISOString() }] });
    manager = new RunManager(store, repoRoot);
    store.deleteRun(id);
    manager.dispose();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      manager = new RunManager(store, repoRoot);
      const pump = vi.spyOn(manager as unknown as { pump(): Promise<void> }, 'pump').mockResolvedValue(undefined);
      vi.advanceTimersByTime(12000);
      expect(pump).toHaveBeenCalledTimes(1);
      expect(manager.accountHolds().deadline.has('claude:default')).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it.each(['revoke', 'dispose'] as const)('refuses fallback launch after %s during environment preparation', async (action) => {
    registerAccounts(['second']);
    const policy = await enable([{ provider: 'claude', profileId: 'second' }]);
    manager = new RunManager(store, repoRoot);
    let captured: { sessionEverOpened?: boolean } | undefined;
    let completed = false;
    const internal = manager as any;
    const originalContinuation = internal.runContinuation.bind(manager);
    vi.spyOn(internal, 'runContinuation').mockImplementation(async (...args) => {
      try { return await originalContinuation(...args); }
      finally { completed = true; }
    });
    const originalEnv = internal.agentEnvForStep.bind(manager);
    let id: string;
    vi.spyOn(internal, 'agentEnvForStep').mockImplementation(async (...args) => {
      const result = await originalEnv(...args);
      captured = internal.active.get(id);
      if (action === 'dispose') manager!.dispose();
      else await putAgentFallbackPolicy(repoRoot, {
        expectedRevision: policy.revision, expectedIncarnation: policy.incarnation,
        enabled: false, candidates: policy.candidates,
      });
      return result;
    });
    id = await failedRun({});
    decide(id);
    await until(() => completed || captured?.sessionEverOpened === true, 'continuation preparation settled');
    expect(captured).toBeDefined();
    expect(captured!.sessionEverOpened ?? false).toBe(false);
    if (action === 'revoke') {
      expect(store.getRun(id)?.status).toBe('failed');
      expect(store.getRun(id)?.error).toContain('switched off');
      expect(store.getRun(id)?.autoResumeAt).toBeUndefined();
    }
  }, 40_000);

  it('recovers a queued selection without restarting the original workflow', async () => {
    registerAccounts(['second']);
    await enable([{ provider: 'claude', profileId: 'second' }]);
    const id = await failedRun({ status: 'queued', fallbackEpisode: { pending: true, attempted: ['claude:default'] } });
    manager = new RunManager(store, repoRoot);
    await manager.recover();
    await until(() => store.getRun(id)?.agentProfile === 'second', 'queued selection recovers');
    expect(store.getRun(id)?.steps.map((step) => step.id)).toEqual(['work', 'continue-1']);
    expect(store.getRun(id)?.steps[0]?.status).toBe('failed');
    expect(store.getRun(id)?.fallbackEpisode?.pending).toBeUndefined();
  });

  it.each(['cancel', 'disable'] as const)('honours %s while the provider check is pending', async (action) => {
    registerAccounts(['second']);
    const policy = await enable([{ provider: 'claude', profileId: 'second' }]);
    manager = new RunManager(store, repoRoot);
    let release!: (value: string | null) => void;
    const gate = new Promise<string | null>((resolve) => { release = resolve; });
    const check = vi.spyOn(manager as unknown as { fallbackProviderRefusal(): Promise<string | null> }, 'fallbackProviderRefusal').mockReturnValue(gate);
    const id = await failedRun({});
    decide(id);
    await until(() => check.mock.calls.length > 0, 'provider check starts');
    expect(store.getRun(id)?.status).toBe('queued');
    expect(manager.isActive(id)).toBe(true);
    await manager.rescueStalledQueue();
    expect(store.getRun(id)?.steps).toHaveLength(1);
    expect(check).toHaveBeenCalledTimes(1);
    if (action === 'cancel') expect(manager.cancel(id)).toBe(true);
    else await putAgentFallbackPolicy(repoRoot, { expectedRevision: policy.revision, expectedIncarnation: policy.incarnation, enabled: false, candidates: policy.candidates });
    release(null);
    await until(() => !(manager as unknown as { fallbackPending: Set<string> }).fallbackPending.has(id), 'selection settles');
    expect(store.getRun(id)?.status).toBe(action === 'cancel' ? 'cancelled' : 'failed');
    expect(store.getRun(id)?.steps).toHaveLength(1);
    expect(store.getRun(id)?.fallbackEpisode?.pending).toBeUndefined();
  });

  it('settles an unexpected admission error instead of remaining queued', async () => {
    registerAccounts(['second']);
    await enable([{ provider: 'claude', profileId: 'second' }]);
    manager = new RunManager(store, repoRoot);
    vi.spyOn(manager as unknown as { fallbackProviderRefusal(): Promise<string | null> }, 'fallbackProviderRefusal').mockRejectedValue(new Error('probe failed'));
    const id = await failedRun({});
    decide(id);
    await until(() => store.getRun(id)?.fallbackEpisode?.done === true, 'admission failure settles');
    expect(store.getRun(id)?.status).toBe('failed');
    expect(store.getRun(id)?.error).toBe('automatic fallback failed — probe failed');
    expect(store.getRun(id)?.fallbackEpisode?.pending).toBeUndefined();
  });

  it('hands a task to the explicitly selected agent when its manager fallback is still being admitted', async () => {
    registerAccounts(['second']);
    const policy = managerFallbackPolicy([{ provider: 'claude', profileId: 'second', model: 'opus' }], 'manager');
    setManagerTaskAccountsLookup(() => [
      { runner: 'claude', agentProfile: 'second' },
      { runner: 'codex', agentProfile: 'default' },
    ]);
    const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 1 } });
    // Keep the admitted successor in the queue so this assertion stops at the handoff.
    semaphore.register({ busySlots: () => 1, oldestQueuedAt: () => null, pump: () => {} });
    manager = new RunManager(store, repoRoot, { semaphore });
    let release!: (value: string | null) => void;
    const gate = new Promise<string | null>((resolve) => { release = resolve; });
    const check = vi.spyOn(manager as unknown as { fallbackProviderRefusal(): Promise<string | null> }, 'fallbackProviderRefusal').mockReturnValue(gate);
    const id = await failedRun({
      worktree: false, model: 'opus', fallbackPolicy: policy, startedByManager: { id: 'manager', name: 'Release Manager' },
    });
    decide(id);
    await until(() => check.mock.calls.length > 0, 'provider check starts');
    expect(manager.switchAgent(id, { runner: 'codex', agentProfile: 'default', changedBy: 'Release Manager' })).toHaveProperty('summary');
    release(null);
    await until(() => !(manager as unknown as { fallbackPending: Set<string> }).fallbackPending.has(id), 'selection settles');
    expect(store.getRun(id)).toMatchObject({ status: 'queued', runner: 'codex', agentProfile: 'default', fallbackPolicy: policy });
    expect(store.getRun(id)?.fallbackEpisode).toBeUndefined();
    expect(store.getRun(id)?.model).toBeUndefined();
    expect(store.getRun(id)?.steps.map((step) => step.id)).toEqual(['work', 'continue-1']);
  }, 40_000);

  it('finishes an admission a restart interrupted, without reusing an agent it had already tried', async () => {
    registerAccounts(['second', 'third']);
    await enable([{ provider: 'claude', profileId: 'second' }, { provider: 'claude', profileId: 'third' }]);
    const id = await failedRun({ fallbackEpisode: { attempted: ['claude:default', 'claude:second'] } });
    manager = new RunManager(store, repoRoot);
    await manager.recover();
    await until(() => store.getRun(id)?.agentProfile === 'third', 'third account takes over after restart');
  }, 40_000);

  describe('a manager-routed queued task (spec 2026-11-25-manager-task-routing)', () => {
    const startedByManager = { id: 'm1', name: 'Coding Manager' };
    const both = [{ provider: 'claude' as const, profileId: 'default' }, { provider: 'claude' as const, profileId: 'second' }];
    const routedTask = (task: string, routed = true) => manager!.startRun(workflow, {
      task, worktree: false, agentProfile: 'default', startedByManager,
      managerAgent: { note: 'chosen', fallback: both, ...(routed ? { routed: true as const } : {}) },
    });

    it('moves to an open Main account when its own already runs as many as the manager allows', async () => {
      registerAccounts(['second']);
      setManagerTaskAccountsLookup(() => ({ agents: [{ runner: 'claude', agentProfile: 'default', role: 'main' }, { runner: 'claude', agentProfile: 'second', role: 'main' }], maxRunning: 1 }));
      manager = new RunManager(store, repoRoot);
      const busy = manager.startRun(workflow, { task: 'hold the account mock:slow', worktree: false, agentProfile: 'default' });
      await until(() => store.getRun(busy.id)?.status === 'running', 'the first task to run');
      const moved = routedTask('quick one mock:done');
      await until(() => store.getRun(moved.id)?.agentProfile === 'second', 'the routed task to move');
      expect(messages(moved.id)).toContain('Routed to claude · second: claude · default is busy');
      // Started on the other account (in-place tasks then share the working tree, which is not this test's).
      await until(() => store.getRun(moved.id)?.status !== 'queued', 'the moved task to start');
    }, 40_000);

    it('moves a workspace-routed automation run (no startedByManager) the same way', async () => {
      registerAccounts(['second']);
      setManagerTaskAccountsLookup(() => ({ agents: [{ runner: 'claude', agentProfile: 'default', role: 'main' }, { runner: 'claude', agentProfile: 'second', role: 'main', model: 'opus' }], maxRunning: 1 }));
      manager = new RunManager(store, repoRoot);
      const busy = manager.startRun(workflow, { task: 'hold the account mock:slow', worktree: false, agentProfile: 'default' });
      await until(() => store.getRun(busy.id)?.status === 'running', 'the first task to run');
      const moved = manager.startRun(workflow, {
        task: 'automation run mock:done', worktree: false, agentProfile: 'default',
        managerAgent: { managerId: 'm1', note: 'chosen', fallback: both, routed: true },
      });
      await until(() => store.getRun(moved.id)?.agentProfile === 'second', 'the automation run to move');
      expect(store.getRun(moved.id)?.model).toBe('opus');
      await until(() => store.getRun(moved.id)?.status !== 'queued', 'the moved run to start');
    }, 40_000);

    it('waits, labelled, while every account is busy, and starts once one frees up', async () => {
      setManagerTaskAccountsLookup(() => ({ agents: [{ runner: 'claude', agentProfile: 'default', role: 'main' }], maxRunning: 1 }));
      manager = new RunManager(store, repoRoot);
      const busy = manager.startRun(workflow, { task: 'hold the account mock:slow', worktree: false, agentProfile: 'default' });
      await until(() => store.getRun(busy.id)?.status === 'running', 'the first task to run');
      const waiting = routedTask('quick one mock:done');
      await until(() => store.getRun(waiting.id)?.queueWaitReason?.kind === 'account-busy', 'the routed task to wait');
      expect(store.getRun(waiting.id)?.status).toBe('queued');
      manager.cancel(busy.id);
      await until(() => store.getRun(waiting.id)?.status !== 'queued', 'the routed task to start');
      expect(store.getRun(waiting.id)?.queueWaitReason).toBeUndefined();
    }, 40_000);

    /** A queue that never has a free slot, with `claude:default` already running `load` tasks elsewhere. */
    const fullQueue = (load: number) => {
      const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 1 } });
      semaphore.register({ busySlots: () => 1, oldestQueuedAt: () => null, pump: () => {}, accountLoad: () => new Map([['claude:default', load]]) });
      return semaphore;
    };

    const routingSettled = () => !(manager as unknown as { pumping: boolean }).pumping;

    function pauseNextRoutingSweep(): () => void {
      const routing = manager as unknown as { refreshQueueAccountWaits(holds: unknown, forced: boolean): Promise<unknown> };
      const sweep = routing.refreshQueueAccountWaits.bind(routing);
      let resume!: () => void;
      const gate = new Promise<void>((resolve) => { resume = resolve; });
      vi.spyOn(routing, 'refreshQueueAccountWaits').mockImplementationOnce(async (holds, forced) => {
        await gate;
        return sweep(holds, forced);
      });
      return resume;
    }

    async function queueEndpoint(id: string, apiKeyIncarnation?: string) {
      registerAccounts([id]);
      await mergeWriteAgentAccounts(({ accounts }) => {
        const account = accounts.find((entry) => entry.id === id)!;
        account.apiKeyAccount = true;
        account.apiKeyIncarnation = apiKeyIncarnation;
      });
      const account = { provider: 'claude' as const, id, path: join(cezarHomeDir(), `claude-${id}`), addedAt: ACCOUNT_ADDED_AT, apiKeyIncarnation };
      const endpoint = 'https://gateway.example.test';
      const connect = () => saveApiKeyAccount(account, { endpoint, key: 'synthetic-queue-credential' }, {
        endpoint, auth: 'bearer', state: 'connected', models: [],
      });
      await connect();
      const env: Record<string, string> = {};
      await applyEndpointAuth(account, env);
      return {
        hold: (reason: 'no-credit' | 'key-rejected') => recordApiKeyFailure(account, env[ENDPOINT_REVISION]!, reason),
        remove: () => removeApiKeyAccount(account),
        reconnect: async () => {
          await removeApiKeyAccount(account);
          await connect();
        },
      };
    }

    it.each(['new task', 'continuation'] as const)('keeps an ordinary %s queued through an endpoint hold and restart', async (kind) => {
      const id = kind === 'continuation' ? 'ordinary-continuation' : 'ordinary-endpoint';
      const credential = await queueEndpoint(id, ACCOUNT_INCARNATION);
      await mergeWriteAgentAccounts(({ defaults }) => { defaults.claude = id; });
      let occupied = kind === 'new task';
      const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 1 } });
      const releaseCapacity = semaphore.register({ busySlots: () => occupied ? 1 : 0, oldestQueuedAt: () => null, pump: () => {} });
      manager = new RunManager(store, repoRoot, { semaphore });
      const run = manager.startRun(workflow, {
        task: 'finish the work mock:done', worktree: false,
        ...(kind === 'continuation' ? { runner: 'claude' as const, agentProfile: id } : {}),
      });
      if (kind === 'continuation') {
        await until(() => settled(run.id) && !manager!.isActive(run.id), 'initial session to settle');
        expect(manager.continueRun(run.id, { text: 'finish the follow-up mock:done' }, true)).toEqual({ ok: true });
        occupied = true;
      }
      await until(routingSettled, 'the connected queue sweep');
      const pendingStep = () => kind === 'continuation'
        ? store.getRun(run.id)?.steps.find((step) => step.id === 'continue-1')
        : store.getRun(run.id)?.steps[0];
      expect(store.getRun(run.id)).toMatchObject({
        status: 'queued', agentProfile: id, agentProfileIncarnation: ACCOUNT_INCARNATION,
      });
      expect(accountWait(store.getRun(run.id))).toBeUndefined();
      await credential.hold('key-rejected');
      expect(await manager.startNow(run.id)).toBe('held');
      releaseCapacity();
      await semaphore.release();
      expect(store.getRun(run.id)).toMatchObject({ status: 'queued', queueWaitReason: { kind: 'api-key-hold', reason: 'key-rejected' } });

      manager.dispose();
      const dataDir = join(repoRoot, '.ai/cezar');
      await store.flush();
      store = RunStore.open(dataDir, { keepLive: true });
      manager = new RunManager(store, repoRoot, { semaphore });
      await manager.recover();
      await until(routingSettled, 'the restart queue sweep');
      expect(store.getRun(run.id)).toMatchObject({
        status: 'queued', agentProfileIncarnation: ACCOUNT_INCARNATION,
        queueWaitReason: { kind: 'api-key-hold', reason: 'key-rejected' },
      });
      expect(pendingStep()?.startedAt).toBeUndefined();
      await credential.reconnect();
      await semaphore.release();
      await until(() => pendingStep()?.startedAt !== undefined, 'reconnected account to start');
      expect(store.getRun(run.id)?.queueWaitReason).toBeUndefined();
    }, 40_000);

    it('refuses a recovered task bound to an account recreated with the same timestamp', async () => {
      const id = 'recreated';
      const credential = await queueEndpoint(id, ACCOUNT_INCARNATION);
      manager = new RunManager(store, repoRoot, { semaphore: fullQueue(0) });
      const run = manager.startRun(workflow, {
        task: 'finish the work mock:done', worktree: false, runner: 'claude',
        agentProfile: id,
      });
      await until(routingSettled, 'original task to queue');
      manager.dispose();
      await store.flush();

      await credential.remove();
      await queueEndpoint(id, REPLACEMENT_INCARNATION);
      store = RunStore.open(join(repoRoot, '.ai/cezar'), { keepLive: true });
      manager = new RunManager(store, repoRoot);
      await manager.recover();
      await until(() => settled(run.id), 'replaced account to be refused');
      expect(store.getRun(run.id)).toMatchObject({
        status: 'failed', agentProfileIncarnation: ACCOUNT_INCARNATION,
        error: expect.stringContaining('account was replaced'),
      });
      expect(store.getRun(run.id)?.steps[0]?.profileId).toBeUndefined();
    }, 40_000);

    it('re-picks a recreated API-key account for a new continuation session', async () => {
      const id = 'repicked';
      const credential = await queueEndpoint(id, ACCOUNT_INCARNATION);
      manager = new RunManager(store, repoRoot);
      const run = manager.startRun(workflow, {
        task: 'finish the work mock:done', worktree: false, runner: 'claude', agentProfile: id,
      });
      await until(() => settled(run.id) && !manager!.isActive(run.id), 'initial session to settle');
      expect(store.getRun(run.id)?.steps[0]?.sessionId).toBeDefined();
      await credential.remove();
      await queueEndpoint(id, REPLACEMENT_INCARNATION);
      expect(manager.continueRun(run.id, { agentProfile: id }, true)).toEqual({ ok: true });
      expect(store.getRun(run.id)).toMatchObject({
        status: 'queued', agentProfile: id, agentProfileAddedAt: ACCOUNT_ADDED_AT, agentProfileIncarnation: REPLACEMENT_INCARNATION,
      });
      expect(store.getRun(run.id)?.steps.at(-1)).toMatchObject({ id: 'continue-1', startNewSession: true });
    }, 40_000);

    it('keeps an explicit default account and a check-only workflow eligible during an endpoint hold', async () => {
      const id = 'held-project-default';
      const credential = await queueEndpoint(id, ACCOUNT_INCARNATION);
      await mergeWriteAgentAccounts(({ defaults }) => { defaults.claude = id; });
      await credential.hold('no-credit');
      manager = new RunManager(store, repoRoot);
      const optedOut = manager.startRun(workflow, { task: 'finish the work mock:done', worktree: false, agentProfile: 'default' });
      const checkOnly = manager.startRun({
        name: '(planned)', source: 'built-in', steps: [{ id: 'check', command: 'echo pass' }],
      }, { task: 'check the work', worktree: false, runner: 'claude' });
      await until(() => settled(optedOut.id) && settled(checkOnly.id), 'both tasks to finish');
      expect(store.getRun(optedOut.id)).toMatchObject({ status: 'done', agentProfile: 'default', steps: [{ profileId: 'default' }] });
      expect(store.getRun(checkOnly.id)).toMatchObject({ status: 'done', steps: [{ kind: 'check', status: 'done' }] });
      expect(store.getRun(checkOnly.id)?.agentProfileIncarnation).toBeUndefined();
    }, 40_000);

    it.each(['removed', 'default'])('skips missing Manager routing entries from %s and uses the next backup model', async (agentProfile) => {
      registerAccounts(['second']);
      setManagerTaskAccountsLookup(() => ({
        agents: [
          { runner: 'claude', agentProfile: 'default', role: 'main' },
          { runner: 'claude', agentProfile: 'removed', role: 'backup', model: 'haiku' },
          { runner: 'claude', agentProfile: 'second', role: 'backup', model: 'opus' },
        ],
        maxRunning: 1,
      }));
      manager = new RunManager(store, repoRoot, { semaphore: fullQueue(1) });
      const queued = manager.startRun(workflow, {
        task: 'do the queued task', worktree: false, runner: 'claude', agentProfile, model: 'sonnet', startedByManager,
        managerAgent: { note: 'chosen', routed: true, modelExplicit: false, fallback: [] },
      });
      await until(() => !(manager as unknown as { pumping: boolean }).pumping, 'the routing sweep to complete');
      expect(store.getRun(queued.id)).toMatchObject({ agentProfile: 'second', agentProfileAddedAt: ACCOUNT_ADDED_AT, model: 'opus' });
    });

    it.each([
      { primary: 'removed', allHeld: false },
      { primary: 'removed', allHeld: true },
      { primary: 'held', allHeld: true },
    ])('routes around in-flight reset holds (primary: $primary, all held: $allHeld)', async ({ primary, allHeld }) => {
      registerAccounts(['held', 'second']);
      setManagerTaskAccountsLookup(() => ({
        agents: [
          { runner: 'claude', agentProfile: 'removed', role: 'main' },
          { runner: 'claude', agentProfile: 'held', role: 'backup', model: 'haiku' },
          { runner: 'claude', agentProfile: 'second', role: 'backup', model: 'opus' },
        ],
      }));
      const semaphore = fullQueue(0);
      const inFlight = new Set(allHeld ? ['claude:held', 'claude:second'] : ['claude:held']);
      semaphore.register({
        busySlots: () => 0, oldestQueuedAt: () => null, pump: () => {},
        accountHolds: () => ({ deadline: new Set(), inFlight }),
      });
      manager = new RunManager(store, repoRoot, { semaphore });
      const beforeFirstSweep = allHeld && primary === 'removed';
      const finishFirstSweep = beforeFirstSweep ? pauseNextRoutingSweep() : undefined;
      const queued = manager.startRun(workflow, {
        task: 'do the queued task', worktree: false, runner: 'claude', agentProfile: primary, model: 'sonnet', startedByManager,
        managerAgent: { note: 'chosen', routed: true, modelExplicit: false, fallback: [{ provider: 'claude', profileId: 'second', model: 'haiku' }] },
      });
      if (finishFirstSweep) {
        try {
          expect(await manager.startNow(queued.id)).toBe('held');
        } finally {
          finishFirstSweep();
        }
      }
      await until(routingSettled, 'the routing sweep to complete');
      if (allHeld) {
        semaphore.notifyAccountHoldsChanged();
        expect(store.getRun(queued.id)).toMatchObject({
          status: 'queued', agentProfile: primary, model: 'sonnet', queueWaitReason: { kind: 'account-resume' },
        });
        expect(await manager.startNow(queued.id)).toBe('held');
        inFlight.delete('claude:second');
        semaphore.notifyAccountHoldsChanged();
        if (primary === 'removed') expect(accountWait(store.getRun(queued.id))).toBeUndefined();
        await semaphore.release();
        await until(routingSettled, 'the routing sweep after the hold lifts to complete');
      }
      expect(store.getRun(queued.id)).toMatchObject({ status: 'queued', agentProfile: 'second', agentProfileAddedAt: ACCOUNT_ADDED_AT, model: 'opus' });
      expect(accountWait(store.getRun(queued.id))).toBeUndefined();
    });

    it.each([
      ['no-credit', 'before'],
      ['key-rejected', 'before'],
      ['no-credit', 'after'],
    ] as const)('refuses Start now for a queued API-key account with %s %s routing', async (reason, timing) => {
      const held = `held-${reason}-${timing}`;
      const credential = await queueEndpoint(held);
      await credential.hold(reason);
      setManagerTaskAccountsLookup(() => ({
        agents: [{ runner: 'claude', agentProfile: held, role: 'main' }],
        maxRunning: 1,
      }));
      manager = new RunManager(store, repoRoot);
      const finishFirstSweep = timing === 'before' ? pauseNextRoutingSweep() : undefined;
      const queued = manager.startRun(workflow, {
        task: 'do the queued task', worktree: false, runner: 'claude', agentProfile: held, startedByManager,
        managerAgent: { note: 'chosen', routed: true, fallback: [] },
      });
      if (finishFirstSweep) {
        try {
          expect(accountWait(store.getRun(queued.id))).toBeUndefined();
          expect(await manager.startNow(queued.id)).toBe('held');
        } finally {
          finishFirstSweep();
        }
      }
      await until(() => store.getRun(queued.id)?.queueWaitReason !== undefined, 'the queue reason to be written');
      expect(store.getRun(queued.id)).toMatchObject({ status: 'queued', queueWaitReason: { kind: 'api-key-hold', reason } });
      expect(await manager.startNow(queued.id)).toBe('held');
    });

    it('drops an accepted Start now when routing discovers an API-key hold', async () => {
      const primary = 'held-after-acceptance';
      const credential = await queueEndpoint(primary);
      setManagerTaskAccountsLookup(() => ({ agents: [{ runner: 'claude', agentProfile: primary, role: 'main' }] }));
      const semaphore = fullQueue(0);
      manager = new RunManager(store, repoRoot, { semaphore });
      const queued = manager.startRun(workflow, {
        task: 'do the queued task mock:done', worktree: false, runner: 'claude', agentProfile: primary, startedByManager,
        managerAgent: { note: 'chosen', routed: true, fallback: [] },
      });
      await until(routingSettled, 'the first routing sweep to complete');
      const finishSweep = pauseNextRoutingSweep();
      try {
        expect(await manager.startNow(queued.id)).toBe('started');
        await credential.hold('no-credit');
      } finally {
        finishSweep();
      }
      await until(routingSettled, 'the routing sweep to discover the hold');
      expect(store.getRun(queued.id)).toMatchObject({ status: 'queued', queueWaitReason: { kind: 'api-key-hold', reason: 'no-credit' } });
      expect(store.getRun(queued.id)?.steps[0]?.startedAt).toBeUndefined();

      await credential.reconnect();
      await semaphore.release();
      await until(routingSettled, 'the routing sweep after reconnect');
      expect(accountWait(store.getRun(queued.id))).toBeUndefined();
      expect(store.getRun(queued.id)?.status).toBe('queued');
      expect(await manager.startNow(queued.id)).toBe('started');
      await until(() => store.getRun(queued.id)?.steps[0]?.startedAt !== undefined, 'a fresh Start now to start the step');
    }, 40_000);

    it.each([0, 1])('starts past an API-key hold only with an available backup (backup load %i)', async (backupLoad) => {
      const primary = `held-with-backup-${backupLoad}`;
      const credential = await queueEndpoint(primary);
      await credential.hold('no-credit');
      setManagerTaskAccountsLookup(() => ({
        agents: [
          { runner: 'claude', agentProfile: primary, role: 'main' },
          { runner: 'claude', agentProfile: 'default', role: 'backup', model: 'opus' },
        ],
        maxRunning: 1,
      }));
      manager = new RunManager(store, repoRoot, { semaphore: fullQueue(backupLoad) });
      const finishFirstSweep = pauseNextRoutingSweep();
      const queued = manager.startRun(workflow, {
        task: 'do the queued task mock:done', worktree: false, runner: 'claude', agentProfile: primary, startedByManager,
        managerAgent: { note: 'chosen', routed: true, modelExplicit: false, fallback: [] },
      });
      try {
        expect(await manager.startNow(queued.id)).toBe(backupLoad === 0 ? 'started' : 'held');
      } finally {
        finishFirstSweep();
      }
      await until(routingSettled, 'the routing sweep to complete');
      if (backupLoad > 0) {
        expect(store.getRun(queued.id)).toMatchObject({ status: 'queued', agentProfile: primary, queueWaitReason: { kind: 'api-key-hold' } });
      } else {
        await until(() => store.getRun(queued.id)?.steps[0]?.startedAt !== undefined, 'the backup to start');
        expect(store.getRun(queued.id)).toMatchObject({ agentProfile: 'default', model: 'opus' });
      }
    }, 40_000);

    it.each([
      { held: 'held-configured', modelExplicit: false, configured: 'opus', expected: 'opus', effort: 'high' as const },
      { held: 'held-explicit', modelExplicit: true, configured: 'opus', expected: 'haiku', effort: undefined },
      { held: 'held-unconfigured', modelExplicit: false, configured: undefined, expected: undefined, effort: undefined },
    ])('skips held API-key accounts and selects the destination model ($modelExplicit, $configured)', async ({
      held, modelExplicit, configured, expected, effort,
    }) => {
      registerAccounts([held, 'second']);
      await mergeWriteAgentAccounts((accounts) => {
        accounts.accounts.find((account) => account.id === held)!.apiKeyAccount = true;
      });
      await saveApiKeyAccount({ provider: 'claude', id: held, path: join(cezarHomeDir(), `claude-${held}`) }, {
        endpoint: 'https://gateway.example.test', key: 'synthetic-queue-credential',
      }, { endpoint: 'https://gateway.example.test', auth: 'bearer', state: 'no-credit', models: [] });
      setManagerTaskAccountsLookup(() => ({
        agents: [
          { runner: 'claude', agentProfile: 'default', role: 'main' },
          { runner: 'claude', agentProfile: held, role: 'main' },
          { runner: 'claude', agentProfile: 'second', role: 'backup', model: configured },
        ],
        maxRunning: 1,
      }));
      manager = new RunManager(store, repoRoot, { semaphore: fullQueue(1) });
      const queued = manager.startRun(workflow, {
        task: 'do the queued task', worktree: false, runner: 'claude', agentProfile: 'default', model: 'sonnet', startedByManager,
        reasoningEffort: effort,
        managerAgent: {
          note: 'chosen', routed: true, modelExplicit,
          fallback: [{ provider: 'claude', profileId: 'second', ...(configured ? { model: 'haiku' } : {}) }],
        },
      });
      await until(() => store.getRun(queued.id)?.agentProfile === 'second', 'the available backup to be chosen');
      expect(store.getRun(queued.id)?.model).toBe(expected);
      expect(store.getRun(queued.id)?.reasoningEffort).toBe(effort);
    }, 40_000);

    it('can route to a different runner when the initial model came from settings', async () => {
      setManagerTaskAccountsLookup(() => ({
        agents: [
          { runner: 'claude', agentProfile: 'default', role: 'main' },
          { runner: 'codex', agentProfile: 'default', role: 'backup', model: 'gpt-5.3-codex' },
        ],
        maxRunning: 1,
      }));
      manager = new RunManager(store, repoRoot, { semaphore: fullQueue(1) });
      const queued = manager.startRun(workflow, {
        task: 'do the queued task', worktree: false, runner: 'claude', agentProfile: 'default', model: 'opus', startedByManager,
        managerAgent: { note: 'chosen', routed: true, modelExplicit: false, fallback: [] },
      });
      await until(() => store.getRun(queued.id)?.runner === 'codex', 'the available runner to be chosen');
      expect(store.getRun(queued.id)?.model).toBe('gpt-5.3-codex');
    }, 40_000);

    it.each([
      { modelExplicit: true, expected: 'opus' },
      { modelExplicit: false, expected: 'haiku' },
    ])('selects the right model on a newly configured backup ($modelExplicit)', async ({ modelExplicit, expected }) => {
      registerAccounts(['second']);
      writeFileSync(join(repoRoot, '.ai/cezar/config.json'), JSON.stringify({ defaultModels: { claude: 'haiku' } }));
      setManagerTaskAccountsLookup(() => ({
        agents: [
          { runner: 'claude', agentProfile: 'default', role: 'main' },
          { runner: 'claude', agentProfile: 'second', role: 'backup' },
        ],
        maxRunning: 1,
      }));
      manager = new RunManager(store, repoRoot, { semaphore: fullQueue(1) });
      const queued = manager.startRun(workflow, {
        task: 'do the queued task', worktree: false, runner: 'claude', agentProfile: 'default', model: 'opus', startedByManager,
        managerAgent: { note: 'chosen', routed: true, modelExplicit, fallback: [] },
      });
      await until(() => store.getRun(queued.id)?.agentProfile === 'second', 'the available backup to be chosen');
      expect(store.getRun(queued.id)?.model).toBe(expected);
    }, 40_000);

    it('spreads a burst queued in one sweep across Main accounts instead of piling onto one', async () => {
      registerAccounts(['second']);
      setManagerTaskAccountsLookup(() => ({ agents: [{ runner: 'claude', agentProfile: 'default', role: 'main' }, { runner: 'claude', agentProfile: 'second', role: 'main' }], maxRunning: 1 }));
      manager = new RunManager(store, repoRoot);
      const first = routedTask('quick one mock:slow');
      const second = routedTask('quick two mock:slow');
      await until(() => [first, second].every(({ id }) => store.getRun(id)?.status !== 'queued'), 'both tasks to start');
      expect([first, second].map(({ id }) => store.getRun(id)?.agentProfile).sort()).toEqual(['default', 'second']);
    }, 40_000);

    it('never moves a routed task that already ran: it resumes where it ran', async () => {
      registerAccounts(['second']);
      setManagerTaskAccountsLookup(() => ({ agents: [{ runner: 'claude', agentProfile: 'default', role: 'main' }, { runner: 'claude', agentProfile: 'second', role: 'main' }], maxRunning: 1 }));
      const semaphore = fullQueue(1);
      manager = new RunManager(store, repoRoot, { semaphore });
      const queued = routedTask('quick one mock:done');
      // As a usage-limit auto-resume or a restart re-queues it: a step that already started.
      const step = store.getRun(queued.id)?.steps[0];
      expect(step).toBeDefined();
      store.updateStep(queued.id, step!.id, { startedAt: new Date().toISOString() });
      await semaphore.release();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(store.getRun(queued.id)).toMatchObject({ status: 'queued', agentProfile: 'default' });
      expect(accountWait(store.getRun(queued.id))).toBeUndefined();
      expect(messages(queued.id).some((m) => m.startsWith('Routed to'))).toBe(false);
    }, 40_000);

    it('"Start now" overrides the busy wait, and the label clears once its own account opens', async () => {
      setManagerTaskAccountsLookup(() => ({ agents: [{ runner: 'claude', agentProfile: 'default', role: 'main' }], maxRunning: 1 }));
      let load = 1;
      const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 1 } });
      semaphore.register({ busySlots: () => 1, oldestQueuedAt: () => null, pump: () => {}, accountLoad: () => new Map([['claude:default', load]]) });
      manager = new RunManager(store, repoRoot, { semaphore });
      const waiting = routedTask('quick one mock:done');
      await until(() => store.getRun(waiting.id)?.queueWaitReason?.kind === 'account-busy', 'the routed task to wait');
      load = 0;
      await semaphore.release();
      await until(() => accountWait(store.getRun(waiting.id)) === undefined, 'the busy label to clear');
      expect(store.getRun(waiting.id)?.status).toBe('queued');
      load = 1;
      await semaphore.release();
      await until(() => store.getRun(waiting.id)?.queueWaitReason?.kind === 'account-busy', 'busy again');
      expect(await manager.startNow(waiting.id)).toBe('started');
      await until(() => store.getRun(waiting.id)?.status !== 'queued', 'Start now to start it');
    }, 40_000);

    it('a task without the routed flag, or a list without roles, starts as before', async () => {
      registerAccounts(['second']);
      setManagerTaskAccountsLookup(() => [{ runner: 'claude', agentProfile: 'default' }, { runner: 'claude', agentProfile: 'second' }]);
      manager = new RunManager(store, repoRoot);
      const busy = manager.startRun(workflow, { task: 'hold the account mock:slow', worktree: false, agentProfile: 'default' });
      await until(() => store.getRun(busy.id)?.status === 'running', 'the first task to run');
      const plain = routedTask('quick one mock:done', false);
      await until(() => store.getRun(plain.id)?.status !== 'queued', 'the task to start');
      expect(store.getRun(plain.id)?.agentProfile).toBe('default');
      expect(messages(plain.id).some((m) => m.startsWith('Routed to'))).toBe(false);
    }, 40_000);

    it('never re-routes a queued read-only workflow onto an incompatible runner when its own account is held', async () => {
      setManagerTaskAccountsLookup(() => ({
        agents: [
          { runner: 'claude', agentProfile: 'default', role: 'main' },
          { runner: 'opencode', agentProfile: 'default', role: 'main' },
        ],
      }));
      manager = new RunManager(store, repoRoot);
      // Hold claude:default on a usage limit.
      const held = manager.startRun(workflow, { task: 'mock:limit', worktree: false, agentProfile: 'default' });
      await until(() => store.getRun(held.id)?.autoResumeAt !== undefined, 'claude:default held');
      const queued = manager.startRun(REVIEW_PR, {
        task: 'Review PR #1',
        worktree: false,
        runner: 'claude',
        agentProfile: 'default',
        startedByManager,
        managerAgent: { note: 'chosen', fallback: [{ provider: 'claude', profileId: 'default' }], routed: true },
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      const record = store.getRun(queued.id);
      expect(record?.status).toBe('queued');
      expect(record?.runner).toBe('claude');
      expect(record?.queueWaitReason?.kind).toBe('usage-reset');
    }, 40_000);
  });

  describe('a queued task on an out-of-limits account', () => {
    const startedByManager = { id: 'm1', name: 'Coding Manager' };
    const both = [{ provider: 'claude' as const, profileId: 'default' }, { provider: 'claude' as const, profileId: 'second' }];
    /** A manager task pinned to `default` (not role-routed), queued behind a one-slot workspace. */
    const pinnedTask = () => manager!.startRun(workflow, {
      task: 'quick one mock:done', worktree: false, agentProfile: 'default', startedByManager,
      managerAgent: { note: 'chosen', fallback: both },
    });
    const limited = (agentProfile: string, resetSeconds: string) => {
      process.env.CEZ_MOCK_LIMIT_RESET_SECONDS = resetSeconds;
      return manager!.startRun(workflow, { task: 'hold it mock:limit', worktree: false, agentProfile });
    };

    it('moves to an allowed account with capacity the moment its own runs out', async () => {
      registerAccounts(['second']);
      manager = new RunManager(store, repoRoot, { semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 1 } }) });
      const first = limited('default', '3600');
      const queued = pinnedTask();
      expect(store.getRun(queued.id)?.status).toBe('queued');
      await until(() => store.getRun(first.id)?.autoResumeAt !== undefined, 'the default account to run out');
      await until(() => store.getRun(queued.id)?.agentProfile === 'second', 'the queued task to move');
      expect(messages(queued.id).some((m) => m.startsWith('Rerouted to claude · second: claude · default is out of usage limits until'))).toBe(true);
      expect(messages(queued.id).some((m) => m.startsWith('Switched from claude') && m.endsWith('by cezar: the account is out of usage limits'))).toBe(true);
      await until(() => store.getRun(queued.id)?.status !== 'queued', 'the moved task to start');
    }, 40_000);

    it('waits with the first reset across its allowed accounts, and starts when another account frees up', async () => {
      registerAccounts(['second']);
      manager = new RunManager(store, repoRoot);
      const onSecond = limited('second', '600');
      await until(() => store.getRun(onSecond.id)?.autoResumeAt !== undefined, 'the second account to run out');
      const onDefault = limited('default', '3600');
      await until(() => store.getRun(onDefault.id)?.autoResumeAt !== undefined, 'the default account to run out');
      const queued = pinnedTask();
      await until(() => store.getRun(queued.id)?.queueWaitReason?.kind === 'usage-reset', 'the task to wait');
      const reason = store.getRun(queued.id)?.queueWaitReason;
      expect(reason).toMatchObject({ kind: 'usage-reset', anyAccount: true, until: store.getRun(onSecond.id)?.autoResumeAt });
      expect(store.getRun(queued.id)?.agentProfile).toBe('default');
      // `second` reopens; `default` is still out.
      manager.cancelAutoResume(onSecond.id);
      await until(() => store.getRun(queued.id)?.agentProfile === 'second', 'the task to move to the reopened account');
      await until(() => store.getRun(queued.id)?.status !== 'queued', 'the task to start');
    }, 40_000);

    it('takes the model the manager configured for the new account', async () => {
      registerAccounts(['second']);
      setManagerTaskAccountsLookup(() => ({ agents: [{ runner: 'claude', agentProfile: 'default' }, { runner: 'claude', agentProfile: 'second', model: 'opus' }] }));
      manager = new RunManager(store, repoRoot, { semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 1 } }) });
      limited('default', '3600');
      const queued = pinnedTask();
      await until(() => store.getRun(queued.id)?.agentProfile === 'second', 'the queued task to move');
      expect(store.getRun(queued.id)?.model).toBe('opus');
      expect(messages(queued.id).some((m) => m.startsWith('Switched from claude') && m.includes('to claude (opus, second)'))).toBe(true);
    }, 40_000);

    it('moves a task the user started along the project’s automatic fallback list', async () => {
      registerAccounts(['second']);
      await enable([{ provider: 'claude', profileId: 'second' }]);
      manager = new RunManager(store, repoRoot, { semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 1 } }) });
      limited('default', '3600');
      const queued = manager.startRun(workflow, { task: 'quick one mock:done', worktree: false, agentProfile: 'default' });
      expect(store.getRun(queued.id)?.fallbackPolicy?.source).toBeUndefined();
      await until(() => store.getRun(queued.id)?.agentProfile === 'second', 'the queued task to move');
      expect(messages(queued.id).some((m) => m.startsWith('Rerouted to claude · second: claude · default is out of usage limits'))).toBe(true);
    }, 40_000);

    it('skips an allowed account already running as many tasks as the manager allows', async () => {
      registerAccounts(['second', 'third']);
      setManagerTaskAccountsLookup(() => ({
        agents: [{ runner: 'claude', agentProfile: 'default' }, { runner: 'claude', agentProfile: 'second' }, { runner: 'claude', agentProfile: 'third' }],
        maxRunning: 1,
      }));
      manager = new RunManager(store, repoRoot, { semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 2 } }) });
      const first = limited('default', '3600');
      await until(() => store.getRun(first.id)?.autoResumeAt !== undefined, 'the default account to run out');
      const busy = manager.startRun(workflow, { task: 'hold the account mock:slow', worktree: false, agentProfile: 'second' });
      await until(() => store.getRun(busy.id)?.status === 'running', 'the second account to be busy');
      const queued = manager.startRun(workflow, {
        task: 'quick one mock:done', worktree: false, agentProfile: 'default', startedByManager,
        managerAgent: { note: 'chosen', fallback: [...both, { provider: 'claude', profileId: 'third' }] },
      });
      await until(() => store.getRun(queued.id)?.agentProfile === 'third', 'the queued task to skip the busy account');
      expect(messages(queued.id).some((m) => m.startsWith('Rerouted to claude · second'))).toBe(false);
    }, 40_000);

    it('a role-routed task moved off a limit is not routed again in the same sweep', async () => {
      registerAccounts(['second', 'third']);
      setManagerTaskAccountsLookup(() => ({
        agents: ['default', 'second', 'third'].map((agentProfile) => ({ runner: 'claude', agentProfile, role: 'main' as const })),
        maxRunning: 1,
      }));
      manager = new RunManager(store, repoRoot);
      const first = limited('default', '3600');
      await until(() => store.getRun(first.id)?.autoResumeAt !== undefined, 'the default account to run out');
      // Still queued after its first start was refused: routing then leaves it to the limit reroute.
      const queued = manager.startRun(workflow, {
        task: 'quick one mock:done', worktree: false, agentProfile: 'default', startedByManager,
        managerAgent: { note: 'chosen', routed: true, fallback: [...both, { provider: 'claude', profileId: 'third' }] },
      });
      await until(() => store.getRun(queued.id)?.status !== 'queued', 'the task to start');
      const moves = messages(queued.id).filter((m) => m.startsWith('Rerouted to') || m.startsWith('Routed to'));
      expect(moves).toHaveLength(1);
      expect(store.getRun(queued.id)?.agentProfile).toBe('second');
    }, 40_000);

    it('a task with an explicit model stays on its own runner', async () => {
      manager = new RunManager(store, repoRoot, { semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 1 } }) });
      const first = limited('default', '3600');
      const queued = manager.startRun(workflow, {
        task: 'quick one mock:done', worktree: false, agentProfile: 'default', model: 'opus', startedByManager,
        managerAgent: { note: 'chosen', fallback: [{ provider: 'claude', profileId: 'default' }, { provider: 'opencode', profileId: 'default' }] },
      });
      await until(() => store.getRun(first.id)?.autoResumeAt !== undefined, 'the default account to run out');
      await until(() => store.getRun(queued.id)?.queueWaitReason?.kind === 'usage-reset', 'the task to wait');
      // A sweep that really weighed this task against the open opencode account, not a fixed delay.
      const sweeps = manager as unknown as { pump(): Promise<void>; pumping: boolean; rerouteOffLimit(id: string): Promise<boolean> };
      const reroute = vi.spyOn(sweeps, 'rerouteOffLimit');
      await sweeps.pump();
      await until(() => !sweeps.pumping && reroute.mock.calls.some(([id]) => id === queued.id), 'a reroute sweep over the task');
      await Promise.all(reroute.mock.results.map((result) => result.value));
      for (const [index, [id]] of reroute.mock.calls.entries()) {
        if (id === queued.id) expect(await reroute.mock.results[index]!.value).toBe(false);
      }
      expect(store.getRun(queued.id)).toMatchObject({ agentProfile: 'default', model: 'opus', status: 'queued' });
      expect(store.getRun(queued.id)?.runner ?? 'claude').toBe('claude');
      expect(messages(queued.id).some((m) => m.startsWith('Rerouted to'))).toBe(false);
    }, 40_000);

    it('notes a refused move once while the limit lasts', async () => {
      registerAccounts(['second']);
      manager = new RunManager(store, repoRoot, { semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 1 } }) });
      vi.spyOn(manager, 'switchAgent').mockReturnValue({ error: 'synthetic refusal' });
      const first = limited('default', '3600');
      const queued = pinnedTask();
      await until(() => store.getRun(first.id)?.autoResumeAt !== undefined, 'the default account to run out');
      const refused = () => messages(queued.id).filter((m) => m === 'could not move to claude · second — synthetic refusal');
      await until(() => refused().length > 0, 'the refusal to be noted');
      const pump = () => (manager as unknown as { pump(): Promise<void> }).pump();
      for (let sweep = 0; sweep < 3; sweep += 1) await pump();
      await until(() => !(manager as unknown as { pumping: boolean }).pumping, 'the sweeps to finish');
      expect(refused()).toHaveLength(1);
    }, 40_000);

    it('never calls an API-key account that needs the user busy', async () => {
      registerAccounts(['second']);
      await mergeWriteAgentAccounts(({ accounts }) => {
        const account = accounts.find((entry) => entry.id === 'second')!;
        account.apiKeyAccount = true;
      });
      const account = { provider: 'claude' as const, id: 'second', path: join(cezarHomeDir(), 'claude-second'), addedAt: ACCOUNT_ADDED_AT };
      const endpoint = 'https://gateway.example.test';
      await saveApiKeyAccount(account, { endpoint, key: 'synthetic-reroute-credential' }, { endpoint, auth: 'bearer', state: 'connected', models: [] });
      const env: Record<string, string> = {};
      await applyEndpointAuth(account, env);
      await recordApiKeyFailure(account, env[ENDPOINT_REVISION]!, 'key-rejected');
      manager = new RunManager(store, repoRoot, { semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 1 } }) });
      const first = limited('default', '3600');
      const queued = pinnedTask();
      await until(() => store.getRun(first.id)?.autoResumeAt !== undefined, 'the default account to run out');
      await until(() => store.getRun(queued.id)?.queueWaitReason?.kind === 'usage-reset', 'the task to wait');
      const sweeps = manager as unknown as { pump(): Promise<void>; pumping: boolean };
      await sweeps.pump();
      await until(() => !sweeps.pumping, 'the sweep to finish');
      const reason = store.getRun(queued.id)?.queueWaitReason;
      expect(reason).toMatchObject({ kind: 'usage-reset' });
      expect(reason).not.toHaveProperty('othersBusy');
      expect(store.getRun(queued.id)?.agentProfile).toBe('default');
    }, 40_000);

    it('calls the other accounts busy only when they are, never a signed-out one', async () => {
      registerAccounts(['second']);
      setFallbackProviderCheck(async (_provider, profileId) => (profileId === 'second' ? 'not signed in' : null));
      manager = new RunManager(store, repoRoot, { semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 1 } }) });
      const first = limited('default', '3600');
      const queued = pinnedTask();
      await until(() => store.getRun(first.id)?.autoResumeAt !== undefined, 'the default account to run out');
      await until(() => store.getRun(queued.id)?.queueWaitReason?.kind === 'usage-reset', 'the task to wait');
      const reason = store.getRun(queued.id)?.queueWaitReason;
      expect(reason).not.toHaveProperty('othersBusy');
      expect(reason).not.toHaveProperty('anyAccount');
      expect(store.getRun(queued.id)?.agentProfile).toBe('default');
    }, 40_000);

    it('says another allowed account is busy when it runs its cap', async () => {
      registerAccounts(['second']);
      setManagerTaskAccountsLookup(() => ({ agents: [{ runner: 'claude', agentProfile: 'default' }, { runner: 'claude', agentProfile: 'second' }], maxRunning: 1 }));
      manager = new RunManager(store, repoRoot, { semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 2 } }) });
      const first = limited('default', '3600');
      await until(() => store.getRun(first.id)?.autoResumeAt !== undefined, 'the default account to run out');
      const busy = manager.startRun(workflow, { task: 'hold the account mock:slow', worktree: false, agentProfile: 'second' });
      await until(() => store.getRun(busy.id)?.status === 'running', 'the second account to be busy');
      const queued = pinnedTask();
      await until(() => store.getRun(queued.id)?.queueWaitReason?.kind === 'usage-reset', 'the task to wait');
      expect(store.getRun(queued.id)?.queueWaitReason).toMatchObject({ othersBusy: true });
      expect(store.getRun(queued.id)?.agentProfile).toBe('default');
    }, 40_000);

    it('mid-run fallback clears a hand-picked account', async () => {
      registerAccounts(['second']);
      await enable([{ provider: 'claude', profileId: 'second' }]);
      manager = new RunManager(store, repoRoot);
      const started = manager.startRun(workflow, { task: 'fix the bug mock:limit', worktree: false });
      store.updateRun(started.id, { accountPinnedByUser: true });
      await until(() => store.getRun(started.id)?.fallbackEpisode?.current !== undefined, 'fallback to reserve its successor');
      expect(store.getRun(started.id)?.agentProfile).toBe('second');
      expect(store.getRun(started.id)?.accountPinnedByUser).toBeUndefined();
    }, 40_000);

    it('stays on an account the user picked by hand', async () => {
      registerAccounts(['second']);
      manager = new RunManager(store, repoRoot, { semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 1 } }) });
      const first = limited('default', '3600');
      const queued = pinnedTask();
      store.updateRun(queued.id, { accountPinnedByUser: true });
      await until(() => store.getRun(first.id)?.autoResumeAt !== undefined, 'the default account to run out');
      await until(() => store.getRun(queued.id)?.queueWaitReason?.kind === 'usage-reset', 'the task to wait');
      const record = store.getRun(queued.id);
      expect(record?.agentProfile).toBe('default');
      expect(record?.queueWaitReason).not.toHaveProperty('anyAccount');
      expect(messages(queued.id).some((m) => m.startsWith('Rerouted to'))).toBe(false);
    }, 40_000);
  });

  describe('read-only workflow mid-run fallback', () => {
    const startedByManager = { id: 'm1', name: 'Coding Manager' };
    const readOnlyWorkflow: WorkflowDef = {
      name: 'custom-review',
      source: 'file',
      steps: [{ id: 'review', name: 'Review', prompt: '{{task}}', allowedTools: ['Read', 'Grep', 'Glob', 'Bash'], bashAllowlist: ['gh pr diff'] }],
    };

    it('skips incompatible runners in mid-run fallback and continues on the next compatible account', async () => {
      registerAccounts(['second']);
      manager = new RunManager(store, repoRoot);
      const started = manager.startRun(readOnlyWorkflow, {
        task: 'review PR mock:limit',
        worktree: false,
        runner: 'claude',
        agentProfile: 'default',
        startedByManager,
        managerAgent: {
          note: 'chosen',
          fallback: [
            { provider: 'opencode', profileId: 'default' },
            { provider: 'claude', profileId: 'second' },
          ],
        },
      });
      await until(() => store.getRun(started.id)?.fallbackEpisode?.current !== undefined, 'fallback to reserve compatible successor');
      const record = store.getRun(started.id);
      expect(record?.runner).toBe('claude');
      expect(record?.agentProfile).toBe('second');
      expect(messages(started.id).some((m) => m.includes('fallback skipped opencode') && m.includes('does not enforce'))).toBe(true);
    }, 40_000);

    it('keeps reset-time auto-resume when only incompatible runners remain in a manager fallback list', async () => {
      manager = new RunManager(store, repoRoot);
      const started = manager.startRun(readOnlyWorkflow, {
        task: 'review PR mock:limit',
        worktree: false,
        runner: 'claude',
        agentProfile: 'default',
        startedByManager,
        managerAgent: {
          note: 'chosen',
          fallback: [{ provider: 'opencode', profileId: 'default' }],
        },
      });
      await until(() => store.getRun(started.id)?.autoResumeAt !== undefined, 'reset-time auto-resume armed');
      const record = store.getRun(started.id);
      expect(record?.runner).toBe('claude');
      expect(record?.fallbackEpisode).toBeUndefined();
      expect(record?.steps.some((step) => step.id.startsWith('continue-'))).toBe(false);
    }, 40_000);
  });
});
