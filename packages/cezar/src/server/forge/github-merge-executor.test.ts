import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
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

import { __setMergeabilityRetryMsForTests, createGithubDriver, forgetGithubListCache, mergeBlockedReason, ruleRefusalNames } from './github.ts';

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

function stub(options: {
  queue?: boolean; queued?: boolean; queuedAfterDispatch?: boolean; required?: boolean; failure?: string;
  host?: string; queueRead?: 'unavailable' | 'different-url' | 'different-head';
  rulesUnreadable?: boolean; policyUnreadable?: boolean; mergeStateStatus?: string;
  timeout?: 'before-request' | 'unknown' | 'after-merge'; moved?: boolean; freshHeadMoved?: boolean;
  closed?: boolean; merged?: boolean; readback?: 'unavailable' | 'different-url';
  beforeWrite?: () => Promise<void>; review?: string; admin?: boolean; checks?: string;
  aggregate?: boolean; protection?: Record<string, unknown>; ruleTypes?: string[]; prRule?: Record<string, unknown>; allowMerge?: boolean;
  /** GitHub refuses a merge without `--admin` on branch policy, as it does for a BLOCKED pull request. */
  policyBlocks?: boolean; mergeable?: string; draft?: boolean;
  /** GitHub's admin lookup fails: the call errors, or GraphQL answers with no pull request. */
  adminUnreadable?: 'throws' | 'null';
  /** What the pull request turns into right after GitHub's policy refusal (before the `--admin` retry reads it). */
  afterRefusal?: Record<string, unknown>;
  /** GitHub's words for the policy refusal, when not the generic "base branch policy prohibits the merge". */
  policyMessage?: string;
  /** The raw `statusCheckRollup` rows, check runs and classic status contexts alike. */
  rollup?: unknown[]; requiredContexts?: string[];
  /** GitHub answers mergeability UNKNOWN on this many core reads before computing it. */
  unknownReads?: number;
  /** GitHub's compare between the card's head and the live one. */
  compare?: { status: string; ahead_by: number };
} = {}) {
  let coreReads = 0;
  let merged = options.merged ?? false;
  let queued = options.queued ?? false;
  const headRefOid = options.moved ? nextHead : head;
  const url = options.host ? target.replace('github.com', options.host) : target;
  const pr = { ...core, url, mergeStateStatus: options.mergeStateStatus ?? core.mergeStateStatus, reviewDecision: options.review ?? core.reviewDecision, mergeable: options.mergeable ?? core.mergeable, ...(options.draft ? { isDraft: true } : {}) };
  const forgeState = () => merged ? 'MERGED' : options.closed ? 'CLOSED' : 'OPEN';
  command.mockImplementation(async (args: string[]) => {
    const [mode, verb, subject] = args;
    if (mode === 'api') {
      if (verb === 'graphql') {
        if (options.aggregate && args.some((arg) => arg.includes('p0'))) {
          return { data: { repository: { p0: { commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] } } } } };
        }
        if (args.some((arg) => arg.includes('viewerCanMergeAsAdmin'))) {
          if (options.adminUnreadable === 'throws') throw new Error('Synthetic GraphQL outage');
          if (options.adminUnreadable === 'null') return { data: { repository: { pullRequest: null } } };
          return { data: { repository: { pullRequest: { viewerCanMergeAsAdmin: options.admin === true } } } };
        }
        if (options.queueRead === 'unavailable') throw new Error('Cannot query field isInMergeQueue');
        return { data: { resource: {
          ...pr, state: forgeState(), isInMergeQueue: queued,
          url: options.queueRead === 'different-url' ? url.replace('fixture-repo', 'other-repo') : url,
          headRefOid: options.queueRead === 'different-head' ? nextHead : headRefOid,
        } } };
      }
      if (verb?.includes('/compare/')) {
        if (!options.compare) throw new Error('Synthetic compare unavailable');
        return options.compare;
      }
      if (verb?.includes('/rules/branches/')) {
        if (options.rulesUnreadable) throw new Error('Rules unavailable');
        return [
          ...(options.queue ? [{ type: 'merge_queue' }] : []), ...(options.ruleTypes ?? []).map((type) => ({ type })),
          ...(options.prRule ? [{ type: 'pull_request', parameters: options.prRule }] : []),
        ];
      }
      if (verb?.endsWith('/required_status_checks')) return { contexts: options.requiredContexts ?? (options.required ? ['build'] : []) };
      if (verb?.endsWith('/required_pull_request_reviews')) return { required_approving_review_count: 0 };
      if (verb?.endsWith('/protection')) return options.protection ?? {};
      if (options.policyUnreadable) throw new Error('Merge methods unavailable');
      return { allow_squash_merge: true, ...(options.allowMerge ? { allow_merge_commit: true } : {}) };
    }
    if (mode === 'pr' && verb === 'merge') {
      await options.beforeWrite?.();
      if (options.queuedAfterDispatch) queued = true;
      if (options.failure) throw Object.assign(new Error('Command failed: gh pr merge'), { stderr: options.failure, code: 1 });
      if (options.policyBlocks && !args.includes('--admin') && pr.mergeStateStatus !== 'CLEAN') {
        if (options.afterRefusal) Object.assign(pr, options.afterRefusal);
        throw Object.assign(new Error('Command failed: gh pr merge'), { code: 1, stderr: `X Pull request fixture-owner/fixture-repo#42 is not mergeable: ${options.policyMessage ?? 'the base branch policy prohibits the merge.'}` });
      }
      if (options.timeout) {
        merged = options.timeout === 'after-merge';
        const stderr = options.timeout === 'before-request'
          ? 'Post "https://api.github.com/graphql": dial tcp 192.0.2.1:443: i/o timeout' : '';
        throw Object.assign(new Error('Command failed: gh pr merge'), { stderr, killed: !stderr });
      }
      merged = !queued;
      return '';
    }
    if (subject === url) {
      if (options.readback === 'unavailable') throw new Error('Synthetic readback unavailable');
      return {
        ...pr, url: options.readback === 'different-url' ? url.replace('fixture-repo', 'other-repo') : url,
        headRefOid, state: forgeState(), mergeCommit: merged ? { oid: mergeCommit } : null,
      };
    }
    if (args.at(-1) === 'statusCheckRollup') {
      if (options.aggregate) throw Object.assign(new Error('Command failed: gh pr view'), { stderr: 'GraphQL: Resource not accessible by personal access token' });
      return { statusCheckRollup: options.rollup ?? (options.checks ? [{ name: 'build', state: options.checks }] : []) };
    }
    coreReads += 1;
    const computing = coreReads <= (options.unknownReads ?? 0) ? { mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' } : {};
    return { ...pr, headRefOid: options.freshHeadMoved ? nextHead : headRefOid, state: forgeState(), ...computing };
  });
}

