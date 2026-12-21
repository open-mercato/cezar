/**
 * A task agent's proof of its own run: `CEZ_RUN_TOKEN`, a random secret per run that lives only in
 * this server process. `x-cez-run` alone is a name any agent could type (#3043).
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';

export const RUN_TOKEN_HEADER = 'x-cez-run-token';
const tokens = new Map<string, string>();

export function runToken(runId: string): string {
  let token = tokens.get(runId);
  if (!token) tokens.set(runId, (token = randomBytes(32).toString('hex')));
  return token;
}

export function runTokenMatches(runId: string, token: string | undefined): boolean {
  const want = tokens.get(runId);
  if (!want || !token) return false;
  const got = Buffer.from(token.trim());
  return got.length === want.length && timingSafeEqual(got, Buffer.from(want));
}
