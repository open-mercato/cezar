import { closedReads } from '../closed.ts';
import type { ForgeAvailability, ForgeDriver } from '../types.ts';
import { checkGitlab } from './probe.ts';

export const GITLAB_NOT_YET = 'cezar can’t read GitLab merge requests and issues yet';

const lastKnown = new Map<string, ForgeAvailability>();

/** Phase 2's GitLab driver: it knows whether you are signed in, and nothing else yet. */
export function createGitlabDriver(projectRoot: string, host: string, hosted: boolean): ForgeDriver {
  const key = `${projectRoot}\0${host}`;
  const detect = async (): Promise<ForgeAvailability> => {
    const check = await checkGitlab({ root: projectRoot, host, hosted });
    const answer = check.ok ? { available: true } : { available: false, reason: check.text };
    lastKnown.set(key, answer);
    return answer;
  };
  return {
    ...closedReads('gitlab', GITLAB_NOT_YET),
    detect,
    detectCached: () => {
      void detect().catch(() => {}); // revalidate off the request path; the check caches itself
      return lastKnown.get(key) ?? null;
    },
    listIssues: async () => [],
    listPRs: async () => [],
    prStatus: async () => null,
    viewUrl: () => null,
  };
}
