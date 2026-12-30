// Count-based worktree retention (#483). A busy cockpit leaves one full repo
// checkout per finished task under `.ai/cezar/worktrees/<runId>`; nothing bounds
// the total, so disk saturates. This module decides *which* finished worktrees
// to reclaim (directory only — the `cez/<id8>` branch is kept, so the work stays
// recoverable) and the thin I/O enforcer that performs the reclaim. The selector
// is pure and unit-testable; the enforcer never throws (helper discipline).
import { execFile } from '../core/process-launch.ts';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { branchFor, createWorktree, localBranchExists, pruneOrphans, removeWorktree, worktreeHasUnpreservedWork, WORKTREES_DIR, type OrphanKeptReason } from '../git-worktree.ts';
import { CONTENT_KEEP_REASONS, describeKeep, worktreeRemovalVerdict, type WorktreeRemovalVerdict } from '../worktree-removal.ts';
import { excludeWorktreeFromSpotlight, SPOTLIGHT_MARKER } from '../spotlight-exclusion.ts';
import { slimWorktree, type CanRecloneNodeModules } from './worktree-slim.ts';
import { sweepStaleDepsStaging } from '../worktree-deps.ts';
import { prunePrHeadRefs } from '../automations/pr-head.ts';
import { holderOf, worktreeHolders, type WorktreeHolder } from '../worktree-in-use.ts';
import type { RunRecord, RunStatus } from './store.ts';
import { DEFAULT_WORKTREE_RETENTION, resolveWorktreeIdleDays, resolveWorktreeRemoveGraceMs, resolveWorktreeRetention } from '../config.ts';
import { worktreeDiscardsLocalChanges } from '../worktree-discard.ts';
import { DEFAULT_WORKTREE_REMOVE_GRACE_HOURS } from '../workspace/config.ts';

/** The "finished" status set — mirrors `RunStore.archiveFinished`. A run at the
 *  `review` gate is deliberately excluded: it still needs its worktree to render
 *  the diff and open a draft PR, so reclaiming it would break the gate. */
const FINISHED: ReadonlySet<RunStatus> = new Set<RunStatus>(['done', 'failed', 'cancelled']);

/** Recency key for retention ordering: when a run finished, falling back to when
 *  it was created (a finished run should always have `finishedAt`, but old
 *  records may not). Lexicographic compare is correct for ISO-8601 timestamps. */
function recencyKey(run: RunRecord): string {
  return run.finishedAt ?? run.createdAt;
}

/** A run is reclaimable when it is finished, still has a materialized worktree
 *  directory, has not already been reclaimed, and is not pinned — a pin is the user
 *  saying "keep this one", so it neither leaves nor counts toward `keep`. */
export function isReclaimable(run: RunRecord): boolean {
  return FINISHED.has(run.status) && !!run.worktreePath && !run.worktreeReclaimedAt && !run.pinned;
}

/**
 * Given every run and the keep-count `keep`, return the ids of the finished
 * worktrees whose *directory* should be reclaimed: keep the `keep`
 * most-recently-finished reclaimable worktrees, reclaim the rest.
 *
 * `keep === 0` means "unlimited — never auto-reclaim" and returns `[]`. Ids in `inUse` (a running
 * cezar or node process uses that worktree) are never selected and do not count toward `keep`.
 * Pure: no I/O, no mutation of the input.
 */
export function selectReclaimableWorktrees(runs: readonly RunRecord[], keep: number, inUse: ReadonlySet<string> = new Set()): string[] {
  if (!Number.isFinite(keep) || keep <= 0) return [];
  const reclaimable = runs
    .filter((run) => isReclaimable(run) && !inUse.has(run.id))
    .sort((a, b) => (recencyKey(a) < recencyKey(b) ? 1 : recencyKey(a) > recencyKey(b) ? -1 : 0));
  return reclaimable.slice(keep).map((r) => r.id);
}

/** The slice of the runs store the enforcer needs. Kept structural so the
 *  enforcer stays easy to test and never imports the concrete store. */
export interface RetentionStore {
  listRuns(): RunRecord[];
  updateRun(id: string, patch: { worktreeReclaimedAt?: string; worktreeKeptReason?: WorktreeKeptReason }): unknown;
  /** A lifecycle note on the run (why its tree was kept). Optional for test fakes. */
  appendEvent?(runId: string, event: { type: string; message: string }): unknown;
  /** The run's event-log mtime (ms) — its truest "last activity". Optional for test fakes. */
  eventsMtimeMs?(id: string): number | undefined;
  /** Put the event-log mtime back (a cezar note is not task activity). Optional for test fakes. */
  setEventsMtimeMs?(id: string, ms: number): void;
  /** Where a run's PR review export lives (`prCheckoutDir`). Optional for test fakes. */
  prCheckoutDir?(id: string): string;
  /** One run by id (a Map lookup on RunStore). Optional for test fakes, which fall back to listRuns. */
  getRun?(id: string): RunRecord | undefined;
  /** The run's artifacts (`artifactsDir`), which hold the user's copy of `pr-N.json`. Optional for test fakes. */
  artifactsDir?(id: string): string;
}

/** The slice of the store the re-materializer needs. */
export interface RematerializeStore {
  getRun(id: string): RunRecord | undefined;
  updateRun(id: string, patch: { worktreeReclaimedAt?: string }): unknown;
}

/**
 * A resume and a reclaim pass race on one directory (27d2e432): the pass snapshots the runs, then
 * spends seconds per `git worktree remove`, so a run Continued meanwhile was spawned in a tree the
 * pass then deleted. A resume claims its run before reading it, and awaits a reclaim already in
 * flight; the pass re-reads each run right before removing it and skips a claimed one. The claim
 * only has to outlive the resume's switch to `running`, after which the run is not reclaimable.
 */
const RESUME_CLAIM_MS = 10 * 60_000;
const resumeClaims = new Map<string, number>();
const reclaimsInFlight = new Map<string, Promise<unknown>>();

function claimedForResume(runId: string, now = Date.now()): boolean {
  const at = resumeClaims.get(runId);
  if (at === undefined) return false;
  if (now - at < RESUME_CLAIM_MS) return true;
  resumeClaims.delete(runId);
  return false;
}

/**
 * If retention (#483) reclaimed this run's worktree — branch kept, directory
 * gone, `worktreeReclaimedAt` stamped — re-materialize the directory (via the
 * idempotent `createWorktree`, which reattaches the surviving `cez/<id8>`
 * branch) and CLEAR the stamp. Called on the resume/continue path so a resumed
 * run regains its isolated tree and becomes eligible for retention again;
 * without it the run would keep a directory on disk while staying invisible to
 * the enforcer forever (a leak). Returns true when it re-materialized.
 * Best-effort: never throws (the caller falls back to the repo root).
 */
