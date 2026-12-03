import { describe, expect, it } from 'vitest';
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
