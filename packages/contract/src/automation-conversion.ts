import { z } from 'zod';
import { automationPrepareSchema, prepareInputSchema } from './automation-prepare.ts';
import { automationSchedulesSchema } from './automation-schedule.ts';
import { queueWaitReasonSchema } from './deferred-start-state.ts';

/**
 * Make a routine cheaper: converting an agent automation into a script, a script gate, or a
 * slimmer prompt. Shared wire contract between server, CLI, api-client and cockpit.
 */

export const AUTOMATION_CONVERSION_CHOICES = ['script', 'gate', 'trim', 'keep'] as const;
export const automationConversionChoiceSchema = z.enum(AUTOMATION_CONVERSION_CHOICES);
export type AutomationConversionChoice = z.infer<typeof automationConversionChoiceSchema>;

export const AUTOMATION_CONVERSION_CHOICE_LABELS: Record<AutomationConversionChoice, string> = {
  script: 'Script only',
  gate: 'Script checks first',
  trim: 'Slimmer prompt',
  keep: 'Keep as is',
};

/** The converter's steps, reported live with `cez automation progress <id> <n>` (1-based). */
export const AUTOMATION_CONVERTER_STEPS = [
  'Reading the definition and the last runs',
  'Finding the commands every run repeated',
  'Separating judgement from mechanical work',
  'Writing the cheaper version',
  'Predicting each past run',
  'Estimating tokens',
] as const;

/** What one converter task costs: a fixed part plus reading each sampled run. */
export function converterTokenEstimate(runsSampled: number): number {
  return 18_000 + 4_000 * Math.min(10, Math.max(0, runsSampled));
}

/** A manager job converts through the same routes under this id, hosted by one of its projects. */
export const JOB_CONVERSION_PREFIX = 'job~';
export function jobConversionId(managerId: string, jobId: string): string {
  return `${JOB_CONVERSION_PREFIX}${managerId}~${jobId}`;
}
export function parseJobConversionId(id: string): { managerId: string; jobId: string } | null {
  if (!id.startsWith(JOB_CONVERSION_PREFIX)) return null;
  const [managerId, jobId, ...rest] = id.slice(JOB_CONVERSION_PREFIX.length).split('~');
  return managerId && jobId && rest.length === 0 ? { managerId, jobId } : null;
}

export const automationConversionReplayItemSchema = z.object({
  occurrenceAt: z.string(),
  runId: z.string().optional(),
  actual: z.enum(['acted', 'nothing', 'failed']),
  predicted: z.enum(['agent', 'nothing', 'script-only', 'failed']),
  note: z.string().max(400).optional(),
  tokensUsed: z.number().int().min(0).optional(),
  summary: z.string().max(300).optional(),
});
export type AutomationConversionReplayItem = z.infer<typeof automationConversionReplayItemSchema>;

export const automationConversionEstimateSchema = z.object({
  tokensPerOccurrenceNow: z.number().min(0),
  tokensPerOccurrenceAfter: z.tuple([z.number().min(0), z.number().min(0)]),
  agentRunsPerWeekAfter: z.number().min(0),
  confidence: z.enum(['low', 'medium', 'high']),
  dependsOn: z.string().max(400).optional(),
});
export type AutomationConversionEstimate = z.infer<typeof automationConversionEstimateSchema>;

export const automationConversionScriptFileRefSchema = z.object({
  path: z.string().min(1).max(1_000),
  branch: z.string().min(1).max(300),
});
export type AutomationConversionScriptFileRef = z.infer<typeof automationConversionScriptFileRefSchema>;

/** A converter script under this folder moves into the scripts store on apply instead of landing. */
export const CONVERTER_STORE_SCRIPT_DIR = '.ai/cezar/scripts/';

export const automationConversionScriptFileStatusSchema = z.object({
  path: z.string(),
  branch: z.string(),
  content: z.string().optional(),
  sha256: z.string().optional(),
  /** Ready for Apply: on main, or (with `movesToStore`) in the converter's worktree or branch. */
  landed: z.boolean(),
  /** Apply moves it into the scripts store (spec #3043), so it never has to land on main. */
  movesToStore: z.literal(true).optional(),
  prNumber: z.number().int().positive().optional(),
  prUrl: z.string().optional(),
});
export type AutomationConversionScriptFileStatus = z.infer<typeof automationConversionScriptFileStatusSchema>;

