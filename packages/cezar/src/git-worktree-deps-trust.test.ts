import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// PR #2657 re-review: the deps cache must never take its trust from what a run forked from.
const calls: Array<{ path: string; opts: Record<string, unknown> }> = [];
vi.mock('./worktree-deps.ts', async (original) => ({
  ...(await original<typeof import('./worktree-deps.ts')>()),
  cloneWorktreeDeps: async (path: string, opts: Record<string, unknown> = {}) => {
    calls.push({ path, opts });
    return { status: 'skipped', reason: 'test' };
  },
}));

const { createWorktreeWithOutcome } = await import('./git-worktree.ts');

const dirs: string[] = [];
afterEach(() => {
  calls.length = 0;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });

function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cez-wt-trust-')));
  dirs.push(root);
  gitIn(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'package-lock.json'), '{"lockfileVersion":3}');
  gitIn(root, 'add', '.');
  gitIn(root, 'commit', '-qm', 'init');
  gitIn(root, 'checkout', '-q', '-b', 'cez/parent01');
  writeFileSync(join(root, 'package-lock.json'), '{"lockfileVersion":3,"agent":true}');
  gitIn(root, 'commit', '-qam', 'agent deps');
  const sha = gitIn(root, 'rev-parse', 'HEAD').trim();
  gitIn(root, 'checkout', '-q', 'main');
  return { root, sha };
}

describe('worktree creation never hands the deps cache its fork point as the trusted base', () => {
  it('a PR-head sha fork point is not passed on, and a PR-head run may not install', async () => {
    const { root, sha } = repo();
    await createWorktreeWithOutcome(root, 'aaaaaaaa-0000-4000-8000-000000000001', sha, { depsInstall: false });
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls[0]!.opts)).not.toContain(sha);
    expect(calls[0]!.opts).toEqual({ allowInstall: false });
  });

  it("a child forked off its parent's branch does not pass that branch on", async () => {
    const { root } = repo();
    await createWorktreeWithOutcome(root, 'aaaaaaaa-0000-4000-8000-000000000002', 'cez/parent01');
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls[0]!.opts)).not.toContain('cez/parent01');
    expect(calls[0]!.opts).toEqual({});
  });
});
