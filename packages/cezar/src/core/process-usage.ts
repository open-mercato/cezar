/**
 * Live process telemetry for the Runs table (#348): while any run has a
 * registered backend process, ONE `ps` snapshot every ~2 s is aggregated per
 * run over the process's full descendant tree (the CLI plus every Bash child
 * an agent spawned) into `{ cpuPct, rssBytes, procCount }`.
 *
 * Design constraints, in order:
 *  - never affect a run — a missing/failing `ps` (Windows, exotic containers)
 *    degrades silently to "no data";
 *  - one shared sampler, not one per run — N parallel runs still cost a
 *    single `ps` every tick, and the timer is unref()ed and stopped the
 *    moment the registry empties, so an idle cockpit spawns nothing;
 *  - parsing + tree aggregation are pure functions, testable against canned
 *    `ps` output (scripts/test-process-usage.mjs).
 *
 * `rssBytes` is the plain RSS sum. The memory guard checks `guardedTreeBytes`,
 * which on Linux corrects that sum for pages the tree's processes share.
 */

import { readFile } from 'node:fs/promises';
import { execFile } from './process-launch.ts';
import type { DashboardTelemetrySample } from '@open-mercato/cezar-contract';

/** One aggregated sample for a run's process tree. */
export interface ProcessUsage {
  /** Sum of `%cpu` across the tree — can exceed 100 on multi-core work. */
  cpuPct: number;
  /** Sum of resident set sizes, in bytes. */
  rssBytes: number;
  /** Number of live processes in the tree, the root included. */
  procCount: number;
}

/** One parsed `ps` row (`pid ppid rss %cpu`; rss is in KB, ps's unit). */
export interface ProcStat {
  pid: number;
  ppid: number;
  rssKb: number;
  cpuPct: number;
}

interface ProcessIndex {
  byPid: Map<number, ProcStat>;
  children: Map<number, number[]>;
}

/**
 * Parse `ps -axo pid=,ppid=,rss=,%cpu=` output (the `=` suffixes suppress
 * headers on darwin and linux alike). Malformed lines are skipped — `ps`
 * racing process exits can truncate rows.
 */
export function parsePsOutput(text: string): ProcStat[] {
  const out: ProcStat[] = [];
  for (const line of text.split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 4) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    const rssKb = Number(parts[2]);
    const cpuPct = Number(parts[3]);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue;
    out.push({
      pid,
      ppid,
      rssKb: Number.isFinite(rssKb) && rssKb > 0 ? rssKb : 0,
      cpuPct: Number.isFinite(cpuPct) && cpuPct > 0 ? cpuPct : 0,
    });
  }
  return out;
}

/**
 * Aggregate the full descendant tree rooted at `rootPid` from one `ps`
 * snapshot. Null when the root is gone (process exited between register and
 * sample) — callers treat that as "no data", not zero usage.
 */
export function aggregateTreeUsage(procs: ProcStat[], rootPid: number): ProcessUsage | null {
  return aggregateIndexedTreeUsage(indexProcesses(procs), rootPid);
}

function indexProcesses(procs: ProcStat[]): ProcessIndex {
  const byPid = new Map<number, ProcStat>();
  const children = new Map<number, number[]>();
  for (const p of procs) {
    byPid.set(p.pid, p);
    const siblings = children.get(p.ppid);
    if (siblings) siblings.push(p.pid);
    else children.set(p.ppid, [p.pid]);
  }
  return { byPid, children };
}

/** `pids`, when given, receives every pid counted, the root first. */
function aggregateIndexedTreeUsage(index: ProcessIndex, rootPid: number, pids?: number[]): ProcessUsage | null {
  const { byPid, children } = index;
  if (!byPid.has(rootPid)) return null;
  let cpuPct = 0;
  let rssKb = 0;
  let procCount = 0;
  const queue = [rootPid];
  const seen = new Set<number>(); // pid-reuse in a torn snapshot can't loop us
  while (queue.length > 0) {
    const pid = queue.pop() as number;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const p = byPid.get(pid);
    if (!p) continue;
    cpuPct += p.cpuPct;
    rssKb += p.rssKb;
    procCount += 1;
    pids?.push(pid);
    for (const child of children.get(pid) ?? []) queue.push(child);
  }
  return { cpuPct: Math.round(cpuPct * 10) / 10, rssBytes: rssKb * 1024, procCount };
}

// ---- registry + sampler -----------------------------------------------------

export const SAMPLE_INTERVAL_MS = 2_000;

