import { WORKSPACE_RUN_EVENT_OMITTED_KEYS, type WorkspaceRunEvent } from '@open-mercato/cezar-contract';
import { publicRunRecord, type RunRecord, type RunStore } from '../runs/store.ts';
import type { RunRecord, RunStore } from '../runs/store.ts';
import { publicRun } from '../runs/public-run.ts';

/**
 * The SSE `data:` strings for one `run` emit, each built at most once however many streams
 * relay it. `record` is the bare record (per-project and per-run streams); `workspace` is the
 * slim, project-stamped frame of `GET /api/v1/workspace/events`.
 */
export interface RunFrames {
  record(): string;
  /** `slim` drops the heavy keys; a client that did not ask for it gets the whole record. */
  workspace(project: string, slim?: boolean): string;
}

export type RunFrameListener = (run: RunRecord, frames: RunFrames) => void;

export function toWorkspaceRunEvent(run: RunRecord, project: string): WorkspaceRunEvent {
  const frame: Record<string, unknown> = { ...publicRunRecord(run), project };
  const frame: Record<string, unknown> = { ...publicRun(run), project };
  for (const key of WORKSPACE_RUN_EVENT_OMITTED_KEYS) delete frame[key];
  return frame as WorkspaceRunEvent;
}

const hubs = new WeakMap<RunStore, Set<RunFrameListener>>();
const dispatchers = new WeakMap<RunStore, (run: RunRecord) => void>();

/**
 * Subscribe to a store's `run` emits through one shared store listener, so N open streams cost
 * one `JSON.stringify` per frame shape instead of N. The store emits the SAME mutable record
 * object on every change, so a cache keyed on the object would serve stale text; the memo lives
 * only for the duration of one synchronous dispatch.
 */
export function onRunFrames(store: RunStore, listener: RunFrameListener): () => void {
  let listeners = hubs.get(store);
  if (!listeners) {
    const subscribed = new Set<RunFrameListener>();
    listeners = subscribed;
    hubs.set(store, subscribed);
    const dispatch = (run: RunRecord): void => {
      let record: string | undefined;
      const workspace = new Map<string, string>();
      const frames: RunFrames = {
        record: () => (record ??= JSON.stringify(publicRunRecord(run))),
        record: () => (record ??= JSON.stringify(publicRun(run))),
        workspace: (project, slim = true) => {
          const key = `${slim ? 's' : 'f'}:${project}`;
          let text = workspace.get(key);
          if (text === undefined) {
            text = JSON.stringify(slim ? toWorkspaceRunEvent(run, project) : { ...publicRunRecord(run), project });
            text = JSON.stringify(slim ? toWorkspaceRunEvent(run, project) : { ...publicRun(run), project });
            workspace.set(key, text);
          }
          return text;
        },
      };
      for (const each of [...subscribed]) each(run, frames);
    };
    store.on('run', dispatch);
    dispatchers.set(store, dispatch);
  }
  listeners.add(listener);
  return () => {
    const current = hubs.get(store);
    if (!current) return;
    current.delete(listener);
    if (current.size > 0) return;
    const dispatch = dispatchers.get(store);
    if (dispatch) store.off('run', dispatch);
    hubs.delete(store);
    dispatchers.delete(store);
  };
}
