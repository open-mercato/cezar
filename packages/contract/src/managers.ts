import { ROUTINE_FOLLOW_UPS_MAX, routineFollowUpSchema } from './routine-follow-up.ts';
import { z } from 'zod';
import { automationSchedulesSchema } from './automation-schedule.ts';
import { attachmentListSchema } from './runs.ts';
import { runnerSchema } from './runners.ts';
import { runArtifactKindSchema } from './artifacts.ts';
import { questionAboutSchema, questionAssetsSchema, questionCardReplaces, questionPreviewSchema, questionPrEndedSchema, questionClosedSchema, questionStaleSchema, reviewPublishReceiptSchema } from './questions.ts';
import { taskStateSchema } from './task-state.ts';
import { taskNotifyKindSchema } from './dispatch.ts';
import { forYouActionContextSchema } from './for-you-history.ts';
import { githubMergeMethodSchema, githubMergeOutcomeSchema } from './github.ts';

/**
 * Managers (spec `.ai/specs/2026-10-31-managers.md`): global, long-lived agents the user talks to
 * instead of visiting each repository. Workspace-level, so every route here is single-mount under
 * `/api/v1/workspace/managers` and never scope-prefixed.
 */

const managerIdSchema = z.string().regex(/^[a-z0-9-]{1,64}$/);

export const managerIdParamSchema = z.object({ id: managerIdSchema });
/** `pasted-<seq>-<nonce>.<ext>`: the engine's own names, so a path param cannot climb out. */
export const managerAttachmentParamSchema = z.object({
  id: managerIdSchema,
  file: z.string().regex(/^pasted-[a-z0-9-]+\.[a-z0-9]+$/),
});
export const managerActionParamSchema = z.object({ id: managerIdSchema, actionId: z.string().min(1).max(64) });
export const managerJobParamSchema = z.object({ id: managerIdSchema, jobId: z.string().min(1).max(64) });

const boundedId = z.string().min(1).max(200);

/** What a manager's PR watch waits for (`cez-manager watch add`): each fires once per PR head. */
export const PR_WATCH_CONDITIONS = ['ci-green', 'ci-failed', 'mergeable', 'conflicting', 'review-submitted', 'merged-or-closed'] as const;
export const prWatchConditionSchema = z.enum(PR_WATCH_CONDITIONS);
export type PrWatchCondition = z.infer<typeof prWatchConditionSchema>;

const runnerInput = z.string().max(64);
const modelInput = z.string().max(200);

/**
 * Say something's Options (item-7d3375): what any task the message's turn starts runs on. Each key
 * absent = the workspace's own default; a choice the workspace cannot honor is dropped, never refused.
 */
export const sayTaskDefaultsSchema = z.strictObject({
  runner: runnerSchema.optional(),
  model: z.string().trim().min(1).max(200).optional(),
  workflow: boundedId.optional(),
});
export type SayTaskDefaults = z.infer<typeof sayTaskDefaultsSchema>;


export const managerTaskAgentSchema = z.object({
  runner: runnerSchema,
  /** Absent follows the task's account default; an id pins that exact account. */
  agentProfile: z.string().min(1).max(64).optional(),
  /** Optional default model to pass when this account starts or takes over a task. */
  model: z.string().min(1).max(200).optional(),
  /** Main accounts share new tasks; Backup ones are used in order (spec 2026-11-25-manager-task-routing).
   *  Absent on every entry = the original order: the manager's own runner, then list order. */
  role: z.enum(['main', 'backup']).optional(),
});
export type ManagerTaskAgent = z.infer<typeof managerTaskAgentSchema>;
export const managerTaskAgentsSchema = z.array(managerTaskAgentSchema).min(1).max(64).refine(
  (agents) => new Set(agents.map((agent) => JSON.stringify([agent.runner, agent.agentProfile]))).size === agents.length,
  'choose each agent account only once',
);

/** Backup accounts take new tasks once every Main is out of limits, or also, when set, while every
 *  Main already runs this many tasks ("Out of limits or busy"). Absent = out of limits only. */
export const managerTaskBusyAtSchema = z.number().int().min(1).max(64);

/** A task that runs out of limits mid-way: another listed account, the same agent only, or wait. Absent = `any`. */
export const managerTaskLimitSwitchSchema = z.enum(['any', 'same-agent', 'wait']);
export type ManagerTaskLimitSwitch = z.infer<typeof managerTaskLimitSwitchSchema>;

/** `all` follows the registry: a project added later is connected without touching the manager. */
export const managerProjectsSchema = z.union([z.literal('all'), z.array(z.string().min(1).max(200)).min(1).max(200)]);
export type ManagerProjects = z.infer<typeof managerProjectsSchema>;

/** What a manager may do to a repository. `read` starts only read-only tasks and proposes nothing. */
export const managerAccessSchema = z.enum(['read', 'write']);
export type ManagerAccess = z.infer<typeof managerAccessSchema>;

export const managerProjectAccessSchema = z.record(z.string().min(1).max(200), managerAccessSchema);

/** A local branch name by `git check-ref-format --branch` rules: never option-shaped (`-x`) either. */
const branchNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^(?![-./])(?!.*(?:\.\.|@\{|\/\/|\/\.|\.lock(?:\/|$)))[^\s~^:?*[\\\x00-\x1f\x7f]+(?<![./])$/, 'not a branch name')
  .refine((name) => name !== '@', 'not a branch name');

/** Per project, the branch the first run picked for a workspace. Recorded only: task launches do not read it yet. */
export const managerProjectBranchesSchema = z.record(z.string().min(1).max(200), branchNameSchema);

/** One project's access: its own, else the manager's, else write. */
export function managerAccessOf(
  manager: { access?: ManagerAccess | undefined; projectAccess?: Record<string, ManagerAccess> | undefined },
  projectId: string,
): ManagerAccess {
  return manager.projectAccess?.[projectId] ?? manager.access ?? 'write';
}

export const managerEffortSchema = z.enum(['low', 'medium', 'high']);
export type ManagerEffort = z.infer<typeof managerEffortSchema>;

/** A backup in the manager's agent chain: row #2–#4 (spec 2026-11-25-manager-agent-chain). */
export const managerBackupAgentSchema = z.object({
  runner: runnerSchema,
  /** Absent follows the runner's default account. */
  agentProfile: z.string().min(1).max(64).optional(),
  model: modelInput.optional(),
  effort: managerEffortSchema.optional(),
});
export type ManagerBackupAgent = z.infer<typeof managerBackupAgentSchema>;
export const MANAGER_BACKUPS_MAX = 3;
export const managerBackupsSchema = z.array(managerBackupAgentSchema).max(MANAGER_BACKUPS_MAX);

/** After a backup took over: back to #1 once it can answer, or only when the user switches. */
export const managerFailbackSchema = z.enum(['available', 'manual']);
export type ManagerFailback = z.infer<typeof managerFailbackSchema>;

/** Why the chain moved: a backup took over, or the manager went back to #1. */
export const managerAgentSwitchReasonSchema = z.enum(['usage-limit', 'held', 'auth', 'billing', 'missing-cli', 'back', 'manual']);
export type ManagerAgentSwitchReason = z.infer<typeof managerAgentSwitchReasonSchema>;

/** One row of the chain as the chat names it: `slot` 0 is #1. */
export const managerAgentRefSchema = z.object({
  slot: z.number().int().min(0).max(MANAGER_BACKUPS_MAX),
  runner: z.string(),
  profileId: z.string(),
  /** The account's display label, when it has one. */
  label: z.string().optional(),
  model: z.string().optional(),
});
export type ManagerAgentRef = z.infer<typeof managerAgentRefSchema>;

/** The watch check's cadence ("Chron" in the design). 0 = no watching. */
export const MANAGER_CRON_MINUTES = [0, 5, 15, 30, 60, 240, 1440] as const;
export const managerCronMinutesSchema = z.union([
  z.literal(0), z.literal(5), z.literal(15), z.literal(30), z.literal(60), z.literal(240), z.literal(1440),
]);
export const MANAGER_DEFAULT_CRON_MINUTES = 15;

/** A predefined job: a saved prompt the manager runs on its own cadence. */
export const managerJobSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(80),
  prompt: z.string().trim().min(1).max(20_000),
  everyMinutes: z.number().int().min(5).max(10_080),
  /** Wall-clock schedules (spec 2026-12-15-cron-schedules); when present they replace `everyMinutes`. */
  schedules: automationSchedulesSchema.optional(),
  /** IANA zone the schedules run in; absent = the machine's own. */
  timeZone: z.string().max(100).optional(),
  enabled: z.boolean(),
  lastRunAt: z.string().optional(),
  /** When its current schedule was set (server-owned): a scheduled job counts from here, never from before it existed. */
  scheduledSince: z.string().optional(),
});
export type ManagerJob = z.infer<typeof managerJobSchema>;

export const managerJobInputSchema = managerJobSchema.omit({ id: true, lastRunAt: true, scheduledSince: true }).extend({
  id: z.string().min(1).max(64).optional(),
});

// ---- connectors (spec 2026-11-12-manager-connectors) -----------------------------------------

/** The `<server>` of an MCP tool name `mcp__<server>__<tool>`, e.g. `claude_ai_Google_Calendar`. */
export const managerConnectorKeySchema = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);
/** The bare `<tool>` of `mcp__<server>__<tool>`, e.g. `list_events`. */
export const managerConnectorToolSchema = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);

/** off = denied; read = read tools callable; write = read tools callable, write tools by approval card. */
export const managerConnectorLevelSchema = z.enum(['off', 'read', 'write']);
export type ManagerConnectorLevel = z.infer<typeof managerConnectorLevelSchema>;

/** One tool's effective permission: deny, an approval card per call, or callable without asking. */
export const managerConnectorToolModeSchema = z.enum(['deny', 'ask', 'allow']);
export type ManagerConnectorToolMode = z.infer<typeof managerConnectorToolModeSchema>;

export const managerConnectorGrantSchema = z.object({
  level: managerConnectorLevelSchema,
  /** Per-tool overrides by bare tool name; they win over the level's default for that tool. */
  tools: z.record(managerConnectorToolSchema, managerConnectorToolModeSchema).optional(),
});
export type ManagerConnectorGrant = z.infer<typeof managerConnectorGrantSchema>;

/** Keyed by connector; a connector it does not name is off. */
export const managerConnectorsSchema = z.record(managerConnectorKeySchema, managerConnectorGrantSchema);
export type ManagerConnectors = z.infer<typeof managerConnectorsSchema>;

// No `query`/`resolve`/`check` (they write: SQL `query`, `resolve_error`) and no `fetch` (an
// outbound HTTP request is an egress channel for connector data).
const READ_TOOL = /^(get|list|search|read|find|describe|download|lookup|view|show|count|suggest)(_|$)/i;

/** By name only: an unknown verb counts as write, so it is never callable without a grant that says so. */
export function managerConnectorToolKind(tool: string): 'read' | 'write' {
  return READ_TOOL.test(tool) ? 'read' : 'write';
}

/** The override if any, else off → deny; read → read tools allow; write → read allow, write ask. */
export function managerConnectorToolMode(grant: ManagerConnectorGrant | undefined, tool: string): ManagerConnectorToolMode {
  if (!grant || grant.level === 'off') return 'deny';
  const override = grant.tools?.[tool];
  if (override) return override;
  if (managerConnectorToolKind(tool) === 'read') return 'allow';
  return grant.level === 'write' ? 'ask' : 'deny';
}

