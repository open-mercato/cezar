import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const command = vi.hoisted(() => vi.fn());
vi.mock('../../core/process-launch.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../core/process-launch.ts')>(),
  execFile: (_name: string, args: string[], _options: unknown, callback: (error: unknown, result?: { stdout: string }) => void) => {
    Promise.resolve().then(() => command(args)).then((result) => callback(null, { stdout: JSON.stringify(result) }), callback);
  },
}));
vi.mock('../git.ts', () => ({ getRepoInfo: async () => null }));

import { createGithubDriver } from './github.ts';

const head = 'a'.repeat(40);
const nextHead = 'c'.repeat(40);
const target = 'https://github.com/fixture-owner/fixture-repo/pull/42';
const mergeCommit = 'b'.repeat(40);
const input = { method: 'squash', expectedHeadSha: head, url: target } as const;
const ref = { owner: 'fixture-owner', repo: 'fixture-repo' };
const core = {
  number: 42, title: 'Fixture review', url: target, state: 'OPEN',
  headRefName: 'example', baseRefName: 'main', headRefOid: head,
  mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED',
};
const claimPath = (root: string) => join(root, '.ai', 'cezar', 'runs', '.forge-merges', createHash('sha256').update(target).digest('hex'));

function stub(options: { queue?: boolean; required?: boolean; failure?: string; timeout?: 'before-request' | 'unknown' | 'after-merge'; moved?: boolean; closed?: boolean } = {}) {
  let merged = false;
  command.mockImplementation((args: string[]) => {
    const [mode, verb, subject] = args;
    if (mode === 'api') {
      if (verb?.includes('/rules/branches/')) return options.queue ? [{ type: 'merge_queue' }] : [];
      if (verb?.endsWith('/required_status_checks')) return { contexts: options.required ? ['build'] : [] };
      if (verb?.endsWith('/required_pull_request_reviews')) return { required_approving_review_count: 0 };
      return { allow_squash_merge: true };
    }
    if (mode === 'pr' && verb === 'merge') {
      if (options.failure) throw Object.assign(new Error('Command failed: gh pr merge'), { stderr: options.failure, code: 1 });
      if (options.timeout) {
        merged = options.timeout === 'after-merge';
        const stderr = options.timeout === 'before-request'
          ? 'Post "https://api.github.com/graphql": dial tcp 192.0.2.1:443: i/o timeout' : '';
        throw Object.assign(new Error('Command failed: gh pr merge'), { stderr, killed: !stderr });
      }
      merged = true;
      return '';
    }
    const headRefOid = options.moved ? nextHead : head;
    if (subject === target) return { ...core, headRefOid, state: merged ? 'MERGED' : options.closed ? 'CLOSED' : 'OPEN', mergeCommit: merged ? { oid: mergeCommit } : null };
    if (args.at(-1) === 'statusCheckRollup') return { statusCheckRollup: [] };
    return { ...core, headRefOid };
  });
}

