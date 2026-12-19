import { statSync } from 'node:fs';
import { join } from 'node:path';
import { agentHomePaths } from '../paths.ts';

/**
 * `agy` 1.6.0 reads `antigravity-oauth-token-unified` only inside an SSH session, else it asks
 * D-Bus Secret Service and reports "Please sign in". A headless daemon (systemd) has no SSH_* vars,
 * so a sign-in made over SSH looks signed out (#2937). Returns the one session indicator to add to
 * the spawned `agy` env, or `{}`: Linux only, no SSH_*, no desktop session, the `-unified` token
 * non-empty and no plain token. Existence/size only — the token is never read.
 */
export function antigravitySessionEnv(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Record<string, string> {
  if (platform !== 'linux') return {};
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return {};
  if (env.DISPLAY || env.WAYLAND_DISPLAY) return {};
  try {
    const dir = agentHomePaths(env).antigravity;
    if (!(statSync(join(dir, 'antigravity-oauth-token-unified')).size > 0)) return {};
    try {
      statSync(join(dir, 'antigravity-oauth-token'));
      return {};
    } catch {
      return { SSH_TTY: '1' };
    }
  } catch {
    return {};
  }
}
