import { useId, useRef, useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { AgentProfile, ApiKeyProblem, ApiKeyProvider } from '@open-mercato/cezar-api-client'
import { connectApiKeyAccount } from '@/api/client'
import { workspaceQueryKeys } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'

export function supportsApiKey(provider: string): provider is ApiKeyProvider {
  return provider === 'claude' || provider === 'codex'
}

export const apiKeyProblemCopy: Record<ApiKeyProblem, string> = {
  'invalid-url': 'Enter the base URL of a compatible API. Use HTTPS, or HTTP for a local endpoint.',
  'unreachable': 'Couldn’t reach the endpoint. Check the URL and try again.',
  'invalid-key': 'The endpoint didn’t accept that key.',
  'no-credit': 'The endpoint is out of credit. You can save the account and check again after adding credit.',
  'no-models': 'The model list couldn’t verify the key. Enter a model ID to check it with a short request the endpoint may bill for.',
  'probe-required': 'Confirm the billable model check to continue.',
  'model-required': 'Enter the ID of a model available at this endpoint.',
  'model-check-failed': 'The endpoint couldn’t run that model. Check the model ID and try again.',
  'check-failed': 'The endpoint couldn’t verify the key. Try again.',
}

export function endpointHost(endpoint: string): string {
  try { return new URL(endpoint).host } catch { return '' }
}

export function ApiKeyProbeModelField({ models = [], required, disabled }: {
  models?: string[]
  required: boolean
  disabled: boolean
}) {
  const listId = useId()
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      Model ID
      <Input name="model" autoComplete="off" spellCheck={false} maxLength={200} required={required}
        disabled={disabled} list={models.length ? listId : undefined}
        placeholder={required ? undefined : 'Use the account’s default for the check'} />
      {models.length ? <datalist id={listId}>{models.map((model) => <option key={model} value={model} />)}</datalist> : null}
    </label>
  )
}

export function apiKeyProbeCost(provider: string): string {
  return `The endpoint may bill for a short request with up to ${provider === 'claude' ? '1 output token' : '16 output tokens'}.`
}

export function ApiKeyForm({ provider, label, account, onSaved, onBack, onBusy }: {
  provider: ApiKeyProvider
  label?: string | undefined
  account?: AgentProfile | undefined
  onSaved: (profile: AgentProfile) => void
  onBack: () => void
  onBusy?: (busy: boolean) => void
}) {
  const query = useQueryClient()
  const keyInput = useRef<HTMLInputElement>(null)
  const running = useRef(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<ApiKeyProblem>()
  const [error, setError] = useState(false)
  const [askModel, setAskModel] = useState(false)
  const requiresInferenceConfirmation = Boolean(account || askModel)
  const costId = useId()
  const defaultEndpoint = provider === 'claude' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1'
  const problemMessage = problem === 'no-credit' && account
    ? `The endpoint is out of credit. ${account.apiKey?.state === 'signed-out' ? 'No key was saved.' : 'The saved key is unchanged.'}`
    : problem ? apiKeyProblemCopy[problem] : 'Could not save the API key. Try again.'
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (running.current || !keyInput.current) return
    const fields = new FormData(event.currentTarget)
    const endpoint = String(fields.get('endpoint') ?? '').trim()
    const model = String(fields.get('model') ?? '').trim()
    const submitter = (event.nativeEvent as SubmitEvent).submitter
    const saveWithoutCredit = submitter?.getAttribute('value') === 'save-without-credit'
    if (requiresInferenceConfirmation && !fields.has('allowInference')) return
    const connection = {
      endpoint,
      key: keyInput.current.value.trim(),
      ...(model ? { model } : {}),
      ...(requiresInferenceConfirmation ? { allowInference: true } : {}),
      ...(saveWithoutCredit ? { saveWithoutCredit } : {}),
    }
    if (!connection.key || !endpoint) return
    running.current = true
    setBusy(true)
    onBusy?.(true)
    setProblem(undefined)
    setError(false)
    try {
      const result = await connectApiKeyAccount(account ? { id: account.id, connection } : { ...connection, provider, ...(label ? { label } : {}) })
      if ('problem' in result) {
        setProblem(result.problem)
        if (result.problem === 'no-models' || result.problem === 'model-required') setAskModel(true)
        if (result.problem === 'invalid-key' && keyInput.current) keyInput.current.value = ''
        return
      }
      if (keyInput.current) keyInput.current.value = ''
      void query.invalidateQueries({ queryKey: workspaceQueryKeys.agentProfiles })
      void query.invalidateQueries({ queryKey: workspaceQueryKeys.agentAccountStatus(result.profile.id) })
      void query.invalidateQueries({ queryKey: workspaceQueryKeys.agentAccountDetails(result.profile.id) })
      onSaved(result.profile)
    } catch {
      setError(true)
    } finally {
      running.current = false
      setBusy(false)
      onBusy?.(false)
    }
  }

  return (
    <form className="flex flex-col gap-3" autoComplete="off" onSubmit={(event) => void submit(event)}>
      <p className="text-sm text-muted-foreground">
        {provider === 'claude' ? 'Anthropic Messages API' : 'OpenAI Responses API'} · Pay per token
      </p>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        Endpoint URL
        <Input name="endpoint" type="url" required maxLength={2048} defaultValue={account?.apiKey?.endpoint || defaultEndpoint}
          disabled={busy} onChange={() => { setAskModel(false); setProblem(undefined) }} className="text-base md:text-sm" />
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        API key
        <Input ref={keyInput} type="password" autoComplete="new-password" spellCheck={false} required maxLength={8192}
          disabled={busy} onChange={() => setProblem(undefined)} className="text-base md:text-sm" />
      </label>
      {requiresInferenceConfirmation ? (
        <div className="flex flex-col gap-2">
          <ApiKeyProbeModelField models={account?.apiKey?.models ?? []} required={askModel} disabled={busy} />
          <p id={costId} className="text-xs text-muted-foreground">{apiKeyProbeCost(provider)}</p>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="allowInference" required disabled={busy} aria-describedby={costId} />
            Run a short billable model check
          </label>
        </div>
      ) : null}
      {problem || error ? (
        <p role="alert" className="text-sm text-danger">{problemMessage}</p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" disabled={busy} onClick={onBack}>{account ? 'Cancel' : 'Back'}</Button>
        {problem === 'no-credit' && !account ? <Button type="submit" variant="outline" value="save-without-credit">Save anyway</Button> : null}
        <Button type="submit" variant="contrast" disabled={busy}>
          {busy ? <><Spinner className="size-3" /> Checking…</> : account ? 'Check and save key' : askModel ? 'Check model and connect' : 'Check and connect'}
        </Button>
      </div>
    </form>
  )
}
