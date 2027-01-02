import { spawn as rawSpawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acquireHeavySlot } from '../workspace/heavy-slots.ts';
import { HEAVY_LIMIT_DEFAULT, HEAVY_SHIM_TOOLS, SHIM_MARKER, SHIM_MAX_WAIT_MS, ancestorPids, configuredHeavyLimit, ensureHeavyShims, heavyShimEnv, pruneEnvFiles, runHeavyCommand } from './heavy-shims.ts';

let root: string;
let shims: string;
let realBin: string;
let slots: string;

/** A fake real binary: prints its own name and args, so a test sees what ran. */
function stub(dir: string, name: string): void {
  writeFileSync(join(dir, name), `#!/bin/sh\necho "real ${name} $*"\n`);
  chmodSync(join(dir, name), 0o755);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'heavy-shims-'));
  shims = join(root, 'shims');
  realBin = join(root, 'real');
  slots = join(root, 'slots');
  mkdirSync(realBin);
  for (const tool of HEAVY_SHIM_TOOLS) stub(realBin, tool);
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const systemPath = '/usr/bin:/bin';

function shim(tool: string, args: string[], env: Record<string, string> = {}) {
  return spawnSync(join(shims, tool), args, {
    encoding: 'utf8',
    env: { PATH: `${shims}:${realBin}:${systemPath}`, ...env },
  });
}

function classify(tool: string, args: string[], env: Record<string, string> = {}): string {
  return shim(tool, args, { CEZ_HEAVY_SHIM_CLASSIFY: '1', ...env }).stdout.trim();
}

describe('heavy-run shim classification (spec 2026-12-04-machine-resource-caps)', () => {
  beforeEach(() => { ensureHeavyShims({ dir: shims, bin: join(root, 'missing.js') }); });

  const heavy: Array<[string, string[]]> = [
    ['npm', ['install']], ['npm', ['ci']], ['npm', ['i', 'left-pad']], ['npm', ['--prefix', 'pkg', 'install']],
    ['npm', ['test']], ['npm', ['t']], ['npm', ['run', 'build']], ['npm', ['run', 'typecheck']],
    ['npm', ['run', 'test:unit', '--', 'a.test.ts']], ['npm', ['-w', 'web', 'run', 'build']], ['npm', ['exec', 'vitest', 'run']],
    ['npx', ['vitest', 'run']], ['npx', ['-y', 'tsc', '--noEmit']], ['npx', ['playwright', 'test']],
    ['npx', ['@playwright/test@1.50.0', 'test']], ['npx', ['vite', 'build']], ['npx', ['turbo', 'run', 'build']],
    ['pnpm', ['install']], ['pnpm', ['add', 'zod']], ['pnpm', ['build']], ['pnpm', ['--filter', 'web', 'test']],
    ['pnpm', ['exec', 'jest']], ['pnpm', ['dlx', 'playwright', 'install', 'chromium']], ['pnpx', ['vitest']],
    ['yarn', []], ['yarn', ['install']], ['yarn', ['build']], ['yarn', ['workspace', 'web', 'test']], ['yarn', ['vitest', 'run']],
    ['bun', ['install']], ['bun', ['test']], ['bun', ['run', 'build']], ['bun', ['build', './src/index.ts']], ['bunx', ['tsc']],
    ['tsc', ['--noEmit']], ['tsc', []], ['vitest', ['run']], ['jest', []], ['playwright', ['test']],
  ];
  const light: Array<[string, string[]]> = [
    ['npm', []], ['npm', ['--version']], ['npm', ['view', 'react']], ['npm', ['ls']], ['npm', ['run', 'dev']], ['npm', ['start']],
    ['npm', ['run', 'test:watch']], ['npm', ['test', '--', '--watch']], ['npm', ['install', '--help']], ['npm', ['run', 'format']],
    ['npx', ['tsx', 'script.ts']], ['npx', ['prettier', '--check', '.']], ['npx', ['vite']], ['npx', ['vitest', '--ui']],
    ['npx', ['playwright', 'show-report']], ['npx', ['-c', 'npm test']], ['npx', ['cypress', 'open']],
    ['pnpm', []], ['pnpm', ['dev']], ['pnpm', ['run', 'serve']], ['yarn', ['start']], ['bun', ['run', 'dev']], ['bun', ['x', 'cowsay']],
    ['tsc', ['-w']], ['tsc', ['--version']], ['vitest', ['watch']], ['vitest', ['dev']], ['jest', ['--watchAll']], ['playwright', ['codegen']],
  ];

  it.each(heavy)('%s %j is heavy', (tool, args) => {
    expect(classify(tool, args)).toBe(`heavy ${join(realBin, tool)}`);
  });

  it.each(light)('%s %j is light', (tool, args) => {
    expect(classify(tool, args)).toBe(`light ${join(realBin, tool)}`);
  });

  it('passes everything straight through inside a slot holder or with the switch off', () => {
    expect(classify('npm', ['install'], { CEZ_HEAVY_HELD: '1' })).toMatch(/^light /);
    // The marker a `CEZ_*`-scrubbing script keeps (review finding 7).
    expect(classify('npm', ['install'], { CEZAR_HEAVY_HELD: '1' })).toMatch(/^light /);
    expect(classify('npm', ['install'], { CEZ_HEAVY_SHIMS: '0' })).toMatch(/^light /);
  });
});

