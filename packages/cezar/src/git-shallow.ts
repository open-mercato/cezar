/**
 * Shallow ancestry is not divergence (#2180): a depth-limited fetch writes the `shallow` file every
 * linked worktree shares, and the common ancestor disappears from all of them.
 */

type Git = (args: string[]) => Promise<{ ok: boolean; stdout: string }>;

/** Actionable diagnostic. Never repairs: no reset, no restoring an old `shallow` file. */
export const SHALLOW_HISTORY_HINT =
  'the repository history is shallow and hides the common ancestor, so this may not be a real divergence — run `git fetch --unshallow` and retry';

export async function isShallowRepository(git: Git): Promise<boolean> {
  const r = await git(['rev-parse', '--is-shallow-repository']);
  return r.ok && r.stdout.trim() === 'true';
}

/** Both commits exist, the repository is shallow, and no common ancestor is visible. A shallow
 *  clone that still shows one reports divergence as usual. */
export async function isAncestryHidden(git: Git, left: string, right: string): Promise<boolean> {
  if (!(await isShallowRepository(git))) return false;
  for (const ref of [left, right]) {
    if (!(await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).ok) return false;
  }
  return !(await git(['merge-base', left, right])).ok;
}
