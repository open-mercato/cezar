import { spawn } from '../core/process-launch.ts';
import type { ChildProcess } from 'node:child_process';
import type { GithubLoginState } from '@open-mercato/cezar-contract';
import { ghEnv } from '../core/gh-env.ts';
import { createDeviceLogin, type DeviceLogin } from './device-login.ts';

/**
 * `POST/GET/DELETE /api/v1/github/login` (spec 2026-10-26-first-run-onboarding, "Sign in does
 * the work"): the GitHub device flow driven by cezar instead of by a terminal the user has to
 * find. cezar spawns `gh auth login --web` with no terminal attached, reads the one-time code
 * `gh` prints, hands it to the cockpit (which shows it with a Copy button and opens GitHub), and
 * keeps the process alive while `gh` polls GitHub for the approval. When `gh` exits 0 the token
 * is wherever `gh` keeps it — the same place `publish-github` and the GitHub tab read from.
 *
 * One login at a time: a second start while one is pending answers the pending one, because two
 * codes on two screens would each invalidate the other. A start while `gh` is already signed in
 * answers `done` without asking GitHub for a code at all.
 */

const GH_LOGIN_ARGS = ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web', '--skip-ssh-key'];
const GH_STATUS_ARGS = ['auth', 'status', '--hostname', 'github.com'];
const CODE_PATTERN = /one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/i;
/** Any `XXXX-XXXX` on a line that mentions a code — for a `gh` that rewords the sentence. */
const BARE_CODE_PATTERN = /^.*code.*\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/im;
const URL_PATTERN = /(https?:\/\/\S+\/login\/device\S*)/;
const LOGIN_PATTERN = /Logged in as\s+([A-Za-z0-9-]+)/;
const DEFAULT_URL = 'https://github.com/login/device';
export const GH_LOGIN_MISSING = 'gh CLI not found — install it from https://cli.github.com';

export type GithubLoginSpawn = (args: string[]) => ChildProcess;

export type GithubLogin = DeviceLogin;

export function createGithubLogin(
  opts: { spawn?: GithubLoginSpawn; isSignedIn?: () => Promise<boolean>; codeTimeoutMs?: number } = {},
): GithubLogin {
  const spawnGh = opts.spawn ?? defaultSpawn;
  return createDeviceLogin({
    spawn: () => spawnGh(GH_LOGIN_ARGS),
    isSignedIn: opts.isSignedIn ?? (() => ghSignedIn(spawnGh)),
    codeOf: (output) => (CODE_PATTERN.exec(output) ?? BARE_CODE_PATTERN.exec(output))?.[1]?.toUpperCase(),
    urlOf: (output) => URL_PATTERN.exec(output)?.[1] ?? DEFAULT_URL,
    loginOf: (output) => LOGIN_PATTERN.exec(output)?.[1],
    explain: explainFailure,
    missing: GH_LOGIN_MISSING,
    noCode: 'GitHub did not answer with a code. Try again.',
    ...(opts.codeTimeoutMs !== undefined ? { codeTimeoutMs: opts.codeTimeoutMs } : {}),
  });
}

let mockGithubSignedIn = false;
/** Dry run only: `CEZ_MOCK_GITHUB_SIGNED_OUT=1` answers "not signed in" until the fake login approves. */
export function mockGithubSignedOut(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CEZ_DRY_RUN === '1' && env.CEZ_MOCK_GITHUB_SIGNED_OUT === '1' && !mockGithubSignedIn;
}

/** `CEZ_DRY_RUN=1`: a fake code that approves itself after a few seconds, so the dialog can be
 *  walked without touching GitHub. */
export function createDryRunGithubLogin(approveAfterMs = 6_000): GithubLogin {
  let state: GithubLoginState = { status: 'idle' };
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    start: () => {
      if (state.status !== 'pending') {
        state = { status: 'pending', code: 'DRY1-RUN2', url: DEFAULT_URL };
        timer = setTimeout(() => {
          state = { status: 'done', login: 'dry-run-user' };
          timer = null;
          mockGithubSignedIn = true;
        }, approveAfterMs);
      }
      return Promise.resolve(state);
    },
    read: () => state,
    cancel: () => {
      if (timer) clearTimeout(timer);
      timer = null;
      state = { status: 'idle' };
    },
  };
}

/**
 * `gh`'s own words, made readable for someone who never ran it. The common failures are the
 * network, an expired or refused code, and a `GH_TOKEN` in cezar's environment, which `gh`
 * always prefers over a login and so refuses to replace.
 */
export function explainFailure(output: string, exitCode: number | null): string {
  if (/GH_TOKEN|GITHUB_TOKEN/.test(output)) {
    return 'cezar was started with GH_TOKEN set, and GitHub CLI uses that token instead of signing in. Unset GH_TOKEN and restart cezar.';
  }
  if (/expired/i.test(output)) return 'The code expired. Try again for a new one.';
  if (/access_denied|denied|cancel/i.test(output)) return 'Sign-in was cancelled on GitHub. Try again when you are ready.';
  if (/dial tcp|no such host|connection refused|network is unreachable|i\/o timeout|TLS handshake|proxyconnect/i.test(output)) {
    return 'GitHub could not be reached. Check your connection and try again.';
  }
  const line = lastLine(output);
  return line || `GitHub CLI stopped with code ${exitCode ?? 'unknown'}. Try again.`;
}

async function ghSignedIn(spawnGh: GithubLoginSpawn): Promise<boolean> {
  return new Promise((resolveSignedIn) => {
    let proc: ChildProcess;
    try {
      proc = spawnGh(GH_STATUS_ARGS);
    } catch {
      resolveSignedIn(false);
      return;
    }
    const timer = setTimeout(() => {
      proc.kill();
      resolveSignedIn(false);
    }, 15_000);
    proc.on('error', () => {
      clearTimeout(timer);
      resolveSignedIn(false);
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      resolveSignedIn(code === 0);
    });
  });
}

function defaultSpawn(args: string[]): ChildProcess {
  return spawn('gh', args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    // No terminal: `gh` then prints the code and the URL instead of waiting for Enter, and
    // never opens a browser of its own — the cockpit does that, on the machine the user is at.
    env: { ...ghEnv(), GH_PROMPT_DISABLED: '1', BROWSER: process.platform === 'win32' ? 'rem' : 'true' },
  });
}

function lastLine(text: string): string {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !CODE_PATTERN.test(line) && !URL_PATTERN.test(line));
  return lines.at(-1) ?? '';
}
