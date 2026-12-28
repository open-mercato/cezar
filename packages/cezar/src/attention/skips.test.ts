import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { attentionResponseSchema, messageSkipCard, type ManagerMessage, type QuestionItem } from '@open-mercato/cezar-contract';
import { openGoalDecisions } from '../managers/goal-attention.ts';
import { buildAttentionList, type AttentionSources } from './list.ts';
import { SKIP_TTL_MS, createAttentionSkipStore, skippedCard } from './skips.ts';

/** Skip on a decision card (item-cfec0d): "not now", persisted, surviving a re-ask with the same id. */

const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const fileIn = () => join(mkdtempSync(join(tmpdir(), 'cez-skips-')), 'attention-skips.json');
const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);

type Ask = Extract<ManagerMessage, { kind: 'assistant' }>;
type Action = Extract<ManagerMessage, { kind: 'action' }>;

const reviewAsk = (id: string, head: string, text = 'Post the #41 review?'): Ask => ({
  id, seq: 1, at: ago(5), kind: 'assistant', text: '',
  ask: {
    id: 'review-41',
    about: [{ pr: 41 }],
    questions: [{ header: 'Review', question: text, options: [{ label: 'Post selected' }, { label: 'Discard' }] }],
    preview: { kind: 'review', summary: 'Two nits', reviewHeadSha: head, items: [{ id: 'n1', body: 'Rename this' }] },
  },
} as unknown as Ask);

const plainAsk = (id: string, header = 'Scope'): Ask => ({
  id, seq: 1, at: ago(4), kind: 'assistant', text: '',
  ask: { questions: [{ header, question: 'Ship the docs too?', options: [{ label: 'Yes' }, { label: 'No' }] }] },
} as unknown as Ask);

const mergeAction = (id: string, head: string): Action => ({
  id, seq: 1, at: ago(3), kind: 'action', status: 'pending',
  action: { type: 'merge-pr', projectId: 'app', number: 41, headSha: head },
} as unknown as Action);

const itemOf = (message: Ask): QuestionItem => ({
  key: `m:mgr:${message.id}`,
  source: { kind: 'manager', managerId: 'mgr', name: 'Shop manager' },
  ...(message.ask!.id ? { cardId: message.ask!.id } : {}),
  askedAt: message.at,
  questions: message.ask!.questions,
  ...(message.ask!.preview ? { preview: message.ask!.preview } : {}),
  older: false,
});

const sources = (patch: Partial<AttentionSources>): AttentionSources => ({
  questions: [],
  managers: [{ id: 'mgr', name: 'Shop manager', important: 0 }],
  approvals: [],
  projects: [],
  now: NOW,
  ...patch,
});

describe('attention skip store', () => {
  it('persists a skip for another process and a restart, and clears it on reopen', async () => {
    const path = fileIn();
    const store = createAttentionSkipStore(() => path);
    expect(await store.list(NOW)).toEqual([]);
    await store.set({ key: 'ask:mgr:id:review-41', head: HEAD_A.toUpperCase(), managerId: 'mgr' }, NOW);
    expect(store.snapshot()).toEqual([{ key: 'ask:mgr:id:review-41', at: new Date(NOW).toISOString(), head: HEAD_A, managerId: 'mgr' }]);
    // A fresh store (a restarted server) reads it back.
    const restarted = createAttentionSkipStore(() => path);
    expect(restarted.snapshot()).toEqual([]);
    expect((await restarted.list(NOW)).map((entry) => entry.key)).toEqual(['ask:mgr:id:review-41']);
    await restarted.clear('ask:mgr:id:review-41', NOW);
    expect(await store.list(NOW)).toEqual([]);
  });

  it('drops expired skips and bad rows', async () => {
    const path = fileIn();
    writeFileSync(path, JSON.stringify({ skips: [
      { key: 'old', at: new Date(NOW - SKIP_TTL_MS - 1).toISOString() },
      { key: 7 },
      { key: 'kept', at: new Date(NOW).toISOString() },
    ] }));
    expect((await createAttentionSkipStore(() => path).list(NOW)).map((entry) => entry.key)).toEqual(['kept']);
  });
});

