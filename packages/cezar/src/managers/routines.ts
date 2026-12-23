import { existsSync, readFileSync } from 'node:fs';
import { AUTOMATION_ACTIONS, AUTOMATION_DEFINITIONS, definitionRows } from '../automations/store.ts';
import { routineSteps, settleDeclaredOnDonePrs } from './goal-routine-settle.ts';
import { dirname, join } from 'node:path';
import {
  goalChecklistOutcome,
  routineOutcomeOfTask,
  localTimeZone,
  routineIdOf,
  scheduleSentence,
  schedulesOf,
  type AutomationDefinition,
  type AutomationLogRecord,
  type AutomationRuntimeState,
  type Goal,
  type GoalSummary,
  type GoalTaskEntry,
  type Manager,
  type ManagerJob,
  type ManagerMessage,
  jobConversionId,
  type MergeProposalsMode,
  type Routine,
  type RoutineConversionSummary,
  type PastRoutine,
  type GoalRoutineItem,
  type RoutineOutcome,
  type RoutineReportMode,
  type RoutineResult,
  type RoutineRun,
  type RoutineRunDestination,
  type RoutineRunRef,
  type RoutineTrigger,
  type RoutineWeekStats,
  stripControlLines,
  scriptNeedsApproval,
  CONVERTER_STORE_SCRIPT_DIR,
} from '@open-mercato/cezar-contract';
import {
  automationDefinitionsFileSchema,
  automationLogRecordSchema,
  automationStateFileSchema,
} from '../automations/types.ts';
import { AutomationConversionStore, JobConversionHosts } from '../automations/conversion-store.ts';
import { computeAutomationCost, computeManagerJobCost } from '../automations/conversion-signals.ts';
import { foldRepeatDuplicates, logRoundKind, runBelongsElsewhere } from '../automations/log-outcome.ts';
import { converterHasScript, inspectScriptFile } from '../automations/conversion-script-file.ts';
import { lastActivityAt } from '../runs/run-index.ts';
import { jobIsScheduled, scheduledJobBase, scheduledJobDueAt } from './job-schedule.ts';
import type { RunRecord } from '../runs/store.ts';
import { taskOutcome as runTaskOutcome } from './run-can-implement.ts';
import type { GoalRoutineProjection, GoalRoutineTask } from './goal-routine-checklist.ts';
import { goalRunBranch, goalRunTaskState, goalTaskEarlierPrs, goalTaskPr, ownedGoalPrs, type GoalPrContext, type GoalProjectPrs } from './goal-prs.ts';
import type { GoalsStore } from './goals-store.ts';
import { openGoalDecisions, projectGoalAttention } from './goal-attention.ts';

/**
 * Routine read model over existing manager jobs and project automations (no storage rewrite).
 *
 * Reads project automation definitions, runtime state, and execution logs read-only from disk
 * (the same non-owning pattern as `readRunIndexFromDisk`), joins them with runs and manager chat
 * messages, and projects them into one unified `Routine[]` list per workspace or goal.
 */

const MAX_RUNS_PER_ROUTINE = 20;
const WEEK_MS = 7 * 24 * 60 * 60 * 1_000;
const PR_TOKEN_RE = /\[\[pr:([^/\]]+)\/(\d+)\]\]/g;
const TASK_TOKEN_RE = /\[\[task:([^/\]]+)\/([^\]]+)\]\]/g;
const PR_URL_NUMBER_RE = /\/pull\/(\d+)(?:[/?#]|$)/;

/** A script routine's repo list, home first: who joins next round, who waits for script approval. */
function routineRepos(def: AutomationDefinition, home: string, baseline: AutomationRuntimeState['itemsBaseline']) {
  const listed = def.projects?.length ? def.projects : [home];
  const once = def.prepare?.runsIn === 'once';
  const each = !once && listed.length > 1;
  const joining = new Set(Array.isArray(baseline) ? baseline : []);
  const repos = [home, ...listed.filter((projectId) => projectId !== home)].map((projectId) => {
    const state = projectId !== home && each && !def.prepare?.pinsByProject?.[projectId] ? 'approval' as const
      : projectId !== home && joining.has(projectId) ? 'joining' as const : undefined;
    return { projectId, ...(state ? { state } : {}) };
  });
  return { repos, ...(once ? { reposRunIn: 'once' as const } : each ? { reposRunIn: 'each' as const } : {}) };
}

export interface ProjectRoutineSource {
  projectId: string;
  root?: string;
  dataDir: string;
  runs: RunRecord[];
}

export interface ProjectAutomationSnapshot {
  definitions: AutomationDefinition[];
  states: Record<string, AutomationRuntimeState>;
  logs: AutomationLogRecord[];
}

/** Read-only snapshot of a project's automations, state, and log without opening or mutating stores. */
export function readProjectAutomationsFromDisk(dataDir: string): ProjectAutomationSnapshot {
  const definitionFile = (name: string) => {
    try {
      const parsed = automationDefinitionsFileSchema.safeParse(JSON.parse(readFileSync(join(dataDir, name), 'utf8')));
      if (parsed.success) return parsed.data;
    } catch {
      // An unreadable snapshot degrades to empty.
    }
  };
  const definitions = definitionRows(
    definitionFile(AUTOMATION_DEFINITIONS) ?? { version: 1, automations: [] },
    definitionFile(AUTOMATION_ACTIONS),
  ) as AutomationDefinition[];

  let states: Record<string, AutomationRuntimeState> = {};
  const statePath = join(dataDir, 'automation-state.json');
  if (existsSync(statePath)) {
    try {
      const parsed = automationStateFileSchema.safeParse(JSON.parse(readFileSync(statePath, 'utf8')));
      if (parsed.success) states = parsed.data.states as Record<string, AutomationRuntimeState>;
    } catch {
      // unreadable state file degrades to empty
    }
  }

  const logs: AutomationLogRecord[] = [];
  const logPath = join(dataDir, 'automation-log.ndjson');
  if (existsSync(logPath)) {
    try {
      const lines = readFileSync(logPath, 'utf8').split('\n');
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = automationLogRecordSchema.safeParse(JSON.parse(line));
          if (parsed.success) logs.push(parsed.data as AutomationLogRecord);
        } catch {
          // skip unreadable log line
        }
      }
    } catch {
      // unreadable log degrades to empty
    }
  }

  return { definitions, states, logs };
}

function formatIntervalLabel(everyMinutes: number): string {
  if (everyMinutes === 60) return 'Every hour';
  if (everyMinutes % 1440 === 0) {
    const days = everyMinutes / 1440;
    return days === 1 ? 'Every day' : `Every ${days} days`;
  }
  if (everyMinutes % 60 === 0) {
    return `Every ${everyMinutes / 60} hours`;
  }
  return `Every ${everyMinutes} minutes`;
}

const SCHEDULE_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

function formatHm(hour: number | undefined, minute: number | undefined): string {
  return `${String(hour ?? 0).padStart(2, '0')}:${String(minute ?? 0).padStart(2, '0')}`;
}

function formatAutomationTrigger(def: AutomationDefinition): RoutineTrigger {
  if (def.kind === 'schedule') {
    const schedules = schedulesOf(def);
    const first = schedules[0];
    let label = 'Scheduled';
    if (first) {
      const at = formatHm(first.hour, first.minute);
      switch (first.type) {
        case 'daily':
          label = `Every day at ${at}`;
          break;
        case 'weekdays':
          label = `Every weekday at ${at}`;
          break;
        case 'weekly':
          label = `Every ${SCHEDULE_DAYS[first.day ?? 1] ?? 'Monday'} at ${at}`;
          break;
        case 'hours':
          label = first.every === 1 ? 'Every hour' : `Every ${first.every ?? 1} hours`;
          break;
        case 'once':
          label = `Once on ${first.date ?? ''} at ${at}`.trim();
          break;
        case 'cron':
          break;
      }
      if (schedules.some((schedule) => schedule.type === 'cron')) label = scheduleSentence({ schedules });
      else if (schedules.length > 1) label += ` (+${schedules.length - 1} more)`;
    }
    return { kind: 'schedule', schedules, ...(def.timeZone ? { timeZone: def.timeZone } : {}), label };
  }
  if (def.kind === 'tracker') {
    const events = def.trackerTrigger?.events ?? [];
    const label = events.length > 0 ? `On tracker: ${events.join(', ')}` : 'On tracker event';
    return {
      kind: 'tracker-event',
      events,
      ...(def.intervalSeconds !== undefined ? { intervalSeconds: def.intervalSeconds } : {}),
      label,
    };
  }
  const events = def.events ?? [];
  const label = events.length > 0 ? `On GitHub: ${events.join(', ')}` : 'On GitHub event';
  return {
    kind: 'github-event',
    events,
    ...(def.intervalSeconds !== undefined ? { intervalSeconds: def.intervalSeconds } : {}),
    label,
  };
}

