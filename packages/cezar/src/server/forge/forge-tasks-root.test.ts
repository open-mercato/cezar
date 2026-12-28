import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunRecord } from '../../runs/store.ts';
import { forgeTasks } from './index.ts';

const HEAD = 'a'.repeat(40);

/** The seam against a real repository, a real task worktree and a stand-in `gh` that logs where it ran. */
describe('forgeTasks bound to a repository root', () => {
  let dir: string;
  let root: string;
  let worktree: string;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' });
  const answer = (command: 'pr list' | 'pr view' | 'pr create' | 'repo view', stdout: string) =>
    writeFileSync(join(dir, 'answers', command.replace(' ', '-')), stdout);
  /** `<cwd>|<argv>` of every `gh` call. */
  const calls = () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n') : []);

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'cez-forge-root-')));
    root = join(dir, 'repo');
    worktree = join(dir, 'task');
    for (const name of ['repo', 'bin', 'answers']) mkdirSync(join(dir, name));
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'commit', '-q', '--allow-empty', '-m', 'base');
    git(root, 'remote', 'add', 'origin', 'https://github.com/acme/demo.git');
    git(root, 'worktree', 'add', '-q', '-b', 'cez/example', worktree);
    // Pushes stay on disk; the remote's fetch URL is what names the GitHub repository.
    git(dir, 'init', '--bare', '-q', join(dir, 'remote.git'));
    git(root, 'remote', 'set-url', '--push', 'origin', join(dir, 'remote.git'));
    writeFileSync(join(dir, 'bin', 'gh'), [
      '#!/bin/sh',
      `printf '%s|%s\\n' "$(pwd -P)" "$(printf '%s ' "$@" | tr '\\n' ' ')" >> "${dir}/calls"`,
      `cat "${dir}/answers/$1-$2" 2>/dev/null || { echo 'gh: HTTP 500' >&2; exit 1; }`,
    ].join('\n'), { mode: 0o755 });
    vi.stubEnv('PATH', `${join(dir, 'bin')}:${process.env.PATH ?? ''}`);
    vi.stubEnv('CEZ_DRY_RUN', '0');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('opens the PR from the root and pushes the work in the worktree', async () => {
    writeFileSync(join(worktree, 'a.txt'), 'work\n');
    answer('pr create', 'https://github.com/acme/demo/pull/7');
    const run = { worktreePath: worktree, branch: 'cez/example', baseBranch: 'main', task: 'Example', title: 'Example' } as RunRecord;
    expect(await forgeTasks(root).createPR({ run, handoffText: '' })).toEqual({ ok: true, url: 'https://github.com/acme/demo/pull/7', dryRun: false });
    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toContain(`${root}|pr create --draft --repo github.com/acme/demo --head cez/example --base main --title Example`);
    expect(git(join(dir, 'remote.git'), 'show', 'cez/example:a.txt')).toBe('work\n');
  });

  it('finds the branch PR from the root, without a worktree', async () => {
    const forge = forgeTasks(root);
    const target = await forge.resolvePrTarget({ branch: 'cez/example', baseBranch: 'origin/main' });
    expect(target).toEqual({ repo: 'github.com/acme/demo', head: 'cez/example', base: 'main', pushRemote: 'origin' });
    expect(await forge.resolvePrTarget({})).toBeNull();

    answer('pr list', JSON.stringify([
      { url: 'https://github.com/acme/demo/pull/6', number: 6, state: 'OPEN', headRepositoryOwner: { login: 'someone-else' } },
      { url: 'https://github.com/acme/demo/pull/7', number: 7, state: 'OPEN', headRepositoryOwner: { login: 'acme' } },
    ]));
    expect(await forge.findBranchPr(target!)).toEqual({ url: 'https://github.com/acme/demo/pull/7', number: 7 });
    expect(calls()).toEqual([expect.stringContaining(`${root}|pr list --repo github.com/acme/demo --head cez/example --base main --state open`)]);
  });

  it('names the repository', async () => {
    answer('repo view', 'acme/demo\n');
    expect(await forgeTasks(root).repoHandle()).toEqual({ owner: 'acme', name: 'demo' });
    expect(calls()).toEqual([expect.stringContaining(`${root}|repo view`)]);
  });

  it('reads a PR for routing', async () => {
    expect(await forgeTasks(root).prRoutingInfo(7)).toBeUndefined();
    answer('pr view', '{"headRefName":"cez/example","state":"MERGED"}');
    expect(await forgeTasks(root).prRoutingInfo(7)).toEqual({ headRef: 'cez/example', state: 'merged' });
    expect(calls()[1]).toContain(`${root}|pr view 7 --repo github.com/acme/demo`);
  });

  it('peeks at a PR head only once it was read', async () => {
    const forge = forgeTasks(root);
    expect(forge.peekPrHeadSha(7)).toBeUndefined();
    expect(calls()).toEqual([]);
    answer('pr view', JSON.stringify({ headRefOid: HEAD.toUpperCase() }));
    expect(await forge.prHeadSha(7)).toBe(HEAD);
    expect(forge.peekPrHeadSha(7)).toBe(HEAD);
    expect(forge.peekPrHeadSha(8)).toBeUndefined();
    expect(forgeTasks(worktree).peekPrHeadSha(7)).toBeUndefined();
    expect(calls()).toEqual([expect.stringContaining(`${root}|pr view 7 --json headRefOid`)]);
  });
});
