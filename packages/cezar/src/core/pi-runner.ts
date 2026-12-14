import { execFile, spawn as nodeSpawn } from './process-launch.ts';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { disclaimedCommand } from './disclaim-spawn.ts';
import { spawnableCommand } from './windows-shim.ts';
import { fileURLToPath } from 'node:url';
import { dirname, resolve as resolvePath } from 'node:path';
import type {
  AgentEvent,
  AgentRunResult,
  AgentRunSpec,
  AgentRunner,
  AgentSession,
  AgentToolCallRecord,
  ContentBlock,
  SessionOptions,
} from './agent-runner.js';
import { assertReasoningEffortSupported, isSignalTerminationExit, trackChildExit } from './agent-runner.js';
import { holdForOwnShutdown, ownShutdownExitMessage, ownSignalBehindExit } from './process-signals.ts';
import { buildChildEnv } from './agent-env.js';
import { readNdjson } from './ndjson.js';
import { createPiUiState, mapPiRpcMessage, piTurnStarted } from './pi-ui-mapper.js';
import { V1TextCoalescer } from './v1-text-coalescer.js';
import { armInactivityDeadline, inactivityTimeoutMessage } from './inactivity-deadline.ts';

const DEFAULT_TIMEOUT_MS = 30 * 60_000;
const KILL_GRACE_MS = 10_000;
const AUTO_END_DELAY_MS = 250;

export interface PiRunnerOptions {
  /** Override the binary name/path; defaults to `pi` on PATH (`CEZ_PI_BIN`). */
  bin?: string;
  /** Inactivity timeout for a run (ms); per-spec `timeoutMs` still wins. */
  timeoutMs?: number;
}

/**
 * Persistent subprocess adapter for pi's documented RPC mode.
 *
 * Contract: https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/rpc.md
 * Pi has its own command/event vocabulary; it is not Claude stream-json.
 */
export class PiRunner implements AgentRunner {
  readonly backend = 'pi' as const;
  private readonly bin: string;
  private readonly timeoutMs: number;
  private lastSession: AgentSession | null = null;

