import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunRecord } from '../../runs/store.ts';

/** Every GitHub function answers its own name, so a test sees which one ran and with what. */
const calls = vi.hoisted(() => [] as unknown[][]);
const recorded = vi.hoisted(() => (names: string[]) =>
  Object.fromEntries(names.map((name) => [name, (...args: unknown[]) => { calls.push([name, ...args]); return name; }])));
vi.mock('./github.ts', async (importOriginal) => ({ ...await importOriginal<object>(), ...recorded([
  'fetchGithubBranchPrs', 'fetchGithubRefStatus', 'fetchGithubReviewComments', 'forgetExactPrStatus', 'forgetRefStatus',
  'readCachedGithubBranchPrs', 'readCachedPrEnds', 'readCachedPrStatus', 'readCachedRefStatuses', 'readExactPrStatus',
  'replyToReviewComment', 'resolveGithubProjectRepo',
]) }));
vi.mock('./github-review-threads.ts', async (importOriginal) => ({ ...await importOriginal<object>(), ...recorded(['fetchGithubReviewThreads']) }));
vi.mock('./review-publish-result.ts', async (importOriginal) => ({ ...await importOriginal<object>(), ...recorded(['findPostedReview']) }));

import { createGithubReviews, createGithubStatuses } from './github-statuses.ts';

const ROOT = '/repo/statuses';
const repo = { host: 'github.com', owner: 'acme', repo: 'demo' };
const pr = { ...repo, number: 7 };

describe('GitHub adapters behind forgeStatuses and forgeReviews', () => {
  beforeEach(() => { calls.length = 0; });

  const statuses = createGithubStatuses(ROOT);
  const reviews = createGithubReviews(ROOT);
  const run = { id: 'example' } as RunRecord;
  const attempt = { number: 7, headSha: 'a'.repeat(40), since: '2026-12-01T10:00:00Z', finishedAt: '2026-12-01T10:02:00Z' };

  it.each<[string, () => unknown, unknown[]]>([
    ['projectRepo', () => statuses.projectRepo(), ['resolveGithubProjectRepo', ROOT]],
    ['refreshExact', () => statuses.refreshExact([7, 8], repo), ['fetchGithubRefStatus', ROOT, { prs: [7, 8] }, repo, undefined, undefined]],
    ['refreshExact with both ages', () => statuses.refreshExact([7], repo, { checkedAfter: 100, acceptAgeMs: 200 }), ['fetchGithubRefStatus', ROOT, { prs: [7] }, repo, 100, 200]],
    ['exact', () => statuses.exact(pr), ['readExactPrStatus', ROOT, pr]],
    ['forgetExact', () => statuses.forgetExact(pr), ['forgetExactPrStatus', ROOT, pr]],
    ['branchPrs', () => statuses.branchPrs(['cez/example']), ['fetchGithubBranchPrs', ROOT, ['cez/example']]],
    ['cachedBranchPrs', () => statuses.cachedBranchPrs('cez/example'), ['readCachedGithubBranchPrs', ROOT, 'cez/example']],
    ['cachedPr', () => statuses.cachedPr(7), ['readCachedPrStatus', ROOT, 7]],
    ['cachedRefs', () => statuses.cachedRefs([7, 8]), ['readCachedRefStatuses', ROOT, [7, 8]]],
    ['cachedPrEnds', () => statuses.cachedPrEnds([7, 8]), ['readCachedPrEnds', ROOT, [7, 8]]],
    ['forgetRef', () => statuses.forgetRef(7), ['forgetRefStatus', ROOT, 7]],
    ['comments', () => reviews.comments(7), ['fetchGithubReviewComments', ROOT, 7, undefined, undefined]],
    ['comments at a head', () => reviews.comments(7, { refresh: true, head: 'abc' }), ['fetchGithubReviewComments', ROOT, 7, true, 'abc']],
    ['reply', () => reviews.reply(7, 70, 'Thanks'), ['replyToReviewComment', ROOT, 7, 70, 'Thanks']],
    ['threads', () => reviews.threads(run, 'https://github.com/acme/demo/pull/7'), ['fetchGithubReviewThreads', ROOT, run, 'https://github.com/acme/demo/pull/7']],
    ['findPosted', () => reviews.findPosted(run, 'text', attempt), ['findPostedReview', ROOT, run, 'text', attempt]],
  ])('%s passes its root and arguments on, and answers what GitHub said', (_name, call, expected) => {
    expect(call()).toBe(expected[0]);
    expect(calls).toEqual([expected]);
  });
});
