import { createHash } from 'node:crypto';
import {
  askReplaces,
  deriveTaskState,
  githubReviewPrRef,
  goalChecklistOutcome,
  parsePreviewKept,
  parseQuestionKey,
  reviewPublishChoice,
  reviewRunPrPin,
  routineIdOf,
  supersededAskIds,
  type AutomationLogRecord,
  type Goal,
  type GoalRoutineItem,
  type GoalTaskRef,
  type Manager,
  type ManagerMessage,
  type QuestionPreview,
  type ReviewPublishReceipt,
} from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { isGithubHost } from '../github-hosts.ts';
import { parsePrUrls } from '../workflows/pr-checkout.ts';
import { readExactPrStatus } from '../server/forge/github.ts';
import type { RoutinePrCheck, RoutinePrEnd } from './goal-tick-history.ts';
import { goalTaskPr, ownedGoalPrs, type GoalPrContext, type GoalRunPr, type GoalRunsByProject } from './goal-prs.ts';
import { openAsk } from './questions.ts';
import { projectRoutineFollowUps } from './goal-routine-followups.ts';
import { readRoutineFollowUps } from './routine-follow-up.ts';

type TaskRef = Pick<GoalTaskRef, 'projectId' | 'runId'>;
type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>;
type Subject = NonNullable<GoalRoutineItem['subject']>;
type Decision = NonNullable<GoalRoutineItem['decision']>;
type Candidate = {
  ref: TaskRef;
  requestedAt: string;
  routineId: string;
  historical?: boolean;
  automationId?: string;
};
export type GoalRoutineTask = TaskRef & { linkedAt: string };
export type GoalRoutineProjection = { tasks: GoalRoutineTask[]; items: GoalRoutineItem[]; legacy?: GoalRoutineItem[]; aliases?: ReadonlyMap<string, string> };

export type RoutinePrRef = NonNullable<ReturnType<typeof githubReviewPrRef>>;
type ForgeObservation = NonNullable<ReturnType<typeof readExactPrStatus>>;
export type RoutinePrOptions = {
  defaultUrl?: (projectId: string, number: number) => string | undefined;
  observe?: (projectId: string, pr: RoutinePrRef, finishedAt?: string) => ForgeObservation | undefined;
  checking?: (projectId: string, pr?: RoutinePrRef) => boolean;
  saved?: Readonly<Record<string, RoutinePrEnd>>;
};

export function routinePrRef(url: string | undefined): RoutinePrRef | undefined {
  const clean = httpUrl(url);
  if (!clean) return undefined;
  clean.hash = '';
  clean.search = '';
  const ref = githubReviewPrRef(clean.href);
  return ref && isGithubHost(ref.host) ? ref : undefined;
}

export function routinePrItemId(pr: RoutinePrRef): string {
  return `routine:pr:${createHash('sha256').update(pr.url.toLowerCase()).digest('hex')}`;
}

const keyOf = ({ projectId, runId }: TaskRef) => `${projectId}/${runId}`;
/** A card's `report` may spell the project by another id (a hash, not the slug): the run id decides (item-226b11). */
const sameReport = (report: string, task: TaskRef) => report === keyOf(task) || report.slice(report.lastIndexOf('/') + 1) === task.runId;
const after = (at: string | undefined, floor: string): at is string => at !== undefined && Date.parse(at) >= Date.parse(floor);
const scoped = (manager: Manager, goal: Goal, projectId: string) =>
  (manager.projects === 'all' || manager.projects.includes(projectId)) &&
  (!goal.projects?.length || goal.projects.includes(projectId));

/** Reads a card a newer one re-asked as closed `replaced`, as the chat shows it, before that closure is persisted (#2307). */
function closeReplacedAsks(messages: readonly ManagerMessage[]): readonly ManagerMessage[] {
  const superseded = supersededAskIds(messages);
  if (!superseded.size) return messages;
  const cards = messages.filter((message): message is Assistant & { ask: NonNullable<Assistant['ask']> } =>
    message.kind === 'assistant' && message.ask !== undefined).sort((a, b) => a.seq - b.seq);
  return messages.map((message) => {
    if (!superseded.has(message.id) || message.kind !== 'assistant' || !message.ask) return message;
    const newer = cards.find((other) => other.seq > message.seq && askReplaces(other.ask, message.ask!));
    return newer ? { ...message, askClosed: { reason: 'replaced' as const, at: newer.at, replacedBy: newer.id } } : message;
  });
}

/** The still-open card at the end of a `replaced` chain, if any. */
function liveReplacement(byId: ReadonlyMap<string, ManagerMessage>, message: Assistant): Assistant | undefined {
  let current: ManagerMessage | undefined = message;
  for (let hops = 0; hops < 32 && current?.kind === 'assistant' && current.askClosed?.reason === 'replaced'; hops += 1) {
    current = current.askClosed.replacedBy ? byId.get(current.askClosed.replacedBy) : undefined;
  }
  return current && current !== message && openAsk(current) ? current : undefined;
}

