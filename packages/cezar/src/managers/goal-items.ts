/**
 * Goal checklist items: where each item's OWN work stands (#2616 follow-up). An item linked to a
 * dispatched child reads from that child, never from its parent: the child's work counts as landed
 * only once its implementation changes reach the parent's branch or its own PR merges.
 */
import { deriveTaskState, goalChecklistFinalRole, goalChecklistOutcome, goalChecklistTitle, legacyGoalChecklistPrNumber, type Goal, type GoalChecklistUserItem, type GoalItemChildTask, type GoalItemWork } from '@open-mercato/cezar-contract';
import { createHash } from 'node:crypto';
import { execFile } from '../core/process-launch.ts';
import { collectSecretValues, redactSecrets } from '../core/secret-redaction.ts';
import { stepCanImplement } from '../dispatch/engine.ts';
import { lastActivityAt } from '../runs/run-index.ts';
import type { RunRecord } from '../runs/store.ts';
import { stepKind } from '../workflows/types.ts';
import type { GoalsStore } from './goals-store.ts';
import { goalItemRunPrs, goalPrOf, goalRunBranch, goalRunTaskState, goalTaskPr, itemFlowsIntoGoalPr, ownedGoalPrs, type GoalPrContext, type GoalProjectPrs, type GoalRunPr, type GoalRunsByProject } from './goal-prs.ts';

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

/** Eligibility is about the run's instruction and permissions. Its display title can change every turn. */
export function canFixChecklistItem(run: RunRecord): boolean {
  const dispatch = run.dispatch;
  if (run.readOnly || run.enforceReadOnly || dispatch?.kind === 'review' || dispatch?.verification ||
    dispatch?.reviewOf?.length || dispatch?.report?.verdict) return false;
  const def = run.workflowDef;
  if ((!def || def.source === 'built-in') && (run.workflow === 'review-pr' || run.workflow === 'assess-impact')) return false;
  if (def?.graph) {
    return def.graph.nodes.some((node) =>
      node.type === 'dispatch' || node.type === 'workflow' || (node.type === 'agent' && stepCanImplement(node)));
  }
  if (def) return def.steps.some((step) => stepKind(step) === 'agent' && stepCanImplement(step));
  return !run.steps.length || run.steps.some((step) => step.kind !== 'check' &&
    (!step.toolPolicy || (!step.toolPolicy.enforceReadOnly && stepCanImplement(step.toolPolicy))));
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
  // A goal-PR tick reads by its label (`doneBy`), not as a bare fix.
  if (item.fixedIn && !item.fixedIn.goalPr) return { ...base, state: 'fixed', ...(item.fixedIn.sha ? { sha: item.fixedIn.sha } : {}) };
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

/** `code`: git's exit status; absent or null when it never exited on its own (timeout, spawn error). */
export type GitRunner = (cwd: string, args: string[]) => Promise<{ ok: boolean; stdout: string; code?: number | null }>;

const runGit: GitRunner = (cwd, args) =>
  new Promise((resolve) => {
    execFile('git', args, { cwd, encoding: 'utf8', timeout: 5_000, maxBuffer: 1024 * 1024 }, (err, stdout) =>
      resolve({ ok: !err, stdout: stdout ?? '', code: err ? (typeof err.code === 'number' && !err.killed ? err.code : null) : 0 }),
    );
  });

/** A failed call that was not git answering "no" (`merge-base --is-ancestor` exits 1 for that). */
function gitFailed(args: readonly string[], result: { ok: boolean; code?: number | null }): boolean {
  return !result.ok && !(args[0] === 'merge-base' && args[1] === '--is-ancestor' && result.code === 1);
}

const BRANCH_RE = /^[A-Za-z0-9._/-]{1,200}$/;
const COMMIT_RE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const CHECK_TTL_MS = 30_000;
const checked = new Map<string, { at: number; sha?: string; landed: boolean }>();
const inFlight = new Map<string, Promise<{ landed: boolean; sha?: string }>>();
/**
 * Answers keyed by both branch tips and the child's reflog: outlive the TTL, since a check costs up
 * to eight git calls. Only checks whose every git call answered are kept here.
 */
const byTips = new Map<string, { landed: boolean; sha?: string }>();
/** Fix checks at once across every goal read (were serial: 14s for 80 tasks). */
const FIX_CHECK_CONCURRENCY = 8;

/**
 * At most `limit` functions at once in total. A freed slot goes to the waiting caller with the
 * fewest running (earliest waiter on a tie), so one goal page never queues behind a whole goal
 * list's backlog. `limit(caller)(fn)` answers `fn`'s result.
 */
export function createFairLimiter(limit: number): (caller: object) => <R>(fn: () => Promise<R>) => Promise<R> {
  let active = 0;
  const running = new Map<object, number>();
  const waiting = new Map<object, Array<() => void>>();
  const start = (caller: object) => running.set(caller, (running.get(caller) ?? 0) + 1);
  const release = (caller: object) => {
    const left = running.get(caller)! - 1;
    if (left) running.set(caller, left);
    else running.delete(caller);
    let next: object | undefined;
    for (const candidate of waiting.keys()) {
      if (next === undefined || (running.get(candidate) ?? 0) < (running.get(next) ?? 0)) next = candidate;
    }
    if (next === undefined) {
      active--;
      return;
    }
    const queue = waiting.get(next)!;
    const resolve = queue.shift()!;
    if (!queue.length) waiting.delete(next);
    start(next);
    resolve();
  };
  return (caller) => async (fn) => {
    if (active < limit) {
      active++;
      start(caller);
    } else {
      // `release` hands this caller the slot and counts it as running.
      await new Promise<void>((resolve) => {
        const queue = waiting.get(caller);
        if (queue) queue.push(resolve);
        else waiting.set(caller, [resolve]);
      });
    }
    try {
      return await fn();
    } finally {
      release(caller);
    }
  };
}

/** Shared by the goal list (every goal at once) and the goal page, so git never runs wider than this. */
const fixChecks = createFairLimiter(FIX_CHECK_CONCURRENCY);

const TEST_DIR_RE = /(?:^|\/)(?:__tests__|__snapshots__|tests?)\//;
const TEST_FILE_RE = /(?:\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]+\.py$|_test\.(?:py|go|rs|rb)$|_spec\.rb$)/;

