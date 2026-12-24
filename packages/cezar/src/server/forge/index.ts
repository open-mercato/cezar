import { repoWebUrl, type CodeHostResponse, type ForgeSetting } from '@open-mercato/cezar-contract';
import { parseGitlabRemote, parseRemote } from '../../git-remotes.ts';
import { GITHUB_COM, isGithubHost, isHostedGithub } from '../../github-hosts.ts';
import { forgeSettingOf, githubOverrideRefusal } from '../../workspace/forge-setting.ts';
import type { RepoInfo } from '../git.ts';
import { closedReads, closedReviews, closedStatuses, closedTasks } from './closed.ts';
import { createGithubDriver, createGithubReads } from './github.ts';
import { createGithubTasks } from './github-tasks.ts';
import { createGithubReviews, createGithubStatuses } from './github-statuses.ts';
import { createGitlabDriver, createGitlabReads, GITLAB_NOT_YET } from './gitlab/index.ts';
import type { ForgeDriver, ForgeKind, ForgeReads, ForgeReviews, ForgeStatuses, ForgeTasks } from './types.ts';

/**
 * Forge resolution (cockpit-ui redesign spec §"Forge-driver seam"). The project's Code host setting
 * wins; without one the remote's host decides: github.com or a GitHub Enterprise host → GitHub,
 * anything else (GitLab, self-hosted, no remote, not a repo) → null. The health route
 * serializes the result as `forge: {kind, available, reason?} | null`; a null
 * forge means plain-git features only (diffs, commit, push, branches).
 */

export { parseRemote, type ParsedRemote } from '../../git-remotes.ts';

/** Remote host → forge kind. The one lookup both `resolveForge` and the registry probe read;
 *  GitHub means github.com or any GitHub Enterprise host (`github-hosts.ts`). */
function forgeKindOfHost(host: string): ForgeKind | null {
  return isGithubHost(host) ? 'github' : null;
}

/**
 * Which forge a project is on, without building a driver (#698): its setting, else plain string
 * parsing of its remote, no `gh` shell-out — so the sidebar can gate each project's forge tab on
 * the project's own remote.
 */
export function forgeKindOfRemote(remote: string | undefined, setting?: ForgeSetting): ForgeKind | null {
  const parsed = remote ? parseRemote(remote) : null;
  if (setting) return setting.kind === 'none' || (setting.kind === 'github' && !parsed) ? null : setting.kind;
  return parsed ? forgeKindOfHost(parsed.host) : null;
}

/** What Settings shows for a project's code host: its remote, and what cezar makes of it. */
export function detectCodeHost(remote: string | undefined): Pick<CodeHostResponse, 'remote' | 'detected'> {
  const parsed = remote ? parseGitlabRemote(remote) : null;
  if (!parsed) return { remote: null, detected: null };
  const host = parseRemote(remote!)?.host ?? parsed.host;
  const kind = forgeKindOfHost(host);
  const named = host === GITHUB_COM || host.endsWith('.ghe.com');
  return { remote: parsed, detected: kind ? { kind, host, via: named ? 'remote' : 'gh' } : null };
}

/**
 * A remote's web root — `https://github.com/owner/repo` — or null for anything not on GitHub.
 * GitLab has none yet: the cockpit would build GitHub-shaped links from it.
 *
 * Rebuilt from the PARSED remote rather than echoed back, so a credential embedded in a
 * remote URL (`https://user:token@github.com/…`) can never reach a client through this. That is
 * what lets the project registry serve it.
 */
export function forgeWebRoot(remote: string | undefined, setting?: ForgeSetting): string | null {
  const parsed = remote ? parseRemote(remote) : null;
  if (!parsed || forgeKindOfRemote(remote, setting) !== 'github') return null;
  return repoWebUrl(setting?.kind === 'github' ? { ...parsed, host: setting.host } : parsed);
}

/** The project's driver, or null without a code host. `projectRoot` is the folder the setting
 *  belongs to, when that is not the repository's top level. */
