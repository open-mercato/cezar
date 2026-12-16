import { cpSync, existsSync } from 'node:fs';
import { SELF_REVIEW_PREPARE_COMMAND } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { prepareStatePath } from './prepare-lifecycle.ts';
import { itemEventId, type AutomationStore } from './store.ts';
import type { AutomationDefinition } from './types.ts';

/**
 * Combine (spec 2026-12-16-multi-project-automations § 6): scheduled script routines, one per
 * project, become one routine that covers all their projects and starts a task per item.
 */

export interface CombineOriginal {
  projectId: string;
  definition: AutomationDefinition;
}

/** Why these routines cannot be combined, or undefined. */
export function combineIssue(originals: readonly CombineOriginal[]): string | undefined {
  if (originals.length < 2) return 'Pick at least two routines to combine.';
  const projects = new Set(originals.map((original) => original.projectId));
  if (projects.size !== originals.length) return 'Each routine to combine must run in a different project.';
  for (const { definition } of originals) {
    if (definition.kind !== 'schedule' || !definition.prepare || definition.deferredStart) return `“${definition.name}” is not a scheduled routine with a script.`;
    if (definition.prepare.agentWhen === 'never') return `“${definition.name}” runs a script only; it starts no task to combine.`;
    if (definition.replacedBy) return `“${definition.name}” was already combined into another routine.`;
    if (definition.projects && definition.projects.length > 1) return `“${definition.name}” already covers several projects.`;
  }
  return undefined;
}

/** The new routine, stored in the first routine's project, paused until its script is approved. */
export function combinedDefinition(originals: readonly CombineOriginal[], script: 'template' | 'keep'): Omit<AutomationDefinition, 'id' | 'revision' | 'createdAt' | 'updatedAt'> {
  const first = originals[0]!.definition;
  const prepare = first.prepare!;
  const schedules = new Map<string, NonNullable<AutomationDefinition['schedule']>>();
  for (const { definition } of originals) {
    for (const schedule of definition.schedules ?? (definition.schedule ? [definition.schedule] : [])) {
      if (schedule.type !== 'once') schedules.set(JSON.stringify(schedule), schedule);
    }
  }
  const union = [...schedules.values()];
  const { pins: _pins, pinsByProject: _byProject, agentWhen: _when, ...kept } = prepare;
  return {
    name: first.name,
    ...(first.description ? { description: first.description } : {}),
    enabled: false,
    kind: 'schedule',
    ...(union.length > 1 ? { schedules: union } : {}),
    schedule: union[0] ?? first.schedule,
    ...(first.timeZone ? { timeZone: first.timeZone } : {}),
    // The prompt stays as it was: `{{script.json.*}}` reads the item now, and `{{item.*}}` works too.
    task: first.task,
    prepare: {
      ...kept,
      ...(script === 'template' ? { run: SELF_REVIEW_PREPARE_COMMAND, cwd: 'project' as const } : {}),
      output: 'json',
      fanOut: 'items',
      // No faster than before: each original started at most one task per round.
      maxItemsPerRound: originals.length,
    },
    projects: originals.map((original) => original.projectId),
    ...(first.report ? { report: first.report } : {}),
  };
}