/** A goal's routine with no saved choice reports a summary in the goal's chat; a saved `none` stays silent (#uc=goal-routines). */
export function automationReportMode(def: AutomationDefinition, servesGoal = false): RoutineReportMode {
  const mode = def.report?.mode ?? (servesGoal ? 'post-result' : undefined);
  if (mode === 'post-result') return 'every';
  if (mode === 'notify-on-failure') return 'failure';
  return 'silent';
}

function clipLine(text: string, max = 180): string {
  // A summary is prose: a control line is never its first line (item-c466d0).
  const firstLine = stripControlLines(text).split(/\r?\n/).find((line) => line.trim())?.trim() ?? '';
  if (!firstLine) return '';
  return firstLine.length <= max ? firstLine : `${firstLine.slice(0, max - 1).trimEnd()}…`;
}

function extractMessageRefs(text: string): RoutineRunRef[] {
  const refs: RoutineRunRef[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(PR_TOKEN_RE)) {
    const projectId = match[1]!;
    const number = Number(match[2]!);
    const key = `pr:${projectId}:${number}`;
    if (seen.has(key) || !Number.isFinite(number)) continue;
    seen.add(key);
    refs.push({ kind: 'pr', label: `#${number}`, projectId, number });
  }
  for (const match of text.matchAll(TASK_TOKEN_RE)) {
    const projectId = match[1]!;
    const runId = match[2]!;
    const key = `task:${projectId}:${runId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push({ kind: 'task', label: `Task ${runId.slice(0, 8)}`, projectId, runId });
  }
  return refs;
}

/**
 * The runs a routine lists: the newest few, plus older runs that did something or failed, so a
 * routine polling every 15 minutes does not push its one real run out of the window.
 */
function listedRuns(runs: readonly RoutineRun[]): RoutineRun[] {
  const notable = runs.filter((run) => run.outcome !== 'nothing').slice(0, MAX_RUNS_PER_ROUTINE);
  const keep = new Set([...runs.slice(0, MAX_RUNS_PER_ROUTINE), ...notable]);
  return runs.filter((run) => keep.has(run));
}

function tallyWeek(runs: readonly RoutineRun[], nowMs: number): RoutineWeekStats {
  const stats: RoutineWeekStats = {
    runs: 0,
    done: 0,
    nothing: 0,
    cancelled: 0,
    failed: 0,
    running: 0,
    queued: 0,
    waiting: 0,
  };
  for (const run of runs) {
    const ts = Date.parse(run.at);
    if (!Number.isNaN(ts) && nowMs - ts > WEEK_MS) continue;
    stats.runs += 1;
    stats[run.outcome] += 1;
  }
  return stats;
}

function addWeeklyResults(
  results: Map<string, RoutineResult>,
  tasks: ReadonlyMap<string, RunRecord> | undefined,
  runId: string,
  nowMs: number,
): void {
  const task = tasks?.get(runId);
  if (!task) return;
  const record = (result: RoutineResult) => {
    const at = Date.parse(result.at);
    if (!Number.isFinite(at) || at < nowMs - WEEK_MS || at > nowMs || at < Date.parse(task.createdAt)) return;
    let url: URL;
    try { url = new URL(result.url); } catch { return; }
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return;
    // Forge deep links and tracking parameters refer to the same PR, issue, or alert.
    if (/\/(?:pull|issues|dependabot|code-scanning|secret-scanning)\/\d+\/?$/i.test(url.pathname)) {
      url.pathname = url.pathname.replace(/\/$/, '').toLowerCase();
      url.search = '';
      url.hash = '';
    }
    const key = `${result.kind}:${result.kind === 'review-posted' ? result.url : url.href}`;
    const prior = results.get(key);
    if (!prior || at < Date.parse(prior.at)) results.set(key, {
      ...result, at: new Date(at).toISOString(), url: result.kind === 'review-posted' ? result.url : url.href,
    });
  };
  for (const result of task.routineResults ?? []) record(result);
  if (task.prEnded?.state !== 'merged') return;
  // Use only a PR the task opened. An existing PR a task reviewed can merge without its help.
  for (const pr of ownedGoalPrs(task, undefined, tasks)) {
    if (pr.status === 'merged' && pr.endedAt && pr.url) record({ kind: 'pr-merged', url: pr.url, at: pr.endedAt });
  }
}

function weekWithResults(runs: readonly RoutineRun[], nowMs: number, results: ReadonlyMap<string, RoutineResult>): RoutineWeekStats {
  const week = tallyWeek(runs, nowMs);
  if (results.size) week.results = [...results.values()].sort((a, b) => b.at.localeCompare(a.at));
  return week;
}

const RESULT_WORDS: Record<RoutineResult['kind'], string> = {
  'review-posted': 'Review posted',
  'pr-merged': 'PR merged',
  'issue-fixed': 'Issue fixed',
  'alert-handled': 'Alert handled',
};

/**
 * A report's text without the routine's own name line. Only a goal report opens with `**<name>**` on a line
 * of its own followed by the summary (`reportGoalRoutineRun`); a workspace report is the agent's own words,
 * kept whole unless they happen to open with exactly that line.
 */
function reportSummary(message: ManagerMessage & { kind: 'assistant' }): string {
  const nameLine = message.jobName ? `**${message.jobName}**` : undefined;
  const [first, ...rest] = message.text.split(/\r?\n/);
  if (!nameLine || first?.trim() !== nameLine || !rest.some((line) => line.trim())) return message.text;
  return rest.join('\n');
}

/** What a finished task run came to, as one line: its chat report, else a verified result, else its error. */
function taskResultLine(run: RunRecord, outcome: RoutineOutcome, reportMsg: ManagerMessage | undefined): string | undefined {
  if (outcome === 'running' || outcome === 'queued') return undefined;
  const latest = (run.routineResults ?? []).slice().sort((a, b) => b.at.localeCompare(a.at))[0];
  // A failure leads: a run that posted a review and then failed must not read as a success.
  const error = outcome === 'failed' && run.error ? clipLine(run.error) : '';
  if (error) return latest ? `${RESULT_WORDS[latest.kind]}, then failed: ${error}` : error;
  const reported = reportMsg?.kind === 'assistant' ? clipLine(reportSummary(reportMsg)) : '';
  if (reported) return reported;
  return latest ? RESULT_WORDS[latest.kind] : undefined;
}

function prInfoOfRun(run: RunRecord): { number?: number; url?: string } {
  // A PR closed unmerged never speaks for a task that has another one.
  const live = run.prRefs?.filter((ref) => !(run.prEnded?.state === 'closed' && run.prEnded.number === ref.number));
  const refs = live?.length ? live : run.prRefs;
  const primary =
    refs?.find((ref) => ref.origin === 'created') ??
    refs?.find((ref) => ref.origin === 'marker') ??
    refs?.[0];
  const url = primary?.url ?? run.pullRequestUrl;
  const number =
    primary?.number ??
    (url ? Number(PR_URL_NUMBER_RE.exec(url)?.[1]) || undefined : undefined) ??
    run.markerRefs?.pr;
  return {
    ...(number !== undefined ? { number } : {}),
    ...(url !== undefined ? { url } : {}),
  };
}

/**
 * `<projectId>/<runId>` of every task an open chat card asks the user about: the card cezar copied from
 * the task, or one its manager put to the user (`about: [{ task }]`).
 */
export function openTaskCardKeys(messages: readonly ManagerMessage[]): Set<string> {
  const keys = new Set<string>();
  for (const message of messages) {
    if (message.kind !== 'assistant' || !message.ask || message.askAnswer !== undefined || message.askClosed) continue;
    for (const ref of message.ask.about ?? []) if ('task' in ref) keys.add(ref.task);
  }
  return keys;
}

function mapAutomationLogToRoutineRun(
  log: AutomationLogRecord,
  projectId: string,
  run: RunRecord | undefined,
  reportMsgByRunId: ReadonlyMap<string, ManagerMessage>,
  managerId: string,
  goalId: string | null,
  taskCards: () => ReadonlySet<string> = () => new Set(),
): RoutineRun | undefined {
  // One classification with Cost (`computeAutomationCost`), so both count the same rounds.
  const kind = logRoundKind(log);
  if (!kind) return undefined;

  let outcome: RoutineOutcome;
  let summary: string;

  if (log.result === 'skipped') {
    outcome = kind === 'cancelled' ? 'cancelled' : 'nothing';
    summary = log.reason ? `Skipped: ${log.reason}` : 'Skipped';
  } else if (kind === 'quiet') {
    outcome = 'nothing';
    // Older logs say "A durable receipt already exists…": internal words, never shown.
    summary = log.result === 'duplicate' ? 'Already handled' : log.reason ?? 'Nothing to do';
  } else if (kind === 'failed') {
    outcome = 'failed';
    summary = log.reason ?? (log.result === 'rate-limited' ? 'GitHub rate limit reached' : 'Failed');
  } else {
    outcome = run ? routineOutcomeOfTask(run) : 'done';
    summary =
      run?.titleSummary ??
      run?.title ??
      log.githubTitle ??
      log.trackerTitle ??
      log.reason ??
      'Launched task';
  }

  const refs: RoutineRunRef[] = [];
  if (log.githubNumber !== undefined) {
    const isPr = log.event?.startsWith('pull_request.') || (log.githubUrl?.includes('/pull/') ?? false);
    refs.push({
      kind: isPr ? 'pr' : 'issue',
      label: `#${log.githubNumber}`,
      projectId,
      number: log.githubNumber,
      ...(log.githubUrl ? { url: log.githubUrl } : {}),
    });
  } else if (run) {
    const pr = prInfoOfRun(run);
    if (pr.number !== undefined) {
      refs.push({
        kind: 'pr',
        label: `#${pr.number}`,
        projectId,
        number: pr.number,
        ...(pr.url ? { url: pr.url } : {}),
      });
    }
  }
  if (log.trackerKey) {
    refs.push({
      kind: 'issue',
      label: log.trackerKey,
      projectId,
      ...(log.trackerUrl ? { url: log.trackerUrl } : {}),
    });
  }
  const reportMsg = log.runId ? reportMsgByRunId.get(log.runId) : undefined;
  const result = run ? taskResultLine(run, outcome, reportMsg) : undefined;
  if (reportMsg) {
    refs.push({
      kind: 'message',
      label: 'Posted in chat',
      managerId,
      ...(goalId ? { goalId } : {}),
      messageId: reportMsg.id,
    });
  }

  let destination: RoutineRunDestination;
  if (log.runId) {
    destination = {
      kind: 'task',
      label: `Task · ${run?.titleSummary ?? run?.title ?? log.runId.slice(0, 8)}`,
      projectId,
      runId: log.runId,
      ...(refs.length > 0 ? { refs } : {}),
    };
  } else if (log.githubNumber !== undefined) {
    const isPr = log.event?.startsWith('pull_request.') || (log.githubUrl?.includes('/pull/') ?? false);
    destination = {
      kind: isPr ? 'pr' : 'issue',
      label: `${isPr ? 'PR' : 'Issue'} #${log.githubNumber}`,
      projectId,
      number: log.githubNumber,
      ...(log.githubUrl ? { url: log.githubUrl } : {}),
    };
  } else if (log.trackerKey) {
    destination = {
      kind: 'issue',
      label: log.trackerKey,
      projectId,
      ...(log.trackerUrl ? { url: log.trackerUrl } : {}),
    };
  } else {
    destination = {
      kind: 'none',
      label: log.script ? 'Script' : outcome === 'nothing' ? 'Nothing to do' : 'Nothing posted',
    };
  }

  return {
    id: log.runId ? `run:${log.runId}` : `log:${log.seq}`,
    at: log.ts,
    outcome,
    summary: clipLine(summary) || summary,
    destination,
    // A schedule launched by Run now.
    ...(run?.automationTrigger?.trigger === 'manual' ? { manual: true } : {}),
    ...(run?.finishedAt && outcome !== 'running' && outcome !== 'queued' ? { finishedAt: run.finishedAt } : {}),
    ...(result ? { result } : {}),
    // One schedule fire, for the goal thread's grouping; a GitHub poll records none.
    ...(run?.automationTrigger ? { fire: `${run.automationTrigger.trigger}:${run.automationTrigger.occurrenceAt}` } : {}),
    ...(outcome === 'queued' && run?.queueWaitReason ? { queueWaitReason: run.queueWaitReason } : {}),
    ...(run?.tokensUsed ? { tokensUsed: run.tokensUsed } : {}),
    // A routine task's ask goes to its manager (#3090): the run needs the user only once a chat card asks them.
    ...(outcome === 'waiting' && run ? { waitingOn: taskCards().has(`${projectId}/${run.id}`) ? 'you' as const : 'manager' as const } : {}),
  };
}

