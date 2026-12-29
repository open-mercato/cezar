import { StreamRedaction } from '../runs/stream-redaction.ts';
import { ENDPOINT_ACCOUNT, ENDPOINT_KEY, ENDPOINT_REVISION, ENDPOINT_STATE } from './api-key-endpoint.ts';
import type { AgentBackend, AgentEvent, AgentRunResult, AgentRunSpec, SessionOptions } from './agent-runner.ts';
import { CredentialPublication } from './secret-redaction.ts';
import type { UiEvent } from './ui-events.ts';

const KEY_REJECTED = 'API key endpoint: authentication failed. Replace the API key.';
const OUT_OF_CREDIT = 'API key endpoint: credit balance is too low. Check the endpoint balance.';
const SIGNED_OUT = 'API key endpoint: authentication failed. Connect an API key in Settings.';
const KEY_DETAIL = /\b(?:invalid api key|authentication[_ ]error|invalid[_ ]token|unauthorized|permission[_ ]error)\b/i;
const CREDIT_DETAIL = /\b(?:credit balance is too low|insufficient[_ ](?:quota|funds|credits)|exceeded your current quota|payment required)\b/i;
const STATUS = /(?:\b(?:api error|http(?: status)?|status(?: code)?|unexpected status)\s*[:=]?\s*|^\s*)(401|402|403)\b/i;

export function isApiKeyAccountFailure(error: string | undefined): boolean {
  return [KEY_REJECTED, OUT_OF_CREDIT, SIGNED_OUT].some((message) => error?.includes(message));
}

export interface ApiKeySessionOptions extends SessionOptions {
  /** The Manager appends text deltas across item IDs until v1 replaces its draft. */
  joinTextDeltas?: boolean;
}

/** Resolve the managed credential from a launch spec without reading host env. */
export function managedApiKeyFromEnv(env: AgentRunSpec['env']) {
  const id = env?.[ENDPOINT_ACCOUNT];
  const revision = env?.[ENDPOINT_REVISION];
  const key = env?.[ENDPOINT_KEY] || env?.ANTHROPIC_AUTH_TOKEN || env?.ANTHROPIC_API_KEY;
  if (id && revision && key) return { id, revision, key };
}

export function apiKeySession(backend: AgentBackend, spec: AgentRunSpec, onEvent?: (event: AgentEvent) => void, options?: ApiKeySessionOptions) {
  const state = spec.env?.[ENDPOINT_STATE];
  if (state) throw new Error(state === 'no-credit' ? OUT_OF_CREDIT : state === 'key-rejected' ? KEY_REJECTED : SIGNED_OUT);
  const managed = managedApiKeyFromEnv(spec.env);
  if (!managed && !spec.publication?.hasRegisteredCredentials) return;
  const provider = backend === 'claude-cli' ? 'claude' : backend;
  const publication = spec.publication ?? new CredentialPublication();
  if (managed) publication.register([managed.key]);
  const streamId = managed?.id ?? '';
  const stream = options?.onUiEvent ? new StreamRedaction({ joinTextDeltas: options.joinTextDeltas, awaitResultText: true }) : undefined;
  let failed = false;
  const discard = () => {
    failed = true;
    stream?.clear(streamId);
  };
  const drain = (boundary: Pick<UiEvent, 'type'> | UiEvent, resultText?: string) => {
    if (failed) return;
    for (const tail of stream?.drain(streamId, boundary, resultText) ?? []) {
      options?.onUiEvent?.(publication.redactEvent(tail));
    }
  };
  let pending: Promise<void> | undefined;
  let previousState: 'no-credit' | 'key-rejected' | undefined;
  const safeError = (text: string) => {
    const status = STATUS.exec(text)?.[1];
    const kind = status === '402' || CREDIT_DETAIL.test(text) ? 'billing' : status || KEY_DETAIL.test(text) ? 'auth' : undefined;
    if (!managed || !kind) return publication.redactText(text);
    const rejected = kind === 'auth';
    const next = rejected ? 'key-rejected' : 'no-credit';
    if (next !== previousState) {
      previousState = next;
      pending = Promise.resolve(pending)
        .then(async () => (await import('../workspace/agent-api-keys.ts')).recordApiKeyFailure({ id: managed.id, provider }, managed.revision, next))
        .catch(() => undefined);
    }
    return rejected ? KEY_REJECTED : OUT_OF_CREDIT;
  };
  const startError = (error: unknown) => {
    discard();
    return new Error(safeError(error instanceof Error ? error.message : String(error)));
  };
  return {
    publication,
    onEvent(event: AgentEvent) {
      if (event.type === 'error') discard();
      if (event.type === 'text' && options?.joinTextDeltas) stream?.clearText(streamId);
      // v1 text is emitted in complete blocks. The v1 lifecycle also backs up
      // the v2 drain, with ambiguous text tails held until the result settles.
      if (event.type === 'turn-end') drain({ type: 'turn.completed' });
      if (event.type === 'done') drain({ type: 'session.ended' });
      const safe = event.type === 'error' ? { ...event, message: safeError(event.message) } : publication.redactEvent(event);
      if (managed && safe.type === 'usage-status') delete safe.status.limits;
      onEvent?.(safe);
    },
    options: stream ? {
      ...options,
      onUiEvent: (event: UiEvent) => {
        if (event.type === 'turn.started') failed = false;
        if ((event.type === 'session.error' && event.fatal) ||
            (event.type === 'turn.completed' && event.stopReason === 'error') ||
            (event.type === 'session.ended' && event.reason === 'error')) discard();
        if (failed && event.type === 'item.delta') return;
        drain(event);
        options?.onUiEvent?.(publication.redactEvent(failed ? event : stream.transform(streamId, event, publication)));
      },
    } : options,
    startError,
    async settle(result: Promise<AgentRunResult>) {
      try {
        const completed = await result;
        const safe = publication.redactResult(completed);
        drain({ type: 'session.ended' }, completed.text);
        return safe;
      } catch (error) {
        throw startError(error);
      } finally {
        await pending;
      }
    },
  };
}