describe('heavy-run shim execution', () => {
  it('resolves the real binary past its own dir and any other cezar shim dir', () => {
    ensureHeavyShims({ dir: shims, bin: join(root, 'missing.js') });
    const other = join(root, 'other-home-shims');
    ensureHeavyShims({ dir: other, bin: join(root, 'missing.js') });
    const result = spawnSync(join(shims, 'npm'), ['view', 'x'], {
      encoding: 'utf8',
      env: { PATH: `${shims}:${other}:${shims}:${realBin}:${systemPath}`, CEZ_HEAVY_SHIM_CLASSIFY: '1' },
    });
    expect(result.stdout.trim()).toBe(`light ${join(realBin, 'npm')}`);
  });

  it('execs a light command directly, args intact', () => {
    ensureHeavyShims({ dir: shims, bin: join(root, 'missing.js') });
    const result = shim('npm', ['view', 'a b', 'c']);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('real npm view a b c\n');
  });

  it('hands a heavy command to `cez heavy` with the resolved real binary', () => {
    const bin = join(root, 'cez.js');
    writeFileSync(bin, 'console.log(JSON.stringify(process.argv.slice(2)));\n');
    ensureHeavyShims({ dir: shims, bin });
    const result = spawnSync(join(shims, 'npm'), ['run', 'build'], {
      encoding: 'utf8',
      env: { PATH: `${shims}:${realBin}:${process.execPath.replace(/\/node$/, '')}:${systemPath}` },
    });
    expect(JSON.parse(result.stdout)).toEqual(['heavy', '--tool', 'npm', '--', join(realBin, 'npm'), 'run', 'build']);
  });

  it('prefers the light heavy-entry.js beside the cezar entrypoint', () => {
    const bin = join(root, 'index.js');
    writeFileSync(bin, 'console.log("full cli");\n');
    writeFileSync(join(root, 'heavy-entry.js'), 'console.log(JSON.stringify(process.argv.slice(2)));\n');
    ensureHeavyShims({ dir: shims, bin });
    const result = spawnSync(join(shims, 'vitest'), ['run'], {
      encoding: 'utf8',
      env: { PATH: `${shims}:${realBin}:${process.execPath.replace(/\/node$/, '')}:${systemPath}` },
    });
    expect(JSON.parse(result.stdout)).toEqual(['--tool', 'vitest', '--', join(realBin, 'vitest'), 'run']);
  });

  it('falls through to the real binary when the cezar entrypoint is gone or not built JS', () => {
    ensureHeavyShims({ dir: shims, bin: join(root, 'gone.js') });
    expect(shim('npm', ['install']).stdout).toBe('real npm install\n');
    const ts = join(root, 'index.ts');
    writeFileSync(ts, 'throw new Error("never run")');
    ensureHeavyShims({ dir: shims, bin: ts });
    expect(shim('npm', ['install'], { CEZ_BIN: ts }).stdout).toBe('real npm install\n');
  });

  it('answers command-not-found like the shell when no real binary exists', () => {
    ensureHeavyShims({ dir: shims, bin: join(root, 'missing.js') });
    const result = spawnSync(join(shims, 'vitest'), ['run'], { encoding: 'utf8', env: { PATH: `${shims}:${systemPath}` } });
    expect(result.status).toBe(127);
    expect(result.stderr).toContain('vitest: command not found');
  });

  it('a missing shim in the dir leaves the real binary next on PATH', () => {
    ensureHeavyShims({ dir: shims, bin: join(root, 'missing.js') });
    unlinkSync(join(shims, 'npm'));
    const result = spawnSync('/bin/sh', ['-c', 'npm view x'], { encoding: 'utf8', env: { PATH: `${shims}:${realBin}:${systemPath}` } });
    expect(result.stdout).toBe('real npm view x\n');
  });
});

