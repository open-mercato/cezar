import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { detectPackageManager, discoverCommands, installCommand, parseMakefileTargets, parsePackageScripts } from './commands.ts';

describe('parsePackageScripts', () => {
  it('offers each script as the command a user would type, in file order', () => {
    const text = JSON.stringify({ scripts: { dev: 'vite', 'test:unit': 'vitest run' } });
    expect(parsePackageScripts(text)).toEqual([
      { command: 'npm run dev', source: 'package.json', detail: 'vite' },
      { command: 'npm run test:unit', source: 'package.json', detail: 'vitest run' },
    ]);
  });

  it('skips a name that would not survive a shell, rather than quoting it into something else', () => {
    const text = JSON.stringify({ scripts: { 'oops; rm -rf /': 'nope', ok: 'echo ok' } });
    expect(parsePackageScripts(text).map((entry) => entry.command)).toEqual(['npm run ok']);
  });

  it('is empty for a manifest with no scripts, and for junk', () => {
    expect(parsePackageScripts(JSON.stringify({ name: 'x' }))).toEqual([]);
    expect(parsePackageScripts('not json')).toEqual([]);
    expect(parsePackageScripts('null')).toEqual([]);
  });

  it('caps a generated manifest so the picker stays a picker', () => {
    const scripts = Object.fromEntries(Array.from({ length: 200 }, (_, n) => [`s${n}`, 'x']));
    expect(parsePackageScripts(JSON.stringify({ scripts })).length).toBeLessThanOrEqual(40);
  });
});

describe('detectPackageManager', () => {
  const pkg = (packageManager?: string) => JSON.stringify(packageManager ? { packageManager } : {});

  it('defaults to npm with no field and no lockfile, and for junk', () => {
    expect(detectPackageManager(pkg(), new Set())).toEqual({ name: 'npm', berry: false });
    expect(detectPackageManager('not json', new Set())).toEqual({ name: 'npm', berry: false });
    expect(detectPackageManager(null, new Set())).toEqual({ name: 'npm', berry: false });
  });

  it('falls back to the lockfile', () => {
    expect(detectPackageManager(pkg(), new Set(['yarn.lock'])).name).toBe('yarn');
    expect(detectPackageManager(pkg(), new Set(['pnpm-lock.yaml'])).name).toBe('pnpm');
    expect(detectPackageManager(pkg(), new Set(['bun.lockb'])).name).toBe('bun');
    expect(detectPackageManager(pkg(), new Set(['package-lock.json'])).name).toBe('npm');
  });

  it('lets packageManager win over a stray lockfile', () => {
    expect(detectPackageManager(pkg('pnpm@9.1.0'), new Set(['package-lock.json'])).name).toBe('pnpm');
  });

  it('tells yarn berry from classic by the declared major, else by .yarnrc.yml', () => {
    expect(detectPackageManager(pkg('yarn@4.18.0'), new Set(['yarn.lock']))).toEqual({ name: 'yarn', berry: true });
    expect(detectPackageManager(pkg('yarn@1.22.22'), new Set(['yarn.lock', '.yarnrc.yml']))).toEqual({ name: 'yarn', berry: false });
    expect(detectPackageManager(pkg(), new Set(['yarn.lock', '.yarnrc.yml']))).toEqual({ name: 'yarn', berry: true });
    expect(detectPackageManager(pkg(), new Set(['yarn.lock']))).toEqual({ name: 'yarn', berry: false });
  });

  it('ignores a packageManager it does not know', () => {
    expect(detectPackageManager(pkg('deno@2'), new Set(['yarn.lock'])).name).toBe('yarn');
  });
});

describe('parseMakefileTargets', () => {
  it('recognises the targets a human would have run', () => {
    const make = ['dev:', '\tnpm run dev', '', 'build: dev', '\techo build'].join('\n');
    expect(parseMakefileTargets(make).map((entry) => entry.command)).toEqual(['make dev', 'make build']);
  });

  it('leaves variables, special targets and recipes alone', () => {
    const make = ['.PHONY: dev', 'CC := gcc', '%.o: %.c', '\techo recipe', 'real:', '\techo hi'].join('\n');
    expect(parseMakefileTargets(make).map((entry) => entry.command)).toEqual(['make real']);
  });

  it('lists a repeated target once', () => {
    expect(parseMakefileTargets('dev:\n\techo a\ndev:\n\techo b')).toHaveLength(1);
  });
});