export async function rematerializeReclaimedWorktree(
  repoRoot: string,
  store: RematerializeStore,
  runId: string,
): Promise<boolean> {
  resumeClaims.set(runId, Date.now());
  await reclaimsInFlight.get(runId)?.catch(() => undefined);
  const run = store.getRun(runId);
  if (!run?.worktreePath || existsSync(run.worktreePath)) return false;
  try {
    // A directory removed outside cezar comes back the same way, but only onto its own surviving
    // branch: a fresh tree off the base would silently stand in for the task's work (27d2e432).
    if (!run.worktreeReclaimedAt && !await localBranchExists(repoRoot, run.branch ?? branchFor(runId))) return false;
    await createWorktree(repoRoot, runId, run.baseBranch ?? 'HEAD', { branch: run.branch, depsInstall: !run.prHead });
    store.updateRun(runId, { worktreeReclaimedAt: undefined });
    return true;
  } catch {
    return false;
  }
}

/**
 * Restore a reclaimed tree for publishing (the PR path), only onto its surviving branch: a branch
 * deleted since (merged and cleaned up) must not come back as a fresh tree off the base.
 */
export async function restoreReclaimedForPublish(repoRoot: string, store: RematerializeStore, runId: string): Promise<boolean> {
  const run = store.getRun(runId);
  if (!run?.worktreeReclaimedAt || !await localBranchExists(repoRoot, run.branch ?? branchFor(runId))) return false;
  return rematerializeReclaimedWorktree(repoRoot, store, runId);
}

/**
 * Enforce the retention budget: reclaim the *directory* of every over-limit
 * finished worktree (branch kept via `removeWorktree` without the branch arg),
 * stamping `worktreeReclaimedAt` on each run actually reclaimed. Returns the
 * reclaimed run ids (for logging/SSE).
 *
 * Never throws (helper discipline). `removeWorktree` is best-effort and does not
 * report failure, so a run is stamped only once its directory is confirmed gone
 * — a locked/permission failure leaves the stamp unset so the next pass retries.
 * Idempotent under races: `removeWorktree` is `--force` + `prune` and a repeated
 * stamp is harmless.
 */
export interface ReclaimOptions {
  /** Timestamp source for the stamp — injectable for deterministic tests. */
  now?: () => string;
  lifecycle?: { requiresGate(runId: string): Promise<boolean>; reclaim(runId: string): Promise<boolean>; allowOrphanPrune?(runId: string): Promise<boolean> };
  /** Directory reclaimer — defaults to the real `removeWorktree` (branch kept).
   *  Injectable so tests can exercise the "removal failed" branch without brittle
   *  filesystem-permission tricks. */
  remove?: (repoRoot: string, worktreePath: string) => Promise<void>;
  /** Extra veto: does this tree hold uncommitted content? The removal verdict checks this too. */
  hasUnpreservedWork?: (path: string) => Promise<boolean>;
  /** What runs from which path — defaults to the live probe (`worktree-in-use.ts`). */
  holders?: () => Promise<readonly WorktreeHolder[]>;
  /** The safe-to-remove decision (`worktree-removal.ts`) — injectable for tests. */
  verdict?: typeof worktreeRemovalVerdict;
  /** Wait after a run's last activity before its tree may go; default Settings' grace (24 h). */
  graceMs?: number;
  /** Last-activity stamp per run — the store's event-log mtime when available. */
  activity?: (run: RunRecord) => string;
  /** Wall clock — injectable for tests. */
  nowMs?: () => number;
  /** The user asked for exactly this now (`cez worktrees reclaim`, Reclaim now): no grace period and
   *  allowed under never-reclaim. Content checks (unless the project discards local changes) and
   *  the in-use check still apply. */
  explicit?: boolean;
  /** True once the caller is gone (a disposed project): no further tree is removed. */
  aborted?: () => boolean;
}

/** The finished worktrees a running process uses right now, run id → reason. Only probes when
 *  there is something over the limit to protect — retention runs after every terminal transition. */
export async function worktreesInUse(
  runs: readonly RunRecord[],
  holders: () => Promise<readonly WorktreeHolder[]> = () => worktreeHolders(),
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const candidates = runs.filter((run) => run.worktreePath && existsSync(run.worktreePath));
  if (candidates.length === 0) return out;
  const all = await holders().catch(() => [] as WorktreeHolder[]);
  for (const run of candidates) {
    const holder = holderOf(run.worktreePath!, all);
    if (holder) out.set(run.id, holder.reason);
  }
  return out;
}

export async function reclaimWorktrees(
  repoRoot: string,
  store: RetentionStore,
  keep: number,
  opts: ReclaimOptions = {},
): Promise<string[]> {
  const runs = store.listRuns();
  const over = Number.isFinite(keep) && keep > 0 && runs.filter(isReclaimable).length > keep;
  const inUse = over ? await worktreesInUse(runs.filter(isReclaimable), opts.holders) : new Map<string, string>();
  const reclaimed = await reclaimRunWorktrees(repoRoot, store, selectReclaimableWorktrees(runs, keep, new Set(inUse.keys())), isReclaimable, opts);
  if (!opts.aborted?.()) await sweepPrHeadRefs(repoRoot, store);
  return reclaimed;
}

/** Runs whose worktree age retention and the disk guard may reclaim or slim: settled statuses,
 *  `review` included — Continue restores the tree from the kept branch. A `waiting` task (it asked
 *  the user something) is never touched: the answer resumes it in that tree (safety audit 676767d5). */
const IDLE_STATUSES: ReadonlySet<RunStatus> = new Set<RunStatus>(['review', 'done', 'failed', 'cancelled']);
/** A PR review export is a copy, not the task's tree: a waiting run's may go too. */
const PR_EXPORT_IDLE_STATUSES: ReadonlySet<RunStatus> = new Set<RunStatus>([...IDLE_STATUSES, 'waiting']);

/**
 * When this run last did anything: the latest of its record timestamps and, when given, its event
 * log's mtime (every turn, note and status change appends there). ISO string, or undefined.
 */
export function lastActivityAt(run: RunRecord, eventsMtimeMs?: number): string {
  const stamps = [run.createdAt, run.startedAt, run.finishedAt, run.idleClosedAt, run.archivedAt]
    .filter((s): s is string => typeof s === 'string' && Number.isFinite(Date.parse(s)))
    .map((s) => Date.parse(s));
  if (eventsMtimeMs !== undefined && Number.isFinite(eventsMtimeMs)) stamps.push(eventsMtimeMs);
  return new Date(stamps.length ? Math.max(...stamps) : Date.parse(run.createdAt) || 0).toISOString();
}

/**
 * Not active, has a materialized tree, not already reclaimed, not pinned, and nothing scheduled
 * to wake it (a usage-limit resume or a monitoring wake would land in a tree this pass removed).
 * Liveness (`isLive`: a queued/starting/live session in the manager) is checked by the caller.
 */
