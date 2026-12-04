// Keep task worktrees out of Spotlight on macOS: every worktree is a full checkout, often with its
// own node_modules and build output, and indexing them all is what pins mds/fseventsd (#resource
// caution goal, item 5). A `.metadata_never_index` marker in a directory asks Spotlight to skip it.
// Best-effort and idempotent: any failure leaves the worktree exactly as usable as before.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

export const SPOTLIGHT_MARKER = '.metadata_never_index';
const EXCLUDE_PATTERN = `/${SPOTLIGHT_MARKER}`;
const execFileAsync = promisify(execFile);

function touch(dir: string): void {
  const marker = join(dir, SPOTLIGHT_MARKER);
  if (!existsSync(marker)) writeFileSync(marker, '');
}

/** Hide the marker from `git status` (and so from autosave commits) through the repository's
 *  shared `info/exclude` — git has no per-worktree exclude file. */
async function excludeMarker(worktreeDir: string): Promise<void> {
  const { stdout } = await execFileAsync('git', ['rev-parse', '--git-common-dir'], { cwd: worktreeDir });
  const common = stdout.trim();
  const infoDir = join(isAbsolute(common) ? common : join(worktreeDir, common), 'info');
  const exclude = join(infoDir, 'exclude');
  const current = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
  if (current.split(/\r?\n/).includes(EXCLUDE_PATTERN)) return;
  mkdirSync(infoDir, { recursive: true });
  appendFileSync(exclude, `${current && !current.endsWith('\n') ? '\n' : ''}${EXCLUDE_PATTERN}\n`);
}

/** Mark a task worktree and the directory holding every worktree as never-index. No-op off macOS. */
export async function excludeWorktreeFromSpotlight(
  worktreeDir: string,
  worktreesParent: string,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (platform !== 'darwin') return;
  try {
    touch(worktreesParent);
    await excludeMarker(worktreeDir);
    touch(worktreeDir);
  } catch {
    // Spotlight exclusion is an optimisation; never fail a worktree over it.
  }
}
