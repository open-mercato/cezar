import type { AutomationDefinition } from '@open-mercato/cezar-contract';
import { automationIdOf } from '../managers/automation-reports.ts';
import { routineManagerOf, type RoutineManager } from '../managers/routine-env.ts';
import type { RunRecord } from '../runs/store.ts';

/**
 * Names the manager a routine's run serves, so its agent reaches it through `cez-manager` like that
 * manager's job turn (spec 2026-10-31-managers § Routine tasks). Kept apart from `server.ts` so the
 * wiring is testable without booting the app.
 */

export interface RoutineManagerProject {
  manager: { setRoutineManagerProbe?(probe: ((run: RunRecord) => RoutineManager | undefined) | undefined): void };
  store: { getRun(runId: string): RunRecord | undefined };
  automationStore: { get(id: string): Pick<AutomationDefinition, 'report'> | undefined };
}

export interface RoutineManagerWiring {
  managersOn: () => boolean;
  /** The project's id as goals' routine refs name it (the boot project resolves late). */
  projectId: () => string;
  goalServing: (projectId: string, automationId: string) => { managerId: string; goalId: string } | undefined;
  managerExists: (managerId: string) => boolean;
  /** `ensureManagerShim`: may throw on a read-only home, and the task then relies on its own PATH. */
  ensureShim: () => string;
  /** `ManagerEngine.routineToken`. */
  token: (managerId: string, projectId: string, runId: string, live: () => boolean) => string;
}

const ENDED = new Set<RunRecord['status']>(['done', 'failed', 'cancelled']);

/** Arms the probe on one project's run manager; returns the undo. */
export function wireRoutineManager(project: RoutineManagerProject, wiring: RoutineManagerWiring): () => void {
  project.manager.setRoutineManagerProbe?.((run) => {
    if (!wiring.managersOn()) return undefined;
    const projectId = wiring.projectId();
    const owner = routineManagerOf({
      automationId: automationIdOf(run),
      automation: (id) => project.automationStore.get(id),
      goalServing: (automationId) => wiring.goalServing(projectId, automationId),
      managerExists: wiring.managerExists,
    });
    if (!owner) return undefined;
    let shimDir: string | undefined;
    try {
      shimDir = wiring.ensureShim();
    } catch {
      // `cez-manager` may still be on the user's PATH
    }
    const live = () => {
      const current = project.store.getRun(run.id);
      return current !== undefined && !ENDED.has(current.status);
    };
    return { ...owner, ...(shimDir ? { shimDir } : {}), token: wiring.token(owner.managerId, projectId, run.id, live) };
  });
  return () => project.manager.setRoutineManagerProbe?.(undefined);
}