type JobTurn = Extract<ManagerMessage, { kind: 'assistant' }>;

/** A job's turns: linked jobs run in their goal's chat, so the caller passes both chats' messages. */
export function managerJobTurns(messages: readonly ManagerMessage[], job: Pick<ManagerJob, 'id' | 'name'>): JobTurn[] {
  return messages.filter(
    (m): m is JobTurn =>
      m.kind === 'assistant' && m.turn === 'job' && (m.jobId ? m.jobId === job.id : m.jobName === job.name) && m.automationReport === undefined,
  );
}

/** Cost of a manager job: its turns' tokens plus the tasks they started. */
export function managerJobCostOf(
  turns: readonly JobTurn[],
  taskRun: (projectId: string, runId: string) => RunRecord | undefined,
  nowMs: number,
): ReturnType<typeof computeManagerJobCost> {
  return computeManagerJobCost({
    jobId: turns[0]?.jobId ?? '',
    runs: turns.map((msg) => ({
      id: msg.id,
      at: msg.at,
      text: msg.text,
      ...(msg.error ? { error: msg.error } : {}),
      ...(msg.streaming ? { streaming: true } : {}),
      ...(msg.tokensUsed !== undefined ? { tokensUsed: msg.tokensUsed } : {}),
      commands: msg.commands ?? [],
      startedTasks: (msg.jobStartedTasks ?? []).map((ref) => {
        const run = taskRun(ref.projectId, ref.runId);
        return { key: `${ref.projectId}/${ref.runId}`, ...(run ? { run } : {}) };
      }),
    })),
    now: nowMs,
    timeZone: localTimeZone(),
  });
}

const TERMINAL_RUN = new Set(['review', 'done', 'failed', 'cancelled']);

/** Where a job's conversion stands: the project that holds its converter, proposal or record
 *  hosts it; with none yet, the first connected project will. */
