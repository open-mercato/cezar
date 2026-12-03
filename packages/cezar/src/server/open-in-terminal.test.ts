import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createLaunchScript, openInTerminal, refuseSpawnUnderTest, wslTerminalLaunchers } from './open-in-terminal.ts';

const spawnMock = vi.hoisted(() => vi.fn<(
  bin: string, args: string[], options: { env?: NodeJS.ProcessEnv; cwd?: string },
) => { once: (event: string, listener: () => void) => void; unref: () => void }>());
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawn: spawnMock,
}));

describe('wslTerminalLaunchers (#361 WSL support)', () => {
  it('tries Windows Terminal first, re-entering the distro through wsl.exe', () => {
    const [first] = wslTerminalLaunchers('/tmp/cez-term-abc/launch.sh', 'Ubuntu');
    expect(first).toEqual(['wt.exe', ['wsl.exe', '-d', 'Ubuntu', '--', '/tmp/cez-term-abc/launch.sh']]);
  });

  it('falls back to a classic console window, same wsl.exe re-entry', () => {
    const [, second] = wslTerminalLaunchers('/tmp/cez-term-abc/launch.sh', 'Ubuntu');
    expect(second).toEqual(['conhost.exe', ['wsl.exe', '-d', 'Ubuntu', '--', '/tmp/cez-term-abc/launch.sh']]);
  });

  // Regression guard for the BatBadBut class (CVE-2024-27980) that #459 fixed in the sibling
  // opener: an argument array does not save you when the binary itself is a shell, because libuv
  // leaves space-free arguments unquoted, so `distro` could carry a metacharacter into cmd.
  // Scoped to the WSL launchers on purpose — openInTerminal's native win32 branch still builds a
  // `cmd /c start` line, which this says nothing about.
  it('routes no WSL launcher through a shell', () => {
    for (const [bin] of wslTerminalLaunchers('/tmp/script.sh', 'Ubuntu')) {
      expect(bin).not.toMatch(/^(cmd|command|powershell|pwsh)(\.exe)?$/i);
    }
  });

  it('addresses the distro the launch actually runs in, not a hardcoded default', () => {
    const [first] = wslTerminalLaunchers('/tmp/script.sh', 'Debian');
    expect(first?.[1]).toContain('Debian');
  });
});

/**
 * #785: this opener used to `mkdtemp` a `cez-term-*` directory per launch and never
 * remove it. On a host whose `/tmp` is a tmpfs that never reboots, that litter is part
 * of what exhausts the directory the agents' output capture depends on — the failure
 * this issue is really about. Asserted on `createLaunchScript` rather than through
 * `openInTerminal`, so the test never spawns a real terminal emulator.
 */
describe('launch-script cleanup (#785)', () => {
  const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  /** Poll rather than sleep a fixed span: the cleanup is a real timer, and a
   *  loaded event loop (the full suite runs these files in parallel) makes any
   *  single "long enough" wait a coin toss. */
  const waitGone = async (path: string) => {
    for (let i = 0; i < 200 && existsSync(path); i += 1) await settle(10);
    return !existsSync(path);
  };

  it('writes a runnable script, then removes its directory', async () => {
    const scriptPath = createLaunchScript('/some/worktree', 'claude --resume abc', 5);
    expect(existsSync(scriptPath)).toBe(true);
    expect(readFileSync(scriptPath, 'utf8')).toContain('claude --resume abc');
    expect(dirname(scriptPath)).toMatch(/cez-term-/);

    expect(await waitGone(dirname(scriptPath))).toBe(true);
    expect(existsSync(scriptPath)).toBe(false);
  });

  it('survives long enough for a slow emulator to start', async () => {
    const scriptPath = createLaunchScript('/some/worktree', ':', 10_000);
    try {
      await settle(20);
      // Still there — the cleanup is a grace period, not a race with the launcher.
      expect(existsSync(scriptPath)).toBe(true);
    } finally {
      rmSync(dirname(scriptPath), { recursive: true, force: true });
    }
  });
});

