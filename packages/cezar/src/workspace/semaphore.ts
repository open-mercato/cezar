import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { RunRecord } from '../runs/store.ts';
import { setConfiguredRunRetention } from '../runs/history-pools.ts';
import { readRunIndexFromDisk } from '../runs/run-index.ts';
import { deriveAccountHolds } from '../workflows/account-holds.ts';
import { defaultAgentAccountStore, loadAgentAccounts, type AgentAccountStore } from './agent-accounts.ts';
import { DEFAULT_IDLE_TIMEOUT_MINUTES, DEFAULT_MAX_ACTIVE_WORKTREES, DEFAULT_MAX_HEAVY_RUNS, DEFAULT_MONITORING_WAKE_MINUTES, DEFAULT_STALL_TIMEOUT_MINUTES, loadWorkspaceConfig } from './config.ts';
import { RestartGate } from './restart-gate.ts';
import { usageLimitLift } from './usage-limit-logins.ts';

/**
 * Workspace-wide resource governance (spec 2026-07-20-multi-project-workspace,
 * "Resource governance", step 2.5): `maxParallel` and `memoryLimitMb` protect
 * the *host*, not a repo, so they live in `~/.cezar/config.json` `resources`
 * and are enforced by ONE shared object across every `RunManager` — the boot
 * path constructs a single `WorkspaceSemaphore` and threads it through
 * `ProjectContexts` and the boot manager.
 *
 * Two jobs, deliberately fused because they cache the same file:
 *
 * 1. **Parallel cap** — `busy()` sums every registered manager's held slots;
 *    a manager's `pump()` starts queued runs only while `busy() <
 *    maxParallel()`. Slot accounting stays inside each manager (its
 *    `active + starting − waiting` count), which is what carries the #347
 *    exemption verbatim: a `waiting` run holds no slot, and a message into a
 *    waiting run resumes it immediately even when that momentarily exceeds
 *    the cap — a resume must never wait on other projects' runs.
 * 2. **Cached resource config** — `maxParallel()`/`memoryLimitMb()` answer
 *    from an in-memory snapshot, NOT the file: the memory guard ticks ~every
 *    2 s per manager, and N projects re-reading `~/.cezar/config.json` every
 *    tick is exactly what the spec forbids. `refresh()` is the single cache
 *    hook: boot calls it once, and `PUT /api/workspace/config` (step 2.7)
 *    calls it after a write — it re-reads the file and pumps every manager so
 *    a raised cap starts queued runs without a restart.
 *
 * Per-repo legacy `maxParallel`/`memoryLimitMb` keys are ignored by
 * enforcement post-migration (`loadConfig` still parses them for old files;
 * nothing consults them here).
 */

/** The cached `resources` slice run enforcement consults. */
export interface WorkspaceResourceLimits {
  /** Workspace-wide cap on concurrently *running* agent runs. */
  maxParallel: number;
  /** Durable monitoring sessions that do not consume active-task capacity. */
  maxMonitoringSessions?: number;
  /** Machine-wide cap on task worktrees with a live session (spec 2026-12-04-machine-resource-caps).
   *  Optional so older `load` stubs keep working; absent reads as the shipped default. */
  maxActiveWorktrees?: number;
  /** Machine-wide cap on concurrent check steps (`heavy-slots.ts`). Absent reads as the default. */
  maxHeavyRuns?: number;
  /** Plain waiting/ASK session idle timeout in minutes; null/0 disables it. */
  idleTimeoutMinutes?: number | null;
  /** Stall watchdog window in minutes; null/0 disables it. Absent reads as the default. */
  stallTimeoutMinutes?: number | null;
  /** Automatic monitoring re-check cadence in minutes. Default ON at
   *  `DEFAULT_MONITORING_WAKE_MINUTES`; explicit `null` means stay parked; absent means
   *  "this loader predates the key" and reads as the default. */
  monitoringWakeIntervalMinutes?: number | null;
  /** Resume a run stopped by a provider usage limit when that limit resets. Default ON. */
  autoResumeOnUsageLimit?: boolean;
  /** Per-task process-tree memory ceiling in MiB; null = no limit. */
  memoryLimitMb: number | null;
  /**
   * Per-project concurrency ceilings, keyed by realpath-normalized project
   * root (the registry stores normalized `root`). A root absent from the map
   * inherits the workspace `maxParallel`. Optional so older `load` stubs that
   * only return the resource slice keep working — an absent map means "no
   * project has an override", i.e. every project inherits.
   */
  projectLimits?: ReadonlyMap<string, number>;
  /** Every registered project root. One not loaded yet still holds its accounts (2026-11-23 addendum). */
  projectRoots?: readonly string[];
}

