import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setCodexEffortCatalog } from '../core/codex-effort-check.ts';
import { RunStore } from '../runs/store.ts';
import { RunManager } from './run.ts';
import type { WorkflowDef } from './types.ts';

const run = promisify(execFile);

/** #980 through the real engine: a typo'd Codex effort fails the run before any spawn. */
describe('codex effort validated at run start', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager | undefined;
  const savedDryRun = process.env.CEZ_DRY_RUN;
  const workflow: WorkflowDef = {
    name: 'codex-effort', source: 'built-in',
    steps: [{ id: 'work', name: 'Work', prompt: '{{task}}' }],
  };
  const catalog = {
    get: async () => ({
      runner: 'codex' as const, source: 'live' as const, stale: false,
      models: [{ id: 'gpt-5', label: 'gpt-5', description: '', reasoningEfforts: ['low', 'high'].map((id) => ({ id, description: '' })) }],
    }),
  };
  const settled = (id: string) => ['done', 'review', 'failed', 'cancelled'].includes(store.getRun(id)?.status ?? '');
  async function until(check: () => boolean): Promise<void> {
    const deadline = Date.now() + 20_000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error('timed out');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  beforeEach(async () => {
    process.env.CEZ_DRY_RUN = '1';
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-codex-eff-'));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', ['-c', 'user.name=test', '-c', 'user.email=test@local', 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    setCodexEffortCatalog(catalog);
  });

  afterEach(async () => {
    setCodexEffortCatalog(undefined);
    if (manager) {
      for (const { id } of store.listRuns()) manager.cancel(id);
      await until(() => store.listRuns().every(({ id }) => !manager?.isActive(id)));
      manager.dispose();
      manager = undefined;
    }
    await store.flush?.();
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDryRun;
    rmSync(repoRoot, { recursive: true, force: true });
  });

  it('fails a typo naming the accepted values', async () => {
    manager = new RunManager(store, repoRoot);
    const started = manager.startRun(workflow, { task: 't', worktree: false, runner: 'codex', model: 'gpt-5', reasoningEffort: 'hgih' });
    await until(() => settled(started.id));
    const record = store.getRun(started.id);
    expect(record?.status).toBe('failed');
    expect(record?.error).toBe('step "work": reasoning effort "hgih" is not supported by Codex model "gpt-5" — accepted: low, high');
  }, 40_000);

  it('does not fail a discovered effort', async () => {
    manager = new RunManager(store, repoRoot);
    const started = manager.startRun(workflow, { task: 't', worktree: false, runner: 'codex', model: 'gpt-5', reasoningEffort: 'high' });
    await until(() => store.getRun(started.id)?.status === 'running' || settled(started.id));
    expect(store.getRun(started.id)?.error ?? '').not.toContain('reasoning effort');
  }, 40_000);
});
