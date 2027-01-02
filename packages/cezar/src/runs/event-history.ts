import { createReadStream, type Stats } from 'node:fs';
import { open, stat, type FileHandle } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { z } from 'zod';

import {
  RUN_HISTORY_PAGE_ITEMS,
  type RunEvent,
  type RunHistoryContext,
  type RunHistoryEvent,
  type RunHistoryPage,
} from '@open-mercato/cezar-contract';

const READ_CHUNK_BYTES = 64 * 1024;
// Unscoped keys keep the short search; phases bound council starts.
const SESSION_START_SEARCH_BYTES = 1024 * 1024;
// 16 MiB fits the 11.5 MB reproducer but bounds missing phase metadata (spec #717).
const COUNCIL_START_SEARCH_MAX_BYTES = 16 * 1024 * 1024;
const MAX_CURSOR_BYTES = 2_048;

const pageCursorSchema = z.object({
  v: z.literal(1),
  kind: z.literal('page'),
  direction: z.enum(['older', 'newer']),
  fileSize: z.number().int().nonnegative(),
  boundarySeq: z.number().int().nonnegative(),
});

const liveCursorSchema = z.object({
  v: z.literal(1),
  kind: z.literal('live'),
  offset: z.number().int().nonnegative(),
  boundarySeq: z.number().int().nonnegative(),
});

export class HistoryCursorError extends Error {
  readonly status: 400 | 409;

  constructor(status: 400 | 409, message: string) {
    super(message);
    this.name = 'HistoryCursorError';
    this.status = status;
  }
}

/** One item's identity: concurrent council sessions share a step and restart their ids, so their
 *  `sessionKey` keeps them apart. */
function itemIdentity(event: { stepId?: unknown; sessionKey?: unknown }, id: string): string {
  const session = typeof event.sessionKey === 'string' ? `${event.sessionKey}:` : '';
  return `${typeof event.stepId === 'string' ? event.stepId : ''}:${session}${id}`;
}

function encodeCursor(value: z.infer<typeof pageCursorSchema> | z.infer<typeof liveCursorSchema>): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): unknown {
  if (cursor.length === 0 || cursor.length > MAX_CURSOR_BYTES) {
    throw new HistoryCursorError(400, 'invalid history cursor');
  }
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
  } catch {
    throw new HistoryCursorError(400, 'invalid history cursor');
  }
}

export function decodePageCursor(cursor: string): z.infer<typeof pageCursorSchema> {
  const parsed = pageCursorSchema.safeParse(decodeCursor(cursor));
  if (!parsed.success) throw new HistoryCursorError(400, 'invalid history cursor');
  return parsed.data;
}

export function decodeLiveCursor(cursor: string): z.infer<typeof liveCursorSchema> {
  const parsed = liveCursorSchema.safeParse(decodeCursor(cursor));
  if (!parsed.success) throw new HistoryCursorError(400, 'invalid live cursor');
  return parsed.data;
}

function parseLine(line: string): RunHistoryEvent | null {
  try {
    const value = JSON.parse(line) as Partial<RunHistoryEvent>;
    return typeof value.seq === 'number' && typeof value.type === 'string' && typeof value.ts === 'string'
      ? (value as RunHistoryEvent)
      : null;
  } catch {
    return null;
  }
}

/**
 * Split a chunk read from right to left without decoding the unfinished record at its left edge.
 * NDJSON separators are single-byte ASCII, so complete records can be decoded safely after the
 * first LF while the raw prefix waits for the preceding byte chunk.
 */
function completeReverseLines(chunk: Buffer, suffix: Buffer): { prefix: Buffer; lines: string[] } {
  const combined = suffix.length === 0 ? chunk : Buffer.concat([chunk, suffix]);
  const firstNewline = combined.indexOf(0x0a);
  if (firstNewline === -1) return { prefix: Buffer.from(combined), lines: [] };
  return {
    prefix: Buffer.from(combined.subarray(0, firstNewline)),
    lines: combined.subarray(firstNewline + 1).toString('utf8').split('\n'),
  };
}

interface CanonicalItem {
  key: string;
  firstSeq: number;
  lastSeq: number;
}

const STANDALONE_TYPES = new Set([
  'user-message',
  'note',
  'lifecycle',
  'error',
  'session.error',
  'image',
  'check-output',
  'ask.requested',
  'ask.closed',
  'provider-auth-required',
  'account-reconnected',
]);