/** Realpath-normalize a root the same way the registry does
 *  (`workspace/projects.ts` `normalizeRoot`), but synchronously — this answers
 *  a manager's hot-path lookup and must not `await`. A path that cannot be
 *  realpath'd degrades to `resolve()`, matching the registry's own fallback. */
function normalizeRootSync(root: string): string {
  try {
    return realpathSync(root);
  } catch {
    return resolve(root);
  }
}

/**
 * The two kinds of usage-limit hold an account can be under, kept apart because they bind
 * different work (spec 2026-08-03-auto-resume-after-usage-limit):
 *
 *  - `deadline` — a run is parked on a reset instant that has not arrived. The window is known to
 *    be shut, so this blocks EVERYTHING on that account, resumes included.
 *  - `inFlight` — a resume is running right now, re-testing the window. Nothing is proven yet, so
 *    this blocks fresh work but NOT other resumes: a resume blocked by a resume is the deadlock
 *    that stopped a live workspace dead.
 */
export interface AccountHolds {
  deadlines?: ReadonlyMap<string, number>;
  deadline: ReadonlySet<string>;
  inFlight: ReadonlySet<string>;
}

/** One manager's seam into the shared counter. */
export interface SemaphoreParticipant {
  /** The project this participant runs. A registered root with no participant is a project nobody
   *  has loaded, whose persisted holds the semaphore reports itself. Optional for stubs. */
  repoRoot?: string;
  refreshQueueReasons?(): void;
  /** Slots this manager currently holds. The #347 exemption lives in the
   *  participant's own accounting: `waiting` runs are already subtracted. */
  busySlots(): number;
  /** Task worktrees this manager holds open with a live session — the second gate
   *  (spec 2026-12-04-machine-resource-caps). Optional for stubs; absent holds none. */
  activeWorktrees?(): number;
  /** Kick the manager's queue — capacity may have appeared. Awaited by
   *  `release()` so the manager taking a freed slot has registered it before
   *  the next participant evaluates capacity. */
  pump(): void | Promise<void>;
  /** Epoch ms of this manager's oldest queued run, or null when its queue is
   *  empty — `release()`'s ordering key, so a freed slot goes to the
   *  workspace's longest-waiting run instead of whichever manager happens to
   *  have registered first. */
  oldestQueuedAt(): number | null;
  /**
   * Epoch ms of this manager's newest "Run First" promotion still waiting in its queue, or null
   * when none is (brief 2026-09-23-queued-task-run-next). `release()` hands a freed slot to a
   * promoted queue before any FIFO one, so a promoted task in project B is preferred over an
   * older unpromoted task in project A. Optional so a stub participant — and any caller that
   * predates promotion — keeps the plain longest-waiting order.
   */
  newestPromotionAt?(): number | null;
  /**
   * Agent accounts this participant is holding, by KIND (spec
   * 2026-08-03-auto-resume-after-usage-limit, `RunManager.accountHolds`).
   *
   * Workspace-scoped for the same reason the parallel cap is: a limit closes an ACCOUNT, and one
   * account can be driving tasks in several projects at once. Optional so a stub participant —
   * and any caller that predates the hold — keeps working; absent simply holds nothing.
   */
  accountHolds?(): AccountHolds;
  /** Running tasks per agent account (`runAccountKey`), for a manager's busy rule (spec
   *  2026-11-25-manager-task-routing). Optional: absent counts none. */
  accountLoad?(): ReadonlyMap<string, number>;
  /** Runs a restart would interrupt (queued, waiting or running) — the self-update dialog's
   *  warning. Optional for stubs; absent counts none. */
  activeRuns?(): number;
  /** Titles of the runs a restart would cut off mid-work — running, monitoring, starting, or
   *  queued and not held by a pending restart. Waiting-on-the-user runs are not among them.
   *  Optional for stubs; absent blocks nothing. */
  restartBlockers?(): string[];
}

