import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import lockfile from 'proper-lockfile';
import { parse, stringify, type TomlTable } from 'smol-toml';
import { z } from 'zod';
import { apiKeyAccountSchema, apiKeyModelIdSchema, apiKeyProviderSchema, type ApiKeyAccountState, type ApiKeyConnectionInput, type ApiKeyProblem, type ApiKeyProvider, type ApiKeyRecheckInput } from '@open-mercato/cezar-contract';
import { apiKeyEndpoint, checkApiKeyEndpoint, CODEX_ENDPOINT_PROVIDER, codexEndpointConfig, ENDPOINT_ACCOUNT, ENDPOINT_KEY, ENDPOINT_REVISION, ENDPOINT_STATE, ENDPOINT_URL, type CheckedEndpoint } from '../core/api-key-endpoint.ts';
import type { ProviderId, ProviderStatus } from '../core/provider-auth.ts';
import { assertCezarHomeWriteIsSandboxed, cezarHomeDir, expandTilde } from '../paths.ts';

const recordSchema = apiKeyAccountSchema.extend({
  revision: z.uuid(),
  accountIncarnation: z.string().optional(),
  // A verified recovery fences older checks and launches without changing the ciphertext binding.
  observationRevision: z.uuid().optional(),
  auth: z.enum(['bearer', 'x-api-key']),
  ciphertext: z.string().optional(),
  probeModel: z.string().optional(),
  metadataVerified: z.literal(true).optional(),
  // Encrypted fingerprint of a legacy endpoint that could not safely stay in public metadata.
  cleanupFingerprint: z.string().optional(),
  // The vault could not encrypt an ownership match. Retrying may only confirm its absence.
  cleanupPending: z.literal(true).optional(),
});
type KeyRecord = z.infer<typeof recordSchema>;
type AccountRef = { provider: string; id: string; path: string; addedAt?: string; apiKeyIncarnation?: string };
type KeyAccountRef = AccountRef & { provider: ApiKeyProvider };
type AccountIdentity = Omit<AccountRef, 'path'> & { path?: string };

const RECORD_LIMIT = 1024 * 1024;
const configObject = z.record(z.string(), z.unknown());
const signOutWarning = 'The saved key was removed, but the endpoint could not be removed from the account config.';
const unverifiableCleanupWarning = 'The saved key was removed, but cezar could not verify which endpoint to remove from the account config.';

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

export async function apiKeyAccountInfo(account: AccountIdentity) {
  const record = await readProfileRecord(account);
  if (!record) return { endpoint: '', models: [], state: 'signed-out' as const };
  const { state } = record;
  const key = record.metadataVerified ? undefined : await decrypt(account, record);
  const { endpoint, models } = safeMetadata(record, key);
  const lastFour = record.metadataVerified ? record.lastFour : key && key.length > 4 ? key.slice(-4) : undefined;
  return { endpoint, models, state, ...(lastFour ? { lastFour } : {}) };
}

