import { readOnlyPermissionOutcome } from './junie-runner.ts';
import { installHintCommand } from './agent-install.ts';
import { spawn as nodeSpawn } from './process-launch.ts';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve as resolvePath } from 'node:path';
import {
  assertReasoningEffortSupported,
  isSignalTerminationExit,
  prependSystemPrompt,
  trackChildExit,
  type AgentBackend,
  type AgentEvent,
  type AgentRunResult,
  type AgentRunSpec,
  type AgentRunner,
  type AgentSession,
  type AgentToolCallRecord,
  type ContentBlock,
  type SessionOptions,
} from './agent-runner.ts';
import { buildChildEnv } from './agent-env.ts';
import { AcpClient, type AcpContentBlock, type AcpMessage, type AcpRequestAnswer } from './acp-client.ts';
import { abortAcpTurn, endAcpReplay, mapAcpFrame, type AcpUiMapperState } from './acp-ui-mapper.ts';
import { EOF_KILL_GRACE_MS, EOF_TERM_GRACE_MS } from './claude-cli-runner.ts';
import {
  VIBE_AUTH_FAILURE_MESSAGE,
  createVibeUiState,
  isVibeAuthFailure,
  vibeDialect,
} from './vibe-ui-mapper.ts';
import type { UiEvent } from './ui-events.ts';
import { V1TextCoalescer } from './v1-text-coalescer.ts';
import { spawnableCommand } from './windows-shim.ts';
import { armInactivityDeadline, inactivityTimeoutMessage, type InactivityDeadline } from './inactivity-deadline.ts';

const DEFAULT_TIMEOUT_MS = 30 * 60_000;
/** `initialize` / `session/new` / `session/load` are handshakes: bounded, unlike a prompt. */
const HANDSHAKE_TIMEOUT_MS = 90_000;
/**
 * How long to wait for the end of a `session/load` replay (`available_commands_update`) before
 * prompting anyway. The shared mapper ends a replay on that marker; an agent that never sends it
 * is bounded here, exactly like the Gemini runner's `REPLAY_WAIT_MS`.
 */
const REPLAY_WAIT_MS = 5_000;
const AUTO_END_DELAY_MS = 250;

/**
 * Vibe's autonomous permission mode: everything auto-approved, the counterpart of Gemini's
 * `--approval-mode yolo`. A read-only run starts in `ask` instead, and every
 * `session/request_permission` is declined.
 */
const VIBE_AUTO_MODE = 'auto-approve';
const VIBE_RESTRICTED_MODE = 'ask';

export interface VibeAcpRunnerOptions {
  /** Override the binary; defaults to `vibe-acp` on PATH (`CEZ_VIBE_BIN`). */
  bin?: string;
  /** Inactivity timeout for a run (ms), with a hard ceiling; per-spec `timeoutMs` still wins. */
  timeoutMs?: number;
}

/**
 * Mistral Vibe over the Agent Client Protocol: one long-lived `vibe-acp` child and one ACP session
 * per cezar session. Follow-ups are further `session/prompt` calls on the same process; Continue
 * resumes with `session/load` (advertised by `agentCapabilities.loadSession` on 3.2.4).
 *
 * `vibe-acp` takes no ACP-mode CLI flags: the model is selected with `session/set_model` and the
 * permission mode with `session/set_mode` after `session/new`. Permissions are auto only for
 * unrestricted runs: the session starts in `auto-approve`, and a `session/request_permission`
 * that still arrives is answered `allow_always` with a note, so no request can park a run nothing
 * is able to wake. `spec.allowedTools`/`bashAllowlist` are not translated (the Copilot stance,
 * `copilot-acp-runner.ts`): Vibe's permission model is its own modes.
 */
export class VibeAcpRunner implements AgentRunner {
  readonly backend = 'vibe' as const;
  private readonly bin: string;
  private readonly timeoutMs: number;
  private lastSession: AgentSession | null = null;

