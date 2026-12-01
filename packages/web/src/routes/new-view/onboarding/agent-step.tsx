import { CheckCircle2Icon, ChevronDownIcon, ChevronRightIcon, PlusIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import {
  useAgentProfiles,
  useAgentSetup,
  useConnectAgentAccount,
  useProviderStatus,
  useRefreshProviderStatus,
} from '@/api/queries'
import { AddAccountDialog } from '@/components/add-account/add-account-dialog'
import { AgentSetupList } from '@/components/agent-setup'
import { CommandBox } from '@/components/first-run'
import { useOnboardingWrite } from '@/components/onboarding-kit'
import { agentSetupRows, hasSignedInAgent } from '@/lib/onboarding'
import { PROVIDER_LABELS } from '@/lib/provider-auth-alert'
import type { ProviderId } from '@open-mercato/cezar-api-client'

import { useNewViewPhone } from '../new-view-shell'
import { Spinner } from './frame'

const ORDER: ProviderId[] = ['claude', 'codex', 'opencode']
const POLL_MS = 3_000
const IDLE_POLL_MS = 10_000

/**
 * Step 1 (prototype `agentStep()` and `agentCard()`): the detected agent first, the others behind
 * "Use another agent"; sign in from here (cezar opens the agent's own login and re-checks by
 * itself), add another account, then "Next: your first goal". Skippable, as Classic's first run.
 */
export function AgentStep({ onNext }: { onNext: () => void }) {
  const phone = useNewViewPhone()
  const providers = useProviderStatus()
  const profiles = useAgentProfiles()
  const setup = useAgentSetup()
  const refresh = useRefreshProviderStatus()
  const write = useOnboardingWrite()
  const [more, setMore] = useState(false)
  const [adding, setAdding] = useState<ProviderId | null>(null)
  const ready = hasSignedInAgent(providers.data) === true
  const refreshMutate = refresh.mutate
  // cezar checks on its own: a login finished in a terminal moves this page without a click.
  useEffect(() => {
    if (ready) return
    const timer = window.setInterval(() => refreshMutate(), IDLE_POLL_MS)
    return () => window.clearInterval(timer)
  }, [ready, refreshMutate])

  if (providers.data === undefined) {
    return (
      <p className="si-now" role="status">
        <Spinner />
        Looking for your coding agents…
      </p>
    )
  }
  const rows = providers.data.providers.filter((row) => row.enabled !== false && ORDER.includes(row.provider))
  const known = ORDER.filter((provider) => rows.some((row) => row.provider === provider))
  const detected = known.find((p) => rows.find((r) => r.provider === p)?.status === 'connected') ?? known.find((p) => rows.find((r) => r.provider === p)?.status === 'disconnected') ?? known[0]
  const others = known.filter((p) => p !== detected)
  const capable = profiles.data?.profileCapableProviders ?? []
  const interactive = setup.data?.available === true && setup.data.interactive === true

  return (
    <>
      <h2>{ready ? 'You’re signed in' : 'First, sign in to an agent'}</h2>
      <p className="lead">
        {ready
          ? `cezar can start work now. Add another account any time, from ${phone ? 'More › Agents and accounts' : 'Agents at the bottom left'}.`
          : 'cezar runs the coding agent you already use and signs you in from here. No API key needed.'}
      </p>
      {known.length === 0 ? (
        <div className="fr-empty" data-slot="agents-off">All agents are turned off. Turn one on in Settings › Agents, then come back.</div>
      ) : (
        <div className="agx-list">
          {detected ? <AgentCard provider={detected} big onAdd={capable.includes(detected) ? () => setAdding(detected) : undefined} /> : null}
        </div>
      )}
      {others.length > 0 ? (
        <>
          <button type="button" className="tbtn agx-moreb" onClick={() => setMore(!more)} aria-expanded={more} data-slot="ag-other">
            {more ? <ChevronDownIcon className="size-3" aria-hidden="true" /> : <ChevronRightIcon className="size-3" aria-hidden="true" />}
            {ready ? 'Your other agents' : 'Use another agent'}
          </button>
          {more ? (
            <div className="agx-list">
              {others.map((provider) => (
                <AgentCard key={provider} provider={provider} onAdd={capable.includes(provider) ? () => setAdding(provider) : undefined} />
              ))}
            </div>
          ) : null}
        </>
      ) : null}
      {interactive && !ready && setup.data ? (
        <div className="agx-embed" data-slot="ag-install-here">
          <p className="fr-l">Or let cezar install and sign in for you, right here:</p>
          <AgentSetupList setup={setup.data} status={providers.data} />
        </div>
      ) : null}
      <div className="ag-acts">
        <button type="button" className="btn btn-primary" onClick={onNext} disabled={!ready} data-slot="ag-next">
          Next: GitHub
        </button>
      </div>
      <p className="ag-links">
        <button type="button" className="linkbtn" onClick={() => refresh.mutate()} disabled={refresh.isPending} data-slot="ag-check">
          {refresh.isPending ? 'Checking…' : 'Check again'}
        </button>
        {ready ? null : (
          <button
            type="button"
            className="linkbtn"
            data-slot="ag-skip"
            onClick={() => {
              write({ agentCheckSkipped: true })
              onNext()
            }}
          >
            Skip for now
          </button>
        )}
      </p>
      {adding ? <AddAccountDialog open onOpenChange={(open) => !open && setAdding(null)} providers={capable} initialProvider={adding} /> : null}
    </>
  )
}

/** Prototype `agentCard()`: status, the action, and when signed in its accounts with the default. */
function AgentCard({ provider, big, onAdd }: { provider: ProviderId; big?: boolean; onAdd?: (() => void) | undefined }) {
  const providers = useProviderStatus()
  const profiles = useAgentProfiles()
  const connect = useConnectAgentAccount()
  const refresh = useRefreshProviderStatus()
  const [waiting, setWaiting] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const row = providers.data?.providers.find((r) => r.provider === provider)
  const status = row?.status ?? 'not-installed'
  const name = PROVIDER_LABELS[provider] ?? provider
  const commands = agentSetupRows(providers.data).find((r) => r.provider === provider)
  const accounts = (profiles.data?.profiles ?? []).filter((p) => p.provider === provider && !p.pending)
  const refreshMutate = refresh.mutate

  useEffect(() => {
    if (!waiting) return
    if (status === 'connected') {
      setWaiting(false)
      return
    }
    let ticks = 0
    const timer = window.setInterval(() => {
      ticks += 1
      if (ticks > 60) {
        window.clearInterval(timer)
        setWaiting(false)
      }
      refreshMutate()
    }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [waiting, status, refreshMutate])

  const signIn = () => {
    setFailed(null)
    connect.mutate(
      { provider },
      {
        onSuccess: (result) => (result.opened ? setWaiting(true) : refreshMutate()),
        onError: (error: Error) => setFailed(error.message),
      },
    )
  }

  const ok = status === 'connected'
  return (
    <div className={`agx${ok ? ' ok' : ''}${big ? ' big' : ''}`} data-slot={`agx-${provider}`}>
      <div className="agx-h">
        <div className="grow">
          <b>{name}</b>
          {ok ? (
            <span className="agx-st ok">
              <CheckCircle2Icon className="size-3" aria-hidden="true" />
              Signed in
            </span>
          ) : waiting ? (
            <span className="agx-st">
              <Spinner />
              Signing in… finish it in the window that opened
            </span>
          ) : (
            <span className="agx-st">{status === 'disconnected' ? 'Installed, not signed in' : 'Not installed'}</span>
          )}
        </div>
        {status === 'disconnected' && !waiting ? (
          <button type="button" className="btn btn-primary btn-sm" onClick={signIn} disabled={connect.isPending} data-slot={`agx-signin-${provider}`}>
            {big ? `Sign in to ${name}` : 'Sign in'}
          </button>
        ) : null}
      </div>
      {!ok && !waiting && !failed ? (
        <p className="agx-how">{status === 'disconnected' ? 'Opens the agent’s own sign-in; this page continues by itself.' : 'Install it once, then sign in here.'}</p>
      ) : null}
      {failed ? (
        <div className="agx-how" role="alert">
          <p className="err" style={{ margin: '0 0 8px' }}>{failed}</p>
          {commands ? <CommandBox command={commands.login} /> : null}
        </div>
      ) : null}
      {status === 'not-installed' && commands ? (
        <div className="agx-how cmd">
          <p style={{ margin: '0 0 6px' }}>Run once in a terminal, then come back; cezar checks by itself.</p>
          <CommandBox command={commands.command} />
        </div>
      ) : null}
      {ok && accounts.length > 0 ? (
        <div className="agx-accts">
          {accounts.map((account) => (
            <div key={account.id} className="agx-acct">
              <span className="grow">
                <b>{account.label}</b>
                {account.status?.status && account.status.status !== 'connected' ? <span className="soft"> · not signed in</span> : null}
              </span>
              {account.isDefault ? <span className="agx-def">Default</span> : null}
            </div>
          ))}
        </div>
      ) : null}
      {ok && onAdd ? (
        <button type="button" className="tbtn agx-add" onClick={onAdd} data-slot={`agx-add-${provider}`}>
          <PlusIcon className="size-3" aria-hidden="true" />
          Add an account
        </button>
      ) : null}
    </div>
  )
}
