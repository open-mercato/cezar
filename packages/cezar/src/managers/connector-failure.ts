/**
 * Why an approved connector call could not run, judged from what Claude's init last reported for the
 * connector, so the card can say what fixes it (failed connector-call card, variant A).
 */
import type { ManagerConnectorFailureCause } from '@open-mercato/cezar-contract';

import type { ObservedConnectors } from './connectors.ts';

/**
 * A reply or error that names an expired or refused sign-in. Only phrases that say so: a bare `401`,
 * "login" or "sign in" in a tool's own reply is its data, and must not make that call retryable.
 */
const AUTH = /\b(?:unauthori[sz]ed|unauthenticated|needs?[- ]auth(?:entication|orization)?|re-?authenticate|(?:sign|log)[- ]?in again|(?:please|must) (?:sign|log)[- ]?in|(?:token|session|credentials?|grant)\b[^.\n]{0,40}\b(?:expired|revoked|invalid))/i;

export const mentionsExpiredSignIn = (text: string): boolean => AUTH.test(text);

/**
 * `observed` is the manager's connector state after the call's session. A claude.ai connector absent
 * from it is still loading: Claude Code fetches that list after its first init.
 */
export function connectorFailureCause(
  observed: ObservedConnectors | undefined,
  connector: string,
  tool: string,
  detail = '',
): ManagerConnectorFailureCause {
  const server = observed?.servers.find((candidate) => candidate.key === connector);
  if (server?.status === 'needs-auth' || mentionsExpiredSignIn(detail)) return 'auth';
  if (!server) return connector.startsWith('claude_ai_') ? 'loading' : 'disconnected';
  if (server.status === 'pending') return 'loading';
  if (server.status !== 'connected') return 'disconnected';
  // Connected, yet the session could not call it: listed tools without this one mean it is gone.
  return server.tools.length > 0 && !server.tools.includes(tool) ? 'tool' : 'loading';
}

/**
 * Whether a fresh probe already says a retry cannot work, so it is not worth a call: the cause, or
 * `undefined` to go ahead. Anything still loading or unseen goes ahead; the call's own session waits.
 */
export function blockedBeforeRetry(observed: ObservedConnectors | undefined, connector: string, tool: string): ManagerConnectorFailureCause | undefined {
  const server = observed?.servers.find((candidate) => candidate.key === connector);
  if (!server || server.status === 'pending') return undefined;
  if (server.status === 'needs-auth') return 'auth';
  if (server.status !== 'connected') return 'disconnected';
  return server.tools.length > 0 && !server.tools.includes(tool) ? 'tool' : undefined;
}