function stringField(event: RunEvent, key: string): string | undefined {
  const value = event[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

const WHITESPACE = /\s/;
const LINE_TERMINATOR = /[\r\u2028\u2029]/;
const DONE_MARKER = 'CEZ:DONE';
const MONITORING_MARKER = 'CEZ:MONITORING';

/**
 * Normalizes any substring of `text` for v1/v2 text comparison without rescanning it (#2886):
 * trailing DONE, MONITORING and ASK markers cut, PR/ISSUE/TITLE lines dropped, whitespace removed.
 */
function indexText(text: string) {
  const n = text.length;
  const nonWs = new Int32Array(n + 1); // non-whitespace chars before x
  const nonWsAt: number[] = []; // position of the j-th non-whitespace char
  const contentEnd = new Int32Array(n + 1); // end of the last non-whitespace char before x, else 0
  const lineStart = new Int32Array(n + 1);
  const nextNewline = new Int32Array(n + 1);
  const nextTerminator = new Int32Array(n + 1);
  const digitsEnd = new Int32Array(n + 1);
  for (let x = 0; x < n; x += 1) {
    const solid = !WHITESPACE.test(text[x]!);
    if (solid) nonWsAt.push(x);
    nonWs[x + 1] = nonWsAt.length;
    contentEnd[x + 1] = solid ? x + 1 : contentEnd[x]!;
    lineStart[x + 1] = text[x] === '\n' ? x + 1 : lineStart[x]!;
  }
  nextNewline[n] = nextTerminator[n] = digitsEnd[n] = n;
  for (let x = n - 1; x >= 0; x -= 1) {
    const char = text[x]!;
    nextNewline[x] = char === '\n' ? x : nextNewline[x + 1]!;
    nextTerminator[x] = LINE_TERMINATOR.test(char) ? x : nextTerminator[x + 1]!;
    digitsEnd[x] = char >= '0' && char <= '9' ? digitsEnd[x + 1]! : x;
  }
  const solidText = text.replace(/\s+/g, '');
  const solidSlice = (from: number, to: number) => solidText.slice(nonWs[from], nonWs[to]);

  const onlyWhitespace = (from: number, to: number) => nonWs[from] === nonWs[to];
  const isMarkerLine = (from: number, to: number): boolean => {
    for (const prefix of ['CEZ:PR=', 'CEZ:ISSUE=']) {
      const value = from + prefix.length;
      if (value < to && text.startsWith(prefix, from)) {
        const end = Math.min(digitsEnd[value]!, to);
        return end > value && onlyWhitespace(end, to);
      }
    }
    const value = from + 'CEZ:TITLE='.length;
    if (value >= to || !text.startsWith('CEZ:TITLE=', from)) return false;
    const terminator = nextTerminator[value]!;
    return terminator >= to || (terminator > value && onlyWhitespace(terminator, to));
  };

  // Kept (non-marker) complete lines of the whole text, and how much is kept before each line.
  const keptBefore = new Int32Array(n + 1);
  const kept: string[] = [];
  let keptLength = 0;
  for (let from = 0; from < n;) {
    const to = nextNewline[from]!;
    if (to === n) break;
    if (!isMarkerLine(from, to)) {
      const line = solidSlice(from, to);
      kept.push(line);
      keptLength += line.length;
    }
    from = to + 1;
    keptBefore[from] = keptLength;
  }
  const keptText = kept.join('');

  // First `CEZ:ASK {` opener at or after x (n if none), with the position of its brace.
  const nextOpener = new Int32Array(n + 1).fill(n);
  const openerBrace = new Map<number, number>();
  for (const match of text.matchAll(/CEZ:ASK[ \t]+\{/g)) openerBrace.set(match.index, match.index + match[0].length - 1);
  if (openerBrace.size > 0) {
    for (let x = n - 1; x >= 0; x -= 1) nextOpener[x] = openerBrace.has(x) ? x : nextOpener[x + 1]!;
  }

  const cutTrailing = (from: number, to: number, marker: string): number => {
    const at = contentEnd[to]! - marker.length;
    return at >= from && text.startsWith(marker, at) ? Math.max(from, contentEnd[at]!) : to;
  };

  return {
    normalize(from: number, to: number): string {
      let end = cutTrailing(from, cutTrailing(from, to, DONE_MARKER), MONITORING_MARKER);
      const opener = nextOpener[from]!;
      if (opener < n) {
        const last = contentEnd[end]! - 1;
        if (last > openerBrace.get(opener)! && text[last] === '}') end = Math.max(from, contentEnd[opener]!);
      }
      const newline = nextNewline[from]!;
      if (newline >= end) return isMarkerLine(from, end) ? '' : solidSlice(from, end);
      const tail = lineStart[end]!;
      return (
        (isMarkerLine(from, newline) ? '' : solidSlice(from, newline)) +
        keptText.slice(keptBefore[newline + 1], keptBefore[tail]) +
        (isMarkerLine(tail, end) ? '' : solidSlice(tail, end))
      );
    },
    /** A lower bound on `normalize(from, end).length` for every `end >= to`. */
    minLength(from: number, to: number): number {
      const settled = nonWs[to]! - DONE_MARKER.length - MONITORING_MARKER.length;
      if (settled <= nonWs[from]!) return 0;
      const start = lineStart[Math.min(nonWsAt[settled]!, nextOpener[from]!)]!;
      const newline = nextNewline[from]!;
      return start > newline ? keptBefore[start]! - keptBefore[newline + 1]! : 0;
    },
  };
}

/** The v1 text deltas that no v2 message text covers, alone or joined with the deltas after it. */
function unmatchedV1Texts(v1Texts: readonly RunEvent[], v2Texts: readonly string[]): RunEvent[] {
  if (v1Texts.length === 0) return [];
  const normalizeWhole = (text: string) => indexText(text).normalize(0, text.length);
  const v2Normalized = new Set(v2Texts.map(normalizeWhole));
  v2Normalized.add(normalizeWhole(v2Texts.join('')));
  let longest = 0;
  for (const text of v2Normalized) longest = Math.max(longest, text.length);

  const texts = v1Texts.map((event) => stringField(event, 'text') ?? '');
  const index = indexText(texts.join(''));
  const offsets = [0];
  for (const text of texts) offsets.push(offsets.at(-1)! + text.length);

  const unmatched: RunEvent[] = [];
  for (let first = 0; first < texts.length;) {
    let matchedEnd = -1;
    for (let end = first; end < texts.length; end += 1) {
      if (v2Normalized.has(index.normalize(offsets[first]!, offsets[end + 1]!))) {
        matchedEnd = end;
        break;
      }
      if (index.minLength(offsets[first]!, offsets[end + 1]!) > longest) break;
    }
    if (matchedEnd >= 0) {
      first = matchedEnd + 1;
    } else {
      unmatched.push(v1Texts[first]!);
      first += 1;
    }
  }
  return unmatched;
}

/**
 * Classify the source events into the same protocol-level item units the cockpit renders.
 *
 * Projection always operates on complete collected turns. A v2-covered turn suppresses its v1
 * tool twins; lifecycle snapshots sharing a step/item identity collapse to one item.
 */
export function canonicalSessionItems(events: readonly RunEvent[]): CanonicalItem[] {
  const items = new Map<string, CanonicalItem>();
  let turn = 0;
  let turnHasV2 = false;
  const v1Tools: Array<{ key: string; call: RunEvent; result?: RunEvent }> = [];
  const v1ToolsById = new Map<unknown, (typeof v1Tools)[number]>();
  const v1Texts: RunEvent[] = [];
  const v2Texts: string[] = [];

  const upsert = (key: string, event: RunEvent) => {
    const existing = items.get(key);
    if (existing) {
      existing.firstSeq = Math.min(existing.firstSeq, event.seq);
      existing.lastSeq = Math.max(existing.lastSeq, event.seq);
    } else {
      items.set(key, { key, firstSeq: event.seq, lastSeq: event.seq });
    }
  };

  const flushTurn = () => {
    if (!turnHasV2) {
      for (const { key, call, result } of v1Tools) {
        upsert(key, call);
        if (result) upsert(key, result);
      }
      for (const event of v1Texts) upsert(`v1-text:${turn}:${event.seq}`, event);
    } else if (v2Texts.length > 0) {
      for (const event of unmatchedV1Texts(v1Texts, v2Texts)) upsert(`v1-text:${turn}:${event.seq}`, event);
    } else {
      for (const event of v1Texts) upsert(`v1-text:${turn}:${event.seq}`, event);
    }
    v1Tools.length = 0;
    v1ToolsById.clear();
    v1Texts.length = 0;
    v2Texts.length = 0;
    turnHasV2 = false;
  };

  for (const event of events) {
    if (event.type === 'user-message' || event.type === 'turn.started') {
      flushTurn();
      turn += 1;
    }
    if (event.type === 'item.started' || event.type === 'item.updated' || event.type === 'item.completed') {
      const raw = event.item;
      if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
        const id = (raw as { id?: unknown }).id;
        if (typeof id === 'string' && id !== '') {
          turnHasV2 = true;
          upsert(`v2:${itemIdentity(event, id)}`, event);
          const item = raw as { kind?: unknown; text?: unknown };
          if (item.kind === 'message' && typeof item.text === 'string') v2Texts.push(item.text);
        }
      }
      continue;
    }
    if (event.type === 'tool-call') {
      const id = stringField(event, 'id') ?? `seq:${event.seq}`;
      const tool = { key: `v1-tool:${turn}:${id}`, call: event };
      v1Tools.push(tool);
      if (!v1ToolsById.has(event.id)) v1ToolsById.set(event.id, tool);
      continue;
    }
    if (event.type === 'tool-result') {
      const id = stringField(event, 'toolCallId');
      const tool = id === undefined ? undefined : v1ToolsById.get(id);
      if (tool) tool.result = event;
      continue;
    }
    if (event.type === 'text') {
      v1Texts.push(event);
      continue;
    }
    if (event.type === 'step-end' && event.status === 'failed') {
      upsert(`standalone:${event.seq}`, event);
      continue;
    }
    if (STANDALONE_TYPES.has(event.type)) upsert(`standalone:${event.seq}`, event);
  }
  flushTurn();
  return [...items.values()].sort((a, b) => a.firstSeq - b.firstSeq);
}

const TURN_BOUNDARY_TYPES = new Set(['user-message', 'turn.started', 'turn.completed', 'session.ended', 'session.error']);

async function reverseEventsUntil(
  filePath: string,
  beforeSeq: number,
  wantedItems: number,
): Promise<{
  events: RunHistoryEvent[];
  fileSize: number;
  fileHighWater: number;
  reachedStart: boolean;
  bytesRead: number;
  endOffsets: Map<number, number>;
  canonical?: CanonicalItem[];
}> {
  const empty = { events: [], fileSize: 0, fileHighWater: 0, reachedStart: true, bytesRead: 0, endOffsets: new Map() };
  let handle: FileHandle;
  try {
    handle = await open(filePath, 'r');
  } catch {
    return empty;
  }
  // Size the opened descriptor, never the pathname (CodeQL js/file-system-race, #2005).
  let fileSize = 0;
  try {
    fileSize = (await handle.stat()).size;
  } catch {
    await handle.close();
    return empty;
  }
  if (fileSize === 0) {
    await handle.close();
    return { ...empty, fileSize };
  }
  let position = fileSize;
  let suffix: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  const reversed: RunHistoryEvent[] = [];
  const endOffsets = new Map<number, number>();
  let reachedStart = false;
  let totalBytesRead = 0;
  let fileHighWater = 0;
  let canonical: CanonicalItem[] | undefined;
  const sessionAnchors = new Set<string>();
  const sessionSteps = new Map<string, string>();
  const phaseAnchors = new Map<string, number>();
  let missingStarts: Set<string> | undefined;
  let startSearchBytes = 0;
  let sawTurnBoundary = false;
  try {
    while (position > 0) {
      const length = Math.min(READ_CHUNK_BYTES, position);
      position -= length;
      const buffer = Buffer.allocUnsafe(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      totalBytesRead += bytesRead;
      const split = completeReverseLines(buffer.subarray(0, bytesRead), suffix);
      suffix = split.prefix;
      const { lines } = split;
      let lineEnd = position + suffix.length + 1;
      const lineEnds = lines.map((line) => (lineEnd += Buffer.byteLength(line, 'utf8') + 1));
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const event = parseLine(lines[index]!);
        if (event) {
          fileHighWater = Math.max(fileHighWater, event.seq);
          if (event.seq < beforeSeq) {
            reversed.push(event);
            if (typeof event.sessionKey === 'string' && typeof event.stepId === 'string') {
              sessionSteps.set(event.sessionKey, event.stepId);
            }
            if (
              event.type === 'harness.phase.updated' && typeof event.stepId === 'string' &&
              typeof event.phase === 'object' && event.phase !== null &&
              (event.phase as { status?: unknown }).status === 'running'
            ) {
              phaseAnchors.set(event.stepId, event.seq);
              for (const key of missingStarts ?? []) {
                if (sessionSteps.get(key) === event.stepId) missingStarts!.delete(key);
              }
            }
            if (isSessionStart(event) && typeof event.sessionKey === 'string') {
              missingStarts?.delete(event.sessionKey);
              // Session anchors also close pre-launch notes; later turns cannot.
              if (event.type !== 'turn.started') sessionAnchors.add(event.sessionKey);
            }
            endOffsets.set(event.seq, lineEnds[index]!);
            sawTurnBoundary ||= TURN_BOUNDARY_TYPES.has(event.type);
          }
        }
      }
      if (missingStarts !== undefined) {
        canonical = undefined;
        const searched = totalBytesRead - startSearchBytes;
        if (searched >= SESSION_START_SEARCH_BYTES) {
          for (const key of missingStarts) {
            if (!sessionSteps.has(key)) missingStarts.delete(key);
          }
        }
        if (missingStarts.size === 0 || searched >= COUNCIL_START_SEARCH_MAX_BYTES) break;
        continue;
      }
      // The exit below needs a boundary in the window; folding before one is seen is wasted (#2886).
      if (!sawTurnBoundary) continue;
      const chronological = [...reversed].reverse();
      canonical = canonicalSessionItems(chronological);
      if (
        canonical.length >= wantedItems + 1 &&
        chronological.some((event) => event.type === 'user-message' || event.type === 'turn.started')
      ) {
        const page = pageEventSlice(chronological, canonical.slice(-wantedItems));
        missingStarts = sessionsWithoutStarts(page);
        for (const key of missingStarts) {
          const phaseSeq = phaseAnchors.get(sessionSteps.get(key) ?? '');
          const firstSeq = page.find((event) => event.sessionKey === key)!.seq;
          if (sessionAnchors.has(key) || (phaseSeq !== undefined && phaseSeq < firstSeq)) missingStarts.delete(key);
        }
        if (missingStarts.size === 0) break;
        startSearchBytes = totalBytesRead;
      }
    }
    if (position === 0) {
      reachedStart = true;
      const event = parseLine(suffix.toString('utf8'));
      if (event) {
        fileHighWater = Math.max(fileHighWater, event.seq);
        if (event.seq < beforeSeq) {
          reversed.push(event);
          endOffsets.set(event.seq, suffix.length + 1);
          canonical = undefined;
        }
      }
    }
  } finally {
    await handle.close();
  }
  return {
    events: reversed.reverse(),
    fileSize,
    fileHighWater,
    reachedStart,
    bytesRead: totalBytesRead,
    endOffsets,
    ...(canonical === undefined ? {} : { canonical }),
  };
}

async function readFileTail(filePath: string): Promise<{ fileSize: number; fileHighWater: number; bytesRead: number }> {
  let handle: FileHandle;
  try {
    handle = await open(filePath, 'r');
  } catch {
    return { fileSize: 0, fileHighWater: 0, bytesRead: 0 };
  }
  let fileSize = 0;
  try {
    fileSize = (await handle.stat()).size;
  } catch {
    await handle.close();
    return { fileSize: 0, fileHighWater: 0, bytesRead: 0 };
  }
  if (fileSize === 0) {
    await handle.close();
    return { fileSize, fileHighWater: 0, bytesRead: 0 };
  }
  let position = fileSize;
  let suffix: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let totalBytesRead = 0;
  try {
    while (position > 0) {
      const length = Math.min(READ_CHUNK_BYTES, position);
      position -= length;
      const buffer = Buffer.allocUnsafe(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      totalBytesRead += bytesRead;
      const split = completeReverseLines(buffer.subarray(0, bytesRead), suffix);
      suffix = split.prefix;
      const { lines } = split;
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const event = parseLine(lines[index]!);
        if (event) return { fileSize, fileHighWater: event.seq, bytesRead: totalBytesRead };
      }
    }
    return {
      fileSize,
      fileHighWater: parseLine(suffix.toString('utf8'))?.seq ?? 0,
      bytesRead: totalBytesRead,
    };
  } finally {
    await handle.close();
  }
}

async function forwardEventsUntil(
  filePath: string,
  afterSeq: number,
  wantedItems: number,
): Promise<{
  events: RunHistoryEvent[];
  reachedEnd: boolean;
  bytesRead: number;
  endOffsets: Map<number, number>;
  canonical?: CanonicalItem[];
}> {
  const events: RunHistoryEvent[] = [];
  const endOffsets = new Map<number, number>();
  let offset = 0;
  let canonical: CanonicalItem[] | undefined;
  let previousBoundary: RunHistoryEvent | undefined;
  const sessionStarts = new Map<string, RunHistoryEvent>();
  let reachedEnd = true;
  let input: ReturnType<typeof createReadStream> | undefined;
  try {
    input = createReadStream(filePath, { encoding: 'utf8' });
    const lines = createInterface({ input, crlfDelay: Infinity });
    for await (const line of lines) {
      offset += Buffer.byteLength(line, 'utf8') + 1;
      const event = parseLine(line);
      if (!event) continue;
      if (event.seq <= afterSeq) {
        if (event.type === 'user-message' || event.type === 'turn.started') previousBoundary = event;
        if (isSessionStart(event) && typeof event.sessionKey === 'string') sessionStarts.set(event.sessionKey, event);
        continue;
      }
      if (events.length === 0 && previousBoundary) events.push(previousBoundary);
      events.push(event);
      endOffsets.set(event.seq, offset);
      canonical = canonicalSessionItems(events);
      if (canonical.length >= wantedItems + 1) {
        reachedEnd = false;
        break;
      }
    }
  } catch {
    return { events: [], reachedEnd: true, bytesRead: 0, endOffsets: new Map() };
  } finally {
    input?.destroy();
  }
  return { events: withSessionStarts(events, [...sessionStarts.values()]), reachedEnd, bytesRead: input?.bytesRead ?? 0, endOffsets, ...(canonical === undefined ? {} : { canonical }) };
}

function isSessionStart(event: RunHistoryEvent): boolean {
  return event.type === 'session' || event.type === 'session.started' || event.type === 'turn.started';
}

function sessionsWithoutStarts(events: RunHistoryEvent[]): Set<string> {
  const sessions = new Set<string>();
  const seen = new Set<string>();
  // A later turn cannot anchor an earlier one.
  for (const event of events) {
    if (typeof event.sessionKey !== 'string' || seen.has(event.sessionKey)) continue;
    seen.add(event.sessionKey);
    if (!isSessionStart(event)) sessions.add(event.sessionKey);
  }
  return sessions;
}

function withSessionStarts(page: RunHistoryEvent[], earlier: RunHistoryEvent[]): RunHistoryEvent[] {
  const missing = sessionsWithoutStarts(page);
  const starts: RunHistoryEvent[] = [];
  // Every concurrent reviewer's key needs its own boundary.
  for (let index = earlier.length - 1; index >= 0 && missing.size > 0; index -= 1) {
    const event = earlier[index]!;
    if (isSessionStart(event) && typeof event.sessionKey === 'string' && missing.delete(event.sessionKey)) starts.push(event);
  }
  return starts.length === 0 ? page : [...starts, ...page].sort((a, b) => a.seq - b.seq);
}

function pageEventSlice(events: RunHistoryEvent[], selected: CanonicalItem[]): RunHistoryEvent[] {
  const firstSeq = selected[0]?.firstSeq;
  if (firstSeq === undefined) return [];
  const start = events.findIndex((event) => event.seq >= firstSeq);
  if (start < 0) return [];
  let boundary: RunHistoryEvent | undefined;
  for (let index = start - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.type === 'user-message' || event.type === 'turn.started') {
      boundary = event;
      break;
    }
  }
  const pageEvents = events.slice(start);
  return withSessionStarts(boundary === undefined ? pageEvents : [boundary, ...pageEvents], events.slice(0, start));
}

function forwardPageEventSlice(events: RunHistoryEvent[], selected: CanonicalItem[]): RunHistoryEvent[] {
  const lastSeq = selected.at(-1)?.lastSeq;
  if (lastSeq === undefined) return [];
  let end = events.length - 1;
  while (end >= 0 && events[end]!.seq > lastSeq) end -= 1;
  return events.slice(0, end + 1);
}

export interface HistoryReadInstrumentation {
  fileSize: number;
  bytesRead: number;
  retainedEvents: number;
}

export async function readRunHistoryPage(
  filePath: string,
  cursor?: string,
  onRead?: (instrumentation: HistoryReadInstrumentation) => void,
): Promise<RunHistoryPage> {
  const decoded = cursor === undefined ? undefined : decodePageCursor(cursor);
  const currentSize = await stat(filePath).then(({ size }) => size).catch(() => 0);
  if (decoded && decoded.fileSize > currentSize) {
    throw new HistoryCursorError(409, 'history cursor is no longer valid — reload the newest page');
  }
  const highWaterRead = await readFileTail(filePath);
  const forward = decoded?.direction === 'newer'
    ? await forwardEventsUntil(filePath, decoded.boundarySeq, RUN_HISTORY_PAGE_ITEMS)
    : undefined;
  const reverse = forward === undefined
    ? await reverseEventsUntil(
        filePath,
        decoded?.boundarySeq ?? Number.MAX_SAFE_INTEGER,
        RUN_HISTORY_PAGE_ITEMS,
      )
    : undefined;
  const scannedEvents = forward?.events ?? reverse?.events ?? [];
  const canonical = forward?.canonical ?? reverse?.canonical ?? canonicalSessionItems(scannedEvents);
  const selected = forward
    ? canonical.slice(0, RUN_HISTORY_PAGE_ITEMS)
    : canonical.slice(-RUN_HISTORY_PAGE_ITEMS);
  const hasOlder = forward
    ? decoded!.boundarySeq > 0
    : canonical.length > selected.length || !(reverse?.reachedStart ?? true);
  const hasNewer = forward
    ? canonical.length > selected.length || !forward.reachedEnd
    : decoded !== undefined && selected.length > 0;
  const events = forward
    ? forwardPageEventSlice(scannedEvents, selected)
    : pageEventSlice(scannedEvents, selected);
  const oldest = selected[0];
  const newest = selected.at(-1);
  // A page with newer pages after it covers only up to its last event (#2018): claiming the file
  // high-water let a client resume the live stream past events it never loaded.
  const pageEnd = hasNewer && newest ? events.at(-1) : undefined;
  const pageEndOffset = pageEnd === undefined
    ? undefined
    : (forward?.endOffsets ?? reverse?.endOffsets)?.get(pageEnd.seq);
  const bounded = pageEnd !== undefined && pageEndOffset !== undefined;
  const asOfSeq = bounded ? pageEnd.seq : highWaterRead.fileHighWater;
  const liveOffset = bounded ? Math.min(pageEndOffset, highWaterRead.fileSize) : highWaterRead.fileSize;
  onRead?.({
    fileSize: highWaterRead.fileSize,
    bytesRead: (reverse?.bytesRead ?? forward?.bytesRead ?? 0) + highWaterRead.bytesRead,
    retainedEvents: scannedEvents.length,
  });
  return {
    events,
    itemCount: selected.length,
    ...(hasOlder && oldest
      ? {
          olderCursor: encodeCursor({
            v: 1,
            kind: 'page',
            direction: 'older',
            fileSize: highWaterRead.fileSize,
            boundarySeq: oldest.firstSeq,
          }),
        }
      : {}),
    ...(hasNewer && newest
      ? {
          newerCursor: encodeCursor({
            v: 1,
            kind: 'page',
            direction: 'newer',
            fileSize: highWaterRead.fileSize,
            boundarySeq: newest.lastSeq,
          }),
        }
      : {}),
    liveCursor: encodeCursor({ v: 1, kind: 'live', offset: liveOffset, boundarySeq: asOfSeq }),
    asOfSeq,
    hasOlder,
  };
}

interface ContextItem {
  id: string;
  parentId?: string;
  turn: number;
  first: RunHistoryEvent;
  latest: RunHistoryEvent;
  status?: string;
}

const isSettledContextStatus = (status: string | undefined) =>
  status !== undefined && status !== 'pending' && status !== 'running';

interface ContextFold {
  latestPlan?: RunHistoryEvent;
  latestModelStart?: RunHistoryEvent;
  asOfSeq: number;
  turn: number;
  boundaries: RunHistoryEvent[];
  openSessionStarts: Map<string, RunHistoryEvent>;
  roots: Map<string, ContextItem>;
  children: Map<string, ContextItem>;
  rootsByTurn: Map<number, Set<string>>;
}

function createContextFold(): ContextFold {
  return { asOfSeq: 0, turn: 0, boundaries: [], openSessionStarts: new Map(), roots: new Map(), children: new Map(), rootsByTurn: new Map() };
}

function pruneSettledHistory(fold: ContextFold): void {
  const { roots, children, rootsByTurn, boundaries } = fold;
  const rootTurns = [...rootsByTurn.keys()].sort((a, b) => a - b);
  const latestRootTurn = rootTurns.at(-1);
  if (latestRootTurn === undefined) {
    // No fan-out bounds carry-over, so the only episode is the current turn. Without this a run
    // that never opens a subagent retains every turn boundary — and every orphan child — for as
    // long as the fold is cached, which is the process lifetime. Children are already absent from
    // the emitted context with no retained root, so only the boundary window is observable.
    let turnStart = -1;
    for (let index = boundaries.length - 1; index >= 0; index -= 1) {
      const boundary = boundaries[index];
      if (boundary === undefined) break;
      if (boundary.type === 'user-message' || boundary.type === 'turn.started') {
        turnStart = index;
        break;
      }
    }
    if (turnStart > 0) boundaries.splice(0, turnStart);
    children.clear();
    return;
  }
  let pruneThrough: number | undefined;
  for (let index = rootTurns.length - 2; index >= 0; index -= 1) {
    const candidate = rootTurns[index]!;
    const ids = rootsByTurn.get(candidate)!;
    if ([...ids].every((id) => isSettledContextStatus(roots.get(id)?.status))) {
      pruneThrough = candidate;
      break;
    }
  }
  const latestIds = rootsByTurn.get(latestRootTurn)!;
  if (
    fold.turn > latestRootTurn &&
    [...latestIds].every((id) => isSettledContextStatus(roots.get(id)?.status))
  ) {
    pruneThrough = latestRootTurn;
  }
  if (pruneThrough === undefined) return;
  for (const [candidateTurn, ids] of rootsByTurn) {
    if (candidateTurn > pruneThrough) continue;
    for (const id of ids) roots.delete(id);
    rootsByTurn.delete(candidateTurn);
  }
  const retainedRootIds = new Set([...roots.values()].map(({ id }) => id));
  for (const [key, item] of children) {
    if (item.parentId === undefined || !retainedRootIds.has(item.parentId)) children.delete(key);
  }
  const earliest = Math.min(...[...roots.values()].map(({ first }) => first.seq), Number.MAX_SAFE_INTEGER);
  const firstRetained = boundaries.findIndex(({ seq }) => seq >= earliest);
  if (firstRetained === -1) boundaries.length = 0;
  else if (firstRetained > 0) boundaries.splice(0, firstRetained);
}

function foldContextEvent(fold: ContextFold, event: RunHistoryEvent): void {
  fold.asOfSeq = Math.max(fold.asOfSeq, event.seq);
  // Queued messages prune turn boundaries while peer reviewers stay open.
  if (typeof event.sessionKey === 'string') {
    if (isSessionStart(event)) fold.openSessionStarts.set(event.sessionKey, event);
    else if (event.type === 'session.ended') fold.openSessionStarts.delete(event.sessionKey);
  }
  if (event.type === 'session.started' && stringField(event, 'model')?.trim()) {
    fold.latestModelStart = event;
    return;
  }
  if (event.type === 'plan.updated' || (event.type === 'tool-call' && stringField(event, 'tool') === 'TodoWrite')) {
    fold.latestPlan = event;
    return;
  }
  if (event.type === 'user-message' || event.type === 'turn.started') {
    fold.turn += 1;
    fold.boundaries.push(event);
    pruneSettledHistory(fold);
    return;
  }
  if (
    event.type === 'turn.completed' ||
    event.type === 'session.ended' ||
    event.type === 'session.error'
  ) {
    fold.boundaries.push(event);
    return;
  }
  if (event.type !== 'item.started' && event.type !== 'item.updated' && event.type !== 'item.completed') return;
  const raw = event.item;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return;
  const item = raw as {
    id?: unknown;
    kind?: unknown;
    toolKind?: unknown;
    parentItemId?: unknown;
    status?: unknown;
  };
  if (item.kind !== 'tool' || typeof item.id !== 'string' || item.id === '') return;
  const parentId = typeof item.parentItemId === 'string' ? item.parentItemId : undefined;
  const isRoot = item.toolKind === 'task' && parentId === undefined;
  if (!isRoot && parentId === undefined) return;
  const key = itemIdentity(event, item.id);
  const collection = isRoot ? fold.roots : fold.children;
  const existing = collection.get(key);
  const next: ContextItem = existing
    ? { ...existing, latest: event, status: typeof item.status === 'string' ? item.status : existing.status }
    : {
        id: item.id,
        ...(parentId === undefined ? {} : { parentId }),
        turn: fold.turn,
        first: event,
        latest: event,
        ...(typeof item.status === 'string' ? { status: item.status } : {}),
      };
  collection.set(key, next);
  if (isRoot && !existing) {
    const ids = fold.rootsByTurn.get(fold.turn);
    if (ids) ids.add(key);
    else fold.rootsByTurn.set(fold.turn, new Set([key]));
  }
  pruneSettledHistory(fold);
}

/** Idempotent on the fold, so a cached fold can keep folding appended lines after this ran. */
function finishContextFold(fold: ContextFold): RunHistoryContext {
  pruneSettledHistory(fold);
  const retainedRootIds = new Set([...fold.roots.values()].map(({ id }) => id));
  const relevantChildren = [...fold.children.values()].filter(
    ({ parentId }) => parentId !== undefined && retainedRootIds.has(parentId),
  );
  const contextEvents = new Map<number, RunHistoryEvent>();
  if (fold.latestPlan) contextEvents.set(fold.latestPlan.seq, fold.latestPlan);
  if (fold.latestModelStart) contextEvents.set(fold.latestModelStart.seq, fold.latestModelStart);
  for (const event of fold.boundaries) contextEvents.set(event.seq, event);
  for (const event of fold.openSessionStarts.values()) contextEvents.set(event.seq, event);
  for (const item of [...fold.roots.values(), ...relevantChildren]) {
    contextEvents.set(item.first.seq, item.first);
    contextEvents.set(item.latest.seq, item.latest);
  }
  return { contextEvents: [...contextEvents.values()].sort((a, b) => a.seq - b.seq), asOfSeq: fold.asOfSeq };
}

/**
 * Parse every complete line from `start` to EOF. `end` is the offset just past the last line that
 * was consumed, so a record still being appended is left for the next read instead of being lost.
 */
async function foldLinesFrom(
  filePath: string,
  start: number,
  onEvent: (event: RunHistoryEvent) => void,
): Promise<{ end: number; bytesRead: number }> {
  const input = createReadStream(filePath, { start });
  let carry: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let consumed = start;
  try {
    for await (const chunk of input as AsyncIterable<Buffer>) {
      const combined = carry.length === 0 ? chunk : Buffer.concat([carry, chunk]);
      let lineStart = 0;
      for (let newline = combined.indexOf(0x0a); newline !== -1; newline = combined.indexOf(0x0a, lineStart)) {
        const event = parseLine(combined.subarray(lineStart, newline).toString('utf8'));
        if (event) onEvent(event);
        consumed += newline + 1 - lineStart;
        lineStart = newline + 1;
      }
      carry = Buffer.from(combined.subarray(lineStart));
    }
  } finally {
    input.destroy();
  }
  if (carry.length > 0) {
    const event = parseLine(carry.toString('utf8'));
    if (event) {
      onEvent(event);
      consumed += carry.length;
    }
  }
  return { end: consumed, bytesRead: input.bytesRead };
}

const CONTEXT_CACHE_ENTRIES = 32;
const CONTEXT_PROBE_BYTES = 64;

interface ContextCacheEntry {
  ino: number;
  size: number;
  mtimeMs: number;
  end: number;
  probe: Buffer;
  fold: ContextFold;
  result: RunHistoryContext;
}

const contextCache = new Map<string, ContextCacheEntry>();
const contextReads = new Map<string, Promise<RunHistoryContext>>();

/** Test seam: the fold cache is module-global, so a suite asserting hits or eviction starts clean. */
export function __clearContextCacheForTests(): void {
  contextCache.clear();
  contextReads.clear();
}

async function readProbe(filePath: string, end: number): Promise<Buffer> {
  const length = Math.min(CONTEXT_PROBE_BYTES, end);
  if (length === 0) return Buffer.alloc(0);
  const handle = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, end - length);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function deriveCachedContext(
  filePath: string,
  onRead?: (instrumentation: HistoryReadInstrumentation) => void,
): Promise<RunHistoryContext> {
  let current: Stats;
  try {
    current = await stat(filePath);
  } catch {
    contextCache.delete(filePath);
    onRead?.({ fileSize: 0, bytesRead: 0, retainedEvents: 0 });
    return { contextEvents: [], asOfSeq: 0 };
  }
  const cached = contextCache.get(filePath);
  if (cached) {
    contextCache.delete(filePath);
    contextCache.set(filePath, cached);
  }
  if (cached && cached.ino === current.ino && cached.size === current.size && cached.mtimeMs === current.mtimeMs) {
    onRead?.({ fileSize: current.size, bytesRead: 0, retainedEvents: cached.result.contextEvents.length });
    return { ...cached.result, contextEvents: [...cached.result.contextEvents] };
  }
  try {
    let resumeProbeBytes = 0;
    let resumable = false;
    if (cached !== undefined && cached.ino === current.ino && current.size >= cached.end) {
      const probe = await readProbe(filePath, cached.end);
      resumeProbeBytes = probe.length;
      resumable = probe.equals(cached.probe);
    }
    const fold = resumable && cached !== undefined ? cached.fold : createContextFold();
    const start = resumable && cached !== undefined ? cached.end : 0;
    const { end, bytesRead } = await foldLinesFrom(filePath, start, (event) => foldContextEvent(fold, event));
    const result = finishContextFold(fold);
    // A line appended between the stat and the fold puts `end` past `size`: the next call misses the
    // cheap hit and resumes through the probe, which is still correct.
    const tailProbe = await readProbe(filePath, end);
    contextCache.set(filePath, {
      ino: current.ino,
      size: current.size,
      mtimeMs: current.mtimeMs,
      end,
      probe: tailProbe,
      fold,
      result,
    });
    while (contextCache.size > CONTEXT_CACHE_ENTRIES) {
      const oldest = contextCache.keys().next().value;
      if (oldest === undefined) break;
      contextCache.delete(oldest);
    }
    onRead?.({
      fileSize: current.size,
      bytesRead: bytesRead + resumeProbeBytes + tailProbe.length,
      retainedEvents: result.contextEvents.length,
    });
    return { ...result, contextEvents: [...result.contextEvents] };
  } catch {
    contextCache.delete(filePath);
    return { contextEvents: [], asOfSeq: 0 };
  }
}

/**
 * The latest Plan snapshot plus only the selector-equivalent agent episode. The forward fold is
 * kept per file and resumed from where it stopped, so reopening a task reads only what was
 * appended since; reads of one file are serialized because they share that fold.
 */
export function deriveRunContextEvents(
  filePath: string,
  onRead?: (instrumentation: HistoryReadInstrumentation) => void,
): Promise<RunHistoryContext> {
  const previous = contextReads.get(filePath);
  const next = (previous ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => deriveCachedContext(filePath, onRead));
  contextReads.set(filePath, next);
  next
    .finally(() => {
      if (contextReads.get(filePath) === next) contextReads.delete(filePath);
    })
    .catch(() => undefined);
  return next;
}

/** Every persisted event in file order, read incrementally so a long transcript never blocks the loop. */
export async function* streamRunEvents(filePath: string): AsyncGenerator<RunHistoryEvent> {
  let input: ReturnType<typeof createReadStream> | undefined;
  try {
    input = createReadStream(filePath, { encoding: 'utf8' });
    const lines = createInterface({ input, crlfDelay: Infinity });
    for await (const line of lines) {
      const event = parseLine(line);
      if (event) yield event;
    }
  } catch {
    return;
  } finally {
    input?.destroy();
  }
}

/**
 * The newest events past `afterSeq`, found by reading the file backwards in chunks so the cost is
 * the bytes returned, not the file size (#882). `truncated` reports a gap: the byte budget ran out
 * before reaching `afterSeq` (or the start of the file) and `firstSeq` is the oldest event kept.
 */
export async function readEventsTail(
  filePath: string,
  options: { afterSeq: number; maxBytes: number },
): Promise<{ events: RunHistoryEvent[]; truncated: boolean }> {
  const CHUNK = 256 * 1024;
  let handle;
  try {
    handle = await open(filePath, 'r');
  } catch {
    return { events: [], truncated: false };
  }
  try {
    const size = (await handle.stat()).size;
    let end = size;
    let carry = Buffer.alloc(0);
    const collected: RunHistoryEvent[] = [];
    let reachedBoundary = false;
    while (end > 0 && !reachedBoundary) {
      const start = Math.max(0, end - CHUNK);
      const chunk = Buffer.alloc(end - start);
      await handle.read(chunk, 0, chunk.length, start);
      end = start;
      let buf = Buffer.concat([chunk, carry]);
      const firstNl = start > 0 ? buf.indexOf(0x0a) : -1;
      if (start > 0) {
        if (firstNl === -1) { carry = buf; if (size - start > options.maxBytes) break; continue; }
        carry = buf.subarray(0, firstNl);
        buf = buf.subarray(firstNl + 1);
      } else carry = Buffer.alloc(0);
      const lines = buf.toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const event = lines[i] ? parseLine(lines[i]!) : null;
        if (!event) continue;
        if (event.seq <= options.afterSeq) { reachedBoundary = true; break; }
        collected.push(event);
      }
      if (size - end >= options.maxBytes) break;
    }
    const complete = reachedBoundary || end === 0 && carry.length === 0;
    collected.reverse();
    return { events: collected, truncated: !complete };
  } finally {
    await handle.close();
  }
}