export function hasImplementationFiles(files: readonly string[]): boolean {
  return files.some(isImplementationFile);
}

function isImplementationFile(file: string): boolean {
  return !TEST_DIR_RE.test(file) && !TEST_FILE_RE.test(file);
}

function headRef(branch: string): string | undefined {
  return BRANCH_RE.test(branch) && !branch.startsWith('-') ? `refs/heads/${branch}` : undefined;
}

async function commitAt(cwd: string, ref: string, git: GitRunner): Promise<string | undefined> {
  const result = await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  const sha = result.stdout.trim();
  return result.ok && COMMIT_RE.test(sha) ? sha : undefined;
}

async function changedPaths(cwd: string, from: string, to: string, git: GitRunner): Promise<string[]> {
  const result = await git(cwd, ['diff', '--name-only', '--no-renames', '-z', from, to, '--']);
  return result.ok ? result.stdout.split('\0').filter(Boolean) : [];
}

/**
 * Use the branch creation and its own commit operations as provenance. First-parent history
 * alone could include commits a check task inherited by fast-forward or reset.
 */
async function childFixingWork(
  cwd: string,
  childRef: string,
  tip: string,
  git: GitRunner,
  createdAt?: string,
  landedPaths?: ReadonlySet<string>,
  read?: { ok: boolean; stdout: string },
): Promise<{ fork: string } | undefined> {
  const reflog = read ?? await readReflog(cwd, childRef, git);
  if (!reflog.ok) return;
  const entries = reflog.stdout.trimEnd().split('\n').map((line) => {
    const [sha, selector, action] = line.split('\t', 3);
    return { sha, action, at: Number(/@\{(\d+)\}$/.exec(selector ?? '')?.[1]) };
  });
  const oldest = entries.at(-1);
  const start = createdAt === undefined ? -Infinity : Math.floor(Date.parse(createdAt) / 1000);
  const before = entries.findIndex((entry) => entry.at < start);
  const fork = before === -1
    ? oldest?.action?.startsWith('branch: Created from ') && oldest.sha
    : entries[before]?.sha;
  if (!fork || !COMMIT_RE.test(fork) || fork === tip) return;
  const made = new Set(entries.filter(({ action, at }) => at >= start && /^(?:commit(?: \(amend\))?|cherry-pick):/.test(action ?? '')).map(({ sha }) => sha));
  if (!made.size) return;
  // A branch reset behind its fork is not a change the child made.
  if (!(await git(cwd, ['merge-base', '--is-ancestor', fork, tip])).ok) return;
  const paths = (await changedPaths(cwd, fork, tip, git)).filter((path) =>
    isImplementationFile(path) && (!landedPaths || landedPaths.has(path)));
  if (!paths.length) return;
  const workOn = (head: string) => git(cwd, [
    '--literal-pathspecs', 'log', '--first-parent', '--full-history', '--no-merges', '--format=%H', `${fork}..${head}`, '--', ...paths,
  ]);
  const work = await workOn(tip);
  if (!work.ok) return;
  if (work.stdout.split('\n').some((sha) => made.has(sha))) return { fork };

  // Rebase replaces the old shas. Recognize an equivalent patch from the pre-rebase tip.
  const rebase = entries.findIndex(({ action, at }) => at >= start && action?.startsWith('rebase (finish):'));
  const preRebase = rebase !== -1 ? entries[rebase + 1]?.sha : undefined;
  if (!preRebase || !COMMIT_RE.test(preRebase)) return;
  const original = await workOn(preRebase);
  if (!original.ok) return;
  const authored = new Set(original.stdout.split('\n').filter((sha) => made.has(sha)));
  if (!authored.size) return;
  const cherry = await git(cwd, ['cherry', tip, preRebase, fork]);
  if (cherry.ok && cherry.stdout.split('\n').some((line) => line.startsWith('- ') && authored.has(line.slice(2)))) return { fork };
}

