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

/** Fan-out (spec 2026-12-16-multi-project-automations § 5): tasks per round, default and ceiling. */
export const PREPARE_ITEMS_DEFAULT_PER_ROUND = 5;
export const PREPARE_ITEMS_MAX_PER_ROUND = 25;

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
    /** A routine across projects: the files reviewed in each other covered project (spec 2026-12-16 § 5). */
    pinsByProject: z.record(z.string().min(1).max(200), z.array(preparePinSchema).max(20)).optional(),
  }).optional(),
  /** A routine that starts a task per item: its first round only marks what it finds as seen. On by default. */
  startFromNow: z.boolean().optional(),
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
  /** `items`: the JSON stdout is a list of items, and each new item starts its own task in its
   *  own project (spec 2026-12-16-multi-project-automations § 5). Needs `output: 'json'`. */
  fanOut: z.enum(['items']).optional(),
  /** With `fanOut`: at most this many tasks start per round, across projects; the rest wait. */
  maxItemsPerRound: z.number().int().min(1).max(PREPARE_ITEMS_MAX_PER_ROUND).optional(),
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
  /** A routine across projects: the pins of every covered project but the one that stores it. */
  pinsByProject: z.record(z.string().min(1).max(200), z.array(preparePinSchema).max(20)).optional(),
  /** Server-owned, set by the repo list: `once` runs the script once, in the storing project, with
   *  `CEZ_PROJECTS`, and starts each item in the project it names. Absent: once in each project. */
  runsIn: z.enum(['once']).optional(),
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
/** `{{item.pr}}`, `{{item.vars.package}}`: one fan-out item's own fields. */
export const PREPARE_ITEM_PLACEHOLDER_RE = /^item\.[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/;

export function isPreparePlaceholder(key: string): boolean {
  return (PREPARE_PLACEHOLDERS as readonly string[]).includes(key) || PREPARE_JSON_PLACEHOLDER_RE.test(key) || PREPARE_ITEM_PLACEHOLDER_RE.test(key);
}

/** One fan-out item, as the script printed it, with the key that dedupes it. */
export interface PrepareItem {
  key: string;
  title?: string;
  url?: string;
  pr?: number;
  data: Record<string, unknown>;
}

const ITEM_KEY_MAX = 200;
const ITEMS_MAX = 100;

/**
 * Read a fan-out script's JSON: a list, or `{items: [...]}`; a single object is a one-item list.
 * The key is the item's `key`, else its `url`, else `#<pr>` (or `#<number>`). An item without
 * any of them is dropped: it cannot be deduped, so it would start a task every round.
 */
export function prepareItems(json: unknown): PrepareItem[] {
  const list = Array.isArray(json) ? json
    : json && typeof json === 'object' && Array.isArray((json as { items?: unknown }).items) ? (json as { items: unknown[] }).items
      : json && typeof json === 'object' ? [json] : [];
  const out: PrepareItem[] = [];
  const seen = new Set<string>();
  for (const raw of list.slice(0, ITEMS_MAX)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const data = raw as Record<string, unknown>;
    const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
    const number = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : undefined);
    const pr = number(data.pr) ?? number(data.number);
    const url = text(data.url);
    const key = (text(data.key) ?? (typeof data.key === 'number' ? String(data.key) : undefined) ?? url ?? (pr !== undefined ? `#${pr}` : undefined))?.slice(0, ITEM_KEY_MAX);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const title = text(data.title);
    out.push({ key, ...(title ? { title: title.slice(0, 300) } : {}), ...(url ? { url } : {}), ...(pr !== undefined ? { pr } : {}), data });
  }
  return out;
}

/** One repo of a routine's list, as `CEZ_PROJECTS` gives it to the script (`id` and `repo` only). */
export interface PrepareRepo {
  id: string;
  /** `owner/name` of the PR-target (base) remote, when the project has one. */
  repo?: string;
  /** Its other remotes' `owner/name` (a fork clone's own fork): items naming them belong here too. */
  also?: string[];
  /** The forge hosts its remotes live on: a URL on one of them names a repo. */
  hosts?: string[];
}

/** `owner/name` from `owner/name`, `owner/name.git` or a URL's first two path segments (split, no regex backtracking). */
/** GitLab routes that follow its `/-/` separator; a bare `-` segment elsewhere is just a path. */
const GITLAB_ROUTES = new Set(['merge_requests', 'issues', 'tree', 'blob', 'commit', 'commits', 'pipelines', 'jobs', 'tags', 'releases', 'wikis', 'compare', 'raw', 'work_items', 'milestones', 'snippets']);

