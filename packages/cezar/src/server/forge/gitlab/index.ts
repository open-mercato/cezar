import { parseGitlabRemote } from '../../../git-remotes.ts';
import { isGithubHost } from '../../../github-hosts.ts';
import { forgeSettingOf } from '../../../workspace/forge-setting.ts';
import type { ForgeAvailability, ForgeDriver } from '../types.ts';
import { checkGitlab } from './probe.ts';
import { createGitlabReads } from './reads.ts';

export { createGitlabReads } from './reads.ts';

/** What a GitLab project cannot do yet: every write, its checks and its review threads. */
export const GITLAB_NOT_YET = 'cezar only reads issues and merge requests from GitLab for now';

const lastKnown = new Map<string, ForgeAvailability>();

/** GitLab's read-only driver. It leaves out `recentCreated`, `prMergeState` and `mergePR`, so callers treat them as unsupported. */
export function createGitlabDriver(projectRoot: string, host: string, remote: string | undefined): ForgeDriver {
  const key = `${projectRoot}\0${host}`;
  const detect = async (): Promise<ForgeAvailability> => {
    const saved = forgeSettingOf(projectRoot);
    const check = await checkGitlab({ root: projectRoot, host, trusted: saved?.kind === 'gitlab' ? [saved.host] : [] });
    const answer = check.ok ? { available: true } : { available: false, reason: check.text };
    lastKnown.set(key, answer);
    return answer;
  };
  const reads = createGitlabReads(projectRoot, host);
  return {
    ...reads,
    detect,
    detectCached: () => {
      void detect().catch(() => {}); // revalidate off the request path; the check caches itself
      return lastKnown.get(key) ?? null;
    },
    listIssues: async (opts = {}) => (await reads.listItems({ ...opts, cursors: { prsDone: true } })).issues,
    listPRs: async (opts = {}) => (await reads.listItems({ ...opts, cursors: { issuesDone: true } })).prs,
    prStatus: async () => null,
    viewUrl: (kind, ref) => {
      const repo = remote ? parseGitlabRemote(remote) : null;
      if (!repo || isGithubHost(repo.host)) return null;
      const web = `https://${host}/${repo.path}`;
      switch (kind) {
        case 'repo': return web;
        case 'issue': return `${web}/-/issues/${ref}`;
        case 'pr': return `${web}/-/merge_requests/${ref}`;
        case 'branch': return `${web}/-/tree/${encodeURIComponent(String(ref)).replaceAll('%2F', '/')}`;
        case 'commit': return `${web}/-/commit/${ref}`;
      }
    },
  };
}
