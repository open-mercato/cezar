import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentRunResult, AgentRunSpec } from '../core/agent-runner.ts';
import { RunStore, type RunRecord } from '../runs/store.ts';
import { RunManager } from './run.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

vi.mock('../core/runner-factory.ts', () => ({
  createRunner: () => ({
    backend: 'claude' as const,
    run: async () => ({ text: '', toolCalls: [], tokensUsed: 0 }),
    startSession: (_spec: AgentRunSpec, onEvent?: (event: AgentEvent) => void) => ({
      result: new Promise<AgentRunResult>((resolve) => setTimeout(() => {
        onEvent?.({ type: 'text', text: 'ok' });
        resolve({ text: 'ok', toolCalls: [], tokensUsed: 0 });
      }, 0)),
      sendMessage: () => false,
      end: () => {},
      interrupt: () => {},
      open: false,
    }),
    interrupt: async () => {},
  }),
}));

/** PR #2860: only a Continue of a SETTLED run marks it as resumed old work, so it stops
 *  holding its automation's schedule; an automatic resume or an answered question does not. */
describe('continuedFromSettledAt', { timeout: 20_000 }, () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager | undefined;

  beforeEach(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-continued-settled-'));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterEach(() => {
    manager?.dispose();
    manager = undefined;
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  function parked(status: RunRecord['status']): string {
    const record = store.createRun({ title: 't', workflow: 'legacy', task: 'sync widgets', runner: 'claude', steps: [{ id: 'work', name: 'work', kind: 'agent' as const }] });
    store.updateRun(record.id, { status, finishedAt: new Date().toISOString(), automationTrigger: { automationId: 'auto', automationRevision: 1, receiptId: 'r', trigger: 'schedule', occurrenceAt: '2026-09-14T04:00:00.000Z' } });
    store.updateStep(record.id, 'work', { status: status === 'waiting' ? 'waiting' : 'done', sessionId: 'sess', backend: 'claude' });
    return record.id;
  }

  async function settled(runId: string): Promise<void> {
    await expect.poll(() => store.getRun(runId)?.steps.find((s) => s.id === 'continue-1')?.status, { timeout: 15_000 })
      .toSatisfy((status) => ['done', 'failed', 'cancelled'].includes(String(status)));
  }

  it('marks a run the user Continued from done', async () => {
    const runId = parked('done');
    expect(manager!.continueRun(runId, { text: 'one more thing' })).toEqual({ ok: true });
    expect(store.getRun(runId)?.continuedFromSettledAt).toEqual(expect.any(String));
    await settled(runId);
  });

  it('does not mark an automatic resume of a usage-limited run', async () => {
    const runId = parked('failed');
    store.updateRun(runId, { error: 'usage limit reached', autoResumeAt: new Date().toISOString(), autoResumeReason: 'usage_limit' });
    // The auto-resume, restart, reconnect and child-report paths all defer for capacity.
    expect(manager!.continueRun(runId, { text: 'resume' }, true)).toEqual({ ok: true });
    // Queued for capacity; the mark (or its absence) is written before it ever starts.
    expect(store.getRun(runId)?.status).toBe('queued');
    expect(store.getRun(runId)?.continuedFromSettledAt).toBeUndefined();
  });

  it('does not mark a run continued because its own question was answered', async () => {
    // An idle-parked question: answering it reopens the run through `reopenIdleParked`'s continue.
    const runId = parked('waiting');
    store.updateRun(runId, { idleClosedAt: new Date().toISOString() });
    expect(manager!.continueRun(runId, { text: 'Use the second option.' })).toEqual({ ok: true });
    expect(store.getRun(runId)?.continuedFromSettledAt).toBeUndefined();
    await settled(runId);
  });
});
