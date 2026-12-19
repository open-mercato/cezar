import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { localBaseBranch, mergeIntoLocalBase } from './git-local-merge.ts';

describe('mergeIntoLocalBase (#2807)', { timeout: 20_000 }, () => {
  let root: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const commit = (file: string, text: string) => {
    writeFileSync(join(root, file), text);
    git('add', '--', file);
    git('commit', '-q', '-m', `edit ${file}`);
  };
  const taskBranch = (file: string, text: string) => {
    git('checkout', '-q', '-b', 'cez/task');
    commit(file, text);
    git('checkout', '-q', 'main');
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cez-merge-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'test');
    git('config', 'user.email', 'test@local');
    commit('a.txt', 'one\n');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('fast-forwards a local-only repository', async () => {
    taskBranch('b.txt', 'two\n');
    const tip = git('rev-parse', 'cez/task');
    expect(await mergeIntoLocalBase(root, 'cez/task', 'main')).toEqual({ ok: true, sha: tip, fastForward: true, files: ['b.txt'] });
    expect(git('rev-parse', 'main')).toBe(tip);
  });

  it('merges a diverged branch without conflicts, keeping untracked files', async () => {
    taskBranch('b.txt', 'two\n');
    commit('c.txt', 'three\n');
    writeFileSync(join(root, 'scratch.txt'), 'mine\n');
    expect(await mergeIntoLocalBase(root, 'cez/task', 'main')).toMatchObject({ ok: true, fastForward: false, files: ['b.txt'] });
    expect(git('rev-list', '--parents', '-n', '1', 'HEAD').split(' ')).toHaveLength(3);
    expect(readFileSync(join(root, 'scratch.txt'), 'utf8')).toBe('mine\n');
  });

  it('refuses a conflict and leaves the checkout untouched', async () => {
    taskBranch('a.txt', 'task\n');
    commit('a.txt', 'base\n');
    const before = git('rev-parse', 'HEAD');
    expect(await mergeIntoLocalBase(root, 'cez/task', 'main')).toMatchObject({ ok: false, error: expect.stringContaining('conflicts') });
    expect(git('rev-parse', 'HEAD')).toBe(before);
    expect(git('status', '--porcelain')).toBe('');
    expect(existsSync(join(root, '.git/MERGE_HEAD'))).toBe(false);
  });

  it('refuses a dirty checkout, another checked-out branch and an already merged task', async () => {
    taskBranch('b.txt', 'two\n');
    writeFileSync(join(root, 'a.txt'), 'dirty\n');
    expect(await mergeIntoLocalBase(root, 'cez/task', 'main')).toMatchObject({ error: expect.stringContaining('uncommitted') });
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('dirty\n');
    git('checkout', '-q', '--', 'a.txt');
    git('checkout', '-q', '-b', 'other');
    expect(await mergeIntoLocalBase(root, 'cez/task', 'main')).toMatchObject({ error: expect.stringContaining('check out main') });
    git('checkout', '-q', 'main');
    await mergeIntoLocalBase(root, 'cez/task', 'main');
    expect(await mergeIntoLocalBase(root, 'cez/task', 'main')).toMatchObject({ error: expect.stringContaining('already contains') });
  });

  it('maps a recorded remote base to the local branch, and nothing else', async () => {
    git('remote', 'add', 'origin', 'https://example.invalid/r.git');
    expect(await localBaseBranch(root, 'origin/main')).toBe('main');
    expect(await localBaseBranch(root, 'main')).toBe('main');
    expect(await localBaseBranch(root, 'origin/gone')).toBeNull();
    expect(await localBaseBranch(root, 'HEAD')).toBeNull();
  });
});
