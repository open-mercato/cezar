import { execFile } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunResult, AgentRunSpec } from '../core/agent-runner.ts';
import { emitUsageForTest } from '../core/process-usage.ts';
import { RunStore } from '../runs/store.ts';
import { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import { RunManager } from './run.ts';
import type { WorkflowDef } from './types.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];
const MIB = 1024 * 1024;

const agent = vi.hoisted(() => ({ specs: [] as AgentRunSpec[], ends: [] as Array<() => void> }));
// What the tree really holds (PSS on Linux), as process-usage would measure it.
const measured = vi.hoisted(() => ({ bytes: 0, calls: [] as Array<[string, number, number]> }));

vi.mock('../core/process-usage.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../core/process-usage.ts')>()),
  guardedTreeBytes: async (runId: string, usage: { rssBytes: number }, limitBytes: number) => {
    measured.calls.push([runId, usage.rssBytes, limitBytes]);
    return measured.bytes;
  },
}));

vi.mock('../git-worktree.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../git-worktree.ts')>()),
  autosaveCommit: vi.fn(async () => 'nothing-to-do'),
  worktreeDiff: vi.fn(async () => ''),
}));

// Sessions that stay busy until something ends them.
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

describe('the memory guard on a tree whose processes share memory', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager | undefined;

  beforeEach(async () => {
    agent.specs.length = 0;
    agent.ends.length = 0;
    measured.calls.length = 0;
    vi.stubEnv('CEZ_AUTO_NAMING', '0');
    vi.stubEnv('CEZ_REVIEW_GATE', '0');
    repoRoot = realpathSync(mkdtempSync(join(tmpdir(), 'cez-memory-pss-')));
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

  const guardLines = (id: string) =>
    store.readEvents(id).map((e) => String(e.message ?? '')).filter((m) => m.includes('memory limit exceeded'));

  async function runningTask(): Promise<string> {
    const id = manager!.startRun(workflow, { task: 'build it', worktree: true }).id;
    await vi.waitFor(() => expect(agent.specs).toHaveLength(1), { timeout: 15_000 });
    await vi.waitFor(() => expect(store.getRun(id)?.status).toBe('running'), { timeout: 15_000 });
    return id;
  }

  it('keeps a task running when its RSS sum is over the limit but what it holds is not', async () => {
    const id = await runningTask();
    measured.bytes = 80 * MIB;
    emitUsageForTest({ [id]: { cpuPct: 1, rssBytes: 200 * MIB, procCount: 21 } });
    await vi.waitFor(() => expect(measured.calls).toEqual([[id, 200 * MIB, 100 * MIB]]), { timeout: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(guardLines(id)).toEqual([]);
    expect(manager!.isActive(id)).toBe(true);
    expect(store.getRun(id)?.status).toBe('running');
  });

  it('pauses a task over the limit and reports the measured figure', async () => {
    const id = await runningTask();
    measured.bytes = 150 * MIB;
    emitUsageForTest({ [id]: { cpuPct: 1, rssBytes: 200 * MIB, procCount: 21 } });
    await vi.waitFor(() => expect(manager!.isActive(id)).toBe(false), { timeout: 15_000 });

    expect(guardLines(id)).toEqual([
      expect.stringContaining('is using 150 MiB (limit 100 MiB)'),
      'paused — memory limit exceeded (150 MiB > 100 MiB)',
    ]);
  });

  it('does not measure a tree whose RSS sum is under the limit', async () => {
    const id = await runningTask();
    emitUsageForTest({ [id]: { cpuPct: 1, rssBytes: 90 * MIB, procCount: 21 } });
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(measured.calls).toEqual([]);
    expect(guardLines(id)).toEqual([]);
  });
});
