import { deriveTaskState, RUN_PR_REF_RANK, type ReferenceStatus, type RunPrRef } from '@open-mercato/cezar-contract';
import { checkedOutWorktreeBranches } from '../git-worktree.ts';
import type { RunRecord } from '../runs/store.ts';
import { fetchGithubBranchPrs, readCachedGithubBranchPrs, readCachedPrStatus, type GithubBranchPr } from '../server/forge/github.ts';

export type GoalRunsByProject = ReadonlyMap<string, ReadonlyMap<string, RunRecord>>;
type ProjectRoots = ReadonlyMap<string, string>;
export interface GoalProjectPrs {
  root: string;
  branches?: ReadonlyMap<string, string>;
  /** Worktree paths whose live checkout status was verified on this read. */
  checkedWorktrees?: ReadonlySet<string>;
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
const checkoutCache = new Map<string, { at: number; branches: ReadonlyMap<string, string>; checkedWorktrees: ReadonlySet<string> }>();

export function cachedGoalPrContext(roots: ProjectRoots): GoalPrContext {
  return new Map([...roots].map(([projectId, root]) => {
    const hit = checkoutCache.get(root);
    return [projectId, { root, ...(hit && Date.now() - hit.at < 60_000 ? { branches: hit.branches, checkedWorktrees: hit.checkedWorktrees } : {}) }];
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
    const checkedWorktrees = new Set(paths);
    if (paths.length) {
      const previous = checkoutCache.get(root);
      const fresh = previous && Date.now() - previous.at < 60_000;
      const known = new Map(fresh ? previous.branches : undefined);
      const checked = new Set(fresh ? previous.checkedWorktrees : undefined);
      for (const path of paths) {
        known.delete(path);
        checked.add(path);
      }
      for (const [path, branch] of branches) known.set(path, branch);
      checkoutCache.delete(root);
      checkoutCache.set(root, { at: Date.now(), branches: known, checkedWorktrees: checked });
      if (checkoutCache.size > 50) checkoutCache.delete(checkoutCache.keys().next().value!);
    }
    const source: GoalProjectPrs = { root, branches, checkedWorktrees };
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

/**
 * The task's own PRs other than `current`, newest first: a task continued after its PR merged opens
 * a second one, and the first must stay visible as merged rather than vanish behind it.
 */
export function goalTaskEarlierPrs(
  run: RunRecord, current: GoalRunPr, source?: GoalProjectPrs, runs?: ReadonlyMap<string, RunRecord>,
): Array<{ number: number; url?: string; status?: ReferenceStatus; title?: string }> {
  const at = (number: number) => run.prRefs?.find((ref) => ref.number === number)?.at ?? '';
  return ownedGoalPrs(run, source, runs)
    .filter((pr) => pr.number !== current.number)
    .sort((a, b) => at(b.number).localeCompare(at(a.number)) || b.number - a.number)
    .map((pr) => ({
      number: pr.number, ...(pr.url ? { url: pr.url } : {}), ...(pr.status ? { status: pr.status } : {}), ...(pr.title ? { title: pr.title } : {}),
    }));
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

