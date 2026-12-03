/**
 * Processes a task leaves running after it settles (#1411). Every agent is spawned with
 * `CEZ_TASK_ID` in its environment and every descendant inherits it — re-parented, `setsid`ed and
 * double-forked ones included — so the marker finds what a process-tree walk misses, and never a
 * user's own shell in the worktree. Only processes tagged with this cezar's home, and started by
 * this process, its restart predecessor or a dead one, are stopped (`ownedByThisInstance`): a
 * second instance on copied task data must never kill the real one's agents. Untagged processes
 * (an older cezar) are stopped only at boot, for a live task whose whole tree is orphaned.
 *
 * Linux reads `/proc/<pid>/environ`; macOS parses `ps -E` for the tags only and takes the command
 * from a separate argv-only `ps`, so no environment value reaches a note. Anything else finds nothing. Every
 * failure degrades to "found nothing" — this must never affect a run.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { cezarHomeDir } from '../paths.ts';
import { processStarts } from '../runtime/process-identity.ts';

const MARKER = 'CEZ_TASK_ID';
/** Which cezar home started the process: a second instance (a benchmark, a preview on copied
 *  data) shares task ids with the real one, never its home. A hash, so `ps -E` parses it. */
const HOME_TAG = 'CEZ_HOME_ID';
/** The pid and OS start token of the cezar process that started it; alive with that same start
 *  means another cezar still owns it, a different start means the pid was reused. */
const INSTANCE_PID_TAG = 'CEZ_INSTANCE_PID';
const INSTANCE_START_TAG = 'CEZ_INSTANCE_START';
const SCAN_BATCH = 64;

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
let predecessorPid: number | undefined | null = null;
let predecessor: RestartPredecessor | undefined;
let priming: Promise<void> | undefined;

/** The cezar this one replaced in a self-update restart, as verified at boot. */
export interface RestartPredecessor {
  pid: number;
  /** Its start token, so a reused pid is never mistaken for it. */
  start: string;
}

/**
 * Read `CEZ_RESTARTED_FROM` (restart.ts) once and remove it from the env, whatever else happens at
 * boot, so no agent — or a cezar an agent starts — inherits the claim. Idempotent.
 */
export function consumeRestartPredecessor(env: NodeJS.ProcessEnv = process.env): number | undefined {
  if (predecessorPid !== null) return predecessorPid;
  const pid = Number(env.CEZ_RESTARTED_FROM);
  delete env.CEZ_RESTARTED_FROM;
  predecessorPid = Number.isInteger(pid) && pid > 1 && pid !== process.pid ? pid : undefined;
  return predecessorPid;
}

/**
 * Learn this process's start token (`taskProcessTags` is sync) and the restart predecessor's, once,
 * before agents spawn. A predecessor already gone, or one whose start cannot be read, is not kept.
 */
export function primeInstanceTag(): Promise<void> {
  priming ??= (async () => {
    const pid = consumeRestartPredecessor();
    const starts = await processStarts(pid ? [process.pid, pid] : [process.pid]).catch(() => undefined);
    ownStart = starts?.get(process.pid);
    const start = pid ? starts?.get(pid) : undefined;
    predecessor = pid && start ? { pid, start } : undefined;
  })();
  return priming;
}

/**
 * The verified restart predecessor, handed out ONCE — to the boot recovery that runs right after
 * the restart. Later reaps never trust that pid again.
 */
export async function takeRestartPredecessor(): Promise<RestartPredecessor | undefined> {
  await primeInstanceTag();
  const taken = predecessor;
  predecessor = undefined;
  return taken;
}

/** The tags every agent process gets beside `CEZ_TASK_ID`, so only its own cezar reaps it. */
export function taskProcessTags(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return {
    [HOME_TAG]: ownHomeId(env),
    [INSTANCE_PID_TAG]: String(process.pid),
    ...(ownStart ? { [INSTANCE_START_TAG]: ownStart } : {}),
  };
}