/** A connector as the manager's last Claude session reported it (`system/init`). */
export const managerConnectorInfoSchema = z.object({
  key: managerConnectorKeySchema,
  /** Claude's own server name, e.g. `claude.ai Google Calendar`. */
  name: z.string(),
  /** Claude's status string: `connected`, `pending`, `failed`, `needs-auth`, … */
  status: z.string(),
  tools: z.array(z.object({
    name: managerConnectorToolSchema,
    /** By name: `get_*`/`list_*`/`search_*`/`read_*`… read; everything else write. */
    kind: z.enum(['read', 'write']),
    /** What this manager's grants make of it right now. */
    mode: managerConnectorToolModeSchema,
  })),
});
export type ManagerConnectorInfo = z.infer<typeof managerConnectorInfoSchema>;

export const managerConnectorsResponseSchema = z.object({
  /** False when the manager's runner cannot carry connectors (only Claude Code can). */
  available: z.boolean(),
  reason: z.string().optional(),
  /** When `servers` was last observed; absent = never (refresh to discover). */
  observedAt: z.string().optional(),
  servers: z.array(managerConnectorInfoSchema),
});
export type ManagerConnectorsResponse = z.infer<typeof managerConnectorsResponseSchema>;
/** A chip above the chat composer that sends its prompt. Only the user's own: there are no defaults. */
export const managerQuickPromptSchema = z.object({
  label: z.string().trim().min(1).max(24),
  prompt: z.string().trim().min(1).max(2_000),
});
export type ManagerQuickPrompt = z.infer<typeof managerQuickPromptSchema>;
export const MANAGER_QUICK_PROMPTS_MAX = 6;

/** Stable visual identities, independent of a manager's instructions and permissions. */
export const managerMascotSchema = z.enum([
  'base', 'builder', 'analyst', 'guardian', 'dispatcher', 'reviewer', 'automator', 'planner', 'scout',
]);
export type ManagerMascot = z.infer<typeof managerMascotSchema>;

/**
 * Settings → Manager (mobile spec, Confirmation setting): `false` drops the cockpit's confirmation
 * step for that action type. Absent means confirm. Never an autonomy setting: the card and its tap
 * remain, and the `decision` route is unchanged.
 */
const managerConfirmShape = {
  'merge-pr': z.boolean().optional(),
  'enable-automation': z.boolean().optional(),
  'add-job': z.boolean().optional(),
  'connector-call': z.boolean().optional(),
};
export const managerConfirmSchema = z.looseObject(managerConfirmShape);
export type ManagerConfirm = z.infer<typeof managerConfirmSchema>;
/** A manager's own answers: a plain object, so the route's wire type stays exact. */
export const managerOwnConfirmSchema = z.object(managerConfirmShape);

/** A user-allowed read-only shell pattern, `gh <group> <verb>`; the engine vets the verb. */
export const managerBashPatternSchema = z.string().regex(/^gh [a-z][a-z0-9-]{0,39} [a-z][a-z0-9-]{0,39}$/);
export const MANAGER_BASH_ALLOW_MAX = 32;

/** A Bash command the manager's policy refused, newest first in the summary. */
export const managerBashDenialSchema = z.object({
  command: z.string(),
  reason: z.string(),
  at: z.string(),
  count: z.number().int().min(1),
  /** The `gh <group> <verb>` pattern that would allow it, when the user may allow one. */
  suggestion: z.string().optional(),
});
export type ManagerBashDenial = z.infer<typeof managerBashDenialSchema>;

/**
 * How a workspace handles pull request merges in the manager view. Absent defaults to `card`.
 * `auto` merges as the user through gh, and falls back to a card when GitHub blocks it.
 */
export const mergeProposalsModeSchema = z.enum(['card', 'chip', 'off', 'auto']);
export type MergeProposalsMode = z.infer<typeof mergeProposalsModeSchema>;
/** A merge card's result when switching merge proposals off withdrew it: the cockpit shows nothing for it. */
export const MERGE_PROPOSALS_OFF_RESULT = 'Withdrawn: merge proposals were turned off';

/** How much a workspace handles autonomously before asking. Absent defaults to `routine`. */
export const workspaceAutonomySchema = z.enum(['ask', 'routine', 'all']);
export type WorkspaceAutonomy = z.infer<typeof workspaceAutonomySchema>;

/** What a workspace notifies the user about. Absent defaults to `decisions`. */
export const workspaceNotifyModeSchema = z.enum(['decisions', 'everything', 'off']);
export type WorkspaceNotifyMode = z.infer<typeof workspaceNotifyModeSchema>;

/** The new view's say-line hints this workspace dismissed: each an item set (`projectId/runId`). */
export const MANAGER_HINTS_DISMISSED_MAX = 200;
export const managerHintsSchema = z.object({
  dismissed: z.array(z.array(z.string().min(1).max(300)).max(500)).max(MANAGER_HINTS_DISMISSED_MAX),
});
export type ManagerHints = z.infer<typeof managerHintsSchema>;

/** The user-owned definition, persisted in `~/.cezar/managers.json`. */
export const managerClosedSchema = z.object({
  reason: z.string().max(240),
  lastActivity: z.string().max(64).optional(),
  closedAt: z.string(),
});
export type ManagerClosed = z.infer<typeof managerClosedSchema>;

export const managerSchema = z.object({
  id: managerIdSchema,
  name: z.string().trim().min(1).max(80),
  /** What the manager is for. Becomes part of its system prompt. */
  instructions: z.string().max(20_000),
  /** Index into the cockpit's avatar set; stable across renames. */
  avatar: z.number().int().min(0).max(63),
  /** Absent on legacy managers, which retain their original avatar. */
  mascot: managerMascotSchema.optional(),
  projects: managerProjectsSchema,
  /** Every connected project's access unless `projectAccess` names it. Absent = write. */
  access: managerAccessSchema.optional(),
  projectAccess: managerProjectAccessSchema.optional(),
  runner: z.string().optional(),
  taskRunner: runnerSchema.optional(),
  taskAgents: managerTaskAgentsSchema.optional(),
  taskBusyAt: managerTaskBusyAtSchema.optional(),
  taskLimitSwitch: managerTaskLimitSwitchSchema.optional(),
  model: z.string().optional(),
  effort: managerEffortSchema.optional(),
  /** Agent account id ("Account" in the design); absent = the runner's default. */
  agentProfile: z.string().max(64).optional(),
  /** Rows #2–#4 of the agent chain; `runner`/`agentProfile`/`model`/`effort` above are #1. Absent = no failover. */
  backups: managerBackupsSchema.optional(),
  /** Absent = `available`. */
  failback: managerFailbackSchema.optional(),
  cronMinutes: managerCronMinutesSchema,
  /** false silences system notifications; the chat and unread dot stay. Absent = on. */
  notify: z.boolean().optional(),
  /** false: a followed task's status card still posts, but no turn follows it up. Absent = on. */
  followUp: z.boolean().optional(),
  /** The branch the new view's first run picked per project. Recorded only; task launches do not read it yet. */
  projectBranches: managerProjectBranchesSchema.optional(),
  /** How this workspace handles merges (`card`, `chip`, `off`, `auto`). Absent = `card`. */
  mergeProposals: mergeProposalsModeSchema.optional(),
  /** true: an automatic merge may go past a missing review approval (gh --admin, when GitHub allows it). Absent = false. */
  mergeWithoutReview: z.boolean().optional(),
  /** true: no merge is proposed or made while a pull request's checks are running. Absent = false. */
  mergeWaitForChecks: z.boolean().optional(),
  /** How much this workspace does alone (`ask`, `routine`, `all`). Absent = `routine`. */
  autonomy: workspaceAutonomySchema.optional(),
  /** Granular notification mode (`decisions`, `everything`, `off`). Absent = `decisions`. */
  notifyMode: workspaceNotifyModeSchema.optional(),
  /** claude.ai connectors and other MCP servers this manager may use. Absent = all off. */
  connectors: managerConnectorsSchema.optional(),
  /** Which approvals open a summary first; a type it does not name falls back to the global `managerConfirm`. */
  confirm: managerOwnConfirmSchema.optional(),
  /** Absent or empty: no chip row at all. */
  quickPrompts: z.array(managerQuickPromptSchema).max(MANAGER_QUICK_PROMPTS_MAX).optional(),
  /** `task cancel` and `task switch` may act on other tasks in connected write projects. Absent = own only. */
  cancelAnyTask: z.boolean().optional(),
  /** The new view's dismissed hints. Absent = none; a malformed value reads as none. */
  hints: managerHintsSchema.optional().catch(undefined),
  /** Read-only `gh` patterns the user allowed beyond the built-in policy. Absent = none. */
  bashAllow: z.array(managerBashPatternSchema).max(MANAGER_BASH_ALLOW_MAX).optional(),
  jobs: z.array(managerJobSchema).max(32),
  /** Deactivated by the user (spec 2026-11-19-manager-deactivate): no checks, jobs, follow-ups or
   *  model calls until reactivated. Absent = active. */
  inactive: z.object({ since: z.string() }).optional(),
  /** Closed by the migration sort or user because all its work finished and it has been quiet. */
  closed: managerClosedSchema.optional(),
  /** The last reactivation: the floor every check and job due time counts from, so nothing overdue fires at once. */
  activeSince: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Manager = z.infer<typeof managerSchema>;

export const managerStatusSchema = z.enum(['idle', 'working', 'error']);
export type ManagerStatus = z.infer<typeof managerStatusSchema>;

/** Why an idle manager is not acting (#3026). Plain facts the server already knows; `unknown` is never guessed away. */
export const managerIdleReasonSchema = z.enum([
  'deactivated',
  'usage-limit',
  'waiting-for-you',
  'queued',
  'monitoring',
  'scheduled',
  'no-runnable-routine',
  'event-driven',
  'unknown',
]);
export type ManagerIdleReason = z.infer<typeof managerIdleReasonSchema>;

/** Where the next known evaluation comes from. `event-driven`: no time, it wakes on a message or a task changing. */
export const managerNextWakeSourceSchema = z.enum(['watch', 'job', 'goal-routine', 'usage-limit-reset', 'event-driven', 'unknown']);
export type ManagerNextWakeSource = z.infer<typeof managerNextWakeSourceSchema>;

/** `GET /workspace/managers`: only while `status` is `idle`. */
export const managerIdleStatusSchema = z.object({
  /** The one reason shown in the compact view. */
  reason: managerIdleReasonSchema,
  /** Other reasons that also hold, when known. */
  also: z.array(managerIdleReasonSchema).optional(),
  /** The earliest known scheduled evaluation. Not a promise that work starts. */
  nextWake: z.object({ at: z.string().optional(), source: managerNextWakeSourceSchema }),
  /** Followed tasks by what they wait for; `unknown` = a task the manager cannot read. */
  followed: z.object({
    waitingForHuman: z.number().int().min(0),
    monitoring: z.number().int().min(0),
    queued: z.number().int().min(0),
    running: z.number().int().min(0),
    unknown: z.number().int().min(0),
  }),
});
export type ManagerIdleStatus = z.infer<typeof managerIdleStatusSchema>;

/** A manager plus what the sidebar row and the chat header show. */
export const managerSummarySchema = managerSchema.extend({
  status: managerStatusSchema,
  /** Goal ids with a manager turn running, or a user message queued; a queued follow-up is not counted. */
  workingGoalIds: z.array(z.string()).optional(),
  /** Of those, goals whose running turn is only a follow-up to cards the chat already shows. */
  followUpGoalIds: z.array(z.string()).optional(),
  /** The registered projects `projects` resolves to right now — `all` included. */
  connectedProjectIds: z.array(z.string()),
  lastActivityAt: z.string().optional(),
  /** One plain-text line for the sidebar row. */
  preview: z.string().optional(),
  /** Messages the manager produced since the user last opened this chat. */
  unread: z.number().int().min(0),
  /** Those of them it judged worth interrupting the user for. */
  important: z.number().int().min(0),
  /** The newest important message's one line, for a browser notification. */
  headline: z.string().optional(),
  pendingActions: z.number().int().min(0),
  /** Question cards still waiting for an answer. */
  pendingQuestions: z.number().int().min(0),
  /** `GET /workspace/managers` only: its approvals and questions Now still lists, after dismissals, snoozes
   *  and Probably done; Notify off keeps them (spec 2026-11-23-needs-you-triage). The notch reads this. */
  needsYou: z.object({ approvals: z.number().int().min(0), questions: z.number().int().min(0) }).optional(),
  lastCheckAt: z.string().optional(),
  /** Absent when `cronMinutes` is 0. */
  nextCheckAt: z.string().optional(),
  /** Why it is idle and when it next acts (#3026). Absent while `working` or in `error`. */
  idleStatus: managerIdleStatusSchema.optional(),
  /** Spend across this manager's own turns. Excludes tasks it started: they bill to the task. */
  costUsd: z.number().min(0),
  /** `<projectId>/<runId>` of every task it started or follows, newest first (the Tasks table's manager facet). */
  followedTasks: z.array(z.string()),
  /** Recently refused Bash commands; absent when there are none. */
  bashDenials: z.array(managerBashDenialSchema).optional(),
  /** A backup is answering instead of #1. Absent = #1 (or no backups). */
  activeAgent: z.object({
    agent: managerAgentRefSchema,
    /** A `managerAgentSwitchReasonSchema` value. A plain string here: the summary rides every manager
     *  route, and the API type sits at the compiler's serialization limit. #1 is the manager's own fields. */
    reason: z.string(),
    since: z.string(),
    /** When #1 is expected to answer again: its usage-limit reset, or the next retry. */
    primaryBackAt: z.string().optional(),
  }).optional(),
});
export type ManagerSummary = z.infer<typeof managerSummarySchema>;

export const createManagerInputSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  instructions: z.string().max(20_000),
  projects: managerProjectsSchema,
  access: managerAccessSchema.optional(),
  projectAccess: managerProjectAccessSchema.optional(),
  runner: runnerInput.optional(),
  taskRunner: runnerSchema.optional(),
  taskAgents: managerTaskAgentsSchema.optional(),
  taskBusyAt: managerTaskBusyAtSchema.optional(),
  taskLimitSwitch: managerTaskLimitSwitchSchema.optional(),
  model: modelInput.optional(),
  effort: managerEffortSchema.optional(),
  agentProfile: z.string().max(64).optional(),
  backups: managerBackupsSchema.optional(),
  failback: managerFailbackSchema.optional(),
  cronMinutes: managerCronMinutesSchema.optional(),
  avatar: z.number().int().min(0).max(63).optional(),
  mascot: managerMascotSchema.optional(),
  connectors: managerConnectorsSchema.optional(),
  mergeProposals: mergeProposalsModeSchema.optional(),
  mergeWithoutReview: z.boolean().optional(),
  mergeWaitForChecks: z.boolean().optional(),
  autonomy: workspaceAutonomySchema.optional(),
  notifyMode: workspaceNotifyModeSchema.optional(),
  projectBranches: managerProjectBranchesSchema.optional(),
});
export type CreateManagerInput = z.infer<typeof createManagerInputSchema>;

