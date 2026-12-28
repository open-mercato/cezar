import { createHash } from 'node:crypto';
import { CHANGE_PATH, changeUrlNumber, deriveTaskState, isOffPark, questionSummary, type GoalRoutineItem, type ManagerMessage, type RoutineFollowUp } from '@open-mercato/cezar-contract';
import { answeredPark } from '../runs/task-asks.ts';
import type { MatchedRoutineRun } from './goal-routine-checklist.ts';

type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>;
type Match = MatchedRoutineRun & { subject?: GoalRoutineItem['subject'] };
type Job = { routineId: string; message: Assistant; name: string };
type Origin = Pick<GoalRoutineItem, 'routineId' | 'task' | 'messageId'>;
type Observation = { launch: string; at: string; source: string; item: GoalRoutineItem; resolves?: true };
export type FollowUpQuestionState = {
  /** The still-open card a `replaced` card's chain ends at. */
  liveCard?: (message: Assistant) => Assistant | undefined;
  /** Cards another checklist row already waits on. */
  held?: ReadonlySet<string>;
  /** The run's PR has merged or closed. */
  prEnded?: (match: Match) => boolean;
  /** A declared action's url names a PR that has merged or closed. */
  urlEnded?: (url: string) => boolean;
  /** Follow-up keys a goal-chat turn marked resolved, with when (item-226b11). */
  resolvedKeys?: ReadonlyMap<string, string>;
};
type Dismissal = { prs: ReadonlySet<number>; at: number };

const NAMED_PR = new RegExp(String.raw`\[\[pr:[^\]/]+\/(\d+)\]\]|${CHANGE_PATH}(\d+)|#(\d+)\b`, 'g');
const WORK_PR = new RegExp(String.raw`\[\[pr:[^\]/]+\/(\d+)\]\]|${CHANGE_PATH}(\d+)|\b(?:PR|pull request)\s*#?(\d+)\b`, 'gi');

/** PR numbers a card's question names: `[[pr:owner/N]]`, a pull URL or `#N`. */
function namedPrs(text: string): Set<number> {
  return new Set([...text.matchAll(NAMED_PR)]
    .map((match) => Number(match[1] ?? match[2] ?? match[3])));
}

