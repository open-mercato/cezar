import { promisify } from 'node:util';
import { z } from 'zod';
import type { CodeHostCheck } from '@open-mercato/cezar-contract';
import { execFile } from '../../../core/process-launch.ts';
import { shellQuote } from '../../../core/shell-env.ts';
import { parseGitlabRemote } from '../../../git-remotes.ts';
import { isGithubHost } from '../../../github-hosts.ts';
import { getRepoInfo } from '../../git.ts';

/**
 * Can cezar read this project on that GitLab server? Asked only for a project whose Code host
 * setting is GitLab, or while the user picks it. The sign-in is `glab`'s own: cezar stores no token.
 */

const exec = promisify(execFile);

/** `glab api --hostname` and the JSON output cezar reads are settled from here on. */
const MIN_GLAB = [1, 40] as const;
const TOKEN_VARS = ['GITLAB_TOKEN', 'GITLAB_ACCESS_TOKEN', 'OAUTH_TOKEN'] as const;
const CALL_TIMEOUT_MS = 10_000;
const OK_TTL_MS = 5 * 60_000;
const FAILED_TTL_MS = 60_000;
const CACHE_MAX = 50;

const userSchema = z.object({ username: z.string().min(1) });

type Failure = Extract<CodeHostCheck, { ok: false }>;
const failed = (code: Failure['code'], text: string, help: string, command?: string): Failure => ({
  ok: false, code, text, help, ...(command ? { command } : {}),
});

/** The server the environment names for its token, in `glab`'s own order. Undefined when it names none. */
function envTokenHost(env: NodeJS.ProcessEnv): string | undefined {
  const named = env.GITLAB_HOST || env.GITLAB_URI || env.GITLAB_URL || env.GL_HOST;
  return named?.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
}

/**
 * A token from the environment goes to a saved server, or to the one it was set for: the server the
 * environment names, else the project's own remote. Never to another address still being typed.
 */
function glabEnv(host: string, remoteHost: string, trusted: readonly string[]): { env: NodeJS.ProcessEnv; tokenVar?: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1', NO_PROMPT: '1', GLAB_CHECK_UPDATE: 'false', GIT_TERMINAL_PROMPT: '0' };
  if (!trusted.includes(host) && host !== (envTokenHost(process.env) ?? remoteHost)) {
    for (const name of TOKEN_VARS) delete env[name];
  }
  const tokenVar = TOKEN_VARS.find((name) => env[name]);
  return { env, ...(tokenVar ? { tokenVar } : {}) };
}

function glabTooOld(output: string): string | undefined {
  const match = /\b(\d+)\.(\d+)(?:\.\d+)?/.exec(output);
  if (!match) return undefined; // a development build prints no number
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major < MIN_GLAB[0] || (major === MIN_GLAB[0] && minor < MIN_GLAB[1]) ? match[0] : undefined;
}

const installCommand = (verb: 'install' | 'upgrade') => (process.platform === 'win32' ? `winget ${verb} glab.glab` : `brew ${verb} glab`);
const messageOf = (error: unknown) => {
  const { stderr, stdout, message } = error as { stderr?: string; stdout?: string; message?: string };
  return `${stderr ?? ''}\n${stdout ?? ''}\n${message ?? ''}`;
};

/** One argument of a command the user copies. Its text can come from the remote's URL. */
const shellWord = (value: string) => (/^[\w@:/.+-]+$/.test(value) && !value.startsWith('-') ? value : shellQuote(value));

async function mainRemoteName(root: string): Promise<string> {
  const names = await exec('git', ['remote'], { cwd: root, timeout: 5_000 }).then(({ stdout }) => stdout.split('\n').filter(Boolean), (): string[] => []);
  return names.includes('origin') ? 'origin' : (names[0] ?? 'origin');
}

async function runCheck(root: string, host: string, remote: string | undefined, trusted: readonly string[]): Promise<CodeHostCheck> {
  const repo = remote ? parseGitlabRemote(remote) : null;
  if (!repo) return failed('no-remote', 'This project has no git remote', 'Add a remote that points at GitLab, then check again.');
  if (isGithubHost(repo.host)) {
    return failed('remote', `This project’s git remote is still on ${repo.host}`, 'Point the remote at GitLab, then check again.',
      `git remote set-url ${shellWord(await mainRemoteName(root))} ${shellWord(`git@${host.replace(/:\d+$/, '')}:${repo.path}.git`)}`);
  }
  const { env, tokenVar } = glabEnv(host, repo.host, trusted);
  const glab = (args: string[]) => exec('glab', args, { cwd: root, env, timeout: CALL_TIMEOUT_MS, maxBuffer: 5 * 1024 * 1024 });
  try {
    const old = glabTooOld((await glab(['--version'])).stdout);
    if (old) return failed('outdated', `glab ${old} is too old`, `cezar needs glab ${MIN_GLAB.join('.')} or newer.`, installCommand('upgrade'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return failed('missing', 'glab isn’t installed', 'cezar reads GitLab through glab, GitLab’s own command line tool.', installCommand('install'));
    }
    return failed('missing', 'glab doesn’t start', 'Reinstall glab, GitLab’s own command line tool.', installCommand('install'));
  }
  const api = (path: string) => glab(['api', path, '--hostname', host]);
  const [user, project] = await Promise.allSettled([api('user'), api(`projects/${encodeURIComponent(repo.path)}`)]);
  if (user.status === 'rejected') {
    const message = messageOf(user.reason);
    if (/\b401\b|unauthorized|auth login|not (?:been )?authenticated|no token/i.test(message)) {
      return failed('signed-out', `Not signed in to ${host}`, 'Run this on the computer running cezar.', `glab auth login --hostname ${host}`);
    }
    if (/\b403\b|forbidden|insufficient_scope/i.test(message)) {
      return failed('no-access', `${host} refused the ${tokenVar ? `token in ${tokenVar}` : 'sign-in'}`, 'It can’t use GitLab’s API. Give the token the read_api scope.');
    }
    if (/\b404\b/.test(message)) return failed('not-gitlab', `${host} doesn’t answer like GitLab`, 'Check the address.');
    return failed('unreachable', `cezar can’t reach ${host}`, 'Check the address, or connect to your VPN.');
  }
  let account: string | undefined;
  try {
    account = userSchema.parse(JSON.parse(user.value.stdout)).username;
  } catch {
    return failed('not-gitlab', `${host} doesn’t answer like GitLab`, 'Check the address.');
  }
  if (project.status === 'rejected') {
    if (/\b40[134]\b/.test(messageOf(project.reason))) {
      return failed('no-access', `No access to ${repo.path}`, `${account} can’t read this project on ${host}. Check the git remote, or ask for access.`);
    }
    return failed('unreachable', `cezar can’t reach ${host}`, 'Check the address, or connect to your VPN.');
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
  refresh?: boolean;
}

/** Cached for five minutes when it passes and one minute when it doesn't. Never throws. */
export async function checkGitlab({ root, host, trusted = [], refresh = false }: GitlabCheckInput): Promise<CodeHostCheck> {
  if (process.env.CEZ_DRY_RUN === '1') return { ok: true, text: 'Signed in as dry-run' };
  const remote = (await getRepoInfo(root, { allowUnborn: true }))?.remote;
  // The trust is part of the key: an answer read without the token must not outlive Save.
  const key = [root, host, remote ?? '', trusted.includes(host) ? 'saved' : ''].join('\0');
  const hit = cache.get(key);
  if (!refresh && hit && fresh(hit)) return hit.result;
  const running = inflight.get(key);
  if (running) return running;
  const check = runCheck(root, host, remote, trusted)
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
