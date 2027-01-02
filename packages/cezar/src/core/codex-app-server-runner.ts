import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { readHarnessFsEntry, readRegularFileFollowing } from '../fs-read.ts';
import { unwrapJsonErrorEnvelope } from './agent-errors.ts';
import { CodexToolPolicyError } from './codex-tool-policy.ts';
import { ENDPOINT_KEY, ENDPOINT_URL } from './api-key-endpoint.ts';
import { compileCodexRestrictedPolicy, type CodexRestrictedPolicy } from './codex-restricted-policy.ts';
import { prepareRestrictedCodexHome, type RestrictedCodexHome } from './codex-restricted-home.ts';
import { CodexReadBroker, codexReadTool } from './codex-restricted-tools.ts';
import { codexFeaturesToDisable, parseCodexFeaturePage, verifyRestrictedCodexFeatures, verifyRestrictedCodexIdentity, verifyRestrictedCodexConfig, verifyRestrictedCodexRequirements, verifyRestrictedCodexServices, verifyRestrictedCodexThread, type CodexFeature } from './codex-restricted-preflight.ts';
import { emitUsageWindows, normalizeCodexUsageWindows } from './usage-windows.ts';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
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
import { isSignalTerminationExit, prependSystemPrompt, stringifyToolPayload, trackChildExit } from './agent-runner.ts';
import {
  AUTO_END_DELAY_MS,
  DEFAULT_RUN_TIMEOUT_MS,
  KILL_GRACE_MS,
} from './claude-cli-runner.ts';
import type { UiAskRequestedEvent } from './ui-events.ts';
import { ASK_MAX_QUESTIONS, parseAskRequest, type AskQuestion } from './ask.ts';
import { readNdjson } from './ndjson.ts';
import { skippedServersNote, toCodexConfigOverrides } from './private-mcp.ts';
import { V1TextCoalescer } from './v1-text-coalescer.ts';
import {
  CodexAppServerRpc,
  codexSpawnError,
  endCodexAppServer,
  resolveCodexExecutable,
  spawnCodexAppServer,
  type CodexAppServerMessage,
  waitForCodexAppServerExit,
} from './codex-app-server-transport.ts';
import {
  codexSessionStarted,
  codexTurnError,
  createCodexUiState,
  mapCodexNotification,
  type CodexUiMapping,
  type CodexUiMapperState,
} from './codex-ui-mapper.ts';
import { armInactivityDeadline, inactivityTimeoutMessage } from './inactivity-deadline.ts';
import { explainCodexModelError } from './agent-errors.ts';
import { holdForOwnShutdown, ownShutdownExitMessage, ownSignalBehindExit, watchOwnSignals } from './process-signals.ts';

export interface CodexRunnerOptions {
  /** Override the binary name/path; defaults to `codex` on PATH. */
  bin?: string;
  /** Inactivity timeout for a run (ms); per-spec `timeoutMs` still wins. */
  timeoutMs?: number;
  /** Waits between `thread/resume` retries while another process holds the thread. */
  resumeLockRetryMs?: readonly number[];
  /** Trial real-AI turns (`trialRealAiRunner`): read auth/config from the real Codex home even under CEZ_DRY_RUN=1. */
  allowRealHomeInDryRun?: boolean;
}

/** ~16s: outlasts a previous session's own EOF→TERM→KILL teardown (12s) before forking. */
const RESUME_LOCK_RETRY_MS: readonly number[] = [250, 500, 1_000, 2_000, 4_000, 4_000, 4_000];
/** After a hard-stopped app-server exits, how long its stdout may stay open before we stop reading.
 *  A normal exit closes it well within this; only a pipe a descendant inherited outlives it (#1929). */
const EXITED_STDOUT_GRACE_MS = 1_000;

/**
 * `AgentRunner` over `codex app-server` — the same JSONL transport the VS Code
 * extension and desktop app use (JSON-RPC 2.0, newline-delimited, over
 * stdin/stdout). One long-lived process per session gives Codex the same
 * multi-turn shape as the Claude runner: `turn/start` for a new turn,
 * `turn/steer` for a mid-turn follow-up, `turn/interrupt` to cancel, and
 * `thread/resume` to reopen a stored thread for "Continue".
 *
 * Auth = the host's logged-in ChatGPT/Codex session (or CODEX_API_KEY). The
 * agent runs autonomously via `sandbox: danger-full-access` +
 * `approvalPolicy: never`, matching cezar's default auto permission mode
 * (spec 2026-07-17-permission-modes). Supported read grants use an isolated home,
 * no native execution environment, and cezar's read broker; unsupported grants refuse. `CEZ_CODEX_NETWORK=0` retains the previous
 * network-blocked `workspace-write` sandbox as an explicit restriction.
 */
/**
 * The `thread/start` / `thread/resume` overrides. Full access is the `auto` preset shared by all
 * backends; besides avoiding prompts, it keeps container installs working when bubblewrap cannot
 * create a UID map (#563). `CEZ_CODEX_NETWORK=0` remains the explicit sandbox opt-out, and under
 * it the run's artifacts directory is added as a writable root, or a sandboxed run could not
 * publish (spec 2026-10-22-html-artifacts-and-impact).
 */
