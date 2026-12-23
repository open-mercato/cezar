import type {
  AutomationCostSummary,
  AutomationSavingsSignal,
  AutomationTokenTrendPoint,
} from '@open-mercato/cezar-contract';
import type { RunEvent, RunRecord } from '../runs/store.ts';
import type { AutomationDefinition, AutomationLogRecord } from './types.ts';
import { weekStart } from './stats.ts';
import { foldRepeatDuplicates, logRoundKind, runBelongsElsewhere } from './log-outcome.ts';

/**
 * Savings signals and token trend computation for automation-to-script conversion.
 * Computed purely from existing logs, runs and event logs — zero tokens spent.
 */

const DAY_MS = 24 * 60 * 60_000;
const WEEK_MS = 7 * DAY_MS;
const TWO_WEEKS_MS = 14 * DAY_MS;

export const SIGNAL_MIN_TOKENS_PER_WEEK = 20_000;
export const SUGGEST_MIN_TOKENS_PER_WEEK = 50_000;
export const SUGGEST_MIN_RUNS_14D = 5;
export const SUGGEST_MIN_NOTHING_SHARE = 0.6;
export const OFTEN_IDLE_MIN_SHARE = 0.5;
export const HISTORY_SAMPLE_LIMIT = 10;
/** Cost alone justifies a conversion offer above either bound, even when every run acts. */
export const HIGH_COST_MIN_TOKENS_PER_WEEK = 1_000_000;
export const HIGH_COST_MIN_TOKENS_PER_RUN = 250_000;
/** Bounds for walking a workflow run's step child runs when collecting commands. */
export const CHILD_RUN_COMMAND_LIMIT = 20;
const CHILD_RUN_MAX_DEPTH = 3;

const NOTHING_PHRASES = /\b(nothing to do|nothing to fix|nothing to delete|nothing to change|no changes|no new|nothing new|no advisories|all up to date|already up to date|no broken links|no issues found|zero issues)\b/i;

/** Heuristic: did an agent run end with nothing to do? */
export function runFoundNothing(run: RunRecord | undefined, log: AutomationLogRecord): boolean {
  if (log.result === 'nothing-to-do') return true;
  if (!run) return false;
  if (run.status === 'failed' || run.status === 'cancelled') return false;
  if (run.pullRequestUrl || run.prNumber) return false;
  if (run.diffStat && run.diffStat.files > 0) return false;
  const msg = (run.titleSummary ?? log.reason ?? '').trim();
  if (msg && NOTHING_PHRASES.test(msg)) return true;
  return false;
}

/** Extract shell commands run by an agent from its NDJSON events (bounded). */
export function extractRunCommands(events: readonly RunEvent[], maxLines = 200): string[] {
  const commands: string[] = [];
  for (const event of events) {
    if (commands.length >= maxLines) break;
    if (event.type !== 'tool-call') continue;
    const tool = String(event.tool ?? '').toLowerCase();
    const input = event.input;
    if (tool === 'bash' || tool === 'shell' || tool === 'run_command' || tool === 'exec') {
      const cmd = typeof input === 'string'
        ? input
        : input && typeof input === 'object'
          ? String((input as Record<string, unknown>).command ?? (input as Record<string, unknown>).cmd ?? '')
          : '';
      const clean = cmd.trim().split('\n')[0]?.trim();
      if (clean) commands.push(clean.slice(0, 200));
    }
  }
  return commands;
}

export interface RunCommandSource {
  readEvents(runId: string): readonly RunEvent[];
  listRuns(): readonly RunRecord[];
}

export interface RunStepCommands {
  runId: string;
  label: string;
  commands: string[];
}

/**
 * Commands of a routine's run AND its workflow step child runs (`dispatch.parentRunId`, found
 * through the run tree or `step-start.childRunId`), bounded to `maxLines` commands in total.
 */
