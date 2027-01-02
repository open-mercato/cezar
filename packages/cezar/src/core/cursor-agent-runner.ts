/**
 * Cursor Agent CLI runner (`agent`) — headless print mode.
 *
 * Continue / multi-turn: v1 is fresh-session only (print mode exits when done).
 * `sendMessage` returns false and emits a note; a follow-up run starts a new
 * `agent -p` process. Resume via Cursor `--resume` is a future enhancement.
 *
 * Emits v1 `AgentEvent`s and, when `opts.onUiEvent` is set, protocol v2
 * `UiEvent`s alongside (same pattern as claude/codex/opencode).
 */

import { spawn as nodeSpawn } from './process-launch.ts';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { installHintCommand } from './agent-install.ts';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join, resolve as resolvePath } from 'node:path';
import type {
  AgentEvent,
  AgentRunResult,
  AgentRunSpec,
  AgentRunner,
  AgentSession,
  AgentToolCallRecord,
  ContentBlock,
  SessionOptions,
} from './agent-runner.ts';
import { assertReasoningEffortSupported, isSignalTerminationExit, prependSystemPrompt } from './agent-runner.ts';
import { buildChildEnv } from './agent-env.ts';
import { disclaimActive, disclaimedCommand, readHead, resolveProgram, type DisclaimOptions } from './disclaim-spawn.ts';
import { readNdjson } from './ndjson.ts';
import { resolveCursorAgentBin } from './cursor-bin.ts';
import {
  createCursorUiState,
  mapCursorMessage,
  mapCursorStreamEvent,
  type CursorUiMapping,
} from './cursor-ui-mapper.ts';
import { armInactivityDeadline, inactivityTimeoutMessage } from './inactivity-deadline.ts';

/** The exact hand-off line of Cursor's bash launcher (`~/.local/share/cursor-agent/versions/<v>/cursor-agent`). */
const CURSOR_LAUNCHER_EXEC = 'exec -a "$0" "$NODE_BIN" --use-system-ca "$SCRIPT_DIR/index.js" "$@"';
const LAUNCHER_MAX_BYTES = 64 * 1024;

/**
 * Cursor's launcher is a bash script that execs the `node` beside it, so in the desktop app a macOS
 * privacy prompt would name "node". There, start that `node` directly — doing what the launcher
 * does — so `disclaimedCommand` can run it as "cursor-agent". Any other launcher is left alone.
 */
export function cursorLaunch(
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  opts: DisclaimOptions = {},
): { program: string; args: string[]; env: NodeJS.ProcessEnv } {
  const asIs = { program: bin, args, env };
  if (!disclaimActive(opts)) return asIs;
  try {
    const invoked = resolveProgram(bin, env.PATH ?? process.env.PATH);
    if (!invoked) return asIs;
    const dir = dirname(realpathSync(invoked));
    const node = join(dir, 'node');
    const entry = join(dir, 'index.js');
    if (!existsSync(node) || !existsSync(entry)) return asIs;
    // The launcher is a few hundred bytes; never slurp a binary that merely shares its name.
    const head = readHead(invoked, LAUNCHER_MAX_BYTES + 1);
    if (head.length > LAUNCHER_MAX_BYTES || !head.toString('utf8').includes(CURSOR_LAUNCHER_EXEC)) return asIs;
    return {
      program: node,
      args: ['--use-system-ca', entry, ...args],
      env: {
        ...env,
        CURSOR_INVOKED_AS: basename(invoked),
        NODE_COMPILE_CACHE: env.NODE_COMPILE_CACHE || join(homedir(), 'Library', 'Caches', 'cursor-compile-cache'),
      },
    };
  } catch {
    return asIs;
  }
}

export const DEFAULT_CURSOR_TIMEOUT_MS = 30 * 60_000;
export const CURSOR_KILL_GRACE_MS = 10_000;

export interface CursorAgentRunnerOptions {
  bin?: string;
  timeoutMs?: number;
}

export type BuildCursorArgsInput = {
  userPrompt: string;
  systemPrompt?: string;
  model?: string;
  enforceReadOnly?: boolean;
};