export function codexThreadOverrides(
  spec: Pick<AgentRunSpec, 'model' | 'cwd' | 'env' | 'enforceReadOnly'>,
  sessionConfig: Record<string, unknown> | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, unknown> {
  const stageOnly = spec.env?.CEZ_HARNESS_STAGE_ONLY === '1';
  const sandboxed = stageOnly || env.CEZ_CODEX_NETWORK === '0';
  // Harness phases keep the narrower writable roots from codexStageOnlyArgs: granting the
  // ordinary run's artifacts directory here would widen that boundary on start and resume.
  const artifacts = sandboxed && !stageOnly ? spec.env?.CEZ_ARTIFACTS_DIR : undefined;
  // Private MCP servers (spec 2026-10-07-private-project-mcp) ride in as per-server dotted
  // config overrides, so the user's own [mcp_servers] table is extended, never replaced.
  const config = artifacts
    ? { ...sessionConfig, 'sandbox_workspace_write.writable_roots': [artifacts] }
    : sessionConfig;
  return {
    model: spec.model,
    cwd: spec.cwd,
    sandbox: spec.enforceReadOnly ? 'read-only' : sandboxed ? 'workspace-write' : 'danger-full-access',
    approvalPolicy: 'never',
    config,
  };
}

function configTable(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Codex config response');
  return value as Record<string, unknown>;
}

function managedShellOverrides(response: Record<string, unknown>): Record<string, unknown> {
  const shellPolicy = configTable(response.config).shell_environment_policy;
  const policy = shellPolicy === undefined ? {} : configTable(shellPolicy);
  // Extend the effective representation. Setting legacy exclude on top of named
  // filters would erase them. Native config/read reports unset fields as null.
  // Legacy arrays replace lower arrays as a whole.
  if (policy.filters != null) {
    configTable(policy.filters);
    return { [`shell_environment_policy.filters.${ENDPOINT_KEY}`]: 'exclude' };
  }
  const exclude = policy.exclude ?? [];
  if (!Array.isArray(exclude) || !exclude.every((entry) => typeof entry === 'string')) throw new Error('Invalid Codex exclusions');
  return { 'shell_environment_policy.exclude': [...new Set([...exclude, ENDPOINT_KEY])] };
}

export class CodexAppServerRunner implements AgentRunner {
  readonly backend = 'codex' as const;

  private readonly bin: string;
  private readonly timeoutMs: number;
  private readonly resumeLockRetryMs: readonly number[];
  private readonly allowRealHomeInDryRun: boolean;
  private lastSession: CodexSession | null = null;

  constructor(opts: CodexRunnerOptions = {}) {
    this.bin = resolveCodexExecutable(opts.bin);
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS;
    this.resumeLockRetryMs = opts.resumeLockRetryMs ?? RESUME_LOCK_RETRY_MS;
    this.allowRealHomeInDryRun = opts.allowRealHomeInDryRun === true;
  }

  async run(spec: AgentRunSpec, onEvent?: (event: AgentEvent) => void): Promise<AgentRunResult> {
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
    const policy = compileCodexRestrictedPolicy(spec);
    const session = new CodexSession(this.bin, this.timeoutMs, this.resumeLockRetryMs, spec, onEvent, opts, policy, this.allowRealHomeInDryRun);
    this.lastSession = session;
    return session;
  }
}

interface PendingUserInput {
  readonly rpcId: number | string;
  readonly questions: AskQuestion[];
  readonly publishedQuestions: UiAskRequestedEvent['questions'];
}

/** One live `codex app-server` process driving a single thread. */
class CodexSession implements AgentSession {
  readonly result: Promise<AgentRunResult>;
  readonly processExited!: Promise<void>;

  private readonly child!: ChildProcessWithoutNullStreams;
  private readonly restrictedHome?: RestrictedCodexHome;
  private readonly readBroker?: CodexReadBroker;
  private enforcementActive = false;
  private readonly rpc!: CodexAppServerRpc;
  private stdinOpen = true;
  /** Teardown rejects follow-up RPCs after the owning run may have gone away.
   * Do not route that self-inflicted rejection through the discarded floating
   * promise, while keeping the normal cancellation lifecycle (`done`) intact
   * for existing session consumers (#1105). */
  private followUpDeliveryOpen = true;
  private threadId: string | undefined;
  private activeTurnId: string | undefined;
  /** Codex reports provider failures in a standalone `error` notification immediately before
   *  the terminal `turn/completed` frame. Keep it until that boundary so the v1 error event
   *  carries the provider's real message (and reset time) instead of a generic fallback. */
  private pendingTurnError: { message: string; codexErrorInfo?: string } | undefined;
  private pendingUserInput: PendingUserInput | undefined;
  private readonly toolCalls: AgentToolCallRecord[] = [];
  private readonly textChunks: string[] = [];
  /** Streamed agentMessage deltas buffered per item — v1 `text` is emitted
   *  once per completed item (claude parity: one event per complete block),
   *  never per delta, so the persisted transcript and the headless CLI get
   *  whole paragraphs. Streaming display rides protocol v2's `item.delta`. */
  private readonly textCoalescer = new V1TextCoalescer((text) => {
    this.textChunks.push(text);
    this.emit({ type: 'text', text });
  });
  private tokensUsed = 0;
  /**
   * Did the CURRENT turn's last act turn out to be the app-server compacting its own
   * context window (#955)? Set by a completed `contextCompaction` item on OUR thread and
   * cleared by anything after it that could be a real handoff — an assistant message, a
   * native `requestUserInput`, or the next turn starting. The turn boundary then carries it
   * out as the additive `turn-end` reason, because `turn/completed` is byte-identical
   * whether the model stopped to hand over or the session merely paused to tidy itself up.
   */
  private compactionEndedTurn = false;
  private ready!: Promise<void>;
  private autoEndTimer: NodeJS.Timeout | undefined;
  private eofTermTimer: NodeJS.Timeout | undefined;
  private eofKillTimer: NodeJS.Timeout | undefined;
  private hardKillTimer: NodeJS.Timeout | undefined;
  private stdoutReleaseTimer: NodeJS.Timeout | undefined;
  /** Set when a hard stop stopped reading stdout itself, so the read loop's end is teardown, not an error. */
  private stdoutReleased = false;
  private spawnFailed: Error | null = null;
  private timedOut = false;
  /** Set the moment WE signal the child (EOF watchdog, cancel, kill switch).
   *  codex handles the signal and exits 143, so without this the runner reads
   *  its own teardown as a codex failure (#703). */
  private terminatedByCezar = false;
  /** When this session spawned: a signal cezar itself received after it names the child's exit. */
  private readonly startedAt = Date.now();
  /** "Has the app-server really terminated?" — the question `child.killed`
   *  does not answer: it flips on signal delivery, so the SIGTERM this runner
   *  sends would otherwise veto its own SIGKILL escalation (#844). */
  private readonly hasExited: () => boolean;
  /** Protocol v2 emission — additive alongside v1 (`onEvent` keeps flowing
   *  byte-identical); the channel is `opts.onUiEvent` (RunManager wiring
   *  lands in R2 step 2.1). */
  private uiState: CodexUiMapperState = createCodexUiState();

  constructor(
    private readonly bin: string,
    timeoutMs: number,
    private readonly resumeLockRetryMs: readonly number[],
    private readonly spec: AgentRunSpec,
    private readonly onEvent: ((event: AgentEvent) => void) | undefined,
    private readonly opts: SessionOptions,
    private readonly policy?: CodexRestrictedPolicy,
    allowRealHomeInDryRun = false,
  ) {
    if (policy) {
      if (process.platform !== 'darwin' && process.platform !== 'linux') throw new CodexToolPolicyError('restricted execution is unavailable on this platform');
      this.restrictedHome = prepareRestrictedCodexHome(spec, process.env, { allowRealHome: allowRealHomeInDryRun });
      this.readBroker = new CodexReadBroker(policy, spec, this.restrictedHome.toolEnv, this.restrictedHome.githubReadsAllowed);
    }
    watchOwnSignals();
    try {
      // Stage-only harness phases run under the workspace-write sandbox, whose
      // write boundary is the worktree — but the phase-result contract lives in
      // the run's agent-output dir OUTSIDE it (eval run d6ebd27c). Grant that
      // one directory, as claude's guard does: never the `additionalDirectories`
      // runs tree, which holds the guard script and the run ledger.
      const stageOnlyOutput =
        spec.env?.CEZ_HARNESS_STAGE_ONLY === '1' ? spec.env.CEZ_HARNESS_OUTPUT_DIR : undefined;
      const writableRoots = stageOnlyOutput ? codexStageOnlyArgs(spec.cwd, spec.env, stageOnlyOutput) : [];
      this.child = spawnCodexAppServer(bin, spec.cwd, spec.env, this.restrictedHome?.env, writableRoots);
      this.rpc = new CodexAppServerRpc(this.child);
    } catch (err) {
      throw codexSpawnError(err, bin);
    }

    this.hasExited = trackChildExit(this.child);
    this.processExited = new Promise<void>((resolve) => {
      if (this.hasExited()) resolve();
      else this.child.once('exit', () => resolve());
    });
    this.child.once('exit', () => {
      this.readBroker?.close();
      this.stdinOpen = false;
    });
    this.child.on('error', (err: NodeJS.ErrnoException) => {
      this.spawnFailed = codexSpawnError(err, bin);
    });
    const stderrChunks: string[] = [];
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk: string) => stderrChunks.push(chunk));

    // Optional inactivity kill switch (disabled for interactive sessions).
    const limitMs = spec.timeoutMs ?? timeoutMs;
    let killTimer: NodeJS.Timeout | undefined;
    const deadline = armInactivityDeadline(limitMs, () => {
      this.timedOut = true;
      this.interrupt();
      this.child.stdout.destroy();
      killTimer = setTimeout(() => {
        if (!this.hasExited()) {
          this.terminatedByCezar = true;
          this.child.kill('SIGKILL');
        }
      }, KILL_GRACE_MS);
      killTimer.unref?.();
    });

    // Handshake → thread → first turn. Kicked off concurrently with the read
    // loop below (which resolves the request() promises this awaits).
    this.ready = this.bootstrap();

    this.result = (async (): Promise<AgentRunResult> => {
      let sessionError: unknown;
      try {
        const readLoop = async () => {
          for await (const line of readNdjson(this.child.stdout)) {
            if (this.timedOut) break;
            deadline.touch();
            let msg: CodexAppServerMessage;
            try {
              msg = JSON.parse(line) as CodexAppServerMessage;
            } catch {
              continue; // not JSON-RPC — skip
            }
            if (msg.method === 'account/rateLimits/updated') {
              emitUsageWindows(spec.onUsageWindows, normalizeCodexUsageWindows(msg.params));
            }
            // A sub-agent child thread's turn lifecycle must reach neither channel (#600):
            // v1 would emit a bogus `turn-end`, and the v2 mapper — which carries no thread
            // identity — would record the child turn as the parent's, clearing its turn-scoped
            // plan/reasoning state and resetting the current turn id. Child ITEM events still
            // flow, so nested sub-agent activity keeps rendering.
            if (this.isForeignTurnLifecycle(msg)) continue;
            // The thread RPC result supplies the model and identifies the main thread.
            // Its notification can arrive first, so bootstrap alone publishes the session.
            if (msg.method !== 'thread/started') this.emitUi((state) => mapCodexNotification(msg, state, spec.publication));
            this.dispatch(msg);
          }
        };
        // Start consuming stdout before awaiting bootstrap: JSON-RPC responses
        // read here settle the initialize/thread/turn requests. Owning both
        // promises makes every bootstrap rejection part of session.result.
        await Promise.all([this.ready, readLoop()]);
      } catch (err) {
        if (!this.timedOut && !this.stdoutReleased) {
          sessionError = err;
          // Bootstrap failed before a usable turn exists. Closing stdin lets
          // app-server exit normally; end() also owns the TERM/KILL watchdog
          // if a broken child ignores EOF.
          this.end();
        }
      } finally {
        this.readBroker?.close();
        deadline.clear();
        if (killTimer) clearTimeout(killTimer);
        if (this.autoEndTimer) clearTimeout(this.autoEndTimer);
        this.stdinOpen = false;
      }

      const exitCode = await waitForCodexAppServerExit(this.child);
      if (this.eofTermTimer) clearTimeout(this.eofTermTimer);
        if (this.eofKillTimer) clearTimeout(this.eofKillTimer);
        if (this.hardKillTimer) clearTimeout(this.hardKillTimer);
        if (this.stdoutReleaseTimer) clearTimeout(this.stdoutReleaseTimer);
      this.rpc.rejectPending();

      if (this.spawnFailed) throw this.spawnFailed;
      if (sessionError) throw sessionError;

      // Timeout/interrupt can end the read loop mid-item — recover buffered prose.
      this.textCoalescer.flush();
      const text = this.textChunks.join('\n').trim();
      const base: AgentRunResult = {
        text,
        toolCalls: this.toolCalls,
        tokensUsed: this.tokensUsed,
        sessionId: this.threadId ?? spec.sessionId,
      };

      if (this.timedOut) {
        this.emit({ type: 'error', message: inactivityTimeoutMessage('codex app-server', limitMs, deadline.expiredBy) });
        this.emit({ type: 'done' });
        return base;
      }

      // Our own EOF watchdog / cancel signal coming back as 143/137 — the
      // teardown cezar asked for, not a codex failure (#703).
      if (this.terminatedByCezar && isSignalTerminationExit(exitCode)) {
        this.emit({
          type: 'note',
          message: `codex app-server did not exit on its own after close; terminated by cezar (code ${exitCode})`,
        });
        this.emit({ type: 'done' });
        return base;
      }

      // The signal reached cezar too: its shutdown, left for boot recovery (telemetry 3ac6bbe3).
      const ownSignal = this.terminatedByCezar ? undefined : await ownSignalBehindExit(exitCode, this.startedAt);
      if (ownSignal) {
        await holdForOwnShutdown();
        const message = ownShutdownExitMessage('codex app-server', ownSignal, exitCode!);
        this.emit({ type: 'error', message });
        throw new Error(message);
      }

      if (exitCode !== 0 && exitCode !== null) {
        const stderr = stderrChunks.join('').trim();
        const detail = this.restrictedHome ? ' — isolated startup or account/provider configuration failed' : stderr ? ` — ${stderr.split('\n').slice(-3).join(' | ')}` : '';
        const message = `codex app-server exited with code ${exitCode}${detail}`;
        this.emit({ type: 'error', message });
        throw new Error(message);
      }

      this.emit({ type: 'done' });
      return base;
    })();
  }

  get open(): boolean {
    return this.stdinOpen;
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  sendMessage(content: ContentBlock[]): boolean {
    if (!this.stdinOpen) return false;
    if (this.autoEndTimer) {
      clearTimeout(this.autoEndTimer);
      this.autoEndTimer = undefined;
    }
    const text = textOf(content);
    if (!text) return true;
    if (this.pendingUserInput) {
      const pending = this.pendingUserInput;
      this.pendingUserInput = undefined;
      this.rpc.respond({ id: pending.rpcId, result: { answers: userInputAnswers(pending.questions, text, pending.publishedQuestions) } });
      return true;
    }
    // Wait for the thread to exist, then steer the live turn or start a new one.
    void this.ready
      .then(() => this.startOrSteerTurn(text))
      .catch((err: unknown) => {
        if (this.followUpDeliveryOpen) {
          this.emit(this.asyncTurnFailure(err instanceof Error ? err.message : String(err)));
        }
      });
    return true;
  }

  /**
   * How a `turn/start` / `turn/steer` that was ACCEPTED into stdin but REJECTED by the
   * app-server reaches the run (#955).
   *
   * `sendMessage` answers `true` as soon as the frame is written, so
   * `RunManager.deliverMessage` has already cleared `waiting` and written `running` by the
   * time the JSON-RPC response settles. When the rejection was a refused `turn/start` there
   * is now NO turn at all, and as a mere `note` that state was invisible to the run
   * lifecycle: the task sat at `running` forever with nothing running — the silent zombie.
   * `error` is the SAME authority `turn/failed` already carries for the same class of event,
   * and `RunManager` turns it into a visible failed run the user can act on.
   *
   * Two failures deliberately stay notes, because neither leaves a zombie behind:
   *
   *  - a failure cezar itself caused. Once stdin is closed or we have signalled the child,
   *    every request still in flight is rejected by `rejectPending` as part of an ordinary
   *    teardown, and escalating those would make every cancel a failed run — the
   *    self-inflicted failure #703 removed.
   *  - a refused `turn/steer` while a turn is STILL LIVE. The session is demonstrably
   *    working and `RunManager`'s `running` is simply true; what was lost is the follow-up,
   *    not the run. Escalating would interrupt the turn in flight and throw away real work
   *    to report a problem the run does not have. The note says the message did not land so
   *    the user can resend it once the turn ends.
   */
  private asyncTurnFailure(detail: string): AgentEvent {
    // Read in the order of the two exceptions above, then the rule.
    if (!this.stdinOpen || this.terminatedByCezar || this.timedOut) {
      return { type: 'note', message: `codex: turn failed: ${detail}` };
    }
    if (this.activeTurnId) {
      return {
        type: 'note',
        message: `codex: the follow-up did not reach the model and was dropped — the turn already in flight is still running: ${detail}`,
      };
    }
    return { type: 'error', message: `codex: turn failed: ${explainCodexModelError(detail, this.spec.model)}` };
  }

  end(): void {
    this.readBroker?.close();
    if (!this.stdinOpen) return;
    this.rejectPendingUserInput('session ended');
    this.stdinOpen = false;
    this.followUpDeliveryOpen = false;
    try {
      endCodexAppServer(
        this.child,
        (term, kill) => {
          this.eofTermTimer = term;
          this.eofKillTimer = kill;
        },
        () => {
          this.terminatedByCezar = true;
        },
      );
    } catch {
      // already gone
    }
  }

  interrupt(): void {
    this.readBroker?.close();
    this.stdinOpen = false;
    this.followUpDeliveryOpen = false;
    this.rejectPendingUserInput('turn interrupted');
    // Best-effort graceful cancel of the in-flight turn, then hard stop.
    if (this.threadId && this.activeTurnId) {
      void this.rpc.request('turn/interrupt', { threadId: this.threadId, turnId: this.activeTurnId }).catch(
        () => undefined,
      );
    }
    if (!this.hasExited()) {
      this.terminatedByCezar = true;
      this.child.kill('SIGTERM');
    }
  }

  hardStop(): void {
    this.interrupt();
    void this.processExited.then(() => {
      if (this.stdoutReleaseTimer) return;
      this.stdoutReleaseTimer = setTimeout(() => this.releaseStdout(), EXITED_STDOUT_GRACE_MS);
      this.stdoutReleaseTimer.unref?.();
    });
    if (this.hardKillTimer || this.hasExited()) return;
    this.hardKillTimer = setTimeout(() => {
      if (!this.hasExited()) {
        this.terminatedByCezar = true;
        this.child.kill('SIGKILL');
      }
    }, KILL_GRACE_MS);
    this.hardKillTimer.unref?.();
  }

  /** End the read loop on a stdout a surviving descendant still holds open (#1929). */
  private releaseStdout(): void {
    const stdout = this.child.stdout;
    if (stdout.readableEnded || stdout.destroyed) return;
    this.stdoutReleased = true;
    stdout.destroy();
    // No reply can arrive any more; a handshake still in flight must not keep `ready` pending.
    this.rpc.rejectPending();
  }

  // ---- protocol -----------------------------------------------------------

  private async bootstrap(): Promise<void> {
    const identity = this.rpc.initialize();

    // The thread/* results name the model the thread actually runs on — what "auto" resolved to.
    let model: string | undefined;
    if (this.restrictedHome) {
      let timer: NodeJS.Timeout | undefined;
      // Preserve the writer-lock recovery window inside the bounded preflight.
      const startupMs = 15_000 + (this.spec.resume ? this.resumeLockRetryMs.reduce((sum, delay) => sum + delay, 0) : 0);
      try {
        model = await Promise.race([identity.then(value => this.bootstrapRestricted(value)).catch(err => {
          if (err instanceof CodexToolPolicyError) throw err;
          if (err instanceof Error && /no rollout found/i.test(err.message)) throw new Error(`no rollout found for thread id ${this.spec.sessionId ?? ''}`);
          throw new CodexToolPolicyError('isolated startup could not be verified; check the selected account and model provider');
        }), new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new CodexToolPolicyError('isolated startup verification timed out; check the selected account and model provider')), startupMs);
        })]);
      } finally { if (timer) clearTimeout(timer); }
    } else {
      await identity;
      const mcpConfig = this.privateMcpConfig();
      const config = this.spec.env?.[ENDPOINT_URL] && this.spec.env[ENDPOINT_KEY]
        ? { ...mcpConfig, ...await this.readManagedShellPolicy() }
        : mcpConfig;
      if (!this.stdinOpen) throw new Error('codex: startup was interrupted');
      const overrides = codexThreadOverrides(this.spec, config);
      if (this.spec.resume && this.spec.sessionId) {
        ({ threadId: this.threadId, model } = await this.resumeThread(this.spec.sessionId, clean(overrides)));
      } else {
        const res = await this.rpc.request('thread/start', clean(overrides));
        this.threadId = threadIdOf(res) ?? this.spec.sessionId;
        model = threadModelOf(res);
      }
    }
    if (!this.stdinOpen) throw new Error('codex: startup was interrupted');
    if (this.threadId) {
      const sessionId = this.threadId;
      this.opts.onResumeSession?.({ sessionId });
      this.emit({ type: 'session', sessionId });
      this.emitUi((state) => codexSessionStarted(sessionId, state, model));
    }

    // Native developerInstructions replaces config guidance and stays stale on resume/fork.
    // Keep each invocation's current guidance in its opening turn instead.
    this.enforcementActive = !!this.restrictedHome;
    if (this.restrictedHome) this.emit({ type: 'note', message: 'codex: isolated read-only enforcement active; native execution disabled, reads handled by cezar' });
    await this.startOrSteerTurn(prependSystemPrompt(this.spec.systemPrompt, this.spec.userPrompt));
  }

  private async readManagedShellPolicy(): Promise<Record<string, unknown>> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const response = await Promise.race([
        this.rpc.request('config/read', { cwd: this.spec.cwd }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Codex shell policy read timed out')), 15_000);
        }),
      ]);
      return managedShellOverrides(response);
    } catch {
      throw new Error('Codex could not protect the managed API key from native shell tools. Update Codex and check its shell environment config.');
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async bootstrapRestricted(identity: Record<string, unknown>): Promise<string | undefined> {
    const home = this.restrictedHome!;
    const { baseline } = verifyRestrictedCodexIdentity(identity, home);
    verifyRestrictedCodexConfig(await this.rpc.request('config/read', { cwd: this.spec.cwd, includeLayers: true }), home);
    verifyRestrictedCodexRequirements(await this.rpc.request('configRequirements/read', {}));
    const absentServices = async (threadId?: string) => verifyRestrictedCodexServices(
      await this.rpc.request('hooks/list', threadId ? { threadId } : { cwds: [this.spec.cwd] }),
      await this.rpc.request('mcpServerStatus/list', threadId ? { threadId } : {}),
    );
    await absentServices();
    // Past the 0.169.0 baseline, a feature this isolation has never heard of may be a native tool.
    const unknownOn = baseline ? [] : codexFeaturesToDisable(await this.codexFeatures());
    if (!this.stdinOpen) throw new Error('codex: isolated startup was interrupted');
    const overrides = clean({ model: this.spec.model, cwd: this.spec.cwd, sandbox: 'read-only', approvalPolicy: 'never', config: {
      ...Object.fromEntries(unknownOn.map(key => [`features.${key}`, false])),
      ...Object.fromEntries(Object.entries(this.restrictedHome!.config.features as Record<string, boolean>).map(([key, value]) => [`features.${key}`, value])),
      web_search: 'disabled',
    } });
    let model: string | undefined;
    if (this.spec.resume && this.spec.sessionId) ({ threadId: this.threadId, model } = await this.resumeThread(this.spec.sessionId, overrides));
    else {
      const res = await this.rpc.request('thread/start', { ...overrides, environments: [], dynamicTools: [codexReadTool(this.policy!)] });
      verifyRestrictedCodexThread(res, this.spec.cwd);
      this.threadId = threadIdOf(res);
      model = threadModelOf(res);
    }
    if (!this.threadId) throw new Error('codex: isolated thread did not return an id');
    if (!baseline) verifyRestrictedCodexFeatures(await this.codexFeatures(this.threadId));
    await absentServices(this.threadId);
    return model;
  }

  /** Every page of `experimentalFeature/list`, for the thread's effective config when given. */
  private async codexFeatures(threadId?: string): Promise<CodexFeature[]> {
    const features: CodexFeature[] = [];
    let cursor: string | null | undefined;
    for (let page = 0; page < 20; page++) {
      const result = parseCodexFeaturePage(await this.rpc.request('experimentalFeature/list', { limit: 500, ...(cursor ? { cursor } : {}), ...(threadId ? { threadId } : {}) }));
      features.push(...result.data);
      cursor = result.nextCursor;
      if (!cursor) return features;
    }
    throw new CodexToolPolicyError('Codex reported too many native features to verify');
  }

  /**
   * `thread/resume`, tolerating another live app-server that still holds the thread's writer
   * lock — the previous session draining its turn after a Continue or a cezar restart. Wait
   * for it to let go; if it never does, fork the stored thread (forking takes no writer lock)
   * so the run keeps its history instead of failing on a lock it cannot break.
   */
  private async resumeThread(threadId: string, overrides: Record<string, unknown>): Promise<{ threadId: string; model?: string }> {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.rpc.request('thread/resume', { threadId, ...overrides });
        if (this.restrictedHome) verifyRestrictedCodexThread(res, this.spec.cwd);
        return { threadId, model: threadModelOf(res) };
      } catch (err) {
        if (!isActiveWriterError(err) || !this.stdinOpen) throw err;
        const delay = this.resumeLockRetryMs[attempt];
        if (delay === undefined) break;
        await new Promise((resolve) => setTimeout(resolve, delay).unref?.());
        if (!this.stdinOpen) throw err;
      }
    }
    const res = await this.rpc.request('thread/fork', { threadId, ...overrides });
    if (this.restrictedHome) verifyRestrictedCodexThread(res, this.spec.cwd);
    const forkedId = threadIdOf(res);
    if (!forkedId) throw new Error(`codex: thread ${threadId} is open in another Codex process and could not be forked`);
    this.emit({
      type: 'note',
      message: `codex: thread ${threadId} is still open in another Codex process — continuing in a fork of it (${forkedId})`,
    });
    return { threadId: forkedId, model: threadModelOf(res) };
  }

  private async startOrSteerTurn(text: string): Promise<void> {
    if (!this.threadId) return;
    const input = [{ type: 'text', text, text_elements: [] }];
    if (this.activeTurnId) {
      await this.rpc.request('turn/steer', {
        threadId: this.threadId,
        input,
        expectedTurnId: this.activeTurnId,
      });
      return;
    }
    // Ask the app-server for reasoning summaries; without this the model runs
    // with its default (no summary), so the reasoning thread stays empty even
    // though the mapper and UI can render it. The override persists for this
    // turn and every subsequent turn, so seeding it on turn/start is enough.
    //
    // `effort` rides the same request but does NOT depend on that persistence
    // claim, which was written about `summary` alone. It needs no equivalent,
    // because there is no turn this branch does not cover: `turn/steer` above
    // injects into a turn that ALREADY started here with the effort applied
    // (it is gated on an active turn id, so it is never a turn of its own), and
    // every genuinely new turn comes back through this branch and re-sends
    // `this.spec.reasoningEffort`, which is fixed for the session. So no turn
    // can run at a different effort than the one selected for the session.
    // Omitted when unset — absence is what preserves the App Server's native
    // default, and the run record distinguishes "unset" from any chosen value.
    const res = await this.rpc.request('turn/start', {
      threadId: this.threadId,
      input,
      summary: reasoningSummary(),
      ...(this.restrictedHome ? { approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly', networkAccess: false }, environments: [] } : {}),
      ...(this.spec.reasoningEffort ? { effort: this.spec.reasoningEffort } : {}),
    });
    this.activeTurnId = turnIdOf(res) ?? this.activeTurnId;
  }

  private dispatch(msg: CodexAppServerMessage): void {
    if (this.rpc.dispatchResponse(msg)) return;
    if (msg.method === 'item/tool/requestUserInput' && (typeof msg.id === 'number' || typeof msg.id === 'string')) {
      this.handleUserInputRequest(msg.id, msg.params ?? {});
      return;
    }
    if (this.restrictedHome && typeof msg.method === 'string' && (typeof msg.id === 'string' || typeof msg.id === 'number')) {
      const params = msg.params ?? {};
      if (msg.method === 'item/tool/call' && this.enforcementActive && params.threadId === this.threadId && (!this.activeTurnId || params.turnId === this.activeTurnId)) {
        void this.readBroker!.call(params).then(result => this.rpc.respond({ id: msg.id, result }));
      } else {
        // Includes command/file/permission approvals, MCP elicitations, foreign threads and unknown requests.
        const denial = msg.method === 'item/commandExecution/requestApproval' || msg.method === 'item/fileChange/requestApproval'
          ? { decision: 'decline' }
          : msg.method === 'item/permissions/requestApproval' ? { permissions: {}, scope: 'turn' }
          : msg.method === 'mcpServer/elicitation/request' ? { action: 'decline' }
          : msg.method === 'execCommandApproval' || msg.method === 'applyPatchApproval' ? { decision: 'denied' }
          : undefined;
        this.rpc.respond(denial ? { id: msg.id, result: denial } : { id: msg.id, error: { code: -32601, message: 'cezar: native or ungranted tools are disabled for this restricted step' } });
      }
      return;
    }
    if (typeof msg.method === 'string') this.handleNotification(msg.method, msg.params ?? {});
  }

  private handleUserInputRequest(rpcId: number | string, params: Record<string, unknown>): void {
    const questions = codexAskQuestions(params.questions);
    if (!questions) {
      this.rpc.respond({ id: rpcId, error: { code: -32602, message: 'unsupported or malformed requestUserInput payload' } });
      return;
    }
    if (this.pendingUserInput) this.rejectPendingUserInput('superseded by a newer requestUserInput');
    // A native ask IS the user owning the next action, whatever happened before it (#955).
    this.compactionEndedTurn = false;
    const event: UiAskRequestedEvent = { type: 'ask.requested', requestId: `codex-${String(rpcId)}`, questions };
    const published = this.spec.publication?.redactEvent(event) ?? event;
    this.pendingUserInput = { rpcId, questions, publishedQuestions: published.questions };
    this.opts.onUiEvent?.(published);
  }

  private rejectPendingUserInput(message: string): void {
    const pending = this.pendingUserInput;
    if (!pending) return;
    this.pendingUserInput = undefined;
    this.rpc.respond({ id: pending.rpcId, error: { code: -32000, message } });
  }

  /** True when a turn notification belongs to a sub-agent CHILD thread rather than this run's
   *  own main thread — its lifecycle must not start or end the parent turn (#600). The app-server
   *  multiplexes every thread over one connection, so a spawned skill's child `turn/completed`
   *  would otherwise emit a `turn-end` and park the actively-working run under "Needs you".
   *  Fail-open: an absent `threadId` (the single-thread wire shape) or our own id counts as ours. */
  private isForeignThreadTurn(params: Record<string, unknown>): boolean {
    const eventThreadId = stringField(params, 'threadId');
    return !!eventThreadId && !!this.threadId && eventThreadId !== this.threadId;
  }

  /** A `turn/started|completed|failed` notification for a sub-agent child thread — dropped
   *  before either channel processes it (#600). Only turn lifecycle is filtered; child item
   *  events still map, so nested sub-agent activity keeps rendering. */
  private isForeignTurnLifecycle(msg: CodexAppServerMessage): boolean {
    const method = typeof msg.method === 'string' ? msg.method : undefined;
    if (!method || !TURN_LIFECYCLE_METHODS.has(method)) return false;
    return this.isForeignThreadTurn((msg.params ?? {}) as Record<string, unknown>);
  }

  private handleNotification(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case 'turn/started': {
        if (this.isForeignThreadTurn(params)) break; // sub-agent child thread — not our turn (#600)
        this.activeTurnId = turnIdOf(params) ?? this.activeTurnId;
        this.compactionEndedTurn = false; // the boundary is turn-scoped (#955)
        this.pendingTurnError = undefined;
        break;
      }
      case 'error': {
        if (this.isForeignThreadTurn(params)) break;
        this.pendingTurnError = codexErrorDetails(params.error, params) ?? this.pendingTurnError;
        break;
      }
      case 'item/agentMessage/delta': {
        const delta = typeof params.delta === 'string' ? params.delta : '';
        if (delta) this.textCoalescer.append(stringField(params, 'itemId'), delta);
        break;
      }
      case 'item/started': {
        const item = (params.item as Record<string, unknown>) ?? {};
        const type = stringField(item, 'type');
        // Only tool-like items become tool events; message/reasoning stream as text.
        if (type && !NON_TOOL_ITEMS.has(type)) {
          const id = stringField(item, 'id') ?? `item-${this.rpc.allocateId()}`;
          this.toolCalls.push({ id, name: type, input: item });
          this.emit({ type: 'tool-call', id, tool: type, input: item });
        }
        break;
      }
      case 'item/completed': {
        const item = (params.item as Record<string, unknown>) ?? {};
        const type = stringField(item, 'type');
        const id = stringField(item, 'id') ?? '';
        // The compaction boundary (#955). Item events are NOT thread-filtered — only turn
        // lifecycle is (#600) — so the thread check has to happen here, or a sub-agent
        // tidying ITS context would colour the parent's turn boundary. The item itself is
        // mapped exactly as before, below: the "Compacted context" row is unchanged, and
        // this only adds lifecycle meaning alongside it.
        const ownThread = !this.isForeignThreadTurn(params);
        if (ownThread && type === 'contextCompaction') {
          this.compactionEndedTurn = true;
        } else if (ownThread && type === 'agentMessage') {
          // The model spoke AFTER compacting — that is a real handoff, not maintenance.
          this.compactionEndedTurn = false;
        }
        if (type === 'agentMessage') {
          // One v1 `text` per finished message — the snapshot's full text when
          // present (also covers turns that send no deltas), else the deltas.
          // A parent's final answer is the last block (#2197): drain abandoned commentary first.
          this.textCoalescer.complete(id || undefined, typeof item.text === 'string' ? item.text : undefined, {
            drainOlder: ownThread && stringField(item, 'phase') === 'final_answer',
          });
        } else if (type && !NON_TOOL_ITEMS.has(type) && id) {
          this.emit({
            type: 'tool-result',
            toolCallId: id,
            result: stringifyToolPayload(item, this.spec.publication),
            isError: /error|failed/i.test(stringField(item, 'status') ?? ''),
          });
        }
        break;
      }
      case 'thread/tokenUsage/updated': {
        const total = tokenTotal(params);
        if (total > 0) {
          this.tokensUsed = total;
          this.emit({ type: 'token-usage', tokensUsed: this.tokensUsed });
        }
        break;
      }
      case 'turn/completed':
      case 'turn/failed': {
        if (this.isForeignThreadTurn(params)) break; // don't end the parent turn on a child turn (#600)
        this.pendingUserInput = undefined;
        this.activeTurnId = undefined;
        // An interrupted/failed item never sees item/completed — surface its
        // partial prose before the turn boundary (run.ts reads markers there).
        this.textCoalescer.flush();
        // A turn that ended on nothing but a context compaction (#955). Only a CLEAN
        // boundary carries it: a failed turn already emits an authoritative error, and
        // stacking a "keep going" reason on top of it would be two verdicts for one turn.
        const turnError = codexTurnError(method, params);
        const compacted = turnError === undefined && this.compactionEndedTurn;
        this.compactionEndedTurn = false;
        if (turnError !== undefined && !this.terminatedByCezar) {
          // The current protocol nests the authoritative failure in Turn.error.
          // A retry notification can precede it; never let that stale message win.
          const turn = params.turn as Record<string, unknown> | undefined;
          const error = codexErrorDetails(turn?.error)
            ?? codexErrorDetails(params.error)
            ?? this.pendingTurnError;
          const message = unwrapJsonErrorEnvelope(error?.message ?? turnError);
          const codexErrorInfo = error?.codexErrorInfo;
          this.emit({ type: 'error', message: explainCodexModelError(codexErrorInfo ? `${message} [${codexErrorInfo}]` : message, this.spec.model) });
        }
        // The bare event when there is nothing extra to say, so every existing consumer
        // and every golden recording sees the exact frame it saw before (§7 additive).
        this.emit(compacted ? { type: 'turn-end', reason: 'context-compaction' } : { type: 'turn-end' });
        this.pendingTurnError = undefined;
        if (this.opts.autoEndAfterFirstTurn && this.stdinOpen && !this.autoEndTimer) {
          this.autoEndTimer = setTimeout(() => this.end(), AUTO_END_DELAY_MS);
          this.autoEndTimer.unref?.();
        }
        break;
      }
      default:
        break;
    }
  }

  private privateMcpConfig(): Record<string, unknown> | undefined {
    if (!this.spec.mcpServers?.length) return undefined;
    const { config, skipped } = toCodexConfigOverrides(this.spec.mcpServers);
    if (skipped.length) {
      this.emit({ type: 'note', message: skippedServersNote('codex', skipped, 'Codex supports stdio and streamable HTTP MCP servers, not SSE') });
    }
    return Object.keys(config).length ? config : undefined;
  }

  private emit(event: AgentEvent): void {
    this.onEvent?.(event);
  }

  /** The mapper never throws, but a defect in it must still never disturb
   *  the v1 stream — hence the belt-and-braces try. */
  private emitUi(map: (state: CodexUiMapperState) => CodexUiMapping): void {
    try {
      const mapped = map(this.uiState);
      this.uiState = mapped.state;
      if (this.opts.onUiEvent) {
        for (const event of mapped.events) this.opts.onUiEvent(event);
      }
    } catch {
      // v2 mapping is best-effort; v1 consumers stay unaffected.
    }
  }
}