/** The PRs a routine's tasks were about: their numbers and any URLs the run recorded. */
export function routinePrs(runs: readonly RunRecord[], automationId: string): Array<{ number: number; url?: string }> {
  const out = new Map<number, string | undefined>();
  for (const run of runs) {
    const origin = run.automationTrigger ?? run.automation;
    if (origin?.automationId !== automationId) continue;
    for (const ref of run.prRefs ?? []) out.set(ref.number, ref.url ?? out.get(ref.number));
    if (run.prNumber !== undefined && !out.has(run.prNumber)) out.set(run.prNumber, undefined);
    const referenced = /\/pull\/(\d+)(?:[/?#]|$)/.exec(run.referencedPullRequestUrl ?? '');
    if (referenced) out.set(Number(referenced[1]), out.get(Number(referenced[1])) ?? run.referencedPullRequestUrl);
  }
  return [...out].map(([number, url]) => ({ number, ...(url ? { url } : {}) }));
}

/**
 * The receipt events that mark these PRs as already handled, in every key shape an item can
 * have: the template's URL key, and the `#<number>` a kept script's item falls back to.
 */
export function seenEventIds(projectId: string, prs: ReadonlyArray<{ number: number; url?: string }>, repoUrl: string | undefined): string[] {
  const out: string[] = [];
  for (const pr of prs) {
    out.push(itemEventId(projectId, `#${pr.number}`));
    const url = pr.url ?? (repoUrl ? `${repoUrl}/pull/${pr.number}` : undefined);
    if (url) out.push(itemEventId(projectId, url));
  }
  return out;
}

/** One project as Combine sees it: its automation store, its runs and its GitHub address. */
export interface CombineProject {
  projectId: string;
  dataDir: string;
  store: AutomationStore;
  runs: () => readonly RunRecord[];
  repoUrl: () => Promise<string | undefined>;
}

export interface CombineDeps {
  /** The goal's automation refs, by read-model id. */
  refs: ReadonlyArray<{ routineId: string; projectId: string; automationId: string }>;
  inScope: (projectId: string) => boolean;
  project: (projectId: string) => Promise<CombineProject | undefined>;
  pause: (project: CombineProject, automationId: string) => void;
  editable: (definition: AutomationDefinition) => Omit<AutomationDefinition, 'id' | 'revision' | 'createdAt' | 'updatedAt'>;
  unlink: (routineId: string) => void;
  link: (ref: { projectId: string; automationId: string; projectIds: string[] }) => void;
  changed: (project: CombineProject, automationId: string, revision: number) => void;
}

export type CombineResult =
  | { routineId: string; projectId: string; automationId: string; seen: number }
  | { error: string; status: 400 | 403 | 404 | 409 };

/** Combine routines of one goal: create the new one paused, seed what was seen, pause and point the originals at it, relink the goal. */
export async function combineRoutines(routineIds: readonly string[], script: 'template' | 'keep', deps: CombineDeps): Promise<CombineResult> {
  const originals: Array<CombineOriginal & { project: CombineProject; routineId: string }> = [];
  for (const routineId of routineIds) {
    const ref = deps.refs.find((candidate) => candidate.routineId === routineId);
    if (!ref) return { error: `${routineId} is not a project routine of this goal.`, status: 400 };
    if (!deps.inScope(ref.projectId)) return { error: `this manager is not connected to project ${ref.projectId}`, status: 403 };
    const project = await deps.project(ref.projectId);
    const definition = project?.store.get(ref.automationId);
    if (!project || !definition) return { error: `${routineId} no longer exists.`, status: 404 };
    originals.push({ project, routineId, projectId: ref.projectId, definition });
  }
  const issue = combineIssue(originals);
  if (issue) return { error: issue, status: 400 };
  const home = originals[0]!;
  let created: AutomationDefinition;
  try { created = home.project.store.create(combinedDefinition(originals, script)); }
  catch (error) { return { error: error instanceof Error ? error.message : String(error), status: 409 }; }
  let seen = 0;
  for (const original of originals) {
    const prs = routinePrs(original.project.runs(), original.definition.id);
    const repoUrl = prs.some((pr) => !pr.url) ? await original.project.repoUrl().catch(() => undefined) : undefined;
    seen += prs.length;
    home.project.store.seedReceipts(created.id, created.revision, seenEventIds(original.projectId, prs, repoUrl));
    // A script that keeps its own state keeps it, under the new routine's id in the same project.
    const from = prepareStatePath(original.project.dataDir, original.definition.id);
    if (existsSync(from)) {
      try { cpSync(from, prepareStatePath(original.project.dataDir, created.id), { recursive: true }); } catch { /* the script starts fresh */ }
    }
  }
  for (const original of originals) {
    if (original.definition.enabled) deps.pause(original.project, original.definition.id);
    const current = original.project.store.get(original.definition.id);
    if (current) {
      try {
        const updated = original.project.store.update(current.id, current.revision, { ...deps.editable(current), replacedBy: { projectId: home.projectId, automationId: created.id } });
        deps.changed(original.project, updated.id, updated.revision);
      } catch { /* the original stays paused; it only lacks the pointer */ }
    }
    deps.unlink(original.routineId);
  }
  deps.link({ projectId: home.projectId, automationId: created.id, projectIds: created.projects ?? [home.projectId] });
  deps.changed(home.project, created.id, created.revision);
  return { routineId: `automation:${home.projectId}:${created.id}`, projectId: home.projectId, automationId: created.id, seen };
}
