import { describe, expect, it } from 'vitest';

import { redactPreview, taskAskPreview } from './task-asks.ts';

describe('redactPreview', () => {
  it('redacts every text a preview carries, URLs and file paths included', () => {
    const redact = (text: string) => text.replaceAll('SECRET', '[redacted]');
    const out = redactPreview({
      summary: 'SECRET summary',
      recommendation: { state: 'comment', reason: 'SECRET reason' },
      body: 'SECRET body',
      items: [{ file: 'SECRET/a.ts', line: 1, body: 'SECRET item', hunk: 'SECRET hunk', severity: 'nit' }],
      prUrl: 'https://user:SECRET@github.com/o/r/pull/1',
      links: [{ label: 'SECRET label', url: 'https://x.test/?t=SECRET' }],
    }, redact);
    expect(JSON.stringify(out)).not.toContain('SECRET');
    expect(out.items?.[0]).toMatchObject({ line: 1, severity: 'nit' });
  });
});

describe('taskAskPreview', () => {
  const taskUrl = 'https://github.com/fixture/widget/pull/42';
  const referencedUrl = 'https://github.com/fixture/widget/pull/43';
  const run = { id: 'run', pullRequestUrl: taskUrl, referencedPullRequestUrl: referencedUrl };

  it('prefers the task PR, falls back to the referenced PR, and preserves an explicit target', () => {
    expect(taskAskPreview('fixture', run, { preview: { kind: 'review' } })).toEqual({
      kind: 'review', report: 'fixture/run', prUrl: taskUrl,
    });
    expect(taskAskPreview('fixture', { ...run, pullRequestUrl: 'invalid' }, { preview: {} })?.prUrl).toBe(referencedUrl);
    const preview = { prUrl: referencedUrl, report: 'fixture/other' };
    expect(taskAskPreview('fixture', run, { preview })).toEqual(preview);
  });
});