export const automationConversionChangeSchema = z.object({
  prepare: prepareInputSchema.optional(),
  prompt: z.string().max(100_000).optional(),
  model: z.string().min(1).max(200).optional(),
  /** Optional prompt used if the user switches a `script` proposal to a gate instead. */
  gatePrompt: z.string().max(100_000).optional(),
  /** Run on these schedules instead of the current trigger (an event or poll becomes a scheduled
   *  routine whose script finds the items to handle). */
  schedules: automationSchedulesSchema.optional(),
  /** The schedules' IANA zone; absent = the machine's. */
  timeZone: z.string().max(100).optional(),
});
export type AutomationConversionChange = z.infer<typeof automationConversionChangeSchema>;

const proposalInputObject = z.object({
  automationId: z.string().min(1).max(100),
  baseRevision: z.number().int().positive(),
  choice: automationConversionChoiceSchema,
  summary: z.string().trim().min(1).max(400),
  change: automationConversionChangeSchema.optional(),
  scriptFiles: z.array(automationConversionScriptFileRefSchema).max(5).optional(),
  replay: z.array(automationConversionReplayItemSchema).max(10),
  estimate: automationConversionEstimateSchema,
  risks: z.array(z.string().max(300)).max(10),
  sideEffects: z.boolean(),
  needsJudgementWarning: z.boolean().optional(),
  converterRunId: z.string().min(1).max(100).optional(),
});
export type AutomationConversionProposalInput = z.infer<typeof proposalInputObject>;
export interface AutomationConversionProposalInputFields extends AutomationConversionProposalInput {}
export const automationConversionProposalInputSchema: z.ZodType<
  AutomationConversionProposalInputFields,
  AutomationConversionProposalInputFields
> = proposalInputObject;

export const automationConversionProposalSchema = proposalInputObject.extend({
  converterRunId: z.string(),
  createdAt: z.string(),
  converterTokensUsed: z.number().int().min(0).optional(),
  revised: z.boolean().optional(),
});
export type AutomationConversionProposal = z.infer<typeof automationConversionProposalSchema>;

export const automationConversionPreviousSchema = z.object({
  prompt: z.string(),
  model: z.string().optional(),
  prepare: automationPrepareSchema.optional(),
  /** JSON of the trigger a proposal moved onto a schedule (its kind and trigger keys), for Revert.
   *  Opaque here: the trigger schemas live in automations.ts, which imports this file. */
  trigger: z.string().max(50_000).optional(),
  /** The manager job a script routine replaced, paused on apply. */
  replacedJob: z.object({
    managerId: z.string(),
    jobId: z.string(),
    /** Whether the job was on when replaced: Revert turns it back on only then. */
    enabled: z.boolean().optional(),
  }).optional(),
});
export type AutomationConversionPrevious = z.infer<typeof automationConversionPreviousSchema>;

export const automationConversionRecordSchema = z.object({
  previous: automationConversionPreviousSchema,
  appliedAt: z.string(),
  appliedRevision: z.number().int().positive(),
  /** The prompt the apply wrote: Revert refuses once the prompt no longer matches it. Absent on older records. */
  appliedPrompt: z.string().optional(),
  choice: automationConversionChoiceSchema,
  proposalRunId: z.string(),
  revertedAt: z.string().optional(),
  /** A later conversion of a routine that replaced a manager job: that job, kept for the Cost comparison.
   *  Not in `previous`, so reverting the later conversion leaves the job paused. */
  replacesJob: z.object({ managerId: z.string(), jobId: z.string() }).optional(),
});
export type AutomationConversionRecord = z.infer<typeof automationConversionRecordSchema>;
export interface StoredAutomationConversionRecord extends AutomationConversionRecord {}
export const automationConversionRecordStoredSchema: z.ZodType<
  StoredAutomationConversionRecord,
  StoredAutomationConversionRecord
> = automationConversionRecordSchema.passthrough();

export const automationSavingsSignalSchema = z.object({
  kind: z.enum(['often-idle', 'repeated-collection', 'mechanical-outcome', 'high-cost']),
  reason: z.string(),
  /** Quiet suggestion line shown on the routine row when costly & repetitive. */
  suggest: z.string().optional(),
});
export type AutomationSavingsSignal = z.infer<typeof automationSavingsSignalSchema>;

export const automationTokenTrendPointSchema = z.object({
  label: z.string(),
  at: z.string(),
  tokens: z.number().int().min(0),
  postConversion: z.boolean(),
  failed: z.boolean(),
});
export type AutomationTokenTrendPoint = z.infer<typeof automationTokenTrendPointSchema>;