// ---- helpers --------------------------------------------------------------

/**
 * Map Codex's native `requestUserInput` questions onto the portable ask shape.
 * `parseAskRequest` at the end is what decides validity; the length guard here
 * only keeps the mapping work bounded, so a frame claiming a hundred thousand
 * questions is refused before each one is walked and allocated. It reads the
 * shared `ASK_MAX_QUESTIONS` rather than its own number — the line used to say
 * `value.length > 4`, which is exactly the kind of copy that stays behind when
 * the schema moves. The low end stays with the schema (`min(1)`).
 */
function codexAskQuestions(value: unknown): AskQuestion[] | null {
  if (!Array.isArray(value) || value.length > ASK_MAX_QUESTIONS) return null;
  const questions: unknown[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const question = raw as Record<string, unknown>;
    if (question.isSecret === true) return null;
    const id = stringField(question, 'id');
    const header = stringField(question, 'header');
    const prompt = stringField(question, 'question');
    if (!id || !header || !prompt || !Array.isArray(question.options)) return null;
    const options = question.options.map((option) => {
      if (!option || typeof option !== 'object' || Array.isArray(option)) return null;
      const record = option as Record<string, unknown>;
      const label = stringField(record, 'label');
      const description = stringField(record, 'description');
      return label ? { label, ...(description ? { description } : {}) } : null;
    }).filter((option): option is { label: string; description?: string } => option !== null);
    questions.push({ id, header, question: prompt, options, multiSelect: false });
  }
  return parseAskRequest({ questions })?.questions ?? null;
}

