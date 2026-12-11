import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunStore } from '../runs/store.ts';
import { settleRunStores } from './track-run-stores.ts';

type Internals = { scheduleSave: () => void; saveTimer: NodeJS.Timeout | null };
const SAVE_WAIT_MS = 450; // > SAVE_DEBOUNCE_MS (300)

describe('track-run-stores (#1148)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('after settling, a late save on a removed data dir is a silent no-op', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const dir = mkdtempSync(join(tmpdir(), 'cez-1148-'));
    const store = RunStore.open(dir) as unknown as Internals;
    store.scheduleSave(); // pending when the case ends
    rmSync(dir, { recursive: true, force: true });
    settleRunStores();
    expect(store.saveTimer).toBeNull();
    store.scheduleSave(); // async teardown path scheduling after afterEach
    await new Promise((r) => setTimeout(r, SAVE_WAIT_MS));
    expect(error).not.toHaveBeenCalled();
    expect(existsSync(dir)).toBe(false); // the late save must not resurrect the removed dir
  });
});
