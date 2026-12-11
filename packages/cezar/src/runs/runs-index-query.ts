import type {
  RunIndexEntry,
  RunsIndexCounts,
  RunsIndexQuery,
  RunsIndexTab,
  TaskState,
} from '@open-mercato/cezar-contract';
import { compareIsoDesc } from './run-index.ts';

export interface GoalPlaceSource {
  id: string;
  title: string;
  color?: string | undefined;
  taskRefs: ReadonlyArray<{ projectId: string; runId: string }>;
}

export interface ManagerPlaceSource {
  id: string;
  name: string;
  projects: 'all' | readonly string[];
  followedTasks?: readonly string[] | undefined;
  closed?: unknown;
}

export interface RunPlacement {
  goal?: { id: string; title: string; color?: string };
  workspace?: { id: string; name: string };
}

export interface TaskPlaceLookup {
  resolve(projectId: string, runId: string, rootRunId?: string): RunPlacement;
}

const taskKey = (projectId: string, runId: string) => `${projectId}/${runId}`;

/**
 * Builds the reverse lookup from `(projectId, runId)` to its goal and workspace.
 * Precedence mirrors `placeTasks()` in the cockpit:
 *  1. Goal `taskRefs` link (direct run id, then `dispatch.rootRunId` so dispatched children inherit their root's goal)
 *  2. Manager `followedTasks`
 *  3. Smallest workspace whose `projects` covers `projectId`
 */
export function buildTaskPlaceLookup(
  managers: readonly ManagerPlaceSource[],
  goalsByManager: ReadonlyMap<string, readonly GoalPlaceSource[]>,
): TaskPlaceLookup {
  const byGoal = new Map<string, { goal: { id: string; title: string; color?: string }; workspace: { id: string; name: string } }>();
  const byFollow = new Map<string, { id: string; name: string }>();

  for (const manager of managers) {
    const workspace = { id: manager.id, name: manager.name };
    for (const goal of goalsByManager.get(manager.id) ?? []) {
      const goalInfo = {
        id: goal.id,
        title: goal.title,
        ...(goal.color ? { color: goal.color } : {}),
      };
      for (const ref of goal.taskRefs) {
        const key = taskKey(ref.projectId, ref.runId);
        if (!byGoal.has(key)) byGoal.set(key, { goal: goalInfo, workspace });
      }
    }
    for (const key of manager.followedTasks ?? []) {
      if (!byFollow.has(key)) byFollow.set(key, workspace);
    }
  }

  const coverage = (manager: ManagerPlaceSource, projectId: string): number | undefined => {
    if (manager.projects === 'all') return Number.MAX_SAFE_INTEGER;
    return manager.projects.includes(projectId) ? manager.projects.length : undefined;
  };

  const projectFallback = new Map<string, { id: string; name: string } | undefined>();
  const resolveByProject = (projectId: string): { id: string; name: string } | undefined => {
    if (projectFallback.has(projectId)) return projectFallback.get(projectId);
    let best: { workspace: { id: string; name: string }; size: number; closed: boolean } | undefined;
    for (const manager of managers) {
      const size = coverage(manager, projectId);
      if (size === undefined) continue;
      const closed = Boolean(manager.closed);
      if (
        best === undefined ||
        (best.closed && !closed) ||
        (best.closed === closed && size < best.size)
      ) {
        best = { workspace: { id: manager.id, name: manager.name }, size, closed };
      }
    }
    const found = best?.workspace;
    projectFallback.set(projectId, found);
    return found;
  };

  return {
    resolve(projectId: string, runId: string, rootRunId?: string): RunPlacement {
      const key = taskKey(projectId, runId);
      const directGoal = byGoal.get(key);
      if (directGoal) return directGoal;
      if (rootRunId && rootRunId !== runId) {
        const rootGoal = byGoal.get(taskKey(projectId, rootRunId));
        if (rootGoal) return rootGoal;
      }
      const followed = byFollow.get(key) ?? (rootRunId ? byFollow.get(taskKey(projectId, rootRunId)) : undefined);
      if (followed) return { workspace: followed };
      const fallback = resolveByProject(projectId);
      return fallback ? { workspace: fallback } : {};
    },
  };
}

function parseCsvSet(value: string | undefined): Set<string> | null {
  if (!value) return null;
  const parts = value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts.length > 0 ? new Set(parts) : null;
}

export function isPagedRunsIndexQuery(query: RunsIndexQuery): boolean {
  return (
    query.paged === '1' ||
    query.limit !== undefined ||
    query.before !== undefined ||
    query.state !== undefined ||
    query.goal !== undefined ||
    query.project !== undefined ||
    query.workspace !== undefined ||
    query.q !== undefined ||
    query.archived !== undefined
  );
}

