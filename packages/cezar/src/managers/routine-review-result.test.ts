import { describe, expect, it, vi } from 'vitest';
import { githubReviewPrRef } from '@open-mercato/cezar-contract';
import { verifyRoutineReviewResult } from '../server/forge/review-publish-result.ts';

const prUrl = 'https://github.com/example/sample/pull/42';
const url = `${prUrl}#pullrequestreview-17`;
const pr = githubReviewPrRef(prUrl)!;
const since = '2026-12-01T10:00:00.015Z';
const finished = '2026-12-01T10:02:00.000Z';
const head = 'a'.repeat(40);
const live = { id: 17, state: 'APPROVED', commit_id: head, submitted_at: '2026-12-01T10:01:00Z', html_url: url };

describe('autonomous routine review evidence', () => {
  it('correlates one exact posted review to the pinned head and attempt window', async () => {
    const read = vi.fn(async () => JSON.stringify(live));
    await expect(verifyRoutineReviewResult(`Posted at [review](${url}).`, pr, head, since, finished, read)).resolves.toEqual({
      kind: 'review-posted', url, at: live.submitted_at, headSha: head,
    });
    expect(read).toHaveBeenCalledExactlyOnceWith('github.com', 'repos/example/sample/pulls/42/reviews/17');

    for (const mismatch of [
      { state: 'PENDING' },
      { commit_id: 'b'.repeat(40) },
      { submitted_at: '2026-12-01T09:59:59Z' },
      { submitted_at: '2026-12-01T10:03:00Z' },
      { html_url: 'https://github.com/example/other/pull/42#pullrequestreview-17' },
    ]) {
      await expect(verifyRoutineReviewResult(url, pr, head, since, finished, async () => JSON.stringify({ ...live, ...mismatch }))).resolves.toBeUndefined();
    }
  });

  it('stays quiet for a bare claim or an ambiguous result', async () => {
    const read = vi.fn(async () => JSON.stringify(live));
    await expect(verifyRoutineReviewResult('Review approved', pr, head, since, finished, read)).resolves.toBeUndefined();
    await expect(verifyRoutineReviewResult(`${url} ${prUrl}#pullrequestreview-18`, pr, head, since, finished, read)).resolves.toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });
});