interface Entry {
  pid: number;
  last?: ProcessUsage;
  sampledAt?: string;
  peakRssBytes: number;
  peakProcCount: number;
  /** The pids `last` was summed over, the root first. */
  treePids: number[];
  /** The newest PSS reading of the tree, with the RSS sum it was taken at. */
  pss?: { pssBytes: number; rssBytes: number; at: number };
  pssReading?: Promise<number | null>;
}

type UsageListener = (usage: Record<string, ProcessUsage>) => void;

const entries = new Map<string, Entry>();
const listeners = new Set<UsageListener>();
let timer: NodeJS.Timeout | null = null;
let sampling = false;

/** Start tracking a run's process tree. A re-register (a run's next agent
 *  step) replaces the pid but keeps nothing else — peaks are per session and
 *  the engine maxes them into the run record on unregister. */
export function registerRunProcess(runId: string, pid: number): void {
  entries.set(runId, { pid, peakRssBytes: 0, peakProcCount: 0, treePids: [] });
  if (!timer) {
    timer = setInterval(() => void sample(), SAMPLE_INTERVAL_MS);
    timer.unref?.();
    void sample(); // first data point right away, not 2 s late
  }
}

/** Stop tracking; returns the session's peaks (undefined when no sample ever
 *  landed — `ps` unavailable, or the process died before the first tick). */
export function unregisterRunProcess(
  runId: string,
): { peakRssBytes: number; peakProcCount: number } | undefined {
  const entry = entries.get(runId);
  entries.delete(runId);
  if (entries.size === 0 && timer) {
    clearInterval(timer);
    timer = null;
  }
  if (!entry || entry.peakProcCount === 0) return undefined;
  return { peakRssBytes: entry.peakRssBytes, peakProcCount: entry.peakProcCount };
}

/** Latest sample for one run, if any. */
export function currentUsage(runId: string): ProcessUsage | undefined {
  return entries.get(runId)?.last;
}

/** Timestamp belongs to successful sampling, never to a later HTTP/SSE read. */
export function currentTimedUsage(runId: string): Omit<DashboardTelemetrySample, 'projectId' | 'runId'> | undefined {
  const entry = entries.get(runId);
  if (!entry?.last || !entry.sampledAt) return undefined;
  return { ...entry.last, sampledAt: entry.sampledAt, cpuPct: process.platform === 'win32' ? null : entry.last.cpuPct };
}

/** Latest samples for every registered run that has data. */
export function allUsage(): Record<string, ProcessUsage> {
  const out: Record<string, ProcessUsage> = {};
  for (const [runId, entry] of entries) {
    if (entry.last) out[runId] = entry.last;
  }
  return out;
}

/** Subscribe to fresh samples (fires ~every 2 s while runs are registered);
 *  returns the unsubscribe. The SSE endpoint relays these to the GUI. */
export function onUsage(listener: UsageListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Test hook: fan one snapshot out to every subscriber without shelling `ps` —
 *  lets unit tests prove a dispose()d subscriber stops receiving ticks. */
export function emitUsageForTest(snapshot: Record<string, ProcessUsage>): void {
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      // mirror sample(): one broken listener never kills the fan-out
    }
  }
}

// ---- memory-guard figure ----------------------------------------------------

/** How long a PSS reading may stand in for a fresh one while the RSS sum has not grown past the limit. */
export const PSS_REUSE_MS = 10_000;

/** How many `smaps_rollup` files one tree reading holds open at once. */
export const PSS_READ_CONCURRENCY = 16;

/** The `Pss:` line of a `/proc/<pid>/smaps_rollup`, in KB; null when it has none. */
export function parseSmapsRollupPssKb(text: string): number | null {
  const match = /^Pss:\s+(\d+)\s+kB/m.exec(text);
  return match ? Number(match[1]) : null;
}

/**
 * The memory the guard compares with `memoryLimitMb`. The RSS sum counts a page shared
 * between the tree's processes (the node or Chromium binary, shared libraries, pages
 * still shared after a fork) once per process, so a tree of many node or browser
 * processes reads well above what it holds. On Linux, once that sum passes the limit,
 * the tree's PSS (each shared page split between the processes sharing it) decides.
 * Under the limit nothing is read: the RSS sum is never below PSS. Where PSS cannot be
 * read (macOS, Windows, no smaps_rollup before Linux 4.14, a permission error) the RSS
 * sum stands. Reading smaps_rollup walks page tables (~35 ms per resident GB measured),
 * so a reading is reused for PSS_REUSE_MS, with any RSS growth since added on top.
 */