/** Read the ask card's `Header: answer` lines back into Codex's per-question answers. Only a
 *  multi-select answer is a comma list — a single-select one may be the user's own text, and
 *  "Use X, but only for Y" is one answer, not two. Match the displayed card
 *  but send the backend's original question IDs and option values. */
export function userInputAnswers(
  questions: AskQuestion[],
  text: string,
  publishedQuestions: UiAskRequestedEvent['questions'] = questions,
): Record<string, { answers: string[] }> {
  const lines = text.split(/\r?\n/);
  const hasStructuredAnswer = publishedQuestions.some((question) => lines.some((line) => line.startsWith(`${question.header}:`)));
  const answers: Record<string, { answers: string[] }> = {};
  for (const [index, question] of questions.entries()) {
    const published = publishedQuestions[index] ?? question;
    const prefix = `${published.header}:`;
    const matching = lines.find((line) => line.startsWith(prefix));
    const raw = matching?.slice(prefix.length).trim() ?? (!hasStructuredAnswer && index === 0 ? text.trim() : '');
    const selected = raw === '' ? [] : question.multiSelect ? raw.split(',').map((answer) => answer.trim()).filter(Boolean) : [raw];
    answers[question.id ?? String(index)] = {
      answers: selected.map((answer) => {
        const optionIndex = published.options.findIndex((option) => option.label === answer);
        return question.options[optionIndex]?.label ?? answer;
      }),
    };
  }
  return answers;
}