const slugOfPath = (value: string): { host?: string; slug: string; rest: string } | undefined => {
  const clean = (part: string) => /^[\w.-]+$/.test(part);
  const scheme = value.indexOf('://');
  if (scheme > 0 && /^[a-z][a-z0-9+.-]*$/i.test(value.slice(0, scheme))) {
    const [authority = '', ...path] = value.slice(scheme + 3).split(/[?#]/, 1)[0]!.split('/');
    // GitLab puts `/-/` after the project path, which may be nested (group/sub/proj): its last two
    // segments are the repo, as `parseRemote` reads a remote. Elsewhere the first two are.
    const dash = path.findIndex((part, index) => part === '-' && GITLAB_ROUTES.has(path[index + 1] ?? ''));
    const project = dash > 0 ? path.slice(0, dash) : path.slice(0, 2);
    const rest = dash > 0 ? path.slice(dash) : path.slice(2);
    const owner = project.length >= 2 ? project[project.length - 2]! : '';
    const repo = (project[project.length - 1] ?? '').replace(/\.git$/, '');
    if (!authority || !clean(owner) || !clean(repo)) return undefined;
    return { host: authority.slice(authority.lastIndexOf('@') + 1).toLowerCase(), slug: `${owner}/${repo}`.toLowerCase(), rest: rest.length ? `/${rest.join('/')}` : '' };
  }
  const parts = value.split('/');
  if (parts.length !== 2 || !clean(parts[0]!) || !clean(parts[1]!)) return undefined;
  return { slug: `${parts[0]}/${parts[1]!.replace(/\.git$/, '')}`.toLowerCase(), rest: '' };
};

/**
 * The project an item names: its `project` id, else its `repo` (`owner/name` or a repo URL), else the
 * `owner/name` in its `url` when that is a forge link (a host one of `repos` lives on, or a pull or
 * issue path). An item naming no repo (a tracker or docs link included) belongs to `fallback`, where
 * the script ran; one naming a repo outside `repos` is undefined: skipped, never started elsewhere.
 */
export function prepareItemProject(item: Pick<PrepareItem, 'url' | 'data'>, repos: readonly PrepareRepo[], fallback?: string): string | undefined {
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const project = text(item.data.project);
  if (project) return repos.find((repo) => repo.id === project)?.id;
  // A main (PR-target) slug wins over any repo's other remotes: a downstream copy tracking another
  // listed project as a second remote must not take that project's items.
  const owns = (slug: string) => repos.find((candidate) => candidate.repo?.toLowerCase() === slug)?.id
    ?? repos.find((candidate) => candidate.also?.some((own) => own.toLowerCase() === slug))?.id;
  const repo = text(item.data.repo);
  if (repo) {
    const named = slugOfPath(repo);
    return named ? owns(named.slug) : repos.find((candidate) => candidate.id === repo)?.id;
  }
  const link = slugOfPath(text(item.url));
  const hosts = new Set(repos.flatMap((candidate) => candidate.hosts ?? []).map((host) => host.toLowerCase()));
  const forge = link?.host && (hosts.has(link.host) || /^\/(?:pull|pulls|issues|merge_requests)\/\d+/.test(link.rest) || /^\/-\/(?:merge_requests|issues)\/\d+/.test(link.rest));
  return forge ? owns(link.slug) : fallback;
}

/**
 * The self-review template (spec § 6): every open, non-draft PR by the signed-in user whose
 * checks all passed, one item each, keyed by its URL. `gh`'s own `--jq`, so no `jq` is needed.
 */
export const SELF_REVIEW_PREPARE_COMMAND = String.raw`gh pr list --author @me --state open --limit 100 --json number,title,url,isDraft,statusCheckRollup --jq '[.[] | select(.isDraft | not) | select([.statusCheckRollup[]? | (.conclusion // .state)] | (length > 0) and all(. == "SUCCESS" or . == "SKIPPED" or . == "NEUTRAL")) | {key: .url, pr: .number, number: .number, url: .url, title: ("Self-review #\(.number): \(.title)")}]'`;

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
const automationScriptFileSchema = z.object({
  path: z.string(),
  /** Capped at 64 KB; `truncated` says so. Absent when the file is gone. */
  content: z.string().optional(),
  truncated: z.boolean().optional(),
  sha256: z.string().optional(),
  approvedSha256: z.string().optional(),
  changed: z.boolean(),
});
export const automationScriptFilesResponseSchema = z.object({
  files: z.array(automationScriptFileSchema),
  /** A routine across projects: the same files in each other covered project, reviewed before approval. */
  projects: z.array(z.object({
    projectId: z.string(),
    files: z.array(automationScriptFileSchema),
    /** The project could not be read (gone, or not registered here); approval is refused until it can. */
    error: z.string().optional(),
  })).optional(),
});
export type AutomationScriptFilesResponse = z.infer<typeof automationScriptFilesResponseSchema>;

/** `POST /automations/prepare/try` — run a prepare command now and launch nothing. */
export const prepareTryInputSchema = z.object({
  prepare: prepareInputSchema,
  /** Existing definition whose state and identity the preview should use. */
  automationId: z.string().min(1).max(100).optional(),
  /** The prompt template, rendered with the output when the agent would start. */
  prompt: z.string().max(100_000).optional(),
  /** Replay mode: run with an earlier occurrence's dates and `CEZ_REPLAY=1`. */
  occurrenceAt: z.string().datetime({ offset: true }).optional(),
  lastRunAt: z.string().datetime({ offset: true }).optional(),
  lastWorkAt: z.string().datetime({ offset: true }).optional(),
  replay: z.boolean().optional(),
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
