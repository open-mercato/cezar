import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ForYouActionLine, QuestionItem } from '@open-mercato/cezar-contract';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildForYou } from './for-you.ts';
import { answerDecision, compareForYouHistory, foldForYouHistory, forYouActionLine, ForYouActionLog, pageForYouHistory, type ForYouHistoryContext } from './for-you-history.ts';

const context = { itemKey: 'q1', title: 'When should the first welcome email go out?', workspace: { id: 'w1', name: 'Juno' }, goal: { id: 'g1', title: 'Welcome email series' }, sourceMessageId: 'm-q' };
const at = '2026-01-01T10:00:00.000Z';
const now = new Date('2026-01-01T12:00:00.000Z');
const quiet: ForYouHistoryContext = { tasks: () => [], replyAfter: () => undefined, managerName: () => 'Juno' };

describe('foldForYouHistory', () => {
  it('keeps an answer changeable until the manager replies, then settles it with the reply as an outcome', () => {
    const ask = forYouActionLine(context, 'ask', { question: context.title, options: ['After 1 hour', 'After 1 day'], chosen: 'After 1 day', text: 'After 1 day' }, at);
    expect(foldForYouHistory([ask], quiet, now).entries[0]!.change).toEqual({ changeable: true, why: 'Until Juno reads it', next: 'reopen' });

    const replied: ForYouHistoryContext = { ...quiet, replyAfter: () => ({ id: 'm-r', at: '2026-01-01T10:05:00.000Z', text: 'Got it, one day.\nStarting now.' }) };
    const folded = foldForYouHistory([ask], replied, now);
    expect(folded.entries[0]!.change).toEqual({ changeable: false, why: 'Juno read it', next: 'follow-up' });
    expect(folded.entries[0]!.outcomes).toEqual([expect.objectContaining({ type: 'message', ref: 'm-r', label: 'Got it, one day.' })]);
    // Observed once: the next read finds the same lines already in the log.
    expect(folded.observed.map((line) => line.type)).toEqual(['outcome', 'closed']);
    const again = foldForYouHistory([ask, ...folded.observed], replied, now);
    expect(again.observed).toEqual([]);
    expect(again.entries[0]!.outcomes).toHaveLength(1);
  });

  it('folds a reopen and a changed answer into the first one, newest first', () => {
    const ask = forYouActionLine(context, 'ask', { question: context.title, text: 'After 1 day' }, at);
    const reopen = forYouActionLine(context, 'reopen', {}, '2026-01-01T10:01:00.000Z', { replaces: ask.id });
    expect(foldForYouHistory([ask, reopen], quiet, now).entries).toEqual([expect.objectContaining({ id: ask.id, reopened: true, change: { changeable: true, why: 'Back in For you', next: 'keep' } })]);

    const changed = forYouActionLine(context, 'ask', { question: context.title, text: 'After 3 hours' }, '2026-01-01T10:02:00.000Z', { replaces: ask.id });
    const entries = foldForYouHistory([ask, reopen, changed], quiet, now).entries;
    expect(entries.map((entry) => [entry.id, entry.change.changeable, entry.reopened ?? false])).toEqual([[changed.id, true, false], [ask.id, false, false]]);
    expect(entries[1]!.change.why).toBe('You changed it');
  });

  it('never offers to undo a merge or a posted review, and offers the honest next step', () => {
    const merge = forYouActionLine({ ...context, itemKey: 'a1', title: 'Merge #412' }, 'approve', { decision: 'approve' }, at);
    const posted = forYouActionLine({ ...context, itemKey: 'p1', title: 'Review #87' }, 'publish', { review: { state: 'comment', posted: [], skipped: [] } }, at);
    const changes = foldForYouHistory([merge, posted], quiet, now).entries.map((entry) => entry.change);
    expect(changes).toEqual([
      { changeable: false, why: 'Approved; it went ahead', next: 'revert-request' },
      { changeable: false, why: 'Posted on GitHub', next: 'follow-up' },
    ]);
  });

  it('links a follow-up task started by the message the action sent', () => {
    const ask = forYouActionLine(context, 'ask', { text: 'After 1 day', messageId: 'm-answer' }, at);
    const tasks: ForYouHistoryContext['tasks'] = () => [{
      projectId: 'p1', runId: 'r-next', linkedAt: at, title: 'Send the welcome email after a day', status: 'running', taskState: 'in_progress',
      workflow: 'quick-task', lastActivityAt: '2026-01-01T10:10:00.000Z', createdAt: '2026-01-01T10:09:00.000Z', fromMessageIds: ['m-answer'],
    }];
    expect(foldForYouHistory([ask], { ...quiet, tasks }, now).entries[0]!.outcomes).toEqual([
      expect.objectContaining({ type: 'task', ref: 'r-next', state: 'started', label: 'Send the welcome email after a day' }),
    ]);
  });
});

