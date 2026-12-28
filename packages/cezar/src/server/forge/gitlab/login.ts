import type { ChildProcess } from 'node:child_process';
import { z } from 'zod';
import { forgeHostOf, type CodeHostLoginState } from '@open-mercato/cezar-contract';
import { spawn } from '../../../core/process-launch.ts';
import { createDeviceLogin, type DeviceLogin } from '../../device-login.ts';
import { GLAB_TOKEN_VARS } from '../../../gitlab-hosts.ts';
import { glab, glabEnv, glabFailure, notInstalled } from './cli.ts';

/**
 * Signs `glab` in to one GitLab server from the cockpit. The one-time code first; a server or `glab`
 * too old for it asks for a personal access token instead, which cezar checks and hands to `glab`
 * through its input. cezar keeps neither.
 */

const CODE_PATTERN = /one-time code:\s*([A-Z0-9][A-Z0-9-]{3,31})/i;
const URL_PATTERN = /(https:\/\/[^\s]+\/oauth\/device[^\s]*)/;
const LOGIN_PATTERN = /Logged in as\s+([\w.-]+)/;
const TOKEN_TIMEOUT_MS = 20_000;
const OFFLINE = /dial tcp|no such host|connection refused|network is unreachable|i\/o timeout|tls handshake|proxyconnect/i;

const userSchema = z.object({ username: z.string().min(1) });

export type GlabSpawn = (args: string[], env: NodeJS.ProcessEnv) => ChildProcess;

export interface GitlabLogin {
  start(root: string, host: string): Promise<CodeHostLoginState>;
  submitToken(root: string, host: string, token: string): Promise<CodeHostLoginState>;
  read(root: string): CodeHostLoginState;
  cancel(root: string): void;
}

/** GitLab opens this page with the name and the one permission cezar needs filled in. */
export const gitlabTokenUrl = (host: string) => `https://${host}/-/user_settings/personal_access_tokens?name=cezar&scopes=read_api`;

function onHost(url: string, host: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.host.toLowerCase() === host && !parsed.username;
  } catch {
    return false;
  }
}

/** No environment token: `glab` would keep using it instead of signing in. */
const cleanEnv = (host: string): NodeJS.ProcessEnv => {
  const { env } = glabEnv(host);
  for (const name of GLAB_TOKEN_VARS) delete env[name];
  return { ...env, GLAB_API_HOST: host, GITLAB_API_HOST: host, GLAB_API_PROTOCOL: 'https', API_PROTOCOL: 'https' };
};

function explain(output: string, exitCode: number | null): string {
  if (/expired/i.test(output)) return 'The code expired. Try again for a new one.';
  if (/access_denied|denied|cancel/i.test(output)) return 'The sign-in was refused on GitLab. Try again when you are ready.';
  return output.trim().split('\n').at(-1)?.trim() || `glab stopped with code ${exitCode ?? 'unknown'}. Try again.`;
}

interface Session {
  root: string;
  host: string;
  /** Absent while a pasted token is being checked. */
  machine?: DeviceLogin;
  saving?: ChildProcess;
  settled?: CodeHostLoginState;
}

function signInBusy(host: string): CodeHostLoginState {
  return { status: 'failed', host, error: 'Another GitLab sign-in is in progress. Finish or cancel it where it started, then try again.' };
}