function readReflog(cwd: string, ref: string, git: GitRunner) {
  return git(cwd, ['reflog', 'show', '--date=unix', '--format=%H%x09%gD%x09%gs', ref]);
}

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
  createdAt?: string,
  tips?: BranchTips,
): Promise<{ landed: boolean; sha?: string }> {
  const childRef = headRef(child);
  const parentRef = headRef(parent);
  if (child === parent || !childRef || !parentRef) return { landed: false };
  const key = `${cwd}\0${child}\0${parent}\0${createdAt ?? ''}`;
  const hit = checked.get(key);
  if (hit && now - hit.at < CHECK_TTL_MS) return hit;
  // The goal list and the goal page often ask at once: share one check.
  const running = inFlight.get(key);
  if (running) return running;
  const check = landedCheck(cwd, childRef, parentRef, key, git, now, createdAt, tips)
    .finally(() => inFlight.delete(key));
  inFlight.set(key, check);
  return check;
}

async function landedCheck(
  cwd: string,
  childRef: string,
  parentRef: string,
  key: string,
  git: GitRunner,
  now: number,
  createdAt?: string,
  tips?: BranchTips,
): Promise<{ landed: boolean; sha?: string }> {
  // A timeout or a failed read is not an answer: such a check never enters `byTips`.
  let sure = true;
  const run = git;
  const tracked: GitRunner = async (dir, args) => {
    const result = await run(dir, args);
    if (gitFailed(args, result)) sure = false;
    return result;
  };
  const known = await tips?.(cwd);
  const [childTip, parentTip] = known
    ? [known.get(childRef), known.get(parentRef)]
    : await Promise.all([commitAt(cwd, childRef, tracked), commitAt(cwd, parentRef, tracked)]);
  // A missing tip is "not landed" already: no reflog to read.
  const reflog = childTip && parentTip ? await readReflog(cwd, childRef, tracked) : { ok: false, stdout: '' };
  // The child's provenance is its reflog: a recreated branch or a pruned log reads as a new key.
  const tipsKey = childTip && parentTip && reflog.ok
    ? `${key}\0${childTip}\0${parentTip}\0${createHash('sha1').update(reflog.stdout).digest('hex')}`
    : undefined;
  const remember = (result: { landed: boolean; sha?: string }) => {
    checked.set(key, { at: now, ...result });
    if (checked.size > 500) checked.delete(checked.keys().next().value!);
    if (tipsKey && sure) {
      byTips.set(tipsKey, result);
      if (byTips.size > 1000) byTips.delete(byTips.keys().next().value!);
    }
    return result;
  };
  if (!childTip || !parentTip) return remember({ landed: false });
  // Neither tip nor the reflog moved: the commits behind them, and so the answer, are the same.
  const same = tipsKey && byTips.get(tipsKey);
  if (same) return remember(same);
  git = tracked;
  const ancestor = await git(cwd, ['merge-base', '--is-ancestor', childTip, parentTip]);
  if (ancestor.ok) {
    const merges = await git(cwd, ['rev-list', '--first-parent', '--merges', '--ancestry-path', '--reverse', `${childTip}..${parentTip}`]);
    if (!merges.ok) return remember({ landed: false });
    const merge = merges.stdout.split('\n')[0]?.trim();
    const integrated = merge && COMMIT_RE.test(merge) && !(await git(cwd, ['merge-base', '--is-ancestor', childTip, `${merge}^1`])).ok ? merge : undefined;
    const landedPaths = integrated ? new Set(await changedPaths(cwd, `${integrated}^1`, integrated, git)) : undefined;
    const work = await childFixingWork(cwd, childRef, childTip, git, createdAt, landedPaths, reflog);
    return remember(work ? { landed: true, sha: integrated ?? childTip } : { landed: false });
  }
  // A divergent fork can have its own unmerged patches. Count only commits made by the child.
  const work = await childFixingWork(cwd, childRef, childTip, git, createdAt, undefined, reflog);
  if (!work) return remember({ landed: false });
  const cherry = await git(cwd, ['cherry', parentTip, childTip, work.fork]);
  const lines = cherry.ok ? cherry.stdout.split('\n').filter(Boolean) : [];
  if (lines.length > 0 && lines.every((line) => line.startsWith('-'))) return remember({ landed: true });
  return remember({ landed: false });
}