  constructor(opts: PiRunnerOptions = {}) {
    this.bin = opts.bin ?? process.env.CEZ_PI_BIN ?? (process.env.CEZ_DRY_RUN === '1' ? mockPiPath() : 'pi');
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  run(spec: AgentRunSpec, onEvent?: (event: AgentEvent) => void): Promise<AgentRunResult> {
    return this.startSession(spec, onEvent, { autoEndAfterFirstTurn: true }).result;
  }

  async interrupt(): Promise<void> {
    this.lastSession?.interrupt();
  }

  startSession(
    spec: AgentRunSpec,
    onEvent?: (event: AgentEvent) => void,
    opts: SessionOptions = {},
  ): AgentSession {
    assertReasoningEffortSupported('pi', spec.reasoningEffort);
    const env = buildChildEnv({ backend: this.backend, extraEnv: spec.env });
    const [file, argv] = disclaimedCommand(this.bin, buildPiArgs(spec, { sessionIdFlag: piSupportsSessionId(this.bin, env) }), env);
    const child = nodeSpawn(file, argv, { cwd: spec.cwd, env });
    // EPIPE from a write racing the child's exit arrives as an async 'error' (acfb01e4).
    child.stdin.on('error', () => {});
    let open = true;
    let settled = true;
    let timedOut = false;
    // A SIGTERM cezar sent (end watchdog, interrupt) comes back as exit 143 — not an agent failure (#703).
    let terminatedByCezar = false;
    const startedAt = Date.now();
    let autoEndTimer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let hardKillTimer: NodeJS.Timeout | undefined;
    const hasExited = trackChildExit(child);
    child.once('exit', () => {
      open = false;
    });
    let piUi = createPiUiState();
    const textChunks: string[] = [];
    // Pi streams one assistant message at a time, without a stable message id.
    // Keep v1 whole-message (including for redaction); v2 still streams deltas.
    const textCoalescer = new V1TextCoalescer((text) => {
      textChunks.push(text);
      onEvent?.({ type: 'text', text });
    });
    const toolCalls: AgentToolCallRecord[] = [];
    let sessionId = spec.sessionId;
    let tokensUsed = 0;
    let spawnError: Error | null = null;
    const stderr: string[] = [];

    child.on('error', (error: NodeJS.ErrnoException) => {
      spawnError = wrapSpawnError(error, this.bin);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => stderr.push(chunk));

    const emitUi = (value: unknown): void => {
      const mapped = mapPiRpcMessage(value, piUi);
      piUi = mapped.state;
      for (const event of mapped.events) opts.onUiEvent?.(event);
    };
    const write = (command: Record<string, unknown>): boolean => {
      if (!open || !child.stdin.writable) return false;
      try {
        child.stdin.write(`${JSON.stringify(command)}\n`);
        return true;
      } catch {
        return false;
      }
    };
    const sendMessage = (content: ContentBlock[]): boolean => {
      const { message, images } = toPiPrompt(content);
      if (autoEndTimer) {
        clearTimeout(autoEndTimer);
        autoEndTimer = undefined;
      }
      if (
        !write({
          type: 'prompt',
          message,
          ...(images.length > 0 ? { images } : {}),
          ...(!settled ? { streamingBehavior: 'steer' } : {}),
        })
      ) {
        return false;
      }
      const mapped = piTurnStarted(piUi);
      piUi = mapped.state;
      for (const event of mapped.events) opts.onUiEvent?.(event);
      settled = false;
      return true;
    };
    const end = (): void => {
      if (!open) return;
      open = false;
      child.stdin.end();
      killTimer = setTimeout(() => {
        if (child.exitCode != null) return;
        terminatedByCezar = true;
        child.kill('SIGTERM');
      }, KILL_GRACE_MS);
      killTimer.unref?.();
    };
    const interrupt = (): void => {
      if (!open) return;
      write({ type: 'abort' });
      open = false;
      terminatedByCezar = true;
      child.kill('SIGTERM');
    };
    const hardStop = (): void => {
      interrupt();
      if (hardKillTimer || hasExited()) return;
      hardKillTimer = setTimeout(() => {
        if (!hasExited()) child.kill('SIGKILL');
      }, KILL_GRACE_MS);
      hardKillTimer.unref?.();
    };

    write({ id: 'cezar-state', type: 'get_state' });
    sendMessage([
      ...(spec.images ?? []),
      {
        type: 'text',
        text: spec.userPrompt,
      },
    ]);

    const limitMs = spec.timeoutMs ?? this.timeoutMs;
    const deadline = armInactivityDeadline(limitMs, () => {
      timedOut = true;
      interrupt();
    });

    const result = (async (): Promise<AgentRunResult> => {
      try {
        for await (const line of readNdjson(child.stdout)) {
          deadline.touch();
          let value: unknown;
          try {
            value = JSON.parse(line);
          } catch {
            onEvent?.({ type: 'note', message: `pi: skipped unparseable RPC line: ${truncate(line)}` });
            continue;
          }
          emitUi(value);
          if (!isRecord(value)) continue;

          if (value.type === 'response' && value.command === 'get_state' && value.success === true && isRecord(value.data)) {
            const discovered = string(value.data.sessionId);
            if (discovered && discovered !== sessionId) {
              sessionId = discovered;
              onEvent?.({ type: 'session', sessionId: discovered });
            }
          } else if (value.type === 'response' && value.success === false) {
            onEvent?.({ type: 'error', message: rpcError(value) });
          } else if (value.type === 'message_update' && isRecord(value.assistantMessageEvent)) {
            const update = value.assistantMessageEvent;
            if (update.type === 'text_delta' && typeof update.delta === 'string') {
              textCoalescer.append(undefined, update.delta);
            }
          } else if (value.type === 'message_end' && isRecord(value.message) && value.message.role === 'assistant') {
            // Pi's assistant snapshots can split one logical message across text content parts.
            // Keep those bytes adjacent: control markers may land on opposite sides of a part
            // boundary just as they can across text_delta frames.
            textCoalescer.complete(undefined, assistantMessageText(value.message.content));
            const usage = usageValues(value.message.usage);
            if (usage) {
              tokensUsed += usage.weighted;
              onEvent?.({ type: 'token-usage', tokensUsed });
              if (usage.cost !== undefined && usage.cost >= 0) onEvent?.({ type: 'cost', usd: usage.cost });
            }
          } else if (value.type === 'tool_execution_start') {
            const id = string(value.toolCallId);
            const name = string(value.toolName);
            if (id && name) {
              toolCalls.push({ id, name, input: value.args });
              onEvent?.({ type: 'tool-call', id, tool: name, input: value.args });
            }
          } else if (value.type === 'tool_execution_end') {
            const id = string(value.toolCallId);
            if (id) {
              onEvent?.({
                type: 'tool-result',
                toolCallId: id,
                result: contentText(isRecord(value.result) ? value.result.content : undefined) ?? '',
                isError: value.isError === true,
              });
              emitImages(isRecord(value.result) ? value.result.content : undefined, onEvent);
            }
          } else if (value.type === 'agent_settled') {
            textCoalescer.flush();
            settled = true;
            onEvent?.({ type: 'turn-end' });
            if (opts.autoEndAfterFirstTurn && open && !autoEndTimer) {
              autoEndTimer = setTimeout(end, AUTO_END_DELAY_MS);
              autoEndTimer.unref?.();
            }
          } else if (value.type === 'extension_error') {
            onEvent?.({ type: 'note', message: string(value.error) ?? 'pi extension error' });
          }
        }
      } finally {
        deadline.clear();
        if (autoEndTimer) clearTimeout(autoEndTimer);
        if (killTimer) clearTimeout(killTimer);
        if (hardKillTimer) clearTimeout(hardKillTimer);
        open = false;
        // EOF, abort and timeout may leave a message without message_end.
        textCoalescer.flush();
      }

      const exitCode = await waitForExit(child);
      if (spawnError) throw spawnError;
      if (timedOut) {
        const message = inactivityTimeoutMessage('pi CLI', limitMs, deadline.expiredBy);
        onEvent?.({ type: 'error', message });
        onEvent?.({ type: 'done' });
        return { text: textChunks.join('\n').trim(), toolCalls, tokensUsed, sessionId };
      }
      if (terminatedByCezar && isSignalTerminationExit(exitCode)) {
        onEvent?.({ type: 'note', message: `pi CLI did not exit on its own after close; terminated by cezar (code ${exitCode})` });
        opts.onUiEvent?.({ type: 'session.ended', reason: settled ? piUi.stopReason : 'cancelled' });
        onEvent?.({ type: 'done' });
        return { text: textChunks.join('\n').trim(), toolCalls, tokensUsed, sessionId };
      }
      // The signal reached cezar too (unit stop, Ctrl-C): its shutdown, not a crash (telemetry 3ac6bbe3).
      const ownSignal = terminatedByCezar ? undefined : await ownSignalBehindExit(exitCode, startedAt);
      if (ownSignal) {
        await holdForOwnShutdown();
        const message = ownShutdownExitMessage('pi CLI', ownSignal, exitCode!);
        onEvent?.({ type: 'error', message });
        throw new Error(message);
      }
      if (exitCode !== 0 && exitCode !== null) {
        const detail = stderr.join('').trim().split('\n').slice(-3).join(' | ');
        const message = `pi CLI exited with code ${exitCode}${detail ? ` — ${detail}` : ''}`;
        onEvent?.({ type: 'error', message });
        throw new Error(message);
      }
      if (!settled) onEvent?.({ type: 'note', message: 'pi RPC session ended before agent_settled' });
      if (tokensUsed === 0) onEvent?.({ type: 'note', message: 'token usage not reported by pi CLI' });
      opts.onUiEvent?.({ type: 'session.ended', reason: piUi.stopReason });
      onEvent?.({ type: 'done' });
      return { text: textChunks.join('\n').trim(), toolCalls, tokensUsed, sessionId };
    })();

    const session: AgentSession = {
      result,
      sendMessage,
      end,
      interrupt,
      hardStop,
      pid: child.pid,
      get open() {
        return open;
      },
    };
    this.lastSession = session;
    return session;
  }
}

export interface PiCaps {
  /** pi accepts `--session-id <id>` (create-or-open an exact id); older pi rejects it as an unknown option. */
  sessionIdFlag: boolean;
}

/**
 * Newer pi: `--session-id` both creates and reopens an exact id, so it also covers a resume whose
 * session file was never written (`--session` would say "No session found"). Older pi has no such
 * flag: a fresh run takes no session flag (the id is discovered via get_state) and resume uses `--session`.
 */
export function buildPiArgs(spec: AgentRunSpec, caps: PiCaps = { sessionIdFlag: true }): string[] {
  const args = ['--mode', 'rpc'];
  if (spec.sessionId) {
    if (caps.sessionIdFlag) args.push('--session-id', spec.sessionId);
    else if (spec.resume) args.push('--session', spec.sessionId);
  }
  if (spec.systemPrompt) args.push('--append-system-prompt', spec.systemPrompt);
  if (spec.model) args.push('--model', spec.model);
  const tools = piTools(spec.allowedTools ?? [], spec.bashAllowlist);
  if (tools.length > 0) args.push('--tools', tools.join(','));
  return args;
}

const sessionIdSupport = new Map<string, boolean>();
const sessionIdProbes = new Map<string, Promise<void>>();

/**
 * Never blocks (#2556). Unprobed answers false: no flag / `--session` works on old and new pi,
 * while old pi rejects `--session-id`. The probe it starts serves the next session.
 */
export function piSupportsSessionId(bin: string, env: NodeJS.ProcessEnv): boolean {
  if (process.env.CEZ_DRY_RUN === '1') return true;
  const cached = sessionIdSupport.get(bin);
  if (cached === undefined) void probePiSessionIdFlag(bin, env);
  return cached ?? false;
}

/** Runs `pi --help` once per binary; only a readable answer is cached. Never rejects. */
export function probePiSessionIdFlag(bin: string, env: NodeJS.ProcessEnv): Promise<void> {
  if (process.env.CEZ_DRY_RUN === '1' || sessionIdSupport.has(bin)) return Promise.resolve();
  let probe = sessionIdProbes.get(bin);
  if (!probe) {
    probe = new Promise<void>((resolve) => {
      try {
        const [file, argv] = spawnableCommand(bin, ['--help'], { env });
        const child = execFile(file, argv, { env, encoding: 'utf8', timeout: 5000, windowsHide: true }, (error, stdout, stderr) => {
          const text = `${stdout}${stderr}`;
          if (!error && text.includes('--session')) sessionIdSupport.set(bin, text.includes('--session-id'));
          resolve();
        });
        child.stdin?.on('error', () => {});
        child.stdin?.end();
      } catch {
        resolve();
      }
    }).finally(() => sessionIdProbes.delete(bin));
    sessionIdProbes.set(bin, probe);
  }
  return probe;
}

function piTools(tools: string[], bashAllowlist?: string[]): string[] {
  const map: Readonly<Record<string, string>> = {
    Read: 'read',
    Bash: 'bash',
    Edit: 'edit',
    Write: 'write',
    Grep: 'grep',
    Glob: 'find',
  };
  return [
    ...new Set(
      tools
        // Pi can allow/deny the whole bash tool but has no command-prefix
        // equivalent. Fail closed when a workflow requests that narrower mode.
        .filter((tool) => tool !== 'Bash' || !bashAllowlist || bashAllowlist.length === 0)
        .map((tool) => map[tool] ?? tool.toLowerCase()),
    ),
  ];
}

function toPiPrompt(content: ContentBlock[]): {
  message: string;
  images: Array<{ type: 'image'; data: string; mimeType: string }>;
} {
  const text: string[] = [];
  const images: Array<{ type: 'image'; data: string; mimeType: string }> = [];
  for (const block of content) {
    if (block.type === 'text') text.push(block.text);
    else images.push({ type: 'image', data: block.source.data, mimeType: block.source.media_type });
  }
  return { message: text.join('\n'), images };
}

function usageValues(value: unknown): { weighted: number; cost: number | undefined } | undefined {
  if (!isRecord(value)) return undefined;
  const input = number(value.input) ?? 0;
  const output = number(value.output) ?? 0;
  const cacheRead = number(value.cacheRead) ?? 0;
  const cacheWrite = number(value.cacheWrite) ?? 0;
  const cost = isRecord(value.cost) ? number(value.cost.total) : undefined;
  return { weighted: Math.round(input + output + cacheRead * 0.1 + cacheWrite * 1.25), cost };
}

function emitImages(value: unknown, onEvent?: (event: AgentEvent) => void): void {
  if (!Array.isArray(value)) return;
  for (const part of value) {
    if (isRecord(part) && part.type === 'image') {
      const data = string(part.data);
      const mediaType = string(part.mimeType);
      if (data && mediaType) onEvent?.({ type: 'image', data, mediaType });
    }
  }
}

function contentText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return undefined;
  const text = value
    .map((part) => (isRecord(part) && part.type === 'text' ? string(part.text) : undefined))
    .filter((part): part is string => part !== undefined);
  return text.length > 0 ? text.join('\n') : undefined;
}

function assistantMessageText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return undefined;
  const text = value
    .map((part) => (isRecord(part) && part.type === 'text' ? string(part.text) : undefined))
    .filter((part): part is string => part !== undefined);
  return text.length > 0 ? text.join('') : undefined;
}

function rpcError(value: Record<string, unknown>): string {
  const error = isRecord(value.error) ? value.error : undefined;
  return string(error?.message) ?? string(value.message) ?? `pi RPC command ${string(value.command) ?? 'unknown'} failed`;
}

function waitForExit(child: ChildProcessWithoutNullStreams): Promise<number | null> {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => child.once('close', resolve));
}

function wrapSpawnError(error: NodeJS.ErrnoException, bin: string): Error {
  if (error.code === 'ENOENT') {
    return new Error(`\`${bin}\` not found on PATH — install pi and run \`pi\` once to configure a provider`);
  }
  return error;
}

/** Path to the bundled mock (`scripts/mock-pi-rpc.mjs`), for CEZ_DRY_RUN=1. */
function mockPiPath(): string {
  // Resolved the same way `mockClaudePath` is, rather than through `new URL().pathname`:
  // on Windows that yields a leading-slash `/C:/…` which `spawn` cannot execute.
  const here = dirname(fileURLToPath(import.meta.url));
  // here = <pkg>/dist/core (built) or <pkg>/src/core (tsx dev).
  return resolvePath(here, '..', '..', 'scripts', 'mock-pi-rpc.mjs');
}

function truncate(value: string, max = 200): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
