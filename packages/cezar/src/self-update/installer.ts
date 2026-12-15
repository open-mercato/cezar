/**
 * Installing one version into the managed layout. npm does the heavy lifting — download,
 * integrity check, dependency resolution — through `npm install --prefix <dir> <spec>`, which is
 * what `npx` does too, only into a directory cezar owns. Two sources:
 *
 *   registry  `<spec>` = `@open-mercato/cezar@<version>`
 *   local     `<spec>` = a tarball from `npm pack` of the running package (a checkout or the npx
 *             cache) — how a PoC build, or an npx user pressing "install permanently", lands in
 *             `~/.cezar/versions` without a publish.
 *   link      the same, from a cezar worktree the developer switched to (`installCheckout`).
 *
 * The install goes into a staging dir and is renamed into place only after the entry file
 * exists, so a killed install never leaves a half version `listInstalled` could offer.
 */

import { spawn, spawnWindowsNpm } from '../core/process-launch.ts';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

import { cezarHomeDir } from '../paths.ts';
import { assertSafeId, type InstallManifest, installId, PACKAGE_NAME, planLink, removeOtherLinks, versionDir, versionEntry, versionsDir, writeManifest } from './layout.ts';
import { acquireVersionsLock } from './versions-prune.ts';

const packageJsonSchema = z.object({ name: z.string(), version: z.string().min(1) }).passthrough();

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

