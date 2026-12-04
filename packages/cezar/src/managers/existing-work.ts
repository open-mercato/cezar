import { managerAccessOf, type Goal, type Manager, type ManagerMessage } from '@open-mercato/cezar-contract';

import type { RunRecord } from '../runs/store.ts';
import { prTie, type ManagerProjectSource } from './snapshot.ts';
import { QUICK_TASKS_TITLE } from './workspace-chat-proposal.ts';

const INSTRUCTION = /^(?:(?:please|kindly)\s+)?(?:fix|resolve|address|rebase|continue|resume|retry|rerun|re-run|review|re-review|autofix|update|change|implement|finish|complete|repair|investigate|check|take|send|tell|have|ask|add|remove|keep|switch|use|apply|bump|rename|revert|backport|upgrade)\b/i;
const IMPLICIT_QUESTION = /^(?:(?:please|kindly)\s+)?(?:(?:tell|show|give)\s+me\b|(?:check|ask)\s+(?:if|whether|how|why|what|when|who|where)\b)/i;
const PR_CONTEXT = /\b(?:pull request|pr)\s*#?\s*(\d+)\b|^(?:(?:please|kindly)\s+)?(?:fix|resolve|autofix|rebase|continue|resume|retry|review|re-review)\s+#?(\d+)(?=[.!]?$)|\bconflicts?\s+(?:in|on|for|with)\s+#?(\d+)\b|\b(?:on|in|for|with|to|of)\s+#(\d+)\b/gi;
const NOT_PR = /\b(?:issue|ticket|error|line|port|version|build|step|item|test|row|column|case|code|status)\s*$/i;
const TASK_MARKER = /\[\[task:([a-z0-9][a-z0-9._-]{0,199})\/([a-z0-9][a-z0-9_-]{0,199})\]\]/gi;
const PR_MARKER = /\[\[pr:(?:([a-z0-9][a-z0-9._-]{0,199})\/)?#?(\d+)\]\]/gi;
const SCOPED_ID = /(?:^|[\s(])([a-z0-9][a-z0-9._-]{0,199})\/([a-f0-9]{8}(?:-[a-f0-9-]{1,28})?)(?=$|[\s,.:;!?])/gi;
const QUOTED = /"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’|(?:^|\s)'[^'\n]+'|`[^`\n]*`/g;
const PR_FIX = /\b(?:fix(?:es|ed|ing)?|address(?:es|ed|ing)?\s+(?:review|findings|comments)|follow-?up|rebase(?:d|s|ing)?|resolve\s+conflicts?|autofix)\b/i;
const PR_REVIEW = /\b(?:re-?)?review(?:s|ed|ing)?\b/i;
const GOAL_ADDRESS = /^(?:(?:please|kindly)\s+)?(?:for|on|about|follow up (?:on|for)|(?:pass|send|forward|route)\s+(?:this|it|the following)\s+to)\s+((?:(?:the\s+)?goal\s+)?(?:"[^"]+"|“[^”]+”|'[^']+'|‘[^’]+’|`[^`]+`)\s*|.+?)(?:[,:]\s*|\s[–—]\s+)(.+)$/i;
const GOAL_PREFIX = /^(?:the\s+)?goal\s+/i;
const NEW_GOAL = /^(?:(?:please|kindly|also|then)\s+)*(?:start|create|make|open|set up|add|track)\s+(?:(?:a|an|another)\s+)?(?:(?:new|separate)\s+)?goal\b/i;
const TITLE_QUOTES = /^(?:"(.+)"|“(.+)”|'(.+)'|‘(.+)’|`(.+)`)$/;

const safeNumber = (raw: string) => {
  const number = Number(raw);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
};

type Reference =
  | { kind: 'task'; projectId: string; runId: string }
  | { kind: 'pr'; projectId?: string; number: number; explicit: boolean };
export interface WorkInstruction {
  line: string;
  references: Reference[];
  goalAddress?: string;
  taskCommand: boolean;
}

/** Only an imperative or a directed follow-up in the user's own first line enters this path. */
export function existingWorkInstruction(text: string): WorkInstruction | undefined {
  const first = text.trim().split(/\r?\n/, 1)[0] ?? '';
  const line = first.replace(QUOTED, ' ');
  const command = line.replace(/^\[\[(?:pr|task):[^\]\n]+\]\]\s*:?\s*/i, '');
  const taskCommand = INSTRUCTION.test(command) && !IMPLICIT_QUESTION.test(command) && !/^\S+:\s/.test(command);
  const address = GOAL_ADDRESS.exec(first);
  const body = address?.[2];
  const goalAddress = body && !NEW_GOAL.test(body) ? address?.[1] : undefined;
  const followUp = goalAddress ? body?.replace(QUOTED, ' ') : undefined;
  if ((!taskCommand && !goalAddress) || (followUp ?? line).includes('?')) return undefined;
  const refs = new Map<string, Reference>();
  const addPr = (raw: string, explicit: boolean, projectId?: string) => {
    const number = safeNumber(raw);
    if (number === undefined) return;
    refs.set(`pr:${projectId ?? ''}/${number}`, { kind: 'pr', number, explicit, ...(projectId ? { projectId } : {}) });
  };
  // Only the request body supplies PR numbers in a contextual heading like "For Review PR 123, …".
  const referenceLine = !taskCommand && followUp !== undefined ? followUp : line;
  const withoutMarkers = referenceLine.replace(TASK_MARKER, (_match, projectId: string, runId: string) => {
    refs.set(`task:${projectId}/${runId}`, { kind: 'task', projectId, runId });
    return ' ';
  }).replace(PR_MARKER, (_match, projectId: string | undefined, number: string) => {
    addPr(number, true, projectId);
    return ' ';
  });
  const forPr = withoutMarkers.replace(SCOPED_ID, (_match, projectId: string, runId: string) => {
    refs.set(`task:${projectId}/${runId}`, { kind: 'task', projectId, runId });
    return ' ';
  });
  for (const match of forPr.matchAll(PR_CONTEXT)) {
    if (NOT_PR.test(forPr.slice(0, match.index))) continue;
    const raw = match[1] ?? match[2] ?? match[3] ?? match[4];
    if (!raw || /^[\d./-]/.test(forPr.slice(match.index + match[0].length).replace(/^\.(?=\s|$)/, ''))) continue;
    if ([...refs.values()].some((ref) => ref.kind === 'pr' && ref.number === Number(raw))) continue;
    addPr(raw, match[1] !== undefined || match[3] !== undefined);
  }
  return { line: forPr, references: [...refs.values()], taskCommand, ...(goalAddress ? { goalAddress } : {}) };
}

export interface WorkGoal {
  manager: Manager;
  goal: Goal;
}
interface WorkTarget {
  workspaceId: string;
  goalId: string;
  projectId: string;
}
export interface WorkOwner extends WorkTarget {
  runId: string;
  title: string;
  goalTitle: string;
}
type WorkReply = Extract<ManagerMessage, { kind: 'assistant' }>;
export type WorkRoutingChoice = NonNullable<WorkReply['workRouting']>['choices'][number];
type WorkChoice = WorkRoutingChoice & { description: string };
export type WorkResolution =
  | { owner: WorkOwner }
  | { text: string; choices?: WorkChoice[] };

export interface WorkPr {
  headRef?: string;
  state: 'open' | 'closed' | 'merged';
}

export function isReviewRun(run: RunRecord): boolean {
  if (/review/i.test(run.workflow) || run.dispatch?.kind === 'review') return true;
  const label = run.titleSummary ?? run.title;
  return PR_REVIEW.test(label) && !PR_FIX.test(label);
}

const canMessage = (manager: Manager, projectId: string, run: RunRecord) =>
  managerAccessOf(manager, projectId) === 'write' || run.enforceReadOnly === true;

export function goalTracks(goal: Goal, projectId: string, run: RunRecord): boolean {
  return goal.taskRefs.some((ref) => ref.projectId === projectId && (ref.runId === run.id || ref.runId === run.dispatch?.rootRunId));
}

export function goalProjectMatches(goal: Goal, projectId: string): boolean {
  return goal.projects?.length
    ? goal.projects.includes(projectId)
    : goal.taskRefs.some((ref) => ref.projectId === projectId);
}

function ownersFor(origin: Manager, goals: readonly WorkGoal[], projectId: string, run: RunRecord): WorkOwner[] {
  const linked = goals.filter(({ manager, goal }) => goalTracks(goal, projectId, run)
    && (manager.projects === 'all' || manager.projects.includes(projectId))
    && canMessage(manager, projectId, run));
  const preferred = linked.find(({ manager }) => manager.id === run.startedByManager?.id)
    ?? linked.find(({ manager }) => manager.id === origin.id);
  return (preferred ? [preferred] : linked).map(({ manager, goal }) => ({
    workspaceId: manager.id, goalId: goal.id, projectId, runId: run.id,
    title: run.titleSummary ?? run.title, goalTitle: goal.title,
  }));
}

const ownerChoice = (owner: WorkOwner, index: number): WorkChoice => ({
  ...owner,
  label: `${index + 1}. Send to ${owner.title}`.slice(0, 60),
  description: `${owner.title.slice(0, 100)} in ${owner.goalTitle.slice(0, 80)} (${owner.projectId}, ${owner.runId.slice(0, 8)})`.slice(0, 280),
});

const normalize = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const normalizeGoalTitle = (text: string) => text.normalize().trim().replace(/\s+/g, ' ').toLowerCase();

export function canRouteToGoal(origin: Manager, { manager, goal }: WorkGoal): boolean {
  if (origin.inactive || origin.closed || manager.inactive || manager.closed || goal.status !== 'active' || goal.title === QUICK_TASKS_TITLE) return false;
  if (manager.id === origin.id) return true;
  // The receiving chat runs with its workspace's projects and permissions.
  if (manager.projects === 'all' && (origin.projects !== 'all' || (origin.access === 'read' && manager.access !== 'read'))) return false;
  const projects = manager.projects === 'all'
    ? new Set([...Object.keys(manager.projectAccess ?? {}), ...Object.keys(origin.projectAccess ?? {})])
    : manager.projects;
  return [...projects].every((id) => (origin.projects === 'all' || origin.projects.includes(id))
    && (managerAccessOf(origin, id) === 'write' || managerAccessOf(manager, id) === 'read'));
}

/** Goals whose title the address names; `explicit` when it said "goal …", so no match is still an answer. */
export function goalsNamed<T extends { goal: Goal }>(rawAddress: string, goals: readonly T[]): { matches: T[]; explicit: boolean } {
  const address = rawAddress.trim();
  const titleOf = (value: string) => normalizeGoalTitle(value.trim().replace(TITLE_QUOTES, '$1$2$3$4$5'));
  const exact = titleOf(address);
  const explicit = GOAL_PREFIX.test(address);
  const target = titleOf(address.replace(GOAL_PREFIX, ''));
  const named = goals.filter(({ goal }) => normalizeGoalTitle(goal.title) === exact);
  return { matches: named.length || !explicit ? named : goals.filter(({ goal }) => normalizeGoalTitle(goal.title) === target), explicit };
}

function resolveNamedGoal(rawAddress: string, origin: Manager, goals: readonly WorkGoal[]): WorkResolution | undefined {
  const { matches, explicit } = goalsNamed(rawAddress, goals);
  if (!matches.length && !explicit) return undefined;
  const available = matches.filter((match) => canRouteToGoal(origin, match));
  const first = available[0];
  if (!first) return { text: 'I couldn’t find an active goal I can pass this to. Check the goal name and workspace.' };
  const choices = available.map(({ manager, goal }, index): WorkChoice => ({
    kind: 'goal',
    workspaceId: manager.id,
    goalId: goal.id,
    label: available.length === 1 ? 'Pass it on' : `${index + 1}. ${goal.title}`.slice(0, 60),
    description: available.length === 1
      ? `Send it to “${goal.title}” in ${manager.name}.`.slice(0, 280)
      : [manager.name.slice(0, 100), goal.id, goal.purpose].filter(Boolean).join(' · ').slice(0, 280),
  }));
  const workspace = first.manager.id === origin.id ? '' : ` in ${first.manager.name}`;
  return {
    text: available.length === 1 ? `Pass this to “${first.goal.title}”${workspace}?` : 'Which goal should get this follow-up?',
    choices,
  };
}

export async function resolveExistingWork(
  instruction: WorkInstruction,
  origin: Manager,
  currentGoal: Goal | undefined,
  loadSources: () => Promise<readonly ManagerProjectSource[]>,
  goalScopes: readonly WorkGoal[],
  pullRequest: (source: ManagerProjectSource, number: number) => Promise<WorkPr | undefined>,
): Promise<WorkResolution | undefined> {
  const { references, line, goalAddress, taskCommand } = instruction;
  const tasks = references.filter((ref) => ref.kind === 'task');
  const addressed = tasks.length > 0 ? tasks : references;
  if (addressed.length > 1) return { text: 'Which work should get this instruction? Send one task or pull request reference at a time.' };
  const ref = addressed[0];
  const named = !currentGoal && goalAddress ? resolveNamedGoal(goalAddress, origin, goalScopes) : undefined;
  if (!ref && (named || !taskCommand)) return named;
  const goals = goalScopes.filter(({ manager }) => manager.id === origin.id || (!manager.inactive && !manager.closed));
  const scoped = (await loadSources()).filter((source) => source.available && (!ref?.projectId || ref.projectId === source.id));
  const candidates = scoped.map((source) => ({ source, runs: source.runs().filter((run) => !run.archived) }));
  if (ref?.kind === 'pr') {
    const results = await Promise.all(candidates.map(async ({ source, runs }) => {
      const pr = await pullRequest(source, ref.number).catch(() => undefined);
      const head = pr?.headRef ?? runs.find((run) => run.prHead?.number === ref.number)?.prHead?.headRef;
      const tied = runs.flatMap((run) => {
        const tier = prTie(run, ref.number) ?? (run.prNumber === ref.number ? 2 : undefined);
        const onHead = Boolean(head && (run.worktree !== false || tier !== undefined) && run.branch?.replace(/^refs\/heads\//, '') === head);
        return onHead || tier !== undefined ? [{ run, rank: onHead ? -1 : tier ?? 2 }] : [];
      });
      return { source, pr, tied };
    }));
    const projects = results.filter(({ pr, tied }) => pr !== undefined || tied.length > 0);
    if (!projects.length && !ref.explicit) return named;
    const owners = projects.flatMap(({ source, tied }) => {
      const writable = tied.filter(({ run }) => canMessage(origin, source.id, run));
      const fixes = writable.filter(({ run }) => !isReviewRun(run));
      const eligible = fixes.length > 0 ? fixes : PR_REVIEW.test(line) && !PR_FIX.test(line) ? writable : [];
      const best = Math.min(...eligible.map(({ rank }) => rank));
      return eligible.filter(({ rank }) => rank === best).flatMap(({ run }) => ownersFor(origin, goals, source.id, run));
    });
    if (owners.length === 1 && projects.length === 1) return { owner: owners[0]! };
    if (owners.length > 0) return { text: `Which task should get your instruction for PR #${ref.number}?`, choices: owners.map(ownerChoice) };

    // An existing owner without a goal (or without write access) must not be duplicated.
    const unavailableOwner = projects.some(({ tied }) => tied.some(({ run }) => !isReviewRun(run)));
    if (unavailableOwner) return { text: `I found work for PR #${ref.number}, but no owning goal I can send it through. Link the task to an available goal and try again.` };
    const choices = projects.flatMap(({ source, pr }) => {
      if (pr?.state === 'closed' || pr?.state === 'merged' || managerAccessOf(origin, source.id) !== 'write') return [];
      const open = goals.filter(({ manager, goal }) => manager.id === origin.id && goal.status === 'active' && goal.title !== QUICK_TASKS_TITLE);
      const matching = open.filter(({ goal }) => goalProjectMatches(goal, source.id));
      const here = open.find(({ goal }) => goal.id === currentGoal?.id && (
        goalProjectMatches(goal, source.id) || (!goal.projects?.length && goal.taskRefs.length === 0)
      ));
      const targets = here ? [here] : matching.length || scoped.length !== 1 ? matching : open.filter(({ goal }) => !goal.projects?.length && goal.taskRefs.length === 0);
      return targets.map(({ manager, goal }) => ({
        workspaceId: manager.id, goalId: goal.id, projectId: source.id,
        label: `Start in ${goal.title}`, description: `Start a new quick task for PR #${ref.number} in ${goal.title} (${source.name}).`,
      }));
    }).map((choice, index) => ({ ...choice, label: `${index + 1}. ${choice.label}`.slice(0, 60), description: choice.description.slice(0, 280) }));
    return choices.length > 0
      ? { text: `PR #${ref.number} has no owning task. Start new work in a goal?`, choices }
      : { text: `I couldn’t find an owning task for PR #${ref.number}. Which existing task or goal should handle it?` };
  }

  const title = normalize(line);
  const mentioned = candidates.flatMap(({ source, runs }) => {
    const exact = ref ? runs.some((run) => run.id === ref.runId) : false;
    return runs.filter((run) => {
      if (ref) return run.id === ref.runId || (!exact && ref.runId.length >= 8 && run.id.startsWith(ref.runId));
      if (run.status === 'done' || run.status === 'cancelled' || run.status === 'failed') return false;
      return [run.titleSummary, run.title].some((value) => {
        const named = normalize(value ?? '');
        return named.length > 0 && ` ${title} `.includes(` ${named} `);
      });
    }).map((run) => ({ source, run }));
  });
  const owners = mentioned.flatMap(({ source, run }) => canMessage(origin, source.id, run) ? ownersFor(origin, goals, source.id, run) : []);
  if (owners.length === 1) {
    const owner = owners[0]!;
    if (ref && owner.runId !== ref.runId && candidates.some(({ runs }) => runs.filter((run) => run.id.startsWith(ref.runId)).length > 1)) {
      return { text: 'That task prefix matches several tasks. Use the full scoped task id.' };
    }
    return { owner };
  }
  if (owners.length > 1) return { text: 'Which task should get your instruction?', choices: owners.map(ownerChoice) };
  return ref || mentioned.length > 0
    ? { text: 'I couldn’t find that task under a goal I can send to. Check the task reference or link it to an available goal.' }
    : undefined;
}