export function goalRoutineInput(
  manager: Manager,
  goal: Goal,
  rawGoalMessages: readonly ManagerMessage[],
  rawWorkspaceMessages: readonly ManagerMessage[] = [],
) {
  const goalMessages = closeReplacedAsks(rawGoalMessages);
  const workspaceMessages = closeReplacedAsks(rawWorkspaceMessages);
  const jobNames = new Map(manager.jobs.map((job) => [job.id, job.name]));
  const jobs = new Set(goal.routineRefs.flatMap((ref) => ref.kind === 'manager-job' && jobNames.has(ref.jobId) ? [ref.jobId] : []));
  const sources = new Map<string, Set<string>>();
  /** Projects a routine across projects starts tasks in besides the one storing it. */
  const covered = new Set<string>();
  const candidates = new Map<string, Candidate>();
  for (const ref of goal.routineRefs) {
    if (ref.kind !== 'automation' || !scoped(manager, goal, ref.projectId)) continue;
    const ids = sources.get(ref.projectId) ?? new Set<string>();
    ids.add(ref.automationId);
    sources.set(ref.projectId, ids);
    for (const other of ref.projectIds ?? []) if (other !== ref.projectId && scoped(manager, goal, other)) covered.add(other);
  }
  for (const ref of goal.taskRefs) {
    // A job that has since been paused, unlinked or removed still started this goal's task.
    if (ref.job && scoped(manager, goal, ref.projectId)) {
      candidates.set(keyOf(ref), { ref, requestedAt: ref.job.requestedAt, routineId: routineIdOf({ kind: 'manager-job', jobId: ref.job.id }) });
    }
  }

  const legacyNames = new Map<string, string | undefined>();
  for (const id of jobs) {
    const name = jobNames.get(id)!;
    legacyNames.set(name, legacyNames.has(name) ? undefined : id);
  }
  const jobMessages: Array<{ routineId: string; message: Assistant; name: string }> = [];
  const goalMessageIds = new Set(goalMessages.map((message) => message.id));
  for (const message of [...goalMessages, ...workspaceMessages]) {
    if (message.kind !== 'assistant' || message.turn !== 'job' || message.automationReport) continue;
    const jobId = message.jobId ?? legacyNames.get(message.jobName ?? '');
    if (!jobId) continue;
    const routineId = routineIdOf({ kind: 'manager-job', jobId });
    if (goalMessageIds.has(message.id)) jobMessages.push({ routineId, message, name: jobNames.get(jobId) ?? message.jobName ?? 'manager job' });
    if (!jobs.has(jobId) && !(goalMessageIds.has(message.id) && message.jobStartedTasks)) continue;
    // A reference reported in prose is useful for older goal turns only, and still needs an owned run.
    const refs = message.jobStartedTasks ?? (goalMessageIds.has(message.id) ? message.sourceTasks : undefined);
    for (const ref of refs ?? []) {
      if (!scoped(manager, goal, ref.projectId)) continue;
      const key = keyOf(ref);
      if (!candidates.has(key)) candidates.set(key, { ref, requestedAt: message.at, historical: true, routineId });
    }
  }

  const reports = new Map(goalMessages.flatMap((message) => message.kind === 'assistant' && message.automationReport
    ? [[keyOf(message.automationReport), message.automationReport] as const] : []));
  for (const report of reports.values()) {
    if (!scoped(manager, goal, report.projectId)) continue;
    const key = keyOf(report);
    const routineId = routineIdOf({ kind: 'automation', projectId: report.projectId, automationId: report.automationId });
    if (!candidates.has(key)) candidates.set(key, { ref: report, requestedAt: '', routineId, automationId: report.automationId });
  }
  return {
    projectIds: new Set([...sources.keys(), ...covered, ...goal.taskRefs.filter((ref) => scoped(manager, goal, ref.projectId)).map((ref) => ref.projectId), ...[...candidates.values()].map(({ ref }) => ref.projectId)]),
    sources,
    candidates,
    goalMessages,
    workspaceMessages,
    jobMessages,
    goal,
  };
}

type RoutineInput = ReturnType<typeof goalRoutineInput>;
export type MatchedRoutineRun = {
  routineId: string; ref: TaskRef; run: RunRecord; requestedAt: string; linkedAt: string; log?: AutomationLogRecord;
  /** A review of someone else's PR linked to a routine goal by hand: the routine's PR item, not a merge (item-57061c). */
  linked?: true;
};