/** ThreadItem `type`s that are conversation text, not tool activity. */
const NON_TOOL_ITEMS = new Set(['agentMessage', 'userMessage', 'reasoning', 'plan']);

/** Turn-lifecycle notification methods — the only frames whose child-thread copies must be
 *  dropped so a sub-agent turn can't be mistaken for the parent's (#600). */
const TURN_LIFECYCLE_METHODS = new Set(['turn/started', 'turn/completed', 'turn/failed']);

const REASONING_SUMMARIES = new Set(['auto', 'concise', 'detailed', 'none']);

/**
 * The reasoning-summary override sent on `turn/start` (TurnStartParams.summary).
 * Defaults to `auto` so reasoning is visible out of the box — without it the
 * app-server runs with its own default (no summary) and the reasoning thread
 * stays empty even when the model reasons. `CEZ_CODEX_REASONING` overrides the
 * default (`auto`/`concise`/`detailed`, or `none` to opt out); an unrecognized
 * value falls back to `auto`.
 */
export function reasoningSummary(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.CEZ_CODEX_REASONING?.trim().toLowerCase();
  if (!raw) return 'auto';
  return REASONING_SUMMARIES.has(raw) ? raw : 'auto';
}

function textOf(content: ContentBlock[]): string {
  return content
    .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

/** Drop undefined values so we never send `"model": null` to the server. */
function clean<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== null) out[k as keyof T] = v as T[keyof T];
  }
  return out;
}