/** Test-only: forget the cached predecessor and start token. */
export function resetInstanceTagForTests(): void {
  predecessorPid = null;
  predecessor = undefined;
  priming = undefined;
  ownStart = undefined;
}

export interface OwnershipOptions {
  homeId?: string;
  /** Boot only: this cezar's restart predecessor (`takeRestartPredecessor`). */
  predecessor?: RestartPredecessor;
  /**
   * Boot only, and only when the previous owner of this data dir is known to be gone: live task
   * ids whose UNTAGGED processes (a cezar older than the tags) may be stopped, when the task's
   * whole process tree hangs off pid 1 or the exiting predecessor.
   */
  legacyTaskIds?: Set<string>;
  /** Injection seam: `processStarts`. */
  starts?: (pids: number[]) => Promise<Map<number, string>>;
}

/**
 * Which listed processes are this cezar's to stop: same home, and started by this process, its
 * verified restart predecessor, or a cezar that is gone (absent, or its pid now has another
 * start). An unverifiable liveness probe owns nothing: a wrong guess kills another cezar's agent.
 */
export async function ownedByThisInstance(
  procs: TaskProcess[],
  opts: OwnershipOptions = {},
): Promise<(p: TaskProcess) => boolean> {
  const homeId = opts.homeId ?? ownHomeId();
  const pred = opts.predecessor;
  const probe = new Set(procs.flatMap((p) =>
    p.homeId === homeId && p.instancePid !== undefined && p.instancePid !== process.pid ? [p.instancePid] : []));
  if (pred) probe.add(pred.pid);
  let starts: Map<number, string> | undefined = new Map();
  if (probe.size > 0) starts = await (opts.starts ?? processStarts)([...probe]).catch(() => undefined);
  // Still the same process (start matches), not a reused pid: its children count as orphaned.
  const predAlive = !!pred && starts?.get(pred.pid) === pred.start;
  const goneParent = (ppid: number | undefined): boolean => ppid === 1 || (predAlive && ppid === pred.pid);
  const orphanedLegacy = legacyOrphanTasks(procs, opts.legacyTaskIds, goneParent);
  return (p) => {
    // The whole tree of an orphaned legacy task: its agent AND the agent's own children.
    if (p.homeId === undefined && p.instancePid === undefined) return orphanedLegacy.has(p.taskId);
    if (p.homeId !== homeId || p.instancePid === undefined) return false;
    if (p.instancePid === process.pid) return true;
    if (pred && p.instancePid === pred.pid && (p.instanceStart === undefined || p.instanceStart === pred.start)) return true;
    if (!starts) return false;
    const start = starts.get(p.instancePid);
    if (start === undefined) return true;
    return p.instanceStart !== undefined && start !== p.instanceStart;
  };
}

/** The cezar process that last recovered a data dir: `<dataDir>/runtime-owner.json` (N4). */
export interface DataDirOwner {
  pid: number;
  start?: string;
}

function ownerFile(dataDir: string): string {
  return join(dataDir, 'runtime-owner.json');
}

/** The data dir's previous owner, if one was recorded and parses. Never throws. */
export function readDataDirOwner(dataDir: string): DataDirOwner | undefined {
  try {
    const raw = JSON.parse(readFileSync(ownerFile(dataDir), 'utf8')) as Partial<DataDirOwner>;
    if (!Number.isInteger(raw.pid) || (raw.pid as number) <= 0) return undefined;
    return { pid: raw.pid as number, ...(typeof raw.start === 'string' && raw.start ? { start: raw.start } : {}) };
  } catch {
    return undefined;
  }
}

/** Record this process as the data dir's owner. Best-effort: a read-only data dir only loses
 *  the legacy cleanup on the next boot. */
export function writeDataDirOwner(dataDir: string): void {
  const file = ownerFile(dataDir);
  try {
    writeFileSync(`${file}.tmp`, `${JSON.stringify({ pid: process.pid, ...(ownStart ? { start: ownStart } : {}) })}\n`);
    renameSync(`${file}.tmp`, file);
  } catch {
    // degrade: next boot finds no owner and leaves untagged processes alone
  }
}