export function goalRoutineTasks(
  manager: Manager,
  input: RoutineInput,
  runs: GoalRunsByProject,
  logsByProject?: ReadonlyMap<string, readonly AutomationLogRecord[]>,
): MatchedRoutineRun[] {
  const matches = new Map<string, MatchedRoutineRun>();
  const add = (candidate: Candidate, run: RunRecord) => {
    const { projectId, runId } = candidate.ref;
    const requestedAt = after(candidate.requestedAt, run.createdAt) ? candidate.requestedAt : run.createdAt;
    matches.set(keyOf(candidate.ref), {
      ref: { projectId, runId }, run, requestedAt, linkedAt: run.createdAt, routineId: candidate.routineId,
    });
  };
  for (const candidate of input.candidates.values()) {
    const { ref } = candidate;
    const run = runs.get(ref.projectId)?.get(ref.runId);
    if (!run || (candidate.historical && run.startedByManager?.id !== manager.id)) continue;
    if (candidate.automationId) {
      const origin = run.automation ?? run.automationTracker ?? run.automationTrigger;
      if (origin && origin.automationId !== candidate.automationId) continue;
    }
    add(candidate, run);
  }
  for (const ref of input.goal.taskRefs) {
    if (matches.has(keyOf(ref)) || !scoped(manager, input.goal, ref.projectId)) continue;
    const run = runs.get(ref.projectId)?.get(ref.runId);
    const origin = run && (run.automation ?? run.automationTracker ?? run.automationTrigger);
    if (!run || !origin) continue;
    const routineId = routineIdOf({ kind: 'automation', projectId: ref.projectId, automationId: origin.automationId });
    add({ ref, requestedAt: run.createdAt, routineId }, run);
  }
  const goalRoutine = input.goal.routineRefs[0];
  for (const ref of goalRoutine ? input.goal.taskRefs : []) {
    if (matches.has(keyOf(ref)) || ref.job || !scoped(manager, input.goal, ref.projectId)) continue;
    const run = runs.get(ref.projectId)?.get(ref.runId);
    if (!run || subjectOf(run, goalTaskPr(run))?.kind !== 'pr' || ownedGoalPrs(run, undefined, runs.get(ref.projectId)).length) continue;
    add({ ref, requestedAt: run.createdAt, routineId: routineIdOf(goalRoutine!) }, run);
    matches.get(keyOf(ref))!.linked = true;
  }
  for (const [projectId, automationIds] of input.sources) {
    const projectRuns = runs.get(projectId);
    for (const run of projectRuns?.values() ?? []) {
      const origin = run.automation ?? run.automationTracker ?? run.automationTrigger;
      if (!origin || !automationIds.has(origin.automationId)) continue;
      const ref = { projectId, runId: run.id };
      if (!matches.has(keyOf(ref))) add({ ref, requestedAt: run.createdAt, routineId: routineIdOf({ kind: 'automation', projectId, automationId: origin.automationId }) }, run);
    }
    for (const log of logsByProject?.get(projectId) ?? []) {
      if (!log.runId || !automationIds.has(log.automationId) || !['launched', 'manual', 'catch-up'].includes(log.result)) continue;
      // A fan-out item's task runs in the project that printed it (spec 2026-12-16 § 5).
      const runProject = log.projectId && log.projectId !== projectId ? log.projectId : projectId;
      if (runProject !== projectId && !scoped(manager, input.goal, runProject)) continue;
      const run = (runProject === projectId ? projectRuns : runs.get(runProject))?.get(log.runId);
      if (!run) continue;
      const origin = run.automation ?? run.automationTracker ?? run.automationTrigger;
      if (origin && (origin.automationId !== log.automationId || (log.receiptId && origin.receiptId !== log.receiptId))) continue;
      if (runProject !== projectId && !origin) continue;
      const ref = { projectId: runProject, runId: run.id };
      const key = keyOf(ref);
      if (!matches.has(key)) add({ ref, requestedAt: run.createdAt, routineId: routineIdOf({ kind: 'automation', projectId, automationId: log.automationId }) }, run);
      const entry = matches.get(key)!;
      if (!entry.log || entry.log.seq < log.seq) entry.log = log;
    }
  }
  return [...matches.values()];
}

function httpUrl(raw: string | undefined) {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    return /^(https?:)$/.test(url.protocol) && !url.username && !url.password ? url : undefined;
  } catch {
    return undefined;
  }
}

function subjectOf(run: RunRecord, pr: GoalRunPr | undefined, log?: AutomationLogRecord): Subject | undefined {
  const eventUrl = httpUrl(run.automation?.githubUrl ?? log?.githubUrl);
  const eventPr = routinePrRef(eventUrl?.href);
  if (eventPr) return { kind: 'pr', number: eventPr.number, url: eventPr.url };
  const trackerKey = run.automationTracker?.key ?? log?.trackerKey;
  if (trackerKey) {
    const url = httpUrl(run.automationTracker?.url ?? log?.trackerUrl);
    return { kind: 'issue', label: trackerKey, ...(url ? { url: url.href } : {}) };
  }
  const issueUrl = eventUrl ?? httpUrl(run.referencedIssueUrl);
  const issue = /\/issues\/([1-9]\d*)\/?$/.exec(issueUrl?.pathname ?? '')?.[1];
  if (issue && (eventUrl || !pr)) return { kind: 'issue', label: `#${issue}`, url: issueUrl!.href };
  const pin = reviewRunPrPin(run);
  const number = pin?.number ?? pr?.number;
  if (number) {
    const checkout = run.graphState?.outputs?.checkout?.reviewedPrUrl;
    const pinnedRepo = pin && 'repo' in pin && typeof pin.repo === 'string' ? pin.repo.toLowerCase() : undefined;
    const matches = (ref: RoutinePrRef | undefined): ref is RoutinePrRef => ref?.number === number &&
      (!pinnedRepo || pinnedRepo === `${ref.owner}/${ref.repo}`.toLowerCase());
    const recorded = [typeof checkout === 'string' ? checkout : undefined,
      ...(pin ? [run.referencedPullRequestUrl] : []), pr?.url, run.referencedPullRequestUrl, run.pullRequestUrl,
    ].map(routinePrRef).find(matches);
    const mentions = !recorded && run.task ? new Map(
      parsePrUrls(run.task).filter(matches).map((ref) => [ref.url.toLowerCase(), ref]),
    ) : undefined;
    const confirmed = recorded ?? (mentions?.size === 1 ? mentions.values().next().value : undefined);
    return { kind: 'pr', number, ...(confirmed ? { url: confirmed.url } : {}) };
  }
  const referencedIssue = run.markerRefs?.issue ?? run.issueNumber;
  return referencedIssue ? { kind: 'issue', label: `#${referencedIssue}` } : undefined;
}

