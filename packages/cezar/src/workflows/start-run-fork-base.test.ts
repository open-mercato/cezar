import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunResult, AgentRunSpec } from '../core/agent-runner.ts';
import { RunStore } from '../runs/store.ts';
import { RunManager } from './run.ts';
import type { WorkflowDef } from './types.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];
const captured = vi.hoisted(() => ({ cwds: [] as string[] }));

vi.mock('../core/runner-factory.ts', () => ({
  createRunner: (backend: string) => ({
    backend,
    run: async () => ({ text: '', toolCalls: [], tokensUsed: 0 }),
    startSession: (spec: AgentRunSpec) => {
      captured.cwds.push(spec.cwd);
      return {
        result: Promise.resolve<AgentRunResult>({ text: 'ok', toolCalls: [], tokensUsed: 0 }),
        sendMessage: () => false,
        end: () => {},
        interrupt: () => {},
        open: false,
      };
    },
    interrupt: async () => {},
  }),
}));

/** A per-run base (#2660) is recorded before queueing and beats `config.baseBranch`. */
describe('startRun forkBase', { timeout: 30_000 }, () => {
  let repoRoot: string;
  let store: RunStore;
  const QUICK: WorkflowDef = { name: 'quick-task', source: 'built-in', steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }] };
  const git = (...args: string[]) => run('git', [...GIT_ID, ...args], { cwd: repoRoot });

  beforeEach(async () => {
    captured.cwds.length = 0;
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-forkbase-'));
    await git('init', '-q', '-b', 'main');
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await git('add', '-A');
    await git('commit', '-q', '-m', 'base');
    await git('checkout', '-q', '-b', 'feature');
    writeFileSync(join(repoRoot, 'feature-only.txt'), 'x\n');
    await git('add', '-A');
    await git('commit', '-q', '-m', 'feature');
    await git('checkout', '-q', 'main');
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    writeFileSync(join(repoRoot, '.ai/cezar/config.json'), JSON.stringify({ baseBranch: 'main' }));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
  });

  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  it('records the base before the job runs and forks from it, not the configured base', async () => {
    const manager = new RunManager(store, repoRoot);
    const record = manager.startRun(QUICK, { task: 'go', runner: 'kimi', forkBase: 'feature' });
    // On the record synchronously, i.e. before any queue pickup can re-read config.
    expect(store.getRun(record.id)?.baseBranch).toBe('feature');
    await vi.waitFor(() => expect(captured.cwds).toHaveLength(1), { timeout: 20_000 });
    expect(existsSync(join(captured.cwds[0]!, 'feature-only.txt'))).toBe(true);
    expect(store.getRun(record.id)?.baseBranch).toBe('feature');
  });

  it('without forkBase the configured base is used', async () => {
    const manager = new RunManager(store, repoRoot);
    manager.startRun(QUICK, { task: 'go', runner: 'kimi' });
    await vi.waitFor(() => expect(captured.cwds).toHaveLength(1), { timeout: 20_000 });
    expect(existsSync(join(captured.cwds[0]!, 'feature-only.txt'))).toBe(false);
  });
});
