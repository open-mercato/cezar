import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  LOCAL_API_TOKEN_FILE,
  ensureLocalApiToken,
  localApiTokenMatches,
  readLocalApiToken,
  withLocalApiBootstrap,
} from './local-api-token.ts';

describe('local API token', () => {
  let home: string;
  const saved = process.env.CEZ_HOME;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-local-api-'));
    process.env.CEZ_HOME = home;
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    if (saved === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = saved;
  });

  it('creates a stable owner-only token file', () => {
    const first = ensureLocalApiToken();
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(ensureLocalApiToken()).toBe(first);
    expect(readLocalApiToken()).toBe(first);
    expect(readFileSync(join(home, LOCAL_API_TOKEN_FILE), 'utf8').trim()).toBe(first);
    if (process.platform !== 'win32') {
      expect(statSync(join(home, LOCAL_API_TOKEN_FILE)).mode & 0o777).toBe(0o600);
    }
  });

  it('rewrites an empty token file through the opened descriptor', () => {
    writeFileSync(join(home, LOCAL_API_TOKEN_FILE), '\n', { mode: 0o600 });
    const token = ensureLocalApiToken();
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(readFileSync(join(home, LOCAL_API_TOKEN_FILE), 'utf8').trim()).toBe(token);
  });

  it('rejects a missing or different credential', () => {
    const token = ensureLocalApiToken();
    expect(localApiTokenMatches(undefined, token)).toBe(false);
    expect(localApiTokenMatches('0'.repeat(64), token)).toBe(false);
    expect(localApiTokenMatches(token, token)).toBe(true);
  });

  it('adds the bootstrap query only for loopback cockpit URLs', () => {
    const token = ensureLocalApiToken();
    expect(withLocalApiBootstrap('http://127.0.0.1:4321/p/demo/')).toBe(
      `http://127.0.0.1:4321/p/demo/?cez_local=${token}`,
    );
    expect(withLocalApiBootstrap('https://cezar.example/')).toBe('https://cezar.example/');
  });
});
