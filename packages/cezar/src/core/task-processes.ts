/**
 * Processes a task leaves running after it settles (#1411). Every agent is spawned with
 * `CEZ_TASK_ID` in its environment and every descendant inherits it — re-parented, `setsid`ed and
 * double-forked ones included — so the marker finds what a process-tree walk misses, and never a
 * user's own shell in the worktree. Only processes tagged with this cezar's home, and started by
 * this process, its restart predecessor or a dead one, are stopped (`ownedByThisInstance`): a
 * second instance on copied task data must never kill the real one's agents. Untagged processes
 * (an older cezar) need a verified self-update handoff and a wholly orphaned task tree.
 *
 * Linux reads `/proc/<pid>/environ`; macOS parses `ps -E`; anything else finds nothing. Every
 * failure degrades to "found nothing" — this must never affect a run.
 */

import { execFile } from './process-launch.ts';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { readdir, readFile, readlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { cezarHomeDir } from '../paths.ts';
import { processStarts } from '../runtime/process-identity.ts';
import { trialMode } from '../trial.ts';

const MARKER = 'CEZ_TASK_ID';
/** Which cezar home started the process: a second instance (a benchmark, a preview on copied
 *  data) shares task ids with the real one, never its home. A hash, so `ps -E` parses it. */
const HOME_TAG = 'CEZ_HOME_ID';
/** The pid and OS start token of the cezar process that started it; alive with that same start
 *  means another cezar still owns it, a different start means the pid was reused. */
const INSTANCE_PID_TAG = 'CEZ_INSTANCE_PID';
const INSTANCE_START_TAG = 'CEZ_INSTANCE_START';
const SCAN_BATCH = 64;
/** All four tags in one variable whose name does not start with `CEZ_`: scripts that drop every
 *  inherited `CEZ_*` (a nested sandbox cockpit) otherwise leave untagged dev servers behind. */
const SURVIVOR_TAG = 'CEZAR_TASK_TAG';

export interface TaskProcess {
  pid: number;
  /** The `CEZ_TASK_ID` the process was started with. */
  taskId: string;
  /** argv joined with spaces, capped — for the run's lifecycle note only. */
  command: string;
  /** `CEZ_HOME_ID`; absent on a process an older cezar started. */
  homeId?: string;
  /** `CEZ_INSTANCE_PID`: the starting cezar's pid. */
  instancePid?: number;
  /** `CEZ_INSTANCE_START`: that cezar's start token (`processStarts`). */
  instanceStart?: string;
  /** Parent pid, when the listing knows it. */
  ppid?: number;
  /** Working directory, read before the stop when the caller asked for it (`withCwd`). */
  cwd?: string;
}

/** This cezar's home tag: a short hash of its resolved `cezarHomeDir()`, symlinks followed. */
export function ownHomeId(env: NodeJS.ProcessEnv = process.env): string {
  const home = resolve(cezarHomeDir(env));
  let real = home;
  try {
    real = realpathSync.native(home);
  } catch {
    // not created yet: the plain path is all there is to tag
  }
  return createHash('sha256').update(real).digest('hex').slice(0, 16);
}

let ownStart: string | undefined;
let ownStartPending: Promise<void> | undefined;

/** Learn the start token before spawning any task processes on platforms that reap them. */
export async function primeInstanceTag(): Promise<void> {
  if (ownStart === undefined && (process.platform === 'linux' || process.platform === 'darwin')) {
    ownStartPending ??= processStarts([process.pid])
      .then((starts) => { ownStart = starts.get(process.pid); })
      .catch(() => undefined)
      .finally(() => { ownStartPending = undefined; });
    await ownStartPending;
  }
}

/** The tags every agent process gets beside `CEZ_TASK_ID`, so only its own cezar reaps it. */
export function taskProcessTags(env: NodeJS.ProcessEnv = process.env, taskId?: string): Record<string, string> {
  const homeId = ownHomeId(env);
  return {
    [HOME_TAG]: homeId,
    [INSTANCE_PID_TAG]: String(process.pid),
    [INSTANCE_START_TAG]: ownStart ?? '',
    ...(taskId ? { [SURVIVOR_TAG]: [taskId, homeId, process.pid, ownStart ?? ''].join(',') } : {}),
  };
}

export interface RestartPredecessor {
  pid: number;
  start: string;
}

/**
 * Consume the reexec marker before launching subprocesses. Only the actual parent can hand off
 * ownership, and its start token fences later probes against a reused pid. The parent exits 300 ms
 * after spawning us (restart.ts), often before the module graph has loaded: an orphan adopted by
 * pid 1 whose marker pid is free takes that as the handoff, with no start token left to fence.
 * Under the desktop supervisor (`CEZ_SUPERVISOR_PID` is our parent) the marker names the sidecar
 * it reaped before relaunching us, so a free marker pid is the same verified handoff.
 */
export async function takeRestartPredecessor(
  env: NodeJS.ProcessEnv = process.env,
  parentPid: number = process.ppid,
): Promise<RestartPredecessor | undefined> {
  const pid = Number(env.CEZ_RESTARTED_FROM);
  delete env.CEZ_RESTARTED_FROM;
  if (process.platform !== 'linux' && process.platform !== 'darwin') return undefined;
  const supervisor = Number(env.CEZ_SUPERVISOR_PID);
  const adopted = parentPid === 1 || (Number.isInteger(supervisor) && supervisor > 1 && parentPid === supervisor);
  if (!Number.isInteger(pid) || pid <= 1 || (pid !== parentPid && !adopted)) return undefined;
  const starts = await processStarts([pid]).catch(() => undefined);
  if (!starts) return undefined;
  const start = starts.get(pid);
  if (pid === parentPid) {
    // Exited during the probe: nothing left to fence, and `ownedByThisInstance` refuses a reused pid.
    if (process.ppid !== pid) return { pid, start: '' };
    return start !== undefined ? { pid, start } : undefined;
  }
  return start === undefined ? { pid, start: '' } : undefined;
}

let handoff: Promise<RestartPredecessor | undefined> | undefined;

/** index.ts only: the one handoff this process took, shared by every project's recovery. */
export function setRestartHandoff(predecessor: Promise<RestartPredecessor | undefined>): void {
  handoff = predecessor;
}

export function restartHandoff(): Promise<RestartPredecessor | undefined> {
  return handoff ?? Promise.resolve(undefined);
}

export interface OwnershipOptions {
  homeId?: string;
  /** Recovery only: the verified cezar this process replaced (`takeRestartPredecessor`). */
  predecessor?: RestartPredecessor;
  /**
   * Boot only: live task ids whose UNTAGGED processes (a cezar older than the tags) may be stopped
   * — when a verified predecessor handed over the store and the whole task tree is orphaned.
   */
  legacyTaskIds?: Set<string>;
  /** Injection seam: `processStarts`. */
  starts?: (pids: number[]) => Promise<Map<number, string>>;
}

/**
 * Which listed processes are this cezar's to stop: same home, and started by this process, its
 * restart predecessor, or a cezar that is gone (absent, or its pid now has another start). An
 * unverifiable liveness probe owns nothing: a wrong guess kills another cezar's agent.
 */
export async function ownedByThisInstance(
  procs: TaskProcess[],
  opts: OwnershipOptions = {},
): Promise<(p: TaskProcess) => boolean> {
  const homeId = opts.homeId ?? ownHomeId();
  const others = [...new Set(procs.flatMap((p) =>
    p.homeId === homeId && p.instancePid !== undefined && p.instancePid !== process.pid
      ? [p.instancePid] : []))];
  if (opts.predecessor && !others.includes(opts.predecessor.pid)) others.push(opts.predecessor.pid);
  let starts: Map<number, string> | undefined = new Map();
  if (others.length > 0) starts = await (opts.starts ?? processStarts)(others).catch(() => undefined);
  const predecessor = opts.predecessor;
  const predecessorStart = predecessor && starts?.get(predecessor.pid);
  const exitingPid = predecessor && predecessorStart === predecessor.start ? predecessor.pid : undefined;
  const storeHandedOff = starts && predecessor && (predecessorStart === undefined || exitingPid !== undefined);
  const orphanedLegacy = legacyOrphanTasks(procs, storeHandedOff ? opts.legacyTaskIds : undefined, exitingPid);
  return (p) => {
    if (p.homeId === undefined && p.instancePid === undefined && p.instanceStart === undefined) return orphanedLegacy.has(p.taskId);
    if (p.homeId !== homeId || p.instancePid === undefined) return false;
    if (p.instancePid === process.pid || p.instancePid === exitingPid) return true;
    if (!starts) return false;
    const start = starts.get(p.instancePid);
    if (start === undefined) return true;
    return p.instanceStart !== undefined && start !== p.instanceStart;
  };
}

/**
 * Legacy task ids whose whole process tree is orphaned: every process of the task, tagged or not,
 * has pid 1 (or the exiting restart predecessor) or another process of the same task as its parent.
 * A process still hanging off a live non-task parent (a running older cezar) keeps the task out.
 */
function legacyOrphanTasks(
  procs: TaskProcess[],
  candidates: Set<string> | undefined,
  predecessorPid: number | undefined,
): Set<string> {
  const out = new Set<string>();
  if (!candidates?.size) return out;
  const byTask = new Map<string, TaskProcess[]>();
  for (const p of procs) {
    if (!candidates.has(p.taskId)) continue;
    const task = byTask.get(p.taskId) ?? [];
    task.push(p);
    byTask.set(p.taskId, task);
  }
  for (const [taskId, task] of byTask) {
    const pids = new Set(task.map((p) => p.pid));
    if (task.every(({ ppid }) => ppid !== undefined && (ppid === 1 || ppid === predecessorPid || pids.has(ppid)))) out.add(taskId);
  }
  return out;
}

/** Off only for the exact value `0`, like every other `CEZ_*` kill switch. Always off in a trial:
 *  its copied runs share task ids with the real cockpit's live processes. */
export function taskProcessReapEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CEZ_TASK_PROCESS_REAP !== '0' && !trialMode(env);
}