export function jobConversionStatus(
  projects: readonly ProjectRoutineSource[],
  id: string,
  recordedHost: string | undefined = new JobConversionHosts().get(id),
): Pick<RoutineConversionSummary, 'status' | 'hostProjectId' | 'converterRunId' | 'converterProjectId' | 'converterStep' | 'proposalChoice' | 'pctSaved' | 'appliedChoice' | 'appliedAt' | 'revertedAt'> {
  // The recorded host is the only one (review of #2982): a host outside this list still owns it.
  if (recordedHost && !projects.some((project) => project.projectId === recordedHost)) return { status: 'idle', hostProjectId: recordedHost };
  for (const project of recordedHost ? projects.filter((candidate) => candidate.projectId === recordedHost) : projects) {
    const snap = new AutomationConversionStore(project.dataDir).snapshot();
    const active = snap.activeConverters[id];
    const proposal = snap.proposals[id];
    const record = snap.jobConversions[id];
    if (!active && !proposal && !record) continue;
    const hostProjectId = project.projectId;
    const activeRun = active ? project.runs.find((run) => run.id === active.runId) : undefined;
    if (active && (!activeRun || !TERMINAL_RUN.has(activeRun.status))) {
      return { status: 'analysing', hostProjectId, converterRunId: active.runId, converterProjectId: hostProjectId, ...(active.step ? { converterStep: active.step } : {}) };
    }
    if (proposal) {
      const pct = proposal.choice !== 'keep' && proposal.estimate.tokensPerOccurrenceNow > 0
        ? Math.max(0, Math.round((1 - ((proposal.estimate.tokensPerOccurrenceAfter[0] + proposal.estimate.tokensPerOccurrenceAfter[1]) / 2) / proposal.estimate.tokensPerOccurrenceNow) * 100))
        : undefined;
      return { status: 'proposal', hostProjectId, proposalChoice: proposal.choice, converterRunId: proposal.converterRunId, converterProjectId: hostProjectId, ...(pct !== undefined ? { pctSaved: pct } : {}) };
    }
    if (record) {
      return {
        status: record.revertedAt ? 'reverted' : 'applied',
        hostProjectId,
        appliedChoice: record.choice,
        appliedAt: record.appliedAt,
        ...(record.revertedAt ? { revertedAt: record.revertedAt } : {}),
      };
    }
    return { status: 'idle', hostProjectId };
  }
  const host = recordedHost ?? projects[0]?.projectId;
  return { status: 'idle', ...(host ? { hostProjectId: host } : {}) };
}