/** `null` clears an optional key back to its default. */
export const updateManagerInputSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  instructions: z.string().max(20_000).optional(),
  projects: managerProjectsSchema.optional(),
  access: managerAccessSchema.optional(),
  /** Replaces the whole map. */
  projectAccess: managerProjectAccessSchema.optional(),
  runner: runnerInput.nullable().optional(),
  taskRunner: runnerSchema.nullable().optional(),
  taskAgents: managerTaskAgentsSchema.nullable().optional(),
  taskBusyAt: managerTaskBusyAtSchema.nullable().optional(),
  /** `any` is the default; there is no `null` for it. */
  taskLimitSwitch: managerTaskLimitSwitchSchema.optional(),
  model: modelInput.nullable().optional(),
  effort: managerEffortSchema.nullable().optional(),
  agentProfile: z.string().max(64).nullable().optional(),
  /** Replaces the whole list; `null` or `[]` removes every backup. */
  backups: managerBackupsSchema.nullable().optional(),
  failback: managerFailbackSchema.nullable().optional(),
  /** Answer with #1 again from the next turn ("Switch back now"). */
  switchToPrimary: z.literal(true).optional(),
  cronMinutes: managerCronMinutesSchema.optional(),
  avatar: z.number().int().min(0).max(63).optional(),
  mascot: managerMascotSchema.optional(),
  notify: z.boolean().optional(),
  followUp: z.boolean().optional(),
  mergeProposals: mergeProposalsModeSchema.optional(),
  mergeWithoutReview: z.boolean().optional(),
  mergeWaitForChecks: z.boolean().optional(),
  autonomy: workspaceAutonomySchema.optional(),
  notifyMode: workspaceNotifyModeSchema.optional(),
  /** Replaces the whole map. */
  projectBranches: managerProjectBranchesSchema.optional(),
  /** Replaces the whole map; applies from the next turn. */
  connectors: managerConnectorsSchema.optional(),
  /** Replaces the whole map. */
  confirm: managerOwnConfirmSchema.optional(),
  /** Replaces the whole list; `[]` removes every chip. */
  quickPrompts: z.array(managerQuickPromptSchema).max(MANAGER_QUICK_PROMPTS_MAX).optional(),
  cancelAnyTask: z.boolean().optional(),
  /** Replaces the whole record. */
  hints: managerHintsSchema.optional(),
  /** Replaces the whole list; `[]` removes every pattern. */
  bashAllow: z.array(managerBashPatternSchema).max(MANAGER_BASH_ALLOW_MAX).optional(),
  /** Forget the refused-command log. */
  clearBashDenials: z.literal(true).optional(),
  jobs: z.array(managerJobInputSchema).max(32).optional(),
  /** false deactivates, true reactivates (spec 2026-11-19-manager-deactivate). */
  active: z.boolean().optional(),
  /** With `active: true`: run one forced check on reactivation (one model call). */
  catchUp: z.literal(true).optional(),
  /** `null` reopens a closed workspace. */
  closed: managerClosedSchema.nullable().optional(),
});
export type UpdateManagerInput = z.infer<typeof updateManagerInputSchema>;

export const managerListResponseSchema = z.object({ managers: z.array(managerSummarySchema) });
export type ManagerListResponse = z.infer<typeof managerListResponseSchema>;

// ---- chat ------------------------------------------------------------------

/** Why a turn ran. Only `chat` and `job` may act or propose; `watch` only reads. */
export const managerTurnKindSchema = z.enum(['chat', 'watch', 'job']);
export type ManagerTurnKind = z.infer<typeof managerTurnKindSchema>;

/** One tool call inside a turn — the rows behind "Ran 2 commands". */
export const managerCommandSchema = z.object({
  id: z.string(),
  tool: z.string(),
  /** A short human label, e.g. the shell command. */
  summary: z.string(),
  output: z.string().optional(),
  isError: z.boolean().optional(),
});
export type ManagerCommand = z.infer<typeof managerCommandSchema>;

/** Same shape as goals.ts `goalIdSchema`; goals.ts imports this file, so it cannot be imported here. */
const splitGoalId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export const goalCompletionEvidenceSchema = z.string().trim().min(1).max(2000);

