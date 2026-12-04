import { QUICK_TASKS_GOAL, type Goal, type Manager, type SayRouteInput, type SayRouteResponse, type SayTarget } from '@open-mercato/cezar-contract';

import { existingWorkInstruction, goalsNamed } from './existing-work.ts';

/** One workspace as the router sees it; `lastUsedAt` orders the "last used" fallback. */
export interface SayWorkspace {
  manager: Manager;
  goals: readonly Goal[];
  lastUsedAt: string;
}

type Choice = { workspace: SayWorkspace; goal?: Goal };

// Generic title words that would match half the goals (the prototype's `matchGoal` skip list, widened).
const COMMON = new Set(['keep', 'current', 'ship', 'make', 'with', 'from', 'that', 'this', 'into', 'over', 'more', 'less', 'some', 'when', 'what', 'goal', 'work', 'task', 'tasks', 'have', 'should', 'please']);
const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\s-]+/gu, ' ').split(/[\s-]+/).filter((word) => word.length >= 4 && !COMMON.has(word));
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mentions = (text: string, name: string) => name.trim().length > 1
  && new RegExp(`(?:^|[^\\p{L}\\p{N}])${escape(name.trim().toLowerCase()).replace(/[-_\s]+/g, '[-_\\s]+')}(?=$|[^\\p{L}\\p{N}])`, 'iu').test(text);

const routable = (goal: Goal) => goal.status === 'active' && goal.title !== QUICK_TASKS_GOAL.title;

function target({ workspace: { manager }, goal }: Choice): SayTarget {
  return {
    workspaceId: manager.id,
    workspaceName: manager.name.slice(0, 160),
    ...(goal ? { goalId: goal.id, goalTitle: goal.title } : {}),
    paused: manager.inactive !== undefined,
  };
}

/** The existing rules: a goal named in a directed follow-up, then a task a goal tracks. */
function ruleMatches(text: string, pool: readonly SayWorkspace[]): Choice[] {
  const instruction = existingWorkInstruction(text);
  if (!instruction) return [];
  const goals = pool.flatMap((workspace) => workspace.goals.filter(routable).map((goal) => ({ workspace, goal })));
  if (instruction.goalAddress) {
    const { matches } = goalsNamed(instruction.goalAddress, goals);
    if (matches.length) return matches;
  }
  const tasks = instruction.references.filter((ref) => ref.kind === 'task');
  if (tasks.length !== 1) return [];
  const [task] = tasks;
  return goals.filter(({ goal }) => goal.taskRefs.some((ref) => ref.projectId === task!.projectId && ref.runId === task!.runId));
}

function atMatches(text: string, pool: readonly SayWorkspace[]): SayWorkspace[] {
  const at = /(?:^|\s)@([\p{L}\p{N}_-]+)/u.exec(text)?.[1]?.toLowerCase();
  if (!at) return [];
  const exact = pool.filter(({ manager }) => manager.name.toLowerCase().replace(/\s+/g, '') === at);
  return exact.length ? exact : pool.filter(({ manager }) => manager.name.toLowerCase().replace(/\s+/g, '').startsWith(at) || manager.id.startsWith(at));
}

/** A workspace that names the project wins over one connected to every project. */
function projectMatches(text: string, pool: readonly SayWorkspace[], projectNames: ReadonlyMap<string, string>): SayWorkspace[] {
  const named = [...projectNames].filter(([id, name]) => mentions(text, id) || mentions(text, name)).map(([id]) => id);
  if (!named.length) return [];
  const listing = pool.filter(({ manager }) => manager.projects !== 'all' && manager.projects.some((id) => named.includes(id)));
  return listing.length ? listing : pool.filter(({ manager }) => manager.projects === 'all');
}

/** Words of an open goal's title in the text: the whole title, or at least two of its words. */
function goalMatches(text: string, pool: readonly SayWorkspace[]): Choice[] {
  const said = new Set(words(text));
  let best = 0;
  let picks: Choice[] = [];
  for (const workspace of pool) {
    for (const goal of workspace.goals.filter(routable)) {
      const titleWords = [...new Set(words(goal.title))];
      const hits = titleWords.filter((word) => said.has(word)).length;
      const score = mentions(text, goal.title) ? 100 + hits : hits;
      if (score < 2 || score < best) continue;
      if (score > best) picks = [];
      best = score;
      picks.push({ workspace, goal });
    }
  }
  return picks;
}

const recent = (a: SayWorkspace, b: SayWorkspace) => b.lastUsedAt.localeCompare(a.lastUsedAt);

/**
 * Where the composer's text goes, across every workspace: the existing rules, then `@name`, a
 * project the text names, an open goal's title words; else the workspace in view, else the last
 * one used. A tie or a fallback is a guess (`sure` false) offering one alternative. Reads only.
 */
export function routeSay(
  { text, currentWorkspaceId }: SayRouteInput,
  workspaces: readonly SayWorkspace[],
  projectNames: ReadonlyMap<string, string> = new Map(),
): SayRouteResponse {
  const pool = workspaces.filter(({ manager }) => !manager.closed).sort(recent);
  if (!pool.length) return { target: null, sure: true, alternative: null };
  const current = pool.find(({ manager }) => manager.id === currentWorkspaceId);

  // Ties go to the workspace in view, then to the one used last (the pool is newest first).
  const decide = (picks: readonly Choice[]): SayRouteResponse => {
    const ordered = [...picks].sort((a, b) => Number(b.workspace === current) - Number(a.workspace === current));
    const [first, second] = ordered;
    return { target: target(first!), sure: !second, alternative: second ? target(second) : null };
  };

  const ruled = ruleMatches(text, pool);
  if (ruled.length) return decide(ruled);
  const named = atMatches(text, pool);
  const scoped = named.length ? named : projectMatches(text, pool, projectNames);
  const goals = goalMatches(text, scoped.length ? scoped : pool);
  if (goals.length) return decide(goals);
  if (scoped.length) return decide(scoped.map((workspace) => ({ workspace })));

  // A guess: paused workspaces are left out unless in view or nothing else is left.
  const active = pool.filter(({ manager }) => !manager.inactive);
  const guess = current ?? active[0] ?? pool[0]!;
  const other = active.find((workspace) => workspace !== guess) ?? pool.find((workspace) => workspace !== guess);
  return { target: target({ workspace: guess }), sure: !other, alternative: other ? target({ workspace: other }) : null };
}
