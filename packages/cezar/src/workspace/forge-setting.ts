import { readFileSync, realpathSync, statSync } from 'node:fs';
import { sep } from 'node:path';
import { forgeSettingSchema, type ForgeSetting } from '@open-mercato/cezar-contract';
import { WORKTREES_DIR } from '../git-worktree.ts';
import { isGithubHost } from '../github-hosts.ts';
import { workspaceConfigPath } from '../paths.ts';

/**
 * The user's Code host setting for a project root, read synchronously because the forge resolvers
 * are. The registry file is re-parsed only when it changed, so another process's edit counts too.
 * A project without a setting costs one `stat`.
 */

let cached: { key: string; byRoot: Map<string, ForgeSetting> } | null = null;

function settings(): Map<string, ForgeSetting> {
  const path = workspaceConfigPath();
  let key: string;
  try {
    const stat = statSync(path);
    key = `${path}\0${stat.ino}\0${stat.mtimeMs}\0${stat.size}`;
  } catch {
    cached = null;
    return new Map();
  }
  if (cached?.key === key) return cached.byRoot;
  const byRoot = new Map<string, ForgeSetting>();
  try {
    const projects = (JSON.parse(readFileSync(path, 'utf8')) as { projects?: unknown }).projects;
    for (const entry of Array.isArray(projects) ? (projects as Array<{ root?: unknown; forge?: unknown } | null>) : []) {
      if (typeof entry?.root !== 'string' || entry.forge === undefined) continue;
      const setting = forgeSettingSchema.safeParse(entry.forge);
      if (setting.success) byRoot.set(entry.root, setting.data);
    }
  } catch {
    // Unreadable registry: every project keeps what cezar detects.
  }
  cached = { key, byRoot };
  return byRoot;
}

/** Undefined = no setting, use detection. `root` may be a task worktree of the project. */
export function forgeSettingOf(root: string): ForgeSetting | undefined {
  const byRoot = settings();
  if (byRoot.size === 0) return undefined;
  const worktree = root.replaceAll(sep, '/').indexOf(`/${WORKTREES_DIR}/`);
  const project = worktree < 0 ? root : root.slice(0, worktree);
  const hit = byRoot.get(project);
  if (hit) return hit;
  try {
    return byRoot.get(realpathSync.native(project));
  } catch {
    return undefined;
  }
}

/** The GitHub server this root's `remoteHost` stands for, or null when the project is not on GitHub. */
export function githubHostFor(root: string, remoteHost: string): string | null {
  const setting = forgeSettingOf(root);
  if (setting) return setting.kind === 'github' ? setting.host : null;
  return isGithubHost(remoteHost) ? remoteHost : null;
}
