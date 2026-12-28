import { Hono } from 'hono';
import {
  isValidTimeZone,
  scheduleTimingIssue,
  automationConversionProposalInputSchema,
  automationConvertStartInputSchema,
  automationProposalApplyInputSchema,
  automationConversionProgressInputSchema,
  converterTokenEstimate,
  parseJobConversionId,
  jobConversionId,
  unsafePrepareEnvName,
  proposalInlineScriptIssue,
  CONVERTER_STORE_SCRIPT_DIR,
  type AutomationConversionProposal,
  type AutomationCostComparison,
  type AutomationCostSummary,
  type AutomationConversionScriptFileStatus,
  type AutomationProposalResponse,
  type AutomationConverterStartNowResponse,
  type AutomationPrepare,
} from '@open-mercato/cezar-contract';
import { isCredentialName } from '../core/secret-redaction.ts';
import { AutomationConversionStore, JobConversionHosts } from '../automations/conversion-store.ts';
import { converterScriptSource } from '../automations/script-store.ts';
import { converterHasScript, inspectScriptFile, isSafeScriptRelPath } from '../automations/conversion-script-file.ts';
import {
  collectRunCommands,
  computeAutomationCost,
  HISTORY_SAMPLE_LIMIT,
  isScriptGate,
  runTreeTokens,
  sampleAgentRows,
  trendWindowStart,
} from '../automations/conversion-signals.ts';
import { buildConverterPrompt, type ConverterRunContext } from '../automations/conversion-prompt.ts';
import { committedOnRef } from '../automations/prepare.ts';
import type { AutomationDefinition, AutomationLogRecord } from '../automations/types.ts';
import type { ProjectContext } from './project-context.ts';
import type { RunRecord } from '../runs/store.ts';
import { AGENT_HEADER, fromAgent, SCRIPT_REMOTE_REFUSAL } from './prepare-automation-routes.ts';
import { jsonZodValidator } from './validators.ts';
import { RUN_TOKEN_HEADER, runTokenMatches } from '../core/run-token.ts';
import { loadWorkflows } from '../workflows/load.ts';

export const RUN_HEADER = 'x-cez-run';
export const CONVERTER_WRITE_REFUSAL =
  'A converter task may only submit a proposal (`cez automation propose`); it cannot edit, pause, or delete the routine.';
export const CONVERSION_AGENT_REFUSAL = 'Apply or revert a conversion from the local cockpit.';

const DAY_MS = 24 * 60 * 60_000;
const DISMISS_SUGGESTION_DAYS = 30;
const KEEP_DISMISS_DAYS = 90;

export interface AutomationConversionRouteDeps {
  scriptWritesAllowed: () => boolean;
  /** Move a proposal's script from the converter's worktree or branch into the scripts store. */
  adoptScripts?: <P extends AutomationPrepare>(project: ProjectContext, prepare: P, by?: string, from?: { runId?: string; branches?: readonly string[] }) => Promise<P>;
  timeZone: () => string;
  startConverterRun: (
    project: ProjectContext,
    automation: AutomationDefinition,
    prompt: string,
    title: string,
    /** A job's workspace, whose accounts the converter runs on, and its goal, which it files under;
     *  an automation's are looked up. */
    job?: { managerId: string; goalId?: string },
  ) => Promise<{ runId: string; branch?: string }>;
  /** Puts a queued converter that never started back through the workspace routing; false when it moved on. */
  rerouteConverterRun?: (
    project: ProjectContext,
    automation: AutomationDefinition,
    runId: string,
    job?: { managerId: string; goalId?: string },
  ) => Promise<boolean>;
  onAutomationChanged: (project: ProjectContext, automationId: string, revision: number) => void;
  otherProject?: (projectId: string) => Promise<ProjectContext | undefined>;
  resumeManagerJob?: (managerId: string, jobId: string) => Promise<void>;
  /** A manager job converts through these routes under `jobConversionId(managerId, jobId)`. */
  /** `undefined` when the manager or the job is gone. */
  managerJob?: (managerId: string, jobId: string) => Promise<ManagerJobConversionSource | undefined>;
  pauseManagerJob?: (managerId: string, jobId: string) => Promise<void>;
  setManagerJobPrompt?: (managerId: string, jobId: string, prompt: string) => Promise<void>;
  linkRoutineToGoal?: (managerId: string, goalId: string, projectId: string, automationId: string) => void;
  unlinkRoutineFromGoal?: (managerId: string, projectId: string, automationId: string) => void;
  /** Where job hosts are recorded; tests point it at their own home. */
  jobHosts?: () => JobConversionHosts;
}

/** What the routes need to know about a manager job (spec edge case: jobs). */
export interface ManagerJobConversionSource {
  managerId: string;
  jobId: string;
  goalId: string | null;
  name: string;
  prompt: string;
  enabled: boolean;
  schedules?: AutomationDefinition['schedules'];
  timeZone?: string;
  everyMinutes: number;
  /** The manager's projects: a job's conversion is hosted by one of them. */
  connectedProjects: 'all' | readonly string[];
  cost: AutomationCostSummary;
  /** The cost as it stood at a moment (turns up to it), so a replaced job keeps its pre-conversion figures. */
  costAt?: (atMs: number) => AutomationCostSummary & { estimated?: boolean };
  /** The job's turns, newest first, as converter history. */
  turns: ConverterRunContext[];
  recentAnswers: Array<{ at: string; text: string }>;
}

const WEEK_MS = 7 * 24 * 60 * 60_000;

/** A job has no revision counter: this one changes whenever what the converter read changes,
 *  so a proposal made before an edit shows as stale and cannot overwrite it on apply. */
export function jobRevision(job: Pick<ManagerJobConversionSource, 'prompt' | 'schedules' | 'timeZone' | 'everyMinutes'>): number {
  const text = JSON.stringify([job.prompt, job.schedules ?? null, job.timeZone ?? null, job.everyMinutes]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0) % 2_000_000_000 + 1;
}

/** A job has no definition: this stands in for it in the converter prompt and the checks. */
function jobDefinition(id: string, job: ManagerJobConversionSource): AutomationDefinition {
  return {
    id,
    revision: jobRevision(job),
    name: job.name,
    enabled: job.enabled,
    kind: 'schedule',
    ...(job.schedules?.length ? { schedule: job.schedules[0], schedules: job.schedules } : {}),
    ...(job.timeZone ? { timeZone: job.timeZone } : {}),
    task: { prompt: job.prompt },
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  } as unknown as AutomationDefinition;
}

type Subject =
  | { kind: 'automation'; automation: AutomationDefinition }
  | { kind: 'job'; automation: AutomationDefinition; job: ManagerJobConversionSource; hostProjectId: string | undefined };

type SubjectResult = Subject | { refused: string; status: 404 | 409 | 503 };

/** A proposed schedule must be one the editor would save, and only a script may own it: a trim
 *  or keep that moved the trigger would take effect without the script approval pause. */
export function proposalScheduleIssue(
  proposal: Pick<AutomationConversionProposal, 'choice' | 'change'>,
  automation: AutomationDefinition,
  machineZone: string,
): string | null {
  const change = proposal.change;
  if (change?.timeZone !== undefined && !isValidTimeZone(change.timeZone)) {
    return `change.timeZone "${change.timeZone}" is not a known IANA time zone.`;
  }
  if (!change?.schedules?.length) return null;
  if (proposal.choice !== 'script' && proposal.choice !== 'gate') {
    return 'change.schedules is only accepted with a script or gate proposal.';
  }
  const zone = change.timeZone ?? (isValidTimeZone(automation.timeZone) ? automation.timeZone : machineZone);
  const timing = scheduleTimingIssue({ schedules: change.schedules }, zone);
  return timing ? `change.schedules: ${timing}` : null;
}

