import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installFromLocal, installFromRegistry, type InstallOptions, npmCacheUnwritable, npmFallbackCache, npmVersionNotFound, REGISTRY_RETRY_DELAYS_MS, runNpm } from './installer.ts';
import { ensurePathHook } from './launcher.ts';
import { listInstalled, readManifest, versionDir, versionEntry, versionsDir } from './layout.ts';
import { SelfUpdateService } from './service.ts';

/**
 * The install path is the one that changes the user's machine, so its promises are pinned with
 * an npm that touches no network: a stub that does what `npm install --prefix` would have done
 * to the staging directory — or fails half way.
 */
describe('installing into the managed layout', () => {
  let home: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-installer-'));
    env = { ...process.env, CEZ_HOME: home, HOME: home };
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const writeNpmFixture = (dir: string) => {
    const script = join(dir, 'npm fixture.cjs');
    writeFileSync(script, `
      console.log(JSON.stringify({
        args: process.argv.slice(2),
        hasManagedKey: process.env.CEZAR_ENDPOINT_API_KEY !== undefined,
      }));
    `);
    return script;
  };

  it.runIf(process.platform === 'win32')('passes literal update arguments through a batch-only npm.cmd on PATH', async () => {
    const bin = join(home, 'npm fixture bin');
    mkdirSync(bin);
    writeNpmFixture(bin);
    writeFileSync(join(bin, 'npm.cmd'), '@ECHO off\r\n"%CEZ_FIXTURE_NPM_NODE%" "%~dp0npm fixture.cjs" %*\r\n');
    const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
    vi.stubEnv(pathKey, bin);
    vi.stubEnv('CEZ_FIXTURE_NPM_NODE', process.execPath);
    vi.stubEnv('CEZAR_ENDPOINT_API_KEY', 'fixture-parent');
    vi.stubEnv('npm_execpath', undefined);
    try {
      const args = ['install', '--prefix', join(home, 'A & B %PATH%!(^test)'), `${home}\\`, ''];
      const lines: string[] = [];
      await runNpm(args, home, (line) => lines.push(line));
      expect(lines.map((line) => JSON.parse(line))).toEqual([{ args, hasManagedKey: false }]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.runIf(process.platform === 'win32')('passes literal update arguments to a native-only npm.exe on PATH', async () => {
    const bin = join(home, 'npm fixture;bin');
    mkdirSync(bin);
    copyFileSync(process.execPath, join(bin, 'npm.exe'));
    const script = writeNpmFixture(home);
    const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
    vi.stubEnv(pathKey, `"${bin}"`);
    vi.stubEnv('CEZAR_ENDPOINT_API_KEY', 'fixture-parent');
    vi.stubEnv('npm_execpath', undefined);
    try {
      const args = ['install', '--prefix', join(home, 'A & B %PATH%!(^test)'), `${home}\\`, 'quoted "value"', ''];
      const lines: string[] = [];
      await runNpm([script, ...args], home, (line) => lines.push(line));
      expect(lines.map((line) => JSON.parse(line))).toEqual([{ args, hasManagedKey: false }]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('uses npm_execpath directly with a filtered environment', async () => {
    vi.stubEnv('npm_execpath', writeNpmFixture(home));
    vi.stubEnv('CEZAR_ENDPOINT_API_KEY', 'fixture-parent');
    try {
      const args = ['install', 'quoted "value"', ''];
      const lines: string[] = [];
      await runNpm(args, home, (line) => lines.push(line));
      expect(lines.map((line) => JSON.parse(line))).toEqual([{ args, hasManagedKey: false }]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  /** What a successful `npm install --prefix <staging>` leaves behind. */
  const npmThatInstalls = (marker = 'v1'): NonNullable<InstallOptions['runNpm']> => async (args) => {
    const staging = args[args.indexOf('--prefix') + 1] ?? '';
    const dist = join(staging, 'node_modules', '@open-mercato', 'cezar', 'dist');
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, 'index.js'), `// ${marker}\n`);
  };
  const staged = () => (existsSync(versionsDir(env)) ? readdirSync(versionsDir(env)).filter((name) => name.startsWith('.staging-')) : []);

  it('moves a finished install into place, writes its manifest and leaves no staging behind', async () => {
    const seen: string[][] = [];
    const result = await installFromRegistry('0.12.1', {
      env,
      runNpm: async (args, cwd, onLog) => {
        seen.push(args);
        // While npm runs, the version is NOT there yet — only the staging directory is.
        expect(existsSync(versionDir('0.12.1', env))).toBe(false);
        expect(staged()).toHaveLength(1);
        await npmThatInstalls()(args, cwd, onLog);
      },
    });
    expect(result).toEqual({ id: '0.12.1', version: '0.12.1', entry: versionEntry('0.12.1', env) });
    expect(seen[0]?.at(-1)).toBe('@open-mercato/cezar@0.12.1');
    expect(existsSync(versionEntry('0.12.1', env))).toBe(true);
    expect(readManifest('0.12.1', env)).toMatchObject({ version: '0.12.1', source: 'registry' });
    expect(staged()).toEqual([]);
    expect(listInstalled(env).map((entry) => entry.id)).toEqual(['0.12.1']);
  });

  it('leaves nothing behind when npm fails', async () => {
    await expect(
      installFromRegistry('0.12.1', {
        env,
        runNpm: async () => {
          throw new Error('npm install failed (exit 1): ETARGET');
        },
      }),
    ).rejects.toThrow('ETARGET');
    expect(staged()).toEqual([]);
    expect(existsSync(versionDir('0.12.1', env))).toBe(false);
    expect(listInstalled(env)).toEqual([]);
  });

  // telemetry 7a3f659a: a root-owned ~/.npm failed every install.
  const rootOwnedCache = [
    'npm error code EACCES',
    'npm error syscall mkdir',
    'npm error path /Users/ann/.npm/_cacache/index-v5/57/89',
    'npm error Your cache folder contains root-owned files, due to a bug in previous versions of npm which has since been addressed.',
  ];

  it('retries with a cache cezar owns when npm cannot write its own', async () => {
    const seen: string[][] = [];
    await installFromRegistry('0.12.1', {
      env,
      runNpm: async (args, cwd, onLog) => {
        seen.push(args);
        if (!args.includes('--cache')) {
          rootOwnedCache.forEach((line) => onLog?.(line));
          throw new Error('npm install failed (exit 1)');
        }
        await npmThatInstalls()(args, cwd, onLog);
      },
    });
    expect(seen).toHaveLength(2);
    expect(seen[1]?.[seen[1].indexOf('--cache') + 1]).toBe(npmFallbackCache(env));
    expect(seen[1]?.at(-1)).toBe('@open-mercato/cezar@0.12.1');
    expect(existsSync(versionEntry('0.12.1', env))).toBe(true);
    expect(staged()).toEqual([]);
  });

  it('starts a retry from an empty staging directory', async () => {
    let attempt = 0;
    await installFromRegistry('0.12.1', {
      env,
      runNpm: async (args, cwd, onLog) => {
        attempt += 1;
        const staging = args[args.indexOf('--prefix') + 1] ?? '';
        if (attempt === 1) {
          mkdirSync(join(staging, 'node_modules', 'half-written'), { recursive: true });
          rootOwnedCache.forEach((line) => onLog?.(line));
          throw new Error('npm install failed (exit 1)');
        }
        // The async delete finished before the directory was re-created and npm ran again.
        expect(readdirSync(staging)).toEqual([]);
        await npmThatInstalls()(args, cwd, onLog);
      },
    });
    expect(existsSync(join(versionDir('0.12.1', env), 'node_modules', 'half-written'))).toBe(false);
    expect(existsSync(versionEntry('0.12.1', env))).toBe(true);
  });

  it('replaces a stale incomplete install of the same id wholesale', async () => {
    mkdirSync(join(versionDir('0.12.1', env), 'node_modules', 'stale-dep'), { recursive: true });
    await installFromRegistry('0.12.1', { env, runNpm: npmThatInstalls('fresh') });
    expect(existsSync(join(versionDir('0.12.1', env), 'node_modules', 'stale-dep'))).toBe(false);
    expect(readFileSync(versionEntry('0.12.1', env), 'utf8')).toContain('fresh');
    expect(staged()).toEqual([]);
  });

  it('a local reinstall replaces the previous local build and removes its pack directory', async () => {
    const pkgRoot = join(home, 'pkg');
    mkdirSync(pkgRoot);
    writeFileSync(join(pkgRoot, 'package.json'), JSON.stringify({ name: '@open-mercato/cezar', version: '0.12.1' }));
    const packDirs: string[] = [];
    const runNpm: InstallOptions['runNpm'] = async (args, cwd, onLog) => {
      if (args[0] === 'pack') {
        const dest = args[args.indexOf('--pack-destination') + 1] ?? '';
        packDirs.push(dest);
        writeFileSync(join(dest, 'cezar-0.12.1.tgz'), 'tarball');
        return;
      }
      await npmThatInstalls('local')(args, cwd, onLog);
    };
    const first = await installFromLocal(pkgRoot, { env, runNpm });
    writeFileSync(join(versionDir(first.id, env), 'leftover.txt'), 'old build');
    const second = await installFromLocal(pkgRoot, { env, runNpm });
    expect(second.id).toBe(first.id);
    expect(existsSync(join(versionDir(first.id, env), 'leftover.txt'))).toBe(false);
    expect(existsSync(versionEntry(first.id, env))).toBe(true);
    expect(packDirs).toHaveLength(2);
    for (const dir of packDirs) expect(existsSync(dir)).toBe(false);
  });

  it('does not retry an npm failure that is neither its cache nor a missing version', async () => {
    let runs = 0;
    await expect(
      installFromRegistry('0.12.1', {
        env,
        sleep: async () => {},
        runNpm: async (_args, _cwd, onLog) => {
          runs += 1;
          onLog?.('npm error code ERESOLVE');
          throw new Error('npm install failed (exit 1): ERESOLVE');
        },
      }),
    ).rejects.toThrow('ERESOLVE');
    expect(runs).toBe(1);
  });

  // A nightly the cockpit already offers can still be missing from npm's view of the registry.
  const notYetVisible = [
    'npm error code ETARGET',
    'npm error notarget No matching version found for @open-mercato/cezar@0.21.0-nightly.20261116.115.',
  ];

  it('retries a version npm cannot see yet, with backoff and a revalidated packument', async () => {
    const seen: string[][] = [];
    const waits: number[] = [];
    const log: string[] = [];
    await installFromRegistry('0.12.1', {
      env,
      onLog: (line) => log.push(line),
      sleep: async (ms) => {
        waits.push(ms);
      },
      runNpm: async (args, cwd, onLog) => {
        seen.push(args);
        // Each attempt starts from an empty staging directory.
        expect(readdirSync(cwd)).toEqual([]);
        if (seen.length < 3) {
          notYetVisible.forEach((line) => onLog?.(line));
          throw new Error('npm install failed (exit 1)');
        }
        await npmThatInstalls()(args, cwd, onLog);
      },
    });
    expect(seen).toHaveLength(3);
    expect(waits).toEqual(REGISTRY_RETRY_DELAYS_MS.slice(0, 2));
    expect(seen[0]).not.toContain('--prefer-online');
    expect(seen[1]).toContain('--prefer-online');
    expect(seen[2]?.filter((arg) => arg === '--prefer-online')).toHaveLength(1);
    expect(seen[2]?.at(-1)).toBe('@open-mercato/cezar@0.12.1');
    expect(log.some((line) => line.includes(`retry 1 of ${REGISTRY_RETRY_DELAYS_MS.length}`))).toBe(true);
    expect(existsSync(versionEntry('0.12.1', env))).toBe(true);
    expect(staged()).toEqual([]);
  });

  it('gives up after a bounded number of retries with a message that says what to do', async () => {
    let runs = 0;
    const waits: number[] = [];
    await expect(
      installFromRegistry('0.12.1', {
        env,
        sleep: async (ms) => {
          waits.push(ms);
        },
        runNpm: async (_args, _cwd, onLog) => {
          runs += 1;
          notYetVisible.forEach((line) => onLog?.(line));
          throw new Error('npm install failed (exit 1)');
        },
      }),
    ).rejects.toThrow(/@open-mercato\/cezar@0\.12\.1 is not visible on npm's registry yet.*try again in a few minutes/);
    expect(runs).toBe(REGISTRY_RETRY_DELAYS_MS.length + 1);
    expect(waits).toEqual([...REGISTRY_RETRY_DELAYS_MS]);
    expect(staged()).toEqual([]);
    expect(existsSync(versionDir('0.12.1', env))).toBe(false);
  });

  it('falls back to its own cache and still retries a version npm cannot see yet', async () => {
    const seen: string[][] = [];
    await installFromRegistry('0.12.1', {
      env,
      sleep: async () => {},
      runNpm: async (args, cwd, onLog) => {
        seen.push(args);
        if (seen.length === 1) {
          rootOwnedCache.forEach((line) => onLog?.(line));
          throw new Error('npm install failed (exit 1)');
        }
        if (seen.length === 2) {
          notYetVisible.forEach((line) => onLog?.(line));
          throw new Error('npm install failed (exit 1)');
        }
        await npmThatInstalls()(args, cwd, onLog);
      },
    });
    expect(seen).toHaveLength(3);
    expect(seen[2]).toContain('--cache');
    expect(seen[2]).toContain('--prefer-online');
    expect(existsSync(versionEntry('0.12.1', env))).toBe(true);
  });

  it('recognizes only missing-version failures as not yet visible', () => {
    expect(npmVersionNotFound(notYetVisible)).toBe(true);
    expect(npmVersionNotFound(['npm ERR! code E404', 'npm ERR! 404 Not Found - GET https://registry.npmjs.org/@open-mercato%2fcezar'])).toBe(true);
    expect(npmVersionNotFound([])).toBe(false);
    expect(npmVersionNotFound(['npm error code ETIMEDOUT'])).toBe(false);
    expect(npmVersionNotFound(rootOwnedCache)).toBe(false);
  });

  it('recognizes only permission failures inside npm cache folders', () => {
    expect(npmCacheUnwritable(rootOwnedCache)).toBe(true);
    expect(npmCacheUnwritable(['npm ERR! code EPERM', 'npm ERR! path C:\\Users\\ann\\AppData\\Local\\npm-cache\\_cacache\\tmp'])).toBe(true);
    expect(npmCacheUnwritable([])).toBe(false);
    expect(npmCacheUnwritable(['npm error code EACCES', 'npm error path /Users/ann/.cezar/versions/.staging-1'])).toBe(false);
    expect(npmCacheUnwritable(['npm error code ETIMEDOUT', 'npm error path /Users/ann/.npm/_cacache/tmp'])).toBe(false);
  });

  it('refuses an install whose entry file never appeared', async () => {
    await expect(installFromRegistry('0.12.1', { env, runNpm: async () => {} })).rejects.toThrow('entry file is missing');
    expect(staged()).toEqual([]);
    expect(existsSync(versionDir('0.12.1', env))).toBe(false);
  });

  it('answers an already installed version without running npm', async () => {
    await installFromRegistry('0.12.1', { env, runNpm: npmThatInstalls('first') });
    let ran = false;
    await installFromRegistry('0.12.1', {
      env,
      runNpm: async () => {
        ran = true;
      },
    });
    expect(ran).toBe(false);
    expect(readFileSync(versionEntry('0.12.1', env), 'utf8')).toContain('first');
  });

  it('never builds a path from an unsafe version id', async () => {
    let ran = false;
    await expect(
      installFromRegistry('..', {
        env,
        runNpm: async () => {
          ran = true;
        },
      }),
    ).rejects.toThrow();
    expect(ran).toBe(false);
    expect(existsSync(home)).toBe(true);
  });
});

describe('ensurePathHook', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-path-hook-'));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  // Skipped where the function only reports a line (it never edits anything on Windows).
  it.skipIf(process.platform === 'win32')('writes to the home it was given, once', () => {
    const env = { HOME: home, SHELL: '/bin/zsh' };
    const dir = join(home, '.cezar', 'bin');
    const first = ensurePathHook(dir, env);
    expect(first).toMatchObject({ file: join(home, '.zshrc'), alreadyPresent: false });
    expect(first.line).toContain('export PATH="$HOME/.cezar/bin:$PATH"');
    const second = ensurePathHook(dir, env);
    expect(second.alreadyPresent).toBe(true);
    const rc = readFileSync(join(home, '.zshrc'), 'utf8');
    expect(rc.split('\n').filter((line) => line.includes('.cezar/bin'))).toHaveLength(1);
  });

  it.skipIf(process.platform === 'win32')('keeps what the profile already held, and picks the file by shell', () => {
    writeFileSync(join(home, '.bashrc'), 'alias ll="ls -l"\n');
    const result = ensurePathHook(join(home, '.cezar', 'bin'), { HOME: home, SHELL: '/usr/bin/bash' });
    expect(result.file).toBe(join(home, '.bashrc'));
    expect(readFileSync(join(home, '.bashrc'), 'utf8')).toMatch(/^alias ll="ls -l"\n\nexport PATH=/);
    expect(ensurePathHook(join(home, '.cezar', 'bin'), { HOME: home, SHELL: '/usr/bin/fish' }).file).toBe(join(home, '.profile'));
  });
});

describe('a read-only service', () => {
  // The fallback `createApp` builds when no updater is injected: it has no way to restart the
  // process, so it must not be able to install either — whatever the install kind.
  it('cannot apply, even from a managed install', () => {
    const home = mkdtempSync(join(tmpdir(), 'cez-readonly-'));
    try {
      const env = { ...process.env, CEZ_HOME: home };
      const entry = join(versionsDir(env), 'current', 'node_modules', '@open-mercato', 'cezar', 'dist', 'index.js');
      const base = { pkgName: '@open-mercato/cezar', version: '0.12.0', entry, restart: () => {}, env };
      expect(new SelfUpdateService(base).capability().canSelfUpdate).toBe(true);
      const readOnly = new SelfUpdateService({ ...base, readOnly: true });
      expect(readOnly.capability()).toMatchObject({ canSelfUpdate: false });
      expect(() => readOnly.apply('0.12.1')).toThrow('without an updater');
      expect(existsSync(versionsDir(env))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
