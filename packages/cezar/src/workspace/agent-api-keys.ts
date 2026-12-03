import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import lockfile from 'proper-lockfile';
import { parse, stringify, type TomlTable } from 'smol-toml';
import { z } from 'zod';
import { apiKeyAccountSchema, apiKeyProviderSchema, type ApiKeyAccountState, type ApiKeyConnectionInput, type ApiKeyProblem, type ApiKeyProvider } from '@open-mercato/cezar-contract';
import { checkApiKeyEndpoint, CODEX_ENDPOINT_PROVIDER, codexEndpointConfig, ENDPOINT_ACCOUNT, ENDPOINT_KEY, ENDPOINT_REVISION, ENDPOINT_STATE, ENDPOINT_URL } from '../core/api-key-endpoint.ts';
import { assertCezarHomeWriteIsSandboxed, cezarHomeDir } from '../paths.ts';

const recordSchema = apiKeyAccountSchema.extend({
  revision: z.uuid(),
  auth: z.enum(['bearer', 'x-api-key']),
  ciphertext: z.string().optional(),
  probeModel: z.string().optional(),
});
type KeyRecord = z.infer<typeof recordSchema>;
type AccountRef = { provider: string; id: string; path: string };

const RECORD_LIMIT = 1024 * 1024;

function recordPath(provider: string, id: string): string {
  if (!apiKeyProviderSchema.safeParse(provider).success || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) throw new Error('Invalid API-key account.');
  return join(cezarHomeDir(), 'agent-credentials', `${provider}-${id}.json`);
}

async function readRecord(provider: string, id: string): Promise<KeyRecord | undefined> {
  try {
    const file = await open(recordPath(provider, id), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > RECORD_LIMIT) return;
      return recordSchema.parse(JSON.parse(await file.readFile('utf8')));
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}

export async function apiKeyAccountInfo(account: Pick<AccountRef, 'provider' | 'id'>) {
  const record = await readRecord(account.provider, account.id);
  if (!record) return { endpoint: '', models: [], state: 'signed-out' as const };
  const { endpoint, models, state, lastFour } = record;
  return { endpoint, models, state, ...(lastFour ? { lastFour } : {}) };
}

async function withAccountLock<T>(account: Pick<AccountRef, 'provider' | 'id'>, action: (path: string) => Promise<T>): Promise<T> {
  const path = recordPath(account.provider, account.id);
  assertCezarHomeWriteIsSandboxed(path);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const unlock = await lockfile.lock(path, { realpath: false, retries: { retries: 5, minTimeout: 40, maxTimeout: 200 } });
  try {
    return await action(path);
  } finally {
    await unlock();
  }
}

async function writeToml(path: string, text: string): Promise<void> {
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, text, { flag: 'wx', mode: 0o600 });
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
}

async function configured(account: AccountRef, next: KeyRecord, previous: KeyRecord | undefined, save: () => Promise<void>): Promise<void> {
  const claude = account.provider === 'claude';
  const file = join(account.path, claude ? 'settings.json' : 'config.toml');
  const original = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  const active = next.state !== 'signed-out';
  if (claude) {
    const jsonObject = z.record(z.string(), z.unknown());
    const settings = jsonObject.parse(original === undefined ? {} : JSON.parse(original));
    const env = jsonObject.parse(settings.env ?? {});
    if (active) env.ANTHROPIC_BASE_URL = next.endpoint;
    else if (env.ANTHROPIC_BASE_URL === previous?.endpoint) delete env.ANTHROPIC_BASE_URL;
    if (Object.keys(env).length) settings.env = env;
    else delete settings.env;
    await writeRecord(file, settings);
  } else {
    const config = parse(original ?? '');
    const providers = z.record(z.string(), z.unknown()).parse(config.model_providers ?? {}) as TomlTable;
    if (active) {
      config.model_provider = CODEX_ENDPOINT_PROVIDER;
      config.model_providers = { ...providers, [CODEX_ENDPOINT_PROVIDER]: codexEndpointConfig(next.endpoint) };
    } else {
      if (config.model_provider === CODEX_ENDPOINT_PROVIDER) delete config.model_provider;
      delete providers[CODEX_ENDPOINT_PROVIDER];
      if (Object.keys(providers).length) config.model_providers = providers;
      else delete config.model_providers;
    }
    await writeToml(file, stringify(config));
  }
  try {
    await save();
  } catch (error) {
    if (original === undefined) await rm(file, { force: true });
    else await writeToml(file, original);
    throw error;
  }
}

// Keep process configuration and the keychain out of the runner's import graph.
const vault = async () => new (await import('./secrets.ts')).SecretStore();
const writeRecord = async (path: string, value: unknown) => (await import('./config.ts')).atomicWriteJson(path, value);
const namespace = 'agent-api-key';
const vaultId = (account: Pick<AccountRef, 'provider' | 'id'>) => `${account.provider}:${account.id}`;