/** Test seam: forget cached checks. */
export function clearChildLandedCache(): void {
  checked.clear();
  byTips.clear();
  trailers.clear();
}

export interface FixedItem {
  itemId: string;
  runId: string;
  sha?: string;
  at?: string;
  /** Set when the work was pushed into the goal PR rather than landed (#2616). */
  goalPr?: { projectId: string; number: number };
  /** A saved in-goal-PR stamp with no item-specific proof: drop it (`clearItemFixed`, item-1ff524). */
  clear?: true;
}

/**
 * Items with proof of the dispatched child's own landed changes, or of item-specific work pushed onto
 * the open goal PR's head: a child its parent integrated, or a `Goal-Item:` trailer. The lead's own
 * commits never tick an item merely linked to it (item-1ff524), and a saved lead stamp without that
 * proof comes back as `clear`. Review and merge gates never tick from the goal PR. Read-only; the
 * caller persists what it finds (`applyDetectedFixes`).
 */
export async function detectFixedItems(
  goal: Goal,
  runsByProject: GoalRunsByProject,
  cwdOf: (projectId: string) => string | undefined,
  git: GitRunner = runGit,
  context?: GoalPrContext,
  /** Who takes turns for git slots: one goal read (the goal list passes one for all its goals). */
  caller: object = {},
): Promise<FixedItem[]> {
  const goalPr = goalPrOf(goal, runsByProject, context);
  const openGoalPr = goalPr && goalPr.status !== 'merged' && goalPr.status !== 'closed' ? goalPr : undefined;
  const tips = branchTips(git);
  const check = async (item: GoalChecklistUserItem): Promise<FixedItem | undefined> => {
    if (!item.task || item.done || item.reopened) return;
    const runs = runsByProject.get(item.task.projectId);
    const run = runs?.get(item.task.runId);
    const source = context?.get(item.task.projectId);
    if (!run || !canFixChecklistItem(run)) return;
    if (item.fixedIn) {
      // Re-check only what the old rule stamped from the lead's own commits.
      if (!item.fixedIn.goalPr || !openGoalPr || run.id !== openGoalPr.runId || !isGoalPrRef(openGoalPr, item.fixedIn.goalPr)) return;
      const gate = goalChecklistFinalRole(item);
      const proof = gate === 'review' || gate === 'merge' ? undefined : await goalItemTrailer(cwdOf(item.task.projectId), openGoalPr.pushedSha, goal.id, item.id, git);
      // `null`: git could not tell, so keep the stamp until it can.
      if (proof === undefined) return { itemId: item.id, runId: run.id, clear: true };
      return;
    }
    if (openGoalPr && itemFlowsIntoGoalPr(item, openGoalPr, runsByProject, context)) {
      const gate = goalChecklistFinalRole(item);
      if (gate === 'review' || gate === 'merge') return;
      return pushedIntoGoalPr(goal.id, item.id, run, runs, source, cwdOf(item.task.projectId), openGoalPr, git);
    }
    if (!run.dispatch?.parentRunId) return;
    const branch = goalRunBranch(run, source);
    const cwd = cwdOf(item.task.projectId);
    if (!branch || !cwd) return;
    const owned = ownedGoalPrs(run, source, runs)[0];
    if (owned) {
      const ref = headRef(branch);
      if (owned.status !== 'merged' || !owned.endedAt || !owned.headSha || !COMMIT_RE.test(owned.headSha) || !ref) return;
      if (await childFixingWork(cwd, ref, owned.headSha, git, run.createdAt)) {
        return { itemId: item.id, runId: run.id, at: owned.endedAt };
      }
      return;
    }
    if (deriveTaskState(run) !== 'done') return;
    const parent = runs?.get(run.dispatch.parentRunId);
    const parentBranch = parent && goalRunBranch(parent, source);
    if (!parentBranch) return;
    const result = await childLandedInParent(cwd, branch, parentBranch, git, undefined, run.createdAt, tips);
    if (result.landed) return { itemId: item.id, runId: run.id, ...(result.sha ? { sha: result.sha } : {}) };
  };
  const found = await Promise.all((goal.checklist?.mine ?? []).map((item) => fixChecks(caller)(() => check(item))));
  return found.filter((fix): fix is FixedItem => fix !== undefined);
}

