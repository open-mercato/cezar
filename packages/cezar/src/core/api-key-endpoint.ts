import { z } from 'zod';
import { apiKeyModelIdSchema, type ApiKeyConnectionInput, type ApiKeyProblem, type ApiKeyProvider } from '@open-mercato/cezar-contract';

// Internal per-launch environment fields. The runner consumes the metadata before spawning.
export const ENDPOINT_ACCOUNT = 'CEZAR_ENDPOINT_ACCOUNT';
export const ENDPOINT_REVISION = 'CEZAR_ENDPOINT_REVISION';
export const ENDPOINT_URL = 'CEZAR_ENDPOINT_URL';
export const ENDPOINT_STATE = 'CEZAR_ENDPOINT_STATE';
export const ENDPOINT_KEY = 'CEZAR_ENDPOINT_API_KEY';
export const CODEX_ENDPOINT_PROVIDER = 'cezar-endpoint';

export function codexEndpointConfig(baseUrl: string) {
  return { name: 'API key endpoint', base_url: baseUrl, env_key: ENDPOINT_KEY, wire_api: 'responses', requires_openai_auth: false, supports_websockets: false };
}

export type EndpointAuth = 'bearer' | 'x-api-key';
type EndpointCheck =
  | { endpoint: string; auth: EndpointAuth; models: string[]; state: 'connected' | 'no-credit' }
  | { problem: ApiKeyProblem };

const MODEL_LIST_LIMIT = 1024 * 1024;
const models = z.object({ data: z.array(z.object({ id: z.string() })) });
const completion = z.object({ output: z.array(z.unknown()) });
const message = z.object({ content: z.array(z.unknown()) });
const withoutModels = new Set([404, 405, 501]);

export function apiKeyEndpoint(input: string): string | undefined {
  try {
    const url = new URL(input);
    if (url.username || url.password || url.search || url.hash) return;
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return;
    return url.href.replace(/\/+$/, '');
  } catch {
    return undefined;
  }
}

async function responseJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MODEL_LIST_LIMIT) return undefined;
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch {
    return undefined;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

export async function checkApiKeyEndpoint(
  provider: ApiKeyProvider,
  input: ApiKeyConnectionInput,
  send: typeof fetch = fetch,
  preferredAuth?: EndpointAuth,
): Promise<EndpointCheck> {
  const endpoint = apiKeyEndpoint(input.endpoint);
  const containsKey = (text: string) => text === input.key || (input.key.length >= 8 && text.includes(input.key));
  if (!endpoint || containsKey(endpoint)) return { problem: 'invalid-url' };
  const claude = provider === 'claude';
  const base = claude ? `${endpoint}/v1` : endpoint;
  // Anthropic's own API uses x-api-key, while gateways may require Bearer.
  const first = preferredAuth ?? 'bearer';
  const methods: EndpointAuth[] = claude ? [first, first === 'bearer' ? 'x-api-key' : 'bearer'] : ['bearer'];
  const signal = AbortSignal.timeout(10_000);
  const request = (path: string, auth: EndpointAuth, body?: object) => send(`${base}/${path}`, {
    redirect: 'manual',
    signal,
    headers: {
      ...(auth === 'bearer' ? { Authorization: `Bearer ${input.key}` } : { 'x-api-key': input.key }),
      ...(claude ? { 'anthropic-version': '2023-06-01' } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
  const result = (auth: EndpointAuth, ids: string[], state: 'connected' | 'no-credit' = 'connected'): EndpointCheck => ({
    endpoint, auth, models: [...new Set(ids)].slice(0, 1000), state,
  });
  const attempt = async (path: string, body?: object) => {
    for (const auth of methods) {
      const response = await request(path, auth, body);
      if (response.status !== 401 && response.status !== 403) return { response, auth };
      void response.body?.cancel().catch(() => undefined);
    }
    return undefined;
  };
  try {
    const listed = await attempt('models');
    if (!listed) return { problem: 'invalid-key' };
    const { response, auth } = listed;
    if (response.status === 402) {
      void response.body?.cancel().catch(() => undefined);
      return input.saveWithoutCredit ? result(auth, [], 'no-credit') : { problem: 'no-credit' };
    }
    if (response.ok) {
      const parsed = models.safeParse(await responseJson(response));
      if (!parsed.success) return { problem: 'invalid-url' };
      const ids = parsed.data.data.flatMap(({ id }) =>
        apiKeyModelIdSchema.safeParse(id).success && !containsKey(id) ? [id] : []);
      return result(auth, ids);
    }
    void response.body?.cancel().catch(() => undefined);
    if (!withoutModels.has(response.status)) return { problem: response.status < 400 ? 'invalid-url' : 'check-failed' };
    if (!input.model) return { problem: 'no-models' };
    if (containsKey(input.model)) return { problem: 'model-check-failed' };
    const checked = claude
      ? await attempt('messages', { model: input.model, max_tokens: 1, messages: [{ role: 'user', content: 'Hi' }] })
      : await attempt('responses', { model: input.model, max_output_tokens: 16, input: 'Hi', store: false });
    if (!checked) return { problem: 'invalid-key' };
    if (checked.response.status === 402) {
      void checked.response.body?.cancel().catch(() => undefined);
      return input.saveWithoutCredit ? result(checked.auth, [input.model], 'no-credit') : { problem: 'no-credit' };
    }
    if (!checked.response.ok) {
      void checked.response.body?.cancel().catch(() => undefined);
      return { problem: 'model-check-failed' };
    }
    const shape = claude ? message : completion;
    return shape.safeParse(await responseJson(checked.response)).success
      ? result(checked.auth, [input.model])
      : { problem: 'model-check-failed' };
  } catch {
    return { problem: 'unreachable' };
  }
}
