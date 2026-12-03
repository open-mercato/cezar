import {
  deriveTaskState,
  githubReviewPrRef,
  goalChecklistOutcome,
  parseQuestionKey,
  reviewRunPrPin,
  type AutomationLogRecord,
  type Goal,
  type GoalRoutineItem,
  type GoalTaskRef,
  type Manager,
  type ManagerMessage,
} from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { readCachedPrStatus } from '../server/forge/github.ts';
import { taskChecklistOutcome } from './goal-items.ts';
import { goalTaskPr, ownedGoalPrs, type GoalPrContext, type GoalRunPr, type GoalRunsByProject } from './goal-prs.ts';
import { openAsk } from './questions.ts';

type TaskRef = Pick<GoalTaskRef, 'projectId' | 'runId'>;
type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>;
type Subject = NonNullable<GoalRoutineItem['subject']>;
type Decision = NonNullable<GoalRoutineItem['decision']>;
type Candidate = {
  ref: TaskRef;
  requestedAt: string;
  historical?: boolean;
  automation?: boolean;
};
export type GoalRoutineTask = TaskRef & { linkedAt: string };
export type GoalRoutineProjection = { tasks: GoalRoutineTask[]; items: GoalRoutineItem[] };

const keyOf = ({ projectId, runId }: TaskRef) => `${projectId}/${runId}`;
const after = (at: string | undefined, floor: string): at is string => at !== undefined && Date.parse(at) >= Date.parse(floor);
const scoped = (manager: Manager, goal: Goal, projectId: string) =>
  (manager.projects === 'all' || manager.projects.includes(projectId)) &&
  (!goal.projects?.length || goal.projects.includes(projectId));

export function goalRoutineInput(
  manager: Manager,
  goal: Goal,
  goalMessages: readonly ManagerMessage[],
  workspaceMessages: readonly ManagerMessage[] = [],
) {
  const jobNames = new Map(manager.jobs.map((job) => [job.id, job.name]));
  const jobs = new Set(goal.routineRefs.flatMap((ref) => ref.kind === 'manager-job' && jobNames.has(ref.jobId) ? [ref.jobId] : []));
  const sources = new Map<string, Set<string>>();
  const candidates = new Map<string, Candidate>();
  for (const ref of goal.routineRefs) {
    if (ref.kind !== 'automation' || !scoped(manager, goal, ref.projectId)) continue;
    const ids = sources.get(ref.projectId) ?? new Set<string>();
    ids.add(ref.automationId);
    sources.set(ref.projectId, ids);
  }
  for (const ref of goal.taskRefs) {
    // A job that has since been paused, unlinked or removed still started this goal's task.
    if (ref.job && scoped(manager, goal, ref.projectId)) {
      candidates.set(keyOf(ref), { ref, requestedAt: ref.job.requestedAt });
    }
  }

  const legacyNames = new Set([...jobs].map((id) => jobNames.get(id)));
  const goalMessageIds = new Set(goalMessages.map((message) => message.id));
  for (const message of [...goalMessages, ...workspaceMessages]) {
    if (message.kind !== 'assistant' || message.turn !== 'job' || message.automationReport) continue;
    if (message.jobId ? !jobs.has(message.jobId) : !message.jobName || !legacyNames.has(message.jobName)) continue;
    // A reference reported in prose is useful for older goal turns only, and still needs an owned run.
    const refs = message.jobStartedTasks ?? (goalMessageIds.has(message.id) ? message.sourceTasks : undefined);
    for (const ref of refs ?? []) {
      if (!scoped(manager, goal, ref.projectId)) continue;
      const key = keyOf(ref);
      if (!candidates.has(key)) candidates.set(key, { ref, requestedAt: message.at, historical: true });
    }
  }

  const reports = new Map(goalMessages.flatMap((message) => message.kind === 'assistant' && message.automationReport
    ? [[keyOf(message.automationReport), message.automationReport] as const] : []));
  for (const report of reports.values()) {
    if (!sources.get(report.projectId)?.has(report.automationId)) continue;
    const key = keyOf(report);
    if (!candidates.has(key)) candidates.set(key, { ref: report, requestedAt: '', automation: true });
  }
  return {
    projectIds: new Set([...sources.keys(), ...[...candidates.values()].map(({ ref }) => ref.projectId)]),
    sources,
    candidates,
    reports,
    goalMessages,
    workspaceMessages,
  };
}

type RoutineInput = ReturnType<typeof goalRoutineInput>;
type Matched = { ref: TaskRef; run: RunRecord; requestedAt: string; linkedAt: string; log?: AutomationLogRecord };

