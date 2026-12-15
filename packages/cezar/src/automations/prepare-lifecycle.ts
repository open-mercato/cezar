import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { AutomationStore } from './store.ts';

export function prepareStatePath(dataDir: string, id: string): string {
  const segment = /^[A-Za-z0-9._-]+$/.test(id) && id !== '.' && id !== '..' ? id : `!${encodeURIComponent(id)}`;
  return join(dataDir, 'automation-state', segment);
}

export function removePrepareState(dataDir: string, id: string): void {
  try { rmSync(prepareStatePath(dataDir, id), { recursive: true, force: true }); }
  catch { /* A read-only scratch directory must not prevent deleting the automation. */ }
}

/** Per-server cancellation, shared by scheduled rounds, manual rounds and script previews. */
export class PrepareLifecycle {
  private readonly active = new Set<{ dataDir: string; id?: string; controller: AbortController; done: Promise<unknown> }>();
  private stopping = false;

  run<T>(store: AutomationStore, definition: { id: string; revision: number } | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    if (this.stopping) controller.abort();
    const { signal } = controller;
    // A second cockpit can pause or delete the same definition without this instance seeing its request.
    const poll = definition ? setInterval(() => {
      if (store.get(definition.id)?.revision !== definition.revision) controller.abort();
    }, 1_000).unref() : undefined;
    const done = Promise.resolve().then(() => work(signal)).finally(() => {
      if (poll) clearInterval(poll);
      this.active.delete(entry);
      if (definition && !store.get(definition.id)) removePrepareState(store.dataDir, definition.id);
    });
    const entry = { dataDir: store.dataDir, id: definition?.id, controller, done };
    this.active.add(entry);
    return done;
  }

  abort(dataDir: string, id: string): void {
    for (const entry of this.active) {
      if (entry.dataDir === dataDir && entry.id === id) entry.controller.abort();
    }
  }

  async shutdown(): Promise<void> {
    this.stopping = true;
    const entries = [...this.active];
    for (const entry of entries) entry.controller.abort();
    await Promise.allSettled(entries.map(entry => entry.done));
  }
}