describe('human GitHub merge executor', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'cez-merge-fixture-'));
    vi.stubEnv('CEZ_DRY_RUN', '0');
    command.mockReset();
    __setMergeabilityRetryMsForTests(0);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  const writes = () => command.mock.calls.map(([args]) => args).filter((args) => args[0] === 'pr' && args[1] === 'merge');
  const ageClaim = () => utimes(claimPath(root), new Date(), new Date(Date.now() - 31_000));
  const queueReads = () => command.mock.calls.map(([args]) => args).filter((args) => args[0] === 'api' && args[1] === 'graphql');

  describe('readiness as GitHub reports it', () => {
    const coreReads = () => command.mock.calls.map(([args]) => args).filter((args) => args[0] === 'pr' && args[1] === 'view' && String(args.at(-1)).startsWith('number,title'));

    it('counts a required classic status context, and required passing, skipped and neutral check runs, as passing', async () => {
      // All four required: a skipped or neutral one passes on its own, not by being ignored as optional.
      stub({
        requiredContexts: ['license/agreement', 'build', 'lint', 'advisory'],
        rollup: [
          { __typename: 'StatusContext', context: 'license/agreement', state: 'SUCCESS', targetUrl: 'https://example.test/agreement' },
          { __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://example.test/build' },
          { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'SKIPPED' },
          { __typename: 'CheckRun', name: 'advisory', status: 'COMPLETED', conclusion: 'NEUTRAL' },
        ],
      });
      await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ outcome: 'merged' });
      expect(writes()).toEqual([['pr', 'merge', target, '--squash', '--match-head-commit', head]]);
    });

    it.each([
      ['still running', { status: 'IN_PROGRESS' }],
      ['failing', { status: 'COMPLETED', conclusion: 'FAILURE' }],
    ])('merges past a check GitHub does not require that is %s', async (_name, optional) => {
      stub({
        requiredContexts: ['build'], mergeStateStatus: 'UNSTABLE',
        rollup: [{ name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' }, { name: 'optional-extra', ...optional }],
      });
      await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ outcome: 'merged' });
    });

    it.each([
      ['failing', { status: 'COMPLETED', conclusion: 'FAILURE' }, 'UNSTABLE'],
      ['still running', { status: 'IN_PROGRESS' }, 'UNSTABLE'],
      ['failing under a clean merge state', { status: 'COMPLETED', conclusion: 'FAILURE' }, 'CLEAN'],
    ])('with no required check named, a %s check still blocks', async (_name, run, mergeStateStatus) => {
      stub({ requiredContexts: [], mergeStateStatus, rollup: [{ name: 'build', ...run }] });
      await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ status: 409 });
      expect(writes()).toEqual([]);
    });

    it('with no required check named, an unstable state blocks even when every reported check passed', async () => {
      stub({ requiredContexts: [], mergeStateStatus: 'UNSTABLE', rollup: [{ name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' }] });
      await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ status: 409 });
      expect(writes()).toEqual([]);
    });

    // One ready, one conflicting and one CI-pending pull request, as "merge what's ready" meets them.
    it.each([
      ['ready', {}, { outcome: 'merged' }],
      ['conflicting', { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }, { status: 409, code: 'blocked', error: 'Conflicts must be resolved before merging.' }],
      ['waiting on required CI', { requiredContexts: ['build'], rollup: [{ name: 'build', status: 'IN_PROGRESS' }], mergeStateStatus: 'BLOCKED' }, { status: 409, code: 'pending' }],
    ])('a %s pull request', async (_name, options, outcome) => {
      stub(options as Parameters<typeof stub>[0]);
      await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject(outcome);
    });

    it('still waits on a required status context that has not reported', async () => {
      stub({ requiredContexts: ['license/agreement'], rollup: [{ __typename: 'StatusContext', context: 'license/agreement', state: 'PENDING' }] });
      await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ status: 409, code: 'pending' });
      expect(writes()).toEqual([]);
    });

    it('asks again while GitHub is still computing mergeability, then merges', async () => {
      stub({ unknownReads: 1 });
      await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ outcome: 'merged' });
      expect(coreReads().length).toBeGreaterThanOrEqual(2);
    });

    it('gives up after a bounded number of reads when mergeability never settles', async () => {
      stub({ unknownReads: 99 });
      await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ status: 409 });
      expect(coreReads()).toHaveLength(3);
      expect(writes()).toEqual([]);
    });
  });

  it('uses the exact URL, chosen method and head, and reads back before settling', async () => {
    stub();
    const forge = createGithubDriver(root, ref);
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ outcome: 'merged', merged: true, method: 'squash', mergeCommitSha: mergeCommit });
    await expect(forge.mergePR!(42, input)).resolves.toEqual({ outcome: 'already-merged', merged: true, number: 42, url: target, mergeCommitSha: mergeCommit });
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

  describe('a head that moved after the proposal', () => {
    it.each([
      ['a fast-forward counts its new commits', { status: 'ahead', ahead_by: 2 }, { newCommits: 2 }],
      ['a rebase reads as rewritten, never the base commits it picked up', { status: 'diverged', ahead_by: 40 }, { rewritten: true }],
      ['a rewound branch reads as rewritten', { status: 'behind', ahead_by: 0 }, { rewritten: true }],
      ['an unreadable compare says nothing', undefined, undefined],
    ] as const)('%s', async (_name, compare, expected) => {
      stub(compare ? { compare } : {});
      await expect(createGithubDriver(root, ref).commitsSince!(head, nextHead)).resolves.toEqual(expected);
    });

    it('merges the current head when the user approved, pinning it with --match-head-commit', async () => {
      stub({ moved: true });
      await expect(createGithubDriver(root, ref).mergePR!(42, { ...input, userApproved: true })).resolves.toMatchObject({ outcome: 'merged', mergeCommitSha: mergeCommit });
      expect(writes()).toEqual([['pr', 'merge', target, '--squash', '--match-head-commit', nextHead]]);
    });

    it('still refuses an automatic merge, with no write', async () => {
      stub({ moved: true });
      await expect(createGithubDriver(root, ref).mergePR!(42, { ...input, admin: true })).resolves.toMatchObject({ status: 409, code: 'stale-head' });
      expect(writes()).toEqual([]);
    });

    it('keeps every other safeguard for an approved merge: a conflict still refuses', async () => {
      stub({ moved: true, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' });
      await expect(createGithubDriver(root, ref).mergePR!(42, { ...input, userApproved: true })).resolves.toMatchObject({ status: 409 });
      expect(writes()).toEqual([]);
    });
  });

  describe('admin bypass (automatic merges)', () => {
    const adminReads = () => command.mock.calls.map(([args]) => args).filter((args) => args.some((arg: string) => arg.includes('viewerCanMergeAsAdmin')));

    // A missing review reads BLOCKED on GitHub; `build` passed unless a case says otherwise.
    const blocked = { review: 'REVIEW_REQUIRED', mergeStateStatus: 'BLOCKED', checks: 'SUCCESS' } as const;

    it('merges with --admin when a missing review is the only blocker and GitHub says the user may bypass it', async () => {
      stub({ ...blocked, admin: true, required: true, ruleTypes: ['deletion', 'non_fast_forward', 'required_linear_history'], prRule: { required_approving_review_count: 1, required_review_thread_resolution: false, allowed_merge_methods: ['squash'] } });
      await expect(createGithubDriver(root, ref).mergePR!(42, { ...input, admin: true })).resolves.toMatchObject({ outcome: 'merged', bypassed: true });
      expect(writes()).toEqual([['pr', 'merge', target, '--squash', '--match-head-commit', head, '--admin']]);
    });

    it('never bypasses a review past a failing check GitHub does not require', async () => {
      stub({
        ...blocked, admin: true, requiredContexts: ['build'],
        rollup: [{ name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' }, { name: 'optional-extra', status: 'COMPLETED', conclusion: 'FAILURE' }],
      });
      await expect(createGithubDriver(root, ref).mergePR!(42, { ...input, admin: true })).resolves.toMatchObject({ status: 409 });
      expect(adminReads()).toEqual([]);
      expect(writes()).toEqual([]);
    });

    it('refuses without a write when the user cannot bypass the review', async () => {
      stub({ ...blocked, admin: false });
      await expect(createGithubDriver(root, ref).mergePR!(42, { ...input, admin: true })).resolves.toMatchObject({
        status: 409, error: 'A required review is missing and your GitHub account cannot bypass it.',
      });
      expect(adminReads()).toHaveLength(1);
      expect(writes()).toEqual([]);
    });

    it.each([
      ['checks running', { checks: 'IN_PROGRESS' }, 'Checks or GitHub mergeability are still pending.'],
      ['a required check that has not reported', { checks: undefined, required: true }, 'Checks or GitHub mergeability are still pending.'],
      ['unreadable branch rules', { rulesUnreadable: true }, 'GitHub could not confirm review and branch-protection requirements.'],
      ['a branch behind its base', { mergeStateStatus: 'BEHIND' }, 'The branch is behind its base and must be updated first.'],
      ['an unstable merge state', { mergeStateStatus: 'UNSTABLE' }, 'Checks or GitHub mergeability are still pending.'],
      ['no CI at all', { checks: undefined }, 'No check has passed on this pull request.'],
      ['only a rolled-up check summary', { aggregate: true, required: true }, 'GitHub could not read every check on this pull request.'],
      ['required signed commits', { protection: { required_signatures: { enabled: true } } }, 'The base branch requires signed commits, which a review bypass would skip.'],
      ['required resolved conversations', { protection: { required_conversation_resolution: { enabled: true } } }, 'The base branch requires resolved conversations, which a review bypass would skip.'],
      ['a ruleset rule cezar does not check', { ruleTypes: ['required_deployments'] }, 'The base branch requires the “required deployments” rule, which a review bypass would skip.'],
      ['a pull_request rule requiring thread resolution', { prRule: { required_approving_review_count: 1, required_review_thread_resolution: true } }, 'The base branch requires resolved conversations, which a review bypass would skip.'],
      ['a locked branch', { protection: { lock_branch: { enabled: true } } }, 'The base branch is locked.'],
      ['a malformed allowed_merge_methods', { prRule: { required_approving_review_count: 1, allowed_merge_methods: 'squash' } }, 'The base branch’s rules do not allow a squash merge.'],
      ['a pull_request rule excluding the method', { prRule: { required_approving_review_count: 1, allowed_merge_methods: ['merge', 'rebase'] } }, 'The base branch’s rules do not allow a squash merge.'],
    ] as const)('never bypasses the review past %s, and does not ask about admin rights then', async (_name, options, error) => {
      stub({ ...blocked, admin: true, ...(options as Parameters<typeof stub>[0]) });
      await expect(createGithubDriver(root, ref).mergePR!(42, { ...input, admin: true })).resolves.toMatchObject({ status: 409, error });
      expect(adminReads()).toEqual([]);
      expect(writes()).toEqual([]);
    });

    it('never bypasses required linear history for a merge commit, and does not ask about admin rights then', async () => {
      stub({ ...blocked, admin: true, allowMerge: true, protection: { required_linear_history: { enabled: true } } });
      await expect(createGithubDriver(root, ref).mergePR!(42, { ...input, method: 'merge', admin: true })).resolves.toMatchObject({
        status: 409, error: 'The base branch requires linear history, which a review bypass would skip.',
      });
      expect(adminReads()).toEqual([]);
      expect(writes()).toEqual([]);
    });

    it('a card’s merge never asks for the bypass', async () => {
      stub({ ...blocked, admin: true });
      await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ status: 409, error: 'A required review is missing.' });
      expect(adminReads()).toEqual([]);
      expect(writes()).toEqual([]);
    });

    it('merges a ready pull request without --admin', async () => {
      stub({ admin: true });
      await expect(createGithubDriver(root, ref).mergePR!(42, { ...input, admin: true })).resolves.toMatchObject({ outcome: 'merged' });
      expect(writes()).toEqual([['pr', 'merge', target, '--squash', '--match-head-commit', head]]);
      expect(adminReads()).toEqual([]);
    });
  });

  describe('a merge the user approved (#2760)', () => {
    const approved = { ...input, userApproved: true } as const;
    const blocked = { review: 'REVIEW_REQUIRED', mergeStateStatus: 'BLOCKED', checks: 'SUCCESS', policyBlocks: true } as const;

    it('tries as the user, then bypasses branch rules with --admin when GitHub says the user may', async () => {
      stub({ ...blocked, admin: true });
      await expect(createGithubDriver(root, ref).mergePR!(42, approved)).resolves.toMatchObject({ outcome: 'merged', bypassed: true, bypassedRules: 'review required', mergeCommitSha: mergeCommit });
      expect(writes()).toEqual([
        ['pr', 'merge', target, '--squash', '--match-head-commit', head],
        ['pr', 'merge', target, '--squash', '--match-head-commit', head, '--admin'],
      ]);
    });

    it('merges without --admin when the fresh read says mergeable, and reports nothing bypassed', async () => {
      stub({ ...blocked, admin: true, afterRefusal: { reviewDecision: 'APPROVED', mergeStateStatus: 'CLEAN' } });
      const result = await createGithubDriver(root, ref).mergePR!(42, approved);
      expect(result).toMatchObject({ outcome: 'merged' });
      expect(result).not.toHaveProperty('bypassed');
      expect(writes()).toEqual([
        ['pr', 'merge', target, '--squash', '--match-head-commit', head],
        ['pr', 'merge', target, '--squash', '--match-head-commit', head],
      ]);
    });

    it('does not repeat a rule GitHub named in its own words', async () => {
      stub({ mergeStateStatus: 'BLOCKED', checks: 'FAILURE', admin: true, policyBlocks: true, policyMessage: 'Required status check "build" is failing.' });
      await expect(createGithubDriver(root, ref).mergePR!(42, approved)).resolves.toMatchObject({ outcome: 'merged', bypassedRules: 'check failing: build' });
    });

    it('names a failing check among the bypassed rules', async () => {
      stub({ ...blocked, checks: 'FAILURE', admin: true });
      await expect(createGithubDriver(root, ref).mergePR!(42, approved)).resolves.toMatchObject({ outcome: 'merged', bypassedRules: 'review required; check failing: build' });
    });

    it.each([
      ['pending checks', { checks: 'IN_PROGRESS' }, 'review required; check pending: build'],
      // Only rules GitHub reported unmet are named: a rule merely configured on the branch is not (#2763).
      ['a branch that also requires signed commits, all signed', { protection: { required_signatures: { enabled: true } } }, 'review required'],
      ['signed commits GitHub named as unmet', { policyMessage: 'Commits must have verified signatures.' }, 'review required; signed commits'],
      ['a branch behind its base', { review: 'APPROVED', mergeStateStatus: 'BEHIND', policyMessage: 'the head branch is not up to date with the base branch.' }, 'branch is behind its base'],
      ['unreadable branch rules', { rulesUnreadable: true }, 'review required'],
      ['an unread check rollup', { aggregate: true, required: true }, 'review required'],
      ['a merge state GitHub cannot confirm', { review: 'APPROVED', mergeStateStatus: 'UNKNOWN' }, 'branch rules GitHub did not name'],
    ] as const)('bypasses %s too', async (_name, options, rules) => {
      stub({ ...blocked, admin: true, ...(options as Parameters<typeof stub>[0]) });
      await expect(createGithubDriver(root, ref).mergePR!(42, approved)).resolves.toMatchObject({ outcome: 'merged', bypassedRules: rules });
    });

    it('a user who cannot bypass gets the reason in plain words', async () => {
      stub({ ...blocked, checks: 'FAILURE', admin: false });
      await expect(createGithubDriver(root, ref).mergePR!(42, approved)).resolves.toMatchObject({
        status: 409, error: 'Blocked: review required; check failing: build. Your GitHub account cannot bypass branch rules here.',
      });
      expect(writes()).toHaveLength(1);
    });

    it('a merge GitHub allows needs no bypass', async () => {
      stub({ admin: true });
      await expect(createGithubDriver(root, ref).mergePR!(42, approved)).resolves.not.toHaveProperty('bypassed');
      expect(writes()).toEqual([['pr', 'merge', target, '--squash', '--match-head-commit', head]]);
    });

    const adminReads = () => command.mock.calls.map(([args]) => args).filter((args) => args.some((arg: string) => arg.includes('viewerCanMergeAsAdmin')));

    it.each([
      ['a draft', { isDraft: true }],
      ['a merge conflict', { mergeable: 'CONFLICTING' }],
      ['a merge queue', { mergeStateStatus: 'BLOCKED', __queue: true }],
    ] as const)('re-reads the pull request before the --admin retry and never bypasses %s that appeared meanwhile', async (name, change) => {
      const { __queue, ...after } = change as Record<string, unknown>;
      stub({ ...blocked, admin: true, afterRefusal: after, ...(__queue ? { queuedAfterDispatch: true } : {}) });
      const result = await createGithubDriver(root, ref).mergePR!(42, approved);
      expect(result).not.toMatchObject({ outcome: 'merged' });
      expect(writes().filter((args) => args.includes('--admin')), name).toEqual([]);
    });

    it.each([
      'X Pull request fixture-owner/fixture-repo#42 is not mergeable: Base branch was modified. Review and try the merge again.',
      'X Pull request fixture-owner/fixture-repo#42 is not mergeable: the merge commit cannot be cleanly created.',
      'X Pull request fixture-owner/fixture-repo#42 is not mergeable: Merge method squash is not allowed.',
    ])('never retries a refusal that is not a branch rule with --admin: %s', async (failure) => {
      stub({ admin: true, failure });
      const result = await createGithubDriver(root, ref).mergePR!(42, approved);
      expect(result).toMatchObject({ merged: false, status: 409 });
      expect('error' in result && result.error).not.toContain('cannot bypass');
      expect(adminReads()).toEqual([]);
      expect(writes()).toHaveLength(1);
    });

    it.each(['throws', 'null'] as const)('says GitHub could not confirm the permission when the admin lookup fails (%s), never "cannot bypass"', async (adminUnreadable) => {
      stub({ ...blocked, adminUnreadable });
      const result = await createGithubDriver(root, ref).mergePR!(42, approved);
      expect(result).toMatchObject({ status: 409, code: 'permission-unknown', error: 'Blocked: review required. GitHub could not confirm whether your account may bypass branch rules. Try again.' });
      expect(writes()).toHaveLength(1);
    });

    it('in a dry run merges without asking GitHub anything', async () => {
      vi.stubEnv('CEZ_DRY_RUN', '1');
      stub({ ...blocked });
      await expect(createGithubDriver(root, ref).mergePR!(42, { ...approved, expectedHeadSha: '0123456789abcdef0123456789abcdef01234567' })).resolves.toMatchObject({ outcome: 'merged' });
      expect(command).not.toHaveBeenCalled();
    });

    it.each([
      ['a merge conflict', { mergeable: 'CONFLICTING' }, 'Merge conflict: resolve the conflicts before merging.'],
      ['a draft', { draft: true }, 'Draft: mark the pull request ready for review before merging.'],
    ] as const)('never bypasses %s', async (_name, options, error) => {
      stub({ ...blocked, admin: true, ...options });
      await expect(createGithubDriver(root, ref).mergePR!(42, approved)).resolves.toMatchObject({ status: 409, error });
      expect(writes()).toEqual([]);
    });
  });

  it.each([
    ['GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)', 409, 'stale-head', 'Head branch was modified.'],
    ['GraphQL: Required status check "build" is expected. (mergePullRequest)', 409, 'github-blocked', 'Required status check "build" is expected.'],
    ['X Pull request fixture-owner/fixture-repo#42 is not mergeable: the base branch policy prohibits the merge.\nTo have the pull request merged after all the requirements have been met, add the `--auto` flag.', 409, 'github-blocked', 'the base branch policy prohibits the merge.'],
    ['GraphQL: This branch requires a merge queue. (mergePullRequest)', 409, 'merge-queue', 'requires a merge queue'],
    ['GraphQL: Another pull request is already in the merge queue. (mergePullRequest)', 409, 'merge-queue', 'Another pull request'],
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

  it('keeps an uncertain merge fenced within the grace, even across a symlinked root', async () => {
    stub({ timeout: 'unknown' });
    const alias = join(root, 'symlink-to-root');
    await symlink(root, alias, 'junction');
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed' });
    await expect(createGithubDriver(alias, ref).mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed' });
    expect(writes()).toHaveLength(1);

    stub({ moved: true });
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ code: 'stale-head' });
    expect(writes()).toHaveLength(1);
    await expect(createGithubDriver(root, ref).mergePR!(42, { ...input, expectedHeadSha: nextHead })).resolves.toMatchObject({ merged: true });
    expect(writes()).toHaveLength(2);
  });

  it('keeps the filesystem lease exclusive during an in-flight dispatch even after the claim ages', async () => {
    let finishWrite!: () => void;
    const writing = new Promise<void>((resolve) => { finishWrite = resolve; });
    stub({ beforeWrite: () => writing });
    const alias = join(root, 'symlink-to-root');
    await symlink(root, alias, 'junction');
    const first = createGithubDriver(root, ref).mergePR!(42, input);
    try {
      await vi.waitFor(() => expect(writes()).toHaveLength(1));
      await ageClaim();
      await expect(createGithubDriver(alias, ref).mergePR!(42, input)).resolves.toMatchObject({ code: 'concurrent' });
      expect(writes()).toHaveLength(1);
    } finally {
      finishWrite();
      await first;
    }
    await expect(first).resolves.toMatchObject({ outcome: 'merged' });
  });

  it.each([
    { timeout: 'unknown' },
    { failure: 'GraphQL: Something went wrong while executing your query (mergePullRequest)' },
  ] as const)('recovers a same-head ambiguity after the grace (%j)', async (options) => {
    stub(options);
    const forge = createGithubDriver(root, ref);
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed',
      ...('failure' in options ? { error: expect.stringContaining('Something went wrong') } : {}),
    });
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed' });
    expect(writes()).toHaveLength(1);
    await ageClaim();
    stub();
    const start = command.mock.calls.length;
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ outcome: 'merged' });
    expect(writes()).toHaveLength(2);
    expect(command.mock.calls[start]?.[0]).toEqual(['pr', 'view', target, '--json', 'number,url,state,headRefOid,mergeCommit']);
  });

  it.each([
    { readback: 'unavailable' }, { readback: 'different-url' },
  ] as const)('keeps an aged claim without exact readback (%j)', async (options) => {
    stub({ timeout: 'unknown' });
    const forge = createGithubDriver(root, ref);
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed' });
    await ageClaim();
    stub(options);
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed' });
    expect(writes()).toHaveLength(1);
  });

  it.each([
    [{ required: true }, { code: 'pending' }],
    [{ freshHeadMoved: true }, { code: 'stale-head' }],
    [{}, { error: 'Merge approval expired.' }],
  ] as const)('runs all fresh guards after recovery (%j)', async (options, expected) => {
    stub({ timeout: 'unknown' });
    const forge = createGithubDriver(root, ref);
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed' });
    await ageClaim();
    stub(options);
    const guard = vi.fn(() => false);
    await expect(forge.mergePR!(42, input, guard)).resolves.toMatchObject(expected);
    expect(writes()).toHaveLength(1);
    if ('error' in expected) expect(guard).toHaveBeenCalledOnce();
  });

  it('uses the verified merged result after a lost response without submitting again', async () => {
    stub({ timeout: 'after-merge' });
    const recovered = { outcome: 'already-merged', merged: true, number: 42, url: target, mergeCommitSha: mergeCommit };
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toEqual(recovered);
    await ageClaim();
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toEqual(recovered);
    expect(writes()).toHaveLength(1);
  });

  it('recovers a legacy claim and dead lease left by a crash before dispatch', async () => {
    stub();
    const lock = `${claimPath(root)}.lock`;
    await mkdir(lock, { recursive: true });
    await writeFile(join(lock, `${process.pid}-99111111-2222-4333-8444-555555555555`), '');
    await writeFile(claimPath(root), JSON.stringify({ head, method: 'squash' }));
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed' });
    expect(writes()).toHaveLength(0);
    await ageClaim();
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toMatchObject({ outcome: 'merged' });
    expect(writes()).toHaveLength(1);
  });

  it.each([false, true])('reports an already merged PR without attributing another attempt’s method (moved=%s)', async (moved) => {
    stub({ timeout: 'unknown' });
    const forge = createGithubDriver(root, ref);
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed' });
    stub({ merged: true, moved });
    await expect(forge.mergePR!(42, { ...input, method: 'rebase' })).resolves.toEqual({
      outcome: 'already-merged', merged: true, number: 42, url: target, mergeCommitSha: mergeCommit,
    });
    expect(writes()).toHaveLength(1);
  });

  it('shows verified queue membership before dispatch, including on branches that require a queue', async () => {
    stub({ queue: true, queued: true });
    const forge = createGithubDriver(root, ref);
    await expect(forge.prMergeState!(42, { refresh: true })).resolves.toMatchObject({
      available: true, mergeState: { state: 'open', eligibility: 'queued', canMerge: false, blockers: [] },
    });
    await expect(forge.mergePR!(42, input)).resolves.toEqual({ outcome: 'queued', merged: false, number: 42, url: target });
    expect(writes()).toHaveLength(0);
  });

  it('reports the CLI’s already-queued response as in progress if the queue changes after preflight', async () => {
    stub({ failure: '! Pull request fixture-owner/fixture-repo#42 is already queued to merge', queuedAfterDispatch: true });
    await expect(createGithubDriver(root, ref).mergePR!(42, input)).resolves.toEqual({ outcome: 'queued', merged: false, number: 42, url: target });
    expect(writes()).toHaveLength(1);
  });

  it.each([undefined, 'unknown'] as const)('releases the claim after exact queued readback (dispatch timeout: %s)', async (timeout) => {
    stub({ queuedAfterDispatch: true, timeout });
    const forge = createGithubDriver(root, ref);
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ outcome: 'queued' });
    await expect(stat(claimPath(root))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ outcome: 'queued' });
    expect(writes()).toHaveLength(1);

    stub({ required: true });
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ code: 'pending' });
    expect(writes()).toHaveLength(1);
    stub();
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ outcome: 'merged' });
    expect(writes()).toHaveLength(2);
  });

  it('releases an earlier uncertain claim as soon as the exact PR is verified queued', async () => {
    stub({ timeout: 'unknown' });
    const forge = createGithubDriver(root, ref);
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed' });
    stub({ queued: true });
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ outcome: 'queued' });
    await expect(stat(claimPath(root))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(writes()).toHaveLength(1);
  });

  it.each(['unavailable', 'different-url', 'different-head'] as const)('keeps an unconfirmed claim despite the CLI queue notice (%s)', async (queueRead) => {
    const forge = createGithubDriver(root, ref);
    stub({ queuedAfterDispatch: true, queueRead, failure: '! Pull request fixture-owner/fixture-repo#42 is already queued to merge' });
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ code: 'merge-unconfirmed' });
    await expect(stat(claimPath(root))).resolves.toBeDefined();
    expect(writes()).toHaveLength(1);
  });

  it('bounds extra queue reads across ordinary polls and bypasses the cached miss before dispatch', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    stub();
    const forge = createGithubDriver(root, ref);
    await expect(forge.prMergeState!(42)).resolves.toMatchObject({ mergeState: { eligibility: 'ready' } });
    vi.setSystemTime(Date.now() + 20_000);
    await expect(forge.prMergeState!(42)).resolves.toMatchObject({ mergeState: { eligibility: 'ready' } });
    expect(queueReads()).toHaveLength(1);

    stub({ queued: true });
    await expect(forge.mergePR!(42, input)).resolves.toMatchObject({ outcome: 'queued' });
    expect(queueReads()).toHaveLength(2);
    expect(writes()).toHaveLength(0);
  });

  it.each([{ queue: true }, { mergeStateStatus: 'BLOCKED' }, { rulesUnreadable: true }])('rechecks queue membership when branch or PR evidence changes (%j)', async (options) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    stub();
    const forge = createGithubDriver(root, ref);
    await expect(forge.prMergeState!(42)).resolves.toMatchObject({ mergeState: { eligibility: 'ready' } });
    vi.setSystemTime(Date.now() + 20_000);
    stub({ ...options, queued: true });
    await expect(forge.prMergeState!(42)).resolves.toMatchObject({ mergeState: { eligibility: 'queued' } });
    vi.setSystemTime(Date.now() + 20_000);
    stub({ ...options, queueRead: 'unavailable' });
    await expect(forge.prMergeState!(42)).resolves.toMatchObject({ available: false });
    stub({ queue: true });
    await expect(forge.prMergeState!(42, { refresh: true })).resolves.toMatchObject({ mergeState: { eligibility: 'blocked' } });
    expect(queueReads()).toHaveLength(4);
  });

  it('backs off an unsupported Enterprise queue field and still runs checked merges there', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const host = 'fixture.ghe.com';
    const url = target.replace('github.com', host);
    stub({ host, queueRead: 'unavailable' });
    const forge = createGithubDriver(root, { ...ref, host });
    await expect(forge.prMergeState!(42)).resolves.toMatchObject({ mergeState: { eligibility: 'ready' } });
    vi.setSystemTime(Date.now() + 20_000);
    await expect(forge.prMergeState!(42)).resolves.toMatchObject({ mergeState: { eligibility: 'ready' } });
    expect(queueReads()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 60_000);
    await expect(forge.prMergeState!(42)).resolves.toMatchObject({ mergeState: { eligibility: 'ready' } });
    expect(queueReads()).toHaveLength(2);
    await expect(forge.mergePR!(42, { ...input, url })).resolves.toMatchObject({ outcome: 'merged' });
    expect(queueReads()).toHaveLength(3);
    expect(queueReads().every((args) => args.includes(host))).toBe(true);
    expect(writes()).toEqual([['pr', 'merge', url, '--squash', '--match-head-commit', head]]);
  });

  it('discards a cached miss on sign-in or a changed head', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const forge = createGithubDriver(root, ref);
    stub({ queueRead: 'unavailable' });
    await expect(forge.prMergeState!(42)).resolves.toMatchObject({ mergeState: { eligibility: 'ready' } });
    forgetGithubListCache();
    stub();
    await expect(forge.prMergeState!(42)).resolves.toMatchObject({ mergeState: { eligibility: 'ready' } });
    expect(queueReads()).toHaveLength(2);
    vi.setSystemTime(Date.now() + 20_000);
    stub({ moved: true, queued: true });
    await expect(forge.prMergeState!(42)).resolves.toMatchObject({ mergeState: { eligibility: 'queued', headSha: nextHead } });
    expect(queueReads()).toHaveLength(3);
  });

  it.each([
    [{ merged: true }, { state: 'merged', eligibility: 'terminal' }, 1],
    [{ closed: true }, { state: 'closed', eligibility: 'terminal' }, 1],
    [{}, { state: 'open', eligibility: 'unknown' }, 2],
  ] as const)('reports a confirmed queue exit when merge methods are unreadable (%j)', async (options, expected, reads) => {
    stub({ queued: true });
    const forge = createGithubDriver(root, ref);
    await expect(forge.prMergeState!(42)).resolves.toMatchObject({ mergeState: { eligibility: 'queued' } });
    stub({ ...options, policyUnreadable: true });
    await expect(forge.prMergeState!(42, { refresh: true })).resolves.toMatchObject({
      mergeState: { ...expected, canMerge: false },
    });
    expect(queueReads()).toHaveLength(reads);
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

describe('merge refusal wording (#2763)', () => {
  it.each([
    ['the base branch policy prohibits the merge.', []],
    ['At least 1 approving review is required by reviewers with write access.', ['review required']],
    ['Required status check "build" is failing.', ['required checks']],
    ['Commits must have verified signatures.', ['signed commits']],
    ['All conversations must be resolved.', ['resolved conversations']],
    ['the head branch is not up to date with the base branch.', ['branch is behind its base']],
    ['Repository rule violations found', ['repository rules']],
  ] as const)('reads %j as a branch rule', (text, names) => {
    expect(ruleRefusalNames(text)).toEqual(names);
  });

  it.each([
    'Base branch was modified. Review and try the merge again.',
    'Pull request has merge conflicts.',
    'the merge commit cannot be cleanly created.',
    'Pull request is in draft state.',
    'Pull request is closed.',
    'Merge method squash is not allowed.',
    'Head branch was modified. Review and try the merge again.',
  ])('never reads %j as a branch rule', (text) => {
    expect(ruleRefusalNames(text)).toBeUndefined();
  });

  it('lists every blocker, not only the first', () => {
    const state = {
      reviewDecision: 'review-required', checks: [{ name: 'build', state: 'failing' }],
      blockers: [{ code: 'conflicts', message: '' }, { code: 'reviews', message: '' }, { code: 'checks-failing', message: '' }, { code: 'other', message: 'Something else.' }],
    } as unknown as Parameters<typeof mergeBlockedReason>[0];
    expect(mergeBlockedReason(state)).toBe('Merge conflict: resolve the conflicts before merging. Blocked: review required; check failing: build. Something else.');
  });
});

describe('mergeStateFailureReason', () => {
  const gh = (stderr: string) => Object.assign(new Error(`Command failed: gh pr view 42\n${stderr}`), { stderr });
  it('turns gh stderr into a sentence without the raw `gh:` prefix', async () => {
    const { mergeStateFailureReason } = await import('./github.ts');
    expect(mergeStateFailureReason(gh('gh: Could not resolve to a PullRequest (HTTP 404)\n'))).toBe("GitHub could not read this pull request's merge state: Could not resolve to a PullRequest.");
  });
  it('names a missing gh and survives an unreadable error', async () => {
    const { mergeStateFailureReason } = await import('./github.ts');
    expect(mergeStateFailureReason(Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }))).toMatch(/not found/);
    expect(mergeStateFailureReason(new Error('Command failed: gh pr view 42 --json mergeable\n'))).toBe("GitHub could not read this pull request's merge state.");
    expect(mergeStateFailureReason(new Error("ENOENT: no such file or directory, open 'x'"))).not.toMatch(/not found/);
  });
});
