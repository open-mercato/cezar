import type {
  AutomationCostSummary,
  AutomationSavingsSignal,
  AutomationTokenTrendPoint,
} from '@open-mercato/cezar-contract';
import type { RunEvent, RunRecord } from '../runs/store.ts';
import type { AutomationDefinition, AutomationLogRecord } from './types.ts';
import { weekStart } from './stats.ts';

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

const LAUNCH_RESULTS = new Set<AutomationLogRecord['result']>(['launched', 'manual', 'catch-up']);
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

export interface ComputeAutomationCostInput {
  definition: AutomationDefinition;
  logs: readonly AutomationLogRecord[];
  runs: readonly RunRecord[];
  /** Optional commands per runId (extracted from NDJSON event logs). */
  commandsByRunId?: ReadonlyMap<string, readonly string[]>;
  now: number;
  timeZone: string;
  dismissedUntil?: string;
}

export function computeAutomationCost(input: ComputeAutomationCostInput): AutomationCostSummary {
  const { definition, now, timeZone, dismissedUntil } = input;
  const runsById = new Map(input.runs.map((r) => [r.id, r] as const));
  const defLogs = input.logs
    .filter((row) => row.automationId === definition.id && (LAUNCH_RESULTS.has(row.result) || row.result === 'nothing-to-do' || row.result === 'script-ok' || row.result === 'failed'))
    .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts));

  const since7d = now - WEEK_MS;
  const since14d = now - TWO_WEEKS_MS;
  const appliedAtIso = definition.conversion?.appliedAt;
  const appliedAtMs = appliedAtIso ? Date.parse(appliedAtIso) : NaN;
  // A script gate: quiet checks start no agent and cost nothing, so per run means per agent run.
  const gated = Boolean(definition.prepare && definition.prepare.agentWhen !== 'never');

  // A run's tokens include the tasks it dispatched (`dispatch.parentRunId`), bounded.
  const childrenOf = new Map<string, RunRecord[]>();
  for (const run of input.runs) {
    const parent = run.dispatch?.parentRunId;
    if (!parent) continue;
    const list = childrenOf.get(parent);
    if (list) list.push(run);
    else childrenOf.set(parent, [run]);
  }
  const runTokens = (run: RunRecord | undefined): number => {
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
  const startedAgent = (row: AutomationLogRecord) => Boolean(row.runId && runsById.has(row.runId));
  const rowTokens = (row: AutomationLogRecord) => (row.runId ? runTokens(runsById.get(row.runId)) : 0);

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

  // Per run and the nothing-to-do share read the whole week, like the Runs list: a frequent gate's
  // newest rows are all quiet checks. A quiet week falls back to the newest occurrences.
  const windowRows = weekRows.length ? weekRows : defLogs.slice(0, HISTORY_SAMPLE_LIMIT);
  const agentRows = windowRows.filter(startedAgent);
  const tokensPerRun = agentRows.length ? Math.round(agentRows.reduce((sum, row) => sum + rowTokens(row), 0) / agentRows.length) : 0;
  // A gate's agent run started because its script found work: it did something.
  const quiet = (row: AutomationLogRecord) => row.result === 'nothing-to-do' || (!gated && runFoundNothing(row.runId ? runsById.get(row.runId) : undefined, row));
  const nothingShare = windowRows.length ? Math.round((windowRows.filter(quiet).length / windowRows.length) * 100) : null;
  // Signals judge the newest agent runs, not the quiet checks between them.
  const agentSampled = defLogs.filter(startedAgent).slice(0, HISTORY_SAMPLE_LIMIT);

  // Estimate weekly cadence from 14d logs
  const runsIn14d = defLogs.filter((row) => {
    const ts = Date.parse(row.ts);
    return Number.isFinite(ts) && ts >= since14d;
  });
  const perWeek = runsIn7d > 0 ? runsIn7d : Math.round((runsIn14d.length / 2) * 10) / 10;

  // Effective weekly tokens (use 7d actual, or project from sampled runs if 7d window is sparse)
  const agentShare = windowRows.length ? agentRows.length / windowRows.length : 0;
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

  if (!isConverted && effectiveWeeklyTokens >= SIGNAL_MIN_TOKENS_PER_WEEK && windowRows.length >= 2) {
    const agentRuns14d = runsIn14d.filter((row) => row.runId && runsById.has(row.runId));
    const agentNothing14d = agentRuns14d.filter((row) => runFoundNothing(runsById.get(row.runId!), row)).length;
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
    const agentNothingSampled = agentSampled.filter((row) => runFoundNothing(runsById.get(row.runId!), row)).length;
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

  // Trend graph: chronological runs and weekly buckets
  const chronological = [...defLogs].reverse().slice(-40);
  const runPoints: AutomationTokenTrendPoint[] = chronological.map((row) => {
    const ts = Date.parse(row.ts);
    const run = row.runId ? runsById.get(row.runId) : undefined;
    const tokens = row.result === 'nothing-to-do' || row.result === 'script-ok' ? 0 : runTokens(run);
    const postConversion = Number.isFinite(appliedAtMs) && Number.isFinite(ts) && ts >= appliedAtMs;
    const failed = row.script?.verdict === 'failed';
    return {
      label: formatShortDate(row.ts),
      at: row.ts,
      tokens,
      postConversion,
      failed,
    };
  });

  const weekBuckets = new Map<string, { at: string; tokens: number; postConversion: boolean; failed: boolean }>();
  for (const pt of runPoints) {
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
    runsSampled: Math.min(HISTORY_SAMPLE_LIMIT, windowRows.length),
    ...(gated ? { perAgentRun: true as const } : {}),
    perWeek,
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