export function buildWorkspaceRoutines(params: {
  manager: Manager;
  goals: readonly Goal[];
  messages: readonly ManagerMessage[];
  projects: readonly ProjectRoutineSource[];
  now?: Date;
  filterGoalId?: string;
  /** Now only needs the outcome of the latest check for an enabled routine. */
  latestEnabledOnly?: boolean;
  includeAutomation?: (projectId: string, definition: AutomationDefinition) => boolean;
  /** Resolve a receipt whose task lives outside the automation's source project. */
  findAutomationRun?: (projectId: string, log: AutomationLogRecord) => { projectId: string; run: RunRecord } | undefined;
  /** Derive scoped summaries from the ordered runs before the visible history cap. */
  onRuns?: (routine: Routine, runs: readonly RoutineRun[], reportManagerId?: string) => void;
  /** Each automation that left a goal, with the runs it made there (see `pastGoalRoutines`). */
  onPastRoutine?: (past: PastRoutine) => void;
  /** A goal's own chat: its automation reports name automations that left before goals recorded it. */
  goalMessages?: (goalId: string) => readonly ManagerMessage[];
  /** Chats whose open cards may ask about a waiting run's task (workspace and goal chats); read only when a run waits. */
  cardMessages?: () => readonly ManagerMessage[];
}): Routine[] {
  const { manager, goals, messages, projects, filterGoalId, latestEnabledOnly, includeAutomation, findAutomationRun, onRuns, onPastRoutine, goalMessages, cardMessages } = params;
  let cardKeys: Set<string> | undefined;
  const taskCards = () => (cardKeys ??= openTaskCardKeys(cardMessages?.() ?? messages));
  const nowMs = (params.now ?? new Date()).getTime();

  // Map routineId → { goalId, pausedWithGoal }
  const goalLinkByRoutineId = new Map<string, { goalId: string; pausedWithGoal: boolean }>();
  const goalTitleById = new Map<string, string>();
  for (const goal of goals) {
    goalTitleById.set(goal.id, goal.title);
    for (const ref of goal.routineRefs) {
      goalLinkByRoutineId.set(routineIdOf(ref), {
        goalId: goal.id,
        pausedWithGoal: ref.pausedWithGoal === true,
      });
    }
  }

  // Index automation report messages posted to manager chat by `projectId/runId`
  const reportMsgByProjectRun = new Map<string, ManagerMessage>();
  for (const msg of messages) {
    if (msg.kind === 'assistant' && msg.automationReport) {
      reportMsgByProjectRun.set(`${msg.automationReport.projectId}/${msg.automationReport.runId}`, msg);
    }
  }

  const routines: Routine[] = [];
  const runsByProject = latestEnabledOnly ? undefined
    : new Map(projects.map((project) => [project.projectId, new Map(project.runs.map((run) => [run.id, run]))]));

  const jobTaskRuns = new Map(projects.map((project) => [project.projectId, project.runs] as const));
  const jobTaskRun = (projectId: string, runId: string): RunRecord | undefined =>
    runsByProject?.get(projectId)?.get(runId) ?? jobTaskRuns.get(projectId)?.find((run) => run.id === runId);

  // 1. Manager jobs
  for (const job of manager.jobs) {
    if (latestEnabledOnly && !job.enabled) continue;
    const id = routineIdOf({ kind: 'manager-job', jobId: job.id });
    const link = goalLinkByRoutineId.get(id);
    const goalId = link?.goalId ?? null;
    const goalTitle = goalId ? goalTitleById.get(goalId) : undefined;

    const jobMessages = managerJobTurns(messages, job)
      // A linked job can move between goal and workspace chats, which have separate sequences.
      .sort((a, b) => (latestEnabledOnly ? 0 : b.at.localeCompare(a.at)) || b.seq - a.seq);

    const results = new Map<string, RoutineResult>();
    const seenTasks = new Set<string>();
    const allRuns: RoutineRun[] = (latestEnabledOnly ? jobMessages.slice(0, 1) : jobMessages).map((msg) => {
      if (runsByProject) {
        for (const ref of msg.jobStartedTasks ?? []) {
          const key = `${ref.projectId}/${ref.runId}`;
          if (seenTasks.has(key)) continue;
          seenTasks.add(key);
          const tasks = runsByProject.get(ref.projectId);
          if (tasks?.get(ref.runId)?.startedByManager?.id === manager.id) addWeeklyResults(results, tasks, ref.runId, nowMs);
        }
      }
      const outcome: RoutineOutcome = msg.streaming
        ? 'running'
        : msg.error
          ? 'failed'
          : msg.stopped
            ? 'cancelled'
            : 'done';
      const summary = clipLine(msg.error ?? msg.text) || (outcome === 'running' ? 'Running' : 'Completed');
      const refs = extractMessageRefs(msg.text);
      const where = goalTitle ? `“${goalTitle}”` : manager.name;
      // The turn plus the tasks it started, as Cost counts a job run.
      const tokensUsed = msg.tokensUsed === undefined ? undefined
        : msg.tokensUsed + (msg.jobStartedTasks ?? []).reduce((sum, ref) => sum + (jobTaskRun(ref.projectId, ref.runId)?.tokensUsed ?? 0), 0);
      return {
        id: msg.id,
        at: msg.at,
        outcome,
        summary,
        destination: {
          kind: 'message',
          label: `Posted in ${where}`,
          managerId: manager.id,
          ...(goalId ? { goalId } : {}),
          messageId: msg.id,
          ...(refs.length > 0 ? { refs } : {}),
        },
        ...(msg.manual ? { manual: true } : {}),
        ...(tokensUsed ? { tokensUsed } : {}),
      };
    });

    // Mirrors the engine's `jobDueAt`: a job that never ran is due now, unless a reactivation holds it back.
    const every = job.everyMinutes * 60_000;
    const activeSince = manager.activeSince ? Date.parse(manager.activeSince) || 0 : 0;
    const scheduled = jobIsScheduled(job);
    const scheduledBase = scheduledJobBase(job, manager);
    const nextRunAt =
      job.enabled && !manager.inactive
        ? new Date(scheduled
          ? Math.max(nowMs, scheduledJobDueAt(job, scheduledBase, nowMs, localTimeZone()))
          : job.lastRunAt
            ? Math.max(Date.parse(job.lastRunAt) || nowMs, activeSince) + every
            : Math.max(nowMs, activeSince ? activeSince + every : 0)).toISOString()
        : undefined;

    const jobCost = managerJobCostOf(jobMessages, jobTaskRun, nowMs);
    const jobConversion: RoutineConversionSummary = {
      ...jobConversionStatus(projects, jobConversionId(manager.id, job.id)),
      tokensThisWeek: jobCost.tokensThisWeek,
      tokensPerRun: jobCost.tokensPerRun,
      nothingShare: jobCost.nothingShare,
      signal: jobCost.signal,
      ...(jobCost.estimated ? { estimated: true } : {}),
    };

    const routine: Routine = {
      id,
      source: { kind: 'manager-job', managerId: manager.id, jobId: job.id },
      managerId: manager.id,
      goalId,
      name: job.name,
      enabled: job.enabled,
      pausedWithGoal: link?.pausedWithGoal ?? false,
      trigger: scheduled
        ? { kind: 'schedule', schedules: job.schedules!, ...(job.timeZone ? { timeZone: job.timeZone } : {}), label: scheduleSentence({ schedules: job.schedules! }) }
        : { kind: 'interval', everyMinutes: job.everyMinutes, label: formatIntervalLabel(job.everyMinutes) },
      target: { kind: 'ask-manager', prompt: job.prompt },
      reportMode: 'every',
      ...(nextRunAt !== undefined ? { nextRunAt } : {}),
      ...(job.lastRunAt !== undefined ? { lastRunAt: job.lastRunAt } : {}),
      runs: listedRuns(allRuns),
      week: weekWithResults(allRuns, nowMs, results),
      conversion: jobConversion,
    };
    routines.push(routine);
    onRuns?.(routine, allRuns);
  }

  // 2. Project automations across connected projects
  // Built once per project: a fan-out log row reads another project's runs.
  const fallbackRuns = new Map<string, ReadonlyMap<string, RunRecord>>();
  const runsOf = (projectId: string): ReadonlyMap<string, RunRecord> => {
    const given = runsByProject?.get(projectId);
    if (given) return given;
    let built = fallbackRuns.get(projectId);
    if (!built) {
      built = new Map(projects.find((other) => other.projectId === projectId)?.runs.map((row) => [row.id, row]) ?? []);
      fallbackRuns.set(projectId, built);
    }
    return built;
  };
  // Read once: a goal's past automations read their logs from the project they ran in.
  const snapshots = new Map<string, ProjectAutomationSnapshot>();
  const snapshotOf = (projectId: string): ProjectAutomationSnapshot | undefined => {
    let snap = snapshots.get(projectId);
    if (!snap) {
      const source = projects.find((other) => other.projectId === projectId);
      if (!source) return undefined;
      snap = readProjectAutomationsFromDisk(source.dataDir);
      snapshots.set(projectId, snap);
    }
    return snap;
  };
  const logIndexes = new Map<string, Map<string, AutomationLogRecord[]>>();
  const logsOf = (projectId: string, automationId: string): AutomationLogRecord[] => {
    let index = logIndexes.get(projectId);
    if (!index) {
      index = new Map();
      for (const log of snapshotOf(projectId)?.logs ?? []) {
        const list = index.get(log.automationId);
        if (list) list.push(log);
        else index.set(log.automationId, [log]);
      }
      logIndexes.set(projectId, index);
    }
    return index.get(automationId) ?? [];
  };
  const reportMaps = new Map<string, Map<string, ManagerMessage>>();
  const reportMapOf = (projectId: string): Map<string, ManagerMessage> => {
    let map = reportMaps.get(projectId);
    if (!map) {
      map = new Map();
      for (const [key, msg] of reportMsgByProjectRun.entries()) {
        if (key.startsWith(`${projectId}/`)) map.set(key.slice(projectId.length + 1), msg);
      }
      reportMaps.set(projectId, map);
    }
    return map;
  };
  /**
   * One automation's logged rounds as routine runs, newest first. `projectId` is the project the
   * automation lived in when it ran, so a past automation's rows keep the project they ran in.
   */
  const automationRuns = (projectId: string, automationId: string, goalId: string | null, results: Map<string, RoutineResult>, first = false): RoutineRun[] => {
    const runById = runsOf(projectId);
    const rawLogs = foldRepeatDuplicates(logsOf(projectId, automationId).slice().sort((a, b) => b.seq - a.seq));
    const reportMap = reportMapOf(projectId);
    const out: RoutineRun[] = [];
    const seenTasks = new Set<string>();
    for (const log of rawLogs) {
      // A fan-out item's task runs in the project that printed it (spec 2026-12-16 § 5).
      const elsewhere = log.projectId && log.projectId !== projectId ? log.projectId : undefined;
      const ownRuns = elsewhere ? runsOf(elsewhere) : runById;
      const run = log.runId ? ownRuns.get(log.runId) : undefined;
      // A run another automation or receipt started is not this routine's round. Skipped always,
      // with or without `findAutomationRun`, so the Runs list counts what Cost counts.
      const elsewhereRun = runBelongsElsewhere(log, run, automationId);
      if (elsewhereRun) continue;
      const external = !run && !elsewhere && log.runId && log.receiptId ? findAutomationRun?.(projectId, log) : undefined;
      const mapped = mapAutomationLogToRoutineRun(
        log,
        external?.projectId ?? elsewhere ?? projectId,
        run ?? external?.run,
        reportMap,
        manager.id,
        goalId,
        taskCards,
      );
      if (mapped) {
        out.push(mapped);
        if (first) break;
      }
      if (!log.runId || seenTasks.has(log.runId) || !['launched', 'manual', 'catch-up'].includes(log.result)) continue;
      seenTasks.add(log.runId);
      addWeeklyResults(results, ownRuns, log.runId, nowMs);
    }
    return out;
  };
  for (const project of projects) {
    const snap = snapshotOf(project.projectId)!;
    const convSnap = new AutomationConversionStore(project.dataDir).snapshot();
    const runById = runsOf(project.projectId);

    for (const def of snap.definitions) {
      // Skip internal one-off composer deferred starts
      if (def.deferredStart || (latestEnabledOnly && !def.enabled) || includeAutomation?.(project.projectId, def) === false) continue;
      const id = routineIdOf({ kind: 'automation', projectId: project.projectId, automationId: def.id });
      const link = goalLinkByRoutineId.get(id);
      const goalId = link?.goalId ?? null;
      const state = snap.states[def.id];
      const rawLogs = foldRepeatDuplicates(logsOf(project.projectId, def.id).slice().sort((a, b) => b.seq - a.seq));
      const results = new Map<string, RoutineResult>();
      const allRuns = automationRuns(project.projectId, def.id, goalId, results, latestEnabledOnly);

      const nextRunAt = def.enabled ? (state?.nextRunAt ?? state?.nextCheckAt) : undefined;
      const lastRunAt = state?.lastRunAt ?? state?.lastSuccessAt ?? allRuns[0]?.at;

      const cost = computeAutomationCost({
        definition: def,
        logs: rawLogs,
        runs: project.runs,
        // A multi-project routine's tasks run in the projects it covers (spec 2026-12-16 § 5).
        runsInProject: (projectId) => projects.find((other) => other.projectId === projectId)?.runs,
        now: nowMs,
        timeZone: localTimeZone(),
        dismissedUntil: convSnap.dismissedUntil[def.id],
      });
      const proposal = convSnap.proposals[def.id];
      const activeConv = convSnap.activeConverters[def.id];
      const activeRun = activeConv ? runById.get(activeConv.runId) : undefined;
      const analysingNow = Boolean(activeConv && (!activeRun || (activeRun.status !== 'review' && activeRun.status !== 'done' && activeRun.status !== 'failed' && activeRun.status !== 'cancelled')));
      let convStatus: RoutineConversionSummary['status'] = 'idle';
      if (analysingNow) convStatus = 'analysing';
      else if (proposal) {
        const projectRoot = project.root ?? dirname(dirname(project.dataDir));
        const hasUnlanded = Boolean(
          proposal.scriptFiles?.some((f) => {
            if (inspectScriptFile(projectRoot, f.path, f.branch, { includeContent: false }).landed) return false;
            // A script under .ai/cezar/scripts/ moves into the store on apply (#3043), from the
            // converter's worktree or branch: the same rule as the proposal card.
            if (!f.path.startsWith(CONVERTER_STORE_SCRIPT_DIR)) return true;
            return !converterHasScript(projectRoot, f.path, { runId: proposal.converterRunId, branch: runById.get(proposal.converterRunId)?.branch });
          }),
        );
        convStatus = hasUnlanded ? 'waitfile' : 'proposal';
      }
      else if (def.conversion && !def.conversion.revertedAt) convStatus = 'applied';
      else if (def.conversion?.revertedAt) convStatus = 'reverted';

      const pctSaved = proposal && proposal.choice !== 'keep' && proposal.estimate.tokensPerOccurrenceNow > 0
        ? Math.max(0, Math.round((1 - ((proposal.estimate.tokensPerOccurrenceAfter[0] + proposal.estimate.tokensPerOccurrenceAfter[1]) / 2) / proposal.estimate.tokensPerOccurrenceNow) * 100))
        : undefined;

      const conversionSummary: RoutineConversionSummary = {
        status: convStatus,
        tokensThisWeek: cost.tokensThisWeek,
        tokensPerRun: cost.tokensPerRun,
        nothingShare: cost.nothingShare,
        signal: cost.signal,
        ...(proposal ? { proposalChoice: proposal.choice } : {}),
        ...(pctSaved !== undefined ? { pctSaved } : {}),
        ...(analysingNow && activeConv ? { converterRunId: activeConv.runId, converterProjectId: activeConv.projectId, ...(activeConv.step ? { converterStep: activeConv.step } : {}) } : proposal ? { converterRunId: proposal.converterRunId, converterProjectId: project.projectId } : {}),
        ...(proposal?.scriptFiles?.[0] ? { scriptFile: proposal.scriptFiles[0].path } : {}),
        ...(def.conversion ? { appliedChoice: def.conversion.choice, appliedAt: def.conversion.appliedAt } : {}),
        ...(def.conversion?.revertedAt ? { revertedAt: def.conversion.revertedAt } : {}),
        ...(cost.consecutiveScriptFailures ? { consecutiveScriptFailures: cost.consecutiveScriptFailures } : {}),
        ...(cost.failingSince ? { failingSince: cost.failingSince } : {}),
      };

      const routine: Routine = {
        id,
        source: {
          kind: 'automation',
          projectId: project.projectId,
          automationId: def.id,
          automationKind: def.kind,
        },
        managerId: manager.id,
        goalId,
        name: def.name,
        ...(def.description !== undefined ? { description: def.description } : {}),
        enabled: def.enabled,
        pausedWithGoal: link?.pausedWithGoal ?? false,
        createdAt: def.createdAt,
        ...(def.replacedBy ? { replacedBy: routineIdOf({ kind: 'automation', projectId: def.replacedBy.projectId, automationId: def.replacedBy.automationId }) } : {}),
        trigger: formatAutomationTrigger(def),
        target: {
          kind: 'run-task',
          projectId: project.projectId,
          workflow: def.task.workflow ?? 'quick-task',
          ...(def.task.steps?.length ? { steps: def.task.steps.map((step) => ({
            id: step.id,
            ...(step.name !== undefined ? { name: step.name } : {}),
            ...('skill' in step && step.skill !== undefined ? { skill: step.skill } : {}),
            ...('skills' in step && step.skills?.length ? { skills: step.skills } : {}),
            ...('command' in step && step.command !== undefined ? { check: true as const } : {}),
            ...('script' in step ? { script: step.script } : {}),
            ...('workflow' in step ? { workflow: step.workflow } : {}),
          })) } : {}),
          prompt: def.task.prompt,
          ...(def.prepare ? { prepareMode: def.prepare.agentWhen === 'never' ? 'script' as const : 'script-agent' as const, prepareRun: def.prepare.run, ...(def.prepare.output === 'json' ? { prepareJson: true as const } : {}) } : {}),
          ...(def.projects && def.projects.length > 1 ? { projectIds: [project.projectId, ...def.projects.filter((other) => other !== project.projectId)] } : {}),
          ...(def.prepare?.fanOut === 'items' ? routineRepos(def, project.projectId, state?.itemsBaseline) : {}),
          ...(scriptNeedsApproval(def.prepare, state?.scriptChange) || (!def.prepare && state?.scriptChange) ? { scriptApprovalRequired: true as const } : {}),
          ...(def.task.runner !== undefined ? { runner: def.task.runner } : {}),
          ...(def.task.model !== undefined ? { model: def.task.model } : {}),
        },
        reportMode: automationReportMode(def, goalId !== null),
        ...(nextRunAt !== undefined ? { nextRunAt } : {}),
        ...(lastRunAt !== undefined ? { lastRunAt } : {}),
        runs: listedRuns(allRuns),
        week: weekWithResults(allRuns, nowMs, results),
        conversion: conversionSummary,
      };
      routines.push(routine);
      onRuns?.(routine, allRuns, def.report?.managerId);
    }
  }

  // At most one quiet suggestion line per goal at a time (keep the highest-weekly-token routine).
  const bestByGoal = new Map<string, Routine>();
  for (const r of routines) {
    if (!r.conversion?.signal?.suggest) continue;
    const key = r.goalId ?? '__workspace';
    const prev = bestByGoal.get(key);
    if (!prev || (r.conversion.tokensThisWeek > (prev.conversion?.tokensThisWeek ?? 0))) {
      bestByGoal.set(key, r);
    }
  }
  for (const r of routines) {
    if (!r.conversion?.signal?.suggest) continue;
    const key = r.goalId ?? '__workspace';
    if (bestByGoal.get(key) !== r) {
      r.conversion = {
        ...r.conversion,
        signal: { kind: r.conversion.signal.kind, reason: r.conversion.signal.reason },
      };
    }
  }

  if (onPastRoutine && !latestEnabledOnly) {
    const liveDefinition = (projectId: string, automationId: string) => snapshotOf(projectId)?.definitions.find((def) => def.id === automationId);
    for (const goal of goals) {
      if (filterGoalId !== undefined && filterGoalId !== goal.id) continue;
      for (const past of pastGoalRoutines(goal, goalMessages?.(goal.id) ?? [])) {
        const rid = routineIdOf(past);
        if (!snapshotOf(past.projectId)) continue;
        const live = liveDefinition(past.projectId, past.automationId);
        // A live automation shows its runs where it is linked now; this goal keeps those from before it left,
        // even once it is deleted later from the goal it moved to.
        if (live && !past.unlinkedAt) continue;
        const cutoff = past.unlinkedAt ? Date.parse(past.unlinkedAt) : Infinity;
        // Only what it ran while it served this goal: from its link to when it left.
        const since = past.linkedAt ? Date.parse(past.linkedAt) : -Infinity;
        const runs = automationRuns(past.projectId, past.automationId, goal.id, new Map())
          .filter((run) => !(Date.parse(run.at) > cutoff) && !(Date.parse(run.at) < since));
        if (!runs.length) continue;
        onPastRoutine({
          id: rid, goalId: goal.id, name: live?.name ?? past.name ?? 'Removed routine',
          projectId: past.projectId, automationId: past.automationId, runs: listedRuns(runs),
        });
      }
    }
  }

  if (filterGoalId !== undefined) {
    if (filterGoalId === '__workspace') return routines.filter((r) => r.goalId === null);
    return routines.filter((r) => r.goalId === filterGoalId);
  }
  return routines;
}

