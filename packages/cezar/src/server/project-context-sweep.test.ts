import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// A project's startup worktree sweep costs a `git status` and a removal per tree. On a slow disk
// with dozens of trees the awaited sweep kept the whole project unreachable for many minutes
// after every restart. The context must be served first and the sweep run behind it.
const sweep = vi.hoisted(() => ({ started: 0, release: undefined as (() => void) | undefined }));
vi.mock('../runs/retention.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../runs/retention.ts')>()),
  enforceWorktreeRetention: () => {
    sweep.started += 1;
    return new Promise<string[]>((resolve) => { sweep.release = () => resolve([]); });
  },
}));

const { ProjectContexts } = await import('./project-context.ts');

let root: string;
beforeEach(() => {
  sweep.started = 0;
  sweep.release = undefined;
  root = mkdtempSync(join(tmpdir(), 'cez-ctx-sweep-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  writeFileSync(join(root, 'a.txt'), 'a\n');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'a'], { cwd: root });
});
afterEach(() => {
  sweep.release?.();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

it('serves a project while its startup worktree sweep is still running', async () => {
  const contexts = new ProjectContexts({ listProjects: async () => [{ id: 'p', root, status: 'ok' }] });
  const ctx = await contexts.context('p'); // would hang here if the build awaited the sweep
  expect(ctx.store.listRuns()).toEqual([]);
  await vi.waitFor(() => expect(sweep.started).toBe(1)); // and the sweep still runs, behind it
  contexts.disposeAll();
});

it('a context disposed before its sweep starts is never swept', async () => {
  const contexts = new ProjectContexts({ listProjects: async () => [{ id: 'p', root, status: 'ok' }] });
  await contexts.context('p');
  contexts.disposeAll(); // same tick as the build: the deferred sweep sees it disposed
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(sweep.started).toBe(0);
});