export function isIdleReclaimable(run: RunRecord): boolean {
  return IDLE_STATUSES.has(run.status) && !!run.worktreePath && !run.worktreeReclaimedAt && !run.pinned
    && !run.autoResumeAt && !run.monitoringWakeAt;
}

/**
 * Age retention: ids of idle-reclaimable runs whose last activity is more than `days` old, oldest
 * first. `days <= 0` = off. `activity` maps a run to its last-activity ISO stamp. Pure.
 */
export function selectIdleWorktrees(
  runs: readonly RunRecord[],
  days: number,
  now: number,
  activity: (run: RunRecord) => string = (run) => lastActivityAt(run),
  excluded: ReadonlySet<string> = new Set(),
): string[] {
  if (!Number.isFinite(days) || days <= 0) return [];
  const cutoff = now - days * 86_400_000;
  return runs
    .filter((run) => isIdleReclaimable(run) && !excluded.has(run.id))
    .map((run) => ({ id: run.id, at: Date.parse(activity(run)) }))
    .filter((r) => r.at < cutoff)
    .sort((a, b) => a.at - b.at)
    .map((r) => r.id);
}

/** Extra inputs for passes that may touch `review`/`waiting` runs. */
export interface IdleReclaimOptions extends ReclaimOptions {
  /** True while the manager owns the run (queued, starting, live or parked session). Required:
   *  a parked `waiting` session still runs from its tree. */
  isLive: (runId: string) => boolean;
}

/**
 * Age retention: reclaim the tree of every non-active run idle for more than `days` (0 = off).
 * Same reclaim as the count pass — branch kept, `worktreeReclaimedAt` stamped, restorable on
 * Continue. Never throws.
 */
export async function reclaimIdleWorktrees(
  repoRoot: string,
  store: RetentionStore,
  days: number,
  opts: IdleReclaimOptions,
): Promise<string[]> {
  if (!Number.isFinite(days) || days <= 0) return [];
  const runs = store.listRuns().filter((run) => isIdleReclaimable(run) && !opts.isLive(run.id));
  const ids = selectIdleWorktrees(runs, days, (opts.nowMs ?? Date.now)(), opts.activity);
  return reclaimSelectedWorktrees(repoRoot, store, ids, opts);
}

/**
 * Reclaim these runs' trees when each is still idle-reclaimable, not live and not used by a
 * running process — archive, the disk guard and `cez worktrees` go through here. Branch kept,
 * restorable on Continue. Never throws; returns the ids actually reclaimed.
 */
export async function reclaimSelectedWorktrees(
  repoRoot: string,
  store: RetentionStore,
  ids: readonly string[],
  opts: IdleReclaimOptions,
): Promise<string[]> {
  if (ids.length === 0) return [];
  await freePrCheckoutsOf(store, ids, opts.isLive);
  try {
    const wanted = new Set(ids);
    const inUse = await worktreesInUse(store.listRuns().filter((run) => wanted.has(run.id)), opts.holders);
    const reclaimed = await reclaimRunWorktrees(
      repoRoot, store, ids.filter((id) => !inUse.has(id)),
      (run) => isIdleReclaimable(run) && !opts.isLive(run.id), opts,
    );
    if (reclaimed.length > 0 && !opts.aborted?.()) await sweepPrHeadRefs(repoRoot, store);
    return reclaimed;
  } catch {
    return [];
  }
}

/**
 * Reclaim the trees of exactly these runs (archive, the disk guard, the CLI) — each re-checked
 * against `eligible` right before removal. Branch kept; never throws.
 */
export async function reclaimRunWorktrees(
  repoRoot: string,
  store: RetentionStore,
  ids: readonly string[],
  eligible: (run: RunRecord) => boolean,
  opts: ReclaimOptions = {},
): Promise<string[]> {
  if (ids.length === 0) return [];
  // Never-reclaim (`worktreeRetention: 0`) stops every automatic removal; only an explicit ask goes on.
  if (!opts.explicit && !await worktreeAutoReclaimEnabled(repoRoot)) return [];
  const now = opts.now ?? (() => new Date().toISOString());
  const remove = opts.remove ?? ((root, path) => removeWorktree(root, path)); // branch kept
  const graceMs = opts.explicit ? 0
    : opts.graceMs ?? await resolveWorktreeRemoveGraceMs().catch(() => DEFAULT_WORKTREE_REMOVE_GRACE_HOURS * 3_600_000);
  const activity = opts.activity ?? storeActivity(store);
  const verdictOf = opts.verdict ?? worktreeRemovalVerdict;
  const discards = await worktreeDiscardsLocalChanges(repoRoot);
  const reclaimed: string[] = [];
  for (const id of ids) {
    if (opts.aborted?.()) break;
    // A snapshot taken by the caller is seconds old by now; a run Continued since must keep its tree.
    const runs = store.listRuns();
    const run = runs.find((candidate) => candidate.id === id);
    if (!run?.worktreePath || run.worktreeReclaimedAt || !eligible(run) || claimedForResume(id)) continue;
    // Another pass (guard, sweep, archive, CLI) is already reclaiming this tree.
    if (reclaimsInFlight.has(id)) continue;
    let settle!: () => void;
    reclaimsInFlight.set(id, new Promise<void>((resolve) => { settle = resolve; }));
    try {
      // Retention keeps the branch, which restores only committed work (#2215); the verdict also
      // keeps a tree in its grace period, in use, or holding stashes, user files or commits off its branch.
      // Finished tasks only: a `review` diff nobody has seen yet is never discarded.
      const discard = discards && FINISHED.has(run.status);
      if (!discard && opts.hasUnpreservedWork && await opts.hasUnpreservedWork(run.worktreePath)) continue;
      const parent = run.dispatch?.parentRunId ? runs.find((r) => r.id === run.dispatch!.parentRunId) : undefined;
      const verdict = await verdictOf(run.worktreePath, {
        repoRoot,
        branch: run.branch ?? branchFor(id),
        branchKept: true, // `remove` keeps the branch, so commits on it survive the directory
        into: [parent?.branch, run.baseBranch ?? 'HEAD'],
        remotes: true,
        discardLocalChanges: discard,
        lastActivityMs: Date.parse(activity(run)),
        graceMs,
        ...(opts.nowMs ? { nowMs: opts.nowMs() } : {}),
        ...(opts.holders ? { holders: opts.holders } : {}),
      });
      // The verdict takes several git calls: a caller gone meanwhile neither removes nor records.
      if (opts.aborted?.()) break;
      if (!verdict.remove) { flagKept(store, run, verdict); continue; }
      const branch = run.branch ?? branchFor(id);
      const gated = opts.lifecycle ? await opts.lifecycle.requiresGate(id) : false;
      if (opts.aborted?.()) break;
      if (gated) {
        await opts.lifecycle!.reclaim(id); // the coordinator removes it and records the operation
        continue;
      }
      await remove(repoRoot, run.worktreePath);
      if (existsSync(run.worktreePath)) continue; // reclaim failed; retry next pass
      store.updateRun(id, { worktreeReclaimedAt: now(), ...(run.worktreeKeptReason ? { worktreeKeptReason: undefined } : {}) });
      store.appendEvent?.(id, { type: 'note', message: `worktree removed to free disk — branch ${branch} keeps its commits; Continue recreates the tree from it${discard ? '; uncommitted, untracked and ignored files were discarded (project setting)' : ''}` });
      reclaimed.push(id);
    } catch {
      // best-effort: never let retention crash a terminal transition or startup.
    } finally {
      reclaimsInFlight.delete(id);
      settle();
    }
  }
  return reclaimed;
}