const DEFAULT_LIMITS: WorkspaceResourceLimits = {
  maxParallel: 2,
  maxMonitoringSessions: 2,
  maxActiveWorktrees: DEFAULT_MAX_ACTIVE_WORKTREES,
  maxHeavyRuns: DEFAULT_MAX_HEAVY_RUNS,
  idleTimeoutMinutes: DEFAULT_IDLE_TIMEOUT_MINUTES,
  stallTimeoutMinutes: DEFAULT_STALL_TIMEOUT_MINUTES,
  monitoringWakeIntervalMinutes: DEFAULT_MONITORING_WAKE_MINUTES,
  autoResumeOnUsageLimit: true,
  memoryLimitMb: null,
};

/** Production loader: the `resources` slice of `~/.cezar/config.json`
 *  (schema-defaulted, so a missing/corrupt file yields the zero-config
 *  2 parallel / 2 monitoring / 5-minute wake / no memory cap),
 *  plus the per-project `maxParallel` overrides built into a root→limit map.
 *  The registry `root` is already realpath-normalized (`registerProject`), so
 *  the keys match `normalizeRootSync`'s output at lookup time. */
async function loadResourceLimits(): Promise<WorkspaceResourceLimits> {
  const { resources, projects } = await loadWorkspaceConfig();
  // The one workspace-resources cache refresh: boot and every Settings write land here.
  setConfiguredRunRetention({ regular: resources.runsKept, automation: resources.automationRunsKept });
  const projectLimits = new Map<string, number>();
  for (const project of projects) {
    if (typeof project.maxParallel === 'number') projectLimits.set(project.root, project.maxParallel);
  }
  return {
    maxParallel: resources.maxParallel,
    maxMonitoringSessions: resources.maxMonitoringSessions,
    maxActiveWorktrees: resources.maxActiveWorktrees,
    maxHeavyRuns: resources.maxHeavyRuns,
    idleTimeoutMinutes: resources.idleTimeoutMinutes,
    stallTimeoutMinutes: resources.stallTimeoutMinutes,
    monitoringWakeIntervalMinutes: resources.monitoringWakeIntervalMinutes,
    autoResumeOnUsageLimit: resources.autoResumeOnUsageLimit,
    memoryLimitMb: resources.memoryLimitMb,
    projectLimits,
    projectRoots: projects.map((project) => project.root),
  };
}

export interface WorkspaceSemaphoreOptions {
  /** Snapshot source for `refresh()` — tests inject a stub; production keeps
   *  the `~/.cezar/config.json` reader. */
  load?: () => Promise<WorkspaceResourceLimits>;
  /** Starting cache, before any `refresh()` — defaults to the workspace
   *  schema's own defaults (`maxParallel: 2`, no memory limit), so a manager
   *  constructed without boot wiring behaves like a fresh workspace. */
  initial?: Partial<WorkspaceResourceLimits>;
}

export class WorkspaceSemaphore {
  private readonly participants = new Set<SemaphoreParticipant>();
  /** Normalized root of every participant that named one — the projects that report for themselves. */
  private readonly liveRoots = new Map<SemaphoreParticipant, string>();
  /** Runs that can hold, per registered root, read at `refresh()` (2026-11-23 addendum). */
  private dormant = new Map<string, RunRecord[]>();
  private dormantExpiry: ReturnType<typeof setTimeout> | undefined;
  /** The account store the snapshot resolves absent profiles with, as each project's own runs do (#1722). */
  private dormantAccounts: AgentAccountStore = defaultAgentAccountStore();
  /** Taken once, by the first `refresh()` (boot), then only by its own expiry timer: a sync read of
   *  every unloaded project does not belong on each config write. */
  private dormantTaken = false;
  private readonly load: () => Promise<WorkspaceResourceLimits>;
  private limits: WorkspaceResourceLimits;
  /** A `release()` sweep is in flight — see `pendingRelease`. */
  private broadcasting = false;
  /** A slot freed DURING a sweep. The in-flight sweep may already have pumped
   *  the manager that should get it, so re-run rather than drop the wakeup. */
  private pendingRelease = false;
  /** "Restart when idle": what it waits for, and the hold on new task starts meanwhile. Tasks are
   *  one source; the manager engine and setup terminals register their own. */
  readonly restartGate = new RestartGate();

