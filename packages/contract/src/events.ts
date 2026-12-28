import { z } from 'zod';

/**
 * SSE frame payloads — the only shapes in this contract that are NOT derived from a route.
 *
 * They are delivered over `text/event-stream` (`GET /api/v1/runs/:id/events`, `/api/v1/events`,
 * `/api/v1/workspace/events`), which Hono types as a string body, so `InferResponseType` sees a
 * stream of text and never the frame inside it. That makes the route-parity check in
 * `contract-parity*.test.ts` inapplicable here — but it is no reason to hand-write the TYPE.
 * These are zod like everything else, and `api-types.test.ts` still pins `RunEvent` against the
 * server's own declaration, which is the closest thing to a route that exists for it.
 */

/**
 * One line of a run transcript.
 *
 * Open by design: `type` is a plain string and unknown keys pass through, because the event
 * vocabulary is an APPEND-ONLY on-disk format (BACKWARD_COMPATIBILITY.md §7) that old NDJSON
 * recordings must keep replaying forever. Closing this schema would make a recording written by
 * a newer cezar unreadable by an older one — the opposite of what the format promises.
 */
export const runEventSchema = z.looseObject({
  seq: z.number(),
  ts: z.string(),
  stepId: z.string().optional(),
  type: z.string(),
});
export type RunEvent = z.infer<typeof runEventSchema>;

/** Fixed protocol-level item count for one progressive transcript page. */
export const RUN_HISTORY_PAGE_ITEMS = 100;

export const runIdParamSchema = z.object({
  id: z.string().min(1).max(128).regex(/^[A-Za-z0-9._-]+$/),
});
export type RunIdParam = z.infer<typeof runIdParamSchema>;

/** Opaque, short-lived cursor returned by the history API. */
export const runHistoryCursorSchema = z.string().min(1).max(2_048);
export type RunHistoryCursor = z.infer<typeof runHistoryCursorSchema>;

/** Query accepted by the reverse-paged history endpoint. */
export const runHistoryQuerySchema = z.object({
  cursor: runHistoryCursorSchema.optional(),
});
export type RunHistoryQuery = z.infer<typeof runHistoryQuerySchema>;

/** Additive resume controls for the existing per-run SSE endpoint. */
export const runEventsQuerySchema = z.object({
  cursor: runHistoryCursorSchema.optional(),
  afterSeq: z.coerce.number().int().nonnegative().optional(),
});
export type RunEventsQuery = z.infer<typeof runEventsQuerySchema>;

/** `history-truncated` SSE frame: a cursorless replay omitted older events (#882); page `history` for them. */
export const runEventsTruncatedFrameSchema = z.object({
  firstSeq: z.number().int().nonnegative(),
  afterSeq: z.number().int().nonnegative(),
});
export type RunEventsTruncatedFrame = z.infer<typeof runEventsTruncatedFrameSchema>;

/** Most runs one `GET /workspace/activity` stream follows. */
export const WORKSPACE_ACTIVITY_MAX_RUNS = 24;

/** `GET /workspace/activity` query: `runs` is a comma list of `<projectId>/<runId>`. */
export const workspaceActivityQuerySchema = z.object({
  runs: z.string().min(1).max(WORKSPACE_ACTIVITY_MAX_RUNS * 200),
});
export type WorkspaceActivityQuery = z.infer<typeof workspaceActivityQuerySchema>;

/**
 * One `activity` SSE frame of `GET /workspace/activity`: what a running task is doing, slimmed to
 * what the goal's working line reads. A single connection for every running task, because one
 * per-run stream each used up the browser's six connections per host and stalled every request.
 */
export const workspaceActivityFrameSchema = z.object({
  projectId: z.string(),
  runId: z.string(),
  /** The run's opening frame (also after a reconnect): it replaces what the client folded so far. */
  seed: z.literal(true).optional(),
  events: z.array(z.object({
    type: z.string(),
    ts: z.string().optional(),
    item: z.object({
      kind: z.string().optional(),
      title: z.string().optional(),
      name: z.string().optional(),
      toolKind: z.string().optional(),
    }).optional(),
  })),
});
export type WorkspaceActivityFrame = z.infer<typeof workspaceActivityFrameSchema>;

/**
 * Persisted history retains the append-only event vocabulary. The required envelope stays
 * strict; additive payload keys remain open for newer protocol events, matching `RunEvent`.
 * `z.any()` is deliberate here: Hono recursively rewrites `unknown` to its JSON union in a
 * response type, making the schema wider than the route even though every value came from
 * `JSON.parse`; `any` is stable on both sides while the required keys remain exact.
 */
export const runHistoryEventSchema = z.object({
  seq: z.number(),
  ts: z.string(),
  stepId: z.string().optional(),
  type: z.string(),
}).catchall(z.any());
export type RunHistoryEvent = z.infer<typeof runHistoryEventSchema>;

export const runHistoryPageSchema = z.object({
  events: z.array(runHistoryEventSchema),
  itemCount: z.number().int().min(0).max(RUN_HISTORY_PAGE_ITEMS),
  olderCursor: runHistoryCursorSchema.optional(),
  newerCursor: runHistoryCursorSchema.optional(),
  liveCursor: runHistoryCursorSchema,
  asOfSeq: z.number().int().nonnegative(),
  hasOlder: z.boolean(),
});
export type RunHistoryPage = z.infer<typeof runHistoryPageSchema>;

export const runHistoryContextSchema = z.object({
  contextEvents: z.array(runHistoryEventSchema),
  asOfSeq: z.number().int().nonnegative(),
});
export type RunHistoryContext = z.infer<typeof runHistoryContextSchema>;

/** Longest `text` a `user-messages` entry carries: enough for a two-line preview. */
export const RUN_USER_MESSAGE_PREVIEW_CHARS = 400;

/**
 * One message the user sent in a run, for the transcript's "your messages" list
 * (spec 2026-11-17-my-message-navigation). `seq` 0 is the run's opening task; every other entry
 * is a persisted `user-message` line, so `seq` is that line's and pages the history to it.
 */
export const runUserMessageSchema = z.object({
  seq: z.number().int().nonnegative(),
  ts: z.string().optional(),
  /** The message text, cut to {@link RUN_USER_MESSAGE_PREVIEW_CHARS}. */
  text: z.string(),
  images: z.number().int().nonnegative(),
  files: z.number().int().nonnegative(),
});
export type RunUserMessage = z.infer<typeof runUserMessageSchema>;

export const runUserMessagesSchema = z.object({
  /** Oldest first. */
  messages: z.array(runUserMessageSchema),
});
export type RunUserMessages = z.infer<typeof runUserMessagesSchema>;

/**
 * One `checkout-progress` workspace frame (multi-project spec, step 4.3).
 *
 * `cloning` carries a single line of `git clone` output; `done` and `error` are terminal. The
 * clone dialog renders `error` VERBATIM — a clone fails for reasons (auth, network, a mistyped
 * repo) that only the server can name.
 */
export const checkoutProgressEventSchema = z.object({
  checkoutId: z.string().optional(),
  name: z.string(),
  phase: z.enum(['cloning', 'done', 'error']),
  line: z.string().optional(),
  error: z.string().optional(),
});
export type CheckoutProgressEvent = z.infer<typeof checkoutProgressEventSchema>;

/** Hosted SSE invalidations `extension-inventory-changed` and `chat-configuration-changed` (spec 2026-11-12). */
export const hostedConfigurationChangedEventSchema = z.object({ changed: z.literal(true) }).strict();
export type HostedConfigurationChangedEvent = z.infer<typeof hostedConfigurationChangedEventSchema>;
