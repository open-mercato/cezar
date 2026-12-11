/**
 * Whether a project's opt-in `worktreeDiscardLocalChanges` is honored: automatic removal of a
 * finished task's worktree then discards uncommitted, untracked and ignored files with it. One
 * answer for retention and for Settings (which shows the reason).
 */
import { execFile } from './core/process-launch.ts';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { loadConfig, type CezConfig } from './config.ts';

export const DISCARD_LOCAL_CHANGES_TRACKED =
  'discarding local changes is off: .ai/cezar/config.json is tracked by git, and only local configuration can grant it';

export const DISCARD_LOCAL_CHANGES_UNKNOWN =
  'discarding local changes is off: git could not tell whether .ai/cezar/config.json is tracked';

/** Only `git ls-files --error-unmatch` exiting 1 proves "not tracked"; any other failure is unknown. */
async function configTracking(repoRoot: string): Promise<'tracked' | 'untracked' | 'unknown'> {
  return promisify(execFile)('git', ['ls-files', '--error-unmatch', '--', join('.ai', 'cezar', 'config.json')], { cwd: repoRoot })
    .then(() => 'tracked' as const, (error: { code?: unknown }) => (error?.code === 1 ? 'untracked' as const : 'unknown' as const));
}

/** Why the setting is not honored here, or null — also null when it is off. */
export async function worktreeDiscardBlocked(repoRoot: string, config: Pick<CezConfig, 'worktreeDiscardLocalChanges'>): Promise<string | null> {
  if (config.worktreeDiscardLocalChanges !== true) return null;
  const tracking = await configTracking(repoRoot).catch(() => 'unknown' as const);
  return tracking === 'untracked' ? null : tracking === 'tracked' ? DISCARD_LOCAL_CHANGES_TRACKED : DISCARD_LOCAL_CHANGES_UNKNOWN;
}

/** On and honored; any doubt reads as off. */
export async function worktreeDiscardsLocalChanges(repoRoot: string): Promise<boolean> {
  const config = await loadConfig(repoRoot).catch(() => null);
  return config?.worktreeDiscardLocalChanges === true && await worktreeDiscardBlocked(repoRoot, config) === null;
}