type PastGoalRoutine = { kind: 'automation'; projectId: string; automationId: string; name?: string; linkedAt?: string; unlinkedAt?: string };

/**
 * The automations that served `goal` and are no longer linked to it: those it recorded leaving,
 * links whose automation is gone, and (for history from before goals recorded it) automations its
 * chat holds reports from. `unlinkedAt` is absent when the goal never saw it leave, `linkedAt`
 * when it never saw it arrive.
 */
export function pastGoalRoutines(
  goal: Pick<Goal, 'routineRefs' | 'pastRoutineRefs'>,
  goalMessages: readonly ManagerMessage[] = [],
): PastGoalRoutine[] {
  const linked = new Set(goal.routineRefs.map((ref) => routineIdOf(ref)));
  const out = new Map<string, PastGoalRoutine>();
  for (const past of goal.pastRoutineRefs ?? []) {
    if (!linked.has(routineIdOf(past))) out.set(routineIdOf(past), { ...past });
  }
  // A link the automation outlived only when it was deleted (CLI or manager): the caller checks that.
  for (const ref of goal.routineRefs) {
    if (ref.kind === 'automation' && !out.has(routineIdOf(ref))) out.set(routineIdOf(ref), { kind: 'automation', projectId: ref.projectId, automationId: ref.automationId, linkedAt: ref.linkedAt });
  }
  for (const message of goalMessages) {
    const report = message.kind === 'assistant' ? message.automationReport : undefined;
    if (!report) continue;
    const ref = { kind: 'automation' as const, projectId: report.projectId, automationId: report.automationId };
    const known = out.get(routineIdOf(ref));
    if (!known) out.set(routineIdOf(ref), { ...ref, ...(message.kind === 'assistant' && message.jobName ? { name: message.jobName } : {}) });
    else if (!known.name && message.kind === 'assistant' && message.jobName) known.name = message.jobName;
  }
  return [...out.values()];
}

