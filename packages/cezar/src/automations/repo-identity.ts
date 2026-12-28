import type { PrepareRepo } from '@open-mercato/cezar-contract';
import { execFile } from '../core/process-launch.ts';
import { parseRemote, resolveTaskRemotes, type RemoteGitRunner } from '../git-remotes.ts';

/**
 * A checkout's forge identity for a one-run routine: `repo` is the PR-target (base) remote the way
 * task PRs pick it (`resolveTaskRemotes`), never a remote chosen by name; a fork clone's other
 * remotes go in `also`, so an item naming the fork still finds this project.
 */
export async function repoIdentity(runGit: RemoteGitRunner): Promise<Omit<PrepareRepo, 'id'> | undefined> {
  const remotes = await resolveTaskRemotes(runGit);
  const order = [remotes.base, remotes.push, ...remotes.names].filter((name, index, all): name is string => !!name && all.indexOf(name) === index);
  const slugs: string[] = [];
  const hosts = new Set<string>();
  for (const name of order) {
    const url = await runGit(['remote', 'get-url', name]);
    const parsed = url.ok ? parseRemote(url.stdout.trim()) : null;
    if (!parsed) continue;
    hosts.add(parsed.host.toLowerCase());
    const slug = `${parsed.owner}/${parsed.repo}`;
    if (!slugs.some((known) => known.toLowerCase() === slug.toLowerCase())) slugs.push(slug);
  }
  if (!slugs.length) return undefined;
  const [repo, ...also] = slugs;
  return { repo: repo!, ...(also.length ? { also } : {}), hosts: [...hosts] };
}

/** `repoIdentity` of the checkout at `root`. */
export function checkoutRepoIdentity(root: string): Promise<Omit<PrepareRepo, 'id'> | undefined> {
  return repoIdentity((args) => new Promise((done) => {
    execFile('git', args, { cwd: root, encoding: 'utf8', timeout: 15_000 }, (error, stdout) => done({ ok: !error, stdout: String(stdout ?? '') }));
  }));
}
