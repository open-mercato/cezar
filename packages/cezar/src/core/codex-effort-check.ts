import type { RunnerModelCatalogResult } from './runner-model-catalog.ts';

/** The host catalog, set once by the server (as `setAntigravityEffortCatalog`); absent in a headless `cezar run`. */
let catalog: { get(runner: 'codex'): Promise<RunnerModelCatalogResult> } | undefined;
export function setCodexEffortCatalog(next: typeof catalog): void {
  catalog = next;
}

/**
 * Fail-fast for an explicit Codex effort the model does not advertise (#980). Unknown model,
 * unavailable catalog or a model with no listed efforts all pass through, so a newer App Server
 * value is never blocked by a stale local list.
 */
export async function codexEffortIssue(model: string | undefined, effort: string | undefined): Promise<string | undefined> {
  if (!model || !effort || !catalog) return undefined;
  const result = await catalog.get('codex').catch(() => undefined);
  if (!result || result.source === 'unavailable' || result.stale) return undefined;
  const accepted = result.models.find((entry) => entry.id === model)?.reasoningEfforts?.map((level) => level.id);
  if (!accepted || accepted.length === 0 || accepted.includes(effort)) return undefined;
  return `reasoning effort "${effort}" is not supported by Codex model "${model}" — accepted: ${accepted.join(', ')}`;
}
