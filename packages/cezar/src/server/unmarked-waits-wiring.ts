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
  /** A routine launched the run and reports to a manager: its chat has no reader either. */
  routineReports?: (projectId: string, run: RunRecord) => boolean;
}

/** Arms the follow probe and the startup sweep for one project; returns the undo. */
export function wireUnmarkedWaits(project: UnmarkedWaitsProject, wiring: UnmarkedWaitsWiring): () => void {
  project.manager.setFollowedProbe?.((runId) => {
    if (!wiring.managersOn()) return false;
    const run = project.store.getRun(runId);
    return wiring.followsTask(wiring.cardId(), runId, run?.dispatch?.rootRunId)
      || (run !== undefined && wiring.routineReports?.(wiring.cardId(), run) === true);
  });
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
 * The engine's `surfaceUnmarkedWait`: true when the card is raised, or will be. A followed task
 * waiting on prose in a project nobody has opened this session (an idle park, read from disk)
 * loads that project: that builds its context the way opening it does (run manager, recovery, quiet
 * settles), and its attach sweep and follow reconcile raise the card, which reports once with the
 * ask id. True meanwhile, so the manager does not hear the same wait twice; a load that fails
 * leaves the wait for the next reconcile.
 */
export function surfaceUnmarkedWaitIn<P extends UnmarkedWaitsProject>(lookup: SurfaceLookup<P>, projectId: string, runId: string): boolean {
  const project = lookup.built(projectId);
  if (project) return (project.manager.surfaceUnmarkedWaits?.(runId) ?? 0) > 0;
  void lookup.load(projectId).catch((error: unknown) => {
    console.warn(`[cezar] unmarked waits: could not open project ${projectId}: ${error instanceof Error ? error.message : String(error)}`);
  });
  return true;
}

/** The built context a manager card's project id names: the boot project answers to its registry id
 *  and to the reserved `default` alias; any other id only when this process already built it. */
export function builtProjectContext<P>(projectId: string, sources: { bootId: () => string | undefined; boot: P; peek: (projectId: string) => P | undefined }): P | undefined {
  if (projectId === 'default' || projectId === sources.bootId()) return sources.boot;
  return sources.peek(projectId);
}