export interface InstallOptions {
  onLog?: (line: string) => void;
  env?: NodeJS.ProcessEnv;
  /** The npm runner; tests substitute one that touches no network. */
  runNpm?: typeof runNpm;
  /** Waits between registry retries; tests substitute one that does not. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * How long to wait before each retry of a registry install npm cannot see yet. A nightly is
 * offered as soon as the full packument lists it, while npm reads the abbreviated one — a
 * separately cached CDN object (plus npm's own cache) that can lag a fresh publish by minutes.
 */
export const REGISTRY_RETRY_DELAYS_MS: readonly number[] = [10_000, 20_000, 40_000, 60_000];

export interface InstallResult {
  id: string;
  version: string;
  entry: string;
}

/** Install `version` from the npm registry. Returns the existing install untouched when present. */
export async function installFromRegistry(version: string, opts: InstallOptions = {}): Promise<InstallResult> {
  const env = opts.env ?? process.env;
  const id = installId(version, 'registry');
  if (existsSync(versionEntry(id, env))) {
    opts.onLog?.(`${id} is already installed`);
    return { id, version, entry: versionEntry(id, env) };
  }
  await installSpec(id, `${PACKAGE_NAME}@${version}`, { version, source: 'registry' }, opts, REGISTRY_RETRY_DELAYS_MS);
  return { id, version, entry: versionEntry(id, env) };
}

/** Pack the package at `packageRoot` (must be built) and install the tarball as `<version>+local`. */
export async function installFromLocal(packageRoot: string, opts: InstallOptions = {}): Promise<InstallResult> {
  const env = opts.env ?? process.env;
  // The package.json is read back off disk, so it goes through a schema like every other
  // persisted file cezar parses — a malformed one is "not a built package", never a crash.
  const pkg = packageJsonSchema.safeParse(readJson(join(packageRoot, 'package.json')));
  if (!pkg.success || pkg.data.name !== PACKAGE_NAME) throw new Error(`${packageRoot} is not a built ${PACKAGE_NAME} package`);
  const version = pkg.data.version;
  const id = installId(version, 'local');
  // A local reinstall replaces the previous local build of the same version — it is the
  // point of the exercise when iterating on a checkout.
  await installPacked(packageRoot, id, { version, source: 'local' }, opts);
  return { id, version, entry: versionEntry(id, env) };
}

/**
 * Install a built cezar worktree as the version `<version>+<branch>` (source `link`): packed and
 * installed like a local build, so the install owns its code and its native modules and keeps
 * running after the worktree is reclaimed. Re-installing the same checkout replaces its entry.
 */
export async function installCheckout(
  packageRoot: string,
  branch: string,
  opts: InstallOptions & { preferredId?: string } = {},
): Promise<InstallResult> {
  const env = opts.env ?? process.env;
  const { root, version, id } = planLink(packageRoot, branch, env, opts.preferredId);
  await installPacked(root, id, { version, source: 'link', checkout: root, branch }, opts);
  removeOtherLinks(root, id, env);
  return { id, version, entry: versionEntry(id, env) };
}

/** A manifest before its install lands (`installedAt` is stamped then). */
type PendingManifest = Pick<InstallManifest, 'version' | 'source' | 'checkout' | 'branch'>;

async function installPacked(
  packageRoot: string,
  id: string,
  manifest: PendingManifest,
  opts: InstallOptions,
): Promise<void> {
  const packDir = join(tmpdir(), `cezar-pack-${process.pid}-${Date.now()}`);
  mkdirSync(packDir, { recursive: true });
  try {
    opts.onLog?.(`packing ${packageRoot}`);
    await (opts.runNpm ?? runNpm)(['pack', '--pack-destination', packDir, '--silent'], packageRoot, opts.onLog);
    const tarball = readdirSync(packDir).find((name) => name.endsWith('.tgz'));
    if (!tarball) throw new Error('npm pack produced no tarball');
    // The worktree already installed these dependencies: npm's cache answers without the network.
    await installSpec(id, join(packDir, tarball), manifest, opts, [], ['--prefer-offline']);
  } finally {
    await removeTree(packDir).catch(() => {});
  }
}

async function installSpec(
  id: string,
  spec: string,
  manifest: PendingManifest,
  opts: InstallOptions,
  retryDelaysMs: readonly number[],
  initialFlags: readonly string[] = [],
): Promise<void> {
  const env = opts.env ?? process.env;
  const npm = opts.runNpm ?? runNpm;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  // Both callers validate before they get here, but the staging path is built from `id` and
  // recursively removed — make that invariant structural rather than a property of call order.
  const staging = join(versionsDir(env), `.staging-${assertSafeId(id)}-${process.pid}`);
  const freshStaging = async () => {
    await removeTree(staging);
    mkdirSync(staging, { recursive: true });
  };
  await freshStaging();
  try {
    opts.onLog?.(`npm install --prefix ${staging} ${spec}`);
    const args = ['install', '--prefix', staging, '--omit=dev', '--no-audit', '--no-fund', '--no-package-lock', '--loglevel=notice'];
    const extra: string[] = [...initialFlags];
    let retries = 0;
    for (;;) {
      const output: string[] = [];
      try {
        await npm([...args, ...extra, spec], staging, (line) => {
          output.push(line);
          opts.onLog?.(line);
        });
        break;
      } catch (error) {
        // A root-owned ~/.npm (an old `sudo npm`) must not block the install (telemetry 7a3f659a).
        if (!extra.includes('--cache') && npmCacheUnwritable(output)) {
          const cache = npmFallbackCache(env);
          opts.onLog?.(`npm's cache is not writable; retrying with ${cache}`);
          extra.push('--cache', cache);
          await freshStaging();
          continue;
        }
        if (!npmVersionNotFound(output)) throw error;
        const delay = retryDelaysMs[retries];
        if (delay === undefined) {
          if (retryDelaysMs.length === 0) throw error;
          throw new Error(
            `${spec} is not visible on npm's registry yet. A version published minutes ago can take a while to reach every registry mirror — try again in a few minutes.`,
          );
        }
        retries += 1;
        opts.onLog?.(`${spec} is not visible on the registry yet (a fresh publish can lag); retry ${retries} of ${retryDelaysMs.length} in ${Math.round(delay / 1000)}s`);
        await sleep(delay);
        // Revalidate every cached packument instead of trusting npm's copy from before the publish.
        if (!extra.includes('--prefer-online')) extra.push('--prefer-online');
        await freshStaging();
      }
    }
    const entry = join(staging, 'node_modules', ...PACKAGE_NAME.split('/'), 'dist', 'index.js');
    if (!existsSync(entry)) throw new Error('install finished but the entry file is missing');
    // The commit runs under the prune's lock, so a prune never trashes the id mid-swap. A lock
    // still held after the wait is not worth failing an update over.
    const release = await acquireVersionsLock({ env, waitMs: 30_000 });
    if (!release) opts.onLog?.('versions/.lock is still held — installing anyway');
    try {
      // A stale complete install of the same id (registry re-install after a manual delete of
      // the manifest, say) is replaced wholesale.
      await removeTree(versionDir(id, env));
      renameSync(staging, versionDir(id, env));
      writeManifest(id, { ...manifest, installedAt: new Date().toISOString() }, env);
    } finally {
      release?.();
    }
    opts.onLog?.(`installed ${id}`);
  } catch (error) {
    await removeTree(staging).catch(() => {});
    throw error;
  }
}

/** Version dirs hold a whole node_modules: a sync delete blocked the server's event loop. */
function removeTree(path: string): Promise<void> {
  return rm(path, { recursive: true, force: true });
}

/** The value of npm's `npm error <field> <value>` line (`npm ERR!` before npm 10). */
function npmErrorField(output: readonly string[], field: string): string | undefined {
  for (const line of output) {
    const match = /^npm (?:error|ERR!) (\S+) (.+)$/.exec(line.trim());
    if (match?.[1] === field) return match[2]?.trim();
  }
  return undefined;
}

/**
 * npm could not find the requested version (`ETARGET`) or package (`E404`) — what a registry that
 * has not caught up with a fresh publish answers.
 */
export function npmVersionNotFound(output: readonly string[]): boolean {
  const code = npmErrorField(output, 'code');
  return code === 'ETARGET' || code === 'E404';
}

/**
 * npm failed because it may not write its cache folder (root-owned files left by `sudo npm`),
 * not because of the package. Mirrors the desktop shell's `npm_cache_unwritable`.
 */
export function npmCacheUnwritable(output: readonly string[]): boolean {
  const code = npmErrorField(output, 'code');
  if (code !== 'EACCES' && code !== 'EPERM') return false;
  const path = npmErrorField(output, 'path') ?? '';
  return ['_cacache', '_logs', '_npx'].some((dir) => path.includes(dir)) || output.some((line) => line.includes('cache folder contains root-owned files'));
}

/** A cache folder cezar owns, for when npm's own is not writable. */
export function npmFallbackCache(env: NodeJS.ProcessEnv = process.env): string {
  return join(cezarHomeDir(env), 'npm-cache');
}

/**
 * Run npm the way the repo's scripts do: through `npm_execpath` under the current node when we
 * were started by npm, else the `npm` on PATH (`npm.cmd` or `npm.exe` on Windows). Output is
 * streamed line by line to `onLog` so the cockpit can show progress.
 */
export function runNpm(args: string[], cwd: string, onLog?: (line: string) => void): Promise<void> {
  const npmExecpath = process.env.npm_execpath;
  return new Promise((resolvePromise, reject) => {
    const options = {
      cwd,
      env: { ...process.env, NO_UPDATE_NOTIFIER: '1', npm_config_update_notifier: 'false' },
      stdio: ['ignore', 'pipe', 'pipe'] satisfies ['ignore', 'pipe', 'pipe'],
    };
    const child = npmExecpath
      ? spawn(process.execPath, [npmExecpath, ...args], options)
      : process.platform === 'win32' ? spawnWindowsNpm(args, options) : spawn('npm', args, options);
    let tail = '';
    const feed = (chunk: Buffer) => {
      const lines = chunk.toString('utf8').split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) {
          // npm's last line points at its debug log; the line before it names the problem.
          if (!/A complete log of this run can be found in/.test(trimmed)) tail = trimmed;
          onLog?.(trimmed);
        }
      }
    };
    child.stdout.on('data', feed);
    child.stderr.on('data', feed);
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`npm ${args[0]} failed (exit ${code})${tail ? `: ${tail}` : ''}`));
    });
  });
}