export function collectRunCommands(
  source: RunCommandSource,
  rootRunId: string,
  maxLines = 200,
  runs: readonly RunRecord[] = source.listRuns(),
): { commands: string[]; rootCommands: string[]; steps: RunStepCommands[] } {
  const commands: string[] = [];
  let rootCommands: string[] = [];
  const steps: RunStepCommands[] = [];
  const childrenOf = new Map<string, RunRecord[]>();
  const byId = new Map<string, RunRecord>();
  for (const run of runs) {
    byId.set(run.id, run);
    const parent = run.dispatch?.parentRunId;
    if (!parent) continue;
    const list = childrenOf.get(parent) ?? [];
    list.push(run);
    childrenOf.set(parent, list);
  }
  const visited = new Set<string>([rootRunId]);
  const queue: Array<{ runId: string; label?: string; depth: number }> = [{ runId: rootRunId, depth: 0 }];
  let childCount = 0;
  while (queue.length && commands.length < maxLines) {
    const { runId, label, depth } = queue.shift()!;
    const events = source.readEvents(runId);
    const own = extractRunCommands(events, maxLines - commands.length);
    commands.push(...own);
    if (depth === 0) rootCommands = own;
    if (depth > 0 && own.length) steps.push({ runId, label: label ?? runId, commands: own });
    if (depth >= CHILD_RUN_MAX_DEPTH) continue;
    const labels = new Map<string, string>();
    for (const event of events) {
      if (event.type === 'step-start' && typeof event.childRunId === 'string') {
        labels.set(event.childRunId, String(event.name ?? event.stepId ?? event.childRunId));
      }
    }
    const childIds = [...labels.keys(), ...(childrenOf.get(runId) ?? []).map((r) => r.id)];
    for (const childId of childIds) {
      if (visited.has(childId) || childCount >= CHILD_RUN_COMMAND_LIMIT) continue;
      visited.add(childId);
      childCount += 1;
      const child = byId.get(childId);
      queue.push({ runId: childId, label: labels.get(childId) ?? child?.title ?? childId, depth: depth + 1 });
    }
  }
  return { commands, rootCommands, steps };
}

/** "220 M" / "640 k" — matches the cockpit's `formatTokensK`. */
export function formatTokenAmount(tokens: number): string {
  const k = tokens / 1000;
  if (k >= 1000) {
    const m = k / 1000;
    return `${m >= 10 ? Math.round(m) : m.toFixed(1).replace(/\.0$/, '')} M`;
  }
  return `${Math.round(k)} k`;
}

function commandSignature(cmd: string): string {
  const tokens = cmd.trim().split(/\s+/);
  if (!tokens.length) return '';
  // Take first 2 tokens (e.g., "npm audit", "gh pr", "git fetch") for grouping
  return tokens.slice(0, 2).join(' ');
}

function isReadOnlyCommand(cmd: string): boolean {
  return /^(gh\s+(pr|issue|run|release|api)\s+(list|view)|npm\s+(audit|outdated|ls)|git\s+(fetch|status|log|diff|for-each-ref|merge-base)|cat\s|head\s|rg\s|grep\s|ls\s|find\s|curl\s)/.test(cmd.trim());
}

/** A script gate: quiet checks start no agent and cost nothing, so per run means per agent run. */
export function isScriptGate(definition: Pick<AutomationDefinition, 'prepare'>): boolean {
  return Boolean(definition.prepare && definition.prepare.agentWhen !== 'never');
}

/** A round the gate ran: its script left a trace, after any conversion. Agent runs from before the
 *  gate was added are judged as agent rounds, by what they did. */
export function isGateRow(definition: Pick<AutomationDefinition, 'prepare' | 'conversion'>, row: AutomationLogRecord): boolean {
  if (!isScriptGate(definition)) return false;
  const appliedAtMs = definition.conversion?.appliedAt ? Date.parse(definition.conversion.appliedAt) : NaN;
  const ts = Date.parse(row.ts);
  if (Number.isFinite(appliedAtMs) && Number.isFinite(ts) && ts < appliedAtMs) return false;
  return Boolean(row.script || row.itemKey || row.result === 'nothing-to-do' || row.result === 'script-ok');
}

