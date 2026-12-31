import { execFile } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentRunResult, AgentRunSpec, AgentSession, RunnerId, SessionOptions } from '../core/agent-runner.ts';
import { RunStore } from '../runs/store.ts';
import { RunManager } from './run.ts';
import { QUICK_TASK_WORKFLOW } from './types.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

type LaunchHandler = (
  backend: RunnerId,
  spec: AgentRunSpec,
  onEvent?: (event: AgentEvent) => void,
  opts?: SessionOptions,
) => AgentSession;

const harness = vi.hoisted(() => ({
  specs: [] as Array<{ backend: RunnerId; spec: AgentRunSpec }>,
  ends: [] as Array<() => void>,
  handler: null as LaunchHandler | null,
}));

vi.mock('../git-worktree.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../git-worktree.ts')>()),
  autosaveCommit: vi.fn(async () => 'nothing-to-do'),
  worktreeDiff: vi.fn(async () => ''),
}));

vi.mock('../core/runner-factory.ts', () => ({
  createRunner: (backend: RunnerId) => ({
    backend,
    run: async () => ({ text: '', toolCalls: [], tokensUsed: 0 }),
    startSession: (spec: AgentRunSpec, onEvent?: (event: AgentEvent) => void, opts?: SessionOptions) => {
      harness.specs.push({ backend, spec });
      if (!harness.handler) throw new Error('test forgot to configure harness.handler');
      return harness.handler(backend, spec, onEvent, opts);
    },
    interrupt: async () => {},
  }),
}));

function makeHangingSession(
  onStart?: () => void,
): AgentSession {
  let open = true;
  let finish!: (result: AgentRunResult) => void;
  const result = new Promise<AgentRunResult>((resolve) => { finish = resolve; });
  const end = () => {
    if (!open) return;
    open = false;
    finish({ text: '', toolCalls: [], tokensUsed: 0 });
  };
  harness.ends.push(end);
  setTimeout(() => onStart?.(), 0);
  return {
    result,
    sendMessage: () => open,
    end,
    interrupt: end,
    get open() { return open; },
  };
}

function makeImmediateFailure(
  message: string,
  onEvent?: (event: AgentEvent) => void,
  opts?: SessionOptions,
  sessionId = '',
): AgentSession {
  return {
    result: new Promise<AgentRunResult>((_resolve, reject) => {
      setTimeout(() => {
        opts?.onUiEvent?.({ type: 'session.started', backend: 'antigravity', sessionId });
        opts?.onUiEvent?.({ type: 'turn.started', turnId: 'turn_1' });
        opts?.onUiEvent?.({ type: 'turn.completed', turnId: 'turn_1', stopReason: 'error' });
        opts?.onUiEvent?.({ type: 'session.error', message, fatal: false });
        onEvent?.({ type: 'error', message });
        onEvent?.({ type: 'turn-end' });
        opts?.onUiEvent?.({ type: 'session.error', message, fatal: true });
        opts?.onUiEvent?.({ type: 'session.ended', reason: 'error', message });
        reject(new Error(message));
      }, 0);
    }),
    sendMessage: () => false,
    end: () => {},
    interrupt: () => {},
    open: false,
  };
}

function makeImmediateSuccess(
  mintedSessionId: string,
  text: string,
  onEvent?: (event: AgentEvent) => void,
  opts?: SessionOptions,
): AgentSession {
  return {
    result: new Promise<AgentRunResult>((resolve) => {
      setTimeout(() => {
        opts?.onUiEvent?.({ type: 'session.started', backend: 'antigravity', sessionId: mintedSessionId });
        onEvent?.({ type: 'session', sessionId: mintedSessionId });
        onEvent?.({ type: 'text', text });
        onEvent?.({ type: 'turn-end' });
        resolve({ text, toolCalls: [], tokensUsed: 0, sessionId: mintedSessionId });
      }, 0);
    }),
    sendMessage: () => false,
    end: () => {},
    interrupt: () => {},
    open: false,
  };
}

