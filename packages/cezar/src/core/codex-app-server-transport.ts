import { CODEX_ENDPOINT_PROVIDER, codexEndpointConfig, ENDPOINT_KEY, ENDPOINT_URL } from './api-key-endpoint.ts';
import { spawnProvider } from './process-launch.ts';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { installHintCommand } from './agent-install.ts';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { trackChildExit } from './agent-runner.ts';
import { buildChildEnv } from './agent-env.ts';
import { disclaimedCommand } from './disclaim-spawn.ts';
import { EOF_KILL_GRACE_MS, EOF_TERM_GRACE_MS, KILL_GRACE_MS } from './claude-cli-runner.ts';

export interface CodexAppServerMessage {
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

interface PendingRequest {
  resolve: (result: Record<string, unknown>) => void;
  reject: (error: Error) => void;
}

/** The `codex` binary for runs, model discovery and the usage probe; the bundled mock under
 *  CEZ_DRY_RUN=1, so a signed-in CLI is never driven by a dry run (#1898). */
export function resolveCodexExecutable(override?: string): string {
  return override ?? process.env.CEZ_CODEX_BIN ?? (process.env.CEZ_DRY_RUN === '1' ? mockCodexPath() : 'codex');
}

/** Path to the bundled mock (`scripts/mock-codex-app-server.mjs`), for CEZ_DRY_RUN=1. */
export function mockCodexPath(): string {
  // here = <pkg>/dist/core (built) or <pkg>/src/core (tsx dev).
  return resolvePath(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'mock-codex-app-server.mjs');
}

export function buildCodexAppServerEnv(extraEnv?: Record<string, string>): NodeJS.ProcessEnv {
  return buildChildEnv({ backend: 'codex', extraEnv });
}

/** Spawn the authenticated host's app-server with the same least-privilege env used by runs.
 *  `configArgs` are `-c key=value` CLI config overrides applied to the whole server process —
 *  the only spawn-time knob codex offers for sandbox policy details like writable roots. */
export function spawnCodexAppServer(
  bin: string,
  cwd: string,
  extraEnv?: Record<string, string>,
  isolatedEnv?: NodeJS.ProcessEnv,
  configArgs: readonly string[] = [],
): ChildProcessWithoutNullStreams {
  try {
    const env = isolatedEnv ?? buildCodexAppServerEnv(extraEnv);
    const endpoint = extraEnv?.[ENDPOINT_URL];
    const key = endpoint ? extraEnv?.[ENDPOINT_KEY] : undefined;
    // Codex reloads config for threads. Launch overrides keep the shared restricted
    // home's provider definition pinned to the same snapshot as this child's key.
    const provider = endpoint ? [
      '-c', `model_provider=${JSON.stringify(CODEX_ENDPOINT_PROVIDER)}`,
      ...Object.entries(codexEndpointConfig(endpoint)).flatMap(([name, value]) => ['-c', `model_providers.${CODEX_ENDPOINT_PROVIDER}.${name}=${JSON.stringify(value)}`]),
    ] : [];
    // Login-shell snapshots can inherit the app-server environment before thread shell
    // exclusions apply. Restricted launches already gate snapshots through preflight.
    const snapshotPolicy = key && !isolatedEnv
      ? ['-c', 'features.shell_snapshot=false', '-c', 'features.shell_snapshot_v2=false']
      : [];
    const args = [...provider, ...snapshotPolicy, 'app-server', ...(isolatedEnv ? ['--strict-config'] : []), ...configArgs];
    const [file, argv] = disclaimedCommand(bin, args, env, { managedProvider: Boolean(key) });
    return spawnProvider(file, argv, { cwd, env }, key ? { provider: 'codex', key } : undefined);
  } catch (error) {
    throw codexSpawnError(error, bin);
  }
}

/** Minimal newline-JSON request correlator shared by runs and short-lived discovery. */
export class CodexAppServerRpc {
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();

  constructor(readonly child: ChildProcessWithoutNullStreams) {
    // A write to a child that already exited reports EPIPE as an async 'error' event, not
    // a throw, so the try/catch in `write` cannot see it. Unhandled, it crashes the host
    // (or a test worker) mid-teardown. The read/exit path owns settlement.
    child.stdin.on('error', () => {});
  }

