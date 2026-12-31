/**
 * `cez automation …` — the CLI a running agent (or a human at a shell) uses to create and manage
 * GitHub automations on a running cockpit (spec `.ai/specs/2026-09-13-automations-from-prompt.md`).
 *
 * A thin HTTP client over the automations family, addressed like `cez task` is: `CEZ_API_URL`
 * (the cockpit) and `CEZ_PROJECT_ID` (which project the run belongs to), both put in every agent's
 * environment by the engine while the cockpit is reachable; a person at a shell sets them by hand.
 * No server: the command says so (`cockpit-address.ts`, worded for whoever is asking) and exits 2.
 * Automations off on the cockpit (`CEZ_AUTOMATIONS` unset): every route answers 409 with
 * the flag's name, which this command relays verbatim and exits 1 — the agent is told to stop and
 * report, never to substitute a cron job or a polling script.
 *
 * The definition travels as JSON (`--file`, `--json`, or stdin) rather than as flags: it has
 * nested filters and a task block, and an agent writes JSON to a file more reliably than it
 * quotes a dozen flags in a shell.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { PREPARE_OUTPUT_MAX_KB, PREPARE_TIMEOUT_MAX_SEC, PREPARE_TIMEOUT_MIN_SEC, type AutomationRunResponse, type PrepareTryResponse } from '@open-mercato/cezar-contract';
import { trackerAutomationOptionsSchema, MAX_AUTOMATION_SCHEDULES, isValidTimeZone, localTimeZone, parseScheduleDate, scheduleFromCron, scheduleLabel, scheduleOccurrencesBetween, scheduleSentence, schedulesOf, scheduleTimingIssue, type AutomationSchedule, type AutomationResponse, type AutomationWriteResponse, type AutomationsResponse, type AutomationsFile, type AutomationImportPreview, type AutomationImportResolutions, type AutomationImportResult, type AutomationReport, type AutomationReportMode } from '@open-mercato/cezar-contract';
import { missingCockpitMessage } from '../cockpit-address.ts';
import { RUNNER_IDS } from '../core/agent-runner.ts';
import { AUTOMATION_SCHEMA_REFERENCE } from './prompts.ts';

/** Scripts a create or update left in the project: the command still runs them from there. */
function notMovedLines(scripts: AutomationWriteResponse['scriptsNotMoved']): string[] {
  return (scripts ?? []).map((script) => `not moved into cezar's scripts: ${script.path} — ${script.reason}`);
}

export interface AutomationCliEnv {
  CEZ_API_URL?: string;
  CEZ_PROJECT_ID?: string;
  /** Set for every agent by the engine; only read to pick who the missing-address message is for. */
  CEZ_TASK_ID?: string;
  /** Set with CEZ_TASK_ID: proves the run to the cockpit (core/run-token.ts). */
  CEZ_RUN_TOKEN?: string;
  /** Set on a manager's turn: `--report-to-manager` reports to it unless `--manager` names another. */
  CEZ_MANAGER_ID?: string;
}

export interface AutomationCliIo {
  fetch: typeof fetch;
  log: (line: string) => void;
  error: (line: string) => void;
  /** Reads `--file`; injectable so the tests never touch the disk. */
  readFile?: (path: string) => Promise<string>;
  /** Writes `export --out`; injectable for the same reason. */
  writeFile?: (path: string, contents: string) => Promise<void>;
  /** Reads the definition from stdin when neither `--file` nor `--json` is given. */
  readStdin?: () => Promise<string>;
  /** The check poll's pause; injectable so the tests do not wait. */
  sleep?: (ms: number) => Promise<void>;
}

const USAGE = `cez automation — create and manage automations (GitHub/Jira/Linear event polls and schedules) on a running cockpit

  cez automation schema                         print the definition shape, bounds and prompt placeholders
  cez automation create [--file <def.json> | --json '<json>'] [--enable]
                                                create one from a JSON definition (stdin when neither flag is given);
                                                paused unless --enable
  cez automation add --name <name> (--cron "<expr>"... [--tz <zone>] | --at "YYYY-MM-DD HH:MM" | --on <event>[,<event>] --every <5m|1h>)
                     [--prompt <text> | --prompt-file <path>] [--workflow <w>] [--runner ${RUNNER_IDS.join('|')}]
                     [--model <m>] [--autonomous | --no-autonomous] [--dispatch [--max-subtasks N] [--review-child]]
                     [--label <l>]... [--author <a>]... [--tag <name>]... [--enable]
                     [--report-to-manager [--manager <id>] [--report-mode post-result|failure-only|none]]
                     [--run "<cmd>" [--json-output] [--cwd project|worktree] [--timeout <sec>] [--env K=V]...
                      [--max-output-kb N] [--agent-when output|failure|always]]
                                                the same, from flags: --cron takes a standard five-field expression
                                                (minute hour day-of-month month day-of-week; L = last day of the month),
                                                repeat it for several schedules (at most 16); runs at most every 5 minutes.
                                                --tz pins an IANA zone (default: the cockpit machine's zone)
                                                --run (schedules only) runs a prepare script first. Its stdout is
                                                {{script.output}} in the prompt. With the default gate, empty output
                                                skips the agent. --run without --prompt runs the script by itself.
                                                A script file under .ai/cezar/ (or a task worktree) moves into
                                                ~/.cezar/scripts and the command is rewritten to run it from there.
  cez automation cron "<expr>"... [--tz <zone>] [--count N]
                                                check expressions without creating anything: prints the sentence the
                                                cockpit shows and the next N runs (default 5); needs no cockpit
  cez automation add --kind tracker --name <name> --on issue.status_changed --to-status <status-id>
                     [--changed-label <label-id>] [--require-label <name>]... [--every 30m] --prompt <text> [--enable]
                                                use this project's configured tracker; only advertised events are accepted
  cez automation update <id> [--file | --json] [--tz <zone> | --clear-tz]
                                                replace the definition's editable keys (name, description, kind,
                                                events, intervalSeconds, filters, schedule, schedules, timeZone, task, prepare);
                                                omitted keys keep their value; an explicit schedule replaces the whole
                                                list; --clear-tz (or "timeZone": null) unpins the zone
                                                and "prepare": null removes the prepare script
  cez automation report <id> [--manager <id>] [--mode post-result|failure-only|none] | --unlink
                                                post each finished run to a manager's chat (no flags: show the link);
                                                create and add take --report-to-manager [--manager <id>] [--report-mode m]
  cez automation check <id> [--execute]         event poll: run the filter now — preview counts matches and launches
                                                nothing, --execute launches a task per match exactly as a poll would
  cez automation run <id>                       schedule: launch it once, now, by hand (paused or not)
  cez automation try (<id> | --run "<cmd>" [--json-output] [--cwd project|worktree] [--timeout <sec>] [--prompt <text>])
                                                run a prepare script now and print its verdict and the prompt the
                                                agent would get; launches nothing
  cez automation list [--json]                  every automation of this project, with state and counts
  cez automation show <id>                      one definition with its runtime state, as JSON
  cez automation enable <id>                    enable it from a current-time baseline (the backlog is never launched)
  cez automation pause <id>                     pause it (the definition and its history stay)
  cez automation delete <id>                    delete it
  cez automation script list | show <path> | history <path> | set <path> --file <f> [--message <m>]
                                                routine scripts in ~/.cezar/scripts/<project>/, kept with git;
                                                a routine runs one with: bash "$CEZ_SCRIPTS_DIR/<project>/<file>"
  cez automation export [<id>…] [--out <file>]  write this project's automations (all, or the ids given) as a
                                                portable file — stdout without --out; no ids, state or history
  cez automation import <file> [--on-conflict skip|rename|replace] [--apply]
                                                preview importing a file (writes nothing); --apply imports it.
                                                Name collisions default to skip; every imported row lands paused`;

