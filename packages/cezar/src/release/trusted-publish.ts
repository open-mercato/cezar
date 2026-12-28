/** npm Trusted Publishing preconditions (docs/publishing.md § One-time admin setup). Publishing
 *  has no token: npm exchanges the job's GitHub OIDC identity for a short-lived credential. */

/** The first npm CLI that performs the OIDC exchange on `npm publish`. */
export const MIN_TRUSTED_PUBLISH_NPM = '11.5.1';

/** GitHub sets both variables only in a job with `permissions: id-token: write`. */
export function hasOidcIdentity(env: Record<string, string | undefined>): boolean {
  return Boolean(env.ACTIONS_ID_TOKEN_REQUEST_URL && env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
}

export function supportsTrustedPublishing(npmVersion: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(npmVersion.trim());
  if (!match) return false;
  const have = match.slice(1).map(Number);
  const need = MIN_TRUSTED_PUBLISH_NPM.split('.').map(Number);
  for (let i = 0; i < need.length; i += 1) {
    if (have[i] !== need[i]) return have[i]! > need[i]!;
  }
  return true;
}
