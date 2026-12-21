import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { stripControlLines, type AutomationDefinition } from '@open-mercato/cezar-contract';
import type { RunRecord, RunStore } from '../runs/store.ts';
import { readRoutineFollowUps } from './routine-follow-up.ts';
import { stripTaskMarkers } from '../runs/task-markers.ts';
import type { AutomationRunReport, GoalRoutineRunReport } from './engine.ts';
import { settledKey } from './snapshot.ts';

/**
 * Posts a linked automation's finished runs to its manager's chat (spec 2026-10-31-managers
 * § Automation reports). One listener per project run store; the engine owns idempotency.
 */

export interface AutomationReportWatch {
  /** The project's id as `[[task:…]]` cards name it; async because the boot id resolves late. */
  projectId: () => string | Promise<string>;
  dataDir: string;
  store: RunStore;
  automation: (id: string) => AutomationDefinition | undefined;
  report: (input: AutomationRunReport) => 'posted' | 'duplicate' | 'skipped' | 'gone';
  /** The goal a routine serves, if any: its runs report in that goal's chat instead. */
  goalOf?: (projectId: string, automationId: string) => { managerId: string; goalId: string } | undefined;
  reportGoal?: (input: GoalRoutineRunReport) => 'posted' | 'duplicate' | 'skipped' | 'gone';
  /** The linked manager is gone: drop the link quietly. */
  unlink: (automationId: string) => void;
  /** `CEZ_MANAGERS=0` posts nothing. */
  enabled: () => boolean;
  timeZone?: string;
}

const SUCCESS = new Set<RunRecord['status']>(['review', 'done']);
const SETTLED = new Set<RunRecord['status']>(['review', 'done', 'failed', 'cancelled']);
const TAIL_BYTES = 512 * 1024;
const TEXT_LIMIT = 60_000;

export const automationIdOf = (run: RunRecord): string | undefined =>
  run.automationTrigger?.automationId ?? run.automation?.automationId ?? run.automationTracker?.automationId;

/** The run's last assistant message, whole, minus `CEZ:` control lines. */
export function finalAssistantText(dataDir: string, runId: string): string | undefined {
  let fd: number;
  try {
    fd = openSync(join(dataDir, 'runs', `${runId}.ndjson`), 'r');
  } catch {
    return undefined;
  }
  try {
    const { size } = fstatSync(fd);
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.toString('utf8').split('\n');
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index];
      if (!line?.includes('"type":"text"')) continue;
      try {
        const event = JSON.parse(line) as { type?: unknown; text?: unknown };
        if (event.type !== 'text' || typeof event.text !== 'string') continue;
        // Follow-ups are read first (they feed the goal's routine steps); then every control line goes (item-c466d0).
        const text = stripControlLines(stripTaskMarkers(readRoutineFollowUps(event.text).text)).trim();
        return text ? text.slice(0, TEXT_LIMIT) : undefined;
      } catch {
        // a torn first line of the window
      }
    }
    return undefined;
  } finally {
    closeSync(fd);
  }
}

const SUMMARY_LINES = 4;
const SUMMARY_LINE_CHARS = 160;

const isTableRow = (line: string): boolean => line.trimStart().startsWith('|');
/** Stands in for a table left out (compared by identity). */
const ELLIPSIS = ['…'];

