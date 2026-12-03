import { ENDPOINT_ACCOUNT, ENDPOINT_KEY, ENDPOINT_REVISION, ENDPOINT_STATE } from './api-key-endpoint.ts';
import type { AgentBackend, AgentEvent, AgentRunResult, AgentRunSpec, SessionOptions } from './agent-runner.ts';
import { redactDeep, redactSecrets } from './secret-redaction.ts';

const KEY_REJECTED = 'API key endpoint: authentication failed. Replace the API key.';
const OUT_OF_CREDIT = 'API key endpoint: credit balance is too low. Check the endpoint balance.';
const SIGNED_OUT = 'API key endpoint: authentication failed. Connect an API key in Settings.';
const KEY_DETAIL = /\b(?:invalid api key|authentication[_ ]error|invalid[_ ]token|unauthorized|permission[_ ]error)\b/i;
const CREDIT_DETAIL = /\b(?:credit balance is too low|insufficient[_ ](?:quota|funds|credits)|exceeded your current quota|payment required)\b/i;
const STATUS = /(?:\b(?:api error|http(?: status)?|status(?: code)?|unexpected status)\s*[:=]?\s*|^\s*)(401|402|403)\b/i;

export function isApiKeyAccountFailure(error: string | undefined): boolean {
  return [KEY_REJECTED, OUT_OF_CREDIT, SIGNED_OUT].some((message) => error?.includes(message));
}

export function apiKeySession(backend: AgentBackend, spec: AgentRunSpec, onEvent?: (event: AgentEvent) => void, options?: SessionOptions) {
  const env = spec.env;
  const state = env?.[ENDPOINT_STATE];
  if (state) throw new Error(state === 'no-credit' ? OUT_OF_CREDIT : state === 'key-rejected' ? KEY_REJECTED : SIGNED_OUT);
  const id = env?.[ENDPOINT_ACCOUNT];
  const revision = env?.[ENDPOINT_REVISION];
  const key = env?.[ENDPOINT_KEY] || env?.ANTHROPIC_AUTH_TOKEN || env?.ANTHROPIC_API_KEY;
  if (!id || !revision || !key) return;
  const provider = backend === 'claude-cli' ? 'claude' : backend;
  const values = [key];
  let pending: Promise<void> | undefined;
  let previousState: 'no-credit' | 'key-rejected' | undefined;
  const safeError = (text: string) => {
    const status = STATUS.exec(text)?.[1];
    const kind = status === '402' || CREDIT_DETAIL.test(text) ? 'billing' : status || KEY_DETAIL.test(text) ? 'auth' : undefined;
    if (kind !== 'billing' && kind !== 'auth') return redactSecrets(text, values);
    const rejected = kind === 'auth';
    const next = rejected ? 'key-rejected' : 'no-credit';
    if (next !== previousState) {
      previousState = next;
      pending = Promise.resolve(pending)
        .then(async () => (await import('../workspace/agent-api-keys.ts')).recordApiKeyFailure({ id, provider }, revision, next))
        .catch(() => undefined);
    }
    return rejected ? KEY_REJECTED : OUT_OF_CREDIT;
  };
  return {
    onEvent(event: AgentEvent) {
      const safe = event.type === 'error' ? { ...event, message: safeError(event.message) } : redactDeep(event, values);
      if (safe.type === 'usage-status') delete safe.status.limits;
      onEvent?.(safe);
    },
    options: options?.onUiEvent ? {
      ...options,
      onUiEvent: (event: Parameters<NonNullable<SessionOptions['onUiEvent']>>[0]) => options.onUiEvent?.(redactDeep(event, values)),
    } : options,
    async settle(result: Promise<AgentRunResult>) {
      try {
        return redactDeep(await result, values);
      } catch (error) {
        throw new Error(safeError(error instanceof Error ? error.message : String(error)));
      } finally {
        await pending;
      }
    },
  };
}
