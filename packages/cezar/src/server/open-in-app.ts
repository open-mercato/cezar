import { spawn } from '../core/process-launch.ts';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, posix, win32 } from 'node:path';

import { stripInheritedEndpointEnv } from '../core/agent-env.ts';
import type { RunnerId } from '../core/agent-runner.ts';
import { claudeShellCommand, isExecutable } from '../core/claude-bin.ts';
import { isShellEmbeddable, quoteExecutable } from '../core/shell-env.ts';
import { openInTerminal, refuseSpawnUnderTest } from './open-in-terminal.ts';
import { isWsl, translateToWindowsPath } from './wsl.ts';

/**
 * "Open in…" session takeover (#open-in): detect the editors / file managers / terminals on THIS
 * machine, and open a run's worktree in the one the user picks — the desktop-app equivalent of
 * the "cd <path>" hint. Local-only; the server gates these behind `localHandoff` (CEZ_REMOTE).
 *
 * Detection is best-effort and cross-platform: an editor counts as present if its CLI is on PATH
 * or (macOS) its .app bundle is installed. Finder/file-manager and Terminal are always offered.
 *
 * WSL (#361): when this process itself runs inside WSL, `process.platform` reads `linux` but the
 * user's GUI apps mostly live on the Windows side, reachable through interop. `resolveOnPath`
 * additionally probes directly-spawnable `.com`/`.exe` suffixes there (Node's own PATH lookup
 * only does that under real win32), and `openInApp`/`openFileManager` translate the worktree path
 * to its `\\wsl$\…` (or `C:\…`) form before handing it to a resolved Windows-side binary — a WSL-native
 * launcher (e.g. VS Code's Remote-WSL `code` shim) keeps the POSIX path unchanged.
 */

export interface OpenTarget {
  id: string;
  label: string;
  /** A stable icon key the UI maps to a concrete icon component (#361). Optional so an older
   *  server talking to a newer client (or vice versa) just falls back to a generic icon —
   *  never a protocol break. */
  icon?: string;
}

interface EditorDef {
  id: string;
  label: string;
  icon: string;
  /** CLI launcher name on PATH, if any. */
  cli?: string;
  /** macOS .app bundle name(s) (without `.app`), for `open -a` when no CLI is present. Some
   *  JetBrains products ship differently-named Community/Ultimate/Professional editions, hence
   *  an array — any installed candidate counts. */
  mac?: string | string[];
}

const EDITORS: EditorDef[] = [
  { id: 'vscode', label: 'VS Code', icon: 'vscode', cli: 'code', mac: 'Visual Studio Code' },
  { id: 'cursor', label: 'Cursor', icon: 'cursor', cli: 'cursor', mac: 'Cursor' },
  { id: 'zed', label: 'Zed', icon: 'zed', cli: 'zed', mac: 'Zed' },
  { id: 'windsurf', label: 'Windsurf', icon: 'windsurf', cli: 'windsurf', mac: 'Windsurf' },
  { id: 'sublime', label: 'Sublime Text', icon: 'sublime', cli: 'subl', mac: 'Sublime Text' },
  // JetBrains (#361 gap 3): Toolbox's "generate shell scripts" produces one bare-name launcher
  // per product on every OS (idea, pycharm, …); the .app names below cover the Community /
  // Ultimate / Professional edition splits Toolbox and the standalone installers both produce.
  { id: 'idea', label: 'IntelliJ IDEA', icon: 'idea', cli: 'idea', mac: ['IntelliJ IDEA', 'IntelliJ IDEA CE', 'IntelliJ IDEA Ultimate'] },
  { id: 'pycharm', label: 'PyCharm', icon: 'pycharm', cli: 'pycharm', mac: ['PyCharm', 'PyCharm CE', 'PyCharm Professional'] },
  { id: 'webstorm', label: 'WebStorm', icon: 'webstorm', cli: 'webstorm', mac: 'WebStorm' },
  { id: 'goland', label: 'GoLand', icon: 'goland', cli: 'goland', mac: 'GoLand' },
  { id: 'rubymine', label: 'RubyMine', icon: 'rubymine', cli: 'rubymine', mac: 'RubyMine' },
  { id: 'phpstorm', label: 'PhpStorm', icon: 'phpstorm', cli: 'phpstorm', mac: 'PhpStorm' },
  { id: 'clion', label: 'CLion', icon: 'clion', cli: 'clion', mac: 'CLion' },
  { id: 'rider', label: 'Rider', icon: 'rider', cli: 'rider', mac: 'Rider' },
  { id: 'android-studio', label: 'Android Studio', icon: 'android-studio', cli: 'studio', mac: 'Android Studio' },
  { id: 'xcode', label: 'Xcode', icon: 'xcode', mac: 'Xcode' },
  { id: 'warp', label: 'Warp', icon: 'warp', cli: 'warp', mac: 'Warp' },
];

