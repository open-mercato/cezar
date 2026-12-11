import { QUICK_TASKS_GOAL, type Goal, type Manager, type SayRouteInput, type SayRouteResponse, type SayTarget } from '@open-mercato/cezar-contract';

import { existingWorkInstruction, goalsNamed } from './existing-work.ts';
import { clearGoal, namesGoal } from './goal-match.ts';

/** One workspace as the router sees it; `lastUsedAt` orders the "last used" fallback. */
export interface SayWorkspace {
  manager: Manager;
  goals: readonly Goal[];
  lastUsedAt: string;
}

type Choice = { workspace: SayWorkspace; goal?: Goal; hit?: string };

// The route line's reason (prototype Variant A): what it goes as, then why, kept short.
const REASON_MAX = 200;
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const reasonOf = (choice: Choice | undefined, why: string, sure: boolean): string =>
  clip(`${choice?.goal ? 'as a message' : 'the workspace decides'} · ${sure ? '' : 'best guess: '}${why}`, REASON_MAX);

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
    if (matches.length) return matches.map((match) => ({ ...match, hit: `you named “${clip(match.goal.title, 60)}”` }));
  }
  const tasks = instruction.references.filter((ref) => ref.kind === 'task');
  if (tasks.length !== 1) return [];
  const [task] = tasks;
  return goals.filter(({ goal }) => goal.taskRefs.some((ref) => ref.projectId === task!.projectId && ref.runId === task!.runId))
    .map((match) => ({ ...match, hit: 'it tracks that task' }));
}

function atMatches(text: string, pool: readonly SayWorkspace[]): SayWorkspace[] {
  const at = /(?:^|\s)@([\p{L}\p{N}_-]+)/u.exec(text)?.[1]?.toLowerCase();
  if (!at) return [];
  const exact = pool.filter(({ manager }) => manager.name.toLowerCase().replace(/\s+/g, '') === at);
  return exact.length ? exact : pool.filter(({ manager }) => manager.name.toLowerCase().replace(/\s+/g, '').startsWith(at) || manager.id.startsWith(at));
}

/** A workspace that names the project wins over one connected to every project. `name`: the first project named. */
function projectMatches(text: string, pool: readonly SayWorkspace[], projectNames: ReadonlyMap<string, string>): { workspaces: SayWorkspace[]; name?: string } {
  const named = [...projectNames].filter(([id, name]) => mentions(text, id) || mentions(text, name));
  if (!named.length) return { workspaces: [] };
  const ids = named.map(([id]) => id);
  const listing = pool.filter(({ manager }) => manager.projects !== 'all' && manager.projects.some((id) => ids.includes(id)));
  const [id, name] = named[0]!;
  return { workspaces: listing.length ? listing : pool.filter(({ manager }) => manager.projects === 'all'), name: mentions(text, name) ? name : id };
}

/** Each workspace's goal the text clearly means (goal-match.ts), never a goal of another workspace. */
function clearGoals(text: string, workspaces: readonly SayWorkspace[]): Choice[] {
  return workspaces.flatMap((workspace) => {
    const goal = clearGoal(text, workspace.goals.filter(routable));
    return goal ? [{ workspace, goal, hit: `matches “${clip(goal.title, 60)}”` }] : [];
  });
}

/** Goals whose whole title the text says, in any workspace: only when none is in view. */
function namedGoals(text: string, pool: readonly SayWorkspace[]): Choice[] {
  return pool.flatMap((workspace) => workspace.goals.filter((goal) => routable(goal) && namesGoal(text, goal.title))
    .map((goal) => ({ workspace, goal, hit: `names “${clip(goal.title, 60)}”` })));
}

const recent = (a: SayWorkspace, b: SayWorkspace) => b.lastUsedAt.localeCompare(a.lastUsedAt);

/**
 * Where the composer's text goes: the existing rules, then `@name`, a project the text names; else
 * the workspace in view, else the last one used. A goal is picked only inside that workspace and
 * only on a clear match (goal-match.ts); with no workspace in view, a goal whose whole title the
 * text says may pick its workspace. A tie or a fallback is a guess (`sure` false) offering one
 * alternative. Reads only.
 */
export function routeSay(
  { text, currentWorkspaceId }: SayRouteInput,
  workspaces: readonly SayWorkspace[],
  projectNames: ReadonlyMap<string, string> = new Map(),
): SayRouteResponse {
  const pool = workspaces.filter(({ manager }) => !manager.closed).sort(recent);
  if (!pool.length) return { target: null, sure: true, alternative: null, reason: 'a new workspace for the repository cezar runs in' };
  const current = pool.find(({ manager }) => manager.id === currentWorkspaceId);

  // Ties go to the workspace in view, then to the one used last (the pool is newest first).
  const decide = (picks: readonly Choice[], why?: string): SayRouteResponse => {
    const ordered = [...picks].sort((a, b) => Number(b.workspace === current) - Number(a.workspace === current));
    const [first, second] = ordered;
    return { target: target(first!), sure: !second, alternative: second ? target(second) : null, reason: reasonOf(first, first!.hit ?? why ?? 'it fits', !second) };
  };

  const ruled = ruleMatches(text, pool);
  const ruledHere = current ? ruled.filter((choice) => choice.workspace === current) : ruled;
  if (ruledHere.length) return decide(ruledHere);
  // A goal named in another workspace: the workspace in view asks before passing it on (canRouteToGoal's card).
  if (ruled.length) return decide([{ workspace: current!, hit: `${ruled[0]!.hit ?? 'you named a goal'} in ${clip(ruled[0]!.workspace.manager.name, 40)}: it asks first` }]);
  const at = atMatches(text, pool);
  const project = at.length ? undefined : projectMatches(text, pool, projectNames);
  const scoped = at.length ? at : project!.workspaces;
  const scopeWhy = at.length ? `you wrote @${clip(/(?:^|\s)@([\p{L}\p{N}_-]+)/u.exec(text)?.[1] ?? '', 40)}` : project?.name ? `mentions ${clip(project.name, 60)}` : undefined;
  if (scoped.length) {
    const goals = clearGoals(text, scoped);
    return goals.length ? decide(goals) : decide(scoped.map((workspace) => ({ workspace })), scopeWhy);
  }
  if (current) {
    const [goal] = clearGoals(text, [current]);
    if (goal) return decide([goal]);
  } else {
    const named = namedGoals(text, pool);
    if (named.length) return decide(named);
  }

  // A guess: paused workspaces are left out unless in view or nothing else is left.
  const active = pool.filter(({ manager }) => !manager.inactive);
  const guess = current ?? active[0] ?? pool[0]!;
  const other = active.find((workspace) => workspace !== guess) ?? pool.find((workspace) => workspace !== guess);
  const why = current ? 'the workspace you are in' : other ? 'the last workspace you used' : 'your only workspace';
  const [goal] = current ? [] : clearGoals(text, [guess]);
  return { target: target(goal ?? { workspace: guess }), sure: !other, alternative: other ? target({ workspace: other }) : null, reason: reasonOf(goal, goal?.hit ? `${goal.hit} in ${why}` : why, !other) };
}
