import { execFile } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunResult, AgentRunSpec } from '../core/agent-runner.ts';
import { classifyAgentFailure } from '../core/agent-failure-class.ts';
import { emitUsageForTest } from '../core/process-usage.ts';
import { RunStore } from '../runs/store.ts';
import { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import { RunManager } from './run.ts';
import type { WorkflowDef } from './types.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];
const MIB = 1024 * 1024;

// Sessions that stay busy until something ends them, then report a clean end of turn — what the
// claude CLI reports after the memory guard closes it (`enforceMemoryLimit`).
const agent = vi.hoisted(() => ({ specs: [] as AgentRunSpec[], ends: [] as Array<() => void> }));

vi.mock('../git-worktree.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../git-worktree.ts')>()),
  autosaveCommit: vi.fn(async () => 'nothing-to-do'),
  worktreeDiff: vi.fn(async () => ''),
}));

vi.mock('../core/runner-factory.ts', () => ({
  createRunner: () => ({
    backend: 'claude' as const,
    run: async () => ({ text: '', toolCalls: [], tokensUsed: 0 }),
    startSession: (spec: AgentRunSpec) => {
      agent.specs.push(spec);
      let open = true;
      let finish!: (result: AgentRunResult) => void;
      const result = new Promise<AgentRunResult>((resolve) => { finish = resolve; });
      const end = () => {
        if (!open) return;
        open = false;
        finish({ text: 'ok', toolCalls: [], tokensUsed: 0 });
      };
      agent.ends.push(end);
      return { result, sendMessage: () => open, end, interrupt: end, get open() { return open; } };
    },
    interrupt: async () => {},
  }),
}));

const workflow: WorkflowDef = {
  name: 'quick-task', source: 'built-in', steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }],
};

describe('a task stopped by the memory limit', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager | undefined;

  beforeEach(async () => {
    agent.specs.length = 0;
    agent.ends.length = 0;
    vi.stubEnv('CEZ_AUTO_NAMING', '0');
    vi.stubEnv('CEZ_REVIEW_GATE', '0');
    repoRoot = realpathSync(mkdtempSync(join(tmpdir(), 'cez-memory-stop-')));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    writeFileSync(join(repoRoot, '.gitignore'), '.ai/\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    const semaphore = new WorkspaceSemaphore({
      initial: { maxParallel: 4, memoryLimitMb: 100 },
      load: async () => ({ maxParallel: 4, memoryLimitMb: 100 }),
    });
    manager = new RunManager(store, repoRoot, { semaphore });
  });

  afterEach(async () => {
    for (const end of agent.ends) end();
    for (const r of store.listRuns()) manager?.cancel(r.id);
    await vi.waitFor(() => expect(store.listRuns().every((r) => !manager?.isActive(r.id))).toBe(true), { timeout: 15_000 });
    manager?.dispose();
    manager = undefined;
    store.flush();
    vi.unstubAllEnvs();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const overLimit = (runId: string) => emitUsageForTest({ [runId]: { cpuPct: 1, rssBytes: 200 * MIB, procCount: 3 } });
  const settled = async (runId: string) => {
    await vi.waitFor(() => expect(manager!.isActive(runId)).toBe(false), { timeout: 15_000 });
    return store.getRun(runId)!;
  };

  async function runningTask(): Promise<string> {
    const id = manager!.startRun(workflow, { task: 'build it', worktree: true }).id;
    await vi.waitFor(() => expect(agent.specs).toHaveLength(1), { timeout: 15_000 });
    await vi.waitFor(() => expect(store.getRun(id)?.status).toBe('running'), { timeout: 15_000 });
    return id;
  }

  it('settles as failed with the reason, not as a successful finish', async () => {
    const id = await runningTask();
    overLimit(id);
    const record = await settled(id);

    expect(record.status).toBe('failed');
    expect(record.error).toContain('stopped by the memory limit (200 MiB > 100 MiB)');
    expect(record.completionReason).toBeUndefined();
    expect(record.steps.find((s) => s.id === 'task')).toMatchObject({ status: 'failed', error: expect.stringContaining('memory limit') });
    // A stop the user resumes by hand: no automatic resume would rerun the same heavy work.
    expect(record.autoResumeAt).toBeUndefined();
    expect(classifyAgentFailure(record.error)).toBe('other');
  });

  it('does not go on to the next step of the workflow', async () => {
    const twoSteps: WorkflowDef = {
      name: 'plan-build', source: 'built-in',
      steps: [{ id: 'plan', name: 'Plan', prompt: '{{task}}' }, { id: 'build', name: 'Build', prompt: 'build it' }],
    };
    const id = manager!.startRun(twoSteps, { task: 'plan it', worktree: true }).id;
    await vi.waitFor(() => expect(agent.specs).toHaveLength(1), { timeout: 15_000 });
    await vi.waitFor(() => expect(store.getRun(id)?.status).toBe('running'), { timeout: 15_000 });
    overLimit(id);
    const record = await settled(id);

    expect(record.status).toBe('failed');
    expect(agent.specs).toHaveLength(1);
    expect(record.steps.find((s) => s.id === 'plan')?.status).toBe('failed');
    expect(record.steps.find((s) => s.id === 'build')?.status).toBe('pending');
  });

  it('settles a continued turn as failed with the reason too', async () => {
    const id = await runningTask();
    agent.ends[0]!();
    expect((await settled(id)).status).toBe('done');

    expect(manager!.continueRun(id, { text: 'one more thing' })).toEqual({ ok: true });
    await vi.waitFor(() => expect(agent.specs).toHaveLength(2), { timeout: 15_000 });
    await vi.waitFor(() => expect(store.getRun(id)?.status).toBe('running'), { timeout: 15_000 });
    overLimit(id);
    const record = await settled(id);

    expect(record.status).toBe('failed');
    expect(record.error).toContain('stopped by the memory limit (200 MiB > 100 MiB)');
    expect(record.completionReason).toBeUndefined();
  });

  it('still finishes a task that stays under the limit', async () => {
    const id = await runningTask();
    emitUsageForTest({ [id]: { cpuPct: 1, rssBytes: 50 * MIB, procCount: 3 } });
    agent.ends[0]!();
    const record = await settled(id);

    expect(record.status).toBe('done');
    expect(record.error).toBeUndefined();
  });
});
