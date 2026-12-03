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
export type CheckedEndpoint = { endpoint: string; auth: EndpointAuth; models: string[]; state: 'connected' | 'no-credit' };
type CheckProblem = { problem: ApiKeyProblem };
type CatalogResult = { models: string[] };
type CheckOptions = { preferredAuth?: EndpointAuth; inference?: 'required' | 'disabled' };

const MODEL_LIST_LIMIT = 1024 * 1024;
const models = z.object({ data: z.array(z.object({ id: z.string() })) });
const usage = z.object({ output_tokens: z.number().nonnegative() }).nullish();
const outputText = z.object({ type: z.literal('output_text'), text: z.string().min(1) });
const responseMessage = z.object({ type: z.literal('message'), content: z.array(z.unknown()) })
  .refine(({ content }) => content.some((block) => outputText.safeParse(block).success));
const messageText = z.object({ type: z.literal('text'), text: z.string().min(1) });
const completion = z.object({
  output: z.array(z.unknown()),
  status: z.enum(['completed', 'incomplete']).optional(),
  incomplete_details: z.object({ reason: z.string() }).nullish(),
  error: z.null().optional(),
  usage,
}).refine(({ status, incomplete_details, output, usage }) =>
  (status !== 'incomplete' || incomplete_details?.reason === 'max_output_tokens')
  && ((usage?.output_tokens ?? 0) > 0 || output.some((item) => responseMessage.safeParse(item).success)));
const message = z.object({
  content: z.array(z.unknown()),
  type: z.literal('message').optional(),
  error: z.null().optional(),
  usage,
}).refine(({ content, usage }) => (usage?.output_tokens ?? 0) > 0 || content.some((block) => messageText.safeParse(block).success));
const withoutModels = new Set([404, 405, 501]);
const rejectsAuth = (response: Response) => response.status === 401 || response.status === 403;
// These exact APIs document that listing models authenticates the credential.
const authenticatedCatalogs: Record<ApiKeyProvider, string> = {
  claude: 'https://api.anthropic.com',
  codex: 'https://api.openai.com/v1',
};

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

export function checkApiKeyEndpoint(
  provider: ApiKeyProvider,
  input: ApiKeyConnectionInput,
  send?: typeof fetch,
  options?: CheckOptions & { inference?: 'required' },
): Promise<CheckedEndpoint | CheckProblem>;
export function checkApiKeyEndpoint(
  provider: ApiKeyProvider,
  input: ApiKeyConnectionInput,
  send: typeof fetch,
  options: CheckOptions,
): Promise<CheckedEndpoint | CatalogResult | CheckProblem>;
export async function checkApiKeyEndpoint(
  provider: ApiKeyProvider,
  input: ApiKeyConnectionInput,
  send: typeof fetch = fetch,
  options: CheckOptions = {},
): Promise<CheckedEndpoint | CatalogResult | CheckProblem> {
  const endpoint = apiKeyEndpoint(input.endpoint);
  const containsKey = (text: string) => text.includes(input.key);
  if (!endpoint || containsKey(endpoint)) return { problem: 'invalid-url' };
  if (input.model && containsKey(input.model)) return { problem: 'model-check-failed' };
  const claude = provider === 'claude';
  const base = claude ? `${endpoint}/v1` : endpoint;
  // Anthropic's own API uses x-api-key, while gateways may require Bearer.
  const first = options.preferredAuth ?? 'bearer';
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
  const result = (auth: EndpointAuth, ids: string[], state: 'connected' | 'no-credit' = 'connected'): CheckedEndpoint => ({
    endpoint, auth, models: ids, state,
  });
  const attempt = async (path: string, body?: object) => {
    for (const auth of methods) {
      const response = await request(path, auth, body);
      if (!rejectsAuth(response)) return { response, auth };
      void response.body?.cancel().catch(() => undefined);
    }
    return undefined;
  };
  const infer = async (): Promise<CheckedEndpoint | CheckProblem> => {
    if (input.allowInference !== true) return { problem: 'probe-required' };
    const model = input.model;
    if (!model) return { problem: 'model-required' };
    const checked = claude
      ? await attempt('messages', { model, max_tokens: 1, messages: [{ role: 'user', content: 'Hi' }] })
      : await attempt('responses', { model, max_output_tokens: 16, input: 'Hi', store: false });
    if (!checked) return { problem: 'invalid-key' };
    if (!checked.response.ok) {
      void checked.response.body?.cancel().catch(() => undefined);
      if (checked.response.status === 402) {
        return input.saveWithoutCredit && options.inference !== 'required'
          ? result(checked.auth, [model], 'no-credit')
          : { problem: 'no-credit' };
      }
      return { problem: 'model-check-failed' };
    }
    const shape = claude ? message : completion;
    return shape.safeParse(await responseJson(checked.response)).success
      ? result(checked.auth, [model])
      : { problem: 'model-check-failed' };
  };
  try {
    if (options.inference === 'required') return await infer();
    // A compatible gateway's model list can be public or check only the key's format.
    // Require inference at enrollment. A catalog refresh can still use the saved key.
    if (options.inference !== 'disabled' && endpoint !== authenticatedCatalogs[provider]) {
      return input.model ? await infer() : { problem: 'model-required' };
    }
    const listed = await attempt('models');
    if (!listed) return { problem: 'invalid-key' };
    const { response, auth } = listed;
    if (response.status === 402) {
      void response.body?.cancel().catch(() => undefined);
      return options.inference !== 'disabled' && input.saveWithoutCredit ? result(auth, [], 'no-credit') : { problem: 'no-credit' };
    }
    if (response.ok) {
      const parsed = models.safeParse(await responseJson(response));
      if (!parsed.success) return { problem: 'invalid-url' };
      const ids = parsed.data.data.flatMap(({ id }) => {
        const parsedId = apiKeyModelIdSchema.safeParse(id);
        return parsedId.success && !containsKey(parsedId.data) ? [parsedId.data] : [];
      });
      const catalog = [...new Set(ids)].slice(0, 1000);
      return options.inference === 'disabled' ? { models: catalog } : result(auth, catalog);
    }
    void response.body?.cancel().catch(() => undefined);
    if (!withoutModels.has(response.status)) return { problem: response.status < 400 ? 'invalid-url' : 'check-failed' };
    return input.model && options.inference !== 'disabled' ? await infer() : { problem: 'no-models' };
  } catch {
    return { problem: 'unreachable' };
  }
}
