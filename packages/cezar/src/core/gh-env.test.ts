import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { GH_NO_SESSION_BUS, ghBin, ghCommand, ghEnv } from './gh-env.ts';

/** On Linux a `gh` call with no session bus address had `dbus-launch` start a bus that nothing
 *  stopped — one daemon per call, every five minutes, until the user's inotify instances were gone
 *  and no file watcher could start (cli/cli#7582). */
describe('ghEnv', () => {
  it('names a bus nothing listens on when Linux has no session bus address', () => {
    const env = ghEnv({ PATH: '/usr/bin', HOME: '/home/me' }, 'linux');
    expect(env.DBUS_SESSION_BUS_ADDRESS).toBe(GH_NO_SESSION_BUS);
    expect(env.PATH).toBe('/usr/bin');
  });

  it('keeps a session bus the environment already names', () => {
    const base = { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' };
    expect(ghEnv(base, 'linux')).toBe(base);
  });

  it('is the identity off Linux — gh reads the keychain there without D-Bus', () => {
    const base = { PATH: '/usr/bin' };
    expect(ghEnv(base, 'darwin')).toBe(base);
    expect(ghEnv(base, 'win32')).toBe(base);
  });

  it('does not write into the environment it was given', () => {
    const base: NodeJS.ProcessEnv = { PATH: '/usr/bin' };
    ghEnv(base, 'linux');
    expect(base.DBUS_SESSION_BUS_ADDRESS).toBeUndefined();
  });
});

describe('ghBin', () => {
  it.each([undefined, '', '   '])('is gh from PATH when CEZ_GH_BIN is %j', (value) => {
    expect(ghBin({ CEZ_GH_BIN: value })).toBe('gh');
  });

  it('is the configured binary, trimmed', () => {
    expect(ghBin({ CEZ_GH_BIN: ' /opt/bin/gh-app ' })).toBe(resolve('/opt/bin/gh-app'));
    expect(ghBin({ CEZ_GH_BIN: 'gh-app' })).toBe('gh-app');
  });

  it('resolves a relative path against cezar, never the repository a call runs in', () => {
    expect(ghBin({ CEZ_GH_BIN: './tools/gh' })).toBe(resolve('tools/gh'));
  });
});

describe('ghCommand', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cez-gh-bin-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name: string, text: string) => {
    const path = join(dir, name);
    writeFileSync(path, text);
    return path;
  };
  const command = (bin: string | undefined, platform: NodeJS.Platform = 'win32') =>
    ghCommand(['pr', 'list'], { CEZ_GH_BIN: bin }, platform);

  it('leaves the default call untouched, on Windows too', () => {
    expect(command(undefined, 'linux')).toEqual(['gh', ['pr', 'list']]);
    expect(command(undefined, 'win32')).toEqual(['gh', ['pr', 'list']]);
  });

  it('runs a native .exe directly', () => {
    const exe = file('gh-app.exe', '');
    expect(command(exe)).toEqual([exe, ['pr', 'list']]);
  });

  it('runs a .js with node on Windows and as itself elsewhere', () => {
    const script = file('gh-app.js', '');
    expect(command(script)).toEqual([process.execPath, [script, 'pr', 'list']]);
    expect(command(script, 'linux')).toEqual([script, ['pr', 'list']]);
  });

  it('unwraps an npm-style .cmd shim', () => {
    const script = file('shim-target.js', '');
    const shim = file('gh-npm.cmd', '@ECHO off\r\nnode "%dp0%\\shim-target.js" %*\r\n');
    expect(command(shim)).toEqual([process.execPath, [script, 'pr', 'list']]);
  });

  it.each(['gh.cmd', 'gh.bat', 'gh.ps1'])('refuses a hand-written %s with a message naming the fix', (name) => {
    const wrapper = file(name, '@echo off\r\nreal-gh.exe %*\r\n');
    const [program, argv] = command(wrapper);
    expect(program).toBe(process.execPath);
    expect(argv).not.toContain('pr');
    let stderr = '';
    try {
      execFileSync(program, argv, { stdio: 'pipe' });
    } catch (error) {
      stderr = String((error as { stderr: Buffer }).stderr);
    }
    expect(stderr).toContain(`CEZ_GH_BIN=${wrapper}`);
    expect(stderr).toContain('.exe');
  });
});

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.includes('.testkit.') ? [path] : [];
  });
}