/** The `CEZ_TASK_ID` value in a NUL-separated `/proc/<pid>/environ` blob, else the survivor tag's. */
export function taskIdFromEnviron(environ: string): string | undefined {
  return envValue(environ, MARKER) ?? survivor(envValue(environ, SURVIVOR_TAG)).taskId;
}

/** Split `CEZAR_TASK_TAG=<taskId>,<homeId>,<pid>,<start>`. */
function survivor(value: string | undefined): { taskId?: string; get: (key: string) => string | undefined } {
  const [taskId, homeId, pid, ...start] = (value ?? '').split(',');
  const byKey: Record<string, string | undefined> = { [HOME_TAG]: homeId, [INSTANCE_PID_TAG]: pid, [INSTANCE_START_TAG]: start.join(',') };
  return { ...(taskId ? { taskId } : {}), get: (key) => byKey[key] || undefined };
}

/** Tags from the `CEZ_*` variables, falling back to the survivor tag when they were scrubbed. */
function withSurvivor(get: (key: string) => string | undefined): (key: string) => string | undefined {
  if (get(MARKER)) return get;
  const fallback = survivor(get(SURVIVOR_TAG)).get;
  return (key) => get(key) ?? fallback(key);
}

function envValue(environ: string, key: string): string | undefined {
  for (const entry of environ.split('\0')) {
    if (entry.startsWith(`${key}=`)) return entry.slice(key.length + 1) || undefined;
  }
  return undefined;
}

