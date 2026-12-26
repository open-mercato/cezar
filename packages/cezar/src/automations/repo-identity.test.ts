import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareItemProject, prepareItems, type PrepareRepo } from '@open-mercato/cezar-contract';
import { checkoutRepoIdentity } from './repo-identity.ts';

const dirs: string[] = [];
afterEach(async () => Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))));

const item = (data: Record<string, unknown>) => prepareItems([{ key: 'k', ...data }])[0]!

describe('a one-run routine finds each item\'s repo', () => {
  it('names a fork clone by its PR-target repo and still claims items on the fork', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cezar-repo-identity-'));
    dirs.push(root);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root });
    git('init', '-q');
    // A contributor's clone: origin is their fork, the canonical repo is the PR target (`gh repo set-default`).
    git('remote', 'add', 'origin', 'git@github.com:contributor/widget-kit.git');
    git('remote', 'add', 'canonical', 'https://github.com/acme/widget-kit.git');
    git('config', 'remote.canonical.gh-resolved', 'base');
    const identity = await checkoutRepoIdentity(root);
    expect(identity).toEqual({ repo: 'acme/widget-kit', also: ['contributor/widget-kit'], hosts: ['github.com'] });
    const repos: PrepareRepo[] = [{ id: 'widget-kit', ...identity }, { id: 'gadget-kit', repo: 'acme/gadget-kit', hosts: ['github.com'] }];
    expect(prepareItemProject(item({ url: 'https://github.com/acme/widget-kit/pull/3' }), repos, 'gadget-kit')).toBe('widget-kit');
    expect(prepareItemProject(item({ url: 'https://github.com/contributor/widget-kit/pull/4' }), repos, 'gadget-kit')).toBe('widget-kit');
  });

  it('keeps tracker and docs links in the routine\'s own repo, and skips a PR on a repo not listed', () => {
    const repos: PrepareRepo[] = [{ id: 'widget-kit', repo: 'acme/widget-kit', hosts: ['github.com'] }, { id: 'gadget-kit', repo: 'acme/gadget-kit', hosts: ['github.com'] }];
    expect(prepareItemProject(item({ url: 'https://acme.atlassian.example/browse/WID-12' }), repos, 'widget-kit')).toBe('widget-kit');
    expect(prepareItemProject(item({ url: 'https://linear.example/acme/issue/WID-7/sample' }), repos, 'widget-kit')).toBe('widget-kit');
    expect(prepareItemProject(item({ url: 'https://docs.example/guides/setup' }), repos, 'widget-kit')).toBe('widget-kit');
    expect(prepareItemProject(item({ url: 'https://github.com/acme/gadget-kit/issues/9' }), repos, 'widget-kit')).toBe('gadget-kit');
    expect(prepareItemProject(item({ url: 'https://github.com/other/elsewhere/pull/5' }), repos, 'widget-kit')).toBeUndefined();
    // A long malformed link stays cheap to read (no regex backtracking) and stays home.
    expect(prepareItemProject(item({ url: `a://${'./'.repeat(50_000)}${'""'.repeat(50_000)}` }), repos, 'widget-kit')).toBe('widget-kit');
    // A forge host none of the repos lives on still names a repo by its pull path.
    expect(prepareItemProject(item({ url: 'https://forge.example/other/elsewhere/pull/5' }), repos, 'widget-kit')).toBeUndefined();
  });

  it('gives a listed repo its own items even when another listed repo tracks it as a second remote', () => {
    // widget-kit is a downstream copy whose second remote is gadget-kit's own repo.
    const repos: PrepareRepo[] = [
      { id: 'widget-kit', repo: 'acme/widget-kit', also: ['acme/gadget-kit'], hosts: ['github.com'] },
      { id: 'gadget-kit', repo: 'acme/gadget-kit', hosts: ['github.com'] },
    ];
    expect(prepareItemProject(item({ url: 'https://github.com/acme/gadget-kit/pull/8' }), repos, 'widget-kit')).toBe('gadget-kit');
    expect(prepareItemProject(item({ repo: 'acme/gadget-kit' }), repos, 'widget-kit')).toBe('gadget-kit');
    // Without gadget-kit on the list, its PRs still belong to the copy that tracks it.
    expect(prepareItemProject(item({ url: 'https://github.com/acme/gadget-kit/pull/8' }), repos.slice(0, 1), 'widget-kit')).toBe('widget-kit');
  });

  it('reads a GitLab nested-group project the way its remote reads', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cezar-repo-identity-gitlab-'));
    dirs.push(root);
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['remote', 'add', 'origin', 'git@gitlab.com:acme/platform/widget-kit.git'], { cwd: root });
    const identity = await checkoutRepoIdentity(root);
    expect(identity).toEqual({ repo: 'platform/widget-kit', hosts: ['gitlab.com'] });
    const repos: PrepareRepo[] = [{ id: 'widget-kit', ...identity }, { id: 'gadget-kit', repo: 'acme/gadget-kit', hosts: ['github.com'] }];
    expect(prepareItemProject(item({ url: 'https://gitlab.com/acme/platform/widget-kit/-/merge_requests/1' }), repos, 'gadget-kit')).toBe('widget-kit');
    expect(prepareItemProject(item({ url: 'https://gitlab.com/acme/platform/other/-/issues/2' }), repos, 'gadget-kit')).toBeUndefined();
    // A plain `-` segment on GitHub is a path, not GitLab's separator: the link still names its repo.
    expect(prepareItemProject(item({ url: 'https://github.com/acme/gadget-kit/blob/main/-/notes.md' }), repos, 'widget-kit')).toBe('gadget-kit');
  });
});