  allocateId(): number {
    return this.nextId++;
  }

  request(method: string, params: unknown): Promise<Record<string, unknown>> {
    const id = this.allocateId();
    const promise = new Promise<Record<string, unknown>>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
    this.write({ id, method, params });
    return promise;
  }

  notify(method: string, params: unknown): void {
    this.write({ method, params });
  }

  respond(message: unknown): void {
    this.write(message);
  }

  dispatchResponse(message: CodexAppServerMessage): boolean {
    if (message.result === undefined && message.error === undefined) return false;
    // JSON-RPC lets a server echo the id as a string; cezar only ever allocates integers.
    const id = typeof message.id === 'string' && /^(0|[1-9]\d*)$/.test(message.id) ? Number(message.id) : message.id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) return false;
    const pending = this.pending.get(id);
    if (!pending) return false;
    this.pending.delete(id);
    if (message.error) pending.reject(new Error(codexErrorText(message.error)));
    else pending.resolve((message.result as Record<string, unknown>) ?? {});
    return true;
  }

  async initialize(): Promise<Record<string, unknown>> {
    const identity = await this.request('initialize', {
      clientInfo: { name: 'cezar', title: 'cezar', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    this.notify('initialized', {});
    return identity;
  }

  rejectPending(message = 'codex app-server exited'): void {
    for (const request of this.pending.values()) request.reject(new Error(message));
    this.pending.clear();
  }

  private write(message: unknown): void {
    if (this.child.stdin.destroyed) return;
    try {
      this.child.stdin.write(`${JSON.stringify(message)}\n`);
    } catch {
      // The read/exit path owns settlement when stdin disappears.
    }
  }
}

/**
 * Close stdin, then escalate SIGTERM→SIGKILL for a server that ignores EOF.
 * `onSignal` fires when the watchdog actually signals: the caller needs to
 * know a non-zero exit was its own doing, not a codex failure (#703).
 */
export function endCodexAppServer(
  child: ChildProcessWithoutNullStreams,
  onTimers?: (term: NodeJS.Timeout, kill: NodeJS.Timeout | undefined) => void,
  onSignal?: () => void,
): void {
  try {
    child.stdin.end();
  } catch {
    // already gone
  }
  // Real termination, not `child.killed` — the latter is set by the SIGTERM
  // this very watchdog sends, which would then suppress its own SIGKILL for an
  // app-server that handles the signal instead of dying from it (#844).
  const hasExited = trackChildExit(child);
  let killTimer: NodeJS.Timeout | undefined;
  const termTimer = setTimeout(() => {
    if (!hasExited()) {
      onSignal?.();
      child.kill('SIGTERM');
    }
    killTimer = setTimeout(() => {
      if (!hasExited()) {
        onSignal?.();
        child.kill('SIGKILL');
      }
    }, EOF_KILL_GRACE_MS);
    killTimer.unref?.();
    onTimers?.(termTimer, killTimer);
  }, EOF_TERM_GRACE_MS);
  termTimer.unref?.();
  onTimers?.(termTimer, killTimer);
}

export function waitForCodexAppServerExit(child: ChildProcessWithoutNullStreams): Promise<number | null> {
  if (child.exitCode != null || child.signalCode != null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => {
    let done = false;
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(safety);
      resolve(code);
    };
    child.once('close', (code) => finish(code));
    child.once('exit', (code) => finish(code));
    child.once('error', () => finish(child.exitCode ?? null));
    const safety = setTimeout(
      () => finish(child.exitCode ?? null),
      EOF_TERM_GRACE_MS + EOF_KILL_GRACE_MS + KILL_GRACE_MS + 5_000,
    );
    safety.unref?.();
  });
}

export function codexSpawnError(error: unknown, bin: string): Error {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT') {
    return new Error(
      `\`${bin}\` not found on PATH — install the Codex CLI (${installHintCommand('codex')}) and run \`codex\` once to log in`,
    );
  }
  return error instanceof Error ? error : new Error(String(error));
}

function codexErrorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return typeof error === 'string' ? error : JSON.stringify(error);
}
