import { describe, expect, it, vi } from 'vitest';
import { checkApiKeyEndpoint } from './api-key-endpoint.ts';

const endpoint = 'https://gateway.example.test/v1';
const key = 'fixture-endpoint-credential';
const model = 'vendor/model';
const input = { endpoint, key };

describe('API-key endpoint validation', () => {
  it.each(['public', 'header-only'] as const)('requires separate consent for inference when the catalog is %s', async (catalog) => {
    const send = vi.fn<typeof fetch>(async (_url, init) => {
      if (init?.method === 'POST') return new Response(null, { status: 401 });
      if (catalog === 'header-only' && !new Headers(init?.headers).has('authorization')) return new Response(null, { status: 401 });
      return Response.json({ data: [{ id: model }] });
    });
    await expect(checkApiKeyEndpoint('codex', input, send)).resolves.toEqual({ problem: 'no-models' });
    await expect(checkApiKeyEndpoint('codex', { ...input, model }, send)).resolves.toEqual({ problem: 'probe-required' });
    await expect(checkApiKeyEndpoint('codex', { ...input, model, allowInference: true }, send, { inference: 'disabled' }))
      .resolves.toEqual({ problem: 'no-models' });
    expect(send.mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
    await expect(checkApiKeyEndpoint('codex', { ...input, model, allowInference: true }, send)).resolves.toEqual({ problem: 'invalid-key' });
    expect(send.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });

  it('uses the inexpensive model list for initial setup', async () => {
    const send = vi.fn<typeof fetch>(async (_url, init) => new Headers(init?.headers).get('authorization') === `Bearer ${key}`
      ? Response.json({ data: [{ id: model }] })
      : new Response(null, { status: 401 }));
    await expect(checkApiKeyEndpoint('codex', input, send)).resolves.toMatchObject({ state: 'connected', models: [model] });
    expect(send.mock.calls.map(([url, init]) => [url, init?.method])).toEqual(Array(3).fill([`${endpoint}/models`, undefined]));
    const auth = send.mock.calls.map(([, init]) => new Headers(init?.headers).get('authorization'));
    expect(auth).toEqual([`Bearer ${key}`, null, expect.stringMatching(/^Bearer [\da-f-]{36}$/)]);
  });

  it.each([
    [{ key: 'Q', endpoint: `${endpoint}/tenant-Q` }, 'invalid-url'],
    [{ ...input, key: 'Q', model: `${model}-Q` }, 'model-check-failed'],
  ] as const)('rejects a short credential embedded in metadata (%j)', async (connection, problem) => {
    const send = vi.fn<typeof fetch>();
    await expect(checkApiKeyEndpoint('codex', connection, send)).resolves.toEqual({ problem });
    expect(send).not.toHaveBeenCalled();
  });

  it('filters catalog model IDs containing a short credential and keeps safe IDs', async () => {
    const shortKey = 'Q7';
    const send = vi.fn<typeof fetch>(async (_url, init) => new Headers(init?.headers).get('authorization') === `Bearer ${shortKey}`
      ? Response.json({ data: [{ id: `${model}-${shortKey}` }, { id: shortKey }, { id: model }] })
      : new Response(null, { status: 401 }));
    await expect(checkApiKeyEndpoint('codex', { ...input, key: shortKey }, send))
      .resolves.toMatchObject({ state: 'connected', models: [model] });
  });

  it('requires consent and a model before an inference probe', async () => {
    const send = vi.fn<typeof fetch>();
    const options = { inference: 'required' } as const;
    await expect(checkApiKeyEndpoint('codex', { ...input, model }, send, options)).resolves.toEqual({ problem: 'probe-required' });
    await expect(checkApiKeyEndpoint('codex', { ...input, allowInference: true }, send, options)).resolves.toEqual({ problem: 'model-required' });
    expect(send).not.toHaveBeenCalled();
  });

  it.each([undefined, false])('does not fall back to billable enrollment when consent is %s', async (allowInference) => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 404 }));
    const consent = allowInference === undefined ? {} : { allowInference };
    await expect(checkApiKeyEndpoint('codex', { ...input, model, ...consent }, send))
      .resolves.toEqual({ problem: 'probe-required' });
    expect(send.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([[`${endpoint}/models`, undefined]]);
  });

  it.each([
    { data: [{ id: model }] },
    { output: [] },
    { output: [{ type: 'message' }] },
    { status: 'failed', output: [{ type: 'message' }] },
    { status: 'in_progress', output: [{ type: 'message' }] },
    { status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [{ type: 'message' }] },
    { output: [{ type: 'message' }], error: { code: 'invalid_key' } },
  ])('refuses 200 without successful Responses inference (%j)', async (body) => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json(body));
    await expect(checkApiKeyEndpoint('codex', { ...input, model, allowInference: true }, send, { inference: 'required' }))
      .resolves.toEqual({ problem: 'model-check-failed' });
    expect(send).toHaveBeenCalledExactlyOnceWith(`${endpoint}/responses`, expect.objectContaining({ method: 'POST' }));
  });

  it.each([[401, 'invalid-key'], [402, 'no-credit'], [403, 'invalid-key']] as const)('reports HTTP %s during required inference', async (status, problem) => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status }));
    await expect(checkApiKeyEndpoint('codex', { ...input, model, allowInference: true, saveWithoutCredit: true }, send, { inference: 'required' }))
      .resolves.toEqual({ problem });
  });

  it('accepts a Responses probe that reached its small output limit', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [], usage: { output_tokens: 16 },
    }));
    await expect(checkApiKeyEndpoint('codex', { ...input, model, allowInference: true }, send, { inference: 'required' }))
      .resolves.toMatchObject({ state: 'connected', models: [model] });
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toEqual({ model, input: 'Hi', max_output_tokens: 16, store: false });
  });

  it('tries Anthropic API-key authentication after a bearer rejection', async () => {
    const send = vi.fn<typeof fetch>(async (_url, init) => new Headers(init?.headers).get('x-api-key') === key
      ? Response.json({ type: 'message', content: [{ type: 'text', text: 'Hi' }], stop_reason: 'max_tokens' })
      : new Response(null, { status: 401 }));
    await expect(checkApiKeyEndpoint('claude', { endpoint: 'https://gateway.example.test', key, model, allowInference: true }, send, { inference: 'required' }))
      .resolves.toMatchObject({ state: 'connected', auth: 'x-api-key' });
    expect(send.mock.calls.map(([url]) => url)).toEqual([
      'https://gateway.example.test/v1/messages', 'https://gateway.example.test/v1/messages',
    ]);
  });

  it('keeps the approved no-credit setup for endpoints with no model list', async () => {
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 402 }));
    await expect(checkApiKeyEndpoint('codex', { ...input, model, allowInference: true, saveWithoutCredit: true }, send))
      .resolves.toMatchObject({ state: 'no-credit', models: [model] });
  });
});
