import { z } from 'zod';

/** Server-derived execution identity. Paths are never accepted from an HTTP caller. */
export const deferredBindingSchema = z.object({
  revision: z.string(),
  runner: z.string(),
  models: z.array(z.object({ runner: z.string(), model: z.string().optional(), step: z.string().optional() })).optional(),
  accounts: z.array(z.object({ runner: z.string(), id: z.string(), path: z.string(), identity: z.string().optional() })),
});
export type DeferredBinding = z.infer<typeof deferredBindingSchema>;
export const deferredStartStateSchema = z.object({
  origin: z.literal('composer'),
  reason: z.enum(['at', 'usage-reset']),
  notBefore: z.string().datetime(),
  timeZone: z.string(),
  binding: deferredBindingSchema,
  creationKey: z.string(),
  requestDigest: z.string(),
  status: z.enum(['pending', 'launching', 'failed', 'missed']),
  error: z.string().optional(),
  failureKind: z.enum(['binding-invalid', 'transient', 'ambiguous']).optional(),
  holdUntil: z.string().datetime().optional(),
  manualRequested: z.boolean().optional(),
  runIds: z.array(z.string()).default([]),
});
export type DeferredStartState = z.infer<typeof deferredStartStateSchema>;
export const deferredCreationRecordSchema = z.object({
  id: z.string(), requestDigest: z.string(),
  outcome: z.enum(['pending', 'launched', 'cancelled']),
  runIds: z.array(z.string()),
});
export type DeferredCreationRecord = z.infer<typeof deferredCreationRecordSchema>;

export const queueWaitReasonSchema = z.discriminatedUnion('kind', [
  /** `anyAccount`: every account the task may move to is out of limits too; `until` is the first reset.
   *  `othersBusy`: some of those accounts are only busy, so the task may also start when one frees up. */
  z.object({
    kind: z.literal('usage-reset'), until: z.string().datetime(), timeZone: z.string().optional(),
    anyAccount: z.literal(true).optional(), othersBusy: z.literal(true).optional(),
  }),
  z.object({ kind: z.literal('account-resume') }),
  /** Every account a manager may route this task to already runs as many tasks as it allows. */
  z.object({ kind: z.literal('account-busy') }),
  /** Machine-wide live-worktree cap is full (spec 2026-12-04-machine-resource-caps). */
  z.object({ kind: z.literal('worktree-slot'), limit: z.number() }),
  /** Every parallel-task slot is taken: `running` of `limit`, across the workspace or this project. */
  z.object({ kind: z.literal('parallel-slot'), running: z.number(), limit: z.number(), scope: z.enum(['workspace', 'project']) }),
  /** A pending "restart when idle" holds new tasks until the restart. */
  z.object({ kind: z.literal('restart-pending') }),
  /** A running check step waits for one of the machine's heavy-run slots. */
  z.object({ kind: z.literal('heavy-slot'), limit: z.number() }),
  z.object({ kind: z.literal('api-key-hold'), reason: z.enum(['no-credit', 'key-rejected', 'signed-out']) }),
]);
export type QueueWaitReason = z.infer<typeof queueWaitReasonSchema>;