describe('openInTerminal env (spec 2026-07-29-agent-profiles)', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform);
    vi.unstubAllEnvs();
    spawnMock.mockReset();
  });

  it.each([true, false])('strips endpoint credentials and preserves ordinary variables (managed Anthropic: %s)', async managed => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    vi.stubEnv('CEZ_ALLOW_TEST_SPAWN', '1');
    vi.stubEnv('Cezar_Endpoint_Api_Key', 'fixture-key');
    vi.stubEnv('CEZAR_ENDPOINT_URL', 'https://endpoint.example.invalid/v1');
    vi.stubEnv('Cezar_Managed_Anthropic_Key', managed ? '1' : undefined);
    vi.stubEnv('Anthropic_Auth_Token', 'fixture-anthropic-token');
    vi.stubEnv('TERM', 'fixture-term');
    spawnMock.mockReturnValue({ once: vi.fn(), unref: vi.fn() });

    await expect(openInTerminal('C:\\work', ':')).resolves.toBe(true);
    const [, , options] = spawnMock.mock.calls[0]!;
    const env = options.env ?? process.env;
    expect(env.TERM).toBe('fixture-term');
    const keys = Object.keys(env).map(name => name.toUpperCase());
    for (const key of ['CEZAR_ENDPOINT_API_KEY', 'CEZAR_ENDPOINT_URL', 'CEZAR_MANAGED_ANTHROPIC_KEY']) {
      expect(keys).not.toContain(key);
    }
    expect(keys.includes('ANTHROPIC_AUTH_TOKEN')).toBe(!managed);
  });

  it('pins the Windows system launchers and limits command resolution to absolute paths', async () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    vi.stubEnv('CEZ_ALLOW_TEST_SPAWN', '1');
    vi.stubEnv('SystemRoot', 'D:\\Windows');
    vi.stubEnv('ComSpec', 'C:\\fixture\\unexpected.exe');
    vi.stubEnv('PATHEXT', '.CMD');
    vi.stubEnv('PATH', 'relative;;C:\\Program Files\\Fixture;C:drive-relative;\\root-relative');
    vi.stubEnv('NODE_OPTIONS', 'fixture-options');
    vi.stubEnv('CEZAR_TERMINAL_HANDOFF_COMMAND', 'fixture-ambient-command');
    spawnMock.mockReturnValueOnce({ once: (_event, error) => error(), unref: vi.fn() });
    spawnMock.mockReturnValueOnce({ once: vi.fn(), unref: vi.fn() });

    await expect(openInTerminal('C:\\Program Files (x86)\\work', 'claude', { CLAUDE_CONFIG_DIR: 'C:\\profile' })).resolves.toBe(true);

    const [terminal, console] = spawnMock.mock.calls;
    const command = 'set "CLAUDE_CONFIG_DIR=C:\\profile" && claude';
    const cmd = 'D:\\Windows\\System32\\cmd.exe';
    const shellArgs = [cmd, '/d', '/v:off', '/K', '%CEZAR_TERMINAL_HANDOFF_COMMAND%'];
    expect(terminal?.slice(0, 2)).toEqual([
      'wt.exe', ['-d', 'C:\\Program Files (x86)\\work', ...shellArgs],
    ]);
    expect(console?.slice(0, 2)).toEqual([
      'D:\\Windows\\System32\\conhost.exe', shellArgs,
    ]);
    expect(terminal?.[2].cwd).toBe('D:\\Windows\\System32');
    expect(console?.[2].cwd).toBe('C:\\Program Files (x86)\\work');
    for (const [, , { env }] of spawnMock.mock.calls) {
      expect(env).toMatchObject({
        PATH: 'D:\\Windows\\System32;C:\\Program Files\\Fixture',
        ComSpec: cmd,
        PATHEXT: '.COM;.EXE;.BAT;.CMD',
        NoDefaultCurrentDirectoryInExePath: '1',
        CEZAR_TERMINAL_HANDOFF_COMMAND: `set "CEZAR_TERMINAL_HANDOFF_COMMAND=" & ${command}`,
      });
      expect(env).not.toHaveProperty('NODE_OPTIONS');
    }
  });

  it('uses the macOS system osascript independently of PATH', async () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
    vi.stubEnv('CEZ_ALLOW_TEST_SPAWN', '1');
    vi.stubEnv('PATH', '/fixture/bin');
    vi.stubEnv('DYLD_INSERT_LIBRARIES', '/fixture/loader.dylib');
    spawnMock.mockReturnValue({ once: vi.fn(), unref: vi.fn() });

    await expect(openInTerminal("/tmp/user's work", 'claude')).resolves.toBe(true);
    expect(spawnMock.mock.calls[0]![0]).toBe('/usr/bin/osascript');
    expect(spawnMock.mock.calls[0]![2].env).not.toHaveProperty('DYLD_INSERT_LIBRARIES');
  });

  it('keeps WSL interop and absolute PATH entries without shell startup variables', async () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
    vi.stubEnv('CEZ_ALLOW_TEST_SPAWN', '1');
    vi.stubEnv('PATH', 'relative::/fixture/bin:/mnt/c/Windows/System32');
    vi.stubEnv('WSL_DISTRO_NAME', 'Debian');
    vi.stubEnv('WSL_INTEROP', '/run/WSL/fixture_interop');
    vi.stubEnv('WSLENV', 'CEZAR_ENDPOINT_API_KEY/u');
    vi.stubEnv('BASH_ENV', '/fixture/shell-startup');
    vi.stubEnv('LD_PRELOAD', '/fixture/loader.so');
    vi.stubEnv('EDITOR', 'fixture-editor');
    vi.stubEnv('OPENROUTER_BASE_URL', 'https://fixture.invalid');
    spawnMock.mockReturnValue({ once: vi.fn(), unref: vi.fn() });

    try {
      await expect(openInTerminal('/tmp/work', 'claude')).resolves.toBe(true);
      const [bin, args, { env }] = spawnMock.mock.calls[0]!;
      expect(bin).toBe('wt.exe');
      expect(args.slice(0, -1)).toEqual(['wsl.exe', '-d', 'Debian', '--']);
      expect(readFileSync(args.at(-1)!, 'utf8')).toContain('claude\nexec bash');
      expect(env).toMatchObject({
        PATH: '/fixture/bin:/mnt/c/Windows/System32',
        WSL_INTEROP: '/run/WSL/fixture_interop',
        EDITOR: 'fixture-editor',
        OPENROUTER_BASE_URL: 'https://fixture.invalid',
      });
      for (const name of ['WSLENV', 'BASH_ENV', 'LD_PRELOAD']) expect(env).not.toHaveProperty(name);
    } finally {
      const script = spawnMock.mock.calls[0]?.[1].at(-1);
      if (script) rmSync(dirname(script), { recursive: true, force: true });
    }
  });

  it('refuses to launch anything when the account env cannot be embedded safely', async () => {
    // Fail CLOSED. Launching the bare command would open a terminal on a DIFFERENT account than
    // the user asked for, and nothing in the window would say so — worse than not opening one.
    // The refusal happens before any spawn, which is what makes this assertable without mocks.
    await expect(
      openInTerminal('/tmp', 'claude --resume abc', {
        CLAUDE_CONFIG_DIR: `/home/u${String.fromCharCode(10)}evil`,
      }),
    ).resolves.toBe(false);
  });
});

