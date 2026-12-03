import type { NonSharedBuffer } from 'node:buffer';
import {
  execFile as nodeExecFile,
  execFileSync as nodeExecFileSync,
  spawn as nodeSpawn,
  spawnSync as nodeSpawnSync,
  type ChildProcess,
  type ChildProcessByStdio,
  type ChildProcessWithoutNullStreams,
  type ExecFileException,
  type ExecFileOptions,
  type ExecFileOptionsWithBufferEncoding,
  type ExecFileOptionsWithStringEncoding,
  type ExecFileSyncOptions,
  type ExecFileSyncOptionsWithBufferEncoding,
  type ExecFileSyncOptionsWithStringEncoding,
  type PromiseWithChild,
  type SpawnOptions,
  type SpawnOptionsWithStdioTuple,
  type SpawnOptionsWithoutStdio,
  type SpawnSyncOptions,
  type SpawnSyncOptionsWithBufferEncoding,
  type SpawnSyncOptionsWithStringEncoding,
  type SpawnSyncReturns,
  type StdioNull,
  type StdioPipe,
} from 'node:child_process';
import { win32 } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { promisify } from 'node:util';
import type { PtyModule } from '../server/terminal/pty-module.ts';
import { MANAGED_ANTHROPIC_MARKER, stripInheritedEndpointEnv } from './agent-env.ts';
import { ENDPOINT_ACCOUNT, ENDPOINT_KEY, ENDPOINT_URL } from './api-key-endpoint.ts';
import { npmArgvCommand } from './windows-shim.ts';

// The macOS shell recognizes these protocol identifiers in the compiled process-launch.js.
export const PROVIDER_DISCLAIM_CAPABILITY = 'CEZAR_DISCLAIM_PROVIDER_EXEC';
export const PROVIDER_DISCLAIM_EXEC_FLAG = '--cez-disclaim-provider-exec';
const PROVIDER_HANDOFF_LIMIT = 64 * 1024;

/** Preserve explicit environment replacement, including an isolated or empty environment. */
function safeEnv(env?: NodeJS.ProcessEnv, overrides?: NodeJS.ProcessEnv): Record<string, string> {
  return stripInheritedEndpointEnv(env ?? process.env, overrides, env && env !== process.env ? process.env : undefined);
}

type Argv = readonly string[];
type ArgvOptions<T> = T & { shell?: false };

function isArgv(value: unknown): value is Argv {
  return Array.isArray(value);
}

function rejectShellOption(options?: { shell?: unknown } | null): void {
  const shell = options?.shell;
  if (shell !== undefined && shell !== false) {
    throw new TypeError('Shell options are not supported by the process launch boundary');
  }
}

type StdioMode = StdioPipe | StdioNull;
type PipeStream<Mode, Stream> = Mode extends StdioPipe ? Stream : null;
type StdioChild<In, Out, Err> = ChildProcessByStdio<
  PipeStream<In, Writable>, PipeStream<Out, Readable>, PipeStream<Err, Readable>
>;

export function spawn(file: string, options?: ArgvOptions<SpawnOptionsWithoutStdio>): ChildProcessWithoutNullStreams;
export function spawn<In extends StdioMode, Out extends StdioMode, Err extends StdioMode>(
  file: string, options: ArgvOptions<SpawnOptionsWithStdioTuple<In, Out, Err>>,
): StdioChild<In, Out, Err>;
export function spawn(file: string, options: ArgvOptions<SpawnOptions>): ChildProcess;
export function spawn(file: string, args?: Argv, options?: ArgvOptions<SpawnOptionsWithoutStdio>): ChildProcessWithoutNullStreams;
export function spawn<In extends StdioMode, Out extends StdioMode, Err extends StdioMode>(
  file: string, args: Argv, options: ArgvOptions<SpawnOptionsWithStdioTuple<In, Out, Err>>,
): StdioChild<In, Out, Err>;
export function spawn(file: string, args: Argv, options: ArgvOptions<SpawnOptions>): ChildProcess;
export function spawn(file: string, argsOrOptions?: Argv | ArgvOptions<SpawnOptions>, options?: ArgvOptions<SpawnOptions>): ChildProcess {
  const args = isArgv(argsOrOptions) ? argsOrOptions : [];
  const opts = isArgv(argsOrOptions) ? options : argsOrOptions ?? options;
  rejectShellOption(opts);
  return nodeSpawn(file, args, { ...opts, env: safeEnv(opts?.env), shell: false });
}

