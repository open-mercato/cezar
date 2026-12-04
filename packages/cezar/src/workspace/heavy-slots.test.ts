import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acquireHeavySlot } from './heavy-slots.ts';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'heavy-slots-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const fast = { pollMs: 10, maxWaitMs: 5_000 };

describe('acquireHeavySlot (spec 2026-12-04-machine-resource-caps)', () => {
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
});