/** What a manager may only PROPOSE: the user approves it in the chat, the server then does it. */
export const managerActionRequestSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('merge-pr'),
    projectId: boundedId,
    number: z.number().int().positive(),
    title: z.string().max(1000).optional(),
    method: githubMergeMethodSchema.optional(),
    /** Stamped by the server at proposal: a push after it makes the approval refuse, not merge. */
    headSha: z.string().max(200).optional(),
    /** Stamped by the server at proposal: the PR's base branch, for sibling conflict follow-through. */
    baseRef: z.string().max(200).optional(),
    prUrl: z.string().max(2048).optional(),
    /** Goal thread this merge card is surfaced in (when proposed or re-homed from a goal chat or routine). */
    goalId: splitGoalId.optional(),
  }),
  z.object({
    type: z.literal('enable-automation'),
    projectId: boundedId,
    automationId: boundedId,
    name: z.string().max(1000).optional(),
    /** Stamped by the server at proposal, with what the card shows: an edit after it refuses. */
    revision: z.number().int().optional(),
    summary: z.string().max(20_000).optional(),
  }),
  /** A job runs unattended, so one the agent asks for waits for the user too. */
  z.object({
    type: z.literal('add-job'),
    name: z.string().trim().min(1).max(80),
    prompt: z.string().trim().min(1).max(20_000),
    everyMinutes: z.number().int().min(5).max(10_080),
    /** `cez manager job add --cron`: wall-clock schedules that replace `everyMinutes`. */
    schedules: automationSchedulesSchema.optional(),
    timeZone: z.string().max(100).optional(),
    /** The goal it serves: approval links the new job into that goal's `routineRefs`. */
    goalId: splitGoalId.optional(),
  }),
  /** One connector write call; on approval the server runs exactly this call, nothing else. */
  z.object({
    type: z.literal('connector-call'),
    connector: managerConnectorKeySchema,
    tool: managerConnectorToolSchema,
    /** `any`, not `unknown`: hono serializes `unknown` to its own JSON type, so parity could never be exact (see transfer.ts). */
    args: z.record(z.string(), z.any()).refine((args) => JSON.stringify(args).length <= 50_000, 'args exceed 50000 characters of JSON'),
    /** Stamped by the server: Claude's server name, for the card. */
    connectorName: z.string().max(200).optional(),
  }),
  /**
   * A goal manager's split suggestion (AI-SORTING.md §3, F1 #2600): a message or a task that belongs
   * elsewhere. Part of its reply, no extra call. Approve with `choice` makes it its own goal or moves
   * it to `targetGoalId`; reject keeps it here.
   */
  z.object({
    type: z.literal('split'),
    /** The goal it landed in. */
    goalId: splitGoalId,
    /** The new goal's title, when it becomes its own. */
    title: z.string().trim().min(1).max(160),
    targetGoalId: splitGoalId.optional(),
    /** A task that landed in the wrong goal; absent, the suggestion is about `text`. */
    projectId: boundedId.optional(),
    runId: boundedId.optional(),
    text: z.string().max(20_000).optional(),
    /** Stamped by the server at proposal: the titles the card shows. */
    goalTitle: z.string().max(160).optional(),
    targetTitle: z.string().max(160).optional(),
    /** Stamped by the server: the goal the proposing turn created under this title; own-goal reuses it. */
    turnGoalId: splitGoalId.optional(),
  }),
  /**
   * A goal manager's handoff (#uc=handoff, OPEN-QUESTIONS nv-handoff-card): a fix in a project its own
   * workspace cannot write to, offered to `workspaceId`, which can. It only proposes; approval starts it
   * there as a new goal with one task, linked back to `goalId`. One open card per goal and workspace.
   */
  z.object({
    type: z.literal('handoff'),
    /** The asking goal, in the proposing workspace. */
    goalId: splitGoalId,
    /** The project the fix is in. Its asking workspace cannot write there. */
    projectId: boundedId,
    /** The workspace that takes it; absent on the tool call when only one can write there. */
    workspaceId: managerIdSchema.optional(),
    /** The new goal's title in that workspace. */
    title: z.string().trim().min(1).max(160),
    /** What was found and what the fix is: the new task's objective. */
    text: z.string().trim().min(1).max(20_000),
    /** The task that found it: the card's "See what I found". */
    evidence: z.object({ projectId: boundedId, runId: boundedId }).optional(),
    /** Stamped by the server at proposal: what the card shows. */
    workspaceName: z.string().max(200).optional(),
    goalTitle: z.string().max(160).optional(),
    /** Stamped on approval: the task and the goal it started in `workspaceId`. */
    runId: boundedId.optional(),
    resultGoalId: splitGoalId.optional(),
  }),
  /** Stored in the goal's own chat. Only the goal's decision route can act on it. */
  z.object({
    type: z.literal('complete-goal'),
    goalTitle: z.string().max(160),
    evidence: goalCompletionEvidenceSchema,
  }),
  /**
   * The workspace chat's proposal (WORKSPACE-CHAT.md, #uc=wc-chat, wcj-bug, wcj-idea, wcj-drop, wcj-shipped, wcj-follow, wcj-log, wcj-multi, wcj-move, route, handoff):
   * where a message that starts or describes work goes, asked in the reply line. Written by cezar on the
   * user's message, never by the agent; nothing happens until the user picks (`proposalChoice`).
   */
  z.object({
    type: z.literal('goal-proposal'),
    /** The recommended move; the card offers its alternatives too. `quick-task` is only on cards from before Quick tasks was removed. */
    proposalKind: z.enum(['add-to-goal', 'new-goal', 'quick-task', 'complete-goal', 'close-goal', 'pass-to-goal', 'move-tasks', 'pass-to-workspace']),
    /** The user message it answers: its quiet outcome line sits under that message. */
    sourceMessageId: z.string().min(1).max(200).optional(),
    /** The goal it names (add, done, close), or the closest one (new goal, quick task). */
    goalId: splitGoalId.optional(),
    goalTitle: z.string().max(160).optional(),
    /** The new goal's or task's title. */
    title: z.string().trim().min(1).max(160),
    /** What the user said: the task's objective or the new goal's first message. */
    text: z.string().max(20_000).optional(),
    /** A pasted failure log (#uc=wcj-log): the test or error it names. */
    failure: z.string().max(200).optional(),
    /** A close: the goal's running tasks when it was proposed; "Close it" cancels them. */
    liveTasks: z.number().int().min(0).max(2000).optional(),
    /** Which request of a message that held several (#uc=wcj-multi): each gets its own card and outcome. */
    segment: z.number().int().min(0).max(50).optional(),
    /** A move (#uc=wcj-move): the tasks it moves into `goalId`, and the goal each leaves. */
    tasks: z.array(z.object({ projectId: boundedId, runId: boundedId, title: z.string().max(200), fromGoalId: splitGoalId, fromGoalTitle: z.string().max(160) })).max(50).optional(),
    /** `pass-to-workspace` (#uc=route, handoff): the other workspace whose goal `goalId` tracks the work. */
    workspaceId: managerIdSchema.optional(),
    workspaceName: z.string().max(200).optional(),
    /** A pull request review (item-7fb3fc): the workflow and PR the task runs with, in `projectId`. */
    workflow: boundedId.optional(),
    prUrl: z.string().max(512).optional(),
    /** The task's project (set ahead for a PR review), stamped with the task it started and the goal it landed in. */
    projectId: boundedId.optional(),
    runId: boundedId.optional(),
    resultGoalId: splitGoalId.optional(),
    /** Set when `resultGoalId` is in another workspace (a `pass-to-workspace` pick). */
    resultWorkspaceId: managerIdSchema.optional(),
  }),
  /**
   * Consolidating or removing duplicate/empty goals from a goal or workspace chat.
   * Always requires user confirmation on a card before modifying or deleting goals.
   */
  z.object({
    type: z.literal('cleanup-goals'),
    mode: z.enum(['merge', 'merge-and-delete', 'delete']),
    /** Goal thread where the cleanup was proposed (so the confirmation card appears in that goal chat). */
    goalId: splitGoalId.optional(),
    /** Source/duplicate goals to merge and/or remove. */
    goalIds: z.array(splitGoalId).min(1).max(100),
    goalTitles: z.array(z.string().max(160)).max(100).optional(),
    /** Target goal that receives tasks and routines (required for 'merge' and 'merge-and-delete'). */
    targetGoalId: splitGoalId.optional(),
    targetGoalTitle: z.string().max(160).optional(),
  }),
]);
export type ManagerActionRequest = z.infer<typeof managerActionRequestSchema>;


/** `dismissed`: closed without a decision, by the user or because its PR is no longer open. */
export const managerActionStatusSchema = z.enum(['pending', 'running', 'done', 'rejected', 'failed', 'dismissed']);
export type ManagerActionStatus = z.infer<typeof managerActionStatusSchema>;

/** Why an approved connector call could not run, as the server judged it: the card shows the fix for it. */
export const managerConnectorFailureCauseSchema = z.enum(['loading', 'disconnected', 'auth', 'tool']);
export type ManagerConnectorFailureCause = z.infer<typeof managerConnectorFailureCauseSchema>;

/** A connector-call card's retry state: its last failure's cause, the phase of a running retry, and retries made. */
export const managerConnectorCallStateSchema = z.object({
  cause: managerConnectorFailureCauseSchema.optional(),
  phase: z.enum(['checking', 'retrying']).optional(),
  retries: z.number().int().min(0).optional(),
});
export type ManagerConnectorCallState = z.infer<typeof managerConnectorCallStateSchema>;

/** The questions of a `CEZ:ASK` line, the same shape a task's ask card shows. */
export const managerAskSchema = z.object({
  /** The card's stable name; re-asking with it replaces the older card (Questions inbox spec). */
  id: z.string().optional(),
  about: questionAboutSchema.optional(),
  /** The task assets the card asks about; a relayed task card's carry their task. */
  assets: questionAssetsSchema.optional().catch(undefined),
  questions: z.array(z.object({
    id: z.string().optional(),
    header: z.string(),
    question: z.string(),
    multiSelect: z.boolean().optional(),
    asset: z.number().int().nonnegative().optional(),
    options: z.array(z.object({ label: z.string(), description: z.string().optional(), view: z.string().optional() })),
  })),
  /** What the card would publish (its own, or the relayed task card's). */
  preview: questionPreviewSchema.optional(),
  /** Read-time only, never stored: the reviewed PR was confirmed merged or closed (#2616). */
  prEnded: questionPrEndedSchema.optional(),
  /**
   * Read-time only, never stored: a card about one PR whose drafts lookup gave up (the number
   * matches PRs in several repositories, or too many reviews) rather than finding none.
   */
  draftsLookup: z.literal('ambiguous').optional(),
});
export type ManagerAsk = z.infer<typeof managerAskSchema>;

/** A file the user sent, served by `GET …/attachments/:file`. */
export const managerAttachmentSchema = z.object({
  file: z.string(),
  mediaType: z.string(),
  /** The user's own filename; a pasted screenshot has none. */
  name: z.string().optional(),
});
export type ManagerAttachment = z.infer<typeof managerAttachmentSchema>;

/** What a followed task's status card reports. */
export const managerTaskReportStateSchema = z.enum(['done', 'review', 'failed', 'needs-you', 'cancelled']);
export type ManagerTaskReportState = z.infer<typeof managerTaskReportStateSchema>;

export const managerTaskSourceSchema = z.object({
  projectId: z.string(),
  runId: z.string(),
});
export type ManagerTaskSource = z.infer<typeof managerTaskSourceSchema>;

/** A merge card's Resolve conflicts run: the task merging the base in, and what it came to. */
export const managerResolveConflictsSchema = z.object({
  projectId: z.string(),
  runId: z.string(),
  startedAt: z.string(),
  /** The PR's existing task took it; absent: a new task was started. */
  continued: z.literal(true).optional(),
  /** Merge as the user once the PR merges cleanly and its checks pass. */
  mergeWhenResolved: z.literal(true).optional(),
  method: githubMergeMethodSchema.optional(),
  /** GitHub reported the PR mergeable again. */
  resolvedAt: z.string().optional(),
  /** The head the resolving task's branch was on when it ended: the only head Merge when resolved merges. */
  pushedHead: z.string().max(200).optional(),
  /** The card's `autoMergeHeld` is this resolve's (GitHub's head was not `pushedHead`): a new push by the task lifts it. */
  held: z.literal(true).optional(),
  /** The task ended with the PR still conflicting. */
  failed: z.object({ reason: z.string().max(1000), at: z.string() }).optional(),
});
export type ManagerResolveConflicts = z.infer<typeof managerResolveConflictsSchema>;

const managerMessageBase = {
  id: z.string(), seq: z.number().int().min(0), at: z.string(),
  /** Task context carried by the turn, independent of the model's wording. */
  sourceTasks: z.array(managerTaskSourceSchema).optional(),
};

/** What a deactivate or reactivate line carries; `reactivated` counts what happened while inactive. */
export const managerActivityNoticeSchema = z.object({
  change: z.enum(['deactivated', 'reactivated']),
  since: z.string().optional(),
  taskUpdates: z.number().int().min(0).optional(),
  automationReports: z.number().int().min(0).optional(),
  checksSkipped: z.number().int().min(0).optional(),
  jobRunsSkipped: z.number().int().min(0).optional(),
  catchUp: z.boolean().optional(),
});
export type ManagerActivityNotice = z.infer<typeof managerActivityNoticeSchema>;

/**
 * Where a manager turn filed the work of the user's message (item-a7bf0f): a goal it created or an
 * existing goal, and the task it started there. Stamped by the server, never the agent; `quick-task`
 * is only on messages from before Quick tasks was removed.
 */
export const managerMessageLandingSchema = z.object({
  kind: z.enum(['new-goal', 'goal', 'quick-task']),
  goalId: splitGoalId,
  goalTitle: z.string().max(160),
  task: z.object({ projectId: boundedId, runId: boundedId }).optional(),
});
export type ManagerMessageLanding = z.infer<typeof managerMessageLandingSchema>;

