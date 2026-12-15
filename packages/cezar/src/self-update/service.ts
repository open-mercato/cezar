/**
 * The self-update service behind `/api/v1/workspace/self-update` and `cezar update`. Owns the
 * registry cache, the release-channel setting, the managed-layout view and the ONE install job
 * a process runs at a time. Applying an update = install (npm) → activate (`current` link) →
 * restart (re-exec, or exit for a supervisor to relaunch — see `restart.ts`).
 */

import type { SelfUpdateDevelopment, SelfUpdateJob, SelfUpdateScheduled, SelfUpdateStatus, UpdateChannel } from '@open-mercato/cezar-contract';

import { loadWorkspaceConfig, mergeWriteWorkspaceConfig } from '../workspace/config.ts';
import { describeRestartBlocker, type RestartGate } from '../workspace/restart-gate.ts';
import type { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import { installCheckout, installFromLocal, installFromRegistry, type runNpm } from './installer.ts';
import { buildCheckout, discoverCheckouts } from './checkouts.ts';
import { activate, detectInstallKind, findInstalled, listInstalled, packageRootOf, type InstallKind } from './layout.ts';
import { CEZAR_REPO, fetchOpenPulls, OpenPullsCache, type OpenPulls } from './pulls.ts';
import { distTagFor, RegistryCache, type PackageDocument } from './registry.ts';
import { classifyVersion, isNewer } from './semver.ts';
import { autoPruneVersions, startVersionPruning } from './versions-prune.ts';

const LOG_CAP = 200;
/** How often a scheduled "update when idle" re-checks the workspace. */
const IDLE_POLL_MS = 5_000;

export interface SelfUpdateDeps {
  pkgName: string;
  version: string;
  /** What the dialog shows as running (`0.15.2-dev` for a checkout); update checks keep `version`. */
  displayVersion?: string;
  /** The running entry file (`process.argv[1]`). */
  entry: string;
  /** Exit-or-reexec policy; the service only decides WHEN. */
  restart: () => void;
  /** The workspace's run counter — in production the `WorkspaceSemaphore` itself, so the dialog
   *  can never again read one project's store (#1524). Absent: nothing runs. */
  runs?: Pick<WorkspaceSemaphore, 'activeRuns'>;
  /** What "when idle" waits for — tasks, manager turns, setup terminals — and the hold on new
   *  work while it waits. In production the semaphore's gate. Absent: always idle. */
  gate?: RestartGate;
  /** Test seam for the idle poll's interval. */
  idlePollMs?: number;
  /** Hosted mode trims the absolute entry path off the wire (#431). */
  trimPaths?: () => boolean;
  supervised?: boolean;
  /** Report only: `capability()` answers false whatever the install kind, so `apply()` can
   *  never install or activate. For a service that has no way to restart the process. */
  readOnly?: boolean;
  env?: NodeJS.ProcessEnv;
  registry?: RegistryCache;
  /** cezar's open pull requests, for the development channel. Defaults to GitHub. */
  pulls?: () => Promise<OpenPulls>;
  /** Builds an unbuilt or stale checkout before it is linked. Defaults to npm in the worktree. */
  buildCheckout?: typeof buildCheckout;
  /** The npm runner a linked checkout is packed and installed with; tests substitute one. */
  runNpm?: typeof runNpm;
}

export class SelfUpdateBusyError extends Error {
  constructor() {
    super('an update is already running');
  }
}

export class SelfUpdateService {
  readonly installKind: InstallKind;
  private readonly registry: RegistryCache;
  private readonly env: NodeJS.ProcessEnv;
  private job: SelfUpdateJob | null = null;
  private scheduled: SelfUpdateScheduled | null = null;
  /** Whether the "when idle" request came from a hosted caller, read then: the timer has no scope. */
  private scheduledTrim = false;
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  /** An activated "when idle" update whose restart waits for work that started during the install. */
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  /** "Restart now" arrived while the scheduled install was still running: skip the idle wait. */
  private restartNowRequested = false;
  private readonly pulls: OpenPullsCache;

  constructor(private readonly deps: SelfUpdateDeps) {
    this.env = deps.env ?? process.env;
    this.installKind = detectInstallKind(deps.entry, this.env);
    this.registry = deps.registry ?? new RegistryCache(deps.pkgName);
    this.pulls = new OpenPullsCache(deps.pulls ?? (() => fetchOpenPulls(CEZAR_REPO, { env: this.env })));
  }

  /** The raw running version — what update checks compare, never the shown `-dev` one. */
  get runningVersion(): string {
    return this.deps.version;
  }

  /** The running entry file — what decides which installed version is "running". */
  get entry(): string {
    return this.deps.entry;
  }

  /** The configured channel: workspace config wins, then `CEZ_UPDATE_CHANNEL`, then stable. */
  async channel(): Promise<UpdateChannel> {
    const config = await loadWorkspaceConfig();
    if (config.updateChannel) return config.updateChannel;
    const seed = this.env.CEZ_UPDATE_CHANNEL;
    return seed === 'nightly' || seed === 'development' ? seed : 'stable';
  }

  async setChannel(channel: UpdateChannel): Promise<void> {
    await mergeWriteWorkspaceConfig((config) => {
      config.updateChannel = channel;
    });
  }

  /** The channel's newest version when it is newer than the running one — what health's
   *  `latestVersion` reports and the version chip pulses for. */
  async updateAvailable(refresh = false): Promise<string | null> {
    const doc = refresh ? await this.registry.refresh() : await this.registry.get();
    const channel = await this.channel();
    // Development runs whatever was picked by hand; nothing is ever "newer" than a worktree.
    if (!doc || channel === 'development') return null;
    const target = doc.distTags[distTagFor(channel)];
    return target && isNewer(target, this.deps.version) ? target : null;
  }

  /** Read the status without waiting on the network: the cached document answers, and a stale
   *  or missing one is refreshed behind the response. `refresh` forces a registry round trip. */
  async status(opts: { refresh?: boolean } = {}): Promise<SelfUpdateStatus> {
    let doc: PackageDocument | null;
    if (opts.refresh) doc = await this.registry.refresh();
    else {
      doc = this.registry.current();
      void this.registry.get().catch(() => {});
    }
    const channel = await this.channel();
    const installed = listInstalled(this.env);
    const installedIds = new Set(installed.map((entry) => entry.id));
    const stable = doc?.distTags.latest ?? null;
    const nightly = doc?.distTags.nightly ?? null;
    const target = channel === 'stable' ? stable : channel === 'nightly' ? nightly : null;
    const { canSelfUpdate, reason } = this.capability();
    const trim = this.deps.trimPaths?.() ?? false;
    return {
      version: this.deps.displayVersion ?? this.deps.version,
      installKind: this.installKind,
      entry: trim ? this.deps.entry.split(/[\\/]/).pop() ?? '' : this.deps.entry,
      canSelfUpdate,
      ...(reason ? { reason } : {}),
      channel,
      restartMode: this.deps.supervised ? 'supervisor' : 'reexec',
      latest: { stable, nightly },
      updateAvailable: target && isNewer(target, this.deps.version) ? target : null,
      checkedAt: doc?.fetchedAt ?? null,
      installed: installed.map((entry) => ({
        id: entry.id,
        version: entry.version,
        source: entry.source,
        installedAt: entry.installedAt,
        active: entry.active,
        ...(entry.branch ? { branch: entry.branch } : {}),
        ...(entry.checkout && !trim ? { checkout: entry.checkout } : {}),
      })),
      // Previews (`-pr123.`, `-develop.`) are noise in a picker meant for stable ↔ nightly
      // moves; the PoC lists stable releases and nightlies only.
      available: (doc?.versions ?? [])
        .filter((entry) => entry.channel !== 'preview')
        .slice(0, 60)
        .map((entry) => ({
          version: entry.version,
          channel: entry.channel,
          publishedAt: entry.publishedAt,
          installed: installedIds.has(entry.version),
        })),
      job: this.job,
      scheduled: this.scheduled,
      activeRuns: this.deps.runs?.activeRuns() ?? 0,
      restartBlockers: (this.deps.gate?.blockers() ?? []).map(describeRestartBlocker),
    };
  }

  /**
   * What the development channel picks from: cezar's own worktrees and the open pull requests
   * with a published preview build. Worktrees only on a local cockpit — linking a checkout runs
   * whatever is in it, a local-machine gesture a hosted cockpit neither offers nor accepts (see
   * `linkDiscovered`), and never worth a git call there.
   */
  async development(opts: { refresh?: boolean } = {}): Promise<SelfUpdateDevelopment> {
    const trim = this.deps.trimPaths?.() ?? false;
    const [checkouts, pulls, doc] = await Promise.all([
      trim ? Promise.resolve([]) : discoverCheckouts(this.env).catch(() => []),
      this.pulls.get(opts.refresh),
      opts.refresh ? this.registry.refresh() : this.registry.get(),
    ]);
    const installedIds = new Set(listInstalled(this.env).map((entry) => entry.id));
    const publishedAt = (version: string) => doc?.versions.find((entry) => entry.version === version)?.publishedAt ?? null;
    const prByBranch = new Map(pulls.items.map((pull) => [pull.branch, pull.number]));
    return {
      checkouts: checkouts.map((checkout) => ({
        id: checkout.id,
        branch: checkout.branch,
        version: checkout.version,
        worktree: checkout.worktree,
        built: checkout.built,
        linked: checkout.linked,
        commit: checkout.commit,
        builtAt: checkout.builtAt,
        stale: checkout.stale,
        outdated: checkout.outdated,
        task: checkout.task,
        pr: prByBranch.get(checkout.branch) ?? null,
      })),
      pulls: {
        available: pulls.available,
        ...(pulls.reason ? { reason: pulls.reason } : {}),
        repo: CEZAR_REPO,
        items: pulls.items.map((pull) => {
          const version = doc?.distTags[`pr-${pull.number}`] ?? null;
          return {
            ...pull,
            version,
            publishedAt: version ? publishedAt(version) : null,
            installed: version ? installedIds.has(version) : false,
          };
        }),
      },
    };
  }

  /**
   * Whether a HOSTED cockpit may apply `target` — hosted updates are forward-only, and "forward"
   * has to mean forward in TIME, not merely in semver order. cezar's nightlies are versioned
   * `<next-version>-nightly.<date>.<run>`, so every `0.13.0-nightly.*` outranks every later
   * `0.12.x` patch: a semver-only rule would let a hosted cockpit on 0.12.1 install a 0.13.0
   * nightly cut months earlier and restart into code that predates the guards this rule exists
   * to protect. The registry's publish dates are the honest signal; when it cannot supply them
   * (offline, or a version it does not list) the residual risk is a prerelease outranking a
   * release, so that shape is refused outright.
   *
   * Returns the refusal reason, or null when the target may be applied.
   */
  async forwardOnlyRefusal(target: string): Promise<string | null> {
    const running = this.deps.version;
    const suffix = 'apply it on the host itself (`cezar use <id>`)';
    if (!isNewer(target, running)) {
      return `a hosted cockpit can only update forward — ${target} is not newer than the running ${running}; ${suffix}`;
    }
    const doc = this.registry.current() ?? (await this.registry.get());
    const publishedAt = (version: string) => doc?.versions.find((entry) => entry.version === version)?.publishedAt ?? null;
    const targetAt = publishedAt(target);
    const runningAt = publishedAt(running);
    if (targetAt && runningAt) {
      return targetAt >= runningAt
        ? null
        : `a hosted cockpit can only update forward — ${target} was published before the running ${running}; ${suffix}`;
    }
    if (classifyVersion(target) !== 'stable' && classifyVersion(running) === 'stable') {
      return `a hosted cockpit can only update forward — ${target} is a prerelease and the registry gave no publish date to check it against; ${suffix}`;
    }
    return null;
  }

  capability(): { canSelfUpdate: boolean; reason?: string } {
    if (this.deps.readOnly) return { canSelfUpdate: false, reason: 'This cezar was started without an updater.' };
    switch (this.installKind) {
      case 'managed':
        return { canSelfUpdate: true };
      case 'npx':
        return {
          canSelfUpdate: false,
          reason: 'This cezar runs from the npx cache, which npx replaces on its own. Install it permanently to update from here.',
        };
      case 'global-npm':
        return {
          canSelfUpdate: false,
          reason: 'This cezar was installed with npm -g. Update it with npm, or install the managed layout to update from here.',
        };
      case 'checkout':
        return { canSelfUpdate: false, reason: 'This cezar runs from a git checkout — rebuild it instead of updating.' };
      default:
        return { canSelfUpdate: false, reason: 'cezar could not tell how it was installed.' };
    }
  }

  /**
   * Install `target` (a registry version, an already-installed id such as `0.11.1+local`, or the
   * id of a built cezar checkout `status()` lists — linked on the spot), activate it and restart.
   * Returns as soon as the job is started; progress is on `status()`.
   *
   * Applying the target a "when idle" update is already working on is its "Restart now": the
   * restart no longer waits for the workspace.
   */
  apply(target: string, trimPaths: boolean = this.deps.trimPaths?.() ?? false): SelfUpdateJob {
    const job = this.job;
    if (job && this.scheduled?.target === target && (job.status === 'running' || job.status === 'restarting')) {
      this.restartNowRequested = true;
      if (this.restartTimer) this.fireRestart(true);
      return job;
    }
    if (job?.status === 'running' || job?.status === 'restarting') throw new SelfUpdateBusyError();
    const { canSelfUpdate, reason } = this.capability();
    if (!canSelfUpdate) throw new Error(reason ?? 'self-update is not available for this install');
    // An explicit apply supersedes whatever was waiting for idle.
    this.cancelScheduled();
    return this.start(target, trimPaths, false);
  }

  private start(target: string, trimPaths: boolean, whenIdle: boolean): SelfUpdateJob {
    const job: SelfUpdateJob = { status: 'running', target, startedAt: new Date().toISOString(), finishedAt: null, log: [] };
    this.job = job;
    const log = (line: string) => {
      job.log.push(line);
      if (job.log.length > LOG_CAP) job.log.splice(0, job.log.length - LOG_CAP);
    };
    void (async () => {
      try {
        const installed = findInstalled(target, this.env);
        // A linked checkout goes through discovery too: it may need a rebuild before it runs.
        const linked = !installed || installed.source === 'link' ? await this.linkDiscovered(target, log, trimPaths) : null;
        const id = linked ?? installed?.id ?? (await installFromRegistry(target, { onLog: log, env: this.env })).id;
        if (installed && !linked) log(`${id} is already installed`);
        // Cancelled while it installed: keep the install, leave the running version active.
        if (whenIdle && this.scheduled?.target !== target) {
          job.status = 'failed';
          job.finishedAt = new Date().toISOString();
          job.error = `cancelled — ${id} is installed but not active`;
          log(job.error);
          return;
        }
        activate(id, this.env);
        log(`activated ${id}`);
        // Keep this (still running) version and the new one; a restart that cuts the delete
        // short leaves `.trash-*` for the next prune.
        void autoPruneVersions({ entry: this.deps.entry, env: this.env, onLog: log });
        job.status = 'restarting';
        job.finishedAt = new Date().toISOString();
        log('restarting…');
        // Let the status poll that observes `restarting` get its answer before the listener goes.
        this.restartTimer = setTimeout(() => this.fireRestart(!whenIdle), 750);
      } catch (error) {
        job.status = 'failed';
        job.finishedAt = new Date().toISOString();
        job.error = error instanceof Error ? error.message : String(error);
        log(`failed: ${job.error}`);
        if (whenIdle) this.cancelScheduled();
      }
    })();
    return job;
  }

  /**
   * The last moment before the process goes. A "when idle" restart checks the gate once more
   * here: anything that started during the install (a message the user sent into a waiting task,
   * a chat with a manager) is waited for, not cut off.
   */
  private fireRestart(now: boolean): void {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    if (!now && !this.restartNowRequested && this.deps.gate && !this.deps.gate.idle()) {
      if (this.job?.status === 'restarting' && !this.job.log.at(-1)?.startsWith('waiting for ')) {
        this.job.log.push('waiting for work that started during the install to finish');
      }
      this.restartTimer = setTimeout(() => this.fireRestart(false), this.deps.idlePollMs ?? IDLE_POLL_MS);
      this.restartTimer.unref?.();
      return;
    }
    // The hold stays on: the process is leaving, and nothing new should start on the way out.
    this.scheduled = null;
    this.stopIdlePoll();
    this.deps.restart();
  }

  /**
   * Restart into the already-active managed installation, or into a pending "when idle" target that
   * already passed `apply`'s checks — no version input, so hosted cockpits and paired phones may call it.
   */
  restartActive(opts: { whenIdle?: boolean } = {}): void {
    const { canSelfUpdate, reason } = this.capability();
    if (!canSelfUpdate) throw new Error(reason ?? 'self-update is not available for this install');
    // A pending "when idle" update wins: restarting now applies it, restarting when idle keeps it.
    const scheduled = this.scheduled?.target;
    if (scheduled) {
      if (!opts.whenIdle) this.apply(scheduled);
      return;
    }
    const active = listInstalled(this.env).find((entry) => entry.active);
    if (!active) throw new Error('no active managed install to restart');
    if (opts.whenIdle) this.scheduleWhenIdle(active.id);
    else this.apply(active.id);
  }

  /**
   * "Update when idle": apply `target` once nothing is working — no task running, monitoring or
   * starting, no manager mid-turn, no setup terminal (`RestartGate`) — so the user can close the
   * dialog and keep working. New tasks and timed manager turns are held meanwhile, so the wait
   * ends. Applies at once when the workspace is already idle; replaces an earlier schedule. The
   * same refusals as `apply()` are raised up front.
   */
  scheduleWhenIdle(target: string): void {
    if (this.job?.status === 'running' || this.job?.status === 'restarting') throw new SelfUpdateBusyError();
    const { canSelfUpdate, reason } = this.capability();
    if (!canSelfUpdate) throw new Error(reason ?? 'self-update is not available for this install');
    this.scheduled = { target, requestedAt: new Date().toISOString() };
    this.scheduledTrim = this.deps.trimPaths?.() ?? false;
    this.restartNowRequested = false;
    this.deps.gate?.hold();
    if (!this.idleTimer) {
      this.idleTimer = setInterval(() => this.applyIfIdle(), this.deps.idlePollMs ?? IDLE_POLL_MS);
      this.idleTimer.unref?.();
    }
    this.applyIfIdle();
  }

  /** Stops a pending "when idle" update, and lets held work start again. An update already
   *  activated and waiting to restart stays active: it runs from the next restart. */
  cancelScheduled(): void {
    // Only a "when idle" restart can be called off; an explicit one keeps `scheduled` null.
    const waiting = this.restartTimer !== null && this.scheduled !== null && this.job?.status === 'restarting';
    if (waiting && this.job) {
      if (this.restartTimer) clearTimeout(this.restartTimer);
      this.restartTimer = null;
      this.job.status = 'failed';
      this.job.error = `restart cancelled — ${this.job.target} is active and starts with the next restart`;
      this.job.log.push(this.job.error);
    }
    const had = this.scheduled !== null;
    this.scheduled = null;
    this.restartNowRequested = false;
    this.stopIdlePoll();
    if (had) this.deps.gate?.release();
  }

  private stopIdlePoll(): void {
    if (this.idleTimer) clearInterval(this.idleTimer);
    this.idleTimer = null;
  }

  private applyIfIdle(): void {
    const scheduled = this.scheduled;
    if (!scheduled || this.job?.status === 'running' || this.job?.status === 'restarting') return;
    if (this.deps.gate && !this.deps.gate.idle()) return;
    this.stopIdlePoll();
    const { canSelfUpdate, reason } = this.capability();
    if (!canSelfUpdate) {
      // Nobody is watching a deferred apply — leave the refusal where the dialog shows a failure.
      this.cancelScheduled();
      const now = new Date().toISOString();
      const message = reason ?? 'self-update is not available for this install';
      this.job = { status: 'failed', target: scheduled.target, startedAt: now, finishedAt: now, log: [`failed: ${message}`], error: message };
      return;
    }
    // `scheduled` stays set until the restart fires: the cockpit keeps showing it as pending.
    this.start(scheduled.target, this.scheduledTrim, true);
  }

  /** A checkout `status()` offers under `target`: build it when it is unbuilt or older than its
   *  last commit, link it and return its id. Null when no checkout answers to that id — the
   *  target is then an installed entry or a registry version. A hosted cockpit never builds or
   *  links here (`trimPaths`); at most it activates a link the host itself created, and only one
   *  `forwardOnlyRefusal` lets through. */
  private async linkDiscovered(target: string, log: (line: string) => void, trimPaths: boolean): Promise<string | null> {
    if (trimPaths) return null;
    const checkout = (await discoverCheckouts(this.env)).find((entry) => entry.id === target);
    if (!checkout) return null;
    if (!checkout.built || checkout.stale) {
      log(`${checkout.built ? 'rebuilding' : 'building'} ${checkout.branch} first`);
      await (this.deps.buildCheckout ?? buildCheckout)(checkout, log);
    }
    log(`installing ${checkout.packageRoot} (${checkout.branch})`);
    const runNpm = this.deps.runNpm;
    return (await installCheckout(checkout.packageRoot, checkout.branch, { onLog: log, env: this.env, preferredId: checkout.id, ...(runNpm ? { runNpm } : {}) })).id;
  }

  /** At boot: lease the running version and prune old installs in the background. */
  startVersionPruning(onLog?: (line: string) => void): void {
    if (this.deps.readOnly) return;
    startVersionPruning({ entry: this.deps.entry, env: this.env, onLog });
  }

  /** `cezar install` from a checkout or the npx cache: pack the running package into the managed
   *  layout and activate it. Headless — the CLI prints the log. */
  async installSelf(onLog: (line: string) => void): Promise<{ id: string; entry: string }> {
    const result = await installFromLocal(packageRootOf(this.deps.entry), { onLog, env: this.env });
    activate(result.id, this.env);
    return result;
  }
}
