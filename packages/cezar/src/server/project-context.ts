import { ensureDataGitignore } from '../data-gitignore.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { AutomationStore } from '../automations/store.ts';
import { reconcileAutomationReceipts } from '../automations/task-template.ts';
import { pruneOrphans } from '../git-worktree.ts';
import { restartHandoff } from '../core/task-processes.ts';
import { armRepoHandle } from '../runs/arm-repo-handle.ts';
import { enforceWorktreeRetention } from '../runs/retention.ts';
import { listPersistedRunsIn, RunStore } from '../runs/store.ts';
import { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import { RunManager } from '../workflows/run.ts';
import { outsideRelayScope } from '../relay/scope.ts';
import { ensureLaunchKey } from './launch-key.ts';
import { getRepoInfo } from './git.ts';
import { claimDataDirLock, dataDirInUseMessage, type DataDirLockClaim } from '../runtime/data-dir-lock.ts';

/**
 * Per-project server context (spec 2026-07-20-multi-project-workspace,
 * "Project contexts" + "Boot flow"): one `{store, manager, dataDir,
 * launchKey}` bundle per registered project, built lazily on first access.
 *
 * Building a context mirrors what `serveCommand` does for the boot project
 * today — `RunStore.open(dataDir, { keepLive: true })`, `new RunManager`,
 * orphan-worktree prune + count-based retention when the root is a git repo,
 * then `manager.recover()` — so a project opened from the sidebar gets the
 * exact same crash recovery the boot project gets. A registry entry whose
 * root is gone (`status: 'missing'`) is never instantiated; `context()`
 * throws a typed `ProjectContextError` the route layer maps to 409 (and
 * `unknown-project` to 404).
 */

/** How long a project another server holds answers `in-use` before the lock is probed again. */
const HELD_RETRY_MS = 5_000;
/** How long shutdown waits for a background worktree sweep to finish its current removal. */
const SWEEP_DRAIN_MS = 5_000;

/** The per-project bundle the routes operate on. */
export interface ProjectContext {
  /** Registry project id (slug). */
  id: string;
  /** Realpath'd repo root the registry holds for this project. */
  root: string;
  /** `<root>/.ai/cezar` — all of this project's on-disk state. */
  dataDir: string;
  store: RunStore;
  manager: RunManager;
  automationStore: AutomationStore;
  /** Bookmarklet auto-start secret (spec 011), ensured at context build. */
  launchKey: string;
}

/** Minimal registry shape the context map needs — matches
 *  `workspace/projects.ts` `ProjectListEntry` structurally, but injected so
 *  tests stay hermetic (no `~/.cezar` reads). */
export interface ProjectContextSource {
  id: string;
  root: string;
  /** `missing` roots are never instantiated; `ok`/`not-git` both build. */
  status: 'ok' | 'missing' | 'not-git';
}

export interface ProjectContextDeps {
  /** Registry lookup — the workspace `listProjects()` in production. */
  listProjects: () => Promise<readonly ProjectContextSource[]>;
  /** Runs of a project this registry does not hold (the boot project), for fan-out receipt reconciliation. */
  itemRuns?: (projectId: string) => readonly import('../runs/store.ts').RunRecord[] | undefined;
  /** Resolve the one automation store owned by this project. Production
   *  injects the workspace automation coordinator's cached store so API
   *  mutations and scheduler reads share the same in-memory state. */
  automationStore?: (projectId: string, root: string) => AutomationStore;
  /** Workspace-wide parallel-cap semaphore (spec 2026-07-20, step 2.5). Boot
   *  passes the ONE instance it already gave the boot manager, so every
   *  project's RunManager counts against the same `resources.maxParallel`.
   *  When omitted, the map still shares one private instance across the
   *  managers it builds (workspace defaults, never refreshed). */
  semaphore?: WorkspaceSemaphore;
  /** A hosted cockpit: each project's RunManager keeps `bypassPermissions` off. */
  hosted?: () => boolean;
  /** One server per project data dir (PR #2430); injectable so tests can stage a held lock. */
  claimDataDir?: (dataDir: string) => Promise<DataDirLockClaim>;
}

export type ProjectContextFailure = 'unknown-project' | 'missing-root' | 'in-use';

/** Typed failure so the route layer can map reasons to statuses (404/409)
 *  without string matching. */
export class ProjectContextError extends Error {
  constructor(
    readonly reason: ProjectContextFailure,
    readonly projectId: string,
    /** `in-use` only: who already serves the project's tasks. */
    inUse?: string,
  ) {
    super(
      reason === 'unknown-project'
        ? `unknown project: ${projectId}`
        : reason === 'in-use'
          ? `project ${projectId} is in use: ${inUse ?? 'another cezar already serves its tasks'}`
          : `project root is missing: ${projectId}`,
    );
    this.name = 'ProjectContextError';
  }
}

/**
 * Lazy `Map<projectId, ProjectContext>`. Nothing is instantiated at
 * construction — the boot project is built eagerly by the caller via
 * `context(bootId)`; every other project on first API touch. Concurrent
 * `context()` calls for the same id share one build (the in-flight promise is
 * cached), so recovery never runs twice for a project.
 */
export class ProjectContexts {
  private readonly contexts = new Map<string, ProjectContext>();
  private readonly preparationListeners = new Set<(context: ProjectContext) => Promise<void | (() => void | Promise<void>)>>();
  private readonly preparationCleanup = new WeakMap<ProjectContext, (() => void | Promise<void>)[]>();
  private shutdownPromise?: Promise<void>;
  private readonly building = new Map<string, Promise<ProjectContext>>();
  /** Background worktree sweeps; shutdown waits (bounded) so `process.exit` never cuts a removal. */
  private readonly sweeps = new Set<Promise<void>>();
  /** Live store-created subscribers; invoked before RunManager recovery. */
  private readonly storeListeners = new Set<(store: RunStore) => void>();
  /** Live `onContextBuilt` subscribers (workspace SSE, step 2.8). */
  private readonly builtListeners = new Set<(ctx: ProjectContext) => void>();
  /** One semaphore for every manager this map builds — injected by boot,
   *  private-but-shared otherwise. */
  private readonly semaphore: WorkspaceSemaphore;
  /** Data-dir lock release per built context; dropped on dispose. */
  private readonly dataLocks = new Map<string, () => Promise<void>>();
  private readonly pendingReleases = new Set<Promise<void>>();
  /** A degraded lock warns once per data dir, not once per build attempt. */
  private readonly warnedDataDirs = new Set<string>();
  /** A held project is re-probed at most every HELD_RETRY_MS: each probe can spawn `ps`, and an
   *  open cockpit tab asks for that project on every refresh. */
  private readonly heldUntil = new Map<string, { until: number; error: ProjectContextError }>();

  constructor(private readonly deps: ProjectContextDeps) {
    this.semaphore = deps.semaphore ?? new WorkspaceSemaphore();
  }

  /** The built context for `projectId`, building it on first access.
   *  Throws `ProjectContextError` for unknown ids and missing roots. */
  async context(projectId: string): Promise<ProjectContext> {
    if (this.shutdownPromise) throw new Error('Project contexts are shutting down');
    const existing = this.contexts.get(projectId);
    if (existing) return existing;
    const inFlight = this.building.get(projectId);
    if (inFlight) return inFlight;
    // A context outlives the request that first touched it, whoever that was.
    const build = outsideRelayScope(() => this.build(projectId));
    this.building.set(projectId, build);
    try {
      const ctx = await build;
      this.contexts.set(projectId, ctx);
      outsideRelayScope(() => this.notifyBuilt(ctx));
      const sweep = outsideRelayScope(() => this.sweepWorktrees(ctx).catch(() => { /* best effort */ }));
      this.sweeps.add(sweep);
      void sweep.finally(() => this.sweeps.delete(sweep));
      return ctx;
    } finally {
      this.building.delete(projectId);
    }
  }

  /**
   * Startup reconcile (spec 006) + count-based retention (#483), the sweeps serveCommand runs for
   * the boot project. After the build, not in it: they spawn git per worktree, and the request
   * that first touched the project (a branch opened in it) must not wait seconds on them.
   */
  private async sweepWorktrees(ctx: ProjectContext): Promise<void> {
    const alive = () => !this.shutdownPromise && this.contexts.get(ctx.id) === ctx;
    if (!alive() || !(await getRepoInfo(ctx.root)) || !alive()) return;
    const { store, manager } = ctx;
    // Runs on a live context now: a task created mid-sweep is in the store, never an orphan (as index.ts).
    await pruneOrphans(ctx.root, new Set(store.listRuns().map((r) => r.id)),
      async (id) => alive() && !store.getRun(id) && await manager.lifecycle.allowOrphanPrune(id)).catch(() => [] as string[]);
    // A disposed project reclaims nothing more: every pass stops, and every run counts as live.
    if (alive()) await enforceWorktreeRetention(ctx.root, store, {
      lifecycle: manager.lifecycle, isLive: (id) => !alive() || manager.isActive(id), aborted: () => !alive(),
    });
  }

  /** Preparation may return cleanup, called on failed recovery and normal disposal. */
  onBeforeRecover(listener: (context: ProjectContext) => Promise<void | (() => void | Promise<void>)>): () => void {
    this.preparationListeners.add(listener); return () => this.preparationListeners.delete(listener);
  }

  /**
   * Subscribe to future context builds (multi-project spec, step 2.8): the
   * workspace SSE stream attaches to every already-built context at connect
   * and uses this hook to pick up contexts built LATER — so subscribing never
   * force-instantiates a project, yet a project's first API touch makes its
   * events flow to already-open workspace streams. Returns an unsubscribe.
   */
  onContextBuilt(listener: (ctx: ProjectContext) => void): () => void {
    this.builtListeners.add(listener);
    return () => this.builtListeners.delete(listener);
  }

  /**
   * Subscribe at the earliest RunStore lifecycle point: immediately after a
   * lazy project's store opens and before its manager can recover runs. This
   * stays generic so backend-specific observers do not leak into the context
   * map. Returns an unsubscribe.
   */
  onStoreCreated(listener: (store: RunStore) => void): () => void {
    this.storeListeners.add(listener);
    return () => this.storeListeners.delete(listener);
  }

  /** A listener throwing must never fail the build (its store is usable). */
  private notifyStoreCreated(store: RunStore): void {
    for (const listener of [...this.storeListeners]) {
      try {
        listener(store);
      } catch {
        // subscriber's problem — context construction can continue
      }
    }
  }

  /** A listener throwing must never fail the build (its context is fine). */
  private notifyBuilt(ctx: ProjectContext): void {
    for (const listener of [...this.builtListeners]) {
      try {
        listener(ctx);
      } catch {
        // subscriber's problem — the build succeeded
      }
    }
  }

  /** Already-built context, without triggering a build. */
  peek(projectId: string): ProjectContext | undefined {
    return this.contexts.get(projectId);
  }

  /** Ids of every built context (dispose bookkeeping, shutdown flush). */
  ids(): string[] {
    return [...this.contexts.keys()];
  }

  /**
   * Tear down one project's context (project removal): the manager stops
   * making moves on its own (`RunManager.dispose()` — usage-sampler
   * unsubscribe, timers, queued state) and the store is closed — index
   * flushed to disk, every event-bus subscriber detached. Returns false when
   * nothing was built for `projectId`.
   */
  dispose(projectId: string): boolean {
    const ctx = this.contexts.get(projectId);
    if (!ctx) return false;
    this.contexts.delete(projectId);
    this.cleanupPreparation(ctx);
    teardown(ctx);
    this.releaseDataLock(projectId);
    return true;
  }

  /** Tear down every built context (process shutdown). */
  disposeAll(): void {
    for (const id of this.ids()) this.dispose(id);
  }

  /** Drain every opened project, including builds already in flight, before disposal. */
  shutdownAll(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.shutdownPromise = (async () => {
      // Abort existing scripts immediately; slow project discovery must not delay them.
      const opened = new Set(this.contexts.values());
      const existing = Promise.allSettled([...opened].map(ctx => ctx.manager.lifecycle.shutdown()));
      await Promise.allSettled([...this.building.values()]);
      const newlyBuilt = [...this.contexts.values()].filter(ctx => !opened.has(ctx));
      const results = [...await existing, ...await Promise.allSettled(newlyBuilt.map(ctx => ctx.manager.lifecycle.shutdown()))];
      // Sweeps stop at their next check (between git calls); the drain waits out the one in progress.
      await Promise.race([Promise.allSettled([...this.sweeps]), new Promise((resolve) => setTimeout(resolve, SWEEP_DRAIN_MS).unref())]);
      this.disposeAll();
      // Before `process.exit`: a stranded owner.lock would 409 this project on a restart.
      await Promise.allSettled([...this.pendingReleases]);
      await Promise.all(this.pendingCleanup);
      const failure = results.find(result => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
    })();
    return this.shutdownPromise;
  }

  private releaseDataLock(projectId: string): void {
    const release = this.dataLocks.get(projectId);
    this.dataLocks.delete(projectId);
    if (!release) return;
    const pending = release().catch(() => { /* a dead pid is reclaimed by liveness */ });
    this.pendingReleases.add(pending);
    void pending.finally(() => this.pendingReleases.delete(pending));
  }
  private readonly pendingCleanup = new Set<Promise<void>>();

  private cleanupPreparation(context: ProjectContext): void {
    const cleanups = this.preparationCleanup.get(context) ?? [];
    this.preparationCleanup.delete(context);
    for (const cleanup of cleanups.reverse()) {
      try { const pending = Promise.resolve(cleanup()).catch(() => undefined); this.pendingCleanup.add(pending); void pending.finally(() => this.pendingCleanup.delete(pending)); } catch { /* Optional teardown must not prevent task cleanup. */ }
    }
  }

  private async build(projectId: string): Promise<ProjectContext> {
    const projects = await this.deps.listProjects();
    const project = projects.find((p) => p.id === projectId);
    if (!project) throw new ProjectContextError('unknown-project', projectId);
    if (project.status === 'missing') throw new ProjectContextError('missing-root', projectId);

    ensureDataGitignore(project.root);
    const dataDir = join(project.root, '.ai/cezar');
    // Before the store opens: a project another live server owns must not be recovered here.
    const recent = this.heldUntil.get(projectId);
    if (recent && recent.until > Date.now()) throw recent.error;
    const lock = await (this.deps.claimDataDir ?? claimDataDirLock)(dataDir);
    if (lock.kind === 'held') {
      const error = new ProjectContextError('in-use', projectId, dataDirInUseMessage(lock));
      this.heldUntil.set(projectId, { until: Date.now() + HELD_RETRY_MS, error });
      throw error;
    }
    this.heldUntil.delete(projectId);
    if (lock.kind === 'degraded' && !this.warnedDataDirs.has(dataDir)) {
      this.warnedDataDirs.add(dataDir);
      console.warn(`[cez] project lock unavailable for ${projectId} (${lock.reason}) — opening it without one`);
    }
    if (lock.kind === 'owned') this.dataLocks.set(projectId, lock.release);
    try {
      return await this.open(project, dataDir, projects);
    } catch (err) {
      // Whatever failed after the claim — store, manager, recovery — must not strand the lock.
      this.releaseDataLock(projectId);
      throw err;
    }
  }

  private async open(project: ProjectContextSource, dataDir: string, registry: readonly ProjectContextSource[]): Promise<ProjectContext> {
    // keepLive + recover() (#367), same as serveCommand: runs that were live
    // when this project's context last existed are re-queued or resumed.
    const store = RunStore.open(dataDir, { keepLive: true });
    const automationStore = this.deps.automationStore?.(project.id, project.root)
      ?? AutomationStore.open(dataDir);
    // A fan-out item's task may live in another project (spec 2026-12-16 § 5), open or not: an unopened
    // one is read from disk, so an item a crash left reserved is settled rather than counted as seen.
    // The registry build() already read: a second listProjects() here could stall a build (and shutdown) on a slow registry.
    reconcileAutomationReceipts(automationStore, store, { projectId: project.id, itemRuns: (id) => {
      const open = this.peek(id)?.store.listPersistedRuns() ?? this.deps.itemRuns?.(id);
      if (open) return open;
      const root = registry.find((entry) => entry.id === id && entry.status !== 'missing')?.root;
      return root ? listPersistedRunsIn(join(root, '.ai/cezar')) : undefined;
    } });
    this.notifyStoreCreated(store);
    const manager = new RunManager(store, project.root, { semaphore: this.semaphore, projectId: project.id, ...(this.deps.hosted ? { hosted: this.deps.hosted } : {}) });
    let context: ProjectContext | undefined;
    try {
      const launchKey = ensureLaunchKey(dataDir);
      context = { id: project.id, root: project.root, dataDir, store, manager, automationStore, launchKey };
      const cleanups: (() => void | Promise<void>)[] = [];
      this.preparationCleanup.set(context, cleanups);
      for (const prepare of this.preparationListeners) {
        try { const cleanup = await prepare(context); if (cleanup) cleanups.push(cleanup); }
        catch { /* Optional services never block recovery. */ }
      }
      // Task files whose task is gone (spec 2026-11-19-worktree-disk-usage); never blocks the build.
      setImmediate(() => { store.sweepOrphanTaskFiles().catch(() => { /* best effort */ }); });
      // Every project the predecessor served shares its verified handoff, not just the boot one.
      await manager.recover(await restartHandoff());
      // Archived-task deletion may ask `gh` per task: queued off the build, after recovery.
      manager.scheduleRetention();
      // Which repository this project IS (#945), so the referenced tier stops adopting another
      // repo's PR/issue as a task's subject. Fire-and-forget on purpose — it costs a `gh` spawn
      // and building a context must not wait on the network. `project.root` is already realpath'd.
      //
      // Armed only once the build has SUCCEEDED. Arming beside `RunStore.open` would outlive a
      // failed build: the promise still resolves after `teardown` flushed the index and detached
      // every listener, and a healed record would then `touch()` a store whose lifecycle had
      // ended — scheduling a `runs.json` write from a context nobody owns any more.
      armRepoHandle(store, project.root);
      setImmediate(() => manager.lifecycle.start());
      return context;
    } catch (err) {
      // A failed build must not leak the half-built context's subscriptions.
      if (context) this.cleanupPreparation(context);
      teardown({ store, manager });
      throw err;
    }
  }
}

/** Shared teardown for built and half-built contexts. */
function teardown(ctx: { store: RunStore; manager: RunManager }): void {
  ctx.manager.dispose();
  // #2531: flush mkdirs the data dir recursively, resurrecting a project folder deleted on disk.
  if (existsSync(ctx.store.getDataDir())) ctx.store.flush({ pretty: true });
  ctx.store.removeAllListeners();
}
