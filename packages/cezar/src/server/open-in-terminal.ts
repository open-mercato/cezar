import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';

import { stripInheritedEndpointEnv } from '../core/agent-env.ts';
import { shellQuote, withEnvPrefix } from '../core/shell-env.ts';
import { isWsl, wslDistroName } from './wsl.ts';

/**
 * Open a real terminal window at `cwd` running `command` — the "take over the
 * agent session locally" handoff. Cross-platform strategy ported from
 * github-janitor's `openInTerminal.ts`: macOS via osascript, Windows via
 * Windows Terminal or Console Host, Linux by probing common emulators with a temp launch script
 * (which sidesteps per-emulator quoting rules). WSL (#361) reuses the Linux
 * script but hands it to a Windows-side terminal through interop, re-entering
 * the distro with `wsl.exe` — there is no Linux desktop of its own to open
 * `x-terminal-emulator` etc. on.
 *
 * Returns true when a launcher was started without an immediate error; the
 * caller shows a copy-the-command fallback otherwise.
 */
export async function openInTerminal(
  cwd: string,
  command: string,
  /** Environment the opened shell must carry — today, the agent account's config dir (spec
   *  2026-07-29-agent-profiles). Rendered per platform and made to PERSIST, because the window
   *  stays open and the user types the next `claude` in it themselves. An empty/absent env
   *  changes nothing about the command. Returns false without launching anything when the
   *  values cannot be embedded safely: a terminal silently aimed at the wrong account is worse
   *  than no terminal, since nothing in the window would say so. */
  env: Record<string, string> = {},
): Promise<boolean> {
  const prefixed = withEnvPrefix(command, env, process.platform);
  if (prefixed === null) return false;
  const launcherEnv = terminalLauncherEnv(process.platform);

  if (process.platform === 'darwin') {
    const script = `cd ${shellQuote(cwd)} && ${prefixed}`;
    return runDetached('/usr/bin/osascript', [
      '-e',
      'tell application "Terminal" to activate',
      '-e',
      `tell application "Terminal" to do script ${appleScriptQuote(script)}`,
    ], launcherEnv);
  }

  if (process.platform === 'win32') {
    // Keep the path guard from #18 for the copy-command fallback. Launch the terminal directly so
    // a second cmd parser never sees the worktree directory or the inner shell's command (#128).
    if (WIN32_CMD_METACHARS_RE.test(cwd)) return false;
    const root = windowsRoot();
    const systemDir = win32.join(root, 'System32');
    const cmd = win32.join(systemDir, 'cmd.exe');
    launcherEnv.SystemRoot = root;
    launcherEnv.WINDIR = root;
    launcherEnv.ComSpec = cmd;
    launcherEnv.PATHEXT = '.COM;.EXE;.BAT;.CMD';
    launcherEnv.NoDefaultCurrentDirectoryInExePath = '1';
    launcherEnv.PATH = launcherEnv.PATH ? `${systemDir};${launcherEnv.PATH}` : systemDir;
    // Both launchers rebuild the child command line using Windows argv quoting, which would
    // escape the shell command's embedded quotes. Pass a fixed expansion to cmd so only cmd
    // interprets the already-rendered command. Clear the variable before running it.
    launcherEnv.CEZAR_TERMINAL_HANDOFF_COMMAND = `set "CEZAR_TERMINAL_HANDOFF_COMMAND=" & ${prefixed}`;
    const shellArgs = [cmd, '/d', '/v:off', '/K', '%CEZAR_TERMINAL_HANDOFF_COMMAND%'];
    // Windows Terminal reserves semicolons in argv. Console Host handles these paths via cwd.
    if (!cwd.includes(';') && await runDetached('wt.exe', ['-d', cwd, ...shellArgs], launcherEnv, systemDir)) {
      return true;
    }
    return runDetached(win32.join(systemDir, 'conhost.exe'), shellArgs, launcherEnv, cwd);
  }

  // Linux/other: a temp script avoids each emulator's own quoting rules. It reaps
  // itself afterwards (#785) — see `createLaunchScript`.
  const scriptPath = createLaunchScript(cwd, prefixed);

  if (isWsl()) {
    // No Linux GUI here — go through interop to a Windows terminal, which re-enters this same
    // distro (`wsl.exe -d <distro>`) to run the script we just wrote. `scriptPath`/`cwd` stay
    // POSIX: `wsl.exe` interprets its command line inside the distro, not on the Windows side.
    for (const [bin, args] of wslTerminalLaunchers(scriptPath, wslDistroName())) {
      if (await runDetached(bin, args, launcherEnv)) return true;
    }
    return false;
  }

  const candidates: Array<[string, string[]]> = [
    ['x-terminal-emulator', ['-e', scriptPath]],
    ['gnome-terminal', ['--', scriptPath]],
    ['konsole', ['-e', scriptPath]],
    ['wezterm', ['start', '--', scriptPath]],
    ['kitty', [scriptPath]],
    ['alacritty', ['-e', scriptPath]],
    ['xterm', ['-e', scriptPath]],
  ];
  for (const [bin, args] of candidates) {
    if (await runDetached(bin, args, launcherEnv)) return true;
  }
  return false;
}

