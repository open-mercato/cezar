import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  GIT_PROBE_TIMEOUT_MS,
  getBranches,
  getHeadCommit,
  getLog,
  getRepoInfo,
  isNonRepositoryDirectory,
} from './git.ts';

/**
 * getRepoInfo remote discovery: the forge seam (and so the GitHub tab) hangs
 * off `repo.remote`, so it must be found for HTTPS and SSH URLs alike, and for
 * repos whose only remote is NOT named `origin` (a plain `git remote get-url
 * origin` fails there). Genuinely remote-less repos still report no remote.
 */

function g(dir: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
}

describe('getRepoInfo — remote discovery', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cez-git-'));
    g(dir, 'init', '-q', '-b', 'main');
    g(dir, '-c', 'user.email=t@test', '-c', 'user.name=t', 'commit', '--allow-empty', '-q', '-m', 'init');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('batches branch locations and absolute dates, preferring a local tip to origin', async () => {
    const old = g(dir, 'rev-parse', 'HEAD').trim();
    const date = g(dir, 'show', '-s', '--format=%ct', 'HEAD').trim();
    g(dir, 'branch', 'local-only');
    g(dir, 'branch', 'cez/hidden');
    g(dir, 'branch', 'task-owned');
    g(dir, 'branch', 'origin/collision');
    g(dir, 'branch', '__proto__');
    for (const name of ['origin/main', 'origin/remote-only', 'upstream/main', 'origin/collision', 'origin/cez/hidden', 'origin/task-owned']) {
      g(dir, 'update-ref', `refs/remotes/${name}`, old);
    }
    g(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    execFileSync('git', ['-c', 'user.email=t@test', '-c', 'user.name=t', 'commit', '--allow-empty', '-q', '-m', 'new tip'], {
      cwd: dir, env: { ...process.env, GIT_COMMITTER_DATE: '2030-01-01T00:00:00Z' },
    });
    const result = await getBranches(dir, new Set(['task-owned']));
    expect(result.branches).toEqual(['__proto__', 'heads/origin/collision', 'local-only', 'main', 'remote-only', 'remotes/origin/collision', 'upstream/main']);
    expect(result.branchDetails?.main).toEqual({ local: true, remote: true, updatedAt: 1893456000 });
    expect(result.branchDetails?.['remote-only']).toEqual({ local: false, remote: true, updatedAt: Number(date) });
    expect(result.branchDetails?.['local-only']).toEqual({ local: true, remote: false, updatedAt: Number(date) });
    expect(result.branchDetails?.['heads/origin/collision']?.local).toBe(true);
    expect(result.branchDetails?.['__proto__']?.local).toBe(true);
    g(dir, 'checkout', '--detach', '-q');
    expect(await getBranches(dir, new Set(['task-owned']))).toEqual(result);
  });

  it('supports a remote-less repository and an unavailable repository', async () => {
    expect((await getBranches(dir)).branchDetails?.main).toMatchObject({ local: true, remote: false });
    expect(await getBranches(join(dir, 'missing'))).toEqual({ branches: [], branchDetails: {} });
  });

  it('reads an HTTPS origin remote', async () => {
    g(dir, 'remote', 'add', 'origin', 'https://github.com/acme/demo.git');
    const info = await getRepoInfo(dir);
    expect(info?.remote).toBe('https://github.com/acme/demo.git');
  });

  it('reads an SSH (scp-like) origin remote', async () => {
    g(dir, 'remote', 'add', 'origin', 'git@github.com:acme/demo.git');
    const info = await getRepoInfo(dir);
    expect(info?.remote).toBe('git@github.com:acme/demo.git');
  });

  it('falls back to the first configured remote when none is named origin', async () => {
    g(dir, 'remote', 'add', 'github', 'git@github.com:acme/demo.git');
    const info = await getRepoInfo(dir);
    expect(info?.remote).toBe('git@github.com:acme/demo.git');
  });

  it('prefers origin when several remotes exist', async () => {
    g(dir, 'remote', 'add', 'upstream', 'https://github.com/upstream/demo.git');
    g(dir, 'remote', 'add', 'origin', 'https://github.com/acme/demo.git');
    const info = await getRepoInfo(dir);
    expect(info?.remote).toBe('https://github.com/acme/demo.git');
  });

  it('reports no remote for a genuinely remote-less repo', async () => {
    const info = await getRepoInfo(dir);
    expect(info).not.toBeNull();
    expect(info?.remote).toBeUndefined();
  });

  it('pins the current commit as a full SHA', async () => {
    expect(await getHeadCommit(dir)).toBe(g(dir, 'rev-parse', 'HEAD').trim());
  });

  it('returns null outside a git repository', async () => {
    const bare = mkdtempSync(join(tmpdir(), 'cez-nogit-'));
    try {
      expect(await getRepoInfo(bare)).toBeNull();
      expect(await getHeadCommit(bare)).toBeNull();
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });
});


it('preserves the default non-isolated path for repositories before their first commit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cez-unborn-'));
  try {
    g(dir, 'init', '-q', '-b', 'main');
    // RunManager uses this null result to select serial in-place execution.
    expect(await getRepoInfo(dir)).toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('reads an unborn repository with allowUnborn and logs an empty history', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cez-unborn-'));
  try {
    g(dir, 'init', '-q', '-b', 'main');
    // The Git page's route: identity yes (`symbolic-ref`), history no (`git log` exits 128).
    const info = await getRepoInfo(dir, { allowUnborn: true });
    expect(info).toMatchObject({ branch: 'main' });
    expect(await getLog(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('git metadata probe timeouts', () => {
  it('defaults lightweight probes to a bounded 5 s ceiling and honors a zero budget', async () => {
    expect(GIT_PROBE_TIMEOUT_MS).toBe(5_000);
    const dir = mkdtempSync(join(tmpdir(), 'cez-git-zero-timeout-'));
    try {
      g(dir, 'init', '-q', '-b', 'main');
      g(dir, '-c', 'user.email=t@test', '-c', 'user.name=t', 'commit', '--allow-empty', '-q', '-m', 'init');
      expect(await getRepoInfo(dir, { timeout: 0 })).toBeNull();
      expect(await getHeadCommit(dir, { timeout: 0 })).toBeNull();
      expect(await isNonRepositoryDirectory(dir, { timeout: 0 })).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('aborts hung git metadata probes once timeout elapses', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cez-git-hang-'));
    const binDir = mkdtempSync(join(tmpdir(), 'cez-git-bin-'));
    const savedPath = process.env.PATH;
    try {
      const fakeGit = join(binDir, 'git');
      writeFileSync(fakeGit, '#!/bin/sh\nexec sleep 5\n', 'utf8');
      chmodSync(fakeGit, 0o755);
      process.env.PATH = `${binDir}${delimiter}${savedPath ?? ''}`;

      const startedAt = Date.now();
      const [info, head, nonRepo] = await Promise.all([
        getRepoInfo(dir, { timeout: 100 }),
        getHeadCommit(dir, { timeout: 100 }),
        isNonRepositoryDirectory(dir, { timeout: 100 }),
      ]);
      const elapsedMs = Date.now() - startedAt;

      expect(info).toBeNull();
      expect(head).toBeNull();
      // Fails closed: a timed-out probe must never misclassify a repo as non-git.
      expect(nonRepo).toBe(false);
      expect(elapsedMs).toBeLessThan(2_000);
    } finally {
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
      rmSync(dir, { recursive: true, force: true });
      rmSync(binDir, { recursive: true, force: true });
    }
  });
});
