import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentEvent } from '../core/agent-runner.ts';
import type { UiEvent } from '../core/ui-events.ts';
import { agentHomePaths } from '../paths.ts';

/**
 * The stall watchdog's pure half: what counts as agent output, and when silence means stuck.
 * The engine half (`RunManager.checkStalls`) owns the timer, the restart and the hand-off.
 * Live run 78b662fd sat `running` for over an hour twice with a silent Cursor turn and no children.
 */

/** A tool call still open (or async subagent/background work launched in this turn) gets this many windows. */
export const OPEN_TOOL_STALL_FACTOR = 6;
/** How often the engine looks. Coarse on purpose: the window is minutes, and a scan is cheap. */
export const STALL_CHECK_INTERVAL_MS = 60_000;
/** Cap on tracked subagent IDs per turn so `statSync` scans stay bounded. */
export const MAX_TRACKED_SUBAGENTS = 32;
/** Sliding-window cap on automatic stall restarts inside long turns that make tool progress between stalls. */
export const MAX_STALL_RESTARTS_PER_HOUR = 2;
export const STALL_RESTART_WINDOW_MS = 60 * 60_000;

const STRICT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUBAGENT_CONVERSATION_RE = /\bconversation\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi;
const BACKGROUND_RESULT_RE =
  /\bStatus:\s*RUNNING\b|\b(?:running|started|continu(?:e|ing)\s+running)\s+in\s+the\s+background\b|\bbackgrounded\s+as\s+task\b/i;
const SUBAGENT_TOOLS = new Set(['Task', 'invoke_subagent', 'Agent']);
const BACKGROUND_CMD_TOOLS = new Set(['Bash', 'run_command', 'manage_task']);
const UI_ACTIVITY_EVENTS = new Set<UiEvent['type']>([
  'turn.started',
  'item.started',
  'item.delta',
  'item.updated',
  'item.completed',
  'plan.updated',
  'image',
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export interface AgentOutputTracker {
  /** Epoch ms of the last frame the agent produced (or the session launch). */
  lastOutputAt?: number;
  /** Tool calls started and not yet answered. */
  openToolCalls?: Set<string>;
  /** Tool names of open calls so `tool-result` can inspect async subagent/background launches. */
  openToolNames?: Map<string, string>;
  /**
   * Async work (background subagents, background shell commands, timers) launched in this turn
   * whose `tool-result` returned immediately while the session waits silently for completion.
   */
  pendingAsyncWork?: boolean;
  /**
   * Antigravity subagent conversation UUIDs launched during the current turn; their
   * `transcript.jsonl` mtime advances while the subagent works even when parent stdout is silent.
   */
  antigravitySubagents?: Set<string>;
}

/** Reset per-session output tracking whenever a fresh or restarted agent session attaches. */
export function resetAgentOutputTracker(tracker: AgentOutputTracker, now: number = Date.now()): void {
  tracker.lastOutputAt = now;
  tracker.openToolCalls = undefined;
  tracker.openToolNames = undefined;
  tracker.pendingAsyncWork = undefined;
  tracker.antigravitySubagents = undefined;
}

function trackAntigravitySubagent(tracker: AgentOutputTracker, id: string): void {
  if (!STRICT_UUID_RE.test(id)) return;
  const set = (tracker.antigravitySubagents ??= new Set());
  if (set.has(id)) {
    set.delete(id);
    set.add(id);
    return;
  }
  if (set.size >= MAX_TRACKED_SUBAGENTS) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(id);
}

function extractRunningSubagentIds(result: string): string[] | 'none' | null {
  if (/\bYou have 0 active subagent/i.test(result)) return 'none';
  const start = result.indexOf('[');
  const end = result.lastIndexOf(']');
  if (start === -1 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(result.slice(start, end + 1));
    if (!Array.isArray(parsed)) return null;
    const ids: string[] = [];
    for (const entry of parsed) {
      if (!isRecord(entry)) continue;
      const state = typeof entry.state === 'string' ? entry.state.toLowerCase() : '';
      const id = typeof entry.conversationId === 'string' ? entry.conversationId : '';
      if ((state === 'running' || state === 'working') && STRICT_UUID_RE.test(id)) ids.push(id);
    }
    return ids;
  } catch {
    return null;
  }
}

/** Record one agent event: every event is output, and tool calls / async launches are tracked until turn end. */
export function noteAgentOutput(tracker: AgentOutputTracker, event: AgentEvent, now: number = Date.now()): void {
  tracker.lastOutputAt = now;
  if (event.type === 'tool-call') {
    (tracker.openToolCalls ??= new Set()).add(event.id);
    (tracker.openToolNames ??= new Map()).set(event.id, event.tool);
    if (event.tool === 'schedule') {
      tracker.pendingAsyncWork = true;
    } else if (isRecord(event.input) && event.input.run_in_background === true) {
      tracker.pendingAsyncWork = true;
    } else if (event.tool === 'manage_subagents' && isRecord(event.input)) {
      if (event.input.Action === 'kill_all') {
        tracker.antigravitySubagents?.clear();
      } else if (event.input.Action === 'kill' && Array.isArray(event.input.ConversationIds)) {
        for (const id of event.input.ConversationIds) {
          if (typeof id === 'string') tracker.antigravitySubagents?.delete(id);
        }
      }
    }
  } else if (event.type === 'tool-result') {
    const tool = tracker.openToolNames?.get(event.toolCallId);
    tracker.openToolCalls?.delete(event.toolCallId);
    tracker.openToolNames?.delete(event.toolCallId);
    if (!event.isError && typeof event.result === 'string' && tool) {
      if (SUBAGENT_TOOLS.has(tool)) {
        SUBAGENT_CONVERSATION_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = SUBAGENT_CONVERSATION_RE.exec(event.result)) !== null) {
          const id = match[1];
          if (id) {
            trackAntigravitySubagent(tracker, id);
            tracker.pendingAsyncWork = true;
          }
        }
      } else if (tool === 'manage_subagents') {
        const running = extractRunningSubagentIds(event.result);
        if (running === 'none') {
          tracker.antigravitySubagents?.clear();
        } else if (Array.isArray(running)) {
          tracker.antigravitySubagents?.clear();
          for (const id of running) trackAntigravitySubagent(tracker, id);
          if (running.length > 0) tracker.pendingAsyncWork = true;
        }
      } else if (BACKGROUND_CMD_TOOLS.has(tool) && BACKGROUND_RESULT_RE.test(event.result)) {
        tracker.pendingAsyncWork = true;
      }
    }
  } else if (event.type === 'turn-end' || event.type === 'done') {
    tracker.openToolCalls?.clear();
    tracker.openToolNames?.clear();
    tracker.pendingAsyncWork = false;
    tracker.antigravitySubagents?.clear();
  }
}

