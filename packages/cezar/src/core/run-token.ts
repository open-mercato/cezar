/**
 * A task agent's token for its own run: `CEZ_RUN_TOKEN`, a random secret per run that only this
 * server process issues. It sits in the agent's environment, so it stops one agent naming another
 * task's run by mistake (`x-cez-run` alone is only a name), not a hostile process of the same user.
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

/** A settled run's token ends with it; a Continue starts its agent with a new one. */
export function forgetRunToken(runId: string): void {
  tokens.delete(runId);
}
