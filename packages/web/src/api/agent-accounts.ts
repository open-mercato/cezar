import { useQuery, useQueryClient } from '@tanstack/react-query'
import { agentAccountRouteId, type AgentProfile, type ApiKeyAccountState, type ApiRun, type Runner } from '@open-mercato/cezar-api-client'

import { getAgentAccountDetails, getAgentAccountStatus } from '@/api/client'
import { useHostTransport } from '@/api/host-usage'
import { useAgentAccountStatus, useAgentProfiles, useRepo, workspaceQueryKeys } from '@/api/queries'
import type { RunnerAccountChoice } from '@/components/picker-pill'
import { PROVIDER_LABELS } from '@/lib/provider-auth-alert'

/**
 * The agent accounts a runner pill needs (spec 2026-07-29-agent-profiles), in ONE place.
 *
 * Every surface that offers "which agent, and which of its logins" asks the same two questions —
 * what logins exist, and which one this project falls back to — and answering them separately is
 * how the /new composer, the GitHub hand-off and the thread's Continue drift into three pills that
 * look alike and pick differently.
 */
export interface AgentAccountChoices {
  /** Every login for every runner, discovered accounts included. Empty = the zero-config host,
   *  which is why it renders as the single-row-per-agent list it always did. */
  accounts: readonly RunnerAccountChoice[]
  /** What the active project's selection resolves to per runner — the row selected until the
   *  surface's own override replaces it. */
  repoAccount?: Partial<Record<Runner, string>>
  profiles: readonly AgentProfile[]
  profilesVisible: boolean
  /** Paired phones receive accounts without project selections or access to fallback policy. */
  hostPaths: boolean
}

export function useAgentAccounts(projectRoot?: string): AgentAccountChoices {
  const profiles = useAgentProfiles()
  const repo = useRepo()
  // A pending account (added from the cockpit, never signed in) is not offered yet.
  const active = (profiles.data?.profiles ?? []).filter((profile) => !profile.pending)
  const accounts = active.map((profile) => ({
    provider: profile.provider as Runner,
    id: profile.id,
    label: profile.label,
    configDir: profile.configDir,
  }))
  // Selections are keyed by the project's realpath'd root. The scoped repo answer supplies it
  // for git repos; a caller that knows the project root can supply it for a non-git folder.
  const repoRoot = repo.data?.info?.root ?? projectRoot
  const repoAccount = resolveRepoAccounts(
    repoRoot ? profiles.data?.selections?.[repoRoot] : undefined,
    profiles.data?.defaults,
  )
  return {
    accounts,
    repoAccount,
    profiles: active,
    profilesVisible: profiles.data?.editable === true,
    hostPaths: profiles.data?.hostPaths !== false,
  }
}

/**
 * What an untouched pick resolves to per runner: the repo's own selection, else the machine-wide
 * default — the order the server's `selectionFor` resolves in. Leaving the machine-wide default out
 * made the pill read "claude · Default" in a repo with no selection of its own while the server ran
 * the task on the machine-wide account instead.
 */
export function resolveRepoAccounts(
  selection: Partial<Record<string, string>> | undefined,
  defaults: Partial<Record<string, string>> | undefined,
): Partial<Record<Runner, string>> | undefined {
  const resolved: Partial<Record<string, string>> = {}
  for (const source of [defaults, selection]) {
    for (const [runner, account] of Object.entries(source ?? {})) {
      if (account) resolved[runner] = account
    }
  }
  return Object.keys(resolved).length > 0 ? (resolved as Partial<Record<Runner, string>>) : undefined
}

/** The server gate's refusal for a signed-out named account (`signedOutAccountMessage` in
 *  `provider-action-gate.ts`), word for word. */
export function signedOutAccountMessage(runner: Runner, account: string): string {
  return `${PROVIDER_LABELS[runner]} account "${account.replace(/"/g, '')}" is not signed in. Sign it in under Settings → Agents → Accounts, or choose another account for this task.`
}

