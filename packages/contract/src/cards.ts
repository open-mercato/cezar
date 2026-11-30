import { z } from 'zod';
import { runnerSchema } from './health.ts';
import { runRecordSchema } from './runs.ts';
import { cardIssueSchema } from './card-record.ts';

/**
 * The `/cards` family (spec 2026-11-15-framework-board): a card is a run whose workflow is a
 * compiled framework. Gate approve / request changes on `gate.human` reuse the ask-answer route;
 * `POST /cards/:runId/approve` is the SDD framework gate only (D9).
 */

const stageId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'stage ids are letters, digits, "-" and "_"');
const cardFields = z.record(z.string(), z.union([z.string(), z.boolean()]));

export const cardRunIdParamSchema = z.object({ runId: z.string().min(1) });
export type CardRunIdParam = z.infer<typeof cardRunIdParamSchema>;

/** `POST /cards` — compiles the framework and queues the run, `held` unless `ready: true`. */
export const createCardBodySchema = z.object({
  title: z.string().trim().min(1).max(200),
  brief: z.string().max(100_000).optional(),
  /** Absent = the project's active framework (D6). */
  framework: stageId.optional(),
  fields: cardFields.optional(),
  issue: cardIssueSchema.optional(),
  ready: z.boolean().optional(),
  autonomous: z.boolean().optional(),
  startAt: stageId.optional(),
  skip: z.array(stageId).optional(),
  overrides: z.record(z.string(), z.object({ model: z.string().min(1).optional(), runner: runnerSchema.optional() })).optional(),
  budgetUsd: z.number().positive().optional(),
});
export type CreateCardBody = z.infer<typeof createCardBodySchema>;

/** `PATCH /cards/:runId` — `fields`, `title` and `brief` only while the card is held (Backlog). */
export const patchCardBodySchema = z
  .object({
    held: z.boolean().optional(),
    order: z.number().optional(),
    autonomous: z.boolean().optional(),
    fields: cardFields.optional(),
    title: z.string().trim().min(1).max(200).optional(),
    brief: z.string().max(100_000).optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: 'nothing to change' });
export type PatchCardBody = z.infer<typeof patchCardBodySchema>;

/** The store's record, as `PATCH /runs/:id` answers it (no live `usage`). */
export const cardRunResponseSchema = z.object({ run: runRecordSchema });
export type CardRunResponse = z.infer<typeof cardRunResponseSchema>;

/** `POST /cards/:runId/rerun` — reset the graph cursor to that stage's first node. */
export const rerunCardBodySchema = z.object({ fromStage: stageId });
export type RerunCardBody = z.infer<typeof rerunCardBodySchema>;

/** Bodies of `finish-stage`, `approve` and `recheck`: nothing, but an object. */
export const emptyCardBodySchema = z.object({});
export type EmptyCardBody = z.infer<typeof emptyCardBodySchema>;

export const cardOkResponseSchema = z.object({ ok: z.literal(true) });
export type CardOkResponse = z.infer<typeof cardOkResponseSchema>;

// ---- live mockup preview (spec 2026-11-15-framework-board § Live mockup preview) ----------

/** The launch file a stage with `preview` writes; an invalid one is reported, never run. */
export const mockupLaunchSchema = z.object({
  /** Starts the mockup on `$PORT`, bound to 127.0.0.1. */
  command: z.string().trim().min(1),
  /** What to open, default `/`. */
  path: z.string().regex(/^\/(?!\/)/, 'path starts with a single "/"').optional(),
  /** Started alongside `command` (the SDD review server). */
  sidecars: z.array(z.string().trim().min(1)).max(8).optional(),
});
export type MockupLaunch = z.infer<typeof mockupLaunchSchema>;

/** `POST /cards/:runId/preview`. */
export const cardPreviewStartResponseSchema = z.object({ url: z.string() });
export type CardPreviewStartResponse = z.infer<typeof cardPreviewStartResponseSchema>;

/** `GET /cards/:runId/preview`: `launch` says whether the card's launch file can run. */
export const cardPreviewStatusResponseSchema = z.object({
  running: z.boolean(),
  launch: z.enum(['ready', 'missing', 'invalid', 'unavailable']),
  url: z.string().optional(),
  command: z.string().optional(),
  /** Why the launch file cannot run (`invalid`, `unavailable`). */
  error: z.string().optional(),
  /** The last output lines of a preview that exited on its own. */
  output: z.string().optional(),
});
export type CardPreviewStatusResponse = z.infer<typeof cardPreviewStatusResponseSchema>;

// ---- rounds (spec 2026-11-15-framework-board § Rounds) --------------------------------------

/** `GET /cards/:runId/round-diff?path=` — a worktree-relative file; `sha` picks an earlier
 *  return's (a past stage's baseline), default the last one's. */
export const cardRoundDiffQuerySchema = z.object({ path: z.string().min(1).max(1_000), sha: z.string().regex(/^[0-9a-f]{7,64}$/i).optional() });
export type CardRoundDiffQuery = z.infer<typeof cardRoundDiffQuerySchema>;

/** `git diff <sha> -- <path>` against the card's last return. */
export const cardRoundDiffResponseSchema = z.object({
  sha: z.string(),
  patch: z.string(),
  added: z.number(),
  removed: z.number(),
});
export type CardRoundDiffResponse = z.infer<typeof cardRoundDiffResponseSchema>;
