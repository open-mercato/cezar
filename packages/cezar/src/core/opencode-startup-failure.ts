/**
 * An `opencode serve` that exits before it listens: what the error says, and how long cezar stops
 * starting it once the same setup keeps doing so (telemetry f5c8a47a).
 */
import type { AgentEvent, AgentRunSpec, AgentSession } from './agent-runner.ts';

/** Splits cezar's own wording from the server's output, which can quote paths and anything else. */
const OUTPUT_MARKER = ' — opencode serve said:\n';
const REFUSED_PREFIX = 'opencode serve keeps exiting before it starts listening';

const TAIL_LINES = 5;
const TAIL_CHARS = 600;

export function withServeOutput(message: string, stderr: string): string {
  // eslint-disable-next-line no-control-regex
  const lines = stderr.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').split('\n').map((l) => l.trimEnd()).filter(Boolean);
  const tail = lines.slice(-TAIL_LINES).join('\n').slice(-TAIL_CHARS);
  return tail ? `${message}${OUTPUT_MARKER}${tail}` : message;
}

/** The message without the server's output: what telemetry groups on and classifiers read. */
export function withoutServeOutput(message: string): string {
  const at = message.indexOf(OUTPUT_MARKER);
  return at === -1 ? message : message.slice(0, at);
}

/** True for cezar's own "not starting it again yet" refusal — the failures behind it were reported. */
export function isServeBackoffRefusal(message: string): boolean {
  return message.includes(`opencode: ${REFUSED_PREFIX}`);
}

/** Failed starts in a row before cezar waits: one or two can still be a passing race. */
export const FAILED_STARTS_BEFORE_BACKOFF = 3;
export const BACKOFF_BASE_MS = 2 * 60_000;
/** Cap, and so the longest a fixed setup waits for its next try. */
export const BACKOFF_MAX_MS = 15 * 60_000;

interface Streak {
  failures: number;
  until: number;
  last: string;
}

const streaks = new Map<string, Streak>();

/** What decides whether two starts would fail alike: the binary, the project and the OpenCode home. */
export function startupKey(bin: string, spec: Pick<AgentRunSpec, 'cwd' | 'env'>): string {
  const cwd = (spec.cwd ?? process.cwd()).replace(/[\\/]\.ai[\\/]cezar[\\/]worktrees[\\/].*$/, '');
  const env = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR'].map((k) => spec.env?.[k] ?? '');
  return JSON.stringify([bin, cwd, ...env]);
}

export function recordFailedStart(key: string, message: string): void {
  const failures = (streaks.get(key)?.failures ?? 0) + 1;
  const over = failures - FAILED_STARTS_BEFORE_BACKOFF;
  const wait = over < 0 ? 0 : Math.min(BACKOFF_BASE_MS * 2 ** over, BACKOFF_MAX_MS);
  streaks.set(key, { failures, until: Date.now() + wait, last: message });
}

export function recordStarted(key: string): void {
  streaks.delete(key);
}

/** The error to fail a new session with while its setup is backing off, else undefined. */
export function startupRefusal(key: string): string | undefined {
  const streak = streaks.get(key);
  const left = (streak?.until ?? 0) - Date.now();
  if (!streak || left <= 0) return undefined;
  const minutes = Math.ceil(left / 60_000);
  const head =
    `opencode: ${REFUSED_PREFIX} (${streak.failures} failed starts in a row), so cezar will not start it ` +
    `again for ${minutes} min. Fix what it reports, then Continue this task. Last failure: `;
  return head + streak.last;
}

/** A session that fails with `message` without spawning anything. */
export function refusedSession(
  spec: AgentRunSpec,
  message: string,
  onEvent: ((event: AgentEvent) => void) | undefined,
): AgentSession {
  // Deferred: the caller has to hold the session before its error handler runs.
  const result = new Promise<void>((resolve) => setImmediate(resolve)).then(() => {
    onEvent?.({ type: 'error', message });
    onEvent?.({ type: 'done' });
    return { text: '', toolCalls: [], tokensUsed: 0, sessionId: spec.sessionId };
  });
  return {
    result,
    open: false,
    pid: undefined,
    sendMessage: () => false,
    end: () => undefined,
    interrupt: () => undefined,
    hardStop: () => undefined,
  };
}