export function isHeldApiKeyState(state: ApiKeyAccountState | undefined): state is 'no-credit' | 'key-rejected' {
  return state === 'no-credit' || state === 'key-rejected'
}

export interface SelectedAccountCheck {
  /** Why a task on this account cannot start, or null when nothing says so. */
  blocked: string | null
  /** The endpoint's specific refusal, independent of the cached sign-in probe. */
  held: string | null
  /** Re-probe before refusing, as the server does: the reason that survives a fresh answer. */
  verify: () => Promise<string | null>
}

/**
 * Judge the NAMED account a task will run on, the way the server's gate does (telemetry ac53a6ef).
 *
 * `GET /providers/status` answers for the discovered login only, so a project on a signed-out
 * "Work" account looked startable and every Start came back as a 409. Only a probe's answer
 * blocks — the listing's cached status can be arbitrarily old — and never a pending or failed
 * one: the server stays the boundary.
 */
export function useSelectedAccountCheck(
  runner: Runner,
  accountId: string | null | undefined,
): SelectedAccountCheck {
  const queryClient = useQueryClient()
  const profiles = useAgentProfiles()
  const account = profiles.data?.profiles.find(
    (profile) => profile.provider === runner && profile.id === accountId && !profile.isDefault,
  )
  const routeId = account ? agentAccountRouteId(account) : ''
  const listed = account?.status
  const apiKeyState = account?.apiKey?.state
  const probed = useAgentAccountStatus(routeId, account !== undefined && listed?.status !== 'connected')
  const status = probed.data?.status ?? (listed?.status === 'connected' ? listed : undefined)
  const reasonFor = (state: string | undefined) =>
    account && state !== undefined && state !== 'connected'
      ? signedOutAccountMessage(runner, account.label || account.id)
      : null
  return {
    blocked: apiKeyState === 'connected' ? null : reasonFor(status?.status),
    held: account && isHeldApiKeyState(apiKeyState)
      ? `${PROVIDER_LABELS[runner]} account "${(account.label || account.id).replace(/"/g, '')}" ${apiKeyState === 'no-credit' ? 'has no API credit.' : 'has a rejected API key.'}`
      : null,
    verify: async () => {
      if (!account) return null
      try {
        const answer = await getAgentAccountStatus(routeId, { refresh: true })
        queryClient.setQueryData(workspaceQueryKeys.agentAccountStatus(routeId), answer)
        return reasonFor(answer.status.status)
      } catch {
        return null
      }
    },
  }
}

/** Does `runner` have a choice of login to make at all? One login is not a choice. */
export function hasAccountChoice(
  accounts: readonly RunnerAccountChoice[],
  runner: Runner,
): boolean {
  return accounts.filter((choice) => choice.provider === runner).length > 1
}

/**
 * Who a Claude run's account is signed in as, for the header gauges: the run's own account, else
 * the project's selection, else the discovered login (the order `agentEnvForStep` resolves in).
 * Read on demand through the localHandoff-gated details route and never stored on the run
 * (`account-identity.ts` rule 2); a hosted cockpit asks nothing.
 */
export function useRunClaudeAccount(run: Pick<ApiRun, 'runner' | 'agentProfile'>, enabled: boolean) {
  const profiles = useAgentProfiles()
  const { repoAccount } = useAgentAccounts()
  const local = useHostTransport() === 'local'
  const accountId = ((run.runner ?? 'claude') === 'claude' ? run.agentProfile : undefined) ?? repoAccount?.claude
  const profile = profiles.data?.profiles.find(
    (p) => p.provider === 'claude' && (accountId ? p.id === accountId : p.isDefault),
  )
  const routeId = profile ? agentAccountRouteId(profile) : ''
  return useQuery({
    queryKey: workspaceQueryKeys.agentAccountDetails(routeId),
    queryFn: ({ signal }) => getAgentAccountDetails(routeId, { signal }),
    enabled: enabled && local && routeId !== '',
    staleTime: 5 * 60_000,
    retry: false,
  }).data
}