/** A round that started an agent run that still exists; for a gate, only the gate's own rounds. */
export function isSampledAgentRow(definition: Pick<AutomationDefinition, 'prepare' | 'conversion'>, row: AutomationLogRecord, hasRun: (runId: string, row: AutomationLogRecord) => boolean): boolean {
  return Boolean(row.runId && hasRun(row.runId, row)) && (!isScriptGate(definition) || isGateRow(definition, row));
}

/** The newest agent runs the signals, the command collection and the converter all read. */
export function sampleAgentRows(definition: Pick<AutomationDefinition, 'prepare' | 'conversion'>, logs: readonly AutomationLogRecord[], hasRun: (runId: string, row: AutomationLogRecord) => boolean, limit = HISTORY_SAMPLE_LIMIT): AutomationLogRecord[] {
  return [...logs]
    .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts) || b.seq - a.seq)
    .filter((row) => logRoundKind(row) !== null && isSampledAgentRow(definition, row, hasRun))
    .slice(0, limit);
}

/** Where the trend's weekly bars start: the start of the week holding the two-week edge, so the
 *  oldest bar is a whole week, not cut at the edge. Cost's history reads at least this far back. */
export function trendWindowStart(now: number, timeZone: string): number {
  return weekStart(now - TWO_WEEKS_MS, timeZone);
}

/**
 * A run's tokens with the tasks it dispatched (`dispatch.parentRunId`), walked over `runs` (its own
 * project) and bounded like the command walk. Cost and the converter's history read this one figure.
 */
export function runTreeTokens(runs: readonly RunRecord[]): (run: RunRecord | undefined) => number {
  const childrenOf = new Map<string, RunRecord[]>();
  for (const run of runs) {
    const parent = run.dispatch?.parentRunId;
    if (!parent) continue;
    const list = childrenOf.get(parent);
    if (list) list.push(run);
    else childrenOf.set(parent, [run]);
  }
  return (run) => {
    if (!run) return 0;
    let total = 0;
    const seen = new Set<string>();
    const queue = [run];
    while (queue.length && seen.size < CHILD_RUN_COMMAND_LIMIT) {
      const next = queue.shift()!;
      if (seen.has(next.id)) continue;
      seen.add(next.id);
      total += typeof next.tokensUsed === 'number' ? next.tokensUsed : 0;
      queue.push(...(childrenOf.get(next.id) ?? []));
    }
    return total;
  };
}

export interface ComputeAutomationCostInput {
  definition: AutomationDefinition;
  logs: readonly AutomationLogRecord[];
  runs: readonly RunRecord[];
  /** A row's project's runs (`projectId`, this project included); `undefined` when it is gone. */
  runsInProject?: (projectId: string) => readonly RunRecord[] | undefined;
  /** Optional commands per runId (extracted from NDJSON event logs). */
  commandsByRunId?: ReadonlyMap<string, readonly string[]>;
  now: number;
  timeZone: string;
  dismissedUntil?: string;
}

