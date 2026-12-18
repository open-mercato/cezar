import { taskAskRecordSchema } from '@open-mercato/cezar-contract';
import { describe, expect, it } from 'vitest';

import { askRequestSchema, mergeAskRequests, parseAskMarkerResult } from './ask.ts';

// Design question-card-asset-link, Variant A: the card names the asset it asks about.

const card = {
  id: 'layout',
  assets: [{ file: 'layouts.html', label: 'Design page' }, { file: 'tokens.html' }],
  questions: [
    { header: 'Layout', question: 'Which layout?', options: [{ label: 'A', view: 'variant-a' }, { label: 'B', view: 'variant-b' }] },
    { header: 'Accent', question: 'Which accent?', asset: 2, options: [{ label: 'Warm' }, { label: 'Cool' }] },
  ],
};

describe('CEZ:ASK assets', () => {
  it('parses assets, a question’s asset and option views', () => {
    const result = parseAskMarkerResult(`Pick one.\nCEZ:ASK ${JSON.stringify(card)}`);
    expect(result.kind).toBe('valid');
    if (result.kind !== 'valid') return;
    expect(result.request.assets).toEqual(card.assets);
    expect(result.request.questions[1]!.asset).toBe(2);
    expect(result.request.questions[0]!.options[0]!.view).toBe('variant-a');
  });

  it('drops a bad asset or view, never the card', () => {
    const bad = {
      ...card,
      assets: [{ file: '../escape.html' }],
      questions: [{ ...card.questions[0], options: [{ label: 'A', view: 'has space' }, { label: 'B' }] }],
    };
    const result = parseAskMarkerResult(`CEZ:ASK ${JSON.stringify(bad)}`);
    expect(result.kind).toBe('valid');
    if (result.kind !== 'valid') return;
    expect(result.request.assets).toBeUndefined();
    expect(result.request.questions[0]!.options[0]!.view).toBeUndefined();
  });

  it('a merged card keeps every card’s assets and re-points each question', () => {
    const merged = mergeAskRequests([
      { assets: [{ file: 'one.html' }], questions: [{ header: 'One', question: 'First?', options: [{ label: 'a' }, { label: 'b' }] }] },
      { assets: [{ file: 'two.html' }], questions: [{ header: 'Two', question: 'Second?', options: [{ label: 'c' }, { label: 'd' }] }] },
    ]);
    expect(merged?.assets).toEqual([{ file: 'one.html' }, { file: 'two.html' }]);
    expect(merged?.questions.map((question) => question.asset)).toEqual([undefined, 2]);
  });

  it('a merged question whose card had no asset, or whose asset did not fit, points at none (#2924 review)', () => {
    const pick = (header: string) => ({ header, question: `${header}?`, options: [{ label: 'a' }, { label: 'b' }] });
    const merged = mergeAskRequests([
      { questions: [pick('Plain')] },
      { assets: [{ file: '1.html' }, { file: '2.html' }, { file: '3.html' }], questions: [pick('Three'), { ...pick('Last'), asset: 3 }] },
      { assets: [{ file: '4.html' }], questions: [{ ...pick('Over') }] },
    ]);
    expect(merged?.assets?.map((asset) => asset.file)).toEqual(['1.html', '2.html', '3.html']);
    // 0 = no asset here: never the merged card's first, which belongs to another card.
    expect(merged?.questions.map((question) => question.asset)).toEqual([0, undefined, 3, 0]);
    // The stored record keeps that pointer.
    const record = taskAskRecordSchema.safeParse({ requestId: 'r', askedAt: '2026-01-01T00:00:00.000Z', assets: merged?.assets, questions: merged?.questions });
    expect(record.success && record.data.questions.map((question) => question.asset)).toEqual([0, undefined, 3, 0]);
  });

  it('a merged card re-validates as a card, its asset: 0 included (#2924 re-review)', () => {
    const pick = (header: string) => ({ header, question: `${header}?`, options: [{ label: 'a' }, { label: 'b' }] });
    const merged = mergeAskRequests([{ questions: [pick('Plain')] }, { assets: [{ file: 'one.html' }], questions: [pick('Named')] }]);
    expect(merged?.questions.map((question) => question.asset)).toEqual([0, undefined]);
    expect(askRequestSchema.safeParse(merged).success).toBe(true);
    const marker = parseAskMarkerResult(`CEZ:ASK ${JSON.stringify(merged)}`);
    expect(marker.kind === 'valid' && marker.request.questions[0]!.asset).toBe(0);
  });

  it('a merged card with no assets at all carries no pointers', () => {
    const pick = (header: string) => ({ header, question: `${header}?`, options: [{ label: 'a' }, { label: 'b' }] });
    const merged = mergeAskRequests([{ questions: [pick('One')] }, { questions: [pick('Two')] }]);
    expect(merged?.questions.map((question) => 'asset' in question)).toEqual([false, false]);
  });
});