const DISMISSIVE = /^(?:leave(?: it)?|none(?: for now)?|nothing|skip(?: it)?|no|not now|don['’]t|do not|ignore(?: it)?|drop(?: it)?)\b/i;

/** The PRs a card's "Leave it" / "None for now" answer settles: each dismissed question's named PRs. */
export function dismissedPrs(questions: readonly { header?: string; question: string }[], answer: string | undefined): Set<number> {
  const out = new Set<number>();
  if (!answer) return out;
  for (const line of answer.split('\n')) {
    const split = line.indexOf(': ');
    if (split < 0) continue;
    const header = line.slice(0, split).trim();
    const label = line.slice(split + 2).trim();
    const question = questions.find((entry) => entry.header?.trim() === header) ?? (questions.length === 1 ? questions[0] : undefined);
    if (question && DISMISSIVE.test(label)) for (const number of namedPrs(question.question)) out.add(number);
  }
  return out;
}

/** A parked run's reply row names what it waits on, never just "the routine task" (item-226b11). */
function replyTitle(run: Match['run'], subject: Match['subject']): string {
  const asked = questionSummary(run.attentionRequest?.questions[0]?.question ?? '');
  if (asked && !run.asks?.some((ask) => ask.requestId === run.attentionRequest!.requestId && ask.closed)) return asked.slice(0, 200);
  const number = subject?.kind === 'pr' ? subject.number : run.prNumber ?? changeUrlNumber(run.referencedPullRequestUrl);
  if (number !== undefined) return `Reply to the task on PR ${number}`;
  if (subject?.kind === 'issue') return `Reply to the task on ${subject.label}`;
  return `Reply to the task “${(run.title ?? run.task ?? 'routine task').trim().slice(0, 120)}”`;
}

function itemId(routineId: string | undefined, ...parts: string[]) {
  return `routine:follow-up:${createHash('sha256').update(JSON.stringify([routineId, ...parts])).digest('hex')}`;
}

/** Same verb on the same referenced PRs: one row however a later pass rewords or re-keys it. Briefs keep their own keys.
 * A bare `#N` may be an issue, so only `PR N` / `pull request #N`, `[[pr:…]]`, `/pull/N` and the url count. */
function workSignature(routine: string, entry: Extract<RoutineFollowUp, { state: 'action' }>): string | undefined {
  if (entry.snapshot) return undefined;
  const numbers = new Set([...entry.title.matchAll(WORK_PR)]
    .map((match) => Number(match[1] ?? match[2] ?? match[3])));
  const url = changeUrlNumber(entry.url);
  if (url !== undefined) numbers.add(url);
  const verb = /^\s*([a-z]+)/i.exec(entry.title)?.[1]?.toLowerCase();
  return numbers.size && verb ? JSON.stringify([routine, verb, [...numbers].sort((a, b) => a - b)]) : undefined;
}

function questionTitle(questions: readonly { question: string }[]) {
  const question = questionSummary(questions[0]?.question ?? '');
  return question ? question.slice(0, 200) : 'Answer the routine’s question';
}

function questionIdentity(cardId: string | undefined, questions: readonly { question: string }[]) {
  return cardId ?? questions.map(({ question }) => question.trim().replace(/\s+/g, ' ').toLowerCase()).join('\n');
}

/** A read-only reduction over positive evidence. Launch order prevents a late older result from undoing newer work. */
export function projectRoutineFollowUps(
  matches: readonly Match[],
  jobs: readonly Job[],
  chatAsks: readonly Assistant[],
  linksAsk: (message: Assistant, match: Match) => boolean,
  questions: FollowUpQuestionState = {},
): GoalRoutineItem[] {
  const observations: Observation[] = [];
  // Rows that point at a newer card than their own: one row per live card (#2616).
  const retargeted = new Map<string, string>();
  /** A chat card's row: answered or closed is done, replaced follows the live card or leaves the list. */
  const chatQuestion = (launch: string, message: Assistant, origin: Origin, id: string, ended = false) => {
    const ask = message.ask!;
    if (message.askClosed?.reason === 'replaced') {
      const live = questions.liveCard?.(message);
      if (!live || ended) return;
      retargeted.set(id, live.id);
      add(launch, live.at, live.id, { ...origin, id, title: questionTitle(live.ask!.questions), state: 'awaiting-you', decision: { kind: 'goal-message', messageId: live.id } });
      return;
    }
    const done = message.askAnswer !== undefined || message.askClosed !== undefined || ended;
    const at = message.askClosed?.at ?? message.at;
    add(launch, at, message.id, {
      ...origin, id, title: questionTitle(ask.questions), state: done ? 'done' : 'awaiting-you',
      ...(done ? { doneAt: at } : { decision: { kind: 'goal-message', messageId: message.id } }),
    });
  };
  const add = (launch: string, at: string, source: string, item: GoalRoutineItem, resolves?: true) => {
    observations.push({ launch, at, source, item, ...(resolves ? { resolves } : {}) });
  };
  // A brief re-lists every open item: one its routine's newest snapshot leaves out drops off (item-ebb93d).
  const snapshots = new Map<string, number>();
  const listed = new Map<string, { routine: string; launch: number }>();
  // A job pass re-lists its open work, so its newest pass replaces the older ones' actions.
  const jobPasses = new Map<string, number>();
  const jobListed = new Map<string, { routine: string; launch: number }>();
  // A task run's own actions are not the job's to re-list: only its resolve, PR end or a dismissal settles them.
  const taskDeclared = new Set<string>();
  const signatures = new Map<string, Set<string>>();
  const keyIds = new Map<string, string>();
  const declared = (origin: Origin, launch: string, at: string, source: string, entries: readonly RoutineFollowUp[] | undefined, job = false) => {
    const routine = origin.routineId ?? '';
    const launchTime = Date.parse(launch);
    // Two keys in one pass are two items: a key reuses an earlier row only when this pass has not claimed it.
    const claimed = new Set((entries ?? []).flatMap((entry) => keyIds.get(itemId(origin.routineId, 'declared', entry.key)) ?? []));
    for (const entry of entries ?? []) {
      const keyId = itemId(origin.routineId, 'declared', entry.key);
      const signature = entry.state === 'action' ? workSignature(routine, entry) : undefined;
      // Only an unambiguous earlier row is reused: two rows sharing a signature never trade ids.
      const earlier = signature ? signatures.get(signature) : undefined;
      const alias = earlier?.size === 1 ? earlier.values().next().value : undefined;
      const id = keyIds.get(keyId) ?? (alias && !claimed.has(alias) ? alias : keyId);
      keyIds.set(keyId, id);
      claimed.add(id);
      if (signature) signatures.set(signature, new Set([...signatures.get(signature) ?? [], id]));
      if (job && entry.state === 'action' && (jobListed.get(id)?.launch ?? -Infinity) <= launchTime) jobListed.set(id, { routine, launch: launchTime });
      if (!job && entry.state === 'action') taskDeclared.add(id);
      const detail = { ...origin, id, evidence: entry.evidence, ...(entry.url ? { resultUrl: entry.url } : {}) };
      if (entry.state === 'action') {
        // Rows merged across keys keep the newest declaration time and any url, whatever the iteration order.
        const previous = declaredAt.get(id);
        const url = entry.url ?? previous?.url;
        declaredAt.set(id, { keys: [...new Set([...previous?.keys ?? [], entry.key])], ...(url ? { url } : {}), at: Math.max(previous?.at ?? -Infinity, Date.parse(at)) });
        add(launch, at, source, {
          ...detail, title: entry.title, state: 'open',
          ...(entry.due ? { due: entry.due } : {}),
          ...(entry.owner ? { owner: entry.owner } : {}),
          ...(entry.source ? { source: entry.source } : {}),
        });
        if (entry.snapshot) {
          snapshots.set(routine, Math.max(snapshots.get(routine) ?? -Infinity, launchTime));
          if ((listed.get(id)?.launch ?? -Infinity) <= launchTime) listed.set(id, { routine, launch: launchTime });
        }
      } else add(launch, at, source, { ...detail, title: '', state: 'done', doneAt: at }, true);
    }
  };
  const declaredAt = new Map<string, { keys: string[]; url?: string; at: number }>();
  const dismissals: Dismissal[] = [];
  const droppedFromSnapshot = (item: GoalRoutineItem) => {
    if (item.state === 'done') return false;
    const seen = listed.get(item.id);
    const pass = taskDeclared.has(item.id) ? undefined : jobListed.get(item.id);
    return (seen !== undefined && seen.launch < (snapshots.get(seen.routine) ?? -Infinity)) ||
      (pass !== undefined && pass.launch < (jobPasses.get(pass.routine) ?? -Infinity));
  };

  for (const { message, routineId, name } of jobs) {
    if (message.streaming || message.cutOff) continue;
    const origin = { routineId, messageId: message.id };
    const ask = message.ask;
    if (ask) chatQuestion(message.at, message, origin, itemId(routineId, 'job-question', questionIdentity(ask.id, ask.questions)));
    const dismissed = ask ? dismissedPrs(ask.questions, message.askAnswer) : undefined;
    if (dismissed?.size) dismissals.push({ prs: dismissed, at: Date.parse(message.askClosed?.at ?? message.at) });
    const id = itemId(routineId, 'job-failure');
    const title = `Resolve the failure in ${name}`.slice(0, 200);
    if (message.resumeAt || message.stopped) continue;
    if (message.error && !message.reconnectedAt) {
      add(message.at, message.at, message.id, { ...origin, id, title, state: 'failed' });
    } else {
      add(message.at, message.reconnectedAt ?? message.at, message.id, { ...origin, id, title, state: 'done', doneAt: message.reconnectedAt ?? message.at }, true);
      if (!message.error) {
        jobPasses.set(routineId, Math.max(jobPasses.get(routineId) ?? -Infinity, Date.parse(message.at)));
        declared(origin, message.at, message.at, message.id, message.routineFollowUps, true);
      }
    }
  }

  for (const match of matches) {
    const { run, routineId, ref, requestedAt, subject } = match;
    const origin = { routineId, task: ref };
    const runKey = `${ref.projectId}/${ref.runId}`;
    const subjectKey = subject?.url?.toLowerCase() ?? (subject?.kind === 'pr' ? `pr:${subject.number}` : subject?.label) ?? '';
    const settledAt = run.finishedAt ?? run.createdAt;
    const state = deriveTaskState(run);
    const prEnded = questions.prEnded?.(match) ?? false;
    const success = run.status === 'done' || run.status === 'review';
    const id = itemId(routineId, 'run-failure', ref.projectId, subjectKey);
    const title = subject?.kind === 'pr' ? `Resolve the routine failure on PR ${subject.number}`
      : subject?.kind === 'issue' ? `Resolve the routine failure on ${subject.label}` : 'Resolve the routine failure';
    if (state === 'failed' && !run.archived) {
      add(requestedAt, settledAt, runKey, { ...origin, id, title, state: 'failed', ...(subject ? { subject } : {}) });
    } else if (success) {
      add(requestedAt, settledAt, runKey, { ...origin, id, title, state: 'done', doneAt: settledAt }, true);
      declared(origin, requestedAt, settledAt, runKey, run.routineFollowUps);
    }

    // Only the stored question or explicit reply park makes a wait actionable.
    const asks = run.asks?.filter((ask) => ask.preview?.kind !== 'review' && Date.parse(ask.askedAt) >= Date.parse(requestedAt)) ?? [];
    for (const ask of asks) {
      if (ask.closed?.reason === 'replaced' || (!ask.closed && (run.archived || state === 'cancelled'))) continue;
      const id = itemId(routineId, 'task-question', ref.projectId, subjectKey, questionIdentity(ask.cardId, ask.questions));
      const at = ask.closed?.at ?? ask.askedAt;
      const done = Boolean(ask.closed) || prEnded;
      add(requestedAt, at, runKey, {
        ...origin, id, title: questionTitle(ask.questions), state: done ? 'done' : 'awaiting-you',
        ...(done ? { doneAt: at } : { decision: { kind: 'task-question', requestId: ask.requestId } }),
      });
    }
    const waiting = run.awaitingAnswerSince ?? (run.askParked ? run.waitingSince : undefined);
    // A routine reply row keeps its own read: a turn-end park reads `done` as a task (`isOffPark`).
    if (waiting && !answeredPark(run) && (state === 'waiting_on_you' || (state === 'done' && isOffPark(run))) && !run.archived && !prEnded && !run.asks?.some((ask) => !ask.closed)) {
      const id = itemId(routineId, 'task-reply', runKey);
      add(requestedAt, waiting, runKey, { ...origin, id, title: replyTitle(run, subject), state: 'awaiting-you', decision: { kind: 'task-reply' } });
    }
    for (const message of chatAsks) {
      const ask = message.ask;
      if (!ask || ask.preview?.kind === 'review' || message.streaming ||
        Date.parse(message.at) < Date.parse(requestedAt) || !linksAsk(message, match)) continue;
      chatQuestion(requestedAt, message, origin, itemId(routineId, 'goal-question', ref.projectId, subjectKey, questionIdentity(ask.id, ask.questions)), prEnded);
    }
  }

  const items = new Map<string, GoalRoutineItem>();
  for (const { item, resolves } of observations.sort((a, b) =>
    Date.parse(a.launch) - Date.parse(b.launch) || Date.parse(a.at) - Date.parse(b.at) || a.source.localeCompare(b.source))) {
    const previous = items.get(item.id);
    if (!resolves) items.set(item.id, item);
    else if (previous?.state !== 'done' && previous) {
      const { due, owner, source } = previous;
      items.set(item.id, { ...item, title: previous.title, ...(due ? { due } : {}), ...(owner ? { owner } : {}), ...(source ? { source } : {}) });
    }
  }
  // A declared action settles once its PR ends, a chat turn resolves its key, or its card is dismissed (item-226b11).
  for (const [id, item] of items) {
    const declared = declaredAt.get(id);
    if (!declared || item.state === 'done') continue;
    const number = changeUrlNumber(declared.url);
    const resolved = declared.keys.map((key) => questions.resolvedKeys?.get(key)).filter((at): at is string => at !== undefined).sort().at(-1);
    const settledAt = declared.url && questions.urlEnded?.(declared.url) ? item.doneAt ?? new Date(declared.at).toISOString()
      : resolved && Date.parse(resolved) >= declared.at ? resolved
        : number !== undefined ? dismissals.filter((entry) => entry.at >= declared.at && entry.prs.has(number))
          .map((entry) => new Date(entry.at).toISOString()).at(0) : undefined;
    if (settledAt) items.set(id, { ...item, state: 'done', doneAt: settledAt });
  }
  const newest = [...items.values()].reverse();
  const claimed = new Set([...questions.held ?? [], ...newest.flatMap((item) =>
    item.state === 'awaiting-you' && item.decision?.kind === 'goal-message' && retargeted.get(item.id) !== item.decision.messageId
      ? [item.decision.messageId] : [])]);
  return newest.filter((item) => {
    if (droppedFromSnapshot(item)) return false;
    const target = item.state === 'awaiting-you' && item.decision?.kind === 'goal-message' ? item.decision.messageId : undefined;
    if (!target || retargeted.get(item.id) !== target) return true;
    if (claimed.has(target)) return false;
    claimed.add(target);
    return true;
  });
}
