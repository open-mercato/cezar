/**
 * A task agent's proof of its own run: `CEZ_RUN_TOKEN`, an HMAC of the run id under a key that
 * lives only in this server process. `x-cez-run` alone is a name any agent could type (#3043).
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const RUN_TOKEN_HEADER = 'x-cez-run-token';
const key = randomBytes(32);

export function runToken(runId: string): string {
  return createHmac('sha256', key).update(runId).digest('hex');
}

export function runTokenMatches(runId: string, token: string | undefined): boolean {
  if (!token) return false;
  const want = Buffer.from(runToken(runId));
  const got = Buffer.from(token.trim());
  return got.length === want.length && timingSafeEqual(got, want);
}
