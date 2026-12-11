/**
 * The process a check step (and a landing check) runs: the repo's own commands, its test suite
 * included, in login `bash` for trusted code and without profiles for fork heads. Its own process
 * group means a group signal from inside it
 * (`kill(0)`, `kill(-pgid)`) stays in the check. Sharing the cockpit's group, one test killed a
 * stage it never started and SIGKILLed the cockpit, its agents and the desktop app, twice on
 * 2026-11-25 (`core/child-kill-guard.ts`). `detached` is `setsid()`: the check also leaves the
 * terminal of a cockpit started from one, so a prompt that opens `/dev/tty` (GPG pinentry) cannot.
 * Windows has no process group; `detached` there would open a console window instead.
 */

import { spawnScript, spawnSync } from '../core/process-launch.ts';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { hasSignallablePid } from '../core/child-kill-guard.ts';
import { resolveCheckShell } from './check-shell.ts';

const CHECK_GROUPS = process.platform !== 'win32';
const liveChecks = new Set<ChildProcessWithoutNullStreams>();
let exitHookInstalled = false;

export function spawnCheck(command: string, cwd: string, env: NodeJS.ProcessEnv, loginShell = true): ChildProcessWithoutNullStreams {
  // Untrusted forks skip host profiles (GHSA-rwmp-5wfq-rhxw); lifecycle handling stays shared.
  const args = loginShell ? ['-lc', command] : ['--noprofile', '--norc', '-c', command];
  const child = spawnScript(resolveCheckShell(), args, { cwd, env, detached: CHECK_GROUPS });
  // A check that reads stdin sees EOF instead of waiting forever on a pipe nobody writes (#1182).
  child.stdin.on('error', () => undefined);
  child.stdin.end();
  // Tracked until the output pipes close, not until bash exits: a process bash backgrounded that
  // still holds them must stay reachable by `killLiveChecks` (#1182).
  liveChecks.add(child);
  const forget = () => liveChecks.delete(child);
  child.once('close', forget);
  child.once('error', forget);
  // In its own group a check no longer hears the terminal's Ctrl-C, so the cockpit's exit ends it.
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.on('exit', () => {
      for (const live of liveChecks) signalCheckGroup(live, 'SIGTERM');
    });
  }
  return child;
}

/** Signals the check's whole group — what it started goes too — or just the child without one. */
export function signalCheck(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): void {
  if (!hasSignallablePid(child) || child.exitCode !== null || child.signalCode !== null) return;
  signalCheckGroup(child, signal);
}

/**
 * Like `signalCheck`, but also after bash itself exited: a process it backgrounded keeps the group
 * (and the output pipe) alive, and a timeout or cancel must still reach it (#1182).
 */
export function signalCheckGroup(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): void {
  if (!hasSignallablePid(child)) return;
  if (CHECK_GROUPS) {
    try {
      process.kill(-child.pid!, signal);
      return;
    } catch {
      // the group is already empty: fall through to the child itself
    }
  }
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill(signal);
  } catch {
    // already gone
  }
}

/**
 * SIGKILLs every check still running, group and all; on Windows the tree goes through
 * `taskkill /T /F`. Synchronous, so shutdown paths can call it right before exiting (#1182).
 */
export function killLiveChecks(): void {
  for (const child of liveChecks) {
    if (CHECK_GROUPS) signalCheckGroup(child, 'SIGKILL');
    else if (hasSignallablePid(child)) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  }
  liveChecks.clear();
}

/** Checks still running — for tests. */
export function liveCheckCount(): number {
  return liveChecks.size;
}