export async function guardedTreeBytes(runId: string, usage: ProcessUsage, limitBytes: number): Promise<number> {
  if (usage.rssBytes <= limitBytes || process.platform !== 'linux') return usage.rssBytes;
  const entry = entries.get(runId);
  if (!entry || entry.treePids.length === 0) return usage.rssBytes;
  const last = entry.pss;
  if (last && Date.now() - last.at < PSS_REUSE_MS) {
    const estimate = last.pssBytes + Math.max(0, usage.rssBytes - last.rssBytes);
    if (estimate <= limitBytes) return estimate;
  }
  // `treePids` is the newest sample's tree; `usage` may be one tick older, which a threshold check can absorb.
  if (!entry.pssReading) {
    entry.pssReading = readTreePssBytes(entry.treePids).finally(() => {
      entry.pssReading = undefined;
    });
  }
  const pssBytes = await entry.pssReading;
  if (pssBytes === null) return usage.rssBytes;
  entry.pss = { pssBytes, rssBytes: usage.rssBytes, at: Date.now() };
  return pssBytes;
}

/** Summed PSS of `pids` (root first) in bytes; null when the root, or any process
 *  still running, cannot be read. A child that exited since the `ps` counts as 0. */
async function readTreePssBytes(pids: number[]): Promise<number | null> {
  const readKb = async (pid: number, isRoot: boolean): Promise<number | null> => {
    try {
      const kb = parseSmapsRollupPssKb(await readFile(`/proc/${pid}/smaps_rollup`, 'utf8'));
      return kb ?? (isRoot ? null : 0); // a zombie child reads empty
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return !isRoot && (code === 'ENOENT' || code === 'ESRCH') ? 0 : null;
    }
  };
  let totalKb = 0;
  for (let i = 0; i < pids.length; i += PSS_READ_CONCURRENCY) {
    const batch = pids.slice(i, i + PSS_READ_CONCURRENCY);
    const kbs = await Promise.all(batch.map((pid, j) => readKb(pid, i + j === 0)));
    for (const kb of kbs) {
      if (kb === null) return null;
      totalKb += kb;
    }
  }
  return totalKb * 1024;
}

async function sample(): Promise<void> {
  if (sampling || entries.size === 0) return;
  sampling = true;
  try {
    const text = await runPs();
    if (text === null) return; // ps unavailable — degrade to no data
    const procs = parsePsOutput(text);
    const index = indexProcesses(procs);
    const sampledAt = new Date().toISOString();
    for (const entry of entries.values()) {
      const treePids: number[] = [];
      const usage = aggregateIndexedTreeUsage(index, entry.pid, treePids);
      entry.last = usage ?? undefined;
      entry.treePids = treePids;
      entry.sampledAt = usage ? sampledAt : undefined;
      if (usage) {
        entry.peakRssBytes = Math.max(entry.peakRssBytes, usage.rssBytes);
        entry.peakProcCount = Math.max(entry.peakProcCount, usage.procCount);
      }
    }
    if (listeners.size > 0) {
      const snapshot = allUsage();
      for (const listener of listeners) {
        try {
          listener(snapshot);
        } catch {
          // a broken SSE stream must not kill the sampler
        }
      }
    }
  } catch {
    // a synchronous execFile throw (spawn UNKNOWN on Windows) must not become an unhandled rejection (#2312)
  } finally {
    sampling = false;
  }
}

/** One system-wide snapshot in the `pid ppid rssKb cpu` shape `parsePsOutput` expects; null on
 *  any failure. Unix uses `ps`; Windows uses PowerShell's Win32_Process (WorkingSetSize → KB,
 *  cpu reported as 0 — the memory guard only needs RSS). */
function runPs(): Promise<string | null> {
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      try {
      execFile(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $([math]::Round($_.WorkingSetSize/1024)) 0\" }",
        ],
        { maxBuffer: 16 * 1024 * 1024, windowsHide: true },
        (err, stdout) => resolve(err ? null : stdout),
      );
      } catch {
        resolve(null); // execFile can throw synchronously (#2312)
      }
    });
  }
  return new Promise((resolve) => {
    try {
      execFile(
        'ps',
        ['-axo', 'pid=,ppid=,rss=,%cpu='],
        { maxBuffer: 16 * 1024 * 1024 },
        (err, stdout) => resolve(err ? null : stdout),
      );
    } catch {
      resolve(null); // execFile can throw synchronously (#2312)
    }
  });
}
