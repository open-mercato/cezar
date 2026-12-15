import { describe, expect, it } from 'vitest';
import type { TaskAskRecord } from '@open-mercato/cezar-contract';

import { isParkedRereview, openTaskAsks, REREVIEW_PARK_DETAIL } from './task-asks.ts';

const q = (header: string) => ({ header, question: `${header}?`, options: [{ label: 'A' }, { label: 'B' }] });
const ask = (requestId: string, headers: string[], extra: Partial<TaskAskRecord> = {}): TaskAskRecord => ({
  requestId,
  askedAt: new Date().toISOString(),
  questions: headers.map(q),
  ...extra,
});

describe('parked Re-review listings', () => {
  it('open questions omit a parked card', () => {
    const parked = ask('r1', ['Review'], {
      cardId: 'review-12',
      closed: { reason: 'retracted', at: new Date().toISOString(), detail: REREVIEW_PARK_DETAIL },
      preview: { kind: 'review', body: 'v1' },
    });
    expect(isParkedRereview(parked)).toBe(true);
    expect(openTaskAsks([parked])).toEqual([]);
  });

  it('a discarded close is not a parked Re-review', () => {
    const closed = ask('r1', ['Review'], {
      cardId: 'review-12',
      closed: { reason: 'retracted', at: new Date().toISOString(), detail: 'no longer needed' },
    });
    expect(isParkedRereview(closed)).toBe(false);
    expect(openTaskAsks([closed])).toEqual([]);
  });
});
