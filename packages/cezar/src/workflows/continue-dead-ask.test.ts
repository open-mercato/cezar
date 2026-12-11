import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentRunResult, AgentRunSpec, SessionOptions } from '../core/agent-runner.ts';
import { RunStore } from '../runs/store.ts';
import { graphIssues, graphToSteps, type WorkflowGraph } from './graph.ts';
import { RunManager } from './run.ts';
import type { WorkflowDef } from './types.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

const h = vi.hoisted(() => ({ sessions: 0, release: undefined as (() => void) | undefined, error: 'no output for 1s' }));

// Session 1 finishes the task; session 2 (the Continue) raises a native ask, then dies.
vi.mock('../core/runner-factory.ts', () => ({
  createRunner: () => ({
    backend: 'claude' as const,
    run: async () => ({ text: '', toolCalls: [], tokensUsed: 0 }),
    startSession: (_spec: AgentRunSpec, onEvent?: (event: AgentEvent) => void, opts?: SessionOptions) => {
      const n = ++h.sessions;
      const result = new Promise<AgentRunResult>((resolve, reject) => {
        setTimeout(() => {
          onEvent?.({ type: 'session', sessionId: `sess-${n}` });
          if (n === 1) {
            resolve({ text: 'ok', toolCalls: [], tokensUsed: 0 });
          } else if (n === 2) {
            opts?.onUiEvent?.({
              type: 'ask.requested',
              requestId: 'req-1',
              questions: [{ question: 'Proceed?', header: 'Go', multiSelect: false, options: [{ label: 'Yes' }, { label: 'No' }] }],
            } as never);
            setTimeout(() => reject(new Error(h.error)), 50);
          }
        }, 0);
      });
      return { result, sendMessage: () => false, end: () => {}, interrupt: () => {}, open: false };
    },
    interrupt: async () => {},
  }),
}));

/** #2296 (Continue path): a Continue session that dies on an unanswered native ask must not leave `waiting` + card. */
describe.each([
  ['an ordinary failure', 'no output for 1s'],
  ['a rejected login (auth park)', 'Failed to authenticate. API Error: 401 OAuth access token has been revoked.'],
])('runContinuation after a native ask whose session died (#2296): %s', { timeout: 30_000 }, (_name, error) => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;

  beforeEach(async () => {
    h.sessions = 0;
    h.error = error;
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-dead-ask-cont-'));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    writeFileSync(join(repoRoot, '.gitignore'), '.ai/\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterEach(() => {
    manager.dispose();
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('does not leave waiting + attentionRequest once the Continue session is gone', async () => {
    const def: WorkflowDef = { name: 'one', source: 'file', steps: [{ id: 'work', prompt: '{{task}}' }] } as WorkflowDef;
    const id = manager.startRun(def, { task: 'x', worktree: false }).id;
    await expect.poll(() => store.getRun(id)?.status, { timeout: 15_000 }).toSatisfy((s) => ['done', 'review'].includes(String(s)));
    expect(manager.continueRun(id, { text: 'again' })).toEqual({ ok: true });
    await expect.poll(() => h.sessions, { timeout: 15_000 }).toBe(2);
    await expect.poll(() => store.getRun(id)?.status !== 'running', { timeout: 15_000 }).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    const end = store.getRun(id)!;
    expect(end.status === 'waiting' && end.attentionRequest !== undefined).toBe(false);
    expect(end.attentionRequest).toBeUndefined();
  });
});