/** CLI argv for headless write mode (prompt is the final positional). */
export function buildCursorArgs(input: BuildCursorArgsInput): string[] {
  const prompt = prependSystemPrompt(input.systemPrompt, input.userPrompt);
  // `--force` is what lets it run anything, so ask mode goes without it.
  const args = ['-p', ...(input.enforceReadOnly ? ['--mode', 'ask'] : ['--force']), '--trust', '--output-format', 'stream-json'];
  if (input.model?.trim()) {
    args.push('--model', input.model.trim());
  }
  args.push(prompt);
  return args;
}

/** Path to the bundled mock (`scripts/mock-cursor-agent.mjs`), for CEZ_DRY_RUN=1 — shipped
 *  alongside `scripts/mock-claude.mjs` so packaged installs can dry-run Cursor too. */
export function mockCursorAgentPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // here = <pkg>/dist/core (built) or <pkg>/src/core (tsx dev).
  return resolvePath(here, '..', '..', 'scripts', 'mock-cursor-agent.mjs');
}

export { resolveCursorAgentBin };

/** Like {@link resolveCursorAgentBin}, but under `CEZ_DRY_RUN=1` substitutes the bundled mock —
 *  only for actually spawning a run turn. The mock does not implement `status`/`about`/`models`
 *  subcommands, so identity and model-discovery call sites use {@link resolveCursorAgentBin}
 *  directly and keep talking to the real binary (or failing closed) even under dry-run. */
export function resolveCursorBin(optsBin?: string): string {
  if (optsBin) return optsBin;
  if (process.env.CEZ_CURSOR_AGENT_BIN) return process.env.CEZ_CURSOR_AGENT_BIN;
  if (process.env.CEZ_DRY_RUN === '1') return mockCursorAgentPath();
  return resolveCursorAgentBin();
}

function wrapSpawnError(err: unknown, bin: string): Error {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT') {
    return new Error(
      `\`${bin}\` not found on PATH — install the Cursor CLI (${installHintCommand('cursor')}) and run \`agent login\` (or set CEZ_CURSOR_AGENT_BIN)`,
    );
  }
  return err instanceof Error ? err : new Error(String(err));
}

function waitForExit(child: ChildProcessWithoutNullStreams): Promise<number | null> {
  if (child.exitCode != null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => {
    const fin = (code: number | null) => resolve(code);
    child.once('close', fin);
    child.once('exit', fin);
    child.once('error', () => fin(child.exitCode ?? null));
  });
}

export class CursorAgentRunner implements AgentRunner {
  readonly backend = 'cursor' as const;

  private readonly bin: string;
  private readonly timeoutMs: number;
  private lastSession: AgentSession | null = null;

  constructor(opts: CursorAgentRunnerOptions = {}) {
    this.bin = resolveCursorBin(opts.bin);
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_CURSOR_TIMEOUT_MS;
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
    assertReasoningEffortSupported('cursor', spec.reasoningEffort);
    const args = buildCursorArgs({
      userPrompt: spec.userPrompt,
      systemPrompt: spec.systemPrompt,
      model: spec.model,
      ...(spec.enforceReadOnly ? { enforceReadOnly: true } : {}),
    });

    let child: ChildProcessWithoutNullStreams;
    try {
      const isNodeScript = /\.[cm]?js$/.test(this.bin);
      const launch = isNodeScript
        ? { program: process.execPath, args: [this.bin, ...args], env: buildChildEnv({ backend: this.backend, extraEnv: spec.env }) }
        : cursorLaunch(this.bin, args, buildChildEnv({ backend: this.backend, extraEnv: spec.env }));
      const env = launch.env;
      const [file, argv] = disclaimedCommand(launch.program, launch.args, env, { name: 'cursor-agent' });
      child = nodeSpawn(file, argv, { cwd: spec.cwd, env });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`failed to spawn Cursor agent (${this.bin}): ${message}`);
    }

    // `spawn` reports a missing/unresolvable binary asynchronously via 'error' (process.nextTick),
    // not by throwing — an unhandled 'error' event crashes the whole cezar process. This listener
    // must be attached synchronously, before any await, same as claude-cli-runner.ts.
    let spawnFailed: Error | null = null;
    child.on('error', (err: NodeJS.ErrnoException) => {
      spawnFailed = wrapSpawnError(err, this.bin);
    });

    const toolCalls: AgentToolCallRecord[] = [];
    const textChunks: string[] = [];
    let sessionId = spec.sessionId;
    let tokensUsed = 0;
    let open = true;
    child.once('exit', () => {
      open = false;
    });
    let terminatedByCezar = false;
    let timedOut = false;
    // A `result` frame with `is_error: true` can still exit 0 — the stream is the source of
    // truth for whether the turn failed, not the process exit code.
    let resultError: string | undefined;
    const stderrChunks: string[] = [];

