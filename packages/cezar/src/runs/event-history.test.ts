import { appendFileSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A hook that runs right after a path stat, to swap the file in the old stat-then-open window (#2005).
const afterPathStat = vi.hoisted(() => ({ run: undefined as undefined | (() => void), calls: 0 }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    stat: (async (...args: Parameters<typeof actual.stat>) => {
      const result = await actual.stat(...args);
      afterPathStat.calls += 1;
      if (afterPathStat.calls === 2) afterPathStat.run?.();
      return result;
    }) as typeof actual.stat,
  };
});

import type { RunEvent } from '@open-mercato/cezar-contract';
import {
  HistoryCursorError,
  __clearContextCacheForTests,
  canonicalSessionItems,
  deriveRunContextEvents,
  readEventsAfterLiveCursor,
  readEventsTail,
  readRunHistoryPage,
  streamRunEvents,
} from './event-history.ts';

const dirs: string[] = [];

function fixture(events: Array<Partial<RunEvent> & Pick<RunEvent, 'seq' | 'type'>>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cez-history-'));
  dirs.push(dir);
  const file = join(dir, 'run.ndjson');
  writeFileSync(
    file,
    events.map((event) => JSON.stringify({ ts: '2026-07-30T00:00:00.000Z', ...event })).join('\n') + '\n',
  );
  return file;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('large single-session runs (#2886)', () => {
  function singleSessionRun(deltas: number, finalMessage: boolean): string {
    const events: Array<Partial<RunEvent> & Pick<RunEvent, 'seq' | 'type'>> = [];
    const push = (event: Partial<RunEvent> & Pick<RunEvent, 'type'>) =>
      events.push({ ...event, seq: events.length + 1 } as RunEvent);
    for (let d = 0; d < deltas; d += 1) {
      if (d % 3 === 0) push({ type: 'item.started', item: { id: `reasoning-${d}`, kind: 'reasoning' } });
      push({ type: 'text', text: 'checking the current state   \n\tCEZ:DONE probe   \t'.repeat(20) + ` delta-${d}` });
      for (let t = 0; t < 4; t += 1) {
        push({ type: 'tool-call', id: `call-${d}-${t}`, args: 'x'.repeat(1400) });
        push({ type: 'tool-result', toolCallId: `call-${d}-${t}`, output: 'ok'.repeat(700) });
      }
    }
    if (finalMessage) push({ type: 'item.completed', item: { id: 'final', kind: 'message', text: 'matches no delta' } });
    return fixture(events);
  }

  // The unfixed reader needs ~10 s at 100 deltas and several times that here.
  it('reads the newest page of a ~1400-event run whose v2 message matches no delta in under 3 s', async () => {
    const file = singleSessionRun(150, true);
    const started = performance.now();
    const page = await readRunHistoryPage(file);
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(page.itemCount).toBe(100);
    expect(page.hasOlder).toBe(true);
  }, 240_000);

  it('does not refold a marker-less run after every chunk', async () => {
    const file = singleSessionRun(150, false);
    expect(statSync(file).size).toBeGreaterThan(20 * 64 * 1024);
    // Every per-chunk fold starts with a reversed copy of the window.
    const reverse = vi.spyOn(Array.prototype, 'reverse');
    try {
      await readRunHistoryPage(file);
      expect(reverse.mock.calls.length).toBeLessThan(5);
    } finally {
      reverse.mockRestore();
    }
  });

  // Expected values are the output of the pre-#2886 implementation.
  it.each<[string, string[], string[], number[]]>([
    ['a message split over deltas', ['Hel', 'lo wor', 'ld'], ['Hello world'], []],
    ['an unmatched delta before a match', ['noise', 'Hel', 'lo'], ['Hello'], [1]],
    ['deltas after the match', ['Hello', 'tail'], ['Hello'], [2]],
    ['two messages matched by their join', ['one t', 'wo'], ['one ', 'two'], []],
    ['a trailing DONE split over deltas', ['All good\n\nCEZ:', 'DONE\n'], ['All good'], []],
    ['a trailing MONITORING', ['Wait', 'ing\nCEZ:MONITORING'], ['Waiting'], []],
    ['a trailing ASK payload', ['Pick one\nCEZ:ASK {"a":', '{"b":1}}'], ['Pick one'], []],
    ['an unclosed ASK payload', ['Pick one\nCEZ:ASK {"a":'], ['Pick one'], [1]],
    ['marker lines split over deltas', ['Opened\nCEZ:PR=', '12\nCEZ:TITLE=fixing it\nMore'], ['Opened\nMore'], []],
    ['a marker-like line with a tail', ['CEZ:PR=12x'], ['other'], [1]],
    ['whitespace differences', ['a \n b', '\tc'], ['abc'], []],
    ['no delta matching', ['x', 'y', 'z'], ['something else'], [1, 2, 3]],
  ])('keeps the v1/v2 text dedup for %s', (_name, deltas, messages, unmatched) => {
    const events: RunEvent[] = [
      ...deltas.map((text, index) => ({ seq: index + 1, ts: 'x', type: 'text', text })),
      ...messages.map((text, index) => ({
        seq: 100 + index, ts: 'x', type: 'item.completed', item: { id: `m${index}`, kind: 'message', text },
      })),
    ];
    const kept = canonicalSessionItems(events).filter(({ key }) => key.startsWith('v1-text:'));
    expect(kept.map(({ firstSeq }) => firstSeq)).toEqual(unmatched);
  });
});

describe('canonicalSessionItems', () => {
  it('collapses v2 lifecycle snapshots and suppresses v1 tool twins in a mixed turn', () => {
    const events = [
      { seq: 1, ts: 'x', type: 'turn.started', turnId: 't1' },
      { seq: 2, ts: 'x', type: 'tool-call', id: 'tool-1', tool: 'Bash' },
      { seq: 3, ts: 'x', type: 'item.started', item: { kind: 'tool', id: 'tool-1' } },
      { seq: 4, ts: 'x', type: 'tool-result', toolCallId: 'tool-1' },
      { seq: 5, ts: 'x', type: 'item.completed', item: { kind: 'tool', id: 'tool-1' } },
      { seq: 6, ts: 'x', type: 'note', message: 'done' },
    ] satisfies RunEvent[];
    expect(canonicalSessionItems(events).map(({ key }) => key)).toEqual([
      'v2::tool-1',
      'standalone:6',
    ]);
  });

  // concurrent council sessions share a step and restart their item ids.
  it('keeps the same item id from two council sessions apart', () => {
    const item = (seq: number, sessionKey: string) => ({
      seq,
      ts: 'x',
      type: 'item.completed',
      stepId: 'review',
      sessionKey,
      item: { kind: 'message', id: 'item_1', role: 'assistant', text: `from ${sessionKey}` },
    });
    const events = [item(1, 'a'), item(2, 'b')] as RunEvent[];
    expect(canonicalSessionItems(events).map(({ key }) => key)).toEqual(['v2:review:a:item_1', 'v2:review:b:item_1']);
  });

  it('suppresses exact and fragmented v1 text twins using the reducer evidence', () => {
    const events = [
      { seq: 1, ts: 'x', type: 'turn.started', turnId: 't1' },
      {
        seq: 2,
        ts: 'x',
        type: 'item.completed',
        item: { kind: 'message', id: 'message-1', role: 'assistant', text: 'hello world' },
      },
      { seq: 3, ts: 'x', type: 'text', text: 'hello ' },
      { seq: 4, ts: 'x', type: 'text', text: 'world' },
      { seq: 5, ts: 'x', type: 'text', text: 'v1-only fallback' },
    ] satisfies RunEvent[];

    expect(canonicalSessionItems(events).map(({ key }) => key)).toEqual([
      'v2::message-1',
      'v1-text:1:5',
    ]);
  });
});

describe('readRunHistoryPage', () => {
  it('retains every council start across a reverse-read chunk boundary', async () => {
    const events: Array<Partial<RunEvent> & Pick<RunEvent, 'seq' | 'type'>> = [
      { seq: 1, type: 'turn.started', stepId: 'review', sessionKey: 'a', turnId: 'turn_1' },
      { seq: 2, type: 'note', message: 'x'.repeat(70_000) },
      { seq: 3, type: 'turn.started', stepId: 'review', sessionKey: 'b', turnId: 'turn_1' },
    ];
    for (let index = 0; index < 150; index += 1) events.push({
      seq: index + 4, type: 'item.completed', stepId: 'review', sessionKey: index % 2 === 0 ? 'a' : 'b',
      item: { kind: 'message', id: `answer-${index}`, role: 'assistant', text: 'Reviewing' },
    });
    const page = await readRunHistoryPage(fixture(events));
    expect(page.itemCount).toBe(100);
    expect(page.events.filter((event) => event.type === 'turn.started').map((event) => [event.seq, event.sessionKey])).toEqual([
      [1, 'a'], [3, 'b'],
    ]);
  });

  it('guard: prepends only the latest start for each council session present in the page', async () => {
    const events: Array<Partial<RunEvent> & Pick<RunEvent, 'seq' | 'type'>> = [
      { seq: 1, type: 'turn.started', sessionKey: 'unrelated', turnId: 'turn_1' },
      { seq: 2, type: 'turn.started', sessionKey: 'a', turnId: 'old' },
      { seq: 3, type: 'turn.started', sessionKey: 'a', turnId: 'new' },
      { seq: 4, type: 'turn.started', sessionKey: 'b', turnId: 'turn_1' },
    ];
    for (let index = 0; index < 150; index += 1) events.push({
      seq: index + 5, type: 'item.completed', sessionKey: 'b',
      item: { kind: 'message', id: `answer-${index}`, role: 'assistant', text: 'Reviewing' },
    });
    const page = await readRunHistoryPage(fixture(events));
    expect(page.events.filter((event) => event.type === 'turn.started').map((event) => event.seq)).toEqual([4]);
  });

  it('guard: retains a reviewer boundary when its next turn also starts inside the page', async () => {
    const events: Array<Partial<RunEvent> & Pick<RunEvent, 'seq' | 'type'>> = [
      { seq: 1, type: 'turn.started', sessionKey: 'a', turnId: 'first' },
      { seq: 2, type: 'turn.started', sessionKey: 'b', turnId: 'first' },
      ...Array.from({ length: 150 }, (_, index) => ({
        seq: index + 3, type: 'item.completed', sessionKey: index % 2 === 0 ? 'a' : 'b',
        item: { kind: 'message', id: `answer-${index}`, role: 'assistant', text: 'Reviewing' },
      })),
      { seq: 153, type: 'turn.started', sessionKey: 'a', turnId: 'next' },
      { seq: 154, type: 'item.completed', sessionKey: 'a', item: { kind: 'message', id: 'next-answer', role: 'assistant', text: 'More review' } },
    ];
    const page = await readRunHistoryPage(fixture(events));
    expect(page.events.filter((event) => event.type === 'turn.started').map((event) => event.seq)).toEqual([1, 2, 153]);
  });

  it.each([undefined, 'ordinary-step'])('guard: ordinary history pages keep their events and live cursor boundaries (stepId=%s)', async (stepId) => {
    const file = fixture([
      { seq: 1, type: 'turn.started', turnId: 'ordinary', ...(stepId === undefined ? {} : { stepId }) },
      ...Array.from({ length: 150 }, (_, index) => ({
        seq: index + 2, type: 'note', message: `note-${index}`, ...(stepId === undefined ? {} : { stepId }),
      })),
    ]);
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    const events = lines.map((line) => JSON.parse(line) as RunEvent);
    const size = statSync(file).size;
    const cursor = (kind: 'older' | 'newer') => Buffer.from(JSON.stringify({
      v: 1, kind: 'page', direction: kind, fileSize: size, boundarySeq: kind === 'older' ? 52 : 51,
    })).toString('base64url');
    const liveCursor = (boundarySeq: number) => Buffer.from(JSON.stringify({
      v: 1, kind: 'live', offset: Buffer.byteLength(lines.slice(0, boundarySeq).join('\n') + '\n'), boundarySeq,
    })).toString('base64url');
    const reads: number[] = [];
    const onRead = ({ bytesRead }: { bytesRead: number }) => reads.push(bytesRead);
    const newest = await readRunHistoryPage(file, undefined, onRead);
    const older = await readRunHistoryPage(file, newest.olderCursor, onRead);
    const forward = await readRunHistoryPage(file, older.newerCursor, onRead);
    const expectedNewest = {
      events: [events[0], ...events.slice(51)], itemCount: 100, olderCursor: cursor('older'), liveCursor: liveCursor(151), asOfSeq: 151, hasOlder: true,
    };
    expect(JSON.stringify(newest)).toBe(JSON.stringify(expectedNewest));
    expect(JSON.stringify(older)).toBe(JSON.stringify({
      events: events.slice(0, 51), itemCount: 50, newerCursor: cursor('newer'), liveCursor: liveCursor(51), asOfSeq: 51, hasOlder: false,
    }));
    expect(JSON.stringify(forward)).toBe(JSON.stringify(expectedNewest));
    expect(reads).toEqual([size * 2, size * 2, size * 2]);
  });

  it('returns exactly the newest 100 items and pages the older remainder', async () => {
    const events: Array<Partial<RunEvent> & Pick<RunEvent, 'seq' | 'type'>> = [
      { seq: 1, type: 'turn.started', turnId: 't1' },
    ];
    for (let seq = 2; seq <= 151; seq += 1) {
      events.push({
        seq,
        type: 'item.completed',
        item: { kind: 'message', id: `m-${seq}`, role: 'assistant', text: String(seq) },
      });
    }
    const file = fixture(events);
    const newest = await readRunHistoryPage(file);
    expect(newest.itemCount).toBe(100);
    expect(canonicalSessionItems(newest.events)).toHaveLength(100);
    expect(newest.events).toHaveLength(101);
    expect(newest.hasOlder).toBe(true);
    expect(newest.events.at(-1)?.seq).toBe(151);
    expect(newest.olderCursor).toBeTypeOf('string');

    const older = await readRunHistoryPage(file, newest.olderCursor);
    expect(older.itemCount).toBe(50);
    expect(canonicalSessionItems(older.events)).toHaveLength(50);
    expect(older.events).toHaveLength(51);
    expect(older.hasOlder).toBe(false);
    expect(older.events.at(-1)?.seq).toBe(51);
    expect(older.newerCursor).toBeTypeOf('string');
    expect(older.asOfSeq).toBe(51);

    const newer = await readRunHistoryPage(file, older.newerCursor);
    expect(newer.itemCount).toBe(100);
    expect(canonicalSessionItems(newer.events)).toHaveLength(100);
    expect(newer.events).toHaveLength(101);
    expect(newer.events.at(-1)?.seq).toBe(151);
    expect(newer.newerCursor).toBeUndefined();
  });

  it('walks both directions through a single turn larger than five pages', async () => {
    const events: Array<Partial<RunEvent> & Pick<RunEvent, 'seq' | 'type'>> = [
      { seq: 1, type: 'turn.started', turnId: 'large-turn' },
    ];
    for (let seq = 2; seq <= 651; seq += 1) {
      events.push({
        seq,
        type: 'item.completed',
        item: { kind: 'message', id: `m-${seq}`, role: 'assistant', text: String(seq) },
      });
    }
    const file = fixture(events);
    const newest = await readRunHistoryPage(file);
    const previous = await readRunHistoryPage(file, newest.olderCursor);
    const forward = await readRunHistoryPage(file, previous.newerCursor);
    expect(canonicalSessionItems(newest.events)).toHaveLength(100);
    expect(newest.events).toHaveLength(101);
    expect(previous).toMatchObject({ itemCount: 100, hasOlder: true });
    expect(canonicalSessionItems(previous.events)).toHaveLength(100);
    expect(previous.events).toHaveLength(101);
    expect(canonicalSessionItems(forward.events)).toHaveLength(100);
    expect(forward.events).toHaveLength(101);
    expect(forward.events.at(-1)?.seq).toBe(651);
  });

  it('bounds a non-newest page\'s live cursor to its own last event after the file grows (#2018)', async () => {
    const message = (seq: number) => ({
      seq,
      type: 'item.completed',
      item: { kind: 'message', id: `m-${seq}`, role: 'assistant', text: `${seq} ✓` },
    });
    const events: Array<Partial<RunEvent> & Pick<RunEvent, 'seq' | 'type'>> = [
      { seq: 1, type: 'turn.started', turnId: 't1' },
    ];
    for (let seq = 2; seq <= 251; seq += 1) events.push(message(seq));
    const file = fixture(events);
    const newest = await readRunHistoryPage(file);
    for (let seq = 252; seq <= 400; seq += 1) {
      appendFileSync(file, JSON.stringify({ ts: '2026-07-30T00:00:00.000Z', ...message(seq) }) + '\n');
    }

    // How TanStack refetches an infinite query: page 0 from its stored (older) cursor, then forward.
    const older = await readRunHistoryPage(file, newest.olderCursor);
    const forward = await readRunHistoryPage(file, older.newerCursor);
    for (const page of [older, forward]) {
      expect(page.newerCursor).toBeTypeOf('string');
      const lastSeq = page.events.at(-1)!.seq;
      expect(page.asOfSeq).toBe(lastSeq);
      const replay = await readEventsAfterLiveCursor(file, page.liveCursor);
      expect(replay.boundarySeq).toBe(lastSeq);
      expect(replay.events.map(({ seq }) => seq)).toEqual(
        Array.from({ length: 400 - lastSeq }, (_, index) => lastSeq + 1 + index),
      );
    }
    const latest = await readRunHistoryPage(file);
    expect(latest.newerCursor).toBeUndefined();
    expect(latest.asOfSeq).toBe(400);
    expect((await readEventsAfterLiveCursor(file, latest.liveCursor)).events).toEqual([]);
  });

  it('preserves UTF-8 when a multibyte code point crosses a reverse-read chunk boundary', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cez-history-utf8-'));
    dirs.push(dir);
    const file = join(dir, 'run.ndjson');
    const build = (padding: number) => {
      const text = `before 🧪${'x'.repeat(padding)}`;
      const content = [
        JSON.stringify({
          seq: 1,
          ts: '2026-07-30T00:00:00.000Z',
          type: 'item.completed',
          item: { kind: 'message', id: 'unicode', role: 'assistant', text },
        }),
        JSON.stringify({ seq: 2, ts: '2026-07-30T00:00:01.000Z', type: 'note', message: 'tail' }),
      ].join('\n') + '\n';
      return { content, text };
    };
    const base = build(0);
    const emojiOffset = Buffer.byteLength(base.content.slice(0, base.content.indexOf('🧪')));
    const padding = emojiOffset + 1 + 64 * 1024 - Buffer.byteLength(base.content);
    expect(padding).toBeGreaterThan(0);
    const { content, text } = build(padding);
    expect(Buffer.byteLength(content) - 64 * 1024).toBe(emojiOffset + 1);
    writeFileSync(file, content);

    const page = await readRunHistoryPage(file);
    const unicode = page.events.find(({ seq }) => seq === 1);
    expect((unicode?.item as { text?: string } | undefined)?.text).toBe(text);
  });

  it('degrades a missing transcript to an empty live page', async () => {
    const page = await readRunHistoryPage('/no/such/transcript.ndjson');
    expect(page).toMatchObject({ events: [], itemCount: 0, asOfSeq: 0, hasOlder: false });
    expect(page.liveCursor).toBeTypeOf('string');
  });

  it('rejects malformed cursors without touching a path from cursor data', async () => {
    await expect(readRunHistoryPage('/no/such/transcript.ndjson', 'not-json')).rejects.toMatchObject({
      name: 'HistoryCursorError',
      status: 400,
    });
  });

  it('reads only the bounded tail of a deterministic 50,000-item transcript', async () => {
    const events: Array<Partial<RunEvent> & Pick<RunEvent, 'seq' | 'type'>> = [];
    for (let index = 0; index < 50_000; index += 1) {
      const seq = index * 2 + 1;
      events.push({ seq, type: 'turn.started', turnId: `t-${index}` });
      events.push({
        seq: seq + 1,
        type: 'item.completed',
        item: { kind: 'message', id: `m-${index}`, role: 'assistant', text: `message ${index}` },
      });
    }
    const file = fixture(events);
    let measured: { fileSize: number; bytesRead: number; retainedEvents: number } | undefined;
    const result = await readRunHistoryPage(file, undefined, (value) => {
      measured = value;
    });
    expect(result.itemCount).toBe(100);
    expect(result.events.length).toBeLessThanOrEqual(202);
    expect(measured).toBeDefined();
    expect(measured!.fileSize).toBe(statSync(file).size);
    expect(measured!.bytesRead).toBeLessThan(measured!.fileSize / 10);
    expect(measured!.retainedEvents).toBeLessThan(1_000);
  });
});

describe('readRunHistoryPage — bounded council start search', () => {
  function implementation(): RunEvent[] {
    return Array.from({ length: 4_000 }, (_, index) => [
      { seq: index * 2 + 1, ts: 'x', type: 'turn.started', turnId: `implement-${index}` },
      {
        seq: index * 2 + 2, ts: 'x', type: 'item.completed',
        item: { kind: 'message', id: `implement-${index}`, role: 'assistant', text: 'x'.repeat(1024) },
      },
    ]).flat();
  }

  function council(afterSeq: number, preLaunchNotes = false): RunEvent[] {
    const events: RunEvent[] = [];
    const push = (event: Omit<RunEvent, 'seq' | 'ts'>) => events.push({ seq: afterSeq + events.length + 1, ts: 'x', ...event } as RunEvent);
    for (const sessionKey of ['a', 'b', 'c']) {
      if (preLaunchNotes) push({ type: 'note', sessionKey, message: 'Launching reviewer' });
      push({ type: 'session', sessionKey, sessionId: sessionKey });
      push({ type: 'session.started', sessionKey, sessionId: sessionKey });
      push({ type: 'turn.started', sessionKey, turnId: 'turn_1' });
    }
    for (let index = 0; index < 90; index += 1) push({
      type: 'item.completed', sessionKey: ['a', 'b', 'c'][index % 3],
      item: { kind: 'message', id: `answer-${index}`, role: 'assistant', text: 'Reviewing' },
    });
    return events;
  }

  it('bounds reads at real wire-order council starts after a long implement phase', async () => {
    const earlier = implementation();
    const reviewers = council(earlier.length);
    const reads: number[] = [];
    const page = await readRunHistoryPage(fixture([...earlier, ...reviewers]), undefined, ({ bytesRead }) => reads.push(bytesRead));

    expect(page.events).toEqual([...earlier.slice(-20), ...reviewers]);
    expect(page).toMatchObject({ itemCount: 100, hasOlder: true, asOfSeq: 8_099 });
    expect(reads).toEqual([2 * 64 * 1024]);
  });

  it('stops searching a scanned session anchor even when pre-launch notes precede it', async () => {
    const earlier = implementation();
    const reviewers = council(earlier.length, true);
    const reads: number[] = [];
    const page = await readRunHistoryPage(fixture([...earlier, ...reviewers]), undefined, ({ bytesRead }) => reads.push(bytesRead));

    expect(page.events).toEqual([...earlier.slice(-14), ...reviewers]);
    expect(page.itemCount).toBe(100);
    expect(reads).toEqual([2 * 64 * 1024]);
  });

  it.each([
    ['session', true], ['session.started', true], ['session', false], ['session.started', false],
  ] as const)('injects %s anchors in seq order in reverse and forward pages (before boundary=%s)', async (type, beforeBoundary) => {
    const events: RunEvent[] = [
      ...['a', 'b', 'c'].map((sessionKey, index) => ({ seq: index + (beforeBoundary ? 1 : 2), ts: 'x', type, sessionKey })),
      { seq: beforeBoundary ? 4 : 1, ts: 'x', type: 'turn.started', turnId: 'steering' },
      ...Array.from({ length: 250 }, (_, index) => ({
        seq: index + 5, ts: 'x', type: 'note', sessionKey: ['a', 'b', 'c'][index % 3], message: `Review ${index}`,
      })),
    ].sort((a, b) => a.seq - b.seq);
    const file = fixture(events);
    const newest = await readRunHistoryPage(file);
    const older = await readRunHistoryPage(file, newest.olderCursor);
    const forward = await readRunHistoryPage(file, older.newerCursor);

    for (const page of [newest, older, forward]) {
      expect(page.events.slice(0, 4).map(({ seq }) => seq)).toEqual([1, 2, 3, 4]);
      expect(page.itemCount).toBe(100);
    }
    expect(forward.events).toEqual(newest.events);
  });

  it('caps extension beyond the original page when reviewers fail before any start', async () => {
    const earlier = implementation();
    const failures: RunEvent[] = [];
    for (const sessionKey of ['a', 'b', 'c']) {
      for (const type of ['note', 'error', 'session.error', 'session.ended']) failures.push({
        seq: earlier.length + failures.length + 1, ts: 'x', type, sessionKey, message: 'Launch failed',
      });
    }
    const reads: number[] = [];
    const page = await readRunHistoryPage(fixture([...earlier, ...failures]), undefined, ({ bytesRead }) => reads.push(bytesRead));

    expect(page.events).toEqual([...earlier.slice(-182), ...failures]);
    expect(page).toMatchObject({ itemCount: 100, hasOlder: true, asOfSeq: 8_012 });
    expect(reads).toEqual([3 * 64 * 1024 + 1024 * 1024]);
  });

  it('guard: ordinary multi-chunk pages keep their events, cursors and exact read budget', async () => {
    const file = fixture(implementation());
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    const events = lines.map((line) => JSON.parse(line) as RunEvent);
    const size = statSync(file).size;
    const cursor = (direction: 'older' | 'newer', boundarySeq: number) => Buffer.from(JSON.stringify({
      v: 1, kind: 'page', direction, fileSize: size, boundarySeq,
    })).toString('base64url');
    const liveCursor = (boundarySeq: number) => Buffer.from(JSON.stringify({
      v: 1, kind: 'live', offset: Buffer.byteLength(lines.slice(0, boundarySeq).join('\n') + '\n'), boundarySeq,
    })).toString('base64url');
    const reads: number[] = [];
    const onRead = ({ bytesRead }: { bytesRead: number }) => reads.push(bytesRead);
    const newest = await readRunHistoryPage(file, undefined, onRead);
    const older = await readRunHistoryPage(file, newest.olderCursor, onRead);

    expect(JSON.stringify(newest)).toBe(JSON.stringify({
      events: events.slice(-200), itemCount: 100, olderCursor: cursor('older', 7_802), liveCursor: liveCursor(8_000), asOfSeq: 8_000, hasOlder: true,
    }));
    expect(JSON.stringify(older)).toBe(JSON.stringify({
      events: events.slice(-400, -199), itemCount: 100, olderCursor: cursor('older', 7_602), newerCursor: cursor('newer', 7_800), liveCursor: liveCursor(7_801), asOfSeq: 7_801, hasOlder: true,
    }));
    expect(reads).toEqual([3 * 64 * 1024, 5 * 64 * 1024]);
  });

  it('guard: council starts stay ordered before the boundary while paging in both directions', async () => {
    const events: RunEvent[] = [
      { seq: 1, ts: 'x', type: 'turn.started', sessionKey: 'a', turnId: 'turn_1' },
      { seq: 2, ts: 'x', type: 'turn.started', sessionKey: 'b', turnId: 'turn_1' },
      { seq: 3, ts: 'x', type: 'turn.started', sessionKey: 'c', turnId: 'turn_1' },
      { seq: 4, ts: 'x', type: 'turn.started', turnId: 'steering' },
      ...Array.from({ length: 250 }, (_, index) => ({
        seq: index + 5, ts: 'x', type: 'item.completed', sessionKey: ['a', 'b', 'c'][index % 3],
        item: { kind: 'message', id: `answer-${index}`, role: 'assistant', text: 'Reviewing' },
      })),
    ];
    const file = fixture(events);
    const newest = await readRunHistoryPage(file);
    const older = await readRunHistoryPage(file, newest.olderCursor);
    const forward = await readRunHistoryPage(file, older.newerCursor);
    for (const page of [newest, older, forward]) {
      expect(page.events.slice(0, 4).map(({ seq }) => seq)).toEqual([1, 2, 3, 4]);
      const seqs = page.events.map(({ seq }) => seq);
      expect(seqs).toEqual([...new Set(seqs)].sort((a, b) => a - b));
      expect(canonicalSessionItems(page.events)).toHaveLength(100);
    }
    expect(forward.events).toEqual(newest.events);
  });
});

describe('live cursor replay and compact context', () => {
  it('replays only persisted lines appended after the captured live cursor', async () => {
    const file = fixture([
      { seq: 1, type: 'turn.started', turnId: 't1' },
      { seq: 2, type: 'note', message: 'before' },
    ]);
    const page = await readRunHistoryPage(file);
    appendFileSync(file, JSON.stringify({ seq: 4, ts: 'x', type: 'note', message: 'after gap' }) + '\n');
    const replay = await readEventsAfterLiveCursor(file, page.liveCursor);
    expect(replay.boundarySeq).toBe(2);
    expect(replay.events.map(({ seq }) => seq)).toEqual([4]);
  });

  it('returns 409 when a valid live cursor points beyond a replaced transcript', async () => {
    const file = fixture([
      { seq: 1, type: 'note', message: 'long enough to capture an offset' },
    ]);
    const page = await readRunHistoryPage(file);
    writeFileSync(file, '');
    await expect(readEventsAfterLiveCursor(file, page.liveCursor)).rejects.toEqual(
      expect.objectContaining<Partial<HistoryCursorError>>({ status: 409 }),
    );
  });

  it('keeps the latest plan and selector-relevant task lifecycle in chronological order', async () => {
    const file = fixture([
      { seq: 1, type: 'plan.updated', entries: [{ content: 'old', status: 'pending' }] },
      { seq: 2, type: 'turn.started', turnId: 't1' },
      {
        seq: 3,
        type: 'item.started',
        item: { kind: 'tool', id: 'task-1', toolKind: 'task', status: 'running' },
      },
      { seq: 4, type: 'plan.updated', entries: [{ content: 'new', status: 'in_progress' }] },
      {
        seq: 5,
        type: 'item.updated',
        item: { kind: 'tool', id: 'child-1', parentItemId: 'task-1', status: 'running' },
      },
    ]);
    const context = await deriveRunContextEvents(file);
    expect(context.asOfSeq).toBe(5);
    expect(context.contextEvents.map(({ seq }) => seq)).toEqual([2, 3, 4, 5]);
  });

  it('keeps only the latest reported session model outside the visible transcript page', async () => {
    const events: Array<Partial<RunEvent> & Pick<RunEvent, 'seq' | 'type'>> = [
      { seq: 1, type: 'session.started', sessionId: 's1', backend: 'claude', model: 'claude-sonnet-5' },
      { seq: 2, type: 'session.started', sessionId: 's2', backend: 'claude', model: 'claude-opus-5' },
      { seq: 3, type: 'session.started', sessionId: 's3', backend: 'claude' },
      { seq: 4, type: 'turn.started', turnId: 't1' },
    ];
    for (let seq = 5; seq <= 105; seq += 1) {
      events.push({ seq, type: 'note', message: 'Progress' });
    }
    const file = fixture(events);
    const page = await readRunHistoryPage(file);
    expect(page.hasOlder).toBe(true);
    expect(page.events.some(({ seq }) => seq === 2)).toBe(false);

    const context = await deriveRunContextEvents(file);
    expect(context.contextEvents.filter(({ type }) => type === 'session.started')).toEqual([
      expect.objectContaining({ seq: 2, model: 'claude-opus-5' }),
    ]);
  });

  it('keeps an active root and its newest child after thousands of later context events', async () => {
    const events: Array<Partial<RunEvent> & Pick<RunEvent, 'seq' | 'type'>> = [
      { seq: 1, type: 'turn.started', turnId: 't1' },
      {
        seq: 2,
        type: 'item.started',
        item: { kind: 'tool', id: 'task-1', toolKind: 'task', status: 'running' },
      },
    ];
    for (let index = 0; index < 2_100; index += 1) {
      events.push({
        seq: 3 + index,
        type: 'item.updated',
        item: {
          kind: 'tool',
          id: 'child-1',
          parentItemId: 'task-1',
          status: 'running',
          title: `activity ${index}`,
        },
      });
    }
    const context = await deriveRunContextEvents(fixture(events));
    expect(context.contextEvents.some(({ seq }) => seq === 2)).toBe(true);
    expect(context.contextEvents.at(-1)?.seq).toBe(2_102);
    expect(context.contextEvents.length).toBeLessThan(10);
  });

  // #1202 — a skill is not a sub-agent episode. `Skill` answered to `toolKind: 'task'` until
  // then, so invoking one opened a root episode with no children under it and no fan-out behind
  // it, and the retention walk anchored on it as if it were live work.
  it('does not retain a skill as a root agent episode, but still retains a real task', async () => {
    const events = [
      { seq: 1, type: 'turn.started', turnId: 't1' },
      {
        seq: 2,
        type: 'item.completed',
        item: { kind: 'tool', id: 'skill-1', toolKind: 'skill', status: 'completed', title: 'Skill: om-auto-create-pr' },
      },
      {
        seq: 3,
        type: 'item.started',
        item: { kind: 'tool', id: 'task-1', toolKind: 'task', status: 'running', title: 'Task: one' },
      },
    ] satisfies Array<Partial<RunEvent> & Pick<RunEvent, 'seq' | 'type'>>;
    const context = await deriveRunContextEvents(fixture(events));
    const itemEvents = context.contextEvents.filter(({ type }) => type.startsWith('item.'));
    expect(itemEvents.map(({ seq }) => seq)).toEqual([3]);
  });

  it('preserves the current plan and lets a settled earlier fan-out bound carry-over', async () => {
    const events = [
      { seq: 1, type: 'turn.started', turnId: 't1' },
      { seq: 2, type: 'plan.updated', entries: [{ content: 'old', status: 'pending' }] },
      {
        seq: 3,
        type: 'item.started',
        item: { kind: 'tool', id: 'task-1', toolKind: 'task', status: 'running', title: 'Task: one' },
      },
      { seq: 4, type: 'user-message', text: 'steer' },
      { seq: 5, type: 'turn.started', turnId: 't2' },
      {
        seq: 6,
        type: 'item.started',
        item: { kind: 'tool', id: 'task-2', toolKind: 'task', status: 'running', title: 'Task: two' },
      },
      {
        seq: 7,
        type: 'item.updated',
        item: { kind: 'tool', id: 'task-1', toolKind: 'task', status: 'completed', title: 'Task: one' },
      },
      {
        seq: 8,
        type: 'item.completed',
        item: {
          kind: 'tool',
          id: 'child-2',
          parentItemId: 'task-2',
          status: 'completed',
          title: 'Read a file',
        },
      },
      { seq: 9, type: 'plan.updated', entries: [] },
    ] satisfies Array<Partial<RunEvent> & Pick<RunEvent, 'seq' | 'type'>>;
    const context = await deriveRunContextEvents(fixture(events));
    const itemEvents = context.contextEvents.filter(({ type }) => type.startsWith('item.'));
    expect(itemEvents.map(({ seq }) => seq)).toEqual([6, 8]);
    expect(context.contextEvents.at(-1)).toMatchObject({ seq: 9, type: 'plan.updated', entries: [] });
  });
});

describe('deriveRunContextEvents — per-file fold cache', () => {
  beforeEach(() => {
    __clearContextCacheForTests();
  });

  afterEach(() => {
    __clearContextCacheForTests();
  });

  function line(event: Partial<RunEvent> & Pick<RunEvent, 'seq' | 'type'>): string {
    return `${JSON.stringify({ ts: '2026-07-30T00:00:00.000Z', ...event })}\n`;
  }

  /** Two task fan-outs per turn with children, a plan, and turn boundaries — enough to prune. */
  function transcript(turns: number): string[] {
    const lines: string[] = [];
    let seq = 0;
    const push = (event: Omit<Partial<RunEvent>, 'seq'> & Pick<RunEvent, 'type'>) =>
      lines.push(line({ seq: ++seq, ...event }));
    for (let turn = 0; turn < turns; turn += 1) {
      push({ type: 'turn.started', turnId: `t${turn}` });
      for (const root of ['a', 'b']) {
        const id = `task-${turn}-${root}`;
        push({ type: 'item.started', item: { kind: 'tool', id, toolKind: 'task', status: 'running' } });
        push({ type: 'item.updated', item: { kind: 'tool', id: `${id}-c`, parentItemId: id, status: 'running' } });
        if (turn % 3 !== 2) push({ type: 'item.completed', item: { kind: 'tool', id, toolKind: 'task', status: 'completed' } });
      }
      push({ type: 'plan.updated', entries: [{ content: `step ${turn}`, status: 'in_progress' }] });
      push({ type: 'turn.completed' });
    }
    return lines;
  }

  function freshCopy(file: string, body: string): string {
    const copy = `${file}.fresh-${dirs.length}-${Math.random().toString(36).slice(2)}`;
    writeFileSync(copy, body);
    return copy;
  }

  it('reads nothing to reopen an unchanged transcript and only the appended bytes after growth', async () => {
    const lines = transcript(6);
    const file = fixture([]);
    writeFileSync(file, lines.slice(0, 20).join(''));
    const reads: number[] = [];
    const onRead = ({ bytesRead }: { bytesRead: number }) => reads.push(bytesRead);

    await deriveRunContextEvents(file, onRead);
    await deriveRunContextEvents(file, onRead);
    const appended = lines.slice(20).join('');
    appendFileSync(file, appended);
    const grown = await deriveRunContextEvents(file, onRead);

    const probe = 64;
    expect(reads).toEqual([
      Buffer.byteLength(lines.slice(0, 20).join('')) + probe,
      0,
      Buffer.byteLength(appended) + probe + probe,
    ]);
    expect(grown).toEqual(await deriveRunContextEvents(freshCopy(file, lines.join(''))));
  });

  it('matches a fresh derivation at every append point', async () => {
    const lines = transcript(4);
    const file = fixture([]);
    writeFileSync(file, '');
    for (let index = 0; index < lines.length; index += 1) {
      appendFileSync(file, lines[index]!);
      const incremental = await deriveRunContextEvents(file);
      expect(incremental).toEqual(await deriveRunContextEvents(freshCopy(file, lines.slice(0, index + 1).join(''))));
    }
  });

  it('folds a record that was still being written once its line completes', async () => {
    const lines = transcript(2);
    const last = lines.at(-1)!;
    const file = fixture([]);
    writeFileSync(file, lines.slice(0, -1).join('') + last.slice(0, 10));

    const partial = await deriveRunContextEvents(file);
    appendFileSync(file, last.slice(10));
    const complete = await deriveRunContextEvents(file);

    expect(partial.asOfSeq).toBe(lines.length - 1);
    expect(complete).toEqual(await deriveRunContextEvents(freshCopy(file, lines.join(''))));
  });

  it('re-derives from the start when the transcript was replaced rather than appended to', async () => {
    const file = fixture([]);
    const first = transcript(3);
    writeFileSync(file, first.join(''));
    await deriveRunContextEvents(file);

    const replacement = [line({ seq: 1, type: 'plan.updated', entries: [] }), ...transcript(5).slice(1)];
    writeFileSync(file, replacement.join(''));

    expect(await deriveRunContextEvents(file)).toEqual(
      await deriveRunContextEvents(freshCopy(file, replacement.join(''))),
    );
  });

  it('keeps concurrent reads of one growing file consistent', async () => {
    const lines = transcript(5);
    const file = fixture([]);
    writeFileSync(file, lines.slice(0, 8).join(''));
    await deriveRunContextEvents(file);
    appendFileSync(file, lines.slice(8).join(''));

    const [left, right] = await Promise.all([deriveRunContextEvents(file), deriveRunContextEvents(file)]);
    const expected = await deriveRunContextEvents(freshCopy(file, lines.join('')));
    expect(left).toEqual(expected);
    expect(right).toEqual(expected);
  });

  it('hands every caller its own context, so one caller cannot edit what the next one reads', async () => {
    const file = fixture([]);
    writeFileSync(file, transcript(3).join(''));
    const first = await deriveRunContextEvents(file);
    const expected = structuredClone(first);
    first.contextEvents.length = 0;

    const second = await deriveRunContextEvents(file);
    expect(second).toEqual(expected);
    second.contextEvents.reverse();
    expect(await deriveRunContextEvents(file)).toEqual(expected);
  });

  it('degrades a transcript deleted after it was cached to an empty context', async () => {
    const file = fixture([]);
    writeFileSync(file, transcript(2).join(''));
    await deriveRunContextEvents(file);
    rmSync(file);

    expect(await deriveRunContextEvents(file)).toEqual({ contextEvents: [], asOfSeq: 0 });
  });

  it('bounds a run with no task fan-out to its current turn', async () => {
    const lines: string[] = [];
    let seq = 0;
    const push = (event: Omit<Partial<RunEvent>, 'seq'> & Pick<RunEvent, 'type'>) =>
      lines.push(line({ seq: ++seq, ...event }));
    for (let turn = 0; turn < 50; turn += 1) {
      push({ type: 'turn.started', turnId: `t${turn}` });
      push({ type: 'item.completed', item: { kind: 'message', id: `m${turn}`, role: 'assistant', text: String(turn) } });
      push({ type: 'turn.completed' });
    }
    const file = fixture([]);
    writeFileSync(file, lines.join(''));

    const context = await deriveRunContextEvents(file);

    expect(context.contextEvents.length).toBeLessThanOrEqual(2);
    expect(context.contextEvents.some(({ seq: eventSeq }) => eventSeq === 1)).toBe(false);
    expect(context.contextEvents.at(-1)?.seq).toBe(150);
    expect(context).toEqual(await deriveRunContextEvents(freshCopy(file, lines.join(''))));
  });

  it('keeps the cache at its LRU bound and re-reads a transcript it evicted', async () => {
    const files: string[] = [];
    for (let index = 0; index < 33; index += 1) {
      const file = fixture([]);
      writeFileSync(file, transcript(2).join(''));
      files.push(file);
    }
    for (const file of files) await deriveRunContextEvents(file);

    const reads: number[] = [];
    await deriveRunContextEvents(files[0]!, ({ bytesRead }) => reads.push(bytesRead));
    await deriveRunContextEvents(files[32]!, ({ bytesRead }) => reads.push(bytesRead));

    expect(reads[0]).toBeGreaterThan(0);
    expect(reads[1]).toBe(0);
  });
});

describe('streamRunEvents', () => {
  it('yields every parseable line in file order and skips malformed ones', async () => {
    const file = fixture([
      { seq: 1, type: 'note', message: 'one' },
      { seq: 2, type: 'note', message: 'two' },
    ]);
    appendFileSync(file, 'not json\n{"seq":3,"type":"note","ts":"x"}');
    const seqs: number[] = [];
    for await (const event of streamRunEvents(file)) seqs.push(event.seq);
    expect(seqs).toEqual([1, 2, 3]);
  });

  it('yields nothing for a missing transcript', async () => {
    const seqs: number[] = [];
    for await (const event of streamRunEvents(join(tmpdir(), 'cez-missing-transcript.ndjson'))) seqs.push(event.seq);
    expect(seqs).toEqual([]);
  });
});

describe('readEventsTail', () => {
  const big = (seq: number) => ({ seq, type: 'note' as const, message: 'm'.repeat(2_000) });
  const events = Array.from({ length: 600 }, (_, i) => big(i + 1)); // ~1.2 MB, spans several chunks

  it('returns everything past afterSeq and no gap when the file is small enough', async () => {
    const file = fixture(events);
    const tail = await readEventsTail(file, { afterSeq: 0, maxBytes: 10_000_000 });
    expect(tail.truncated).toBe(false);
    expect(tail.events.map((e) => e.seq)).toEqual(events.map((e) => e.seq));
  });

  it('resumes after afterSeq reading only the newest bytes', async () => {
    const file = fixture(events);
    const tail = await readEventsTail(file, { afterSeq: 597, maxBytes: 10_000_000 });
    expect(tail).toEqual({ events: [expect.objectContaining({ seq: 598 }), expect.objectContaining({ seq: 599 }), expect.objectContaining({ seq: 600 })], truncated: false });
  });

  it('keeps the newest events and reports a gap once the byte budget is spent', async () => {
    const file = fixture(events);
    const tail = await readEventsTail(file, { afterSeq: 0, maxBytes: 300_000 });
    expect(tail.truncated).toBe(true);
    const seqs = tail.events.map((e) => e.seq);
    expect(seqs.at(-1)).toBe(600);
    expect(seqs[0]).toBeGreaterThan(300);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => seqs[0]! + i));
  });

  it('is empty and complete for a missing transcript', async () => {
    expect(await readEventsTail(join(tmpdir(), 'cez-missing-tail.ndjson'), { afterSeq: 0, maxBytes: 10 })).toEqual({ events: [], truncated: false });
  });
});

describe('history reads size the opened file (#2005)', () => {
  it('keeps size and content on one file when the path is replaced mid-read', async () => {
    const events = Array.from({ length: 20 }, (_, i) => ({ seq: i + 1, type: 'text' as const, text: `line ${i + 1}` }));
    const file = fixture(events);
    const replacement = fixture([{ seq: 1, type: 'text', text: 'other' }]);
    afterPathStat.calls = 0;
    afterPathStat.run = () => renameSync(replacement, file);
    try {
      const page = await readRunHistoryPage(file);
      expect(page.events.map((event) => event.seq)).toEqual(events.map((event) => event.seq));
    } finally {
      afterPathStat.run = undefined;
    }
  });

  it('returns an empty page for a missing file', async () => {
    const page = await readRunHistoryPage(join(tmpdir(), 'cez-history-missing', 'run.ndjson'));
    expect(page.events).toEqual([]);
  });
});
