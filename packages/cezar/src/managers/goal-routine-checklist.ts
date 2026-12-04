import { createHash } from 'node:crypto';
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
import { isGithubHost } from '../github-hosts.ts';
import { parsePrUrls } from '../workflows/pr-checkout.ts';
import { readExactPrStatus } from '../server/forge/github.ts';
import type { RoutinePrCheck, RoutinePrEnd } from './goal-tick-history.ts';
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
export type GoalRoutineProjection = { tasks: GoalRoutineTask[]; items: GoalRoutineItem[]; aliases?: ReadonlyMap<string, string> };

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
export function hasExactRoutinePr(match: Matched): boolean {
  const subject = subjectOf(match.run, goalTaskPr(match.run), match.log);
  return subject?.kind === 'pr' && routinePrRef(subject.url) !== undefined;
}

function prSubjectTitle(run: RunRecord, number: number, pr: GoalRunPr | undefined, log?: AutomationLogRecord) {
  const ownTitle = run.titleSummary ?? run.title;
  const prefixed = /^(?:(?:re-?)?review|work on)\s+(?:(?:pr|pull request)\s*#?\s*|#)\d+\s*[:–—-]\s*(.+)$/i.exec(ownTitle)?.[1];
  return goalChecklistOutcome([pr?.title, log?.githubTitle, prefixed,
    /^(?:(?:re-?)?review|work on)\s+(?:pr|pull request|#)/i.test(ownTitle) ? undefined : ownTitle], number);
}

function nonPrTitle(run: RunRecord, subject: Subject | undefined, log?: AutomationLogRecord) {
  return goalChecklistOutcome([log?.trackerTitle, log?.githubTitle, run.titleSummary ?? run.title]) ??
    taskChecklistOutcome(run) ?? (subject?.kind === 'issue' ? `Work on ${subject.label}` : 'Complete routine work');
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
  const pr = routinePrRef(left);
  if (pr) return routinePrRef(right)?.url.toLowerCase() === pr.url.toLowerCase();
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
    if (entry.kind !== 'review-posted') return subject?.kind !== 'pr' && entry.kind !== 'pr-merged';
    return subject?.kind === 'pr' && Boolean(subject.url && pin?.number === subject.number &&
      pin.headSha.toLowerCase() === entry.headSha.toLowerCase());
  });
  if (!semiAuto && result) return { resultUrl: result.url, doneAt: result.at };
  // An exact forge observation is the only evidence for a PR ending. A run's landing or
  // number-only PR stamp can refer to a different repository or to its own follow-up PR.
  if (subject?.kind === 'pr') return undefined;
  const own = ownedGoalPrs(run, source, runs.get(ref.projectId)).find((pr) => pr.status === 'merged' && after(pr.endedAt, requestedAt));
  if (own) {
    const url = httpUrl(own.url);
    return { ...(url ? { resultUrl: url.href } : {}), ...(own.endedAt ? { doneAt: own.endedAt } : {}) };
  }
  if (!review && run.landing?.status === 'landed' && after(run.landing.at, requestedAt)) return { doneAt: run.landing.at };
  return undefined;
}

/** One upsert per subject, with the latest launch as the only attempt eligible for a tick. */
export function projectGoalRoutineWork(
  matches: readonly Matched[],
  input: RoutineInput,
  runs: GoalRunsByProject,
  context?: GoalPrContext,
  options?: RoutinePrOptions,
): GoalRoutineProjection & { aliases: ReadonlyMap<string, string>; checks: RoutinePrCheck[] } {
  const items = new Map<string, GoalRoutineItem>();
  const receiptMessages = [...input.goalMessages, ...input.workspaceMessages].filter((message) =>
    message.kind === 'assistant' && message.reviewPublishReceipt);
  const chatAsks = input.goalMessages.filter((message): message is Assistant => message.kind === 'assistant' && Boolean(message.ask));
  const approvals = input.goalMessages.filter((message) => message.kind === 'action' && message.status === 'pending');
  const ordered = [...matches].sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt)
    || Date.parse(b.run.createdAt) - Date.parse(a.run.createdAt) || keyOf(a.ref).localeCompare(keyOf(b.ref)));
  const checks: RoutinePrCheck[] = [];
  const legacyIds = new Map<string, Set<string>>();
  const titles = new Map<string, string>();
  const candidates = ordered.map((match) => {
    const { run, ref } = match;
    const pr = goalTaskPr(run, context?.get(ref.projectId));
    let subject = subjectOf(run, pr, match.log);
    const pin = reviewRunPrPin(run);
    const exact = subject?.kind === 'pr'
      ? routinePrRef(subject.url ?? options?.defaultUrl?.(ref.projectId, subject.number)) : undefined;
    const fallbackMatchesPin = !pin || !('repo' in pin) || typeof pin.repo !== 'string' ||
      (exact && pin.repo.toLowerCase() === `${exact.owner}/${exact.repo}`.toLowerCase());
    const target = subject?.url || fallbackMatchesPin ? exact : undefined;
    if (subject?.kind === 'pr' && target) subject = { ...subject, url: target.url };
    const legacy = `routine:${ref.projectId}/${subject?.kind === 'pr' ? `pr:${subject.number}`
      : subject?.kind === 'issue' ? `issue:${subject.label}` : `task:${ref.runId}`}`;
    const id = target ? routinePrItemId(target) : legacy;
    if (subject?.kind === 'pr') {
      const ids = legacyIds.get(legacy) ?? new Set<string>();
      ids.add(id);
      legacyIds.set(legacy, ids);
      const scopedPr = pr && (!exact || routinePrRef(pr.url)?.url.toLowerCase() === exact.url.toLowerCase()) ? pr : undefined;
      const title = prSubjectTitle(run, subject.number, scopedPr, match.log);
      if (title && !titles.has(id)) titles.set(id, title);
    }
    return { match, subject, exact: target, id, legacy };
  });
  const aliases = new Map([...legacyIds].flatMap(([legacy, ids]) => {
    const id = ids.size === 1 ? ids.values().next().value : undefined;
    return id && legacy !== id ? [[legacy, id] as const] : [];
  }));
  for (const { match, subject, exact, id, legacy } of candidates) {
    const { ref, run, requestedAt } = match;
    const review = subject?.kind === 'pr' && (/review/i.test(run.workflow) || /^(?:re-?)?review\b/i.test(run.titleSummary ?? run.title));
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
    const description = subject?.kind === 'pr'
      ? goalChecklistOutcome([evidence?.title, titles.get(id), durable?.title], subject.number) : undefined;
    const title = subject?.kind !== 'pr' ? nonPrTitle(run, subject, match.log)
      : ended ? description ?? (status === 'folded' ? 'Work moved to another pull request'
        : status === 'merged' ? 'Pull request merged' : 'Pull request closed without merging')
        : `${review ? 'Review' : 'Work on'} PR ${subject.number}${description ? `: ${description}` : ''}`;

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
    const receiptOutcome = posted ? { resultUrl: posted, ...(doneAt ? { doneAt } : {}) }
      : verifiedOutcome(match, subject, review, semiAuto, runs, context);
    const outcome: VerifiedOutcome | undefined = ended && exact
      ? { resultUrl: receiptOutcome?.resultUrl ?? superseded?.url ?? exact.url, ...(evidence.endedAt && Number.isFinite(Date.parse(evidence.endedAt)) ? { doneAt: evidence.endedAt } : {}) }
      : evidence ? undefined : receiptOutcome;

    const chatDecision = goalAsks.filter(openAsk).at(-1) ?? approvals.filter((message) =>
      message.kind === 'action' && after(message.at, requestedAt) &&
      message.action.type === 'merge-pr' && message.action.projectId === ref.projectId &&
      subject?.kind === 'pr' && message.action.number === subject.number && legacyIds.get(legacy)?.size === 1).at(-1);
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
              : taskState === 'failed' || taskState === 'cancelled' ? 'failed' : status ? 'open' : 'unconfirmed';
    items.set(id, {
      id, title, task: ref, state,
      ...(status ? { prOutcome: status } : {}),
      ...(status === 'folded' && superseded ? { supersededBy: { number: superseded.number, url: superseded.url } } : {}),
      ...(subject ? { subject } : {}),
      ...(state === 'awaiting-you' && decision ? { decision } : {}),
      ...(outcome?.resultUrl ? { resultUrl: outcome.resultUrl } : {}),
      ...(outcome?.doneAt ? { doneAt: outcome.doneAt } : {}),
    });
  }
  return { tasks: matches.map(({ ref, linkedAt }) => ({ ...ref, linkedAt })), items: [...items.values()], aliases, checks };
}