/** Messages are replaced in place by `id`, newest write wins; `seq` orders the chat. */
export const managerMessageSchema = z.discriminatedUnion('kind', [
  z.object({
    ...managerMessageBase,
    kind: z.literal('user'),
    text: z.string(),
    attachments: z.array(managerAttachmentSchema).optional(),
    /** The new view's workspace chat: the goal a plain question was about, for its "Answered" line. */
    aboutGoalId: splitGoalId.optional(),
    /** The approval is displayed on its receipt in the goal transcript. */
    reviewReceiptAnswer: z.literal(true).optional(),
    /** Say something's Options: the runner, model and workflow for any task this message's turn starts. */
    taskDefaults: sayTaskDefaultsSchema.optional(),
    /** Where the manager's turn filed this message's work (item-a7bf0f): its outcome line links there. */
    landed: managerMessageLandingSchema.optional(),
    /** A new goal's opening request, said elsewhere first ("the workspace chat", a goal's title). */
    via: z.string().trim().min(1).max(200).optional(),
    /** Client-generated idempotency/reconciliation id echoed back on the stored message. */
    clientId: z.string().min(1).max(200).optional(),
  }),
  z.object({
    ...managerMessageBase,
    kind: z.literal('assistant'),
    /** Markdown. `[[task:<projectId>/<runId>]]` and `[[pr:<projectId>/<number>]]` render as cards. */
    text: z.string(),
    turn: managerTurnKindSchema,
    jobName: z.string().optional(),
    jobId: z.string().optional(),
    /** Tasks successfully created by this job turn, recorded by the server. */
    jobStartedTasks: z.array(managerTaskSourceSchema).optional(),
    /** A job turn's own tokens, as its runner reported them; tasks it started bill to those tasks. */
    tokensUsed: z.number().int().min(0).optional(),
    routineFollowUps: z.array(routineFollowUpSchema).max(ROUTINE_FOLLOW_UPS_MAX).optional().catch(undefined),
    /** A job turn queued by Run now (the routine's button or `cez manager job run`). */
    manual: z.boolean().optional(),
    streaming: z.boolean(),
    /** The chain row that wrote it; absent on replies from before the chain existed. */
    agent: managerAgentRefSchema.optional(),
    /** A usage limit or a rejected login ended it and a backup took the turn over. */
    cutOff: z.boolean().optional(),
    /** A quota interruption. Retained after the retry is cleared so it never counts as an answer. */
    usageLimit: z.object({
      accounts: z.array(z.object({
        agent: managerAgentRefSchema,
        reason: managerAgentSwitchReasonSchema,
        resetAt: z.string().optional(),
      })).max(4),
    }).optional(),
    /** User messages this successful turn answered, including messages replayed after a limit. */
    replyTo: z.array(z.string()).optional(),
    /** The manager's own judgement that this should interrupt the user. */
    important: z.boolean().optional(),
    headline: z.string().optional(),
    ask: managerAskSchema.optional(),
    /** What the user answered; the next message they send answers an open card. */
    askAnswer: z.string().optional(),
    reviewPublishReceipt: reviewPublishReceiptSchema.optional(),
    reviewPublishAdvanced: z.literal(true).optional(),
    /** Closed without a card answer: dismissed, replaced, withdrawn, expired, or answered on its linked copy. */
    askClosed: questionClosedSchema.optional(),
    /** Suspected out of date: still open and counted, with the reason shown on the card. */
    askStale: questionStaleSchema.optional(),
    /** Cards a reply stored before #2616 stacked above `ask` and left in `text`; read-only, never answerable. */
    stackedAsks: z.array(z.object({ ask: managerAskSchema, closed: questionClosedSchema })).max(10).optional(),
    commands: z.array(managerCommandSchema),
    stopped: z.boolean().optional(),
    error: z.string().optional(),
    /** The turn failed because this agent account's login was rejected (spec 2026-11-18-inline-account-reconnect):
     *  the chat renders the reconnect card. Dropped once the turn is resumed. */
    authFailure: z.object({ provider: runnerSchema, profileId: z.string() }).optional(),
    /** Set when a reconnect re-ran this failed turn. */
    reconnectedAt: z.string().optional(),
    /** The account whose reconnect re-ran it (`authFailure` before the resume). */
    reconnectedFrom: z.object({ provider: runnerSchema, profileId: z.string() }).optional(),
    /** The card cleared, but the thread had moved past that turn: nothing replayed. */
    notResumed: z.boolean().optional(),
    /** A provider usage limit ended this turn); the manager resumes it at this instant. Dropped once it does, or is cancelled. */
    resumeAt: z.string().optional(),
    costUsd: z.number().optional(),
    /** Posted by the server for a linked automation's run, with no model turn (`turn: 'job'`,
     *  `jobName` = the automation's name, so an older cockpit still renders it). */
    automationReport: z.object({
      projectId: z.string(),
      automationId: z.string(),
      runId: z.string(),
      outcome: z.enum(['success', 'failure']),
      /** A success whose last message asks the user something (`runAsksForAction`): it stays a message in the goal thread. */
      asks: z.boolean().optional(),
    }).optional(),
    /** The workspace chat's "where is…" reply (#uc=palette), written by cezar with no model turn: the goals
     *  and tasks it names, each linked; `text` is its line. Nothing is proposed. */
    found: z.object({
      goals: z.array(z.object({ id: splitGoalId, title: z.string().max(160), done: z.boolean() })).max(4),
      tasks: z.array(z.object({ projectId: boundedId, runId: boundedId, title: z.string().max(200), goalId: splitGoalId, goalTitle: z.string().max(160) })).max(4),
    }).optional(),
    /** A server-authored routing question. Its choices act on the original user message. */
    workRouting: z.object({
      sourceMessageId: z.string(),
      choices: z.array(z.union([
        z.object({ label: z.string(), workspaceId: managerIdSchema, goalId: splitGoalId, kind: z.literal('goal') }),
        z.object({
          label: z.string(),
          workspaceId: managerIdSchema,
          goalId: splitGoalId,
          projectId: boundedId,
          runId: boundedId.optional(),
        }),
      ])).max(9),
    }).optional(),
    /** The owning goal when an instruction was routed to a goal chat or filed task. */
    routedGoal: z.object({ workspaceId: managerIdSchema, goalId: splitGoalId }).optional(),
    /** Tasks started when this goal opened or during this turn: rendered as live clickable chips. */
    startedTasks: z.array(z.object({
      projectId: boundedId,
      runId: boundedId,
      title: z.string().max(200).optional(),
    })).max(20).optional(),
    /** Posted by the server when a task this manager follows settles or needs the user, with no
     *  model turn (`turn: 'watch'`, the card in `text`, so an older cockpit still renders it). */
    taskReport: z.object({
      projectId: z.string(),
      runId: z.string(),
      state: managerTaskReportStateSchema,
      /** Set when the run is a dispatched child: the followed root it belongs to. */
      rootRunId: z.string().optional(),
      /** The task's title when it reported: a goal chat's chip names it (item-f3b833). */
      title: z.string().max(200).optional(),
      /** On a main-chat pointer only: the goal whose chat holds the card (item-f3b833). */
      goal: z.object({ id: splitGoalId, title: z.string().max(160) }).optional(),
    }).optional(),
    /** Posted by the server when a followed task that is still running notifies (`cez task notify`). */
    taskNotify: z.object({
      projectId: z.string(),
      runId: z.string(),
      kind: taskNotifyKindSchema,
      pr: z.number().int().positive().optional(),
      head: z.string().optional(),
      note: z.string().max(500).optional(),
      /** Set when the run is a dispatched child: the followed root it belongs to. */
      rootRunId: z.string().optional(),
      /** On a main-chat pointer only: the goal whose chat holds the card. */
      goal: z.object({ id: splitGoalId, title: z.string().max(160) }).optional(),
    }).optional(),
    /** Posted by the server when a PR the manager watches (`cez-manager watch add`) meets a condition. */
    prWatch: z.object({
      projectId: z.string(),
      watchId: z.string(),
      pr: z.number().int().positive(),
      conditions: z.array(prWatchConditionSchema).min(1),
      head: z.string(),
      /** The watch ended with this card: the PR merged or closed. */
      ended: z.enum(['merged', 'closed']).optional(),
      /** On a main-chat pointer only: the goal whose chat holds the card. */
      goal: z.object({ id: splitGoalId, title: z.string().max(160) }).optional(),
    }).optional(),
  }),
  z.object({
    ...managerMessageBase,
    kind: z.literal('action'),
    action: managerActionRequestSchema,
    /** When the card was first proposed. `at` moves forward when a user turn surfaces it, so a goal thread (sorted by `at`) shows it at the bottom. */
    proposedAt: z.string().optional(),
    /** The manager's reason, shown on the approval card. */
    reason: z.string().optional(),
    status: managerActionStatusSchema,
    /** The outcome sentence once it left `pending`. */
    result: z.string().optional(),
    /** GitHub's outcome for a merge approval, independently of the action's completion. */
    mergeOutcome: githubMergeOutcomeSchema.optional(),
    /** GitHub's refusal of the user's last merge attempt: the card stays pending with a Retry. */
    mergeError: z.object({ reason: z.string().max(1000), at: z.string() }).optional(),
    /** Set when a merge card failed or was blocked for conflicts, so a new mergeable head re-arms it automatically. */
    conflictRearm: z.object({
      headSha: z.string().max(200).optional(),
      retryMode: z.enum(['approved', 'auto', 'rearm-only']),
      method: githubMergeMethodSchema.optional(),
      /** GitHub itself reported this head CONFLICTING, not only a refusal's wording: only then may it retry at the same head. */
      sawConflicting: z.literal(true).optional(),
    }).optional(),
    /** An automatic merge met new commits: the card moved to the new head and watch checks no longer retry it (#2769). */
    autoMergeHeld: z.literal(true).optional(),
    /** The user's Resolve conflicts on a conflicting merge card: the task doing it and how it went. */
    resolveConflicts: managerResolveConflictsSchema.optional(),
    /** A connector call that failed for a known cause, and its retries (Retry re-runs the approved call). */
    connectorCall: managerConnectorCallStateSchema.optional(),
  }),
  /** A quiet system line: "Connected to meblohand", "Merged #12". */
  z.object({
    ...managerMessageBase,
    kind: z.literal('notice'),
    text: z.string(),
    /** The goal the line names (a split made it its own goal): the line links there (item-a7bf0f). */
    goalLink: z.object({ workspaceId: managerIdSchema, goalId: splitGoalId }).optional(),
    /** Set on the deactivate and reactivate lines (spec 2026-11-19-manager-deactivate); `text` says the same for older cockpits. */
    activity: managerActivityNoticeSchema.optional(),
    /** Set when the agent chain moved; `text` says the same for older cockpits. */
    agentSwitch: z.object({
      from: managerAgentRefSchema,
      to: managerAgentRefSchema,
      reason: managerAgentSwitchReasonSchema,
      /** #1's usage-limit reset, when the provider named one. */
      until: z.string().optional(),
      /** What the new agent cannot do here: connectors and file writes are Claude-only. */
      lost: z.array(z.enum(['connectors', 'write'])).optional(),
      /** The account to reconnect when a rejected login caused it. */
      reconnect: z.object({ provider: runnerSchema, profileId: z.string() }).optional(),
    }).optional(),
  }),
]);
export type ManagerMessage = z.infer<typeof managerMessageSchema>;

/** Close rule "replaced" for manager cards; the one definition lives in `questions.ts`. */
export const askReplaces = (newer: ManagerAsk, older: ManagerAsk): boolean => questionCardReplaces(newer, older);