  constructor(opts: VibeAcpRunnerOptions = {}) {
    this.bin = opts.bin ?? resolveVibeExecutable();
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  run(spec: AgentRunSpec, onEvent?: (event: AgentEvent) => void): Promise<AgentRunResult> {
    return this.startSession(spec, onEvent, { autoEndAfterFirstTurn: true }).result;
  }

  async interrupt(): Promise<void> {
    this.lastSession?.interrupt();
  }

  startSession(spec: AgentRunSpec, onEvent?: (event: AgentEvent) => void, opts: SessionOptions = {}): AgentSession {
    assertReasoningEffortSupported('vibe', spec.reasoningEffort);
    const session = new VibeAcpSession(this.bin, this.backend, spec, spec.timeoutMs ?? this.timeoutMs, onEvent, opts);
    this.lastSession = session;
    return session;
  }
}

/** `CEZ_VIBE_BIN`, else the bundled mock under `CEZ_DRY_RUN=1`, else `vibe-acp` on PATH. */
export function resolveVibeExecutable(env: NodeJS.ProcessEnv = process.env): string {
  return env.CEZ_VIBE_BIN ?? (env.CEZ_DRY_RUN === '1' ? mockVibePath() : 'vibe-acp');
}

/** `vibe-acp` starts in ACP mode with no arguments; nothing per-run goes on the command line. */
export function buildVibeArgs(_spec: Pick<AgentRunSpec, 'model' | 'additionalDirectories' | 'enforceReadOnly'>): string[] {
  return [];
}

/**
 * The per-run environment. No workspace-trust variable is set: unlike Gemini, Vibe reads its
 * trusted folders from its own configuration and offers no env override for it.
 */
export function buildVibeEnv(backend: AgentBackend, extraEnv?: Record<string, string>): NodeJS.ProcessEnv {
  return buildChildEnv({ backend, extraEnv });
}

/** A cezar-authored line for an exit outside a prompt. */
export function vibeExitMessage(exitCode: number | null, stderr: string, midTurn = false): string {
  if (isVibeAuthFailure(stderr)) return VIBE_AUTH_FAILURE_MESSAGE;
  const detail = stderr.trim().split('\n').slice(-3).join(' | ');
  // Mid-turn, a bare "exited with code 0" reads as success; it is a dropped prompt (Gemini telemetry 2e3b122d).
  const head = midTurn
    ? `Mistral Vibe quit mid-turn without answering the prompt (exit code ${exitCode})`
    : `Mistral Vibe exited with code ${exitCode}`;
  return `${head}${detail ? ` — ${truncate(detail, 400)}` : ''}`;
}

class VibeAcpSession implements AgentSession {
  readonly result: Promise<AgentRunResult>;
  readonly pid?: number;

  private readonly child: ChildProcessWithoutNullStreams;
  private readonly childEnv: NodeJS.ProcessEnv;
  private readonly client: AcpClient;
  private readonly hasExited: () => boolean;
  private ui: AcpUiMapperState = createVibeUiState();
  private acpSessionId: string | undefined;
  private loadSupported = false;
  private imagesSupported = false;
  private modeSet = false;

  private isOpen = true;
  private turnInFlight = false;
  private turnsCompleted = 0;
  private readonly queue: AcpContentBlock[][] = [];
  private terminatedByCezar = false;
  private endedByCezar = false;
  private timedOut = false;
  private deadline: InactivityDeadline = armInactivityDeadline(0, () => {});
  private failed: string | null = null;
  private replayDone: (() => void) | null = null;

