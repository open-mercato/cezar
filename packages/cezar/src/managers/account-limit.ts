/** An agent account's availability for a manager, keyed exactly as the queue keys holds. */
import type { ApiKeyAccountState } from '@open-mercato/cezar-contract';
import type { RunnerId } from '../core/agent-runner.ts';
import { DEFAULT_AGENT_ACCOUNT_ID, loadAgentAccounts } from '../workspace/agent-accounts.ts';
import { apiKeyAccountInfo } from '../workspace/agent-api-keys.ts';
import { selectProfile } from '../workspace/agent-profiles.ts';
import type { AccountHolds } from '../workspace/semaphore.ts';
import { runAccountKey } from '../workflows/run.ts';

export interface ManagerAccountLimit {
  account: string;
  label: string;
  until?: number;
  endpointState?: ApiKeyAccountState;
}

export async function managerAccountLimit(
  holds: () => AccountHolds | undefined,
  runner: RunnerId,
  agentProfile: string | undefined,
  repoRoot?: string,
): Promise<ManagerAccountLimit> {
  const store = await loadAgentAccounts().catch(() => undefined);
  const automatic = store && !repoRoot && agentProfile === undefined ? selectProfile(store, { provider: runner }) : undefined;
  // Manager turns resolve their workspace API-key default even without a project.
  const key = automatic?.apiKeyAccount ? `${runner}:${automatic.id}`
    : runAccountKey({ runner, agentProfile }, runner, store && repoRoot ? { store, repoRoot } : undefined);
  const account = key.slice(runner.length + 1);
  const named = store?.accounts.find((entry) => entry.id === account && entry.provider === runner);
  const until = holds()?.deadlines?.get(key);
  return {
    account,
    label: named?.label || (account === DEFAULT_AGENT_ACCOUNT_ID ? 'default account' : account),
    ...(until !== undefined && until > Date.now() ? { until } : {}),
    ...(named?.apiKeyAccount ? { endpointState: (await apiKeyAccountInfo(named)).state } : {}),
  };
}
