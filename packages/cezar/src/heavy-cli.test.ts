import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { acquireHeavyLock, heavyLockKey, reclaimStale, runHeavyCommand, type HeavyIo } from './heavy-cli.ts';

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'cez-heavy-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const quietIo = (lines: string[] = []): HeavyIo => ({ error: (l) => lines.push(l), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now() });

describe('cez heavy', () => {
  it('runs the command, returns its exit code and releases the lock', async () => {
    const lockDir = tempDir();
    const cwd = tempDir();
    expect(await runHeavyCommand(['test', '--', 'exit 3'], { cwd, lockDir, io: quietIo() })).toBe(3);
    const lock = join(lockDir, `${heavyLockKey(cwd)}-test.lock`);
    expect(existsSync(lock)).toBe(false);
  });

  it('refuses an unknown kind or a missing command', async () => {
    const lines: string[] = [];
    expect(await runHeavyCommand(['build', '--', 'true'], { io: quietIo(lines) })).toBe(2);
    expect(await runHeavyCommand(['test', '--'], { io: quietIo(lines) })).toBe(2);
    expect(lines.join('\n')).toContain('cez heavy test -- npm test');
  });

  it('waits while a live process holds the lock, then runs', async () => {
    const lockDir = tempDir();
    const cwd = tempDir();
    const holder = spawn('sleep', ['30']);
    const lock = join(lockDir, `${heavyLockKey(cwd)}-typecheck.lock`);
    writeFileSync(lock, JSON.stringify({ pid: holder.pid, kind: 'typecheck', cwd, startedAt: '' }));
    const lines: string[] = [];
    const out = join(cwd, 'ran');
    const run = runHeavyCommand(['typecheck', '--', `echo ran > ${out}`], { cwd, lockDir, pollMs: 20, io: quietIo(lines) });
    await new Promise((r) => setTimeout(r, 200));
    expect(existsSync(out)).toBe(false);
    expect(lines.join('\n')).toMatch(/another full typecheck run of this repository is in progress/);
    holder.kill();
    await new Promise((r) => holder.once('exit', r));
    expect(await run).toBe(0);
    expect(readFileSync(out, 'utf8').trim()).toBe('ran');
  });

  it('reclaims a lock whose holder is gone, and runs anyway after the max wait', async () => {
    const dir = tempDir();
    const path = join(dir, 'x.lock');
    writeFileSync(path, JSON.stringify({ pid: 2 ** 22 + 12345, kind: 'test', cwd: dir, startedAt: '' }));
    const release = await acquireHeavyLock(path, { pid: process.pid, kind: 'test', cwd: dir, startedAt: '' }, { pollMs: 10, maxWaitMs: 1000, io: quietIo() });
    expect(JSON.parse(readFileSync(path, 'utf8')).pid).toBe(process.pid);
    release();
    expect(existsSync(path)).toBe(false);

    writeFileSync(path, JSON.stringify({ pid: process.pid, kind: 'test', cwd: dir, startedAt: '' }));
    const lines: string[] = [];
    await acquireHeavyLock(path, { pid: process.pid + 1, kind: 'test', cwd: dir, startedAt: '' }, { pollMs: 10, maxWaitMs: 50, io: quietIo(lines) });
    expect(lines.join('\n')).toMatch(/running anyway/);
  });

  it('writes the lock whole and leaves no temporary file behind', async () => {
    const dir = tempDir();
    const path = join(dir, 'x.lock');
    const body = { pid: process.pid, kind: 'test' as const, cwd: dir, startedAt: new Date().toISOString() };
    const release = await acquireHeavyLock(path, body, { pollMs: 10, maxWaitMs: 1000, io: quietIo() });
    expect(readdirSync(dir)).toEqual(['x.lock']);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject(body);
    release();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('takes over a live pid whose lock is older than the age bound (a reused pid)', async () => {
    const dir = tempDir();
    const path = join(dir, 'x.lock');
    const old = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
    writeFileSync(path, JSON.stringify({ pid: process.pid, kind: 'test', cwd: dir, startedAt: old }));
    const lines: string[] = [];
    const body = { pid: process.pid, kind: 'test' as const, cwd: dir, startedAt: new Date().toISOString() };
    const release = await acquireHeavyLock(path, body, { pollMs: 10, maxWaitMs: 5_000, io: quietIo(lines) });
    expect(lines).toEqual([]);
    expect(JSON.parse(readFileSync(path, 'utf8')).startedAt).toBe(body.startedAt);
    release();
  });

  it('a second waiter reclaiming a lock that turned live leaves the new holder in place', () => {
    const dir = tempDir();
    const path = join(dir, 'x.lock');
    // The first waiter already reclaimed the stale lock and took it; the second still thinks it stale.
    const live = { pid: process.pid, kind: 'test', cwd: dir, startedAt: new Date().toISOString() };
    const staleText = JSON.stringify({ ...live, pid: 2 ** 22 + 12345 });
    writeFileSync(path, JSON.stringify(live));
    expect(reclaimStale(path, staleText)).toBe('restored');
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(live);
    expect(readdirSync(dir)).toEqual(['x.lock']);

    writeFileSync(path, staleText);
    expect(reclaimStale(path, staleText)).toBe('reclaimed');
    expect(readdirSync(dir)).toEqual([]);
  });

  // Judged by its text, not by re-checking staleness: a fresh lock of a long-lived pid can look stale.
  it('links back a lock that changed between the read and the rename, even one that looks stale', () => {
    const dir = tempDir();
    const path = join(dir, 'x.lock');
    const read = JSON.stringify({ pid: 2 ** 22 + 1, kind: 'test', cwd: dir, startedAt: '' });
    const taken = JSON.stringify({ pid: process.pid, kind: 'test', cwd: dir, startedAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(), token: 'b' });
    writeFileSync(path, taken);
    expect(reclaimStale(path, read)).toBe('restored');
    expect(readFileSync(path, 'utf8')).toBe(taken);
  });

  it('reports a displaced holder when a third waiter takes the path before the link-back', () => {
    const dir = tempDir();
    const path = join(dir, 'x.lock');
    const read = JSON.stringify({ pid: 2 ** 22 + 1, kind: 'test', cwd: dir, startedAt: '' });
    const taken = JSON.stringify({ pid: process.pid, kind: 'test', cwd: dir, startedAt: '', token: 'b' });
    const third = JSON.stringify({ pid: process.pid, kind: 'test', cwd: dir, startedAt: '', token: 'c' });
    writeFileSync(path, taken);
    expect(reclaimStale(path, read, { afterRename: () => writeFileSync(path, third, { flag: 'wx' }) })).toBe('displaced');
    expect(readFileSync(path, 'utf8')).toBe(third);
    expect(readdirSync(dir)).toEqual(['x.lock']);
  });

  it('keeps a held lock fresh past the age bound, so a long run is never taken over', async () => {
    const dir = tempDir();
    const path = join(dir, 'x.lock');
    const options = { pollMs: 10, staleAfterMs: 150, heartbeatMs: 30 };
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    let release: (() => void) | undefined;
    try {
      const body = { pid: process.pid, kind: 'test' as const, cwd: dir, startedAt: new Date().toISOString() };
      release = await acquireHeavyLock(path, body, { ...options, maxWaitMs: 5_000, io: quietIo() });
      const { token } = JSON.parse(readFileSync(path, 'utf8'));
      await vi.advanceTimersByTimeAsync(400);
      expect(Date.now() - Date.parse(JSON.parse(readFileSync(path, 'utf8')).startedAt)).toBeLessThan(options.staleAfterMs);

      const lines: string[] = [];
      const waiter = acquireHeavyLock(path, { ...body, startedAt: new Date().toISOString() }, { ...options, maxWaitMs: 100, io: quietIo(lines) });
      await vi.advanceTimersByTimeAsync(100);
      const releaseWaiter = await waiter;
      try {
        expect(lines.join('\n')).toMatch(/running anyway/);
        expect(JSON.parse(readFileSync(path, 'utf8')).token).toBe(token);
      } finally {
        releaseWaiter();
      }
    } finally {
      release?.();
      vi.useRealTimers();
    }
    expect(existsSync(path)).toBe(false);
  });

  it('resolves a relative git common dir from git before 2.31', () => {
    const cwd = tempDir();
    const modern = heavyLockKey(cwd, (args) => (args.includes('--path-format=absolute') ? join(cwd, '.git') : undefined));
    const old = heavyLockKey(cwd, (args) => (args.includes('--path-format=absolute') ? undefined : '.git'));
    expect(old).toBe(modern);
    expect(old).not.toBe(heavyLockKey(cwd, () => undefined));
  });

  it('shares one lock across two real worktrees of a repository, and not with another repository', () => {
    const git = (cwd: string, ...args: string[]) => {
      const out = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' });
      expect(out.status, out.stderr).toBe(0);
    };
    const repo = tempDir();
    git(repo, 'init', '-q');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
    const tree = join(tempDir(), 'wt');
    git(repo, 'worktree', 'add', '-q', tree);
    const other = tempDir();
    git(other, 'init', '-q');
    expect(heavyLockKey(tree)).toBe(heavyLockKey(repo));
    expect(heavyLockKey(other)).not.toBe(heavyLockKey(repo));
  });
});
