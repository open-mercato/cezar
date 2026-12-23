import { cpSync, existsSync } from 'node:fs';
import { markReplaced, routinePrs, seenEventIds, type CombineProject } from './combine.ts';
import { prepareStatePath } from './prepare-lifecycle.ts';
import type { AutomationDefinition } from './types.ts';

/**
 * A routine's repo list: one script checks every repo on it and each item's task starts in the repo
 * it names. Adding a repo starts it from now (its open work counts as seen); removing one only
 * stops new runs there.
 */

export const MAX_ROUTINE_REPOS = 20;

export interface RoutineReposDeps {
  /** True when this manager may write to the project. */
  inScope: (projectId: string) => boolean;
  project: (projectId: string) => Promise<CombineProject | undefined>;
  pause: (project: CombineProject, automationId: string) => boolean;
  /** Turns a folded-in routine back on when the change it was paused for did not save. */
  resume: (project: CombineProject, automationId: string) => Promise<boolean>;
  editable: (definition: AutomationDefinition) => Omit<AutomationDefinition, 'id' | 'revision' | 'createdAt' | 'updatedAt'>;
  changed: (project: CombineProject, automationId: string, revision: number) => void;
  /** The goal drops a routine folded into this one. */
  unlink?: (projectId: string, automationId: string) => void;
}

export type RoutineReposChange =
  | { projectId: string; automationId: string; add: string; foldIn?: string }
  | { projectId: string; automationId: string; remove: string };

export type RoutineReposResult =
  | { projects: string[]; paused?: true; seen?: number; warnings?: string[] }
  | { error: string; status: 400 | 403 | 404 | 409 };

/** Why this routine cannot take a repo list, or undefined. */
export function reposIssue(definition: AutomationDefinition): string | undefined {
  if (definition.kind !== 'schedule' || !definition.prepare || definition.deferredStart) return 'Only a scheduled routine with a script can check several repos.';
  if (definition.prepare.fanOut !== 'items') return 'Its script must print items (JSON with one entry per PR or issue) to check several repos.';
  if (definition.replacedBy) return 'This routine was combined into another routine.';
  return undefined;
}

/** Add or remove one repo on a routine's list. */
export async function changeRoutineRepos(change: RoutineReposChange, deps: RoutineReposDeps): Promise<RoutineReposResult> {
  if (!deps.inScope(change.projectId)) return { error: `this manager cannot write to project ${change.projectId}`, status: 403 };
  const home = await deps.project(change.projectId);
  const current = home?.store.get(change.automationId);
  if (!home || !current) return { error: 'This routine no longer exists.', status: 404 };
  const issue = reposIssue(current);
  if (issue) return { error: issue, status: current.replacedBy ? 409 : 400 };
  const list = current.projects?.length ? current.projects : [change.projectId];
  const prepare = current.prepare!;

  if ('remove' in change) {
    if (change.remove === change.projectId) return { error: 'The routine lives in this repo: it cannot leave its own list.', status: 400 };
    if (!list.includes(change.remove)) return { error: `${change.remove} is not on this routine's list.`, status: 400 };
    const projects = list.filter((projectId) => projectId !== change.remove);
    const { [change.remove]: _dropped, ...pinsByProject } = prepare.pinsByProject ?? {};
    const next = {
      ...deps.editable(current),
      projects,
      prepare: { ...prepare, pinsByProject: Object.keys(pinsByProject).length ? pinsByProject : undefined },
    };
    let updated: AutomationDefinition;
    try {
      updated = home.store.update(current.id, current.revision, next, (definition) => {
        const baseline = home.store.state(definition.id)?.itemsBaseline;
        if (Array.isArray(baseline)) {
          const still = baseline.filter((projectId) => projectId !== change.remove);
          home.store.setState(definition.id, (state) => ({ ...state, itemsBaseline: still.length ? still : undefined }));
        }
      });
    } catch (error) { return { error: error instanceof Error ? error.message : String(error), status: 409 }; }
    deps.changed(home, updated.id, updated.revision);
    return { projects: updated.projects ?? [change.projectId] };
  }

  const add = change.add;
  if (list.includes(add)) return { error: `${add} is already on this routine's list.`, status: 409 };
  if (list.length >= MAX_ROUTINE_REPOS) return { error: `A routine checks at most ${MAX_ROUTINE_REPOS} repos.`, status: 400 };
  if (!deps.inScope(add)) return { error: `this manager has read-only access to ${add}: change it in settings to add it.`, status: 403 };
  const target = await deps.project(add);
  if (!target) return { error: `${add} is not available on this cockpit.`, status: 404 };

  let original: AutomationDefinition | undefined;
  if (change.foldIn) {
    original = target.store.get(change.foldIn);
    if (!original) return { error: 'The routine to fold in no longer exists.', status: 404 };
    if (original.kind !== 'schedule' || !original.prepare || original.replacedBy || (original.projects?.length ?? 0) > 1) {
      return { error: `“${original.name}” cannot be folded in: it is not a single-repo scheduled routine with a script.`, status: 400 };
    }
    // Paused first, so the two routines never review the same PRs; turned back on if the add fails.
    if (original.enabled && !deps.pause(target, original.id)) return { error: `Could not pause “${original.name}” in ${add}; nothing changed.`, status: 409 };
  }
  const undoFold = async (): Promise<string> => {
    if (!original?.enabled) return '';
    return await deps.resume(target, original.id).catch(() => false) ? '' : ` “${original.name}” in ${add} stayed paused: turn it back on from the routine.`;
  };

  // Combine's routines run the script once per repo, so a new repo needs its own approved script:
  // the routine pauses until it is approved. A one-run routine just passes the new repo to its script.
  const each = list.length > 1 && prepare.runsIn !== 'once';
  const pausing = each && current.enabled;
  const next = {
    ...deps.editable(current),
    ...(pausing ? { enabled: false } : {}),
    projects: [...list, add],
    prepare: each ? prepare : { ...prepare, runsIn: 'once' as const },
  };
  let updated: AutomationDefinition;
  try {
    updated = home.store.update(current.id, current.revision, next, (definition) => {
      // Start from now in the new repo: its first round marks what exists as seen.
      home.store.setState(definition.id, (state) => ({
        ...state,
        itemsBaseline: state.itemsBaseline === 'pending' ? 'pending' : [...new Set([...(state.itemsBaseline ?? []), add])],
      }));
    });
  } catch (error) { return { error: `${error instanceof Error ? error.message : String(error)}${await undoFold()}`, status: 409 }; }

  let seen = 0;
  const warnings: string[] = [];
  if (original) {
    const prs = routinePrs(target.runs(), original.id);
    const repoUrl = prs.some((pr) => !pr.url) ? await target.repoUrl().catch(() => undefined) : undefined;
    seen = prs.length;
    home.store.seedReceipts(updated.id, updated.revision, seenEventIds(add, prs, repoUrl));
    const from = prepareStatePath(target.dataDir, original.id);
    if (each && existsSync(from)) {
      try { cpSync(from, prepareStatePath(target.dataDir, updated.id), { recursive: true }); } catch { /* the script starts fresh */ }
    }
    const marked = markReplaced(target.store, original.id, { projectId: change.projectId, automationId: updated.id }, deps.editable);
    if (marked) deps.changed(target, marked.id, marked.revision);
    else warnings.push(`“${original.name}” in ${add} is paused but not marked as replaced.`);
    deps.unlink?.(add, original.id);
  }
  deps.changed(home, updated.id, updated.revision);
  return {
    projects: updated.projects ?? [change.projectId, add],
    ...(pausing ? { paused: true as const } : {}),
    ...(original ? { seen } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}
