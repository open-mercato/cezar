import { mkdtemp, rm } from 'node:fs/promises';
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
const target = 'https://github.com/fixture-owner/fixture-repo/pull/42';
const mergeCommit = 'b'.repeat(40);
const input = { method: 'squash', expectedHeadSha: head, url: target } as const;
const ref = { owner: 'fixture-owner', repo: 'fixture-repo' };
const core = {
  number: 42, title: 'Fixture review', url: target, state: 'OPEN',
  headRefName: 'example', baseRefName: 'main', headRefOid: head,
  mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED',
};

function stub(options: { queue?: boolean; required?: boolean; failure?: string; timeout?: boolean; moved?: boolean } = {}) {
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
      if (options.failure) throw Object.assign(new Error('refused'), { stderr: options.failure });
      if (options.timeout) throw Object.assign(new Error('timed out'), { killed: true });
      merged = true;
      return '';
    }
    if (subject === target) return { ...core, state: merged ? 'MERGED' : 'OPEN', mergeCommit: merged ? { oid: mergeCommit } : null };
    if (args.at(-1) === 'statusCheckRollup') return { statusCheckRollup: [] };
    return { ...core, headRefOid: options.moved ? 'c'.repeat(40) : head };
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

  it('shows a real 403 without turning it into a retry', async () => {
    stub({ failure: 'gh: Protected branch cannot be merged (HTTP 403)' });
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({
      status: 403, error: 'GitHub permission denied: Protected branch cannot be merged.',
    });
    expect(writes()).toHaveLength(1);
  });

  it('keeps an uncertain merge fenced after restarting the executor', async () => {
    stub({ timeout: true });
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed' });
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed' });
    expect(writes()).toHaveLength(1);
  });
});