/** Unanswered, still-open question cards a later card replaces (`askReplaces`). Covers history written before
 *  the engine persisted `askClosed: replaced` (#2307). */
export function supersededAskIds(messages: readonly ManagerMessage[]): ReadonlySet<string> {
  const superseded = new Set<string>();
  const cards = [...messages]
    .filter((message): message is Extract<ManagerMessage, { kind: 'assistant' }> & { ask: ManagerAsk } => message.kind === 'assistant' && message.ask !== undefined)
    .sort((a, b) => a.seq - b.seq);
  cards.forEach((older, index) => {
    if (older.askAnswer !== undefined || older.askClosed !== undefined) return;
    if (cards.slice(index + 1).some((newer) => askReplaces(newer.ask, older.ask))) superseded.add(older.id);
  });
  return superseded;
}

/** The newest later card that replaces this one, if any: the card to open instead (#2616). */
export function newerAskCardId(messages: readonly ManagerMessage[], id: string): string | undefined {
  const cards = [...messages]
    .filter((message): message is Extract<ManagerMessage, { kind: 'assistant' }> & { ask: ManagerAsk } => message.kind === 'assistant' && message.ask !== undefined)
    .sort((a, b) => a.seq - b.seq);
  const index = cards.findIndex((card) => card.id === id);
  const older = cards[index];
  if (!older) return undefined;
  return cards.slice(index + 1).filter((newer) => askReplaces(newer.ask, older.ask)).at(-1)?.id;
}

export const managerMessagesQuerySchema = z.object({
  /** Page older history: only messages with a lower `seq`. */
  before: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  /** `1` keeps only `action` messages still waiting for the user; `before` and `limit` still apply. */
  pending: z.literal('1').optional(),
  /** `user` keeps only the user's own messages (the "your messages" list); `before` and `limit` still apply. */
  kind: z.literal('user').optional(),
});
export const managerMessagesResponseSchema = z.object({
  messages: z.array(managerMessageSchema),
  hasMore: z.boolean(),
});
export type ManagerMessagesResponse = z.infer<typeof managerMessagesResponseSchema>;

/** A goal proposal's pick: `reject` is its "Keep it" / "Not now". `quick-task` (an older card's) starts a small goal. */
export const managerGoalProposalChoiceSchema = z.enum(['add-to-goal', 'new-goal', 'quick-task', 'complete-goal', 'close-goal', 'pause-goal', 'pass-to-goal', 'move-tasks', 'pass-to-workspace']);
export type ManagerGoalProposalChoice = z.infer<typeof managerGoalProposalChoiceSchema>;

/**
 * `decide` (item-7fb3fc): the workspace chat files work it is sure of at once instead of leaving a
 * proposal card. `choice` is the user's pick for an unsure one; `always` takes the recommendation
 * rather than leaving a card (Do something asked in its own modal already).
 */
export const sayDecideSchema = z.strictObject({
  choice: managerGoalProposalChoiceSchema.optional(),
  always: z.literal(true).optional(),
});
export type SayDecide = z.infer<typeof sayDecideSchema>;

export const sendManagerMessageInputSchema = z
  .strictObject({
    text: z.string().max(100_000),
    images: attachmentListSchema.optional(),
    // Sent from one question card: closes that card alone (absent, from the composer: every open card).
    askId: z.string().min(1).max(200).optional(),
    // A resend of a send that already landed answers the first result (relay incident 2026-11-15).
    idempotencyKey: z.string().uuid().optional(),
    // An inactive manager takes a message only when the user confirmed reactivating it (spec 2026-11-19-manager-deactivate).
    reactivate: z.literal(true).optional(),
    // The new view's workspace chat: work-like words get a goal proposal instead of a model turn (WORKSPACE-CHAT.md).
    propose: z.literal(true).optional(),
    // Workspace Brief checks for existing work before opening its own preview.
    routeOnly: z.literal(true).optional(),
    // Sent to a paused workspace from the global composer: stored and held for Resume, never resuming it (item-7d3375).
    hold: z.literal(true).optional(),
    taskDefaults: sayTaskDefaultsSchema.optional(),
    decide: sayDecideSchema.optional(),
  })
  .refine((input) => input.text.trim() !== '' || (input.images?.length ?? 0) > 0, {
    message: 'write a message or attach a file',
    path: ['text'],
  });
export type SendManagerMessageInput = z.input<typeof sendManagerMessageInputSchema>;

export const managerSplitChoiceSchema = z.enum(['own-goal', 'move']);
export type ManagerSplitChoice = z.infer<typeof managerSplitChoiceSchema>;


/** `POST …/actions/:actionId/resolve-conflicts`: start (or retry) it, or only change Merge when resolved. */
export const managerResolveConflictsInputSchema = z.strictObject({
  mergeWhenResolved: z.boolean().optional(),
  method: githubMergeMethodSchema.optional(),
  /** Change the Merge when resolved choice of a running resolve; starts nothing. */
  optionsOnly: z.boolean().optional(),
});
export type ManagerResolveConflictsInput = z.infer<typeof managerResolveConflictsInputSchema>;
export const managerResolveConflictsResponseSchema = z.object({
  resolveConflicts: managerResolveConflictsSchema,
  notice: z.string().optional(),
});
export type ManagerResolveConflictsResponse = z.infer<typeof managerResolveConflictsResponseSchema>;

/** `POST …/connector-retry`: re-run these failed connector-call cards, exactly as approved, one call each. */
export const managerConnectorRetryInputSchema = z.strictObject({
  actionIds: z.array(z.string().min(1).max(64)).min(1).max(20),
});
export type ManagerConnectorRetryInput = z.infer<typeof managerConnectorRetryInputSchema>;

export const managerActionDecisionInputSchema = z.object({
  decision: z.enum(['approve', 'reject', 'dismiss']),
  mergeMethod: githubMergeMethodSchema.optional(),
  mergeHeadSha: z.string().regex(/^[0-9a-f]{40}$/i).optional(),
  mergePrUrl: z.string().max(2048).optional(),
  /** A `split` card's answer with `approve`: its own goal, or move to its target. Absent: move when it has a target. */
  choice: managerSplitChoiceSchema.optional(),
  /** A `goal-proposal` card's pick with `approve`; absent, its recommended `proposalKind`. */
  proposalChoice: managerGoalProposalChoiceSchema.optional(),
  /** With `dismiss`: only when the card's pull request is no longer open, else `409`. */
  onlyIfStale: z.boolean().optional(),
  /** Sent from For you: the decision is logged in its history (spec 2026-12-18-for-you-history). */
  forYou: forYouActionContextSchema.optional(),
});
export type ManagerActionDecisionInput = z.infer<typeof managerActionDecisionInputSchema>;

export const managerOkResponseSchema = z.object({ ok: z.literal(true) });
/** The decision's `{ ok }`, with the For you history action when For you sent it. */
export const managerActionDecisionResponseSchema = managerOkResponseSchema.extend({ actionId: z.string().optional() });
export type ManagerActionDecisionResponse = z.infer<typeof managerActionDecisionResponseSchema>;

/**
 * The header `cez-manager` sends with its turn's `CEZ_MANAGER_TURN_TOKEN`. The server maps it to that turn's
 * kind; without it the caller is the cockpit (#2616).
 */
export const MANAGER_TURN_TOKEN_HEADER = 'x-cez-manager-turn';

/**
 * `POST /workspace/managers/:id/jobs/:jobId/run` (Run now). `queued`: it waits behind another turn (a chat,
 * a watch check) rather than running now. 403 from a job turn or one that ended; 404 unknown job; 409 `{ error }`
 * from a watch turn, already running, manager inactive, or a paused job asked for by the agent.
 */
export const managerJobRunResponseSchema = z.object({ ok: z.literal(true), queued: z.boolean() });
export type ManagerJobRunResponse = z.infer<typeof managerJobRunResponseSchema>;

/** `POST /workspace/managers/activity`: deactivate or reactivate every manager at once. */
export const managerActivityInputSchema = z.strictObject({ active: z.boolean() });
export type ManagerActivityInput = z.infer<typeof managerActivityInputSchema>;
/** The managers whose state changed; one already in that state is left alone. */
export const managerActivityResponseSchema = z.object({ ok: z.literal(true), changed: z.array(managerIdSchema) });
export type ManagerActivityResponse = z.infer<typeof managerActivityResponseSchema>;

/** `attachments` is what the server kept: the client's proof that nothing was dropped on the way. */
export const managerSendResponseSchema = z.object({
  ok: z.literal(true),
  attachments: z.number().int().min(0),
  routing: managerMessageSchema.nullable().optional(),
  /** The user message this send wrote: Do something follows its outcome (item-a7bf0f). */
  messageId: z.string().min(1).max(200).optional(),
  /** The persisted user message, returned immediately so clients reconcile without waiting for a poll. */
  message: managerMessageSchema.optional(),
});
export type ManagerSendResponse = z.infer<typeof managerSendResponseSchema>;

// ---- what the manager sees --------------------------------------------------

export const managerAttentionKindSchema = z.enum([
  'task-needs-you',
  'task-failed',
  'task-review',
  'task-finished',
  'task-stalled',
  'pr-ready',
  'pr-checks-failing',
  'pr-conflict',
  'pr-review-requested',
  'automation-failing',
]);
export type ManagerAttentionKind = z.infer<typeof managerAttentionKindSchema>;

export const managerAttentionItemSchema = z.object({
  /** Stable identity: the watch check speaks only about keys it has not reported yet. */
  key: z.string(),
  kind: managerAttentionKindSchema,
  projectId: z.string(),
  title: z.string(),
  detail: z.string().optional(),
  runId: z.string().optional(),
  number: z.number().int().optional(),
  url: z.string().optional(),
  since: z.string().optional(),
});
export type ManagerAttentionItem = z.infer<typeof managerAttentionItemSchema>;

export const managerSnapshotTaskSchema = z.object({
  runId: z.string(),
  title: z.string(),
  status: z.string(),
  /** Derived 7-state user-facing task status (`deriveTaskState`). */
  taskState: taskStateSchema.optional(),
  workflow: z.string(),
  branch: z.string().optional(),
  parentRunId: z.string().optional(),
  /** Direct dispatched children; a big tree reads as its root. */
  childCount: z.number().int().min(0),
  additions: z.number().int().optional(),
  deletions: z.number().int().optional(),
  costUsd: z.number().optional(),
  lastActivityAt: z.string().optional(),
  /** `manager` when a manager's `task create` started it, else `user` (the cockpit, an automation, a parent task). */
  startedBy: z.enum(['manager', 'user']),
  /** The manager that started it. */
  startedByManager: z.string().optional(),
  runner: z.string().optional(),
  /** The model the run uses: the resolved identity when known, else what was asked for. */
  model: z.string().optional(),
  /** The model the agent reported actually running — what "auto" or an alias resolved to. */
  actualModel: z.string().optional(),
  effort: z.string().optional(),
  /** The pull request the task opened, else the one it declared it is about. */
  prNumber: z.number().int().optional(),
  prUrl: z.string().optional(),
  /** Why it was cancelled, and by whom, when `task cancel` said so. */
  cancelReason: z.string().optional(),
  cancelledBy: z.string().optional(),
  agentSwitch: z.string().optional(),
});
export type ManagerSnapshotTask = z.infer<typeof managerSnapshotTaskSchema>;