const FILE_MANAGER_LABEL =
  process.platform === 'darwin' ? 'Finder' : process.platform === 'win32' || isWsl() ? 'Explorer' : 'Files';

/** Is `bin` (with a directly-spawnable Windows suffix under win32/WSL interop) on PATH?
 *  Returns the exact resolved name (which may carry the suffix) — pure filesystem probe, no
 *  child process — or null. `.cmd`/`.bat` are intentionally excluded: modern Node refuses to
 *  spawn them directly, while launching them through a shell would reintroduce the BatBadBut
 *  command-injection surface fixed in #459. An unavailable target is safer than one the menu
 *  offers and then silently fails to open (#469 review).
 *
 *  The optional environment arguments keep Windows/WSL suffix behavior testable on any host. */
export function resolveOnPath(
  bin: string,
  platform: NodeJS.Platform = process.platform,
  wsl: boolean = isWsl(),
  searchPath: string = process.env.PATH ?? '',
): string | null {
  // Native Windows never spawns an extensionless name: libuv appends `.com`/`.exe` and only tries
  // the literal name when it HAS an extension. VS Code's bin dir holds a bare `code` (a bash shim
  // for Git Bash) beside `code.cmd`, so offering it made every open fail (telemetry 4fda9ce5).
  const names = platform === 'win32' ? [`${bin}.com`, `${bin}.exe`] : wsl ? [bin, `${bin}.com`, `${bin}.exe`] : [bin];
  return findOnPath(names, platform, searchPath);
}

/** Is `bin` on PATH for a SHELL — what an agent-CLI handoff runs in, since it opens a terminal
 *  that types the command. A bare npm shim counts there, unlike in `resolveOnPath`. */
function onShellPath(bin: string): boolean {
  const suffixed = process.platform === 'win32' || isWsl();
  return findOnPath(suffixed ? [bin, `${bin}.com`, `${bin}.exe`] : [bin], process.platform, process.env.PATH ?? '') !== null;
}

function findOnPath(names: string[], platform: NodeJS.Platform, searchPath: string): string | null {
  const dirs = searchPath.split(platform === 'win32' ? ';' : ':');
  for (const dir of dirs) {
    if (!dir) continue;
    for (const name of names) {
      if (isExecutable(join(dir, name))) return name;
    }
  }
  return null;
}

function onPath(bin: string): boolean {
  return resolveOnPath(bin) !== null;
}

/** macOS: is any of `names` (`<name>.app`) installed in a standard Applications dir? */
function macAppExists(names: string | string[]): boolean {
  if (process.platform !== 'darwin') return false;
  const candidates = Array.isArray(names) ? names : [names];
  return candidates.some((name) =>
    [
      `/Applications/${name}.app`,
      join(homedir(), 'Applications', `${name}.app`),
      `/System/Applications/${name}.app`,
    ].some((p) => existsSync(p)),
  );
}

function editorAvailable(editor: EditorDef): boolean {
  if (editor.cli && onPath(editor.cli)) return true;
  if (editor.mac && macAppExists(editor.mac)) return true;
  return false;
}

/** Coding-agent CLIs a session can be handed off to (#cli-handoff). Selecting one opens a
 *  terminal that resumes THIS run's session when the runner matches, or launches a fresh CLI in
 *  the worktree otherwise. The actual command is built server-side (needs the run's session). */
