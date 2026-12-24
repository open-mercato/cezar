import { describe, expect, it } from 'vitest';
import type { ManagerMessage } from '@open-mercato/cezar-contract';
import { managerMessageSchema } from '@open-mercato/cezar-contract';
import { splitAskMarkers } from '../core/ask.ts';
import { STORED_SEQ_1003 } from './__fixtures__/stored-seq-1003.ts';
import { shownAskIds, withStackedAsks, withStackedAsksAll } from './stacked-asks.ts';

type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>;
const stored = STORED_SEQ_1003 as Assistant;

describe('a reply stored with a stacked CEZ:ASK line (seq 1003)', () => {
  it('holds a line today’s parser reads as a valid card: a parser gap, not garbage', () => {
    const { results } = splitAskMarkers(stored.text);
    expect(results).toHaveLength(1);
    expect(results[0]!.kind).toBe('valid');
  });

  it('reads as prose plus a closed, read-only 4242 card above the 466 one', () => {
    const read = withStackedAsks(stored, shownAskIds([stored])) as Assistant;
    expect(read.text).not.toContain('CEZ:ASK');
    expect(read.text.endsWith('The 466 posting question has its full preview attached again.')).toBe(true);
    expect(read.stackedAsks).toHaveLength(1);
    const [card] = read.stackedAsks!;
    expect(card!.ask.id).toBe('pr-4242-final-post');
    expect(card!.ask.questions[0]!.header).toBe('4242 post');
    // `"body":""` is salvaged away; the three drafts stay.
    expect(card!.ask.preview?.items).toHaveLength(3);
    expect(card!.closed.reason).toBe('expired');
    // The stored card and its stale mark are untouched.
    expect(read.ask?.id).toBe('pr-466-rereview-post');
    expect(read.askStale).toEqual(stored.askStale);
    expect(managerMessageSchema.safeParse(read).success).toBe(true);
  });

  it('shows no second card when the chat already shows one with that id', () => {
    const later: Assistant = { ...stored, id: 'later', seq: 1010, text: 'again', ask: { ...stored.ask!, id: 'pr-4242-final-post' } };
    const [read] = withStackedAsksAll([stored, later]) as Assistant[];
    expect(read!.text).not.toContain('CEZ:ASK');
    expect(read!.stackedAsks).toBeUndefined();
  });

  it('one id recovered from several old replies is one card: older copies close as replaced', () => {
    const line = stored.text.slice(stored.text.indexOf('CEZ:ASK'));
    const first: Assistant = { ...stored, id: 'first', seq: 858, ask: undefined, askStale: undefined, text: `Earlier.\n\n${line}` };
    const [older, newer] = withStackedAsksAll([first, stored]) as Assistant[];
    expect(older!.stackedAsks![0]!.closed).toMatchObject({ reason: 'replaced', replacedBy: `${stored.id}-stacked-0` });
    expect(newer!.stackedAsks![0]!.closed.reason).toBe('expired');
  });

  it('leaves a line no card can be read from as written, for the View source row', () => {
    const broken: Assistant = { ...stored, text: 'Intro.\n\nCEZ:ASK {"questions": [oops]}' };
    expect(withStackedAsks(broken, new Set())).toBe(broken);
  });

  it('leaves a reply that only mentions CEZ:ASK inside a line alone', () => {
    const line = stored.text.slice(stored.text.indexOf('CEZ:ASK'));
    const prose: Assistant = { ...stored, text: `It wrote ${line}` };
    expect(withStackedAsks(prose, new Set())).toBe(prose);
  });

  it('leaves a streaming reply alone', () => {
    const streaming: Assistant = { ...stored, streaming: true };
    expect(withStackedAsks(streaming, new Set())).toBe(streaming);
  });
});