/** Every local branch tip of a repository, read once per goal read (`refs/heads/<name>` → sha). */
export type BranchTips = (cwd: string) => Promise<ReadonlyMap<string, string> | undefined>;

function branchTips(git: GitRunner): BranchTips {
  const reads = new Map<string, Promise<ReadonlyMap<string, string> | undefined>>();
  return (cwd) => {
    let read = reads.get(cwd);
    if (!read) {
      read = git(cwd, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads/']).then((result) => {
        if (!result.ok) return undefined;
        const map = new Map<string, string>();
        for (const line of result.stdout.split('\n')) {
          const space = line.indexOf(' ');
          const sha = line.slice(0, space);
          if (space > 0 && COMMIT_RE.test(sha)) map.set(line.slice(space + 1), sha);
        }
        return map;
      });
      reads.set(cwd, read);
    }
    return read;
  };
}

function isGoalPrRef(goalPr: { projectId: string; number: number }, ref: { projectId: string; number: number }): boolean {
  return goalPr.projectId === ref.projectId && goalPr.number === ref.number;
}

/**
 * An item's own fix on the pushed goal PR head: a `Goal-Item:` trailer naming it, or, for a worker
 * other than the lead, its integration merge. The lead's untagged commits are not this item's fix.
 */
async function pushedIntoGoalPr(
  goalId: string,
  itemId: string,
  run: RunRecord,
  runs: ReadonlyMap<string, RunRecord> | undefined,
  source: GoalProjectPrs | undefined,
  cwd: string | undefined,
  goalPr: { projectId: string; number: number; runId: string; pushedSha?: string },
  git: GitRunner,
): Promise<FixedItem | undefined> {
  const pushed = goalPr.pushedSha;
  if (!cwd || !pushed || !COMMIT_RE.test(pushed)) return;
  const into = { projectId: goalPr.projectId, number: goalPr.number };
  const tagged = await goalItemTrailer(cwd, pushed, goalId, itemId, git);
  if (typeof tagged === 'string') return { itemId, runId: run.id, sha: tagged, goalPr: into };
  if (run.id === goalPr.runId) return;
  const branch = goalRunBranch(run, source);
  const parentId = run.dispatch?.parentRunId;
  if (!branch || !headRef(branch) || !parentId || deriveTaskState(run) !== 'done') return;
  const parentBranch = goalRunBranch(runs?.get(parentId) ?? run, source);
  if (!parentBranch || parentBranch === branch) return;
  const result = await childLandedInParent(cwd, branch, parentBranch, git, undefined, run.createdAt);
  if (!result.landed || !result.sha) return;
  if (!(await git(cwd, ['merge-base', '--is-ancestor', result.sha, pushed])).ok) return;
  return { itemId, runId: run.id, sha: result.sha, goalPr: into };
}

