import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import lockfile from 'proper-lockfile';
import { parse, stringify, type TomlTable } from 'smol-toml';
import { z } from 'zod';
import { apiKeyAccountSchema, apiKeyModelIdSchema, apiKeyProviderSchema, type ApiKeyAccountState, type ApiKeyConnectionInput, type ApiKeyProblem, type ApiKeyProvider, type ApiKeyRecheckInput } from '@open-mercato/cezar-contract';
import { apiKeyEndpoint, checkApiKeyEndpoint, CODEX_ENDPOINT_PROVIDER, codexEndpointConfig, ENDPOINT_ACCOUNT, ENDPOINT_KEY, ENDPOINT_REVISION, ENDPOINT_STATE, ENDPOINT_URL } from '../core/api-key-endpoint.ts';
import { assertCezarHomeWriteIsSandboxed, cezarHomeDir } from '../paths.ts';

const recordSchema = apiKeyAccountSchema.extend({
  revision: z.uuid(),
  // A verified recovery fences older checks and launches without changing the ciphertext binding.
  observationRevision: z.uuid().optional(),
  auth: z.enum(['bearer', 'x-api-key']),
  ciphertext: z.string().optional(),
  probeModel: z.string().optional(),
  metadataVerified: z.literal(true).optional(),
});
type KeyRecord = z.infer<typeof recordSchema>;
type AccountRef = { provider: string; id: string; path: string; addedAt?: string };
type KeyAccountRef = AccountRef & { provider: ApiKeyProvider };
type AccountIdentity = Pick<AccountRef, 'provider' | 'id' | 'addedAt'>;
type CheckedKey = Exclude<Awaited<ReturnType<typeof checkApiKeyEndpoint>>, { problem: ApiKeyProblem }>;

const RECORD_LIMIT = 1024 * 1024;
const configObject = z.record(z.string(), z.unknown());
const signOutWarning = 'The saved key was removed, but the endpoint could not be removed from the account config.';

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
  // Older records could contain short keys echoed as model IDs or in the URL.
  const key = record.metadataVerified ? undefined : await decrypt(account, record);
  return {
    endpoint: record.metadataVerified || (key && !endpoint.includes(key)) ? endpoint : '',
    models: record.metadataVerified ? models : key ? modelsWithoutKey(models, key) : [],
    state, ...(lastFour ? { lastFour } : {}),
  };
}