/**
 * CodeQL alert #18 — the native win32 branch hands `cwd` to `cmd /c start`, and libuv leaves a
 * space-free argument unquoted, so a worktree path carrying `&` used to reach a shell. The path
 * guard remains in place. The refusal returns before a launcher, and the #820 guard confirms
 * that a clean path reaches the launcher.
 */
describe('openInTerminal on win32 (BatBadBut, alert #18)', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const saved = process.env.CEZ_ALLOW_TEST_SPAWN;
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform);
    if (saved === undefined) delete process.env.CEZ_ALLOW_TEST_SPAWN;
    else process.env.CEZ_ALLOW_TEST_SPAWN = saved;
  });
  const onWindows = () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    delete process.env.CEZ_ALLOW_TEST_SPAWN;
  };

  it.each([
    String.raw`C:\dev\a&calc`,
    String.raw`C:\dev\a|calc`,
    String.raw`C:\dev\a^b`,
    String.raw`C:\dev\%COMSPEC%`,
    String.raw`C:\dev\a!b`,
  ])('refuses a worktree path cmd would interpret: %s', async (cwd) => {
    onWindows();
    await expect(openInTerminal(cwd, ':')).resolves.toBe(false);
  });

  it('still launches for an ordinary path, spaces and parentheses included', async () => {
    onWindows();
    await expect(openInTerminal(String.raw`C:\Program Files (x86)\dev\proj`, ':')).rejects.toThrow(/refusing to spawn/);
  });
});

/**
 * #820 — the backstop. A test that reaches a real launcher opens a window on the developer's
 * machine; the suite once left a Terminal sitting in a fixture directory it had already deleted.
 * The guard makes that omission impossible to commit, because it fails loudly instead of
 * succeeding quietly.
 */
describe('the spawn guard (#820)', () => {
  const saved = process.env.CEZ_ALLOW_TEST_SPAWN;
  afterEach(() => {
    if (saved === undefined) delete process.env.CEZ_ALLOW_TEST_SPAWN;
    else process.env.CEZ_ALLOW_TEST_SPAWN = saved;
  });

  it('refuses, naming the command and the seam to inject', () => {
    delete process.env.CEZ_ALLOW_TEST_SPAWN;
    expect(() => refuseSpawnUnderTest('osascript', ['-e', 'tell application "Terminal"']))
      .toThrow(/refusing to spawn a launcher from a test: osascript -e tell application "Terminal"/)
    expect(() => refuseSpawnUnderTest('osascript', [])).toThrow(/ServerDeps\.openTerminal/);
  });

  it('lets a file that has mocked child_process through, explicitly', () => {
    process.env.CEZ_ALLOW_TEST_SPAWN = '1';
    expect(() => refuseSpawnUnderTest('osascript', ['-e', 'x'])).not.toThrow();
  });

  it('never fires outside a test run', () => {
    delete process.env.CEZ_ALLOW_TEST_SPAWN;
    const vitest = process.env.VITEST;
    delete process.env.VITEST;
    try {
      expect(() => refuseSpawnUnderTest('osascript', ['-e', 'x'])).not.toThrow();
    } finally {
      if (vitest !== undefined) process.env.VITEST = vitest;
    }
  });

  it('stops openInTerminal before it can reach the OS', async () => {
    delete process.env.CEZ_ALLOW_TEST_SPAWN;
    // The exact call #820 reported: `openInApp('terminal', dir)` → `openInTerminal(dir, ':')`.
    await expect(openInTerminal('/tmp/some-account-folder', ':')).rejects.toThrow(/refusing to spawn/);
  });
});
