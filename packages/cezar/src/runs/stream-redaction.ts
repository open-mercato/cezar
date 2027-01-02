import { createHash, type Hash } from 'node:crypto';
import { CredentialPublication, REDACTED, secretPrefixLength, secretRedactionSpans } from '../core/secret-redaction.ts';
import type { UiItemDeltaEvent } from '../core/ui-events.ts';

type WireEvent = { type: string; stepId?: string; sessionKey?: string; itemId?: unknown; field?: unknown; delta?: unknown; item?: unknown };
type DeltaField = UiItemDeltaEvent['field'];
type Secrets = readonly string[] | CredentialPublication;
type Context = { itemId: string; field: DeltaField; stepId?: string; sessionKey?: string };
type Position = { length: number; hash: Hash };
type ResultPosition = Context & { before?: Position; through: Position };
type Pending = Context & {
  itemPosition: Position;
  resultPosition?: Position;
  text: string;
  safeTail: string;
  coveredPrefix: number;
  fullyMasked: boolean;
  secrets: Secrets;
};
type Delta = UiItemDeltaEvent & { stepId?: string; sessionKey?: string };

function isDeltaField(field: unknown): field is DeltaField {
  return field === 'text' || field === 'reasoning' || field === 'output';
}

function itemField(item: Record<string, unknown>): DeltaField {
  return item.kind === 'tool' ? 'output' : item.kind === 'reasoning' ? 'reasoning' : 'text';
}

function observe(text: string, previous?: Position): Position {
  const hash = previous?.hash.copy() ?? createHash('sha256');
  // Hash the same code units even when deltas split a surrogate pair.
  return { length: (previous?.length ?? 0) + text.length, hash: hash.update(text, 'utf16le') };
}

function resultOffset(text: string, length: number): number | undefined {
  for (const word of text.matchAll(/\S+/g)) {
    if (length <= word[0].length) return word.index + length;
    length -= word[0].length;
  }
}

function evidenceEnd(pending: Pending, evidence: string, aggregate: boolean): number | undefined {
  const position = aggregate ? pending.resultPosition : pending.itemPosition;
  if (!position) return;
  let end = position.length;
  if (aggregate) {
    // Runners can trim or insert separators between items in their result.
    const tail = pending.text.trimEnd();
    if (!tail) return;
    const offset = resultOffset(evidence, end);
    if (offset === undefined) return;
    end = offset + pending.text.length - tail.length;
  }
  if (end < pending.text.length || end > evidence.length ||
      evidence.slice(end - pending.text.length, end) !== pending.text) return;
  const prefix = evidence.slice(0, end);
  const aligned = observe(aggregate ? prefix.replace(/\s/g, '') : prefix);
  if (aligned.hash.digest('hex') === position.hash.copy().digest('hex')) return end;
}

function confirmsPrefix(pending: Pending, evidence: string, aggregate: boolean): boolean {
  if (!pending.text) return false;
  if (pending.secrets instanceof CredentialPublication) {
    const end = evidenceEnd(pending, evidence, aggregate);
    for (const span of pending.secrets.spans(evidence)) {
      if (end === undefined || (span.start < end && span.end > end) ||
          (aggregate && span.start >= end - pending.text.length + 1)) return true;
    }
    return false;
  }
  let end: number | undefined | null = null;
  for (const secret of pending.secrets) {
    if (!evidence.includes(secret)) continue;
    for (let length = Math.min(secret.length - 1, pending.text.length); length > 0; length--) {
      if (!pending.text.endsWith(secret.slice(0, length))) continue;
      if (end === null) end = evidenceEnd(pending, evidence, aggregate);
      // Some runners aggregate or rewrite text. Without an aligned position,
      // keep masking a possible continuation instead of publishing it.
      if (end === undefined || evidence.startsWith(secret.slice(length), end)) return true;
      // Aggregate text has no item IDs to disambiguate a later occurrence.
      if (aggregate && evidence.includes(secret, end - length + 1)) return true;
    }
  }
  return false;
}

