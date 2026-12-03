import { describe, expect, it } from 'vitest';

import {
  formatPreviewKept,
  managerAskSchema,
  parsePreviewKept,
  previewItemIds,
  questionItemSchema,
  questionPreviewSchema,
  taskAskRecordSchema,
} from '@open-mercato/cezar-contract';

const review = {
  kind: 'review',
  summary: 'Two real bugs, one nit.',
  recommendation: { state: 'comment', reason: 'The bugs need a fix but block nothing already merged.' },
  items: [
    { file: 'src/a.ts', line: 12, body: 'Off by one here.', hunk: '@@ -10,3 +10,3 @@\n-a\n+b', severity: 'important' },
    { id: 'nit-1', file: 'src/b.ts', line: 3, body: 'Rename this.' },
    { file: 'src/c.ts', body: 'Missing await.' },
  ],
  prUrl: 'https://github.com/o/r/pull/466',
  report: 'alpha/run1',
} as const;

describe('the question preview schema', () => {
  it('accepts a review with items, recommendation, links and its report', () => {
    expect(questionPreviewSchema.parse(review)).toEqual(review);
  });

  it('is optional on every carrier, and an old card without it still parses', () => {
    const questions = [{ header: 'POST', question: 'Post?', options: [{ label: 'Yes' }, { label: 'No' }] }];
    expect(managerAskSchema.parse({ questions }).preview).toBeUndefined();
    expect(managerAskSchema.parse({ questions, preview: review }).preview?.items).toHaveLength(3);
    expect(taskAskRecordSchema.parse({ requestId: 'r', askedAt: 't', questions, preview: review }).preview?.summary).toBe(review.summary);
    const item = { key: 'r:a:b:c', source: { kind: 'task', projectId: 'a', runId: 'b', title: 't', status: 'waiting' }, askedAt: 't', questions, older: false };
    expect(questionItemSchema.parse(item).preview).toBeUndefined();
    expect(questionItemSchema.parse({ ...item, preview: review }).preview?.prUrl).toBe(review.prUrl);
  });

  it('refuses duplicate item ids, non-http links, a malformed report and an unknown review state', () => {
    expect(questionPreviewSchema.safeParse({ items: [{ id: 'a', body: 'x' }, { id: 'a', body: 'y' }] }).success).toBe(false);
    expect(questionPreviewSchema.safeParse({ items: [{ body: 'x' }, { id: '1', body: 'y' }] }).success).toBe(false);
    expect(questionPreviewSchema.safeParse({ prUrl: 'javascript:alert(1)' }).success).toBe(false);
    expect(questionPreviewSchema.safeParse({ links: [{ label: 'x', url: 'file:///etc' }] }).success).toBe(false);
    expect(questionPreviewSchema.safeParse({ report: 'no-slash' }).success).toBe(false);
    expect(questionPreviewSchema.safeParse({ recommendation: { state: 'merge', reason: 'x' } }).success).toBe(false);
    expect(questionPreviewSchema.safeParse({ items: [{ body: '' }] }).success).toBe(false);
  });
});

describe('the kept subset in the answer', () => {
  it('names items by id, else position', () => {
    expect(previewItemIds(review)).toEqual(['1', 'nit-1', '3']);
  });

  it('formats and reads back a partial, full and empty selection', () => {
    const partial = formatPreviewKept(review, ['1', '3']);
    expect(partial).toBe('Post items: 1, 3 · skip: nit-1 · body: skip');
    expect(parsePreviewKept(`POST: Comment only\n${partial}`)).toEqual({ kept: ['1', '3'], skipped: ['nit-1'], body: 'skip' });
    expect(formatPreviewKept(review, ['3', '1', 'nit-1', 'unknown'])).toBe('Post items: 1, nit-1, 3 · body: skip');
    expect(parsePreviewKept('Post items: 1, nit-1, 3')).toEqual({ kept: ['1', 'nit-1', '3'], skipped: [] });
    const none = formatPreviewKept(review, []);
    expect(none).toBe('Post items: none · skip: 1, nit-1, 3 · body: skip');
    expect(parsePreviewKept(none!)).toEqual({ kept: [], skipped: ['1', 'nit-1', '3'], body: 'skip' });
  });

  it('carries the review state the user picked on the card', () => {
    const line = formatPreviewKept(review, ['1', '3'], 'approve');
    expect(line).toBe('Post items: 1, 3 · skip: nit-1 · state: approve · body: skip');
    expect(parsePreviewKept(`POST: Post selected\n${line}`)).toEqual({ kept: ['1', '3'], skipped: ['nit-1'], state: 'approve', body: 'skip' });
    expect(parsePreviewKept('Post items: 1, nit-1, 3 · state: request-changes')).toEqual({ kept: ['1', 'nit-1', '3'], skipped: [], state: 'request-changes' });
    expect(parsePreviewKept('Post items: none · skip: 1, nit-1, 3 · state: approve')).toEqual({ kept: [], skipped: ['1', 'nit-1', '3'], state: 'approve' });
  });

  it('says nothing for a preview without items, and reads nothing from an answer without the line', () => {
    expect(formatPreviewKept({ body: 'PR body' }, [])).toBeUndefined();
    expect(parsePreviewKept('POST: Don’t post')).toBeUndefined();
  });

  it('carries an independent body choice alongside the selected inline ids and review state', () => {
    const preview = { ...review, body: 'Two bugs, details inline.' };
    const line = formatPreviewKept(preview, ['nit-1'], 'request-changes', 'skip');
    expect(line).toBe('Post items: nit-1 · skip: 1, 3 · state: request-changes · body: skip');
    expect(parsePreviewKept(line!)).toEqual({ kept: ['nit-1'], skipped: ['1', '3'], state: 'request-changes', body: 'skip' });
  });

  it('defaults to keep on a body-only review and leaves non-review answers unchanged', () => {
    const line = formatPreviewKept({ kind: 'review', body: 'Looks good.' }, [], 'approve');
    expect(line).toBe('Post items: none · state: approve · body: keep');
    expect(parsePreviewKept(line!)).toEqual({ kept: [], skipped: [], state: 'approve', body: 'keep' });
    expect(formatPreviewKept({ kind: 'release-note', body: 'A new release.' }, [], undefined, 'skip')).toBeUndefined();
  });
});
