/**
 * macOS privacy prompts name the RESPONSIBLE process, and every process the desktop app starts
 * inherits the app as its responsible process. Left alone, an agent that lists `~/Documents`
 * raises "Cezar would like to access files in your Documents folder" — and an Allow there hands
 * every agent, forever, what one of them asked for.
 *
 * The desktop shell exports `CEZ_DISCLAIM_EXEC`: its own executable, which, run as
 * `<exe> --cez-disclaim-exec <program> <args…>`, replaces itself (same pid, same stdio) with
 * `program` as its own responsible process. Agent backends are started through it, so the prompt
 * names the agent (`claude`, `codex`, …) and a grant covers that agent only. The cockpit server
 * itself stays the app's — the folder picker's prompts are still Cezar's, which they should be.
 *
 * The prompt names the executable's REAL file, past symlinks: Claude Code's native install links
 * `claude` to `versions/2.1.295`, so it asked as "2.1.295". A Mach-O whose file name is not the
 * agent's runs from an APFS clone named after it (`~/.cache/cez/agent-exec/`) — no extra disk,
 * same code signature, so a grant still follows the agent's identity. No clone, no rename.
 * A Node script (an npm install) would ask as "node", so it runs on a clone of its `node` named
 * after the agent; a bash launcher stays as it is unless its runner unwraps it (`cursor-agent`).
 *
 * Anywhere else — no desktop shell, not macOS, a program that does not resolve — the command is
 * returned untouched (bar a Windows `.cmd` shim, unwrapped by `spawnableCommand`), so a missing
 * binary still fails the spawn with the usual ENOENT and hint.
 */
import { execFileSync, PROVIDER_DISCLAIM_CAPABILITY, PROVIDER_DISCLAIM_EXEC_FLAG } from './process-launch.ts';
import { createHash } from 'node:crypto';
import {
  accessSync,
  closeSync,
  constants,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, isAbsolute, join, sep } from 'node:path';
import { spawnableCommand } from './windows-shim.ts';

export const DISCLAIM_EXEC_FLAG = '--cez-disclaim-exec';

export interface DisclaimOptions {
  /** Defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  /** Where `CEZ_DISCLAIM_EXEC` is read from; defaults to `process.env`. */
  hostEnv?: NodeJS.ProcessEnv;
  /** Where agent-named clones live; defaults to `~/.cache/cez/agent-exec`. */
  cloneDir?: string;
  /** The name a privacy prompt should show; defaults to `program`'s file name. */
  name?: string;
  /** Managed credentials need the desktop's private fd handoff to survive exec. */
  managedProvider?: boolean;
  /** Clones `from` to `to`; defaults to `cp -c`. A test seam: `cp -c` exists only on macOS. */
  clone?: CloneFn;
}

type CloneFn = (from: string, to: string) => void;

/** Whether `disclaimedCommand` reroutes at all: the desktop shell on macOS.
 *  Never fires implicitly inside a test runner (`VITEST`) unless `hostEnv` is passed explicitly. */
export function disclaimActive(opts: DisclaimOptions = {}): boolean {
  if (!opts.hostEnv && process.env.VITEST) return false;
  const trampoline = (opts.hostEnv ?? process.env).CEZ_DISCLAIM_EXEC;
  return (opts.platform ?? process.platform) === 'darwin' && !!trampoline && isExecutable(trampoline);
}