const AGENT_CLIS: Array<{ runner: RunnerId; label: string; icon: string; bin: string; envBin: () => string | undefined }> = [
  // `claudeShellCommand` also finds a native-installer `~/.local/bin/claude` that is off PATH;
  // null back means "not found beyond PATH", which `onPath` already covers. Whatever it finds
  // must also reach the LAUNCH — see `withResolvedClaudeBin`.
  { runner: 'claude', label: 'Claude CLI', icon: 'claude', bin: 'claude', envBin: () => claudeShellCommand() ?? undefined },
  { runner: 'codex', label: 'Codex CLI', icon: 'codex', bin: 'codex', envBin: () => process.env.CEZ_CODEX_BIN },
  { runner: 'junie', label: 'Junie CLI', icon: 'junie', bin: 'junie', envBin: () => process.env.CEZ_JUNIE_BIN },
  { runner: 'opencode', label: 'OpenCode', icon: 'opencode', bin: 'opencode', envBin: () => process.env.CEZ_OPENCODE_BIN },
  { runner: 'cursor', label: 'Cursor Agent', icon: 'cursor', bin: 'agent', envBin: () => process.env.CEZ_CURSOR_AGENT_BIN },
  { runner: 'pi', label: 'pi CLI', icon: 'pi', bin: 'pi', envBin: () => process.env.CEZ_PI_BIN },
  { runner: 'antigravity', label: 'Antigravity CLI', icon: 'antigravity', bin: 'agy', envBin: () => process.env.CEZ_AGY_BIN },
  { runner: 'copilot', label: 'Copilot CLI', icon: 'copilot', bin: 'copilot', envBin: () => process.env.CEZ_COPILOT_BIN },
  { runner: 'omp', label: 'OMP', icon: 'omp', bin: 'omp', envBin: () => process.env.CEZ_OMP_BIN },
  { runner: 'gemini', label: 'Gemini CLI', icon: 'gemini', bin: 'gemini', envBin: () => process.env.CEZ_GEMINI_BIN },
  { runner: 'kimi', label: 'Kimi CLI', icon: 'kimi', bin: 'kimi', envBin: () => process.env.CEZ_KIMI_BIN },
  // `CEZ_VIBE_BIN` names the ACP endpoint (`vibe-acp`), not the interactive `vibe`.
  { runner: 'vibe', label: 'Mistral Vibe', icon: 'vibe', bin: 'vibe', envBin: () => undefined },
];

/**
 * Rewrite a CLI-handoff command so it names the Claude binary by absolute path when detection found one
 * off this process's PATH.
 *
 * Detection and launch run in DIFFERENT environments, and only detection sees the resolution:
 * the terminal we open is a fresh non-interactive bash on Linux (`createLaunchScript` — it never
 * sources the rc the native installer appended `~/.local/bin` to) or a `cmd` inheriting our own
 * PATH-less environment on Windows. Offering "Claude CLI" in the menu and then opening a window
 * that says `command not found` is exactly the broken-affordance case #469 forbids, so the
 * absolute path has to travel with the command.
 *
 * macOS needs none of this — `osascript … do script` starts an interactive login shell — but
 * substituting there too keeps one code path, and an absolute path is correct in every shell.
 */
export function withResolvedClaudeBin(
  command: string,
  runner: RunnerId,
  platform: NodeJS.Platform = process.platform,
  resolved: string | null = claudeShellCommand(),
): string {
  if (runner !== 'claude' || resolved === null) return command;
  // `command` is `claude` or `claude --resume <id>` (`resumeCommand`); leave anything else alone.
  if (command !== 'claude' && !command.startsWith('claude ')) return command;
  // Discovery checks relative overrides against the cockpit's cwd. Pin that same path before
  // the opened shell changes to the task cwd and interprets the command.
  const executable = (platform === 'win32' ? win32 : posix).resolve(resolved);
  // A path this shell cannot be given without mangling (see `quoteExecutable`'s win32 caveat):
  // keep the bare `claude`, which still works wherever the opened terminal finds one itself.
  if (!isShellEmbeddable(executable, platform)) return command;
  return quoteExecutable(executable, platform) + command.slice('claude'.length);
}

/** The runner behind a `cli:<runner>` open target, or null when the id isn't a CLI handoff. */
export function agentCliRunner(targetId: string): RunnerId | null {
  const match = AGENT_CLIS.find((c) => `cli:${c.runner}` === targetId);
  return match ? match.runner : null;
}

/** The open targets available on this machine: the file manager, a terminal, every detected
 *  editor, and every installed coding-agent CLI. Order is stable so the menu never reshuffles. */
export function detectOpenTargets(): OpenTarget[] {
  const targets: OpenTarget[] = [
    { id: 'finder', label: FILE_MANAGER_LABEL, icon: 'folder' },
    { id: 'terminal', label: 'Terminal', icon: 'terminal' },
  ];
  for (const editor of EDITORS) {
    if (editorAvailable(editor)) targets.push({ id: editor.id, label: editor.label, icon: editor.icon });
  }
  for (const cli of AGENT_CLIS) {
    const envBin = cli.envBin();
    if ((envBin && existsSync(envBin)) || onShellPath(cli.bin)) {
      targets.push({ id: `cli:${cli.runner}`, label: cli.label, icon: cli.icon });
    }
  }
  return targets;
}