const TRAILER_SCAN = 500;
/** Trailer values on a pushed head, keyed by `cwd\0sha`: a commit's history never changes. */
const trailers = new Map<string, Map<string, string>>();

/**
 * The oldest commit reachable from `head` whose message carries `Goal-Item: <goalId>/<itemId>` (or
 * `Goal-Item: <itemId>`); `undefined` without one, `null` when git could not tell.
 */
async function goalItemTrailer(cwd: string | undefined, head: string | undefined, goalId: string, itemId: string, git: GitRunner): Promise<string | undefined | null> {
  if (!cwd || !head || !COMMIT_RE.test(head)) return null;
  const key = `${cwd}\0${head}`;
  let values = trailers.get(key);
  if (!values) {
    // Items checked at once share one log read of the same head.
    let read = trailerReads.get(key);
    if (!read) {
      read = readTrailers(cwd, head, git).finally(() => trailerReads.delete(key));
      trailerReads.set(key, read);
    }
    const loaded = await read;
    if (!loaded) return null;
    values = loaded;
    trailers.set(key, values);
    if (trailers.size > 200) trailers.delete(trailers.keys().next().value!);
  }
  return values.get(`${goalId}/${itemId}`) ?? values.get(itemId);
}

const trailerReads = new Map<string, Promise<Map<string, string> | null>>();

async function readTrailers(cwd: string, head: string, git: GitRunner): Promise<Map<string, string> | null> {
  const log = await git(cwd, ['log', '--regexp-ignore-case', '--extended-regexp', '--grep=^Goal-Item:', `-n${TRAILER_SCAN}`, '--format=%H%x1f%B%x1e', head, '--']);
  if (!log.ok) return null;
  const values = new Map<string, string>();
  for (const record of log.stdout.split('\x1e')) {
    const [sha, body = ''] = record.trim().split('\x1f', 2);
    if (!sha || !COMMIT_RE.test(sha)) continue;
    // Newest first: the last write is the oldest commit naming the item.
    for (const match of body.matchAll(/^Goal-Item:[ \t]*(\S+)[ \t]*$/gim)) values.set(match[1]!, sha);
  }
  return values;
}

/**
 * Persists `detectFixedItems`: stamps new proof and drops in-goal-PR stamps that lost it. Answers
 * the goal as stored after the writes.
 */
export async function applyDetectedFixes(
  goalsStore: Pick<GoalsStore, 'markItemFixed' | 'clearItemFixed' | 'get'>,
  managerId: string,
  goal: Goal,
  runsByProject: GoalRunsByProject,
  cwdOf: (projectId: string) => string | undefined,
  at: string,
  context?: GoalPrContext,
  git: GitRunner = runGit,
  caller: object = {},
): Promise<Goal> {
  let changed = false;
  for (const fix of await detectFixedItems(goal, runsByProject, cwdOf, git, context, caller)) {
    changed = (fix.clear
      ? goalsStore.clearItemFixed(managerId, goal.id, fix.itemId, fix.runId, at)
      : goalsStore.markItemFixed(managerId, goal.id, fix.itemId, { ...(fix.sha ? { sha: fix.sha } : {}), at: fix.at ?? at, ...(fix.goalPr ? { goalPr: fix.goalPr } : {}) }, fix.runId, at)) || changed;
  }
  return changed ? goalsStore.get(managerId, goal.id) ?? goal : goal;
}

