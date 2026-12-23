/**
 * Pre-flight guard against spawning unapproved macOS-quarantined Mach-O CLIs in background probes
 * (#2801). Homebrew Cask and browser-downloaded binaries carry `com.apple.quarantine` without the
 * user-approval bit (`0x0040`) until approved once; executing them pops a modal Gatekeeper dialog
 * and kills the child with SIGKILL on Cancel. Checking the xattr first avoids unsolicited dialogs
 * while self-healing automatically as soon as the user approves or unquarantines the binary
 * (modifying xattrs updates inode `ctimeMs`).
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { assertCezarHomeWriteIsSandboxed, cezarHomeDir } from '../paths.ts';
import { isMachO, resolveProgram } from './disclaim-spawn.ts';
import { execFileSync } from './process-launch.ts';

/** macOS LaunchServices quarantine bit set once the user approves the binary in Gatekeeper. */
const QUARANTINE_APPROVED_FLAG = 0x0040;
const XATTR_TIMEOUT_MS = 2_000;
const MAX_CACHE_ENTRIES = 128;

export interface QuarantineCheckOptions {
  /** Defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  /** Environment whose `PATH` resolves bare executable names; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Test seam: read `com.apple.quarantine` for `realPath`, returning null when absent. */
  readQuarantineAttr?: (realPath: string) => string | null;
  /** Test seam: inspect `(ino, ctimeMs)` for cache invalidation. */
  stat?: (realPath: string) => { ino: number; ctimeMs: number };
  /** Test seam: where binaries seen running are remembered. */
  ranStorePath?: string;
}

interface CacheEntry {
  ino: number;
  ctimeMs: number;
  quarantined: boolean;
}

const quarantineCache = new Map<string, CacheEntry>();

/** Clear the in-process quarantine memo table (intended for tests). */
export function clearMacOsQuarantineCache(): void {
  quarantineCache.clear();
  ranStores.clear();
}

type FileIdentity = { ino: number; ctimeMs: number };
type RanStore = Map<string, FileIdentity>;
const ranStores = new Map<string, RanStore>();

const defaultRanStorePath = (): string => join(cezarHomeDir(), 'cache', 'macos-quarantine-ran.json');

function readRanFile(path: string): RanStore {
  const store: RanStore = new Map();
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    for (const [real, value] of Object.entries(parsed)) {
      const entry = value as { ino?: unknown; ctimeMs?: unknown };
      if (typeof entry?.ino === 'number' && typeof entry.ctimeMs === 'number') store.set(real, { ino: entry.ino, ctimeMs: entry.ctimeMs });
    }
  } catch {
    // Missing or corrupt: nothing remembered.
  }
  return store;
}

/** Quarantined binaries a cezar sign-in ran to a clean exit, by real path and inode/ctime. */
function loadRanStore(path: string): RanStore {
  let store = ranStores.get(path);
  if (!store) {
    store = readRanFile(path);
    ranStores.set(path, store);
  }
  return store;
}

const sameFile = (a: FileIdentity, b: FileIdentity): boolean => a.ino === b.ino && a.ctimeMs === b.ctimeMs;

function resolveMachO(executable: string, options: QuarantineCheckOptions): { real: string; stat: FileIdentity } | null {
  if ((options.platform ?? process.platform) !== 'darwin') return null;
  const resolved = resolveProgram(executable, (options.env ?? process.env).PATH);
  if (!resolved) return null;
  let real = resolved;
  try {
    real = realpathSync(resolved);
  } catch {
    // keep resolved if realpath fails
  }
  try {
    if (!isMachO(real)) return null;
    const info = (options.stat ?? statSync)(real);
    return { real, stat: { ino: info.ino, ctimeMs: info.ctimeMs } };
  } catch {
    return null;
  }
}

/** A quarantined binary as it was when a sign-in started it ({@link macOsQuarantinedIdentity}). */
export interface QuarantinedExecutable {
  real: string;
  stat: FileIdentity;
}

/**
 * The file `executable` resolves to, when the guard would block it right now; null otherwise.
 * Taken just before a sign-in spawns it, so only the file that actually ran can be vouched for.
 */
export function macOsQuarantinedIdentity(executable: string, options: QuarantineCheckOptions = {}): QuarantinedExecutable | null {
  const found = resolveMachO(executable, options);
  if (!found || !attrQuarantined(found.real, found.stat, options)) return null;
  return found;
}

/**
 * The quarantined binary a sign-in started ran to a clean exit, so Gatekeeper lets this process
 * tree run it: the guard stops blocking that exact file (probes, health and runs alike). A Homebrew
 * Cask CLI can run without a prompt and never get the approval bit; without this a finished
 * sign-in was reported as rejected because the confirming probe never ran. Recorded only when the
 * file is unchanged since spawn, so an upgrade mid-sign-in vouches for nothing.
 */