export const automationCostSummarySchema = z.object({
  tokensThisWeek: z.number().int().min(0),
  tokensPerRun: z.number().int().min(0),
  nothingShare: z.number().int().min(0).max(100).nullable(),
  runsSampled: z.number().int().min(0),
  /** A script gate: `tokensPerRun` averages only the runs that started the agent; quiet checks cost nothing. */
  perAgentRun: z.literal(true).optional(),
  /** With `perAgentRun`: how many agent runs that average covers; 0 means none yet. */
  agentRunsSampled: z.number().int().min(0).optional(),
  /** With `agentRunsSampled: 0`: agent runs exist, but every one predates the script. */
  agentRunsBeforeScript: z.literal(true).optional(),
  perWeek: z.number().min(0),
  /** Rounds in the last 7 days, the window `tokensThisWeek` covers. */
  runsThisWeek: z.number().int().min(0).optional(),
  signal: automationSavingsSignalSchema.nullable(),
  trend: z.object({
    weeks: z.array(automationTokenTrendPointSchema),
    runs: z.array(automationTokenTrendPointSchema),
    convertedAt: z.string().optional(),
  }),
  consecutiveScriptFailures: z.number().int().min(0),
  failingSince: z.string().optional(),
  lastScriptError: z.string().optional(),
});
export type AutomationCostSummary = z.infer<typeof automationCostSummarySchema>;

/** Lightweight conversion & cost summary attached to the Routine read model. */
export const routineConversionSummarySchema = z.object({
  status: z.enum(['idle', 'analysing', 'proposal', 'waitfile', 'applied', 'reverted']),
  tokensThisWeek: z.number().int().min(0),
  tokensPerRun: z.number().int().min(0),
  nothingShare: z.number().int().min(0).max(100).nullable(),
  signal: automationSavingsSignalSchema.nullable(),
  proposalChoice: automationConversionChoiceSchema.optional(),
  pctSaved: z.number().int().optional(),
  converterRunId: z.string().optional(),
  converterProjectId: z.string().optional(),
  /** The converter's current step (1-based) while analysing. */
  converterStep: z.number().int().min(1).max(6).optional(),
  /** A manager job's conversion lives in this project (its routes take `jobConversionId`). */
  hostProjectId: z.string().optional(),
  scriptFile: z.string().optional(),
  appliedChoice: automationConversionChoiceSchema.optional(),
  appliedAt: z.string().optional(),
  revertedAt: z.string().optional(),
  consecutiveScriptFailures: z.number().int().min(0).optional(),
  failingSince: z.string().optional(),
  /** Part of the token figures is unknown (a manager job turn recorded before turns kept tokens). */
  estimated: z.boolean().optional(),
});
export type RoutineConversionSummary = z.infer<typeof routineConversionSummarySchema>;

export const automationConvertStartInputSchema = z.object({
  note: z.string().trim().max(2_000).optional(),
  fixFailures: z.boolean().optional(),
});
export type AutomationConvertStartInput = z.infer<typeof automationConvertStartInputSchema>;

export const automationConvertStartResponseSchema = z.object({
  runId: z.string(),
  projectId: z.string(),
  branch: z.string().optional(),
});
export type AutomationConvertStartResponse = z.infer<typeof automationConvertStartResponseSchema>;

/** One side of a job-versus-routine comparison: a 7-day window, every round counted (quiet checks at 0). */
export const automationCostWindowSchema = z.object({
  tokens: z.number().int().min(0),
  runs: z.number().int().min(0),
  /** `tokens / runs`, 0 without runs. */
  tokensPerRun: z.number().int().min(0),
  /** Where the window starts: 7 days before its end, or later when the routine is younger. */
  from: z.string(),
  to: z.string(),
  /** Part of the figure is unknown (turns recorded before turns kept tokens). */
  estimated: z.literal(true).optional(),
});
export type AutomationCostWindow = z.infer<typeof automationCostWindowSchema>;

/** A script routine that replaced a manager job, beside that job: the same units on both sides. */
export const automationCostComparisonSchema = z.object({
  job: z.object({ managerId: z.string(), jobId: z.string() }),
  routine: z.object({ projectId: z.string(), automationId: z.string() }),
  /** When the routine took over. */
  since: z.string(),
  /** The job's agent runs in the 7 days before the routine took over, or the 7 days to its last run before that. */
  agent: automationCostWindowSchema,
  /** The routine's runs in the last 7 days, or since it took over when that is shorter. */
  script: automationCostWindowSchema,
});
export type AutomationCostComparison = z.infer<typeof automationCostComparisonSchema>;