/** Workflow and installer callers intentionally supply shell source. Keep their command tuples
 * at a separate call from native argv so executable names and unrelated arguments cannot mix. */
export function spawnScript(file: string, args: Argv, options: ArgvOptions<SpawnOptionsWithoutStdio>): ChildProcessWithoutNullStreams;
export function spawnScript(file: string, args: Argv, options: ArgvOptions<SpawnOptions>): ChildProcess;
export function spawnScript(file: string, args: Argv, options: ArgvOptions<SpawnOptions>): ChildProcess {
  rejectShellOption(options);
  return nodeSpawn(file, args, { ...options, env: safeEnv(options.env), shell: false });
}

type SyncArgs<T> = [options?: ArgvOptions<T>] | [args: Argv | undefined, options?: ArgvOptions<T>];
type OptionsWithArgv<T, Args = Argv | undefined> = [options: T] | [args: Args, options: T];

export function spawnSync(file: string, ...args: SyncArgs<SpawnSyncOptionsWithBufferEncoding>): SpawnSyncReturns<NonSharedBuffer>;
export function spawnSync(file: string, ...args: OptionsWithArgv<ArgvOptions<SpawnSyncOptionsWithStringEncoding>>): SpawnSyncReturns<string>;
export function spawnSync(file: string, ...args: SyncArgs<SpawnSyncOptions>): SpawnSyncReturns<string | NonSharedBuffer>;
export function spawnSync(file: string, argsOrOptions?: Argv | ArgvOptions<SpawnSyncOptions>, options?: ArgvOptions<SpawnSyncOptions>) {
  const args = isArgv(argsOrOptions) ? argsOrOptions : [];
  const opts = isArgv(argsOrOptions) ? options : argsOrOptions ?? options;
  rejectShellOption(opts);
  return nodeSpawnSync(file, args, { ...opts, env: safeEnv(opts?.env), shell: false });
}

export function execFileSync(file: string, ...args: SyncArgs<ExecFileSyncOptionsWithBufferEncoding>): NonSharedBuffer;
export function execFileSync(file: string, ...args: OptionsWithArgv<ArgvOptions<ExecFileSyncOptionsWithStringEncoding>>): string;
export function execFileSync(file: string, ...args: SyncArgs<ExecFileSyncOptions>): string | NonSharedBuffer;
export function execFileSync(file: string, argsOrOptions?: Argv | ArgvOptions<ExecFileSyncOptions>, options?: ArgvOptions<ExecFileSyncOptions>) {
  const args = isArgv(argsOrOptions) ? argsOrOptions : [];
  const opts = isArgv(argsOrOptions) ? options : argsOrOptions ?? options;
  rejectShellOption(opts);
  return nodeExecFileSync(file, args, { ...opts, env: safeEnv(opts?.env), shell: false });
}

type ExecCallback<T> = (err: ExecFileException | null, stdout: T, stderr: T) => void;
type FileArgs = Argv | undefined | null;
type FileOptions<T> = OptionsWithArgv<T, FileArgs>;
type ExecResult<T> = PromiseWithChild<{ stdout: T; stderr: T }>;
type BufferExecOptions = ArgvOptions<ExecFileOptionsWithBufferEncoding>;
type StringExecOptions = ArgvOptions<ExecFileOptionsWithStringEncoding>;
type AnyExecOptions = ArgvOptions<ExecFileOptions> | null | undefined;
interface ExecFile {
  (file: string, callback?: ExecCallback<string>): ChildProcess;
  (file: string, args: FileArgs, callback?: ExecCallback<string>): ChildProcess;
  (file: string, options: BufferExecOptions, callback?: ExecCallback<NonSharedBuffer>): ChildProcess;
  (file: string, args: FileArgs, options: BufferExecOptions, callback?: ExecCallback<NonSharedBuffer>): ChildProcess;
  (file: string, options: StringExecOptions, callback?: ExecCallback<string>): ChildProcess;
  (file: string, args: FileArgs, options: StringExecOptions, callback?: ExecCallback<string>): ChildProcess;
  (file: string, options: AnyExecOptions, callback?: ExecCallback<string | NonSharedBuffer> | null): ChildProcess;
  (file: string, args: FileArgs, options: AnyExecOptions, callback?: ExecCallback<string | NonSharedBuffer> | null): ChildProcess;
  __promisify__: {
    (file: string, args?: FileArgs): ExecResult<string>;
    (file: string, ...args: FileOptions<BufferExecOptions>): ExecResult<NonSharedBuffer>;
    (file: string, ...args: FileOptions<StringExecOptions>): ExecResult<string>;
    (file: string, ...args: FileOptions<AnyExecOptions>): ExecResult<string | NonSharedBuffer>;
  };
}