describe('discoverCommands', () => {
  let worktree: string;

  beforeEach(() => {
    worktree = mkdtempSync(join(tmpdir(), 'cez-commands-'));
  });

  afterEach(() => {
    rmSync(worktree, { recursive: true, force: true });
  });

  it('reads both sources and says where each came from', async () => {
    writeFileSync(join(worktree, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }));
    writeFileSync(join(worktree, 'Makefile'), 'serve:\n\techo serving\n');
    expect(await discoverCommands(worktree)).toEqual([
      { command: 'npm run dev', source: 'package.json', detail: 'vite' },
      { command: 'make serve', source: 'Makefile' },
    ]);
  });

  it('runs scripts through the project\'s own package manager', async () => {
    writeFileSync(join(worktree, 'package.json'), JSON.stringify({ packageManager: 'yarn@4.18.0', scripts: { setup: 'node x' } }));
    writeFileSync(join(worktree, 'yarn.lock'), '');
    expect(await discoverCommands(worktree)).toEqual([{ command: 'yarn run setup', source: 'package.json', detail: 'node x' }]);
    rmSync(join(worktree, 'package.json'));
    writeFileSync(join(worktree, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }));
    rmSync(join(worktree, 'yarn.lock'));
    writeFileSync(join(worktree, 'pnpm-lock.yaml'), '');
    expect((await discoverCommands(worktree)).map((entry) => entry.command)).toEqual(['pnpm run dev']);
  });

  it('offers nothing, rather than failing, for a project with neither', async () => {
    expect(await discoverCommands(worktree)).toEqual([]);
  });

  it('survives a worktree that is not there', async () => {
    expect(await discoverCommands(join(worktree, 'gone'))).toEqual([]);
  });

  it('survives a malformed manifest', async () => {
    writeFileSync(join(worktree, 'package.json'), '{ broken');
    expect(await discoverCommands(worktree)).toEqual([]);
  });
});

describe('installCommand', () => {
  let worktree: string;

  beforeEach(() => {
    worktree = mkdtempSync(join(tmpdir(), 'cez-install-'));
  });

  afterEach(() => {
    rmSync(worktree, { recursive: true, force: true });
  });

  it('asks for nothing outside a Node project', async () => {
    expect(await installCommand(worktree)).toBeNull();
  });

  it('picks the tool from the lockfile, and npm install without one', async () => {
    writeFileSync(join(worktree, 'package.json'), '{}');
    expect(await installCommand(worktree)).toBe('npm install');
    writeFileSync(join(worktree, 'package-lock.json'), '{}');
    expect(await installCommand(worktree)).toBe('npm ci');
    writeFileSync(join(worktree, 'pnpm-lock.yaml'), '');
    expect(await installCommand(worktree)).toBe('pnpm install --frozen-lockfile');
  });

  it('uses --immutable for yarn berry and --frozen-lockfile for classic', async () => {
    writeFileSync(join(worktree, 'package.json'), JSON.stringify({ packageManager: 'yarn@4.18.0' }));
    writeFileSync(join(worktree, 'yarn.lock'), '');
    expect(await installCommand(worktree)).toBe('yarn install --immutable');
    writeFileSync(join(worktree, 'package.json'), JSON.stringify({ packageManager: 'yarn@1.22.22' }));
    expect(await installCommand(worktree)).toBe('yarn install --frozen-lockfile');
  });

  it('follows packageManager, frozen only when its own lockfile is there', async () => {
    writeFileSync(join(worktree, 'package.json'), JSON.stringify({ packageManager: 'pnpm@9.0.0' }));
    expect(await installCommand(worktree)).toBe('pnpm install');
    writeFileSync(join(worktree, 'package-lock.json'), '{}');
    expect(await installCommand(worktree)).toBe('pnpm install');
    writeFileSync(join(worktree, 'pnpm-lock.yaml'), '');
    expect(await installCommand(worktree)).toBe('pnpm install --frozen-lockfile');
  });

  it('counts a node_modules holding only caches as not installed, and a real one as installed', async () => {
    writeFileSync(join(worktree, 'package.json'), '{}');
    writeFileSync(join(worktree, 'package-lock.json'), '{}');
    mkdirSync(join(worktree, 'node_modules', '.vite'), { recursive: true });
    expect(await installCommand(worktree)).toBe('npm ci');
    mkdirSync(join(worktree, 'node_modules', 'react'));
    expect(await installCommand(worktree)).toBeNull();
  });
});
