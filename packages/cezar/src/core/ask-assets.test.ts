import { describe, expect, it } from 'vitest';

import { mergeAskRequests, parseAskMarkerResult } from './ask.ts';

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
});
