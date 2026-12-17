import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { vibeHasCredentials } from './vibe-credentials.ts';

describe('vibeHasCredentials', () => {
  let home: string;
  const env = (): NodeJS.ProcessEnv => ({ VIBE_HOME: home });
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-vibe-home-'));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('sees nothing in an empty Vibe home', () => {
    expect(vibeHasCredentials(env())).toBe(false);
  });

  it('accepts MISTRAL_API_KEY from the environment or from $VIBE_HOME/.env', () => {
    expect(vibeHasCredentials({ ...env(), MISTRAL_API_KEY: 'k' })).toBe(true);
    expect(vibeHasCredentials({ ...env(), MISTRAL_API_KEY: '  ' })).toBe(false);
    writeFileSync(join(home, '.env'), 'OTHER=1\nMISTRAL_API_KEY=secret\n');
    expect(vibeHasCredentials(env())).toBe(true);
  });

  it('accepts an OIDC sign-in only with its tokens beside it', () => {
    writeFileSync(join(home, 'auth_mechanism.json'), JSON.stringify({ version: 1, mechanism: 'oidc', source: 'explicit' }));
    expect(vibeHasCredentials(env())).toBe(false);
    writeFileSync(join(home, 'oidc_tokens.json'), '{}');
    expect(vibeHasCredentials(env())).toBe(true);
  });

  it('accepts a keyring-held API key recorded by `vibe-acp --setup`', () => {
    writeFileSync(join(home, 'auth_mechanism.json'), JSON.stringify({ version: 1, mechanism: 'api_key' }));
    expect(vibeHasCredentials(env())).toBe(true);
  });

  it('ignores a malformed auth_mechanism.json', () => {
    writeFileSync(join(home, 'auth_mechanism.json'), '{not json');
    writeFileSync(join(home, 'oidc_tokens.json'), '{}');
    expect(vibeHasCredentials(env())).toBe(false);
  });
});