/** An ended task whose tree stays because of the user's work says so once (flag + note). */
function flagKept(store: RetentionStore, run: RunRecord, verdict: WorktreeRemovalVerdict): void {
  if (!FINISHED.has(run.status)) return;
  const content = verdict.reasons.filter((r) => CONTENT_KEEP_REASONS.has(r));
  if (content.length === 0) return; // grace or in use: timing, not the user's work
  const reason: WorktreeKeptReason = content.every((r) => r === 'unpushed') ? 'unpushed' : 'uncommitted';
  if (run.worktreeKeptReason === reason) return;
  store.updateRun(run.id, { worktreeKeptReason: reason });
  appendKeptNote(store, run, `${KEPT_NOTE[reason]} (${describeKeep(verdict)})`);
}

/** The kept note is cezar's, not the task's activity: it must not restart the removal grace clock. */
function appendKeptNote(store: RetentionStore, run: RunRecord, message: string): void {
  const before = store.eventsMtimeMs?.(run.id) ?? Date.parse(lastActivityAt(run));
  store.appendEvent?.(run.id, { type: 'note', message });
  if (Number.isFinite(before)) store.setEventsMtimeMs?.(run.id, before);
}

async function sweepPrHeadRefs(repoRoot: string, store: RetentionStore): Promise<void> {
  // A reclaimed pull-request head run no longer needs its `refs/cezar/pr/<n>` (spec
  // 2026-10-06-agentic-e2e-checks Phase 3). Swept here because this runs at startup (after the
  // orphan prune) and after every terminal transition — the paths a worktree disappears by.
  // Unconditional (one `for-each-ref`): a ref whose every run was deleted is found here too.
  const needed = new Set<number>();
  for (const run of store.listRuns()) {
    if (run.prHead && run.worktreePath && !run.worktreeReclaimedAt && existsSync(run.worktreePath)) {
      needed.add(run.prHead.number);
    }
  }
  await prunePrHeadRefs(repoRoot, needed).catch(() => undefined);
}

/** Whether a run's PR review export may go now: idle, not pinned, not about to resume, not live. */
function prCheckoutReclaimable(run: RunRecord, isLive: (runId: string) => boolean): boolean {
  return PR_EXPORT_IDLE_STATUSES.has(run.status) && !run.pinned && !run.autoResumeAt && !run.monitoringWakeAt
    && !isLive(run.id) && !claimedForResume(run.id);
}

const RECLAIMED_TREE_PREFIX = '.tree-reclaimed-';

/**
 * Remove a run's exported PR `tree/` and say so in its `pr-N.json` (`checkedOut: false`), so a
 * Continue reads no path to a deleted tree. Its diff stays; a re-run exports the tree again.
 * Never throws; true when a tree was removed.
 */
export async function freePrCheckoutTree(store: RetentionStore, runId: string, now = () => new Date().toISOString()): Promise<boolean> {
  if (!store.prCheckoutDir) return false;
  const dir = store.prCheckoutDir(runId);
  const tree = join(dir, 'tree');
  // A leftover of a removal the process did not live to finish.
  const aside = (name: string) => name.startsWith(RECLAIMED_TREE_PREFIX);
  try {
    if (!existsSync(tree)) {
      const leftovers = existsSync(dir) ? readdirSync(dir).filter(aside) : [];
      await Promise.all(leftovers.map((name) => rm(join(dir, name), { recursive: true, force: true }).catch(() => undefined)));
      return false;
    }
    // A full repository copy: renamed aside at once (the run reads no tree from here on), then
    // deleted off the event loop.
    const parked = join(dir, `${RECLAIMED_TREE_PREFIX}${process.pid}-${Date.now()}`);
    renameSync(tree, parked);
    const reclaimedAt = now();
    for (const name of readdirSync(dir)) {
      if (!/^pr-\d+\.json$/.test(name)) continue;
      // The agents' copy and the user's copy in the artifacts (what Assets shows) say the same.
      for (const path of [join(dir, name), ...(store.artifactsDir ? [join(store.artifactsDir(runId), name)] : [])]) {
        try {
          const meta = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
          delete meta.tree;
          // Read-only on disk (`pr-checkout.ts`): replaced, never written over. `wx` creates it
          // afresh, so whatever appeared at the path in between is refused, never followed.
          rmSync(path, { force: true });
          writeFileSync(path, `${JSON.stringify({ ...meta, checkedOut: false, treeReclaimedAt: reclaimedAt }, null, 2)}\n`, { mode: 0o444, flag: 'wx' });
        } catch {
          // Missing or unreadable: left as it was. A create that fails after the delete leaves no
          // file, which is still no claim of a checkout.
        }
      }
    }
    await rm(parked, { recursive: true, force: true }).catch(() => undefined); // the next pass retries a leftover
    return true;
  } catch {
    return false; // retried on the next pass
  }
}

/**
 * A PR review's exported tree (`github.pr-checkout`, a full copy of the repository) on the idle
 * worktree schedule: removed once its run has been idle `days` (0 = off). In-place runs too, which
 * have no worktree. Never throws; returns the run ids whose tree was removed.
 */
export async function reclaimIdlePrCheckouts(
  store: RetentionStore,
  days: number,
  opts: { isLive: (runId: string) => boolean; activity?: (run: RunRecord) => string; nowMs?: () => number },
): Promise<string[]> {
  if (!store.prCheckoutDir || !Number.isFinite(days) || days <= 0) return [];
  const cutoff = (opts.nowMs ?? Date.now)() - days * 86_400_000;
  const activity = opts.activity ?? ((run: RunRecord) => lastActivityAt(run));
  const eligible = (run: RunRecord) => prCheckoutReclaimable(run, opts.isLive) && Date.parse(activity(run)) < cutoff;
  return freeEach(store, store.listRuns().filter(eligible).map((run) => run.id), eligible);
}

/**
 * One run at a time: each removal is a whole repository copy. `ids` come pre-filtered from one
 * snapshot; each is re-checked right before its free, since a Continue may claim a run (or it may
 * go live) while an earlier one is deleted.
 */
