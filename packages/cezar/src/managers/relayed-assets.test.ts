import { describe, expect, it } from 'vitest';

import type { ManagerAsk, TaskAskRecord } from '@open-mercato/cezar-contract';

import { withRelayedAssets } from './relayed-assets.ts';

const record: TaskAskRecord = {
  requestId: 'req-1',
  cardId: 'layout',
  askedAt: '2026-01-01T00:00:00.000Z',
  assets: [{ file: 'layouts.html', label: 'Design page' }],
  questions: [{
    header: 'Layout',
    question: 'Which layout?',
    options: [{ label: 'A', view: 'variant-a' }, { label: 'B', view: 'variant-b' }],
  }],
};

const relay: ManagerAsk = {
  id: 'relay',
  about: [{ task: 'proj/run-1', ask: 'layout' }],
  questions: [{ header: 'Layout', question: 'Which layout?', options: [{ label: 'A' }, { label: 'B' }] }],
};

describe('withRelayedAssets', () => {
  it('copies the task question’s assets with the task filled in, and its option views', () => {
    const asked: string[] = [];
    const ask = withRelayedAssets(relay, (projectId, runId) => {
      asked.push(`${projectId}/${runId}`);
      return [record];
    });
    expect(asked).toEqual(['proj/run-1']);
    expect(ask.assets).toEqual([{ file: 'layouts.html', label: 'Design page', task: 'proj/run-1' }]);
    expect(ask.questions[0]!.options.map((option) => option.view)).toEqual(['variant-a', 'variant-b']);
  });

  it('keeps a card’s own assets, and a card that relays nothing', () => {
    const own = { ...relay, assets: [{ file: 'mine.html', task: 'proj/run-2' }] };
    expect(withRelayedAssets(own, () => [record])).toBe(own);
    const plain = { ...relay, about: [{ task: 'proj/run-1' }] };
    expect(withRelayedAssets(plain, () => [record])).toBe(plain);
  });
});
