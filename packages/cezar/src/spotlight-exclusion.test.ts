import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createWorktree } from './git-worktree.ts';
import { excludeWorktreeFromSpotlight, SPOTLIGHT_MARKER } from './spotlight-exclusion.ts';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cez-spotlight-'));
  dirs.push(dir);
  const run = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  run('init', '-q', '-b', 'main');
  run('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}

describe('excludeWorktreeFromSpotlight', () => {
  it('does nothing off macOS', async () => {
    const root = repo();
    await excludeWorktreeFromSpotlight(root, join(root, 'parent-missing'), 'linux');
    expect(existsSync(join(root, SPOTLIGHT_MARKER))).toBe(false);
  });

  it('marks a worktree and its parent, and keeps the marker out of git status (platform injected, so Linux CI runs it)', async () => {
    const root = repo();
    const info = await createWorktree(root, 'run-spotlight-1', 'main');
    const parent = join(root, '.ai/cezar/worktrees');
    await excludeWorktreeFromSpotlight(info.path, parent, 'darwin');
    expect(existsSync(join(info.path, SPOTLIGHT_MARKER))).toBe(true);
    expect(existsSync(join(parent, SPOTLIGHT_MARKER))).toBe(true);
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: info.path, encoding: 'utf8' })).toBe('');
    // Idempotent: a second pass leaves one exclude line.
    await excludeWorktreeFromSpotlight(info.path, parent, 'darwin');
    const exclude = readFileSync(join(root, '.git/info/exclude'), 'utf8');
    expect(exclude.split('\n').filter((l) => l === `/${SPOTLIGHT_MARKER}`)).toHaveLength(1);
  });
});
