import { describe, expect, it } from 'vitest';
import { hasOidcIdentity, supportsTrustedPublishing } from './trusted-publish.js';

describe('trusted publishing preconditions', () => {
  it.each([
    ['11.5.1', true],
    ['11.5.0', false],
    ['11.21.3', true],
    ['12.0.0', true],
    ['10.9.9', false],
    ['', false],
  ])('npm %s → %s', (version, expected) => {
    expect(supportsTrustedPublishing(version)).toBe(expected);
  });

  it('needs both OIDC request variables, and a token is no substitute', () => {
    const url = { ACTIONS_ID_TOKEN_REQUEST_URL: 'https://example.test' };
    expect(hasOidcIdentity({ ...url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: 't' })).toBe(true);
    expect(hasOidcIdentity(url)).toBe(false);
    expect(hasOidcIdentity({ NODE_AUTH_TOKEN: 'npm_x' })).toBe(false);
  });
});