/** The home and instance tags of a process environment (`/proc` blob or `ps -E` text). */
function tagsOf(get: (key: string) => string | undefined): Pick<TaskProcess, 'homeId' | 'instancePid' | 'instanceStart'> {
  const homeId = get(HOME_TAG);
  const instancePid = Number(get(INSTANCE_PID_TAG));
  const instanceStart = get(INSTANCE_START_TAG);
  return {
    ...(homeId ? { homeId } : {}),
    ...(Number.isInteger(instancePid) && instancePid > 0 ? { instancePid } : {}),
    ...(instanceStart ? { instanceStart } : {}),
  };
}

/** The LAST `KEY=value` in a `ps -E` row: the environment follows the command line, which may
 *  spell the same key itself (`bash -c 'CEZ_TASK_ID=x …'`). */
function lastPsValue(row: string, key: string): string | undefined {
  let last: string | undefined;
  for (const m of row.matchAll(new RegExp(`(?:^|\\s)${key}=(\\S+)`, 'g'))) {
    if (m[1]) last = m[1];
  }
  return last;
}

/** The ppid field of `/proc/<pid>/stat`; the comm field may hold spaces and parens, so read after the LAST `)`. */
export function ppidFromStat(stat: string): number | undefined {
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const ppid = Number(fields[1]);
  return Number.isInteger(ppid) ? ppid : undefined;
}

/** Parse `ps -axwwE -o pid=,ppid=,command=` (macOS appends the environment to the command). */
export function parsePsEnvOutput(text: string): { procs: TaskProcess[]; parents: Map<number, number> } {
  const procs: TaskProcess[] = [];
  const parents = new Map<number, number>();
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    parents.set(pid, Number(match[2]));
    const rest = match[3] ?? '';
    const marker = lastPsValue(rest, MARKER) ?? survivor(lastPsValue(rest, SURVIVOR_TAG)).taskId;
    if (!marker) continue;
    const tags = tagsOf(withSurvivor((key) => lastPsValue(rest, key)));
    procs.push({ pid, taskId: marker, command: '', ...tags, ppid: Number(match[2]) });
  }
  return { procs, parents };
}