async function freeEach(store: RetentionStore, ids: readonly string[], eligible: (run: RunRecord) => boolean): Promise<string[]> {
  const freed: string[] = [];
  for (const id of ids) {
    const run = store.getRun ? store.getRun(id) : store.listRuns().find((r) => r.id === id);
    if (run && eligible(run) && await freePrCheckoutTree(store, id)) freed.push(id);
  }
  return freed;
}

/** Archive and a manual reclaim free these runs' PR exports whatever their age. Never throws. */
export async function freePrCheckoutsOf(store: RetentionStore, ids: readonly string[], isLive: (runId: string) => boolean): Promise<string[]> {
  if (!store.prCheckoutDir || ids.length === 0) return [];
  const wanted = new Set(ids);
  const eligible = (run: RunRecord) => prCheckoutReclaimable(run, isLive);
  return freeEach(store, store.listRuns().filter((run) => wanted.has(run.id) && eligible(run)).map((run) => run.id), eligible);
}

/** A store's last-activity function: record stamps plus the event-log mtime when it has one. */
export function storeActivity(store: RetentionStore): (run: RunRecord) => string {
  return (run) => lastActivityAt(run, store.eventsMtimeMs?.(run.id));
}

/** Why an ended task's tree stays on disk (spec 2026-11-19-worktree-disk-usage, landed reclaim). */
export type WorktreeKeptReason = 'uncommitted' | 'unpushed';

const KEPT_NOTE: Record<WorktreeKeptReason, string> = {
  uncommitted: 'worktree kept: it holds uncommitted work (changes, untracked or ignored user files, or a stash) — commit, push or discard it and it is removed automatically',
  unpushed: 'worktree kept: it has commits that are not pushed or merged — push or land them and it is removed automatically (count and age retention still remove it later, branch kept)',
};

/** What the landed pass found about one tree: `safe` = removing the directory loses nothing that
 *  is not already pushed or merged; otherwise the reason it stays. */
export interface WorktreeLanding { safe: boolean; reason?: WorktreeKeptReason }

const runGit = promisify(execFile);
async function gitOk(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  try {
    const { stdout } = await runGit('git', args, { cwd, timeout: 15_000, maxBuffer: 1 << 20 });
    return { ok: true, stdout: String(stdout) };
  } catch {
    return { ok: false, stdout: '' };
  }
}

