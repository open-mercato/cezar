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
  /** A run waits on someone: its manager (linked, else the project's workspace) follows it from there, whatever the report mode. */
  followWait?: (linkedManagerId: string | undefined, projectId: string, run: RunRecord) => void;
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
        // Follow-ups are read first (they feed the checklist); then every control line goes (item-c466d0).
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

/** A goal chat's few lines from a run's last message: no headings' hashes, no code fences (#uc=goal-routines). */
export function condenseRunText(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const lines: string[] = [];
  let fenced = false;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    const line = raw.replace(/^\s*#{1,6}\s+/, '').trimEnd();
    if (!fenced && line.trim()) lines.push(line);
  }
  if (lines.length === 0) return undefined;
  const kept = lines.slice(0, SUMMARY_LINES).map((line) => (line.length > SUMMARY_LINE_CHARS ? `${line.slice(0, SUMMARY_LINE_CHARS - 1).trimEnd()}…` : line));
  return lines.length > SUMMARY_LINES ? `${kept.join('\n')}\n…` : kept.join('\n');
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
        watch.followWait?.(routineManagerOf(watch.automation(automationId), watch.goalOf?.(projectId, automationId)), projectId, run);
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