function primaryPrNumber(run: RunIndexEntry): number | undefined {
  if (run.prRefs && run.prRefs.length > 0) return run.prRefs[0]!.number;
  if (run.markerRefs?.pr !== undefined) return run.markerRefs.pr;
  if (run.prNumber !== undefined) return run.prNumber;
  if (run.pullRequestUrl) {
    const match = /\/pull\/(\d+)\/?$/.exec(run.pullRequestUrl);
    if (match?.[1]) return Number(match[1]);
  }
  return undefined;
}

export function isCodeChangeEntry(run: RunIndexEntry): boolean {
  if (primaryPrNumber(run) !== undefined) return true;
  if (run.branch && run.diffStat && (run.diffStat.files > 0 || run.diffStat.adds > 0 || run.diffStat.dels > 0)) {
    return true;
  }
  return false;
}

function effectiveTaskState(run: RunIndexEntry): TaskState {
  if (run.taskState) return run.taskState;
  switch (run.status) {
    case 'queued':
      return 'queued';
    case 'running':
      return 'in_progress';
    case 'waiting':
      return 'waiting_on_you';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'done';
  }
}

function matchesTabState(run: RunIndexEntry, tab: Exclude<RunsIndexTab, 'code'>): boolean {
  if (tab === 'all') return true;
  const state = effectiveTaskState(run);
  if (tab === 'needs') return state === 'waiting_on_you' || state === 'failed';
  if (tab === 'running') return state === 'in_progress';
  if (tab === 'queued') return state === 'queued';
  if (tab === 'failed') return state === 'failed';
  return true;
}

function matchesSearch(run: RunIndexEntry, q: string, projectNames: ReadonlyMap<string, string>): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  const bare = needle.replace(/^#/, '');
  const prNum = primaryPrNumber(run);
  const fields: Array<string | undefined> = [
    run.titleSummary,
    run.title,
    run.goal?.title,
    run.workspace?.name,
    projectNames.get(run.projectId),
    run.projectId,
    run.branch,
    prNum !== undefined ? `#${prNum} ${prNum}` : undefined,
  ];
  return fields.some((field) => field !== undefined && field.toLowerCase().includes(bare));
}

function parseCursor(before: string | undefined): { at: string; key: string } | null {
  if (!before) return null;
  const comma = before.indexOf(',');
  if (comma <= 0 || comma >= before.length - 1) return null;
  return { at: before.slice(0, comma), key: before.slice(comma + 1) };
}

function compareItemDesc(aAt: string, aKey: string, bAt: string, bKey: string): number {
  const byTime = compareIsoDesc(aAt, bAt);
  if (byTime !== 0) return byTime;
  return bKey.localeCompare(aKey);
}

interface TreeNode {
  run: RunIndexEntry;
  key: string;
  children: RunIndexEntry[];
  lastAt: string;
}

export interface PagedRunsIndexResult {
  runs: RunIndexEntry[];
  counts: RunsIndexCounts;
  nextCursor: string | null;
  hasMore: boolean;
}

const DEFAULT_PAGE_LIMIT = 40;
const MAX_PAGE_LIMIT = 200;

/**
 * Filters, counts, and cursor-pages the cross-project run index for the global All tasks view.
 * Top-level rows are paged by their effective `lastActivityAt` (max of parent and children);
 * children of every paged parent are included in `runs` so dispatch trees expand in place.
 */