/** These routine rows already have explicit PR coordinates and can hydrate off the read path. */
export function hasExactRoutinePr(match: MatchedRoutineRun): boolean {
  const subject = subjectOf(match.run, goalTaskPr(match.run), match.log);
  return subject?.kind === 'pr' && routinePrRef(subject.url) !== undefined;
}

function prOutcome(evidence: ForgeObservation | RoutinePrEnd | undefined): GoalRoutineItem['prOutcome'] {
  switch (evidence?.status) {
    case 'merged': return 'merged';
    case 'closed': return evidence.supersededBy ? 'folded' : 'closed';
    case 'review-required': return 'review-pending';
    case 'changes-requested': return 'changes-requested';
    case 'checks-failing': return 'ci-failing';
    case 'checks-pending': return 'ci-pending';
    case 'draft': return 'draft';
    case 'ready': return 'approved' in evidence && evidence.approved ? 'approved' : 'open';
    case 'open': return 'open';
  }
  return undefined;
}

function matchesAsk(message: Assistant, task: TaskRef, subject: Subject | undefined): boolean {
  const ask = message.ask;
  if (!ask) return false;
  const report = keyOf(task);
  const target = githubReviewPrRef(ask.preview?.prUrl);
  if (target && (subject?.kind !== 'pr' || target.number !== subject.number ||
    (subject.url && target.url.toLowerCase() !== subject.url.toLowerCase()))) return false;
  if (ask.preview?.report) return sameReport(ask.preview.report, task);
  const linked = ask.about?.flatMap((ref) => 'task' in ref ? [ref.task] : []) ?? [];
  if (linked.length) return linked.includes(report);
  if (target && subject?.kind === 'pr' && subject.url) return true;
  const sources = message.jobStartedTasks ?? message.sourceTasks;
  return sources?.length === 1 && keyOf(sources[0]!) === report;
}

function receiptFor(message: ManagerMessage, match: MatchedRoutineRun, subject: Subject | undefined) {
  if (message.kind !== 'assistant' || subject?.kind !== 'pr') return undefined;
  const receipt = message.reviewPublishReceipt;
  if (!receipt || receipt.prNumber !== subject.number) return undefined;
  if (receipt.status === 'discarded') return matchesAsk(message, match.ref, subject) ? receipt : undefined;
  if (!after(receipt.startedAt, match.requestedAt)) return undefined;
  const report = 'report' in receipt && typeof receipt.report === 'string' ? receipt.report : undefined;
  const key = receipt.taskQuestionKey && parseQuestionKey(receipt.taskQuestionKey);
  const linked = key && key.kind === 'task' ? keyOf(key) : undefined;
  if (receipt.taskQuestionKey && linked !== keyOf(match.ref)) return undefined;
  return (report !== undefined ? sameReport(report, match.ref) : linked === keyOf(match.ref)) || (!report && !linked && matchesAsk(message, match.ref, subject))
    ? receipt : undefined;
}

function verifiedPost(receipt: NonNullable<ReturnType<typeof receiptFor>>, match: MatchedRoutineRun, subject: Subject | undefined) {
  if (receipt.status !== 'posted' || subject?.kind !== 'pr' || !subject.url) return undefined;
  const pin = reviewRunPrPin(match.run);
  const head = 'headSha' in receipt && typeof receipt.headSha === 'string' ? receipt.headSha.toLowerCase() : undefined;
  if ('report' in receipt && receipt.report !== undefined) {
    if (!sameReport(receipt.report, match.ref)) return undefined;
    // An assess run with no PR checkout has no pin: its own card's posted review, at a recorded head, still counts (item-e188be).
    if (pin ? pin.number !== subject.number || head !== pin.headSha.toLowerCase() : head === undefined) return undefined;
  // A goal-chat card names only its PR: that PR's posted review closes the item, unless it reviewed another commit (item-57061c).
  } else if (pin && (pin.number !== subject.number || (head !== undefined && head !== pin.headSha.toLowerCase()))) return undefined;
  if (githubReviewPrRef(receipt.prUrl)?.url.toLowerCase() !== subject.url.toLowerCase()) return undefined;
  const result = httpUrl(receipt.reviewUrl);
  const fragment = receipt.publication === 'pr-comment' ? /^#issuecomment-[1-9]\d*$/ : /^#pullrequestreview-[1-9]\d*$/;
  if (!result || !fragment.test(result.hash) || (receipt.publication && !receipt.submittedAt)) return undefined;
  result.hash = '';
  return result.href.toLowerCase() === subject.url.toLowerCase() ? receipt.reviewUrl : undefined;
}

type ReviewVerdict = 'approve' | 'no-changes' | 'comment' | 'request-changes';
type CardQuestions = ReadonlyArray<{ readonly options: ReadonlyArray<{ readonly label: string }> }>;
type ReceiptEntry = { receipt: ReviewPublishReceipt; at: string; verdict?: ReviewVerdict | undefined };

