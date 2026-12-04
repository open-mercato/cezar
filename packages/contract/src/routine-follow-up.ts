import { z } from 'zod';

/** One run's cap: a daily brief re-lists every open item it tracks (item-ebb93d). */
export const ROUTINE_FOLLOW_UPS_MAX = 50;

/** Explicit work surfaced by a routine. Keys identify the same work across attempts of that routine. */
const routineFollowUpFields = {
  key: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/),
  evidence: z.string().trim().min(1).max(500),
  url: z.url({ protocol: /^https?$/ }).max(2048).optional(),
};
export const routineFollowUpSchema = z.discriminatedUnion('state', [
  z.strictObject({
    ...routineFollowUpFields,
    state: z.literal('action'),
    title: z.string().trim().min(1).max(200),
    /** Calendar due date, `YYYY-MM-DD`; the cockpit derives due-today and overdue from it. */
    due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    owner: z.string().trim().min(1).max(80).optional(),
    /** Where the item lives, e.g. a note file path or a meeting title. */
    source: z.string().trim().min(1).max(300).optional(),
    /** Part of a brief that re-lists every open item: an item a later snapshot leaves out drops off. */
    snapshot: z.literal(true).optional(),
  }),
  z.strictObject({ ...routineFollowUpFields, state: z.literal('resolved') }),
]);
export type RoutineFollowUp = z.infer<typeof routineFollowUpSchema>;
