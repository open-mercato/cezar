import type { ChildProcess } from 'node:child_process';
import type { GithubLoginState } from '@open-mercato/cezar-contract';

/**
 * A code host CLI's device sign-in, driven by cezar without a terminal (spec
 * 2026-10-26-first-run-onboarding): read the one-time code it prints, hand it to the cockpit, and
 * keep the process alive while the CLI waits for the approval. `gh` and `glab` both work this way.
 *
 * One login at a time: a second start while one is pending answers the pending one, because two
 * codes on two screens would each invalidate the other.
 */

/** The CLI prints the code within a second or two; longer means it is stuck on something else. */
const CODE_TIMEOUT_MS = 20_000;

export type DeviceLoginState = GithubLoginState;

export interface DeviceLogin {
  /** Starts a login, or answers the one already running. Resolves once the code is known (or the
   *  process failed before printing one, or the CLI was already signed in). */
  start(): Promise<DeviceLoginState>;
  read(): DeviceLoginState;
  cancel(): void;
}

export interface DeviceLoginOptions {
  spawn(): ChildProcess;
  isSignedIn(): Promise<boolean>;
  codeOf(output: string): string | undefined;
  urlOf(output: string): string;
  loginOf(output: string): string | undefined;
  /** The CLI's own words, made readable for someone who never ran it. */
  explain(output: string, exitCode: number | null): string;
  missing: string;
  noCode: string;
  codeTimeoutMs?: number;
}

export function createDeviceLogin(opts: DeviceLoginOptions): DeviceLogin {
  let state: DeviceLoginState = { status: 'idle' };
  let child: ChildProcess | null = null;
  let starting: Promise<DeviceLoginState> | null = null;
  /** Ends a start still waiting for its code — a cancel must not leave the request hanging. */
  let abandonStart: ((value: DeviceLoginState) => void) | null = null;

  const settle = (next: DeviceLoginState): void => {
    state = next;
    child = null;
  };

  const login = (): Promise<DeviceLoginState> =>
    new Promise<DeviceLoginState>((resolveCode) => {
      let output = '';
      let answered = false;
      let codeTimer: ReturnType<typeof setTimeout> | null = null;
      const answer = (value: DeviceLoginState): void => {
        if (answered) return;
        answered = true;
        if (codeTimer) clearTimeout(codeTimer);
        starting = null;
        abandonStart = null;
        resolveCode(value);
      };
      abandonStart = answer;
      let proc: ChildProcess;
      try {
        proc = opts.spawn();
      } catch (err) {
        settle({ status: 'failed', error: notFound(err) ? opts.missing : errText(err), notFound: notFound(err) });
        answer(state);
        return;
      }
      child = proc;
      trackForExit(proc);
      codeTimer = setTimeout(() => {
        proc.kill();
        settle({ status: 'failed', error: opts.noCode });
        answer(state);
      }, opts.codeTimeoutMs ?? CODE_TIMEOUT_MS);
      const onData = (chunk: Buffer | string): void => {
        output += chunk.toString();
        if (output.length > 16_384) output = output.slice(-8_192);
        if (answered) return;
        const code = opts.codeOf(output);
        if (code) {
          state = { status: 'pending', code, url: opts.urlOf(output) };
          answer(state);
        }
      };
      proc.stdout?.on('data', onData);
      proc.stderr?.on('data', onData);
      proc.on('error', (err) => {
        if (child !== proc) return;
        settle({ status: 'failed', error: notFound(err) ? opts.missing : errText(err), notFound: notFound(err) });
        answer(state);
      });
      proc.on('exit', (code) => {
        if (child !== proc) return;
        const login = opts.loginOf(output);
        if (code === 0) settle(login ? { status: 'done', login } : { status: 'done' });
        else settle({ status: 'failed', error: opts.explain(output, code) });
        answer(state);
      });
    });

  const start = (): Promise<DeviceLoginState> => {
    if (starting) return starting;
    if (state.status === 'pending') return Promise.resolve(state);
    state = { status: 'starting' };
    starting = opts.isSignedIn()
      .catch(() => false)
      .then((signedIn) => {
        if (state.status !== 'starting') return state;
        if (!signedIn) return login();
        state = { status: 'done' };
        starting = null;
        return state;
      });
    return starting;
  };

  const cancel = (): void => {
    const proc = child;
    const abandon = abandonStart;
    child = null;
    starting = null;
    abandonStart = null;
    state = { status: 'idle' };
    proc?.kill();
    abandon?.({ status: 'idle' });
  };

  return { start, read: () => state, cancel };
}

const liveChildren = new Set<ChildProcess>();
let exitHookInstalled = false;

/** A login left waiting must not outlive cezar: the CLI would keep polling for 15 minutes. */
function trackForExit(proc: ChildProcess): void {
  liveChildren.add(proc);
  proc.once('exit', () => liveChildren.delete(proc));
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => {
    for (const live of liveChildren) live.kill();
  });
}

export function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function notFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: unknown }).code === 'ENOENT';
}
