import { redactSecrets } from '../core/secret-redaction.ts';
import type { UiItemDeltaEvent } from '../core/ui-events.ts';

type WireEvent = { type: string; stepId?: string; itemId?: unknown; field?: unknown; delta?: unknown; item?: unknown };
type DeltaField = UiItemDeltaEvent['field'];
type Context = { itemId: string; field: DeltaField; stepId?: string };
type Pending = Context & { text: string; safeTail: string };
type Delta = UiItemDeltaEvent & { stepId?: string };

function isDeltaField(field: unknown): field is DeltaField {
  return field === 'text' || field === 'reasoning' || field === 'output';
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

  transform<T extends WireEvent>(runId: string, event: T, secrets: readonly string[]): T {
    if (event.type === 'item.delta' && typeof event.itemId === 'string' &&
        isDeltaField(event.field) && typeof event.delta === 'string') {
      const context = { itemId: event.itemId, field: event.field, ...(event.stepId !== undefined ? { stepId: event.stepId } : {}) };
      const key = this.key(context);
      const pending = this.runs.get(runId)?.get(key)?.text ?? '';
      return { ...event, delta: this.split(runId, context, pending + event.delta, secrets) };
    }
    if ((event.type === 'item.started' || event.type === 'item.updated') &&
        event.item && typeof event.item === 'object') {
      const item = event.item as Record<string, unknown>;
      if (typeof item.id !== 'string') return event;
      const field = item.kind === 'tool' ? 'output' : item.kind === 'reasoning' ? 'reasoning' : 'text';
      const property = field === 'output' ? 'output' : 'text';
      const text = typeof item[property] === 'string' ? item[property] as string : '';
      const safe = this.split(runId, { itemId: item.id, field, ...(event.stepId !== undefined ? { stepId: event.stepId } : {}) }, text, secrets);
      return { ...event, item: { ...item, ...(typeof item[property] === 'string' ? { [property]: safe } : {}) } };
    }
    return event;
  }

  /** Drain before the terminal event receives its sequence number. These
   * tails cannot be full credentials: split() retained only proper prefixes.
   */
  drain(runId: string, event: WireEvent): Delta[] {
    const completed = event.type === 'item.completed';
    if (!completed && event.type !== 'turn.completed' && event.type !== 'session.ended') return [];
    const item = event.item as { id?: unknown } | undefined;
    const fields = this.runs.get(runId);
    if (!fields) return [];
    const result: Delta[] = [];
    for (const [key, pending] of fields) {
      if (pending.stepId !== event.stepId || (completed && pending.itemId !== item?.id)) continue;
      fields.delete(key);
      result.push({ type: 'item.delta', itemId: pending.itemId, field: pending.field,
        ...(pending.stepId !== undefined ? { stepId: pending.stepId } : {}), delta: pending.safeTail });
    }
    if (fields.size === 0) this.runs.delete(runId);
    return result;
  }

  clear(runId: string): void { this.runs.delete(runId); }

  private key(context: Context): string {
    return JSON.stringify([context.stepId, context.itemId, context.field]);
  }

  private split(runId: string, context: Context, text: string, secrets: readonly string[]): string {
    const redacted = redactSecrets(text, secrets);
    const keep = prefixLength(redacted, secrets);
    let tail = keep ? redacted.slice(-keep) : '';
    let safeTail = tail;
    let safe = keep ? redacted.slice(0, -keep) : redacted;

    // A generic token shape can match a proper prefix of a known key. Keep
    // that raw suffix until its continuation arrives if the match is wholly
    // inside it. A match crossing the cut keeps its whole-frame redaction.
    if (redacted !== text) {
      const rawKeep = prefixLength(text, secrets);
      if (rawKeep > keep) {
        const rawTail = text.slice(-rawKeep);
        const before = redactSecrets(text.slice(0, -rawKeep), secrets);
        const redactedTail = redactSecrets(rawTail, secrets);
        if (redacted === before + redactedTail) {
          safe = before;
          tail = rawTail;
          safeTail = redactedTail;
        }
      }
    }
    const key = this.key(context);
    if (tail) {
      let fields = this.runs.get(runId);
      if (!fields) { fields = new Map(); this.runs.set(runId, fields); }
      fields.set(key, { ...context, text: tail, safeTail });
    } else {
      const fields = this.runs.get(runId);
      fields?.delete(key);
      if (fields?.size === 0) this.runs.delete(runId);
    }
    return safe;
  }
}
