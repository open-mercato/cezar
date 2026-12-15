import { describe, expect, it, vi } from 'vitest';
import { bulkArchive, bulkCancel, bulkDelete, waitUntilIdle, type BulkRunDeps } from './bulk-runs.ts';

/** Three tasks: `live` is running, `done` finished, `stuck` never leaves `isActive`. */
function fakeDeps(overrides: Partial<BulkRunDeps> = {}) {
  const active = new Set(['live', 'stuck']);
  const known = new Set(['live', 'done', 'stuck']);
  const calls: string[] = [];
  const deps: BulkRunDeps = {
    exists: (id) => known.has(id),
    isActive: (id) => active.has(id),
    cancel: vi.fn((id: string) => {
      calls.push(`cancel:${id}`);
      if (!active.has(id)) return false;
      if (id !== 'stuck') active.delete(id);
      return true;
    }),
    archive: vi.fn((id: string) => { calls.push(`archive:${id}`); }),
    remove: vi.fn(async (id: string) => {
      calls.push(`remove:${id}`);
      if (active.has(id)) return { error: 'run is active — cancel it first' };
      known.delete(id);
      return { ok: true as const };
    }),
    waitIdle: async (id) => !active.has(id),
    ...overrides,
  };
  return { deps, calls };
}

describe('bulkCancel', () => {
  it('stops live tasks, skips finished and unknown ones, and dedupes ids', () => {
    const { deps } = fakeDeps();
    expect(bulkCancel(['live', 'done', 'nope', 'live'], deps)).toEqual([
      { id: 'live', status: 'ok' },
      { id: 'done', status: 'skipped', reason: 'not running' },
      { id: 'nope', status: 'skipped', reason: 'not found' },
    ]);
    expect(deps.cancel).toHaveBeenCalledTimes(2);
  });

  it('reports a throwing cancel as an error without aborting the rest', () => {
    const { deps } = fakeDeps({ cancel: (id) => { if (id === 'live') throw new Error('boom'); return false; } });
    expect(bulkCancel(['live', 'done'], deps)).toEqual([
      { id: 'live', status: 'error', reason: 'boom' },
      { id: 'done', status: 'skipped', reason: 'not running' },
    ]);
  });
});

describe('bulkArchive', () => {
  it('stops a live task before archiving it and archives finished ones as they are', () => {
    const { deps, calls } = fakeDeps();
    expect(bulkArchive(['live', 'done', 'ghost'], deps).map((r) => r.status)).toEqual(['ok', 'ok', 'skipped']);
    expect(calls).toEqual(['cancel:live', 'archive:live', 'archive:done']);
  });
});

describe('bulkDelete', () => {
  it('cancels every live task first, then deletes each, never deleting one still active', async () => {
    const { deps, calls } = fakeDeps();
    const results = await bulkDelete(['done', 'live', 'stuck', 'ghost'], deps);
    expect(results).toEqual([
      { id: 'done', status: 'ok' },
      { id: 'live', status: 'ok' },
      { id: 'stuck', status: 'error', reason: 'task is still stopping — try again in a moment' },
      { id: 'ghost', status: 'skipped', reason: 'not found' },
    ]);
    // Every cancel lands before the first delete, so a parent's children stop in the same pass.
    expect(calls).toEqual(['cancel:live', 'cancel:stuck', 'remove:done', 'remove:live']);
  });

  it('turns a refused or throwing delete into an error result', async () => {
    const { deps } = fakeDeps({
      remove: async (id) => {
        if (id === 'done') throw new Error('Worktree removal did not complete');
        return { error: 'in use' };
      },
      waitIdle: async () => true,
    });
    expect(await bulkDelete(['done', 'live'], deps)).toEqual([
      { id: 'done', status: 'error', reason: 'Worktree removal did not complete' },
      { id: 'live', status: 'error', reason: 'in use' },
    ]);
  });
});

describe('waitUntilIdle', () => {
  it('resolves true once the run settles and false at the deadline', async () => {
    let polls = 0;
    expect(await waitUntilIdle(() => ++polls < 3, { intervalMs: 1 })).toBe(true);
    expect(await waitUntilIdle(() => true, { timeoutMs: 5, intervalMs: 1 })).toBe(false);
  });
});