export const automationProposalResponseSchema = z.object({
  proposal: automationConversionProposalSchema.nullable(),
  analysing: z.object({
    runId: z.string(),
    projectId: z.string(),
    startedAt: z.string().optional(),
    branch: z.string().optional(),
    status: z.string().optional(),
    /** 1-based step the converter last reported; absent until it reports one. */
    step: z.number().int().min(1).max(6).optional(),
    tokensUsed: z.number().int().min(0).optional(),
    /** Why a converter that has not started yet is still queued (a usage limit, a full slot). */
    queueWaitReason: queueWaitReasonSchema.optional(),
    /** The agent and model it runs on now: a usage-limit handover moves it to another listed account. */
    runner: z.string().optional(),
    model: z.string().optional(),
  }).nullable(),
  /** About what one converter task costs, once. */
  converterEstimate: z.number().int().min(0),
  /** Set when the id names a manager job. */
  job: z.object({
    managerId: z.string(),
    jobId: z.string(),
    goalId: z.string().nullable(),
    /** The scheduled routine a script or gate apply created in place of the job. */
    replacedBy: z.object({ projectId: z.string(), automationId: z.string() }).optional(),
    /** With `replacedBy`: `cost` is the job's agent-version cost as of the conversion, frozen then. */
    costAsOf: z.string().optional(),
    /** With `costAsOf`: part of that frozen cost is unknown (turns recorded before turns kept tokens). */
    costEstimated: z.literal(true).optional(),
  }).optional(),
  /** A routine that replaced a manager job: that job's agent-version cost per run, for comparison. */
  replacedJob: z.object({
    managerId: z.string(),
    jobId: z.string(),
    tokensPerRun: z.number().int().min(0),
    estimated: z.literal(true).optional(),
  }).optional(),
  /** Set on a replaced job and on the routine that replaced it, while that replacement stands. */
  comparison: automationCostComparisonSchema.optional(),
  scriptFilesStatus: z.array(automationConversionScriptFileStatusSchema),
  cost: automationCostSummarySchema,
  conversion: automationConversionRecordSchema.nullable(),
  stale: z.boolean(),
});
export type AutomationProposalResponse = z.infer<typeof automationProposalResponseSchema>;

/** `POST /automations/:id/convert/start-now`: a queued converter re-routed and started. */
export const automationConverterStartNowResponseSchema = z.object({ started: z.literal(true) });
export type AutomationConverterStartNowResponse = z.infer<typeof automationConverterStartNowResponseSchema>;

export const automationConversionProgressInputSchema = z.object({
  step: z.number().int().min(1).max(6),
});
export type AutomationConversionProgressInput = z.infer<typeof automationConversionProgressInputSchema>;

export const automationConversionProgressResponseSchema = z.object({
  step: z.number().int().min(1).max(6),
});
export type AutomationConversionProgressResponse = z.infer<typeof automationConversionProgressResponseSchema>;

export const automationProposalApplyInputSchema = z.object({
  baseRevision: z.number().int().positive().optional(),
  useGate: z.boolean().optional(),
  applyModel: z.boolean().optional(),
});
export type AutomationProposalApplyInput = z.infer<typeof automationProposalApplyInputSchema>;

/** `GET /automations/:id/proposal/script`: the files a proposal's command runs, and where a try runs it. */
export const automationProposalScriptFileSchema = z.object({
  path: z.string(),
  content: z.string(),
  /** Of the whole file, so a change past the shown 64 KB still counts. */
  sha256: z.string(),
  truncated: z.literal(true).optional(),
  /** Not named in the command: sourced or run by a file it names. */
  calledBy: z.string().optional(),
});
export type AutomationProposalScriptFile = z.infer<typeof automationProposalScriptFileSchema>;

export const automationProposalScriptResponseSchema = z.object({
  command: z.string(),
  /** Where the files were read and where a try runs: the routine's own checkout, or the converter's branch. */
  source: z.enum(['project', 'branch']),
  /** With `source: 'branch'`: the converter task's branch. */
  branch: z.string().optional(),
  /** With `source: 'branch'`: the base the branch's own changes are laid over for a try. */
  base: z.string().optional(),
  /** Where the command runs: the project folder, or a temporary checkout removed after. */
  runsIn: z.enum(['project', 'checkout']),
  /** The project folder, or what the temporary checkout is made from. */
  cwd: z.string(),
  timeoutSec: z.number().int().positive(),
  /** What the proposal sets in the script's environment besides cezar's own `CEZ_*`. */
  env: z.record(z.string(), z.string()),
  files: z.array(automationProposalScriptFileSchema),
  /** The proposal, place and file contents shown; a try sends it back and is refused once it moved. */
  version: z.string(),
});
export type AutomationProposalScriptResponse = z.infer<typeof automationProposalScriptResponseSchema>;