/** Characters cmd.exe acts on in an unquoted argument (`&|<>^`), expands before parsing (`%!`), or
 *  that can end its quoting (`"`, control characters). Parentheses are left out: they only matter
 *  inside a block, and `Program Files (x86)` is too common a path to refuse. */
const WIN32_CMD_METACHARS_RE = /[&|<>^%!"\u0000-\u001f]/;

function windowsRoot(): string {
  const root = process.env.SystemRoot ?? process.env.WINDIR;
  if (root && /^[a-z]:[\\/]/i.test(root) && !WIN32_CMD_METACHARS_RE.test(root) && !root.includes(';')) return root;
  return 'C:\\Windows';
}

/** Desktop/session data and the legacy unmanaged provider variables a direct CLI handoff uses.
 * The launcher gets no shell startup, loader, interpreter option, or WSL forwarding variables. */
const TERMINAL_ENV_NAMES = new Set([
  'HOME', 'USER', 'LOGNAME', 'USERPROFILE', 'USERNAME', 'USERDOMAIN', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'TEMP', 'TMP', 'TMPDIR', 'TZ', 'LANG', 'LANGUAGE',
  'TERM', 'COLORTERM', 'TERMINFO', 'TERMINFO_DIRS',
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS',
  'XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'XDG_CONFIG_DIRS', 'XDG_DATA_HOME', 'XDG_DATA_DIRS',
  'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_CURRENT_DESKTOP', 'XDG_SESSION_TYPE',
  'SSH_AUTH_SOCK', 'SSH_AGENT_PID', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
  'WSL_INTEROP', 'WSL_DISTRO_NAME',
  'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'OPENAI_API_KEY', 'OPENAI_BASE_URL',
]);

function terminalLauncherEnv(platform: NodeJS.Platform): Record<string, string> {
  const source = stripInheritedEndpointEnv();
  const env = Object.fromEntries(Object.entries(source).filter(([name]) =>
    TERMINAL_ENV_NAMES.has(name.toUpperCase()) || /^LC_[A-Z_]+$/.test(name),
  ));
  // Keep the host's absolute install directories in order, including WSL's Windows mount
  // entries. Empty/relative entries would let the cockpit's checkout select an executable.
  const windows = platform === 'win32';
  const path = windows
    ? source.PATH ?? Object.entries(source).find(([name]) => name.toUpperCase() === 'PATH')?.[1]
    : source.PATH;
  const delimiter = windows ? ';' : ':';
  const dirs = (path ?? '').split(delimiter).filter((dir) =>
    windows ? /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(dir) : posix.isAbsolute(dir),
  );
  env.PATH = dirs.join(delimiter) || (windows ? '' : '/usr/bin:/bin');
  return env;
}

/** The Windows-side (bin, args) candidates for launching `scriptPath` inside `distro` through
 *  WSL interop, in try-order — Windows Terminal first, a classic console window as fallback. Pure
 *  (no spawning) so the exact command line is unit-testable without a real WSL host.
 *
 *  Every launcher here is shell-free by construction, and must stay that way: routing through
 *  `cmd.exe` (`/c start …`) would reintroduce BatBadBut (CVE-2024-27980, see #459). Passing an
 *  argument array is NOT protection when the binary is a shell — libuv only quotes arguments
 *  containing space, tab or quote, so a space-free `distro` like `a&calc&` would reach `cmd`
 *  live and be interpreted. `wt.exe` and `conhost.exe` parse no metacharacters, so the same
 *  input is inert. `distro` is additionally validated at the source (`wslDistroName`). */
export function wslTerminalLaunchers(scriptPath: string, distro: string): Array<[string, string[]]> {
  return [
    ['wt.exe', ['wsl.exe', '-d', distro, '--', scriptPath]],
    ['conhost.exe', ['wsl.exe', '-d', distro, '--', scriptPath]],
  ];
}

/** Grace period before a launch script's directory is removed. Generous next to the
 *  ~250 ms each emulator candidate is given, because the cost of being early is a
 *  window that never opens, and the cost of being late is a few hundred bytes. */
export const LAUNCH_SCRIPT_TTL_MS = 60_000;

/**
 * Writes the temp launch script shared by the plain-Linux and WSL branches — `cd` into
 * the worktree, run `command`, then drop into an interactive shell so the window stays
 * open — and schedules its own removal (#785).
 *
 * Every "open in terminal" used to leave its `cez-term-*` directory behind forever. On a
 * host whose `/tmp` is a tmpfs that never reboots, cezar's own litter is part of what
 * exhausts the directory the agents' output capture depends on, so the opener cleans up
 * after itself. Deleting the script mid-run is safe: the emulator has already `exec`'d
 * bash on it, and POSIX keeps an unlinked file's inode alive for every open descriptor.
 * The timer is `unref`'d — a pending cleanup must never be the reason `cezar serve`
 * refuses to exit.
 *
 * Exported for the regression test, which must prove the directory does not survive
 * without spawning a real terminal emulator.
 */
export function createLaunchScript(
  cwd: string,
  command: string,
  ttlMs: number = LAUNCH_SCRIPT_TTL_MS,
): string {
  const dir = mkdtempSync(join(tmpdir(), 'cez-term-'));
  const scriptPath = join(dir, 'launch.sh');
  writeFileSync(scriptPath, `#!/usr/bin/env bash\ncd ${shellQuote(cwd)}\n${command}\nexec bash\n`, 'utf8');
  chmodSync(scriptPath, 0o755);
  const timer = setTimeout(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // best-effort: a launch script we cannot remove is litter, not a failure.
    }
  }, ttlMs);
  timer.unref?.();
  return scriptPath;
}

