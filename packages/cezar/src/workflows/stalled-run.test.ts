import { execFile } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunResult, AgentRunSpec } from '../core/agent-runner.ts';
import { RunStore } from '../runs/store.ts';
import { RunManager } from './run.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

// Sessions that stay busy until the test ends them — a silent agent, as on live run 78b662fd.
const agent = vi.hoisted(() => ({
  specs: [] as AgentRunSpec[],
  ends: [] as Array<() => void>,
  oneShot: false,
}));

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
      return {
        result,
        ...(agent.oneShot ? { acceptsMessages: false } : {}),
        sendMessage: () => open && !agent.oneShot,
        end,
        interrupt: end,
        get open() { return open; },
      };
    },
    interrupt: async () => {},
  }),
}));

describe('a running task that goes silent (live run 78b662fd)', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager | undefined;

  beforeEach(async () => {
    agent.specs.length = 0;
    agent.ends.length = 0;
    agent.oneShot = false;
    repoRoot = realpathSync(mkdtempSync(join(tmpdir(), 'cez-stalled-run-')));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterEach(() => {
    for (const end of agent.ends) end();
    manager?.dispose();
    manager = undefined;
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  async function busyRun(): Promise<string> {
    const worktreePath = join(repoRoot, '.ai/cezar/worktrees/wt');
    await run('git', ['worktree', 'add', '-q', '-b', 'cez/wt', worktreePath], { cwd: repoRoot });
    const record = store.createRun({
      title: 't',
      workflow: 'legacy',
      task: 'do it',
      runner: 'claude',
      steps: [{ id: 'work', name: 'work', kind: 'agent' as const }],
    });
    store.updateRun(record.id, { status: 'done', finishedAt: new Date().toISOString(), worktreePath, branch: 'cez/wt' });
    store.updateStep(record.id, 'work', { status: 'done', sessionId: 'sess-1', backend: 'claude' });
    expect(manager!.continueRun(record.id, { text: 'first' })).toEqual({ ok: true });
    await expect.poll(() => agent.specs.length, { timeout: 15_000 }).toBe(1);
    await expect.poll(() => store.getRun(record.id)?.status, { timeout: 15_000 }).toBe('running');
    return record.id;
  }

  const text = (t: string) => [{ type: 'text' as const, text: t }];
  const userMessages = (runId: string) => store.readEvents(runId).filter((e) => e.type === 'user-message').map((e) => e.text);
  const lifecycle = (runId: string) => store.readEvents(runId).filter((e) => e.type === 'lifecycle').map((e) => String(e.message));
  const MIN = 60_000;

  it('holds a message for a busy one-shot turn and delivers it when the turn ends', async () => {
    agent.oneShot = true;
    const runId = await busyRun();
    // The route's ladder: the live session refuses, nothing is queued, the hold takes it.
    expect(manager!.sendMessage(runId, text('the brief'))).toBe(false);
    expect(manager!.enqueueMessage(runId, text('the brief'))).toBeNull();
    expect(manager!.deferMessage(runId, text('the brief'))).toBe(true);
    // No bubble for a message the agent has not received.
    expect(userMessages(runId)).not.toContain('the brief');

    agent.ends[0]!();
    await expect.poll(() => agent.specs.length, { timeout: 15_000 }).toBe(2);
    expect(agent.specs[1]?.userPrompt).toContain('the brief');
  });

  it('restarts a silent running turn once, on the same agent', async () => {
    const runId = await busyRun();
    const t0 = Date.now();
    manager!.checkStalls(t0);
    expect(agent.specs).toHaveLength(1);
    manager!.checkStalls(t0 + 11 * MIN);
    await expect.poll(() => agent.specs.length, { timeout: 15_000 }).toBe(2);
    expect(agent.specs[1]?.userPrompt).toContain('stopped producing output');
    expect(store.getRun(runId)?.stalledAt).toBeDefined();
    expect(lifecycle(runId).some((m) => m.startsWith('stalled: no agent output for 10m'))).toBe(true);
    expect(store.getRun(runId)?.status).not.toBe('failed');
  });

  it('parks a run that stalls again after its restart as needs-you, never failed', async () => {
    const runId = await busyRun();
    store.updateRun(runId, { stalledAt: new Date().toISOString() });
    const t0 = Date.now();
    manager!.checkStalls(t0);
    manager!.checkStalls(t0 + 11 * MIN);
    await expect.poll(() => store.getRun(runId)?.idleClosedAt, { timeout: 15_000 }).toBeDefined();
    expect(store.getRun(runId)?.status).toBe('waiting');
    expect(agent.specs).toHaveLength(1);
    expect(lifecycle(runId).some((m) => m.startsWith('needs you: stalled'))).toBe(true);
  });

  it('leaves a turn alone while it produces output, and a run parked on the user', async () => {
    const runId = await busyRun();
    const t0 = Date.now();
    manager!.checkStalls(t0);
    manager!.checkStalls(t0 + 5 * MIN);
    expect(store.getRun(runId)?.stalledAt).toBeUndefined();
    (manager as unknown as { waiting: Set<string> }).waiting.add(runId);
    manager!.checkStalls(t0 + 60 * MIN);
    expect(store.getRun(runId)?.stalledAt).toBeUndefined();
    expect(agent.specs).toHaveLength(1);
  });
});
