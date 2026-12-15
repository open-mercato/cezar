import { describe, expect, it } from 'vitest';

import { alertBody } from './engine.ts';

describe('an OS notification’s text', () => {
  it('reads markers as the chip’s words, never raw brackets', () => {
    const body = alertBody({ important: true, headline: 'Drafts from [[task:alpha/run12345abc]] for [[pr:alpha/466]] are ready', text: '' });
    expect(body).toBe('Drafts from task run12345 for #466 are ready');
  });

  it('keeps a question’s generic line and stays silent on an ordinary reply', () => {
    expect(alertBody({ important: false, ask: { questions: [] }, text: 'x' })).toBe('Has a question for you');
    expect(alertBody({ important: false, text: 'x' })).toBeUndefined();
  });
});
