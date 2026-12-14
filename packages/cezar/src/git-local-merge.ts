import { execFile } from './core/process-launch.ts';
import { stripInheritedEndpointEnv } from './core/agent-env.ts';

/**
 * The review gate's explicit local merge (#2807): merge a task branch into the local base branch
 * checked out in `repoRoot`. No remote, no push. Refuses rather than leave the checkout changed.
 */
export type LocalMergeResult =
  | { ok: true; sha: string; fastForward: boolean; files: string[] }
  | { ok: false; error: string };

function git(cwd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8', env: stripInheritedEndpointEnv(process.env, undefined) },
      (err, stdout, stderr) =>
        resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout: stdout ?? '', stderr: stderr ?? '' }),
    );
  });
}

const refuse = (error: string): LocalMergeResult => ({ ok: false, error });

export async function mergeIntoLocalBase(repoRoot: string, branch: string, base: string): Promise<LocalMergeResult> {
  const current = await git(repoRoot, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (current.stdout.trim() !== base) {
    return refuse(`check out ${base} in the project folder first — it is on ${current.stdout.trim() || 'a detached HEAD'}`);
  }
  if ((await git(repoRoot, ['rev-parse', '--quiet', '--verify', 'MERGE_HEAD'])).code === 0) {
    return refuse('the project folder has a merge in progress — finish or abort it first');
  }
  // Untracked files are allowed: git itself refuses to overwrite one.
  const status = await git(repoRoot, ['status', '--porcelain', '--untracked-files=no']);
  if (status.code !== 0 || status.stdout.trim()) {
    return refuse('the project folder has uncommitted changes — commit or stash them first');
  }
  const tip = await git(repoRoot, ['rev-parse', '--quiet', '--verify', `refs/heads/${branch}^{commit}`]);
  if (tip.code !== 0) return refuse(`the task branch ${branch} no longer exists`);
  const source = tip.stdout.trim();
  const before = (await git(repoRoot, ['rev-parse', 'HEAD'])).stdout.trim();
  if ((await git(repoRoot, ['merge-base', '--is-ancestor', source, before])).code === 0) {
    return refuse(`${base} already contains everything on ${branch}`);
  }
  // Exit 1 is a conflict, found without touching the checkout; git < 2.38 has no --write-tree.
  if ((await git(repoRoot, ['merge-tree', '--write-tree', before, source])).code === 1) {
    return refuse(`${branch} conflicts with ${base} — send the task back to update its branch`);
  }
  const merged = await git(repoRoot, ['merge', '--ff', '--no-edit', '-m', `Merge branch '${branch}' into ${base}`, source]);
  if (merged.code !== 0) {
    if ((await git(repoRoot, ['rev-parse', '--quiet', '--verify', 'MERGE_HEAD'])).code === 0) {
      await git(repoRoot, ['merge', '--abort']);
    }
    const reason = (merged.stderr.trim() || merged.stdout.trim()).split('\n').slice(0, 3).join(' ');
    return refuse(`git could not merge ${branch}: ${reason}`);
  }
  const sha = (await git(repoRoot, ['rev-parse', 'HEAD'])).stdout.trim();
  const files = (await git(repoRoot, ['diff', '--name-only', '-z', before, sha])).stdout.split('\0').filter(Boolean);
  return { ok: true, sha, fastForward: sha === source, files };
}

/** The local branch a task's recorded base names (`main`, or `origin/main` → `main`), if any. */
export async function localBaseBranch(repoRoot: string, recorded: string): Promise<string | null> {
  const exists = async (name: string) => (await git(repoRoot, ['show-ref', '--quiet', '--verify', `refs/heads/${name}`])).code === 0;
  if (await exists(recorded)) return recorded;
  const remotes = (await git(repoRoot, ['remote'])).stdout.split('\n').filter(Boolean);
  const remote = remotes.find((name) => recorded.startsWith(`${name}/`));
  const local = remote ? recorded.slice(remote.length + 1) : undefined;
  return local && (await exists(local)) ? local : null;
}