/** `POST /automations/:id/proposal/try`: run the proposal's script once; no agent starts. */
export const automationProposalTryInputSchema = z.object({
  replay: z.boolean().optional(),
  /** `version` from the script view the user read; required, so a try runs only what was shown. */
  version: z.string().min(1).max(200),
});

/** The refusal a try gets when the proposal, its branch or its files moved since the script was shown. */
export const PROPOSAL_SCRIPT_CHANGED = 'The script changed since you opened it. Reload it to read the new version.';

/** Env names a proposal's script may not set: they change how a shell, loader or git starts. */
export function unsafePrepareEnvName(name: string): boolean {
  const upper = name.toUpperCase();
  return UNSAFE_ENV_NAMES.has(upper) || UNSAFE_ENV_PREFIXES.test(upper);
}
/** Shell and loader startup, config and pager lookup, and runtimes that load code from the environment. */
const UNSAFE_ENV_NAMES = new Set([
  'PATH', 'BASH_ENV', 'ENV', 'SHELLOPTS', 'BASHOPTS', 'IFS', 'CDPATH', 'PS4', 'PROMPT_COMMAND', 'ZDOTDIR', 'HOME', 'SHELL',
  'XDG_CONFIG_HOME', 'XDG_CONFIG_DIRS', 'XDG_DATA_HOME', 'PAGER', 'MANPAGER', 'EDITOR', 'VISUAL', 'BROWSER', 'LESSOPEN', 'LESSCLOSE',
  'NODE_OPTIONS', 'NODE_PATH', 'PYTHONHOME', 'PYTHONPATH', 'PYTHONSTARTUP', 'PYTHONINSPECT', 'PYTHONUSERBASE',
  'PERL5OPT', 'PERL5LIB', 'PERLLIB', 'RUBYOPT', 'RUBYLIB', 'GEM_HOME', 'GEM_PATH', 'BUNDLE_GEMFILE',
  'JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'JDK_JAVA_OPTIONS', 'CLASSPATH', 'GCONV_PATH', 'LOCPATH', 'NLSPATH', 'HOSTALIASES',
  'SSH_ASKPASS', 'SUDO_ASKPASS', 'CURL_HOME', 'WGETRC', 'INPUTRC', 'PIP_CONFIG_FILE', 'YARN_RC_FILENAME',
  'RUSTFLAGS', 'CC', 'CXX', 'MAVEN_OPTS', 'GRADLE_OPTS', 'PHPRC', 'PHP_INI_SCAN_DIR', 'LUA_INIT', 'OPENSSL_CONF', 'DOTNET_STARTUP_HOOKS', 'GLIBC_TUNABLES',
  'LUA_PATH', 'LUA_CPATH', 'TCLLIBPATH', 'R_PROFILE', 'R_PROFILE_USER', 'R_ENVIRON', 'R_ENVIRON_USER', 'PYTHONWARNINGS', 'PERL5DB', 'CONFIG_SITE',
]);
const UNSAFE_ENV_PREFIXES = /^(LD_|DYLD_|GIT_|BASH_FUNC_|NPM_CONFIG_|YARN_|PNPM_|PIP_|BUNDLE_|CARGO_|RUSTC|GOFLAGS)/;
export type AutomationProposalTryInput = z.infer<typeof automationProposalTryInputSchema>;

export const automationProposalPutResponseSchema = z.object({
  proposal: automationConversionProposalSchema,
});
export type AutomationProposalPutResponse = z.infer<typeof automationProposalPutResponseSchema>;

export const automationProposalDeleteResponseSchema = z.object({
  deleted: z.literal(true),
});
export type AutomationProposalDeleteResponse = z.infer<typeof automationProposalDeleteResponseSchema>;

export const automationDismissSuggestionResponseSchema = z.object({
  dismissedUntil: z.string(),
});
export type AutomationDismissSuggestionResponse = z.infer<typeof automationDismissSuggestionResponseSchema>;
