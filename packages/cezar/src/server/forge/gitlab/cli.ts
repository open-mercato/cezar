import { promisify } from 'node:util';
import { forgeHostOf, type CodeHostCheck } from '@open-mercato/cezar-contract';
import { execFile } from '../../../core/process-launch.ts';
import { shellQuote } from '../../../core/shell-env.ts';
import { parseGitlabRemote } from '../../../git-remotes.ts';
import { isGithubHost } from '../../../github-hosts.ts';
import { forgeHosts } from '../../../workspace/forge-hosts.ts';
import { forgeSettingOf } from '../../../workspace/forge-setting.ts';

/** The one way cezar runs `glab`: which token it may see, and what each failure means in words. */

const exec = promisify(execFile);
export const GLAB_TOKEN_VARS = ['GLAB_TOKEN', 'GITLAB_TOKEN', 'GITLAB_ACCESS_TOKEN', 'OAUTH_TOKEN'] as const;
const CALL_TIMEOUT_MS = 10_000;
const MAX_BUFFER = 32 * 1024 * 1024;

export type GlabFailure = Extract<CodeHostCheck, { ok: false }>;
export const failed = (code: GlabFailure['code'], text: string, help: string, command?: string): GlabFailure => ({
  ok: false, code, text, help, ...(command ? { command } : {}),
});

/** The server the environment names for its token, in `glab`'s own order. Undefined when it names none. */
function envTokenHost(env: NodeJS.ProcessEnv): string | undefined {
  const address = env.GLAB_HOST || env.GITLAB_HOST || env.GITLAB_URI || env.GITLAB_URL || env.GL_HOST;
  return address === undefined ? undefined : forgeHostOf(address);
}

/**
 * A token from the environment goes to a saved server, or to the one it was set for: the server the
 * environment names, else the project's own remote. Never to another address still being typed.
 */
export function glabEnv(host: string, remoteHost: string | undefined, trusted: readonly string[]): { env: NodeJS.ProcessEnv; tokenVar?: string } {
  const env: NodeJS.ProcessEnv = {
    ...process.env, NO_COLOR: '1', GLAB_NO_PROMPT: 'true', GLAB_CHECK_UPDATE: 'false', GLAB_SEND_TELEMETRY: 'false',
    GLAB_ENABLE_CI_AUTOLOGIN: 'false', GIT_TERMINAL_PROMPT: '0',
  };
  if (!trusted.includes(host) && host !== (envTokenHost(process.env) ?? remoteHost)) {
    for (const name of GLAB_TOKEN_VARS) delete env[name];
    for (const name of ['GLAB_API_HOST', 'GITLAB_API_HOST']) delete env[name];
  }
  const tokenVar = GLAB_TOKEN_VARS.find((name) => env[name]);
  return { env, ...(tokenVar ? { tokenVar } : {}) };
}

/**
 * Where a background read may send an environment token: a saved GitLab host, and the remote's own
 * server only when its name, glab's config or that save says GitLab. An anonymous probe answer is not enough.
 */
export function gitlabTrust(root: string, host: string): { trusted: string[]; trustRemote: boolean } {
  const saved = forgeSettingOf(root);
  const via = forgeHosts.detect(host)?.via;
  return { trusted: saved?.kind === 'gitlab' ? [saved.host] : [], trustRemote: saved?.kind === 'gitlab' || via === 'remote' || via === 'glab' };
}

export async function glab(root: string, args: string[], env: NodeJS.ProcessEnv, timeout = CALL_TIMEOUT_MS): Promise<string> {
  return (await exec('glab', args, { cwd: root, env, timeout, maxBuffer: MAX_BUFFER })).stdout;
}