describe('heavyShimEnv', () => {
  it('puts the shim dir first, once, and writes a per-run Claude env file', () => {
    const env = heavyShimEnv({ runId: 'run-1', dir: shims, env: { PATH: `/a:${shims}:/b` } });
    expect(env.PATH).toBe(`${shims}:/a:/b`);
    expect(existsSync(join(shims, SHIM_MARKER))).toBe(true);
    expect(readFileSync(env.CLAUDE_ENV_FILE!, 'utf8')).toContain(shims);
    const sourced = spawnSync('/bin/sh', ['-c', `PATH=/opt/brew:$PATH; . "${env.CLAUDE_ENV_FILE}"; echo "$PATH"`], { encoding: 'utf8', env: { PATH: `${shims}:/usr/bin:/bin` } });
    expect(sourced.stdout.trim().startsWith(`${shims}:/opt/brew`)).toBe(true);
  });

  it('keeps a user-set CLAUDE_ENV_FILE and is empty when switched off', () => {
    expect(heavyShimEnv({ runId: 'r', dir: shims, env: { PATH: '/a', CLAUDE_ENV_FILE: '/mine.sh' } }).CLAUDE_ENV_FILE).toBeUndefined();
    expect(heavyShimEnv({ dir: shims, env: { PATH: '/a', CEZ_HEAVY_SHIMS: '0' } })).toEqual({});
  });

  it('prunes per-run env files nobody has used for two weeks, and keeps a resumed run\'s file fresh', () => {
    const envDir = join(shims, '..', 'env');
    const live = heavyShimEnv({ runId: 'live', dir: shims, env: { PATH: '/a' } }).CLAUDE_ENV_FILE!;
    const old = join(envDir, 'gone.sh');
    writeFileSync(old, '');
    const month = new Date(Date.now() - 30 * 24 * 60 * 60_000);
    utimesSync(old, month, month);
    utimesSync(live, month, month);
    heavyShimEnv({ runId: 'live', dir: shims, env: { PATH: '/a' } });
    heavyShimEnv({ runId: 'new', dir: shims, env: { PATH: '/a' } });
    expect(readdirSync(envDir).sort()).toEqual(['live.sh', 'new.sh']);
    pruneEnvFiles(envDir, Date.now() + 15 * 24 * 60 * 60_000);
    expect(readdirSync(envDir)).toEqual([]);
  });

  it('leaves PATH alone when the shim dir cannot be written', () => {
    const file = join(root, 'a-file');
    writeFileSync(file, '');
    expect(ensureHeavyShims({ dir: join(file, 'bin') })).toBeUndefined();
    expect(heavyShimEnv({ dir: join(file, 'bin'), env: { PATH: '/a' } })).toEqual({});
  });
});