// Bounded quantifiers and a capped input (`capCommand`): a long argv must not backtrack quadratically.
const SECRET_NAME = '[\\w.-]{0,64}(?:key|token|secret|passw(?:or)?d|pwd|credential|auth|cookie|session)[\\w.-]{0,64}';
/** Where a name starts: argv spaces, shell separators, quotes, or a query string's `?`/`&`. */
const NAME_START = `(^|[\\s;&|?'"])`;
/** A quoted value whole (it may hold spaces), else an unquoted run; a lone quote still opens one. */
const VALUE = `("[^"]{0,1024}"|'[^']{0,1024}'|['"]?[^\\s;&|'"]{1,1024})`;
/** Keep the value's quotes so the note still reads as the shell line it came from. */
const masked = (value: string): string => {
  const quote = /^["']/.exec(value)?.[0] ?? '';
  return `${quote}[redacted]${quote && value.length > 1 && value.endsWith(quote) ? quote : ''}`;
};
/** `NAME=value` whose name looks secret: an argv may carry one itself. */
const SECRET_ASSIGNMENT = new RegExp(`${NAME_START}(-{0,2}${SECRET_NAME})=${VALUE}`, 'gi');
/** `--name value`: the secret word must END the flag, and `--no-…` is a switch, so `--author Bot`,
 *  `--session-store redis` and the positional after `--no-auth` stay readable. */
const SECRET_FLAG = new RegExp(
  `${NAME_START}(?!--?no-)(--?[\\w.-]{0,64}(?:key|token|secret|passw(?:or)?d|pwd|credential|auth|cookie))\\s{1,8}(?!-)${VALUE}`,
  'gi',
);
/** `Authorization: Bearer …` / `Cookie: a=1; b=2` header values (`curl -H …`). */
const SECRET_AUTH_HEADER = /\b((?:proxy-)?authorization)\s{0,8}:\s{0,8}(?:(bearer|basic|token|digest)\s{1,8})?[^\s'"]{1,1024}/gi;
/** Each further pair must be `name=value`, so shell text after a `;` is not swallowed. */
const SECRET_COOKIE_HEADER = /\b((?:set-)?cookie)\s{0,8}:\s{0,8}[^\s;'"]{1,1024}(?:;\s{0,4}[^\s;'"=]{1,256}=[^\s;'"]{0,1024}){0,32}/gi;
/** Any other header whose name looks secret (`X-Api-Key: …`); the two above keep their own rule. */
const SECRET_HEADER = new RegExp(
  `(?<![\\w.-])(?!(?:proxy-)?authorization\\b|(?:set-)?cookie\\b)(${SECRET_NAME})\\s{0,8}:\\s{0,8}${VALUE}`,
  'gi',
);
/** `scheme://user:password@host`. */
const SECRET_URL_USERINFO = /\b([a-z][\w+.-]{0,31}:\/\/)[^\s/@:'"]{1,256}:[^\s/@'"]{1,256}@/gi;
/** `curl -u user:password` / `--user user:password`. */
const SECRET_USER_FLAG = /(^|\s)(-u|--user)\s{1,8}([^\s:'"-][^\s:'"]{0,255}):[^\s'"]{1,1024}/g;

/**
 * Mask common secret-looking forms in a command line before it is noted anywhere. A best-effort
 * safety net on top of the argv-only listing, not a guarantee that no secret can pass.
 */
export function redactCommand(command: string): string {
  return command
    .replace(SECRET_ASSIGNMENT, (_m, start: string, name: string, value: string) => `${start}${name}=${masked(value)}`)
    .replace(SECRET_FLAG, (_m, start: string, name: string, value: string) => `${start}${name} ${masked(value)}`)
    .replace(SECRET_AUTH_HEADER, (_m, name: string, scheme?: string) => `${name}: ${scheme ? `${scheme} ` : ''}[redacted]`)
    .replace(SECRET_COOKIE_HEADER, '$1: [redacted]')
    .replace(SECRET_HEADER, '$1: [redacted]')
    .replace(SECRET_URL_USERINFO, '$1[redacted]@')
    .replace(SECRET_USER_FLAG, '$1$2 $3:[redacted]');
}

/** How much of a command line is ever handed to `redactCommand`: the rest cannot reach a note. */
export const MAX_REDACT_INPUT = 4096;

/** The command as noted in a timeline: capped input, masked, then cut to 120 characters. */
export function capCommand(command: string, redact: (input: string) => string = redactCommand): string {
  const trimmed = redact(command.trim().slice(0, MAX_REDACT_INPUT));
  return trimmed.length > 120 ? `${trimmed.slice(0, 119)}…` : trimmed;
}

/** cezar itself and every ancestor — never signalled, whatever they inherited (a nested cezar). */
function excludedPids(parents: (pid: number) => number | undefined): Set<number> {
  const out = new Set<number>();
  let pid: number | undefined = process.pid;
  while (pid !== undefined && pid > 1 && !out.has(pid)) {
    out.add(pid);
    pid = parents(pid);
  }
  return out;
}

async function listLinux(): Promise<TaskProcess[]> {
  let entries: string[];
  try {
    entries = await readdir('/proc');
  } catch {
    return [];
  }
  const found: TaskProcess[] = [];
  const pids = entries.filter((name) => /^\d+$/.test(name));
  // Batched: one open per process at once could hit EMFILE on a busy host and miss processes.
  for (let i = 0; i < pids.length; i += SCAN_BATCH) {
    await Promise.all(
      pids.slice(i, i + SCAN_BATCH).map(async (name) => {
        try {
          // Another user's environ is unreadable (EACCES) — exactly the processes that are not ours.
          const environ = await readFile(`/proc/${name}/environ`, 'utf8');
          const taskId = taskIdFromEnviron(environ);
          if (!taskId) return;
          const cmdline = await readFile(`/proc/${name}/cmdline`, 'utf8').catch(() => '');
          const stat = await readFile(`/proc/${name}/stat`, 'utf8').catch(() => '');
          const ppid = stat ? ppidFromStat(stat) : undefined;
          found.push({
            pid: Number(name),
            taskId,
            command: capCommand(cmdline.split('\0').join(' ')),
            ...tagsOf(withSurvivor((key) => envValue(environ, key))),
            ...(ppid !== undefined ? { ppid } : {}),
          });
        } catch {
          // exited mid-scan, or not ours
        }
      }),
    );
  }
  const parents = new Map<number, number | undefined>();
  let pid: number | undefined = process.pid;
  while (pid !== undefined && pid > 1 && !parents.has(pid)) {
    const stat: string = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
    const ppid: number | undefined = stat ? ppidFromStat(stat) : undefined;
    parents.set(pid, ppid);
    pid = ppid;
  }
  const excluded = excludedPids((p) => parents.get(p));
  return found.filter((p) => !excluded.has(p.pid));
}

function darwinPs(args: string[]): Promise<string> {
  return new Promise((resolve) => {
    // A pinned locale and zone keep `lstart` comparable between the two listings.
    const env = { ...process.env, LC_ALL: 'C', TZ: 'UTC' };
    execFile('/bin/ps', args, { env, maxBuffer: 64 * 1024 * 1024, timeout: 5_000 }, (err, stdout) => {
      resolve(err ? '' : stdout);
    });
  });
}

const LSTART = String.raw`\w{3}\s+\w{3}\s+\d{1,2}\s+\d\d:\d\d:\d\d\s+\d{4}`;

/** Drop the `lstart` column that follows `lead` numeric columns of a `ps` listing, keyed by pid. */
export function splitPsStarts(text: string, lead: number): { text: string; starts: Map<number, string> } {
  const row = new RegExp(String.raw`^(\s*(\d+)\s+${String.raw`\d+\s+`.repeat(lead - 1)})(${LSTART}) (.*)$`);
  const starts = new Map<number, string>();
  const lines = text.split('\n').map((line) => {
    const match = row.exec(line);
    if (!match) return line;
    starts.set(Number(match[2]), match[3]!.replace(/\s+/g, ' '));
    return `${match[1]}${match[4]}`;
  });
  return { text: lines.join('\n'), starts };
}

/** Argv-only commands from `ps -axww -o pid=,lstart=,command=`, kept only for the process the
 *  environment listing saw: a pid reused between the two snapshots has another start. */
export function fencedDarwinCommands(envStarts: Map<number, string>, argvListing: string): Map<number, string> {
  const { text, starts } = splitPsStarts(argvListing, 1);
  const commands = new Map<number, string>();
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    const pid = Number(match?.[1]);
    const start = starts.get(pid);
    if (match?.[2] && start !== undefined && start === envStarts.get(pid)) commands.set(pid, capCommand(match[2]));
  }
  return commands;
}

async function listDarwin(): Promise<TaskProcess[]> {
  const listing = splitPsStarts(await darwinPs(['-axwwE', '-o', 'pid=,ppid=,lstart=,command=']), 2);
  const { procs, parents } = parsePsEnvOutput(listing.text);
  const excluded = excludedPids((pid) => parents.get(pid));
  const found = procs.filter(({ pid }) => !excluded.has(pid));
  if (found.length === 0) return found;
  // The environment listing has no reliable argv boundary. Only argv-only output can reach a note.
  const commands = fencedDarwinCommands(listing.starts, await darwinPs(['-axww', '-o', 'pid=,lstart=,command=']));
  return found.map((p) => ({ ...p, command: commands.get(p.pid) ?? '' }));
}

/** Every live process carrying a `CEZ_TASK_ID`, cezar's own ancestry excluded. Never throws. */
export async function listTaskProcesses(): Promise<TaskProcess[]> {
  try {
    if (process.platform === 'linux') return await listLinux();
    if (process.platform === 'darwin') return await listDarwin();
  } catch {
    // degrade to nothing
  }
  return [];
}

/** One row of the whole process table: parent and argv (capped, masked). */
export interface ProcessRow {
  ppid: number;
  command: string;
}

async function tableLinux(): Promise<Map<number, ProcessRow>> {
  const table = new Map<number, ProcessRow>();
  const pids = (await readdir('/proc').catch(() => [] as string[])).filter((name) => /^\d+$/.test(name));
  for (let i = 0; i < pids.length; i += SCAN_BATCH) {
    await Promise.all(pids.slice(i, i + SCAN_BATCH).map(async (name) => {
      const stat = await readFile(`/proc/${name}/stat`, 'utf8').catch(() => '');
      const ppid = stat ? ppidFromStat(stat) : undefined;
      if (ppid === undefined) return;
      const cmdline = await readFile(`/proc/${name}/cmdline`, 'utf8').catch(() => '');
      table.set(Number(name), { ppid, command: capCommand(cmdline.split('\0').join(' ')) });
    }));
  }
  return table;
}

/** Parse `ps -axww -o pid=,ppid=,command=` (argv only, no environment). */
export function parsePsTable(text: string): Map<number, ProcessRow> {
  const table = new Map<number, ProcessRow>();
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s?(.*)$/.exec(line);
    if (match) table.set(Number(match[1]), { ppid: Number(match[2]), command: capCommand(match[3] ?? '') });
  }
  return table;
}

/** Every process's parent, for the descendant sweep. Never throws; empty when unknown. */
export async function listProcessTable(): Promise<Map<number, ProcessRow>> {
  try {
    if (process.platform === 'linux') return await tableLinux();
    if (process.platform === 'darwin') return parsePsTable(await darwinPs(['-axww', '-o', 'pid=,ppid=,command=']));
  } catch {
    // degrade to nothing
  }
  return new Map();
}

/**
 * Untagged descendants of the processes being stopped: a child that scrubbed its environment
 * (`env -i`, some daemons and browsers) has no marker, but it is still part of the task's tree.
 * Each untagged process is attributed to its NEAREST tagged ancestor, and swept only when that
 * ancestor is one of `targets` — a nested cezar's agent (another home) keeps its own children.
 */
export function untaggedDescendants(
  targets: TaskProcess[],
  tagged: Set<number>,
  table: Map<number, ProcessRow>,
): TaskProcess[] {
  const byPid = new Map(targets.map((p) => [p.pid, p]));
  if (byPid.size === 0 || table.size === 0) return [];
  const excluded = excludedPids((pid) => table.get(pid)?.ppid);
  const out: TaskProcess[] = [];
  for (const [pid, row] of table) {
    if (tagged.has(pid) || excluded.has(pid)) continue;
    let up: number | undefined = row.ppid;
    for (let depth = 0; up !== undefined && up > 1 && depth < 64; depth++) {
      if (tagged.has(up)) break;
      up = table.get(up)?.ppid;
    }
    const owner = up !== undefined ? byPid.get(up) : undefined;
    if (owner) out.push({ pid, taskId: owner.taskId, command: row.command, ppid: row.ppid });
  }
  return out;
}

export interface ReapOptions {
  /** Which task ids (and, for the orphan sweep, which processes) to reap. */
  match: (taskId: string, proc: TaskProcess) => boolean;
  /** Re-asked before each signal; false aborts (the task became live again). */
  stillSettled?: (taskId: string) => boolean;
  /** Who this cezar is, for `ownedByThisInstance`: only its own processes are ever signalled. */
  ownership?: OwnershipOptions;
  /** SIGTERM → SIGKILL grace. */
  killGraceMs?: number;
  /** Injection seams for tests. */
  list?: () => Promise<TaskProcess[]>;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  /** The whole process table, for untagged descendants; defaults to none when `list` is injected. */
  table?: () => Promise<Map<number, ProcessRow>>;
  /** Start tokens fencing a descendant's SIGKILL against a reused pid (`processStarts`). */
  starts?: (pids: number[]) => Promise<Map<number, string>>;
  /** Narrow the owned candidates further (the idle stop keeps the live agent session's own tree). */
  select?: (owned: TaskProcess[], all: TaskProcess[], table: Map<number, ProcessRow>) => TaskProcess[] | Promise<TaskProcess[]>;
  /** Read each target's working directory before stopping it (`TaskProcess.cwd`). */
  withCwd?: boolean;
  cwdOf?: (pids: number[]) => Promise<Map<number, string>>;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });

/**
 * SIGTERM every matching process and its untagged descendants, wait, then SIGKILL whatever is
 * left. Tagged processes are re-listed before each pass and descendants are fenced by start token,
 * so a reused pid is never signalled. Returns the processes that were signalled. Never throws.
 */
export async function reapTaskProcesses(opts: ReapOptions): Promise<TaskProcess[]> {
  const list = opts.list ?? listTaskProcesses;
  const kill = opts.kill ?? ((pid: number, signal: NodeJS.Signals) => process.kill(pid, signal));
  const table = opts.table ?? (opts.list ? async () => new Map<number, ProcessRow>() : listProcessTable);
  const startsOf = opts.starts ?? processStarts;
  const settled = opts.stillSettled ?? (() => true);
  const ownership = { homeId: ownHomeId(), ...opts.ownership };
  let tagged = new Set<number>();
  let snapshot: Map<number, ProcessRow> | undefined;
  const tableOnce = async (): Promise<Map<number, ProcessRow>> =>
    (snapshot ??= await table().catch(() => new Map<number, ProcessRow>()));
  const pick = async (first: boolean): Promise<TaskProcess[]> => {
    const all = await list().catch(() => [] as TaskProcess[]);
    tagged = new Set(all.map((p) => p.pid));
    const candidates = all.filter((p) => opts.match(p.taskId, p) && settled(p.taskId));
    if (candidates.length === 0) return [];
    // The whole listing, not just the candidates: a legacy task's tree is judged as a whole.
    const owns = await ownedByThisInstance(all, ownership).catch(() => () => false);
    const owned = candidates.filter(owns);
    return first && opts.select && owned.length > 0 ? await opts.select(owned, all, await tableOnce()) : owned;
  };
  // Read BEFORE the SIGTERM: once a parent dies its children re-parent and the link is gone.
  const descendantsOf = async (targets: TaskProcess[]): Promise<{ procs: TaskProcess[]; starts: Map<number, string> }> => {
    const procs = untaggedDescendants(targets, tagged, await tableOnce());
    if (procs.length === 0) return { procs, starts: new Map() };
    const starts = await startsOf(procs.map((p) => p.pid)).catch(() => undefined);
    // Without a start token a SIGKILL could not be fenced against pid reuse: leave them alone.
    return starts ? { procs: procs.filter((p) => starts.has(p.pid)), starts } : { procs: [], starts: new Map() };
  };
  // Re-asked per process right at the signal: a turn that started during the listing aborts.
  const signal = (procs: TaskProcess[], sig: NodeJS.Signals): TaskProcess[] =>
    procs.filter((p) => {
      if (!settled(p.taskId)) return false;
      try {
        kill(p.pid, sig);
        return true;
      } catch {
        return false; // already gone, or not ours to signal
      }
    });

  let targets = await pick(true);
  if (targets.length === 0) return [];
  const descendants = await descendantsOf(targets);
  if (opts.withCwd) {
    const cwds = await (opts.cwdOf ?? processCwds)(targets.map((p) => p.pid)).catch(() => new Map<number, string>());
    targets = targets.map((p) => (cwds.has(p.pid) ? { ...p, cwd: cwds.get(p.pid) } : p));
  }
  const terminated = signal(targets, 'SIGTERM');
  const termedDescendants = signal(descendants.procs, 'SIGTERM');
  if (terminated.length === 0 && termedDescendants.length === 0) return [];
  await sleep(opts.killGraceMs ?? 3_000);
  const termed = new Set(terminated.map((p) => `${p.pid}:${p.taskId}`));
  signal((await pick(false)).filter((p) => termed.has(`${p.pid}:${p.taskId}`)), 'SIGKILL');
  const survivors = termedDescendants.filter((p) => settled(p.taskId));
  if (survivors.length > 0) {
    const now = await startsOf(survivors.map((p) => p.pid)).catch(() => new Map<number, string>());
    signal(survivors.filter((p) => now.get(p.pid) === descendants.starts.get(p.pid)), 'SIGKILL');
  }
  return [...terminated, ...termedDescendants];
}