export function createGitlabLogin(opts: { spawn?: GlabSpawn; onDone?: () => void; codeTimeoutMs?: number } = {}): GitlabLogin {
  const spawnGlab: GlabSpawn = opts.spawn ?? ((args, env) => spawn('glab', args, { stdio: ['pipe', 'pipe', 'pipe'], env }));
  let current: Session | null = null;

  const settle = (session: Session, state: CodeHostLoginState): CodeHostLoginState => {
    session.settled = state;
    if (state.status === 'done') opts.onDone?.();
    return state;
  };
  const readCurrent = (): CodeHostLoginState => {
    if (!current) return { status: 'idle' };
    if (current.settled) return current.settled;
    const { host } = current;
    const state = current.machine?.read() ?? { status: 'starting' as const };
    if (state.status === 'done') return settle(current, { status: 'done', host, ...(state.login ? { login: state.login } : {}) });
    if (state.status === 'failed') return settle(current, { status: 'failed', host, error: state.error });
    return state.status === 'pending' ? { status: 'pending', host, code: state.code, url: state.url } : { status: 'starting', host };
  };
  const read = (root: string): CodeHostLoginState => current?.root === root ? readCurrent() : { status: 'idle' };
  const clear = (): void => {
    const session = current;
    current = null;
    session?.machine?.cancel();
    session?.saving?.kill();
  };
  const cancel = (root: string): void => {
    if (current?.root === root) clear();
  };

  const start = async (root: string, address: string): Promise<CodeHostLoginState> => {
    const host = forgeHostOf(address);
    const before = readCurrent();
    if (current && (before.status === 'starting' || before.status === 'pending')) {
      if (current.root !== root || current.host !== host) return signInBusy(host);
      if (before.status === 'starting') await current.machine?.start();
      return read(root);
    }
    if (current?.root === root && current.host === host && before.status === 'token') return before;
    clear();
    let output = '';
    const machine = createDeviceLogin({
      spawn: () => {
        const child = spawnGlab(['auth', 'login', '--hostname', host, '--device'], cleanEnv(host));
        child.stdin?.end();
        return child;
      },
      isSignedIn: () => glab(root, ['api', 'user', '--hostname', host], cleanEnv(host)).then(() => true, () => false),
      codeOf: (text) => {
        output = text;
        // The page's address is on the next line: without it there is nothing to open yet.
        return URL_PATTERN.test(text) ? CODE_PATTERN.exec(text)?.[1]?.toUpperCase() : undefined;
      },
      urlOf: (text) => URL_PATTERN.exec(text)?.[1] ?? '',
      loginOf: (text) => LOGIN_PATTERN.exec(text)?.[1],
      explain: (text, code) => {
        output = text;
        return explain(text, code);
      },
      missing: notInstalled().text,
      noCode: `${host} did not answer with a code.`,
      ...(opts.codeTimeoutMs !== undefined ? { codeTimeoutMs: opts.codeTimeoutMs } : {}),
    });
    const session: Session = { root, host, machine };
    current = session;
    const state = await machine.start();
    if (current !== session) return read(root);
    if (state.status === 'failed') {
      if (state.notFound) return settle(session, { status: 'failed', host, error: state.error });
      if (OFFLINE.test(output)) return settle(session, { status: 'failed', host, error: `cezar can’t reach ${host}` });
      return settle(session, { status: 'token', host, url: gitlabTokenUrl(host) });
    }
    if (state.status === 'pending' && !onHost(state.url, host)) {
      machine.cancel();
      return settle(session, { status: 'token', host, url: gitlabTokenUrl(host) });
    }
    return read(root);
  };

  const submitToken = async (root: string, address: string, token: string): Promise<CodeHostLoginState> => {
    const host = forgeHostOf(address);
    const before = readCurrent();
    if (current && (before.status === 'starting' || before.status === 'pending')) return signInBusy(host);
    clear();
    const session: Session = { root, host };
    current = session;
    const refused = (error: string) => settle(session, { status: 'token', host, url: gitlabTokenUrl(host), error });
    let login: string;
    try {
      const user = await glab(root, ['api', 'user', '--hostname', host], { ...cleanEnv(host), GLAB_TOKEN: token, GITLAB_TOKEN: token, GLAB_HOST: host, GITLAB_HOST: host });
      login = userSchema.parse(JSON.parse(user)).username;
    } catch (error) {
      if (current !== session) return read(root);
      const failure = glabFailure(error, host, 'this token');
      return refused(failure.code === 'signed-out' || failure.code === 'no-access'
        ? `${host} didn’t accept this token. It needs the read_api scope.` : failure.text);
    }
    if (current !== session) return read(root);
    const saved = await new Promise<boolean>((resolve) => {
      const child = spawnGlab(['auth', 'login', '--hostname', host, '--stdin'], cleanEnv(host));
      session.saving = child;
      const timer = setTimeout(() => {
        child.kill();
        finish(false);
      }, TOKEN_TIMEOUT_MS);
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        delete session.saving;
        resolve(ok);
      };
      child.stdout?.resume();
      child.stderr?.resume();
      child.on('error', () => finish(false));
      child.on('exit', (code) => finish(code === 0));
      child.stdin?.on('error', () => {});
      child.stdin?.end(`${token}\n`);
    });
    if (current !== session) return read(root);
    return saved ? settle(session, { status: 'done', host, login }) : refused('glab could not save the token');
  };

  return { start, submitToken, read, cancel };
}

/** `CEZ_DRY_RUN=1`: a fake code that approves itself, so the dialog can be walked offline. */
export function createDryRunGitlabLogin(approveAfterMs = 6_000): GitlabLogin {
  let state: CodeHostLoginState = { status: 'idle' };
  let owner: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = (host: string) => (state = { status: 'done', host, login: 'dry-run' });
  return {
    start: async (root, address) => {
      const host = forgeHostOf(address);
      if (state.status === 'pending') return owner === root && state.host === host ? state : signInBusy(host);
      owner = root;
      clearTimeout(timer);
      timer = setTimeout(() => done(host), approveAfterMs);
      timer.unref();
      return (state = { status: 'pending', host, code: 'DRY1RUN2', url: `https://${host}/oauth/device` });
    },
    submitToken: async (root, address) => {
      const host = forgeHostOf(address);
      if (state.status === 'pending' && owner !== root) return signInBusy(host);
      owner = root;
      clearTimeout(timer);
      return done(host);
    },
    read: (root) => owner === root ? state : { status: 'idle' },
    cancel: (root) => {
      if (owner !== root) return;
      clearTimeout(timer);
      owner = undefined;
      state = { status: 'idle' };
    },
  };
}
