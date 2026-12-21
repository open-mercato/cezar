/**
 * Pre-flight guard against spawning unapproved macOS-quarantined Mach-O CLIs in background probes
 * (#2801). Homebrew Cask and browser-downloaded binaries carry `com.apple.quarantine` without the
 * user-approval bit (`0x0040`) until approved once; executing them pops a modal Gatekeeper dialog
 * and kills the child with SIGKILL on Cancel. Checking the xattr first avoids unsolicited dialogs
 * while self-healing automatically as soon as the user approves or unquarantines the binary
 * (modifying xattrs updates inode `ctimeMs`).
 */
import { mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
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

type RanStore = Map<string, { ino: number; ctimeMs: number }>;
const ranStores = new Map<string, RanStore>();

const defaultRanStorePath = (): string => join(cezarHomeDir(), 'cache', 'macos-quarantine-ran.json');

/** Binaries a cezar sign-in ran to a clean exit, by real path and the inode/ctime they had. */
function loadRanStore(path: string): RanStore {
  let store = ranStores.get(path);
  if (store) return store;
  store = new Map();
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    for (const [real, value] of Object.entries(parsed)) {
      const entry = value as { ino?: unknown; ctimeMs?: unknown };
      if (typeof entry?.ino === 'number' && typeof entry.ctimeMs === 'number') store.set(real, { ino: entry.ino, ctimeMs: entry.ctimeMs });
    }
  } catch {
    // Missing or corrupt: nothing remembered.
  }
  ranStores.set(path, store);
  return store;
}

function resolveMachO(executable: string, options: QuarantineCheckOptions): { real: string; stat: { ino: number; ctimeMs: number } } | null {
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

/**
 * `executable` just ran from cezar to a clean exit (a sign-in the user started), so Gatekeeper lets
 * this process tree run it: the quarantine flag alone no longer blocks probes of this exact file.
 * A Homebrew Cask CLI can run without a prompt and never get the approval bit; without this a
 * finished sign-in was reported as rejected because the confirming probe never ran.
 */
export function noteMacOsExecutableRan(executable: string, options: QuarantineCheckOptions = {}): void {
  const found = resolveMachO(executable, options);
  if (!found) return;
  const path = options.ranStorePath ?? defaultRanStorePath();
  const store = loadRanStore(path);
  const known = store.get(found.real);
  if (known && known.ino === found.stat.ino && known.ctimeMs === found.stat.ctimeMs) return;
  store.set(found.real, found.stat);
  quarantineCache.delete(found.real);
  try {
    assertCezarHomeWriteIsSandboxed(path);
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(Object.fromEntries(store))}\n`, { mode: 0o600 });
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
  if (ran && ran.ino === stat.ino && ran.ctimeMs === stat.ctimeMs) return false;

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