/** The ids of runs a `runs.json` holds that still own a session or will get one (queued/running/
 *  a waiting session that was not idle-closed). `undefined` when the file exists but cannot be read. */
export function liveRunIdsIn(dataDir: string): Set<string> | undefined {
  const file = join(dataDir, 'runs.json');
  if (!existsSync(file)) return new Set();
  try {
    const rows: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(rows)) return undefined;
    const live = new Set<string>();
    for (const row of rows as Array<{ id?: unknown; status?: unknown; idleClosedAt?: unknown }>) {
      if (typeof row?.id !== 'string') continue;
      const parked = row.status === 'waiting' && row.idleClosedAt !== undefined;
      if (['queued', 'running', 'waiting'].includes(String(row.status)) && !parked) live.add(row.id);
    }
    return live;
  } catch {
    return undefined;
  }
}

export interface OrphanSweepOptions {
  /** Every registered project's data dir (`<root>/.ai/cezar`), the boot project's included. */
  dataDirs: string[];
  /** Live run ids already known in memory (the boot project's store, fresher than its file). */
  liveTaskIds?: Iterable<string>;
  /** The verified cezar this process replaced, so its exiting agents count as orphaned too. */
  predecessor?: RestartPredecessor;
  /** Injection seams, passed through to `reapTaskProcesses`. */
  reap?: Partial<Pick<ReapOptions, 'list' | 'kill' | 'table' | 'starts' | 'killGraceMs' | 'ownership'>>;
}

/**
 * Boot: stop processes a previous cezar on THIS home left behind for a task that is no longer
 * live in any registered project — deleted, settled, or in a project nobody opens (a project's
 * own `recover` only sees its own store, and only once it is opened). A live run's leftovers stay
 * for its project's `recover`, which notes them and resumes the run. Never touches this process's
 * own agents, an untagged (older cezar) process, or another live instance's. Refuses to guess when
 * any project's run list is unreadable. Never throws.
 */
export async function reapOrphanTaskProcesses(opts: OrphanSweepOptions): Promise<TaskProcess[]> {
  if (!taskProcessReapEnabled()) return [];
  const live = new Set<string>(opts.liveTaskIds ?? []);
  for (const dir of new Set(opts.dataDirs)) {
    const ids = liveRunIdsIn(dir);
    if (!ids) return [];
    for (const id of ids) live.add(id);
  }
  return reapTaskProcesses({
    ...opts.reap,
    match: (taskId, p) => !live.has(taskId) && p.homeId !== undefined && p.instancePid !== process.pid,
    ownership: { ...(opts.predecessor ? { predecessor: opts.predecessor } : {}), ...opts.reap?.ownership },
  }).catch(() => []);
}

/** Dev servers, watchers and browsers: what an idle task may lose and restart on demand. Matched
 *  on the argv as `ps` shows it, so an executable token, not a path that merely mentions one. */
