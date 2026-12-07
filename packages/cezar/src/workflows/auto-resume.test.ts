import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentBackend, AgentRunSpec } from '../core/agent-runner.ts';
import * as runnerFactory from '../core/runner-factory.ts';
import { removeWorktree } from '../git-worktree.ts';
import { graphToSteps, type WorkflowGraph } from './graph.ts';
import { READ_ONLY_PROMPT, READ_ONLY_TOOLS } from './landing.ts';
import { fileURLToPath } from 'node:url';
import { RunStore } from '../runs/store.ts';
import { mergeWriteAgentAccounts } from '../workspace/agent-accounts.ts';
import { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import {
  AUTO_RESUME_GRACE_MS,
  AUTO_RESUME_MISSED_WINDOW_MS,
  MAX_AUTO_RESUMES,
  RunManager,
} from './run.ts';
import { QUICK_TASK_WORKFLOW, type WorkflowDef } from './types.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

// Use the bundled dry-run transport for every selected backend, while capturing the
// shared runner inputs. This checks workflow routing, not another provider's transport.
function mockRunnerSessions(transformSpec: (spec: AgentRunSpec, invocation: number) => AgentRunSpec = (spec) => spec) {
  const sessions: { backend: AgentBackend | undefined; spec: AgentRunSpec }[] = [];
  const createRunner = runnerFactory.createRunner;
  vi.spyOn(runnerFactory, 'createRunner').mockImplementation((backend) => {
    const runner = createRunner('claude');
    const startSession = runner.startSession.bind(runner);
    vi.spyOn(runner, 'startSession').mockImplementation((spec, onEvent, opts) => {
      sessions.push({ backend, spec });
      return startSession(transformSpec(spec, sessions.length), onEvent, opts);
    });
    return runner;
  });
  return sessions;
}

/**
 * Auto-resume after a provider usage limit, end to end through the real engine
 * (spec 2026-08-03-auto-resume-after-usage-limit).
 *
 * The trigger is the bundled mock's `mock:limit` reply — the exact `is_error` result envelope
 * Claude Code emits when the subscription window is exhausted — so what is proven here is the
 * whole chain the feature actually depends on: the CLI's wire shape reaching the record's `error`,
 * the parse, the schedule, and the restart re-arm. Asserting on a hand-written record would prove
 * only the last two, and the first two are where this can silently stop working.
 *
 * Deadline firing is driven through `recover()` or the timer callback directly, without waiting
 * out a real provider window.
 */
describe('a run stopped by a usage limit resumes itself', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager | undefined;
  const savedEnv: Record<string, string | undefined> = {};

  // The real built-in: a queued `quick-task` snapshot is re-resolved against the catalog at
  // dequeue (#1134), so a hand-written one would be swapped for this anyway.
  const workflow: WorkflowDef = QUICK_TASK_WORKFLOW;

  /** Drive one real run to a terminal status. */
  async function settle(runId: string): Promise<void> {
    const terminal = new Set(['done', 'review', 'failed', 'cancelled']);
    const deadline = Date.now() + 20_000;
    while (!terminal.has(store.getRun(runId)?.status ?? '')) {
      if (Date.now() > deadline) throw new Error('run did not finish in time');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  beforeEach(async () => {
    savedEnv.CEZ_DRY_RUN = process.env.CEZ_DRY_RUN;
    savedEnv.CEZ_MOCK_LIMIT_RESET_SECONDS = process.env.CEZ_MOCK_LIMIT_RESET_SECONDS;
    process.env.CEZ_DRY_RUN = '1';
    // Far enough out that the schedule is unambiguous and the timer never fires mid-test.
    process.env.CEZ_MOCK_LIMIT_RESET_SECONDS = '3600';
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-auto-resume-'));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
  });

  afterEach(async () => {
    let teardownError: unknown;
    if (manager) {
      // Cancellation interrupts active provider sessions and removes queued work, but the final
      // lifecycle writes still settle asynchronously. Drain every record before deleting the
      // fixture: a late runs.json save can recreate a child path during rmSync (#804).
      try {
        for (const { id } of store.listRuns()) manager.cancel(id);
        const deadline = Date.now() + 10_000;
        while (store.listRuns().some(({ id }) => manager?.isActive(id))) {
          if (Date.now() >= deadline) throw new Error('timed out waiting for auto-resume runs to stop');
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      } catch (error) {
        teardownError = error;
      } finally {
        // Keep teardown deterministic even when a provider refuses cancellation: the original
        // assertion must still be reported, but this manager must not retain timers/subscriptions
        // or leak the test's environment into the next file.
        manager.dispose();
        manager = undefined;
      }
    }
    vi.restoreAllMocks();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    // If cancellation never drained, keep the fixture so a still-running provider cannot write
    // into a removed path. The teardown error is the useful failure; leaking this temp directory
    // is safer than recreating the ENOENT race this test guards against.
    if (!teardownError) {
      store.flush();
      rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
    if (teardownError) throw teardownError;
  });

  it('schedules the resume for the provider\'s reset instant plus the grace', async () => {
    manager = new RunManager(store, repoRoot);
    const record = manager.startRun(workflow, { task: 'mock:limit ship it', worktree: false });
    await settle(record.id);

    const failed = store.getRun(record.id);
    expect(failed?.status).toBe('failed');
    expect(failed?.error).toContain('Claude AI usage limit reached|');
    // Read the reset instant back out of the message the provider actually sent, and require the
    // schedule to be exactly that plus the grace. Anchoring on the message rather than on
    // wall-clock windows is both the real contract and the only stable assertion — how long the
    // run itself took is a property of the machine, not of this feature.
    const epochSeconds = Number(/usage limit reached\|(\d+)/.exec(failed?.error ?? '')?.[1]);
    expect(Number.isFinite(epochSeconds)).toBe(true);
    expect(Date.parse(failed?.autoResumeAt ?? '')).toBe(epochSeconds * 1_000 + AUTO_RESUME_GRACE_MS);
    // The transcript says so too — the cockpit is not the only place this is auditable.
    const events = store.readEvents(record.id);
    expect(events.some((event) => String(event.message ?? '').includes('resuming automatically at'))).toBe(true);
    // #1489: the stable code, not the text, is what reports key on.
    const reached = events.find((event) => event.code === 'usage_limit.reached');
    expect(reached?.type).toBe('lifecycle');
    expect(reached?.resumeAt).toBe(failed?.autoResumeAt);
  }, 30_000);

  it.each([
    { restart: false, worktree: false },
    { restart: true, worktree: false },
    { restart: false, worktree: true },
    { restart: true, worktree: true },
    { restart: 'queued', worktree: false },
    { restart: 'queued', worktree: true },
    { restart: 'queued-without-counter', worktree: false },
  ])('continues the workflow after a limit (restart=$restart, worktree=$worktree)', async ({ restart, worktree }) => {
    const sessions = mockRunnerSessions();
    const chain: WorkflowDef = {
      name: 'plan-and-review',
      source: 'built-in',
      steps: [
        { id: 'prepare', prompt: 'mock:done prepare the task' },
        { id: 'plan', prompt: '{{task}}', runner: 'claude', allowedTools: ['Read'], bashAllowlist: ['git status'] },
        { id: 'review-plan', prompt: 'mock:done challenge the plan', runner: 'codex' },
      ],
    };
    manager = new RunManager(store, repoRoot);
    const record = manager.startRun(chain, { task: 'mock:limit create a plan', worktree });
    await settle(record.id);
    const failed = store.getRun(record.id);
    expect(failed?.error).toContain('Claude AI usage limit reached|');
    expect(failed?.autoResumeAt).toBeDefined();
    expect(failed?.steps.map((step) => step.status)).toEqual(['done', 'failed', 'pending']);
    const planSession = failed?.steps.find((step) => step.id === 'plan')?.sessionId;
    const originalWorktree = failed?.worktreePath;
    const originalStartedAt = failed?.startedAt;
    const originalBase = failed?.baseBranch;
    expect(originalBase).toBeDefined();
    if (!worktree) {
      writeFileSync(join(repoRoot, 'a.txt'), 'two\n');
      await run('git', ['add', 'a.txt'], { cwd: repoRoot });
      await run('git', [...GIT_ID, 'commit', '-q', '-m', 'work after the interruption'], { cwd: repoRoot });
      expect((await run('git', ['rev-parse', 'HEAD'], { cwd: repoRoot })).stdout.trim()).not.toBe(originalBase);
    }

    if (restart === true) {
      manager.dispose();
      store.flush();
      store = RunStore.open(join(repoRoot, '.ai/cezar'), { keepLive: true });
      manager = new RunManager(store, repoRoot);
    }
    // The mock matches the task text on every turn. Change the reply after the interruption,
    // then drive the real timer through reconciliation without waiting out a provider window.
    store.updateRun(record.id, {
      task: 'mock:done create a plan',
      autoResumeAt: new Date(Date.now() - 1_000).toISOString(),
    });
    if (restart === true) {
      await manager.recover();
    } else {
      // Deliver the existing timer's callback directly, without waiting out the hour-long mock
      // window. Clear its real handle first so teardown leaves no orphan timer behind.
      const scheduler = manager as unknown as {
        autoResumeTimers: Map<string, ReturnType<typeof setTimeout>>;
        fireAutoResume(runId: string): void;
        pump(): Promise<void>;
      };
      // Hold the resumed job in the capacity queue, then restart before it can spawn.
      const pump = typeof restart === 'string' ? vi.spyOn(scheduler, 'pump').mockResolvedValue() : undefined;
      clearTimeout(scheduler.autoResumeTimers.get(record.id));
      store.updateRun(record.id, { autoResumeAt: new Date(Date.now() - 1_000).toISOString() }); // the window has reopened
      scheduler.fireAutoResume(record.id);
      if (pump) {
        expect(store.getRun(record.id)?.status).toBe('queued');
        if (restart === 'queued-without-counter') {
          // Optional/retired accounting state must not turn a recoverable workflow into a
          // fresh run. Its failed step + session still identify exactly where to resume.
          store.updateRun(record.id, { autoResumeAttempts: undefined });
        }
        manager.dispose();
        pump.mockRestore();
        store.flush();
        store = RunStore.open(join(repoRoot, '.ai/cezar'), { keepLive: true });
        manager = new RunManager(store, repoRoot);
        await manager.recover();
      }
    }
    await expect.poll(() => store.getRun(record.id)?.status, { timeout: 20_000 }).toBe('done');
    const resumed = store.getRun(record.id);
    expect(resumed?.steps.map((step) => [step.id, step.status])).toEqual([
      ['prepare', 'done'], ['plan', 'done'], ['review-plan', 'done'],
    ]);
    expect(resumed?.steps.find((step) => step.id === 'prepare')?.iterations).toBe(1);
    expect(resumed?.steps.find((step) => step.id === 'plan')?.sessionId).toBe(planSession);
    expect(resumed?.steps.find((step) => step.id === 'review-plan')?.backend).toBe('codex');
    expect(resumed?.workflowDef).toEqual(chain);
    expect(resumed?.worktreePath).toBe(originalWorktree);
    expect(resumed?.startedAt).toBe(originalStartedAt);
    expect(resumed?.baseBranch).toBe(originalBase);
    expect(resumed?.autoResumeAt).toBeUndefined();
    expect(resumed?.autoResumeAttempts).toBeUndefined();
    expect(sessions.map(({ backend }) => backend)).toEqual(['claude', 'claude', 'claude', 'codex']);
    const resumeSpec = sessions.find(({ spec }) => spec.resume)?.spec;
    expect(resumeSpec).toMatchObject({
      sessionId: planSession, resume: true, allowedTools: ['Read'], bashAllowlist: ['git status'],
      cwd: worktree ? originalWorktree : repoRoot,
    });
  }, 40_000);

  it('resumes the recorded account after the project selects another login', async () => {
    const sessions = mockRunnerSessions();
    savedEnv.CEZ_HOME = process.env.CEZ_HOME;
    process.env.CEZ_HOME = join(repoRoot, 'account-home');
    const originalConfig = join(process.env.CEZ_HOME, 'original');
    const nextConfig = join(process.env.CEZ_HOME, 'next');
    for (const dir of [originalConfig, nextConfig]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'settings.json'), '{}');
    }
    await mergeWriteAgentAccounts((accounts) => {
      accounts.accounts = [
        { id: 'original', provider: 'claude', label: 'Original', configDir: originalConfig, addedAt: '' },
        { id: 'next', provider: 'claude', label: 'Next', configDir: nextConfig, addedAt: '' },
      ];
      accounts.selections[realpathSync(repoRoot)] = { claude: 'original' };
    });
    manager = new RunManager(store, repoRoot);
    const record = manager.startRun(workflow, { task: 'mock:limit use the selected account', worktree: false });
    await settle(record.id);
    expect(store.getRun(record.id)?.steps[0]?.profileId).toBe('original');
    const sessionId = store.getRun(record.id)?.steps[0]?.sessionId;
    await mergeWriteAgentAccounts((accounts) => {
      accounts.selections[realpathSync(repoRoot)] = { claude: 'next' };
    });
    manager.dispose();
    store.updateRun(record.id, {
      task: 'mock:done use the selected account',
      autoResumeAt: new Date(Date.now() - 1_000).toISOString(),
    });
    store.flush();
    store = RunStore.open(join(repoRoot, '.ai/cezar'), { keepLive: true });
    manager = new RunManager(store, repoRoot);
    await manager.recover();
    await expect.poll(() => store.getRun(record.id)?.status, { timeout: 20_000 }).toBe('done');
    expect(sessions).toHaveLength(2);
    expect(sessions[1]?.spec).toMatchObject({
      cwd: repoRoot, sessionId, resume: true, env: { CLAUDE_CONFIG_DIR: originalConfig },
    });
    expect(store.getRun(record.id)?.steps[0]?.profileId).toBe('original');
  }, 40_000);

  it.each(['reclaimed', 'switched to another branch'] as const)(
    'resumes in a task worktree that was %s', async (change) => {
      const sessions = mockRunnerSessions();
      const chain: WorkflowDef = {
        name: 'plan-and-review', source: 'built-in', steps: [
          { id: 'plan', prompt: '{{task}}' },
          { id: 'review', prompt: 'mock:done review the plan' },
        ],
      };
      manager = new RunManager(store, repoRoot);
      const record = manager.startRun(chain, { task: 'mock:limit work in the task tree', worktree: true });
      await settle(record.id);
      const failed = store.getRun(record.id);
      if (!failed?.worktreePath) throw new Error('limited run did not record its task worktree');
      const worktreePath = failed.worktreePath;
      const sessionId = failed.steps[0]?.sessionId;
      const originalBranch = failed.branch;
      const originalBase = failed.baseBranch;
      if (change === 'switched to another branch') {
        await run('git', ['checkout', '-q', '-b', 'agent-plan'], { cwd: worktreePath });
      }
      writeFileSync(join(worktreePath, 'agent-plan.txt'), 'preserve the interrupted task\n');
      await run('git', ['add', 'agent-plan.txt'], { cwd: worktreePath });
      await run('git', [...GIT_ID, 'commit', '-q', '-m', 'agent work before limit'], { cwd: worktreePath });
      manager.dispose();
      if (change === 'reclaimed') {
        // Retention removes only the directory, keeping the task branch for recovery.
        await removeWorktree(repoRoot, worktreePath);
        expect(existsSync(worktreePath)).toBe(false);
        store.updateRun(record.id, { worktreeReclaimedAt: new Date().toISOString() });
      }
      store.updateRun(record.id, {
        task: 'mock:done work in the task tree',
        autoResumeAt: new Date(Date.now() - 1_000).toISOString(),
      });
      store.flush();
      store = RunStore.open(join(repoRoot, '.ai/cezar'), { keepLive: true });
      manager = new RunManager(store, repoRoot);
      await manager.recover();
      await expect.poll(() => store.getRun(record.id)?.status, { timeout: 20_000 }).toBe('done');
      expect(sessions).toHaveLength(3);
      expect(sessions[1]?.spec).toMatchObject({ cwd: worktreePath, sessionId, resume: true });
      expect(sessions[2]?.spec.cwd).toBe(worktreePath);
      expect(readFileSync(join(worktreePath, 'agent-plan.txt'), 'utf8')).toBe('preserve the interrupted task\n');
      expect((await run('git', ['branch', '--show-current'], { cwd: worktreePath })).stdout.trim())
        .toBe(change === 'reclaimed' ? originalBranch : 'agent-plan');
      expect(store.getRun(record.id)?.worktreePath).toBe(worktreePath);
      expect(store.getRun(record.id)?.worktreeReclaimedAt).toBeUndefined();
      expect(store.getRun(record.id)?.baseBranch).toBe(originalBase);
    }, 40_000,
  );

  it('keeps session-only recovery for legacy records without a workflow definition', async () => {
    manager = new RunManager(store, repoRoot);
    const record = manager.startRun(workflow, { task: 'mock:limit legacy task', worktree: false });
    await settle(record.id);
    manager.dispose();
    store.updateRun(record.id, {
      workflowDef: undefined,
      task: 'mock:done legacy task',
      autoResumeAt: new Date(Date.now() - 1_000).toISOString(),
    });
    manager = new RunManager(store, repoRoot);
    await manager.recover();
    await expect.poll(() => store.getRun(record.id)?.status, { timeout: 20_000 }).toBe('done');
    expect(store.getRun(record.id)?.steps.find((step) => step.id === 'continue-1')?.status).toBe('done');
  }, 40_000);

  it.each([
    { transcript: 'intact', legacy: false },
    { transcript: 'missing', legacy: false },
    { transcript: 'malformed', legacy: false },
    // A legacy record whose walk kept the loop count resumes with that exact count; only one
    // with neither falls back to the conservative rule and says so.
    { transcript: 'missing', legacy: 'walk' },
    { transcript: 'malformed', legacy: 'walk' },
    { transcript: 'missing', legacy: 'no-walk' },
    { transcript: 'malformed', legacy: 'no-walk' },
  ] as const)('keeps the check retry budget after restart (transcript=$transcript, legacy=$legacy)', async ({ transcript, legacy }) => {
    // First attempt reaches the failing check; the check's one retry hits the usage limit.
    let durableRetriesAtSpawn: number | undefined;
    const sessions = mockRunnerSessions((spec, invocation) => {
      if (invocation !== 3) return spec;
      // Observe disk before the retried agent starts, without flushing the fixture's store.
      const checkpoint = RunStore.open(join(repoRoot, '.ai/cezar'), { keepLive: true });
      durableRetriesAtSpawn = checkpoint.getRun(record.id)?.steps.find((step) => step.id === 'check')?.retriesUsed;
      return { ...spec, userPrompt: 'mock:limit retry the plan' };
    });
    const chain: WorkflowDef = {
      name: 'bounded-retry', source: 'built-in', steps: [
        { id: 'plan', prompt: '{{task}}' },
        { id: 'review', prompt: 'mock:done review the plan' },
        { id: 'check', command: 'node -e "process.exit(1)"', onFail: { retry: 'plan', max: 1 } },
      ],
    };
    manager = new RunManager(store, repoRoot);
    const record = manager.startRun(chain, { task: 'mock:done create a plan', worktree: false });
    await settle(record.id);
    expect(durableRetriesAtSpawn).toBe(1);
    expect(store.getRun(record.id)?.autoResumeAt).toBeDefined();
    expect(store.getRun(record.id)?.steps.map((step) => step.status)).toEqual(['failed', 'pending', 'pending']);
    manager.dispose();
    store.updateRun(record.id, { autoResumeAt: new Date(Date.now() - 1_000).toISOString() });
    if (legacy) store.updateStep(record.id, 'check', { retriesUsed: undefined });
    if (legacy === 'walk') expect(Object.values(store.getRun(record.id)?.graphState?.loops ?? {})).toEqual([1]);
    if (legacy === 'no-walk') store.updateRun(record.id, { graphState: undefined });
    store.flush();
    const eventsPath = join(repoRoot, '.ai/cezar/runs', `${record.id}.ndjson`);
    if (transcript === 'missing') {
      rmSync(eventsPath);
    } else if (transcript === 'malformed') {
      const lines = readFileSync(eventsPath, 'utf8').split('\n');
      const retryNote = lines.findIndex((line) => line.includes('iteration 1/1, back to'));
      expect(retryNote).toBeGreaterThanOrEqual(0);
      lines[retryNote] = '{malformed retry note';
      writeFileSync(eventsPath, lines.join('\n'));
    }
    store = RunStore.open(join(repoRoot, '.ai/cezar'), { keepLive: true });
    manager = new RunManager(store, repoRoot);
    await manager.recover();
    await expect.poll(() => store.getRun(record.id)?.autoResumeAt, { timeout: 20_000 }).toBeUndefined();
    await expect.poll(() => store.getRun(record.id)?.error, { timeout: 20_000 }).toContain('check "check" failed after 2 attempts');
    expect(sessions).toHaveLength(5);
    expect(sessions[3]?.spec.resume).toBe(true);
    // The pending review retained its first session id; rerunning it still starts a fresh one.
    expect(sessions[4]?.spec.resume).not.toBe(true);
    expect(store.getRun(record.id)?.steps.find((step) => step.id === 'check')?.retriesUsed).toBe(1);
    const accountingNote = store.readEvents(record.id).some((event) =>
      event.stepId === 'check' &&
      event.message === 'check retry accounting unavailable on this older record — no further retries granted',
    );
    expect(accountingNote).toBe(legacy === 'no-walk');
  }, 40_000);

  it('does not spend a successful check\'s retry budget when another check loops through it', async () => {
    const sessions = mockRunnerSessions((spec, invocation) =>
      invocation === 2 ? { ...spec, userPrompt: 'mock:limit retry the plan' } : spec,
    );
    const chain: WorkflowDef = {
      name: 'independent-retries', source: 'built-in', steps: [
        { id: 'plan', prompt: '{{task}}' },
        {
          id: 'first-check',
          command: 'node -e "const fs=require(\'node:fs\'); const p=\'first-check-count\'; const n=fs.existsSync(p)?Number(fs.readFileSync(p,\'utf8\')):0; fs.writeFileSync(p,String(n+1)); process.exit(n===1?1:0)"',
          onFail: { retry: 'plan', max: 1 },
        },
        {
          id: 'second-check',
          command: 'node -e "const fs=require(\'node:fs\'); const p=\'second-check-count\'; const exists=fs.existsSync(p); fs.writeFileSync(p,\'seen\'); process.exit(exists?0:1)"',
          onFail: { retry: 'plan', max: 1 },
        },
      ],
    };
    manager = new RunManager(store, repoRoot);
    const record = manager.startRun(chain, { task: 'mock:done create a plan', worktree: false });
    await settle(record.id);
    expect(store.getRun(record.id)?.autoResumeAt).toBeDefined();
    expect(store.getRun(record.id)?.steps.find((step) => step.id === 'first-check')?.iterations).toBe(1);
    expect(store.getRun(record.id)?.steps.find((step) => step.id === 'first-check')?.retriesUsed).toBe(0);
    manager.dispose();
    store.updateRun(record.id, { autoResumeAt: new Date(Date.now() - 1_000).toISOString() });
    store.flush();
    store = RunStore.open(join(repoRoot, '.ai/cezar'), { keepLive: true });
    manager = new RunManager(store, repoRoot);
    await manager.recover();
    await expect.poll(() => store.getRun(record.id)?.status, { timeout: 20_000 }).toBe('done');
    expect(sessions).toHaveLength(4);
    expect(sessions[2]?.spec.resume).toBe(true);
    expect(sessions[3]?.spec.resume).not.toBe(true);
    expect(store.getRun(record.id)?.steps.find((step) => step.id === 'first-check'))
      .toMatchObject({ iterations: 3, retriesUsed: 1 });
    expect(store.getRun(record.id)?.steps.find((step) => step.id === 'second-check'))
      .toMatchObject({ iterations: 2, retriesUsed: 1 });
  }, 40_000);

  it('preserves nested Codex quota details in both streams and schedules recovery', async () => {
    savedEnv.CEZ_CODEX_BIN = process.env.CEZ_CODEX_BIN;
    process.env.CEZ_CODEX_BIN = fileURLToPath(new URL('../core/__fixtures__/codex/mock-codex-app-server.mjs', import.meta.url));
    manager = new RunManager(store, repoRoot);
    const started = Date.now();
    const record = manager.startRun(workflow, {
      task: 'mock:turn-failed mock:turn-completed-failed mock:nested-limit mock:retry-error',
      runner: 'codex', worktree: false,
    });
    await settle(record.id);
    const message = "You've hit your usage limit. Try again in 60 minutes. [usageLimitExceeded]";
    const failed = store.getRun(record.id);
    expect(failed?.status).toBe('failed');
    expect(failed?.error).toContain(message);
    const resumeAt = Date.parse(failed?.autoResumeAt ?? '');
    expect(resumeAt).toBeGreaterThanOrEqual(started + 3_600_000 + AUTO_RESUME_GRACE_MS);
    expect(resumeAt).toBeLessThanOrEqual(Date.now() + 3_600_000 + AUTO_RESUME_GRACE_MS);
    const events = store.readEvents(record.id);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'error', message }),
      expect.objectContaining({ type: 'session.error', message, fatal: true }),
      expect.objectContaining({ type: 'session.ended', message, reason: 'error' }),
    ]));
  }, 30_000);

  it('schedules a minute-only Codex reset after its whole minute and the existing grace', async () => {
    savedEnv.CEZ_CODEX_BIN = process.env.CEZ_CODEX_BIN;
    process.env.CEZ_CODEX_BIN = fileURLToPath(new URL('../core/__fixtures__/codex/mock-codex-app-server.mjs', import.meta.url));
    manager = new RunManager(store, repoRoot);
    const started = Date.now();
    const record = manager.startRun(workflow, {
      task: 'mock:turn-failed mock:turn-completed-failed mock:nested-limit mock:clock-limit',
      runner: 'codex', worktree: false,
    });
    await settle(record.id);
    const failed = store.getRun(record.id);
    expect(failed?.status).toBe('failed');
    const clock = /Try again at (\d{2}):(\d{2}) \(UTC\)/.exec(failed?.error ?? '');
    expect(clock).not.toBeNull();
    const reset = new Date(started);
    reset.setUTCHours(Number(clock![1]), Number(clock![2]), 0, 0);
    if (reset.getTime() < started) reset.setUTCDate(reset.getUTCDate() + 1);
    expect(failed?.autoResumeAt)
      .toBe(new Date(reset.getTime() + 60_000 + AUTO_RESUME_GRACE_MS).toISOString());
  }, 30_000);

  it('leaves the run plainly failed when the setting is off', async () => {
    manager = new RunManager(store, repoRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { autoResumeOnUsageLimit: false } }),
    });
    const record = manager.startRun(workflow, { task: 'mock:limit ship it', worktree: false });
    await settle(record.id);

    expect(store.getRun(record.id)?.status).toBe('failed');
    expect(store.getRun(record.id)?.autoResumeAt).toBeUndefined();
  }, 30_000);

  it('schedules the next window when the resumed turn hits the limit again, and counts up', async () => {
    const first = new RunManager(store, repoRoot);
    const record = first.startRun(workflow, { task: 'mock:limit ship it', worktree: false });
    await settle(record.id);
    first.dispose();

    // The task text stays `mock:limit`, so the resumed turn walks straight back into a limit —
    // the pathological shape the cap exists for. It must schedule the NEXT window rather than
    // give up or spin.
    store.updateRun(record.id, { autoResumeAt: new Date(Date.now() - 1_000).toISOString() });
    manager = new RunManager(store, repoRoot);
    await manager.recover();

    await expect
      .poll(() => store.getRun(record.id)?.autoResumeAttempts, { timeout: 20_000 })
      .toBe(1);
    await expect
      .poll(() => store.getRun(record.id)?.autoResumeAt, { timeout: 20_000 })
      .toBeDefined();
    expect(store.getRun(record.id)?.status).toBe('failed');
  }, 40_000);

  it('waits out a reset past Node\'s timer limit instead of resuming at once (#2517)', async () => {
    manager = new RunManager(store, repoRoot);
    const record = manager.startRun(workflow, { task: 'mock:limit ship it', worktree: false });
    await settle(record.id);
    expect(store.getRun(record.id)?.status).toBe('failed');

    // A monthly credits reset ~28 days out: past 2^31-1 ms, which Node would fire after 1 ms.
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const deadline = Date.now() + 28 * 24 * 60 * 60_000;
    (manager as unknown as { armAutoResume(id: string, at: number, reason: string): void })
      .armAutoResume(record.id, deadline, 'usage_limit');
    const capped = timers.mock.calls.filter(([, delay]) => delay === 2_147_483_647);
    expect(capped).toHaveLength(1);

    // The capped timer fires with the reset still weeks away: it re-arms, it does not resume.
    // Disarm the real timer first; its callback runs by hand below.
    clearTimeout(timers.mock.results[timers.mock.calls.indexOf(capped[0]!)]!.value as ReturnType<typeof setTimeout>);
    (capped[0]![0] as () => void)();
    const after = store.getRun(record.id);
    expect(after?.status).toBe('failed');
    expect(after?.autoResumeAttempts).toBeUndefined();
    expect(Date.parse(after?.autoResumeAt ?? '')).toBe(deadline);
    expect(timers.mock.calls.filter(([, delay]) => delay === 2_147_483_647)).toHaveLength(2);
    clearTimeout((manager as unknown as { autoResumeTimers: Map<string, ReturnType<typeof setTimeout>> }).autoResumeTimers.get(record.id));
  }, 30_000);

  it('re-arms a persisted reset weeks away across a restart, capped, without resuming early (#2517)', async () => {
    const first = new RunManager(store, repoRoot);
    const record = first.startRun(workflow, { task: 'mock:limit ship it', worktree: false });
    await settle(record.id);
    first.dispose();

    const deadline = Date.now() + 28 * 24 * 60 * 60_000;
    store.updateRun(record.id, { autoResumeAt: new Date(deadline).toISOString() });
    const timers = vi.spyOn(globalThis, 'setTimeout');
    manager = new RunManager(store, repoRoot);
    await manager.recover();

    const scheduler = manager as unknown as { autoResumeTimers: Map<string, ReturnType<typeof setTimeout>> };
    const capped = timers.mock.calls.filter(([, delay]) => delay === 2_147_483_647);
    expect(capped).toHaveLength(1);
    expect(scheduler.autoResumeTimers.has(record.id)).toBe(true);
    // Node fires a too-long delay early; the woken timer must wait, not resume.
    // Disarm the real timer first; its callback runs by hand below.
    clearTimeout(timers.mock.results[timers.mock.calls.indexOf(capped[0]!)]!.value as ReturnType<typeof setTimeout>);
    (capped[0]![0] as () => void)();
    const after = store.getRun(record.id);
    expect(after?.status).toBe('failed');
    expect(after?.autoResumeAttempts).toBeUndefined();
    expect(Date.parse(after?.autoResumeAt ?? '')).toBe(deadline);
    clearTimeout(scheduler.autoResumeTimers.get(record.id));
  }, 30_000);

  it('never leaves a deadline behind: a record with no armed timer heals on the next sweep', async () => {
    // The shape every "timer lost" case reduces to — a restart between the write and the arm, a
    // rebuilt project context, a manager disposed mid-wait. The record is the durable half, so
    // an elapsed deadline nobody is holding must not sit in the cockpit promising a resume.
    const first = new RunManager(store, repoRoot);
    const record = first.startRun(workflow, { task: 'mock:limit ship it', worktree: false });
    await settle(record.id);
    first.dispose(); // drops the timer, keeps the record

    store.updateRun(record.id, {
      autoResumeAt: new Date(Date.now() - 1_000).toISOString(),
      task: 'mock:done ship it',
    });
    // A manager that never runs `recover()` — the reconcile rides the ordinary pump.
    manager = new RunManager(store, repoRoot);
    manager.startRun(workflow, { task: 'mock:done unrelated', worktree: false });

    await expect
      .poll(
        () => store.getRun(record.id)?.steps.find((step) => step.id === 'task')?.status,
        { timeout: 20_000 },
      )
      .toBe('done');
    expect(store.getRun(record.id)?.autoResumeAt).toBeUndefined();
  }, 40_000);

  it('retires the deadline when the resume is refused, instead of promising a past time', async () => {
    const first = new RunManager(store, repoRoot);
    const record = first.startRun(workflow, { task: 'mock:limit ship it', worktree: false });
    await settle(record.id);
    first.dispose();

    // A due deadline on a run with no session left to resume: the reconcile arms it from the
    // record, `continueRun` refuses with "no agent session to resume", and the promise has to go
    // — a hint counting down to an instant that has passed is worse than no hint.
    for (const step of store.getRun(record.id)?.steps ?? []) {
      store.updateStep(record.id, step.id, { sessionId: undefined });
    }
    store.updateRun(record.id, { autoResumeAt: new Date(Date.now() - 1_000).toISOString() });
    manager = new RunManager(store, repoRoot);
    await manager.recover();

    await expect
      .poll(() => store.getRun(record.id)?.autoResumeAt, { timeout: 20_000 })
      .toBeUndefined();
  }, 40_000);

  it('holds the queue while the account is limited — the rest never start', async () => {
    // The reported scenario: five tasks, two slots. The two that start hit the limit and become
    // `scheduled`; the other three must not be walked into the same wall just to be marked
    // scheduled too. Before the hold existed this drained the whole queue in ~500 ms.
    manager = new RunManager(store, repoRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 2 } }),
    });
    // Isolated worktrees — the default, and the shape that matters here: an in-place run parks
    // on the repo-root lease (#438) instead of holding a slot, which is a different queue rule
    // altogether and would mask what this test is about.
    const runs = [1, 2, 3, 4, 5].map((n) =>
      manager!.startRun(workflow, { task: `mock:limit task ${n}` }),
    );

    // Two schedules is the whole story: exactly the two that had slots ever ran.
    await expect
      .poll(
        () => runs.filter((r) => store.getRun(r.id)?.autoResumeAt !== undefined).length,
        { timeout: 20_000 },
      )
      .toBe(2);
    // Give a stampede every chance to happen before asserting it did not.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const started = runs.filter((r) => store.getRun(r.id)?.startedAt !== undefined);
    expect(started).toHaveLength(2);
    expect(runs.filter((r) => store.getRun(r.id)?.status === 'queued')).toHaveLength(3);

    // …and the hold is exactly as wide as the limit, with no restart and no timer needed:
    // cancelling both schedules releases the queue, the next pair takes their slots — and then
    // promptly holds it again by hitting the same limit, which is the mechanism working rather
    // than failing. One task never runs at all, which is the entire point.
    for (const run of started) manager.cancelAutoResume(run.id);
    await expect
      .poll(
        () => runs.filter((r) => store.getRun(r.id)?.startedAt !== undefined).length,
        { timeout: 20_000 },
      )
      .toBe(4);
    expect(runs.filter((r) => store.getRun(r.id)?.status === 'queued')).toHaveLength(1);
  }, 60_000);

  it('never holds a command-only workflow behind the account hold (#2094)', async () => {
    manager = new RunManager(store, repoRoot);
    const limited = manager.startRun(workflow, { task: 'mock:limit first' });
    await expect.poll(() => store.getRun(limited.id)?.autoResumeAt, { timeout: 20_000 }).toBeDefined();
    const commandOnly: WorkflowDef = { name: 'cmd-only', steps: [{ id: 'echo', command: 'true' }] } as WorkflowDef;
    const cmd = manager.startRun(commandOnly, { task: 'tick' });
    await settle(cmd.id);
    expect(store.getRun(cmd.id)?.status).not.toBe('queued');
    // An agent run on the same account still waits.
    const agent = manager.startRun(workflow, { task: 'second agent run' });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(store.getRun(agent.id)?.status).toBe('queued');
  }, 60_000);

  it('holds in-place runs too, which dequeue long before they spawn', async () => {
    // The reported case. A `worktree: false` run parks on the exclusive repo-root lease (#438),
    // and a run parked there holds no slot (#347) — so the queue advances behind it and the
    // dequeue-time gate is long past by the time it spawns. Measured before the spawn-time
    // check: four of five started. In-place runs serialize on that lease, so exactly ONE gets
    // as far as the limit and the rest never start.
    manager = new RunManager(store, repoRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 2 } }),
    });
    const runs = [1, 2, 3, 4, 5].map((n) =>
      manager!.startRun(workflow, { task: `mock:limit inplace ${n}`, worktree: false }),
    );

    await expect
      .poll(
        () => runs.filter((r) => store.getRun(r.id)?.autoResumeAt !== undefined).length,
        { timeout: 20_000 },
      )
      .toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(runs.filter((r) => store.getRun(r.id)?.startedAt !== undefined)).toHaveLength(1);
    // Handed back untouched — plain `queued`, no half-started record left behind.
    expect(runs.filter((r) => store.getRun(r.id)?.status === 'queued')).toHaveLength(4);
  }, 60_000);

  it('keeps the account held while a resume is in flight, until a turn proves the window', async () => {
    manager = new RunManager(store, repoRoot);
    const record = manager.startRun(workflow, { task: 'mock:limit ship it', worktree: false });
    await settle(record.id);
    const account = `claude:default`;
    expect([...manager.accountHolds().deadline]).toContain(account);

    // The moment the resume fires, `autoResumeAt` is gone — and if the hold ended there, every
    // queued task would dequeue and walk to the lease on EVERY cycle. That churn is what the
    // in-flight clause exists to stop, so the hold has to survive this state.
    store.updateRun(record.id, {
      status: 'queued',
      autoResumeAt: undefined,
      autoResumeAttempts: 1,
    });
    // …now an IN-FLIGHT hold rather than a deadline one: it blocks fresh work, but not another
    // resume (see `accountHeldFor`).
    expect([...manager.accountHolds().inFlight]).toContain(account);
    store.updateRun(record.id, { status: 'running' });
    expect([...manager.accountHolds().inFlight]).toContain(account);

    // A completed turn is the only evidence the window reopened — that clears the counter and
    // the hold with it. (The engine does this at every turn end; done here as the state change.)
    store.updateRun(record.id, { status: 'waiting', autoResumeAttempts: undefined });
    const settled = manager.accountHolds();
    expect(settled.deadline.size + settled.inFlight.size).toBe(0);
  }, 30_000);

  it('lets two resumes on one account both run — they must not hold each other', async () => {
    // The deadlock this exists to prevent, seen live: two tasks hit the limit together, both
    // schedule, both fire — and if a resume in flight holds the account, each waits for the
    // other to prove a window neither will ever get to test. Everything in the workspace stops.
    const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 2 } });
    const first = new RunManager(store, repoRoot, { semaphore });
    const runs = [1, 2].map((n) => first.startRun(workflow, { task: `mock:limit pair ${n}` }));
    for (const run of runs) await settle(run.id);
    // A run reads `failed` a moment before its terminal cleanup arms the resume; under a loaded
    // suite that gap is observable, so wait for the schedule as the other pair tests do.
    await expect
      .poll(() => runs.filter((r) => store.getRun(r.id)?.autoResumeAt !== undefined).length, { timeout: 20_000 })
      .toBe(2);
    first.dispose();

    // Both windows reopen together — the exact state the live deadlock started from. The task
    // text is swapped so the resumed turns can finish instead of re-limiting (that loop is
    // covered above); what is under test is whether they run AT ALL.
    for (const run of runs) {
      store.updateRun(run.id, {
        autoResumeAt: new Date(Date.now() - 1_000).toISOString(),
        task: 'mock:done pair',
      });
    }
    manager = new RunManager(store, repoRoot, { semaphore });
    await manager.recover();

    await expect
      .poll(
        () =>
          runs.filter((r) => store.getRun(r.id)?.steps.some((s) => s.id === 'task' && s.status === 'done'))
            .length,
        { timeout: 25_000 },
      )
      .toBe(2);
  }, 60_000);

  it('watchdog: an idle queue with no appointment behind the hold starts work anyway', async () => {
    manager = new RunManager(store, repoRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 1 } }),
    });
    const limited = manager.startRun(workflow, { task: 'mock:limit holder' });
    await settle(limited.id);
    const waiting = manager.startRun(workflow, { task: 'mock:done work' });
    await expect.poll(() => store.getRun(waiting.id)?.status, { timeout: 10_000 }).toBe('queued');

    // While a real appointment is ahead, sitting still is CORRECT and the watchdog must not
    // touch it — otherwise the failsafe becomes the stampede.
    await manager.rescueStalledQueue();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(store.getRun(waiting.id)?.startedAt).toBeUndefined();

    // Now the wedge: the holder keeps holding but has no deadline anyone is waiting for, and
    // nothing is running. Whatever caused it, the queue must not be stuck there.
    store.updateRun(limited.id, {
      status: 'queued',
      autoResumeAt: undefined,
      autoResumeAttempts: 1,
    });
    expect(manager.accountHolds().inFlight.size).toBe(1);

    await manager.rescueStalledQueue();
    await expect
      .poll(() => store.getRun(waiting.id)?.startedAt, { timeout: 20_000 })
      .toBeDefined();
  }, 60_000);

  it('watchdog: an in-place run it forces through is not handed back at the repo-root gate', async () => {
    // The same wedge as above, but the rescued run is `worktree: false` — and that is the case
    // the spawn path asks the hold question TWICE for: once at the top of `execute`, and again
    // after the exclusive repo-root lease is granted. A force override consumed by the first gate
    // leaves the second one to hand the run straight back, `dropActive` releases the slot, an
    // ordinary pump starts nothing, and sixty seconds later the watchdog repeats the whole cycle
    // — the queue never unwedges and the transcript fills with identical held-in-the-queue notes.
    manager = new RunManager(store, repoRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 1 } }),
    });
    const limited = manager.startRun(workflow, { task: 'mock:limit holder', worktree: false });
    await settle(limited.id);
    const waiting = manager.startRun(workflow, { task: 'mock:done work', worktree: false });
    await expect.poll(() => store.getRun(waiting.id)?.status, { timeout: 10_000 }).toBe('queued');

    // Wedge it: the holder holds with no deadline anyone is waiting for, and nothing is running.
    store.updateRun(limited.id, {
      status: 'queued',
      autoResumeAt: undefined,
      autoResumeAttempts: 1,
    });
    expect(manager.accountHolds().inFlight.size).toBe(1);

    await manager.rescueStalledQueue();
    await expect.poll(() => store.getRun(waiting.id)?.startedAt, { timeout: 20_000 }).toBeDefined();
    // …and it STAYS started. A bounce at the second gate shows up as a return to `queued` with
    // `startedAt` cleared, which is exactly what the first assertion alone would miss.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(store.getRun(waiting.id)?.status).not.toBe('queued');
    expect(
      store
        .readEvents(waiting.id)
        .some((event) => String(event.message ?? '').includes('held in the queue')),
    ).toBe(false);
  }, 60_000);

  it('retires a deadline no timer is holding when the setting is off', async () => {
    // The population `reconcileAutoResumes` exists for — a record promising a resume that no
    // timer is holding — met by the setting being off: cezar restarted while it was off, the
    // config was hand-edited, or the project context was disposed mid-wait. Sweeping only the
    // armed timers leaves the deadline on the record, and a live `autoResumeAt` is not cosmetic:
    // `accountHolds()` reads it as a hold, so nothing new starts on that account, and the cockpit
    // shows a `scheduled` row for a resume that will never come.
    const first = new RunManager(store, repoRoot);
    const record = first.startRun(workflow, { task: 'mock:limit ship it', worktree: false });
    await settle(record.id);
    expect(store.getRun(record.id)?.autoResumeAt).toBeDefined();
    first.dispose(); // the timer is gone; the deadline is not

    manager = new RunManager(store, repoRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { autoResumeOnUsageLimit: false } }),
    });
    await manager.recover();

    await expect
      .poll(() => store.getRun(record.id)?.autoResumeAt, { timeout: 5_000 })
      .toBeUndefined();
    expect(manager.accountHolds().deadline.size).toBe(0);
    expect(
      store
        .readEvents(record.id)
        .some((event) => String(event.message ?? '').includes('automatic resume cancelled')),
    ).toBe(true);
  }, 40_000);

  it('watchdog: re-adopts a queued record the engine has no work item for', async () => {
    // The worst shape a queue can be in — and the one a live workspace ended up in: every record
    // says `queued`, several with a pending `continue-N` step, and the engine holds nothing for
    // any of them. `pump()` iterates its own queue, so such a run is invisible to it and would
    // sit there for good: neither running, nor failed, nor ever going to happen.
    const first = new RunManager(store, repoRoot);
    const record = first.startRun(workflow, { task: 'mock:done orphan', worktree: false });
    await settle(record.id);
    first.dispose();
    // Back to `queued` with nobody holding the work item — exactly what the engine sees after
    // losing one, and what a restart would otherwise be the only cure for.
    store.updateRun(record.id, { status: 'queued', finishedAt: undefined, startedAt: undefined });

    manager = new RunManager(store, repoRoot); // deliberately NO recover()
    await manager.rescueStalledQueue();

    await expect
      .poll(() => store.getRun(record.id)?.status, { timeout: 20_000 })
      .not.toBe('queued');
  }, 60_000);

  it('a re-limited resume holds the other resumes back', async () => {
    // What the live workspace showed: several windows reopen together, every resume is let
    // through, and each one re-limits — four `scheduled` where two was the answer. The moment one
    // probe meets the limit again its DEADLINE hold binds everyone on that account, resumes
    // included; only an IN-FLIGHT hold (nothing proven yet) leaves other resumes alone.
    //
    // One slot, so "who got to spawn" is unambiguous. Two scheduled runs have to be built in
    // sequence, because the hold — correctly — stops the second from ever starting otherwise.
    const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 1 } });
    const first = new RunManager(store, repoRoot, { semaphore });
    const a = first.startRun(workflow, { task: 'mock:limit probe a' });
    await settle(a.id);
    first.cancelAutoResume(a.id); // release the hold so b can take its turn
    const b = first.startRun(workflow, { task: 'mock:limit probe b' });
    await settle(b.id);
    first.dispose();

    const runs = [a, b];
    for (const run of runs) {
      store.updateRun(run.id, { autoResumeAt: new Date(Date.now() - 1_000).toISOString() });
    }
    manager = new RunManager(store, repoRoot, { semaphore });
    await manager.recover();

    // Exactly one probe spawns and meets the limit; the other's continuation never runs.
    const spawned = () =>
      runs.filter((r) =>
        store.getRun(r.id)?.steps.some((s) => s.id === 'task' && s.iterations > 1 && s.status === 'failed'),
      ).length;
    await expect.poll(spawned, { timeout: 30_000 }).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(spawned()).toBe(1);
  }, 90_000);

  it('holds only the limited account — other accounts keep running', async () => {
    manager = new RunManager(store, repoRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 1 } }),
    });
    const limited = manager.startRun(workflow, { task: 'mock:limit claude work', worktree: false });
    await settle(limited.id);
    expect(store.getRun(limited.id)?.autoResumeAt).toBeDefined();

    // A second login on the same backend is a second budget (spec 2026-07-29-agent-profiles), so
    // a limit on one must not stall the other. Same shape as a different backend entirely.
    const other = manager.startRun(workflow, {
      task: 'mock:done other account',
      worktree: false,
      agentProfile: 'second',
    });
    await expect
      .poll(() => store.getRun(other.id)?.startedAt, { timeout: 20_000 })
      .toBeDefined();
  }, 60_000);

  describe('when the configured default account is not the built-in one (#1722)', () => {
    async function limitedOnConfiguredDefault(): Promise<string> {
      const acmeDir = join(repoRoot, '.acme-claude');
      mkdirSync(acmeDir, { recursive: true });
      writeFileSync(join(acmeDir, '.credentials.json'), '{}');
      await mergeWriteAgentAccounts((accounts) => {
        accounts.accounts = [{ id: 'acme', provider: 'claude', label: 'Acme', configDir: acmeDir, addedAt: '' }];
        accounts.defaults.claude = 'acme';
      });
      manager = new RunManager(store, repoRoot, {
        semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 1 } }),
      });
      const limited = manager.startRun(workflow, { task: 'mock:limit on the default', worktree: false });
      await settle(limited.id);
      expect(store.getRun(limited.id)?.agentProfile).toBeUndefined();
      expect(store.getRun(limited.id)?.steps[0]?.profileId).toBe('acme');
      // The hold resolves through the accounts file, which loads asynchronously.
      await expect.poll(() => [...manager!.accountHolds().deadline], { timeout: 10_000 }).toEqual(['claude:acme']);
      return limited.id;
    }

    it('holds the account the run really ran on, and lets the built-in login start', async () => {
      await limitedOnConfiguredDefault();
      const other = manager!.startRun(workflow, { task: 'mock:done explicit default', worktree: false, agentProfile: 'default' });
      await expect.poll(() => store.getRun(other.id)?.startedAt, { timeout: 20_000 }).toBeDefined();
    }, 60_000);

    it('keeps explicit-acme and absent-profile runs queued, naming the right account', async () => {
      await limitedOnConfiguredDefault();
      const explicit = manager!.startRun(workflow, { task: 'mock:done explicit acme', worktree: false, agentProfile: 'acme' });
      const absent = manager!.startRun(workflow, { task: 'mock:done absent profile', worktree: false });
      await expect
        .poll(() => [explicit.id, absent.id].map((id) => store.getRun(id)?.queueWaitReason?.kind), { timeout: 20_000 })
        .toEqual(['usage-reset', 'usage-reset']);
      await new Promise((resolve) => setTimeout(resolve, 500));
      for (const id of [explicit.id, absent.id]) {
        expect(store.getRun(id)?.startedAt).toBeUndefined();
        expect(store.getRun(id)?.status).toBe('queued');
      }
    }, 60_000);
  });

  it('never resumes a task the user resigned from — archived is archived', async () => {
    manager = new RunManager(store, repoRoot);
    const resigned = manager.startRun(workflow, { task: 'mock:limit ship it', worktree: false });
    await settle(resigned.id);
    expect(store.getRun(resigned.id)?.autoResumeAt).toBeDefined();

    // What the archive route does, and what `cancelAutoResume` guarantees on its own.
    expect(manager.cancelAutoResume(resigned.id)).toBe(true);
    store.setArchived(resigned.id, true);
    expect(store.getRun(resigned.id)?.autoResumeAt).toBeUndefined();

    // …and no later sweep may bring it back, however the deadline got there.
    store.updateRun(resigned.id, { autoResumeAt: new Date(Date.now() - 1_000).toISOString() });
    const second = new RunManager(store, repoRoot);
    await second.recover();
    await expect
      .poll(() => store.getRun(resigned.id)?.autoResumeAt, { timeout: 10_000 })
      .toBeUndefined();
    expect(store.getRun(resigned.id)?.steps.some((step) => step.id === 'continue-1')).toBe(false);
    second.dispose();
  }, 40_000);

  it('lets a long-missed deadline expire instead of reviving a task from another era', async () => {
    const first = new RunManager(store, repoRoot);
    const record = first.startRun(workflow, { task: 'mock:limit ship it', worktree: false });
    await settle(record.id);
    first.dispose();

    // Overnight is the case the feature is for and still resumes (covered above); a deadline
    // this old is not that promise any more.
    store.updateRun(record.id, {
      autoResumeAt: new Date(Date.now() - AUTO_RESUME_MISSED_WINDOW_MS - 60_000).toISOString(),
    });
    manager = new RunManager(store, repoRoot);
    await manager.recover();

    expect(store.getRun(record.id)?.autoResumeAt).toBeUndefined();
    expect(store.getRun(record.id)?.steps.some((step) => step.id === 'continue-1')).toBe(false);
    const events = store.readEvents(record.id);
    expect(events.some((event) => String(event.message ?? '').includes('automatic resume expired'))).toBe(true);
  }, 40_000);

  it('cancels one task without touching another that is waiting out the same window', async () => {
    manager = new RunManager(store, repoRoot);
    const kept = manager.startRun(workflow, { task: 'mock:limit keep this one', worktree: false });
    await settle(kept.id);
    // A second ACCOUNT, so the first one's hold does not park this run in the queue — the two
    // mechanisms are independent and this test is about the per-task cancel.
    const dropped = manager.startRun(workflow, {
      task: 'mock:limit drop this one',
      worktree: false,
      agentProfile: 'second',
    });
    await settle(dropped.id);
    expect(store.getRun(kept.id)?.autoResumeAt).toBeDefined();
    expect(store.getRun(dropped.id)?.autoResumeAt).toBeDefined();

    manager.cancelAutoResume(dropped.id);

    expect(store.getRun(dropped.id)?.autoResumeAt).toBeUndefined();
    expect(store.getRun(kept.id)?.autoResumeAt).toBeDefined();
  }, 40_000);

  it('cancels an armed resume when the setting is switched off mid-wait', async () => {
    // The real seam: a config PUT refreshes the shared semaphore, which pumps every manager.
    let enabled = true;
    const semaphore = new WorkspaceSemaphore({
      initial: { autoResumeOnUsageLimit: true },
      load: async () => ({ maxParallel: 2, memoryLimitMb: null, autoResumeOnUsageLimit: enabled }),
    });
    manager = new RunManager(store, repoRoot, { semaphore });
    const record = manager.startRun(workflow, { task: 'mock:limit ship it', worktree: false });
    await settle(record.id);
    expect(store.getRun(record.id)?.autoResumeAt).toBeDefined();

    enabled = false;
    await semaphore.refresh();
    expect(semaphore.autoResumeOnUsageLimit()).toBe(false);

    // The deadline is gone from the record too — leaving it would keep the thread promising a
    // resume that will never come.
    await expect.poll(() => store.getRun(record.id)?.autoResumeAt, { timeout: 5_000 }).toBeUndefined();
    const events = store.readEvents(record.id);
    expect(events.some((event) => String(event.message ?? '').includes('automatic resume cancelled'))).toBe(true);
  }, 30_000);

  it('stops scheduling once the consecutive-resume cap is spent, and says why', async () => {
    manager = new RunManager(store, repoRoot);
    const record = manager.startRun(workflow, { task: 'mock:limit ship it', worktree: false });
    // Pre-load the counter so THIS failure is the one past the cap.
    store.updateRun(record.id, { autoResumeAttempts: MAX_AUTO_RESUMES });
    await settle(record.id);

    expect(store.getRun(record.id)?.autoResumeAt).toBeUndefined();
    const events = store.readEvents(record.id);
    expect(events.some((event) => String(event.message ?? '').includes('automatic resume cap reached'))).toBe(true);
  }, 30_000);

  it('re-arms across a restart and resumes the task from its last session', async () => {
    const first = new RunManager(store, repoRoot);
    const record = first.startRun(workflow, { task: 'mock:limit ship it', worktree: false });
    await settle(record.id);
    expect(store.getRun(record.id)?.autoResumeAt).toBeDefined();
    first.dispose();

    // cezar was down when the window reopened — the deadline is already in the past, which the
    // re-arm floors to "fire now". The task text is swapped because a continuation carries the
    // run's own task back into the prompt (`hydrateQueuedContinuation`), and the mock replies to
    // `mock:limit` wherever it appears — this test is about the resume completing, not looping
    // (which the case below covers).
    store.updateRun(record.id, {
      autoResumeAt: new Date(Date.now() - 1_000).toISOString(),
      task: 'mock:done ship it',
    });
    manager = new RunManager(store, repoRoot);
    await manager.recover();

    // Not just "a continuation was enqueued": a deferred continuation sits at `queued` until
    // something pumps the manager, so the resume is only real once its step RUNS and settles.
    await expect
      .poll(
        () => store.getRun(record.id)?.steps.find((step) => step.id === 'task')?.status,
        { timeout: 20_000 },
      )
      .toBe('done');
    // The run settles a beat after its last step (settle-time checks are async): poll it too.
    await expect.poll(() => store.getRun(record.id)?.status, { timeout: 5_000 }).toMatch(/^(done|review)$/);
    const events = store.readEvents(record.id);
    expect(events.some((event) => String(event.message ?? '').includes('resuming automatically (1/12)'))).toBe(true);
    expect(events.find((event) => event.code === 'usage_limit.reset')).toMatchObject({
      type: 'lifecycle', reason: 'limit', attempt: 1, max: 12,
    });
  }, 40_000);

  type Scheduler = {
    autoResumeTimers: Map<string, ReturnType<typeof setTimeout>>;
    fireAutoResume(runId: string): void;
    pump(): Promise<void>;
    lifecycle: { acquireAgentLease(runId: string): Promise<() => void> };
  };
  /** Deliver the armed timer's callback now, clearing its real handle first. */
  function fireNow(runId: string): Scheduler {
    const scheduler = manager as unknown as Scheduler;
    clearTimeout(scheduler.autoResumeTimers.get(runId));
    store.updateRun(runId, { autoResumeAt: new Date(Date.now() - 1_000).toISOString() }); // the window has reopened
    scheduler.fireAutoResume(runId);
    return scheduler;
  }
  async function restartAndRecover(): Promise<void> {
    manager?.dispose();
    store.flush();
    store = RunStore.open(join(repoRoot, '.ai/cezar'), { keepLive: true });
    manager = new RunManager(store, repoRoot);
    await manager.recover();
  }

  // #1597 rides through both rebuilt-input paths: a read-only task must never gain write tools.
  it.each(['auto-resume', 'queued auto-resume across a restart', 'queued before it started'] as const)(
    'keeps a read-only task read-only (%s)', async (path) => {
      const sessions = mockRunnerSessions();
      manager = new RunManager(store, repoRoot);
      if (path === 'queued before it started') {
        const pump = vi.spyOn(manager as unknown as Scheduler, 'pump').mockResolvedValue();
        const record = manager.startRun(workflow, { task: 'mock:done answer a question', readOnly: true });
        expect(store.getRun(record.id)?.status).toBe('queued');
        pump.mockRestore();
        await restartAndRecover();
        await settle(record.id);
        expect(sessions).toHaveLength(1);
        expect(sessions[0]?.spec.allowedTools).toEqual(READ_ONLY_TOOLS);
        return;
      }
      const record = manager.startRun(workflow, { task: 'mock:limit answer a question', readOnly: true });
      await settle(record.id);
      const failed = store.getRun(record.id);
      expect(failed?.autoResumeAt).toBeDefined();
      expect(sessions[0]?.spec.allowedTools).toEqual(READ_ONLY_TOOLS);
      const recordedPrompt = failed?.systemPrompt;
      expect(recordedPrompt).toContain(READ_ONLY_PROMPT);
      store.updateRun(record.id, { task: 'mock:done answer a question' });
      if (path === 'auto-resume') {
        fireNow(record.id);
      } else {
        const pump = vi.spyOn(manager as unknown as Scheduler, 'pump').mockResolvedValue();
        fireNow(record.id);
        expect(store.getRun(record.id)?.status).toBe('queued');
        pump.mockRestore();
        await restartAndRecover();
      }
      await expect.poll(() => store.getRun(record.id)?.status, { timeout: 20_000 }).toMatch(/^(done|review)$/);
      expect(sessions).toHaveLength(2);
      expect(sessions[1]?.spec).toMatchObject({ resume: true, cwd: repoRoot, allowedTools: READ_ONLY_TOOLS });
      // The recorded prompt is reused, not re-composed around itself.
      expect(store.getRun(record.id)?.systemPrompt).toBe(recordedPrompt);
    }, 40_000,
  );

  it('holds the task worktree\'s agent lease while the resumed step runs', async () => {
    const leased: string[] = [];
    const sessions = mockRunnerSessions((spec, invocation) => {
      if (invocation === 2) leased.push(...held);
      return spec;
    });
    const held: string[] = [];
    const chain: WorkflowDef = {
      name: 'plan-and-review', source: 'built-in', steps: [
        { id: 'plan', prompt: '{{task}}' },
        { id: 'review', prompt: 'mock:done review the plan' },
      ],
    };
    manager = new RunManager(store, repoRoot);
    const { lifecycle } = manager as unknown as Scheduler;
    const acquire = lifecycle.acquireAgentLease.bind(lifecycle);
    vi.spyOn(lifecycle, 'acquireAgentLease').mockImplementation(async (runId) => {
      const release = await acquire(runId);
      held.push(runId);
      return () => {
        held.splice(held.indexOf(runId), 1);
        release();
      };
    });
    const record = manager.startRun(chain, { task: 'mock:limit work in the task tree', worktree: true });
    await settle(record.id);
    expect(store.getRun(record.id)?.autoResumeAt).toBeDefined();
    expect(held).toEqual([]);
    store.updateRun(record.id, { task: 'mock:done work in the task tree' });
    fireNow(record.id);
    await expect.poll(() => store.getRun(record.id)?.status, { timeout: 20_000 }).toMatch(/^(done|review)$/);
    expect(sessions[1]?.spec).toMatchObject({ resume: true, cwd: store.getRun(record.id)?.worktreePath });
    expect(leased).toEqual([record.id]);
  }, 40_000);

  it('resumes a graph-native workflow at its interrupted agent node', async () => {
    const sessions = mockRunnerSessions();
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'prepare', type: 'agent', prompt: 'mock:done prepare' },
        { id: 'plan', type: 'agent', prompt: '{{task}}' },
        { id: 'review', type: 'agent', prompt: 'mock:done review the plan' },
        { id: 'ok', type: 'end', status: 'success' },
      ],
      edges: [
        { from: 'start', to: 'prepare' },
        { from: 'prepare', to: 'plan' },
        { from: 'plan', to: 'review' },
        { from: 'review', to: 'ok' },
      ],
    };
    manager = new RunManager(store, repoRoot);
    const record = manager.startRun(
      { name: 'graph', source: 'file', steps: graphToSteps(graph), graph },
      { task: 'mock:limit plan it', worktree: false },
    );
    await settle(record.id);
    const failed = store.getRun(record.id);
    expect(failed?.autoResumeAt).toBeDefined();
    const planSession = failed?.steps.find((step) => step.id === 'plan')?.sessionId;
    store.updateRun(record.id, { task: 'mock:done plan it' });
    fireNow(record.id);
    await expect.poll(() => store.getRun(record.id)?.status, { timeout: 20_000 }).toMatch(/^(done|review)$/);
    const resumed = store.getRun(record.id);
    expect(resumed?.steps.map((step) => [step.id, step.status])).toEqual([
      ['prepare', 'done'], ['plan', 'done'], ['review', 'done'],
    ]);
    expect(resumed?.steps.find((step) => step.id === 'prepare')?.iterations).toBe(1);
    expect(sessions).toHaveLength(4);
    expect(sessions[2]?.spec).toMatchObject({ sessionId: planSession, resume: true });
  }, 40_000);

  it('cancelling a fired resume while it waits in the queue starts nothing', async () => {
    const sessions = mockRunnerSessions();
    const chain: WorkflowDef = {
      name: 'plan-and-review', source: 'built-in', steps: [
        { id: 'plan', prompt: '{{task}}' },
        { id: 'review', prompt: 'mock:done review the plan' },
      ],
    };
    manager = new RunManager(store, repoRoot);
    const record = manager.startRun(chain, { task: 'mock:limit plan it', worktree: false });
    await settle(record.id);
    store.updateRun(record.id, { task: 'mock:done plan it' });
    const pump = vi.spyOn(manager as unknown as Scheduler, 'pump').mockResolvedValue();
    fireNow(record.id);
    expect(store.getRun(record.id)?.status).toBe('queued');
    manager.cancel(record.id);
    pump.mockRestore();
    await (manager as unknown as Scheduler).pump();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(store.getRun(record.id)?.status).toBe('cancelled');
    expect(store.getRun(record.id)?.autoResumeAt).toBeUndefined();
    expect(sessions).toHaveLength(1);
  }, 30_000);

  it('a failed agent behind a wired failed port never hijacks a later restart cursor', async () => {
    const sessions = mockRunnerSessions();
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'plan', type: 'agent', prompt: '{{task}}' },
        { id: 'note', type: 'check', command: 'true' },
        { id: 'ok', type: 'end', status: 'success' },
      ],
      edges: [
        { from: 'start', to: 'plan' },
        { from: 'plan', to: 'note' },
        { from: 'plan.failed', to: 'note' },
        { from: 'note', to: 'ok' },
      ],
    };
    manager = new RunManager(store, repoRoot);
    const record = manager.startRun(
      { name: 'graph', source: 'file', steps: graphToSteps(graph), graph },
      { task: 'mock:limit plan it', worktree: false },
    );
    await settle(record.id);
    const walked = store.getRun(record.id);
    expect(walked?.steps.find((step) => step.id === 'plan')?.status).toBe('failed');
    expect(walked?.steps.find((step) => step.id === 'plan')?.error).toContain('usage limit reached|');
    // cezar died while the walk was on the check node.
    store.updateRun(record.id, {
      status: 'running',
      finishedAt: undefined,
      graphState: { loops: {}, taken: [], ...walked?.graphState, cursor: 'note' },
    });
    await restartAndRecover();
    await expect.poll(() => store.getRun(record.id)?.status, { timeout: 20_000 }).toMatch(/^(done|review)$/);
    expect(sessions).toHaveLength(1);
    const events = store.readEvents(record.id);
    expect(events.some((event) => String(event.message ?? '').includes('resuming the workflow at "note" after a restart'))).toBe(true);
  }, 40_000);
});
