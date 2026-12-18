import { QUICK_TASKS_GOAL, type Goal } from '@open-mercato/cezar-contract';

import { clearGoal, namesGoal } from './goal-match.ts';
import { topicWords } from './split-check.ts';

/**
 * Reading a workspace chat message for what it means to the workspace's goals (WORKSPACE-CHAT.md
 * "How it decides", prototype `wschat.js` `wcPlanOne`/`wcProposal`). Cheap and local: no model call.
 */
export type WorkspaceChatPlan =
  | {
    kind: 'propose';
    proposalKind: 'add-to-goal' | 'new-goal' | 'quick-task' | 'complete-goal' | 'close-goal' | 'pass-to-goal' | 'move-tasks' | 'pass-to-workspace';
    /** The goal it names, or the closest one for a new goal or quick task. */
    goalId?: string;
    goalTitle?: string;
    title: string;
    reason: string;
    /** A close: how many of the goal's tasks still run, cancelled on "Close it". */
    liveTasks?: number;
    /** A pasted failure: the test or error it names; the task investigates the whole paste. */
    failure?: string;
    /** Which request of a message that held several (#uc=wcj-multi); absent on a one-request message. */
    segment?: number;
    /** A move: the tasks it moves into `goalId`, with the goal each leaves (#uc=wcj-move). */
    tasks?: WorkspaceChatMove[];
    /** Another workspace whose goal (`goalId`) already tracks the work (#uc=route, handoff). */
    workspaceId?: string;
    workspaceName?: string;
    /** It could as well be that goal's work, or another workspace's (item-7fb3fc): the user picks. */
    sure?: false;
    /** A pull request review: the project, workflow and PR its task runs with. */
    projectId?: string;
    workflow?: string;
    prUrl?: string;
  }
  /** A question, a rule or chat: the manager answers; `goalId` is the goal it was about. */
  | { kind: 'answer'; goalId?: string }
  /** "Where is…": the goals and tasks it names, linked, and nothing proposed (prototype `wcFindReply`). */
  | { kind: 'find'; text: string; goals: WorkspaceChatFound[]; tasks: WorkspaceChatMove[] };

/** A goal a find lists. */
export interface WorkspaceChatFound {
  id: string;
  title: string;
  done: boolean;
}

/** A goal's task as the chat reads it: its title, and whether it still runs. */
export interface WorkspaceChatTask {
  projectId: string;
  runId: string;
  title: string;
  /** Queued, running or waiting: closing the goal cancels it (prototype `LIVE`). */
  live: boolean;
}

/** A task a "Move …" message moves, and the goal it leaves. */
export interface WorkspaceChatMove {
  projectId: string;
  runId: string;
  title: string;
  fromGoalId: string;
  fromGoalTitle: string;
}

/** Another workspace and its goals, for work this one does not track (prototype `wcOtherGoal`). */
export interface WorkspaceChatOther {
  workspaceId: string;
  workspaceName: string;
  goals: readonly WorkspaceChatGoal[];
}

/** A goal as the chat reads it; `tasks` are resolved from its task links when the caller has them. */
export type WorkspaceChatGoal = Pick<Goal, 'id' | 'title' | 'purpose' | 'status'> & { tasks?: readonly WorkspaceChatTask[] };
type GoalLike = WorkspaceChatGoal;

const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
/** "two", or "14" past twelve (prototype `word`). */
export const numberWord = (n: number): string => NUMBER_WORDS[n] ?? String(n);

/** The close proposal's why-line: how many running tasks closing cancels (prototype `wcProposal` `close`). */
export function closeReason(live: number): string {
  const cancelled = live > 0 ? `, its ${numberWord(live)} running ${live === 1 ? 'task is' : 'tasks are'} cancelled` : '';
  return `You said it’s no longer wanted. It stops${cancelled}, and it moves to Done with what it made.`;
}

export const QUICK_TASKS_TITLE = QUICK_TASKS_GOAL.title;

