import { closeSync, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { sep } from 'node:path';
import { forgeSettingSchema, type ForgeSetting } from '@open-mercato/cezar-contract';
import { WORKTREES_DIR } from '../git-worktree.ts';
import { HOSTED_GITHUB_HOST_REFUSAL, hostedGithubSettingAllowed, hostedGithubTokenAllowed, isGithubHost, isHostedGithub } from '../github-hosts.ts';
import { workspaceConfigPath } from '../paths.ts';
import { forgeHosts } from './forge-hosts.ts';

/**
 * The user's Code host setting for a project root, read synchronously because the forge resolvers
 * are. The registry file is re-parsed only when it changed, so another process's edit counts too.
 * A project without a setting costs one open and `stat`.
 */

let cached: { key: string; byRoot: Map<string, ForgeSetting> } | null = null;

function settings(): Map<string, ForgeSetting> {
  const path = workspaceConfigPath();
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    cached = null;
    return new Map();
  }
  // One descriptor for both, so the key always describes the content that was read.
  try {
    const stat = fstatSync(fd);
    const key = `${path}\0${stat.ino}\0${stat.mtimeMs}\0${stat.size}`;
    if (cached?.key !== key) cached = { key, byRoot: parseSettings(readFileSync(fd, 'utf8')) };
    return cached.byRoot;
  } catch {
    return new Map();
  } finally {
    closeSync(fd);
  }
}

/** An unreadable registry gives no settings: every project keeps what cezar detects. */
function parseSettings(text: string): Map<string, ForgeSetting> {
  const byRoot = new Map<string, ForgeSetting>();
  try {
    const projects = (JSON.parse(text) as { projects?: unknown }).projects;
    for (const entry of Array.isArray(projects) ? (projects as Array<{ root?: unknown; forge?: unknown } | null>) : []) {
      if (typeof entry?.root !== 'string' || entry.forge === undefined) continue;
      const setting = forgeSettingSchema.safeParse(entry.forge);
      if (setting.success) byRoot.set(entry.root, setting.data);
    }
  } catch {
    // Not JSON.
  }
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

/** An explicit non-GitHub choice closes GitHub-only paths, including URL-based ones. */
export function githubEnabledFor(root: string): boolean {
  const setting = forgeSettingOf(root);
  return !setting || (setting.kind === 'github' && !githubOverrideRefusal(setting));
}

/** Recheck saved choices against the host process's current credential policy. */
export function githubOverrideRefusal(setting: ForgeSetting | undefined, hosted = isHostedGithub()): string | undefined {
  if (hosted && setting?.kind === 'github' && !hostedGithubSettingAllowed(setting.host)) return HOSTED_GITHUB_HOST_REFUSAL;
  return undefined;
}

/** A GitHub server for a link nobody tied to a project yet: a detected one, or one any project's setting names. */
export function isKnownGithubHost(host: string | undefined): boolean {
  const wanted = host?.toLowerCase();
  if (!wanted || (isHostedGithub() && !hostedGithubTokenAllowed(wanted))) return false;
  if (isGithubHost(wanted)) return true;
  for (const setting of settings().values()) {
    if (setting.kind === 'github' && setting.host === wanted && !githubOverrideRefusal(setting)) return true;
  }
  return false;
}

/** The GitHub server this root's `remoteHost` stands for, or null when the project is not on GitHub. */
export function githubHostFor(root: string, remoteHost: string): string | null {
  const setting = forgeSettingOf(root);
  if (setting) return setting.kind === 'github' && !githubOverrideRefusal(setting) ? setting.host : null;
  const detected = forgeHosts.detect(remoteHost);
  return detected?.kind === 'github' && isGithubHost(detected.host) ? detected.host : null;
}