  constructor(options: WorkspaceSemaphoreOptions = {}) {
    this.load = options.load ?? loadResourceLimits;
    this.limits = { ...DEFAULT_LIMITS, ...options.initial };
    this.restartGate.addSource(() => [{
      kind: 'task',
      names: [...this.participants].flatMap((participant) => participant.restartBlockers?.() ?? []),
    }]);
    // A cancelled restart: the queues it held may start now.
    this.restartGate.onRelease(() => void this.release());
  }

  /** Join the shared counter. Returns the unregister handle — the manager's
   *  `dispose()` must call it so a torn-down project stops counting. */
  register(participant: SemaphoreParticipant): () => void {
    this.participants.add(participant);
    if (participant.repoRoot !== undefined) this.liveRoots.set(participant, normalizeRootSync(participant.repoRoot));
    return () => {
      // Once loaded, a project's snapshot from before is stale: its own records spoke for it since.
      const root = this.liveRoots.get(participant);
      if (root !== undefined) this.dormant.delete(root);
      this.liveRoots.delete(participant);
      if (this.participants.delete(participant)) this.notifyAccountHoldsChanged();
    };
  }

  private notifyingHolds = false;
  notifyAccountHoldsChanged(): void {
    if (this.notifyingHolds) return;
    this.notifyingHolds = true;
    try { for (const participant of this.participants) participant.refreshQueueReasons?.(); }
    finally { this.notifyingHolds = false; }
  }

  /** Running tasks per account across the whole workspace; asked live, like `accountHolds`. */
  accountLoad(): Map<string, number> {
    const load = new Map<string, number>();
    for (const participant of this.participants) {
      for (const [key, count] of participant.accountLoad?.() ?? []) load.set(key, (load.get(key) ?? 0) + count);
    }
    return load;
  }

  /** Slots held across EVERY registered manager (waiting runs excluded by
   *  each participant — the #347 rule). */
  busy(): number {
    let total = 0;
    for (const participant of this.participants) total += participant.busySlots();
    return total;
  }

  /** Live task worktrees across EVERY registered manager — the worktree gate's count. */
  activeWorktrees(): number {
    let total = 0;
    for (const participant of this.participants) total += participant.activeWorktrees?.() ?? 0;
    return total;
  }

  /** Runs a restart would interrupt, across every registered project — not just the boot one. */
  activeRuns(): number {
    let total = 0;
    for (const participant of this.participants) total += participant.activeRuns?.() ?? 0;
    return total;
  }

  /** No slot held and nothing queued anywhere in the workspace. NOT the "restart when idle" test:
   *  monitoring runs and manager turns hold no slot — that is `restartGate.idle()`. */
  idle(): boolean {
    for (const participant of this.participants) {
      if (participant.busySlots() > 0 || participant.oldestQueuedAt() !== null) return false;
    }
    return true;
  }

  /** Cached workspace-wide parallel cap. */
  maxParallel(): number {
    return this.limits.maxParallel;
  }

  maxMonitoringSessions(): number {
    return this.limits.maxMonitoringSessions ?? 2;
  }

  /** Cached machine-wide cap on live task worktrees. */
  maxActiveWorktrees(): number {
    return this.limits.maxActiveWorktrees ?? DEFAULT_MAX_ACTIVE_WORKTREES;
  }

  /** Cached machine-wide cap on concurrent heavy runs (check steps). */
  maxHeavyRuns(): number {
    return this.limits.maxHeavyRuns ?? DEFAULT_MAX_HEAVY_RUNS;
  }

  idleTimeoutMinutes(): number | null {
    return this.limits.idleTimeoutMinutes === undefined
      ? DEFAULT_IDLE_TIMEOUT_MINUTES
      : this.limits.idleTimeoutMinutes;
  }

  stallTimeoutMinutes(): number | null {
    const configured = this.limits.stallTimeoutMinutes;
    return configured === undefined ? DEFAULT_STALL_TIMEOUT_MINUTES : configured;
  }