export const managerSnapshotPrSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  author: z.string().optional(),
  url: z.string().optional(),
  draft: z.boolean().optional(),
  status: z.string().optional(),
  mergeable: z.boolean().optional(),
  /** false: a fork that refuses maintainer edits, so only its author can resolve conflicts. */
  pushable: z.boolean().optional(),
});
export type ManagerSnapshotPr = z.infer<typeof managerSnapshotPrSchema>;

export const managerSnapshotProjectSchema = z.object({
  projectId: z.string(),
  name: z.string(),
  available: z.boolean(),
  /** Why GitHub facts are absent; the rest of the project is still reported. */
  prsUnavailable: z.string().optional(),
  tasks: z.array(managerSnapshotTaskSchema),
  prs: z.array(managerSnapshotPrSchema),
});
export type ManagerSnapshotProject = z.infer<typeof managerSnapshotProjectSchema>;

/** An agent account this manager may start tasks on, with its usage-limit state. */
export const managerAccountStateSchema = z.object({
  runner: z.string(),
  /** Absent: the project's automatic account. */
  agentProfile: z.string().optional(),
  /** The resolved account id the limit is keyed on. */
  account: z.string(),
  label: z.string(),
  /** Set while the account waits out a usage limit, until this instant. */
  outOfLimitsUntil: z.string().optional(),
});
export type ManagerAccountState = z.infer<typeof managerAccountStateSchema>;

export const managerSnapshotSchema = z.object({
  generatedAt: z.string(),
  projects: z.array(managerSnapshotProjectSchema),
  attention: z.array(managerAttentionItemSchema),
  /** The accounts new tasks may use and whether each has capacity now. */
  accounts: z.array(managerAccountStateSchema).optional(),
});
export type ManagerSnapshot = z.infer<typeof managerSnapshotSchema>;

// ---- the tools a manager's agent calls (`cez manager …`) -----------------------

/**
 * A user's chat message the server copies into a task verbatim, so a long paste never travels
 * through the agent's shell or its output: `last` is the newest one of the turn, else its id.
 */
export const managerForwardRefSchema = z.union([z.literal('last'), z.string().min(1).max(64)]);

const forwardFields = {
  fromMessage: managerForwardRefSchema.optional(),
  /** The text really means a marker the placeholder guard refuses (`[transcript here]`, `PASTE`). */
  allowPlaceholder: z.boolean().optional(),
};

/** What a forward carried; `skipped` names attachments too large to travel with it. */
export const managerForwardedSchema = z.object({
  messageId: z.string(),
  chars: z.number().int().min(0),
  attachments: z.number().int().min(0),
  skipped: z.array(z.string()).optional(),
});
export type ManagerForwarded = z.infer<typeof managerForwardedSchema>;

/** A task's reasoning effort; the engine checks it against what the runner and model accept. */
export const managerTaskEffortSchema = z.enum(['low', 'medium', 'high', 'max']);
export type ManagerTaskEffort = z.infer<typeof managerTaskEffortSchema>;

/** Which goal a task the manager starts or follows joins: by default the goal chat the turn replies in. */
const goalFilingFields = {
  /** File it under this goal of the workspace instead. */
  goalId: splitGoalId.optional(),
  /** File it under no goal, even in a goal chat. */
  noGoal: z.boolean().optional(),
  /** In a goal chat turn on the user's message, the approved split card or answered question that lets `goalId`/`noGoal` move it. */
  approved: boundedId.optional(),
};

export const managerCreateTaskInputSchema = z.object({
  projectId: boundedId,
  /** Optional only when `fromMessage` carries the content. */
  task: z.string().trim().max(100_000).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  workflow: boundedId.optional(),
  runner: runnerInput.optional(),
  agentProfile: z.string().min(1).max(64).optional(),
  model: modelInput.optional(),
  effort: managerTaskEffortSchema.optional(),
  dispatch: z.boolean().optional(),
  /** The task is about this pull request: continue its open review or fix task when one exists. */
  pr: z.number().int().positive().max(1_000_000_000).optional(),
  /** Always start a fresh task, never continue an existing one for the same pull request. */
  new: z.boolean().optional(),
  ...goalFilingFields,
  ...forwardFields,
}).refine((input) => Boolean(input.task) || input.fromMessage !== undefined, {
  message: 'write an objective or forward a message (fromMessage)',
  path: ['task'],
});
export type ManagerCreateTaskInput = z.infer<typeof managerCreateTaskInputSchema>;

export const managerCreateTaskResponseSchema = z.object({
  projectId: z.string(),
  runId: z.string(),
  forwarded: managerForwardedSchema.optional(),
  /** A flag the project's own settings overrode, said in one line (e.g. `--dispatch` in a trunk-based project). */
  notice: z.string().optional(),
  /** No task was created: the request went to this pull request's existing review or fix task. */
  continued: z.object({ kind: z.enum(['review', 'fix']), prNumber: z.number() }).optional(),
  /** The agent the task runs on and why it was picked. */
  agent: z.object({
    runner: z.string(),
    agentProfile: z.string().optional(),
    account: z.string(),
    label: z.string(),
    reason: z.string(),
    /** Every allowed account is out of limits: the task waits in the queue until this instant. */
    queuedUntil: z.string().optional(),
  }).optional(),
  /** An explicit account that is out of limits, naming an allowed one with capacity. */
  warning: z.string().optional(),
  /** The goal the task was filed under: the goal chat the turn replies in, or `goalId`. */
  goal: z.object({ id: z.string(), title: z.string() }).optional(),
});
export type ManagerCreateTaskResponse = z.infer<typeof managerCreateTaskResponseSchema>;

export const managerTaskMessageInputSchema = z.object({
  projectId: boundedId,
  runId: boundedId,
  /** Optional only when `fromMessage` carries the content. */
  text: z.string().trim().max(100_000).optional(),
  /** Only for a finished task, which the message continues on this model and effort. */
  model: modelInput.optional(),
  effort: managerTaskEffortSchema.optional(),
  /** Only for a finished task: continue it in a new session with no prior conversation. */
  freshContext: z.boolean().optional(),
  ...forwardFields,
}).refine((input) => Boolean(input.text) || input.fromMessage !== undefined, {
  message: 'write a message or forward one (fromMessage)',
  path: ['text'],
});
export type ManagerTaskMessageInput = z.infer<typeof managerTaskMessageInputSchema>;

/** `follow: false` unfollows. A manager hears about the tasks it created without this. */
export const managerFollowTaskInputSchema = z.object({
  projectId: boundedId,
  runId: boundedId,
  follow: z.boolean().optional(),
  ...goalFilingFields,
});
export type ManagerFollowTaskInput = z.infer<typeof managerFollowTaskInputSchema>;

export const managerFollowTaskResponseSchema = z.object({
  projectId: z.string(),
  runId: z.string(),
  following: z.boolean(),
  /** The goal a followed task was filed under, as for `task create`. */
  goal: z.object({ id: z.string(), title: z.string() }).optional(),
  /** Why it was not filed under the goal (e.g. the goal's link limit). */
  notice: z.string().optional(),
});
export type ManagerFollowTaskResponse = z.infer<typeof managerFollowTaskResponseSchema>;

/** A manager's subscription to one pull request; it ends when the PR merges or closes. */
export const managerPrWatchSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  pr: z.number().int().positive(),
  conditions: z.array(prWatchConditionSchema).min(1),
  /** The goal whose chat the wake reaches; absent: the main chat. */
  goalId: z.string().optional(),
  createdAt: z.string(),
  /** The head the last read saw. */
  head: z.string().optional(),
  /** When GitHub was last read for it. */
  checkedAt: z.string().optional(),
});
export type ManagerPrWatch = z.infer<typeof managerPrWatchSchema>;

export const managerPrWatchInputSchema = z.object({
  projectId: boundedId,
  pr: z.number().int().positive(),
  conditions: z.array(prWatchConditionSchema).min(1).max(PR_WATCH_CONDITIONS.length),
  /** The goal chat the wake reaches; absent in a goal chat turn means that goal. */
  goalId: splitGoalId.optional(),
  noGoal: z.boolean().optional(),
});
export type ManagerPrWatchInput = z.infer<typeof managerPrWatchInputSchema>;

export const managerPrWatchResponseSchema = z.object({
  watch: managerPrWatchSchema,
  /** Conditions that already hold at the current head: they will not fire for it, so act on them now. */
  holdsNow: z.array(prWatchConditionSchema),
  /** Set when GitHub could not be read when it was added; the watch still runs. */
  unread: z.literal(true).optional(),
});
export type ManagerPrWatchResponse = z.infer<typeof managerPrWatchResponseSchema>;

export const managerPrWatchListResponseSchema = z.object({ watches: z.array(managerPrWatchSchema) });
export type ManagerPrWatchListResponse = z.infer<typeof managerPrWatchListResponseSchema>;

export const managerPrWatchParamSchema = z.object({ id: managerIdSchema, watchId: z.string().min(1).max(64) });
export const managerPrWatchRemoveResponseSchema = z.object({ removed: z.boolean() });
export type ManagerPrWatchRemoveResponse = z.infer<typeof managerPrWatchRemoveResponseSchema>;

/** `cez manager goal link|unlink`: files a task under a goal (moving it from any other) or takes it out. */
export const managerGoalTaskInputSchema = z.object({
  goalId: splitGoalId,
  projectId: boundedId,
  runId: boundedId,
  unlink: z.boolean().optional(),
  /** As for `task create`: moving the user's goal-chat work out of that goal needs the approved card. */
  approved: boundedId.optional(),
});
export type ManagerGoalTaskInput = z.infer<typeof managerGoalTaskInputSchema>;

export const managerGoalTaskResponseSchema = z.object({
  goal: z.object({ id: z.string(), title: z.string() }),
  linked: z.boolean(),
});
export type ManagerGoalTaskResponse = z.infer<typeof managerGoalTaskResponseSchema>;

export const managerTaskMessageResponseSchema = z.object({
  ok: z.literal(true),
  forwarded: managerForwardedSchema.optional(),
  /** How a flag was applied, e.g. antigravity's `effort max -> <model>`. */
  notice: z.string().optional(),
});
export type ManagerTaskMessageResponse = z.infer<typeof managerTaskMessageResponseSchema>;

/** `cez manager task cancel`: the run and every task it dispatched. Worktree and branch stay. */
export const managerCancelTaskInputSchema = z.object({
  projectId: boundedId,
  runId: boundedId,
  reason: z.string().trim().min(1).max(2000).optional(),
});
export type ManagerCancelTaskInput = z.infer<typeof managerCancelTaskInputSchema>;

export const managerCancelTaskResponseSchema = z.object({
  runId: z.string(),
  /** Whether the run itself was stopped; a task that already settled is left as it was. */
  cancelled: z.boolean(),
  status: z.string(),
  /** Dispatched descendants that were live and are cancelled now. */
  children: z.array(z.string()),
});
export type ManagerCancelTaskResponse = z.infer<typeof managerCancelTaskResponseSchema>;

export const managerRetryTaskInputSchema = z.object({
  projectId: boundedId,
  runId: boundedId,
  runner: runnerInput.optional(),
  agentProfile: z.string().min(1).max(64).optional(),
  model: modelInput.optional(),
  effort: managerTaskEffortSchema.optional(),
});
export type ManagerRetryTaskInput = z.infer<typeof managerRetryTaskInputSchema>;

