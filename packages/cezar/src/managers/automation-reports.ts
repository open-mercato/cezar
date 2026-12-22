import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { stripControlLines, type AutomationDefinition } from '@open-mercato/cezar-contract';
import type { RunRecord, RunStore } from '../runs/store.ts';
import { readRoutineFollowUps } from './routine-follow-up.ts';
import { stripTaskMarkers } from '../runs/task-markers.ts';
import { openTaskAsks } from '../runs/task-asks.ts';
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
  /** A run waits on someone: its manager follows it from there, whatever the report mode (`followRoutineWait`). */
  followWait?: (managerId: string, projectId: string, run: RunRecord) => void;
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

/** The manager a routine's runs answer to: the goal it serves, else its report link (any mode). */
export function routineManagerOf(
  definition: Pick<AutomationDefinition, 'report'> | undefined,
  goal: { managerId: string } | undefined,
): string | undefined {
  return goal?.managerId ?? definition?.report?.managerId;
}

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

interface CodeSpan { start: number; fence: string; close: number }

/** Inline code spans as CommonMark pairs them: equal backtick runs, escapes outside spans skipped. */
function codeSpans(text: string): CodeSpan[] {
  const spans: CodeSpan[] = [];
  const runEnd = (from: number) => { let end = from; while (text[end] === '`') end += 1; return end; };
  let index = 0;
  while (index < text.length) {
    if (text[index] === '\\') { index += 2; continue; }
    if (text[index] !== '`') { index += 1; continue; }
    const openEnd = runEnd(index);
    const fence = text.slice(index, openEnd);
    let close = -1;
    for (let at = openEnd; at < text.length;) {
      if (text[at] !== '`') { at += 1; continue; }
      const end = runEnd(at);
      if (end - at === fence.length) { close = at; break; }
      at = end;
    }
    // An unmatched run is literal text.
    if (close < 0) { index = openEnd; continue; }
    spans.push({ start: index, fence, close });
    index = close + fence.length;
  }
  return spans;
}

/** One line cut to the limit; a code span the cut lands in is closed after the ellipsis, or dropped whole. */
function cutLine(line: string): string {
  if (line.length <= SUMMARY_LINE_CHARS) return line;
  let at = SUMMARY_LINE_CHARS - 1;
  let closer = '';
  const span = codeSpans(line).find((candidate) => candidate.start < at && at < candidate.close + candidate.fence.length);
  if (span && at <= span.start + span.fence.length) at = span.start;
  else if (span) {
    at = Math.min(at, span.close);
    closer = span.fence;
  }
  // Outside a span, a trailing lone backslash would escape the ellipsis' neighbour; inside, it is literal.
  const cut = line.slice(0, at).trimEnd();
  const kept = closer ? cut : cut.replace(/(?<!\\)\\$/, '');
  return `${kept}…${closer}`;
}

/** A line's text without its blockquote markers, for telling what kind of line it is. */
const unquoted = (line: string): string => line.replace(/^\s*(?:>\s?)*/, '');
const hasPipe = (line: string): boolean => /(?<!\\)\|/.test(unquoted(line));
const DELIMITER_ROW = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
/** A GFM delimiter row (`|---|:--|` or `--- | ---`); a bare `---` is a heading underline, not a table. */
const isDelimiterRow = (line: string): boolean => {
  const bare = unquoted(line);
  return bare.includes('|') && DELIMITER_ROW.test(bare);
};

/** A row's cell count as GFM counts it: unescaped pipes, outer ones not separating. */
const cellCount = (line: string): number =>
  unquoted(line).trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).length;

type Block = { kind: 'line' | 'table'; lines: string[] };

/**
 * A goal chat's few lines from a run's last message: no headings' hashes, no code fences (#uc=goal-routines).
 * Still valid markdown: a code span the cut lands in is closed, and a table (GFM, with or without outer pipes,
 * quoted or not) is kept whole or left out for an ellipsis, with the text after it still read.
 */