/** The (bin, args) a file-manager launch resolves to — pure so the per-platform routing
 *  (including the WSL→Explorer interop branch) is unit-testable without spawning anything.
 *  `platform`/`wsl` default to the real environment; tests pass them explicitly. */
export function fileManagerLaunch(
  dir: string,
  platform: NodeJS.Platform = process.platform,
  wsl: boolean = isWsl(),
): { bin: string; args: string[] } {
  if (platform === 'darwin') return { bin: 'open', args: [dir] };
  if (platform === 'win32') return { bin: 'explorer', args: [dir] };
  if (wsl) return { bin: 'explorer.exe', args: [translateToWindowsPath(dir)] };
  return { bin: 'xdg-open', args: [dir] };
}

/** Open `dir` in the file manager, natively per platform. Under WSL there is no Linux desktop to
 *  hand `xdg-open` to — go through interop to Windows Explorer instead, translating the path. */
async function openFileManager(dir: string): Promise<boolean> {
  const { bin, args } = fileManagerLaunch(dir);
  return runDetached(bin, args);
}

/** Open a single worktree FILE with whatever application the OS has registered as its
 *  default handler — the diff pane's "open in default app" action for images (#365). Distinct
 *  from `openFileManager` above: that opens a *directory* in the file manager; this launches
 *  the file itself (e.g. the OS's default image viewer), never a directory listing. Local-only
 *  by construction — the caller gates this behind `localHandoff`.
 *
 *  `path` is worktree CONTENT — a filename some cloned repo or coding agent chose — so it is
 *  hostile input, and it must never reach a process that re-parses its command line. That rules
 *  `cmd.exe` out on Windows: an argument array does NOT protect you there, because libuv quotes
 *  a spawn arg only when it contains a space/tab/quote and passes everything else verbatim, so
 *  `cmd /c start "" C:\dev\proj\a&calc&.png` would let cmd's `&` run `calc` (BatBadBut,
 *  CVE-2024-27980). `explorer <file>` hands the file to its registered handler with no such
 *  re-parsing — the same launcher `openFileManager` already uses for directories. */
export async function openFileInDefaultApp(path: string): Promise<boolean> {
  if (process.platform === 'darwin') return runDetached('open', [path]);
  if (process.platform === 'win32') return runDetached('explorer', [path]);
  return runDetached('xdg-open', [path]);
}

/** Open `dir` in the given target. Unknown/unavailable target → false (the caller 409s). */
export async function openInApp(targetId: string, dir: string): Promise<boolean> {
  if (targetId === 'finder') return openFileManager(dir);
  // A bare interactive shell at the worktree — `:` is a no-op so no command actually runs.
  if (targetId === 'terminal') return openInTerminal(dir, ':');

  const editor = EDITORS.find((e) => e.id === targetId);
  if (!editor) return false;
  if (editor.cli) {
    const resolved = resolveOnPath(editor.cli);
    if (resolved) return runDetached(resolved, [launchPathFor(resolved, dir)]);
  }
  if (editor.mac && macAppExists(editor.mac)) return runDetached('open', ['-a', pickInstalledMacApp(editor.mac), dir]);
  return false;
}

/** The path argument to hand a resolved binary: a Windows-suffixed name found through WSL
 *  interop needs the Windows-side path; a bare-name binary (native Linux, or a WSL-aware shim
 *  like VS Code's Remote-WSL `code`) takes the POSIX path unchanged. `wsl` defaults to the real
 *  environment; tests pass it explicitly so this needs no global platform stubbing. */
export function launchPathFor(resolvedBin: string, dir: string, wsl: boolean = isWsl()): string {
  if (wsl && /\.(com|exe)$/i.test(resolvedBin)) return translateToWindowsPath(dir);
  return dir;
}

/** Which of an editor's candidate .app names is actually installed — `macAppExists` already
 *  confirmed at least one is, this just picks it for the `open -a` argument. */
function pickInstalledMacApp(names: string | string[]): string {
  const candidates = Array.isArray(names) ? names : [names];
  return (
    candidates.find((name) =>
      [
        `/Applications/${name}.app`,
        join(homedir(), 'Applications', `${name}.app`),
        `/System/Applications/${name}.app`,
      ].some((p) => existsSync(p)),
    ) ?? candidates[0]!
  );
}

/** Spawn detached; success = no error within a short settle window (mirrors open-in-terminal). */
function runDetached(bin: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    refuseSpawnUnderTest(bin, args);
    let child;
    try {
      child = spawn(bin, args, { stdio: 'ignore', detached: true, env: stripInheritedEndpointEnv() });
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
