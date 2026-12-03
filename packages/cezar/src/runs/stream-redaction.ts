import { REDACTED, secretRedactionSpans } from '../core/secret-redaction.ts';
import type { UiItemDeltaEvent } from '../core/ui-events.ts';

type WireEvent = { type: string; stepId?: string; itemId?: unknown; field?: unknown; delta?: unknown; item?: unknown };
type DeltaField = UiItemDeltaEvent['field'];
type Context = { itemId: string; field: DeltaField; stepId?: string };
type Pending = Context & { text: string; safeTail: string; coveredPrefix: number; secrets: readonly string[] };
type Delta = UiItemDeltaEvent & { stepId?: string };

function isDeltaField(field: unknown): field is DeltaField {
  return field === 'text' || field === 'reasoning' || field === 'output';
}

function itemField(item: Record<string, unknown>): DeltaField {
  return item.kind === 'tool' ? 'output' : item.kind === 'reasoning' ? 'reasoning' : 'text';
}

function prefixLength(text: string, secrets: readonly string[]): number {
  let keep = 0;
  for (const secret of secrets) {
    for (let length = Math.min(secret.length - 1, text.length); length > keep; length--) {
      if (text.endsWith(secret.slice(0, length))) { keep = length; break; }
    }
  }
  return keep;
}

/** Keep only an unresolved known-secret prefix between live delta frames.
 * Safe prose keeps streaming; memory per field is bounded by the longest
 * registered secret. Snapshot replacements reset the same field's context.
 */
export class StreamRedaction {
  private readonly runs = new Map<string, Map<string, Pending>>();

  constructor(private readonly joinTextDeltas = false) {}

  transform<T extends WireEvent>(runId: string, event: T, secrets: readonly string[]): T {
    if (event.type === 'item.delta' && typeof event.itemId === 'string' &&
        isDeltaField(event.field) && typeof event.delta === 'string') {
      const context = { itemId: event.itemId, field: event.field, ...(event.stepId !== undefined ? { stepId: event.stepId } : {}) };
      const key = this.key(context);
      const pending = this.runs.get(runId)?.get(key);
      return { ...event, delta: this.split(runId, context, (pending?.text ?? '') + event.delta, secrets, pending?.coveredPrefix) };
    }
    if ((event.type === 'item.started' || event.type === 'item.updated') &&
        event.item && typeof event.item === 'object') {
      const item = event.item as Record<string, unknown>;
      if (typeof item.id !== 'string') return event;
      const field = itemField(item);
      // The Manager draft is append-only until a v1 text block replaces it.
      if (this.joinTextDeltas && field === 'text') return event;
      const property = field === 'output' ? 'output' : 'text';
      const text = typeof item[property] === 'string' ? item[property] as string : '';
      const safe = this.split(runId, { itemId: item.id, field, ...(event.stepId !== undefined ? { stepId: event.stepId } : {}) }, text, secrets);
      return { ...event, item: { ...item, ...(typeof item[property] === 'string' ? { [property]: safe } : {}) } };
    }
    return event;
  }

  /** Drain the sanitized tail before the terminal event receives its sequence number. */
  drain(runId: string, event: WireEvent, resultText?: string): Delta[] {
    const completed = event.type === 'item.completed';
    if (!completed && event.type !== 'turn.completed' && event.type !== 'session.ended') return [];
    const item = completed ? event.item as Record<string, unknown> | undefined : undefined;
    const field = item && itemField(item);
    const snapshot = item?.[field === 'output' ? 'output' : 'text'];
    const fields = this.runs.get(runId);
    if (!fields) return [];
    const result: Delta[] = [];
    for (const [key, pending] of fields) {
      if (pending.stepId !== event.stepId || (completed && pending.itemId !== item?.id)) continue;
      const evidence = completed && pending.field === field ? snapshot : pending.field === 'text' ? resultText : undefined;
      const confirmed = typeof evidence === 'string' &&
        prefixLength(pending.text, pending.secrets.filter(secret => evidence.includes(secret))) > 0;
      const keepJoined = this.joinTextDeltas && pending.field === 'text' && event.type !== 'session.ended';
      if (keepJoined && !confirmed) continue;
      let delta = pending.safeTail;
      if (confirmed) {
        // A replacement snapshot carries its own marker. An append-only draft
        // or a result without a snapshot needs a marker in the live stream.
        delta = pending.coveredPrefix === 0 && (!completed || keepJoined) ? REDACTED : '';
      }
      if (keepJoined) {
        // Retain the match across item IDs so a later delta can extend it.
        pending.coveredPrefix = pending.text.length;
        pending.safeTail = '';
      } else fields.delete(key);
      if (delta) {
        result.push({ type: 'item.delta', itemId: pending.itemId, field: pending.field,
          ...(pending.stepId !== undefined ? { stepId: pending.stepId } : {}), delta });
      }
    }
    if (fields.size === 0) this.runs.delete(runId);
    return result;
  }

  clear(runId: string): void { this.runs.delete(runId); }

  clearText(runId: string): void {
    const fields = this.runs.get(runId);
    if (!fields) return;
    for (const [key, pending] of fields) {
      if (pending.field === 'text') fields.delete(key);
    }
    if (fields.size === 0) this.runs.delete(runId);
  }

  private key(context: Context): string {
    return JSON.stringify([context.stepId, this.joinTextDeltas && context.field === 'text' ? undefined : context.itemId, context.field]);
  }

  private split(runId: string, context: Context, text: string, secrets: readonly string[], previouslyCovered = 0): string {
    const cut = text.length - prefixLength(text, secrets);
    let safe = '', safeTail = '', copied = 0, coveredPrefix = 0;
    for (const { start, end } of secretRedactionSpans(text, secrets, previouslyCovered)) {
      const alreadyMasked = start === 0 && previouslyCovered > 0;
      if (start < cut || alreadyMasked) {
        safe += text.slice(copied, start) + (alreadyMasked ? '' : REDACTED);
        // Keep the mask on retained bytes so an overlapping match can extend
        // it in the next frame without publishing any bytes twice.
        if (end > cut) coveredPrefix = end - cut;
      } else {
        if (copied < cut) safe += text.slice(copied, cut);
        safeTail += text.slice(Math.max(copied, cut), start) + REDACTED;
      }
      copied = end;
    }
    if (copied < cut) safe += text.slice(copied, cut);
    safeTail += text.slice(Math.max(copied, cut));

    const key = this.key(context);
    if (cut < text.length) {
      let fields = this.runs.get(runId);
      if (!fields) { fields = new Map(); this.runs.set(runId, fields); }
      fields.set(key, { ...context, text: text.slice(cut), safeTail, coveredPrefix, secrets });
    } else {
      const fields = this.runs.get(runId);
      fields?.delete(key);
      if (fields?.size === 0) this.runs.delete(runId);
    }
    return safe;
  }
}
