import {
  groupGoalBranches,
  isReviewTask,
  type BranchSessionEntry,
  type BranchSessionRole,
  type BranchSessionState,
  type GoalBranchSessionsResponse,
  type GoalTaskEntry,
  type WorkspaceActivityFrame,
} from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { seedActivity, type ActivitySource } from '../server/workspace-activity.ts';

type ActivityEvent = WorkspaceActivityFrame['events'][number];

/** Extract the latest human-readable activity line from slim activity events. */
export function latestActivitySummary(events: readonly ActivityEvent[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (!event?.item) continue;
    const { kind, title, name, toolKind } = event.item;
    if (kind === 'tool' && toolKind !== 'plan') {
      const text = title?.trim() || name?.trim();
      if (text) return text;
    }
    if (event.type === 'item.started') {
      if (kind === 'reasoning') return 'Thinking';
      if (kind === 'message') return 'Writing';
    }
  }
  return undefined;
}

/**
 * Compute active working time across a run's steps (never `finishedAt - startedAt`, which
 * includes idle gaps between continuations).
 */
export function computeRunActiveTiming(run: Pick<RunRecord, 'status' | 'steps' | 'startedAt' | 'finishedAt' | 'createdAt'>): {
  activeMs: number;
  runningSince?: string;
  runs: number;
  startedAt?: string;
  lastFinishedAt?: string;
} {
  let activeMs = 0;
  let runningSince: string | undefined;
  let earliestStart: string | undefined;
  let latestFinish: string | undefined;
  let agentRunCount = 0;

  for (const step of run.steps) {
    if (step.kind === 'agent' && (step.iterations > 0 || step.startedAt)) {
      agentRunCount += 1;
    }
    if (!step.startedAt) continue;
    const startMs = Date.parse(step.startedAt);
    if (!Number.isFinite(startMs)) continue;
    if (!earliestStart || step.startedAt < earliestStart) earliestStart = step.startedAt;
    if (step.finishedAt) {
      const endMs = Date.parse(step.finishedAt);
      if (Number.isFinite(endMs) && endMs >= startMs) activeMs += endMs - startMs;
      if (!latestFinish || step.finishedAt > latestFinish) latestFinish = step.finishedAt;
    } else if ((run.status === 'running' || run.status === 'queued') && step.status === 'running') {
      runningSince = step.startedAt;
    }
  }

  const startedAt = earliestStart ?? run.startedAt ?? run.createdAt;
  const isLive = run.status === 'running' || run.status === 'queued';
  const lastFinishedAt = isLive ? undefined : latestFinish ?? run.finishedAt;
  // Fallback when an older run recorded no per-step timestamps.
  if (activeMs === 0 && !runningSince && startedAt && lastFinishedAt) {
    const startMs = Date.parse(startedAt);
    const endMs = Date.parse(lastFinishedAt);
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
      activeMs = endMs - startMs;
    }
  }
  if (isLive && !runningSince && startedAt) {
    runningSince = startedAt;
  }

  return {
    activeMs,
    ...(runningSince ? { runningSince } : {}),
    runs: Math.max(1, agentRunCount),
    ...(startedAt ? { startedAt } : {}),
    ...(lastFinishedAt ? { lastFinishedAt } : {}),
  };
}

function sessionStateOf(run: RunRecord, entry?: GoalTaskEntry): BranchSessionState {
  if (run.status === 'running' || run.status === 'queued') return 'running';
  if (run.idleClosedAt) return 'idle';
  if (run.status === 'failed' || entry?.taskState === 'failed') return 'failed';
  if (run.status === 'waiting' || entry?.taskState === 'waiting_on_you') return 'waiting';
  return 'done';
}

function sessionAccountOf(run: RunRecord): string | undefined {
  for (let i = run.steps.length - 1; i >= 0; i -= 1) {
    const profile = run.steps[i]?.profileId;
    if (profile) return profile;
  }
  return run.agentProfile;
}

function sessionModelOf(run: RunRecord): string | undefined {
  return run.actualModel ?? run.model ?? run.modelsUsed?.at(-1);
}

