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
});
