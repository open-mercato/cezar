import { attentionSkipSchema, messageSkipCard, skipFor, type AttentionSkip, type AttentionSkipInput, type ManagerMessage } from '@open-mercato/cezar-contract';
import { attentionSkipsPath } from '../paths.ts';
import { createKeyedStore } from './keyed-store.ts';

/**
 * Skipped decision cards (item-cfec0d), one file per computer so the cockpit and a phone agree, kept
 * across restarts. State that may be deleted: without it every skipped card simply shows again.
 * The card identity and the "material change" rule live in the contract (`attention-skips.ts`).
 */

/** A skip outlives its card by this much at most: a card answered or closed never comes back. */
export const SKIP_TTL_MS = 30 * 24 * 60 * 60_000;
export const SKIPS_MAX = 500;

export interface AttentionSkipStore {
  list(now?: number): Promise<AttentionSkip[]>;
  /** The last list read or written, for the synchronous goal summaries; refreshed by every `list`. */
  snapshot(): readonly AttentionSkip[];
  set(input: AttentionSkipInput, now?: number): Promise<AttentionSkip[]>;
  clear(key: string, now?: number): Promise<AttentionSkip[]>;
}

function decode(raw: unknown): Map<string, AttentionSkip> {
  const rows = (raw as { skips?: unknown } | null | undefined)?.skips;
  const out = new Map<string, AttentionSkip>();
  if (!Array.isArray(rows)) return out;
  for (const row of rows) {
    const parsed = attentionSkipSchema.safeParse(row);
    if (parsed.success) out.set(parsed.data.key, parsed.data);
  }
  return out;
}

export function createAttentionSkipStore(path: () => string = attentionSkipsPath): AttentionSkipStore {
  const prune = (entries: Map<string, AttentionSkip>, now: number) => {
    for (const [key, entry] of [...entries]) {
      const at = Date.parse(entry.at);
      if (Number.isFinite(at) && now - at >= SKIP_TTL_MS) entries.delete(key);
    }
    while (entries.size > SKIPS_MAX) entries.delete(entries.keys().next().value!);
  };
  const store = createKeyedStore<AttentionSkip>({ path, decode, encode: (entries) => ({ skips: [...entries.values()] }), prune });
  let last: AttentionSkip[] = [];
  const keep = (entries: Map<string, AttentionSkip>) => (last = [...entries.values()]);
  return {
    list: async (now = Date.now()) => keep(await store.load(now)),
    snapshot: () => last,
    set: async (input, now = Date.now()) => keep(await store.update((entries) => {
      entries.delete(input.key);
      entries.set(input.key, {
        key: input.key,
        at: new Date(now).toISOString(),
        ...(input.head ? { head: input.head.toLowerCase() } : {}),
        ...(input.managerId ? { managerId: input.managerId } : {}),
      });
    }, now)),
    clear: async (key, now = Date.now()) => keep(await store.update((entries) => { entries.delete(key); }, now)),
  };
}

/** A goal-chat filter: true for a card a still-holding skip covers. */
export function skippedCard(managerId: string, skips: readonly AttentionSkip[]): ((message: ManagerMessage) => boolean) | undefined {
  if (skips.length === 0) return undefined;
  return (message) => skipFor(skips, messageSkipCard(managerId, message)) !== undefined;
}
