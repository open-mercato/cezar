import { existsSync } from 'node:fs';
import type { RunStore } from '../runs/store.ts';

// #1148: every store schedules its runs.json write 300ms out and cases remove the data dir in
// their own `afterEach`, so a save landing afterwards logs "failed to save runs.json: ENOENT" —
// and a log during worker teardown fails the run (EnvironmentTeardownError, 0.13.0 release).
type Internals = { saveTimer: NodeJS.Timeout | null; scheduleSave: () => void; dataDir: string };

const TRACKED = Symbol.for('cez.test.runStoresTracked');
const opened = new Set<RunStore>();

/** Wrap `RunStore.open` once per class so the setup file's `afterEach` can reach every store a case opened. */
export function trackRunStores(Store: typeof RunStore): void {
  const cls = Store as typeof RunStore & { [TRACKED]?: true };
  if (typeof cls?.open !== 'function' || cls[TRACKED]) return;
  const open = cls.open.bind(cls);
  cls.open = (dataDir, opts) => {
    const store = open(dataDir, opts);
    opened.add(store);
    return store;
  };
  cls[TRACKED] = true;
}

/** Cancel a pending save per tracked store. One whose data dir is gone can never persist again, so
 *  its `scheduleSave` goes inert: a late async write is a no-op, not a log line. */
export function settleRunStores(): void {
  for (const store of opened) {
    const s = store as unknown as Internals;
    clearTimeout(s.saveTimer ?? undefined);
    s.saveTimer = null;
    if (!existsSync(s.dataDir)) s.scheduleSave = () => {};
  }
  opened.clear();
}
