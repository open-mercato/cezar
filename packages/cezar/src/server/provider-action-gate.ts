import type {
  ProviderAuthService,
  ProviderId,
  ProviderStatus,
  ProviderStatusResponse,
} from '../core/provider-auth.ts';
import { PROVIDER_IDS } from '../core/provider-auth.ts';
import type { RunRecord } from '../runs/store.ts';
import { loadAgentAccounts, type AgentAccountStore } from '../workspace/agent-accounts.ts';
import { apiKeyProviderStatus } from '../workspace/agent-api-keys.ts';
import { selectProfile } from '../workspace/agent-profiles.ts';
import { stepKind, type WorkflowDef } from '../workflows/types.ts';

export { recordedProfileFor } from './recorded-profile.ts';

const ORDER: readonly ProviderId[] = PROVIDER_IDS;
const RUNNABLE_WHEN_UNVERIFIED: ReadonlySet<ProviderId> = new Set([
  'junie',
  'antigravity',
  // omp's login can live only in the OS keychain (#1139).
  'omp',
]);
const LABEL: Record<ProviderId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  cursor: 'Cursor',
  pi: 'pi',
  junie: 'Junie',
  copilot: 'GitHub Copilot CLI',
  omp: 'OMP',
  antigravity: 'Antigravity',
  gemini: 'Gemini CLI',
  kimi: 'Kimi Code',
};

export function providersRequiredByWorkflow(
  workflow: WorkflowDef,
  fallback: ProviderId,
): ProviderId[] {
  const required = new Set<ProviderId>();
  for (const step of workflow.steps) {
    if (stepKind(step) === 'agent') required.add(step.runner ?? fallback);
  }
  return ORDER.filter((provider) => required.has(provider));
}

interface HarnessProviderInput {
  roles?: {
    orchestrator?: { runner?: string };
    implementer?: { runner?: string };
    reviewers?: Array<{ runner?: string }>;
  };
}

/**
 * Dynamic harness phases do not appear in workflow YAML, so the ordinary
 * provider gate cannot see them. Collect the runner-backed roles before a
 * run/worktree exists; advisors remain covered by the harness readiness probe
 * because they are not cezar providers. No lineup is Claude solo.
 */
export function providersRequiredByHarness(harness: HarnessProviderInput | undefined): ProviderId[] {
  const required = new Set<ProviderId>();
  const add = (candidate: unknown) => {
    if (candidate === 'claude' || candidate === 'codex' || candidate === 'opencode') {
      required.add(candidate);
    }
  };
  if (harness?.roles) {
    add(harness.roles.orchestrator?.runner);
    add(harness.roles.implementer?.runner);
    for (const reviewer of harness.roles.reviewers ?? []) add(reviewer.runner);
  } else {
    add('claude');
  }
  return ORDER.filter((provider) => required.has(provider));
}

export function providerForExistingRun(
  run: RunRecord,
  override?: ProviderId,
): ProviderId {
  if (override) return override;
  return run.runner ?? 'claude';
}

/** The provider that owns a currently live session, when the record is attributed. */
export function providerForActiveRun(run: RunRecord): ProviderId {
  const current = run.currentStepId
    ? run.steps.find((step) => step.id === run.currentStepId)
    : undefined;
  if (current?.backend) return current.backend;

  // `execute()` persists the task backend before it starts a step. This is the
  // conservative fallback for older records whose current step lacks affinity.
  if (run.runner) return run.runner;

  // Pre-affinity records can still carry a prior attributed session. It is a
  // better fallback than guessing Claude, but never outranks the live step or
  // the run's current runner.
  for (let index = run.steps.length - 1; index >= 0; index -= 1) {
    const backend = run.steps[index]?.backend;
    if (backend) return backend;
  }
  return 'claude';
}

/** Which account a gated action runs on, per provider: an explicit id (a run's recorded or composer
 *  account), else the project's selection, else the discovered default — `selectProfile`'s order. */
