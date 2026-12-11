import { attentionFailureCallSchema, type AttentionFailureCall } from '@open-mercato/cezar-contract';
import { z } from 'zod';
import { attentionFailureCallsPath } from '../paths.ts';
import { createKeyedStore } from './keyed-store.ts';

/**
 * A manager's call on a failed task (spec 2026-12-10-for-you, SIGNALS.md): "needs you" puts it in
 * For you › Decide, "retrying" keeps it out. One per run, on the failure's attention key, so a newer
 * failure of the same run (a new key) is never covered by an old call. State that may be deleted.
 */

export const FAILURE_CALL_TTL_MS = 30 * 24 * 60 * 60_000;
export const FAILURE_CALLS_MAX = 500;

const failureCallRecordSchema = attentionFailureCallSchema.extend({
  projectId: z.string().min(1),
  runId: z.string().min(1),
  /** The `failed` attention item's key when the call was made. */
  key: z.string().min(1),
  managerId: z.string().min(1),
});
export type FailureCallRecord = z.infer<typeof failureCallRecordSchema>;

export interface FailureCallStore {
  list(now?: number): Promise<FailureCallRecord[]>;
  set(record: FailureCallRecord, now?: number): Promise<void>;
  clear(projectId: string, runId: string, now?: number): Promise<void>;
}

const runKey = (projectId: string, runId: string) => `${projectId}/${runId}`;

function decode(raw: unknown): Map<string, FailureCallRecord> {
  const rows = (raw as { calls?: unknown } | null | undefined)?.calls;
  const out = new Map<string, FailureCallRecord>();
  if (!Array.isArray(rows)) return out;
  // Per-entry salvage: one bad row never drops the rest.
  for (const row of rows) {
    const parsed = failureCallRecordSchema.safeParse(row);
    if (parsed.success) out.set(runKey(parsed.data.projectId, parsed.data.runId), parsed.data);
  }
  return out;
}

/** The call as an attention item carries it, when it was made on this very failure. */
export function failureCallFor(calls: readonly FailureCallRecord[], key: string): AttentionFailureCall | undefined {
  const found = calls.find((entry) => entry.key === key);
  return found ? { call: found.call, ...(found.why ? { why: found.why } : {}), at: found.at } : undefined;
}

export function createFailureCallStore(path: () => string = attentionFailureCallsPath): FailureCallStore {
  const prune = (entries: Map<string, FailureCallRecord>, now: number) => {
    for (const [key, entry] of [...entries]) {
      const at = Date.parse(entry.at);
      if (Number.isFinite(at) && now - at >= FAILURE_CALL_TTL_MS) entries.delete(key);
    }
    while (entries.size > FAILURE_CALLS_MAX) entries.delete(entries.keys().next().value!);
  };
  const store = createKeyedStore<FailureCallRecord>({ path, decode, encode: (entries) => ({ calls: [...entries.values()] }), prune });
  return {
    list: async (now = Date.now()) => [...(await store.load(now)).values()],
    set: async (record, now = Date.now()) => {
      await store.update((entries) => {
        const key = runKey(record.projectId, record.runId);
        entries.delete(key);
        entries.set(key, record);
      }, now);
    },
    clear: async (projectId, runId, now = Date.now()) => {
      await store.update((entries) => { entries.delete(runKey(projectId, runId)); }, now);
    },
  };
}
