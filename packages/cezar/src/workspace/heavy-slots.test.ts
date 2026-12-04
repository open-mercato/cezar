import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acquireHeavySlot, heavySlotWaiterTaskIds, inheritableHolderPids, reclaimStaleLock, releaseLock } from './heavy-slots.ts';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'heavy-slots-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const fast = { pollMs: 10, maxWaitMs: 5_000 };

describe('acquireHeavySlot (spec 2026-12-04-machine-resource-caps)', () => {
  it('removes the marker of a waiter that died or stopped touching it, and keeps a live one (#2670)', () => {
    const marker = (name: string, pid: number, taskId: string) => {
      const path = join(dir, `wait-${name}.json`);
      writeFileSync(path, JSON.stringify({ pid, taskId }));
      return path;
    };
    marker('live', process.pid, 'live-task');
    marker('dead', 999_999, 'dead-task'); // no such pid: a SIGKILLed waiter
    const stalePath = marker('stale', process.pid, 'stale-task');
    const old = new Date(Date.now() - 3 * 60_000);
    utimesSync(stalePath, old, old);
    expect(heavySlotWaiterTaskIds(dir)).toEqual(new Set(['live-task']));
    expect(readdirSync(dir)).toEqual(['wait-live.json']);
  });

  it('names the waiting task only while it waits, so the stall watchdog can skip that time (#2670)', async () => {
    const holder = await acquireHeavySlot({ ...fast, dir, limit: 1, label: 'held' });
    const waiting = acquireHeavySlot({ ...fast, dir, limit: 1, label: 'next', waiterTaskId: 'task-1' });
    await new Promise((r) => setTimeout(r, 50));
    expect(heavySlotWaiterTaskIds(dir)).toEqual(new Set(['task-1']));
    holder.release();
    const slot = await waiting;
    expect(slot.outcome).toBe('slot');
    expect(heavySlotWaiterTaskIds(dir)).toEqual(new Set());
    slot.release();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('markInheritable hands the slot to one subtree only, keeps the lock ours, and ends with release (#2657 nit 4)', async () => {
    const server = await acquireHeavySlot({ ...fast, dir, limit: 2, label: 'check' });
    expect(inheritableHolderPids(2, dir)).toEqual([]);
    server.markInheritable(4242);
    // The check child's pid, never the server's: an agent descends from the server.
    expect(inheritableHolderPids(2, dir)).toEqual([4242]);
    expect(JSON.parse(readFileSync(join(dir, 'slot-0.lock'), 'utf8'))).toMatchObject({ pid: process.pid, inheritRoot: 4242 });
    server.release();
    expect(readdirSync(dir)).toEqual([]);
    expect(inheritableHolderPids(2, dir)).toEqual([]);
  });

  it('markInheritable waits for a contended lock mutex without blocking the event loop', async () => {
    const server = await acquireHeavySlot({ ...fast, dir, limit: 1, label: 'check' });
    const mx = join(dir, 'slot-0.lock.mx');
    writeFileSync(mx, String(process.pid)); // a live peer holds the mutex
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 5);
    const started = Date.now();
    const marked = server.markInheritable(4242);
    expect(Date.now() - started).toBeLessThan(50); // returns at once instead of sleeping
    await new Promise((r) => setTimeout(r, 60));
    expect(ticks).toBeGreaterThan(3); // timers kept firing while it waited
    rmSync(mx);
    await marked;
    clearInterval(timer);
    expect(inheritableHolderPids(1, dir)).toEqual([4242]);
    server.release();
  });

  it('lets `limit` runs hold a slot at once and queues the next until one is released', async () => {
    const a = await acquireHeavySlot({ ...fast, dir, limit: 2, label: 'a' });
    const b = await acquireHeavySlot({ ...fast, dir, limit: 2, label: 'b' });
    expect([a.outcome, b.outcome]).toEqual(['slot', 'slot']);
    expect(readdirSync(dir).filter((name) => /^slot-\d+\.lock$/.test(name)).length).toBe(2);

    let waitedFor = false;
    let cTaken = false;
    const c = acquireHeavySlot({ ...fast, dir, limit: 2, label: 'c', onWait: () => { waitedFor = true; } })
      .then((slot) => { cTaken = true; return slot; });
    await new Promise((r) => setTimeout(r, 50));
    expect(waitedFor).toBe(true);
    expect(cTaken).toBe(false);

    a.release();
    const slot = await c;
    expect(slot.outcome).toBe('slot');
    expect(slot.waited).toBe(true);
    b.release();
    slot.release();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('counts a live holder from another process (machine-wide, not per repository)', async () => {
    // The parent process stands in for another cezar server holding the only slot.
    writeFileSync(join(dir, 'slot-0.lock'), JSON.stringify({ pid: process.ppid, token: 'other', label: 'elsewhere', startedAt: new Date().toISOString() }));
    const slot = await acquireHeavySlot({ dir, limit: 1, label: 'mine', pollMs: 10, maxWaitMs: 60 });
    expect(slot.outcome).toBe('timeout');
    expect(slot.waited).toBe(true);
  });

  it('reclaims a slot whose holder pid is gone', async () => {
    writeFileSync(join(dir, 'slot-0.lock'), JSON.stringify({ pid: 2 ** 22 + 12345, token: 'dead', label: 'crashed', startedAt: new Date().toISOString() }));
    const slot = await acquireHeavySlot({ ...fast, dir, limit: 1, label: 'mine' });
    expect(slot.outcome).toBe('slot');
    expect(slot.waited).toBe(false);
    slot.release();
  });

  it('stops waiting when aborted, holding nothing', async () => {
    const held = await acquireHeavySlot({ ...fast, dir, limit: 1, label: 'a' });
    const controller = new AbortController();
    const waiting = acquireHeavySlot({ ...fast, dir, limit: 1, label: 'b', signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    expect((await waiting).outcome).toBe('aborted');
    held.release();
  });

  it('runs unguarded when the lock directory cannot be created', async () => {
    const file = join(dir, 'not-a-dir');
    writeFileSync(file, '');
    const slot = await acquireHeavySlot({ ...fast, dir: join(file, 'slots'), limit: 1, label: 'a' });
    expect(slot.outcome).toBe('unguarded');
  });

  const dead = (token: string) => JSON.stringify({ pid: 2 ** 22 + 12345, token, label: 'crashed', startedAt: new Date().toISOString() });

  it('a reclaimer that read the stale lock late never removes the fresh lock another run took', async () => {
    const path = join(dir, 'slot-0.lock');
    writeFileSync(path, dead('dead'));
    const seenByLateReclaimer = readFileSync(path, 'utf8');
    // The first reclaimer wins the stale slot and holds it now.
    const winner = await acquireHeavySlot({ ...fast, dir, limit: 1, label: 'winner' });
    expect(winner.outcome).toBe('slot');
    const fresh = readFileSync(path, 'utf8');
    expect(reclaimStaleLock(path, seenByLateReclaimer, 60_000)).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe(fresh);
    winner.release();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('two processes reclaiming the same stale slot at once: exactly one wins', async () => {
    writeFileSync(join(dir, 'slot-0.lock'), dead('dead'));
    const script = join(dir, '..', `race-${Date.now()}.mjs`);
    writeFileSync(script, `
      const { acquireHeavySlot } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'heavy-slots.ts')).href)});
      const [dir, at] = process.argv.slice(2);
      while (Date.now() < Number(at)) {}
      const slot = await acquireHeavySlot({ dir, limit: 1, label: String(process.pid), pollMs: 20, maxWaitMs: 300 });
      console.log(slot.outcome);
      if (slot.outcome === 'slot') setTimeout(() => slot.release(), 800);
    `);
    try {
      const at = Date.now() + 1_500;
      const outcomes = await Promise.all([0, 1, 2, 3].map(() => new Promise<string>((resolve) => {
        const child = spawn(process.execPath, [script, dir, String(at)], { stdio: ['ignore', 'pipe', 'inherit'] });
        let out = '';
        child.stdout.on('data', (chunk) => { out += chunk; });
        child.on('close', () => resolve(out.trim()));
      })));
      expect(outcomes.sort()).toEqual(['slot', 'timeout', 'timeout', 'timeout']);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(script, { force: true });
    }
  }, 15_000);

  it('release never unlinks a lock that another run now holds', async () => {
    const path = join(dir, 'slot-0.lock');
    const mine = await acquireHeavySlot({ ...fast, dir, limit: 1, label: 'mine' });
    // Our lock was reclaimed (say, after a long sleep) and someone else holds the slot now.
    const theirs = JSON.stringify({ pid: process.pid, token: 'theirs', label: 'other', startedAt: '' });
    writeFileSync(path, theirs);
    mine.release();
    expect(readFileSync(path, 'utf8')).toBe(theirs);
    expect(releaseLock(path, 'not-theirs')).toBe(false);
    expect(releaseLock(path, 'theirs')).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  });
});
