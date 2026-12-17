import { existsSync } from 'node:fs';
import type { AgentBackend, AgentEvent, AgentRunner, AgentRunSpec, RunnerId } from './agent-runner.ts';
import { ClaudeCliRunner } from './claude-cli-runner.ts';
import { CodexAppServerRunner } from './codex-app-server-runner.ts';
import { JunieRunner } from './junie-runner.ts';
import { CopilotAcpRunner } from './copilot-acp-runner.ts';
import { KimiRunner, resolveKimiExecutable } from './kimi-runner.ts';
import { OpencodeServerRunner } from './opencode-server-runner.ts';
import { CursorAgentRunner, resolveCursorAgentBin } from './cursor-agent-runner.ts';
import { GeminiAcpRunner } from './gemini-acp-runner.ts';
import { VibeAcpRunner } from './vibe-acp-runner.ts';
import { PiRunner } from './pi-runner.ts';
import { OmpRpcRunner } from './omp-rpc-runner.ts';
import { AntigravityRunner } from './antigravity-runner.ts';
import { diskFloorRefusal } from '../disk-space.ts';
import { instructSpec } from './global-instructions.ts';
import { resolveClaudeBin } from './claude-bin.ts';
import { trialRealAi } from '../trial.ts';
import { apiKeySession } from './api-key-session.ts';
import { ENDPOINT_ACCOUNT, ENDPOINT_STATE } from './api-key-endpoint.ts';

/**
 * The single place that maps a backend id onto a concrete runner. Everything
 * that used to `new ClaudeCliRunner()` (the planner and the workflow engine)
 * goes through here so switching the agent backend is one function call.
 * `claude-cli` is the legacy id for `claude`.
 */
export function createRunner(backend: AgentBackend | RunnerId | undefined): AgentRunner {
  return guardWorkingDirectory(createBareRunner(backend));
}

/** The real agent CLI on a trial server (`trialRealAi`), where `createRunner` hands out the mock;
 *  undefined outside trial mode. Supports every backend cezar supports so the trial matches real life. */
export function trialRealAiRunner(backend: AgentBackend | RunnerId | undefined, env: NodeJS.ProcessEnv = process.env): AgentRunner | undefined {
  if (!trialRealAi(env)) return undefined;
  return guardWorkingDirectory(createRealBareRunner(backend, env));
}

function createRealBareRunner(backend: AgentBackend | RunnerId | undefined, env: NodeJS.ProcessEnv): AgentRunner {
  switch (backend) {
    case 'codex':
      return new CodexAppServerRunner({ bin: env.CEZ_CODEX_BIN ?? 'codex', allowRealHomeInDryRun: true });
    case 'opencode':
      return new OpencodeServerRunner({ bin: env.CEZ_OPENCODE_BIN ?? 'opencode' });
    case 'cursor':
      return new CursorAgentRunner({ bin: resolveCursorAgentBin(env.CEZ_CURSOR_AGENT_BIN) });
    case 'pi':
      return new PiRunner({ bin: env.CEZ_PI_BIN ?? 'pi' });
    case 'junie':
      return new JunieRunner({ bin: env.CEZ_JUNIE_BIN ?? 'junie' });
    case 'copilot':
      return new CopilotAcpRunner({ bin: env.CEZ_COPILOT_BIN ?? 'copilot' });
    case 'omp':
      return new OmpRpcRunner({ bin: env.CEZ_OMP_BIN ?? 'omp' });
    case 'antigravity':
      return new AntigravityRunner({ bin: env.CEZ_AGY_BIN || 'agy' });
    case 'gemini':
      return new GeminiAcpRunner({ bin: env.CEZ_GEMINI_BIN ?? 'gemini' });
    case 'kimi':
      return new KimiRunner({ bin: resolveKimiExecutable({ ...env, CEZ_DRY_RUN: undefined }) });
    case 'vibe':
      return new VibeAcpRunner({ bin: env.CEZ_VIBE_BIN ?? 'vibe-acp' });
    case 'claude':
    case 'claude-cli':
    case undefined:
      return new ClaudeCliRunner({ bin: resolveClaudeBin(env) });
    default: {
      const unreachable: never = backend;
      throw new Error(`Unknown runner: ${String(unreachable)}`);
    }
  }
}