/** A `gh` spawned anywhere in the service: `exec('gh', …)`, `execFile('gh', …)`, `spawn('gh', …)`,
 *  a poller's `run('gh', …)`, `execTool(…, 'gh', …)`, or a runner typed to take `'gh' | 'git'`. */
const GH_SPAWN = /\bghCommand\(|\b(?:exec|execFile|execFileAsync|spawn|run)\(\s*'gh'|execTool\([^)]*'gh'|'git' \| 'gh'|'gh' \| 'git'/s;
const IMPORTS_HELPER = /from '(?:\.\.\/)*(?:\.\/)?(?:core\/)?gh-env\.ts'/;
/** The shared project runner applies `ghEnv` to every command it spawns (`create-project.ts`,
 *  which this guard checks itself), so a file whose `gh` calls go through it is covered too. */
const USES_SHARED_RUNNER = /import \{[^}]*\bspawnCommandRunner\b[^}]*\} from '(?:\.\.?\/)+(?:server\/)?create-project\.ts'/;

describe('every gh call site runs with ghEnv', () => {
  it('imports the helper in each file that spawns gh', () => {
    const offenders = sourceFiles(SRC)
      .map((path) => [path.slice(SRC.length + 1), readFileSync(path, 'utf8')] as const)
      .filter(([name, text]) => name !== 'core/gh-env.ts' && GH_SPAWN.test(text) && !IMPORTS_HELPER.test(text) && !USES_SHARED_RUNNER.test(text))
      .map(([name]) => name);
    expect(offenders).toEqual([]);
  });
});

/** A call whose first argument is the literal `gh`, and the two helpers that take it later. */
const LITERAL_GH_FIRST = /([\w$.]+)\s*\(\s*(['"])gh\2/g;
const LITERAL_GH_LATER = /\b(execTool|verifyCommand)\((?:[^()]|\([^()]*\))*?(['"])gh\2/gs;
/** Call sites that pass `gh` as a NAME to a runner; that runner swaps it for `ghCommand()` (#2842). */
const NAMED_RUNNERS: Record<string, { callee: string; runner: string }> = {
  'automations/github-poller.ts': { callee: 'this.run', runner: 'automations/github-poller.ts' },
  'automations/pr-head.ts': { callee: 'exec', runner: 'automations/pr-head.ts' },
  'impact/evidence.ts': { callee: 'command', runner: 'impact/evidence.ts' },
  'server/create-project.ts': { callee: 'exec', runner: 'server/create-project.ts' },
  'server/publish-github.ts': { callee: 'exec', runner: 'server/create-project.ts' },
  'server/forge/github.ts': { callee: 'execTool', runner: 'server/forge/github.ts' },
  'workflows/pr-checkout.ts': { callee: 'run', runner: 'workflows/pr-checkout.ts' },
};

describe('every gh call site runs ghBin (#2842)', () => {
  it('spawns no literal gh outside the named runners', () => {
    const offenders = sourceFiles(SRC).flatMap((path) => {
      const name = path.slice(SRC.length + 1).replaceAll('\\', '/');
      const text = readFileSync(path, 'utf8');
      return [...text.matchAll(LITERAL_GH_FIRST), ...text.matchAll(LITERAL_GH_LATER)]
        .filter((match) => NAMED_RUNNERS[name]?.callee !== match[1])
        .map((match) => `${name}:${text.slice(0, match.index).split('\n').length} ${match[1]}('gh') — use ghCommand()`);
    });
    expect(offenders).toEqual([]);
  });

  it.each([...new Set(Object.values(NAMED_RUNNERS).map(({ runner }) => runner))])('%s resolves gh through ghCommand', (runner) => {
    expect(readFileSync(join(SRC, runner), 'utf8')).toMatch(/=== 'gh' \? ghCommand\(args\)/);
  });
});