    let uiState = createCursorUiState({ fallbackSessionId: spec.sessionId });
    const emitUi = (map: (state: typeof uiState) => CursorUiMapping): void => {
      try {
        const mapped = map(uiState);
        uiState = mapped.state;
        if (opts.onUiEvent) {
          for (const event of mapped.events) opts.onUiEvent(event);
        }
      } catch {
        // v2 mapping is best-effort; v1 consumers stay unaffected.
      }
    };

    const emit = (event: AgentEvent) => {
      if (event.type === 'text') textChunks.push(event.text);
      if (event.type === 'tool-call') {
        toolCalls.push({ id: event.id, name: event.tool, input: event.input });
      }
      if (event.type === 'session') sessionId = event.sessionId;
      if (event.type === 'token-usage') tokensUsed = event.tokensUsed;
      if (event.type === 'error') resultError = event.message;
      onEvent?.(event);
    };

    // Interactive sessions pass 0 because they wait for the user between turns. Print mode never
    // does: the process IS one turn, so silence means stuck, and 0 left a hung turn running forever.
    const limitMs = spec.timeoutMs !== undefined && spec.timeoutMs > 0 ? spec.timeoutMs : this.timeoutMs;
    let killTimer: NodeJS.Timeout | undefined;
    const deadline = armInactivityDeadline(limitMs, () => {
      timedOut = true;
      terminatedByCezar = true;
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }, CURSOR_KILL_GRACE_MS);
      killTimer.unref?.();
    });

    const result = (async (): Promise<AgentRunResult> => {
      try {
        for await (const line of readNdjson(child.stdout)) {
          deadline.touch();
          let parsed: unknown;
          try {
            parsed = JSON.parse(line);
          } catch {
            continue;
          }
          emitUi((state) => mapCursorMessage(parsed, state));
          for (const event of mapCursorStreamEvent(parsed)) emit(event);
        }
      } catch {
        if (!timedOut) {
          /* premature close — fall through to exit handling */
        }
      } finally {
        deadline.clear();
        if (killTimer) clearTimeout(killTimer);
        open = false;
      }

      const exitCode = await waitForExit(child);
      const text = textChunks.join('').trim();

      if (spawnFailed) throw spawnFailed;

      if (timedOut) {
        onEvent?.({ type: 'error', message: inactivityTimeoutMessage('cursor agent', limitMs, deadline.expiredBy) });
        onEvent?.({ type: 'done' });
        return { text, toolCalls, tokensUsed, sessionId };
      }

      if (terminatedByCezar && isSignalTerminationExit(exitCode)) {
        onEvent?.({
          type: 'note',
          message: `cursor agent terminated by cezar (code ${exitCode})`,
        });
        onEvent?.({ type: 'done' });
        return { text, toolCalls, tokensUsed, sessionId };
      }

      if (exitCode !== 0 && exitCode !== null) {
        const stderr = stderrChunks.join('').trim();
        const detail = stderr ? ` — ${stderr.split('\n').slice(-3).join(' | ')}` : '';
        const msg = `cursor agent exited with code ${exitCode}${detail}`;
        onEvent?.({ type: 'error', message: msg });
        throw new Error(msg);
      }

      // A `result` frame reporting `is_error: true` while the process still exits 0 — the
      // stream already emitted its own `error` event; do not also report success.
      if (resultError) throw new Error(resultError);

      onEvent?.({ type: 'done' });
      return { text, toolCalls, tokensUsed, sessionId };
    })();

    child.stderr.on('data', (buf: Buffer) => {
      stderrChunks.push(buf.toString('utf8'));
    });

    const interrupt = () => {
      terminatedByCezar = true;
      open = false;
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    };

    const session: AgentSession = {
      result,
      pid: child.pid,
      acceptsMessages: false,
      sendMessage(_content: ContentBlock[]): boolean {
        onEvent?.({
          type: 'note',
          message:
            'Cursor print mode is one-shot in v1 — Continue starts a fresh session instead of resuming.',
        });
        return false;
      },
      end() {
        interrupt();
      },
      interrupt,
      get open() {
        return open;
      },
    };

    this.lastSession = session;
    return session;
  }
}
