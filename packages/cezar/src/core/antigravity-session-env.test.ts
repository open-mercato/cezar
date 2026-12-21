import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { antigravitySessionEnv } from './antigravity-session-env.ts';
import { ProviderAuthService, type ProviderCommandResult } from './provider-auth.ts';

let home: string;
let dir: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cez-agy-'));
  dir = join(home, '.gemini', 'antigravity-cli');
  mkdirSync(dir, { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const unified = () => writeFileSync(join(dir, 'antigravity-oauth-token-unified'), 'x');

describe('antigravitySessionEnv (#2937)', () => {
  it('adds SSH_TTY on a headless Linux host with only the unified token', () => {
    unified();
    expect(antigravitySessionEnv({ HOME: home }, 'linux')).toEqual({ SSH_TTY: '1' });
  });
  it.each([
    ['an SSH session', { SSH_CONNECTION: 'a' }],
    ['a desktop session', { DISPLAY: ':0' }],
    ['a Wayland session', { WAYLAND_DISPLAY: 'w' }],
  ])('adds nothing under %s', (_n, extra) => {
    unified();
    expect(antigravitySessionEnv({ HOME: home, ...extra }, 'linux')).toEqual({});
  });
  it('adds nothing on macOS / Windows, without the token, with an empty token or with the plain token', () => {
    unified();
    expect(antigravitySessionEnv({ HOME: home }, 'darwin')).toEqual({});
    expect(antigravitySessionEnv({ HOME: home }, 'win32')).toEqual({});
    writeFileSync(join(dir, 'antigravity-oauth-token'), 'x');
    expect(antigravitySessionEnv({ HOME: home }, 'linux')).toEqual({});
    rmSync(join(dir, 'antigravity-oauth-token'));
    writeFileSync(join(dir, 'antigravity-oauth-token-unified'), '');
    expect(antigravitySessionEnv({ HOME: home }, 'linux')).toEqual({});
    rmSync(join(dir, 'antigravity-oauth-token-unified'));
    expect(antigravitySessionEnv({ HOME: home }, 'linux')).toEqual({});
  });
});

describe('antigravity status probe (#2937)', () => {
  const probeEnv = async (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => {
    const seen: Array<Record<string, string> | undefined> = [];
    const runCommand = async (exe: string, args: readonly string[], _t: number, e?: Record<string, string>): Promise<ProviderCommandResult> => {
      if (exe === 'agy' && args[0] === 'models') seen.push(e);
      return { stdout: '', stderr: '', exitCode: 0 };
    };
    await new ProviderAuthService({ runCommand, env, platform, probeJunie: async () => ({ connected: false, notInstalled: true }) }).status();
    return seen;
  };
  it('runs `agy models` with SSH_TTY when the unified token is the only sign-in, and never on macOS', async () => {
    unified();
    const base = { HOME: home, PATH: process.env.PATH ?? '' };
    expect((await probeEnv(base, 'linux'))[0]).toEqual({ SSH_TTY: '1' });
    expect((await probeEnv(base, 'darwin'))[0]).toBeUndefined();
  });
});