describe('human GitHub merge executor', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'cez-merge-fixture-'));
    vi.stubEnv('CEZ_DRY_RUN', '0');
    command.mockReset();
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  const writes = () => command.mock.calls.map(([args]) => args).filter((args) => args[0] === 'pr' && args[1] === 'merge');

  it('uses the exact URL, chosen method and head, and reads back before settling', async () => {
    stub();
    const forge = createGithubDriver(root, ref);
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ merged: true, mergeCommitSha: mergeCommit });
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ merged: true, url: target });
    expect(writes()).toEqual([['pr', 'merge', target, '--squash', '--match-head-commit', head]]);
    expect(command).toHaveBeenCalledWith(['pr', 'view', target, '--json', 'number,url,state,headRefOid,mergeCommit']);
  });

  it.each([
    [{ queue: true }, 'merge-queue'],
    [{ required: true }, 'pending'],
    [{ moved: true }, 'stale-head'],
  ] as const)('refuses ineligible merges before running gh pr merge (%j)', async (options, code) => {
    stub(options);
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ status: 409, code });
    expect(writes()).toEqual([]);
  });

  it.each([
    ['GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)', 409, 'stale-head', 'Head branch was modified.'],
    ['GraphQL: Required status check "build" is expected. (mergePullRequest)', 409, 'github-blocked', 'Required status check "build" is expected.'],
    ['X Pull request fixture-owner/fixture-repo#42 is not mergeable: the base branch policy prohibits the merge.\nTo have the pull request merged after all the requirements have been met, add the `--auto` flag.', 409, 'github-blocked', 'the base branch policy prohibits the merge.'],
    ['! Pull request fixture-owner/fixture-repo#42 is already queued to merge', 409, 'merge-queue', 'is already queued to merge'],
    ['GraphQL: Resource not accessible by integration (mergePullRequest)', 403, undefined, 'Resource not accessible by integration'],
    ['HTTP 403: Resource not accessible by integration (https://api.github.com/graphql)', 403, undefined, 'Resource not accessible by integration'],
  ] as const)('reports and releases a definitive gh pr merge refusal (%s)', async (failure, status, code, message) => {
    stub({ failure });
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({
      status, ...(code ? { code } : {}), error: expect.stringContaining(message),
    });
    expect(writes()).toHaveLength(1);
    stub();
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ merged: true });
    expect(writes()).toHaveLength(2);
  });

  it('keeps an uncertain merge fenced until GitHub confirms the result or a new head', async () => {
    stub({ timeout: 'unknown' });
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed' });
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed' });
    expect(writes()).toHaveLength(1);

    stub({ moved: true });
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ code: 'stale-head' });
    expect(writes()).toHaveLength(1);
    await expect(createGithubDriver(root, ref).mergePR!(42, { ...input, expectedHeadSha: nextHead })).resolves.toMatchObject({ merged: true });
    expect(writes()).toHaveLength(2);
  });

  it('uses the verified merged result after a lost response without submitting again', async () => {
    stub({ timeout: 'after-merge' });
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ merged: true, mergeCommitSha: mergeCommit });
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ merged: true, mergeCommitSha: mergeCommit });
    expect(writes()).toHaveLength(1);
  });

  it('recovers the lease when the previous executor died before recording a dispatch', async () => {
    stub();
    const lock = `${claimPath(root)}.lock`;
    await mkdir(lock, { recursive: true });
    await writeFile(join(lock, `${process.pid}-99111111-2222-4333-8444-555555555555`), '');
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ merged: true });
    expect(writes()).toHaveLength(1);
  });

  it('fences an internal GraphQL error while preserving the reason', async () => {
    stub({ failure: 'GraphQL: Something went wrong while executing your query (mergePullRequest)' });
    const forge = createGithubDriver(root, ref);
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed', error: expect.stringContaining('Something went wrong') });
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed' });
    expect(writes()).toHaveLength(1);
  });

  it('releases and retries a connection timeout that occurred before the HTTP request', async () => {
    stub({ timeout: 'before-request' });
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ status: 502, error: expect.stringContaining('i/o timeout') });
    expect(writes()).toHaveLength(3);
    stub();
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ merged: true });
    expect(writes()).toHaveLength(4);
  });

  it('releases the claim when GitHub confirms the PR closed without merging', async () => {
    const forge = createGithubDriver(root, ref);
    stub({ timeout: 'unknown' });
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed' });
    stub({ closed: true });
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ status: 409, error: 'The pull request is closed.' });
    expect(writes()).toHaveLength(1);
    stub();
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ merged: true });
    expect(writes()).toHaveLength(2);
  });

  it('reports an expired approval even if its claim is already gone', async () => {
    stub();
    const expire = () => {
      rmSync(claimPath(root));
      return false;
    };
    await expect(createGithubDriver(root, ref).mergePR!(42, input, expire)).resolves.toEqual({
      merged: false, status: 409, error: 'Merge approval expired.',
    });
    expect(writes()).toEqual([]);
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ merged: true });
    expect(writes()).toHaveLength(1);
  });
});