  /** Cadence for automatic monitoring re-checks, or null when the operator chose "park
   *  until resumed". Deliberately NOT `?? DEFAULT`: `null` is a real user choice and
   *  `null ?? 5` would silently override it (#810). Only an ABSENT key — an older `load`
   *  stub, a partial `initial` — falls back to the shipped default. */
  monitoringWakeIntervalMinutes(): number | null {
    const configured = this.limits.monitoringWakeIntervalMinutes;
    return configured === undefined ? DEFAULT_MONITORING_WAKE_MINUTES : configured;
  }

  /** Whether a usage-limit stop schedules its own resume. Absent (an older `load` stub, a config
   *  written before the key existed) reads as ON — the shipped default. */
  autoResumeOnUsageLimit(): boolean {
    return this.limits.autoResumeOnUsageLimit ?? true;
  }

  /** Cached per-task memory ceiling (MiB), or null for no limit. */
  memoryLimitMb(): number | null {
    return this.limits.memoryLimitMb;
  }

  /**
   * Every agent account held across the WHOLE workspace, by kind — the union of what each manager
   * reports (spec 2026-08-03-auto-resume-after-usage-limit). A `pump()` consults this before
   * starting a queued run, so a limit hit in one project also stops the same account being walked
   * into the wall from another.
   *
   * Asked live rather than cached: the underlying answer is derived from run records that change
   * on every schedule, resume and cancel, and a stale snapshot here would either stall a queue
   * whose window has reopened or leak a stampede through one that has not.
   */
  accountHolds(): AccountHolds {
    const deadlines = new Map<string, number>();
    const deadline = new Set<string>();
    const inFlight = new Set<string>();
    for (const holds of [...[...this.participants].map((participant) => participant.accountHolds?.()), ...this.dormantHolds()]) {
      if (!holds) continue;
      for (const [key, at] of holds.deadlines ?? []) deadlines.set(key, Math.min(at, deadlines.get(key) ?? Infinity));
      for (const key of holds.deadline) deadline.add(key);
      for (const key of holds.inFlight) inFlight.add(key);
    }
    return { deadline, inFlight, deadlines };
  }

  /** Deadline holds of registered projects not loaded yet — the boot project pumps first (2026-11-23
   *  addendum). Never in-flight ones: nothing runs there. From the `refresh()` snapshot, no file read. */
  private dormantHolds(): AccountHolds[] {
    if (this.dormant.size === 0) return [];
    const live = new Set(this.liveRoots.values());
    const holds: AccountHolds[] = [];
    // With auto-resume off a deadline promises nothing, as `reconcileAutoResumes` retires it on load.
    const resumes = this.autoResumeOnUsageLimit();
    for (const [root, snapshot] of this.dormant) {
      if (live.has(root)) continue;
      const runs = resumes ? snapshot : snapshot.map((run) => ({ ...run, autoResumeAt: undefined }));
      holds.push(deriveAccountHolds(runs, {
        inFlight: false,
        lift: usageLimitLift,
        accounts: { store: this.dormantAccounts, repoRoot: root },
      }));
    }
    return holds;
  }

  /** Re-read what unloaded projects hold, and wake every queue when the earliest of it expires. */
  private async snapshotDormantHolds(): Promise<void> {
    this.dormantAccounts = await loadAgentAccounts().catch(() => defaultAgentAccountStore());
    const roots = this.limits.projectRoots ?? [];
    const now = Date.now();
    const dormant = new Map<string, RunRecord[]>();
    let earliest = Infinity;
    const live = new Set(this.liveRoots.values());
    for (const root of new Set(roots.map(normalizeRootSync))) {
      // A loaded project's own records speak for it; don't pay a sync disk read for them.
      if (live.has(root)) continue;
      const holding = readRunIndexFromDisk(join(root, '.ai/cezar')).filter((run) => {
        const until = [run.status === 'failed' ? run.autoResumeAt : undefined, ...(run.usageLimitHolds ?? []).map((hold) => hold.until)]
          .map((at) => (at === undefined ? NaN : Date.parse(at)))
          .filter((at) => at > now);
        for (const at of until) earliest = Math.min(earliest, at);
        return until.length > 0;
      });
      if (holding.length > 0) dormant.set(root, holding);
    }
    this.dormant = dormant;
    if (this.dormantExpiry) clearTimeout(this.dormantExpiry);
    this.dormantExpiry = undefined;
    if (Number.isFinite(earliest)) {
      // Capped so a far deadline cannot overflow the timer; an early wake just re-snapshots.
      this.dormantExpiry = setTimeout(() => {
        void this.snapshotDormantHolds().catch(() => {}).then(() => {
          this.notifyAccountHoldsChanged();
          void this.release();
        });
      }, Math.min(earliest - now + 1_000, 2 ** 31 - 1));
      this.dormantExpiry.unref?.();
    }
  }

