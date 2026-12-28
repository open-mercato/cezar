/**
 * Why an approved connector call could not run, judged from what Claude's init last reported for the
 * connector, so the card can say what fixes it (failed connector-call card, variant A).
 */
import type { ManagerConnectorFailureCause } from '@open-mercato/cezar-contract';

import type { ObservedConnectors } from './connectors.ts';

/**
 * A session error that names an expired or refused sign-in. Only whole phrases that say so: a bare
 * `401`, "login" or "sign in" is data, and a tool's own reply is never read at all.
 */
const AUTH = /\b(?:unauthori[sz]ed|unauthenticated|needs?[- ]auth(?:entication|orization)?|re-?authenticate|(?:sign|log)[- ]?in again|(?:please|must) (?:sign|log)[- ]?in|(?:token|session|credentials?|grant)\b[^.\n]{0,40}\b(?:expired|revoked|invalid))\b/i;

export const mentionsExpiredSignIn = (text: string): boolean => AUTH.test(text);

const isClaudeAi = (key: string): boolean => key.startsWith('claude_ai_');

/**
 * A connector the init no longer lists. Claude Code fetches the claude.ai list after its first init,
 * so a claude.ai one is only still loading while no claude.ai server has come out of `pending`;
 * once the list loaded, an absent one was removed (#3040's `observeConnectors` drops it).
 * Limitation: when the removed one was the user's only claude.ai connector, a loaded list and one
 * still loading look the same (no claude.ai server at all), so it reads `loading`. The card then
 * offers Claude's connector settings once a Retry has still failed (`connector-call-guidance.tsx`).
 */
function unseenCause(observed: ObservedConnectors | undefined, connector: string): ManagerConnectorFailureCause {
  if (!isClaudeAi(connector)) return 'disconnected';
  const loaded = observed?.servers.some((server) => isClaudeAi(server.key) && server.status !== 'pending') ?? false;
  return loaded ? 'disconnected' : 'loading';
}

/** `observed` is the manager's connector state after the call's session; `detail` its session error, never the tool's own reply. */
export function connectorFailureCause(
  observed: ObservedConnectors | undefined,
  connector: string,
  tool: string,
  detail = '',
): ManagerConnectorFailureCause {
  const server = observed?.servers.find((candidate) => candidate.key === connector);
  if (server?.status === 'needs-auth' || mentionsExpiredSignIn(detail)) return 'auth';
  if (!server) return unseenCause(observed, connector);
  if (server.status === 'pending') return 'loading';
  if (server.status !== 'connected') return 'disconnected';
  // Connected, yet the session could not call it: listed tools without this one mean it is gone.
  return server.tools.length > 0 && !server.tools.includes(tool) ? 'tool' : 'loading';
}

/**
 * Whether a fresh probe already says a retry cannot work, so it is not worth a call: the cause, or
 * `undefined` to go ahead. Anything still loading, or no probe at all, goes ahead; the call's own session waits.
 */
export function blockedBeforeRetry(observed: ObservedConnectors | undefined, connector: string, tool: string): ManagerConnectorFailureCause | undefined {
  if (!observed) return undefined;
  const server = observed.servers.find((candidate) => candidate.key === connector);
  if (!server) {
    const cause = unseenCause(observed, connector);
    return cause === 'loading' ? undefined : cause;
  }
  if (server.status === 'pending') return undefined;
  if (server.status === 'needs-auth') return 'auth';
  if (server.status !== 'connected') return 'disconnected';
  return server.tools.length > 0 && !server.tools.includes(tool) ? 'tool' : undefined;
}