/** Keep each message and discriminator together when selecting an error source. */
function codexErrorDetails(value: unknown, fallback: Record<string, unknown> = {}): { message: string; codexErrorInfo?: string } | undefined {
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
  const message = (typeof value === 'string' ? value : stringField(record, 'message'))
    ?? stringField(fallback, 'message');
  if (!message) return undefined;
  const codexErrorInfo = stringField(record, 'codexErrorInfo') ?? stringField(fallback, 'codexErrorInfo');
  return { message, ...(codexErrorInfo ? { codexErrorInfo } : {}) };
}

function stringField(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key];
  return typeof v === 'string' ? v : undefined;
}

/** Codex's per-thread writer lock is held by another live process (codex-rs `writer_lock.rs`). */
function isActiveWriterError(err: unknown): boolean {
  return err instanceof Error && err.message.includes('already has an active writer');
}

function threadIdOf(res: Record<string, unknown>): string | undefined {
  const thread = res.thread as { id?: unknown } | undefined;
  return typeof thread?.id === 'string' ? thread.id : stringField(res, 'threadId');
}

/** `thread/start`/`thread/resume`/`thread/fork` results carry the thread's resolved `model`. */
function threadModelOf(res: Record<string, unknown>): string | undefined {
  const model = stringField(res, 'model');
  return model === '' ? undefined : model;
}