const CHECK_POLL_MS = 500;
const CHECK_TIMEOUT_MS = 120_000;

/** The keys `PUT /automations/:id` accepts besides `enabled` and `expectedRevision`. */
const EDITABLE_KEYS = ['name', 'description', 'kind', 'events', 'intervalSeconds', 'filters', 'schedule', 'schedules', 'timeZone', 'trackerTrigger', 'task', 'prepare'] as const;

const PREPARE_FLAGS = {
  run: { type: 'string' }, 'json-output': { type: 'boolean', default: false }, cwd: { type: 'string' }, timeout: { type: 'string' },
  env: { type: 'string', multiple: true }, 'max-output-kb': { type: 'string' }, 'agent-when': { type: 'string' },
} as const;

/** `--run` and its companions as a `prepare` block (spec 2026-12-15-automation-prepare-scripts). */
export function prepareFromFlags(values: {
  run?: string; 'json-output'?: boolean; cwd?: string; timeout?: string; env?: string[]; 'max-output-kb'?: string; 'agent-when'?: string;
}, hasPrompt: boolean): Record<string, unknown> | undefined {
  const companions = values['json-output'] || values.cwd !== undefined || values.timeout !== undefined || values.env?.length || values['max-output-kb'] !== undefined || values['agent-when'] !== undefined;
  if (!values.run?.trim()) {
    if (companions) throw new Error('--json-output, --cwd, --timeout, --env, --max-output-kb and --agent-when go with --run');
    return undefined;
  }
  const prepare: Record<string, unknown> = { run: values.run.trim() };
  if (values['json-output']) prepare.output = 'json';
  if (values.cwd !== undefined) {
    if (values.cwd !== 'project' && values.cwd !== 'worktree') throw new Error('--cwd must be project or worktree');
    prepare.cwd = values.cwd;
  }
  const int = (flag: string, value: string | undefined, min: number, max: number) => {
    if (value === undefined) return undefined;
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${flag} wants a whole number from ${min} to ${max}`);
    return n;
  };
  const timeoutSec = int('--timeout', values.timeout, PREPARE_TIMEOUT_MIN_SEC, PREPARE_TIMEOUT_MAX_SEC);
  if (timeoutSec !== undefined) prepare.timeoutSec = timeoutSec;
  const maxOutputKb = int('--max-output-kb', values['max-output-kb'], 1, PREPARE_OUTPUT_MAX_KB);
  if (maxOutputKb !== undefined) prepare.maxOutputKb = maxOutputKb;
  if (values.env?.length) {
    const env: Record<string, string> = {};
    for (const pair of values.env) {
      const at = pair.indexOf('=');
      if (at <= 0) throw new Error(`--env wants NAME=value, not "${pair}"`);
      env[pair.slice(0, at)] = pair.slice(at + 1);
    }
    prepare.env = env;
  }
  const when = values['agent-when'];
  if (when !== undefined && !(['output', 'failure', 'always'] as string[]).includes(when)) throw new Error('--agent-when must be output, failure or always');
  if (!hasPrompt) {
    if (when !== undefined) throw new Error('--agent-when needs --prompt: it says when the agent starts');
    prepare.agentWhen = 'never';
  } else if (when) prepare.agentWhen = when;
  return prepare;
}

function base(env: AutomationCliEnv): { url: string; scope: string; projectId?: string } | null {
  const url = env.CEZ_API_URL?.replace(/\/+$/, '');
  if (!url) return null;
  const projectId = env.CEZ_PROJECT_ID || undefined;
  const scope = projectId ? `${url}/api/v1/p/${encodeURIComponent(projectId)}` : `${url}/api/v1`;
  return { url, scope, projectId };
}

/** Where the cockpit shows this automation — the link every mutating command prints. */
function pageUrl(api: { url: string; projectId?: string }, id: string): string {
  const prefix = api.projectId ? `${api.url}/p/${encodeURIComponent(api.projectId)}` : api.url;
  return `${prefix}/automations/${encodeURIComponent(id)}`;
}

async function readError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === 'string') return body.error;
  } catch {
    // not JSON
  }
  return `${response.status} ${response.statusText}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

async function readDefinition(
  values: { file?: string; json?: string },
  io: AutomationCliIo,
): Promise<Record<string, unknown>> {
  if (values.file && values.json) throw new Error('give the definition as --file OR --json, not both');
  let raw: string;
  if (values.file) {
    raw = await (io.readFile ?? ((path) => readFile(path, 'utf8')))(values.file);
  } else if (values.json !== undefined) {
    raw = values.json;
  } else {
    raw = await (io.readStdin ?? readStdinText)();
    if (!raw.trim()) throw new Error('no definition given: pass --file <def.json>, --json \'<json>\', or pipe the JSON on stdin');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`the definition is not valid JSON — ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(parsed)) throw new Error('the definition must be a JSON object (see cez automation schema)');
  return parsed;
}

async function readStdinText(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

/** `5m`, `1h`, `300s` or a bare number of seconds. */
export function parseEvery(value: string): number {
  const match = /^(\d+)\s*([smh]?)$/.exec(value.trim());
  if (!match) throw new Error(`--every wants a duration like 5m, 1h or 300s, not "${value}"`);
  const n = Number(match[1]);
  const unit = match[2] || 's';
  return unit === 'h' ? n * 3_600 : unit === 'm' ? n * 60 : n;
}

/** `--at "YYYY-MM-DD HH:MM"` (or `T` between them) as a `once` schedule; `null` when it is not one. */
export function parseAt(value: string): AutomationSchedule | null {
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const [, date, hourText, minuteText] = match as unknown as [string, string, string, string];
  const hour = Number(hourText);
  const minute = Number(minuteText);
  if (hour > 23 || minute > 59 || !parseScheduleDate(date)) return null;
  return { type: 'once', date, hour, minute };
}

/** `failure-only` is the CLI's word for the stored `notify-on-failure`. */
export function parseReportMode(value: string | undefined): AutomationReportMode {
  if (value === undefined || value === 'post-result') return 'post-result';
  if (value === 'failure-only' || value === 'notify-on-failure') return 'notify-on-failure';
  if (value === 'none') return 'none';
  throw new Error(`--report-mode must be post-result, failure-only or none, not "${value}"`);
}

const REPORT_MODE_LABEL: Record<AutomationReportMode, string> = {
  'post-result': 'every result',
  'notify-on-failure': 'failures only',
  none: 'nothing (linked, silent)',
};

export const reportLine = (report: AutomationReport | undefined): string =>
  report ? `reports to manager ${report.managerId}: ${REPORT_MODE_LABEL[report.mode]}` : 'reports to no manager';

/**
 * The `report` a create body carries. A manager's own call (`options.reportTo`) links to itself by
 * default and can never name another manager; anyone else asks with `--report-to-manager`.
 */
export function reportFromFlags(
  values: { 'report-to-manager'?: boolean; 'report-mode'?: string; manager?: string; 'no-report'?: boolean },
  env: AutomationCliEnv,
  reportTo: string | undefined,
  given?: unknown,
): AutomationReport | undefined {
  if (values['no-report']) return undefined;
  const asked = values['report-to-manager'] || values['report-mode'] !== undefined || values.manager !== undefined;
  const fromJson = isRecord(given) ? given : undefined;
  if (!reportTo && !asked && !fromJson) return undefined;
  if (reportTo && values.manager !== undefined && values.manager !== reportTo) throw new Error('a manager links automations to itself only');
  const managerId = reportTo ?? values.manager ?? (typeof fromJson?.managerId === 'string' ? fromJson.managerId : undefined) ?? env.CEZ_MANAGER_ID;
  if (!managerId) throw new Error('--report-to-manager needs a manager: pass --manager <id> (cez manager … sets it for you)');
  const jsonMode = typeof fromJson?.mode === 'string' ? fromJson.mode : undefined;
  return { managerId, mode: parseReportMode(values['report-mode'] ?? jsonMode) };
}

/**
 * `cez automation cron "<expr>"…`: validate expressions and preview them as the cockpit does — the
 * sentence and the next runs — without a cockpit (spec 2026-12-15-cron-schedules).
 */
export function cronPreview(expressions: string[], options: { timeZone?: string; count?: number; now?: number } = {}): { ok: boolean; lines: string[] } {
  if (!expressions.length) return { ok: false, lines: ['cez automation cron: give at least one expression, e.g. cez automation cron "0 9 * * 1-5"'] };
  const timeZone = options.timeZone ?? localTimeZone();
  if (!isValidTimeZone(timeZone)) return { ok: false, lines: [`--tz "${timeZone}" is not a known IANA time zone, e.g. Europe/Warsaw`] };
  const count = options.count ?? 5;
  if (!Number.isInteger(count) || count < 1 || count > 100) return { ok: false, lines: ['--count wants a whole number from 1 to 100'] };
  const schedules: AutomationSchedule[] = [];
  for (const expr of expressions) {
    const result = scheduleFromCron(expr);
    if ('error' in result) return { ok: false, lines: [`"${expr}": ${result.error}`] };
    schedules.push(result.schedule);
  }
  const timing = scheduleTimingIssue({ schedules }, timeZone);
  if (timing) return { ok: false, lines: [timing] };
  const now = options.now ?? Date.now();
  const runs = scheduleOccurrencesBetween({ schedules }, now + 1, now + 9 * 366 * 86_400_000, timeZone, count);
  const format = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return {
    ok: true,
    lines: [
      `${scheduleSentence({ schedules })} (${timeZone})`,
      ...runs.map((at) => `  ${format.format(new Date(at))}`),
    ],
  };
}

const REPORT_FLAGS = {
  'report-to-manager': { type: 'boolean' }, 'report-mode': { type: 'string' }, manager: { type: 'string' }, 'no-report': { type: 'boolean' },
} as const;

/** The `add` flags as the `create` body they stand for. Exported so the tests pin the mapping. */
export function bodyFromAddFlags(values: {
  name?: string; cron?: string | string[]; tz?: string; at?: string; on?: string; every?: string; prompt?: string; kind?: string; 'to-status'?: string[]; 'changed-label'?: string[]; 'require-label'?: string[];
  workflow?: string; runner?: string; model?: string; autonomous?: boolean; 'no-autonomous'?: boolean; tag?: string[];
  dispatch?: boolean; 'max-subtasks'?: string; 'review-child'?: boolean; label?: string[]; author?: string[]; enable?: boolean;
  run?: string; 'json-output'?: boolean; cwd?: string; timeout?: string; env?: string[]; 'max-output-kb'?: string; 'agent-when'?: string;
}, prompt: string): Record<string, unknown> {
  if (!values.name?.trim()) throw new Error('--name is required');
  const hasPrompt = Boolean(prompt.trim());
  const prepare = prepareFromFlags(values, hasPrompt);
  if (!hasPrompt && !prepare) throw new Error('--prompt (or --prompt-file) is required, or --run for a script-only automation');
  const crons = values.cron === undefined ? [] : Array.isArray(values.cron) ? values.cron : [values.cron];
  if (crons.length && values.at !== undefined) throw new Error('give --cron (a recurring schedule) OR --at (one run), not both');
  const timed = crons.length > 0 || values.at !== undefined;
  if (prepare && !timed) throw new Error('--run works with a schedule: give --cron or --at');
  if (timed && values.on) throw new Error(`give --${crons.length ? 'cron' : 'at'} (a schedule) OR --on (a GitHub poll), not both`);
  if (!timed && !values.on) throw new Error('give --cron "<expr>" or --at "<YYYY-MM-DD HH:MM>" for a schedule, or --on <event> for a GitHub poll');
  if (values.tz !== undefined && !timed) throw new Error('--tz applies to --cron and --at only');
  if (values.tz !== undefined && !isValidTimeZone(values.tz)) throw new Error(`--tz "${values.tz}" is not a known IANA time zone, e.g. Europe/Warsaw`);
  if (crons.length > MAX_AUTOMATION_SCHEDULES) throw new Error(`at most ${MAX_AUTOMATION_SCHEDULES} --cron schedules`);
  if (values.kind && !['github', 'schedule', 'tracker'].includes(values.kind)) throw new Error('--kind must be github, schedule or tracker');
  if (values.kind === 'tracker' && (timed || values.label?.length || values.author?.length)) throw new Error('tracker polls use --on and --to-status/--changed-label, not --cron/--at/--label/--author');
  if (values.kind !== 'tracker' && (values['to-status']?.length || values['changed-label']?.length || values['require-label']?.length)) throw new Error('--to-status/--changed-label/--require-label require --kind tracker');
  if (values.kind === 'schedule' && !timed) throw new Error('--kind schedule requires --cron or --at');
  if (values.kind === 'github' && timed) throw new Error('--kind github requires --on');
  const task: Record<string, unknown> = { prompt, worktree: true, autonomous: values['no-autonomous'] ? false : true };
  if (values.workflow) task.workflow = values.workflow;
  if (values.runner) task.runner = values.runner;
  if (values.model) task.model = values.model;
  if (values.tag?.length) task.tags = values.tag.map((name) => ({ name }));
  if (values.dispatch || values['max-subtasks'] !== undefined || values['review-child']) {
    const dispatch: Record<string, unknown> = {};
    if (values['max-subtasks'] !== undefined) {
      const n = Number(values['max-subtasks']);
      if (!Number.isInteger(n) || n < 1) throw new Error('--max-subtasks wants a positive integer');
      dispatch.maxSubtasks = n;
    }
    if (values['review-child']) dispatch.reviewChild = true;
    task.dispatch = dispatch;
  }
  const body: Record<string, unknown> = { name: values.name.trim(), task };
  if (values.at !== undefined) {
    const schedule = parseAt(values.at);
    if (!schedule) throw new Error(`--at "${values.at}" is not a date and time; give "YYYY-MM-DD HH:MM" in the cockpit's time zone (or --tz), e.g. --at "2026-10-05 23:00"`);
    body.kind = 'schedule';
    body.schedule = schedule;
    if (values.tz) body.timeZone = values.tz;
  } else if (crons.length) {
    const schedules = crons.map((expr): AutomationSchedule => {
      const result = scheduleFromCron(expr);
      if ('error' in result) throw new Error(`--cron "${expr}": ${result.error}. Check one with: cez automation cron "<expr>"`);
      return result.schedule;
    });
    const timing = scheduleTimingIssue({ schedules }, values.tz && isValidTimeZone(values.tz) ? values.tz : localTimeZone());
    if (timing) throw new Error(`--cron: ${timing}`);
    body.kind = 'schedule';
    if (schedules.length === 1) body.schedule = schedules[0];
    else body.schedules = schedules;
    if (values.tz) body.timeZone = values.tz;
  } else if (values.kind === 'tracker') {
    body.kind = 'tracker';
    body.trackerTrigger = { access: { version: 1, writes: [] }, events: values.on!.split(',').map(event => event.trim()).filter(Boolean),
      ...(values['to-status']?.length ? { targetStatusIds: values['to-status'] } : {}),
      ...(values['require-label']?.length ? { requiredLabels: values['require-label'] } : {}),
      ...(values['changed-label']?.length ? { changedLabelIds: values['changed-label'] } : {}),
    };
    body.intervalSeconds = values.every ? parseEvery(values.every) : 1800;
    body.filters = { lookbackDays: 7, maxRecords: 25 };
  } else {
    body.kind = 'github';
    body.events = values.on!.split(',').map((event) => event.trim()).filter(Boolean);
    body.intervalSeconds = values.every ? parseEvery(values.every) : 300;
    const filters: Record<string, unknown> = { lookbackDays: 7, maxRecords: 25 };
    if (values.label?.length) filters.anyLabels = values.label;
    if (values.author?.length) filters.authors = values.author;
    body.filters = filters;
  }
  if (prepare) body.prepare = prepare;
  if (values.enable) body.enable = true;
  return body;
}

function shortEvents(events: unknown): string {
  return Array.isArray(events) ? events.map(String).join(',') : '';
}

/**
 * Tracker write grants are the user's explicit decision in the cockpit editor: this CLI (the agent's
 * path) may keep or narrow them, never add one. Not a boundary against a same-user process.
 */
function withTrackerAccess(next: Record<string, unknown>, current?: Record<string, unknown>): void {
  const trigger = next.trackerTrigger as { access?: { writes?: unknown } } | undefined;
  if (!trigger || typeof trigger !== 'object') return;
  const existing = (current?.trackerTrigger as { access?: { version: 1; writes: string[] } } | undefined)?.access;
  if (!trigger.access) {
    // A new definition starts read-only; an edit that restates the trigger keeps its grants.
    if (existing || !current) (trigger as Record<string, unknown>).access = existing ?? { version: 1, writes: [] };
    return;
  }
  const writes = Array.isArray(trigger.access.writes) ? trigger.access.writes : [];
  const added = writes.filter(write => !(existing?.writes ?? []).includes(write as string));
  if (added.length) throw new Error(`tracker write access (${added.join(', ')}) can only be granted in the cockpit's automation editor; create or update it read-only here`);
}

export async function runAutomationCommand(
  args: string[],
  env: AutomationCliEnv = process.env,
  io: AutomationCliIo = { fetch, log: console.log, error: console.error },
  /** A manager's agent (spec 2026-10-31-managers): nothing it writes is ever enabled, and what it
   *  creates reports to it (`reportTo`, its own id). */
  options: { neverEnable?: boolean; reportTo?: string } = {},
): Promise<number> {
  const [command, ...rest] = args;
  if (!command || command === 'help' || command === '--help') {
    io.log(USAGE);
    return command ? 0 : 2;
  }
  if (rest.includes('--help') || rest.includes('-h')) {
    io.log(USAGE);
    return 0;
  }
  // The reference needs no server: an agent reads it before it has anything to send.
  if (command === 'schema') {
    io.log(AUTOMATION_SCHEMA_REFERENCE);
    return 0;
  }
  // Nor does the cron preview: it is the check an agent runs before `add --cron`.
  if (command === 'cron') {
    let parsed;
    try {
      parsed = parseArgs({ args: rest, allowPositionals: true, options: { tz: { type: 'string' }, count: { type: 'string' } } });
    } catch (error) {
      io.error(`cez automation cron: ${error instanceof Error ? error.message : String(error)}`);
      return 2;
    }
    const { values, positionals } = parsed;
    const result = cronPreview(positionals, { timeZone: values.tz, count: values.count === undefined ? undefined : Number(values.count) });
    for (const line of result.lines) (result.ok ? io.log : io.error)(line);
    return result.ok ? 0 : 2;
  }
  const api = base(env);
  if (!api) {
    io.error(missingCockpitMessage({
      command: 'cez automation',
      example: 'cez automation list',
      insideTask: 'this command only works inside a task run by a cockpit with automations on. Do not substitute a cron job, a GitHub Action or a polling script: stop and report that automations are unavailable.',
    }, env));
    return 2;
  }
  // An agent's call says so: the cockpit then refuses to enable a prepare script (spec
  // 2026-12-15-automation-prepare-scripts § Safety). A guard rail for agents, not a boundary.
  const agent = env.CEZ_TASK_ID ? 'task' : env.CEZ_MANAGER_ID || options.neverEnable ? 'manager' : undefined;
  const runId = env.CEZ_TASK_ID?.trim() || undefined;
  const runToken = runId ? env.CEZ_RUN_TOKEN?.trim() || undefined : undefined;
  const json = async (url: string, init?: RequestInit): Promise<Response> =>
    io.fetch(url, { ...init, headers: { 'content-type': 'application/json', ...(agent ? { 'x-cez-agent': agent } : {}), ...(runId ? { 'x-cez-run': runId } : {}), ...(runToken ? { 'x-cez-run-token': runToken } : {}), ...(init?.headers ?? {}) } });
  const sleep = io.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  /** `create` and `add` share one POST and one report; the flags only differ in how the body is built. */
  const createFrom = async (requested: Record<string, unknown>): Promise<number> => {
    const { enable, ...paused } = requested;
    const body = options.neverEnable ? paused : requested;
    const response = await json(`${api.scope}/automations`, { method: 'POST', body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`create refused — ${await readError(response)}`);
    const { automation, scriptsNotMoved } = (await response.json()) as AutomationWriteResponse;
    const schedule = automation.kind === 'schedule' ? ` — ${schedulesOf(automation).map(scheduleLabel).join('; ')}, ${automation.timeZone ? `in ${automation.timeZone}` : "in the cockpit's time zone"}` : '';
    io.log(`created automation ${automation.id} "${automation.name}" — ${automation.enabled ? (automation.kind === 'schedule' ? 'ENABLED, next occurrence armed' : 'ENABLED from a current-time baseline') : 'paused'}${schedule}`);
    if (automation.report) io.log(reportLine(automation.report));
    for (const line of notMovedLines(scriptsNotMoved)) io.log(line);
    io.log(`cockpit: ${pageUrl(api, automation.id)}`);
    if (!automation.enabled) {
      io.log(automation.kind === 'schedule'
        ? `Launch it once now with: cez automation run ${automation.id} — enable it with: cez automation enable ${automation.id}`
        : `Preview its matches with: cez automation check ${automation.id} — then enable it with: cez automation enable ${automation.id}`);
    }
    return 0;
  };

  try {
    switch (command) {
      case 'propose': {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: { file: { type: 'string' }, json: { type: 'string' } },
        });
        const id = positionals[0];
        if (!id) {
          io.error('usage: cez automation propose <id> --file <proposal.json>');
          return 2;
        }
        const payload = await readDefinition(values, io);
        const body = { automationId: id, ...payload };
        const response = await json(`${api.scope}/automations/${encodeURIComponent(id)}/proposal`, {
          method: 'PUT',
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error(`propose refused — ${await readError(response)}`);
        const { proposal } = (await response.json()) as { proposal: { choice: string; summary: string } };
        io.log(`filed ${proposal.choice} proposal for automation ${id}: ${proposal.summary}`);
        return 0;
      }
      case 'progress': {
        const [id, rawStep] = rest;
        const step = Number(rawStep);
        if (!id || !Number.isInteger(step) || step < 1 || step > 6) {
          io.error('usage: cez automation progress <id> <step 1-6>');
          return 2;
        }
        const response = await json(`${api.scope}/automations/${encodeURIComponent(id)}/proposal/progress`, {
          method: 'POST',
          body: JSON.stringify({ step }),
        });
        if (!response.ok) throw new Error(`progress refused — ${await readError(response)}`);
        io.log(`step ${step} of 6`);
        return 0;
      }
      case 'create': {
        const { values } = parseArgs({
          args: rest,
          allowPositionals: false,
          options: { file: { type: 'string' }, json: { type: 'string' }, enable: { type: 'boolean', default: false }, ...REPORT_FLAGS },
        });
        const definition = await readDefinition(values, io);
        // `enabled` is not a body key of POST — a definition is always created paused and
        // `enable: true` is the one-step "create and baseline". A definition that carries it
        // (copied from `show`) would be refused, so it is lifted into the flag's slot.
        const { enabled, report: given, ...body } = definition;
        withTrackerAccess(body);
        const enable = values.enable || enabled === true;
        const report = reportFromFlags(values, env, options.reportTo, given);
        return await createFrom({ ...body, ...(report ? { report } : {}), ...(enable ? { enable: true } : {}) });
      }
      case 'add': {
        const { values } = parseArgs({
          args: rest,
          allowPositionals: false,
          options: {
            kind: { type: 'string' }, 'to-status': { type: 'string', multiple: true }, 'changed-label': { type: 'string', multiple: true }, 'require-label': { type: 'string', multiple: true },
            name: { type: 'string' }, cron: { type: 'string', multiple: true }, tz: { type: 'string' }, at: { type: 'string' }, on: { type: 'string' }, every: { type: 'string' },
            prompt: { type: 'string' }, 'prompt-file': { type: 'string' },
            workflow: { type: 'string' }, runner: { type: 'string' }, model: { type: 'string' },
            autonomous: { type: 'boolean', default: false }, 'no-autonomous': { type: 'boolean', default: false },
            dispatch: { type: 'boolean', default: false }, 'max-subtasks': { type: 'string' }, 'review-child': { type: 'boolean', default: false },
            label: { type: 'string', multiple: true }, author: { type: 'string', multiple: true },
            tag: { type: 'string', multiple: true },
            enable: { type: 'boolean', default: false },
            ...REPORT_FLAGS,
            ...PREPARE_FLAGS,
          },
        });
        if (values.prompt && values['prompt-file']) {
          io.error('cez automation: give the prompt as --prompt OR --prompt-file, not both');
          return 2;
        }
        const prompt = values['prompt-file']
          ? await (io.readFile ?? ((path) => readFile(path, 'utf8')))(values['prompt-file'])
          : (values.prompt ?? '');
        let body: Record<string, unknown>;
        try {
          body = bodyFromAddFlags(values, prompt);
          const report = reportFromFlags(values, env, options.reportTo);
          if (report) body.report = report;
        } catch (error) {
          // A flag the command cannot express is a usage error (exit 2), not a refusal (exit 1):
          // the agent should reach for the JSON form, not stop and report.
          io.error(`cez automation: ${error instanceof Error ? error.message : String(error)}`);
          return 2;
        }
        if (body.kind === 'tracker') {
          const response = await json(`${api.scope}/tracker/automation-options`);
          if (!response.ok) throw new Error(`tracker setup unavailable — ${await readError(response)}`);
          const options = trackerAutomationOptionsSchema.parse(await response.json());
          if (!options.available) throw new Error(`${options.reason} Configure the project's Issue tracker in Settings.`);
          body.trackerTrigger = { ...(body.trackerTrigger as Record<string, unknown>), association: options.association };
        }
        return await createFrom(body);
      }
      case 'report': {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: { manager: { type: 'string' }, mode: { type: 'string' }, unlink: { type: 'boolean', default: false }, json: { type: 'boolean', default: false } },
        });
        const id = positionals[0];
        if (!id) throw new Error('an automation id is required: cez automation report <id> [--mode post-result|failure-only|none] [--unlink]');
        const current = await io.fetch(`${api.scope}/automations/${encodeURIComponent(id)}`);
        if (!current.ok) throw new Error(`could not read automation ${id} — ${await readError(current)}`);
        const { automation } = (await current.json()) as AutomationResponse;
        if (values.unlink && (values.mode !== undefined || values.manager !== undefined)) throw new Error('--unlink takes no --mode or --manager');
        let report: AutomationReport | null | undefined;
        if (values.unlink) {
          report = null;
        } else if (values.mode !== undefined || values.manager !== undefined) {
          if (options.reportTo && values.manager !== undefined && values.manager !== options.reportTo) throw new Error('a manager links automations to itself only');
          const managerId = options.reportTo ?? values.manager ?? automation.report?.managerId ?? env.CEZ_MANAGER_ID;
          if (!managerId) throw new Error('no manager to report to: pass --manager <id>');
          report = { managerId, mode: values.mode !== undefined ? parseReportMode(values.mode) : automation.report?.mode ?? 'post-result' };
        }
        let shown = automation;
        if (report !== undefined) {
          const response = await json(`${api.scope}/automations/${encodeURIComponent(id)}/report`, { method: 'PUT', body: JSON.stringify({ report }) });
          if (!response.ok) throw new Error(`report refused — ${await readError(response)}`);
          shown = ((await response.json()) as AutomationResponse).automation;
        }
        if (values.json) {
          io.log(JSON.stringify({ id: shown.id, report: shown.report ?? null }, null, 2));
          return 0;
        }
        io.log(`automation ${shown.id} "${shown.name}" ${reportLine(shown.report)}`);
        io.log(`cockpit: ${pageUrl(api, shown.id)}`);
        return 0;
      }
      case 'run': {
        const id = rest[0];
        if (!id) throw new Error('an automation id is required: cez automation run <id>');
        const response = await json(`${api.scope}/automations/${encodeURIComponent(id)}/run`, { method: 'POST' });
        if (!response.ok) throw new Error(`run refused — ${await readError(response)}`);
        const reply = (await response.json()) as AutomationRunResponse;
        const runId = 'runId' in reply ? reply.runId : undefined;
        io.log(runId
          ? `started automation ${id} by hand — task ${runId} is queued; the definition's schedule and enabled state are unchanged`
          : `started automation ${id} by hand — its prepare script is running; the log shows whether an agent started`);
        io.log(`cockpit: ${pageUrl(api, id)}`);
        return 0;
      }
      case 'try': {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: { ...PREPARE_FLAGS, prompt: { type: 'string' } },
        });
        let prepare: Record<string, unknown> | undefined;
        let prompt = values.prompt;
        if (positionals[0]) {
          const response = await json(`${api.scope}/automations/${encodeURIComponent(positionals[0])}`);
          if (!response.ok) throw new Error(`no such automation — ${await readError(response)}`);
          const { automation } = (await response.json()) as AutomationResponse;
          if (!automation.prepare) throw new Error(`${automation.id} has no prepare script`);
          const { pins: _pins, pinsByProject: _byProject, ...rest } = automation.prepare;
          prepare = rest;
          prompt ??= automation.task.prompt;
        } else {
          prepare = prepareFromFlags(values, Boolean(prompt?.trim()));
          if (!prepare) throw new Error('give an automation id or --run "<cmd>"');
        }
        const response = await json(`${api.scope}/automations/prepare/try`, { method: 'POST', body: JSON.stringify({
          prepare, ...(prompt ? { prompt } : {}), ...(positionals[0] ? { automationId: positionals[0] } : {}),
        }) });
        if (!response.ok) throw new Error(`try refused — ${await readError(response)}`);
        const result = (await response.json()) as PrepareTryResponse;
        const verdict = result.verdict === 'work' ? 'work found' : result.verdict === 'nothing' ? 'nothing to do' : `failed (exit ${result.exitCode}${result.timedOut ? ', timed out' : ''})`;
        io.log(`${verdict} in ${(result.durationMs / 1000).toFixed(1)} s — ${result.agentStarts ? 'the agent would start' : 'no agent would start'}${result.summary ? `: ${result.summary}` : ''}`);
        if (result.stdout.trim()) io.log(`\nstdout:\n${result.stdout.trim()}`);
        if (result.verdict === 'failed' && result.stderr.trim()) io.log(`\nstderr:\n${result.stderr.trim()}`);
        if (result.prompt) io.log(`\nprompt the agent would get:\n${result.prompt}`);
        return 0;
      }
      case 'update': {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: { file: { type: 'string' }, json: { type: 'string' }, tz: { type: 'string' }, 'clear-tz': { type: 'boolean', default: false } },
        });
        const id = positionals[0];
        if (!id) throw new Error('an automation id is required: cez automation update <id> --file <def.json>');
        if (values.tz !== undefined && values['clear-tz']) throw new Error('give --tz <zone> OR --clear-tz, not both');
        if (values.tz !== undefined && !isValidTimeZone(values.tz)) throw new Error(`--tz "${values.tz}" is not a known IANA time zone, e.g. Europe/Warsaw`);
        // A zone-only change needs no definition file.
        const zoneOnly = (values.tz !== undefined || values['clear-tz']) && values.file === undefined && values.json === undefined;
        const patch = zoneOnly ? {} : await readDefinition(values, io);
        if (values.tz !== undefined) patch.timeZone = values.tz;
        // `"timeZone": null` in the file, or --clear-tz, unpins: back on the cockpit machine's clock.
        const clearZone = values['clear-tz'] || patch.timeZone === null;
        if (patch.timeZone === null) delete patch.timeZone;
        const current = await json(`${api.scope}/automations/${encodeURIComponent(id)}`);
        if (!current.ok) throw new Error(`could not read automation ${id} — ${await readError(current)}`);
        const { automation } = (await current.json()) as { automation: Record<string, unknown> };
        const body: Record<string, unknown> = {};
        for (const key of EDITABLE_KEYS) {
          const value = key in patch ? patch[key] : automation[key];
          if (value !== undefined) body[key] = value;
        }
        // #1818: timing explicitly supplied by this patch replaces inherited timing. A prompt-only
        // partial update retains the entire union, while a legacy --file with schedule replaces it.
        if ('schedule' in patch && !('schedules' in patch)) delete body.schedules;
        if ('schedules' in patch && !('schedule' in patch)) delete body.schedule;
        if (clearZone) delete body.timeZone;
        // `"prepare": null` removes the script; the stored pins are the cockpit's, never sent back.
        if (body.prepare === null) delete body.prepare;
        else if (isRecord(body.prepare)) { const { pins: _pins, pinsByProject: _byProject, ...rest } = body.prepare; body.prepare = rest; }
        // A PUT restates `enabled` (an edit may not silently pause a running automation) and
        // echoes the revision it read, so a concurrent edit in the cockpit is a 409, not a clobber.
        withTrackerAccess(body, automation);
        body.enabled = options.neverEnable ? false : 'enabled' in patch ? patch.enabled : automation.enabled;
        body.expectedRevision = automation.revision;
        const response = await json(`${api.scope}/automations/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) });
        if (!response.ok) throw new Error(`update refused — ${await readError(response)}`);
        const updated = (await response.json()) as AutomationWriteResponse;
        io.log(`updated automation ${updated.automation.id} "${updated.automation.name}" (revision ${updated.automation.revision}, ${updated.automation.enabled ? 'enabled' : 'paused'})`);
        for (const line of notMovedLines(updated.scriptsNotMoved)) io.log(line);
        io.log(`cockpit: ${pageUrl(api, updated.automation.id)}`);
        return 0;
      }
      case 'check': {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: { execute: { type: 'boolean', default: false } },
        });
        const id = positionals[0];
        if (!id) throw new Error('an automation id is required: cez automation check <id>');
        const mode = values.execute ? 'execute' : 'preview';
        const queued = await json(`${api.scope}/automations/${encodeURIComponent(id)}/check`, { method: 'POST', body: JSON.stringify({ mode }) });
        if (!queued.ok) throw new Error(`check refused — ${await readError(queued)}`);
        const { checkId } = (await queued.json()) as { checkId: string };
        // The check runs in the server's background; its record is workspace-level (keyed by the
        // unguessable id the project route handed back), so it is polled off the plain API root.
        const deadline = Date.now() + CHECK_TIMEOUT_MS;
        for (;;) {
          const response = await io.fetch(`${api.url}/api/v1/automation-checks/${encodeURIComponent(checkId)}`);
          if (!response.ok) throw new Error(`could not read check ${checkId} — ${await readError(response)}`);
          const check = (await response.json()) as { status: string; matches?: number; truncated?: boolean; error?: string };
          if (check.status === 'complete') {
            const matches = check.matches ?? 0;
            io.log(
              mode === 'preview'
                ? `preview: ${matches} match${matches === 1 ? '' : 'es'} right now${check.truncated ? ' (truncated at the filter\'s maxRecords)' : ''} — nothing was launched`
                : `execute: ${matches} match${matches === 1 ? '' : 'es'}${check.truncated ? ' (truncated at the filter\'s maxRecords)' : ''} — a task was launched per new match; see the automation's log in the cockpit`,
            );
            io.log(`cockpit: ${pageUrl(api, id)}`);
            return 0;
          }
          if (check.status === 'error') throw new Error(`check failed — ${check.error ?? 'unknown error'}`);
          if (Date.now() > deadline) throw new Error(`check ${checkId} did not finish within ${CHECK_TIMEOUT_MS / 1000}s; it may still be running — read the automation's log in the cockpit`);
          await sleep(CHECK_POLL_MS);
        }
      }
      case 'list': {
        const { values } = parseArgs({ args: rest, options: { json: { type: 'boolean', default: false } } });
        const response = await io.fetch(`${api.scope}/automations`);
        if (!response.ok) throw new Error(`could not list automations — ${await readError(response)}`);
        const data = (await response.json()) as AutomationsResponse;
        if (values.json) {
          io.log(JSON.stringify(data.automations, null, 2));
          return 0;
        }
        if (!data.available) io.log(`GitHub is not available to this cockpit${data.reason ? ` — ${data.reason}` : ''}; GitHub polls will not run until it is (schedules still do).`);
        if (data.automations.length === 0) {
          io.log('no automations in this project');
          return 0;
        }
        for (const item of data.automations) {
          const nextAt = item.nextRunAt ?? item.state?.nextCheckAt;
          const next = item.enabled && nextAt ? `  next ${nextAt}` : '';
          const trigger = item.kind === 'schedule' && item.schedule
            ? schedulesOf(item).map(scheduleLabel).join('; ')
            : item.kind === 'tracker'
              ? `${item.trackerTrigger?.association.kind ?? 'tracker'} every ${item.intervalSeconds ?? 1800}s  ${item.trackerTrigger ? shortEvents(item.trackerTrigger.events) : 'select an event to complete setup'}`
              : `every ${item.intervalSeconds ?? 300}s  ${shortEvents(item.events)}`;
          io.log(`${item.id}  ${item.enabled ? 'enabled' : 'paused '}  ${trigger}  launched ${item.counts.launched}, duplicates ${item.counts.duplicates}, errors ${item.counts.errors}${next}  ${item.name}${item.report ? `  (${reportLine(item.report)})` : ''}`);
        }
        return 0;
      }
      case 'show': {
        const id = rest[0];
        if (!id) throw new Error('an automation id is required: cez automation show <id>');
        const response = await io.fetch(`${api.scope}/automations/${encodeURIComponent(id)}`);
        if (!response.ok) throw new Error(`could not read automation ${id} — ${await readError(response)}`);
        io.log(JSON.stringify(await response.json(), null, 2));
        return 0;
      }
      case 'enable':
      case 'pause': {
        const id = rest[0];
        if (!id) throw new Error(`an automation id is required: cez automation ${command} <id>`);
        const response = await json(`${api.scope}/automations/${encodeURIComponent(id)}/${command}`, { method: 'POST' });
        if (!response.ok) throw new Error(`${command} refused — ${await readError(response)}`);
        const { automation } = (await response.json()) as { automation: { id: string; name: string } };
        io.log(
          command === 'enable'
            ? `enabled automation ${automation.id} "${automation.name}" from a current-time baseline — existing pull requests and issues are not launched`
            : `paused automation ${automation.id} "${automation.name}"`,
        );
        io.log(`cockpit: ${pageUrl(api, automation.id)}`);
        return 0;
      }
      // The routine scripts store: `~/.cezar/scripts/<project>/<file>`, versioned with git.
      case 'script': {
        const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { file: { type: 'string' }, message: { type: 'string' } } });
        const [sub, path] = positionals;
        if (sub === 'list' || sub === undefined) {
          const response = await json(`${api.scope}/routine-scripts`);
          if (!response.ok) throw new Error(`could not list scripts — ${await readError(response)}`);
          const body = (await response.json()) as { dir: string; files: Array<{ path: string; routines: Array<{ name: string }> }> };
          io.log(`scripts folder: ${body.dir}`);
          for (const file of body.files) io.log(`${file.path}${file.routines.length ? `  runs for ${file.routines.map((r) => r.name).join(', ')}` : ''}`);
          io.log(`A routine runs a stored script with: bash "$CEZ_SCRIPTS_DIR/<project>/<file>"`);
          return 0;
        }
        if (!path) throw new Error(`a script path is required: cez automation script ${sub} <project>/<file>`);
        if (sub === 'show') {
          const response = await json(`${api.scope}/routine-scripts/file?path=${encodeURIComponent(path)}`);
          if (!response.ok) throw new Error(`could not read ${path} — ${await readError(response)}`);
          io.log(((await response.json()) as { content: string }).content);
          return 0;
        }
        if (sub === 'history') {
          const response = await json(`${api.scope}/routine-scripts/history?path=${encodeURIComponent(path)}`);
          if (!response.ok) throw new Error(`could not read the history of ${path} — ${await readError(response)}`);
          for (const c of ((await response.json()) as { commits: Array<{ sha: string; at: string; message: string; author: { label: string } }> }).commits) {
            io.log(`${c.sha.slice(0, 7)}  ${c.at.slice(0, 16).replace('T', ' ')}  ${c.author.label}  ${c.message}`);
          }
          return 0;
        }
        if (sub === 'set') {
          if (!values.file) throw new Error('the new content is required: cez automation script set <project>/<file> --file <local file>');
          const content = await readFile(values.file, 'utf8');
          const response = await json(`${api.scope}/routine-scripts/file`, { method: 'PUT', body: JSON.stringify({ path, content, ...(values.message ? { message: values.message } : {}) }) });
          if (!response.ok) throw new Error(`could not save ${path} — ${await readError(response)}`);
          io.log(`saved ${path}${agent ? ' — routines that run it wait for approval in the cockpit' : ''}`);
          return 0;
        }
        throw new Error('use: cez automation script list | show <path> | history <path> | set <path> --file <f> [--message <m>]');
      }
      case 'delete': {
        const id = rest[0];
        if (!id) throw new Error('an automation id is required: cez automation delete <id>');
        const response = await io.fetch(`${api.scope}/automations/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (!response.ok) throw new Error(`delete refused — ${await readError(response)}`);
        io.log(`deleted automation ${id}`);
        return 0;
      }
      case 'export': {
        const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { out: { type: 'string' } } });
        const query = positionals.length ? `?ids=${encodeURIComponent(positionals.join(','))}` : '';
        const response = await io.fetch(`${api.scope}/automations/export${query}`);
        if (!response.ok) throw new Error(`export refused — ${await readError(response)}`);
        const file = (await response.json()) as AutomationsFile;
        const text = `${JSON.stringify(file, null, 2)}\n`;
        if (!values.out) {
          io.log(text.trimEnd());
          return 0;
        }
        await (io.writeFile ?? ((path, contents) => writeFile(path, contents, 'utf8')))(values.out, text);
        io.error(`exported ${file.automations.length} automation${file.automations.length === 1 ? '' : 's'} to ${values.out}`);
        return 0;
      }
      case 'import': {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: { 'on-conflict': { type: 'string', default: 'skip' }, apply: { type: 'boolean', default: false } },
        });
        const path = positionals[0];
        if (!path) throw new Error('a file is required: cez automation import <file> [--apply]');
        const onConflict = values['on-conflict'];
        if (onConflict !== 'skip' && onConflict !== 'rename' && onConflict !== 'replace') {
          io.error('cez automation: --on-conflict must be skip, rename or replace');
          return 2;
        }
        let file: unknown;
        try { file = JSON.parse(await (io.readFile ?? ((p) => readFile(p, 'utf8')))(path)); }
        catch (error) { throw new Error(`${path} is not valid JSON — ${error instanceof Error ? error.message : String(error)}`); }
        const preview = async (resolutions: AutomationImportResolutions) => {
          const response = await json(`${api.scope}/automations/import/preview`, { method: 'POST', body: JSON.stringify({ file, resolutions }) });
          if (!response.ok) throw new Error(`import refused — ${await readError(response)}`);
          return (await response.json()) as AutomationImportPreview;
        };
        // One preview finds the collisions; the chosen policy is then applied to exactly those rows.
        const first = await preview({});
        const resolutions: AutomationImportResolutions = {};
        // Replace needs an existing automation; a row colliding only with an earlier row of the file is renamed.
        if (onConflict !== 'skip') {
          for (const row of first.rows) {
            if (row.collision) resolutions[String(row.index)] = { action: onConflict === 'replace' && !row.collision.id ? 'rename' : onConflict };
          }
        }
        const plan = Object.keys(resolutions).length ? await preview(resolutions) : first;
        for (const row of plan.rows) {
          const landed = row.action === 'rename' ? ` as "${row.newName}"` : row.action === 'replace' ? ` (replaces and pauses ${row.target})` : '';
          const notes = [...row.issues.map((issue) => `blocked: ${issue}`), ...row.warnings, ...(row.runsCommands ? ['runs shell commands'] : [])];
          io.log(`${row.action.padEnd(7)}  ${row.name}${landed}${notes.length ? `  — ${notes.join('; ')}` : ''}`);
        }
        const blocked = plan.rows.filter((row) => row.action !== 'skip' && row.issues.length);
        if (!values.apply) {
          io.log(blocked.length
            ? `preview only — nothing was written. ${blocked.length} row${blocked.length === 1 ? ' is' : 's are'} blocked; import it in the cockpit to resolve them`
            : 'preview only — nothing was written. Re-run with --apply to import (every row lands paused)');
          return 0;
        }
        if (blocked.length) throw new Error(`${blocked.length} row${blocked.length === 1 ? ' is' : 's are'} blocked; nothing was imported`);
        const response = await json(`${api.scope}/automations/import`, { method: 'POST', body: JSON.stringify({ file, resolutions, planDigest: plan.planDigest }) });
        if (!response.ok) throw new Error(`import refused — ${await readError(response)}`);
        const result = (await response.json()) as AutomationImportResult;
        io.log(`imported ${result.created.length} new, replaced ${result.replaced.length}, skipped ${result.skipped} — every imported automation is paused`);
        return 0;
      }
      default:
        io.error(`cez automation: unknown command "${command}"\n\n${USAGE}`);
        return 2;
    }
  } catch (error) {
    io.error(`cez automation: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