export function queryRunsIndex(
  allRuns: readonly RunIndexEntry[],
  query: RunsIndexQuery,
  projectNames: ReadonlyMap<string, string>,
): PagedRunsIndexResult {
  const includeArchived = query.archived === '1';
  const workspaces = parseCsvSet(query.workspace);
  const goals = parseCsvSet(query.goal);
  const projects = parseCsvSet(query.project);
  const q = (query.q ?? '').trim();
  const tab: RunsIndexTab = query.state ?? 'all';
  const rawLimit = query.limit ? Number(query.limit) : DEFAULT_PAGE_LIMIT;
  const limit = Math.max(1, Math.min(MAX_PAGE_LIMIT, Number.isFinite(rawLimit) ? rawLimit : DEFAULT_PAGE_LIMIT));
  const cursor = parseCursor(query.before);

  const scoped = allRuns.filter((run) => {
    if (!includeArchived && run.archived) return false;
    if (workspaces && (!run.workspace || !workspaces.has(run.workspace.id))) return false;
    if (projects && !projects.has(run.projectId)) return false;
    if (goals) {
      const goalKey = run.goal?.id ?? 'none';
      if (!goals.has(goalKey)) return false;
    }
    return true;
  });

  // Build parent → children map within the scoped set.
  const byKey = new Map<string, RunIndexEntry>();
  for (const run of scoped) byKey.set(taskKey(run.projectId, run.id), run);

  // Every descendant hangs off its TOP-LEVEL ancestor, so grandchildren ride along with the tree.
  const topAncestorKey = (run: RunIndexEntry): string | undefined => {
    let current = run;
    let found: string | undefined;
    const seen = new Set<string>();
    for (;;) {
      const parentId = current.dispatch?.parentRunId;
      const parentKey = parentId ? taskKey(current.projectId, parentId) : undefined;
      const parent = parentKey ? byKey.get(parentKey) : undefined;
      if (!parent || seen.has(parentKey!)) return found;
      seen.add(parentKey!);
      found = parentKey;
      current = parent;
    }
  };
  const childrenByParent = new Map<string, RunIndexEntry[]>();
  const topLevel: RunIndexEntry[] = [];
  for (const run of scoped) {
    const parentKey = topAncestorKey(run);
    if (parentKey) {
      let list = childrenByParent.get(parentKey);
      if (!list) {
        list = [];
        childrenByParent.set(parentKey, list);
      }
      list.push(run);
    } else {
      topLevel.push(run);
    }
  }

  const allNodes: TreeNode[] = topLevel.map((run) => {
    const key = taskKey(run.projectId, run.id);
    const children = (childrenByParent.get(key) ?? []).sort((a, b) => compareIsoDesc(b.lastActivityAt, a.lastActivityAt));
    let lastAt = run.lastActivityAt;
    for (const child of children) {
      if (compareIsoDesc(child.lastActivityAt, lastAt) < 0) lastAt = child.lastActivityAt;
    }
    return { run, key, children, lastAt };
  });

  const filterNodesForTab = (t: Exclude<RunsIndexTab, 'code'>): TreeNode[] =>
    allNodes.filter((node) => {
      const selfHit = matchesTabState(node.run, t) && matchesSearch(node.run, q, projectNames);
      if (selfHit) return true;
      return node.children.some((child) => matchesTabState(child, t) && matchesSearch(child, q, projectNames));
    });

  // Code changes rows: one row per unique PR (by projectId + prNumber) or branch with changes.
  const codeCandidates = scoped
    .filter((run) => isCodeChangeEntry(run) && matchesSearch(run, q, projectNames))
    .sort((a, b) => compareItemDesc(a.lastActivityAt, taskKey(a.projectId, a.id), b.lastActivityAt, taskKey(b.projectId, b.id)));
  const seenPrKeys = new Set<string>();
  const codeItems: RunIndexEntry[] = [];
  for (const run of codeCandidates) {
    const prNum = primaryPrNumber(run);
    if (prNum !== undefined) {
      const prKey = `${run.projectId}#${prNum}`;
      if (seenPrKeys.has(prKey)) continue;
      seenPrKeys.add(prKey);
    }
    codeItems.push(run);
  }

  const counts: RunsIndexCounts = {
    all: filterNodesForTab('all').length,
    needs: filterNodesForTab('needs').length,
    running: filterNodesForTab('running').length,
    queued: filterNodesForTab('queued').length,
    failed: filterNodesForTab('failed').length,
    code: codeItems.length,
  };

  if (tab === 'code') {
    const afterCursor = cursor
      ? codeItems.filter((run) => compareItemDesc(run.lastActivityAt, taskKey(run.projectId, run.id), cursor.at, cursor.key) > 0)
      : codeItems;
    const page = afterCursor.slice(0, limit);
    const hasMore = afterCursor.length > limit;
    const last = page.at(-1);
    const nextCursor = hasMore && last ? `${last.lastActivityAt},${taskKey(last.projectId, last.id)}` : null;
    return { runs: page, counts, nextCursor, hasMore };
  }

  const matchingNodes = filterNodesForTab(tab).sort((a, b) => compareItemDesc(a.lastAt, a.key, b.lastAt, b.key));
  const afterCursor = cursor
    ? matchingNodes.filter((node) => compareItemDesc(node.lastAt, node.key, cursor.at, cursor.key) > 0)
    : matchingNodes;
  const pageNodes = afterCursor.slice(0, limit);
  const hasMore = afterCursor.length > limit;
  const lastNode = pageNodes.at(-1);
  const nextCursor = hasMore && lastNode ? `${lastNode.lastAt},${lastNode.key}` : null;

  const runs: RunIndexEntry[] = [];
  for (const node of pageNodes) {
    runs.push(node.run);
    for (const child of node.children) runs.push(child);
  }

  return { runs, counts, nextCursor, hasMore };
}