  private readonly textChunks: string[] = [];
  /** v1 `text` is one event per WHOLE message item (v2 keeps the deltas): the run manager joins
   *  v1 blocks with newlines before matching `CEZ:DONE`, so a marker split across chunks would
   *  never match and every turn would be nudged to "continue". */
  private readonly textCoalescer = new V1TextCoalescer((text) => {
    this.textChunks.push(text);
    this.emit({ type: 'text', text });
  });
  private readonly toolCalls: AgentToolCallRecord[] = [];
  private tokensUsed = 0;
  private readonly stderr: string[] = [];
  private spawnError: Error | null = null;
  private autoEndTimer: NodeJS.Timeout | undefined;
  private readonly timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly bin: string,
    private readonly backend: AgentBackend,
    private readonly spec: AgentRunSpec,
    private readonly limitMs: number,
    private readonly onEvent: ((event: AgentEvent) => void) | undefined,
    private readonly opts: SessionOptions,
  ) {
    this.childEnv = buildVibeEnv(backend, spec.env);
    // npm/pip shims on Windows need the `spawnableCommand` treatment (#1460).
    const [file, argv] = spawnableCommand(bin, buildVibeArgs(spec));
    this.child = nodeSpawn(file, argv, { cwd: spec.cwd, env: this.childEnv });
    this.pid = this.child.pid;
    this.hasExited = trackChildExit(this.child);
    // EPIPE from a write racing the child's exit arrives as an async 'error' (acfb01e4).
    this.child.stdin.on('error', () => {});
    this.child.on('error', (error: NodeJS.ErrnoException) => {
      this.spawnError =
        error.code === 'ENOENT'
          ? new Error(`\`${bin}\` not found on PATH — install Mistral Vibe (${installHintCommand('vibe')}) and sign in with \`vibe-acp --setup\``)
          : error;
    });
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk: string) => this.stderr.push(chunk));
    this.client = new AcpClient(this.child.stdin, this.child.stdout, {
      onFrame: (dir, frame) => this.onFrame(dir, frame),
      onRequest: (request) => this.onRequest(request),
      onUnparseable: (line) => this.emit({ type: 'note', message: `vibe: skipped unparseable ACP line: ${truncate(line, 200)}` }),
    });

    this.deadline = armInactivityDeadline(this.limitMs, () => {
      this.timedOut = true;
      this.interrupt();
    });
    this.result = this.lifecycle();
  }

  get open(): boolean {
    return this.isOpen;
  }

  sendMessage(content: ContentBlock[]): boolean {
    if (!this.isOpen || this.client.closed) return false;
    if (this.autoEndTimer) {
      clearTimeout(this.autoEndTimer);
      this.autoEndTimer = undefined;
    }
    // ACP has no steering: a message sent mid-turn waits for the turn to end, in order.
    this.queue.push(this.toAcp(content));
    this.pump();
    return true;
  }

  end(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.endedByCezar = true;
    this.terminate(false);
  }

  interrupt(): void {
    if (this.acpSessionId && this.turnInFlight) this.client.cancel(this.acpSessionId);
    this.isOpen = false;
    this.terminate(true);
  }

  // ---- lifecycle ------------------------------------------------------------------------

  private async lifecycle(): Promise<AgentRunResult> {
    const reading = this.client.run();
    const exited = waitForExit(this.child);
    try {
      await this.bootstrap();
    } catch (error) {
      // An agent that went away mid-handshake is explained by its exit code (read below), not by
      // the transport's "closed" rejection.
      if (!this.spawnError && !this.client.closed) this.fail(error instanceof Error ? error.message : String(error));
      this.terminate(false);
    }

    await reading;
    const exitCode = await exited;
    this.deadline.clear();
    for (const timer of this.timers) clearTimeout(timer);
    if (this.autoEndTimer) clearTimeout(this.autoEndTimer);
    this.isOpen = false;
    // A lost transport or an abort may leave a message item that never completed.
    this.textCoalescer.flush();

    if (this.spawnError) throw this.spawnError;
    if (this.turnInFlight) {
      // The agent died with a prompt unanswered: the transport rejected it, the wire never will.
      this.turnInFlight = false;
      if (this.timedOut) this.applyUi(abortAcpTurn(this.ui, vibeDialect, 'timeout'));
      else if (this.terminatedByCezar || this.endedByCezar) this.applyUi(abortAcpTurn(this.ui, vibeDialect, 'cancelled'));
      else {
        const reason = vibeExitMessage(exitCode, this.stderrText(), true);
        this.applyUi(abortAcpTurn(this.ui, vibeDialect, 'error', reason));
        this.fail(reason);
      }
    }
    const summary = (): AgentRunResult => ({
      text: this.textChunks.join('').trim(),
      toolCalls: this.toolCalls,
      tokensUsed: this.tokensUsed,
      ...(this.acpSessionId ? { sessionId: this.acpSessionId } : {}),
    });

    if (this.timedOut) {
      this.emit({ type: 'error', message: inactivityTimeoutMessage('Mistral Vibe', this.limitMs, this.deadline.expiredBy) });
      this.emit({ type: 'done' });
      return summary();
    }
    if (this.failed) {
      this.opts.onUiEvent?.({ type: 'session.ended', reason: 'error' });
      this.emit({ type: 'done' });
      return summary();
    }
    if (!this.acpSessionId && !this.terminatedByCezar && (exitCode === 0 || exitCode === null)) {
      this.fail('Mistral Vibe exited before it started a session');
      this.opts.onUiEvent?.({ type: 'session.ended', reason: 'error' });
      this.emit({ type: 'done' });
      return summary();
    }
    if (exitCode !== 0 && exitCode !== null) {
      if (this.terminatedByCezar && (isSignalTerminationExit(exitCode) || exitCode === 1)) {
        this.emit({ type: 'note', message: `Mistral Vibe exited ${exitCode} after cezar stopped it` });
      } else if (!this.terminatedByCezar) {
        const message = vibeExitMessage(exitCode, this.stderrText());
        this.emit({ type: 'error', message });
        throw new Error(message);
      }
    }
    if (this.tokensUsed === 0 && this.turnsCompleted > 0) this.emit({ type: 'note', message: 'token usage not reported by Mistral Vibe' });
    this.opts.onUiEvent?.({ type: 'session.ended', reason: this.terminatedByCezar && this.turnsCompleted === 0 ? 'cancelled' : 'end_turn' });
    this.emit({ type: 'done' });
    return summary();
  }

  private async bootstrap(): Promise<void> {
    const init = await this.client.initialize(HANDSHAKE_TIMEOUT_MS);
    const caps = isRecord(init.agentCapabilities) ? init.agentCapabilities : {};
    this.loadSupported = caps.loadSession === true;
    this.imagesSupported = isRecord(caps.promptCapabilities) && caps.promptCapabilities.image === true;

    let loaded: Record<string, unknown> | undefined;
    if (this.spec.resume && this.spec.sessionId) {
      if (this.loadSupported) {
        const replayEnded = new Promise<void>((resolve) => {
          this.replayDone = resolve;
        });
        try {
          loaded = await this.client.loadSession(this.spec.sessionId, this.spec.cwd, HANDSHAKE_TIMEOUT_MS);
          this.acpSessionId = this.spec.sessionId;
          await Promise.race([replayEnded, delay(REPLAY_WAIT_MS)]);
          this.ui = endAcpReplay(this.ui);
        } catch (error) {
          this.replayDone = null;
          this.ui = endAcpReplay(this.ui);
          this.emit({
            type: 'note',
            message: `Vibe could not resume session ${this.spec.sessionId} (${error instanceof Error ? error.message : String(error)}) — starting a fresh session`,
          });
        }
      } else {
        this.emit({ type: 'note', message: 'vibe-acp does not advertise session/load — starting a fresh session' });
      }
    }
    if (!this.acpSessionId) {
      const created = await this.client.newSession(this.spec.cwd, HANDSHAKE_TIMEOUT_MS).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(isVibeAuthFailure(`${message}\n${this.stderrText()}`) ? VIBE_AUTH_FAILURE_MESSAGE : `Mistral Vibe could not start a session: ${message}`);
      });
      const id = typeof created.sessionId === 'string' ? created.sessionId : undefined;
      if (!id) throw new Error('vibe-acp answered session/new without a sessionId');
      this.acpSessionId = id;
    }
    // A new session starts in `accept-edits` and a loaded one in whatever it saved: an autonomous
    // run needs everything approved, a read-only run the asking mode (whose requests cezar declines).
    await this.client.setMode(this.acpSessionId, this.spec.enforceReadOnly ? VIBE_RESTRICTED_MODE : VIBE_AUTO_MODE, HANDSHAKE_TIMEOUT_MS).then(
      () => {
        this.modeSet = true;
      },
      (error: unknown) => {
        const detail = error instanceof Error ? error.message : String(error);
        // `accept-edits` writes files unasked: a read-only run cannot proceed in it.
        if (this.spec.enforceReadOnly) throw new Error(`Mistral Vibe could not enter its ask mode (${detail})`);
        this.emit({ type: 'note', message: `Vibe kept its permission mode: session/set_mode failed (${detail})` });
      },
    );
    if (this.spec.model && (!loaded || currentModel(loaded) !== this.spec.model)) {
      // A fresh session does not know the requested model; a loaded one keeps its own unless told
      // (the model changed between turns, #954). Vibe has no `session/set_model` (Method not found
      // on 3.2.4): the model is the `model` session config option.
      await this.client.setConfigOption(this.acpSessionId, 'model', this.spec.model, HANDSHAKE_TIMEOUT_MS).catch((error: unknown) => {
        this.emit({ type: 'note', message: `Vibe kept its model: session/set_config_option failed (${error instanceof Error ? error.message : String(error)})` });
      });
    }
    this.emit({ type: 'session', sessionId: this.acpSessionId });

    const first: ContentBlock[] = [
      ...(this.spec.images ?? []),
      { type: 'text', text: prependSystemPrompt(this.spec.systemPrompt, this.spec.userPrompt) },
    ];
    this.queue.unshift(this.toAcp(first));
    this.pump();
  }

  /** Send the next queued prompt when no turn is running. */
  private pump(): void {
    if (this.turnInFlight || !this.acpSessionId || this.queue.length === 0 || this.client.closed) return;
    const prompt = this.queue.shift()!;
    this.turnInFlight = true;
    this.client.prompt(this.acpSessionId, prompt).then(
      () => this.turnEnded(),
      // An error ANSWER ends the turn (the mapper already settled it); a lost transport does not —
      // the lifecycle settles that one once it knows why the agent went away.
      () => {
        if (!this.client.closed) this.turnEnded();
      },
    );
  }

  private turnEnded(): void {
    if (!this.turnInFlight) return;
    this.turnInFlight = false;
    this.turnsCompleted += 1;
    this.textCoalescer.flush();
    this.emit({ type: 'turn-end' });
    if (this.queue.length > 0) {
      this.pump();
      return;
    }
    if (this.opts.autoEndAfterFirstTurn && this.isOpen && !this.autoEndTimer) {
      this.autoEndTimer = setTimeout(() => this.end(), AUTO_END_DELAY_MS);
      this.autoEndTimer.unref?.();
    }
  }

  // ---- wire → events --------------------------------------------------------------------

  private onFrame(dir: 'in' | 'out', frame: AcpMessage): void {
    if (dir === 'in') this.deadline.touch();
    if (dir === 'in' && this.replayDone && isRecord(frame.params) && isRecord(frame.params.update) && frame.params.update.sessionUpdate === 'available_commands_update') {
      const done = this.replayDone;
      this.replayDone = null;
      // Let the mapper see the marker first, then release the prompt.
      queueMicrotask(done);
    }
    this.applyUi(mapAcpFrame({ dir, frame }, this.ui, vibeDialect));
  }

  private applyUi(mapped: { events: UiEvent[]; state: AcpUiMapperState }): void {
    this.ui = mapped.state;
    for (const event of mapped.events) {
      this.opts.onUiEvent?.(event);
      this.v1FromUi(event);
    }
  }

  /** v1 derived from v2 (AGENT_PROTOCOL.md §2: every v1 event stays derivable from the v2 stream). */
  private v1FromUi(event: UiEvent): void {
    switch (event.type) {
      case 'item.delta':
        if (event.field === 'text') this.textCoalescer.append(event.itemId, event.delta);
        return;
      case 'item.started':
        if (event.item.kind === 'tool') {
          const input = event.item.input ?? { title: event.item.title };
          this.toolCalls.push({ id: event.item.id, name: event.item.name, input });
          this.emit({ type: 'tool-call', id: event.item.id, tool: event.item.name, input });
        }
        return;
      case 'item.completed':
        if (event.item.kind === 'message' && event.item.role === 'assistant') this.textCoalescer.complete(event.item.id, event.item.text);
        if (event.item.kind === 'tool') {
          const failed = event.item.status === 'failed' || event.item.status === 'declined';
          this.emit({
            type: 'tool-result',
            toolCallId: event.item.id,
            result: (failed ? event.item.error : event.item.output) ?? '',
            isError: failed,
          });
        }
        return;
      case 'image':
        this.emit({ type: 'image', mediaType: event.mediaType, data: event.data });
        return;
      case 'usage.updated':
        this.tokensUsed = event.usage.total;
        this.emit({ type: 'token-usage', tokensUsed: this.tokensUsed });
        return;
      case 'session.error':
        // A failed prompt or session is the step's failure. A failed resume is not (the bootstrap
        // notes it and starts a fresh session).
        if (event.fatal || this.turnInFlight) this.fail(event.message);
        return;
      default:
        return;
    }
  }

  private onRequest(request: AcpMessage): AcpRequestAnswer {
    if (request.method !== 'session/request_permission' || !isRecord(request.params)) {
      return { error: { code: -32601, message: `Method not found: ${String(request.method)}` } };
    }
    const options = Array.isArray(request.params.options) ? request.params.options.filter(isRecord) : [];
    if (this.spec.enforceReadOnly) return { result: { outcome: readOnlyPermissionOutcome(options) } };
    const choice =
      options.find((o) => o.kind === 'allow_always') ?? options.find((o) => o.kind === 'allow_once') ?? options[0];
    const title = isRecord(request.params.toolCall) && typeof request.params.toolCall.title === 'string' ? request.params.toolCall.title : 'a tool call';
    if (!choice || typeof choice.optionId !== 'string') {
      this.emit({ type: 'note', message: `Vibe asked permission for ${title} with no option cezar could pick; cancelled` });
      return { result: { outcome: { outcome: 'cancelled' } } };
    }
    this.emit({
      type: 'note',
      message: `Vibe asked permission for ${title}; auto-approved (${String(choice.kind ?? choice.optionId)}) — cezar runs Vibe in ${this.modeSet ? VIBE_AUTO_MODE : 'its default'} mode`,
    });
    return { result: { outcome: { outcome: 'selected', optionId: choice.optionId } } };
  }

  // ---- helpers --------------------------------------------------------------------------

  private toAcp(content: ContentBlock[]): AcpContentBlock[] {
    const blocks: AcpContentBlock[] = [];
    let droppedImages = 0;
    for (const block of content) {
      if (block.type === 'text') blocks.push({ type: 'text', text: block.text });
      else if (this.imagesSupported || !this.acpSessionId) blocks.push({ type: 'image', data: block.source.data, mimeType: block.source.media_type });
      else droppedImages += 1;
    }
    if (droppedImages > 0) this.emit({ type: 'note', message: `vibe-acp does not accept images; dropped ${droppedImages}` });
    return blocks;
  }

  private fail(message: string): void {
    if (this.failed) return;
    this.failed = message;
    this.emit({ type: 'error', message });
  }

  private emit(event: AgentEvent): void {
    this.onEvent?.(event);
  }

  private stderrText(): string {
    return this.stderr.join('');
  }

  /** Close stdin, then SIGTERM→SIGKILL for a CLI that ignores EOF (#703, #844). `hard` skips the
   *  EOF grace: cancel means now. */
  private terminate(hard: boolean): void {
    try {
      this.child.stdin.end();
    } catch {
      // already gone
    }
    const signal = (sig: NodeJS.Signals): void => {
      if (this.hasExited()) return;
      this.terminatedByCezar = true;
      this.child.kill(sig);
    };
    if (hard) {
      this.terminatedByCezar = true;
      signal('SIGTERM');
      const kill = setTimeout(() => signal('SIGKILL'), EOF_KILL_GRACE_MS);
      kill.unref?.();
      this.timers.push(kill);
      return;
    }
    const term = setTimeout(() => {
      signal('SIGTERM');
      const kill = setTimeout(() => signal('SIGKILL'), EOF_KILL_GRACE_MS);
      kill.unref?.();
      this.timers.push(kill);
    }, EOF_TERM_GRACE_MS);
    term.unref?.();
    this.timers.push(term);
  }
}

function currentModel(result: Record<string, unknown>): string | undefined {
  const models = isRecord(result.models) ? result.models : undefined;
  if (models && typeof models.currentModelId === 'string') return models.currentModelId;
  // Vibe (3.2.4) has no `models` object: the model rides the `configOptions` array instead.
  const options = Array.isArray(result.configOptions) ? result.configOptions : [];
  const model = options.find((option) => isRecord(option) && option.id === 'model');
  return model && typeof model.currentValue === 'string' ? model.currentValue : undefined;
}

function waitForExit(child: ChildProcessWithoutNullStreams): Promise<number | null> {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => {
    child.once('close', (code) => resolve(code));
    child.once('error', () => resolve(child.exitCode ?? null));
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/** Path to the bundled mock (`scripts/mock-vibe-acp.mjs`), for CEZ_DRY_RUN=1. */
function mockVibePath(): string {
  // Resolved like `mockGeminiPath`: `new URL().pathname` yields `/C:/…` on Windows, which spawn rejects.
  const here = dirname(fileURLToPath(import.meta.url));
  // here = <pkg>/dist/core (built) or <pkg>/src/core (tsx dev).
  return resolvePath(here, '..', '..', 'scripts', 'mock-vibe-acp.mjs');
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
