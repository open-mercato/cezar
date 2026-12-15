import { rmSync } from 'node:fs';
import { cp, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { schedulesOf } from '@open-mercato/cezar-contract';
import type { AutomationStore } from './store.ts';
import type { AutomationDefinition } from './types.ts';

export const PREPARE_SHUTDOWN = Symbol('prepare shutdown');

/** Revisions can change without altering the work this round was approved to do. */
export function samePrepareRun(original: AutomationDefinition, current: AutomationDefinition): boolean {
  return original.kind === current.kind
    && (!original.enabled || current.enabled)
    && isDeepStrictEqual(original.prepare, current.prepare)
    && isDeepStrictEqual(original.task, current.task)
    && isDeepStrictEqual(schedulesOf(original), schedulesOf(current));
}

export function prepareStatePath(dataDir: string, id: string): string {
  const segment = /^[A-Za-z0-9._-]+$/.test(id) && id !== '.' && id !== '..' ? id : `!${encodeURIComponent(id)}`;
  return join(dataDir, 'automation-state', segment);
}

export function removePrepareState(dataDir: string, id: string): void {
  try { rmSync(prepareStatePath(dataDir, id), { recursive: true, force: true }); }
  catch { /* A read-only scratch directory must not prevent deleting the automation. */ }
}

/** Scratch files are copied without links so a preview can't change the live state through them. */
export async function copyPrepareState(dataDir: string, sourceId: string, destination: string): Promise<void> {
  const source = prepareStatePath(dataDir, sourceId);
  const info = await lstat(source).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!info?.isDirectory()) return;
  await cp(source, destination, { recursive: true, filter: async path => {
    const entry = await lstat(path);
    return entry.isFile() || entry.isDirectory();
  } });
}

/** Per-server cancellation, shared by scheduled rounds, manual rounds and script previews. */
export class PrepareLifecycle {
  private readonly active = new Set<{ dataDir: string; id?: string; controller: AbortController; done: Promise<unknown> }>();
  private stopping = false;

  run<T>(store: AutomationStore, definition: AutomationDefinition | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    if (this.stopping) controller.abort(PREPARE_SHUTDOWN);
    const { signal } = controller;
    // A second cockpit can pause or delete the same definition without this instance seeing its request.
    const check = () => {
      if (!definition || signal.aborted) return;
      const current = store.get(definition.id);
      if (!current || !samePrepareRun(definition, current)) controller.abort();
    };
    const poll = definition ? setInterval(check, 1_000).unref() : undefined;
    const done = Promise.resolve().then(() => {
      check();
      return work(signal);
    }).finally(() => {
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
    for (const entry of entries) entry.controller.abort(PREPARE_SHUTDOWN);
    await Promise.allSettled(entries.map(entry => entry.done));
  }
}