export function noteMacOsExecutableRan(started: QuarantinedExecutable, options: QuarantineCheckOptions = {}): void {
  let now: FileIdentity;
  try {
    const info = (options.stat ?? statSync)(started.real);
    now = { ino: info.ino, ctimeMs: info.ctimeMs };
  } catch {
    return;
  }
  if (!sameFile(now, started.stat)) return;
  const path = options.ranStorePath ?? defaultRanStorePath();
  const memory = loadRanStore(path);
  memory.set(started.real, now);
  quarantineCache.delete(started.real);
  // Merge with what another cezar process wrote, and drop binaries that are gone or changed.
  const merged = readRanFile(path);
  merged.set(started.real, now);
  for (const [real, identity] of merged) {
    let current: FileIdentity | null = null;
    try {
      if (existsSync(real)) {
        const info = (options.stat ?? statSync)(real);
        current = { ino: info.ino, ctimeMs: info.ctimeMs };
      }
    } catch {
      current = null;
    }
    if (!current || !sameFile(current, identity)) merged.delete(real);
  }
  ranStores.set(path, merged);
  try {
    assertCezarHomeWriteIsSandboxed(path);
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(Object.fromEntries(merged))}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  } catch {
    // Remembered for this process only.
  }
}

/** True when a `com.apple.quarantine` value carries non-zero flags with `0x0040` (approved) clear. */
export function isUnapprovedQuarantineValue(value: string): boolean {
  const trimmed = value.trim();
  const semi = trimmed.indexOf(';');
  const flagsHex = semi === -1 ? trimmed : trimmed.slice(0, semi);
  if (!/^[0-9a-fA-F]{1,8}$/.test(flagsHex)) return false;
  const flags = Number.parseInt(flagsHex, 16);
  return flags !== 0 && (flags & QUARANTINE_APPROVED_FLAG) === 0;
}

type AttrReadResult =
  | { ok: true; value: string | null }
  | { ok: false };

function defaultReadQuarantineAttr(realPath: string): AttrReadResult {
  try {
    const out = execFileSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', realPath], {
      encoding: 'utf8',
      timeout: XATTR_TIMEOUT_MS,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return { ok: true, value: out.trim() || null };
  } catch (error) {
    const err = error as NodeJS.ErrnoException & { status?: number | null };
    // Exit 1 is xattr's normal "No such xattr: com.apple.quarantine" answer — safe to cache.
    if (err.status === 1) return { ok: true, value: null };
    // Timeout, missing /usr/bin/xattr, or other failure: fail open without pinning the cache.
    return { ok: false };
  }
}

/**
 * True when `executable` resolves on macOS to a Mach-O binary carrying an unapproved
 * `com.apple.quarantine` attribute. Fails open on non-macOS, missing binaries, non-Mach-O scripts,
 * or any fs/xattr error.
 */
export function isMacOsQuarantined(
  executable: string,
  options: QuarantineCheckOptions = {},
): boolean {
  const found = resolveMachO(executable, options);
  if (!found) return false;
  const { real, stat } = found;

  const ran = loadRanStore(options.ranStorePath ?? defaultRanStorePath()).get(real);
  if (ran && sameFile(ran, stat)) return false;
  return attrQuarantined(real, stat, options);
}

function attrQuarantined(real: string, stat: FileIdentity, options: QuarantineCheckOptions): boolean {
  const cached = quarantineCache.get(real);
  if (cached && cached.ino === stat.ino && cached.ctimeMs === stat.ctimeMs) {
    return cached.quarantined;
  }

  let read: AttrReadResult;
  if (options.readQuarantineAttr) {
    try {
      read = { ok: true, value: options.readQuarantineAttr(real) };
    } catch {
      read = { ok: false };
    }
  } else {
    read = defaultReadQuarantineAttr(real);
  }
  if (!read.ok) return false;

  const quarantined = read.value !== null && isUnapprovedQuarantineValue(read.value);
  if (quarantineCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = quarantineCache.keys().next().value;
    if (oldest !== undefined) quarantineCache.delete(oldest);
  }
  quarantineCache.set(real, { ino: stat.ino, ctimeMs: stat.ctimeMs, quarantined });
  return quarantined;
}

/**
 * Safe, path-free user hint (safe for CORS-open `/api/v1/health` as well as provider status).
 * It names `xattr`, not "approve it in Terminal": some terminals run a quarantined CLI without a
 * prompt and never set the approval bit (#2801).
 */
export function macOsQuarantineHint(executable: string): string {
  const name = basename(executable.replaceAll('\\', '/')) || executable;
  const target = name === executable ? `"$(command -v ${name})"` : `<path to ${name}>`;
  return `macOS Gatekeeper has quarantined \`${name}\`. To allow it, run in Terminal: \`xattr -d com.apple.quarantine ${target}\``;
}

/** Exactly a {@link macOsQuarantineHint} answer: cezar's own text, no path. */
export function isMacOsQuarantineHint(hint: string): boolean {
  return /^macOS Gatekeeper has quarantined `([^`/\\\s]+)`\. To allow it, run in Terminal: `xattr -d com\.apple\.quarantine (?:"\$\(command -v \1\)"|<path to \1>)`$/.test(hint);
}
