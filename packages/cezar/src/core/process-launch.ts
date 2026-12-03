import {
  execFile as nodeExecFile,
  execFileSync as nodeExecFileSync,
  spawn as nodeSpawn,
  spawnSync as nodeSpawnSync,
  type ChildProcessWithoutNullStreams,
  type ExecFileException,
  type ExecFileOptions,
  type ExecFileSyncOptions,
  type SpawnOptions,
  type SpawnOptionsWithoutStdio,
  type SpawnSyncOptions,
} from 'node:child_process';
import type { Writable } from 'node:stream';
import { promisify } from 'node:util';
import type { PtyModule, PtySpawnOptions } from '../server/terminal/pty-module.ts';
import { MANAGED_ANTHROPIC_MARKER, stripInheritedEndpointEnv } from './agent-env.ts';
import { ENDPOINT_ACCOUNT, ENDPOINT_KEY, ENDPOINT_URL } from './api-key-endpoint.ts';

export const PROVIDER_DISCLAIM_EXEC_FLAG = '--cez-disclaim-provider-exec';
const PROVIDER_HANDOFF_LIMIT = 64 * 1024;

/** Preserve explicit environment replacement, including an isolated or empty environment. */
function safeEnv(env?: NodeJS.ProcessEnv, overrides?: NodeJS.ProcessEnv): Record<string, string> {
  return stripInheritedEndpointEnv(env ?? process.env, overrides, env && env !== process.env ? process.env : undefined);
}

function isArgv(value: unknown): value is readonly string[] {
  return Array.isArray(value);
}

export const spawn = ((file: string, argsOrOptions?: readonly string[] | SpawnOptions, options?: SpawnOptions) => {
  const args = isArgv(argsOrOptions) ? argsOrOptions : [];
  const opts = isArgv(argsOrOptions) ? options : argsOrOptions ?? options;
  return nodeSpawn(file, args, { ...opts, env: safeEnv(opts?.env) });
}) as typeof nodeSpawn;

export const spawnSync = ((file: string, argsOrOptions?: readonly string[] | SpawnSyncOptions, options?: SpawnSyncOptions) => {
  const args = isArgv(argsOrOptions) ? argsOrOptions : [];
  const opts = isArgv(argsOrOptions) ? options : argsOrOptions ?? options;
  return nodeSpawnSync(file, args, { ...opts, env: safeEnv(opts?.env) });
}) as typeof nodeSpawnSync;

export const execFileSync = ((file: string, argsOrOptions?: readonly string[] | ExecFileSyncOptions, options?: ExecFileSyncOptions) => {
  const args = isArgv(argsOrOptions) ? argsOrOptions : [];
  const opts = isArgv(argsOrOptions) ? options : argsOrOptions ?? options;
  return nodeExecFileSync(file, args, { ...opts, env: safeEnv(opts?.env) });
}) as typeof nodeExecFileSync;

type ExecCallback = (err: ExecFileException | null, stdout: string | Buffer, stderr: string | Buffer) => void;

// Node's type declarations call the custom promisifier "__promisify__". The
// runtime uses the symbol, while the declared overloads are kept for callers.
export const execFile = Object.assign(
  (file: string, argsOrOptions?: readonly string[] | ExecFileOptions | ExecCallback | null,
    optionsOrCallback?: ExecFileOptions | ExecCallback | null, callback?: ExecCallback | null) => {
    const args = isArgv(argsOrOptions) ? argsOrOptions : [];
    const rest = isArgv(argsOrOptions) || argsOrOptions == null ? optionsOrCallback : argsOrOptions;
    const opts = typeof rest === 'function' ? undefined : rest;
    const done = typeof argsOrOptions === 'function' ? argsOrOptions
      : typeof optionsOrCallback === 'function' ? optionsOrCallback : callback;
    return nodeExecFile(file, args, { ...opts, env: safeEnv(opts?.env) }, done);
  },
  {
    // Keep Node's stdout/stderr result, error fields and promise.child.
    [promisify.custom](file: string, argsOrOptions?: readonly string[] | ExecFileOptions | null, options?: ExecFileOptions) {
      const args = isArgv(argsOrOptions) ? argsOrOptions : [];
      const opts = isArgv(argsOrOptions) || argsOrOptions == null ? options : argsOrOptions;
      return promisify(nodeExecFile)(file, args, { ...opts, env: safeEnv(opts?.env) });
    },
  },
) as unknown as typeof nodeExecFile;

export function spawnPty(pty: PtyModule, file: string, args: string[], options: PtySpawnOptions) {
  return pty.spawn(file, args, { ...options, env: safeEnv(options.env) });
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
export function spawnProvider(file: string, args: readonly string[], options: SpawnOptionsWithoutStdio, auth?: ProviderLaunchAuth) {
  const env = safeEnv(options.env, auth?.provider === 'claude' ? { [MANAGED_ANTHROPIC_MARKER]: '1' } : undefined);
  const trampoline = file === process.env.CEZ_DISCLAIM_EXEC;
  const fdHandoff = args[0] === PROVIDER_DISCLAIM_EXEC_FLAG;
  if (fdHandoff || (auth && trampoline)) {
    if (!auth || !fdHandoff || !trampoline || process.env.CEZAR_DISCLAIM_PROVIDER_EXEC !== '1') {
      throw new Error('Invalid desktop provider launch');
    }
    const payload = JSON.stringify(auth.provider === 'claude'
      ? { provider: auth.provider, auth: auth.auth, key: auth.key, baseUrl: auth.baseUrl }
      : { provider: auth.provider, key: auth.key });
    if (Buffer.byteLength(payload) > PROVIDER_HANDOFF_LIMIT) throw new Error('Desktop provider credentials exceed the launch limit');
    const child = nodeSpawn(file, args, { ...options, env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] }) as ChildProcessWithoutNullStreams;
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
  return nodeSpawn(file, args, { ...options, env });
}