/** Hold unresolved known-secret prefixes and track positions without buffering full text.
 * Safe prose keeps streaming. Snapshot replacements reset the field's context.
 */
export class StreamRedaction {
  private readonly runs = new Map<string, Map<string, Pending>>();
  private readonly resultPositions = new Map<string, ResultPosition>();

  constructor(private readonly options: { joinTextDeltas?: boolean; awaitResultText?: boolean } = {}) {}

  transform<T extends WireEvent>(runId: string, event: T, secrets: Secrets): T {
    if (event.type === 'item.delta' && typeof event.itemId === 'string' &&
        isDeltaField(event.field) && typeof event.delta === 'string') {
      const context = { itemId: event.itemId, field: event.field, ...(event.stepId !== undefined ? { stepId: event.stepId } : {}), ...(event.sessionKey !== undefined ? { sessionKey: event.sessionKey } : {}) };
      return { ...event, delta: this.split(runId, context, event.delta, secrets, true) };
    }
    if ((event.type === 'item.started' || event.type === 'item.updated') &&
        event.item && typeof event.item === 'object') {
      const item = event.item as Record<string, unknown>;
      if (typeof item.id !== 'string') return event;
      const field = itemField(item);
      // The Manager draft is append-only until a v1 text block replaces it.
      if (this.options.joinTextDeltas && field === 'text') return event;
      const property = field === 'output' ? 'output' : 'text';
      const text = typeof item[property] === 'string' ? item[property] as string : '';
      const safe = this.split(runId, { itemId: item.id, field, ...(event.stepId !== undefined ? { stepId: event.stepId } : {}), ...(event.sessionKey !== undefined ? { sessionKey: event.sessionKey } : {}) }, text, secrets);
      return { ...event, item: { ...item, ...(typeof item[property] === 'string' ? { [property]: safe } : {}) } };
    }
    return event;
  }

  /** Drain sanitized tails at item, turn or session boundaries. */
  drain(runId: string, event: WireEvent, resultText?: string): Delta[] {
    const completed = event.type === 'item.completed';
    if (!completed && event.type !== 'turn.completed' && event.type !== 'session.ended') return [];
    const item = completed ? event.item as Record<string, unknown> | undefined : undefined;
    const field = item && itemField(item);
    const snapshot = item?.[field === 'output' ? 'output' : 'text'];
    if (item?.kind === 'message' && typeof item.id === 'string' && typeof snapshot === 'string') {
      this.observeResult(runId, { itemId: item.id, field: 'text', stepId: event.stepId, sessionKey: event.sessionKey }, snapshot, false);
    }
    if (resultText !== undefined) this.resultPositions.delete(runId);
    const fields = this.runs.get(runId);
    if (!fields) return [];
    const result: Delta[] = [];
    for (const [key, pending] of fields) {
      if (pending.stepId !== event.stepId || pending.sessionKey !== event.sessionKey || (completed && pending.itemId !== item?.id)) continue;
      const useSnapshot = completed && pending.field === field;
      const evidence = useSnapshot ? snapshot : pending.field === 'text' ? resultText : undefined;
      const confirmed = typeof evidence === 'string' && confirmsPrefix(pending, evidence, !useSnapshot);
      const keepJoined = this.options.joinTextDeltas && pending.field === 'text' && event.type !== 'session.ended';
      if (keepJoined && !confirmed) continue;
      const awaitingText = this.options.awaitResultText && pending.field === 'text' && pending.text !== '' &&
        !completed && resultText === undefined;
      if (awaitingText && !pending.fullyMasked) continue;
      let delta = pending.safeTail;
      if (confirmed) {
        // A replacement snapshot carries its own marker. An append-only draft
        // or a result without a snapshot needs a marker in the live stream.
        delta = pending.coveredPrefix === 0 && (!completed || keepJoined) ? REDACTED : '';
      }
      if (keepJoined || awaitingText) {
        // A later delta can extend this match, including across joined item IDs.
        pending.coveredPrefix = pending.text.length;
        pending.safeTail = '';
        pending.fullyMasked = false;
      } else fields.delete(key);
      if (delta) {
        result.push({ type: 'item.delta', itemId: pending.itemId, field: pending.field,
          ...(pending.stepId !== undefined ? { stepId: pending.stepId } : {}),
          ...(pending.sessionKey !== undefined ? { sessionKey: pending.sessionKey } : {}), delta });
      }
    }
    if (fields.size === 0) this.runs.delete(runId);
    return result;
  }