const PR_ITEM_ID_RE = /^pr:([^#]+)#(\d+)$/;

function prKeyFromItemId(id: string): string | undefined {
  const match = PR_ITEM_ID_RE.exec(id);
  return match ? `${match[1]}#${match[2]}` : undefined;
}

function isPureDuplicatePrItem(item: GoalChecklistUserItem): boolean {
  if (
    item.fromMessageId ||
    item.tryIt ||
    item.tryVerdict ||
    item.reopened ||
    item.doneBy === 'user' ||
    item.doneBy === 'manager'
  ) return false;
  if (item.id.startsWith('pr:')) return item.addedBy !== 'user';
  return item.addedBy === 'manager' && item.finalRole === 'merge' && Boolean(item.task || item.fixedIn?.goalPr);
}

/**
 * Whether `item` can tick on its own PR's merge: not a review/verify gate, not already settled
 * through `goal-pr`, and (when runs are known) its linked task can implement fixes.
 */
function canCarryPrMerge(
  item: GoalChecklistUserItem,
  runsByProject?: GoalRunsByProject,
): boolean {
  const gate = goalChecklistFinalRole(item);
  if (gate === 'review' || gate === 'verify') return false;
  if (item.doneBy === 'goal-pr' || item.fixedIn?.goalPr) return false;
  if (!runsByProject) return true;
  if (!item.task) return false;
  const run = runsByProject.get(item.task.projectId)?.get(item.task.runId);
  return run !== undefined && canFixChecklistItem(run);
}

/**
 * Removes pure duplicate PR checklist items (`pr:<project>#<n>` or automatic manager merge-gate
 * items) when another non-dismissed checklist item that can tick on that PR's merge already
 * carries it. Never removes user-added items, reopened items, items with their own history, or
 * `finalRole: 'merge'` gates for the goal PR.
 */
export function dedupeGoalChecklist(
  goal: Goal,
  runsByProject?: GoalRunsByProject,
  context?: GoalPrContext,
): Goal {
  const mine = goal.checklist?.mine;
  const history = goal.routineChecklistHistory?.items;
  if (!mine?.length && !history?.length) return goal;
  const dismissed = goal.checklist?.dismissed ?? {};
  const taskKey = (ref: { projectId: string; runId: string }) => `${ref.projectId}/${ref.runId}`;
  const goalPr = runsByProject ? goalPrOf(goal, runsByProject, context) : undefined;
  const goalPrKey = goalPr ? `${goalPr.projectId}#${goalPr.number}` : undefined;

  const carrierPrs = new Map<string, Set<string>>();
  const candidatePrs = new Map<string, Set<string>>();
  const candidates = new Set<string>();
  const eligibleCarriers = new Set<string>();

  for (const item of mine ?? []) {
    const idPr = prKeyFromItemId(item.id);
    const fixedGoalPr = item.fixedIn?.goalPr ? `${item.fixedIn.goalPr.projectId}#${item.fixedIn.goalPr.number}` : undefined;
    const isCandidate = isPureDuplicatePrItem(item);
    if (isCandidate) candidates.add(item.id);
    const eligible = canCarryPrMerge(item, runsByProject);
    if (eligible) eligibleCarriers.add(item.id);
    const carrierSet = new Set<string>();
    const candSet = new Set<string>();
    if (idPr) {
      carrierSet.add(idPr);
      candSet.add(idPr);
    }
    if (fixedGoalPr) {
      candSet.add(fixedGoalPr);
    }
    if (runsByProject && item.task) {
      const runs = runsByProject.get(item.task.projectId);
      const run = runs?.get(item.task.runId);
      if (run) {
        const owned = ownedGoalPrs(run, context?.get(item.task.projectId), runs);
        for (const pr of owned) {
          if (pr.status !== 'closed') candSet.add(`${item.task.projectId}#${pr.number}`);
        }
        // Only PRs this task itself owns (or legacy top-level PRs it ticks on) count as carrier PRs;
        // a child that merely inherits its parent's goal PR via `landingPrs` does not tick on merge.
        if (eligible) {
          for (const pr of goalItemRunPrs(run, context?.get(item.task.projectId), runs)) {
            if (pr.status !== 'closed') carrierSet.add(`${item.task.projectId}#${pr.number}`);
          }
        }
      }
    }
    carrierPrs.set(item.id, carrierSet);
    candidatePrs.set(item.id, candSet);
  }

  const removedInto = new Map<string, string>();
  const attachedTask = new Map<string, NonNullable<GoalChecklistUserItem['task']>>();
  const items = mine ?? [];

  for (let i = 0; i < items.length; i += 1) {
    const dup = items[i]!;
    if (!candidates.has(dup.id) || dismissed[dup.id]) continue;
    const dupPrs = candidatePrs.get(dup.id)!;
    // Never fold a `finalRole: 'merge'` gate for the goal PR.
    // Without runs (the load path) `fixedIn.goalPr` is the only goal-PR evidence.
    if (dup.finalRole === 'merge' && (dup.fixedIn?.goalPr || (goalPrKey && dupPrs.has(goalPrKey)))) continue;
    const dupTaskKey = dup.task ? taskKey(dup.task) : undefined;
    let carrier: GoalChecklistUserItem | undefined;
    // Prefer a real (non-candidate) item; if only another candidate matches, keep the earlier one.
    for (const preferNonCandidate of [true, false]) {
      for (let j = 0; j < items.length; j += 1) {
        if (i === j) continue;
        const other = items[j]!;
        if (dismissed[other.id] || removedInto.has(other.id) || !eligibleCarriers.has(other.id)) continue;
        const otherIsCandidate = candidates.has(other.id);
        if (preferNonCandidate ? otherIsCandidate : (!otherIsCandidate || j > i)) continue;
        if (dup.done !== other.done) continue;
        const otherPrs = carrierPrs.get(other.id)!;
        const samePr = [...dupPrs].some((key) => otherPrs.has(key));
        const sameTask = Boolean(dup.id.startsWith('pr:') && dupTaskKey && other.task && taskKey(other.task) === dupTaskKey);
        if (samePr || sameTask) {
          carrier = other;
          break;
        }
      }
      if (carrier) break;
    }
    if (!carrier) continue;
    removedInto.set(dup.id, carrier.id);
    if (dup.task && !carrier.task && !attachedTask.has(carrier.id)) {
      attachedTask.set(carrier.id, dup.task);
    }
  }

  const nextMine = removedInto.size > 0
    ? items
      .filter((item) => !removedInto.has(item.id))
      .map((item) => {
        const task = attachedTask.get(item.id);
        return task ? { ...item, task } : item;
      })
    : mine;

  const remainingPrs = new Set<string>();
  for (const item of nextMine ?? []) {
    if (dismissed[item.id]) continue;
    for (const key of carrierPrs.get(item.id) ?? []) remainingPrs.add(key);
  }
  const nextHistory = history?.some((item) => {
    const key = prKeyFromItemId(item.id);
    return key !== undefined && remainingPrs.has(key);
  })
    ? history.filter((item) => {
      const key = prKeyFromItemId(item.id);
      return key === undefined || !remainingPrs.has(key);
    })
    : history;

  let nextOrder = goal.checklistOrder;
  if (removedInto.size > 0 && goal.checklistOrder?.length) {
    const kept = new Set(goal.checklistOrder.filter((id) => !removedInto.has(id)));
    const replaced: string[] = [];
    const emitted = new Set<string>();
    for (const id of goal.checklistOrder) {
      const target = removedInto.get(id);
      const chosen = target ? (kept.has(target) ? undefined : target) : id;
      if (chosen && !emitted.has(chosen)) {
        emitted.add(chosen);
        replaced.push(chosen);
      }
    }
    if (replaced.length !== goal.checklistOrder.length || replaced.some((id, idx) => id !== goal.checklistOrder![idx])) {
      nextOrder = replaced;
    }
  }

  if (nextMine === mine && nextHistory === history && nextOrder === goal.checklistOrder) return goal;
  return {
    ...goal,
    ...(nextMine !== mine ? { checklist: { ...goal.checklist, mine: nextMine } } : {}),
    ...(nextOrder !== goal.checklistOrder ? { checklistOrder: nextOrder } : {}),
    ...(nextHistory && nextHistory !== history && goal.routineChecklistHistory ? { routineChecklistHistory: { ...goal.routineChecklistHistory, items: nextHistory } } : {}),
  };
}
