import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { acquireHeavyLock, heavyLockKey, runHeavyCommand, type HeavyIo } from './heavy-cli.ts';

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

  it('shares one lock across worktrees of a repository', () => {
    expect(heavyLockKey(process.cwd())).toBe(heavyLockKey(join(process.cwd(), 'packages')));
  });
});
