import { randomUUID } from 'node:crypto';
import { execFile, spawnScript } from '../core/process-launch.ts';
import type { LifecycleOutputFrame, LifecycleProcessIdentity } from '@open-mercato/cezar-contract';
export type { LifecycleProcessIdentity } from '@open-mercato/cezar-contract';
import { statSync } from 'node:fs';
import { hostname } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { inheritedEndpointEnvFilter } from '../core/agent-env.ts';
import { collectSecretValues, redactSecrets } from '../core/secret-redaction.ts';
import { StreamRedaction } from '../runs/stream-redaction.ts';

export const LIFECYCLE_DEFAULT_TIMEOUT_SECONDS = 1_800;
export const LIFECYCLE_OUTPUT_LIMIT = 1024 * 1024;
export const LIFECYCLE_FRAME_LIMIT = 16 * 1024;
const execFileAsync = promisify(execFile);

/** System32/SysWOW64/WindowsApps bash.exe is the WSL launcher, not a shell (#2680). */
const WSL_LAUNCHER_DIR = /(^|[\\/])(system32|syswow64|windowsapps)([\\/]|$)/i;

/** The bash to run lifecycle commands under: an explicit bashPath wins, otherwise the first
 *  bash.exe on PATH that is not the WSL launcher. Undefined when Windows has no usable bash,
 *  so the caller fails with a visible spawn error instead of silently running inside WSL. */
export function resolveBashPath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform !== 'win32') return 'bash';
  for (const entry of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    const dir = entry.replace(/^"(.*)"$/, '$1');
    if (!isAbsolute(dir) || WSL_LAUNCHER_DIR.test(dir)) continue;
    const candidate = join(dir, 'bash.exe');
    try { if (statSync(candidate).isFile()) return candidate; } catch { /* not here */ }
  }
  // Git for Windows keeps bash.exe off PATH by default; probe its install locations (#2680).
  const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LocalAppData && join(env.LocalAppData, 'Programs')].filter(Boolean) as string[];
  for (const root of roots) {
    for (const sub of [['Git', 'bin'], ['Git', 'usr', 'bin']] as const) {
      const candidate = join(root, ...sub, 'bash.exe');
      try { if (statSync(candidate).isFile()) return candidate; } catch { /* not here */ }
    }
  }
  return undefined;
}

export type LifecycleExecutorOutput = Pick<LifecycleOutputFrame, 'stream' | 'text'>;
export interface LifecycleExecutorOptions {
  /** Already validated/rendered by templates.ts. */
  command: string;
  cwd: string;
  timeoutSeconds?: number;
  signal?: AbortSignal;
  dryRun?: boolean;
  /** A durable start checkpoint. The child waits at a pipe gate until this resolves. */
  onStart?: (identity: LifecycleProcessIdentity) => Promise<void>;
  onOutput?: (frame: LifecycleExecutorOutput) => Promise<void> | void;
  /** Dependency injection for runtime-unavailable tests; production uses bash. */
  bashPath?: string;
  /** Platform seam for process-supervision fixtures; defaults to the host. */
  platform?: NodeJS.Platform;
}
export interface LifecycleExecutionResult {
  state: 'succeeded' | 'failed' | 'interrupted';
  exitCode: number | null;
  signal?: string;
  reason?: string;
  identity?: LifecycleProcessIdentity;
  quiescent: boolean;
  truncated: boolean;
}

async function processStart(pid: number): Promise<string | undefined> {
  if (process.platform === 'win32') return undefined;
  try {
    const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'lstart='], { timeout: 2000 });
    return stdout.trim() || undefined;
  } catch { return undefined; }
}
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}
/** A read-only conservative recovery probe. Never signal a PID loaded from disk. */
export async function probeLifecycleProcess(identity: LifecycleProcessIdentity): Promise<'quiescent' | 'running' | 'unknown'> {
  if (identity.hostname !== hostname() || !Number.isSafeInteger(identity.pid) || identity.pid <= 0) return 'unknown';
  // Without a native job handle, a vanished Windows leader does not prove its
  // descendants have exited. Persisted identities are never sent to taskkill.
  if (process.platform === 'win32') return identity.quiescent ? 'quiescent' : 'unknown';
  const groupAlive = alive(-identity.pid);
  if (!groupAlive) return 'quiescent';
  if (!identity.startIdentity) return 'unknown';
  const current = await processStart(identity.pid);
  return current === identity.startIdentity ? 'running' : 'unknown';
}
const delay = (milliseconds: number): Promise<void> => new Promise(resolve => setTimeout(resolve, milliseconds));

/** Commands run in their own process group, with stdin closed after a durable launch gate.
 * Output callbacks are serialized and only receive bounded, already-redacted text. */