/** Streamed v2 UI activity (text/reasoning deltas, item updates) also proves the agent is alive. */
export function noteUiEvent(tracker: AgentOutputTracker, event: UiEvent, now: number = Date.now()): void {
  if (!UI_ACTIVITY_EVENTS.has(event.type)) return;
  tracker.lastOutputAt = Math.max(tracker.lastOutputAt ?? 0, now);
}

/**
 * Latest `mtimeMs` across Antigravity subagent transcripts launched in the current turn.
 * `agy` keeps parent stdout silent while an async `invoke_subagent` works, while the subagent
 * writes every step to `<antigravityHome>/brain/<uuid>/.system_generated/logs/transcript.jsonl`.
 */
export function latestAntigravitySubagentActivityMs(
  subagentIds: ReadonlySet<string> | undefined,
  antigravityHome: string = agentHomePaths().antigravity,
): number | undefined {
  if (!subagentIds || subagentIds.size === 0) return undefined;
  let latest: number | undefined;
  for (const id of subagentIds) {
    if (!STRICT_UUID_RE.test(id)) continue;
    try {
      const mtimeMs = statSync(join(antigravityHome, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl')).mtimeMs;
      if (Number.isFinite(mtimeMs) && (latest === undefined || mtimeMs > latest)) latest = mtimeMs;
    } catch {
      // Transcript absent or relocated — fall back gracefully to the 6x pendingAsyncWork window.
    }
  }
  return latest;
}

export interface StallProbe {
  /** The record reads `running` with no `monitoring` activity: a turn should be producing output. */
  runningTurn: boolean;
  /** A session was launched for this owner and has not settled. */
  sessionLive: boolean;
  /** A dispatched child is still working: the parent is waiting, not stuck. */
  inFlightChildren: boolean;
  /** A check step (no agent output by design) is running. */
  checkInProgress: boolean;
  lastOutputAt: number | undefined;
  openToolCalls: number;
  /** Async background work (subagents, background shell commands, timers) launched in this turn. */
  pendingAsyncWork?: boolean;
}

/** Effective silence window (ms): 6× base while a tool call or async background work is active. */
export function stallWindowMs(probe: Pick<StallProbe, 'openToolCalls' | 'pendingAsyncWork'>, limitMs: number): number {
  return probe.openToolCalls > 0 || probe.pendingAsyncWork === true ? limitMs * OPEN_TOOL_STALL_FACTOR : limitMs;
}

/** Whether a run is stalled at `now` under a `limitMs` silence window (0 or less disables it). */
export function isStalled(probe: StallProbe, limitMs: number, now: number = Date.now()): boolean {
  if (!(limitMs > 0)) return false;
  if (!probe.runningTurn || !probe.sessionLive || probe.inFlightChildren || probe.checkInProgress) return false;
  if (probe.lastOutputAt === undefined) return false;
  return now - probe.lastOutputAt >= stallWindowMs(probe, limitMs);
}

export const STALL_RESUME_PROMPT =
  'Sent automatically by cezar: this task stopped producing output while it was running, so cezar restarted its agent. Use the handoff, conversation and existing worktree to pick up where it stopped, including any message that arrived meanwhile. If a user decision was pending, wait for their answer.';

export function stalledNote(minutes: number): string {
  return `stalled: no agent output for ${minutes}m and no running children — restarting the agent once`;
}

export function stalledNeedsYouNote(minutes: number): string {
  return `needs you: stalled — no agent output for ${minutes}m again after an automatic restart. Send a message or Continue to resume it.`;
}