/** Collect every dispatched descendant of `seedIds` within `projectRuns`, excluding tasks owned by other goals. */
function dispatchedDescendants(
  projectId: string,
  seedIds: ReadonlySet<string>,
  projectRuns: ReadonlyMap<string, RunRecord> | undefined,
  otherGoalTasks?: ReadonlySet<string>,
): RunRecord[] {
  if (!projectRuns || seedIds.size === 0) return [];
  const included = new Set(seedIds);
  const children: RunRecord[] = [];
  let grew = true;
  while (grew) {
    grew = false;
    for (const run of projectRuns.values()) {
      if (included.has(run.id) || run.archived) continue;
      if (otherGoalTasks?.has(`${projectId}/${run.id}`)) continue;
      const parentId = run.dispatch?.parentRunId;
      const rootId = run.dispatch?.rootRunId;
      if ((parentId && included.has(parentId)) || (rootId && included.has(rootId))) {
        included.add(run.id);
        children.push(run);
        grew = true;
      }
    }
  }
  return children;
}

const ROLE_ORDER: Record<BranchSessionRole, number> = { main: 0, fix: 1, review: 2, child: 3 };

function runMatchesPr(run: RunRecord | undefined, prNumber: number): boolean {
  if (!run) return false;
  if (run.prNumber === prNumber) return true;
  if (run.prHead?.number === prNumber) return true;
  if (run.markerRefs?.pr === prNumber) return true;
  if (run.subject?.kind === 'pr' && run.subject.number === prNumber) return true;
  if (run.prRefs?.some((ref) => ref.number === prNumber)) return true;
  return false;
}

/**
 * Branch-level sessions projection: folds main, review, fix and dispatched child sessions for one
 * goal branch into a single response with summed active time, token/cache/cost totals, and a
 * seeded `currentActivity` summary for running sessions.
 */
