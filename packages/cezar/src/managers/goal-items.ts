/**
 * Goal checklist items: where each item's OWN work stands (#2616 follow-up). An item linked to a
 * dispatched child reads from that child, never from its parent: the child's work counts as landed
 * only once its commits reach the parent's branch (`fixedIn`), not when the child or the lead settles.
 */
import { execFile } from 'node:child_process';
import { deriveTaskState, goalChecklistOutcome, goalChecklistTitle, legacyGoalChecklistPrNumber, type Goal, type GoalChecklistUserItem, type GoalItemChildTask, type GoalItemWork } from '@open-mercato/cezar-contract';
import { collectSecretValues, redactSecrets } from '../core/secret-redaction.ts';
import { lastActivityAt } from '../runs/run-index.ts';
import type { RunRecord } from '../runs/store.ts';
import { goalItemRunPrs, goalRunBranch, goalRunTaskState, goalTaskPr, ownedGoalPrs, type GoalPrContext, type GoalProjectPrs, type GoalRunPr, type GoalRunsByProject } from './goal-prs.ts';

export function taskChecklistOutcome(run: RunRecord, number?: number): string | undefined {
  return goalChecklistOutcome([run.titleSummary, run.title], number)
    ?? goalChecklistOutcome([redactSecrets(run.task?.trimStart().split(/\r?\n/, 1)[0] ?? '', collectSecretValues())], number);
}

/** Generic automatic titles can use an owned PR; an inherited PR can cover unrelated child work. */
export function automaticChecklistItemTitle(
  goal: Goal,
  item: Pick<GoalChecklistUserItem, 'title' | 'task'>,
  runs: GoalRunsByProject,
  context?: GoalPrContext,
): string {
  const number = legacyGoalChecklistPrNumber(item.title);
  const supplied = goalChecklistOutcome([item.title], number);
  if (number === undefined && supplied) return supplied;
  if (item.task) {
    const { projectId, runId } = item.task;
    const projectRuns = runs.get(projectId);
    const run = projectRuns?.get(runId);
    const pr = run && goalItemRunPrs(run, context?.get(projectId), projectRuns).find((candidate) => number === undefined || candidate.number === number);
    return goalChecklistTitle([pr?.title, run && taskChecklistOutcome(run, number ?? pr?.number), supplied, goal.title], number);
  }
  if (number === undefined) return goalChecklistTitle([goal.title]);
  // An old unlinked item only has a number, which may exist in several of the goal's projects.
  let match: { projectId: string; pr: GoalRunPr; run: RunRecord } | undefined;
  for (const ref of goal.taskRefs) {
    if (!runs.has(ref.projectId)) return goalChecklistTitle([supplied, goal.title], number);
    const run = runs.get(ref.projectId)?.get(ref.runId);
    const pr = run && ownedGoalPrs(run, context?.get(ref.projectId)).find((candidate) => candidate.number === number);
    if (!run || !pr) continue;
    if (match && (match.projectId !== ref.projectId || match.pr.url !== pr.url)) return goalChecklistTitle([supplied, goal.title], number);
    if (!match || (!match.pr.title && pr.title)) match = { projectId: ref.projectId, pr, run };
  }
  return goalChecklistTitle([match?.pr.title, match && taskChecklistOutcome(match.run, number), supplied, goal.title], number);
}

/** A dispatched child with no PR of its own: its work lands through its parent's branch. */
function landsThroughParent(run: RunRecord, source?: GoalProjectPrs, runs?: ReadonlyMap<string, RunRecord>): boolean {
  return Boolean(run.dispatch?.parentRunId) && !ownedGoalPrs(run, source, runs).length;
}

/** The pull requests an item's work lands in: the task's own, else the nearest dispatch ancestor's. */
function landingPrs(projectId: string, run: RunRecord, runs: ReadonlyMap<string, RunRecord> | undefined, context?: GoalPrContext): GoalItemWork['prs'] {
  let current: RunRecord | undefined = run;
  for (let depth = 0; current && depth < 8; depth += 1) {
    const prs = goalItemRunPrs(current, context?.get(projectId), runs);
    if (prs.length) {
      return prs.filter((pr) => pr.status !== 'closed').slice(0, 8)
        .map(({ number, url }) => ({ projectId, number, ...(url ? { url } : {}) }));
    }
    const parentId: string | undefined = current.dispatch?.parentRunId;
    current = parentId ? runs?.get(parentId) : undefined;
  }
  return undefined;
}

const MAX_CHILDREN = 20;

