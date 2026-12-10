/**
 * Whether a project's opt-in `worktreeDiscardLocalChanges` is honored: automatic removal of a
 * finished task's worktree then discards uncommitted, untracked and ignored files with it. One
 * answer for retention and for Settings (which shows the reason).
 */
import { loadConfig, type CezConfig } from './config.ts';
import { isLifecycleConfigTracked } from './worktree-lifecycle/config.ts';

export const DISCARD_LOCAL_CHANGES_TRACKED =
  'discarding local changes is off: .ai/cezar/config.json is tracked by git, and only local configuration can grant it';

/** Why the setting is not honored here, or null — also null when it is off. */
export async function worktreeDiscardBlocked(repoRoot: string, config: Pick<CezConfig, 'worktreeDiscardLocalChanges'>): Promise<string | null> {
  if (config.worktreeDiscardLocalChanges !== true) return null;
  return await isLifecycleConfigTracked(repoRoot).catch(() => true) ? DISCARD_LOCAL_CHANGES_TRACKED : null;
}

/** On and honored; any doubt reads as off. */
export async function worktreeDiscardsLocalChanges(repoRoot: string): Promise<boolean> {
  const config = await loadConfig(repoRoot).catch(() => null);
  return config?.worktreeDiscardLocalChanges === true && await worktreeDiscardBlocked(repoRoot, config) === null;
}