export function computeAutomationCost(input: ComputeAutomationCostInput): AutomationCostSummary {
  const { definition, now, timeZone, dismissedUntil } = input;
  // A row's run lives in the project that printed it (a multi-project fan-out), else in this one.
  type RunIndex = { byId: ReadonlyMap<string, RunRecord>; tokens: (run: RunRecord | undefined) => number };
  const indexOf = (runs: readonly RunRecord[]): RunIndex => ({ byId: new Map(runs.map((r) => [r.id, r] as const)), tokens: runTreeTokens(runs) });
  const home = indexOf(input.runs);
  const ownTokensOnly: RunIndex = { byId: home.byId, tokens: (run) => (typeof run?.tokensUsed === 'number' ? run.tokensUsed : 0) };
  const otherIndexes = new Map<string, RunIndex | undefined>();
  const indexFor = (row: AutomationLogRecord): RunIndex => {
    const pid = row.projectId;
    if (!pid || !input.runsInProject) return home;
    if (!otherIndexes.has(pid)) {
      const runs = input.runsInProject(pid);
      // A project no longer reachable (removed from the routine, deleted): its runs' own tokens only,
      // never a sub-task walk over this project's runs.
      otherIndexes.set(pid, runs === input.runs ? home : runs ? indexOf(runs) : ownTokensOnly);
    }
    return otherIndexes.get(pid)!;
  };
  const runOf = (row: AutomationLogRecord) => (row.runId ? indexFor(row).byId.get(row.runId) : undefined);
  // The Runs list's rounds, classified the same way (`logRoundKind`) and skipping a run another
  // automation or receipt started (`runBelongsElsewhere`), so the counts agree.
  const defLogs = foldRepeatDuplicates(
    input.logs
      .filter((row) => row.automationId === definition.id)
      .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts) || b.seq - a.seq),
  ).filter((row) => logRoundKind(row) !== null && !runBelongsElsewhere(row, runOf(row), definition.id));

  const since7d = now - WEEK_MS;
  const since14d = now - TWO_WEEKS_MS;
  const appliedAtIso = definition.conversion?.appliedAt;
  const appliedAtMs = appliedAtIso ? Date.parse(appliedAtIso) : NaN;
  const gated = isScriptGate(definition);
  const gateRow = (row: AutomationLogRecord) => isGateRow(definition, row);

  // A run's tokens include the tasks it dispatched (`runTreeTokens`).
  const rowTokens = (row: AutomationLogRecord) => indexFor(row).tokens(runOf(row));
  const hasRun = (runId: string, row?: AutomationLogRecord) => (row ? indexFor(row) : home).byId.has(runId);
  const sampledAgentRow = (row: AutomationLogRecord) => isSampledAgentRow(definition, row, hasRun);

  // Token usage in the last 7 days
  let tokensThisWeek = 0;
  const weekRows: AutomationLogRecord[] = [];
  for (const row of defLogs) {
    const ts = Date.parse(row.ts);
    if (!Number.isFinite(ts) || ts < since7d) continue;
    weekRows.push(row);
    tokensThisWeek += rowTokens(row);
  }
  const runsIn7d = weekRows.length;

  // The nothing-to-do share reads the whole week, like the Runs list: a frequent gate's newest rows
  // are all quiet checks. A week with no rounds falls back to the newest occurrences.
  const windowRows = weekRows.length ? weekRows : defLogs.slice(0, HISTORY_SAMPLE_LIMIT);
  const quiet = (row: AutomationLogRecord) => {
    const kind = logRoundKind(row);
    if (kind === 'quiet') return true;
    // A gate's agent run started because its script found work: it did something.
    return kind === 'acted' && !gateRow(row) && runFoundNothing(runOf(row), row);
  };
  const nothingShare = windowRows.length ? Math.round((windowRows.filter(quiet).length / windowRows.length) * 100) : null;
  // Per run: this week's agent runs, else the newest in the history, so a quiet week keeps a figure.
  const weekAgentRows = windowRows.filter(sampledAgentRow);
  const perRunRows = weekAgentRows.length ? weekAgentRows : defLogs.filter(sampledAgentRow).slice(0, HISTORY_SAMPLE_LIMIT);
  const tokensPerRun = perRunRows.length ? Math.round(perRunRows.reduce((sum, row) => sum + rowTokens(row), 0) / perRunRows.length) : 0;
  // Signals judge the newest agent runs, not the quiet checks between them.
  const agentSampled = sampleAgentRows(definition, defLogs, hasRun);

  // Estimate weekly cadence from 14d logs
  const runsIn14d = defLogs.filter((row) => {
    const ts = Date.parse(row.ts);
    return Number.isFinite(ts) && ts >= since14d;
  });
  const perWeek = runsIn7d > 0 ? runsIn7d : Math.round((runsIn14d.length / 2) * 10) / 10;

  // Effective weekly tokens (use 7d actual, or project from sampled runs if 7d window is sparse)
  const agentShare = windowRows.length ? windowRows.filter((row) => Boolean(row.runId && hasRun(row.runId, row))).length / windowRows.length : 0;
  const effectiveWeeklyTokens = tokensThisWeek > 0 ? tokensThisWeek : Math.round(tokensPerRun * agentShare * perWeek);

  // Consecutive script failures (after conversion / prepare script; stop at appliedAt so Fix script clears old failures)
  let consecutiveScriptFailures = 0;
  let failingSince: string | undefined;
  let lastScriptError: string | undefined;
  if (definition.prepare) {
    for (const row of defLogs) {
      if (!row.script) continue;
      const rowTs = Date.parse(row.ts);
      if (Number.isFinite(appliedAtMs) && Number.isFinite(rowTs) && rowTs < appliedAtMs) break;
      if (row.script.verdict === 'failed') {
        consecutiveScriptFailures += 1;
        failingSince = row.ts;
        if (!lastScriptError) {
          const tailLine = row.script.stderrTail?.trim().split('\n').at(-1)?.trim();
          lastScriptError = tailLine || row.reason || `exit code ${row.script.exitCode}`;
        }
      } else {
        break;
      }
    }
  }

  // Savings signals (only when >= 20k tokens/week and not currently converted without revert)
  const isConverted = Boolean(definition.conversion && !definition.conversion.revertedAt);
  let signal: AutomationSavingsSignal | null = null;

  // A gate's quiet week spends nothing, but an expensive agent run is still worth a look.
  const expensiveGateRun = gated && tokensPerRun >= HIGH_COST_MIN_TOKENS_PER_RUN;
  if (!isConverted && (effectiveWeeklyTokens >= SIGNAL_MIN_TOKENS_PER_WEEK || expensiveGateRun) && windowRows.length >= 2) {
    const agentRuns14d = runsIn14d.filter((row) => Boolean(runOf(row)));
    const agentNothing14d = agentRuns14d.filter((row) => runFoundNothing(runOf(row), row)).length;
    const isDismissed = Boolean(dismissedUntil && Date.parse(dismissedUntil) > now);

    const buildSuggest = (): string | undefined => {
      if (isDismissed) return undefined;
      if (
        agentRuns14d.length >= SUGGEST_MIN_RUNS_14D &&
        agentNothing14d / agentRuns14d.length >= SUGGEST_MIN_NOTHING_SHARE &&
        effectiveWeeklyTokens >= SUGGEST_MIN_TOKENS_PER_WEEK
      ) {
        const changed = agentRuns14d.length - agentNothing14d;
        const changedText = changed === 0 ? 'changed nothing' : changed === 1 ? 'changed something once' : `changed something ${changed} times`;
        return `Ran ${agentRuns14d.length} times in two weeks, ${changedText}. A script could check first.`;
      }
      return undefined;
    };

    // Signal 1: Often idle (>= 50% of sampled runs found nothing to do)
    const agentNothingSampled = agentSampled.filter((row) => runFoundNothing(runOf(row), row)).length;
    // A gate's script already decided there was work, so its agent runs are never "idle".
    if (!gated && agentSampled.length >= 2 && agentNothingSampled / agentSampled.length >= OFTEN_IDLE_MIN_SHARE) {
      const suggest = buildSuggest();
      signal = {
        kind: 'often-idle',
        reason: `Found nothing to do in ${agentNothingSampled} of ${agentSampled.length} runs.`,
        ...(suggest ? { suggest } : {}),
      };
    }

    // Signal 2: Repeated collection (every recent run started with the same read-only command)
    if (!signal && input.commandsByRunId && agentSampled.length >= 3) {
      const firstReadOnly = agentSampled
        .map((row) => {
          const cmds = input.commandsByRunId?.get(row.runId!) ?? [];
          const ro = cmds.find(isReadOnlyCommand);
          return ro ? commandSignature(ro) : null;
        })
        .filter((s): s is string => Boolean(s));
      if (firstReadOnly.length >= 3) {
        const counts = new Map<string, number>();
        for (const sig of firstReadOnly) counts.set(sig, (counts.get(sig) ?? 0) + 1);
        const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
        if (top && top[1] >= Math.ceil(agentSampled.length * 0.75)) {
          signal = {
            kind: 'repeated-collection',
            reason: `Every run started by running ${top[0]} before deciding.`,
          };
        }
      }
    }

    // Signal 3: Mechanical outcome (every recent run ran the same set of commands)
    if (!signal && input.commandsByRunId && agentSampled.length >= 3) {
      const signatures = agentSampled
        .map((row) => {
          const cmds = input.commandsByRunId?.get(row.runId!) ?? [];
          if (!cmds.length) return '';
          return [...new Set(cmds.map(commandSignature))].slice(0, 5).join(' → ');
        })
        .filter(Boolean);
      if (signatures.length >= 3) {
        const counts = new Map<string, number>();
        for (const sig of signatures) counts.set(sig, (counts.get(sig) ?? 0) + 1);
        const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
        if (top && top[1] >= Math.ceil(agentSampled.length * 0.75)) {
          signal = {
            kind: 'mechanical-outcome',
            reason: 'Every run ran the same commands and made the same kind of decision.',
          };
        }
      }
    }

    // Signal 4: High cost — expensive enough that a cheaper version is worth asking for even
    // when every run acts (the more specific signals above give a better reason, so they win).
    // A gate already skips the agent on quiet checks: only an expensive agent run is worth a nudge (prototype r7).
    if (!signal) {
      if (!gated && effectiveWeeklyTokens >= HIGH_COST_MIN_TOKENS_PER_WEEK) {
        signal = { kind: 'high-cost', reason: `Uses about ${formatTokenAmount(effectiveWeeklyTokens)} tokens a week.` };
      } else if (tokensPerRun >= HIGH_COST_MIN_TOKENS_PER_RUN) {
        signal = { kind: 'high-cost', reason: `Uses about ${formatTokenAmount(tokensPerRun)} tokens ${gated ? 'each time the agent starts' : 'a run'}.` };
      }
    }
  }

  // Trend graph: weekly bars over the two weeks of the totals, from their first week's start (plus the newest 40 rows, so an
  // infrequent routine keeps a history); the per-run view skips a gate's free quiet checks.
  const point = (row: AutomationLogRecord): AutomationTokenTrendPoint => {
    const ts = Date.parse(row.ts);
    const tokens = row.result === 'nothing-to-do' || row.result === 'script-ok' ? 0 : rowTokens(row);
    return {
      label: formatShortDate(row.ts),
      at: row.ts,
      tokens,
      postConversion: Number.isFinite(appliedAtMs) && Number.isFinite(ts) && ts >= appliedAtMs,
      failed: row.script?.verdict === 'failed',
    };
  };
  const trendSince = trendWindowStart(now, timeZone);
  const trendRows = defLogs.filter((row, index) => index < 40 || Date.parse(row.ts) >= trendSince);
  const trendPoints = trendRows.map((row) => ({ row, pt: point(row) })).reverse();
  const runPoints = trendPoints
    .filter(({ row, pt }) => !gated || Boolean(row.runId) || pt.failed || !gateRow(row))
    .slice(-40)
    .map(({ pt }) => pt);

  const weekBuckets = new Map<string, { at: string; tokens: number; postConversion: boolean; failed: boolean }>();
  for (const { pt } of trendPoints) {
    const ts = Date.parse(pt.at);
    if (!Number.isFinite(ts)) continue;
    const ws = weekStart(ts, timeZone);
    const key = `${ws}:${pt.postConversion ? 'post' : 'pre'}`;
    const existing = weekBuckets.get(key);
    if (existing) {
      existing.tokens += pt.tokens;
      existing.failed = existing.failed || pt.failed;
    } else {
      weekBuckets.set(key, {
        at: new Date(ws).toISOString(),
        tokens: pt.tokens,
        postConversion: pt.postConversion,
        failed: pt.failed,
      });
    }
  }
  const weekPoints: AutomationTokenTrendPoint[] = [...weekBuckets.values()]
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map((b) => ({
      label: formatShortDate(b.at),
      at: b.at,
      tokens: b.tokens,
      postConversion: b.postConversion,
      failed: b.failed,
    }));

  return {
    tokensThisWeek,
    tokensPerRun,
    nothingShare,
    // What the converter will read: a gate's agent runs, else the newest rounds.
    runsSampled: Math.min(HISTORY_SAMPLE_LIMIT, gated ? agentSampled.length : windowRows.length),
    ...(gated ? { perAgentRun: true as const, agentRunsSampled: perRunRows.length } : {}),
    // No gate round has started the agent yet, but the agent version's own runs are in the history.
    ...(gated && !perRunRows.length && defLogs.some((row) => Boolean(runOf(row)) && !gateRow(row)) ? { agentRunsBeforeScript: true as const } : {}),
    perWeek,
    runsThisWeek: runsIn7d,
    signal,
    trend: {
      weeks: weekPoints,
      runs: runPoints,
      ...(appliedAtIso ? { convertedAt: appliedAtIso } : {}),
    },
    consecutiveScriptFailures,
    ...(failingSince ? { failingSince } : {}),
    ...(lastScriptError ? { lastScriptError } : {}),
  };
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export interface ManagerJobRunInput {
  id: string;
  at: string;
  text: string;
  error?: string;
  streaming?: boolean;
  /** The job turn's own tokens; absent on turns recorded before turns kept tokens. */
  tokensUsed?: number;
  commands?: ReadonlyArray<{ tool: string; summary: string }>;
  /** Tasks the turn started, each already resolved to its own run (or absent when gone). */
  startedTasks?: ReadonlyArray<{ key: string; run?: RunRecord }>;
}

