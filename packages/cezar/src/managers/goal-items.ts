/**
 * Goal checklist items: where each item's OWN work stands (#2616 follow-up). An item linked to a
 * dispatched child reads from that child, never from its parent: the child's work counts as landed
 * only once its commits reach the parent's branch (`fixedIn`), not when the child or the lead settles.
 */
import { execFile } from 'node:child_process';
import { deriveTaskState, type Goal, type GoalChecklistUserItem, type GoalItemChildTask, type GoalItemWork } from '@open-mercato/cezar-contract';
import { lastActivityAt } from '../runs/run-index.ts';
import type { RunRecord } from '../runs/store.ts';

type RunsByProject = ReadonlyMap<string, ReadonlyMap<string, RunRecord>>;

/** The run opened (or declared) a pull request of its own. */
function hasOwnPr(run: RunRecord): boolean {
  return Boolean(run.pullRequestUrl || run.prRefs?.length);
}

/** A dispatched child with no PR of its own: its work lands through its parent's branch. */
export function landsThroughParent(run: RunRecord): boolean {
  return Boolean(run.dispatch?.parentRunId) && !hasOwnPr(run);
}

const PR_ORIGIN_RANK = { created: 0, marker: 1, legacy: 2, derived: 3 } as const;

/** The run's pull requests, best first, without the one its record says closed unmerged. */
function prsOf(projectId: string, run: RunRecord): NonNullable<GoalItemWork['prs']> {
  const refs = [...(run.prRefs ?? [])].sort((a, b) => PR_ORIGIN_RANK[a.origin] - PR_ORIGIN_RANK[b.origin]);
  const out = refs
    .filter((ref) => !(run.prEnded?.state === 'closed' && run.prEnded.number === ref.number))
    .map((ref) => ({ projectId, number: ref.number, ...(ref.url ? { url: ref.url } : {}) }));
  if (out.length === 0 && run.pullRequestUrl) {
    const number = Number(/\/pull\/(\d+)/.exec(run.pullRequestUrl)?.[1]);
    if (number > 0 && !(run.prEnded?.state === 'closed' && run.prEnded.number === number)) out.push({ projectId, number, url: run.pullRequestUrl });
  }
  return out.slice(0, 8);
}

