import { describe, expect, it } from 'vitest';

import { REVIEW_PR } from './templates.ts';

describe('review-pr hands its drafts to a publishing question as the card preview', () => {
  it('the judge never posts, and attaches its drafts as the CEZ:ASK preview when it asks', () => {
    const judge = REVIEW_PR.graph?.nodes.find((node) => node.id === 'judge') as { prompt?: string } | undefined;
    expect(judge?.prompt).toContain('never post them');
    expect(judge?.prompt).toContain('attach the drafts to that CEZ:ASK card as its "preview"');
    expect(judge?.prompt).toContain('file, line, body, hunk and severity');
    expect(judge?.prompt).toContain('kind "review"');
    expect(judge?.prompt).toContain('preview.body for the exact top-level text');
    expect(judge?.prompt).toContain('Discard (including the original no-post option on older cards) leaves all drafts local.');
    expect(judge?.prompt).toContain('forward the original answer verbatim, including the selected items, body and state fields, any recovered-draft ID mapping, and the explicit "Resolve review threads:" selection if present.');
  });
});