  clear(runId: string): void {
    this.runs.delete(runId);
    this.resultPositions.delete(runId);
  }

  clearText(runId: string): void {
    const fields = this.runs.get(runId);
    if (!fields) return;
    for (const [key, pending] of fields) {
      if (pending.field === 'text') fields.delete(key);
    }
    if (fields.size === 0) this.runs.delete(runId);
  }

  private key(context: Context): string {
    return JSON.stringify([context.stepId, context.sessionKey, this.options.joinTextDeltas && context.field === 'text' ? undefined : context.itemId, context.field]);
  }

  private observeResult(runId: string, context: Context, text: string, append: boolean): Position | undefined {
    if (!this.options.awaitResultText || context.field !== 'text') return;
    const last = this.resultPositions.get(runId);
    const sameItem = last && last.itemId === context.itemId && last.stepId === context.stepId && last.sessionKey === context.sessionKey;
    const before = sameItem ? last.before : last?.through;
    const through = observe(text.replace(/\s/g, ''), append && sameItem ? last.through : before);
    this.resultPositions.set(runId, { ...context, ...(before ? { before } : {}), through });
    return through;
  }

  private split(runId: string, context: Context, chunk: string, secrets: Secrets, append = false): string {
    const key = this.key(context);
    let fields = this.runs.get(runId);
    const previous = append ? fields?.get(key) : undefined;
    const itemPosition = observe(chunk, previous?.itemId === context.itemId ? previous.itemPosition : undefined);
    const resultPosition = this.observeResult(runId, context, chunk, append);
    const text = (previous?.text ?? '') + chunk;
    const previouslyCovered = previous?.coveredPrefix ?? 0;
    const credentialAware = secrets instanceof CredentialPublication;
    const prefix = credentialAware ? secrets.pendingPrefixLength(text) : secretPrefixLength(text, secrets);
    const cut = text.length - prefix;
    let safe = '', safeTail = '', copied = 0, coveredPrefix = 0;
    let fullyMasked = false;
    const spans = credentialAware ? secrets.spans(text, previouslyCovered) : secretRedactionSpans(text, secrets, previouslyCovered);
    for (const { start, end } of spans) {
      const alreadyMasked = start === 0 && previouslyCovered > 0;
      if (start < cut || alreadyMasked) {
        safe += text.slice(copied, start) + (alreadyMasked ? '' : REDACTED);
        // Keep the mask on retained bytes so an overlapping match can extend
        // it in the next frame without publishing any bytes twice.
        if (end > cut) coveredPrefix = end - cut;
      } else {
        if (copied < cut) safe += text.slice(copied, cut);
        safeTail += text.slice(Math.max(copied, cut), start) + REDACTED;
        if (start === cut && end === text.length) fullyMasked = true;
      }
      copied = end;
    }
    if (copied < cut) safe += text.slice(copied, cut);
    safeTail += text.slice(Math.max(copied, cut));

    if (!fields) { fields = new Map(); this.runs.set(runId, fields); }
    fields.set(key, { ...context, itemPosition, ...(resultPosition ? { resultPosition } : {}),
      text: text.slice(cut), safeTail, coveredPrefix, fullyMasked, secrets });
    return safe;
  }
}