export async function buildGoalBranchSessions(opts: {
  tasks: readonly GoalTaskEntry[];
  projectId: string;
  runId: string;
  runsByProject: ReadonlyMap<string, ReadonlyMap<string, RunRecord>>;
  otherGoalTasks?: ReadonlySet<string>;
  activityDataDir?: (projectId: string) => string | undefined;
}): Promise<GoalBranchSessionsResponse> {
  const { tasks, projectId, runId, runsByProject, otherGoalTasks, activityDataDir } = opts;
  const rows = groupGoalBranches(tasks);
  const targetKey = `${projectId}/${runId}`;
  const row = rows.find((entry) => entry.allTasks.some((t) => `${t.projectId}/${t.runId}` === targetKey));

  const mainTask = row?.task ?? tasks.find((t) => t.projectId === projectId && t.runId === runId);
  const directRun = runsByProject.get(projectId)?.get(runId);
  const baseEntries: GoalTaskEntry[] = row ? [...row.allTasks] : mainTask ? [mainTask] : [];
  const baseKeys = new Set(baseEntries.map((entry) => `${entry.projectId}/${entry.runId}`));

  // Include any other non-archived task in this goal tied to the same PR (for example a freshly
  // started review-pr task whose goal entry has not yet resolved prNumber, while its run record
  // already carries prNumber/prHead/subject). Strictly scoped to `tasks` of this goal.
  const branchPrNumber = mainTask?.prNumber
    ?? directRun?.prNumber
    ?? directRun?.prHead?.number
    ?? directRun?.markerRefs?.pr
    ?? (directRun?.subject?.kind === 'pr' ? directRun.subject.number : undefined);
  if (branchPrNumber !== undefined) {
    for (const candidate of tasks) {
      if (candidate.archived || candidate.projectId !== projectId) continue;
      const key = `${candidate.projectId}/${candidate.runId}`;
      if (baseKeys.has(key)) continue;
      const run = runsByProject.get(candidate.projectId)?.get(candidate.runId);
      if (candidate.prNumber === branchPrNumber || runMatchesPr(run, branchPrNumber)) {
        baseEntries.push(candidate);
        baseKeys.add(key);
      }
    }
  }
  const entryByKey = new Map(baseEntries.map((entry) => [`${entry.projectId}/${entry.runId}`, entry]));

  // Include dispatched descendants of any task on this branch.
  const seedIdsByProject = new Map<string, Set<string>>();
  for (const entry of baseEntries) {
    const set = seedIdsByProject.get(entry.projectId) ?? new Set<string>();
    set.add(entry.runId);
    seedIdsByProject.set(entry.projectId, set);
  }
  if (!seedIdsByProject.has(projectId)) {
    seedIdsByProject.set(projectId, new Set([runId]));
  }

  const runItems: Array<{ projectId: string; run: RunRecord; entry?: GoalTaskEntry }> = [];
  const seen = new Set<string>();
  const addRun = (pid: string, run: RunRecord) => {
    const key = `${pid}/${run.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    runItems.push({ projectId: pid, run, entry: entryByKey.get(key) });
  };

  for (const entry of baseEntries) {
    const run = runsByProject.get(entry.projectId)?.get(entry.runId);
    if (run) addRun(entry.projectId, run);
  }
  if (directRun) addRun(projectId, directRun);

  for (const [pid, seedIds] of seedIdsByProject) {
    const children = dispatchedDescendants(pid, seedIds, runsByProject.get(pid), otherGoalTasks);
    for (const child of children) addRun(pid, child);
  }

  const branchRunIds = new Set(runItems.map(({ projectId: pid, run }) => `${pid}/${run.id}`));

  // "Main" is the task that created the branch: the oldest top-level non-review task on it.
  // Later non-review tasks on the same branch are labeled "fix".
  let mainKey: string | undefined;
  let mainSortKey: readonly [string, string, string] | undefined;
  for (const { projectId: pid, run, entry } of runItems) {
    const key = `${pid}/${run.id}`;
    const parentId = run.dispatch?.parentRunId;
    if (parentId && branchRunIds.has(`${pid}/${parentId}`)) continue;
    const title = entry?.title ?? run.titleSummary ?? run.title;
    if (isReviewTask({ workflow: run.workflow, title })) continue;
    const createdAt = run.createdAt ?? run.startedAt ?? entry?.createdAt ?? '';
    const startedAt = computeRunActiveTiming(run).startedAt ?? run.startedAt ?? createdAt;
    const sortKey: readonly [string, string, string] = [createdAt, startedAt, key];
    if (
      mainSortKey === undefined ||
      sortKey[0] < mainSortKey[0] ||
      (sortKey[0] === mainSortKey[0] && (sortKey[1] < mainSortKey[1] || (sortKey[1] === mainSortKey[1] && sortKey[2] < mainSortKey[2])))
    ) {
      mainKey = key;
      mainSortKey = sortKey;
    }
  }

  const sessions: BranchSessionEntry[] = await Promise.all(
    runItems.map(async ({ projectId: pid, run, entry }) => {
      const key = `${pid}/${run.id}`;
      const parentId = run.dispatch?.parentRunId;
      const hasParentInBranch = Boolean(parentId && branchRunIds.has(`${pid}/${parentId}`));
      const title = entry?.title ?? run.titleSummary ?? run.title;
      const role: BranchSessionRole = hasParentInBranch
        ? 'child'
        : isReviewTask({ workflow: run.workflow, title })
          ? 'review'
          : key === mainKey
            ? 'main'
            : 'fix';
      const state = sessionStateOf(run, entry);
      const timing = computeRunActiveTiming(run);
      const model = sessionModelOf(run);
      const account = sessionAccountOf(run);
      const lastActivityAt = entry?.lastActivityAt ?? run.finishedAt ?? run.startedAt ?? run.createdAt;
      let currentActivity: string | undefined;
      if (state === 'running' && activityDataDir) {
        const dataDir = activityDataDir(pid);
        if (dataDir) {
          const seeded = await seedActivity({ dataDir } as ActivitySource, run.id).catch(() => [] as ActivityEvent[]);
          currentActivity = latestActivitySummary(seeded);
        }
      }
      const note = state === 'idle'
        ? 'Session closed after inactivity. Ask in goal chat to continue.'
        : undefined;
      return {
        projectId: pid,
        runId: run.id,
        role,
        ...(hasParentInBranch && parentId ? { parentRunId: parentId } : {}),
        title,
        state,
        ...(run.runner ? { runner: run.runner } : {}),
        ...(model ? { model } : {}),
        ...(account ? { account } : {}),
        ...(run.inputTokens !== undefined ? { inputTokens: run.inputTokens } : {}),
        ...(run.outputTokens !== undefined ? { outputTokens: run.outputTokens } : {}),
        ...(run.cacheReadTokens !== undefined ? { cacheReadTokens: run.cacheReadTokens } : {}),
        ...(run.cacheCreationTokens !== undefined ? { cacheCreationTokens: run.cacheCreationTokens } : {}),
        ...(run.costUsd !== undefined ? { costUsd: run.costUsd } : {}),
        activeMs: timing.activeMs,
        ...(timing.runningSince ? { runningSince: timing.runningSince } : {}),
        runs: timing.runs,
        ...(timing.startedAt ? { startedAt: timing.startedAt } : {}),
        ...(timing.lastFinishedAt ? { lastFinishedAt: timing.lastFinishedAt } : {}),
        lastActivityAt,
        ...(currentActivity ? { currentActivity } : {}),
        ...(state === 'failed' && run.error ? { error: run.error } : {}),
        ...(note ? { note } : {}),
      };
    }),
  );

  // Order: main first, then fixes/reviews chronologically, with children grouped right under their parent.
  const topLevel = sessions
    .filter((s) => !s.parentRunId)
    .sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || (a.startedAt ?? a.lastActivityAt).localeCompare(b.startedAt ?? b.lastActivityAt));
  const childrenByParent = new Map<string, BranchSessionEntry[]>();
  for (const s of sessions) {
    if (!s.parentRunId) continue;
    const pKey = `${s.projectId}/${s.parentRunId}`;
    const list = childrenByParent.get(pKey) ?? [];
    list.push(s);
    childrenByParent.set(pKey, list);
  }
  const ordered: BranchSessionEntry[] = [];
  const visit = (entry: BranchSessionEntry) => {
    ordered.push(entry);
    const kids = (childrenByParent.get(`${entry.projectId}/${entry.runId}`) ?? [])
      .sort((a, b) => (a.startedAt ?? a.lastActivityAt).localeCompare(b.startedAt ?? b.lastActivityAt));
    for (const kid of kids) visit(kid);
  };
  for (const entry of topLevel) visit(entry);

  let activeMs = 0;
  let inputTokens = 0;
  let hasInput = false;
  let outputTokens = 0;
  let hasOutput = false;
  let cacheReadTokens = 0;
  let hasCacheRead = false;
  let cacheCreationTokens = 0;
  let hasCacheCreation = false;
  let costUsd = 0;
  let hasCost = false;
  for (const s of ordered) {
    activeMs += s.activeMs;
    if (s.inputTokens !== undefined) { inputTokens += s.inputTokens; hasInput = true; }
    if (s.outputTokens !== undefined) { outputTokens += s.outputTokens; hasOutput = true; }
    if (s.cacheReadTokens !== undefined) { cacheReadTokens += s.cacheReadTokens; hasCacheRead = true; }
    if (s.cacheCreationTokens !== undefined) { cacheCreationTokens += s.cacheCreationTokens; hasCacheCreation = true; }
    if (s.costUsd !== undefined) { costUsd += s.costUsd; hasCost = true; }
  }

  return {
    ...(mainTask?.branch ?? directRun?.branch ? { branch: mainTask?.branch ?? directRun?.branch } : {}),
    ...(mainTask?.prNumber !== undefined ? { prNumber: mainTask.prNumber } : {}),
    ...(mainTask?.prUrl ? { prUrl: mainTask.prUrl } : {}),
    ...(mainTask?.prStatus ? { prStatus: mainTask.prStatus } : {}),
    sessions: ordered,
    totals: {
      activeMs,
      ...(hasInput ? { inputTokens } : {}),
      ...(hasOutput ? { outputTokens } : {}),
      ...(hasCacheRead ? { cacheReadTokens } : {}),
      ...(hasCacheCreation ? { cacheCreationTokens } : {}),
      ...(hasCost ? { costUsd } : {}),
    },
  };
}