/** A review card's verdict: its recommended state, else the option it marked "(recommended)". */
export function reviewCardVerdict(preview: QuestionPreview | undefined, questions: CardQuestions | undefined): ReviewVerdict | undefined {
  const state = preview?.recommendation?.state;
  if (state) return state;
  const label = questions?.flatMap((question) => question.options).find((option) => /\(recommended\)/i.test(option.label))?.label;
  if (!label) return undefined;
  if (/request[\s-]*changes/i.test(label)) return 'request-changes';
  if (/approve/i.test(label)) return 'approve';
  if (/no[\s-]*changes|nothing to post|don['’]?t post|do not post/i.test(label)) return 'no-changes';
  return /comment/i.test(label) ? 'comment' : undefined;
}

/** Settled without posting: the discard control, or an older card's "Post items: none" with no state and no body. */
function settledWithoutPosting(answer: string | undefined): boolean {
  if (!answer) return false;
  if (reviewPublishChoice(answer)?.action === 'discard' || answer.startsWith('Discard review')) return true;
  const kept = parsePreviewKept(answer);
  return kept !== undefined && kept.kept.length === 0 && !kept.state && kept.body !== 'keep';
}

interface VerifiedOutcome {
  resultUrl?: string;
  doneAt?: string;
}

function verifiedReviewResult(match: MatchedRoutineRun, subject: Subject | undefined): VerifiedOutcome | undefined {
  if (subject?.kind !== 'pr' || !subject.url) return undefined;
  const { run, requestedAt } = match;
  const pin = reviewRunPrPin(run);
  const result = run.routineResults?.find((entry) => entry.kind === 'review-posted' &&
    after(entry.at, requestedAt) && pin?.number === subject.number &&
    pin.headSha.toLowerCase() === entry.headSha.toLowerCase() &&
    routinePrRef(entry.url)?.url.toLowerCase() === subject.url?.toLowerCase());
  return result ? { resultUrl: result.url, doneAt: result.at } : undefined;
}

/** `resolved` follow-up markers from goal-chat turns, which only job turns used to read (item-226b11). */
export function chatResolvedKeys(messages: readonly ManagerMessage[]): Map<string, string> {
  const keys = new Map<string, string>();
  for (const message of messages) {
    if (message.kind !== 'assistant' || message.turn === 'job' || message.streaming || message.error) continue;
    const entries = [...message.routineFollowUps ?? [], ...readRoutineFollowUps(message.text).followUps];
    for (const entry of entries) {
      if (entry.state !== 'resolved') continue;
      const previous = keys.get(entry.key);
      if (!previous || previous < message.at) keys.set(entry.key, message.at);
    }
  }
  return keys;
}

function legacyRoutineRow(match: MatchedRoutineRun, subject: Subject | undefined, goal: Goal, review: boolean): GoalRoutineItem | undefined {
  if (goal.routineChecklistHistory) return undefined;
  const { ref, run } = match;
  const exact = subject?.kind === 'pr' ? routinePrRef(subject.url) : undefined;
  const id = exact ? routinePrItemId(exact)
    : `routine:${ref.projectId}/${subject?.kind === 'pr' ? `pr:${subject.number}`
      : subject?.kind === 'issue' ? `issue:${subject.label}` : `task:${ref.runId}`}`;
  const title = subject?.kind === 'pr' ? `${review ? 'Review' : 'Work on'} PR ${subject.number}`
    : subject?.kind === 'issue' ? `Work on ${subject.label}` : 'Routine run completed';
  return {
    id, title, task: ref, routineId: match.routineId, state: 'done',
    ...(run.finishedAt ? { doneAt: run.finishedAt } : {}),
    ...(subject ? { subject } : {}),
  };
}

/** One upsert per subject, with the latest launch as the only attempt eligible for a tick. */
export function projectGoalRoutineWork(
  matches: readonly MatchedRoutineRun[],
  input: RoutineInput,
  runs: GoalRunsByProject,
  context?: GoalPrContext,
  options?: RoutinePrOptions,
): GoalRoutineProjection & { aliases: ReadonlyMap<string, string>; checks: RoutinePrCheck[]; legacy: GoalRoutineItem[] } {
  const items = new Map<string, GoalRoutineItem>();
  const receiptMessages = [...input.goalMessages, ...input.workspaceMessages].filter((message) =>
    message.kind === 'assistant' && message.reviewPublishReceipt);
  const chatAsks = input.goalMessages.filter((message): message is Assistant => message.kind === 'assistant' && Boolean(message.ask));  const approvals = input.goalMessages.filter((message) => message.kind === 'action' && message.status === 'pending');
  const ordered = [...matches].sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt)
    || Date.parse(b.run.createdAt) - Date.parse(a.run.createdAt) || keyOf(a.ref).localeCompare(keyOf(b.ref)));
  const checks: RoutinePrCheck[] = [];
  const legacyIds = new Map<string, Set<string>>();
  const titles = new Map<string, string>();
  const legacyItems = new Map<string, GoalRoutineItem>();
  const explicit = new Set(input.goal.taskRefs.filter((ref) => !ref.job).map(keyOf));
  const candidates = ordered.flatMap((match) => {
    const { run, ref } = match;
    const pr = goalTaskPr(run, context?.get(ref.projectId));
    const previousSubject = subjectOf(run, pr, match.log);
    // Stored creation evidence is stronger than a branch match, which may be reused by an unrelated run.
    const opened = run.readOnly || run.prHead ? [] : ownedGoalPrs(run, undefined, runs.get(ref.projectId))
      .filter((pullRequest) => routinePrRef(pullRequest.url));
    const reviewAsks = run.asks?.filter((ask) => after(ask.askedAt, match.requestedAt) && ask.preview?.kind === 'review') ?? [];
    const hasReviewEvidence = previousSubject?.kind === 'pr' && (
      reviewAsks.length > 0 ||
      chatAsks.some((message) => message.ask?.preview?.kind === 'review' && after(message.at, match.requestedAt) && matchesAsk(message, ref, previousSubject)) ||
      receiptMessages.some((message) => receiptFor(message, match, previousSubject) !== undefined) ||
      verifiedReviewResult(match, previousSubject) !== undefined
    );
    const legacy = legacyRoutineRow(match, previousSubject, input.goal, hasReviewEvidence);
    if (legacy && !legacyItems.has(legacy.id)) legacyItems.set(legacy.id, legacy);
    if (legacy && explicit.has(keyOf(ref)) && !input.candidates.has(keyOf(ref)) && !match.log) {
      const origin = run.automation ?? run.automationTracker ?? run.automationTrigger;
      const matchedBefore = origin && input.sources.get(ref.projectId)?.has(origin.automationId);
      const fallbackId = pr ? `pr:${ref.projectId}#${pr.number}` : `task:${keyOf(ref)}`;
      if (!matchedBefore) {
        legacyItems.delete(legacy.id);
        const carriedByOtherMine = input.goal.checklist?.mine?.some((item) =>
          !item.done && item.id !== fallbackId && item.task && keyOf(item.task) === keyOf(ref));
        const shown = !carriedByOtherMine && (pr || ['queued', 'in_progress', 'waiting_on_you', 'failed'].includes(deriveTaskState(run)) ||
          input.goal.checklist?.ticked?.[fallbackId] === true ||
          input.goal.checklist?.mine?.some((item) => item.id === fallbackId && item.task && keyOf(item.task) === keyOf(ref)));
        if (shown && !legacyItems.has(fallbackId)) legacyItems.set(fallbackId, { ...legacy, id: fallbackId });
      }
    }
    return [
      ...opened.map((pullRequest) => ({
        subject: { kind: 'pr', number: pullRequest.number, ...(pullRequest.url ? { url: pullRequest.url } : {}) } as const,
        pullRequest, review: false,
      })),
      ...(hasReviewEvidence || (match.linked && previousSubject?.kind === 'pr') ? [{ subject: previousSubject!, pullRequest: pr, review: true }] : []),
    ].map(({ subject: initialSubject, pullRequest, review }) => {
      let subject = initialSubject;
      const pin = review ? reviewRunPrPin(run) : undefined;
      const exact = routinePrRef(subject.url ?? options?.defaultUrl?.(ref.projectId, subject.number));
      const fallbackMatchesPin = !pin || !('repo' in pin) || typeof pin.repo !== 'string' ||
        (exact && pin.repo.toLowerCase() === `${exact.owner}/${exact.repo}`.toLowerCase());
      const target = subject.url || fallbackMatchesPin ? exact : undefined;
      if (target) subject = { ...subject, url: target.url };
      const legacy = `routine:${ref.projectId}/pr:${subject.number}`;
      const id = target ? routinePrItemId(target) : legacy;
      const ids = legacyIds.get(legacy) ?? new Set<string>();
      ids.add(id);
      legacyIds.set(legacy, ids);
      const samePr = (value: GoalRunPr | undefined) => value && value.number === subject.number &&
        (!target || routinePrRef(value.url)?.url.toLowerCase() === target.url.toLowerCase());
      const title = goalChecklistOutcome([
        samePr(pr) ? pr?.title : undefined,
        samePr(pullRequest) ? pullRequest?.title : undefined,
        target && routinePrRef(match.log?.githubUrl)?.url.toLowerCase() === target.url.toLowerCase() ? match.log?.githubTitle : undefined,
      ], subject.number);
      if (title && !titles.has(id)) titles.set(id, title);
      return { match, subject, exact: target, id, legacy, review, owned: !review };
    });
  });
  const aliases = new Map([...legacyIds].flatMap(([legacy, ids]) => {
    const id = ids.size === 1 ? ids.values().next().value : undefined;
    return id && legacy !== id ? [[legacy, id] as const] : [];
  }));
  for (const { match, subject, exact, id, legacy, review, owned } of candidates) {
    const { ref, run, requestedAt } = match;
    if (items.has(id)) continue;

    const root = context?.get(ref.projectId)?.root;
    const lookup = exact && (options?.observe
      ? options.observe(ref.projectId, exact, run.finishedAt)
      : root ? readExactPrStatus(root, exact) : undefined);
    const observed = lookup && routinePrRef(lookup.url)?.url.toLowerCase() === exact?.url.toLowerCase() ? lookup : undefined;
    const previous = exact && options?.saved?.[id];
    const durable = previous && exact && routinePrRef(previous.url)?.url.toLowerCase() === exact.url.toLowerCase() ? previous : undefined;
    const current = observed && (!durable || (durable.status !== 'merged' && observed.checkedAt >= durable.checkedAt)) ? observed : undefined;
    const evidence = current ?? durable;
    const ended = evidence?.status === 'merged' || evidence?.status === 'closed';
    const end = current && (current.status === 'merged' || current.status === 'closed') && exact
      ? { status: current.status, url: exact.url, checkedAt: current.checkedAt,
        ...(current.title ? { title: current.title } : {}),
        ...(current.endedAt && Number.isFinite(Date.parse(current.endedAt)) ? { endedAt: current.endedAt } : {}),
        ...(current.supersededBy ? { supersededBy: current.supersededBy } : {}),
      } : undefined;
    if (current && exact) {
      checks.push({
        itemId: id, projectId: ref.projectId, runId: ref.runId, number: exact.number,
        url: exact.url, checkedAt: current.checkedAt, ...(end ? { end } : {}),
      });
    }
    const status = prOutcome(evidence) ?? (subject?.kind === 'pr' && options?.checking?.(ref.projectId, exact)
      ? 'checking' : undefined);
    const superseded = routinePrRef(evidence?.supersededBy);
    const description = goalChecklistOutcome([evidence?.title, titles.get(id), durable?.title], subject.number);
    const title = ended ? description ?? (status === 'folded' ? 'Work moved to another pull request'
        : status === 'merged' ? 'Pull request merged' : 'Pull request closed without merging')
        : description && owned ? description : `${review ? 'Review' : 'Review changes in'} PR ${subject.number}${description ? `: ${description}` : ''}`;

    const asks = run.asks?.filter((ask) => ask.preview?.kind === 'review' && after(ask.askedAt, requestedAt)) ?? [];
    const goalAsks = chatAsks.filter((message) => message.ask?.preview?.kind === 'review' && after(message.at, requestedAt) && matchesAsk(message, ref, subject));
    const notPosted = (at: string, preview: QuestionPreview | undefined, questions: CardQuestions | undefined, receipt: ReviewPublishReceipt = { status: 'discarded' }): ReceiptEntry =>
      ({ receipt, at, verdict: reviewCardVerdict(preview, questions) });
    const receipts: ReceiptEntry[] = [
      ...receiptMessages.flatMap((message): ReceiptEntry[] => {
        const receipt = receiptFor(message, match, subject);
        if (!receipt) return [];
        const card = message.kind === 'assistant' ? message.ask : undefined;
        return [receipt.status === 'discarded' ? notPosted(message.at, card?.preview, card?.questions, receipt) : { receipt, at: receipt.startedAt }];
      }),
      // An older card answered "Post items: none" without a state wrote no receipt.
      ...(review ? goalAsks.filter((message) => !message.reviewPublishReceipt && message.askAnswer !== undefined && settledWithoutPosting(message.askAnswer))
        .map((message) => notPosted(message.at, message.ask?.preview, message.ask?.questions)) : []),
      // A task's own card keeps its publication after it closes.
      ...(review && subject?.kind === 'pr' ? run.asks?.flatMap((ask): ReceiptEntry[] => {
        const receipt = ask.reviewPublication?.receipt;
        if (receipt?.status !== 'discarded' || (receipt.prNumber ?? subject.number) !== subject.number) return [];
        return [notPosted(ask.closed?.at ?? ask.askedAt, ask.reviewPublication?.preview ?? ask.preview, ask.questions, receipt)];
      }) ?? [] : []),
    ].filter(({ at }) => after(at, requestedAt)).sort((a, b) => b.at.localeCompare(a.at));
    const newestDraft = [...asks.filter((ask) => ask.preview?.kind === 'review').map((ask) => ask.askedAt),
      ...goalAsks.filter((message) => message.ask?.preview?.kind === 'review').map((message) => message.at)].sort().at(-1);
    const latestEntry = receipts.find(({ at }) => !newestDraft || after(at, newestDraft));
    const latest = latestEntry?.receipt;
    const posted = latest && verifiedPost(latest, match, subject);
    // Settled with Don't post: an approve or no-changes verdict has nothing left to post (OPEN-QUESTIONS, review not posted).
    const reviewNotPosted = review && latest?.status === 'discarded'
      ? latestEntry?.verdict === 'approve' || latestEntry?.verdict === 'no-changes' ? 'nothing-to-post' as const : 'needs-decision' as const
      : undefined;
    const semiAuto = Boolean(latest || asks.some((ask) => ask.preview?.kind === 'review') || goalAsks.some((message) => message.ask?.preview?.kind === 'review'));
    const postedResult = posted ? run.routineResults?.find((entry) =>
      entry.kind === 'review-posted' && entry.url === posted && after(entry.at, requestedAt)) : undefined;
    const doneAt = latest?.status === 'posted' ? latest.submittedAt ?? postedResult?.at : undefined;
    const receiptOutcome = posted ? { resultUrl: posted, ...(doneAt ? { doneAt } : {}) }
      : reviewNotPosted === 'nothing-to-post' ? { doneAt: latestEntry!.at }
        : semiAuto ? undefined : verifiedReviewResult(match, subject);
    const settled: VerifiedOutcome | undefined = ended && exact
      ? { resultUrl: receiptOutcome?.resultUrl ?? superseded?.url ?? exact.url, ...(evidence.endedAt && Number.isFinite(Date.parse(evidence.endedAt)) ? { doneAt: evidence.endedAt } : {}) }
      // An open PR still closes a review item once its review is posted (item-57061c).
      : evidence && !review ? undefined : receiptOutcome;

    const chatDecision = goalAsks.filter(openAsk).at(-1) ?? approvals.filter((message) =>
      message.kind === 'action' && after(message.proposedAt ?? message.at, requestedAt) &&
      message.action.type === 'merge-pr' && message.action.projectId === ref.projectId &&
      subject?.kind === 'pr' && message.action.number === subject.number && legacyIds.get(legacy)?.size === 1).at(-1);
    const taskAsk = asks.filter((ask) => !ask.closed &&
      (!latest || latest.status === 'discarded' || after(ask.askedAt, latest.startedAt))).at(-1);
    const taskState = deriveTaskState(run);
    const decision: Decision | undefined = chatDecision ? { kind: 'goal-message', messageId: chatDecision.id }
      : taskAsk ? { kind: 'task-question', requestId: taskAsk.requestId } : undefined;
    // An approved PR leaves its reviewer nothing to do unless a card still asks (item-226b11).
    const outcome: VerifiedOutcome | undefined = settled ?? (review && !decision && status === 'approved'
      ? {} : undefined);
    const unverifiedDraft = review && Boolean(latest && latest.status !== 'discarded') && !receiptOutcome;
    // A review left unposted still needs a decision, unless its PR has since ended.
    const undecided = reviewNotPosted === 'needs-decision' && !run.prEnded && !ended;
    if (!owned && !match.linked && !outcome && !decision && !unverifiedDraft && !receiptOutcome && !undecided) continue;
    const state = outcome ? 'done' : decision ? 'awaiting-you'
      : latest?.status === 'posting' ? 'working'
        : latest?.status === 'failed' ? 'failed'
          : taskState === 'queued' ? 'queued'
            : taskState === 'in_progress' ? 'working'
              : unverifiedDraft ? 'unconfirmed' : 'open';
    // A row waiting on a review card names the ask: post your review (item-226b11).
    // A failed post may have reached GitHub anyway: the user checks it, then retries or dismisses (item-e188be).
    const postFailed = state === 'failed' && review && latest?.status === 'failed';
    const asked = state === 'awaiting-you' && review && !ended ? `Post your review of PR ${subject.number}${description ? `: ${description}` : ''}`
      : postFailed ? `Posting your review of PR ${subject.number} failed: check it on GitHub, then retry or dismiss` : title;
    items.set(id, {
      id, title: asked, task: ref, state, routineId: match.routineId,
      ...(status ? { prOutcome: status } : {}),
      ...(status === 'folded' && superseded ? { supersededBy: { number: superseded.number, url: superseded.url } } : {}),
      ...(subject ? { subject } : {}),
      ...(state === 'awaiting-you' && decision ? { decision } : {}),
      ...(outcome?.resultUrl ? { resultUrl: outcome.resultUrl } : {}),
      ...(outcome?.doneAt ? { doneAt: outcome.doneAt } : {}),
      ...(reviewNotPosted ? { reviewNotPosted } : {}),
      ...(postFailed ? { needsYou: true } : {}),
    });
  }
  const byId = new Map([...input.workspaceMessages, ...input.goalMessages].map((message) => [message.id, message]));
  const held = new Set([...items.values()].flatMap((item) => item.decision?.kind === 'goal-message' ? [item.decision.messageId] : []));
  // A question about a PR that has since merged or closed no longer waits on the user.
  const endedPrs = new Set([...items.values()].flatMap((item) =>
    item.subject?.kind === 'pr' && item.subject.url && ['merged', 'closed', 'folded'].includes(item.prOutcome ?? '') ? [item.subject.url.toLowerCase()] : []));
  const endedUrls = new Set([...endedPrs, ...Object.values(options?.saved ?? {}).flatMap((end) =>
    end.status === 'merged' || end.status === 'closed' ? [routinePrRef(end.url)?.url.toLowerCase() ?? ''] : [])]);
  const followUps = projectRoutineFollowUps(ordered.map((match) => ({
    ...match,
    subject: subjectOf(match.run, undefined, match.log),
  })), input.jobMessages, chatAsks.filter((message) => !message.jobId && !message.jobName), (message, match) =>
    matchesAsk(message, match.ref, match.subject), {
    liveCard: (message) => liveReplacement(byId, message),
    held,
    prEnded: (match) => {
      const url = match.subject?.kind === 'pr' ? routinePrRef(match.subject.url ?? options?.defaultUrl?.(match.ref.projectId, match.subject.number))?.url : undefined;
      return url !== undefined && endedPrs.has(url.toLowerCase());
    },
    urlEnded: (url) => {
      const pr = routinePrRef(url);
      return pr !== undefined && endedUrls.has(pr.url.toLowerCase());
    },
    resolvedKeys: chatResolvedKeys(input.goalMessages),
  });
  for (const item of followUps) items.set(item.id, item);
  const legacy = [...legacyItems.values()].filter((item) => !items.has(aliases.get(item.id) ?? item.id));
  return { tasks: matches.map(({ ref, linkedAt }) => ({ ...ref, linkedAt })), items: [...items.values()], legacy, aliases, checks };
}
