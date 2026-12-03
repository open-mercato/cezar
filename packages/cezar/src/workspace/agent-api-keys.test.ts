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
  const record = (provider = 'codex') => readFile(join(home, 'agent-credentials', `${provider}-work.json`), 'utf8');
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

  it('uses the configured profile model for replacement and keeps advertised models', async () => {
    await seed();
    await writeFile(join(path, 'config.toml'), 'model = "profile/preferred-model"\n');
    const send = vi.fn<typeof fetch>().mockImplementation(async () => success());
    vi.stubGlobal('fetch', send);
    const input = { endpoint, key: replacement, allowInference: true };
    await expect(keyVault.replaceApiKeyAccount(account(), input)).resolves.toBeUndefined();
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toMatchObject({ model: 'profile/preferred-model' });
    expect((await keyVault.apiKeyAccountInfo(account())).models).toEqual(['profile/preferred-model', model]);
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
    await expect(keyVault.recheckApiKeyAccount(account(), input, 'manager/configured-model')).resolves.toBeUndefined();
    expect(JSON.parse(String(send.mock.calls[3]?.[1]?.body))).toMatchObject({ model: input.model });
    const env: Record<string, string> = {};
    await keyVault.applyEndpointAuth(account(), env);
    expect(env[ENDPOINT_KEY]).toBe(key);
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

  it.each(['sign-out', 'removal'] as const)('cannot restore a credential after %s while replacement is in flight', async (action) => {
    await seed();
    const response = deferred<Response>();
    const started = deferred<void>();
    vi.stubGlobal('fetch', vi.fn(() => {
      started.resolve();
      return response.promise;
    }));
    const pending = keyVault.replaceApiKeyAccount(account(), { endpoint, key: replacement, allowInference: true });
    await started.promise;
    if (action === 'sign-out') await keyVault.signOutApiKeyAccount(account());
    else await keyVault.removeApiKeyAccount(account());
    response.resolve(success());
    await expect(pending).resolves.toBe('check-failed');
    const env: Record<string, string> = {};
    await keyVault.applyEndpointAuth(account(), env);
    expect(env).toEqual({ [ENDPOINT_STATE]: 'signed-out' });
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
});
