import type { RunRecord } from '../runs/store.ts';

/**
 * The server half of the unmarked-turn rule (`workflows/unmarked-turn.ts`): which runs a manager
 * follows, the startup sweep, and reaching a project's run manager by a card's project id.
 * Kept apart from `server.ts` so the wiring is testable without booting the app.
 */

/** The slice of `RunManager` this wiring drives; a test stub may lack it. */
export interface UnmarkedWaitsManager {
  setFollowedProbe?(probe: ((runId: string) => boolean) | undefined): void;
  surfaceUnmarkedWaits?(only?: string): number;
}

export interface UnmarkedWaitsProject {
  manager: UnmarkedWaitsManager;
  store: { getRun(runId: string): RunRecord | undefined };
}

export interface UnmarkedWaitsWiring {
  /** The project's id as manager cards name it, right now. */
  cardId: () => string;
  /** `CEZ_MANAGERS=0` follows nothing. */
  managersOn: () => boolean;
  trial: () => boolean;
  followsTask: (projectId: string, runId: string, rootRunId?: string) => boolean;
}

/** Arms the follow probe and the startup sweep for one project; returns the undo. */
export function wireUnmarkedWaits(project: UnmarkedWaitsProject, wiring: UnmarkedWaitsWiring): () => void {
  project.manager.setFollowedProbe?.((runId) => wiring.managersOn()
    && wiring.followsTask(wiring.cardId(), runId, project.store.getRun(runId)?.dispatch?.rootRunId));
  // Tasks already parked on prose when the project attaches: raise their cards now.
  const sweep = setImmediate(() => {
    if (!wiring.managersOn() || wiring.trial()) return;
    try {
      project.manager.surfaceUnmarkedWaits?.();
    } catch (error) {
      console.warn(`[cezar] unmarked waits: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  return () => {
    clearImmediate(sweep);
    project.manager.setFollowedProbe?.(undefined);
  };
}

export interface SurfaceLookup<P extends UnmarkedWaitsProject> {
  /** A built context by card id (the boot project included), without building one. */
  built: (projectId: string) => P | undefined;
  /** Builds the context; its attach runs `wireUnmarkedWaits` and the follow reconcile. */
  load: (projectId: string) => Promise<unknown>;
}

/**
 * The engine's `surfaceUnmarkedWait`: true when the task raised its card. A project nobody has
 * opened yet is loaded instead, and false lets the engine post its ordinary report meanwhile;
 * once loaded, its attach sweep and follow reconcile raise the card and report it again.
 */
export function surfaceUnmarkedWaitIn<P extends UnmarkedWaitsProject>(lookup: SurfaceLookup<P>, projectId: string, runId: string): boolean {
  const project = lookup.built(projectId);
  if (project) return (project.manager.surfaceUnmarkedWaits?.(runId) ?? 0) > 0;
  void lookup.load(projectId).catch(() => undefined);
  return false;
}
