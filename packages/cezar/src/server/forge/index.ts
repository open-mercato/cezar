import { repoWebUrl } from '@open-mercato/cezar-contract';
import { parseRemote } from '../../git-remotes.ts';
import { isGithubHost } from '../../github-hosts.ts';
import type { RepoInfo } from '../git.ts';
import { createGithubDriver, createGithubReads } from './github.ts';
import { createGithubTasks } from './github-tasks.ts';
import { createGithubReviews, createGithubStatuses } from './github-statuses.ts';
import type { ForgeDriver, ForgeKind, ForgeReads, ForgeReviews, ForgeStatuses, ForgeTasks } from './types.ts';

/**
 * Forge resolution (cockpit-ui redesign spec §"Forge-driver seam"): map the
 * repo's origin remote to a driver — github.com or a GitHub Enterprise host → the GitHub driver, anything
 * else (GitLab, self-hosted, no remote, not a repo) → null. The health route
 * serializes the result as `forge: {kind, available, reason?} | null`; a null
 * forge means plain-git features only (diffs, commit, push, branches).
 */

export { parseRemote, type ParsedRemote } from '../../git-remotes.ts';

/** Remote host → forge kind. The one lookup both `resolveForge` and the registry probe read;
 *  GitHub means github.com or any GitHub Enterprise host (`github-hosts.ts`). GitLab lands
 *  here later as one more case. */
function forgeKindOfHost(host: string): ForgeKind | null {
  return isGithubHost(host) ? 'github' : null;
}

/**
 * Which forge a remote URL belongs to, without building a driver (#698): the
 * registry's per-project probe classifies each root from its remote alone —
 * plain string parsing, no `gh` shell-out — so the sidebar can gate each
 * project's GitHub tab on the project's own remote.
 */
export function forgeKindOfRemote(remote: string | undefined): ForgeKind | null {
  const parsed = remote ? parseRemote(remote) : null;
  return parsed ? forgeKindOfHost(parsed.host) : null;
}

/**
 * A remote's web root — `https://github.com/owner/repo` — or null for anything not on a known
 * forge host.
 *
 * Built from the PARSED remote, never by string-editing the raw one, and that is the point: a
 * remote may carry credentials (`https://user:token@github.com/o/r.git`), and this is a value the
 * cockpit renders and links to. Rebuilding it from `{host, owner, repo}` leaves nothing to leak.
 */
export function forgeWebRoot(remote: string | undefined): string | null {
  const parsed = remote ? parseRemote(remote) : null;
  if (!parsed || !forgeKindOfHost(parsed.host)) return null;
  return repoWebUrl(parsed);
}

/** Remote host → driver | null. GitLab lands here later as one more case. */
export function resolveForge(repoInfo: RepoInfo | null, mergeLiveInTrial = false): ForgeDriver | null {
  if (!repoInfo?.remote) return null;
  const parsed = parseRemote(repoInfo.remote);
  if (!parsed) return null;
  if (forgeKindOfHost(parsed.host) === 'github') {
    return createGithubDriver(repoInfo.root, { host: parsed.host, owner: parsed.owner, repo: parsed.repo }, mergeLiveInTrial);
  }
  return null;
}

/**
 * The reads for a project's root. Always GitHub today, whatever the remote says: `gh` picks the
 * repository itself and explains in the payload why it could not. A project's own code-host
 * setting will choose here.
 */
export function forgeReads(repoRoot: string): ForgeReads {
  return createGithubReads(repoRoot);
}

/** What a task and its watches do with a pull request. Same choice as `forgeReads`. */
export function forgeTasks(repoRoot: string): ForgeTasks {
  return createGithubTasks(repoRoot);
}

/** The pull request states goals and cards share. Same choice as `forgeReads`. */
export function forgeStatuses(repoRoot: string): ForgeStatuses {
  return createGithubStatuses(repoRoot);
}

/** Review threads and comments. Same choice as `forgeReads`. */
export function forgeReviews(repoRoot: string): ForgeReviews {
  return createGithubReviews(repoRoot);
}

/** The dry-run catalog answers without a remote, so its merge panel needs a driver without one. */
export function dryRunForge(repoRoot: string): ForgeDriver {
  return createGithubDriver(repoRoot, { host: 'github.com', owner: 'mock', repo: 'repo' });
}

export { ForgePrNotFoundError } from './types.ts';
export {
  forgetGithubListCache as forgetForgeListCache, GH_REF_STATUS_MAX as FORGE_REF_STATUS_MAX, githubReadsMocked as forgeReadsMocked, refNumberFromUrl,
} from './github.ts';
export type { ForgeReads, ForgeTasks, ForgeStatuses, ForgeReviews, ForgePrRef, ForgeDriver, ForgeAvailability, ForgeItem, ForgeKind, ForgePrStatus, ForgeRefKind } from './types.ts';
