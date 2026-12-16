import { z } from 'zod';

/**
 * Prepare scripts (spec `.ai/specs/2026-12-15-automation-prepare-scripts.md`): a scheduled
 * automation may run a shell command before its agent. stdout goes to the agent, stderr to the
 * log, and empty stdout means "nothing to do": no task starts.
 *
 * Node-free on purpose: the cockpit's editor and the server share the defaults, the gate and
 * the labels.
 */

export const PREPARE_TIMEOUT_DEFAULT_SEC = 300;
export const PREPARE_TIMEOUT_MAX_SEC = 3600;
export const PREPARE_TIMEOUT_MIN_SEC = 5;
export const PREPARE_OUTPUT_DEFAULT_KB = 8;
export const PREPARE_OUTPUT_MAX_KB = 20;

/** When the agent starts after the script. `never` is a script-only automation. */
export const PREPARE_AGENT_WHEN = ['output', 'failure', 'always', 'never'] as const;
export const prepareAgentWhenSchema = z.enum(PREPARE_AGENT_WHEN);
export type PrepareAgentWhen = z.infer<typeof prepareAgentWhenSchema>;

/** The editor's words for each `agentWhen`; `always` never fires on "nothing to do". */
export const PREPARE_AGENT_WHEN_LABELS: Record<PrepareAgentWhen, string> = {
  output: 'when it prints something',
  failure: 'only if it fails',
  always: 'when it prints something or fails',
  never: 'never (script only)',
};

