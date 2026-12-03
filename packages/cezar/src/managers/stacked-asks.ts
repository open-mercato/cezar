import type { ManagerMessage } from '@open-mercato/cezar-contract';
import { splitAskMarkers } from '../core/ask.ts';

type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>;

/** A `CEZ:ASK` that opens a line: the only shape `splitAskMarkers` can turn into a card. */
const ASK_LINE = /(?:^|\n)[ \t]*CEZ:ASK[ \t]/;

/** Every card id a chat already shows as a real card. */
export function shownAskIds(messages: readonly ManagerMessage[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) if (message.kind === 'assistant' && message.ask?.id) ids.add(message.ask.id);
  return ids;
}

/**
 * A reply stored before stacked `CEZ:ASK` lines were split (ef864d840, PR 5700) still carries the
 * earlier lines in its text. Read with today's parser: each valid one leaves the text and rides as a
 * closed, read-only card, unless a card with its id is already shown. Display only; never persisted.
 */
export function withStackedAsks<T extends ManagerMessage>(message: T, shownIds: ReadonlySet<string>): T {
  if (message.kind !== 'assistant' || message.streaming || !ASK_LINE.test(message.text)) return message;
  const { text, results } = splitAskMarkers(message.text);
  const asks = results.flatMap((result) => (result.kind === 'valid' ? [result.request] : []));
  // Nothing valid: the line stays, for the cockpit's "View source" row.
  if (asks.length === 0) return message;
  const own = (message as Assistant).ask?.id;
  const stacked = asks
    .filter((ask) => !ask.id || (ask.id !== own && !shownIds.has(ask.id)))
    .map((ask) => ({
      ask,
      closed: { reason: 'expired' as const, at: message.at, detail: 'Asked in an older reply that never showed it as a card. Ask the manager again if it still matters.' },
    }));
  return { ...message, text, ...(stacked.length > 0 ? { stackedAsks: stacked } : {}) };
}

/** The anchor a recovered card renders under (`#decision-<it>`), as the cockpit names it. */
export function stackedAskAnchor(messageId: string, index: number): string {
  return `${messageId}-stacked-${index}`;
}

/**
 * `withStackedAsks` over a whole chat read. The same id recovered from several old replies is one
 * card: the newest; each older copy closes as replaced, linking to it.
 */
export function withStackedAsksAll<T extends ManagerMessage>(messages: readonly T[], shownIds = shownAskIds(messages)): T[] {
  const read = messages.map((message) => withStackedAsks(message, shownIds));
  const newest = new Map<string, string>();
  for (const message of read) {
    if (message.kind !== 'assistant') continue;
    message.stackedAsks?.forEach((card, index) => {
      if (card.ask.id) newest.set(card.ask.id, stackedAskAnchor(message.id, index));
    });
  }
  return read.map((message) => {
    if (message.kind !== 'assistant' || !message.stackedAsks) return message;
    const stackedAsks = message.stackedAsks.map((card, index) => {
      const latest = card.ask.id ? newest.get(card.ask.id) : undefined;
      return latest && latest !== stackedAskAnchor(message.id, index)
        ? { ...card, closed: { reason: 'replaced' as const, at: message.at, replacedBy: latest } }
        : card;
    });
    return { ...message, stackedAsks };
  });
}
