import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const retention = vi.hoisted(() => ({ enforce: vi.fn() }));
vi.mock('../runs/retention.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../runs/retention.ts')>()),
  enforceWorktreeRetention: retention.enforce,
}));

const { ProjectContexts } = await import('./project-context.ts');

/** The worktree sweeps spawn git per worktree: the first read of a project must not wait on them. */
describe('ProjectContexts worktree sweep', () => {
  let root: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'cez-ctx-sweep-')));
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['-c', 'user.email=test@example.invalid', '-c', 'user.name=test', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: root });
    retention.enforce.mockReset();
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('answers the first read before retention finishes, then runs it', async () => {
    let finish!: () => void;
    retention.enforce.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    const contexts = new ProjectContexts({ listProjects: async () => [{ id: 'a', root, status: 'ok' }] });
    const ctx = await contexts.context('a');
    expect(ctx.id).toBe('a');
    await vi.waitFor(() => expect(retention.enforce).toHaveBeenCalledOnce(), { timeout: 5000 });
    expect(retention.enforce.mock.calls[0]?.[0]).toBe(root);
    finish();
    await contexts.shutdownAll();
  });

  it('skips the sweep of a context disposed before it started', async () => {
    retention.enforce.mockResolvedValue({});
    const contexts = new ProjectContexts({ listProjects: async () => [{ id: 'a', root, status: 'ok' }] });
    await contexts.context('a');
    contexts.dispose('a');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(retention.enforce).not.toHaveBeenCalled();
  });
});