// Node's type declarations call the custom promisifier "__promisify__". The
// runtime uses the symbol, while the declared overloads are kept for callers.
export const execFile = Object.assign(
  (file: string, argsOrOptions?: Argv | ArgvOptions<ExecFileOptions> | ExecCallback<string | Buffer> | null,
    optionsOrCallback?: ArgvOptions<ExecFileOptions> | ExecCallback<string | Buffer> | null, callback?: ExecCallback<string | Buffer> | null) => {
    const args = isArgv(argsOrOptions) ? argsOrOptions : [];
    const rest = isArgv(argsOrOptions) || argsOrOptions == null ? optionsOrCallback : argsOrOptions;
    const opts = typeof rest === 'function' ? undefined : rest;
    const done = typeof argsOrOptions === 'function' ? argsOrOptions
      : typeof optionsOrCallback === 'function' ? optionsOrCallback : callback;
    rejectShellOption(opts);
    return nodeExecFile(file, args, { ...opts, env: safeEnv(opts?.env), shell: false }, done);
  },
  {
    // Keep Node's stdout/stderr result, error fields and promise.child.
    [promisify.custom](file: string, argsOrOptions?: Argv | ArgvOptions<ExecFileOptions> | null, options?: ArgvOptions<ExecFileOptions>) {
      const args = isArgv(argsOrOptions) ? argsOrOptions : [];
      const opts = isArgv(argsOrOptions) || argsOrOptions == null ? options : argsOrOptions;
      rejectShellOption(opts);
      return promisify(nodeExecFile)(file, args, { ...opts, env: safeEnv(opts?.env), shell: false });
    },
  },
) as unknown as ExecFile;

/** The installer discovers tools on the operator's login PATH using a fixed script. */
export function readLoginShellPath(): string {
  return nodeExecFileSync('bash', ['-lc', 'printf %s "$PATH"'], {
    timeout: 5000, encoding: 'utf8', env: safeEnv(), shell: false,
  });
}

function windowsSystemDirectory(): string {
  const root = process.env.SystemRoot;
  return win32.join(root && /^[a-z]:[\\/]/i.test(root) ? root : 'C:\\Windows', 'System32');
}

/** A batch-only npm can still be probed for agent setup, whose recipes run in a terminal. */
export function execNpmGlobalPrefix(platform: NodeJS.Platform, timeout: number, done: ExecCallback<string>): ChildProcess {
  const command = npmArgvCommand(['prefix', '-g'], { platform });
  if (command) return execFile(command[0], command[1], { timeout, windowsHide: platform === 'win32' }, done);
  // When npmArgvCommand has no direct target, cmd can still probe a batch-only npm.
  return nodeExecFile(win32.join(windowsSystemDirectory(), 'cmd.exe'), ['/d', '/s', '/v:off', '/c', 'npm prefix -g'], {
    timeout, windowsHide: true, env: safeEnv(undefined, { NoDefaultCurrentDirectoryInExePath: '1' }), shell: false,
  }, done);
}

/** Open the cockpit's HTTP(S) URL via Windows file associations. The URL is data for the
 * fixed PowerShell script, including encoded preview links that cmd would expand. */