describe('answerDecision', () => {
  const card = (preview?: QuestionItem['preview']): QuestionItem => ({
    key: 'm:w1:m-q:g1', source: { kind: 'manager', managerId: 'w1', name: 'Juno' }, askedAt: at, older: false,
    questions: [{ header: 'Timing', question: context.title, multiSelect: false, options: [{ label: 'After 1 hour' }, { label: 'After 1 day' }] }],
    ...(preview ? { preview } : {}),
  } as QuestionItem);

  it('keeps the question, its options and the chosen chip, or the user\'s own words', () => {
    expect(answerDecision('After 1 day', card())).toEqual({ kind: 'ask', decision: { question: context.title, options: ['After 1 hour', 'After 1 day'], chosen: 'After 1 day', text: 'After 1 day' } });
    expect(answerDecision('After 3 hours, never at night', card()).decision.chosen).toBeUndefined();
  });

  it('records a published review verbatim: state, body, posted and skipped comments, with edits applied', () => {
    const preview = { kind: 'review' as const, body: 'Two things before merging.', prUrl: 'https://github.com/acme/shop/pull/87',
      items: [{ id: 'c1', file: 'src/export.ts', line: 12, body: 'Stream the rows.' }, { id: 'c2', body: 'Nit: rename.' }] };
    const answer = 'Review #87: Post selected\nPost items: c1 · skip: c2 · state: request-changes · body: keep\nReview draft edits: [{"id":"c1","body":"Stream the rows instead."}]';
    expect(answerDecision(answer, card(preview))).toEqual({
      kind: 'publish',
      decision: { review: {
        state: 'request-changes', body: 'Two things before merging.', prUrl: 'https://github.com/acme/shop/pull/87',
        posted: [{ id: 'c1', file: 'src/export.ts', line: 12, body: 'Stream the rows instead.' }],
        skipped: [{ id: 'c2', body: 'Nit: rename.' }],
      } },
    });
    expect(answerDecision('Review #87: Don’t post. Publish nothing; keep the drafts local.', card(preview)).kind).toBe('nopost');
  });
});

describe('ForYouActionLog', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cezar-for-you-log-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('appends per workspace, skips corrupt lines, and drops what is past 90 days on the first append', () => {
    const log = new ForYouActionLog(() => dir);
    const old = forYouActionLine(context, 'ask', { text: 'Old' }, '2025-09-01T10:00:00.000Z');
    mkdirSync(join(dir, 'w1'), { recursive: true });
    appendFileSync(join(dir, 'w1', 'for-you-actions.ndjson'), `${JSON.stringify(old)}\n{torn\n`);
    const fresh = forYouActionLine(context, 'ask', { text: 'New' }, at);
    log.append('w1', [fresh], now);
    expect(log.read('w1', now).map((line) => (line as Extract<ForYouActionLine, { type: 'action' }>).id)).toEqual([fresh.id]);
    expect(readFileSync(join(dir, 'w1', 'for-you-actions.ndjson'), 'utf8')).not.toContain('Old');
    expect(log.readAll(now).map((entry) => [entry.workspaceId, entry.lines.length])).toEqual([[undefined, 0], ['w1', 1]]);
  });
});

describe('buildForYou with a reopened answer', () => {
  it('puts it back as an ask with its options and where it came from', () => {
    const ask = forYouActionLine(context, 'ask', { question: context.title, options: ['After 1 hour', 'After 1 day'], chosen: 'After 1 day', text: 'After 1 day' }, at);
    const reopen = forYouActionLine(context, 'reopen', {}, '2026-01-01T10:01:00.000Z', { replaces: ask.id });
    const history = foldForYouHistory([ask, reopen], quiet, now).entries;
    const out = buildForYou({ attention: { items: [] }, goals: [], managers: [{ id: 'w1', name: 'Juno' }], since: at, history, now });
    expect(out.items).toEqual([expect.objectContaining({
      key: `reopen:${ask.id}`, kind: 'ask', title: context.title, options: ['After 1 hour', 'After 1 day'],
      reopenedFrom: { actionId: ask.id, at, what: 'Answered “After 1 day”', reopenedAt: '2026-01-01T10:01:00.000Z' }, goal: { id: 'g1', title: 'Welcome email series' },
    })]);
    expect(out.history).toEqual({ today: 1, changeable: 0 });
  });
});

describe('pageForYouHistory (#2924 review)', () => {
  // 60 entries, the 48th–55th logged in the same millisecond: they straddle the 50-entry page boundary.
  const entries = Array.from({ length: 60 }, (_, index) => ({
    id: `act_${String(index).padStart(3, '0')}`,
    at: index >= 48 && index < 56 ? '2026-01-01T09:00:00.000Z' : new Date(Date.UTC(2026, 0, 1, 10) - index * 60_000).toISOString(),
  })).sort(compareForYouHistory);

  it('pages through entries that share a timestamp across the boundary, each once', () => {
    const first = pageForYouHistory(entries, undefined, 50);
    expect(first.page).toHaveLength(50);
    expect(first.nextCursor).toBe(`${first.page[49]!.at}|${first.page[49]!.id}`);
    const second = pageForYouHistory(entries, first.nextCursor, 50);
    expect(second.nextCursor).toBeUndefined();
    const seen = [...first.page, ...second.page].map((entry) => entry.id);
    expect(seen).toHaveLength(60);
    expect(new Set(seen).size).toBe(60);
  });

  it('a bare timestamp cursor still pages by time', () => {
    expect(pageForYouHistory(entries, '2026-01-01T09:00:00.000Z', 50).page.every((entry) => entry.at < '2026-01-01T09:00:00.000Z')).toBe(true);
  });
});