export function effectiveMergeProposals(manager: Pick<Manager, 'mergeProposals'>, goal: Goal): MergeProposalsMode {
  const goalPref = goal.settings?.mergeProposals;
  if (goalPref && goalPref !== 'inherit') return goalPref;
  return manager.mergeProposals ?? 'card';
}

type GoalRunRef = Goal['taskRefs'][number] | GoalRoutineTask;

/** Every task the goal shows: its own `taskRefs`, then its routines' tasks it does not link, once each. */
export function goalRunRefs(goal: Pick<Goal, 'taskRefs'>, routineTasks: readonly GoalRoutineTask[] = []): GoalRunRef[] {
  const seen = new Set(goal.taskRefs.map((ref) => `${ref.projectId}/${ref.runId}`));
  const out: GoalRunRef[] = goal.taskRefs.map((ref) => ({ ...ref }));
  for (const ref of routineTasks) {
    const key = `${ref.projectId}/${ref.runId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

/**
 * R1's read-time fallback for turns from before `fromMessageIds` was stored: an assistant reply's
 * `startedTasks` belong to the LAST user message before it (a burst of messages links once).
 */
export function goalTaskMessageIndex(messages: readonly ManagerMessage[]): Map<string, string> {
  const index = new Map<string, string>();
  let anchor: string | undefined;
  for (const message of messages) {
    if (message.kind === 'user') anchor = message.id;
    else if (message.kind === 'assistant' && anchor) {
      for (const task of message.startedTasks ?? []) {
        const key = `${task.projectId}/${task.runId}`;
        if (!index.has(key)) index.set(key, anchor);
      }
    }
  }
  return index;
}

/** The nearest dispatch ancestor of `run` that the goal links itself. */
function leadRunIdOf(run: RunRecord, runs: ReadonlyMap<string, RunRecord> | undefined, own: ReadonlySet<string>): string | undefined {
  let parentId = run.dispatch?.parentRunId;
  for (let depth = 0; parentId && depth < 8; depth += 1) {
    if (own.has(parentId)) return parentId;
    parentId = runs?.get(parentId)?.dispatch?.parentRunId;
  }
  return undefined;
}

export function resolveGoalTasks(
  goal: Goal,
  runsByProject: ReadonlyMap<string, ReadonlyMap<string, RunRecord>>,
  context?: GoalPrContext,
  routineTasks: readonly GoalRoutineTask[] = [],
  otherGoalTasks?: ReadonlySet<string>,
  /** The goal's chat, for R1's fallback on tasks whose ref stores no `fromMessageIds`. */
  messages?: readonly ManagerMessage[],
): GoalTaskEntry[] {
  const entries: GoalTaskEntry[] = [];
  let fallback: Map<string, string> | undefined;
  const ownByProject = new Map<string, Set<string>>();
  for (const ref of goal.taskRefs) {
    const set = ownByProject.get(ref.projectId) ?? new Set<string>();
    set.add(ref.runId);
    ownByProject.set(ref.projectId, set);
  }
  const routineKeys = new Set(routineTasks.map((task) => `${task.projectId}/${task.runId}`));
  // A review run for a PR may lack its own `prEnded` stamp even though another run in the same
  // project already recorded the PR as merged. Reuse that verified merge state when unresolved.
  const mergedPrByProject = new Map<string, Map<number, string>>();
  const mergedEndOf = (projectId: string, prNumber: number): string | undefined => {
    let byNumber = mergedPrByProject.get(projectId);
    if (!byNumber) {
      byNumber = new Map();
      for (const candidate of runsByProject.get(projectId)?.values() ?? []) {
        if (candidate.prEnded?.state === 'merged') {
          const existing = byNumber.get(candidate.prEnded.number);
          if (!existing || candidate.prEnded.at > existing) byNumber.set(candidate.prEnded.number, candidate.prEnded.at);
        }
      }
      mergedPrByProject.set(projectId, byNumber);
    }
    return byNumber.get(prNumber);
  };
  for (const ref of goalRunRefs(goal, routineTasks)) {
    const key = `${ref.projectId}/${ref.runId}`;
    const isOwn = ownByProject.get(ref.projectId)?.has(ref.runId) ?? false;
    // Never leak a task filed under another goal via a routine.
    if (!isOwn && otherGoalTasks?.has(key)) continue;
    const runs = runsByProject.get(ref.projectId);
    const run = runs?.get(ref.runId);
    if (!run) continue;
    const source = context?.get(ref.projectId);
    const rawPr = goalTaskPr(run, source);
    const mergedAt = rawPr && !rawPr.status ? mergedEndOf(ref.projectId, rawPr.number) : undefined;
    const pr = rawPr && mergedAt ? { ...rawPr, status: 'merged' as const, endedAt: rawPr.endedAt ?? mergedAt } : rawPr;
    const title = run.titleSummary ?? run.title;
    const taskOutcome = goalChecklistOutcome([title], pr?.number) ? undefined : runTaskOutcome(run, pr?.number);
    const branch = goalRunBranch(run, source);
    const hasBranchChanges = run.readOnly || run.enforceReadOnly
      ? false
      : run.diffStat !== undefined
        ? run.diffStat.files > 0 || run.diffStat.adds > 0 || run.diffStat.dels > 0
        : undefined;
    const hasWorktree = !run.readOnly
      && !run.enforceReadOnly
      && run.worktree !== false
      && Boolean(run.worktreePath)
      && !run.worktreeReclaimedAt
      && (!source?.checkedWorktrees?.has(run.worktreePath!) || Boolean(source.branches?.has(run.worktreePath!)) || existsSync(run.worktreePath!));
    // A dispatched child folds under its lead and never gets its own message link.
    const leadRunId = leadRunIdOf(run, runs, ownByProject.get(ref.projectId) ?? new Set());
    const stored = 'fromMessageIds' in ref ? ref.fromMessageIds : undefined;
    const fromMessage = leadRunId || stored?.length ? undefined : (fallback ??= goalTaskMessageIndex(messages ?? [])).get(key);
    const fromMessageIds = leadRunId ? undefined : stored?.length ? stored : fromMessage ? [fromMessage] : undefined;
    const tryIt = 'tryIt' in ref ? ref.tryIt : undefined;
    const tryVerdict = tryIt && 'tryVerdict' in ref ? ref.tryVerdict : undefined;
    const previewReady = 'previewReady' in ref ? ref.previewReady : undefined;
    const handedBack = 'handedBack' in ref ? ref.handedBack : undefined;
    const landedAt = taskWorkLandedAt(run, source, runs);
    const earlierPrs = pr && !leadRunId ? goalTaskEarlierPrs(run, pr, source, runs) : [];
    entries.push({
      projectId: ref.projectId,
      runId: ref.runId,
      linkedAt: ref.linkedAt,
      title,
      status: run.status,
      taskState: goalRunTaskState(run, pr),
      workflow: run.workflow,
      ...(run.archived ? { archived: true as const } : {}),
      ...(routineKeys.has(`${ref.projectId}/${ref.runId}`) || 'job' in ref || run.automation || run.automationTracker || run.automationTrigger
        ? { viaRoutine: true as const } : {}),
      ...(landedAt ? { landed: true as const, landedAt } : {}),
      ...(branch !== undefined ? { branch } : {}),
      ...(hasBranchChanges !== undefined ? { hasBranchChanges } : {}),
      ...(hasWorktree ? { hasWorktree: true as const } : {}),
      ...(pr ? { prNumber: pr.number } : {}),
      ...(pr?.url !== undefined ? { prUrl: pr.url } : {}),
      ...(pr?.status !== undefined ? { prStatus: pr.status } : {}),
      ...(pr?.endedAt ? { prEndedAt: pr.endedAt } : {}),
      ...(pr?.title ? { prTitle: pr.title } : {}),
      ...(pr?.basePr ? { prBase: pr.basePr } : {}),
      ...(earlierPrs.length ? { earlierPrs } : {}),
      ...(taskOutcome ? { taskOutcome } : {}),
      lastActivityAt: lastActivityAt(run),
      createdAt: run.createdAt,
      ...(run.finishedAt !== undefined ? { finishedAt: run.finishedAt } : {}),
      ...(run.idleClosedAt !== undefined ? { idleClosedAt: run.idleClosedAt } : {}),
      ...(run.awaitingAnswerSince !== undefined ? { awaitingAnswerSince: run.awaitingAnswerSince } : {}),
      ...(run.waitingSince !== undefined ? { waitingSince: run.waitingSince } : {}),
      ...(run.status === 'queued' && run.queueWaitReason ? { queueWaitReason: run.queueWaitReason } : {}),
      ...(run.costUsd !== undefined ? { costUsd: run.costUsd } : {}),
      ...(leadRunId ? { leadRunId } : {}),
      ...(fromMessageIds ? { fromMessageIds: [...fromMessageIds] } : {}),
      ...(tryIt ? { tryIt } : {}),
      ...(tryVerdict ? { tryVerdict } : {}),
      ...(previewReady ? { previewReady } : {}),
      ...(handedBack ? { handedBack } : {}),
    });
  }
  return entries.sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
}

/**
 * When a task's work landed, or undefined. A child without its own PR needs explicit landing
 * evidence (an in-place landing on the run).
 */
export function taskWorkLandedAt(run: RunRecord, source?: GoalProjectPrs, runs?: ReadonlyMap<string, RunRecord>): string | undefined {
  const owned = ownedGoalPrs(run, source, runs)[0];
  if (owned) return owned.status === 'merged' ? owned.endedAt : undefined;
  if (run.landing?.status === 'landed') return run.landing.at;
  if (!run.dispatch?.parentRunId && run.prEnded?.state === 'merged') {
    const pr = goalTaskPr(run, source);
    if (!pr || (pr.number === run.prEnded.number && pr.status === 'merged')) return run.prEnded.at;
  }
  return undefined;
}

/** A row whose card the user skipped is settled, as an answered one is (item-226b11). */
export function skippedRoutineItems(
  items: GoalRoutineItem[],
  messages: readonly ManagerMessage[] | undefined,
  skipped: ((message: ManagerMessage) => boolean) | undefined,
): GoalRoutineItem[] {
  if (!skipped || !messages?.length) return items;
  const byId = new Map(messages.map((message) => [message.id, message]));
  return items.map((item) => {
    const card = item.state === 'awaiting-you' && item.decision?.kind === 'goal-message' ? byId.get(item.decision.messageId) : undefined;
    if (!card || !skipped(card)) return item;
    const { decision: _decision, ...rest } = item;
    return { ...rest, state: 'done' as const, doneAt: card.at };
  });
}

export function summarizeGoal(
  manager: Manager,
  goal: Goal,
  goalsStore: Pick<GoalsStore, 'memoryCount' | 'allMessages'>,
  runsByProject: ReadonlyMap<string, ReadonlyMap<string, RunRecord>>,
  context?: GoalPrContext,
  routine?: GoalRoutineProjection,
  workspaceDecisions?: ReturnType<typeof openGoalDecisions>,
  skipped?: Parameters<typeof openGoalDecisions>[2],
): GoalSummary {
  let activeTaskCount = 0;
  let waitingTaskCount = 0;
  let taskCount = 0;
  const explicit = new Set(goal.taskRefs.map((ref) => `${ref.projectId}/${ref.runId}`));
  const routineKeys = new Set(routine?.tasks.map((ref) => `${ref.projectId}/${ref.runId}`));
  const routineWaiting = new Set(routine?.items.flatMap((item) =>
    item.state === 'awaiting-you' && item.task ? [`${item.task.projectId}/${item.task.runId}`] : []));
  const refs = goalRunRefs(goal, routine?.tasks);
  for (const ref of refs) {
    const key = `${ref.projectId}/${ref.runId}`;
    const run = runsByProject.get(ref.projectId)?.get(ref.runId);
    if (run || explicit.has(key)) taskCount += 1;
    if (!run) continue;
    const state = goalRunTaskState(run, goalTaskPr(run, context?.get(ref.projectId)));
    if (routineWaiting.has(key) || (!routineKeys.has(key) && state === 'waiting_on_you')) waitingTaskCount += 1;
    else if (state === 'queued' || state === 'in_progress') activeTaskCount += 1;
  }
  const mergeStyle = effectiveMergeProposals(manager, goal);
  const attention = goal.status === 'done' ? undefined : projectGoalAttention(
    goal, refs, runsByProject, context, manager.inactive ? [] : openGoalDecisions(goalsStore.allMessages(manager.id, goal.id), mergeStyle, skipped),
    routine, workspaceDecisions && !manager.inactive
      ? { decisions: workspaceDecisions, mergeStyle, projects: manager.projects === 'all' ? [] : manager.projects }
      : undefined,
  );
  // The old checklist stays on the stored goal for a downgrade, never in what the server sends.
  const { checklist: _checklist, checklistOrder: _order, routineChecklistHistory: _history, pastRoutineRefs: _past, ...stored } = goal;
  const items = settleDeclaredOnDonePrs(skippedRoutineItems([...(routine?.items ?? [])],
    skipped && goalsStore.allMessages(manager.id, goal.id), skipped));
  const steps = attention ? routineSteps(items) : [];
  const nextRoutineRunAt = goal.status === 'done' || manager.inactive ? undefined : goal.routineRefs.flatMap((ref) => {
    const job = ref.kind === 'manager-job' ? manager.jobs.find((entry) => entry.id === ref.jobId) : undefined;
    if (!job?.enabled) return [];
    if (jobIsScheduled(job)) return [new Date(scheduledJobDueAt(job, scheduledJobBase(job, manager), Date.now(), localTimeZone())).toISOString()];
    const last = job.lastRunAt ? Date.parse(job.lastRunAt) : NaN;
    if (!Number.isFinite(last)) return [];
    return [new Date(last + job.everyMinutes * 60_000).toISOString()];
  }).sort()[0];
  return {
    ...stored,
    ...(items.length ? { routineItems: items } : {}),
    ...(nextRoutineRunAt ? { nextRoutineRunAt } : {}),
    taskCount,
    activeTaskCount,
    waitingTaskCount,
    ...(attention ? { attention: steps.length ? { ...attention, routineSteps: steps } : attention } : {}),
    routineCount: goal.routineRefs.length,
    memoryCount: goalsStore.memoryCount(manager.id, goal.id),
    effectiveMergeProposals: mergeStyle,
  };
}