export function condenseRunText(text: string | undefined): string | undefined {
  if (!text) return undefined;
  // Non-blank, unfenced lines, each knowing whether a blank line or a fence came before it.
  const lines: Array<{ text: string; adjacent: boolean }> = [];
  let fenced = false;
  let adjacent = false;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*(?:>\s*)*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      adjacent = false;
      continue;
    }
    const line = raw.replace(/^(\s*(?:>\s?)*)#{1,6}\s+/, '$1').trimEnd();
    if (fenced || !unquoted(line).trim()) {
      adjacent = false;
      continue;
    }
    lines.push({ text: line, adjacent });
    adjacent = true;
  }
  if (lines.length === 0) return undefined;
  const blocks: Block[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const head = lines[index]!;
    const next = lines[index + 1];
    // GFM: the delimiter row has exactly the header's cells, or there is no table.
    if (hasPipe(head.text) && next?.adjacent && isDelimiterRow(next.text) && cellCount(head.text) === cellCount(next.text)) {
      const rows = [head.text, next.text];
      index += 2;
      while (index < lines.length && lines[index]!.adjacent && hasPipe(lines[index]!.text)) rows.push(lines[index++]!.text);
      index -= 1;
      blocks.push({ kind: 'table', lines: rows });
    } else {
      blocks.push({ kind: 'line', lines: [head.text] });
    }
  }
  const kept: Block[] = [];
  const elide = () => { if (kept.at(-1)?.lines[0] !== '…') kept.push({ kind: 'table', lines: ['…'] }); };
  let used = 0;
  let truncated = false;
  for (const block of blocks) {
    if (used >= SUMMARY_LINES) {
      truncated = true;
      break;
    }
    if (block.kind === 'table') {
      // A cut row or a missing row breaks a table: it fits whole, or an ellipsis stands in for it.
      if (used + block.lines.length > SUMMARY_LINES || block.lines.some((row) => row.length > SUMMARY_LINE_CHARS)) elide();
      else {
        kept.push(block);
        used += block.lines.length;
      }
      continue;
    }
    kept.push({ kind: 'line', lines: block.lines.map(cutLine) });
    used += 1;
  }
  if (truncated && kept.at(-1)?.lines[0] !== '…') kept.push({ kind: 'line', lines: ['…'] });
  // A table (or the ellipsis standing in for one) gets a blank line on both sides, or the next line joins it.
  let out = kept[0]!.lines.join('\n');
  for (let index = 1; index < kept.length; index += 1) {
    const apart = kept[index]!.kind === 'table' || kept[index - 1]!.kind === 'table';
    out += `${apart ? '\n\n' : '\n'}${kept[index]!.lines.join('\n')}`;
  }
  return out;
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
  const waits = new Map<string, string>();
  // A wait is not routine news: the manager hears every question a routine's task raises (unmarked-turn.ts).
  const onWait = (run: RunRecord, automationId: string) => {
    const ask = run.status === 'waiting' && !run.archived && !run.dispatch?.parentRunId ? openTaskAsks(run.asks).at(-1) : undefined;
    if (!ask) {
      waits.delete(run.id);
      return;
    }
    if (waits.get(run.id) === ask.requestId || !watch.followWait || !watch.enabled()) return;
    waits.set(run.id, ask.requestId);
    setImmediate(() => {
      void Promise.resolve(watch.projectId()).then((projectId) => {
        const managerId = routineManagerOf(watch.automation(automationId), watch.goalOf?.(projectId, automationId));
        if (managerId) watch.followWait?.(managerId, projectId, run);
      }).catch((error) => console.warn(`[cezar] automation wait for ${run.id}: ${error instanceof Error ? error.message : String(error)}`));
    });
  };
  const onRun = (run: RunRecord) => {
    const waitingFor = automationIdOf(run);
    if (waitingFor) onWait(run, waitingFor);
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