export async function apiKeyAccountState(account: AccountIdentity): Promise<ApiKeyAccountState> {
  return (await readProfileRecord(account))?.state ?? 'signed-out';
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

async function updateEndpointConfig(
  account: AccountRef, endpoint: string | undefined, matchesEndpoint?: (endpoint: string) => boolean,
) {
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
      if (typeof env.ANTHROPIC_BASE_URL !== 'string' || !matchesEndpoint?.(env.ANTHROPIC_BASE_URL)) return;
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
const cleanupNamespace = 'agent-api-key-endpoint-cleanup';
const vaultId = (account: Pick<AccountRef, 'provider' | 'id'>) => `${account.provider}:${account.id}`;
const observationRevision = (record: KeyRecord) => record.observationRevision ?? record.revision;
const endpointFingerprint = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex');
const accountIncarnation = (account: AccountIdentity) => account.apiKeyIncarnation ?? account.addedAt;

/** Legacy records need the vault lock while checking the registry and reading the record. */
async function isCurrentKeyAccount(account: AccountIdentity): Promise<boolean> {
  if (accountIncarnation(account) === undefined) return true;
  const { loadAgentAccounts } = await import('./agent-accounts.ts');
  const { accounts } = await loadAgentAccounts();
  return accounts.some((entry) => entry.apiKeyAccount && entry.provider === account.provider
    && entry.id === account.id && entry.addedAt === account.addedAt
    && entry.apiKeyIncarnation === account.apiKeyIncarnation
    && (account.path === undefined || expandTilde(entry.configDir) === account.path));
}

async function boundRecord(account: AccountIdentity): Promise<KeyRecord | undefined> {
  const record = await readRecord(account.provider, account.id);
  if (!record) return undefined;
  // Only a legacy registry row may use a legacy record opened under the same vault lock.
  if (record.accountIncarnation === undefined) return account.apiKeyIncarnation === undefined ? record : undefined;
  return record.accountIncarnation === accountIncarnation(account) ? record : undefined;
}

async function readProfileRecord(account: AccountIdentity): Promise<KeyRecord | undefined> {
  try {
    const record = await readRecord(account.provider, account.id);
    if (!record) return undefined;
    // A bound, atomically written record can be matched against the registry without writing a lock.
    if (record.accountIncarnation !== undefined) {
      if (record.accountIncarnation === accountIncarnation(account) && await isCurrentKeyAccount(account)) return record;
      return undefined;
    }
    if (account.apiKeyIncarnation !== undefined) return undefined;
    return await withAccountLock(account, async () => await isCurrentKeyAccount(account) ? boundRecord(account) : undefined);
  } catch {
    return undefined;
  }
}

function signedOutRecord(account: AccountIdentity, previous?: KeyRecord, key?: string): KeyRecord {
  const metadata = previous ? safeMetadata(previous, key) : { endpoint: '', models: [] };
  return {
    ...metadata, revision: randomUUID(), state: 'signed-out', auth: previous?.auth ?? 'bearer', metadataVerified: true,
    accountIncarnation: accountIncarnation(account),
    ...(previous?.cleanupFingerprint ? { cleanupFingerprint: previous.cleanupFingerprint } : {}),
    ...(previous?.cleanupPending ? { cleanupPending: true } : {}),
  };
}

function modelsWithoutKey(models: string[], key: string): string[] {
  return models.filter((model) => !model.includes(key));
}

function safeMetadata(record: KeyRecord, key?: string) {
  // Older records may contain short keys echoed as model IDs or in the endpoint URL.
  if (!record.metadataVerified && !key) return { endpoint: '', models: [] };
  const { endpoint, models, probeModel } = record;
  return {
    endpoint: key && endpoint.includes(key) ? '' : endpoint,
    models: key ? modelsWithoutKey(models, key) : models,
    ...(probeModel && (!key || !probeModel.includes(key)) ? { probeModel } : {}),
  };
}

export async function saveApiKeyAccount(
  account: KeyAccountRef,
  input: ApiKeyConnectionInput,
  checked: CheckedEndpoint,
  register?: () => Promise<void>,
): Promise<void> {
  await withAccountLock(account, async (path) => {
    if (await readRecord(account.provider, account.id)) throw new Error('Use API-key replacement for an existing account.');
    await writeAccountCredential(account, path, input, checked);
    try {
      await register?.();
    } catch (error) {
      await rm(path, { force: true });
      throw error;
    }
  });
}

async function writeAccountCredential(account: KeyAccountRef, path: string, input: ApiKeyConnectionInput, checked: CheckedEndpoint) {
  if (checked.endpoint.includes(input.key)) throw new Error('Invalid API-key endpoint.');
  const revision = randomUUID();
  const next: KeyRecord = {
    ...checked, models: modelsWithoutKey(checked.models, input.key), revision, metadataVerified: true,
    accountIncarnation: accountIncarnation(account),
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

async function probeModel(
  account: KeyAccountRef, selected: string | undefined, previous: KeyRecord | undefined, key: string | undefined,
  reuseCatalog = true,
) {
  if (selected) return selected;
  // A prior key may have been echoed into a profile model. Only use it when the key is available
  // to check it, or when there is no prior record to inherit anything from.
  const profileModel = (!previous || key) && await readFile(accountConfigPath(account), 'utf8').then((text) => {
    const config = account.provider === 'claude' ? configObject.parse(JSON.parse(text)) : parse(text);
    return apiKeyModelIdSchema.safeParse(config.model).data;
  }).catch(() => undefined);
  if (profileModel && (!key || !profileModel.includes(key))) return profileModel;
  const metadata = reuseCatalog && previous ? safeMetadata(previous, key) : undefined;
  return apiKeyModelIdSchema.safeParse(metadata?.probeModel).data
    ?? (metadata?.models.length === 1 ? metadata.models[0] : undefined);
}

function mergeModels(existing: string[], checked: string[]): string[] {
  return [...new Set([...checked, ...existing])].slice(0, 1000);
}

export async function replaceApiKeyAccount(
  account: KeyAccountRef, input: ApiKeyConnectionInput,
): Promise<ApiKeyProblem | undefined> {
  if (input.allowInference !== true) return 'probe-required';
  const snapshot = await withAccountLock(account, async (path) => {
    if (!await isCurrentKeyAccount(account)) return undefined;
    let previous = await boundRecord(account);
    const key = previous && await decrypt(account, previous);
    const endpoint = apiKeyEndpoint(input.endpoint);
    if (key && (input.endpoint.includes(key) || endpoint?.includes(key))) return { problem: 'invalid-url' as const };
    if (key && input.model?.includes(key)) return { problem: 'model-check-failed' as const };
    const sameEndpoint = Boolean(previous && safeMetadata(previous, key).endpoint === endpoint);
    const model = await probeModel(account, input.model, previous, key, sameEndpoint);
    // Give even a missing or unreadable record a revision that sign-out or removal can supersede.
    if (!previous) {
      previous = signedOutRecord(account);
      await writeRecord(path, previous);
    }
    return { previous, model, sameEndpoint };
  });
  if (!snapshot) return 'check-failed';
  if ('problem' in snapshot) return snapshot.problem;
  const { previous, model, sameEndpoint } = snapshot;
  const connection = { ...input, ...(model ? { model } : {}) };
  const checked = await checkApiKeyEndpoint(account.provider, connection, fetch, {
    inference: 'required',
    ...(sameEndpoint ? { preferredAuth: previous.auth } : {}),
  });
  if ('problem' in checked) return checked.problem;
  return withAccountLock(account, async (path) => {
    if (!await isCurrentKeyAccount(account)) return 'check-failed';
    const current = await boundRecord(account);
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
  const snapshot = await withAccountLock(account, async () => {
    if (!await isCurrentKeyAccount(account)) return { problem: 'check-failed' as const };
    const previous = await boundRecord(account);
    if (!previous?.ciphertext) return { problem: input ? 'invalid-key' as const : undefined };
    if (!input && previous.state !== 'connected') {
      return { problem: previous.state === 'no-credit' ? 'no-credit' as const : 'invalid-key' as const };
    }
    const key = await decrypt(account, previous);
    const model = input && await probeModel(account, input.model, previous, key);
    return { previous, key, model };
  });
  if ('problem' in snapshot) return snapshot.problem;
  const { previous, key, model } = snapshot;
  const checked = key ? await checkApiKeyEndpoint(account.provider, {
    endpoint: previous.endpoint, key, allowInference: input?.allowInference === true, ...(model ? { model } : {}),
  }, fetch, { preferredAuth: previous.auth, inference: input ? 'required' : 'disabled' }) : { problem: 'invalid-key' as const };
  return withAccountLock(account, async (path) => {
    if (!await isCurrentKeyAccount(account)) return 'check-failed';
    const current = await boundRecord(account);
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
    const models = 'state' in checked ? mergeModels(cached, listed) : listed.length ? listed : cached;
    const { probeModel: previousProbeModel, ...metadata } = current;
    const probe = model ?? previousProbeModel;
    await writeRecord(path, {
      ...metadata, models, metadataVerified: true,
      accountIncarnation: accountIncarnation(account),
      ...('state' in checked ? { endpoint: checked.endpoint, auth: checked.auth, state: checked.state, observationRevision: randomUUID() } : {}),
      ...(probe && !probe.includes(key) ? { probeModel: probe } : {}),
    });
  });
}

export async function signOutApiKeyAccount(
  account: AccountRef, { cleanupConfig = true }: { cleanupConfig?: boolean } = {},
): Promise<{ warning?: string }> {
  return withAccountLock(account, async (path) => {
    if (!await isCurrentKeyAccount(account)) return {};
    const previous = await boundRecord(account);
    const key = previous && !previous.metadataVerified ? await decrypt(account, previous) : undefined;
    const tombstone = signedOutRecord(account, previous, key);
    const previousEndpoint = previous?.endpoint;
    if (account.provider === 'claude' && previousEndpoint && !tombstone.endpoint) {
      try {
        tombstone.cleanupFingerprint = await (await vault())
          .sealManaged(cleanupNamespace, vaultId(account), endpointFingerprint(previousEndpoint));
      } catch {
        // A bare digest would let someone guess an endpoint containing a short credential.
        tombstone.cleanupPending = true;
      }
    }
    // Revoke and fence every earlier reconnect before touching the account's config.
    await writeRecord(path, tombstone);
    const unverifiable = tombstone.cleanupPending && !previousEndpoint && !tombstone.cleanupFingerprint;
    try {
      if (cleanupConfig && (previousEndpoint || tombstone.cleanupFingerprint || tombstone.cleanupPending || account.provider === 'codex')) {
        const fingerprint = !previousEndpoint && tombstone.cleanupFingerprint && await (await vault())
          .openManaged(cleanupNamespace, vaultId(account), tombstone.cleanupFingerprint);
        await updateEndpointConfig(account, undefined, (endpoint) => {
          if (unverifiable) throw new Error(unverifiableCleanupWarning);
          return endpoint === previousEndpoint || (!!fingerprint && endpointFingerprint(endpoint) === fingerprint);
        });
        if (tombstone.cleanupFingerprint || tombstone.cleanupPending) {
          delete tombstone.cleanupFingerprint;
          delete tombstone.cleanupPending;
          await writeRecord(path, tombstone);
        }
        return {};
      }
    } catch {
      // The vault entry is already revoked. Keep the existing config available for repair.
    }
    return { warning: unverifiable ? unverifiableCleanupWarning : signOutWarning };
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
  const record = await readProfileRecord(account);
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

export async function apiKeyProviderStatus(account: AccountIdentity & { provider: ProviderId }, knownState?: ApiKeyAccountState): Promise<ProviderStatus> {
  const { provider, id } = account;
  const state = knownState ?? await apiKeyAccountState(account);
  if (state === 'connected') return { provider, profileId: id, status: 'connected' };
  const hint = state === 'no-credit' ? 'The endpoint is out of credit.'
    : state === 'key-rejected' ? 'The endpoint rejected the API key.'
    : 'Connect an API key to use this account.';
  return { provider, profileId: id, status: 'disconnected', hint };
}