/** `[file, args]` to spawn so `program` runs as its own responsible process when it can. */
export function disclaimedCommand(
  program: string,
  args: readonly string[],
  childEnv: NodeJS.ProcessEnv | undefined,
  opts: DisclaimOptions = {},
): [string, string[]] {
  const hostEnv = opts.hostEnv ?? process.env;
  if (!disclaimActive(opts) || (opts.managedProvider && hostEnv[PROVIDER_DISCLAIM_CAPABILITY] !== '1')) {
    return spawnableCommand(program, args, { platform: opts.platform });
  }
  const flag = opts.managedProvider ? PROVIDER_DISCLAIM_EXEC_FLAG : DISCLAIM_EXEC_FLAG;
  const trampoline = hostEnv.CEZ_DISCLAIM_EXEC!;
  const path = childEnv?.PATH ?? process.env.PATH;
  const resolved = resolveProgram(program, path);
  if (!resolved) return [program, [...args]];
  const name = opts.name ?? basename(program);
  const cloneDir = opts.cloneDir ?? join(homedir(), '.cache', 'cez', 'agent-exec');
  const copy = opts.clone ?? cloneFile;
  const shebang = nodeShebang(resolved);
  const node = shebang && resolveProgram(shebang[0]!, path);
  const customCloneDir = opts.cloneDir !== undefined;
  if (shebang && node && isRealNode(node)) {
    // Never clone `node` (~140 MB) into `~/.cache/cez/agent-exec` for temp test scripts or script filenames.
    const safeToClone = !isTempOrScriptName(resolved, name, customCloneDir);
    const execNode = safeToClone ? namedAfterAgent(node, name, cloneDir, copy) : node;
    return [trampoline, [flag, execNode, ...shebang.slice(1), resolved, ...args]];
  }
  const execBin = isTempOrScriptName(resolved, name, customCloneDir) ? resolved : namedAfterAgent(resolved, name, cloneDir, copy);
  return [trampoline, [flag, execBin, ...args]];
}

/** `[node, …flags]` from a `#!/usr/bin/env node` (or `-S node …`, or `/path/node`) script, else null. */
function nodeShebang(path: string): string[] | null {
  try {
    const head = readHead(path, 256).toString('utf8');
    if (!head.startsWith('#!')) return null;
    let [interpreter, ...rest] = head.slice(2).split('\n')[0]!.trim().split(/\s+/);
    if (interpreter && basename(interpreter) === 'env') {
      if (rest[0] === '-S') rest = rest.slice(1);
      [interpreter, ...rest] = rest;
    }
    return interpreter && basename(interpreter) === 'node' ? [interpreter, ...rest] : null;
  } catch {
    return null;
  }
}

/** A Volta or mise `node` is a multicall shim that picks its tool by its own name; never rename one. */
function isRealNode(path: string): boolean {
  try {
    return basename(realpathSync(path)) === 'node';
  } catch {
    return false;
  }
}

/**
 * `resolved`, or a clone of its real file named `name`; any failure keeps `resolved`.
 * The clone's path is stable per agent (`<cloneDir>/<name>/<name>`): macOS keys a privacy grant
 * on that path, and a path derived from the version lost every grant on each agent update (#1696).
 */
