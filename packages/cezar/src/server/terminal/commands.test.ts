import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { discoverCommands, installCommand, parseMakefileTargets, parsePackageScripts } from './commands.ts';

describe('parsePackageScripts', () => {
  it('offers each script as the command a user would type, in file order', () => {
    const text = JSON.stringify({ scripts: { dev: 'vite', 'test:unit': 'vitest run' } });
    expect(parsePackageScripts(text)).toEqual([
      { command: 'npm run dev', source: 'package.json', detail: 'vite', start: true },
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
      { command: 'npm run dev', source: 'package.json', detail: 'vite', start: true },
      { command: 'make serve', source: 'Makefile', start: true },
    ]);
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

  it('picks the tool from the lockfile, and guesses none without one (#2645)', async () => {
    writeFileSync(join(worktree, 'package.json'), '{}');
    expect(await installCommand(worktree)).toBeNull();
    writeFileSync(join(worktree, 'package-lock.json'), '{}');
    expect(await installCommand(worktree)).toBe('npm ci');
    writeFileSync(join(worktree, 'pnpm-lock.yaml'), '');
    expect(await installCommand(worktree)).toBe('pnpm install --frozen-lockfile');
  });

  it('follows packageManager when there is no lockfile', async () => {
    writeFileSync(join(worktree, 'package.json'), JSON.stringify({ packageManager: 'yarn@4.1.0' }));
    expect(await installCommand(worktree)).toBe('yarn install');
  });

  it('chains the installs of a PHP + JS project, each from its own manifest', async () => {
    writeFileSync(join(worktree, 'composer.json'), '{}');
    writeFileSync(join(worktree, 'package.json'), '{}');
    writeFileSync(join(worktree, 'yarn.lock'), '');
    expect(await installCommand(worktree)).toBe('yarn install --frozen-lockfile && composer install');
    mkdirSync(join(worktree, 'vendor'));
    expect(await installCommand(worktree)).toBe('yarn install --frozen-lockfile');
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