describe('Antigravity sessionId preservation and missing-conversation fallback', { timeout: 20_000 }, () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager | undefined;

  beforeEach(async () => {
    harness.specs.length = 0;
    harness.ends.length = 0;
    harness.handler = null;
    repoRoot = realpathSync(mkdtempSync(join(tmpdir(), 'cez-agy-session-')));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterEach(() => {
    for (const end of harness.ends) end();
    manager?.dispose();
    manager = undefined;
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('preserves iteration 1 sessionId when a stalled Antigravity restart fails before opening a session', async () => {
    let call = 0;
    harness.handler = (_backend, spec, onEvent, opts) => {
      call += 1;
      if (call === 1) {
        return makeHangingSession(() => {
          opts?.onUiEvent?.({ type: 'session.started', backend: 'antigravity', sessionId: 'real-conv-1' });
          onEvent?.({ type: 'session', sessionId: 'real-conv-1' });
        });
      }
      if (call === 2) {
        return makeImmediateFailure(
          'invalid model selection (--model "gemini-4-neon-high" --effort ""): model gemini-4-neon-high is not recognized',
          onEvent,
          opts,
        );
      }
      return makeImmediateSuccess(spec.sessionId ?? 'unexpected', 'resumed cleanly\nCEZ:DONE', onEvent, opts);
    };

    const started = manager!.startRun(QUICK_TASK_WORKFLOW, {
      task: 'migrate perf seed',
      worktree: false,
      runner: 'antigravity',
    });
    await expect.poll(() => store.getRun(started.id)?.steps[0]?.sessionId, { timeout: 15_000 }).toBe('real-conv-1');

    // Trigger the stall watchdog restart (10m silence -> iteration 2 fails at startup).
    const t0 = Date.now();
    manager!.checkStalls(t0);
    manager!.checkStalls(t0 + 11 * 60_000);
    await expect.poll(() => store.getRun(started.id)?.status, { timeout: 15_000 }).toBe('failed');
    await expect.poll(() => manager!.isActive(started.id), { timeout: 15_000 }).toBe(false);

    // Iteration 2 must NOT have clobbered the real sessionId with a synthetic UUID.
    expect(harness.specs[1]?.spec.sessionId).toBeUndefined();
    expect(store.getRun(started.id)?.steps[0]?.sessionId).toBe('real-conv-1');

    // Clicking Continue now resumes the real conversation from iteration 1.
    expect(manager!.continueRun(started.id, { text: 'Continue.' })).toEqual({ ok: true });
    await expect.poll(() => harness.specs.length, { timeout: 15_000 }).toBe(3);
    expect(harness.specs[2]?.spec).toMatchObject({ resume: true, sessionId: 'real-conv-1' });
    await expect.poll(() => store.getRun(started.id)?.status, { timeout: 15_000 }).toBe('done');
  });

  it('recovers in a fresh session when agy reports conversation "<id>" not found on Continue', async () => {
    const record = store.createRun({
      title: 't',
      workflow: 'quick-task',
      task: 'migrate perf seed',
      runner: 'antigravity',
      steps: [{ id: 'task', name: 'Do the task', kind: 'agent' as const }],
    });
    store.updateRun(record.id, { status: 'failed', finishedAt: new Date().toISOString() });
    store.updateStep(record.id, 'task', { status: 'failed', sessionId: 'stale-conv', backend: 'antigravity' });
    store.appendEvent(record.id, { type: 'text', stepId: 'task', text: 'Completed Phase 1 and Phase 2.' });

    harness.handler = (_backend, spec, onEvent, opts) => {
      if (spec.resume) {
        return makeImmediateFailure(`conversation "${spec.sessionId}" not found`, onEvent, opts, spec.sessionId);
      }
      return makeImmediateSuccess('fresh-conv-2', 'picked up after missing session\nCEZ:DONE', onEvent, opts);
    };

    expect(manager!.continueRun(record.id, { text: 'Continue.', runner: 'antigravity' })).toEqual({ ok: true });
    await expect.poll(() => store.getRun(record.id)?.status, { timeout: 15_000 }).toBe('done');

    expect(harness.specs).toHaveLength(2);
    expect(harness.specs[0]?.spec).toMatchObject({ resume: true, sessionId: 'stale-conv' });
    expect(harness.specs[1]?.spec).toMatchObject({ resume: false, sessionId: undefined });
    expect(harness.specs[1]?.spec.userPrompt).toContain('The previous provider session cannot be resumed');
    expect(harness.specs[1]?.spec.userPrompt).toContain('Completed Phase 1 and Phase 2.');

    const step = store.getRun(record.id)?.steps.find((s) => s.id === 'continue-1');
    expect(step?.sessionId).toBe('fresh-conv-2');

    // Held errors and failing session.ended from the dead resume must not pollute the thread.
    const events = store.readEvents(record.id);
    expect(events.filter((e) => e.type === 'error' || e.type === 'session.error')).toEqual([]);
    expect(events.filter((e) => e.type === 'session.ended' && e.reason === 'error')).toEqual([]);
    expect(events.some((e) => e.type === 'note' && String(e.message).includes('fresh session'))).toBe(true);
  });

  it('does not leave a phantom UUID on continue-1 if the fresh Antigravity fallback also fails before session open', async () => {
    const record = store.createRun({
      title: 't',
      workflow: 'quick-task',
      task: 'migrate perf seed',
      runner: 'antigravity',
      steps: [{ id: 'task', name: 'Do the task', kind: 'agent' as const }],
    });
    store.updateRun(record.id, { status: 'failed', finishedAt: new Date().toISOString() });
    store.updateStep(record.id, 'task', { status: 'failed', sessionId: 'stale-conv', backend: 'antigravity' });

    harness.handler = (_backend, spec, onEvent, opts) => {
      if (spec.resume) {
        return makeImmediateFailure(`conversation "${spec.sessionId}" not found`, onEvent, opts, spec.sessionId);
      }
      return makeImmediateFailure('Antigravity CLI exited with code 1 — offline', onEvent, opts);
    };

    expect(manager!.continueRun(record.id, { text: 'Continue.', runner: 'antigravity' })).toEqual({ ok: true });
    await expect.poll(() => store.getRun(record.id)?.steps.find((s) => s.id === 'continue-1')?.status, { timeout: 15_000 }).toBe('failed');
    await expect.poll(() => manager!.isActive(record.id), { timeout: 15_000 }).toBe(false);

    expect(store.getRun(record.id)?.steps.find((s) => s.id === 'continue-1')?.sessionId).toBeUndefined();
  });

  it('clears a previous backend sessionId when switching a workflow step to Antigravity and startup fails', async () => {
    let call = 0;
    harness.handler = (backend, _spec, onEvent, opts) => {
      call += 1;
      if (call === 1 && backend === 'claude') {
        return makeHangingSession(() => {
          opts?.onUiEvent?.({ type: 'session.started', backend: 'claude', sessionId: 'claude-1' });
        });
      }
      return makeImmediateFailure('Antigravity CLI exited with code 1 — offline', onEvent, opts);
    };

    const started = manager!.startRun(QUICK_TASK_WORKFLOW, {
      task: 'migrate perf seed',
      worktree: false,
      runner: 'claude',
    });
    await expect.poll(() => harness.specs.length, { timeout: 15_000 }).toBe(1);
    const claudeSessionId = store.getRun(started.id)?.steps[0]?.sessionId;
    expect(claudeSessionId).toBeDefined();

    const switched = manager!.switchAgent(started.id, {
      runner: 'antigravity',
      agentProfile: 'default',
      changedBy: 'the user',
    }, 'claude');
    expect(switched).toHaveProperty('summary');

    await expect.poll(() => store.getRun(started.id)?.status, { timeout: 15_000 }).toBe('failed');
    await expect.poll(() => manager!.isActive(started.id), { timeout: 15_000 }).toBe(false);

    const step = store.getRun(started.id)?.steps[0];
    expect(step?.backend).toBe('antigravity');
    expect(step?.sessionId).toBeUndefined();
  });
});
