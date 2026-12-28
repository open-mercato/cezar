/**
 * GitHub's own PR events for `PrWatchHub`, opt-in with `CEZ_PR_EVENTS=1`: one `gh event listen
 * --follow` per watched PR. An event only makes the hub read the PR sooner, so polling stays the
 * truth and the fallback. Each listener is a process and a GitHub subscription (limited per account),
 * which is why it is off by default (AGENTS.md § Zero config).
 */
import { spawn } from './core/process-launch.ts';
import { ghEnv } from './core/gh-env.ts';

const EVENTS = [
  'com.github.pull_request.review.submitted.v1',
  'com.github.pull_request.state.changed.v1',
  'com.github.pull_request.head.changed.v1',
  'com.github.pull_request.merge_conflict.v1',
  'com.github.pull_request.check_suite.status.changed.v1',
].join(',');
/** A listener that dies sooner than this could not attach (old gh, GHE, preview off): stop trying. */
const ATTACH_MS = 10_000;
const RESTART_MS = 30_000;

/** `gh event listen` failed to attach once: never retried in this process (events are github.com-only). */
let unsupported = false;

export function prEventsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CEZ_PR_EVENTS === '1' && env.CEZ_DRY_RUN !== '1';
}

/** Starts listening; returns the stop. A no-op when events are off or failed here before. */
export function listenPrEvents(url: string, onEvent: () => void): () => void {
  if (!prEventsEnabled() || unsupported || !/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/.test(url)) return () => undefined;
  let stopped = false;
  let restart: ReturnType<typeof setTimeout> | undefined;
  let child: ReturnType<typeof spawn> | undefined;
  const start = () => {
    if (stopped) return;
    const began = Date.now();
    child = spawn('gh', ['event', 'listen', '--resource', url, '--event', EVENTS, '--follow'], { stdio: ['ignore', 'pipe', 'ignore'], env: ghEnv() });
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (chunk.trim()) onEvent();
    });
    child.on('error', () => undefined);
    child.on('close', () => {
      child = undefined;
      if (stopped) return;
      if (Date.now() - began < ATTACH_MS) {
        unsupported = true;
        return;
      }
      restart = setTimeout(start, RESTART_MS);
      restart.unref?.();
    });
  };
  start();
  return () => {
    stopped = true;
    if (restart) clearTimeout(restart);
    child?.kill();
  };
}
