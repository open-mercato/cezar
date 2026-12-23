import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { forgeHostOf, forgeHostSchema } from '@open-mercato/cezar-contract';
import { parse } from 'yaml';
import { shellQuote } from './core/shell-env.ts';

export const GITLAB_COM = 'gitlab.com';
export const GLAB_TOKEN_VARS = ['GLAB_TOKEN', 'GITLAB_TOKEN', 'GITLAB_ACCESS_TOKEN', 'OAUTH_TOKEN'] as const;

/** GitLab CLI host selection. Empty aliases do not override the local CLI configuration. */
const namedGitlabHost = (env: NodeJS.ProcessEnv) =>
  [env.GLAB_HOST, env.GITLAB_HOST, env.GITLAB_URI, env.GITLAB_URL, env.GL_HOST].find((entry) => entry?.trim());

export function gitlabEnvHost(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = namedGitlabHost(env);
  if (!value) return undefined;
  const host = forgeHostSchema.safeParse(forgeHostOf(value));
  return host.success ? host.data : undefined;
}

let cached: { paths: string; at: number; hosts: Set<string> } | undefined;

/** An operator's glab configuration is independent of the settings exposed through the cockpit API. */
export function isConfiguredGitlabHost(host: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const legacy = join(homedir(), '.config', 'glab-cli', 'config.yml');
  const platformHome = process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support')
    : process.platform === 'win32' ? env.LOCALAPPDATA : undefined;
  const xdg = env.XDG_CONFIG_HOME ?? platformHome;
  const system = (env.XDG_CONFIG_DIRS ?? (process.platform === 'linux' ? '/etc/xdg' : '')).split(delimiter).filter(Boolean);
  const files = env.GLAB_CONFIG_DIR ? [join(env.GLAB_CONFIG_DIR, 'config.yml')]
    : [legacy, ...[...(xdg ? [xdg] : []), ...system].map((dir) => join(dir, 'glab-cli', 'config.yml'))];
  const key = files.join('\0');
  if (cached?.paths === key && Date.now() - cached.at < 5_000) return cached.hosts.has(host);
  const hosts = new Set<string>();
  for (const file of files) {
    try {
      const config = parse(readFileSync(file, 'utf8')) as { host?: unknown; hosts?: unknown } | null;
      if (typeof config?.host === 'string') hosts.add(forgeHostOf(config.host));
      if (config?.hosts && typeof config.hosts === 'object') {
        for (const name of Object.keys(config.hosts)) hosts.add(forgeHostOf(name));
      }
      break;
    } catch { /* Missing or unreadable config. */ }
  }
  cached = { paths: key, at: Date.now(), hosts };
  return hosts.has(host);
}

export function forgetGitlabCliHosts(): void {
  cached = undefined;
}

/** A project override or git remote can be edited over the API, so neither grants an env token. */
export function gitlabEnvTokenAllowed(host: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return namedGitlabHost(env) ? host === gitlabEnvHost(env) : host === GITLAB_COM || isConfiguredGitlabHost(host, env);
}

/** Signing in through the API must not add a recipient for an existing unscoped token. */
export function gitlabLoginNeedsHostConfirmation(host: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return GLAB_TOKEN_VARS.some((name) => env[name]) && !namedGitlabHost(env) && !gitlabEnvTokenAllowed(host, env);
}

export function hostedGitlabHostAllowed(host: string, remoteHost?: string): boolean {
  return host === GITLAB_COM || host === gitlabEnvHost() || (host === remoteHost && isConfiguredGitlabHost(host));
}

export function hostedGitlabSettingAllowed(host: string, remoteHost?: string): boolean {
  return host === GITLAB_COM || host === gitlabEnvHost() || host === remoteHost;
}

const portableWord = (value: string): boolean => /^[\w@:/.+-]+$/.test(value) && !value.startsWith('-');

/** cmd.exe expands shell syntax even inside some quoted arguments. Show no command on Windows
 * when an argument needs shell-specific escaping. */
export function gitlabRemoteCommand(remote: string, host: string, path: string, platform = process.platform): string | undefined {
  const args = [remote, `git@${host.replace(/:\d+$/, '')}:${path}.git`];
  if (platform === 'win32' && args.some((arg) => !portableWord(arg))) return undefined;
  return `git remote set-url ${args.map((arg) => portableWord(arg) ? arg : shellQuote(arg)).join(' ')}`;
}
