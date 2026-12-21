/**
 * Test runs of stored scripts and the Edit with agent rounds waiting on them, kept outside the
 * scripts git repository in `~/.cezar/script-runs/` (design 2026-12-21 scripts-run-improve). Only
 * the newest 5 runs per script stay, their outputs already capped and redacted. Deleting the folder
 * loses only test runs and the link from a script to its open agent task.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { routineScriptRunSchema, type RoutineScriptRun } from '@open-mercato/cezar-contract';
import { cezarHomeDir } from '../paths.ts';
import { atomicWriteJsonSync } from '../workspace/config.ts';

export const SCRIPT_RUNS_KEPT = 5;
/** Each of stdout and stderr, after redaction. */
export const SCRIPT_RUN_OUTPUT_MAX = 64 * 1024;

export const scriptRunsDir = () => join(cezarHomeDir(), 'script-runs');
const runsFile = (path: string) => join(scriptRunsDir(), `${createHash('sha256').update(path).digest('hex').slice(0, 24)}.json`);
const improvementsFile = () => join(scriptRunsDir(), 'improvements.json');

const runsFileSchema = z.object({ path: z.string(), runs: z.array(z.unknown()) });

function readJson(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return undefined; }
}

/** Keep the end of a long output: the last lines say why a script stopped. */
export function capOutput(text: string, max = SCRIPT_RUN_OUTPUT_MAX): string {
  if (Buffer.byteLength(text) <= max) return text;
  const tail = Buffer.from(text).subarray(-max).toString('utf8').replace(/^\uFFFD+/, '');
  return `[…cut to the last ${Math.round(max / 1024)} KB]\n${tail}`;
}

/** The newest first. A corrupt file or a bad row reads as nothing, never an error. */
export function listScriptRuns(path: string): RoutineScriptRun[] {
  const parsed = runsFileSchema.safeParse(readJson(runsFile(path)));
  if (!parsed.success || parsed.data.path !== path) return [];
  return parsed.data.runs.flatMap((row) => {
    const run = routineScriptRunSchema.safeParse(row);
    return run.success ? [run.data] : [];
  });
}

export function getScriptRun(path: string, id: string): RoutineScriptRun | undefined {
  return listScriptRuns(path).find((run) => run.id === id);
}

/** Insert or replace a run, newest first, and drop all but the newest 5. */
export function saveScriptRun(run: RoutineScriptRun): void {
  const capped: RoutineScriptRun = run.result
    ? { ...run, result: { ...run.result, stdout: capOutput(run.result.stdout), stderr: capOutput(run.result.stderr) } }
    : run;
  const rest = listScriptRuns(run.path).filter((known) => known.id !== run.id);
  const runs = [capped, ...rest].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, SCRIPT_RUNS_KEPT);
  try {
    atomicWriteJsonSync(runsFile(run.path), { path: run.path, runs });
  } catch {
    // A read-only home loses the kept run, not the answer the user is waiting for.
  }
}

/** The link between a script and its Edit with agent task, until Keep or Discard. */
export const scriptImprovementRecordSchema = z.object({
  taskId: z.string(),
  projectId: z.string(),
  path: z.string(),
  request: z.string(),
  base: z.string(),
  baseSha: z.string().optional(),
  /** The stored script's sha256 when the first round started: Keep refuses once it moved. */
  storedSha256: z.string().optional(),
  automationId: z.string().optional(),
  createdAt: z.string(),
});
export type ScriptImprovementRecord = z.infer<typeof scriptImprovementRecordSchema>;

export function listScriptImprovements(): ScriptImprovementRecord[] {
  const raw = readJson(improvementsFile());
  const rows = Array.isArray(raw) ? raw : [];
  return rows.flatMap((row) => {
    const parsed = scriptImprovementRecordSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

function writeImprovements(rows: ScriptImprovementRecord[]): void {
  atomicWriteJsonSync(improvementsFile(), rows);
}

export function addScriptImprovement(record: ScriptImprovementRecord): void {
  writeImprovements([record, ...listScriptImprovements().filter((row) => row.taskId !== record.taskId)]);
}

export function removeScriptImprovement(taskId: string): void {
  const rows = listScriptImprovements();
  if (rows.some((row) => row.taskId === taskId)) writeImprovements(rows.filter((row) => row.taskId !== taskId));
}
