import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentHomePaths } from '../paths.ts';

/**
 * Does this host visibly hold credentials Mistral Vibe can use? `vibe-acp` has no status command,
 * so cezar reads what Vibe 3.2.4 itself reads (`vibe/core/paths/_vibe_home.py`,
 * `vibe/setup/auth/_auth_mechanism.py`), all under `$VIBE_HOME` (default `~/.vibe`):
 *
 * - `MISTRAL_API_KEY` in the environment, or a `MISTRAL_API_KEY=` line in `$VIBE_HOME/.env`;
 * - `auth_mechanism.json` naming `oidc` with `oidc_tokens.json` (or its sealed twin) beside it;
 * - `auth_mechanism.json` naming `api_key`: `vibe-acp --setup` stored the key in the OS keyring,
 *   which cezar cannot read.
 *
 * `false` is NOT "logged out": callers report `unknown`. A stale credential still surfaces at run
 * time as `provider-auth-required`. Key values are never read out, only whether one exists.
 */
export function vibeHasCredentials(env: NodeJS.ProcessEnv = process.env): boolean {
  if (present(env.MISTRAL_API_KEY)) return true;
  const home = agentHomePaths(env).vibe;
  if (definesKey(join(home, '.env'))) return true;
  const mechanism = authMechanism(join(home, 'auth_mechanism.json'));
  if (mechanism === 'api_key') return true;
  return mechanism === 'oidc' && (existsSync(join(home, 'oidc_tokens.json')) || existsSync(join(home, 'oidc_tokens.sealed.json')));
}

function definesKey(path: string): boolean {
  const text = readText(path);
  return text !== undefined && /^\s*(?:export\s+)?MISTRAL_API_KEY\s*=\s*\S/m.test(text);
}

function authMechanism(path: string): string | undefined {
  const text = readText(path);
  if (text === undefined) return undefined;
  try {
    const data = JSON.parse(text) as { mechanism?: unknown };
    return typeof data?.mechanism === 'string' ? data.mechanism : undefined;
  } catch {
    return undefined;
  }
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

function present(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim() !== '';
}
