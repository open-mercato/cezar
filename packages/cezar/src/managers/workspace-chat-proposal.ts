import type { Goal } from '@open-mercato/cezar-contract';

/**
 * Reading a workspace chat message for what it means to the workspace's goals (WORKSPACE-CHAT.md
 * "How it decides", prototype `wschat.js` `wcPlanOne`/`wcProposal`). Cheap and local: no model call.
 */
export type WorkspaceChatPlan =
  | {
    kind: 'propose';
    proposalKind: 'add-to-goal' | 'new-goal' | 'quick-task' | 'complete-goal' | 'close-goal';
    /** The goal it names, or the closest one for a new goal or quick task. */
    goalId?: string;
    goalTitle?: string;
    title: string;
    reason: string;
  }
  /** A question, a rule or chat: the manager answers; `goalId` is the goal it was about. */
  | { kind: 'answer'; goalId?: string };

type GoalLike = Pick<Goal, 'id' | 'title' | 'purpose' | 'status'>;

export const QUICK_TASKS_TITLE = 'Quick tasks';

const STOP = new Set([
  'where', 'which', 'what', 'find', 'show', 'goal', 'goals', 'work', 'about', 'the', 'that', 'this',
  'with', 'from', 'into', 'move', 'tasks', 'task', 'them', 'give', 'hand', 'send', 'pass', 'reassign',
  'there', 'everything', 'stuff', 'open', 'make', 'should', 'need', 'needs', 'want', 'feel', 'please',
  'could', 'would', 'thing', 'going', 'done', 'also', 'some', 'more', 'team', 'today', 'yesterday',
  'have', 'just', 'been', 'will', 'your', 'ours', 'they', 'when', 'then', 'shipped', 'finished',
  'drop', 'cancel', 'postponed', 'longer', 'needed',
]);

const QUESTION = /^(?:where|find|show me|which|what|look for|how|status of|any news on|who|why|did|does|do|is|are|can|could you tell|tell me)\b/i;
const RULE = /^(?:always|never|don['’]?t|do not|when|whenever)\b/i;
const CONNECT_REPO = /\b(?:add|connect|watch|include)\b.*\b(?:repo|repository|project)\b/i;
const ROUTINE = /\b(?:every|each|nightly|daily|weekly|hourly|weekdays?)\b/i;
const CLOSE = /\b(?:drop|cancel|abandon|forget about|no longer|not needed|postponed?|shelve|kill)\b/i;
const DONE = /\b(?:shipped|is done|are done|we['’]?re done|we are done|done with|finished|completed|wrapped up)\b/i;
const SMALL_TASK = /^(?:fix|bump|rename|update|upgrade|remove|delete|add|revert|backport|rebase)\b/i;
const CHATTER = /^(?:hi|hey|hello|thanks|thank you|ok|okay|sounds good|got it|cool|nice|great)[.!]*$/i;

function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\w\s.-]/g, ' ')
    .split(/\s+/)
    .map((word) => word.replace(/^[.-]+|[.-]+$/g, ''))
    .filter((word) => word.length > 3 && !STOP.has(word));
}

const stem = (word: string) => word.replace(/s$/, '');

/** Two points per title word, one per purpose word, whole words only (prototype `goalScore`). */
function goalScore(goal: GoalLike, text: string): number {
  const title = new Set(wordsOf(goal.title).map(stem));
  const purpose = new Set(wordsOf(goal.purpose ?? '').map(stem));
  let score = 0;
  for (const word of new Set(wordsOf(text).map(stem))) {
    if (title.has(word)) score += 2;
    else if (purpose.has(word)) score += 1;
  }
  return score;
}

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

export function planWorkspaceChatMessage(goals: readonly GoalLike[], rawText: string): WorkspaceChatPlan {
  const text = rawText.trim();
  const ranked = candidates(goals)
    .map((goal) => ({ goal, score: goalScore(goal, text) }))
    .filter((entry) => entry.score >= 1)
    .sort((a, b) => b.score - a.score);
  const near = ranked[0]?.goal;
  const answer = (): WorkspaceChatPlan => (near ? { kind: 'answer', goalId: near.id } : { kind: 'answer' });
  if (!text || CHATTER.test(text)) return { kind: 'answer' };
  // Questions, rules, setup and routines are the manager's to answer or set up (prototype `ask`/`status`/`routine`).
  if (QUESTION.test(text) || /\?\s*$/.test(text) || RULE.test(text) || CONNECT_REPO.test(text) || ROUTINE.test(text)) return answer();

  // Two title words, or a title word and the purpose: one shared word is only "closest".
  const hit = ranked.find((entry) => entry.score >= 3)?.goal;
  const title = proposalTitle(text);
  if (hit && CLOSE.test(text)) {
    return { kind: 'propose', proposalKind: 'close-goal', goalId: hit.id, goalTitle: hit.title, title: hit.title, reason: 'You said it’s no longer wanted. It stops, and it moves to Done with what it made.' };
  }
  if (hit && DONE.test(text)) {
    return { kind: 'propose', proposalKind: 'complete-goal', goalId: hit.id, goalTitle: hit.title, title: hit.title, reason: 'You said it’s finished.' };
  }
  if (hit) {
    return { kind: 'propose', proposalKind: 'add-to-goal', goalId: hit.id, goalTitle: hit.title, title, reason: `It’s about what “${hit.title}” works on. A task starts there and you follow it in that goal.` };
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
  };
}
