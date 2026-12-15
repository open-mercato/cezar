import { rmSync } from 'node:fs';
import { cp, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { schedulesOf } from '@open-mercato/cezar-contract';
import type { AutomationStore } from './store.ts';
import type { AutomationDefinition } from './types.ts';
import { isProcessIdentityAlive, ownHostedProcessIdentity, type ProcessIdentity } from '../runtime/process-identity.ts';

export const PREPARE_SHUTDOWN = Symbol('prepare shutdown');
const PREPARE_STATE_DIR = 'automation-state';
const PREVIEW_NAME = /^try-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
// Older preview directories lack ownership markers. Wait past their normal lifetime.
const LEGACY_PREVIEW_GRACE_MS = 15 * 60_000;
const MAX_PREVIEW_COPY_MIB = 32;
const MAX_PREVIEW_COPY_ENTRIES = 4_096;

/** Revisions can change without altering the work this round was approved to do. */
export function samePrepareRun(original: AutomationDefinition, current: AutomationDefinition): boolean {
  return original.kind === current.kind
    && (!original.enabled || current.enabled)
    && isDeepStrictEqual(original.prepare, current.prepare)
    && isDeepStrictEqual(original.task, current.task)
    && original.timeZone === current.timeZone
    && isDeepStrictEqual(schedulesOf(original), schedulesOf(current));
}

export function prepareStatePath(dataDir: string, id: string): string {
  const segment = /^[A-Za-z0-9._-]+$/.test(id) && id !== '.' && id !== '..' ? id : `!${encodeURIComponent(id)}`;
  return join(dataDir, PREPARE_STATE_DIR, segment);
}

export function removePrepareState(dataDir: string, id: string): void {
  try { rmSync(prepareStatePath(dataDir, id), { recursive: true, force: true }); }
  catch { /* A read-only scratch directory must not prevent deleting the automation. */ }
}

export async function writePrepareOwner(path: string): Promise<void> {
  const owner = await ownHostedProcessIdentity().catch(() => undefined);
  await writeFile(path, JSON.stringify(owner ?? { pid: process.pid }), { flag: 'wx', mode: 0o600 });
}

export async function prepareOwnerIsGone(path: string): Promise<boolean> {
  const owner = JSON.parse(await readFile(path, 'utf8')) as Partial<ProcessIdentity>;
  if (!Number.isInteger(owner.pid) || owner.pid! <= 0) return false;
  if (owner.start && owner.boot && owner.host) return !(await isProcessIdentityAlive(owner as ProcessIdentity));
  try { process.kill(owner.pid!, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
}

async function removePreview(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
  await rm(`${dir}.owner`, { force: true });
}

export async function preparePreviewState(dataDir: string, id: string): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = prepareStatePath(dataDir, id);
  await mkdir(dirname(dir), { recursive: true });
  await writePrepareOwner(`${dir}.owner`);
  try { await mkdir(dir, { mode: 0o700 }); }
  catch (error) { await rm(`${dir}.owner`, { force: true }); throw error; }
  return { dir, cleanup: () => removePreview(dir).catch(() => undefined) };
}

/** Reclaim preview scratch left by a dead cockpit, including old unmarked copies. */
export async function sweepPreparePreviews(dataDir: string): Promise<void> {
  const parent = join(dataDir, PREPARE_STATE_DIR);
  const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
  const ids = new Set(entries.flatMap(entry => entry.isDirectory() ? [entry.name]
    : entry.isFile() && entry.name.endsWith('.owner') ? [entry.name.slice(0, -'.owner'.length)] : []).filter(id => PREVIEW_NAME.test(id)));
  for (const id of ids) {
    const dir = join(parent, id);
    try {
      const ownerGone = await prepareOwnerIsGone(`${dir}.owner`).catch(async error => {
        if (error.code !== 'ENOENT') throw error;
        const info = await lstat(dir);
        return info.isDirectory() && Date.now() - info.mtimeMs >= LEGACY_PREVIEW_GRACE_MS;
      });
      if (ownerGone) await removePreview(dir);
    } catch { /* Leave an active or unverifiable preview for its owner. */ }
  }
}

/** Scratch files are copied without links so a preview can't change the live state through them. */
export async function copyPrepareState(dataDir: string, sourceId: string, destination: string, signal?: AbortSignal): Promise<void> {
  const source = prepareStatePath(dataDir, sourceId);
  const info = await lstat(source).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!info?.isDirectory()) return;
  let bytes = 0;
  let entries = 0;
  await cp(source, destination, { recursive: true, filter: async path => {
    signal?.throwIfAborted();
    const entry = await lstat(path);
    entries++;
    if (entry.isFile()) bytes += entry.size;
    if (bytes > MAX_PREVIEW_COPY_MIB * 1024 ** 2 || entries > MAX_PREVIEW_COPY_ENTRIES) {
      throw new Error(`The automation scratch state is too large to preview. The copy limit is ${MAX_PREVIEW_COPY_MIB} MiB across at most ${MAX_PREVIEW_COPY_ENTRIES} entries.`);
    }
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