const IDLE_LEFTOVER: RegExp[] = [
  /(?:^|[\s/])(?:vite|vite\.js)(?:\s+(?:dev|serve|preview))?(?:\s|$)/,
  /(?:^|[\s/])(?:next|nuxt|nuxi|astro|remix|wrangler|turbo|svelte-kit)\s+(?:dev|start|preview)\b/,
  /\b(?:webpack-dev-server|webpack\s+serve|start-storybook|storybook\s+dev|ng\s+serve|react-scripts\s+start|http-server|live-server|browser-sync)\b/,
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|preview|storybook|watch)(?:\s|$|:)/,
  /\bpython[\d.]*\s+-m\s+http\.server\b|\b(?:uvicorn|gunicorn)\b|\bflask\s+run\b|\bmanage\.py\s+runserver\b|\brails\s+s(?:erver)?\b/,
  /\bcez(?:ar)?(?:\.[cm]?[jt]s)?\s+serve\b/,
  // Watchers.
  /\s--watch(?:[=\s]|$)|\b(?:nodemon|chokidar|watchexec)\b|\b(?:tsc|tsup)\b.*\s-w(?:\s|$)|\b(?:tsx|vitest|jest|cargo|turbo)\s+watch\b/,
  // Browsers (headless or not) and their drivers.
  /\b(?:chrome|chromium|headless_shell|chromedriver|firefox|geckodriver|msedge|webkit|agent-browser)\b/i,
];

export function isIdleLeftoverCommand(command: string): boolean {
  return command !== '' && IDLE_LEFTOVER.some((re) => re.test(command));
}

export interface IdleLeftoverOptions {
  /** The live agent session's own process: never stopped, nor its ancestors. */
  sessionPid?: number;
  /** Also stop processes outside the session's tree whatever they run (a `nohup`ed server). */
  orphans: boolean;
}

/**
 * The idle stop's selection (`ReapOptions.select`): a process whose own command, or an ancestor's
 * below the session, looks like a dev server, watcher or browser; with `orphans`, anything no
 * longer under the session. An MCP server and its subtree belong to the session and stay.
 */
export function selectIdleLeftovers(
  owned: TaskProcess[],
  all: TaskProcess[],
  table: Map<number, ProcessRow>,
  opts: IdleLeftoverOptions,
): TaskProcess[] {
  const tagged = new Map(all.map((p) => [p.pid, p]));
  const parent = (pid: number): number | undefined => table.get(pid)?.ppid ?? tagged.get(pid)?.ppid;
  const command = (pid: number): string => tagged.get(pid)?.command || table.get(pid)?.command || '';
  const session = opts.sessionPid;
  const above = new Set<number>();
  for (let pid = session !== undefined ? parent(session) : undefined, d = 0; pid !== undefined && pid > 1 && d < 64; d++) {
    above.add(pid);
    pid = parent(pid);
  }
  return owned.filter((p) => {
    if (p.pid === session || above.has(p.pid)) return false;
    const path: string[] = [];
    let inSession = false;
    for (let pid: number | undefined = p.pid, d = 0; pid !== undefined && pid > 1 && d < 64; d++) {
      if (pid === session) { inSession = true; break; }
      path.push(command(pid));
      pid = parent(pid);
    }
    if (path.some((c) => /mcp/i.test(c))) return false;
    if (path.some(isIdleLeftoverCommand)) return true;
    return opts.orphans && session !== undefined && !inSession;
  });
}

export interface TaskTcp {
  /** Loopback/any-address TCP ports each task pid listens on. */
  listening: Map<number, number[]>;
  /** Ports among those with an established client connection from OUTSIDE the task's tree. */
  viewed: Set<number>;
}

/** One task tree's listening ports and who is connected to them. Never throws; unknown platform → nothing. */
export async function taskTcp(pids: number[]): Promise<TaskTcp> {
  const out: TaskTcp = { listening: new Map(), viewed: new Set() };
  if (pids.length === 0) return out;
  try {
    if (process.platform === 'linux') return await taskTcpLinux(pids);
    if (process.platform === 'darwin') return await taskTcpDarwin(pids);
  } catch {
    // degrade to "nothing is listening"
  }
  return out;
}

const lsof = (args: string[]): Promise<string> =>
  new Promise((resolve) => {
    execFile('/usr/sbin/lsof', args, { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 },
      (_err, stdout) => resolve(typeof stdout === 'string' ? stdout : ''));
  });

/** `lsof -F pn` records: `[pid, name]` pairs. */
function lsofNames(text: string): Array<[number, string]> {
  const out: Array<[number, string]> = [];
  let pid: number | undefined;
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid !== undefined) out.push([pid, line.slice(1)]);
  }
  return out;
}

const portAfterColon = (address: string): number => Number(address.slice(address.lastIndexOf(':') + 1));

async function taskTcpDarwin(pids: number[]): Promise<TaskTcp> {
  const out: TaskTcp = { listening: new Map(), viewed: new Set() };
  for (const [pid, name] of lsofNames(await lsof(['-nP', '-a', '-iTCP', '-sTCP:LISTEN', '-p', pids.join(','), '-Fpn']))) {
    const port = portAfterColon(name);
    if (Number.isInteger(port) && port > 0) out.listening.set(pid, [...(out.listening.get(pid) ?? []), port]);
  }
  const ports = new Set([...out.listening.values()].flat());
  if (ports.size === 0) return out;
  const inTree = new Set(pids);
  for (const [pid, name] of lsofNames(await lsof(['-nP', `-iTCP:${[...ports].join(',')}`, '-sTCP:ESTABLISHED', '-Fpn']))) {
    const remote = name.split('->')[1];
    const port = remote ? portAfterColon(remote) : NaN;
    if (ports.has(port) && !inTree.has(pid)) out.viewed.add(port);
  }
  return out;
}