describe('a skipped card leaves the attention list and every count', () => {
  const skipOf = (message: ManagerMessage) => {
    const card = messageSkipCard('mgr', message)!;
    return { key: card.key, at: ago(1), ...(card.head ? { head: card.head } : {}) };
  };

  it('keeps a review, a merge proposal and a plain question out, listed under skipped', () => {
    const review = reviewAsk('r1', HEAD_A);
    const plain = plainAsk('p1');
    const merge = mergeAction('m1', HEAD_A);
    const list = buildAttentionList(sources({
      questions: [itemOf(review), itemOf(plain)],
      approvals: [{ managerId: 'mgr', title: 'Merge #41', message: merge }],
      skips: [skipOf(review), skipOf(plain), skipOf(merge)],
    }));
    expect(attentionResponseSchema.parse(list).items).toEqual([]);
    expect(list.counts.total).toBe(0);
    expect(list.skipped?.map((item) => item.skipKey).sort()).toEqual(['ask:mgr:h:scope=ship-the-docs-too', 'ask:mgr:id:review-41', 'merge:mgr:app#41']);
  });

  it('keeps a same-id re-ask skipped, re-worded, and brings it back on a new head', () => {
    const skips = [skipOf(reviewAsk('r1', HEAD_A))];
    const reasked = buildAttentionList(sources({ questions: [itemOf(reviewAsk('r2', HEAD_A, 'Post the #41 review now?'))], skips }));
    expect(reasked.items).toEqual([]);
    const moved = buildAttentionList(sources({ questions: [itemOf(reviewAsk('r3', HEAD_B))], skips }));
    expect(moved.items.map((item) => item.questionKey)).toEqual(['m:mgr:r3']);
    expect(moved.counts.total).toBe(1);
    expect(moved.skipped).toBeUndefined();
  });

  it('brings a merge proposal back on a new head', () => {
    const skips = [skipOf(mergeAction('m1', HEAD_A))];
    const list = buildAttentionList(sources({ approvals: [{ managerId: 'mgr', title: 'Merge #41', message: mergeAction('m2', HEAD_B) }], skips }));
    expect(list.items.map((item) => item.actionId)).toEqual(['m2']);
  });

  it('changes the revision when a card is skipped', () => {
    const review = reviewAsk('r1', HEAD_A);
    const plain = plainAsk('p1');
    const before = buildAttentionList(sources({ questions: [itemOf(review), itemOf(plain)] }));
    const after = buildAttentionList(sources({ questions: [itemOf(review), itemOf(plain)], skips: [skipOf(review)] }));
    expect(after.revision).not.toBe(before.revision);
  });

  it('matches a task item folding a manager relay by the manager card', () => {
    const relay = reviewAsk('r1', HEAD_A);
    const taskItem: QuestionItem = {
      ...itemOf(relay),
      key: 'r:app:run1:req1',
      source: { kind: 'task', projectId: 'app', runId: 'run1', title: 'Review #41', status: 'waiting' },
      linked: { key: 'm:mgr:r1', source: { kind: 'manager', managerId: 'mgr', name: 'Shop manager' } },
    };
    delete (taskItem as { cardId?: string }).cardId;
    const list = buildAttentionList(sources({
      questions: [taskItem],
      skips: [skipOf(relay)],
      cardOf: (managerId, messageId) => (managerId === 'mgr' && messageId === 'r1' ? relay : undefined),
    }));
    expect(list.items).toEqual([]);
  });
});

describe('a skipped card leaves the goal chat’s open cards', () => {
  it('filters a skipped card and keeps the rest', () => {
    const review = reviewAsk('r1', HEAD_A);
    const plain = plainAsk('p1');
    const filter = skippedCard('mgr', [{ key: messageSkipCard('mgr', review)!.key, at: ago(1), head: HEAD_A }]);
    expect(openGoalDecisions([review, plain], 'card', filter).map((message) => message.id)).toEqual(['p1']);
    expect(skippedCard('mgr', [])).toBeUndefined();
  });
});
