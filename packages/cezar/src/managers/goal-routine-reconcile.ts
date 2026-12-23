import { changeUrl } from '@open-mercato/cezar-contract';
import { join } from 'node:path';
import type { Goal, GoalRoutineItem, Manager, ManagerMessage } from '@open-mercato/cezar-contract';
import type { ForgeRepoRef } from '../server/forge/types.ts';
import { FORGE_REF_STATUS_MAX, forgeReadsMocked, forgeStatuses, type ForgePrRef } from '../server/forge/index.ts';
import { onPrObservation } from '../server/forge/pr-closed.ts';
import { cachedGoalPrContext, type GoalPrContext, type GoalRunsByProject } from './goal-prs.ts';
import { projectGoalRoutineWork, routinePrItemId, routinePrRef, type RoutinePrOptions, type RoutinePrRef } from './goal-routine-checklist.ts';
import { goalRoutineReads, type GoalRoutineMatch } from './goal-routine-reads.ts';
import type { GoalsStore } from './goals-store.ts';
import { routineSteps, settleDeclaredOnDonePrs } from './goal-routine-settle.ts';
import { skippedRoutineItems, type ProjectRoutineSource } from './routines.ts';
import { managerNotifyTarget, type NotifyTarget } from './system-notify.ts';

const OPEN_RECHECK_MS = 60_000;
const CLOSED_RECHECK_MS = 10 * 60_000;
const UNAVAILABLE_RECHECK_MS = 5 * 60_000;
const BATCH_DELAY_MS = 50;
const statuses = {
  fetch: (root: string, refs: { prs: number[] }, repo: ForgeRepoRef) => forgeStatuses(root).refreshExact(refs.prs, repo),
  read: (root: string, pr: ForgePrRef) => forgeStatuses(root).exact(pr),
  forget: (root: string, pr: ForgePrRef) => forgeStatuses(root).forgetExact(pr),
  resolve: (root: string) => forgeStatuses(root).projectRepo(),
};

type Observation = ReturnType<typeof statuses.read>;
type Target = {
  root: string;
  pr?: RoutinePrRef;
  managers: Set<string>;
  next: number;
  last?: Observation;
  failed?: boolean;
  pollAt?: number;
  finishedAt?: number;
};

interface Deps {
  store: GoalsStore;
  managers: () => readonly Manager[];
  messages: (managerId: string) => readonly ManagerMessage[];
  sources: (manager: Manager, ids: ReadonlySet<string>) => Promise<readonly ProjectRoutineSource[]>;
  emit: (managerId: string) => void;
  enabled: () => boolean;
  forge?: typeof statuses;
  /** The OS notification for a routine step newly waiting on the user (item-e188be). */
  notify?: (title: string, body: string, target?: NotifyTarget) => void;
  /** A card the user skipped in For you: its row is settled. */
  skipped?: (managerId: string) => ((message: ManagerMessage) => boolean) | undefined;
}

const targetKey = (root: string, pr?: RoutinePrRef) => `${root}\0${pr?.url.toLowerCase() ?? ''}`;
const signature = (observed: Observation) => JSON.stringify(
  observed && [observed.status, observed.approved, observed.title, observed.endedAt, observed.supersededBy],
);
const repoKey = (root: string, pr: RoutinePrRef) => `${root}\0${`${pr.host}/${pr.owner}/${pr.repo}`.toLowerCase()}`;

