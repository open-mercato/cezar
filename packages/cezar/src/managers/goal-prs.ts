import { deriveTaskState, goalChecklistFinalRole, RUN_PR_REF_RANK, type Goal, type GoalChecklistUserItem, type ReferenceStatus, type RunPrRef } from '@open-mercato/cezar-contract';
import { checkedOutWorktreeBranches } from '../git-worktree.ts';
import type { RunRecord } from '../runs/store.ts';
import { fetchGithubBranchPrs, readCachedGithubBranchPrs, readCachedPrStatus, type GithubBranchPr } from '../server/forge/github.ts';

export type GoalRunsByProject = ReadonlyMap<string, ReadonlyMap<string, RunRecord>>;
type ProjectRoots = ReadonlyMap<string, string>;
export interface GoalProjectPrs {
  root: string;
  branches?: ReadonlyMap<string, string>;
  prs?: ReadonlyMap<string, GithubBranchPr[]>;
  byNumber?: ReadonlyMap<number, GithubBranchPr>;
}
export type GoalPrContext = ReadonlyMap<string, GoalProjectPrs>;

export interface GoalRunPr {
  number: number;
  url?: string;
  title?: string;
  status?: ReferenceStatus;
  endedAt?: string;
  headSha?: string;
  basePr?: GithubBranchPr['basePr'];
}

// Reuse the checkout inventory on writes and in manager context after a goal read warmed it.
const checkoutCache = new Map<string, { at: number; branches: ReadonlyMap<string, string> }>();

export function cachedGoalPrContext(roots: ProjectRoots): GoalPrContext {
  return new Map([...roots].map(([projectId, root]) => {
    const hit = checkoutCache.get(root);
    return [projectId, { root, ...(hit && Date.now() - hit.at < 60_000 ? { branches: hit.branches } : {}) }];
  }));
}

/** Load the refs for all relevant runs and dispatch ancestors, once per project's distinct heads. */
export async function loadGoalPrContext(
  roots: ProjectRoots,
  runsByProject: GoalRunsByProject,
  refs: Iterable<{ projectId: string; runId: string }>,
): Promise<GoalPrContext> {
  const wanted = new Map<string, Map<string, RunRecord>>();
  for (const ref of refs) {
    const runs = runsByProject.get(ref.projectId);
    let run = runs?.get(ref.runId);
    if (!run) continue;
    const project = wanted.get(ref.projectId) ?? new Map<string, RunRecord>();
    wanted.set(ref.projectId, project);
    for (let depth = 0; run && depth < 8 && !project.has(run.id); depth++) {
      project.set(run.id, run);
      const parent: string | undefined = run.dispatch?.parentRunId;
      run = parent ? runs?.get(parent) : undefined;
    }
  }
  const projects = await Promise.all([...roots].map(async ([projectId, root]) => {
    const runs = [...(wanted.get(projectId)?.values() ?? [])];
    const paths = runs.flatMap((run) => run.worktreePath ? [run.worktreePath] : []);
    const branches = paths.length ? await checkedOutWorktreeBranches(root, paths) : new Map<string, string>();
    if (paths.length) {
      const previous = checkoutCache.get(root);
      const known = new Map(previous && Date.now() - previous.at < 60_000 ? previous.branches : undefined);
      for (const path of paths) known.delete(path);
      for (const [path, branch] of branches) known.set(path, branch);
      checkoutCache.delete(root);
      checkoutCache.set(root, { at: Date.now(), branches: known });
      if (checkoutCache.size > 50) checkoutCache.delete(checkoutCache.keys().next().value!);
    }
    const source: GoalProjectPrs = { root, branches };
    const heads = new Set(runs.flatMap((run) => {
      const branch = goalRunBranch(run, source);
      return branch && !run.prHead ? [branch] : [];
    }));
    const prs = heads.size ? await fetchGithubBranchPrs(root, [...heads]) : undefined;
    const byNumber = prs && new Map([...prs.values()].flat().map((pr) => [pr.number, pr]));
    return [projectId, { ...source, ...(prs && byNumber ? { prs, byNumber } : {}) }] as const;
  }));
  return new Map(projects);
}

export function goalRunBranch(run: RunRecord, source?: GoalProjectPrs): string | undefined {
  return (run.worktreePath ? source?.branches?.get(run.worktreePath) : undefined) ?? run.branch;
}

