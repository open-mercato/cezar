import { existsSync, readFileSync } from 'node:fs';
import { AUTOMATION_ACTIONS, AUTOMATION_DEFINITIONS, definitionRows } from '../automations/store.ts';
import { routineSteps, settleDeclaredOnDonePrs, settleMineOnRoutineRows } from './goal-routine-settle.ts';
import { join } from 'node:path';
import {
  goalChecklistOutcome,
  isAutomaticDoneBy,
  legacyGoalChecklistPrNumber,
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
  type ManagerMessage,
  type MergeProposalsMode,
  type Routine,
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
} from '@open-mercato/cezar-contract';
import {
  automationDefinitionsFileSchema,
  automationLogRecordSchema,
  automationStateFileSchema,
} from '../automations/types.ts';
import { lastActivityAt } from '../runs/run-index.ts';
import { jobIsScheduled, scheduledJobBase, scheduledJobDueAt } from './job-schedule.ts';
import type { RunRecord } from '../runs/store.ts';
import { automaticChecklistItemTitle, canFixChecklistItem, dedupeGoalChecklist, goalItemWork, hasImplementationFiles, taskChecklistOutcome } from './goal-items.ts';
import type { GoalRoutineProjection, GoalRoutineTask } from './goal-routine-checklist.ts';
import { withRoutineChecklistIds } from './goal-tick-history.ts';
import { goalPrOf, goalRunBranch, goalRunTaskState, goalTaskPr, isGoalPr, ownedGoalPrs, type GoalPr, type GoalPrContext, type GoalProjectPrs } from './goal-prs.ts';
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