export interface ProviderAccountScope {
  repoRoot?: string;
  profileFor?: (provider: ProviderId) => string | undefined;
}

/** Rows judged against the selected accounts; a row re-answered for a NAMED account carries its
 *  `profileId`, and `accountLabels` names it so a refusal can say which login is signed out. */
export interface JudgedProviderStatus extends ProviderStatusResponse {
  accountLabels?: Partial<Record<ProviderId, string>>;
}

/**
 * Re-answer each required provider's row for the account the action will actually use.
 *
 * `status()` describes the DEFAULT login only, so a project running on a named Claude account was
 * refused whenever `~/.claude` itself was logged out (telemetry ac53a6ef). A disabled row and a
 * latched runtime failure are provider-wide facts and are kept as they are.
 */
export async function withSelectedAccounts(
  response: ProviderStatusResponse,
  required: readonly ProviderId[],
  scope: ProviderAccountScope,
  auth: Pick<ProviderAuthService, 'profileStatus' | 'forgetProfileStatus'>,
  options: { refresh?: boolean; loadStore?: () => Promise<AgentAccountStore> } = {},
): Promise<JudgedProviderStatus> {
  let store: AgentAccountStore;
  try {
    store = await (options.loadStore ?? loadAgentAccounts)();
  } catch {
    return response;
  }
  const accountLabels: Partial<Record<ProviderId, string>> = {};
  const providers = await Promise.all(response.providers.map(async (row) => {
    if (!required.includes(row.provider) || row.enabled === false) return row;
    const profile = selectProfile(store, {
      provider: row.provider,
      repoRoot: scope.repoRoot,
      profileId: scope.profileFor?.(row.provider),
    });
    if (profile.isDefault || (row.authFailureId && !profile.apiKeyAccount)) return row;
    if (options.refresh) auth.forgetProfileStatus(row.provider, profile.id);
    const account = profile.apiKeyAccount ? await apiKeyProviderStatus(profile)
      : await auth.profileStatus(row.provider, { id: profile.id, configDir: profile.path });
    const answered: ProviderStatus = { ...row, status: account.status, profileId: profile.id };
    if (profile.apiKeyAccount) delete answered.authFailureId;
    if (account.hint !== undefined) answered.hint = account.hint;
    else delete answered.hint;
    accountLabels[row.provider] = profile.label || profile.id;
    return answered;
  }));
  return Object.keys(accountLabels).length > 0 ? { providers, accountLabels } : { providers };
}

/** The refusal for a signed-out NAMED account. Pointing at Providers sent users to a card that
 *  showed the default login connected — a dead end they retried and restarted on (ac53a6ef). */
export function signedOutAccountMessage(provider: ProviderId, account: string): string {
  // Quoted, so the cockpit's toast scrubber masks the label before an error report (no quote may
  // end it early).
  return `${LABEL[provider]} account "${account.replace(/"/g, '')}" is not signed in. Sign it in under Settings → Agents → Accounts, or choose another account for this task.`;
}

export function unavailableProviderMessage(
  required: readonly ProviderId[],
  response: JudgedProviderStatus,
): string | null {
  for (const provider of required) {
    const row = response.providers.find(({ provider: id }) => id === provider);
    if (row?.enabled === false) {
      return `${LABEL[provider]} is disabled. Enable it in Settings → Agents → Providers.`;
    }
    // Junie has no read-only auth-status command, Antigravity's (`agy models`) needs the
    // network, and omp's login can live only in the OS keychain, so `unknown` is inconclusive
    // for all three: let the run surface the real rejection, which is still latched as disconnected.
    if (row?.status !== 'connected' && !(RUNNABLE_WHEN_UNVERIFIED.has(provider) && row?.status === 'unknown')) {
      const account = row?.profileId ? response.accountLabels?.[provider] : undefined;
      if (account) return signedOutAccountMessage(provider, account);
      return `${LABEL[provider]} credentials are unavailable. Authorize it in Settings → Agents → Providers.`;
    }
  }
  return null;
}