export function spawnWindowsBrowser(url: string): ChildProcess {
  const target = new URL(url);
  if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new TypeError('Expected an HTTP(S) cockpit URL');
  const env = safeEnv();
  for (const name of Object.keys(env)) {
    if (name.toUpperCase() === 'CEZAR_COCKPIT_BROWSER_URL') delete env[name];
  }
  const system = windowsSystemDirectory();
  const options = { env, shell: false, stdio: 'ignore', detached: true, windowsHide: true } as const;
  const child = nodeSpawn(win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
    '-NoProfile', '-NonInteractive', '-Command', 'Start-Process -FilePath $env:CEZAR_COCKPIT_BROWSER_URL -ErrorAction Stop',
  ], { ...options, env: { ...env, CEZAR_COCKPIT_BROWSER_URL: target.href } });
  child.on('error', () => {}); // Node emits close with a failure code after a spawn error.
  child.once('close', (code) => {
    if (!code) return;
    const fallback = nodeSpawn(win32.join(system, 'rundll32.exe'), ['url.dll,FileProtocolHandler', target.href], options);
    fallback.on('error', () => {});
    fallback.unref();
  });
  return child;
}

/** Keep the native PTY receiver private. Any alias of the public spawn still filters its env. */
export function wrapPtyModule(pty: PtyModule): PtyModule {
  return {
    spawn(file, args, options) {
      return pty.spawn(file, args, { ...options, env: safeEnv(options.env) });
    },
  };
}

type ClaudeLaunchAuth = {
  provider: 'claude';
  baseUrl: string;
  auth: 'bearer' | 'x-api-key';
  key: string;
};
type ProviderLaunchAuth = ClaudeLaunchAuth | { provider: 'codex'; key: string };

/** Read the selected account's launch spec. Host auth never supplies this grant. */
export function managedClaudeLaunchAuth(env?: Record<string, string>): ClaudeLaunchAuth | undefined {
  const baseUrl = env?.[ENDPOINT_URL];
  if (!env?.[ENDPOINT_ACCOUNT] || !baseUrl) return;
  if (env.ANTHROPIC_AUTH_TOKEN) return { provider: 'claude', baseUrl, auth: 'bearer', key: env.ANTHROPIC_AUTH_TOKEN };
  if (env.ANTHROPIC_API_KEY) return { provider: 'claude', baseUrl, auth: 'x-api-key', key: env.ANTHROPIC_API_KEY };
}

/** Only the selected provider runner may add a managed credential after filtering. */
export function spawnProvider(file: string, args: Argv, options: ArgvOptions<SpawnOptionsWithoutStdio>, auth?: ProviderLaunchAuth) {
  rejectShellOption(options);
  const env = safeEnv(options.env, auth?.provider === 'claude' ? { [MANAGED_ANTHROPIC_MARKER]: '1' } : undefined);
  const trampoline = file === process.env.CEZ_DISCLAIM_EXEC;
  const fdHandoff = args[0] === PROVIDER_DISCLAIM_EXEC_FLAG;
  if (fdHandoff || (auth && trampoline)) {
    if (!auth || !fdHandoff || !trampoline || process.env[PROVIDER_DISCLAIM_CAPABILITY] !== '1') {
      throw new Error('Invalid desktop provider launch');
    }
    const payload = JSON.stringify(auth.provider === 'claude'
      ? { provider: auth.provider, auth: auth.auth, key: auth.key, baseUrl: auth.baseUrl }
      : { provider: auth.provider, key: auth.key });
    if (Buffer.byteLength(payload) > PROVIDER_HANDOFF_LIMIT) throw new Error('Desktop provider credentials exceed the launch limit');
    const child = nodeSpawn(file, args, { ...options, env, shell: false, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] }) as ChildProcessWithoutNullStreams;
    const writer = child.stdio[3] as Writable | null | undefined;
    // Rust consumes fd 3 to EOF before exec. A failed spawn still reports on the child.
    writer?.on('error', () => {});
    writer?.end(payload);
    return child;
  }
  if (auth?.provider === 'claude') {
    env[MANAGED_ANTHROPIC_MARKER] = '1';
    env.ANTHROPIC_BASE_URL = auth.baseUrl;
    env.ANTHROPIC_AUTH_TOKEN = auth.auth === 'bearer' ? auth.key : '';
    env.ANTHROPIC_API_KEY = auth.auth === 'x-api-key' ? auth.key : '';
  } else if (auth?.provider === 'codex') {
    env[ENDPOINT_KEY] = auth.key;
  }
  return nodeSpawn(file, args, { ...options, env, shell: false });
}