/**
 * The same cost numbers and signals for a manager job: each job turn is one occurrence costing
 * its own tokens plus the tokens of the tasks it started (each task counted once).
 */
export function computeManagerJobCost(input: {
  jobId: string;
  runs: readonly ManagerJobRunInput[];
  now: number;
  timeZone: string;
}): AutomationCostSummary & { estimated: boolean } {
  const logs: AutomationLogRecord[] = [];
  const runs: RunRecord[] = [];
  const commandsByRunId = new Map<string, string[]>();
  const counted = new Set<string>();
  let estimated = false;
  const ordered = [...input.runs].filter((r) => !r.streaming).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  for (const [index, msg] of ordered.entries()) {
    // Every turn that feeds a shown figure: the sampled ones (per run) and this week's (the total).
    const shown = index < HISTORY_SAMPLE_LIMIT || Date.parse(msg.at) >= input.now - WEEK_MS;
    if (shown && msg.tokensUsed === undefined) estimated = true;
    const runId = `job-turn:${msg.id}`;
    let taskTokens = 0;
    let started = 0;
    for (const task of msg.startedTasks ?? []) {
      started += 1;
      if (counted.has(task.key)) continue;
      counted.add(task.key);
      taskTokens += task.run?.tokensUsed ?? 0;
    }
    runs.push({
      id: runId,
      status: msg.error ? 'failed' : 'done',
      tokensUsed: (msg.tokensUsed ?? 0) + taskTokens,
      titleSummary: msg.error ?? msg.text,
      // A turn that started tasks acted, whatever its reply says.
      ...(started ? { diffStat: { files: started, adds: 0, dels: 0 } } : {}),
    } as unknown as RunRecord);
    logs.push({ seq: ordered.length - index, ts: msg.at, automationId: input.jobId, revision: 1, result: 'launched', runId } as AutomationLogRecord);
    const cmds = (msg.commands ?? [])
      .filter((c) => /^(bash|shell|run_command|exec)$/i.test(c.tool))
      .map((c) => c.summary.trim().split('\n')[0]!.slice(0, 200))
      .filter(Boolean)
      .slice(0, 200);
    if (cmds.length) commandsByRunId.set(runId, cmds);
  }
  const cost = computeAutomationCost({
    definition: { id: input.jobId } as AutomationDefinition,
    logs,
    runs,
    commandsByRunId,
    now: input.now,
    timeZone: input.timeZone,
  });
  // A job has no script to fail, nor a conversion to graph.
  return { ...cost, trend: { weeks: cost.trend.weeks, runs: cost.trend.runs }, consecutiveScriptFailures: 0, estimated };
}