async function taskTcpLinux(pids: number[]): Promise<TaskTcp> {
  const out: TaskTcp = { listening: new Map(), viewed: new Set() };
  const owner = new Map<string, number>();
  await Promise.all(pids.map(async (pid) => {
    const fds = await readdir(`/proc/${pid}/fd`).catch(() => [] as string[]);
    await Promise.all(fds.map(async (fd) => {
      const m = /^socket:\[(\d+)\]$/.exec(await readlink(`/proc/${pid}/fd/${fd}`).catch(() => ''));
      if (m) owner.set(m[1]!, pid);
    }));
  }));
  if (owner.size === 0) return out;
  const rows: Array<{ local: number; remote: number; state: string; inode: string }> = [];
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    const text = await readFile(file, 'utf8').catch(() => '');
    for (const line of text.split('\n').slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f.length < 10) continue;
      rows.push({ local: parseInt(f[1]!.split(':')[1]!, 16), remote: parseInt(f[2]!.split(':')[1]!, 16), state: f[3]!, inode: f[9]! });
    }
  }
  for (const r of rows) {
    const pid = owner.get(r.inode);
    if (r.state === '0A' && pid !== undefined) out.listening.set(pid, [...(out.listening.get(pid) ?? []), r.local]);
  }
  const ports = new Set([...out.listening.values()].flat());
  // A client end not owned by the task's tree: someone else is looking at the server.
  for (const r of rows) if (r.state === '01' && ports.has(r.remote) && !owner.has(r.inode)) out.viewed.add(r.remote);
  return out;
}

export interface PreviewedOptions {
  /** Ports the cockpit mirrors or previews right now (Design Mode), beside live outside clients. */
  ports?: Iterable<number>;
  /** Injection seam for tests. */
  tcp?: (pids: number[]) => Promise<TaskTcp>;
}

/**
 * Pids of a task's tree that serve something being looked at — a port with a client from outside
 * the tree (the cockpit's Preview, Design Mode's proxy) or a port Design Mode mirrors — plus their
 * ancestors, so stopping a parent cannot take the server down with it. Never throws.
 */
export async function previewedProcesses(
  taskId: string,
  all: TaskProcess[],
  table: Map<number, ProcessRow>,
  opts: PreviewedOptions = {},
): Promise<Set<number>> {
  const own = all.filter((p) => p.taskId === taskId);
  const tree = [...new Set([...own.map((p) => p.pid), ...untaggedDescendants(own, new Set(all.map((p) => p.pid)), table).map((p) => p.pid)])];
  const tcp = await (opts.tcp ?? taskTcp)(tree).catch(() => ({ listening: new Map<number, number[]>(), viewed: new Set<number>() }));
  const watched = new Set([...tcp.viewed, ...(opts.ports ?? [])]);
  const spared = new Set<number>();
  const parent = (pid: number): number | undefined => table.get(pid)?.ppid ?? all.find((p) => p.pid === pid)?.ppid;
  const servers = new Set([...tcp.listening].filter(([, ports]) => ports.some((port) => watched.has(port))).map(([pid]) => pid));
  if (servers.size === 0) return spared;
  const inTree = new Set(tree);
  for (const pid of servers) {
    for (let up: number | undefined = pid, d = 0; up !== undefined && inTree.has(up) && d < 64 && !spared.has(up); d++) {
      spared.add(up);
      up = parent(up);
    }
  }
  // The server's own children (a bundler service, a worker) go with it, so they stay with it too.
  for (const pid of tree) {
    for (let up: number | undefined = parent(pid), d = 0; up !== undefined && up > 1 && d < 64; d++) {
      if (servers.has(up)) { spared.add(pid); break; }
      up = parent(up);
    }
  }
  return spared;
}

/** Working directories by pid: `/proc/<pid>/cwd` on Linux, one bounded `lsof` on macOS. Never throws. */
export async function processCwds(pids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (pids.length === 0) return out;
  if (process.platform === 'linux') {
    const { readlink } = await import('node:fs/promises');
    await Promise.all(pids.map(async (pid) => {
      const cwd = await readlink(`/proc/${pid}/cwd`).catch(() => undefined);
      if (cwd) out.set(pid, cwd);
    }));
    return out;
  }
  if (process.platform !== 'darwin') return out;
  const text = await new Promise<string>((resolve) => {
    execFile('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-Fn', '-p', pids.join(',')], { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 },
      (_err, stdout) => resolve(typeof stdout === 'string' ? stdout : ''));
  });
  let pid: number | undefined;
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid !== undefined) out.set(pid, line.slice(1));
  }
  return out;
}

export interface StoppedProcess {
  command: string;
  cwd?: string;
}

const STOPPED_KEEP = 10;

/** The run's record of stopped processes: deduped by command and cwd, newest kept, capped. */
export function mergeStoppedProcesses(previous: StoppedProcess[], stopped: TaskProcess[]): StoppedProcess[] {
  const out = new Map<string, StoppedProcess>();
  for (const p of [...previous, ...stopped.map((s) => ({ command: s.command, ...(s.cwd ? { cwd: s.cwd } : {}) }))]) {
    if (!p.command) continue;
    const key = `${p.command}\0${p.cwd ?? ''}`;
    out.delete(key);
    out.set(key, p);
  }
  return [...out.values()].slice(-STOPPED_KEEP);
}

/** What the next turn is told: which leftovers were stopped, and to restart only what it needs. */
export function stoppedProcessesNote(processes: StoppedProcess[]): string {
  const lines = processes.map((p) => `- \`${p.command}\`${p.cwd ? ` (in ${p.cwd})` : ''}`);
  return [
    'While this task had no turn running, cezar stopped processes it had left running (dev servers, watchers, browsers) to free machine resources:',
    ...(lines.length ? lines : ['- (commands unknown)']),
    'They are no longer running. Restart one only if your next step needs it.',
  ].join('\n');
}

/** "2 processes: program (pid 41), sleep 100000 (pid 42)" — the run's lifecycle note. */
export function describeReaped(procs: TaskProcess[]): string {
  const shown = procs.slice(0, 5).map((p) => `${p.command || '?'} (pid ${p.pid})`);
  const more = procs.length > shown.length ? `, +${procs.length - shown.length} more` : '';
  return `${procs.length} process${procs.length === 1 ? '' : 'es'}: ${shown.join(', ')}${more}`;
}
