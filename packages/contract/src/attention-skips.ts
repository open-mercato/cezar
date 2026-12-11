import { z } from 'zod';

import type { ManagerMessage } from './managers.ts';
import { parseQuestionKey, type QuestionItem } from './questions.ts';

/**
 * Skip on a decision card (item-cfec0d): "not now". The card leaves the answer stack, the goal banner,
 * For you and every badge, on every device and across restarts, and posts nothing.
 *
 * A skip names the CARD, not one message: a manager re-asking with the same `CEZ:ASK` id writes a new
 * message, and that re-ask stays skipped. Only a material change brings it back on its own: the card's
 * head (a review's `preview.reviewHeadSha`, a merge proposal's `headSha`) differs from the one skipped.
 * Re-wording, a re-poll or a restart changes neither the identity nor the head.
 */

const skipKeySchema = z.string().min(1).max(400);
const skipHeadSchema = z.string().min(1).max(200);

export const attentionSkipSchema = z.object({
  key: skipKeySchema,
  at: z.string(),
  /** The card's head when skipped; a card with another head is shown again. */
  head: skipHeadSchema.optional(),
  managerId: z.string().max(200).optional(),
});
export type AttentionSkip = z.infer<typeof attentionSkipSchema>;

/** `POST /workspace/attention/skips`. */
export const attentionSkipInputSchema = z.strictObject({
  key: skipKeySchema,
  head: skipHeadSchema.optional(),
  managerId: z.string().min(1).max(200).optional(),
});
export type AttentionSkipInput = z.infer<typeof attentionSkipInputSchema>;

/** `POST /workspace/attention/skips/clear`: reopen a skipped card. */
export const attentionSkipClearInputSchema = z.strictObject({ key: skipKeySchema });

export const attentionSkipsResponseSchema = z.object({ skips: z.array(attentionSkipSchema) });
export type AttentionSkipsResponse = z.infer<typeof attentionSkipsResponseSchema>;

/** A card's identity and its head: what a skip is recorded against. */
export interface SkipCard {
  key: string;
  head?: string;
}

type AskShape = { id?: string | undefined; questions: ReadonlyArray<{ header: string; question: string }>; preview?: { reviewHeadSha?: string | undefined } | undefined };

const headerHandle = (header: string): string => header.trim().toLowerCase().replace(/\s+/g, '-');
/** Case, spacing and punctuation ignored: a verbatim re-ask matches, another question does not. */
const textHandle = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/ /g, '-');
const clip = (key: string): string => key.slice(0, 400);
const headOf = (sha: string | undefined): string | undefined => (sha ? sha.toLowerCase().slice(0, 200) : undefined);

/** An ask: its `CEZ:ASK` id; a card without one, its headers and questions (re-asked verbatim, it is the
 *  same card; two cards that only share a header are not); else the message. */
export function askSkipCard(managerId: string, ask: AskShape, messageId: string): SkipCard {
  const handle = ask.id ? `id:${ask.id}`
    : ask.questions.length > 0 ? `h:${ask.questions.map((question) => `${headerHandle(question.header)}=${textHandle(question.question)}`).join('/')}`
      : `m:${messageId}`;
  const head = headOf(ask.preview?.reviewHeadSha);
  return { key: clip(`ask:${managerId}:${handle}`), ...(head ? { head } : {}) };
}

/** A manager's decision card (an open ask or a pending action); undefined for anything else. */
export function messageSkipCard(managerId: string, message: ManagerMessage): SkipCard | undefined {
  if (message.kind === 'assistant') return message.ask ? askSkipCard(managerId, message.ask, message.id) : undefined;
  if (message.kind !== 'action') return undefined;
  const { action } = message;
  if (action.type === 'merge-pr') {
    const head = headOf(action.headSha);
    return { key: clip(`merge:${managerId}:${action.projectId}#${action.number}`), ...(head ? { head } : {}) };
  }
  return { key: clip(`action:${managerId}:${message.id}`) };
}

/** A manager's own question in the Questions inbox; a task's question is not a manager card. */
export function questionSkipCard(item: Pick<QuestionItem, 'key' | 'cardId' | 'questions' | 'preview'>): SkipCard | undefined {
  const own = parseQuestionKey(item.key);
  return own?.kind === 'manager' ? askSkipCard(own.managerId, { id: item.cardId, questions: item.questions, preview: item.preview }, own.messageId) : undefined;
}

/** The skip that still holds for this card: same identity, same head (both absent counts as the same). */
export function skipFor(skips: readonly AttentionSkip[], card: SkipCard | undefined): AttentionSkip | undefined {
  if (!card) return undefined;
  const entry = skips.find((skip) => skip.key === card.key);
  return entry && (entry.head ?? '') === (card.head ?? '') ? entry : undefined;
}