export function goalRoutineTasks(
  manager: Manager,
  input: RoutineInput,
  runs: GoalRunsByProject,
  logsByProject?: ReadonlyMap<string, readonly AutomationLogRecord[]>,
): Matched[] {
  const matches = new Map<string, Matched>();
  const add = (candidate: Candidate, run: RunRecord) => {
    const { projectId, runId } = candidate.ref;
    const requestedAt = after(candidate.requestedAt, run.createdAt) ? candidate.requestedAt : run.createdAt;
    matches.set(keyOf(candidate.ref), {
      ref: { projectId, runId }, run, requestedAt, linkedAt: run.createdAt,
    });
  };
  for (const candidate of input.candidates.values()) {
    const { ref } = candidate;
    const run = runs.get(ref.projectId)?.get(ref.runId);
    if (!run || (candidate.historical && run.startedByManager?.id !== manager.id)) continue;
    if (candidate.automation) {
      const report = input.reports.get(keyOf(ref));
      const origin = run.automation ?? run.automationTracker ?? run.automationTrigger;
      if (origin && origin.automationId !== report?.automationId) continue;
    }
    add(candidate, run);
  }
  for (const [projectId, automationIds] of input.sources) {
    const projectRuns = runs.get(projectId);
    for (const run of projectRuns?.values() ?? []) {
      const origin = run.automation ?? run.automationTracker ?? run.automationTrigger;
      if (!origin || !automationIds.has(origin.automationId)) continue;
      const ref = { projectId, runId: run.id };
      if (!matches.has(keyOf(ref))) add({ ref, requestedAt: run.createdAt, automation: true }, run);
    }
    for (const log of logsByProject?.get(projectId) ?? []) {
      if (!log.runId || !automationIds.has(log.automationId) || !['launched', 'manual', 'catch-up'].includes(log.result)) continue;
      const run = projectRuns?.get(log.runId);
      if (!run) continue;
      const origin = run.automation ?? run.automationTracker ?? run.automationTrigger;
      if (origin && (origin.automationId !== log.automationId || (log.receiptId && origin.receiptId !== log.receiptId))) continue;
      const ref = { projectId, runId: run.id };
      const key = keyOf(ref);
      if (!matches.has(key)) add({ ref, requestedAt: run.createdAt }, run);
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
  const eventPr = githubReviewPrRef(eventUrl?.href);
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
    const matching = [pr?.url, run.referencedPullRequestUrl, run.pullRequestUrl]
      .map(githubReviewPrRef).find((candidate) => candidate?.number === number);
    return { kind: 'pr', number, ...(matching ? { url: matching.url } : {}) };
  }
  const referencedIssue = run.markerRefs?.issue ?? run.issueNumber;
  return referencedIssue ? { kind: 'issue', label: `#${referencedIssue}` } : undefined;
}

function routineTitle(run: RunRecord, subject: Subject | undefined, pr: GoalRunPr | undefined, review: boolean, log?: AutomationLogRecord) {
  const ownTitle = run.titleSummary ?? run.title;
  if (subject?.kind !== 'pr') return goalChecklistOutcome([log?.trackerTitle, log?.githubTitle, ownTitle]) ??
    taskChecklistOutcome(run) ?? (subject ? `Work on ${subject.label}` : 'Complete routine work');
  const prefixed = /^(?:re-?)?review\s+(?:(?:pr|pull request)\s*#?\s*|#)\d+\s*[:–—-]\s*(.+)$/i.exec(ownTitle)?.[1];
  const outcome = goalChecklistOutcome([pr?.number === subject.number ? pr.title : undefined, log?.githubTitle, prefixed, ownTitle], subject.number) ??
    taskChecklistOutcome(run, subject.number);
  return `${review ? 'Review' : 'Work on'} PR ${subject.number}${outcome ? `: ${outcome}` : ''}`;
}

function matchesAsk(message: Assistant, task: TaskRef, subject: Subject | undefined): boolean {
  const ask = message.ask;
  if (!ask) return false;
  const report = keyOf(task);
  const target = githubReviewPrRef(ask.preview?.prUrl);
  if (target && (subject?.kind !== 'pr' || target.number !== subject.number ||
    (subject.url && target.url.toLowerCase() !== subject.url.toLowerCase()))) return false;
  if (ask.preview?.report) return ask.preview.report === report;
  const linked = ask.about?.flatMap((ref) => 'task' in ref ? [ref.task] : []) ?? [];
  if (linked.length) return linked.includes(report);
  if (target && subject?.kind === 'pr' && subject.url) return true;
  const sources = message.jobStartedTasks ?? message.sourceTasks;
  return sources?.length === 1 && keyOf(sources[0]!) === report;
}

function receiptFor(message: ManagerMessage, match: Matched, subject: Subject | undefined) {
  if (message.kind !== 'assistant' || subject?.kind !== 'pr') return undefined;
  const receipt = message.reviewPublishReceipt;
  if (!receipt || receipt.prNumber !== subject.number) return undefined;
  if (receipt.status === 'discarded') return matchesAsk(message, match.ref, subject) ? receipt : undefined;
  if (!after(receipt.startedAt, match.requestedAt)) return undefined;
  const report = 'report' in receipt && typeof receipt.report === 'string' ? receipt.report : undefined;
  const key = receipt.taskQuestionKey && parseQuestionKey(receipt.taskQuestionKey);
  const linked = key && key.kind === 'task' ? keyOf(key) : undefined;
  if (receipt.taskQuestionKey && linked !== keyOf(match.ref)) return undefined;
  return (report ?? linked) === keyOf(match.ref) || (!report && !linked && matchesAsk(message, match.ref, subject))
    ? receipt : undefined;
}

function verifiedPost(receipt: NonNullable<ReturnType<typeof receiptFor>>, match: Matched, subject: Subject | undefined) {
  if (receipt.status !== 'posted' || subject?.kind !== 'pr' || !subject.url) return undefined;
  const pin = reviewRunPrPin(match.run);
  if (!pin || pin.number !== subject.number || !('report' in receipt) || receipt.report !== keyOf(match.ref) ||
    !('headSha' in receipt) || typeof receipt.headSha !== 'string' || receipt.headSha.toLowerCase() !== pin.headSha.toLowerCase()) return undefined;
  if (githubReviewPrRef(receipt.prUrl)?.url.toLowerCase() !== subject.url.toLowerCase()) return undefined;
  const result = httpUrl(receipt.reviewUrl);
  const fragment = receipt.publication === 'pr-comment' ? /^#issuecomment-[1-9]\d*$/ : /^#pullrequestreview-[1-9]\d*$/;
  if (!result || !fragment.test(result.hash) || (receipt.publication && !receipt.submittedAt)) return undefined;
  result.hash = '';
  return result.href.toLowerCase() === subject.url.toLowerCase() ? receipt.reviewUrl : undefined;
}

function sameArtifact(left: string, right: string) {
  const key = (raw: string) => {
    const url = httpUrl(raw);
    return url && `${url.origin.toLowerCase()}${url.pathname.replace(/\/$/, '')}`;
  };
  return key(left) === key(right) && key(left) !== undefined;
}

interface VerifiedOutcome {
  resultUrl?: string;
  doneAt?: string;
}

function verifiedOutcome(match: Matched, subject: Subject | undefined, review: boolean, semiAuto: boolean, runs: GoalRunsByProject, context?: GoalPrContext): VerifiedOutcome | undefined {
  const { run, ref, requestedAt } = match;
  const source = context?.get(ref.projectId);
  const pin = reviewRunPrPin(run);
  const result = run.routineResults?.find((entry) => {
    if (!after(entry.at, requestedAt) || (subject?.url && !sameArtifact(entry.url, subject.url))) return false;
    if (entry.kind !== 'review-posted') return true;
    return subject?.kind === 'pr' && Boolean(subject.url && pin?.number === subject.number &&
      pin.headSha.toLowerCase() === entry.headSha.toLowerCase());
  });
  if (!semiAuto && result && (result.kind !== 'pr-merged' || subject?.kind === 'pr')) return { resultUrl: result.url, doneAt: result.at };
  if (review && semiAuto) return undefined;
  const own = ownedGoalPrs(run, source, runs.get(ref.projectId)).find((pr) => pr.status === 'merged' && after(pr.endedAt, requestedAt));
  if (own) {
    const url = httpUrl(own.url);
    return { ...(url ? { resultUrl: url.href } : {}), ...(own.endedAt ? { doneAt: own.endedAt } : {}) };
  }
  if (!review && run.landing?.status === 'landed' && after(run.landing.at, requestedAt)) return { doneAt: run.landing.at };
  if (subject?.kind === 'pr' && subject.url) {
    const cached = source && readCachedPrStatus(source.root, subject.number);
    const forgeEnd = cached && cached.url?.toLowerCase() === subject.url.toLowerCase() && cached.endedAt ? cached : undefined;
    const end = forgeEnd ?? (run.prEnded?.number === subject.number ? { status: run.prEnded.state, endedAt: run.prEnded.at } : undefined);
    if (after(end?.endedAt, requestedAt) && (end?.status === 'merged' || (review && end?.status === 'closed'))) {
      return { resultUrl: subject.url, doneAt: end.endedAt };
    }
  }
  return undefined;
}

/** One upsert per subject, with the latest launch as the only attempt eligible for a tick. */
export function projectGoalRoutineWork(
  matches: readonly Matched[],
  input: RoutineInput,
  runs: GoalRunsByProject,
  context?: GoalPrContext,
): GoalRoutineProjection {
  const items = new Map<string, GoalRoutineItem>();
  const receiptMessages = [...input.goalMessages, ...input.workspaceMessages].filter((message) =>
    message.kind === 'assistant' && message.reviewPublishReceipt);
  const chatAsks = input.goalMessages.filter((message): message is Assistant => message.kind === 'assistant' && Boolean(message.ask));
  const approvals = input.goalMessages.filter((message) => message.kind === 'action' && message.status === 'pending');
  const ordered = [...matches].sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt)
    || Date.parse(b.run.createdAt) - Date.parse(a.run.createdAt) || keyOf(a.ref).localeCompare(keyOf(b.ref)));
  for (const match of ordered) {
    const { ref, run, requestedAt } = match;
    const pr = goalTaskPr(run, context?.get(ref.projectId));
    const subject = subjectOf(run, pr, match.log);
    const review = subject?.kind === 'pr' && (/review/i.test(run.workflow) || /^(?:re-?)?review\b/i.test(run.titleSummary ?? run.title));
    const subjectId = subject?.kind === 'pr' ? `pr:${subject.number}`
      : subject?.kind === 'issue' ? `issue:${subject.label}` : `task:${ref.runId}`;
    const id = `routine:${ref.projectId}/${subjectId}`;
    if (items.has(id)) continue;

    const asks = run.asks?.filter((ask) => after(ask.askedAt, requestedAt)) ?? [];
    const goalAsks = chatAsks.filter((message) => after(message.at, requestedAt) && matchesAsk(message, ref, subject));
    const receipts = receiptMessages.flatMap((message) => {
      const receipt = receiptFor(message, match, subject);
      return receipt ? [{ receipt, at: receipt.status === 'discarded' ? message.at : receipt.startedAt }] : [];
    }).filter(({ at }) => after(at, requestedAt)).sort((a, b) => b.at.localeCompare(a.at));
    const newestDraft = [...asks.filter((ask) => ask.preview?.kind === 'review').map((ask) => ask.askedAt),
      ...goalAsks.filter((message) => message.ask?.preview?.kind === 'review').map((message) => message.at)].sort().at(-1);
    const latest = receipts.find(({ at }) => !newestDraft || after(at, newestDraft))?.receipt;
    const posted = latest && verifiedPost(latest, match, subject);
    const semiAuto = Boolean(latest || asks.some((ask) => ask.preview?.kind === 'review') || goalAsks.some((message) => message.ask?.preview?.kind === 'review'));
    const postedResult = posted ? run.routineResults?.find((entry) =>
      entry.kind === 'review-posted' && entry.url === posted && after(entry.at, requestedAt)) : undefined;
    const doneAt = latest?.status === 'posted' ? latest.submittedAt ?? postedResult?.at : undefined;
    const outcome: VerifiedOutcome | undefined = posted
      ? { resultUrl: posted, ...(doneAt ? { doneAt } : {}) }
      : verifiedOutcome(match, subject, review, semiAuto, runs, context);

    const chatDecision = goalAsks.filter(openAsk).at(-1) ?? approvals.filter((message) =>
      message.kind === 'action' && after(message.at, requestedAt) &&
      message.action.type === 'merge-pr' && message.action.projectId === ref.projectId &&
      subject?.kind === 'pr' && message.action.number === subject.number).at(-1);
    const taskAsk = asks.filter((ask) => !ask.closed &&
      (!latest || latest.status === 'discarded' || after(ask.askedAt, latest.startedAt))).at(-1);
    const taskState = deriveTaskState(run);
    const decision: Decision | undefined = chatDecision ? { kind: 'goal-message', messageId: chatDecision.id }
      : taskAsk ? { kind: 'task-question', requestId: taskAsk.requestId }
        : taskState === 'waiting_on_you' && run.awaitingAnswerSince && !latest && !run.prEnded
          ? { kind: 'task-reply' } : undefined;
    const state = outcome ? 'done' : decision ? 'awaiting-you'
      : latest?.status === 'posting' ? 'working'
        : latest?.status === 'failed' ? 'failed'
          : taskState === 'queued' ? 'queued'
            : taskState === 'in_progress' ? 'working'
              : taskState === 'failed' || taskState === 'cancelled' ? 'failed' : 'unconfirmed';
    items.set(id, {
      id, title: routineTitle(run, subject, pr, review, match.log), task: ref, state,
      ...(subject ? { subject } : {}),
      ...(state === 'awaiting-you' && decision ? { decision } : {}),
      ...(outcome?.resultUrl ? { resultUrl: outcome.resultUrl } : {}),
      ...(outcome?.doneAt ? { doneAt: outcome.doneAt } : {}),
    });
  }
  return { tasks: matches.map(({ ref, linkedAt }) => ({ ...ref, linkedAt })), items: [...items.values()] };
}