export const managerSwitchTaskInputSchema = managerRetryTaskInputSchema.refine(
  (input) => Boolean(input.runner || input.agentProfile || input.model || input.effort),
  { message: 'choose a runner, account, model or effort' },
);
export type ManagerSwitchTaskInput = z.infer<typeof managerSwitchTaskInputSchema>;

export const managerProposeActionInputSchema = z.object({
  action: managerActionRequestSchema,
  reason: z.string().max(2000).optional(),
});
export type ManagerProposeActionInput = z.infer<typeof managerProposeActionInputSchema>;

export const managerProposeActionResponseSchema = z.object({
  actionId: z.string(),
  status: managerActionStatusSchema,
  /** Older waiting cards for the same PR or automation this proposal closed as `dismissed`. */
  replaced: z.array(z.string()).optional(),
  /** Other managers whose chats already wait on a card for the same PR or automation. */
  alsoWaitingIn: z.array(z.string()).optional(),
  /** A repeat handoff for the same goal and workspace: the waiting card took the new words, no new card. */
  updated: z.literal(true).optional(),
  /** A repeat merge proposal re-homed or re-surfaced an existing pending card into the requesting thread. */
  surfaced: z.literal(true).optional(),
  /** Merges wait for checks here and the PR's checks are running: no card yet, it comes once they finish. */
  waitingOnChecks: z.literal(true).optional(),
  /** Merges set to `auto`: what the automatic merge did. `fallback` means it left the card above for the user. */
  autoMerge: z.object({
    outcome: z.enum(['merged', 'queued', 'already-merged', 'fallback']),
    result: z.string(),
  }).optional(),
});

export const managerTaskDetailQuerySchema = z.object({
  projectId: boundedId,
  runId: boundedId,
});
export const managerTaskDetailSchema = z.object({
  task: managerSnapshotTaskSchema,
  /** The tail of the task's assistant text — what the manager quotes back. */
  lastMessage: z.string().optional(),
  children: z.array(managerSnapshotTaskSchema),
  /** The task's worktree, when it still exists on disk: Read/Grep work under it. */
  worktreePath: z.string().optional(),
  branch: z.string().optional(),
  /** The commit the worktree sits on. */
  head: z.string().optional(),
  /** What the task published for the user (its Assets view), each with an absolute path to Read. */
  assets: z.array(z.object({
    name: z.string(),
    kind: runArtifactKindSchema,
    title: z.string().optional(),
    path: z.string(),
    updatedAt: z.string(),
  })).optional(),
});
export type ManagerTaskDetail = z.infer<typeof managerTaskDetailSchema>;

/** `GET /workspace/managers/:id/task-files`: what the task changed vs its base, committed or not. */
export const managerTaskFilesSchema = z.object({
  runId: z.string(),
  worktreePath: z.string(),
  base: z.string(),
  head: z.string().optional(),
  files: z.array(z.object({
    /** Repo-relative. */
    path: z.string(),
    /** Absolute, for Read. */
    absolutePath: z.string(),
    /** git's name-status letter; `?` for untracked. */
    status: z.string(),
  })),
  truncated: z.boolean().optional(),
});
export type ManagerTaskFiles = z.infer<typeof managerTaskFilesSchema>;

export const managerTaskLogQuerySchema = managerTaskDetailQuerySchema.extend({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  grep: z.string().min(1).max(200).optional(),
});
/** `GET /workspace/managers/:id/task-log`: the task's messages, oldest first. */
export const managerTaskLogSchema = z.object({
  runId: z.string(),
  messages: z.array(z.object({
    /** `user` for what was sent to the task, `assistant` for what its agent said. */
    role: z.enum(['user', 'assistant']),
    text: z.string(),
    at: z.string().optional(),
    truncated: z.literal(true).optional(),
  })),
  /** Older matching messages left out by `limit`. */
  omitted: z.number().int().optional(),
});
export type ManagerTaskLog = z.infer<typeof managerTaskLogSchema>;

// ---- live events ------------------------------------------------------------

/** `manager-change` on `/workspace/events`: a row changed, or `deleted` with only the id. */
export const managerChangeEventSchema = z.object({
  id: z.string(),
  manager: managerSummarySchema.optional(),
  deleted: z.boolean().optional(),
});
export type ManagerChangeEvent = z.infer<typeof managerChangeEventSchema>;

/** `manager-message` on `/workspace/events`: one message created or replaced. When `goalId` is set, the message belongs to that goal's chat thread, not the Classic manager chat. */
export const managerMessageEventSchema = z.object({
  managerId: z.string(),
  goalId: z.string().optional(),
  message: managerMessageSchema,
});
export type ManagerMessageEvent = z.infer<typeof managerMessageEventSchema>;

/**
 * `manager-delta` on `/workspace/events`: a streaming reply grew. Its text is the previous text cut
 * at `offset` plus `append`; `commands`, when present, replaces the list. A reply that changes in
 * any other way, settles, or doubles in length since the last full frame is a `manager-message`.
 * When `goalId` is set, the delta belongs to that goal's chat thread, not the Classic manager chat.
 */
export const managerDeltaEventSchema = z.object({
  managerId: z.string(),
  goalId: z.string().optional(),
  messageId: z.string(),
  offset: z.number().int().min(0),
  append: z.string(),
  commands: z.array(managerCommandSchema).optional(),
});
export type ManagerDeltaEvent = z.infer<typeof managerDeltaEventSchema>;

// ---- memory (spec 2026-11-21-manager-short-sessions-and-memory § 2.1) ----------------------

/** What every new manager session starts from: small on purpose, so a size budget, not a log. */
export const MANAGER_MEMORY_LIMITS = { entries: 40, bytes: 6144, text: 280, why: 600 } as const;
export const managerMemoryKindSchema = z.enum(['preference', 'feedback', 'decision', 'pointer']);
export type ManagerMemoryKind = z.infer<typeof managerMemoryKindSchema>;
export const managerMemoryKeySchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'a key is 1–64 lowercase letters, digits or dashes');
export const managerMemoryEntrySchema = z.object({
  key: managerMemoryKeySchema,
  kind: managerMemoryKindSchema,
  text: z.string().trim().min(1).max(MANAGER_MEMORY_LIMITS.text),
  why: z.string().trim().min(1).max(MANAGER_MEMORY_LIMITS.why).optional(),
  updatedAt: z.string(),
  source: z.enum(['user', 'manager', 'import']),
});
export type ManagerMemoryEntry = z.infer<typeof managerMemoryEntrySchema>;
export const managerMemoryResponseSchema = z.object({
  entries: z.array(managerMemoryEntrySchema),
  limits: z.object({ entries: z.number().int(), bytes: z.number().int() }),
  /** Size of the block every new session's system prompt carries. */
  usedBytes: z.number().int().nonnegative(),
  /** A manager retried after reviewing compaction candidates and still needs room. */
  full: z.literal(true).optional(),
});
export type ManagerMemoryResponse = z.infer<typeof managerMemoryResponseSchema>;
export const managerMemoryCompactionSchema = managerMemoryResponseSchema.extend({
  entries: z.array(managerMemoryEntrySchema.pick({ key: true, kind: true, text: true })),
  duplicates: z.array(z.object({ source: z.string(), keys: z.array(managerMemoryKeySchema) })),
  longest: z.array(z.object({ key: managerMemoryKeySchema, bytes: z.number().int().positive() })),
  retry: z.object({ key: managerMemoryKeySchema, token: z.uuid() }).optional(),
});
export type ManagerMemoryCompaction = z.infer<typeof managerMemoryCompactionSchema>;
export const managerMemoryParamSchema = z.object({ id: managerIdSchema, key: managerMemoryKeySchema });
export const putManagerMemoryInputSchema = z.object({
  kind: managerMemoryKindSchema,
  text: z.string().trim().min(1).max(MANAGER_MEMORY_LIMITS.text),
  why: z.string().trim().max(MANAGER_MEMORY_LIMITS.why).optional(),
  /** Who wrote it: the cockpit sends `user`, `cez-manager memory set` sends `manager`. Required,
   *  so a write is never credited to the user by default. */
  source: z.enum(['user', 'manager']),
  /** Returned by memory compact for the refused key in this scope. */
  retryToken: z.uuid().optional(),
});
export type PutManagerMemoryInput = z.infer<typeof putManagerMemoryInputSchema>;

// ---- workspace merge & undo (moving a whole workspace into another) ------------------------

export const mergeWorkspaceInputSchema = z.object({
  targetManagerId: managerIdSchema,
});
export type MergeWorkspaceInput = z.infer<typeof mergeWorkspaceInputSchema>;

export const mergeWorkspaceResponseSchema = z.object({
  sourceManagerId: z.string(),
  targetManagerId: z.string(),
  movedGoals: z.number().int().min(0),
  movedActiveGoals: z.number().int().min(0),
  movedRoutines: z.number().int().min(0),
  addedProjects: z.array(z.string()),
  undoToken: z.string(),
});
export type MergeWorkspaceResponse = z.infer<typeof mergeWorkspaceResponseSchema>;

export const undoMergeWorkspaceInputSchema = z.object({
  undoToken: z.string().min(1).max(200),
});
export type UndoMergeWorkspaceInput = z.infer<typeof undoMergeWorkspaceInputSchema>;

export const undoMergeWorkspaceResponseSchema = z.object({
  manager: managerSummarySchema,
  targetManagerId: z.string(),
});
export type UndoMergeWorkspaceResponse = z.infer<typeof undoMergeWorkspaceResponseSchema>;

// ---- global "Say something" routing (item-7d3375) ---------------------------

/** One place a global message can go: a workspace, and optionally one of its goals. */
export const sayTargetSchema = z.object({
  workspaceId: managerIdSchema,
  workspaceName: z.string().max(160),
  goalId: splitGoalId.optional(),
  goalTitle: z.string().max(160).optional(),
  /** The workspace is paused: the message is still delivered, the composer offers Resume. */
  paused: z.boolean(),
});
export type SayTarget = z.infer<typeof sayTargetSchema>;

/** `POST /api/v1/workspace/say/route`: where a message goes, across every workspace. Reads only. */
export const sayRouteInputSchema = z.strictObject({
  text: z.string().max(100_000),
  /** The workspace the user is looking at: the tie-breaker, never a forced answer. */
  currentWorkspaceId: managerIdSchema.optional(),
});
export type SayRouteInput = z.infer<typeof sayRouteInputSchema>;

/**
 * `target` null: there is no workspace yet (first run; sending creates one). `sure` false: cezar is
 * guessing, and `alternative` is the single other choice the composer offers.
 */
export const sayRouteResponseSchema = z.object({
  target: sayTargetSchema.nullable(),
  sure: z.boolean(),
  alternative: sayTargetSchema.nullable(),
  /** Why it goes there, one short line for the "Goes to" line: "as a message · matches “Checkout”". */
  reason: z.string().max(200),
  /** Only when it is truly unclear where the work goes (item-7fb3fc): the modal asks, then sends the pick. */
  ask: z.object({
    question: z.string().max(300),
    choices: z.array(z.object({ label: z.string().max(200), choice: managerGoalProposalChoiceSchema })).min(2).max(4),
  }).optional(),
});
export type SayRouteResponse = z.infer<typeof sayRouteResponseSchema>;