  /**
   * A slot came free somewhere in the workspace: pump EVERY manager,
   * longest-waiting-queue first — except that a queue holding a "Run First"
   * promotion goes ahead of every queue that does not (newest promotion first).
   *
   * This is the counterpart to `busy()` being workspace-wide. A `RunManager`
   * only ever pumps itself, so before this existed a freed slot reached
   * exactly one project's queue: a run queued in project B stayed `queued`
   * while project A's runs came and went, until B happened to start or finish
   * a run of its own (or someone saved the workspace config). Every
   * slot-freeing transition — a run settling, a session parking at `waiting`
   * — routes here instead.
   *
   * Pumps are awaited in turn so the manager that takes the slot has it
   * counted (`starting`) before the next manager evaluates capacity — two
   * managers pumping concurrently could both read the same free slot and
   * overshoot `maxParallel`. Ordering is best-effort fairness, not a global
   * FIFO gate: a manager whose head-of-queue can't start (non-git root,
   * spec 006 degradation) must never block the rest of the workspace.
   */
  async release(): Promise<void> {
    if (this.broadcasting) {
      this.pendingRelease = true;
      return;
    }
    this.broadcasting = true;
    try {
      do {
        this.pendingRelease = false;
        const ordered = [...this.participants]
          .map((participant) => ({
            participant,
            // A promoted queue ("Run First") goes before every FIFO one, newest promotion first.
            promoted: participant.newestPromotionAt?.() ?? null,
            // Empty queues sort last — they have nothing to claim the slot with.
            since: participant.oldestQueuedAt() ?? Number.MAX_SAFE_INTEGER,
          }))
          .sort((a, b) => {
            if (a.promoted !== null || b.promoted !== null) {
              if (a.promoted === null) return 1;
              if (b.promoted === null) return -1;
              if (a.promoted !== b.promoted) return b.promoted - a.promoted;
            }
            return a.since - b.since;
          });
        for (const { participant } of ordered) await participant.pump();
      } while (this.pendingRelease);
    } finally {
      this.broadcasting = false;
    }
  }

  /**
   * The effective per-project concurrency cap for a manager's repo root: the
   * project's own `maxParallel` if set in the registry, else the workspace cap
   * (`maxParallel()`). Answered from the cached snapshot — the class's
   * no-per-tick-file-read invariant is preserved; the only syscall is a
   * `realpathSync` to key the lookup the same way the registry normalizes
   * `root` (once per `pump()`, alongside the existing `getRepoInfo` stat). A
   * root with no registry entry (an ad-hoc run outside the registry) has no
   * override and inherits the workspace cap.
   */
  projectMaxParallel(repoRoot: string): number {
    const override = this.limits.projectLimits?.get(normalizeRootSync(repoRoot));
    return override ?? this.maxParallel();
  }

  /**
   * The workspace resource-cache hook: re-read the config and pump every
   * registered manager, so a config change takes effect without a restart.
   * Called at boot and by `PUT /api/workspace/config` (step 2.7). A failed
   * read keeps the last good cache — enforcement never degrades to unlimited
   * because the file was momentarily unreadable.
   */
  async refresh(): Promise<void> {
    try {
      this.limits = await this.load();
    } catch {
      // keep the last good snapshot
    }
    if (!this.dormantTaken) {
      this.dormantTaken = true;
      try { await this.snapshotDormantHolds(); } catch { /* holds are best-effort */ }
    }
    this.notifyAccountHoldsChanged();
    // A raised cap is capacity appearing everywhere at once — same sweep.
    await this.release();
  }
}