function createBareRunner(backend: AgentBackend | RunnerId | undefined): AgentRunner {
  switch (backend) {
    case 'codex':
      return new CodexAppServerRunner();
    case 'opencode':
      return new OpencodeServerRunner();
    case 'cursor':
      return new CursorAgentRunner();
    case 'pi':
      return new PiRunner();
    case 'junie':
      return new JunieRunner();
    case 'copilot':
      return new CopilotAcpRunner();
    case 'omp':
      return new OmpRpcRunner();
    case 'antigravity':
      return new AntigravityRunner();
    case 'gemini':
      return new GeminiAcpRunner();
    case 'kimi':
      return new KimiRunner();
    case 'vibe':
      return new VibeAcpRunner();
    case 'claude':
    case 'claude-cli':
    case undefined:
      return new ClaudeCliRunner();
    default: {
      const unreachable: never = backend;
      throw new Error(`Unknown runner: ${String(unreachable)}`);
    }
  }
}

/** What a run that cannot start in its directory reports (27d2e432). */
export function missingWorkingDirectoryMessage(backend: string, cwd: string): string {
  return `${backend}: cannot start — the working directory ${cwd} does not exist (the task's worktree was removed outside cezar, or the project moved). Continue re-creates the worktree from the task branch while that branch exists.`;
}

/**
 * Refuse to spawn in a directory that is gone (27d2e432), or on a volume below the free-space
 * floor (9cdcedc3) — there the agent would die mid-write with a bare ENOSPC. Without the first,
 * Node reports the missing cwd as the binary's ENOENT ("`claude` not found on PATH — install …").
 * Wraps by prototype so each runner's own state and extra members stay reachable.
 */
/**
 * Which backends can keep a read-only task read-only (AGENT_PROTOCOL.md). A Record, so a new
 * runner does not compile until someone decides. Kimi runs Edit and Write without asking, Vibe runs
 * its config's allowlisted tools without asking, and
 * neither omp nor Antigravity has a verified read-only control, so those refuse the task.
 */
const READ_ONLY_ENFORCED: Record<AgentBackend, boolean> = {
  claude: true,
  'claude-cli': true,
  codex: true,
  opencode: true,
  cursor: true,
  pi: true,
  junie: true,
  copilot: true,
  gemini: true,
  kimi: false,
  omp: false,
  antigravity: true,
  // Vibe's `ask` mode still runs whatever the user's own `tools.*.allowlist_extra` in
  // `~/.vibe/config.toml` allows (a `python3` there writes files unasked), and ACP cannot override it.
  vibe: false,
};

export function canEnforceReadOnly(backend: AgentBackend): boolean {
  return READ_ONLY_ENFORCED[backend];
}

export function readOnlyUnsupportedMessage(backend: string): string {
  return `${backend} cannot keep a read-only task from changing the repository, so cezar will not start it there. Pick another agent for this task.`;
}

function guardWorkingDirectory(runner: AgentRunner): AgentRunner {
  const check = (spec: AgentRunSpec): void => {
    if (spec.enforceReadOnly && !READ_ONLY_ENFORCED[runner.backend]) throw new Error(readOnlyUnsupportedMessage(runner.backend));
    if (!existsSync(spec.cwd)) throw new Error(missingWorkingDirectoryMessage(runner.backend, spec.cwd));
    const lowDisk = diskFloorRefusal(runner.backend, spec.cwd);
    if (lowDisk) throw new Error(lowDisk);
  };
  const guarded = Object.create(runner) as AgentRunner;
  guarded.startSession = function (spec, onEvent, opts) {
    check(spec);
    // The one place every model call passes, so no caller can forget Settings → Global instructions.
    const prepared = apiKeySession(runner.backend, spec, onEvent, opts);
    try {
      const publish = prepared?.onEvent ?? onEvent;
      const reportResume = opts?.onResumeSession;
      // Claude and Codex deliver their internal handles directly. The other
      // runners still expose the confirmed ID through the legacy event.
      const handleEvent = reportResume && runner.backend !== 'claude' && runner.backend !== 'codex'
        ? (event: AgentEvent) => {
          if (event.type === 'session') reportResume({ sessionId: event.sessionId });
          publish?.(event);
        }
        : publish;
      const runnerSpec = prepared ? { ...spec, publication: prepared.publication } : spec;
      const session = runner.startSession.call(this, instructSpec(runnerSpec), handleEvent, prepared?.options ?? opts);
      if (prepared) session.result = prepared.settle(session.result);
      return session;
    } catch (error) {
      throw prepared ? prepared.startError(error) : error;
    }
  };
  guarded.run = function (spec, onEvent) {
    try {
      check(spec);
      if (spec.env?.[ENDPOINT_ACCOUNT] || spec.env?.[ENDPOINT_STATE] || spec.publication?.hasManagedCredentials) {
        return guarded.startSession.call(this, spec, onEvent, { autoEndAfterFirstTurn: true }).result;
      }
    } catch (err) {
      return Promise.reject(err);
    }
    return runner.run.call(this, instructSpec(spec), onEvent);
  };
  return guarded;
}