export async function readEventsAfterLiveCursor(filePath: string, cursor: string): Promise<{
  events: RunHistoryEvent[];
  boundarySeq: number;
}> {
  const decoded = decodeLiveCursor(cursor);
  let fileSize = 0;
  try {
    fileSize = (await stat(filePath)).size;
  } catch {
    if (decoded.offset === 0) return { events: [], boundarySeq: decoded.boundarySeq };
    throw new HistoryCursorError(409, 'history cursor is no longer valid — reload the newest page');
  }
  if (decoded.offset > fileSize) {
    throw new HistoryCursorError(409, 'history cursor is no longer valid — reload the newest page');
  }
  if (decoded.offset === fileSize) return { events: [], boundarySeq: decoded.boundarySeq };
  const text = await new Promise<string>((resolve, reject) => {
    let value = '';
    const stream = createReadStream(filePath, { encoding: 'utf8', start: decoded.offset });
    stream.on('data', (chunk: string | Buffer) => {
      value += chunk.toString();
    });
    stream.on('end', () => resolve(value));
    stream.on('error', reject);
  });
  return {
    events: text.split('\n').map(parseLine).filter((event): event is RunHistoryEvent => event !== null),
    boundarySeq: decoded.boundarySeq,
  };
}

export async function validateLiveCursor(filePath: string, cursor: string): Promise<void> {
  const decoded = decodeLiveCursor(cursor);
  let fileSize = 0;
  try {
    fileSize = (await stat(filePath)).size;
  } catch {
    if (decoded.offset === 0) return;
    throw new HistoryCursorError(409, 'history cursor is no longer valid — reload the newest page');
  }
  if (decoded.offset > fileSize) {
    throw new HistoryCursorError(409, 'history cursor is no longer valid — reload the newest page');
  }
}
