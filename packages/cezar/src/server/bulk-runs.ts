import type { BulkRunResult } from '@open-mercato/cezar-contract';

/**
 * The Tasks list's bulk Stop / Archive / Delete. Each id goes through the same single-run
 * operation its own button uses; this only orders them and reports one result per id, so a
 * partial failure reaches the cockpit instead of failing the whole request.
 */
export interface BulkRunDeps {
  exists(id: string): boolean;
  /** `RunManager.isActive`: queued, starting or holding a session. */
  isActive(id: string): boolean;
  /** `RunManager.cancel`: cascades to dispatched children; false when nothing was stopped. */
  cancel(id: string): boolean;
  archive(id: string): void;
  /** The single-run delete: worktree, branch, terminals and layouts go with the record. */
  remove(id: string): Promise<{ ok: true } | { error: string }>;
  /** Resolves true once the run has left `isActive`, false on timeout. */
  waitIdle?(id: string): Promise<boolean>;
}

const NOT_FOUND = 'not found';

export function uniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function bulkCancel(ids: readonly string[], deps: BulkRunDeps): BulkRunResult[] {
  return uniqueIds(ids).map((id) => {
    if (!deps.exists(id)) return { id, status: 'skipped', reason: NOT_FOUND };
    try {
      return deps.cancel(id) ? { id, status: 'ok' } : { id, status: 'skipped', reason: 'not running' };
    } catch (error) {
      return { id, status: 'error', reason: message(error) };
    }
  });
}

/** Archive whatever the state: a live task is stopped first, then archived. */
export function bulkArchive(ids: readonly string[], deps: BulkRunDeps): BulkRunResult[] {
  return uniqueIds(ids).map((id) => {
    if (!deps.exists(id)) return { id, status: 'skipped', reason: NOT_FOUND };
    try {
      if (deps.isActive(id)) deps.cancel(id);
      deps.archive(id);
      return { id, status: 'ok' };
    } catch (error) {
      return { id, status: 'error', reason: message(error) };
    }
  });
}

/** Stop every live task first (one pass, so a cancelled parent's children stop together),
 *  then delete one at a time — worktree removal is serialised per repository anyway. */
export async function bulkDelete(ids: readonly string[], deps: BulkRunDeps): Promise<BulkRunResult[]> {
  const unique = uniqueIds(ids);
  for (const id of unique) {
    if (deps.exists(id) && deps.isActive(id)) {
      try { deps.cancel(id); } catch { /* the wait below reports it */ }
    }
  }
  const results: BulkRunResult[] = [];
  for (const id of unique) {
    if (!deps.exists(id)) { results.push({ id, status: 'skipped', reason: NOT_FOUND }); continue; }
    try {
      if (deps.isActive(id) && !(await (deps.waitIdle?.(id) ?? Promise.resolve(false)))) {
        results.push({ id, status: 'error', reason: 'task is still stopping — try again in a moment' });
        continue;
      }
      const removed = await deps.remove(id);
      results.push('ok' in removed ? { id, status: 'ok' } : { id, status: 'error', reason: removed.error });
    } catch (error) {
      results.push({ id, status: 'error', reason: message(error) });
    }
  }
  return results;
}

/** Poll until `isActive` turns false: a cancelled session keeps its slot through its teardown grace. */
export async function waitUntilIdle(
  isActive: () => boolean,
  { timeoutMs = 15_000, intervalMs = 100 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (isActive()) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return true;
}
