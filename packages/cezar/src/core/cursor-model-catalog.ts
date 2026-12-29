import { execFile } from './process-launch.ts';
import { promisify } from 'node:util';
import { resolveCursorAgentBin } from './cursor-agent-runner.ts';
import type { ModelOption } from './runner-model-catalog.ts';
import { spawnableCommand } from './windows-shim.ts';

const exec = promisify(execFile);

export interface CursorModelDiscoveryOptions {
  bin?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  /** Injected for tests — defaults to `execFile(bin, ['models'], …)`. */
  run?: (bin: string, env: NodeJS.ProcessEnv, timeoutMs: number) => Promise<{ stdout: string; stderr: string }>;
}

const DEFAULT_DISCOVERY_TIMEOUT_MS = 15_000;
const MAX_MODELS = 500;

/**
 * Parse `agent models` / `agent --list-models` text in either CLI format.
 * Legacy: one model per line, `composer-2.5 - Composer 2.5` — the label is the
 * text after ` - `. Unified: a section of `- id` / `* id` bullets (optionally
 * suffixed ` (default)`) — the label is the bare id — starting at a line
 * matching `^available models:?$` (case-insensitive, optional colon) and
 * ending at the first blank line or the first line that is neither a bullet
 * nor a recognised header (`available models:` / `tip:`). Bullets outside the
 * section are not models. Skip headers and tips; never emit the `default` or
 * `auto` id (cezar already exposes empty-id auto as "no --model flag").
 */
export function parseCursorModelsOutput(text: string): ModelOption[] {
  const models: ModelOption[] = [];
  const seen = new Set<string>();
  let inSection = false;
  for (const rawLine of text.replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      inSection = false;
      continue;
    }
    const bullet = /^[-*]\s+(\S+)(?:\s+\(default\))?$/.exec(line);
    if (bullet) {
      if (!inSection) continue;
      const id = bullet[1];
      if (!id || id === 'default' || id === 'auto' || seen.has(id)) continue;
      if (models.length >= MAX_MODELS) break;
      seen.add(id);
      models.push({ id, label: id, description: '' });
      continue;
    }
    if (/^available models:?$/i.test(line)) {
      inSection = true;
      continue;
    }
    if (/^tip:/i.test(line)) continue;
    inSection = false;
    const match = /^([^\s]+)\s+-\s+(.+)$/.exec(line);
    if (!match) continue;
    const id = match[1]?.trim();
    const label = match[2]?.trim();
    if (!id || id === 'default' || id === 'auto' || seen.has(id)) continue;
    if (models.length >= MAX_MODELS) break;
    seen.add(id);
    models.push({ id, label: label || id, description: '' });
  }
  return models;
}

/** Discover models from the authenticated Cursor Agent CLI (`agent models`). */
export async function discoverCursorModels(
  options: CursorModelDiscoveryOptions = {},
): Promise<ModelOption[]> {
  const bin = resolveCursorAgentBin(options.bin);
  const timeoutMs = options.timeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS;
  const env = options.env ?? process.env;
  const run =
    options.run ??
    (async (executable, runEnv, timeout) =>
      exec(...spawnableCommand(executable, ['models']), {
        timeout,
        env: runEnv,
        maxBuffer: 2 * 1024 * 1024,
      }));

  const { stdout, stderr } = await run(bin, env, timeoutMs);
  const models = parseCursorModelsOutput(`${stdout}\n${stderr}`);
  if (models.length === 0) {
    throw new Error('Cursor model discovery returned no models');
  }
  return models;
}