export async function apiKeyAccountState(account: AccountIdentity): Promise<ApiKeyAccountState> {
  return (await readRecord(account.provider, account.id))?.state ?? 'signed-out';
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

const accountConfigPath = (account: AccountRef) => join(account.path, account.provider === 'claude' ? 'settings.json' : 'config.toml');

async function updateEndpointConfig(account: AccountRef, endpoint: string | undefined, previousEndpoint?: string) {
  const claude = account.provider === 'claude';
  const file = accountConfigPath(account);
  const original = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (!endpoint && original === undefined) return;
  if (claude) {
    const settings = configObject.parse(original === undefined ? {} : JSON.parse(original));
    const env = configObject.parse(settings.env ?? {});
    if (endpoint) env.ANTHROPIC_BASE_URL = endpoint;
    else {
      if (env.ANTHROPIC_BASE_URL !== previousEndpoint) return;
      delete env.ANTHROPIC_BASE_URL;
    }
    if (Object.keys(env).length) settings.env = env;
    else delete settings.env;
    await writeRecord(file, settings);
  } else {
    const config = parse(original ?? '');
    const providers = configObject.parse(config.model_providers ?? {}) as TomlTable;
    if (endpoint) {
      config.model_provider = CODEX_ENDPOINT_PROVIDER;
      config.model_providers = { ...providers, [CODEX_ENDPOINT_PROVIDER]: codexEndpointConfig(endpoint) };
    } else {
      if (config.model_provider !== CODEX_ENDPOINT_PROVIDER && !Object.hasOwn(providers, CODEX_ENDPOINT_PROVIDER)) return;
      if (config.model_provider === CODEX_ENDPOINT_PROVIDER) delete config.model_provider;
      delete providers[CODEX_ENDPOINT_PROVIDER];
      if (Object.keys(providers).length) config.model_providers = providers;
      else delete config.model_providers;
    }
    await writeToml(file, stringify(config));
  }
  return { file, original };
}

// Keep process configuration and the keychain out of the runner's import graph.
const vault = async () => new (await import('./secrets.ts')).SecretStore();
const writeRecord = async (path: string, value: unknown) => (await import('./config.ts')).atomicWriteJson(path, value);
const namespace = 'agent-api-key';
const vaultId = (account: Pick<AccountRef, 'provider' | 'id'>) => `${account.provider}:${account.id}`;
const observationRevision = (record: KeyRecord) => record.observationRevision ?? record.revision;

/** Call under the vault lock so removal cannot invalidate an admitted account mid-write. */
async function isCurrentKeyAccount(account: AccountIdentity): Promise<boolean> {
  if (account.addedAt === undefined) return true;
  const { loadAgentAccounts } = await import('./agent-accounts.ts');
  const { accounts } = await loadAgentAccounts();
  return accounts.some((entry) => entry.apiKeyAccount && entry.provider === account.provider
    && entry.id === account.id && entry.addedAt === account.addedAt);
}

function signedOutRecord(previous?: KeyRecord): KeyRecord {
  const revision = randomUUID();
  if (!previous) return { endpoint: '', models: [], auth: 'bearer', revision, state: 'signed-out' };
  const { ciphertext: _ciphertext, lastFour: _lastFour, observationRevision: _observationRevision, ...metadata } = previous;
  return { ...metadata, revision, state: 'signed-out' };
}

function modelsWithoutKey(models: string[], key: string): string[] {
  return models.filter((model) => !model.includes(key));
}

export async function saveApiKeyAccount(
  account: KeyAccountRef,
  input: ApiKeyConnectionInput,
  checked: CheckedKey,
): Promise<void> {
  await withAccountLock(account, async (path) => {
    if (await readRecord(account.provider, account.id)) throw new Error('Use API-key replacement for an existing account.');
    await writeAccountCredential(account, path, input, checked);
  });
}

async function writeAccountCredential(account: KeyAccountRef, path: string, input: ApiKeyConnectionInput, checked: CheckedKey) {
  if (checked.endpoint.includes(input.key)) throw new Error('Invalid API-key endpoint.');
  const revision = randomUUID();
  const next: KeyRecord = {
    ...checked, models: modelsWithoutKey(checked.models, input.key), revision, metadataVerified: true,
    // Very short keys should never be disclosed in full.
    ...(input.key.length > 4 ? { lastFour: input.key.slice(-4) } : {}),
    ciphertext: await (await vault()).sealManaged(namespace, `${vaultId(account)}:${revision}`, input.key),
    ...(input.model && !input.model.includes(input.key) ? { probeModel: input.model } : {}),
  };
  const config = await updateEndpointConfig(account, next.endpoint);
  try {
    await writeRecord(path, next);
  } catch (error) {
    if (config) {
      if (config.original === undefined) await rm(config.file, { force: true });
      else await writeToml(config.file, config.original);
    }
    throw error;
  }
}

async function probeModel(account: KeyAccountRef, selected: string | undefined, previous: KeyRecord | undefined) {
  if (selected) return selected;
  const profileModel = await readFile(accountConfigPath(account), 'utf8').then((text) => {
    const config = account.provider === 'claude' ? configObject.parse(JSON.parse(text)) : parse(text);
    return apiKeyModelIdSchema.safeParse(config.model).data;
  }).catch(() => undefined);
  if (profileModel) return profileModel;
  return apiKeyModelIdSchema.safeParse(previous?.probeModel).data
    ?? (previous?.models.length === 1 ? previous.models[0] : undefined);
}

function mergeModels(existing: string[], checked: string[]): string[] {
  return [...new Set([...checked, ...existing])].slice(0, 1000);
}

export async function replaceApiKeyAccount(
  account: KeyAccountRef, input: ApiKeyConnectionInput,
): Promise<ApiKeyProblem | undefined> {
  if (input.allowInference !== true) return 'probe-required';
  const previous = await withAccountLock(account, async (path) => {
    if (!await isCurrentKeyAccount(account)) return undefined;
    const record = await readRecord(account.provider, account.id);
    if (record) return record;
    // Give even a missing or unreadable record a revision that sign-out or removal can supersede.
    const signedOut = signedOutRecord();
    await writeRecord(path, signedOut);
    return signedOut;
  });
  if (!previous) return 'check-failed';
  const sameEndpoint = previous.endpoint === apiKeyEndpoint(input.endpoint);
  const model = await probeModel(account, input.model, sameEndpoint ? previous : undefined);
  const connection = { ...input, ...(model ? { model } : {}) };
  const checked = await checkApiKeyEndpoint(account.provider, connection, fetch, {
    inference: 'required',
    ...(sameEndpoint ? { preferredAuth: previous.auth } : {}),
  });
  if ('problem' in checked) return checked.problem;
  return withAccountLock(account, async (path) => {
    const current = await readRecord(account.provider, account.id);
    if (current?.revision !== previous.revision) return 'check-failed';
    await writeAccountCredential(account, path, connection, checked);
  });
}

async function decrypt(account: Pick<AccountRef, 'provider' | 'id'>, record: KeyRecord): Promise<string | undefined> {
  if (!record.ciphertext) return;
  return (await vault()).openManaged(namespace, `${vaultId(account)}:${record.revision}`, record.ciphertext).catch(() => undefined);
}

export async function recheckApiKeyAccount(
  account: KeyAccountRef, input?: ApiKeyRecheckInput,
): Promise<ApiKeyProblem | undefined> {
  const previous = await readRecord(account.provider, account.id);
  if (!previous?.ciphertext) return input ? 'invalid-key' : undefined;
  if (!input && previous.state !== 'connected') return previous.state === 'no-credit' ? 'no-credit' : 'invalid-key';
  const key = await decrypt(account, previous);
  const model = input && await probeModel(account, input.model, previous);
  const checked = key ? await checkApiKeyEndpoint(account.provider, {
    endpoint: previous.endpoint, key, allowInference: input?.allowInference === true, ...(model ? { model } : {}),
  }, fetch, { preferredAuth: previous.auth, inference: input ? 'required' : 'disabled' }) : { problem: 'invalid-key' as const };
  return withAccountLock(account, async (path) => {
    const current = await readRecord(account.provider, account.id);
    if (!current || observationRevision(current) !== observationRevision(previous) || current.state !== previous.state) return 'check-failed';
    if ('problem' in checked) {
      if (current.state === 'connected') {
        if (checked.problem === 'invalid-key') await writeRecord(path, { ...current, state: 'key-rejected' });
        if (checked.problem === 'no-credit') await writeRecord(path, { ...current, state: 'no-credit' });
      }
      return checked.problem;
    }
    if (!key) return 'invalid-key';
    const listed = modelsWithoutKey(checked.models, key);
    const cached = modelsWithoutKey(current.models, key);
    const models = input ? mergeModels(cached, listed) : listed.length ? listed : cached;
    const { probeModel: previousProbeModel, ...metadata } = current;
    const probe = model ?? previousProbeModel;
    await writeRecord(path, {
      ...metadata, endpoint: checked.endpoint, auth: checked.auth, state: checked.state, models, metadataVerified: true,
      ...(input ? { observationRevision: randomUUID() } : {}),
      ...(probe && !probe.includes(key) ? { probeModel: probe } : {}),
    });
  });
}

export async function signOutApiKeyAccount(
  account: AccountRef, { cleanupConfig = true }: { cleanupConfig?: boolean } = {},
): Promise<{ warning?: string }> {
  return withAccountLock(account, async (path) => {
    if (!await isCurrentKeyAccount(account)) return {};
    const previous = await readRecord(account.provider, account.id);
    // Revoke and fence every earlier reconnect before touching the account's config.
    await writeRecord(path, signedOutRecord(previous));
    try {
      if (cleanupConfig && (previous?.endpoint || account.provider === 'codex')) {
        await updateEndpointConfig(account, undefined, previous?.endpoint);
        return {};
      }
    } catch {
      // The vault entry is already revoked. Keep the existing config available for repair.
    }
    return { warning: signOutWarning };
  });
}

export async function removeApiKeyAccount(account: AccountIdentity, afterRevocation?: () => Promise<void>): Promise<void> {
  await withAccountLock(account, async (path) => {
    if (!await isCurrentKeyAccount(account)) return;
    await rm(path, { force: true });
    await afterRevocation?.();
  });
}

export async function recordApiKeyFailure(
  account: Pick<AccountRef, 'provider' | 'id'>, revision: string, state: 'no-credit' | 'key-rejected',
): Promise<void> {
  await withAccountLock(account, async (path) => {
    const record = await readRecord(account.provider, account.id);
    if (!record?.ciphertext || observationRevision(record) !== revision || record.state === state || record.state === 'no-credit') return;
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
  if (record.endpoint.includes(key)) {
    env[ENDPOINT_STATE] = 'key-rejected';
    return;
  }
  env[ENDPOINT_ACCOUNT] = account.id;
  env[ENDPOINT_REVISION] = observationRevision(record);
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
  const state = knownState ?? await apiKeyAccountState({ provider, id });
  if (state === 'connected') return { provider, profileId: id, status: 'connected' };
  const hint = state === 'no-credit' ? 'The endpoint is out of credit.'
    : state === 'key-rejected' ? 'The endpoint rejected the API key.'
    : 'Connect an API key to use this account.';
  return { provider, profileId: id, status: 'disconnected', hint };
}