async function resolveSha(cwd: string, ref: string): Promise<string | undefined> {
  if (!ref || ref.startsWith('-')) return undefined;
  const res = await gitOk(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return res.ok ? res.stdout.trim() || undefined : undefined;
}

/**
 * Is everything this tree holds already somewhere else? Its HEAD and its branch tip must each be
 * contained in one of `into` (the parent's branch, the base branch) or — when `remotes` — any
 * remote-tracking ref (pushed). Uncommitted content is never safe. Never throws: an unreadable
 * repository answers "unpushed", which keeps the tree.
 */
export async function worktreeLanding(
  repoRoot: string,
  run: RunRecord,
  into: readonly (string | undefined)[],
  opts: { remotes: boolean; hasUnpreservedWork?: (path: string) => Promise<boolean> },
): Promise<WorktreeLanding> {
  const path = run.worktreePath;
  if (!path) return { safe: false, reason: 'unpushed' };
  if (await (opts.hasUnpreservedWork ?? worktreeHasUnpreservedWork)(path)) return { safe: false, reason: 'uncommitted' };
  const tips = new Set<string>();
  for (const ref of ['HEAD', ...(run.branch ? [`refs/heads/${run.branch}`] : [])]) {
    const sha = await resolveSha(ref === 'HEAD' ? path : repoRoot, ref);
    if (sha) tips.add(sha);
  }
  if (tips.size === 0) return { safe: false, reason: 'unpushed' };
  const targets: string[] = [];
  for (const ref of into) {
    const sha = ref ? await resolveSha(repoRoot, ref) : undefined;
    if (sha) targets.push(sha);
  }
  for (const tip of tips) {
    let contained = false;
    for (const target of targets) {
      if ((await gitOk(repoRoot, ['merge-base', '--is-ancestor', tip, target])).ok) { contained = true; break; }
    }
    if (!contained && opts.remotes) {
      const res = await gitOk(repoRoot, ['for-each-ref', '--count=1', '--contains', tip, '--format=%(refname)', 'refs/remotes']);
      contained = res.ok && res.stdout.trim().length > 0;
    }
    if (!contained) return { safe: false, reason: 'unpushed' };
  }
  return { safe: true };
}

/** Settled runs the landed pass looks at: `review` too (decision: a review tree whose work has
 *  LANDED in its base or parent goes — the diff renders from the branch and a PR restores it), but
 *  only the ended statuses are reclaimed on "pushed" alone and only they are flagged when kept. */
function landedCandidate(run: RunRecord, isLive: (runId: string) => boolean): boolean {
  return (FINISHED.has(run.status) || run.status === 'review') && isIdleReclaimable(run) && !isLive(run.id);
}

/**
 * Reclaim a tree the moment it is no longer needed (brief item 1): a dispatched child whose work
 * landed in its parent's branch, and any ended (done/failed/cancelled) task whose work is pushed
 * or merged. An ended tree with uncommitted or unpushed work stays and is FLAGGED
 * (`worktreeKeptReason` plus one note). Branch kept, Continue restores it. Never throws.
 */
export async function reclaimLandedWorktrees(
  repoRoot: string,
  store: RetentionStore,
  opts: IdleReclaimOptions & { landing?: typeof worktreeLanding },
): Promise<string[]> {
  try {
    const runs = store.listRuns();
    // A flag outlives nothing it describes: cleared once the run is active again or has no tree.
    for (const run of runs) {
      if (run.worktreeKeptReason && (!FINISHED.has(run.status) || run.worktreeReclaimedAt || !run.worktreePath || !existsSync(run.worktreePath))) {
        store.updateRun(run.id, { worktreeKeptReason: undefined });
      }
    }
    const byId = new Map(runs.map((run) => [run.id, run]));
    const candidates = runs.filter((run) => landedCandidate(run, opts.isLive) && existsSync(run.worktreePath!));
    if (candidates.length === 0) return [];
    const inUse = await worktreesInUse(candidates, opts.holders);
    const landing = opts.landing ?? worktreeLanding;
    const ids: string[] = [];
    const discards = await worktreeDiscardsLocalChanges(repoRoot);
    for (const run of candidates) {
      if (opts.aborted?.()) return [];
      if (inUse.has(run.id)) continue;
      const parent = run.dispatch?.parentRunId ? byId.get(run.dispatch.parentRunId) : undefined;
      const ended = FINISHED.has(run.status);
      const into = ended ? [parent?.branch, run.baseBranch] : [parent?.branch ?? run.baseBranch];
      const verdict = await landing(repoRoot, run, into, {
        remotes: ended,
        // Dirty files do not keep an ended tree when the project discards them.
        hasUnpreservedWork: discards && ended ? async () => false : opts.hasUnpreservedWork,
      });
      if (opts.aborted?.()) return [];
      if (verdict.safe) { ids.push(run.id); continue; }
      if (!ended || !verdict.reason || run.worktreeKeptReason === verdict.reason) continue;
      store.updateRun(run.id, { worktreeKeptReason: verdict.reason });
      appendKeptNote(store, run, KEPT_NOTE[verdict.reason]);
    }
    if (ids.length === 0) return [];
    const reclaimed = await reclaimRunWorktrees(repoRoot, store, ids, (run) => landedCandidate(run, opts.isLive), opts);
    if (reclaimed.length > 0 && !opts.aborted?.()) await sweepPrHeadRefs(repoRoot, store);
    return reclaimed;
  } catch {
    return [];
  }
}

/**
 * The never-reclaim opt-out: `worktreeRetention: 0` ("unlimited") keeps every tree whole — no
 * landed, count, age, archive or disk-guard removal, no slimming, orphans only reported. Only an
 * explicit manual reclaim (`explicit`) and deleting the task still free a tree.
 */
async function worktreeAutoReclaimEnabled(repoRoot: string): Promise<boolean> {
  const keep = await resolveWorktreeRetention(repoRoot).catch(() => DEFAULT_WORKTREE_RETENTION);
  return Number.isFinite(keep) && keep > 0;
}

/** Under the opt-out a "kept" flag promises a removal that never comes: drop it. */
function clearKeptFlags(store: RetentionStore): void {
  for (const run of store.listRuns()) {
    if (run.worktreeKeptReason) store.updateRun(run.id, { worktreeKeptReason: undefined });
  }
}

/**
 * Every retention pass this repo is configured for — landed, count (#483), age, archived — through
 * the same resolvers Settings writes. Called at boot, after terminal transitions, hourly, and by
 * "Reclaim now". Never throws; returns every run id reclaimed.
 */
export async function enforceWorktreeRetention(
  repoRoot: string,
  store: RetentionStore,
  opts: ReclaimOptions & { isLive: (runId: string) => boolean },
): Promise<string[]> {
  const keep = await resolveWorktreeRetention(repoRoot).catch(() => DEFAULT_WORKTREE_RETENTION);
  // Landed/ended trees first: they go whatever the keep-count, so they never count toward it.
  let byLanding: string[] = [];
  if (keep > 0) byLanding = await reclaimLandedWorktrees(repoRoot, store, opts);
  else clearKeptFlags(store);
  if (opts.aborted?.()) return byLanding;
  const byCount = await reclaimWorktrees(repoRoot, store, keep, opts).catch(() => [] as string[]);
  if (opts.aborted?.()) return [...byLanding, ...byCount];
  const days = await resolveWorktreeIdleDays(repoRoot).catch(() => 0);
  const byAge = await reclaimIdleWorktrees(repoRoot, store, days, { activity: storeActivity(store), ...opts });
  if (opts.aborted?.()) return [...byLanding, ...byCount, ...byAge];
  await reclaimIdlePrCheckouts(store, days, { activity: storeActivity(store), isLive: opts.isLive });
  // An archived task's tree goes whatever its age (archive frees disk); this retries one that was
  // still in use when it was archived.
  // In-place archived runs have no worktree, but may have a PR export.
  await freePrCheckoutsOf(store, store.listRuns().filter((run) => run.archived).map((run) => run.id), opts.isLive);
  const archived = store.listRuns().filter((run) => run.archived && isIdleReclaimable(run) && !opts.isLive(run.id));
  const byArchive = await reclaimSelectedWorktrees(repoRoot, store, archived.map((run) => run.id), opts);
  return [...byLanding, ...byCount, ...byAge, ...byArchive];
}

/** What a manual reclaim (`POST /worktrees/reclaim`, `cez worktrees reclaim`) asks for. */
export interface ManualReclaimRequest {
  olderThanDays?: number;
  allInactive?: boolean;
  runIds?: readonly string[];
}

/**
 * The runs a manual reclaim targets, oldest activity first — or `null` for an empty request, which
 * means "the configured retention". Only idle-reclaimable, non-live runs qualify: an explicit
 * `runIds` entry that is active is left out (the caller reports it). Pure.
 */
export function selectManualReclaim(
  runs: readonly RunRecord[],
  request: ManualReclaimRequest,
  isLive: (runId: string) => boolean,
  activity: (run: RunRecord) => string = (run) => lastActivityAt(run),
  now = Date.now(),
): string[] | null {
  const eligible = runs.filter((run) => isIdleReclaimable(run) && !isLive(run.id));
  if (request.runIds) {
    const wanted = new Set(request.runIds);
    return eligible.filter((run) => wanted.has(run.id)).map((run) => run.id);
  }
  if (request.allInactive) return selectIdleWorktrees(eligible, Number.MIN_VALUE, Number.POSITIVE_INFINITY, activity);
  if (request.olderThanDays !== undefined) {
    // 0 days = everything idle at all; selectIdleWorktrees treats <= 0 as "off", so go via allInactive.
    if (request.olderThanDays <= 0) return selectIdleWorktrees(eligible, Number.MIN_VALUE, Number.POSITIVE_INFINITY, activity);
    return selectIdleWorktrees(eligible, request.olderThanDays, now, activity);
  }
  return null;
}

/**
 * The dry run of "Reclaim now" (`enforceWorktreeRetention` with `graceMs: 0`): the same passes in
 * the same order — landed, count, age, archived — each previewed through the removal verdict, so
 * it lists the ids the real pass would return. A removal a lifecycle hook gates is left out, as the
 * real pass leaves it out of its result; the coordinator only queues it and stamps the run later,
 * so that tree still counts toward `keep` in the count pass. Writes nothing (no kept flags or notes).
 */
export async function previewConfiguredReclaim(
  repoRoot: string,
  store: RetentionStore,
  isLive: (runId: string) => boolean,
  opts: Pick<ReclaimOptions, 'holders' | 'verdict' | 'nowMs' | 'lifecycle'> & { landing?: typeof worktreeLanding } = {},
): Promise<string[]> {
  const keep = await resolveWorktreeRetention(repoRoot).catch(() => DEFAULT_WORKTREE_RETENTION);
  if (!Number.isFinite(keep) || keep <= 0) return []; // never-reclaim: the real pass removes nothing
  const gone = new Set<string>();
  const take = async (ids: readonly string[]) => {
    const left = ids.filter((id) => !gone.has(id));
    const removable = await previewRemovable(repoRoot, store, left, { ...opts, graceMs: 0 });
    for (const id of await withoutGated(removable, opts.lifecycle)) gone.add(id);
  };
  const runs = store.listRuns();
  const byId = new Map(runs.map((run) => [run.id, run]));
  // Landed: pushed or merged work (as `reclaimLandedWorktrees`, minus its kept flags).
  const landing = opts.landing ?? worktreeLanding;
  const landed: string[] = [];
  const discards = await worktreeDiscardsLocalChanges(repoRoot);
  for (const run of runs.filter((r) => landedCandidate(r, isLive) && existsSync(r.worktreePath!))) {
    const parent = run.dispatch?.parentRunId ? byId.get(run.dispatch.parentRunId) : undefined;
    const ended = FINISHED.has(run.status);
    const into = ended ? [parent?.branch, run.baseBranch] : [parent?.branch ?? run.baseBranch];
    // The same discard override as the real landed pass, or the dry run understates it.
    const verdict = await landing(repoRoot, run, into, {
      remotes: ended,
      ...(discards && ended ? { hasUnpreservedWork: async () => false } : {}),
    }).catch(() => ({ safe: false }));
    if (verdict.safe) landed.push(run.id);
  }
  await take(landed);
  // Count: a tree the landed pass removed (not merely handed to a hook) no longer counts toward `keep`.
  const afterLanded = runs.filter((run) => !gone.has(run.id));
  const over = afterLanded.filter(isReclaimable).length > keep;
  const inUse = over ? await worktreesInUse(afterLanded.filter(isReclaimable), opts.holders) : new Map<string, string>();
  await take(selectReclaimableWorktrees(afterLanded, keep, new Set(inUse.keys())));
  const days = await resolveWorktreeIdleDays(repoRoot).catch(() => 0);
  const idle = runs.filter((run) => !gone.has(run.id) && isIdleReclaimable(run) && !isLive(run.id));
  await take(selectIdleWorktrees(idle, days, (opts.nowMs ?? Date.now)(), storeActivity(store)));
  await take(runs.filter((run) => run.archived && isIdleReclaimable(run) && !isLive(run.id)).map((run) => run.id));
  return [...gone];
}

/** The real pass hands a gated removal to the lifecycle coordinator and does not report it. */
async function withoutGated(ids: readonly string[], lifecycle: ReclaimOptions['lifecycle']): Promise<string[]> {
  if (!lifecycle) return [...ids];
  const out: string[] = [];
  for (const id of ids) if (!await lifecycle.requiresGate(id).catch(() => true)) out.push(id);
  return out;
}

/**
 * The dry run of a reclaim: of `candidates`, the ids the real pass would return now — the same
 * removal verdict (grace unless `explicit`, in use, user work, unpushed commits), never-reclaim,
 * resume claims, reclaims in flight and lifecycle gates.
 */
export async function previewReclaim(
  repoRoot: string,
  store: RetentionStore,
  candidates: readonly string[],
  opts: Pick<ReclaimOptions, 'explicit' | 'holders' | 'verdict' | 'graceMs' | 'nowMs' | 'lifecycle'> = {},
): Promise<string[]> {
  return withoutGated(await previewRemovable(repoRoot, store, candidates, opts), opts.lifecycle);
}

/** Of `candidates`, the trees `reclaimRunWorktrees` would remove (or hand to a lifecycle hook). */
async function previewRemovable(
  repoRoot: string,
  store: RetentionStore,
  candidates: readonly string[],
  opts: Pick<ReclaimOptions, 'explicit' | 'holders' | 'verdict' | 'graceMs' | 'nowMs'>,
): Promise<string[]> {
  if (candidates.length === 0) return [];
  if (!opts.explicit && !await worktreeAutoReclaimEnabled(repoRoot)) return [];
  const graceMs = opts.explicit ? 0
    : opts.graceMs ?? await resolveWorktreeRemoveGraceMs().catch(() => DEFAULT_WORKTREE_REMOVE_GRACE_HOURS * 3_600_000);
  const activity = storeActivity(store);
  const discards = await worktreeDiscardsLocalChanges(repoRoot);
  const runs = store.listRuns();
  const out: string[] = [];
  for (const id of candidates) {
    const run = runs.find((r) => r.id === id);
    // As `reclaimRunWorktrees`: a tree a resume claimed or another pass is removing is skipped.
    if (!run?.worktreePath || run.worktreeReclaimedAt || claimedForResume(id) || reclaimsInFlight.has(id)) continue;
    const parent = run.dispatch?.parentRunId ? runs.find((r) => r.id === run.dispatch!.parentRunId) : undefined;
    const verdict = await (opts.verdict ?? worktreeRemovalVerdict)(run.worktreePath, {
      repoRoot,
      branch: run.branch ?? branchFor(id),
      branchKept: true,
      into: [parent?.branch, run.baseBranch ?? 'HEAD'],
      remotes: true, // the verdict's default too; spelled out as the real pass does
      discardLocalChanges: discards && FINISHED.has(run.status),
      lastActivityMs: Date.parse(activity(run)),
      graceMs,
      ...(opts.nowMs ? { nowMs: opts.nowMs() } : {}),
      ...(opts.holders ? { holders: opts.holders } : {}),
    }).catch(() => null);
    if (verdict?.remove) out.push(id);
  }
  return out;
}

/** Inputs of the periodic backlog sweep. */
export interface BacklogSweepOptions extends ReclaimOptions {
  isLive: (runId: string) => boolean;
  /** Spotlight markers are macOS-only; injectable for tests. */
  platform?: NodeJS.Platform;
  /** May a slimmed tree lose `node_modules` too (`worktree-slim.ts`)? Default: the process hook. */
  canRecloneNodeModules?: CanRecloneNodeModules;
  /** Slimmer — injectable for tests. */
  slim?: (worktreePath: string, opts: { canRecloneNodeModules?: CanRecloneNodeModules }) => Promise<string[]>;
  /** An orphan younger than this stays (default 1 h): another process's run may own it (`cezar run`). */
  orphanMinAgeMs?: number;
  /** A settled tree is slimmed once idle this long (default 15 min): a review just reached may be previewed. */
  slimIdleMs?: number;
  nowMs?: () => number;
  log?: (line: string) => void;
}

export interface BacklogSweepResult {
  /** True when another pass on this repo was still running, so this one did nothing. */
  skipped: boolean;
  orphans: string[];
  keptOrphans: { runId: string; reason: OrphanKeptReason }[];
  reclaimed: string[];
  /** Worktree directories that got their Spotlight marker in this pass. */
  marked: string[];
  slimmed: { runId: string; removed: string[] }[];
}

const SLIM_IDLE_MS = 15 * 60_000;
const ORPHAN_MIN_AGE_MS = 60 * 60_000;

/** An orphan directory untouched for `minAgeMs`. Unreadable = not settled (kept). */
function orphanSettled(repoRoot: string, runId: string, now: number, minAgeMs: number): boolean {
  try {
    return now - statSync(join(repoRoot, WORKTREES_DIR, runId)).mtimeMs >= minAgeMs;
  } catch {
    return false;
  }
}
const ORPHAN_KEPT_LOG: Record<OrphanKeptReason, string> = {
  'never-reclaim': 'automatic removal is off (keep finished worktrees: unlimited)',
  grace: 'touched within the grace period',
  'in-use': 'a process runs from it',
  unreadable: 'git could not read its state',
  uncommitted: 'it has uncommitted changes',
  untracked: 'it has untracked files',
  'ignored-user-files': 'it has ignored files that are not build output (.env, notes)',
  stash: 'a stash was made on its branch',
  unpushed: 'it has commits not pushed or merged',
};
const sweepsInFlight = new Set<string>();
/** Last activity stamp each run was slimmed at — an unchanged tree is not walked again. */
const slimmedAt = new Map<string, string>();
/** Orphans already logged as kept, so a quarter-hourly pass does not repeat itself. */
const keptLogged = new Set<string>();

/**
 * Sweep EVERY worktree of this repo (resource-caution goal): remove orphans with nothing to lose,
 * run the configured retention (landed, count, age, archived), mark every existing tree and the
 * worktrees folder never-index, and slim settled trees that must stay. Cheap — no `du`, no
 * network — so it runs at boot and every quarter hour; a pass still running skips the next.
 * Never throws.
 */
export async function sweepWorktreeBacklog(
  repoRoot: string,
  store: RetentionStore,
  opts: BacklogSweepOptions,
): Promise<BacklogSweepResult> {
  const result: BacklogSweepResult = { skipped: false, orphans: [], keptOrphans: [], reclaimed: [], marked: [], slimmed: [] };
  if (sweepsInFlight.has(repoRoot)) return { ...result, skipped: true };
  sweepsInFlight.add(repoRoot);
  const log = opts.log ?? ((line: string) => console.log(line));
  const now = (opts.nowMs ?? Date.now)();
  try {
    await sweepStaleDepsStaging({ worktreesParent: join(repoRoot, WORKTREES_DIR) });
    const known = () => new Set(store.listRuns().map((run) => run.id));
    result.orphans = await pruneOrphans(
      repoRoot,
      known(),
      async (id) => !known().has(id) && orphanSettled(repoRoot, id, now, opts.orphanMinAgeMs ?? ORPHAN_MIN_AGE_MS)
        && (await opts.lifecycle?.allowOrphanPrune?.(id) ?? true),
      { onKept: (runId, reason) => result.keptOrphans.push({ runId, reason }), ...(opts.graceMs !== undefined ? { graceMs: opts.graceMs } : {}), nowMs: now },
    ).catch(() => [] as string[]);
    if (result.orphans.length > 0) log(`  cleaned ${result.orphans.length} orphaned worktree(s): ${result.orphans.map((id) => id.slice(0, 8)).join(', ')}`);
    for (const { runId, reason } of result.keptOrphans) {
      if (keptLogged.has(`${runId}:${reason}`)) continue;
      keptLogged.add(`${runId}:${reason}`);
      log(`  kept orphaned worktree ${runId.slice(0, 8)}: ${ORPHAN_KEPT_LOG[reason]}`);
    }
    result.reclaimed = await enforceWorktreeRetention(repoRoot, store, opts).catch(() => [] as string[]);
    result.marked = await markWorktreesNeverIndex(repoRoot, opts.platform);
    // Under never-reclaim orphans are only reported (pruneOrphans) and nothing is slimmed.
    if (await worktreeAutoReclaimEnabled(repoRoot)) result.slimmed = await slimSettledWorktrees(store, opts);
  } catch {
    // best effort: the next pass retries
  } finally {
    sweepsInFlight.delete(repoRoot);
  }
  return result;
}

/** Retroactive Spotlight exclusion: every directory under the worktrees folder, and the folder. */
export async function markWorktreesNeverIndex(repoRoot: string, platform: NodeJS.Platform = process.platform): Promise<string[]> {
  if (platform !== 'darwin') return [];
  const parent = join(repoRoot, WORKTREES_DIR);
  let names: string[];
  try {
    names = readdirSync(parent, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
  const marked: string[] = [];
  for (const name of names) {
    const dir = join(parent, name);
    if (existsSync(join(dir, SPOTLIGHT_MARKER)) && existsSync(join(parent, SPOTLIGHT_MARKER))) continue;
    await excludeWorktreeFromSpotlight(dir, parent, platform);
    if (existsSync(join(dir, SPOTLIGHT_MARKER))) marked.push(dir);
  }
  return marked;
}

/** A settled run whose tree stays may be slimmed: not live, not pinned, nothing about to wake it. */
function slimmable(run: RunRecord, isLive: (runId: string) => boolean): boolean {
  return isIdleReclaimable(run) && !isLive(run.id) && !claimedForResume(run.id) && !reclaimsInFlight.has(run.id);
}

/** Count and distinct names only: a monorepo has hundreds of these paths, and this is a thread line. */
function slimNote(removed: string[]): string {
  const names = [...new Set(removed.map((path) => path.slice(path.lastIndexOf('/') + 1)))].sort();
  const [noun, them] = removed.length === 1 ? ['directory', 'it'] : ['directories', 'them'];
  return `worktree slimmed: removed ${removed.length} regenerable ${noun} (${names.join(', ')}) — a rebuild restores ${them}`;
}

async function slimSettledWorktrees(store: RetentionStore, opts: BacklogSweepOptions): Promise<{ runId: string; removed: string[] }[]> {
  const now = (opts.nowMs ?? Date.now)();
  const idleMs = opts.slimIdleMs ?? SLIM_IDLE_MS;
  const activity = storeActivity(store);
  const candidates = store.listRuns().filter((run) => slimmable(run, opts.isLive) && existsSync(run.worktreePath!)
    && now - Date.parse(activity(run)) >= idleMs && slimmedAt.get(run.id) !== activity(run));
  if (candidates.length === 0) return [];
  const inUse = await worktreesInUse(candidates, opts.holders);
  const slim = opts.slim ?? slimWorktree;
  const out: { runId: string; removed: string[] }[] = [];
  for (const candidate of candidates) {
    if (inUse.has(candidate.id)) continue;
    // Re-read: a Continue since the snapshot owns the tree again.
    const run = store.listRuns().find((r) => r.id === candidate.id);
    if (!run || !slimmable(run, opts.isLive) || !run.worktreePath) continue;
    // Claimed like a reclaim: a Continue meanwhile waits instead of starting in a half-slimmed tree.
    let settle!: () => void;
    reclaimsInFlight.set(run.id, new Promise<void>((resolve) => { settle = resolve; }));
    try {
      const removed = await slim(run.worktreePath, { canRecloneNodeModules: opts.canRecloneNodeModules }).catch(() => [] as string[]);
      if (removed.length > 0) {
        out.push({ runId: run.id, removed });
        store.appendEvent?.(run.id, { type: 'note', message: slimNote(removed) });
      }
      slimmedAt.set(run.id, activity(run));
    } finally {
      reclaimsInFlight.delete(run.id);
      settle();
    }
  }
  return out;
}