/** What `glab` printed. Node's own message repeats the arguments, whose numbers look like HTTP codes. */
export function glabOutput(error: unknown): string {
  const { stderr, stdout, message } = error as { stderr?: string; stdout?: string; message?: string };
  return `${stderr ?? ''}\n${stdout ?? ''}`.trim() || (message ?? '');
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
export const isNotFound = (error: unknown) => /\b404\b/.test(glabOutput(error));
/** The 404 is about the item: the project itself was found. */
export const isItemNotFound = (error: unknown) => isNotFound(error) && !/project not found/i.test(glabOutput(error));

const installCommand = (verb: 'install' | 'upgrade') => (process.platform === 'win32' ? `winget ${verb} glab.glab` : `brew ${verb} glab`);
export const notInstalled = () =>
  failed('missing', 'glab isn’t installed', 'cezar reads GitLab through glab, GitLab’s own command line tool.', installCommand('install'));
export const doesNotStart = () => failed('missing', 'glab doesn’t start', 'Reinstall glab, GitLab’s own command line tool.', installCommand('install'));
export const tooOld = (version: string, min: string) =>
  failed('outdated', `glab ${version} is too old`, `cezar needs glab ${min} or newer.`, installCommand('upgrade'));
export const notGitlab = (host: string) => failed('not-gitlab', `${host} doesn’t answer like GitLab`, 'Check the address.');

/** Why a call to `host` failed. A 404 depends on what was asked, so callers look at that first. */
export function glabFailure(error: unknown, host: string, tokenVar?: string): GlabFailure {
  if (isMissing(error)) return notInstalled();
  const output = glabOutput(error);
  if (/\b401\b|unauthorized|auth login|not (?:been )?authenticated|no token/i.test(output)) {
    return tokenVar
      ? failed('signed-out', `${host} doesn’t accept ${tokenVar}`, `Set a working ${tokenVar} and restart cezar.`)
      : failed('signed-out', `Not signed in to ${host}`, 'Run this on the computer running cezar.', `glab auth login --hostname ${host}`);
  }
  if (/\b429\b|too many requests/i.test(output)) return failed('unreachable', `${host} asked cezar to slow down`, 'Try again in a minute.');
  if (/\b403\b|forbidden|insufficient_scope/i.test(output)) {
    return failed('no-access', `${host} refused the ${tokenVar ? `token in ${tokenVar}` : 'request'}`, 'Your account or token may not read this. A token needs the read_api scope.');
  }
  if (/x509|certificate/i.test(output)) {
    return failed('unreachable', `cezar can’t verify the certificate of ${host}`, `Give glab your server’s certificate: glab config set ca_cert <file> --host ${host}`);
  }
  if (/\b5\d\d\b/.test(output) || graphqlError(output)) return failed('unreachable', `${host} answered with an error`, 'Try again in a minute.');
  return failed('unreachable', `cezar can’t reach ${host}`, 'Check the address, or connect to your VPN.');
}

const graphqlError = (output: string) => /"errors"\s*:/.test(output);

/** One argument of a command the user copies. Its text can come from the remote's URL. */
const shellWord = (value: string) => (/^[\w@:/.+-]+$/.test(value) && !value.startsWith('-') ? value : shellQuote(value));

async function mainRemoteName(root: string): Promise<string> {
  const names = await exec('git', ['remote'], { cwd: root, timeout: 5_000 }).then(({ stdout }) => stdout.split('\n').filter(Boolean), (): string[] => []);
  return names.includes('origin') ? 'origin' : (names[0] ?? 'origin');
}

/** The project's path on its GitLab server, or why its remote names none. */
export async function gitlabProject(root: string, remote: string | undefined, host: string): Promise<{ host: string; path: string } | GlabFailure> {
  const repo = remote ? parseGitlabRemote(remote) : null;
  if (!repo) return failed('no-remote', 'This project has no git remote', 'Add a remote that points at GitLab, then check again.');
  if (isGithubHost(repo.host)) {
    return failed('remote', `This project’s git remote is still on ${repo.host}`, 'Point the remote at GitLab, then check again.',
      `git remote set-url ${shellWord(await mainRemoteName(root))} ${shellWord(`git@${host.replace(/:\d+$/, '')}:${repo.path}.git`)}`);
  }
  return repo;
}
