import { z } from 'zod';
import type { CodeHostCheck } from '@open-mercato/cezar-contract';
import { getRepoInfo } from '../../git.ts';
import { doesNotStart, failed, glab, glabEnv, glabFailure, glabOutput, gitlabProject, isNotFound, notGitlab, notInstalled, tooOld } from './cli.ts';

/**
 * Can cezar read this project on that GitLab server? Asked only for a project whose Code host
 * setting is GitLab, or while the user picks it. The sign-in is `glab`'s own: cezar stores no token.
 */

/** `glab api --hostname` and the JSON output cezar reads are settled from here on. */
const MIN_GLAB = [1, 40] as const;
const OK_TTL_MS = 5 * 60_000;
const FAILED_TTL_MS = 60_000;
const CACHE_MAX = 50;

const userSchema = z.object({ username: z.string().min(1) });

function glabTooOld(output: string): string | undefined {
  const match = /\b(\d+)\.(\d+)(?:\.\d+)?/.exec(output);
  if (!match) return undefined; // a development build prints no number
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major < MIN_GLAB[0] || (major === MIN_GLAB[0] && minor < MIN_GLAB[1]) ? match[0] : undefined;
}

async function runCheck(root: string, remote: string | undefined, host: string, trusted: readonly string[], trustRemote: boolean): Promise<CodeHostCheck> {
  const repo = await gitlabProject(root, remote, host);
  if ('ok' in repo) return repo;
  const { env, tokenVar } = glabEnv(host, trustRemote ? repo.host : undefined, trusted);
  try {
    const old = glabTooOld(await glab(root, ['--version'], env));
    if (old) return tooOld(old, MIN_GLAB.join('.'));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? notInstalled() : doesNotStart();
  }
  const api = (path: string) => glab(root, ['api', path, '--hostname', host], env);
  const [user, project] = await Promise.allSettled([api('user'), api(`projects/${encodeURIComponent(repo.path)}`)]);
  if (user.status === 'rejected') {
    const failure = glabFailure(user.reason, host, tokenVar);
    return failure.code !== 'signed-out' && isNotFound(user.reason) ? notGitlab(host) : failure;
  }
  let account: string;
  try {
    account = userSchema.parse(JSON.parse(user.value)).username;
  } catch {
    return notGitlab(host);
  }
  if (project.status === 'rejected') {
    if (/\b40[134]\b/.test(glabOutput(project.reason))) {
      return failed('no-access', `No access to ${repo.path}`, `${account} can’t read this project on ${host}. Check the git remote, or ask for access.`);
    }
    return glabFailure(project.reason, host, tokenVar);
  }
  return { ok: true, text: tokenVar ? `Signed in with ${tokenVar}` : `Signed in as ${account}` };
}

const cache = new Map<string, { at: number; result: CodeHostCheck }>();
const inflight = new Map<string, Promise<CodeHostCheck>>();

function fresh(hit: { at: number; result: CodeHostCheck } | undefined): boolean {
  return hit !== undefined && Date.now() - hit.at < (hit.result.ok ? OK_TTL_MS : FAILED_TTL_MS);
}

export interface GitlabCheckInput {
  root: string;
  host: string;
  /** Hosts the user has already saved for this project: a `GITLAB_TOKEN` may go there. */
  trusted?: readonly string[];
  /** The user is checking this project's own server, so an env token may go to its remote. */
  trustRemote?: boolean;
  refresh?: boolean;
}

/** Cached for five minutes when it passes and one minute when it doesn't. Never throws. */
export async function checkGitlab({ root, host, trusted = [], trustRemote = true, refresh = false }: GitlabCheckInput): Promise<CodeHostCheck> {
  if (process.env.CEZ_DRY_RUN === '1') return { ok: true, text: 'Signed in as dry-run' };
  const remote = (await getRepoInfo(root, { allowUnborn: true }))?.remote;
  // The trust is part of the key: an answer read without the token must not outlive Save.
  const key = [root, host, remote ?? '', trusted.includes(host) ? 'saved' : '', trustRemote ? 'remote' : ''].join('\0');
  const hit = cache.get(key);
  if (!refresh && hit && fresh(hit)) return hit.result;
  const running = inflight.get(key);
  if (running) return running;
  const check = runCheck(root, remote, host, trusted, trustRemote)
    .then((result) => {
      cache.delete(key);
      cache.set(key, { at: Date.now(), result });
      while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
      return result;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, check);
  return check;
}

export function clearGitlabChecks(): void {
  cache.clear();
  inflight.clear();
}
