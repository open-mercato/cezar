import type { AgentEvent } from '../core/agent-runner.ts';

/**
 * The stall watchdog's pure half: what counts as agent output, and when silence means stuck.
 * The engine half (`RunManager.checkStalls`) owns the timer, the restart and the hand-off.
 * Live run 78b662fd sat `running` for over an hour twice with a silent Cursor turn and no children.
 */

/** A tool call still open (a long build, test or silent command) is the agent working: it gets this many windows. */
export const OPEN_TOOL_STALL_FACTOR = 6;
/** How often the engine looks. Coarse on purpose: the window is minutes, and a scan is cheap. */
export const STALL_CHECK_INTERVAL_MS = 60_000;

export interface AgentOutputTracker {
  /** Epoch ms of the last frame the agent produced (or the session launch). */
  lastOutputAt?: number;
  /** Tool calls started and not yet answered. */
  openToolCalls?: Set<string>;
}

/** Record one agent event: every event is output, and tool calls are tracked until their result. */
export function noteAgentOutput(tracker: AgentOutputTracker, event: AgentEvent, now: number = Date.now()): void {
  tracker.lastOutputAt = now;
  if (event.type === 'tool-call') (tracker.openToolCalls ??= new Set()).add(event.id);
  else if (event.type === 'tool-result') tracker.openToolCalls?.delete(event.toolCallId);
  else if (event.type === 'turn-end' || event.type === 'done') tracker.openToolCalls?.clear();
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
}

/** Whether a run is stalled at `now` under a `limitMs` silence window (0 or less disables it). */
export function isStalled(probe: StallProbe, limitMs: number, now: number = Date.now()): boolean {
  if (!(limitMs > 0)) return false;
  if (!probe.runningTurn || !probe.sessionLive || probe.inFlightChildren || probe.checkInProgress) return false;
  if (probe.lastOutputAt === undefined) return false;
  const window = probe.openToolCalls > 0 ? limitMs * OPEN_TOOL_STALL_FACTOR : limitMs;
  return now - probe.lastOutputAt >= window;
}

export const STALL_RESUME_PROMPT =
  'Sent automatically by cezar: this task stopped producing output while it was running, so cezar restarted its agent. Use the handoff, conversation and existing worktree to pick up where it stopped, including any message that arrived meanwhile. If a user decision was pending, wait for their answer.';

export function stalledNote(minutes: number): string {
  return `stalled: no agent output for ${minutes}m and no running children — restarting the agent once`;
}

export function stalledNeedsYouNote(minutes: number): string {
  return `needs you: stalled — no agent output for ${minutes}m again after an automatic restart. Send a message or Continue to resume it.`;
}