function turnIdOf(obj: Record<string, unknown>): string | undefined {
  const turn = obj.turn as { id?: unknown } | undefined;
  return typeof turn?.id === 'string' ? turn.id : stringField(obj, 'turnId');
}

/** Cumulative tokens from a `thread/tokenUsage/updated` notification:
 *  `params.tokenUsage.total.totalTokens`. */
function tokenTotal(params: Record<string, unknown>): number {
  const usage = params.tokenUsage as { total?: { totalTokens?: unknown } } | undefined;
  const total = usage?.total?.totalTokens;
  return typeof total === 'number' ? total : 0;
}

const CODEX_CONFIG_MAX_BYTES = 1024 * 1024;

/**
 * Spawn-time config for a stage-only harness phase: its one extra writable root, no network from
 * the sandbox, and none of the user's or project's MCP servers, whose tools run outside it.
 * An override cannot remove a table, so each configured server is disabled by name; a
 * name `-c` cannot address fails the phase instead of leaving the server live.
 */
export function codexStageOnlyArgs(cwd: string, env: Record<string, string> | undefined, outputDir: string): string[] {
  const names = new Set<string>();
  const home = env?.CODEX_HOME ?? process.env.CODEX_HOME ?? join(homedir(), '.codex');
  const addServers = (content: Buffer) => {
    const servers = (parseToml(content.toString('utf8')) as { mcp_servers?: unknown }).mcp_servers;
    if (servers && typeof servers === 'object') for (const name of Object.keys(servers)) names.add(name);
  };
  const unreadable = (file: string) =>
    new Error(`codex: ${file} is not a readable regular file, so a stage-only harness phase cannot rule out its MCP servers`);
  // The user's own config may be a dotfiles symlink; a FIFO or a /dev/zero link still never blocks
  // or grows this read.
  const userConfig = join(home, 'config.toml');
  try {
    const content = readRegularFileFollowing(userConfig, CODEX_CONFIG_MAX_BYTES);
    if (!content) throw unreadable(userConfig);
    addServers(content);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  // The worktree is model-writable: one no-follow, non-blocking, bounded read, and anything but a
  // regular file fails the phase rather than hiding a server.
  const projectConfig = join(cwd, '.codex', 'config.toml');
  try {
    const entry = readHarnessFsEntry(projectConfig, CODEX_CONFIG_MAX_BYTES);
    if (entry.kind !== 'file' || !entry.content) throw unreadable(projectConfig);
    addServers(entry.content);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  // `/tmp` and the host TMPDIR are shared with cezar itself, which writes scratch files there: a phase
  // could plant a link for it to follow. The run's own TMPDIR, which only cezar's
  // env overlay sets (agent-tmpdir.ts), stays writable.
  const writableRoots = [outputDir, ...(env?.TMPDIR ? [env.TMPDIR] : [])];
  const args = [
    '-c',
    `sandbox_workspace_write.writable_roots=${JSON.stringify(writableRoots)}`,
    '-c',
    'sandbox_workspace_write.network_access=false',
    '-c',
    'sandbox_workspace_write.exclude_slash_tmp=true',
    '-c',
    'sandbox_workspace_write.exclude_tmpdir_env_var=true',
  ];
  for (const name of names) {
    // `-c` splits its path on "." and its value on "="; spaces are fine (an argv element, no shell).
    if (/[.=\n]/.test(name)) {
      throw new Error(
        `codex: a stage-only harness phase cannot disable MCP server "${name}" — rename it without "." or "="`,
      );
    }
    args.push('-c', `mcp_servers.${name}.enabled=false`);
  }
  return args;
}
