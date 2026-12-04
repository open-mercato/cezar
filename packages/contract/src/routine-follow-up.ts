import { z } from 'zod';

/** Explicit work surfaced by a routine. Keys identify the same work across attempts of that routine. */
const routineFollowUpFields = {
  key: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/),
  evidence: z.string().trim().min(1).max(500),
  url: z.url({ protocol: /^https?$/ }).max(2048).optional(),
};
export const routineFollowUpSchema = z.discriminatedUnion('state', [
  z.strictObject({ ...routineFollowUpFields, state: z.literal('action'), title: z.string().trim().min(1).max(200) }),
  z.strictObject({ ...routineFollowUpFields, state: z.literal('resolved') }),
]);
export type RoutineFollowUp = z.infer<typeof routineFollowUpSchema>;