/** The pull requests an item's work lands in: the task's own, else the nearest dispatch ancestor's. */
function landingPrs(projectId: string, run: RunRecord, runs: ReadonlyMap<string, RunRecord> | undefined): GoalItemWork['prs'] {
  let current: RunRecord | undefined = run;
  for (let depth = 0; current && depth < 8; depth += 1) {
    if (hasOwnPr(current)) {
      const prs = prsOf(projectId, current);
      return prs.length > 0 ? prs : undefined;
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
  runsByProject: RunsByProject,
  childrenOf: (projectId: string) => ReadonlyMap<string, RunRecord[]> = (projectId) => childIndex(runsByProject.get(projectId) ?? new Map()),
): GoalItemWork {
  const run = item.task ? runsByProject.get(item.task.projectId)?.get(item.task.runId) : undefined;
  const base: GoalItemWork = { state: 'none' };
  if (run && item.task) {
    base.worker = { projectId: item.task.projectId, runId: run.id, title: run.titleSummary ?? run.title, taskState: deriveTaskState(run) };
    const prs = landingPrs(item.task.projectId, run, runsByProject.get(item.task.projectId));
    if (prs) base.prs = prs;
    const children = dispatchedChildren(item.task.projectId, run.id, childrenOf(item.task.projectId));
    if (children.length > 0) base.children = children;
  }
  if (item.fixedIn) return { ...base, state: 'fixed', ...(item.fixedIn.sha ? { sha: item.fixedIn.sha } : {}) };
  if (item.done) return { ...base, state: 'done' };
  if (!run) return base;
  switch (deriveTaskState(run)) {
    case 'queued':
      return { ...base, state: 'queued' };
    case 'in_progress':
      return { ...base, state: 'working' };
    case 'waiting_on_you':
      return { ...base, state: 'waiting' };
    case 'failed':
      return { ...base, state: 'failed' };
    case 'done':
      // A child that finished but whose commits have not reached its parent yet.
      return { ...base, state: landsThroughParent(run) ? 'finished' : 'done' };
    default:
      return base;
  }
}

export function goalItemWork(goal: Goal, runsByProject: RunsByProject): Record<string, GoalItemWork> | undefined {
  const mine = goal.checklist?.mine;
  if (!mine?.length) return undefined;
  // One parent→children index per project, built only for projects an item links.
  const indexes = new Map<string, Map<string, RunRecord[]>>();
  const childrenOf = (projectId: string) => {
    let index = indexes.get(projectId);
    if (!index) indexes.set(projectId, (index = childIndex(runsByProject.get(projectId) ?? new Map())));
    return index;
  };
  return Object.fromEntries(mine.map((item) => [item.id, itemWorkOf(item, runsByProject, childrenOf)]));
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
  if (!BRANCH_RE.test(child) || !BRANCH_RE.test(parent) || child.startsWith('-') || parent.startsWith('-')) return { landed: false };
  const key = `${cwd}\0${child}\0${parent}`;
  const hit = checked.get(key);
  if (hit && now - hit.at < CHECK_TTL_MS) return hit;
  const remember = (result: { landed: boolean; sha?: string }) => {
    checked.set(key, { at: now, ...result });
    if (checked.size > 500) checked.delete(checked.keys().next().value!);
    return result;
  };
  const tip = await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${child}^{commit}`]);
  if (!tip.ok || !tip.stdout.trim()) return remember({ landed: false });
  const childTip = tip.stdout.trim();
  const ancestor = await git(cwd, ['merge-base', '--is-ancestor', childTip, `refs/heads/${parent}`]);
  if (ancestor.ok) {
    // A child that committed nothing still sits on its fork point, which every parent contains.
    const created = await git(cwd, ['reflog', 'show', '--format=%H', `refs/heads/${child}`]);
    const forkPoint = created.ok ? created.stdout.trim().split('\n').at(-1)?.trim() : undefined;
    if (forkPoint && forkPoint === childTip) return remember({ landed: false });
    const merges = await git(cwd, ['rev-list', '--merges', '--ancestry-path', '--reverse', `${childTip}..refs/heads/${parent}`]);
    const mergeSha = merges.ok ? merges.stdout.split('\n')[0]?.trim() : '';
    return remember({ landed: true, sha: mergeSha || childTip });
  }
  // Cherry-picked: `git cherry` marks every child commit already upstream with `-`.
  const cherry = await git(cwd, ['cherry', `refs/heads/${parent}`, childTip]);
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
  runsByProject: RunsByProject,
  cwdOf: (projectId: string) => string | undefined,
  git: GitRunner = runGit,
): Promise<Array<{ itemId: string; runId: string; sha?: string }>> {
  const found: Array<{ itemId: string; runId: string; sha?: string }> = [];
  for (const item of goal.checklist?.mine ?? []) {
    if (!item.task || item.fixedIn || item.reopened) continue;
    const runs = runsByProject.get(item.task.projectId);
    const run = runs?.get(item.task.runId);
    if (!run || !landsThroughParent(run) || !run.branch) continue;
    if (deriveTaskState(run) !== 'done') continue;
    const parent = run.dispatch?.parentRunId ? runs?.get(run.dispatch.parentRunId) : undefined;
    const cwd = cwdOf(item.task.projectId);
    if (!parent?.branch || !cwd) continue;
    const result = await childLandedInParent(cwd, run.branch, parent.branch, git);
    if (result.landed) found.push({ itemId: item.id, runId: run.id, ...(result.sha ? { sha: result.sha } : {}) });
  }
  return found;
}