export function resolveForge(repoInfo: RepoInfo | null, mergeLiveInTrial = false, projectRoot = repoInfo?.root, hosted = isHostedGithub()): ForgeDriver | null {
  const setting = projectRoot === undefined ? undefined : forgeSettingOf(projectRoot);
  if (projectRoot !== undefined && setting?.kind === 'gitlab') return createGitlabDriver(projectRoot, setting.host, repoInfo?.remote, hosted);
  if (!repoInfo?.remote || forgeKindOfRemote(repoInfo.remote, setting) !== 'github') return null;
  const parsed = parseRemote(repoInfo.remote);
  if (!parsed) return null;
  const reason = githubOverrideRefusal(setting, hosted);
  if (reason) return unavailableGithubDriver(reason);
  const host = setting?.kind === 'github' ? setting.host : parsed.host;
  const driverRoot = setting?.kind === 'github' ? projectRoot ?? repoInfo.root : repoInfo.root;
  return createGithubDriver(driverRoot, { host, owner: parsed.owner, repo: parsed.repo }, mergeLiveInTrial, host !== parsed.host);
}

function unavailableGithubDriver(reason: string): ForgeDriver {
  const availability = { available: false as const, reason };
  return {
    ...closedReads('github', reason),
    detect: async () => availability,
    detectCached: () => availability,
    listIssues: async () => [],
    listPRs: async () => [],
    prStatus: async () => null,
    prMergeState: async () => availability,
    viewUrl: () => null,
  };
}

const NO_CODE_HOST = 'This project has no code host. Choose one in its settings.';

/** Set when the user moved this project off GitHub: everything but its reads then answers "not here", without `gh`. */
function offGithub(repoRoot: string): { kind: ForgeKind; reason: string } | undefined {
  const setting = forgeSettingOf(repoRoot);
  if (setting?.kind === 'gitlab') return { kind: 'gitlab', reason: GITLAB_NOT_YET };
  const reason = githubOverrideRefusal(setting);
  if (reason) return { kind: 'github', reason };
  return setting?.kind === 'none' ? { kind: 'github', reason: NO_CODE_HOST } : undefined;
}

/**
 * The reads for a project's root. GitHub unless its Code host setting says otherwise, whatever the
 * remote says: `gh` picks the repository itself and explains in the payload why it could not.
 */
export function forgeReads(repoRoot: string, hosted = process.env.CEZ_REMOTE === '1'): ForgeReads {
  const setting = forgeSettingOf(repoRoot);
  if (setting?.kind === 'gitlab') return createGitlabReads(repoRoot, setting.host, hosted);
  const off = offGithub(repoRoot);
  return off ? closedReads(off.kind, off.reason) : createGithubReads(repoRoot);
}

/** What a task and its watches do with a pull request. Same choice as `forgeReads`. */
export function forgeTasks(repoRoot: string): ForgeTasks {
  const off = offGithub(repoRoot);
  return off ? closedTasks(off.kind, off.reason) : createGithubTasks(repoRoot);
}

/** The pull request states goals and cards share. Same choice as `forgeReads`. */
export function forgeStatuses(repoRoot: string): ForgeStatuses {
  const off = offGithub(repoRoot);
  return off ? closedStatuses(off.kind, off.reason) : createGithubStatuses(repoRoot);
}

/** Review threads and comments. Same choice as `forgeReads`. */
export function forgeReviews(repoRoot: string): ForgeReviews {
  const off = offGithub(repoRoot);
  return off ? closedReviews(off.kind, off.reason) : createGithubReviews(repoRoot);
}

/** The dry-run catalog answers without a remote, so its merge panel needs a driver without one. */
export function dryRunForge(repoRoot: string): ForgeDriver {
  return createGithubDriver(repoRoot, { host: 'github.com', owner: 'mock', repo: 'repo' });
}

export { changeHeadRef } from './closed.ts';
export { ForgePrNotFoundError } from './types.ts';
export {
  forgetGithubListCache as forgetForgeListCache, forgetGithubProject as forgetForgeProject, GH_REF_STATUS_MAX as FORGE_REF_STATUS_MAX, githubReadsMocked as forgeReadsMocked, refNumberFromUrl,
} from './github.ts';
export type { ForgeReads, ForgeTasks, ForgeStatuses, ForgeReviews, ForgePrRef, ForgeDriver, ForgeAvailability, ForgeItem, ForgeKind, ForgePrStatus, ForgeRefKind } from './types.ts';
