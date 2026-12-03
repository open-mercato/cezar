import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'smol-toml';
import { ENDPOINT_KEY, ENDPOINT_REVISION, ENDPOINT_STATE } from '../core/api-key-endpoint.ts';
import * as keyVault from './agent-api-keys.ts';
import * as config from './config.ts';

const endpoint = 'https://gateway.example.test/v1';
const key = 'fixture-original-key';
const replacement = 'fixture-replacement-key';
const model = 'vendor/listed-model';
const created = { endpoint, auth: 'bearer', state: 'connected', models: [model] } as const;
const success = () => Response.json({
  status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hi' }] }],
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

describe('API-key vault lifecycle', () => {
  let home: string;
  let path: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'cez-api-key-vault-'));
    vi.stubEnv('CEZ_HOME', home);
    path = join(home, 'agent-home');
    await mkdir(path);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await rm(home, { recursive: true, force: true });
  });

  const account = (provider: 'claude' | 'codex' = 'codex') => ({ provider, id: 'work', path });
  const recordFile = (provider = 'codex') => join(home, 'agent-credentials', `${provider}-work.json`);
  const record = (provider = 'codex') => readFile(recordFile(provider), 'utf8');
  const seed = async (provider: 'claude' | 'codex' = 'codex') => {
    const address = provider === 'claude' ? 'https://gateway.example.test' : endpoint;
    await keyVault.saveApiKeyAccount(account(provider), { endpoint: address, key }, { ...created, endpoint: address, models: [model] });
    const env: Record<string, string> = {};
    await keyVault.applyEndpointAuth(account(provider), env);
    return env;
  };
  const hold = async () => {
    const env = await seed();
    await keyVault.recordApiKeyFailure(account(), env[ENDPOINT_REVISION]!, 'no-credit');
    return env[ENDPOINT_REVISION]!;
  };

  const legacyShortKey = 'q8z7x';
  const legacyModel = `vendor/echo-${legacyShortKey}`;
  const seedLegacyMetadata = async (address = endpoint) => {
    await keyVault.saveApiKeyAccount(account(), { endpoint, key: legacyShortKey }, { ...created, models: [model] });
    const stored = JSON.parse(await record());
    delete stored.metadataVerified;
    await writeFile(recordFile(), JSON.stringify({ ...stored, endpoint: address, models: [legacyModel, model] }));
  };

  it('keeps old credential echoes out of account metadata and launch arguments', async () => {
    await seedLegacyMetadata(`${endpoint}/${legacyShortKey}`);
    const info = await keyVault.apiKeyAccountInfo(account());
    expect(info.endpoint).toBe('');
    expect(info.models).toEqual([model]);
    const env: Record<string, string> = {};
    await keyVault.applyEndpointAuth(account(), env);
    expect(env).toEqual({ [ENDPOINT_STATE]: 'key-rejected' });
  });

  it.each(['paid', 'free'] as const)('drops old credential echoes from the saved model list after a %s check', async (check) => {
    await seedLegacyMetadata();
    const send = vi.fn<typeof fetch>().mockResolvedValue(check === 'paid' ? success() : Response.json({ data: [{ id: legacyModel }] }));
    vi.stubGlobal('fetch', send);
    const input = check === 'paid' ? { allowInference: true as const, model } : undefined;
    await expect(keyVault.recheckApiKeyAccount(account(), input)).resolves.toBeUndefined();
    expect(JSON.parse(await record()).models).toEqual([model]);
    expect((await keyVault.apiKeyAccountInfo(account())).models).toEqual([model]);
  });

  it('keeps a credit hold during a free recheck of a public model list', async () => {
    await hold();
    const before = await record();
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ id: model }] }));
    vi.stubGlobal('fetch', send);
    await expect(keyVault.recheckApiKeyAccount(account())).resolves.toBe('no-credit');
    expect(await record()).toBe(before);
    expect(send).not.toHaveBeenCalled();
  });

  it('does not drop a credit hold when a late session also reports an auth failure', async () => {
    const revision = await hold();
    await keyVault.recordApiKeyFailure(account(), revision, 'key-rejected');
    expect((await keyVault.apiKeyAccountInfo(account())).state).toBe('no-credit');
  });

  it('requires successful inference to restore a rejected key', async () => {
    const env = await seed();
    await keyVault.recordApiKeyFailure(account(), env[ENDPOINT_REVISION]!, 'key-rejected');
    const before = await record();
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: [{ id: model }] }))
      .mockResolvedValueOnce(success());
    vi.stubGlobal('fetch', send);
    await expect(keyVault.recheckApiKeyAccount(account())).resolves.toBe('invalid-key');
    expect(send).not.toHaveBeenCalled();
    const input = { allowInference: true } as const;
    await expect(keyVault.recheckApiKeyAccount(account(), input)).resolves.toBe('model-check-failed');
    expect(await record()).toBe(before);
    await expect(keyVault.recheckApiKeyAccount(account(), input)).resolves.toBeUndefined();
    expect((await keyVault.apiKeyAccountInfo(account())).state).toBe('connected');
  });

  it.each([401, 402, 403, 200])('preserves the prior key and hold when replacement returns HTTP %s without successful inference', async (status) => {
    await hold();
    const before = await record();
    const beforeConfig = await readFile(join(path, 'config.toml'), 'utf8');
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ id: model }] }, { status }));
    vi.stubGlobal('fetch', send);
    const input = { endpoint, key: replacement, allowInference: true, saveWithoutCredit: true };
    const problem = status === 401 || status === 403 ? 'invalid-key' : status === 402 ? 'no-credit' : 'model-check-failed';
    await expect(keyVault.replaceApiKeyAccount(account(), input)).resolves.toBe(problem);
    expect(send).toHaveBeenCalledExactlyOnceWith(`${endpoint}/responses`, expect.anything());
    expect(await record()).toBe(before);
    expect(await readFile(join(path, 'config.toml'), 'utf8')).toBe(beforeConfig);
  });

  it.each([endpoint, 'https://other.example.test/v1'])('keeps only the model verified under the replacement key for %s', async (address) => {
    await seed();
    await writeFile(join(path, 'config.toml'), 'model = "profile/preferred-model"\n');
    const send = vi.fn<typeof fetch>().mockImplementation(async () => success());
    vi.stubGlobal('fetch', send);
    const input = { endpoint: address, key: replacement, allowInference: true };
    await expect(keyVault.replaceApiKeyAccount(account(), input)).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledExactlyOnceWith(`${address}/responses`, expect.objectContaining({
      headers: expect.objectContaining({ Authorization: `Bearer ${replacement}` }),
    }));
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toMatchObject({ model: 'profile/preferred-model' });
    expect(await keyVault.apiKeyAccountInfo(account())).toMatchObject({ endpoint: address, models: ['profile/preferred-model'] });
    const env: Record<string, string> = {};
    await keyVault.applyEndpointAuth(account(), env);
    expect(env[ENDPOINT_KEY]).toBe(replacement);
    expect(await record()).not.toContain(replacement);
  });

  it('keeps the hold after failed inference and opens it after an explicit model runs', async () => {
    await hold();
    const before = await record();
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 402 }))
      .mockResolvedValueOnce(Response.json({ data: [{ id: model }] }))
      .mockResolvedValueOnce(success());
    vi.stubGlobal('fetch', send);
    const input = { allowInference: true, model: 'author/selected-model' } as const;
    for (const problem of ['invalid-key', 'no-credit', 'model-check-failed']) {
      await expect(keyVault.recheckApiKeyAccount(account(), input)).resolves.toBe(problem);
      expect(await record()).toBe(before);
    }
    await expect(keyVault.recheckApiKeyAccount(account(), input)).resolves.toBeUndefined();
    expect(JSON.parse(String(send.mock.calls[3]?.[1]?.body))).toMatchObject({ model: input.model });
    const env: Record<string, string> = {};
    await keyVault.applyEndpointAuth(account(), env);
    expect(env[ENDPOINT_KEY]).toBe(key);
    expect((await keyVault.apiKeyAccountInfo(account())).state).toBe('connected');
  });

  it('asks for a model when the account has several candidates and no stored default', async () => {
    await keyVault.saveApiKeyAccount(account(), { endpoint, key }, { ...created, models: [model, 'vendor/other-model'] });
    const send = vi.fn<typeof fetch>().mockImplementation(async () => success());
    vi.stubGlobal('fetch', send);
    await expect(keyVault.recheckApiKeyAccount(account(), { allowInference: true })).resolves.toBe('model-required');
    await expect(keyVault.replaceApiKeyAccount(account(), { endpoint, key: replacement, allowInference: true })).resolves.toBe('model-required');
    expect(send).not.toHaveBeenCalled();
    await expect(keyVault.recheckApiKeyAccount(account(), { allowInference: true, model })).resolves.toBeUndefined();
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toMatchObject({ model });
  });

  it('reports an unavailable model list without changing a connected account or running inference', async () => {
    await seed();
    const before = await record();
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', send);
    await expect(keyVault.recheckApiKeyAccount(account())).resolves.toBe('no-models');
    expect(await record()).toBe(before);
    expect(send.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([[`${endpoint}/models`, undefined]]);
  });

  it('ignores a failure from before recovery and records a failure from a later launch', async () => {
    const oldRevision = await hold();
    const { ciphertext } = JSON.parse(await record());
    vi.stubGlobal('fetch', vi.fn(async () => success()));
    await expect(keyVault.recheckApiKeyAccount(account(), { allowInference: true })).resolves.toBeUndefined();
    await keyVault.recordApiKeyFailure(account(), oldRevision, 'no-credit');
    expect((await keyVault.apiKeyAccountInfo(account())).state).toBe('connected');
    const env: Record<string, string> = {};
    await keyVault.applyEndpointAuth(account(), env);
    expect(env[ENDPOINT_REVISION]).not.toBe(oldRevision);
    expect(env[ENDPOINT_KEY]).toBe(key);
    expect(JSON.parse(await record())).toMatchObject({ ciphertext });
    await keyVault.recordApiKeyFailure(account(), env[ENDPOINT_REVISION]!, 'key-rejected');
    expect((await keyVault.apiKeyAccountInfo(account())).state).toBe('key-rejected');
    await keyVault.signOutApiKeyAccount(account());
    await keyVault.recordApiKeyFailure(account(), env[ENDPOINT_REVISION]!, 'no-credit');
    expect((await keyVault.apiKeyAccountInfo(account())).state).toBe('signed-out');
  });

  it('discards a late failed catalog check after a paid check succeeds', async () => {
    await seed();
    const response = deferred<Response>();
    const started = deferred<void>();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementationOnce(() => {
      started.resolve();
      return response.promise;
    }).mockImplementation(async () => success()));
    const pending = keyVault.recheckApiKeyAccount(account());
    await started.promise;
    await expect(keyVault.recheckApiKeyAccount(account(), { allowInference: true })).resolves.toBeUndefined();
    response.resolve(new Response(null, { status: 402 }));
    await expect(pending).resolves.toBe('check-failed');
    expect((await keyVault.apiKeyAccountInfo(account())).state).toBe('connected');
  });

  it('keeps a credit hold recorded while a free model-list check is in flight', async () => {
    const env = await seed();
    const response = deferred<Response>();
    const started = deferred<void>();
    vi.stubGlobal('fetch', vi.fn(() => {
      started.resolve();
      return response.promise;
    }));
    const pending = keyVault.recheckApiKeyAccount(account());
    await started.promise;
    await keyVault.recordApiKeyFailure(account(), env[ENDPOINT_REVISION]!, 'no-credit');
    response.resolve(Response.json({ data: [{ id: model }] }));
    await pending;
    expect((await keyVault.apiKeyAccountInfo(account())).state).toBe('no-credit');
  });

  it.each([
    ['sign-out', 'connected'],
    ['removal', 'connected'],
    ['removal', 'missing'],
  ] as const)('cannot restore a credential after %s while replacement is in flight from a %s record', async (action, state) => {
    await seed();
    if (state === 'missing') await rm(recordFile());
    const response = deferred<Response>();
    const started = deferred<void>();
    vi.stubGlobal('fetch', vi.fn(() => {
      started.resolve();
      return response.promise;
    }));
    const pending = keyVault.replaceApiKeyAccount(account(), { endpoint, key: replacement, model, allowInference: true });
    await started.promise;
    if (action === 'sign-out') await keyVault.signOutApiKeyAccount(account());
    else await keyVault.removeApiKeyAccount(account());
    response.resolve(success());
    await expect(pending).resolves.toBe('check-failed');
    const env: Record<string, string> = {};
    await keyVault.applyEndpointAuth(account(), env);
    expect(env).toEqual({ [ENDPOINT_STATE]: 'signed-out' });
  });

  it.each(['signed-out', 'missing', 'corrupt'] as const)('fences a reconnect on sign-out when the credential record is %s', async (state) => {
    await seed();
    if (state === 'signed-out') await keyVault.signOutApiKeyAccount(account());
    if (state === 'missing') await rm(recordFile());
    if (state === 'corrupt') await writeFile(recordFile(), '{malformed');

    const response = deferred<Response>();
    const started = deferred<void>();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementationOnce(() => {
      started.resolve();
      return response.promise;
    }).mockImplementation(async () => success()));
    const input = { endpoint, key: replacement, model, allowInference: true };
    const pending = keyVault.replaceApiKeyAccount(account(), input);
    await started.promise;
    await expect(keyVault.signOutApiKeyAccount(account())).resolves.toEqual({});
    response.resolve(success());
    await expect(pending).resolves.toBe('check-failed');
    expect(await keyVault.apiKeyAccountInfo(account())).toEqual({
      endpoint: state === 'signed-out' ? endpoint : '', models: state === 'signed-out' ? [model] : [], state: 'signed-out',
    });
    expect(parse(await readFile(join(path, 'config.toml'), 'utf8'))).toEqual({});

    await expect(keyVault.replaceApiKeyAccount(account(), input)).resolves.toBeUndefined();
    const env: Record<string, string> = {};
    await keyVault.applyEndpointAuth(account(), env);
    expect(env[ENDPOINT_KEY]).toBe(replacement);
  });

  it.each([
    ['claude', 'settings.json', '{malformed'],
    ['codex', 'config.toml', '[malformed'],
  ] as const)('revokes the key with malformed %s config', async (provider, name, malformed) => {
    await seed(provider);
    const file = join(path, name);
    await writeFile(file, malformed);
    await expect(keyVault.signOutApiKeyAccount(account(provider))).resolves.toMatchObject({ warning: expect.stringContaining('saved key was removed') });
    expect(await readFile(file, 'utf8')).toBe(malformed);
    expect(JSON.parse(await record(provider))).not.toHaveProperty('ciphertext');
    expect(await keyVault.apiKeyAccountInfo(account(provider))).toMatchObject({ state: 'signed-out' });
  });

  it('revokes before cleanup when the config cannot be written', async () => {
    await seed('claude');
    const file = join(path, 'settings.json');
    const before = await readFile(file, 'utf8');
    const write = config.atomicWriteJson;
    let credentialWasRevoked = false;
    const spy = vi.spyOn(config, 'atomicWriteJson').mockImplementation(async (destination, value) => {
      if (destination === file) {
        credentialWasRevoked = !Object.hasOwn(JSON.parse(await record('claude')), 'ciphertext');
        throw Object.assign(new Error('Read-only file system'), { code: 'EROFS' });
      }
      return write(destination, value);
    });
    await expect(keyVault.signOutApiKeyAccount(account('claude'))).resolves.toHaveProperty('warning');
    expect(credentialWasRevoked).toBe(true);
    expect(await readFile(file, 'utf8')).toBe(before);
    expect(JSON.parse(await record('claude'))).not.toHaveProperty('ciphertext');
    spy.mockRestore();
    await expect(keyVault.signOutApiKeyAccount(account('claude'))).resolves.toEqual({});
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({});
  });

  it('removes only the managed endpoint settings on sign-out', async () => {
    const file = join(path, 'config.toml');
    await writeFile(file, 'model = "chosen/model"\n[model_providers.custom]\nname = "Custom"\nbase_url = "https://other.example.test"\n');
    await seed();
    await expect(keyVault.signOutApiKeyAccount(account())).resolves.toEqual({});
    expect(parse(await readFile(file, 'utf8'))).toEqual({
      model: 'chosen/model', model_providers: { custom: { name: 'Custom', base_url: 'https://other.example.test' } },
    });
  });

  it('removes Codex managed endpoint settings after revoking a corrupt record', async () => {
    const file = join(path, 'config.toml');
    await writeFile(file, 'model_provider = "custom"\n[model_providers.custom]\nname = "Custom"\n');
    await seed();
    await writeFile(file, (await readFile(file, 'utf8')).replace('model_provider = "cezar-endpoint"', 'model_provider = "custom"'));
    await writeFile(recordFile(), '{malformed');
    await expect(keyVault.signOutApiKeyAccount(account())).resolves.toEqual({});
    expect(await keyVault.apiKeyAccountInfo(account())).toEqual({ endpoint: '', models: [], state: 'signed-out' });
    expect(parse(await readFile(file, 'utf8'))).toEqual({
      model_provider: 'custom', model_providers: { custom: { name: 'Custom' } },
    });
  });

  it('retries Codex config cleanup after revoking a corrupt record with a warning', async () => {
    await seed();
    const file = join(path, 'config.toml');
    const before = await readFile(file, 'utf8');
    await writeFile(recordFile(), '{malformed');
    await expect(keyVault.signOutApiKeyAccount(account(), { cleanupConfig: false })).resolves.toHaveProperty('warning');
    const env: Record<string, string> = {};
    await keyVault.applyEndpointAuth(account(), env);
    expect(env).toEqual({ [ENDPOINT_STATE]: 'signed-out' });
    expect(await readFile(file, 'utf8')).toBe(before);
    await expect(keyVault.signOutApiKeyAccount(account())).resolves.toEqual({});
    expect(parse(await readFile(file, 'utf8'))).toEqual({});
  });
});