export async function executeLifecycleCommand(options: LifecycleExecutorOptions): Promise<LifecycleExecutionResult> {
  const timeout = options.timeoutSeconds ?? LIFECYCLE_DEFAULT_TIMEOUT_SECONDS;
  if (!Number.isFinite(timeout) || timeout < 1 || timeout > 86400) throw new Error('Lifecycle timeout must be 1–86400 seconds');
  if (options.dryRun || process.env.CEZ_DRY_RUN === '1') return { state: 'succeeded', exitCode: 0, quiescent: true, truncated: false };
  if (options.signal?.aborted) return { state: 'interrupted', exitCode: null, reason: 'Stopped before launch', quiescent: true, truncated: false };
  const windows = (options.platform ?? process.platform) === 'win32';
  const completionMarker = `__cezar_${randomUUID().replaceAll('-', '')}`;
  let windowsCommandCode: number | undefined;
  let windowsTermination: Promise<boolean> | undefined;
  let childExited = false;
  let childClosed = false;
  const secrets = collectSecretValues();
  const redactor = new StreamRedaction();
  let retained = 0;
  let truncated = false;
  let outputError = false;
  let finished = false;
  let outputChain = Promise.resolve();
  let pendingFrames: LifecycleExecutorOutput[] = [];
  const enqueue = (stream: LifecycleExecutorOutput['stream'], text: string): void => {
    if (!text) return;
    const bytes = Buffer.from(text);
    const remaining = LIFECYCLE_OUTPUT_LIMIT - retained;
    if (bytes.length > remaining) {
      if (!truncated) { pendingFrames.push({ stream: 'system', text: '\n[Output truncated at 1 MiB]\n' }); truncated = true; }
      return;
    }
    retained += bytes.length;
    // Split on code points, keeping both UTF-8 boundaries and the byte frame limit.
    let frame = ''; let size = 0;
    for (const point of text) {
      const length = Buffer.byteLength(point);
      if (size + length > LIFECYCLE_FRAME_LIMIT) { pendingFrames.push({ stream, text: frame }); frame = ''; size = 0; }
      frame += point; size += length;
    }
    if (frame) pendingFrames.push({ stream, text: frame });
  };
  const flush = (): void => {
    const frames = pendingFrames; pendingFrames = [];
    if (!frames.length) return;
    outputChain = outputChain.then(async () => {
      for (const frame of frames) await options.onOutput?.(frame);
    }).catch(() => { outputError = true; if (!finished) stop('Could not persist lifecycle output'); });
  };
  const safeLine = (stream: 'stdout' | 'stderr', text: string): void => {
    const event = redactor.transform('execution', { type: 'item.delta', itemId: stream, field: 'text', delta: redactSecrets(text, secrets) }, secrets);
    enqueue(stream, event.delta as string);
  };
  const buffers = { stdout: '', stderr: '' };
  const discarding = { stdout: false, stderr: false };
  const receive = (stream: 'stdout' | 'stderr', chunk: string): void => {
    // Holding a line preserves unknown token-pattern redaction across arbitrary pipe chunks.
    // Overlong lines are discarded whole, so a token crossing the bound cannot leak.
    for (const piece of chunk.split(/(?<=\n)/)) {
      if (!discarding[stream]) {
        buffers[stream] += piece;
        if (Buffer.byteLength(buffers[stream]) > LIFECYCLE_FRAME_LIMIT) {
          buffers[stream] = ''; discarding[stream] = true; truncated = true;
          enqueue('system', '[Overlong output line omitted]\n');
        }
      }
      if (piece.endsWith('\n')) {
        if (windows && stream === 'stderr' && buffers[stream].startsWith(`${completionMarker}:`)) {
          const code = Number(buffers[stream].slice(completionMarker.length + 1).trim());
          if (Number.isInteger(code) && code >= 0 && code <= 255) { windowsCommandCode = code; void terminateWindows(); }
        } else if (!discarding[stream]) safeLine(stream, buffers[stream]);
        buffers[stream] = ''; discarding[stream] = false;
      }
    }
  };
  const bash = options.bashPath ?? resolveBashPath();
  if (!bash) {
    return { state: 'failed', exitCode: null, quiescent: true, truncated: false,
      reason: 'No usable bash found on PATH: install Git Bash (the System32 bash.exe is the WSL launcher, #2680)' };
  }
  // Keep the Windows supervisor alive until taskkill has captured its tree. The
  // command itself still receives EOF on stdin; the private marker is not output.
  const wrapper = windows
    ? `IFS= read -r _cezar_launch || exit 125; "$0" -c "$1" </dev/null; _cezar_status=$?; printf '\\n%s:%s\\n' "$2" "$_cezar_status" >&2; IFS= read -r _cezar_shutdown`
    : 'IFS= read -r _cezar_launch || exit 125; exec "$0" -c "$1"';
  // Setup and teardown have no account or tracker grant of their own.
  const accountOnly = inheritedEndpointEnvFilter(process.env);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !accountOnly(name) && name.toUpperCase() !== 'CEZ_TRACKER_CAPABILITY',
  ));
  const child = spawnScript(bash, ['-c', wrapper, bash, options.command, completionMarker], {
    cwd: options.cwd, env, detached: true, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const closed = new Promise<void>(resolve => child.once('close', () => { childClosed = true; resolve(); }));
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => receive('stdout', chunk));
  child.stderr.on('data', (chunk: string) => receive('stderr', chunk));
  child.stdin.on('error', () => { /* a stopped gate may already be closed */ });
  let stopReason: string | undefined;
  // Only an owned, still-live ChildProcess reaches taskkill. On failure, killing
  // just the leader is best effort and never authorizes directory destruction.
  function terminateWindows(): Promise<boolean> {
    if (windowsTermination) return windowsTermination;
    windowsTermination = (async () => {
      if (!child.pid || childExited) return false;
      try {
        await execFileAsync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {timeout: 5000, windowsHide: true});
        await Promise.race([closed, delay(1000)]);
        return childExited && childClosed;
      } catch {
        try { child.kill('SIGKILL'); } catch { /* ownership remains uncertain */ }
        return false;
      }
    })();
    return windowsTermination;
  }
  let forced: ReturnType<typeof setTimeout> | undefined;
  const signalGroup = (signal: NodeJS.Signals): void => {
    if (!child.pid) return;
    try { process.kill(-child.pid, signal); } catch { /* checked for quiescence below */ }
  };
  function stop(reason: string): void {
    if (stopReason) return;
    stopReason = reason;
    if (windows) { void terminateWindows(); return; }
    child.stdin.end(); signalGroup('SIGTERM');
    forced = setTimeout(() => signalGroup('SIGKILL'), 5000);
  }
  const aborted = (): void => stop('Stopped by user or shutdown');
  options.signal?.addEventListener('abort', aborted, { once: true });
  const timer = setTimeout(() => stop('Command exceeded its wall-clock timeout'), timeout * 1000);
  const batch = setInterval(flush, 100);
  const completed = new Promise<{ code: number | null; signal?: string; error?: string }>(resolve => {
    child.once('error', error => resolve({ code: null, error: redactSecrets(error.message, secrets) }));
    child.once('exit', (code, signal) => { childExited = true; resolve({ code, ...(signal ? { signal } : {}) }); });
  });
  let identity: LifecycleProcessIdentity | undefined;
  if (child.pid) {
    const start = windows ? undefined : await processStart(child.pid);
    identity = { pid: child.pid, hostname: hostname(), startedAt: new Date().toISOString(), ...(start ? { startIdentity: start } : {}) };
    try {
      await options.onStart?.(identity);
      if (!stopReason) {
        if (windows) child.stdin.write('start\n'); else child.stdin.end('start\n');
      }
    } catch { stop('Could not persist command start; command was not launched'); }
  }
  const outcome = await completed;
  // Background children that did not detach must not outlive ownership of the directory.
  if (!windows && child.pid && alive(-child.pid)) {
    stop(stopReason ?? 'Command left background processes attached');
    const deadline = Date.now() + 5500;
    while (alive(-child.pid) && Date.now() < deadline) await delay(25);
  }
  const quiescent = !child.pid || (windows ? await (windowsTermination ?? Promise.resolve(false)) : !alive(-child.pid));
  finished = true;
  clearTimeout(timer); clearInterval(batch); if (forced) clearTimeout(forced);
  options.signal?.removeEventListener('abort', aborted);
  // Let pipe data queued with the exit event drain, without waiting on escaped descendants.
  await Promise.race([closed, delay(100)]);
  child.stdout.destroy(); child.stderr.destroy(); child.stdin.destroy();
  for (const stream of ['stdout', 'stderr'] as const) if (buffers[stream]) safeLine(stream, buffers[stream]);
  for (const event of redactor.drain('execution', { type: 'turn.completed' })) enqueue(event.itemId as 'stdout' | 'stderr', event.delta as string);
  flush(); await outputChain;
  const code = windowsCommandCode ?? outcome.code;
  const reason = outcome.error ?? (outputError ? 'Could not persist lifecycle output' : stopReason) ?? (!quiescent ? 'Could not verify command process-tree termination; directory retained' : undefined);
  return {
    state: reason ? (stopReason && !outputError && !stopReason.startsWith('Could not persist') ? 'interrupted' : 'failed') : code === 0 && quiescent ? 'succeeded' : 'failed',
    exitCode: code, ...(outcome.signal && windowsCommandCode === undefined ? { signal: outcome.signal } : {}), ...(reason ? { reason } : {}),
    ...(identity ? { identity } : {}), quiescent, truncated,
  };
}