/**
 * May the untagged-process rule run for this data dir? Only when the cezar that ran it before is
 * KNOWN to be gone (its record says so) or is the verified restart predecessor. No record — a copy
 * of someone else's data, or a cezar older than the record — or a live owner: never.
 */
export async function previousOwnerGone(
  previous: DataDirOwner | undefined,
  pred: RestartPredecessor | undefined,
  starts: (pids: number[]) => Promise<Map<number, string>> = processStarts,
): Promise<boolean> {
  if (!previous) return !!pred;
  if (previous.pid === process.pid) return false;
  if (pred && previous.pid === pred.pid) return true;
  const now = await starts([previous.pid]).catch(() => undefined);
  if (!now) return false;
  const start = now.get(previous.pid);
  return start === undefined || (previous.start !== undefined && start !== previous.start);
}

/**
 * Legacy task ids whose whole process tree is orphaned: every process of the task, tagged or not,
 * has pid 1 (or the exiting restart predecessor) or another process of the same task as its parent.
 * A process still hanging off a live non-task parent (a running older cezar) keeps the task out.
 */
function legacyOrphanTasks(
  procs: TaskProcess[],
  candidates: Set<string> | undefined,
  goneParent: (ppid: number | undefined) => boolean,
): Set<string> {
  const out = new Set<string>();
  if (!candidates?.size) return out;
  const pidsByTask = new Map<string, Set<number>>();
  for (const p of procs) {
    const set = pidsByTask.get(p.taskId) ?? new Set<number>();
    set.add(p.pid);
    pidsByTask.set(p.taskId, set);
  }
  for (const [taskId, pids] of pidsByTask) {
    if (!candidates.has(taskId)) continue;
    const mine = procs.filter((p) => p.taskId === taskId);
    if (mine.every((p) => goneParent(p.ppid) || (p.ppid !== undefined && pids.has(p.ppid)))) out.add(taskId);
  }
  return out;
}

/** Off only for the exact value `0`, like every other `CEZ_*` kill switch. */
export function taskProcessReapEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CEZ_TASK_PROCESS_REAP !== '0';
}

/** The `CEZ_TASK_ID` value in a NUL-separated `/proc/<pid>/environ` blob. */
export function taskIdFromEnviron(environ: string): string | undefined {
  return envValue(environ, MARKER);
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
function lastPsValue(row: string, key: string): { value: string; index: number } | undefined {
  let last: { value: string; index: number } | undefined;
  for (const m of row.matchAll(new RegExp(`(?:^|\\s)${key}=(\\S+)`, 'g'))) {
    if (m[1]) last = { value: m[1], index: m.index };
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
export function parsePsEnvOutput(
  text: string,
  argv: Map<number, string> = new Map(),
): { procs: TaskProcess[]; parents: Map<number, number> } {
  const procs: TaskProcess[] = [];
  const parents = new Map<number, number>();
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    parents.set(pid, Number(match[2]));
    const rest = match[3] ?? '';
    const marker = lastPsValue(rest, MARKER);
    if (!marker) continue;
    const tags = tagsOf((key) => lastPsValue(rest, key)?.value);
    // The command comes from the argv-only listing: this row's text is argv AND the whole
    // environment, with no reliable boundary, and the command lands in the task timeline.
    procs.push({ pid, taskId: marker.value, command: capCommand(argv.get(pid) ?? ''), ...tags, ppid: Number(match[2]) });
  }
  return { procs, parents };
}

/** Parse `ps -axww -o pid=,command=` (argv only, no environment) into pid → command. */
export function parsePsArgvOutput(text: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (match) out.set(Number(match[1]), match[2] ?? '');
  }
  return out;
}

const SECRET_NAME = '[\\w.-]*(?:key|token|secret|passw(?:or)?d|pwd|credential|auth|cookie|session)[\\w.-]*';
/** `NAME=value` or `--name value` whose name looks secret: the argv itself may carry one. */
const SECRET_ASSIGNMENT = new RegExp(`(^|\\s)(-{0,2}${SECRET_NAME})=\\S+`, 'gi');
const SECRET_FLAG = new RegExp(`(^|\\s)(--?${SECRET_NAME})\\s+(?!-)\\S+`, 'gi');

/** Mask secret-looking values in a command line before it is noted anywhere. */
export function redactCommand(command: string): string {
  return command.replace(SECRET_ASSIGNMENT, '$1$2=[redacted]').replace(SECRET_FLAG, '$1$2 [redacted]');
}

function capCommand(command: string): string {
  const trimmed = redactCommand(command.trim());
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
            ...tagsOf((key) => envValue(environ, key)),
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

function ps(args: string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile('ps', args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => resolve(err ? undefined : stdout));
  });
}