/** Runs by their dispatching parent's id, for one project. */
function childIndex(runs: ReadonlyMap<string, RunRecord>): Map<string, RunRecord[]> {
  const index = new Map<string, RunRecord[]>();
  for (const run of runs.values()) {
    const parentId = run.dispatch?.parentRunId;
    if (!parentId) continue;
    const siblings = index.get(parentId);
    if (siblings) siblings.push(run);
    else index.set(parentId, [run]);
  }
  return index;
}

/** Every task `runId` dispatched, recursively, oldest first per level; bounded. */
function dispatchedChildren(projectId: string, runId: string, index: ReadonlyMap<string, RunRecord[]>): GoalItemChildTask[] {
  const out: GoalItemChildTask[] = [];
  const seen = new Set([runId]);
  let frontier = [runId];
  for (let depth = 0; frontier.length > 0 && depth < 4 && out.length < MAX_CHILDREN; depth += 1) {
    const next: string[] = [];
    for (const parentId of frontier) {
      const kids = [...(index.get(parentId) ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      for (const kid of kids) {
        if (seen.has(kid.id) || out.length >= MAX_CHILDREN) continue;
        seen.add(kid.id);
        next.push(kid.id);
        out.push({
          projectId,
          runId: kid.id,
          title: kid.titleSummary ?? kid.title,
          status: kid.status,
          taskState: deriveTaskState(kid),
          workflow: kid.workflow,
          createdAt: kid.createdAt,
          lastActivityAt: lastActivityAt(kid),
        });
      }
    }
    frontier = next;
  }
  return out;
}

/** Where one item's own work stands. */
export function itemWorkOf(
  item: GoalChecklistUserItem,
  runsByProject: GoalRunsByProject,
  context?: GoalPrContext,
  childrenOf: (projectId: string) => ReadonlyMap<string, RunRecord[]> = (projectId) => childIndex(runsByProject.get(projectId) ?? new Map()),
): GoalItemWork {
  const runs = item.task && runsByProject.get(item.task.projectId);
  const run = item.task && runs?.get(item.task.runId);
  const base: GoalItemWork = { state: 'none' };
  const source = item.task && context?.get(item.task.projectId);
  const taskState = run ? goalRunTaskState(run, goalTaskPr(run, source)) : 'done';
  if (run && item.task) {
    base.worker = { projectId: item.task.projectId, runId: run.id, title: run.titleSummary ?? run.title, taskState };
    const prs = landingPrs(item.task.projectId, run, runs, context);
    if (prs) base.prs = prs;
    const children = dispatchedChildren(item.task.projectId, run.id, childrenOf(item.task.projectId));
    if (children.length > 0) base.children = children;
  }
  if (item.fixedIn) return { ...base, state: 'fixed', ...(item.fixedIn.sha ? { sha: item.fixedIn.sha } : {}) };
  if (item.done) return { ...base, state: 'done' };
  if (!run) return base;
  switch (taskState) {
    case 'queued':
      return { ...base, state: 'queued' };
    case 'in_progress':
      return { ...base, state: 'working' };
    case 'waiting_on_you':
      return { ...base, state: 'waiting' };
    case 'failed':
      return { ...base, state: 'failed' };
    case 'done': {
      const owned = ownedGoalPrs(run, source, runs)[0];
      const finished = owned ? owned.status !== 'merged' : Boolean(run.dispatch?.parentRunId);
      return { ...base, state: finished ? 'finished' : 'done' };
    }
    default:
      return base;
  }
}

export function goalItemWork(goal: Goal, runsByProject: GoalRunsByProject, context?: GoalPrContext): Record<string, GoalItemWork> | undefined {
  const mine = goal.checklist?.mine;
  if (!mine?.length) return undefined;
  // One parent→children index per project, built only for projects an item links.
  const indexes = new Map<string, Map<string, RunRecord[]>>();
  const childrenOf = (projectId: string) => {
    let index = indexes.get(projectId);
    if (!index) indexes.set(projectId, (index = childIndex(runsByProject.get(projectId) ?? new Map())));
    return index;
  };
  return Object.fromEntries(mine.map((item) => [item.id, itemWorkOf(item, runsByProject, context, childrenOf)]));
}

// ---- did a child's commits reach its parent's branch? ------------------------------------------

export type GitRunner = (cwd: string, args: string[]) => Promise<{ ok: boolean; stdout: string }>;

const runGit: GitRunner = (cwd, args) =>
  new Promise((resolve) => {
    execFile('git', args, { cwd, encoding: 'utf8', timeout: 5_000, maxBuffer: 1024 * 1024 }, (err, stdout) =>
      resolve({ ok: !err, stdout: stdout ?? '' }),
    );
  });

const BRANCH_RE = /^[A-Za-z0-9._/-]{1,200}$/;
const CHECK_TTL_MS = 30_000;
const checked = new Map<string, { at: number; sha?: string; landed: boolean }>();

/**
 * Whether `child`'s branch reached `parent`'s: the merge commit that brought it in (or the child's
 * tip on a fast-forward), or landed without a sha when every child commit was cherry-picked over.
 */
export async function childLandedInParent(
  cwd: string,
  child: string,
  parent: string,
  git: GitRunner = runGit,
  now = Date.now(),
): Promise<{ landed: boolean; sha?: string }> {
  if (child === parent || !BRANCH_RE.test(child) || !BRANCH_RE.test(parent) || child.startsWith('-') || parent.startsWith('-')) return { landed: false };
  const key = `${cwd}\0${child}\0${parent}`;
  const hit = checked.get(key);
  if (hit && now - hit.at < CHECK_TTL_MS) return hit;
  const remember = (result: { landed: boolean; sha?: string }) => {
    checked.set(key, { at: now, ...result });
    if (checked.size > 500) checked.delete(checked.keys().next().value!);
    return result;
  };
  const childRef = `refs/heads/${child}`;
  const parentRef = `refs/heads/${parent}`;
  const tip = await git(cwd, ['rev-parse', '--verify', '--quiet', `${childRef}^{commit}`]);
  if (!tip.ok || !tip.stdout.trim()) return remember({ landed: false });
  const childTip = tip.stdout.trim();
  const reflog = await git(cwd, ['reflog', 'show', '--format=%H%x09%gs', childRef]);
  const oldest = reflog.ok ? reflog.stdout.trimEnd().split('\n').at(-1) : undefined;
  const [oldestSha, oldestAction] = oldest?.split('\t', 2) ?? [];
  // An expired reflog can omit creation, so only use an actual creation entry
  // to exclude old patches.
  const fork = oldestAction?.startsWith('branch: Created from ') ? oldestSha : undefined;
  if (fork === childTip) return remember({ landed: false });
  const ancestor = await git(cwd, ['merge-base', '--is-ancestor', childTip, parentRef]);
  if (ancestor.ok) {
    // A branch with no new commits still points at its fork.
    if (oldestSha === childTip) return remember({ landed: false });
    const merges = await git(cwd, ['rev-list', '--merges', '--ancestry-path', '--reverse', `${childTip}..${parentRef}`]);
    const mergeSha = merges.ok ? merges.stdout.split('\n')[0]?.trim() : '';
    return remember({ landed: true, sha: mergeSha || childTip });
  }
  // A divergent fork can have its own unmerged patches. Count only commits made by the child.
  const cherry = await git(cwd, ['cherry', parentRef, childTip, ...(fork ? [fork] : [])]);
  const lines = cherry.ok ? cherry.stdout.split('\n').filter(Boolean) : [];
  if (lines.length > 0 && lines.every((line) => line.startsWith('-'))) return remember({ landed: true });
  return remember({ landed: false });
}

/** Test seam: forget cached checks. */
export function clearChildLandedCache(): void {
  checked.clear();
}

/**
 * Items whose dispatched child finished and whose commits reached the parent's branch, with the
 * commit that brought them in. Read-only; the caller persists what it finds (`markItemFixed`).
 */
export async function detectFixedItems(
  goal: Goal,
  runsByProject: GoalRunsByProject,
  cwdOf: (projectId: string) => string | undefined,
  git: GitRunner = runGit,
  context?: GoalPrContext,
): Promise<Array<{ itemId: string; runId: string; sha?: string }>> {
  const found: Array<{ itemId: string; runId: string; sha?: string }> = [];
  for (const item of goal.checklist?.mine ?? []) {
    if (!item.task || item.fixedIn || item.reopened) continue;
    const runs = runsByProject.get(item.task.projectId);
    const run = runs?.get(item.task.runId);
    const source = context?.get(item.task.projectId);
    if (!run || !landsThroughParent(run, source, runs)) continue;
    const branch = goalRunBranch(run, source);
    if (!branch || deriveTaskState(run) !== 'done') continue;
    const parent = run.dispatch?.parentRunId ? runs?.get(run.dispatch.parentRunId) : undefined;
    const cwd = cwdOf(item.task.projectId);
    const parentBranch = parent && goalRunBranch(parent, source);
    if (!parentBranch || !cwd) continue;
    const result = await childLandedInParent(cwd, branch, parentBranch, git);
    if (result.landed) found.push({ itemId: item.id, runId: run.id, ...(result.sha ? { sha: result.sha } : {}) });
  }
  return found;
}
