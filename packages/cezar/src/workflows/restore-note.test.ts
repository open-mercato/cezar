import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { removeWorktree } from '../git-worktree.ts';
import { RunStore } from '../runs/store.ts';
import { RESTORING_WORKTREE_NOTE, RunManager } from './run.ts';
import type { WorkflowDef } from './types.ts';

// A Continue on a task whose worktree retention reclaimed waits for the tree to come back before
// its user-message is written — minutes on a slow disk. The thread must say so at once.

const workflow: WorkflowDef = {
  name: 'quick-task', source: 'built-in', steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }],
};
const waitFor = async (predicate: () => boolean) => {
  await vi.waitFor(() => expect(predicate()).toBe(true), { timeout: 15_000, interval: 25 });
};
let root: string;
let store: RunStore;
let manager: RunManager;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cez-restore-note-'));
  vi.stubEnv('CEZ_AUTO_NAMING', '0');
  vi.stubEnv('CEZ_DRY_RUN', '0');
  vi.stubEnv('CEZ_REVIEW_GATE', '0');
  vi.stubEnv('CEZ_CLAUDE_BIN', join(import.meta.dirname, '../../scripts/mock-claude.mjs'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  writeFileSync(join(root, 'a.txt'), 'base\n');
  writeFileSync(join(root, '.gitignore'), '.ai/\n');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base'], { cwd: root });
  store = RunStore.open(join(root, '.ai/cezar'));
  manager = new RunManager(store, root);
});

afterEach(async () => {
  for (const run of store.listRuns()) manager.cancel(run.id);
  await waitFor(() => store.listRuns().every((run) => !manager.isActive(run.id)));
  manager.dispose();
  store.flush();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const noteIndex = (id: string) =>
  store.readEvents(id).findIndex((e) => e.type === 'lifecycle' && (e as { message?: string }).message === RESTORING_WORKTREE_NOTE);
const messageIndex = (id: string, text: string) =>
  store.readEvents(id).findIndex((e) => e.type === 'user-message' && (e as { text?: string }).text === text);

it('notes the restore before the message when the worktree was reclaimed', async () => {
  const id = manager.startRun(workflow, { task: 'mock:done initial', worktree: true }).id;
  await waitFor(() => store.getRun(id)?.status === 'done' && !manager.isActive(id));
  const path = store.getRun(id)!.worktreePath!;
  await removeWorktree(root, path); // retention: directory gone, branch kept
  store.updateRun(id, { worktreeReclaimedAt: new Date().toISOString() });

  expect(manager.continueRun(id, { text: 'follow-up mock:done' })).toMatchObject({ ok: true });
  await waitFor(() => messageIndex(id, 'follow-up mock:done') >= 0);
  expect(noteIndex(id)).toBeGreaterThanOrEqual(0);
  expect(noteIndex(id)).toBeLessThan(messageIndex(id, 'follow-up mock:done'));
  expect(existsSync(path)).toBe(true);
});

it('says nothing when the worktree is still there', async () => {
  const id = manager.startRun(workflow, { task: 'mock:done initial', worktree: true }).id;
  await waitFor(() => store.getRun(id)?.status === 'done' && !manager.isActive(id));
  expect(manager.continueRun(id, { text: 'again mock:done' })).toMatchObject({ ok: true });
  await waitFor(() => messageIndex(id, 'again mock:done') >= 0);
  expect(noteIndex(id)).toBe(-1);
});