const TRIGGER_KEYS = ['events', 'intervalSeconds', 'filters', 'trackerTrigger', 'schedule', 'schedules', 'timeZone'] as const;
type TriggerSnapshot = { kind: AutomationDefinition['kind'] } & Record<string, unknown>;

/** What a trigger-to-schedule apply replaces, so Revert puts the event or poll back. */
function triggerOf(automation: AutomationDefinition): TriggerSnapshot {
  const snapshot: TriggerSnapshot = { kind: automation.kind };
  for (const key of TRIGGER_KEYS) if (automation[key] !== undefined) snapshot[key] = automation[key];
  if (automation.task.checkout !== undefined) snapshot.checkout = automation.task.checkout;
  if (automation.task.allowForkHeads !== undefined) snapshot.allowForkHeads = automation.task.allowForkHeads;
  return snapshot;
}

/** Explicit `undefined`, not a delete: `AutomationStore.update` merges over the stored definition. */
function withoutTrigger(automation: AutomationDefinition): AutomationDefinition {
  const next: Record<string, unknown> = { ...automation };
  for (const key of TRIGGER_KEYS) next[key] = undefined;
  return next as AutomationDefinition;
}

function onSchedules(automation: AutomationDefinition, schedules: NonNullable<AutomationDefinition['schedules']>, timeZone: string | undefined): AutomationDefinition {
  const zone = timeZone ?? automation.timeZone;
  return { ...withoutTrigger(automation), kind: 'schedule', schedule: schedules[0], schedules, ...(zone ? { timeZone: zone } : {}) };
}

function parseTrigger(raw: string): TriggerSnapshot | undefined {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && ['github', 'schedule', 'tracker'].includes(String((parsed as { kind?: unknown }).kind))) return parsed as TriggerSnapshot;
  } catch { /* a damaged snapshot reverts prompt and script only */ }
  return undefined;
}

function withTrigger(automation: AutomationDefinition, trigger: TriggerSnapshot): AutomationDefinition {
  const next: Record<string, unknown> = { ...withoutTrigger(automation), kind: trigger.kind };
  for (const key of TRIGGER_KEYS) if (trigger[key] !== undefined) next[key] = trigger[key];
  return next as AutomationDefinition;
}

/** `checkout`/`allowForkHeads` name a pull request's head: a scheduled run has none. */
function withoutPrHead<T extends AutomationDefinition['task']>(task: T): T {
  const { checkout: _checkout, allowForkHeads: _allow, ...rest } = task;
  return rest as T;
}

function prHeadOf(trigger: TriggerSnapshot | undefined): Partial<Pick<AutomationDefinition['task'], 'checkout' | 'allowForkHeads'>> {
  if (!trigger) return {};
  return {
    ...(trigger.checkout !== undefined ? { checkout: trigger.checkout as AutomationDefinition['task']['checkout'] } : {}),
    ...(trigger.allowForkHeads !== undefined ? { allowForkHeads: trigger.allowForkHeads as AutomationDefinition['task']['allowForkHeads'] } : {}),
  };
}

function rebaselinePoll(store: ProjectContext['automationStore'], definition: AutomationDefinition): void {
  const baselineAt = new Date().toISOString();
  store.setState(definition.id, (state) => ({
    ...state,
    revision: definition.revision,
    baselineAt,
    checkpoint: undefined,
    cursor: { timestamp: baselineAt },
    nextCheckAt: new Date(Date.parse(baselineAt) + (definition.intervalSeconds ?? 300) * 1_000).toISOString(),
  }));
  store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'baseline', reason: 'Reverted to its poll from a current-time baseline; records from while it ran on a schedule were not launched.' });
}

/** A converter parked at the review gate is finished too: it proposes or it never will. */
function isTerminalRun(project: ProjectContext, runId: string): boolean {
  const status = project.store.getRun(runId)?.status;
  return status === 'review' || status === 'done' || status === 'failed' || status === 'cancelled';
}

/**
 * The run a request proves is its caller's own: `x-cez-run` with its matching `x-cez-run-token`.
 * A wrong token is `'wrong'`, which callers refuse. With no token (an older `cez`) the header is
 * only a claim: `proven` is false, and callers accept it only for this routine's own converter.
 */
export function provenRun(runHeader: string | undefined, tokenHeader: string | undefined): { runId: string; proven: boolean } | undefined | 'wrong' {
  const runId = runHeader?.trim();
  if (!runId) return undefined;
  if (!tokenHeader?.trim()) return { runId, proven: false };
  return runTokenMatches(runId, tokenHeader) ? { runId, proven: true } : 'wrong';
}
export const RUN_REFUSAL = 'This request names a task run that is not the caller’s own.';

/**
 * Returns true if the request carries `x-cez-run` for a converter run in this project. It only
 * ever refuses (a converter may not edit or apply), so the bare header is enough to say no.
 */
export function isConverterRequest(project: ProjectContext, runHeader: string | undefined): boolean {
  const runId = runHeader?.trim();
  if (!runId) return false;
  const store = new AutomationConversionStore(project.automationStore.dataDir);
  return store.isConverterRun(runId);
}

/**
 * Conversion routes for making an agent routine cheaper (variant A).
 * Mounted under `/api/v1/p/:projectId` and `/api/v1` alongside `prepareAutomationRoutes`.
 */
// Named so `createAppParts` references it instead of inlining the route table (TS7056).
export type AutomationConversionApp = ReturnType<typeof automationConversionRoutes>;