describe('runHeavyCommand (`cez heavy`)', () => {
  const quiet = { pollMs: 10, maxWaitMs: 5_000, dir: '' };
  const node = (code: string) => [process.execPath, '-e', code];

  it('holds a slot while the command runs and releases it after, passing the exit code through', async () => {
    const lines: string[] = [];
    const code = await runHeavyCommand(['--', ...node(`
      const fs = require('fs');
      if (process.env.CEZ_HEAVY_HELD !== '1' || process.env.CEZAR_HEAVY_HELD !== '1') process.exit(9);
      process.exit(fs.readdirSync(${JSON.stringify(slots)}).filter((f) => f.endsWith('.lock')).length === 1 ? 3 : 8);
    `)], { env: { PATH: process.env.PATH }, limit: 2, slot: { ...quiet, dir: slots }, stderr: (l) => lines.push(l) });
    expect(code).toBe(3);
    expect(readdirSync(slots)).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('a nested heavy command reuses the parent slot instead of waiting', async () => {
    mkdirSync(slots);
    writeFileSync(join(slots, 'slot-0.lock'), JSON.stringify({ pid: process.pid, token: 'parent', label: 'outer', startedAt: '' }));
    const started = Date.now();
    const code = await runHeavyCommand(['--', ...node('process.exit(0)')], {
      env: { PATH: process.env.PATH, CEZ_HEAVY_HELD: '1' }, limit: 1, slot: { ...quiet, dir: slots },
    });
    expect(code).toBe(0);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(readdirSync(slots)).toEqual(['slot-0.lock']);
  });

  it('a nested command whose script scrubbed CEZ_* keeps CEZAR_HEAVY_HELD and does not wait (finding 7)', async () => {
    mkdirSync(slots);
    writeFileSync(join(slots, 'slot-0.lock'), JSON.stringify({ pid: process.pid, token: 'parent', label: 'outer', startedAt: '', inherit: true }));
    const started = Date.now();
    const code = await runHeavyCommand(['--tool', 'npm', '--', ...node('process.exit(0)')], {
      env: { PATH: process.env.PATH, CEZAR_HEAVY_HELD: '1' }, limit: 1, slot: { ...quiet, dir: slots },
    });
    expect(code).toBe(0);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('a nested command with every marker scrubbed reuses a slot its ancestor holds (finding 7)', async () => {
    mkdirSync(slots);
    writeFileSync(join(slots, 'slot-0.lock'), JSON.stringify({ pid: process.pid, token: 'parent', label: 'outer', startedAt: '', inherit: true }));
    const lines: string[] = [];
    const started = Date.now();
    const code = await runHeavyCommand(['--tool', 'npm', '--', ...node('process.exit(0)')], {
      env: { PATH: process.env.PATH }, limit: 1, slot: { ...quiet, dir: slots }, stderr: (l) => lines.push(l),
      ancestors: () => new Set([4242, process.pid]),
    });
    expect(code).toBe(0);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(lines).toEqual([]);
    expect(readdirSync(slots)).toEqual(['slot-0.lock']);
  });

  it('still waits on an ancestor\'s slot that is not inheritable (the server\'s own check step)', async () => {
    mkdirSync(slots);
    writeFileSync(join(slots, 'slot-0.lock'), JSON.stringify({ pid: process.pid, token: 'server', label: 'check', startedAt: '' }));
    const lines: string[] = [];
    const code = await runHeavyCommand(['--tool', 'npm', '--', ...node('process.exit(0)')], {
      env: { PATH: process.env.PATH }, limit: 1, slot: { dir: slots, pollMs: 10, maxWaitMs: 50 }, stderr: (l) => lines.push(l),
      ancestors: () => new Set([process.pid]),
    });
    expect(code).toBe(0);
    expect(lines[0]).toMatch(/^cezar: waiting for a heavy-run slot/);
  });

  it('a command under a check step\'s child with a fully scrubbed env passes through; an agent still waits (#2657 nit 4)', async () => {
    const check = await acquireHeavySlot({ dir: slots, limit: 1, label: 'run check' });
    const child = rawSpawn('/bin/sh', ['-c', 'sleep 5'], { stdio: 'ignore' });
    try {
      check.markInheritable(child.pid!);
      await new Promise((r) => setTimeout(r, 50));
      const lines: string[] = [];
      const started = Date.now();
      // A grandchild of the check child: its real ancestry, with no marker env at all.
      expect(await runHeavyCommand(['--tool', 'npm', '--', ...node('process.exit(0)')], {
        env: { PATH: process.env.PATH }, limit: 1, slot: { dir: slots, pollMs: 10, maxWaitMs: 5_000 }, stderr: (l) => lines.push(l),
        ancestors: () => new Set([4242, ...ancestorPids(child.pid)]),
      })).toBe(0);
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(lines).toEqual([]);
      // An agent descends from the server (the holder), not from the check child: it waits.
      const agent: string[] = [];
      expect(await runHeavyCommand(['--tool', 'npm', '--', ...node('process.exit(0)')], {
        env: { PATH: process.env.PATH }, limit: 1, slot: { dir: slots, pollMs: 10, maxWaitMs: 50 }, stderr: (l) => agent.push(l),
        ancestors: () => ancestorPids(),
      })).toBe(0);
      expect(agent[0]).toMatch(/^cezar: waiting for a heavy-run slot/);
    } finally {
      child.kill('SIGKILL');
      check.release();
    }
  });

  it('`bash -lc \'env -i npm test\'` execs down to the entry under the check child\'s own pid: that passes too', async () => {
    const check = await acquireHeavySlot({ dir: slots, limit: 1, label: 'run check' });
    try {
      check.markInheritable(process.pid);
      const started = Date.now();
      expect(await runHeavyCommand(['--tool', 'npm', '--', ...node('process.exit(0)')], {
        env: { PATH: process.env.PATH }, limit: 1, slot: { dir: slots, pollMs: 10, maxWaitMs: 5_000 }, stderr: () => undefined,
        ancestors: () => new Set([4242]),
      })).toBe(0);
      expect(Date.now() - started).toBeLessThan(2_000);
    } finally {
      check.release();
    }
  });

  it('a shim gives up waiting after SHIM_MAX_WAIT_MS, saying so at once; an explicit `cez heavy` waits longer (finding 6)', async () => {
    expect(SHIM_MAX_WAIT_MS).toBeLessThan(120_000);
    mkdirSync(slots);
    writeFileSync(join(slots, 'slot-0.lock'), JSON.stringify({ pid: process.pid, token: 'other', label: 'busy', startedAt: '' }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    try {
      const shimLines: string[] = [];
      const explicitLines: string[] = [];
      let shimDone = false;
      let explicitDone = false;
      const viaShim = runHeavyCommand(['--tool', 'npm', '--', ...node('process.exit(0)')], {
        env: { PATH: process.env.PATH }, limit: 1, slot: { dir: slots }, stderr: (l) => shimLines.push(l),
      }).then((code) => { shimDone = true; return code; });
      const explicit = runHeavyCommand(['test', '--', ...node('process.exit(0)')], {
        env: { PATH: process.env.PATH }, limit: 1, slot: { dir: slots }, stderr: (l) => explicitLines.push(l),
      }).then((code) => { explicitDone = true; return code; });
      await vi.advanceTimersByTimeAsync(0);
      expect(shimLines[0]).toBe('cezar: waiting for a heavy-run slot (1 in use, 1 at a time on this machine; running anyway after 90s)');
      await vi.advanceTimersByTimeAsync(SHIM_MAX_WAIT_MS - 2_000);
      expect(shimDone).toBe(false);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await viaShim).toBe(0);
      expect(shimLines[1]).toContain('running anyway');
      expect(explicitDone).toBe(false);
      expect(explicitLines).toHaveLength(1);
      unlinkSync(join(slots, 'slot-0.lock'));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await explicit).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says it is waiting, then runs anyway when no slot frees up in time', async () => {
    mkdirSync(slots);
    writeFileSync(join(slots, 'slot-0.lock'), JSON.stringify({ pid: process.pid, token: 'other', label: 'busy', startedAt: '' }));
    const lines: string[] = [];
    const code = await runHeavyCommand(['test', '--', ...node('process.exit(0)')], {
      env: { PATH: process.env.PATH }, limit: 1, slot: { dir: slots, pollMs: 10, maxWaitMs: 50 }, stderr: (l) => lines.push(l),
    });
    expect(code).toBe(0);
    expect(lines[0]).toBe('cezar: waiting for a heavy-run slot (1 in use, 1 at a time on this machine)');
    expect(lines[1]).toContain('running anyway');
  });

  it('never hands argv to a shell itself: a caller wanting one says `sh -c` (CodeQL indirect injection)', async () => {
    const opts = { env: { PATH: process.env.PATH }, limit: 1, slot: { ...quiet, dir: slots } };
    expect(await runHeavyCommand(['test', '--', 'sh', '-c', 'exit 4'], opts)).toBe(4);
    // One string with spaces is a program name, not shell source: nothing by that name runs.
    expect(await runHeavyCommand(['test', '--', 'exit 4'], opts)).not.toBe(4);
  });

  it('forwards SIGTERM to the command and releases the slot when it dies of it', async () => {
    const pending = runHeavyCommand(['--', ...node('setInterval(() => {}, 1000)')], {
      env: { PATH: process.env.PATH }, limit: 1, slot: { ...quiet, dir: slots },
    });
    for (let i = 0; i < 100 && !(existsSync(slots) && readdirSync(slots).some((f) => f.endsWith('.lock'))); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 100));
    process.emit('SIGTERM', 'SIGTERM');
    expect(await pending).toBe(143);
    expect(readdirSync(slots)).toEqual([]);
  });

  it('reports a command that cannot start and frees the slot', async () => {
    const lines: string[] = [];
    const code = await runHeavyCommand(['--', join(root, 'no-such-binary')], {
      env: { PATH: process.env.PATH }, limit: 1, slot: { ...quiet, dir: slots }, stderr: (l) => lines.push(l),
    });
    expect(code).toBe(127);
    expect(readdirSync(slots)).toEqual([]);
  });

  it('prints usage without a command', async () => {
    const lines: string[] = [];
    expect(await runHeavyCommand(['--'], { stderr: (l) => lines.push(l) })).toBe(2);
    expect(lines[0]).toMatch(/^usage: cez heavy/);
  });
});

describe('the light entry\'s own inputs', () => {
  it('reads resources.maxHeavyRuns from config.json with the schema\'s default and bounds', () => {
    // The light entry cannot import config.ts (zod graph), so pin the copy against its source.
    const source = readFileSync(join(import.meta.dirname, '../workspace/config.ts'), 'utf8');
    const DEFAULT_MAX_HEAVY_RUNS = Number(/DEFAULT_MAX_HEAVY_RUNS = (\d+)/.exec(source)?.[1]);
    expect(HEAVY_LIMIT_DEFAULT).toBe(DEFAULT_MAX_HEAVY_RUNS);
    expect(source).toMatch(/maxHeavyRuns: z\.number\(\)\.int\(\)\.min\(1\)\.max\(16\)/);
    const home = join(root, 'home');
    mkdirSync(home);
    expect(configuredHeavyLimit({ CEZ_HOME: home })).toBe(DEFAULT_MAX_HEAVY_RUNS);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ resources: { maxHeavyRuns: 5 } }));
    expect(configuredHeavyLimit({ CEZ_HOME: home })).toBe(5);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ resources: { maxHeavyRuns: 99 } }));
    expect(configuredHeavyLimit({ CEZ_HOME: home })).toBe(DEFAULT_MAX_HEAVY_RUNS);
    writeFileSync(join(home, 'config.json'), '{not json');
    expect(configuredHeavyLimit({ CEZ_HOME: home })).toBe(DEFAULT_MAX_HEAVY_RUNS);
  });

  it('walks the real process tree up to this process', async () => {
    const child = rawSpawn('/bin/sh', ['-c', 'sleep 5'], { stdio: 'ignore' });
    try {
      await new Promise((r) => setTimeout(r, 50));
      expect(ancestorPids(child.pid).has(process.pid)).toBe(true);
      expect(ancestorPids().has(process.pid)).toBe(false);
    } finally {
      child.kill('SIGKILL');
    }
  });
});