export interface ProjectRoutineSource {
  projectId: string;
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

/** An already-handled item re-read on every poll is one entry, not one per tick (older logs). */
function foldRepeatDuplicates(logs: readonly AutomationLogRecord[]): AutomationLogRecord[] {
  const seen = new Set<string>();
  return logs.filter((log) => {
    if (log.result !== 'duplicate') return true;
    const key = `${log.event ?? ''}|${log.githubNumber ?? ''}|${log.trackerKey ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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
  if (log.result === 'baseline' || log.result === 'preview') return undefined;

  let outcome: RoutineOutcome;
  let summary: string;

  if (log.result === 'no-match' || log.result === 'duplicate' || log.result === 'nothing-to-do') {
    outcome = 'nothing';
    // Older logs say "A durable receipt already exists…": internal words, never shown.
    summary = log.result === 'duplicate' ? 'Already handled' : log.reason ?? 'Nothing to do';
  } else if (log.result === 'skipped') {
    // A skip started no task: a quiet check, not a cancelled run.
    outcome = log.runId ? 'cancelled' : 'nothing';
    summary = log.reason ? `Skipped: ${log.reason}` : 'Skipped';
  } else if (log.result === 'error' || log.result === 'failed' || log.result === 'rate-limited') {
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
<<<<<<< HEAD
=======
    ...(run?.finishedAt && outcome !== 'running' && outcome !== 'queued' ? { finishedAt: run.finishedAt } : {}),
    ...(result ? { result } : {}),
    // One schedule fire, for the goal thread's grouping; a GitHub poll records none.
    ...(run?.automationTrigger ? { fire: `${run.automationTrigger.trigger}:${run.automationTrigger.occurrenceAt}` } : {}),
    ...(outcome === 'queued' && run?.queueWaitReason ? { queueWaitReason: run.queueWaitReason } : {}),
    ...(run?.tokensUsed ? { tokensUsed: run.tokensUsed } : {}),
    // A routine task's ask goes to its manager (#3090): the run needs the user only once a chat card asks them.
    ...(outcome === 'waiting' && run ? { waitingOn: taskCards().has(`${projectId}/${run.id}`) ? 'you' as const : 'manager' as const } : {}),
>>>>>>> 3480ae0 (fix(routines): show a parked routine run as with its manager, not running (#3089))
  };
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
<<<<<<< HEAD
}): Routine[] {
  const { manager, goals, messages, projects, filterGoalId, latestEnabledOnly, includeAutomation, findAutomationRun, onRuns } = params;
=======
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
>>>>>>> 3480ae0 (fix(routines): show a parked routine run as with its manager, not running (#3089))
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

  // 1. Manager jobs
  for (const job of manager.jobs) {
    if (latestEnabledOnly && !job.enabled) continue;
    const id = routineIdOf({ kind: 'manager-job', jobId: job.id });
    const link = goalLinkByRoutineId.get(id);
    const goalId = link?.goalId ?? null;
    const goalTitle = goalId ? goalTitleById.get(goalId) : undefined;

    const jobMessages = messages
      .filter(
        (m): m is Extract<ManagerMessage, { kind: 'assistant' }> =>
          m.kind === 'assistant' && m.turn === 'job' && (m.jobId ? m.jobId === job.id : m.jobName === job.name) && m.automationReport === undefined,
      )
      .slice()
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
<<<<<<< HEAD
=======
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
>>>>>>> 3480ae0 (fix(routines): show a parked routine run as with its manager, not running (#3089))
  for (const project of projects) {
    const snap = readProjectAutomationsFromDisk(project.dataDir);
    const runById = runsOf(project.projectId);
    const logsByAuto = new Map<string, AutomationLogRecord[]>();
    for (const log of snap.logs) {
      const list = logsByAuto.get(log.automationId);
      if (list) list.push(log);
      else logsByAuto.set(log.automationId, [log]);
    }
    const reportMapForProject = new Map<string, ManagerMessage>();
    for (const [key, msg] of reportMsgByProjectRun.entries()) {
      if (key.startsWith(`${project.projectId}/`)) {
        reportMapForProject.set(key.slice(project.projectId.length + 1), msg);
      }
    }

    for (const def of snap.definitions) {
      // Skip internal one-off composer deferred starts
      if (def.deferredStart || (latestEnabledOnly && !def.enabled) || includeAutomation?.(project.projectId, def) === false) continue;
      const id = routineIdOf({ kind: 'automation', projectId: project.projectId, automationId: def.id });
      const link = goalLinkByRoutineId.get(id);
      const goalId = link?.goalId ?? null;
      const state = snap.states[def.id];
      const rawLogs = foldRepeatDuplicates((logsByAuto.get(def.id) ?? []).slice().sort((a, b) => b.seq - a.seq));
      const allRuns: RoutineRun[] = [];
      const results = new Map<string, RoutineResult>();
      const seenTasks = new Set<string>();
      for (const log of rawLogs) {
        // A fan-out item's task runs in the project that printed it (spec 2026-12-16 § 5).
        const elsewhere = log.projectId && log.projectId !== project.projectId ? log.projectId : undefined;
        const ownRuns = elsewhere ? runsOf(elsewhere) : runById;
        const run = log.runId ? ownRuns.get(log.runId) : undefined;
        const origin = run?.automation ?? run?.automationTracker ?? run?.automationTrigger;
        if (findAutomationRun && origin && (origin.automationId !== def.id || (log.receiptId && origin.receiptId !== log.receiptId))) continue;
        const external = !run && !elsewhere && log.runId && log.receiptId ? findAutomationRun?.(project.projectId, log) : undefined;
        const mapped = mapAutomationLogToRoutineRun(
          log,
          external?.projectId ?? elsewhere ?? project.projectId,
          run ?? external?.run,
          reportMapForProject,
          manager.id,
          goalId,
        );
        if (mapped) {
          allRuns.push(mapped);
          if (latestEnabledOnly) break;
        }
        if (!log.runId || seenTasks.has(log.runId) || !['launched', 'manual', 'catch-up'].includes(log.result)) continue;
        if (origin && (origin.automationId !== def.id || (log.receiptId && origin.receiptId !== log.receiptId))) continue;
        seenTasks.add(log.runId);
        addWeeklyResults(results, ownRuns, log.runId, nowMs);
      }

      const nextRunAt = def.enabled ? (state?.nextRunAt ?? state?.nextCheckAt) : undefined;
      const lastRunAt = state?.lastRunAt ?? state?.lastSuccessAt ?? allRuns[0]?.at;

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
            ...(step.skill !== undefined ? { skill: step.skill } : {}),
            ...(step.command !== undefined ? { check: true as const } : {}),
          })) } : {}),
          prompt: def.task.prompt,
          ...(def.prepare ? { prepareMode: def.prepare.agentWhen === 'never' ? 'script' as const : 'script-agent' as const, prepareRun: def.prepare.run, ...(def.prepare.output === 'json' ? { prepareJson: true as const } : {}) } : {}),
          ...(def.projects && def.projects.length > 1 ? { projectIds: [project.projectId, ...def.projects.filter((other) => other !== project.projectId)] } : {}),
          ...(scriptNeedsApproval(def.prepare, state?.scriptChange) ? { scriptApprovalRequired: true as const } : {}),
          ...(def.task.runner !== undefined ? { runner: def.task.runner } : {}),
          ...(def.task.model !== undefined ? { model: def.task.model } : {}),
        },
        reportMode: automationReportMode(def, goalId !== null),
        ...(nextRunAt !== undefined ? { nextRunAt } : {}),
        ...(lastRunAt !== undefined ? { lastRunAt } : {}),
        runs: listedRuns(allRuns),
        week: weekWithResults(allRuns, nowMs, results),
      };
      routines.push(routine);
      onRuns?.(routine, allRuns, def.report?.managerId);
    }
  }

  if (filterGoalId !== undefined) {
    if (filterGoalId === '__workspace') return routines.filter((r) => r.goalId === null);
    return routines.filter((r) => r.goalId === filterGoalId);
  }
  return routines;
}

export function effectiveMergeProposals(manager: Pick<Manager, 'mergeProposals'>, goal: Goal): MergeProposalsMode {
  const goalPref = goal.settings?.mergeProposals;
  if (goalPref && goalPref !== 'inherit') return goalPref;
  return manager.mergeProposals ?? 'card';
}

interface GoalRunRef {
  projectId: string;
  runId: string;
  linkedAt: string;
  viaItem?: true;
}

/**
 * Every task the goal shows: its own `taskRefs`, then the tasks its checklist items link that it
 * does not (a dispatched child doing an item), once each. The rail and the counts both read these.
 */
export function goalRunRefs(goal: Goal, routineTasks: readonly GoalRoutineTask[] = []): GoalRunRef[] {
  const seen = new Set(goal.taskRefs.map((ref) => `${ref.projectId}/${ref.runId}`));
  const out: GoalRunRef[] = goal.taskRefs.map((ref) => ({ ...ref }));
  for (const item of goal.checklist?.mine ?? []) {
    if (!item.task) continue;
    const key = `${item.task.projectId}/${item.task.runId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ projectId: item.task.projectId, runId: item.task.runId, linkedAt: item.addedAt ?? goal.updatedAt, viaItem: true });
  }
  for (const ref of routineTasks) {
    const key = `${ref.projectId}/${ref.runId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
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
): GoalTaskEntry[] {
  const entries: GoalTaskEntry[] = [];
  const itemsOf = new Map<string, Array<{ id: string; title: string }>>();
  for (const item of goal.checklist?.mine ?? []) {
    if (!item.task) continue;
    const key = `${item.task.projectId}/${item.task.runId}`;
    itemsOf.set(key, [...(itemsOf.get(key) ?? []), { id: item.id, title: item.title }]);
  }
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
    const runs = runsByProject.get(ref.projectId);
    const run = runs?.get(ref.runId);
    if (!run) continue;
    const source = context?.get(ref.projectId);
    const rawPr = goalTaskPr(run, source);
    const mergedAt = rawPr && !rawPr.status ? mergedEndOf(ref.projectId, rawPr.number) : undefined;
    const pr = rawPr && mergedAt ? { ...rawPr, status: 'merged' as const, endedAt: rawPr.endedAt ?? mergedAt } : rawPr;
    const title = run.titleSummary ?? run.title;
    const taskOutcome = goalChecklistOutcome([title], pr?.number) ? undefined : taskChecklistOutcome(run, pr?.number);
    const branch = goalRunBranch(run, source);
    const items = itemsOf.get(`${ref.projectId}/${ref.runId}`);
    const leadRunId = ref.viaItem ? leadRunIdOf(run, runs, ownByProject.get(ref.projectId) ?? new Set()) : undefined;
    const landedAt = taskWorkLandedAt(run, source, runs);
    entries.push({
      projectId: ref.projectId,
      runId: ref.runId,
      linkedAt: ref.linkedAt,
      title,
      status: run.status,
      taskState: goalRunTaskState(run, pr),
      workflow: run.workflow,
      ...(routineKeys.has(`${ref.projectId}/${ref.runId}`) || 'job' in ref || run.automation || run.automationTracker || run.automationTrigger
        ? { viaRoutine: true as const } : {}),
      ...(landedAt ? { landed: true as const, landedAt } : {}),
      ...(branch !== undefined ? { branch } : {}),
      ...(pr ? { prNumber: pr.number } : {}),
      ...(pr?.url !== undefined ? { prUrl: pr.url } : {}),
      ...(pr?.status !== undefined ? { prStatus: pr.status } : {}),
      ...(pr?.endedAt ? { prEndedAt: pr.endedAt } : {}),
      ...(pr?.title ? { prTitle: pr.title } : {}),
      ...(pr?.basePr ? { prBase: pr.basePr } : {}),
      ...(taskOutcome ? { taskOutcome } : {}),
      lastActivityAt: lastActivityAt(run),
      createdAt: run.createdAt,
      ...(run.finishedAt !== undefined ? { finishedAt: run.finishedAt } : {}),
      ...(run.idleClosedAt !== undefined ? { idleClosedAt: run.idleClosedAt } : {}),
      ...(run.awaitingAnswerSince !== undefined ? { awaitingAnswerSince: run.awaitingAnswerSince } : {}),
      ...(run.costUsd !== undefined ? { costUsd: run.costUsd } : {}),
      ...(items ? { items } : {}),
      ...(ref.viaItem ? { viaItem: true as const } : {}),
      ...(leadRunId ? { leadRunId } : {}),
    });
  }
  return entries.sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
}

const CHECKLIST_LIVE_STATES = new Set<GoalTaskEntry['taskState']>(['failed', 'waiting_on_you', 'queued', 'in_progress']);

/**
 * The goal's tasks its checklist can derive a row from (web `deriveWhatsLeftItems`): PRs, live or
 * failed non-PR tasks, ticked ones and gap links. A superset, so the list stays slim without
 * second-guessing the client's rule.
 */
export function checklistRowTasks(goal: Pick<Goal, 'checklist'>, tasks: readonly GoalTaskEntry[]): GoalTaskEntry[] {
  const ticked = goal.checklist?.ticked ?? {};
  const gaps = new Set((goal.checklist?.gaps ?? []).flatMap((gap) => gap.taskRef ? [`${gap.taskRef.projectId}/${gap.taskRef.runId}`] : []));
  return tasks.filter((task) => {
    const key = `${task.projectId}/${task.runId}`;
    if (gaps.has(key)) return true;
    if (task.viaRoutine) return false;
    if (task.prNumber !== undefined) return !task.viaItem;
    return CHECKLIST_LIVE_STATES.has(task.taskState) || ticked[`task:${key}`] !== undefined;
  });
}

/**
 * When a task's work landed, or undefined. A child without its own PR needs explicit landing
 * evidence (`fixedIn` on the item or an in-place landing on the run).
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

/** Read-time landing ticks and legacy automatic item titles. */
export function withLandedChecklist(
  goal: Goal,
  runsByProject: ReadonlyMap<string, ReadonlyMap<string, RunRecord>>,
  context?: GoalPrContext,
): Goal {
  const deduped = dedupeGoalChecklist(goal, runsByProject, context);
  const mine = deduped.checklist?.mine;
  if (!mine?.length) return deduped;
  let goalPr: GoalPr | undefined | null = null;
  const goalPrNow = () => goalPr === null ? (goalPr = goalPrOf(deduped, runsByProject, context)) : goalPr;
  const next = mine.map((stored) => {
    const item = stored.addedBy === 'manager' && legacyGoalChecklistPrNumber(stored.title) !== undefined
      ? { ...stored, title: automaticChecklistItemTitle(deduped, stored, runsByProject, context), finalRole: 'merge' as const }
      : stored;
    const runs = item.task && runsByProject.get(item.task.projectId);
    const run = item.task && runs?.get(item.task.runId);
    if (run && !canFixChecklistItem(run)) {
      // Old links can include a stale automatic tick. Keep the saved row and any explicit tick.
      if (isAutomaticDoneBy(item.doneBy)) {
        const { fixedIn: _fixedIn, doneAt: _doneAt, doneBy: _doneBy, ...open } = item;
        return { ...open, done: false };
      }
      const { fixedIn, ...withoutFix } = item;
      return fixedIn ? withoutFix : item;
    }
    if (item.done || item.reopened) return item;
    if (item.fixedIn?.goalPr) {
      // Pushed into the goal PR: done there while it is open, landed once it merges, open again if it closes.
      const pr = goalPrNow();
      const own = isGoalPr(pr, item.fixedIn.goalPr) ? pr : undefined;
      if (own?.status === 'merged') return { ...item, done: true, doneAt: own.endedAt ?? item.fixedIn.at, doneBy: 'landed' as const };
      if (own?.status === 'closed') {
        const { fixedIn: _closed, ...open } = item;
        return open;
      }
      return { ...item, done: true, doneAt: item.fixedIn.at, doneBy: 'goal-pr' as const };
    }
    if (item.fixedIn) {
      return { ...item, done: true, doneAt: item.fixedIn.at, doneBy: 'landed' as const };
    }
    if (!item.task || !run) return item;
    const source = context?.get(item.task.projectId);
    // Dispatched PRs require their exact merged head to pass the same git proof as local merges.
    // In-place landing already recorded the change's SHA and paths in the engine.
    const landing = run.landing;
    const at = run.dispatch?.parentRunId
      ? landing?.status === 'landed' && landing.sha && landing.files && hasImplementationFiles(landing.files) ? landing.at : undefined
      : taskWorkLandedAt(run, source, runs);
    if (!at) return item;
    return { ...item, done: true, doneAt: at, doneBy: 'landed' as const };
  });
  return next.some((item, index) => item !== mine[index]) ? { ...deduped, checklist: { ...deduped.checklist, mine: next } } : deduped;
}

export function mergeRoutineChecklistHistory(items: readonly GoalRoutineItem[] = [], history: readonly GoalRoutineItem[] = []): GoalRoutineItem[] {
  const ids = new Set(items.map((item) => item.id));
  const prKey = (item: GoalRoutineItem) =>
    item.subject?.kind === 'pr'
      ? (item.subject.url?.toLowerCase() ?? (item.task ? `${item.task.projectId}#${item.subject.number}` : undefined))
      : undefined;
  const seenPrs = new Set(items.flatMap((item) => {
    const key = prKey(item);
    return key ? [key] : [];
  }));
  return [
    ...items,
    ...history.filter((item) => {
      if (ids.has(item.id)) return false;
      const key = prKey(item);
      if (key && seenPrs.has(key)) return false;
      ids.add(item.id);
      if (key) seenPrs.add(key);
      return true;
    }),
  ];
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
  // An item's task counts once it exists; the goal's own links count as before.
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
  const { routineChecklistHistory, ...withLanded } = withLandedChecklist(routine?.aliases?.size ? withRoutineChecklistIds(goal, routine.aliases) : goal, runsByProject, context);
  const items = settleDeclaredOnDonePrs(skippedRoutineItems(mergeRoutineChecklistHistory(routine?.items, routineChecklistHistory?.items),
    skipped && goalsStore.allMessages(manager.id, goal.id), skipped));
  const mine = items.length && withLanded.checklist?.mine?.some((item) => !item.done && !item.task && item.fromMessageId)
    ? settleMineOnRoutineRows(withLanded.checklist.mine, items, goalsStore.allMessages(manager.id, goal.id)) : undefined;
  const landed = mine ? { ...withLanded, checklist: { ...withLanded.checklist, mine } } : withLanded;
  const itemWork = goalItemWork(landed, runsByProject, context);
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
    ...landed,
    ...(itemWork ? { itemWork } : {}),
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