/** The backtick run of a code span `text` leaves open, if any. */
function openCodeSpan(text: string): string | undefined {
  let open: string | undefined;
  for (const [run] of text.matchAll(/`+/g)) {
    if (open === undefined) open = run;
    else if (run === open) open = undefined;
  }
  return open;
}

/** One line cut to the limit; an inline code span the cut opens is closed after the ellipsis. */
function cutLine(line: string): string {
  if (line.length <= SUMMARY_LINE_CHARS) return line;
  const cut = `${line.slice(0, SUMMARY_LINE_CHARS - 1).replace(/`+$/, '').trimEnd()}…`;
  return `${cut}${openCodeSpan(cut) ?? ''}`;
}

/**
 * A goal chat's few lines from a run's last message: no headings' hashes, no code fences (#uc=goal-routines).
 * Still valid markdown: a code span the cut opens is closed, and a table is kept whole or not at all.
 */
export function condenseRunText(text: string | undefined): string | undefined {
  if (!text) return undefined;
  // Blocks: a table's adjacent rows are one block, every other line its own.
  const blocks: string[][] = [];
  let fenced = false;
  let adjacent = false;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      adjacent = false;
      continue;
    }
    const line = raw.replace(/^\s*#{1,6}\s+/, '').trimEnd();
    if (fenced || !line.trim()) {
      adjacent = false;
      continue;
    }
    const last = blocks.at(-1);
    if (adjacent && last && isTableRow(line) && isTableRow(last[0]!)) last.push(line);
    else blocks.push([line]);
    adjacent = true;
  }
  if (blocks.length === 0) return undefined;
  const kept: string[][] = [];
  let used = 0;
  let truncated = false;
  for (const block of blocks) {
    const table = isTableRow(block[0]!);
    const fits = used + block.length <= SUMMARY_LINES;
    // A cut row or a missing row breaks a table: it fits whole, or an ellipsis stands in for it
    // and the text after it still shows.
    if (table && (!fits || block.some((row) => row.length > SUMMARY_LINE_CHARS))) {
      if (kept.at(-1) === ELLIPSIS) continue;
      if (used < SUMMARY_LINES) {
        kept.push(ELLIPSIS);
        used += 1;
      } else truncated = true;
      continue;
    }
    if (!fits) {
      truncated = true;
      break;
    }
    kept.push(block.map(cutLine));
    used += block.length;
  }
  if (kept.length === 0) return '…';
  // A table needs a blank line on both sides, or the next line becomes one of its rows.
  const parts = kept.map((block) => block.join('\n'));
  let out = parts[0]!;
  for (let index = 1; index < parts.length; index += 1) {
    out += isTableRow(kept[index]![0]!) || isTableRow(kept[index - 1]![0]!) ? `\n\n${parts[index]}` : `\n${parts[index]}`;
  }
  if (!truncated || kept.at(-1) === ELLIPSIS) return out;
  return isTableRow(kept.at(-1)![0]!) ? `${out}\n\n…` : `${out}\n…`;
}

const ASKS = [
  /\?\s*$/m,
  /^\s*CEZ:ASK\b/m,
  /\b(?:please|kindly)\s+(?:review|decide|confirm|approve|check|reply|answer|advise|let (?:me|us) know|follow up)\b/i,
  /\b(?:action (?:needed|required)|needs? (?:your|a) (?:decision|input|answer|review|approval|go-ahead)|waiting (?:on|for) (?:you|your)|blocked on you)\b/i,
];

/** A success worth a goal turn: the run asked something or asked for something; otherwise a plain post. */
export function runAsksForAction(text: string | undefined): boolean {
  return text ? ASKS.some((pattern) => pattern.test(text)) : false;
}

/** The keys `taskAttention` gives this run, so the watch does not report it again. */
const attentionKeys = (projectId: string, run: RunRecord): string[] =>
  (['task-finished', 'task-review', 'task-failed'] as const).map((kind) => settledKey(kind, projectId, run));

export function resumeLabel(at: string | undefined, timeZone: string | undefined): string | undefined {
  const ms = Date.parse(at ?? '');
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', ...(timeZone ? { timeZone } : {}) });
}

/** A baseline at attach: only a status change seen here reports, never history. Returns the unsubscribe. */
export function watchAutomationReports(watch: AutomationReportWatch): () => void {
  const seen = new Map(watch.store.listRuns().map((run) => [run.id, run.status] as const));
  const onRun = (run: RunRecord) => {
    const before = seen.get(run.id);
    seen.set(run.id, run.status);
    if (before === run.status || !SETTLED.has(run.status)) return;
    // review → done is the same success, a dispatched child reports to its parent.
    if (before !== undefined && SUCCESS.has(before) && SUCCESS.has(run.status)) return;
    if (run.dispatch?.parentRunId) return;
    const automationId = automationIdOf(run);
    if (!automationId || !watch.enabled()) return;
    const definition = watch.automation(automationId);
    if (!definition) return;
    const outcome = SUCCESS.has(run.status) ? 'success' : run.status === 'cancelled' ? 'cancelled' : 'failure';
    // Off the store's emit: the run's final events and index write land first.
    setImmediate(() => {
      void Promise.resolve(watch.projectId()).then((projectId) => {
        // A goal's routine reports in that goal's chat, summary by default (#uc=goal-routines).
        const goal = watch.goalOf?.(projectId, automationId);
        if (!goal && (!definition.report || definition.report.mode === 'none' || outcome === 'cancelled')) return;
        const text = outcome === 'success' ? finalAssistantText(watch.dataDir, run.id) : undefined;
        const resumesAt = outcome === 'failure' ? resumeLabel(run.autoResumeAt, watch.timeZone) : undefined;
        const common = {
          projectId,
          automationId,
          automationName: definition.name,
          runId: run.id,
          ...(text ? { text } : {}),
          ...(outcome === 'failure' && run.error ? { reason: run.error } : {}),
          ...(resumesAt ? { resumesAt } : {}),
          attentionKeys: attentionKeys(projectId, run),
        };
        if (goal && watch.reportGoal) {
          watch.reportGoal({ ...common, ...goal, mode: definition.report?.mode ?? 'post-result', outcome });
          return;
        }
        if (!definition.report || outcome === 'cancelled') return;
        const result = watch.report({ ...common, managerId: definition.report.managerId, mode: definition.report.mode, outcome });
        if (result === 'gone') watch.unlink(automationId);
      }).catch((error) => console.warn(`[cezar] automation report for ${run.id}: ${error instanceof Error ? error.message : String(error)}`));
    });
  };
  watch.store.on('run', onRun);
  return () => {
    watch.store.off('run', onRun);
  };
}
