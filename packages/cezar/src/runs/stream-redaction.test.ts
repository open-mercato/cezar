import { describe, expect, it } from 'vitest';
import { CredentialPublication } from '../core/secret-redaction.ts';
import type { UiItemDeltaEvent } from '../core/ui-events.ts';
import { StreamRedaction } from './stream-redaction.ts';

const key = 'synthetickey.fixture-tail';
const token = `sk-${'q'.repeat(24)}`;
const offset = key.indexOf('.') + 4;

function stream() {
  const redaction = new StreamRedaction();
  const delta = (text: string) => redaction.transform<UiItemDeltaEvent>('run', {
    type: 'item.delta', itemId: 'message', field: 'text', delta: text,
  }, [key]).delta;
  return { delta, redaction };
}

describe('streaming a known key that overlaps a token shape', () => {
  it('keeps the whole unresolved key prefix when a token shape starts before it', () => {
    const { delta } = stream();
    expect(delta(`before ${token}${key.slice(0, offset)}`)).toBe('before [REDACTED]');
    expect(delta(key.slice(offset, -2))).toBe('');
    expect(delta(`${key.slice(-2)} after`)).toBe(' after');
  });

  it('releases ordinary text if the continuation does not complete the key', () => {
    const { delta } = stream();
    expect(delta(`before ${token}${key.slice(0, offset)}`)).toBe('before [REDACTED]');
    expect(delta(' prose')).toBe('.fix prose');
  });

  it('drains only the sanitized tail when the stream ends successfully', () => {
    const { delta, redaction } = stream();
    expect(delta(`before ${token}${key.slice(0, offset)}`)).toBe('before [REDACTED]');
    expect(redaction.drain('run', { type: 'session.ended' })).toEqual([
      { type: 'item.delta', itemId: 'message', field: 'text', delta: '.fix' },
    ]);
  });
});


describe('credential-aware streaming', () => {
  const credential = 'Fixture/"\\stream';
  const encoded = String.raw`\u0046ixture\/\u0022\u005Cstream`;

  function startStream() {
    const publication = new CredentialPublication();
    publication.register([credential]);
    const redaction = new StreamRedaction();
    const delta = (text: string) => redaction.transform<UiItemDeltaEvent>('run', {
      type: 'item.delta', itemId: 'message', field: 'text', delta: text,
    }, publication).delta;
    return { delta, redaction, publication };
  }

  it.each([credential, encoded])('holds a key across fragments at every character boundary', (wire) => {
    const { delta, redaction } = startStream();
    expect(delta('before ')).toBe('before ');
    const displayed = [...wire].map(delta).join('');
    expect(displayed).toBe('[REDACTED]');
    expect(delta(' after')).toBe(' after');
    expect(redaction.drain('run', { type: 'session.ended' })).toEqual([]);
  });

  it('uses the final snapshot to avoid releasing the prefix of an escaped key', () => {
    const { delta, redaction } = startStream();
    expect(delta('before ' + encoded.slice(0, -2))).toBe('before ');
    expect(redaction.drain('run', {
      type: 'item.completed', item: { kind: 'message', id: 'message', text: 'before ' + encoded },
    })).toEqual([]);
  });

  it('releases ordinary text ending in an incomplete escape at the boundary', () => {
    const { delta, redaction } = startStream();
    expect(delta('before ' + String.raw`\u00`)).toBe('before ');
    expect(redaction.drain('run', { type: 'session.ended' })).toEqual([
      { type: 'item.delta', itemId: 'message', field: 'text', delta: String.raw`\u00` },
    ]);
  });
});

const SECRET = 'ghp_0123456789abcdefghijABCDEFGHIJ0123';
const delta = (sessionKey: string | undefined, text: string) => ({
  type: 'item.delta', stepId: 'council', itemId: 'item_1', field: 'text', delta: text,
  ...(sessionKey ? { sessionKey } : {}),
});

describe('session-scoped stream redaction', () => {
  it('keeps concurrent delta tails isolated on the same step and item', () => {
    const redaction = new StreamRedaction();
    expect(redaction.transform('run', delta('a', 'A g'), [SECRET]).delta).toBe('A ');
    expect(redaction.transform('run', delta('b', 'B'), [SECRET]).delta).toBe('B');
    expect(redaction.transform('run', delta('a', SECRET.slice(1)), [SECRET]).delta).toBe('[REDACTED]');
  });

  it.each(['item.completed', 'turn.completed', 'session.ended'])('drains only the ending session at %s and preserves its key', (type) => {
    const redaction = new StreamRedaction();
    redaction.transform('run', delta('a', 'A g'), [SECRET]);
    redaction.transform('run', delta('b', 'B gh'), [SECRET]);
    expect(redaction.drain('run', { type, stepId: 'council', sessionKey: 'b', item: { id: 'item_1' } }))
      .toEqual([delta('b', 'gh')]);
    expect(redaction.drain('run', { type, stepId: 'council', sessionKey: 'a', item: { id: 'item_1' } }))
      .toEqual([delta('a', 'g')]);
  });

  it('keeps snapshot replacements scoped to their own session', () => {
    const redaction = new StreamRedaction();
    redaction.transform('run', delta('a', 'A g'), [SECRET]);
    redaction.transform('run', { type: 'item.updated', stepId: 'council', sessionKey: 'b', item: { id: 'item_1', kind: 'message', text: 'B' } }, [SECRET]);
    expect(redaction.drain('run', { type: 'turn.completed', stepId: 'council', sessionKey: 'a' })).toEqual([delta('a', 'g')]);
  });

  it('guard: preserves streaming and drain behavior without a session key', () => {
    const redaction = new StreamRedaction();
    expect(redaction.transform('run', delta(undefined, 'hello g'), [SECRET]).delta).toBe('hello ');
    expect(redaction.drain('run', { type: 'turn.completed', stepId: 'council' })).toEqual([delta(undefined, 'g')]);
  });
});