export function automationConversionRoutes(deps: AutomationConversionRouteDeps) {
  const hosts = () => deps.jobHosts?.() ?? new JobConversionHosts();
  /** This project and the other projects a multi-project routine covers, by id. */
  const coveredProjects = async (project: ProjectContext, automation: Pick<AutomationDefinition, 'projects'>): Promise<Map<string, ProjectContext>> => {
    const contexts = new Map<string, ProjectContext>([[project.id, project]]);
    if (!deps.otherProject || !automation.projects?.length) return contexts;
    for (const pid of automation.projects) {
      if (pid === project.id) continue;
      const other = await deps.otherProject(pid).catch(() => undefined);
      if (other) contexts.set(pid, other);
    }
    return contexts;
  };
  /** The covered projects plus any project a log row names that still exists (one removed from the
   *  routine since), so each row's run is read in the project where it lives. */
  const rowProjects = async (project: ProjectContext, automation: Pick<AutomationDefinition, 'projects'>, logs: readonly AutomationLogRecord[]): Promise<Map<string, ProjectContext>> => {
    const contexts = await coveredProjects(project, automation);
    for (const pid of new Set(logs.map((row) => row.projectId).filter((pid): pid is string => Boolean(pid)))) {
      if (contexts.has(pid) || !deps.otherProject) continue;
      const other = await deps.otherProject(pid).catch(() => undefined);
      if (other) contexts.set(pid, other);
    }
    return contexts;
  };
  /** Two weeks uncapped, like the read model (a 5-minute gate logs ~2 000 rounds a week), from the
   *  start of that fortnight's first week (the trend's oldest bar), plus the newest 100 older rows and
   *  the newest older agent runs, so an infrequent routine or a gate after a quiet fortnight keeps a
   *  history. One pass over the log. Newest first. */
  const costHistory = (project: ProjectContext, id: string): AutomationLogRecord[] => {
    const since = new Date(trendWindowStart(Date.now(), deps.timeZone())).toISOString();
    const recent: AutomationLogRecord[] = [];
    const older: AutomationLogRecord[] = [];
    const extra: AutomationLogRecord[] = [];
    const rows = project.automationStore.logsSince('');
    for (let index = rows.length - 1; index >= 0; index--) {
      const row = rows[index]!;
      if (row.automationId !== id) continue;
      if (row.ts >= since) recent.push(row);
      else if (older.length < 100) older.push(row);
      else if (row.runId && extra.length < HISTORY_SAMPLE_LIMIT) extra.push(row);
    }
    return [...recent, ...older, ...extra];
  };
  // Starts awaiting their run, so a double click cannot start two converters before either is recorded.
  const starting = new Set<string>();
  /** An automation, or a job asked for through its host project (review of #2982, item 1). */
  /** `keepDisconnectedHost`: a host the manager no longer connects may still read and revert what it holds,
   *  but starts, proposals, applies and dismissals need a project the job is connected to. */
  const subjectOf = async (project: ProjectContext, id: string, { keepDisconnectedHost = false } = {}): Promise<SubjectResult> => {
    const jobRef = parseJobConversionId(id);
    if (!jobRef) {
      const automation = project.automationStore.get(id);
      return automation ? { kind: 'automation', automation } : { refused: 'not found', status: 404 };
    }
    if (!deps.managerJob) return { refused: 'not found', status: 404 };
    let job: ManagerJobConversionSource | undefined;
    try {
      job = await deps.managerJob(jobRef.managerId, jobRef.jobId);
    } catch {
      // A failed read is not a deleted job: the polled GET must never wipe a proposal or Revert.
      return { refused: 'Could not read the manager job; try again.', status: 503 };
    }
    if (!job) {
      // The job is gone: what it left in this project goes with it, and so does its host claim.
      new AutomationConversionStore(project.automationStore.dataDir).deleteForAutomation(id);
      const host = hosts().get(id);
      if (!host || host === project.id) hosts().release(id);
      return { refused: 'not found', status: 404 };
    }
    const hostProjectId = hosts().get(id);
    if (hostProjectId && hostProjectId !== project.id) {
      return { refused: `This job's optimization lives in project ${hostProjectId}; open it there.`, status: 409 };
    }
    // Any connected project may host it before a first start; a disconnected one never acts on it.
    const connected = job.connectedProjects === 'all' || job.connectedProjects.includes(project.id);
    if (!connected && !(keepDisconnectedHost && hostProjectId === project.id)) {
      return { refused: 'not found', status: 404 };
    }
    return { kind: 'job', automation: jobDefinition(id, job), job, hostProjectId };
  };
  /** Puts a converted automation back on its previous version. A routine that replaced a manager job
   *  also leaves the job's goal, marks the job's record reverted and resumes the job only if it ran. */
  const revertAutomation = async (
    project: ProjectContext,
    automation: AutomationDefinition,
    conversionStore: AutomationConversionStore,
  ): Promise<AutomationDefinition | string> => {
    if (!automation.conversion?.previous) return 'This routine has no previous version to revert to.';
    const prev = automation.conversion.previous;
    // Not the revision: enabling or approving the script bumps it too. Only a prompt edit is lost work.
    const applied = automation.conversion.appliedPrompt;
    if (applied !== undefined && automation.task.prompt !== applied) {
      return 'The prompt changed since this optimization was applied. Edit it by hand instead.';
    }
    // A trim-only conversion never touched the script, so a remote cockpit may revert it.
    if ((prev.prepare || automation.prepare) && !deps.scriptWritesAllowed()) return SCRIPT_REMOTE_REFUSAL;
    const nextTask = {
      ...automation.task,
      prompt: prev.prompt,
      ...(prev.model !== undefined ? { model: prev.model } : { model: undefined }),
    };
    const revertedAt = new Date().toISOString();
    const replacedJob = prev.replacedJob;
    if (replacedJob) {
      if (replacedJob.enabled !== false) await deps.resumeManagerJob?.(replacedJob.managerId, replacedJob.jobId);
      deps.unlinkRoutineFromGoal?.(replacedJob.managerId, project.id, automation.id);
      const jobId = jobConversionId(replacedJob.managerId, replacedJob.jobId);
      const record = conversionStore.getJobConversion(jobId);
      if (record && !record.revertedAt) conversionStore.setJobConversion(jobId, { ...record, revertedAt });
      deps.onAutomationChanged(project, jobId, 1);
    }
    const trigger = prev.trigger ? parseTrigger(prev.trigger) : undefined;
    const restored = trigger ? withTrigger(automation, trigger) : automation;
    const updated = project.automationStore.update(automation.id, automation.revision, {
      ...restored,
      enabled: replacedJob ? false : (prev.prepare ? false : automation.enabled),
      task: { ...nextTask, ...prHeadOf(trigger) },
      prepare: prev.prepare,
      conversion: { ...automation.conversion, revertedAt },
    }, (definition) => {
      // A restored poll starts from now: its cursor predates the schedule and would launch the backlog.
      if (trigger && definition.kind !== 'schedule') rebaselinePoll(project.automationStore, definition);
    });
    deps.onAutomationChanged(project, automation.id, updated.revision);
    return updated;
  };
  /** Converter runs already re-routed on read, so a poll does not route them again. */
  const rerouted = new Set<string>();
  /** A converter queued before it ran on the workspace's accounts (one pinned account, no fallback list)
   *  moves onto them the first time the card reads it. An account the user picked by hand stays, as in the queue sweep. */
  const rerouteStaleConverter = (project: ProjectContext, automation: AutomationDefinition, run: RunRecord | undefined, job?: { managerId: string; goalId?: string }) => {
    if (!run || run.status !== 'queued' || run.accountPinnedByUser || !deps.rerouteConverterRun) return;
    if ((run.fallbackPolicy as { source?: string } | undefined)?.source === 'manager' || rerouted.has(run.id)) return;
    rerouted.add(run.id);
    void deps.rerouteConverterRun(project, automation, run.id, job)
      .then((moved) => { if (moved) deps.onAutomationChanged(project, automation.id, automation.revision); })
      .catch(() => undefined);
  };
  /** An automation's Cost figures, its tasks read in whichever project they ran. */
  const automationCostOf = async (project: ProjectContext, automation: AutomationDefinition, conversionStore: AutomationConversionStore): Promise<AutomationCostSummary> => {
    const logs = costHistory(project, automation.id);
    // A multi-project routine's tasks run in the projects it covers (spec 2026-12-16 § 5). Only a
    // project a row's task ran in is loaded, once per request; quiet checks name none.
    const contexts = new Map<string, ProjectContext | undefined>([[project.id, project]]);
    for (const pid of new Set(logs.filter((row) => row.runId && row.projectId).map((row) => row.projectId!))) {
      if (!contexts.has(pid)) contexts.set(pid, await deps.otherProject?.(pid).catch(() => undefined));
    }
    const runsOf = new Map<string, readonly RunRecord[]>();
    for (const [pid, ctx] of contexts) if (ctx) runsOf.set(pid, ctx.store.listRuns());
    const runs = runsOf.get(project.id)!;
    // A row whose project is gone reads this one, like Cost (`ownTokensOnly`) and `/convert`.
    const ctxOf = (row: AutomationLogRecord) => (row.projectId ? contexts.get(row.projectId) : undefined) ?? project;
    const commandsByRunId = new Map<string, string[]>();
    // The same newest agent runs the signals judge, each read in the project where it ran.
    for (const row of sampleAgentRows(automation, logs, (runId, row) => Boolean(ctxOf(row).store.getRun(runId)))) {
      const ctx = ctxOf(row);
      if (!row.runId || commandsByRunId.has(row.runId)) continue;
      const { commands: cmds } = collectRunCommands(ctx.store, row.runId, 200, runsOf.get(ctx.id));
      if (cmds.length) commandsByRunId.set(row.runId, cmds);
    }
    return computeAutomationCost({
      definition: automation,
      logs,
      runs,
      runsInProject: (pid) => runsOf.get(pid),
      commandsByRunId,
      now: Date.now(),
      timeZone: deps.timeZone(),
      dismissedUntil: conversionStore.getDismissedUntil(automation.id),
    });
  };
  /** A routine that replaced a manager job: that job, and its cost as it stood when the routine took over. */
  const replacedJobOf = async (project: ProjectContext, automation: AutomationDefinition, conversionStore: AutomationConversionStore) => {
    const conversion = automation.conversion;
    const ref = conversion?.previous.replacedJob ?? conversion?.replacesJob;
    if (!ref || !deps.managerJob) return undefined;
    // The job's own record decides: still replaced by this routine, not reverted (a later trim carries only the ref).
    const record = conversionStore.getJobConversion(jobConversionId(ref.managerId, ref.jobId));
    if (!record || record.revertedAt || record.replacedBy?.projectId !== project.id || record.replacedBy.automationId !== automation.id) return undefined;
    const job = await deps.managerJob(ref.managerId, ref.jobId).catch(() => undefined);
    if (!job) return undefined;
    return { ref: { managerId: ref.managerId, jobId: ref.jobId }, since: record.appliedAt, job, cost: job.costAt?.(Date.parse(record.appliedAt)) ?? job.cost };
  };
  /** The job's last 7 days of agent runs up to the switch. A job paused, or quiet, in the week before it
   *  reaches back to the week ending at its last run, so a job that ran is never shown as an empty week. */
  const agentWeekOf = (job: ManagerJobConversionSource, since: string): { cost: AutomationCostSummary & { estimated?: boolean }; end: number } | undefined => {
    if (!job.costAt) return undefined;
    const sinceMs = Date.parse(since);
    const before = job.costAt(sinceMs);
    if (before.runsThisWeek) return { cost: before, end: sinceMs };
    const last = Math.max(...job.turns.map((turn) => Date.parse(turn.occurrenceAt)).filter((ms) => Number.isFinite(ms) && ms <= sinceMs));
    return Number.isFinite(last) ? { cost: job.costAt(last), end: last } : { cost: before, end: sinceMs };
  };
  /** The same 7-day units on both sides: the job's week before the routine took over, the routine's latest week. */
  const comparisonOf = (
    job: { managerId: string; jobId: string },
    routine: { projectId: string; automationId: string },
    since: string,
    agent: { cost: AutomationCostSummary & { estimated?: boolean }; end: number },
    script: AutomationCostSummary,
  ): AutomationCostComparison => {
    const sinceMs = Date.parse(since);
    const now = Date.now();
    const side = (cost: AutomationCostSummary & { estimated?: boolean }, from: number, to: number) => {
      const runs = cost.runsThisWeek ?? 0;
      return {
        tokens: cost.tokensThisWeek,
        runs,
        tokensPerRun: runs ? Math.round(cost.tokensThisWeek / runs) : 0,
        from: new Date(from).toISOString(),
        to: new Date(to).toISOString(),
        ...(cost.estimated ? { estimated: true as const } : {}),
      };
    };
    return {
      job,
      routine,
      since,
      agent: side(agent.cost, agent.end - WEEK_MS, agent.end),
      script: side(script, Math.max(now - WEEK_MS, sinceMs), now),
    };
  };
  return new Hono<{ Variables: { project: ProjectContext } }>()
    .get('/automations/:id/proposal', async (c) => {
      const project = c.get('project');
      const id = c.req.param('id');
      const subject = await subjectOf(project, id, { keepDisconnectedHost: true });
      if ('refused' in subject) return c.json({ error: subject.refused }, subject.status);
      const { automation } = subject;

      const conversionStore = new AutomationConversionStore(project.automationStore.dataDir);
      const jobRecord = subject.kind === 'job' ? conversionStore.getJobConversion(id) : null;
      // A replaced job no longer runs: its card keeps the figures it had when the routine took over.
      const costAsOf = jobRecord?.replacedBy && !jobRecord.revertedAt && subject.kind === 'job' && subject.job.costAt ? jobRecord.appliedAt : undefined;
      let cost: AutomationCostSummary;
      let replacedJob: AutomationProposalResponse['replacedJob'];
      let costEstimated = false;
      let comparison: AutomationCostComparison | undefined;
      if (subject.kind === 'job') {
        cost = costAsOf ? subject.job.costAt!(Date.parse(costAsOf)) : subject.job.cost;
        costEstimated = Boolean(costAsOf && (cost as { estimated?: boolean }).estimated);
        const by = costAsOf ? jobRecord?.replacedBy : undefined;
        const replacement = by && by.projectId === project.id ? project.automationStore.get(by.automationId) : undefined;
        const agentWeek = costAsOf ? agentWeekOf(subject.job, costAsOf) : undefined;
        if (costAsOf && by && replacement && agentWeek) {
          comparison = comparisonOf({ managerId: subject.job.managerId, jobId: subject.job.jobId }, by, costAsOf, agentWeek, await automationCostOf(project, replacement, conversionStore));
        }
      } else {
        cost = await automationCostOf(project, automation, conversionStore);
        const replaced = await replacedJobOf(project, automation, conversionStore);
        if (replaced) {
          const estimated = (replaced.cost as { estimated?: boolean }).estimated;
          if (replaced.cost.tokensPerRun) replacedJob = { ...replaced.ref, tokensPerRun: replaced.cost.tokensPerRun, ...(estimated ? { estimated: true as const } : {}) };
          const agentWeek = agentWeekOf(replaced.job, replaced.since);
          if (agentWeek) comparison = comparisonOf(replaced.ref, { projectId: project.id, automationId: automation.id }, replaced.since, agentWeek, cost);
        }
      }

      const proposal = conversionStore.getProposal(id);
      const active = conversionStore.getActiveConverter(id);
      let analysing: AutomationProposalResponse['analysing'] = null;
      if (active) {
        const run = project.store.getRun(active.runId);
        if (!isTerminalRun(project, active.runId)) {
          analysing = {
            runId: active.runId,
            projectId: active.projectId,
            startedAt: active.startedAt,
            ...(active.branch ?? run?.branch ? { branch: active.branch ?? run?.branch } : {}),
            ...(run?.status ? { status: run.status } : {}),
            ...(active.step ? { step: active.step } : {}),
            ...(run ? { tokensUsed: run.tokensUsed } : {}),
            ...(run?.status === 'queued' && run.queueWaitReason ? { queueWaitReason: run.queueWaitReason } : {}),
            ...(run?.runner ? { runner: run.runner } : {}),
            ...(run?.model ? { model: run.model } : {}),
          };
          rerouteStaleConverter(project, automation, run, subject.kind === 'job' ? { managerId: subject.job.managerId, ...(subject.job.goalId ? { goalId: subject.job.goalId } : {}) } : undefined);
        }
      }

      const converterRun = proposal ? project.store.getRun(proposal.converterRunId) : undefined;
      const includeContent = deps.scriptWritesAllowed();
      const scriptFilesStatus: AutomationConversionScriptFileStatus[] = await Promise.all((proposal?.scriptFiles ?? []).map(async (file) => {
        const status = inspectScriptFile(project.root, file.path, file.branch, {
          ...(converterRun?.prNumber ? { prNumber: converterRun.prNumber } : {}),
          ...(converterRun?.pullRequestUrl ? { prUrl: converterRun.pullRequestUrl } : {}),
          includeContent,
        });
        if (!deps.adoptScripts || !file.path.startsWith(CONVERTER_STORE_SCRIPT_DIR)) return status;
        // Apply takes it from the converter's worktree or branch into the store: it never lands.
        const ready = status.landed || converterHasScript(project.root, file.path, { runId: proposal?.converterRunId, branch: converterRun?.branch });
        return { ...status, landed: ready, movesToStore: true as const };
      }));

      const stale = Boolean(proposal && proposal.baseRevision !== automation.revision);
      const { replacedBy, ...jobConversion } = jobRecord ?? {};
      const response: AutomationProposalResponse = {
        proposal,
        analysing,
        scriptFilesStatus,
        cost,
        conversion: subject.kind === 'job' ? (jobRecord ? jobConversion as NonNullable<AutomationProposalResponse['conversion']> : null) : automation.conversion ?? null,
        stale,
        converterEstimate: converterTokenEstimate(subject.kind === 'job' ? subject.job.turns.length : cost.runsSampled),
        ...(subject.kind === 'job'
          ? { job: { managerId: subject.job.managerId, jobId: subject.job.jobId, goalId: subject.job.goalId, ...(replacedBy && !jobRecord?.revertedAt ? { replacedBy } : {}), ...(costAsOf ? { costAsOf } : {}), ...(costEstimated ? { costEstimated: true as const } : {}) } }
          : {}),
        ...(replacedJob ? { replacedJob } : {}),
        ...(comparison ? { comparison } : {}),
      };
      return c.json(response);
    })

    .post('/automations/:id/convert', jsonZodValidator(automationConvertStartInputSchema), async (c) => {
      const project = c.get('project');
      const id = c.req.param('id');
      const subject = await subjectOf(project, id);
      if ('refused' in subject) return c.json({ error: subject.refused }, subject.status);
      const { automation } = subject;
      const body = c.req.valid('json');

      const conversionStore = new AutomationConversionStore(project.automationStore.dataDir);
      const running = conversionStore.getActiveConverter(id);
      const startKey = `${project.id}/${id}`;
      if (starting.has(startKey) || running && project.store.getRun(running.runId) && !isTerminalRun(project, running.runId)) {
        return c.json({ error: `A converter task${running ? ` (${running.runId})` : ''} is already looking at this routine. Cancel it to start another.` }, 409);
      }
      const title = `Make “${automation.name}” cheaper`;
      if (subject.kind === 'job') {
        const { job } = subject;
        // First start records this project as the job's one host; another tab's start loses here.
        const host = hosts().claim(id, project.id);
        if (host !== project.id) return c.json({ error: `This job's optimization lives in project ${host}; open it there.` }, 409);
        const prior = conversionStore.getProposal(id);
        const prompt = buildConverterPrompt({
          automationId: id,
          definition: automation,
          runs: job.turns,
          stats14d: {
            label: `Over the ${job.turns.length} sampled turns`,
            totalOccurrences: job.turns.length,
            agentRuns: job.turns.length,
            tokensTotal: job.turns.reduce((sum, turn) => sum + (turn.tokensUsed ?? 0), 0),
          },
          managerJob: { managerId: job.managerId, jobId: job.jobId, goalId: job.goalId, everyMinutes: job.everyMinutes, recentAnswers: job.recentAnswers },
          ...(body.note ? { revisionNote: body.note } : {}),
          ...(body.fixFailures ? { fixFailures: true } : {}),
          ...(body.note && prior ? { priorProposalJson: JSON.stringify(prior, null, 2) } : {}),
        });
        starting.add(startKey);
        const started = await deps.startConverterRun(project, automation, prompt, title, { managerId: job.managerId, ...(job.goalId ? { goalId: job.goalId } : {}) })
          .finally(() => starting.delete(startKey));
        conversionStore.setActiveConverter(id, {
          runId: started.runId,
          projectId: project.id,
          startedAt: new Date().toISOString(),
          ...(started.branch ? { branch: started.branch } : {}),
          ...(body.note ? { note: body.note } : {}),
        });
        deps.onAutomationChanged(project, id, automation.revision);
        return c.json({ runId: started.runId, projectId: project.id, ...(started.branch ? { branch: started.branch } : {}) }, 201);
      }
      const logs = costHistory(project, id);
      const now = Date.now();
      const since14d = now - 14 * DAY_MS;

      // Gather runs from this project (and covered projects for multi-project routines)
      const projectContexts = await rowProjects(project, automation, logs);
      // Each run's tokens with its dispatched tasks, as Cost counts them (`runTreeTokens`); a row whose
      // project is gone keeps its run's own tokens, never a walk over this project's runs.
      const tokensIn = new Map([...projectContexts].map(([pid, ctx]) => [pid, runTreeTokens(ctx.store.listRuns())] as const));
      const treeTokens = (row: AutomationLogRecord, run: RunRecord) => tokensIn.get(row.projectId ?? project.id)?.(run) ?? run.tokensUsed;

      // A gate's newest rows are quiet checks: the converter reads its agent runs, as the signals do.
      const ctxOf = (row: AutomationLogRecord) => (row.projectId ? projectContexts.get(row.projectId) : undefined) ?? project;
      const recentLogs = isScriptGate(automation)
        ? sampleAgentRows(automation, logs, (runId, row) => Boolean(ctxOf(row).store.getRun(runId)))
        : logs
          .filter((row) => ['launched', 'manual', 'catch-up', 'nothing-to-do', 'script-ok', 'failed'].includes(row.result))
          .slice(0, HISTORY_SAMPLE_LIMIT);

      const runContexts: ConverterRunContext[] = recentLogs.map((row) => {
        const ctx = (row.projectId ? projectContexts.get(row.projectId) : undefined) ?? project;
        const run = row.runId ? ctx.store.getRun(row.runId) : undefined;
        const collected = row.runId ? collectRunCommands(ctx.store, row.runId, 200) : undefined;
        return {
          occurrenceAt: row.ts,
          result: row.result,
          ...(row.runId ? { runId: row.runId } : {}),
          ...(run?.status ? { status: run.status } : {}),
          ...(run ? { tokensUsed: treeTokens(row, run) } : {}),
          ...(typeof run?.costUsd === 'number' ? { costUsd: run.costUsd } : {}),
          ...(run?.titleSummary ?? row.reason ? { finalMessage: run?.titleSummary ?? row.reason } : {}),
          ...(run?.diffStat ? { diffStat: `${run.diffStat.files} files (+${run.diffStat.adds} -${run.diffStat.dels})` } : {}),
          commands: collected?.rootCommands ?? [],
          ...(collected?.steps.length ? { steps: collected.steps } : {}),
          ...(row.script?.verdict === 'failed' ? { scriptError: row.script.stderrTail ?? row.reason ?? `exit ${row.script.exitCode}` } : {}),
        };
      });

      const logs14d = logs.filter((row) => Date.parse(row.ts) >= since14d);
      let agentRuns14d = 0;
      let tokens14d = 0;
      for (const row of logs14d) {
        if (!row.runId) continue;
        const ctx = (row.projectId ? projectContexts.get(row.projectId) : undefined) ?? project;
        const run = ctx.store.getRun(row.runId);
        if (run) {
          agentRuns14d += 1;
          tokens14d += treeTokens(row, run);
        }
      }

      let workflow: { name: string; steps: unknown } | undefined;
      if (automation.task.workflow) {
        const found = await loadWorkflows(project.root)
          .then(({ workflows }) => workflows.find((w) => w.name === automation.task.workflow))
          .catch(() => undefined);
        if (found) workflow = { name: found.name, steps: found.steps };
      }

      const prior = conversionStore.getProposal(id);
      const prompt = buildConverterPrompt({
        automationId: id,
        definition: automation,
        ...(workflow ? { workflow } : {}),
        runs: runContexts,
        stats14d: {
          totalOccurrences: logs14d.length,
          agentRuns: agentRuns14d,
          tokensTotal: tokens14d,
        },
        ...(body.note ? { revisionNote: body.note } : {}),
        ...(body.fixFailures ? { fixFailures: true } : {}),
        ...(body.note && prior ? { priorProposalJson: JSON.stringify(prior, null, 2) } : {}),
      });

      starting.add(startKey);
      const started = await deps.startConverterRun(project, automation, prompt, title).finally(() => starting.delete(startKey));
      conversionStore.setActiveConverter(id, {
        runId: started.runId,
        projectId: project.id,
        startedAt: new Date().toISOString(),
        ...(started.branch ? { branch: started.branch } : {}),
        ...(body.note ? { note: body.note } : {}),
      });
      deps.onAutomationChanged(project, id, automation.revision);
      return c.json({ runId: started.runId, projectId: project.id, ...(started.branch ? { branch: started.branch } : {}) }, 201);
    })

    // Start now (or on another listed account) for a queued converter: re-routed onto whichever account
    // has capacity now, then past the parallel-task cap. Refused only when every listed account is held.
    .post('/automations/:id/convert/start-now', async (c) => {
      const project = c.get('project');
      const id = c.req.param('id');
      const subject = await subjectOf(project, id);
      if ('refused' in subject) return c.json({ error: subject.refused }, subject.status);
      const active = new AutomationConversionStore(project.automationStore.dataDir).getActiveConverter(id);
      const run = active ? project.store.getRun(active.runId) : undefined;
      // Already started (double click, stale card): what was asked has happened.
      if (run?.status === 'running') return c.json({ started: true } satisfies AutomationConverterStartNowResponse, 200);
      if (!active || !run || run.status !== 'queued') return c.json({ error: 'The converter task is not waiting in the queue.' }, 409);
      await deps.rerouteConverterRun?.(project, subject.automation, run.id,
        subject.kind === 'job' ? { managerId: subject.job.managerId, ...(subject.job.goalId ? { goalId: subject.job.goalId } : {}) } : undefined)
        .catch(() => false);
      const outcome = await project.manager.startNow(run.id);
      if (outcome === 'not-queued') {
        if (project.store.getRun(run.id)?.status === 'running') return c.json({ started: true } satisfies AutomationConverterStartNowResponse, 200);
        return c.json({ error: 'The converter task is not waiting in the queue.' }, 409);
      }
      if (outcome === 'held') return c.json({ error: 'Every account it may use is out of limits. It starts on the first one that resets.' }, 409);
      deps.onAutomationChanged(project, id, subject.automation.revision);
      const body: AutomationConverterStartNowResponse = { started: true };
      return c.json(body, 200);
    })

    .put('/automations/:id/proposal', jsonZodValidator(automationConversionProposalInputSchema), async (c) => {
      const project = c.get('project');
      const id = c.req.param('id');
      const subject = await subjectOf(project, id);
      if ('refused' in subject) return c.json({ error: subject.refused }, subject.status);
      const { automation } = subject;

      const body = c.req.valid('json');
      if (body.automationId !== id) {
        return c.json({ error: 'Proposal automationId does not match the route id.' }, 400);
      }
      const unsafeEnv = Object.keys(body.change?.prepare?.env ?? {}).find(unsafePrepareEnvName);
      if (unsafeEnv) {
        return c.json({ error: `A proposal's script may not set ${unsafeEnv}: it changes how the shell, a loader or git starts.` }, 400);
      }
      if (body.baseRevision !== automation.revision) {
        return c.json({ error: 'The routine changed since the converter started. Refresh the proposal.' }, 409);
      }
      const scheduleIssue = proposalScheduleIssue(body, automation, deps.timeZone());
      if (scheduleIssue) return c.json({ error: scheduleIssue }, 400);
      if (subject.kind === 'job' && (body.choice === 'script' || body.choice === 'gate') && !body.change?.schedules?.length && !subject.job.schedules?.length) {
        return c.json({ error: 'A script for a manager job needs change.schedules: it becomes a scheduled routine under the same goal.' }, 400);
      }
      if (automation.kind !== 'schedule' && !body.change?.schedules?.length && (body.choice === 'script' || body.choice === 'gate' || body.change?.prepare)) {
        return c.json({ error: 'A script on a GitHub or tracker poll needs change.schedules: the routine moves onto a schedule whose script finds the items.' }, 400);
      }
      if (automation.kind !== 'schedule' && body.change?.schedules?.length && !body.change.prepare) {
        return c.json({ error: 'Moving a GitHub or tracker poll onto a schedule needs change.prepare: a script that finds the items.' }, 400);
      }
      // A script is a file the user can open and edit, never a program inlined into the command.
      const inlineIssue = proposalInlineScriptIssue(body);
      if (inlineIssue) return c.json({ error: inlineIssue }, 400);
      if (body.scriptFiles?.length) {
        if (!deps.scriptWritesAllowed()) {
          return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
        }
        const unsafe = body.scriptFiles.find((f) => !isSafeScriptRelPath(f.path));
        if (unsafe) {
          return c.json({ error: `Invalid script file path "${unsafe.path}".` }, 400);
        }
      }
      if (body.change?.prepare?.env) {
        const badKey = Object.keys(body.change.prepare.env).find((key) => isCredentialName(key));
        if (badKey) {
          return c.json({ error: `Prepare env cannot contain secret-named key "${badKey}".` }, 400);
        }
      }

      const conversionStore = new AutomationConversionStore(project.automationStore.dataDir);
      const proven = provenRun(c.req.header(RUN_HEADER), c.req.header(RUN_TOKEN_HEADER));
      if (proven === 'wrong') return c.json({ error: RUN_REFUSAL }, 409);
      // An unproven header or a body may only name the converter this routine started; its copy is what apply takes.
      const own = conversionStore.getActiveConverter(id)?.runId;
      const claimed = proven && (proven.proven || proven.runId === own) ? proven.runId : undefined;
      const named = body.converterRunId && body.converterRunId === own ? body.converterRunId : undefined;
      const converterRunId = claimed || named || 'manual';
      const converterRun = project.store.getRun(converterRunId);
      // Each listed file must be where apply takes it from: the converter run's own worktree or branch
      // for a script the store adopts, its branch for one that must land. The proposal's `branch` is a claim.
      if (body.scriptFiles?.length && converterRun?.branch) {
        const from = { runId: converterRun.id, branches: [converterRun.branch] };
        for (const file of body.scriptFiles) {
          const found = deps.adoptScripts && file.path.startsWith(CONVERTER_STORE_SCRIPT_DIR)
            ? Boolean(await converterScriptSource(project.root, file.path, from))
            : await committedOnRef(project.root, converterRun.branch, file.path) !== false;
          if (!found) {
            return c.json({ error: `${file.path} is not in your worktree or committed on ${converterRun.branch}. Write it there and commit it (git add -f ${file.path} when the repository ignores it).` }, 400);
          }
        }
      }
      const hadPrior = Boolean(conversionStore.getProposal(id));

      const proposal: AutomationConversionProposal = {
        ...body,
        converterRunId,
        createdAt: new Date().toISOString(),
        ...(converterRun ? { converterTokensUsed: converterRun.tokensUsed } : {}),
        ...(hadPrior ? { revised: true } : {}),
      };
      conversionStore.setProposal(proposal);
      deps.onAutomationChanged(project, id, automation.revision);
      return c.json({ proposal });
    })

    .post('/automations/:id/proposal/progress', jsonZodValidator(automationConversionProgressInputSchema), async (c) => {
      const project = c.get('project');
      const id = c.req.param('id');
      const proven = provenRun(c.req.header(RUN_HEADER), c.req.header(RUN_TOKEN_HEADER));
      // setConverterStep accepts only this routine's own converter, so an unproven header is enough.
      const runId = proven === 'wrong' ? undefined : proven?.runId;
      const { step } = c.req.valid('json');
      const conversionStore = new AutomationConversionStore(project.automationStore.dataDir);
      if (!runId || !conversionStore.setConverterStep(id, runId, step)) {
        return c.json({ error: 'Only the converter task looking at this routine reports its progress.' }, 409);
      }
      deps.onAutomationChanged(project, id, project.automationStore.get(id)?.revision ?? 1);
      return c.json({ step });
    })

    .delete('/automations/:id/proposal', async (c) => {
      const project = c.get('project');
      const id = c.req.param('id');
      const subject = await subjectOf(project, id, { keepDisconnectedHost: true });
      if ('refused' in subject) return c.json({ error: subject.refused }, subject.status);
      const { automation } = subject;

      const conversionStore = new AutomationConversionStore(project.automationStore.dataDir);
      const existing = conversionStore.getProposal(id);
      if (existing?.choice === 'keep') {
        conversionStore.setDismissedUntil(id, new Date(Date.now() + KEEP_DISMISS_DAYS * DAY_MS).toISOString());
      }
      conversionStore.deleteProposal(id);
      conversionStore.clearActiveConverter(id);
      deps.onAutomationChanged(project, id, automation.revision);
      return c.json({ deleted: true });
    })

    .post('/automations/:id/proposal/apply', jsonZodValidator(automationProposalApplyInputSchema), async (c) => {
      const project = c.get('project');
      if (fromAgent(c.req.header(AGENT_HEADER)) || isConverterRequest(project, c.req.header(RUN_HEADER))) {
        return c.json({ error: CONVERSION_AGENT_REFUSAL }, 409);
      }

      const id = c.req.param('id');
      const subject = await subjectOf(project, id);
      if ('refused' in subject) return c.json({ error: subject.refused }, subject.status);
      const { automation } = subject;

      const body = c.req.valid('json');
      const conversionStore = new AutomationConversionStore(project.automationStore.dataDir);
      const proposal = conversionStore.getProposal(id);
      if (!proposal) return c.json({ error: 'No conversion proposal is ready for this routine.' }, 404);

      if (proposal.baseRevision !== automation.revision || (body.baseRevision !== undefined && body.baseRevision !== automation.revision)) {
        return c.json({ error: 'The routine changed since this proposal was created. Refresh the proposal first.' }, 409);
      }
      if (proposal.choice === 'keep') {
        return c.json({ error: 'This proposal recommends keeping the routine as is.' }, 400);
      }

      const effectiveChoice = body.useGate && proposal.choice === 'script' ? 'gate' : proposal.choice;
      const isScriptChange = effectiveChoice === 'script' || effectiveChoice === 'gate';
      if (isScriptChange && !deps.scriptWritesAllowed()) {
        return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      }
      if (isScriptChange && !proposal.change?.prepare) {
        return c.json({ error: 'The proposal does not include a prepare script.' }, 400);
      }
      // A proposal stored before the converter was told to write files: ask it for a file instead.
      const inlineIssue = isScriptChange ? proposalInlineScriptIssue({ ...proposal, choice: effectiveChoice }) : undefined;
      if (inlineIssue) return c.json({ error: `${inlineIssue} Use Ask for changes to get it as a file.` }, 409);
      // Re-checked here: a stored proposal predates any rule change, and the zone can differ now.
      const applyScheduleIssue = proposalScheduleIssue(proposal, automation, deps.timeZone());
      if (applyScheduleIssue) return c.json({ error: applyScheduleIssue }, 400);
      const toSchedules = proposal.change?.schedules?.length ? proposal.change.schedules : undefined;
      if (isScriptChange && automation.kind !== 'schedule' && !toSchedules) {
        return c.json({ error: 'A script on a GitHub or tracker poll needs a schedule to move onto.' }, 400);
      }
      // Without a script, a poll moved onto a schedule would run its per-item prompt with no item.
      if (!isScriptChange && automation.kind !== 'schedule' && toSchedules) {
        return c.json({ error: 'Moving a GitHub or tracker poll onto a schedule needs a script that finds the items.' }, 400);
      }

      // The converter's own copies: its task worktree, then the branches its proposal named.
      // Only the converter run's own branch: a ref the proposal names is the converter's claim, not its record.
      const converterBranch = project.store.getRun(proposal.converterRunId)?.branch;
      const converterFrom = { runId: proposal.converterRunId, branches: converterBranch ? [converterBranch] : [] };
      /** Move the proposal's scripts into the store; a refusal or a git failure is the user's message, never a 500. */
      const adopt = async <P extends AutomationPrepare>(prepare: P): Promise<{ prepare: P } | { error: string }> => {
        if (!deps.adoptScripts) return { prepare };
        try { return { prepare: await deps.adoptScripts(project, prepare, `task ${proposal.converterRunId.slice(0, 8)}`, converterFrom) }; }
        catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
      };
      // If the proposal references repo script files, they must be present in the checkout so approval can pin them.
      if (proposal.scriptFiles?.length) {
        // A script under `.ai/cezar/scripts/` need not land: a copy on the converter's branch or worktree moves into the store below.
        const missing: typeof proposal.scriptFiles = [];
        for (const file of proposal.scriptFiles) {
          // Only the converter's own worktree or branch counts, never another task's copy.
          if (deps.adoptScripts && file.path.startsWith(CONVERTER_STORE_SCRIPT_DIR) && await converterScriptSource(project.root, file.path, converterFrom)) continue;
          if (inspectScriptFile(project.root, file.path, file.branch, { includeContent: false }).landed) continue;
          missing.push(file);
        }
        if (missing.length) {
          return c.json({ error: `Waiting for ${missing[0]!.path} to land in the repository before applying.` }, 409);
        }
      }

      if (subject.kind === 'job') {
        const { job } = subject;
        const appliedAt = new Date().toISOString();
        if (!isScriptChange) {
          const prompt = proposal.change?.prompt ?? job.prompt;
          const appliedRevision = jobRevision({ ...job, prompt });
          await deps.setManagerJobPrompt?.(job.managerId, job.jobId, prompt);
          conversionStore.setJobConversion(id, { previous: { prompt: job.prompt }, appliedAt, appliedRevision, choice: effectiveChoice, proposalRunId: proposal.converterRunId });
          conversionStore.deleteProposal(id);
          conversionStore.clearActiveConverter(id);
          deps.onAutomationChanged(project, id, appliedRevision);
          return c.json({ automation, needsApproval: false });
        }
        const schedules = toSchedules ?? job.schedules;
        if (!schedules?.length) return c.json({ error: 'A script for a manager job needs a schedule to run on.' }, 400);
        const proposed = proposal.change!.prepare!;
        const adopted = await adopt(proposed);
        if ('error' in adopted) return c.json({ error: adopted.error }, 409);
        const prepare = adopted.prepare;
        const zone = proposal.change?.timeZone ?? job.timeZone;
        const routinePrompt = body.useGate && proposal.choice === 'script' ? (proposal.change?.gatePrompt ?? job.prompt) : (proposal.change?.prompt ?? job.prompt);
        // The routine starts paused: its script waits for the existing approval, like any other.
        const created = project.automationStore.create({
          name: job.name,
          enabled: false,
          kind: 'schedule',
          schedule: schedules[0],
          schedules,
          ...(zone ? { timeZone: zone } : {}),
          task: {
            prompt: routinePrompt,
            ...(body.applyModel && proposal.change?.model ? { model: proposal.change.model } : {}),
          },
          prepare: { ...prepare, agentWhen: effectiveChoice === 'script' ? 'failure' : (prepare.agentWhen === 'failure' || prepare.agentWhen === 'never' ? 'always' : prepare.agentWhen ?? 'always') },
          conversion: {
            previous: { prompt: job.prompt, replacedJob: { managerId: job.managerId, jobId: job.jobId, enabled: job.enabled } },
            appliedAt,
            appliedRevision: 1,
            appliedPrompt: routinePrompt,
            choice: effectiveChoice,
            proposalRunId: proposal.converterRunId,
          },
        } as Parameters<ProjectContext['automationStore']['create']>[0]);
        if (job.goalId) deps.linkRoutineToGoal?.(job.managerId, job.goalId, project.id, created.id);
        await deps.pauseManagerJob?.(job.managerId, job.jobId);
        conversionStore.setJobConversion(id, {
          previous: { prompt: job.prompt, replacedJob: { managerId: job.managerId, jobId: job.jobId, enabled: job.enabled } },
          appliedAt,
          appliedRevision: automation.revision,
          choice: effectiveChoice,
          proposalRunId: proposal.converterRunId,
          replacedBy: { projectId: project.id, automationId: created.id },
        });
        conversionStore.deleteProposal(id);
        conversionStore.clearActiveConverter(id);
        deps.onAutomationChanged(project, created.id, created.revision);
        deps.onAutomationChanged(project, id, automation.revision);
        return c.json({ automation: created, needsApproval: true });
      }


      let proposedPrepare = proposal.change?.prepare;
      if (isScriptChange) {
        const adopted = await adopt(proposal.change!.prepare!);
        if ('error' in adopted) return c.json({ error: adopted.error }, 409);
        proposedPrepare = adopted.prepare;
      }
      const nextPrepare = isScriptChange
        ? {
            ...proposedPrepare!,
            agentWhen:
              effectiveChoice === 'script'
                ? 'failure' as const
                : (proposedPrepare!.agentWhen === 'failure' || proposedPrepare!.agentWhen === 'never'
                    ? 'always' as const
                    : proposedPrepare!.agentWhen ?? 'always' as const),
          }
        : automation.prepare;

      const nextPrompt =
        body.useGate && proposal.choice === 'script'
          ? (proposal.change?.gatePrompt ?? automation.task.prompt)
          : (proposal.change?.prompt ?? automation.task.prompt);

      const nextTask = {
        ...automation.task,
        prompt: nextPrompt,
        ...(body.applyModel && proposal.change?.model ? { model: proposal.change.model } : {}),
      };

      // A routine that replaced a manager job keeps naming it, so Cost still compares with the job.
      const carried = automation.conversion?.previous.replacedJob ?? automation.conversion?.replacesJob;
      const replacesJob = carried ? { managerId: carried.managerId, jobId: carried.jobId } : undefined;
      const conversion = {
        previous: {
          prompt: automation.task.prompt,
          ...(automation.task.model ? { model: automation.task.model } : {}),
          ...(automation.prepare ? { prepare: automation.prepare } : {}),
          ...(toSchedules ? { trigger: JSON.stringify(triggerOf(automation)) } : {}),
        },
        appliedAt: new Date().toISOString(),
        appliedRevision: automation.revision + 1,
        appliedPrompt: nextPrompt,
        choice: effectiveChoice,
        proposalRunId: proposal.converterRunId,
        ...(replacesJob ? { replacesJob } : {}),
      };

      // Script changes stay paused until approved with pins; trim keeps current on/off state.
      const nextEnabled = isScriptChange ? false : automation.enabled;

      const updated = project.automationStore.update(automation.id, automation.revision, {
        ...(toSchedules ? onSchedules(automation, toSchedules, proposal.change?.timeZone) : automation),
        enabled: nextEnabled,
        task: toSchedules ? withoutPrHead(nextTask) : nextTask,
        prepare: nextPrepare,
        conversion,
      });

      conversionStore.deleteProposal(id);
      conversionStore.clearActiveConverter(id);
      deps.onAutomationChanged(project, id, updated.revision);
      return c.json({ automation: updated, needsApproval: isScriptChange });
    })

    .post('/automations/:id/revert', async (c) => {
      const project = c.get('project');
      if (fromAgent(c.req.header(AGENT_HEADER)) || isConverterRequest(project, c.req.header(RUN_HEADER))) {
        return c.json({ error: CONVERSION_AGENT_REFUSAL }, 409);
      }

      const id = c.req.param('id');
      const subject = await subjectOf(project, id, { keepDisconnectedHost: true });
      if ('refused' in subject) return c.json({ error: subject.refused }, subject.status);
      const conversionStore = new AutomationConversionStore(project.automationStore.dataDir);
      if (subject.kind === 'job') {
        const { job } = subject;
        const record = conversionStore.getJobConversion(id);
        if (!record || record.revertedAt) return c.json({ error: 'This job has no previous version to revert to.' }, 409);
        const replacement = record.replacedBy ? project.automationStore.get(record.replacedBy.automationId) : undefined;
        if (replacement?.conversion && !replacement.conversion.revertedAt) {
          // Revert the routine that replaced the job, exactly as its own Revert would: both sides at once.
          const reverted = await revertAutomation(project, replacement, conversionStore);
          if (typeof reverted === 'string') return c.json({ error: reverted }, 409);
        } else if (record.replacedBy) {
          if (record.previous.replacedJob?.enabled !== false) await deps.resumeManagerJob?.(job.managerId, job.jobId);
          conversionStore.setJobConversion(id, { ...record, revertedAt: new Date().toISOString() });
        } else {
          // A prompt edited after the trim would be lost: refuse, as an automation's stale apply does.
          if (subject.automation.revision !== record.appliedRevision) {
            return c.json({ error: 'The job changed since this optimization was applied. Edit it by hand instead.' }, 409);
          }
          await deps.setManagerJobPrompt?.(job.managerId, job.jobId, record.previous.prompt);
          conversionStore.setJobConversion(id, { ...record, revertedAt: new Date().toISOString() });
        }
        const restored = record.replacedBy ? subject.automation : jobDefinition(id, { ...job, prompt: record.previous.prompt });
        deps.onAutomationChanged(project, id, restored.revision);
        return c.json({ automation: restored });
      }
      const reverted = await revertAutomation(project, subject.automation, conversionStore);
      if (typeof reverted === 'string') return c.json({ error: reverted }, 409);
      return c.json({ automation: reverted });
    })

    .post('/automations/:id/conversion/dismiss-suggestion', async (c) => {
      const project = c.get('project');
      const id = c.req.param('id');
      const subject = await subjectOf(project, id);
      if ('refused' in subject) return c.json({ error: subject.refused }, subject.status);
      const { automation } = subject;

      const conversionStore = new AutomationConversionStore(project.automationStore.dataDir);
      const dismissedUntil = new Date(Date.now() + DISMISS_SUGGESTION_DAYS * DAY_MS).toISOString();
      conversionStore.setDismissedUntil(id, dismissedUntil);
      deps.onAutomationChanged(project, id, automation.revision);
      return c.json({ dismissedUntil });
    });
}