/** A repo file the command runs, hashed when the automation was enabled. */
export const preparePinSchema = z.object({
  path: z.string().min(1).max(1_000),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type PreparePin = z.infer<typeof preparePinSchema>;

/** The script and repository snapshot shown by the approval UI. */
export const automationEnableInputSchema = z.object({
  expectedRevision: z.number().int().positive().optional(),
  scriptReview: z.object({
    revision: z.number().int().positive(),
    pins: z.array(preparePinSchema).max(20),
  }).optional(),
});
export type AutomationEnableInput = z.infer<typeof automationEnableInputSchema>;

const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, 'env names are letters, digits and "_"');

/** The editable part of a prepare step. `pins` is server-owned and never read from a request. */
const prepareInputObject = z.object({
  /** Run with `bash -lc` in the project checkout (or a throwaway worktree). */
  run: z.string().trim().min(1).max(4_000),
  cwd: z.enum(['project', 'worktree']).optional(),
  output: z.enum(['text', 'json']).optional(),
  timeoutSec: z.number().int().min(PREPARE_TIMEOUT_MIN_SEC).max(PREPARE_TIMEOUT_MAX_SEC).optional(),
  maxOutputKb: z.number().int().min(1).max(PREPARE_OUTPUT_MAX_KB).optional(),
  /** Plain values only: secrets never go in a definition. */
  env: z.record(envName, z.string().max(4_000)).refine((env) => Object.keys(env).length <= 50, 'at most 50 env entries').optional(),
  agentWhen: prepareAgentWhenSchema.optional(),
});
export type PrepareInput = z.infer<typeof prepareInputObject>;

// Named schema carriers keep Hono's emitted declaration below the TS7056 limit.
// The public types stay inferred from their structural schemas for wire parity.
export interface PrepareInputFields extends PrepareInput {}
export const prepareInputSchema: z.ZodType<PrepareInputFields, PrepareInputFields> = prepareInputObject;

/** `pins`: repo files the command names, pinned when it was last enabled. A changed file pauses it. */
export const automationPrepareSchema = prepareInputObject.extend({
  /** Present after approval, even when the command names no repository files. */
  pins: z.array(preparePinSchema).max(20).optional(),
});
export type AutomationPrepare = z.infer<typeof automationPrepareSchema>;
/** An empty pins array also records approval for a command without named repository files. */
export function scriptNeedsApproval(prepare: AutomationPrepare | undefined, change: AutomationScriptChange | undefined): boolean {
  return !!prepare && (!prepare.pins || !!change);
}
/** The storage half: unknown keys a newer cezar wrote survive a round trip. */
export interface StoredAutomationPrepare extends AutomationPrepare {}
export const automationPrepareStoredSchema: z.ZodType<StoredAutomationPrepare, StoredAutomationPrepare> = automationPrepareSchema.passthrough();

export type PrepareVerdict = 'work' | 'nothing' | 'failed';

/**
 * The gate, the one convention to learn: exit 0 with stdout is work; exit 0 with empty stdout
 * (or JSON `null`, `[]`, `{}`) is nothing to do; anything else failed. JSON that does not parse
 * in JSON mode is a failure too.
 */
export function prepareVerdict(result: { exitCode: number; timedOut?: boolean; stdout: string }, output: 'text' | 'json' = 'text'): PrepareVerdict {
  if (result.timedOut || result.exitCode !== 0) return 'failed';
  const text = result.stdout.trim();
  if (!text) return 'nothing';
  if (output !== 'json') return 'work';
  let value: unknown;
  try { value = JSON.parse(text); } catch { return 'failed'; }
  if (value === null) return 'nothing';
  if (Array.isArray(value)) return value.length ? 'work' : 'nothing';
  if (typeof value === 'object') return Object.keys(value as object).length ? 'work' : 'nothing';
  return 'work';
}

/** Whether the agent starts for a verdict. "Nothing to do" never starts it. */
export function prepareStartsAgent(verdict: PrepareVerdict, when: PrepareAgentWhen = 'output'): boolean {
  if (verdict === 'nothing' || when === 'never') return false;
  if (verdict === 'work') return when === 'output' || when === 'always';
  return when === 'failure' || when === 'always';
}

/** The placeholders a prepare automation's prompt may name, on top of the schedule ones. */
export const PREPARE_PLACEHOLDERS = ['script.output', 'script.exitCode', 'script.summary', 'script.durationSec'] as const;
export const PREPARE_JSON_PLACEHOLDER_RE = /^script\.json\.[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/;

export function isPreparePlaceholder(key: string): boolean {
  return (PREPARE_PLACEHOLDERS as readonly string[]).includes(key) || PREPARE_JSON_PLACEHOLDER_RE.test(key);
}

/** `{{script.json.items.0.url}}`: walk the parsed stdout; `length` of an array is its size. */
export function prepareJsonValue(data: unknown, path: string): string {
  let current: unknown = data;
  for (const key of path.split('.')) {
    if (current === null || current === undefined) return '';
    if (Array.isArray(current) && key === 'length') { current = current.length; continue; }
    current = typeof current === 'object' && Object.hasOwn(current, key) ? (current as Record<string, unknown>)[key] : undefined;
  }
  if (current === undefined || current === null) return '';
  return typeof current === 'object' ? JSON.stringify(current) : String(current);
}

/** The log row's script summary: bounded tails, never the whole output. */
export const automationScriptSummarySchema = z.object({
  verdict: z.enum(['work', 'nothing', 'failed']),
  exitCode: z.number(),
  durationMs: z.number(),
  timedOut: z.boolean().optional(),
  stdoutTail: z.string().optional(),
  stderrTail: z.string().optional(),
  /** Whether the agent was started for this round. */
  agentStarted: z.boolean().optional(),
});
export type AutomationScriptSummary = z.infer<typeof automationScriptSummarySchema>;
export interface StoredAutomationScriptSummary extends AutomationScriptSummary {}
export const automationScriptSummaryStoredSchema: z.ZodType<StoredAutomationScriptSummary, StoredAutomationScriptSummary> = automationScriptSummarySchema;

/** A pinned repo file changed after the automation was enabled: it is paused until re-approved. */
export const automationScriptChangeSchema = z.object({
  path: z.string(),
  approvedSha256: z.string().optional(),
  /** Absent when the file is gone. */
  currentSha256: z.string().optional(),
  at: z.string(),
});
export type AutomationScriptChange = z.infer<typeof automationScriptChangeSchema>;
export interface StoredAutomationScriptChange extends AutomationScriptChange {}
export const automationScriptChangeStoredSchema: z.ZodType<StoredAutomationScriptChange, StoredAutomationScriptChange> = automationScriptChangeSchema;

/** `GET /automations/:id/script` — the repo files the command runs, now, beside their pins. */
export const automationScriptFilesResponseSchema = z.object({
  files: z.array(z.object({
    path: z.string(),
    /** Capped at 64 KB; `truncated` says so. Absent when the file is gone. */
    content: z.string().optional(),
    truncated: z.boolean().optional(),
    sha256: z.string().optional(),
    approvedSha256: z.string().optional(),
    changed: z.boolean(),
  })),
});
export type AutomationScriptFilesResponse = z.infer<typeof automationScriptFilesResponseSchema>;

/** `POST /automations/prepare/try` — run a prepare command now and launch nothing. */
export const prepareTryInputSchema = z.object({
  prepare: prepareInputSchema,
  /** Existing definition whose state and identity the preview should use. */
  automationId: z.string().min(1).max(100).optional(),
  /** The prompt template, rendered with the output when the agent would start. */
  prompt: z.string().max(100_000).optional(),
});
export type PrepareTryInput = z.infer<typeof prepareTryInputSchema>;

export const prepareTryResponseSchema = z.object({
  verdict: z.enum(['work', 'nothing', 'failed']),
  agentStarts: z.boolean(),
  exitCode: z.number(),
  timedOut: z.boolean(),
  durationMs: z.number(),
  stdout: z.string(),
  stderr: z.string(),
  /** The last stderr line: the reason the log shows. */
  summary: z.string().optional(),
  /** The prompt the agent would get; absent when it would not start. */
  prompt: z.string().optional(),
});
export type PrepareTryResponse = z.infer<typeof prepareTryResponseSchema>;