async function listDarwin(): Promise<TaskProcess[]> {
  // `-E` only to read the tags; the command shown anywhere comes from the listing without it.
  const [withEnv, argvOnly] = await Promise.all([ps(['-axwwE', '-o', 'pid=,ppid=,command=']), ps(['-axww', '-o', 'pid=,command='])]);
  if (withEnv === undefined) return [];
  const { procs, parents } = parsePsEnvOutput(withEnv, parsePsArgvOutput(argvOnly ?? ''));
  const excluded = excludedPids((p) => parents.get(p));
  return procs.filter((p) => !excluded.has(p.pid));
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

export interface ReapOptions {
  /** Which task ids to reap. */
  match: (taskId: string) => boolean;
  /** Re-asked before each signal; false aborts (the task became live again). */
  stillSettled?: (taskId: string) => boolean;
  /** Who this cezar is, for `ownedByThisInstance`: only its own processes are ever signalled. */
  ownership?: OwnershipOptions;
  /** SIGTERM → SIGKILL grace. */
  killGraceMs?: number;
  /** Injection seams for tests. */
  list?: () => Promise<TaskProcess[]>;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });

/**
 * SIGTERM every matching process, wait, then SIGKILL whatever is left. Re-lists before each pass so a
 * reused pid is never signalled. Returns the processes that were signalled. Never throws.
 */
export async function reapTaskProcesses(opts: ReapOptions): Promise<TaskProcess[]> {
  const list = opts.list ?? listTaskProcesses;
  const kill = opts.kill ?? ((pid: number, signal: NodeJS.Signals) => process.kill(pid, signal));
  const settled = opts.stillSettled ?? (() => true);
  const ownership = { homeId: ownHomeId(), ...opts.ownership };
  const pick = async (): Promise<TaskProcess[]> => {
    const all = await list().catch(() => [] as TaskProcess[]);
    const candidates = all.filter((p) => opts.match(p.taskId) && settled(p.taskId));
    if (candidates.length === 0) return [];
    // The whole listing, not just the candidates: a legacy task's tree is judged as a whole.
    const owns = await ownedByThisInstance(all, ownership).catch(() => () => false);
    return candidates.filter(owns);
  };
  const signal = (procs: TaskProcess[], sig: NodeJS.Signals): TaskProcess[] =>
    procs.filter((p) => {
      try {
        kill(p.pid, sig);
        return true;
      } catch {
        return false; // already gone, or not ours to signal
      }
    });

  const terminated = signal(await pick(), 'SIGTERM');
  if (terminated.length === 0) return [];
  await sleep(opts.killGraceMs ?? 3_000);
  const termed = new Set(terminated.map((p) => `${p.pid}:${p.taskId}`));
  signal((await pick()).filter((p) => termed.has(`${p.pid}:${p.taskId}`)), 'SIGKILL');
  return terminated;
}

/** "2 processes: program (pid 41), sleep 100000 (pid 42)" — the run's lifecycle note. */
export function describeReaped(procs: TaskProcess[]): string {
  const shown = procs.slice(0, 5).map((p) => `${p.command || '?'} (pid ${p.pid})`);
  const more = procs.length > shown.length ? `, +${procs.length - shown.length} more` : '';
  return `${procs.length} process${procs.length === 1 ? '' : 'es'}: ${shown.join(', ')}${more}`;
}
