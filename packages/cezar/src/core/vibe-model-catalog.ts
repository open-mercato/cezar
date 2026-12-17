import { AcpClient } from './acp-client.ts';
import { buildChildEnv } from './agent-env.ts';
import { spawn as nodeSpawn } from './process-launch.ts';
import type { ModelOption } from './runner-model-catalog.ts';
import { resolveVibeExecutable } from './vibe-acp-runner.ts';
import { spawnableCommand } from './windows-shim.ts';

export interface VibeModelDiscoveryOptions {
  cwd: string;
  bin?: string;
  timeoutMs?: number;
}

const DEFAULT_DISCOVERY_TIMEOUT_MS = 20_000;
const MAX_MODELS = 200;

/**
 * Discover the models the signed-in Vibe offers: the `model` select of `session/new`'s
 * `configOptions` (3.2.4). Its values are the only ids `session/set_config_option` accepts — an
 * alias like `mistral-medium` is refused as "Unknown model" — so the picker must offer exactly
 * these. A signed-out Vibe rejects `session/new`, which `RunnerModelCatalog` reports as
 * unavailable; `auto` stays selectable.
 */
export async function discoverVibeModels(options: VibeModelDiscoveryOptions): Promise<ModelOption[]> {
  const bin = options.bin ?? resolveVibeExecutable();
  const [file, argv] = spawnableCommand(bin, []);
  const child = nodeSpawn(file, argv, { cwd: options.cwd, env: buildChildEnv({ backend: 'vibe' }) });
  child.stdin.on('error', () => {});
  const client = new AcpClient(child.stdin, child.stdout);
  const reading = client.run().catch(() => undefined);
  const spawnFailed = new Promise<never>((_, reject) => {
    child.once('error', (error) => reject(new Error(`could not start \`${bin}\`: ${error.message}`)));
  });
  try {
    const timeoutMs = options.timeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS;
    const session = await Promise.race([
      client.initialize(timeoutMs).then(() => client.newSession(options.cwd, timeoutMs)),
      spawnFailed,
    ]);
    return vibeModelsFromSession(session);
  } finally {
    client.close('model discovery finished');
    child.stdin.end();
    if (child.exitCode === null) child.kill('SIGTERM');
    void reading;
  }
}

/** The picker entries in a `session/new` result — the pure half, for tests. */
export function vibeModelsFromSession(session: Record<string, unknown>): ModelOption[] {
  const options = Array.isArray(session.configOptions) ? session.configOptions : [];
  const model = options.find((option) => isRecord(option) && option.id === 'model');
  if (!isRecord(model) || !Array.isArray(model.options)) throw new Error('Vibe did not offer a model option');
  const current = typeof model.currentValue === 'string' ? model.currentValue : undefined;
  const seen = new Set<string>();
  const models: ModelOption[] = [];
  for (const choice of model.options) {
    if (models.length >= MAX_MODELS) break;
    if (!isRecord(choice) || typeof choice.value !== 'string') continue;
    const id = choice.value.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = typeof choice.name === 'string' && choice.name.trim() ? choice.name.trim() : id;
    const description = [
      ...(typeof choice.description === 'string' && choice.description.trim() ? [choice.description.trim()] : []),
      ...(id === current ? ['your Vibe default'] : []),
    ].join(' · ');
    models.push({ id, label, description });
  }
  return models;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