function namedAfterAgent(resolved: string, name: string, cloneDir: string, copy: CloneFn): string {
  try {
    const real = realpathSync(resolved);
    // Scripts find their siblings relative to their own path; only a Mach-O is safe to move.
    if (basename(real) === name || !isMachO(real)) return resolved;
    const { size, mtimeMs } = statSync(real);
    const key = createHash('sha256').update(`${real}\0${size}\0${mtimeMs}`).digest('hex').slice(0, 16);
    const slotDir = join(cloneDir, name);
    const target = join(slotDir, name);
    const marker = join(slotDir, '.source');
    if (isExecutable(target) && readMarker(marker) === key) {
      // Touch slotDir mtime on hit so actively used clones are not evicted by pruneAgentExecClones.
      try {
        const now = new Date();
        utimesSync(slotDir, now, now);
      } catch {
        // best effort
      }
      return target;
    }
    mkdirSync(slotDir, { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    try {
      copy(real, tmp);
      // rename(2) swaps the path, not the inode: a running agent keeps executing the old clone.
      renameSync(tmp, target);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
    // After the rename: a marker that outlives a failed refresh would pin a stale clone.
    const markerTmp = `${marker}.${process.pid}.tmp`;
    writeFileSync(markerTmp, key);
    renameSync(markerTmp, marker);
    // Drop the legacy per-version slots (`claude-<16 hex>`) once; a running one keeps its inode.
    for (const entry of readdirSync(cloneDir)) {
      if (LEGACY_SLOT.test(entry)) rmSync(join(cloneDir, entry), { recursive: true, force: true });
    }
    return target;
  } catch {
    return resolved;
  }
}

/** Per-version slots written by #1407, keyed on a 16-hex hash of the agent's file. */
const LEGACY_SLOT = /^.+-[0-9a-f]{16}$/;
/** Script filenames or synthetic test fixtures that should never own a persistent ~140 MB clone. */
const SCRIPT_OR_TEST_SLOT = /^(?:fake-.*|.*\.(?:m?js|cjs|ts|sh))$/i;
const DEFAULT_CLONE_MAX_AGE_MS = 14 * 86_400_000;

function isTempOrScriptName(resolved: string, name: string, customCloneDir: boolean): boolean {
  if (SCRIPT_OR_TEST_SLOT.test(name)) return true;
  if (customCloneDir) return false;
  try {
    const realTmp = realpathSync(tmpdir());
    const realPath = realpathSync(resolved);
    if (realPath === realTmp || realPath.startsWith(realTmp + sep)) return true;
  } catch {
    // ignore
  }
  return false;
}

/**
 * Remove stale, legacy or test-fixture clones from `~/.cache/cez/agent-exec/`.
 * Safe while agents are running: unlinking a Mach-O path leaves any running process's inode intact.
 * Never throws.
 */
export async function pruneAgentExecClones(opts: {
  cloneDir?: string;
  maxAgeMs?: number;
  nowMs?: number;
} = {}): Promise<{ removed: string[]; freedBytes: number }> {
  if (!opts.cloneDir && process.env.VITEST) return { removed: [], freedBytes: 0 };
  const dir = opts.cloneDir ?? join(homedir(), '.cache', 'cez', 'agent-exec');
  const maxAgeMs = opts.maxAgeMs ?? DEFAULT_CLONE_MAX_AGE_MS;
  const now = opts.nowMs ?? Date.now();
  const removed: string[] = [];
  let freedBytes = 0;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return { removed, freedBytes };
  }
  for (const name of entries) {
    if (name.startsWith('.')) continue;
    const slotPath = join(dir, name);
    const shouldDrop = LEGACY_SLOT.test(name) || SCRIPT_OR_TEST_SLOT.test(name) || isSlotStale(slotPath, maxAgeMs, now);
    if (!shouldDrop) continue;
    freedBytes += slotSizeBytes(slotPath);
    try {
      await rm(slotPath, { recursive: true, force: true });
      removed.push(name);
    } catch {
      // best effort
    }
  }
  return { removed, freedBytes };
}

function isSlotStale(slotPath: string, maxAgeMs: number, now: number): boolean {
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) return false;
  try {
    const st = statSync(slotPath);
    return now - st.mtimeMs > maxAgeMs;
  } catch {
    return false;
  }
}

function slotSizeBytes(slotPath: string): number {
  try {
    const st = statSync(slotPath);
    if (st.isFile()) return st.size;
    if (!st.isDirectory()) return 0;
    let total = 0;
    for (const child of readdirSync(slotPath)) {
      try {
        const cst = statSync(join(slotPath, child));
        if (cst.isFile()) total += cst.size;
      } catch {
        // ignore
      }
    }
    return total;
  } catch {
    return 0;
  }
}

function readMarker(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** `cp -c` is clonefile(2): a clone or an error, never a silent full copy of a 200 MB binary
 * (Node's COPYFILE_FICLONE_FORCE is ENOSYS on macOS). */
function cloneFile(from: string, to: string): void {
  execFileSync('/bin/cp', ['-c', from, to], { stdio: 'ignore', timeout: 10_000 });
}

const MACHO_MAGIC = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca]);

export function isMachO(path: string): boolean {
  const head = readHead(path, 4);
  return head.length === 4 && MACHO_MAGIC.has(head.readUInt32BE(0));
}

/** Up to the first `bytes` bytes of `path`, read through one descriptor. */
export function readHead(path: string, bytes: number): Buffer {
  const fd = openSync(path, 'r');
  try {
    const head = Buffer.alloc(bytes);
    return head.subarray(0, readSync(fd, head, 0, bytes, 0));
  } finally {
    closeSync(fd);
  }
}

/** `program` as an absolute executable path: itself when absolute, else the first hit on `path`. */
export function resolveProgram(program: string, path: string | undefined): string | null {
  if (program.includes('/')) return isAbsolute(program) && isExecutable(program) ? program : null;
  for (const dir of (path ?? '').split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, program);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

function isExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