export async function saveApiKeyAccount(
  account: AccountRef & { provider: ApiKeyProvider },
  input: ApiKeyConnectionInput,
  checked: Exclude<Awaited<ReturnType<typeof checkApiKeyEndpoint>>, { problem: ApiKeyProblem }>,
): Promise<void> {
  await withAccountLock(account, async (path) => {
    const previous = await readRecord(account.provider, account.id);
    const revision = randomUUID();
    const next: KeyRecord = {
      ...checked, revision,
      // Very short keys should never be disclosed in full.
      ...(input.key.length > 4 ? { lastFour: input.key.slice(-4) } : {}),
      ciphertext: await (await vault()).sealManaged(namespace, `${vaultId(account)}:${revision}`, input.key),
      ...(input.model ? { probeModel: input.model } : {}),
    };
    await configured(account, next, previous, () => writeRecord(path, next));
  });
}

async function decrypt(account: Pick<AccountRef, 'provider' | 'id'>, record: KeyRecord): Promise<string | undefined> {
  if (!record.ciphertext) return;
  return (await vault()).openManaged(namespace, `${vaultId(account)}:${record.revision}`, record.ciphertext).catch(() => undefined);
}

export async function recheckApiKeyAccount(account: AccountRef & { provider: ApiKeyProvider }): Promise<ApiKeyProblem | undefined> {
  const previous = await readRecord(account.provider, account.id);
  if (!previous?.ciphertext) return;
  const key = await decrypt(account, previous);
  const checked = key ? await checkApiKeyEndpoint(account.provider, {
    endpoint: previous.endpoint, key, saveWithoutCredit: true, ...(previous.probeModel ? { model: previous.probeModel } : {}),
  }, fetch, previous.auth) : { problem: 'invalid-key' as const };
  await withAccountLock(account, async (path) => {
    const current = await readRecord(account.provider, account.id);
    if (!current || current.revision !== previous.revision) return;
    if ('problem' in checked) {
      if (checked.problem === 'invalid-key') await writeRecord(path, { ...current, state: 'key-rejected' });
    } else {
      await writeRecord(path, { ...current, auth: checked.auth, state: checked.state, models: checked.models.length ? checked.models : current.models });
    }
  });
  return 'problem' in checked ? checked.problem : checked.state === 'no-credit' ? 'no-credit' : undefined;
}

export async function signOutApiKeyAccount(account: AccountRef): Promise<void> {
  await withAccountLock(account, async (path) => {
    const previous = await readRecord(account.provider, account.id);
    if (!previous?.ciphertext) return;
    const { ciphertext: _ciphertext, lastFour: _lastFour, ...metadata } = previous;
    const next = { ...metadata, revision: randomUUID(), state: 'signed-out' as const };
    // If the account folder was removed externally, the credential must still be removable.
    try {
      await configured(account, next, previous, () => writeRecord(path, next));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await writeRecord(path, next);
    }
  });
}

export async function removeApiKeyAccount(account: Pick<AccountRef, 'provider' | 'id'>): Promise<void> {
  await withAccountLock(account, (path) => rm(path, { force: true }));
}

export async function recordApiKeyFailure(
  account: Pick<AccountRef, 'provider' | 'id'>, revision: string, state: 'no-credit' | 'key-rejected',
): Promise<void> {
  await withAccountLock(account, async (path) => {
    const record = await readRecord(account.provider, account.id);
    if (!record || record.revision !== revision || record.state === state) return;
    await writeRecord(path, { ...record, state });
  });
}

/**
 * Apply only the endpoint's own variables to the launch environment. Profile paths and
 * executable lookup variables come from the normal launch configuration.
 */
export async function applyEndpointAuth(account: AccountRef, env: Record<string, string>): Promise<void> {
  const record = await readRecord(account.provider, account.id);
  if (!record || record.state !== 'connected') {
    env[ENDPOINT_STATE] = record?.state ?? 'signed-out';
    return;
  }
  const key = await decrypt(account, record);
  if (!key) {
    env[ENDPOINT_STATE] = 'signed-out';
    return;
  }
  env[ENDPOINT_ACCOUNT] = account.id;
  env[ENDPOINT_REVISION] = record.revision;
  env[ENDPOINT_URL] = record.endpoint;
  if (account.provider === 'claude') {
    env.ANTHROPIC_BASE_URL = record.endpoint;
    env.ANTHROPIC_API_KEY = record.auth === 'x-api-key' ? key : '';
    env.ANTHROPIC_AUTH_TOKEN = record.auth === 'bearer' ? key : '';
    env.CLAUDE_CODE_USE_BEDROCK = '';
    env.CLAUDE_CODE_USE_VERTEX = '';
    env.CLAUDE_CODE_USE_FOUNDRY = '';
  } else {
    env[ENDPOINT_KEY] = key;
  }
}

export async function apiKeyProviderStatus(provider: import('../core/provider-auth.ts').ProviderId, id: string, knownState?: ApiKeyAccountState): Promise<import('../core/provider-auth.ts').ProviderStatus> {
  const state = knownState ?? (await apiKeyAccountInfo({ provider, id })).state;
  if (state === 'connected') return { provider, profileId: id, status: 'connected' };
  const hint = state === 'no-credit' ? 'The endpoint is out of credit.'
    : state === 'key-rejected' ? 'The endpoint rejected the API key.'
    : 'Connect an API key to use this account.';
  return { provider, profileId: id, status: 'disconnected', hint };
}