/** The recorded PR links, including records from before the ordered list was written. */
function storedRefs(run: RunRecord): RunPrRef[] {
  const refs = [...(run.prRefs ?? [])];
  const at = run.createdAt;
  const fromUrl = (url: string | undefined, origin: RunPrRef['origin']) => {
    const number = Number(/\/(?:pull|merge_requests)\/(\d+)(?:[/?#]|$)/.exec(url ?? '')?.[1]);
    if (number > 0) refs.push({ number, url: url!, origin, at });
  };
  fromUrl(run.pullRequestUrl, 'created');
  fromUrl(run.referencedPullRequestUrl, 'legacy');
  if (run.markerRefs?.pr) refs.push({ number: run.markerRefs.pr, origin: 'marker', at: run.prRefs?.find((ref) => ref.number === run.markerRefs!.pr)?.at ?? at });
  if (run.prNumber) refs.push({ number: run.prNumber, origin: 'derived', at });
  if (run.prHead) refs.push({ number: run.prHead.number, origin: 'legacy', at });
  return refs.sort((a, b) => RUN_PR_REF_RANK[a.origin] - RUN_PR_REF_RANK[b.origin] || (b.at ?? '').localeCompare(a.at ?? ''));
}

function withPrStatus(run: RunRecord, source: GoalProjectPrs | undefined, reference: GoalRunPr | GithubBranchPr): GoalRunPr {
  const seen = source?.byNumber?.get(reference.number);
  const pr = 'checkedAt' in reference || !seen || (reference.url && reference.url !== seen.url) ? reference : seen;
  const cached = source && readCachedPrStatus(source.root, pr.number);
  const title = pr.title ?? (cached?.url === pr.url ? cached?.title : undefined);
  const storedEnd = run.prEnded?.number === pr.number ? run.prEnded : undefined;
  const isCachedOpen = cached && !['merged', 'closed', 'draft'].includes(cached.status);
  // Keep the richer by-number status unless the head lookup saw a newer state transition.
  const newerBranch = 'checkedAt' in pr && typeof pr.checkedAt === 'number' &&
    (!cached || pr.checkedAt > cached.checkedAt) && !(pr.status === 'open' && isCachedOpen);
  const status = pr.status === 'merged' || cached?.status === 'merged'
    ? 'merged'
    : (newerBranch ? pr.status : cached?.status ?? pr.status) ?? storedEnd?.state;
  if (!status) return title ? { ...pr, title } : pr;
  const endedAt = (pr.status === status ? pr.endedAt : undefined) ?? (cached?.status === status ? cached.endedAt : undefined) ?? (storedEnd?.state === status ? storedEnd.at : undefined);
  // Only the branch lookup identified the PR's repository and actual base. A bare stored number
  // can share its status, but is insufficient to attach a link to another PR.
  const basePr = reference.url || 'checkedAt' in reference ? pr.basePr : undefined;
  // Only an owned, verified head can establish which commit the PR actually merged.
  const headSha = 'checkedAt' in reference && reference.status === 'merged' ? reference.headSha : undefined;
  return {
    number: pr.number, ...(pr.url ? { url: pr.url } : {}), ...(title ? { title } : {}), status,
    ...(endedAt ? { endedAt } : {}), ...(basePr && status !== 'merged' && status !== 'closed' ? { basePr } : {}),
    ...(headSha ? { headSha } : {}),
  };
}

function storedPrs(run: RunRecord, source: GoalProjectPrs | undefined, onlyCreated: boolean): GoalRunPr[] {
  const refs = storedRefs(run);
  const byNumber = new Map<number, GoalRunPr>();
  for (const ref of refs) {
    if (onlyCreated && ref.origin !== 'created') continue;
    if (byNumber.has(ref.number)) continue;
    const url = ref.url ?? refs.find((other) => other.number === ref.number && other.url)?.url;
    byNumber.set(ref.number, withPrStatus(run, source, { number: ref.number, ...(url ? { url } : {}) }));
  }
  return [...byNumber.values()];
}

/** The PRs on the actual head, or recorded creation evidence when head ownership is unknown. */
function verifiedBranchPrs(run: RunRecord, source?: GoalProjectPrs): GithubBranchPr[] | undefined {
  const branch = goalRunBranch(run, source);
  return source && branch && !run.prHead
    ? source.prs?.get(branch) ?? readCachedGithubBranchPrs(source.root, branch)
    : undefined;
}

export function ownedGoalPrs(run: RunRecord, source?: GoalProjectPrs, runs?: ReadonlyMap<string, RunRecord>): GoalRunPr[] {
  const verified = verifiedBranchPrs(run, source);
  if (!verified) {
    let candidates = storedPrs(run, source, true);
    // Older runs can carry the parent's PR in pullRequestUrl. A verified child head wins;
    // when it is unavailable, compare against the ancestors' own PRs, not their mentions.
    let parentId = run.dispatch?.parentRunId;
    for (let depth = 1; candidates.length && parentId && depth < 8; depth += 1) {
      const parent = runs?.get(parentId);
      if (!parent || parent.id === run.id) break;
      const parentPrs = ownedGoalPrs(parent, source);
      candidates = candidates.filter((pr) => !parentPrs.some((parentPr) =>
        pr.number === parentPr.number && (!pr.url || !parentPr.url || pr.url === parentPr.url)));
      parentId = parent.dispatch?.parentRunId;
    }
    return candidates.sort((a, b) => prRank(a) - prRank(b));
  }
  return verified
    // An ended PR from before the run began can belong to a prior use of the same branch name.
    .map((pr) => ({ ...withPrStatus(run, source, pr), updatedAt: pr.updatedAt }))
    .filter((pr) => !pr.endedAt || Date.parse(pr.endedAt) >= Date.parse(run.createdAt))
    .sort((a, b) => prRank(a) - prRank(b) || b.updatedAt.localeCompare(a.updatedAt));
}

function prRank(pr: GoalRunPr): number {
  return pr.status === 'closed' ? 2 : pr.status === 'merged' ? 1 : 0;
}

/** A review or legacy task may still show its declared PR, even when it did not open it. */
export function goalTaskPr(run: RunRecord, source?: GoalProjectPrs): GoalRunPr | undefined {
  const owned = ownedGoalPrs(run, source);
  if (owned.length && verifiedBranchPrs(run, source)) return owned[0];
  const refs = storedPrs(run, source, false).sort((a, b) => prRank(a) - prRank(b));
  return owned.find((pr) => pr.status !== 'closed') ?? refs.find((pr) => pr.status !== 'closed') ?? owned[0] ?? refs[0];
}

/** Top-level legacy tasks may have a marker in place of a saved PR URL. Children inherit instead. */
export function goalItemRunPrs(run: RunRecord, source?: GoalProjectPrs, runs?: ReadonlyMap<string, RunRecord>): GoalRunPr[] {
  const owned = ownedGoalPrs(run, source, runs);
  if (
    verifiedBranchPrs(run, source) || owned.some((pr) => pr.status !== 'closed') ||
    run.dispatch?.parentRunId || run.readOnly || run.prHead || /review/i.test(run.workflow)
  ) return owned;
  return storedPrs(run, source, false).sort((a, b) => prRank(a) - prRank(b));
}

/** A stale end stamp cannot settle a wait on the run's active PR. */
export function goalRunTaskState(run: RunRecord, pr: GoalRunPr | undefined) {
  if (!pr || !run.prEnded || (run.prEnded.number === pr.number && (!pr.status || run.prEnded.state === pr.status))) {
    return deriveTaskState(run);
  }
  const { prEnded: _stale, ...current } = run;
  return deriveTaskState(current);
}

// ---- the goal PR: one PR the goal ships as (#2616) -----------------------------------------------

/** The PR a goal ships as, with what its lead task's branch read says about it. */
export interface GoalPr extends GoalRunPr {
  projectId: string;
  /** The goal's own task that owns the PR. */
  runId: string;
  branch?: string;
  /** The PR head as the forge last saw it: what has been pushed. */
  pushedSha?: string;
}

const goalPrKey = (projectId: string, number: number) => `${projectId}#${number}`;

function isRoutineRun(run: RunRecord): boolean {
  return Boolean(run.automation || run.automationTracker || run.automationTrigger);
}

/** The first PR that `run` or its nearest dispatch ancestor owns, from `start` levels up. */
function flowPr(projectId: string, run: RunRecord, runs: ReadonlyMap<string, RunRecord> | undefined, context: GoalPrContext | undefined, start: number): GoalRunPr | undefined {
  let current: RunRecord | undefined = run;
  for (let depth = 0; current && depth < 8; depth += 1) {
    if (depth >= start) {
      const owned = ownedGoalPrs(current, context?.get(projectId), runs)[0];
      if (owned) return owned;
    }
    const parentId: string | undefined = current.dispatch?.parentRunId;
    current = parentId && parentId !== current.id ? runs?.get(parentId) : undefined;
  }
  return undefined;
}

/**
 * The goal PR: a merge-gate PR row (`pr:<project>#<n>`, an own non-routine, non-review task's PR,
 * or a merge-gate item's task's PR).
 * With several rows (stacked ones aside) it is the one most checklist items' dispatched work flows
 * into, then the one most items link directly; a tie has none, so separate PRs keep the merge rule.
 */
export function goalPrOf(
  goal: Pick<Goal, 'taskRefs' | 'checklist'>,
  runsByProject: GoalRunsByProject,
  context?: GoalPrContext,
): GoalPr | undefined {
  const candidates = new Map<string, GoalPr>();
  // A merge-gate item the user or manager added names the goal PR through its linked task too.
  const gates = (goal.checklist?.mine ?? []).flatMap((item) =>
    item.task && goalChecklistFinalRole(item) === 'merge' ? [{ ...item.task, job: undefined }] : []);
  for (const ref of [...goal.taskRefs, ...gates]) {
    if (ref.job) continue;
    const runs = runsByProject.get(ref.projectId);
    const run = runs?.get(ref.runId);
    if (!run || isRoutineRun(run) || /review/i.test(run.workflow) || run.readOnly) continue;
    const source = context?.get(ref.projectId);
    const pr = ownedGoalPrs(run, source, runs)[0];
    if (!pr) continue;
    const key = goalPrKey(ref.projectId, pr.number);
    if (candidates.has(key) || goal.checklist?.dismissed?.[`pr:${key}`]) continue;
    const branch = goalRunBranch(run, source);
    const pushedSha = verifiedBranchPrs(run, source)?.find((seen) => seen.number === pr.number)?.headSha;
    candidates.set(key, { ...pr, projectId: ref.projectId, runId: run.id, ...(branch ? { branch } : {}), ...(pushedSha ? { pushedSha } : {}) });
  }
  // A PR stacked on another candidate's head ships through it.
  for (const [key, pr] of candidates) {
    if (pr.basePr && candidates.has(goalPrKey(pr.projectId, pr.basePr.number))) candidates.delete(key);
  }
  if (candidates.size <= 1) return candidates.values().next().value;
  // Rank by items whose dispatched work flows in, then by items linked to the PR's own task.
  const score = new Map<string, number>();
  for (const item of goal.checklist?.mine ?? []) {
    if (!item.task) continue;
    const runs = runsByProject.get(item.task.projectId);
    const run = runs?.get(item.task.runId);
    const via = run && flowPr(item.task.projectId, run, runs, context, 1);
    const own = run && !via ? flowPr(item.task.projectId, run, runs, context, 0) : undefined;
    const pr = via ?? own;
    const key = pr && goalPrKey(item.task.projectId, pr.number);
    if (key && candidates.has(key)) score.set(key, (score.get(key) ?? 0) + (via ? 1000 : 1));
  }
  const ranked = [...score].sort((a, b) => b[1] - a[1]);
  if (!ranked.length || ranked[1]?.[1] === ranked[0]![1]) return undefined;
  return candidates.get(ranked[0]![0]);
}

/** Whether an item's task's work goes into the goal PR: its own PR is it, or it has none and an ancestor's is. */
export function itemFlowsIntoGoalPr(
  item: Pick<GoalChecklistUserItem, 'task'>,
  goalPr: GoalPr | undefined,
  runsByProject: GoalRunsByProject,
  context?: GoalPrContext,
): boolean {
  if (!goalPr || !item.task || item.task.projectId !== goalPr.projectId) return false;
  const runs = runsByProject.get(item.task.projectId);
  const run = runs?.get(item.task.runId);
  return run !== undefined && flowPr(item.task.projectId, run, runs, context, 0)?.number === goalPr.number;
}

export function isGoalPr(goalPr: GoalPr | undefined, ref: { projectId: string; number: number } | undefined): boolean {
  return Boolean(goalPr && ref && goalPr.projectId === ref.projectId && goalPr.number === ref.number);
}