/**
 * A test that reaches a real launcher opens a window on the developer's machine — a Terminal on
 * macOS, a `cmd` window on Windows, an emulator on Linux — and #820 is what that looks like: a
 * suite run left a Terminal sitting in a `cez-profiles-home-*` fixture directory the same run had
 * already deleted. Throwing beats returning `false`: a silent refusal would let the omission
 * survive as a passing test, and the fix is always the same one line — inject the launcher seam
 * (`openTerminal` / `openFile` / `openApp` on `ServerDeps`) instead of reaching the real one.
 *
 * `CEZ_ALLOW_TEST_SPAWN=1` is the deliberate exception, for a file that has replaced
 * `node:child_process` with a mock: nothing reaches a real process there, and asserting the argv a
 * launcher WOULD pass is exactly how the Windows launcher-safety cases (#469, BatBadBut) are
 * pinned. Set it around those tests, never process-wide.
 *
 * Exported so `open-in-app.ts` shares this one definition rather than keeping a second copy that
 * could drift.
 */
export function refuseSpawnUnderTest(bin: string, args: readonly string[]): void {
  if (!process.env.VITEST || process.env.CEZ_ALLOW_TEST_SPAWN === '1') return;
  throw new Error(
    `refusing to spawn a launcher from a test: ${[bin, ...args].join(' ')}\n` +
      'Inject the launcher (ServerDeps.openTerminal / openFile / openApp) instead of calling the real one.',
  );
}

/** Spawn detached; success = no error within a short settle window. */
function runDetached(bin: string, args: string[], env: NodeJS.ProcessEnv, cwd?: string): Promise<boolean> {
  return new Promise((resolve) => {
    refuseSpawnUnderTest(bin, args);
    let child;
    try {
      child = spawn(bin, args, { stdio: 'ignore', detached: true, env, cwd });
    } catch {
      resolve(false);
      return;
    }
    let settled = false;
    const settle = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    child.once('error', () => settle(false));
    setTimeout(() => {
      child.unref();
      settle(true);
    }, 250);
  });
}

function appleScriptQuote(s: string): string {
  return `"${s.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}