const QUESTION = /^(?:where|find|show me|which|what|look for|how|status of|any news on|who|why|did|does|do|is|are|can|could you tell|tell me)\b/i;
const RULE = /^(?:always|never|don['’]?t|do not|when|whenever)\b/i;
const CONNECT_REPO = /\b(?:add|connect|watch|include)\b.*\b(?:repo|repository|project)\b/i;
const ROUTINE = /\b(?:every|each|nightly|daily|weekly|hourly|weekdays?)\b/i;
const CLOSE = /\b(?:drop|cancel|abandon|forget about|no longer|not needed|postponed?|shelve|kill)\b/i;
const DONE = /\b(?:shipped|is done|are done|we['’]?re done|we are done|done with|finished|completed|wrapped up)\b/i;
/** "For search, try…", "also", "instead": a note for work a goal already does (prototype `WC_FOLLOW`). */
const FOLLOW = /^(?:for|on|about)\s|\b(?:also|try|instead)\b/i;
const MOVE = /^(?:move|reassign|shift)\b/i;
const FIND = /^(?:where|find|show me|which goal|what goal|look for)\b/i;
const SMALL_TASK = /^(?:fix|bump|rename|update|upgrade|remove|delete|add|revert|backport|rebase)\b/i;
const CHATTER = /^(?:hi|hey|hello|thanks|thank you|ok|okay|sounds good|got it|cool|nice|great)[.!]*$/i;

/** Two points per title topic word, one per purpose or task-title word (prototype `goalScore`, AI-SORTING.md topic words). */
function goalScore(goal: GoalLike, text: string): number {
  const title = topicWords(goal.title);
  const rest = topicWords(`${goal.purpose ?? ''} ${(goal.tasks ?? []).map((task) => task.title).join(' ')}`);
  let score = 0;
  for (const word of topicWords(text)) {
    if (title.has(word)) score += 2;
    else if (rest.has(word)) score += 1;
  }
  return score;
}

/**
 * A pasted test failure or stack trace (prototype `WC_LOG`). Stricter than the prototype: a plain
 * message of several lines is not a log, only one with a failure marker is.
 */
const LOG = /\b(?:FAIL|FAILED|Error:|Exception|Traceback|AssertionError|panicked)\b|[✕✗×]\s|^\s+at\s.+:\d+/m;

/** The test or error a pasted log names: "FAIL tests/cart.spec.ts › cart badge…" → "cart badge…". */
export function failureName(text: string): string {
  const named = /›\s*([^\n›]+)/.exec(text)?.[1] ?? /\b(?:FAIL|FAILED)\s+([^\n]+)/.exec(text)?.[1] ?? /\b(?:\w*Error|\w*Exception):\s*([^\n]+)/.exec(text)?.[1];
  const name = named?.trim() || 'the failure';
  return name.length > 120 ? `${name.slice(0, 119).trimEnd()}…` : name;
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** "The pay button sits under the footer. Give it to checkout." → "The pay button sits under the footer". */
export function proposalTitle(raw: string): string {
  const cleaned = (raw.trim().split(/\r?\n/, 1)[0] ?? '')
    .replace(/[.,]?\s*(?:give|hand|pass|send|put|add)\s+(?:it|this|that)\s+to\b.*$/i, '')
    .replace(/^(?:please|we should|we need to|i want to|can you|could you|let['’]?s)\s+/i, '')
    .trim()
    .replace(/[.!?]+$/, '');
  if (!cleaned) return 'New work';
  const capped = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  return capped.length > 100 ? `${capped.slice(0, 99).trimEnd()}…` : capped;
}

/** Goals it may land in: open ones, never the Quick tasks bucket. */
const candidates = (goals: readonly GoalLike[]) => goals.filter((goal) => goal.status !== 'done' && goal.title !== QUICK_TASKS_TITLE);

/**
 * A message's requests (prototype `wcSegments`): single-line sentences and "…, and the …" can each
 * make one, while "Give it to checkout." stays with the sentence before it, and multi-line text
 * (pasted chats, paragraphs, lists, logs) always stays a single request.
 */
export function workspaceChatSegments(rawText: string): string[] {
  const text = rawText.trim();
  if (!text || LOG.test(text) || /\r?\n/.test(text)) return [text];
  const raw = text
    .split(/(?:[.!]\s+|;\s+|,?\s+and\s+(?=(?:also\s+)?(?:the|bump|fix|add|update|write|release|make|move|drop|close)\b))/i)
    .map((part) => part.trim().replace(/[.!]$/, ''))
    .filter(Boolean);
  const out: string[] = [];
  for (const part of raw) {
    // "Give it to…", a fragment, or words with no topic of their own ("We're done with it") belong to the one before.
    const tail = /^(?:give|hand|send|pass|put|add)\s+(?:it|this|that)\b/i.test(part) || part.split(/\s+/).length < 3 || topicWords(part).size === 0;
    if (out.length > 0 && tail) out[out.length - 1] += `. ${part}`;
    else out.push(part);
  }
  // "…, and the release notes…" reads as its own sentence once it stands alone.
  return out.length > 1 ? out.map((part) => part.charAt(0).toUpperCase() + part.slice(1)) : [text];
}

/** One plan per request of the message, each numbered when there are several (#uc=wcj-multi). */
export function planWorkspaceChat(goals: readonly GoalLike[], rawText: string, others: readonly WorkspaceChatOther[] = []): Array<{ text: string; plan: WorkspaceChatPlan }> {
  const segments = workspaceChatSegments(rawText);
  if (segments.length < 2) return [{ text: rawText.trim(), plan: planWorkspaceChatMessage(goals, rawText, others) }];
  const planned = segments.map((segment, index) => {
    const plan = planWorkspaceChatMessage(goals, segment, others);
    return { text: segment, plan: plan.kind === 'propose' ? { ...plan, segment: index } : plan };
  });
  // One user message never spawns multiple new goals: multi-sentence descriptions of one piece of work stay whole.
  const newGoals = planned.filter((entry) => entry.plan.kind === 'propose' && entry.plan.proposalKind === 'new-goal').length;
  if (newGoals > 1) return [{ text: rawText.trim(), plan: planWorkspaceChatMessage(goals, rawText, others) }];
  return planned;
}

/**
 * "Move the cart tasks to the checkout goal" (prototype `wcMoveSpec`): the goal after "to", the tasks
 * before it by a topic word of their titles; loose quick tasks first when some are.
 */
export function moveSpec(goals: readonly GoalLike[], text: string): { target?: GoalLike; tasks: WorkspaceChatMove[] } {
  const split = /\s(?:to|into)\s/i.exec(text);
  const before = split ? text.slice(0, split.index) : text;
  const after = split ? text.slice(split.index) : '';
  const target = after
    ? candidates(goals).map((goal) => ({ goal, score: goalScore(goal, after) })).filter((entry) => entry.score >= 1).sort((a, b) => b.score - a.score)[0]?.goal
    : undefined;
  const words = topicWords(before);
  const tasks = goals
    .filter((goal) => goal.status !== 'done' && goal.id !== target?.id)
    .flatMap((goal) => (goal.tasks ?? [])
      // Inside a word too: "cart" moves "Rename CartBadge" (prototype `includes`).
      .filter((task) => [...words].some((word) => task.title.toLowerCase().includes(word)))
      .map((task) => ({ projectId: task.projectId, runId: task.runId, title: task.title, fromGoalId: goal.id, fromGoalTitle: goal.title })));
  const loose = tasks.filter((task) => task.fromGoalTitle === QUICK_TASKS_TITLE);
  return { ...(target ? { target } : {}), tasks: (loose.length > 0 ? loose : tasks).slice(0, 50) };
}

const word = (n: number) => numberWord(n).replace(/^./, (c) => c.toUpperCase());

/** The find reply's line (prototype `wcFindMsg`, #uc=palette). */
export function findText(query: string, goals: number, tasks: number): string {
  const total = goals + tasks;
  if (total === 0) return `No goal matches “${cut(query, 40)}”. Say it as work, and I will propose one.`;
  if (total === 1) return 'This one:';
  if (tasks === 0) return `${word(goals)} goals match:`;
  if (goals === 0) return `${word(tasks)} tasks match:`;
  return 'These match:';
}

/** Goals (done ones too) and loose tasks a find names: up to four of each. */
function findHits(goals: readonly GoalLike[], text: string): { goals: WorkspaceChatFound[]; tasks: WorkspaceChatMove[] } {
  const hits = goals
    .filter((goal) => goal.title !== QUICK_TASKS_TITLE)
    .map((goal) => ({ goal, score: goalScore(goal, text) }))
    .filter((entry) => entry.score >= 1)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map(({ goal }) => ({ id: goal.id, title: goal.title, done: goal.status === 'done' }));
  const words = topicWords(text);
  const listed = new Set(hits.map((goal) => goal.id));
  // A task whose goal is not listed already: "Where is the CartBadge rename?" finds the quick task.
  const tasks = goals
    .filter((goal) => !listed.has(goal.id))
    .flatMap((goal) => (goal.tasks ?? []).map((task) => ({ task, goal, score: [...words].filter((w) => task.title.toLowerCase().includes(w)).length })))
    .filter((entry) => entry.score >= 1)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map(({ task, goal }) => ({ projectId: task.projectId, runId: task.runId, title: task.title, fromGoalId: goal.id, fromGoalTitle: goal.title }));
  return { goals: hits, tasks };
}

/** "Move two tasks to “Make search faster”?" (prototype `wcAskMove`). */
export function moveQuestion(count: number, goalTitle: string): string {
  return `Move ${numberWord(count)} ${count === 1 ? 'task' : 'tasks'} to “${goalTitle}”?`;
}

/**
 * Another workspace's goal the text names by its whole title (prototype `wcOtherGoal`, narrowed by
 * item-a7bf0f): shared words never reach across workspaces, and the card still asks first.
 */
function otherGoal(others: readonly WorkspaceChatOther[], text: string): { other: WorkspaceChatOther; goal: GoalLike } | undefined {
  for (const other of others) {
    const goal = [...candidates(other.goals)].sort((a, b) => b.title.length - a.title.length).find((entry) => namesGoal(text, entry.title));
    if (goal) return { other, goal };
  }
  return undefined;
}

/** Moves the chat files at once when it is sure (item-7fb3fc); done, close and move always ask. */
export const ROUTING_KINDS: ReadonlySet<string> = new Set(['add-to-goal', 'quick-task', 'new-goal', 'pass-to-goal', 'pass-to-workspace']);

/** A proposal it may act on without asking: a routing move it is sure of. */
export function sureRouting(plan: Extract<WorkspaceChatPlan, { kind: 'propose' }>): boolean {
  return ROUTING_KINDS.has(plan.proposalKind) && plan.sure !== false;
}

/** The modal's choices for an unsure proposal, recommended first (item-7fb3fc). */
export function routingChoices(plan: Extract<WorkspaceChatPlan, { kind: 'propose' }>): Array<{ label: string; choice: 'add-to-goal' | 'new-goal' | 'quick-task' | 'pass-to-workspace' }> {
  const goal = plan.goalTitle ? cut(plan.goalTitle, 80) : undefined;
  const all = [
    ...(plan.proposalKind === 'pass-to-workspace' && goal ? [{ label: `Pass it to “${goal}” in ${cut(plan.workspaceName ?? 'the other workspace', 60)}`, choice: 'pass-to-workspace' as const }] : []),
    { label: 'Start a new goal', choice: 'new-goal' as const },
    ...(plan.proposalKind !== 'pass-to-workspace' && goal ? [{ label: `Add it to “${goal}”`, choice: 'add-to-goal' as const }] : []),
    { label: 'Make it a quick task', choice: 'quick-task' as const },
  ];
  return all;
}

export function planWorkspaceChatMessage(goals: readonly GoalLike[], rawText: string, others: readonly WorkspaceChatOther[] = []): WorkspaceChatPlan {
  const text = rawText.trim();
  const ranked = candidates(goals)
    .map((goal) => ({ goal, score: goalScore(goal, text) }))
    .filter((entry) => entry.score >= 1)
    .sort((a, b) => b.score - a.score);
  const near = ranked[0]?.goal;
  const answer = (): WorkspaceChatPlan => (near ? { kind: 'answer', goalId: near.id } : { kind: 'answer' });
  if (!text || CHATTER.test(text)) return { kind: 'answer' };
  // Questions, rules, setup and routines are the manager's to answer or set up (prototype `ask`/`status`/`routine`).
  // A pasted failure: a goal that works on what it names takes it, else a quick task (prototype `wcProposal` `log`).
  if (LOG.test(text)) {
    const failure = failureName(text);
    const owner = candidates(goals)
      .map((goal) => ({ goal, score: goalScore(goal, `${failure} ${/\S+\.(?:spec|test)\.\w+/.exec(text)?.[0] ?? ''}`) }))
      .filter((entry) => entry.score >= 2)
      .sort((a, b) => b.score - a.score)[0]?.goal;
    const investigate = `Investigate: ${cut(failure, 50)}`;
    return owner
      ? { kind: 'propose', proposalKind: 'add-to-goal', goalId: owner.id, goalTitle: owner.title, title: investigate, failure, reason: `“${cut(failure, 60)}” failed, and that goal works on it.` }
      : { kind: 'propose', proposalKind: 'quick-task', title: investigate, failure, reason: 'No goal here covers it yet.' };
  }
  if (FIND.test(text)) {
    const found = findHits(goals, text);
    return { kind: 'find', text: findText(text, found.goals.length, found.tasks.length), ...found };
  }
  if (QUESTION.test(text) || /\?\s*$/.test(text) || RULE.test(text) || CONNECT_REPO.test(text) || ROUTINE.test(text)) return answer();
  if (MOVE.test(text)) {
    const move = moveSpec(goals, text);
    // Which tasks or which goal it could not tell: it says so, with the goals closest (prototype `wcAskMove`).
    if (!move.target || move.tasks.length === 0) {
      const closest = move.target ? [{ id: move.target.id, title: move.target.title, done: false }] : findHits(goals, text).goals;
      return {
        kind: 'find',
        text: move.tasks.length === 0 ? 'I could not tell which tasks you mean. Name a word from their titles.' : 'Which goal should they go to? These look closest.',
        goals: closest,
        tasks: [],
      };
    }
    return {
      kind: 'propose',
      proposalKind: 'move-tasks',
      goalId: move.target.id,
      goalTitle: move.target.title,
      title: moveQuestion(move.tasks.length, move.target.title).replace(/\?$/, ''),
      tasks: move.tasks,
      reason: move.tasks.map((task) => `${task.title} (from ${task.fromGoalTitle})`).join(' · '),
    };
  }

  // A topic word of its title (activity words like "faster" or "keep" never count): enough to close or finish it, on the card.
  const hit = ranked.find((entry) => entry.score >= 2)?.goal;
  const title = proposalTitle(text);
  if (hit && CLOSE.test(text)) {
    const liveTasks = (hit.tasks ?? []).filter((task) => task.live).length;
    return { kind: 'propose', proposalKind: 'close-goal', goalId: hit.id, goalTitle: hit.title, title: hit.title, liveTasks, reason: closeReason(liveTasks) };
  }
  if (hit && DONE.test(text)) {
    return { kind: 'propose', proposalKind: 'complete-goal', goalId: hit.id, goalTitle: hit.title, title: hit.title, reason: 'You said it’s finished.' };
  }
  // Filing into a goal takes a clear match (goal-match.ts); a few shared words make the goal the
  // card's alternative, never its answer. "For search, …" addresses the goal it names.
  const clear = clearGoal(text, candidates(goals));
  const followed = /^(?:for|on|about)\s/i.test(text) ? hit : clear;
  if (followed && FOLLOW.test(text)) {
    return { kind: 'propose', proposalKind: 'pass-to-goal', goalId: followed.id, goalTitle: followed.title, title, reason: 'It’s a note for work that goal is already doing; its manager picks it up in its chat.' };
  }
  if (clear) {
    return { kind: 'propose', proposalKind: 'add-to-goal', goalId: clear.id, goalTitle: clear.title, title, reason: `It’s what “${clear.title}” works on. A task starts there and you follow it in that goal.` };
  }
  // Work another workspace already tracks: pass it there (prototype `wcPlanOne` `other`).
  const elsewhere = otherGoal(others, text);
  if (elsewhere) {
    return {
      kind: 'propose',
      proposalKind: 'pass-to-workspace',
      goalId: elsewhere.goal.id,
      goalTitle: elsewhere.goal.title,
      workspaceId: elsewhere.other.workspaceId,
      workspaceName: elsewhere.other.workspaceName,
      title,
      reason: `${elsewhere.other.workspaceName} already tracks that work.`,
      sure: false,
    };
  }
  const closest = near ? { goalId: near.id, goalTitle: near.title } : {};
  if (SMALL_TASK.test(text) && text.split(/\s+/).length <= 9) {
    return { kind: 'propose', proposalKind: 'quick-task', ...closest, title, reason: 'Small and on its own: it lands in Quick tasks and ends at review, as usual.' };
  }
  return {
    kind: 'propose',
    proposalKind: 'new-goal',
    ...closest,
    title,
    reason: `Bigger than one task: a goal plans the steps, runs the tasks and tracks it until it’s done.${near ? ` The closest goal now is “${near.title}”.` : ''}`,
    // A goal sharing a topic word of its title could be where it belongs: that is the user's call.
    ...(hit ? { sure: false as const } : {}),
  };
}