/** One workspace worker batches exact PR reads, shares the forge cache, and publishes changed goals over SSE. */
export function createGoalRoutineReconciler(deps: Deps) {
  const forge = deps.forge ?? statuses;
  const enabled = () => deps.enabled() && (deps.forge !== undefined || !forgeReadsMocked());
  const targets = new Map<string, Target>();
  const repos = new Map<string, ForgeRepoRef>();
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timerDue = Infinity;
  let running = false;
  let disposed = false;

  function arm(): void {
    if (disposed || running || !enabled()) return;
    const now = Date.now();
    let next = pending.size ? now : Infinity;
    for (const target of targets.values()) next = Math.min(next, target.next);
    const due = Math.max(now + BATCH_DELAY_MS, next);
    if (timer !== undefined && timerDue <= due) return;
    if (timer !== undefined) clearTimeout(timer);
    timerDue = due;
    timer = Number.isFinite(due) ? setTimeout(() => {
      timer = undefined;
      void cycle();
    }, due - now) : undefined;
    timer?.unref?.();
  }

  function schedule(managerId?: string): void {
    if (disposed || !enabled()) return;
    if (managerId !== undefined) pending.add(managerId);
    else for (const manager of deps.managers()) pending.add(manager.id);
    arm();
  }

  function project(goal: Goal, match: GoalRoutineMatch, runs: GoalRunsByProject, context: GoalPrContext, watch?: (root: string, pr?: RoutinePrRef) => Target) {
    const saved = deps.store.routinePrEnds(goal.managerId, goal.id);
    const options: RoutinePrOptions = {
      saved,
      defaultUrl: (projectId, number) => {
        const root = context.get(projectId)?.root;
        if (!root) return undefined;
        const repo = repos.get(root);
        if (!repo) { watch?.(root); return undefined; }
        return changeUrl(`https://${repo.host}/${repo.owner}/${repo.repo}`, number);
      },
      checking: (projectId, pr) => {
        const root = context.get(projectId)?.root;
        if (!root || !enabled() || (!pr && repos.has(root))) return false;
        return targets.get(targetKey(root, pr))?.failed !== true;
      },
      observe: (projectId, pr, finishedAt) => {
        const root = context.get(projectId)?.root;
        if (!root) return undefined;
        const persisted = saved[routinePrItemId(pr)];
        if (persisted?.status === 'merged') return undefined;
        const entry = watch ? watch(root, pr) : targets.get(targetKey(root, pr));
        const cached = forge.read(root, pr);
        if (entry && watch && cached && (!entry.last || cached.checkedAt > entry.last.checkedAt)) {
          update(entry, cached);
        }
        // Closed PRs can reopen. Give a recent durable close the same TTL after restart.
        if (entry && watch && !entry.last && !entry.next && persisted?.status === 'closed') {
          entry.next = persisted.checkedAt + CLOSED_RECHECK_MS;
        }
        const completed = Date.parse(finishedAt ?? '');
        if (entry && watch && completed <= Date.now() && completed > (entry.finishedAt ?? 0)) {
          entry.finishedAt = completed;
          if (!entry.failed && completed > (entry.last?.checkedAt ?? persisted?.checkedAt ?? 0)) {
            forge.forget(root, pr);
            entry.next = 0;
          }
        }
        return cached ?? entry?.last;
      },
    };
    return projectGoalRoutineWork(match.matches, match.input, runs, context, options);
  }

  function update(target: Target, observed: Observation): void {
    const changed = signature(observed) !== signature(target.last) || target.failed !== !observed;
    target.last = observed;
    target.failed = !observed;
    const at = observed?.checkedAt ?? Date.now();
    target.next = observed?.status === 'merged' ? Infinity
      : at + (observed?.status === 'closed' ? CLOSED_RECHECK_MS : observed ? OPEN_RECHECK_MS : UNAVAILABLE_RECHECK_MS);
    if (changed) for (const id of target.managers) {
      pending.add(id);
      changedManagers.add(id);
    }
  }

  const changedManagers = new Set<string>();
  const off = onPrObservation((root, url, event) => {
    if (disposed || !enabled()) return;
    const pr = routinePrRef(url);
    const target = pr && targets.get(targetKey(root, pr));
    if (!pr || !target || target.last?.status === 'merged') return;
    if (event) {
      const at = Date.parse(event.at);
      if (!Number.isFinite(at) || at <= (target.pollAt ?? 0)) return;
      target.pollAt = at;
      // The poll's overlapping cursor can return old candidates after a more recent status read.
      if (at < (target.last?.checkedAt ?? 0) || target.failed || (event.status && event.status === target.last?.status)) return;
      forge.forget(root, pr);
      target.next = 0;
    } else {
      const observed = forge.read(root, pr);
      if (observed) update(target, observed);
    }
    arm();
  });

  /** One notification per step that newly waits on the user, deduped by its row id across restarts. */
  function announce(manager: Manager, goal: Goal, items: readonly GoalRoutineItem[]): void {
    if (goal.status === 'done' || manager.inactive) return;
    const skipped = deps.skipped?.(manager.id);
    const rows = settleDeclaredOnDonePrs(skippedRoutineItems([...items],
      skipped && deps.store.allMessages(manager.id, goal.id), skipped));
    const steps = routineSteps(rows);
    const fresh = new Set(deps.store.claimRoutineSteps(manager.id, goal.id, steps.map((step) => step.itemId)));
    const news = steps.filter((step) => fresh.has(step.itemId));
    if (!news.length || manager.notify === false || !deps.notify) return;
    deps.notify(goal.title, news.length === 1 ? news[0]!.title : `${news[0]!.title} (+${news.length - 1} more need you)`, managerNotifyTarget(manager.id));
  }

  async function discover(managerId: string, managers: ReadonlyMap<string, Manager>): Promise<void> {
    const manager = managers.get(managerId);
    const goals = manager ? deps.store.list(managerId) : [];
    const wanted = new Set<Target>();
    if (manager && goals.length) {
      const reads = goalRoutineReads(manager, goals, deps.store, () => deps.messages(managerId));
      if (reads.projectIds.size) {
        const sources = await deps.sources(manager, reads.projectIds);
        if (disposed) return;
        const roots = new Map(sources.map((source) => [source.projectId, join(source.dataDir, '..', '..')]));
        const runs = new Map(sources.map((source) => [source.projectId, new Map(source.runs.map((run) => [run.id, run]))]));
        const context = cachedGoalPrContext(roots);
        const matches = reads.match(sources, runs);
        for (const goal of goals) {
          const match = matches.get(goal.id);
          if (!match) continue;
          const projection = project(goal, match, runs, context, (root, pr) => {
            const key = targetKey(root, pr);
            const target = targets.get(key) ?? { root, ...(pr ? { pr } : {}), managers: new Set<string>(), next: 0 };
            targets.set(key, target);
            target.managers.add(managerId);
            wanted.add(target);
            return target;
          });
          deps.store.observeRoutinePrs(managerId, goal.id, projection.checks, projection.aliases);
          if (manager && reads.ready(goal.id, runs)) announce(manager, goal, projection.items);
        }
      }
    }
    for (const [key, target] of targets) {
      if (!wanted.has(target)) target.managers.delete(managerId);
      if (!target.managers.size) targets.delete(key);
    }
  }

  async function probe(): Promise<void> {
    const now = Date.now();
    const due = [...targets.values()].filter((target) => target.next <= now);
    const first = due[0];
    if (!first) return;
    const { root, pr } = first;
    if (!pr) {
      const repo = await forge.resolve(root).catch(() => undefined);
      if (disposed) return;
      first.next = repo ? Infinity : Date.now() + UNAVAILABLE_RECHECK_MS;
      if (repo) repos.set(root, repo);
      const changed = first.failed !== !repo;
      first.failed = !repo;
      if (changed) {
        for (const managerId of first.managers) {
          pending.add(managerId);
          changedManagers.add(managerId);
        }
      }
      return;
    }

    // One bounded batch per cycle lets completed repositories publish their changes while
    // other repositories still wait to be probed.
    const key = repoKey(root, pr);
    const group = due.filter((target) => target.pr && repoKey(target.root, target.pr) === key);
    const batch = group.slice(0, FORGE_REF_STATUS_MAX);
    const answer = await forge.fetch(root, { prs: batch.map((target) => target.pr!.number) }, pr).catch(() => undefined);
    if (disposed) return;
    for (const target of batch) update(target, forge.read(root, target.pr!));
    if (!answer?.available) {
      // Offline or throttled: keep this repository's remaining chunks behind the same retry.
      for (const target of group.slice(batch.length)) update(target, undefined);
    }
  }

  async function cycle(): Promise<void> {
    running = true;
    try {
      const managers = new Map(deps.managers().map((manager) => [manager.id, manager]));
      const ids = [...pending];
      pending.clear();
      for (const id of ids) {
        if (disposed) return;
        try {
          await discover(id, managers);
          if (!disposed && !pending.has(id) && changedManagers.delete(id)) deps.emit(id);
        } catch {
          // A disappearing workspace or unreadable project must not block other goals.
        }
      }
      await probe();
    } finally {
      running = false;
      arm();
    }
  }

  return {
    project(goal: Goal, match: GoalRoutineMatch, runs: GoalRunsByProject, context: GoalPrContext) {
      schedule(goal.managerId);
      return project(goal, match, runs, context);
    },
    schedule,
    dispose() {
      disposed = true;
      off();
      if (timer !== undefined) clearTimeout(timer);
      targets.clear();
      pending.clear();
      changedManagers.clear();
    },
  };
}

export type GoalRoutineReconciler = ReturnType<typeof createGoalRoutineReconciler>;
