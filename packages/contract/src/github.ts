import { z } from 'zod';

/**
 * The GitHub family of `/api/v1` — the GitHub tab's list, the lazy checks glyphs, the comment
 * thread, and the PR merge/diff routes.
 *
 * Every one of these routes degrades IN THE PAYLOAD rather than by status code: `gh` missing, no
 * remote, offline and "not found" all answer 200 with `available: false` plus a human hint. So
 * the success shape of several of them is a union, and it is modelled here as one — narrowing on
 * `available` is the whole point, and a flattened object would hand the cockpit an optional
 * `reason` it must re-check on the happy path.
 */

/** Non-null CI check rollup state for a pull request. */
export const prChecksStatusSchema = z.enum(['passing', 'failing', 'pending']);
export type PrChecksStatus = z.infer<typeof prChecksStatusSchema>;

/** The single enum a PR row's checks glyph renders. `null` = no CI configured. Module-local: the
 *  name is unprefixed, and nothing outside this family speaks it. */
const checksGlyphSchema = prChecksStatusSchema.nullable();

/**
 * One issue or pull request, flattened for the cockpit (`ForgeItem` server-side).
 * A protected shape — BACKWARD_COMPATIBILITY.md §2 forbids reshaping it.
 */
export const githubItemSchema = z.object({
  kind: z.enum(['issue', 'pr']),
  number: z.number(),
  title: z.string(),
  author: z.string(),
  createdAt: z.string(),
  labels: z.array(z.string()),
  /** Deprecated in the list tier; hydrated through the detail endpoint when omitted. */
  body: z.string().optional(),
  url: z.string(),
  comments: z.number(),
  /** Issue ownership; omitted when unavailable or unsupported by a forge. */
  assignees: z.array(z.string()).optional(),
  assigneesTruncated: z.boolean().optional(),
  /** Authoritative closing/development links, never casual PR mentions (#1620). */
  linkedPrs: z.array(z.object({
    number: z.number().int().positive(),
    title: z.string(),
    url: z.string(),
    state: z.enum(['open', 'merged', 'closed']),
    isDraft: z.boolean(),
  })).optional(),
  linkedPrsTruncated: z.boolean().optional(),
  /** PRs only. */
  isDraft: z.boolean().optional(),
  additions: z.number().optional(),
  deletions: z.number().optional(),
  /** PRs only: whether its head branch takes a push from the viewer's side (same repo, or a fork allowing maintainer edits). */
  pushable: z.boolean().optional(),
  checks: checksGlyphSchema.optional(),
});
export type GithubItem = z.infer<typeof githubItemSchema>;

/**
 * `GET /api/v1/github` — the tab's issue + PR lists.
 *
 * NOT a discriminated union, unlike its siblings: `fetchGithub` always answers the full record and
 * merely flips `available`, so an unavailable payload still carries `issues: []` / `prs: []`.
 */
export const githubDataSchema = z.object({
  available: z.boolean(),
  /** Why it is unavailable (`gh` missing, no remote, offline…). Never an error — a hint. */
  reason: z.string().optional(),
  /** owner/name, when known. */
  repo: z.string().optional(),
  syncedAt: z.string().optional(),
  issues: z.array(githubItemSchema),
  prs: z.array(githubItemSchema),
  /** Repo-wide label name → 6-hex color (no `#`); lets chips tint like GitHub. Additive. */
  labelColors: z.record(z.string(), z.string()).optional(),
  issuesTotal: z.number().int().nonnegative().optional(),
  prsTotal: z.number().int().nonnegative().optional(),
  issuesNextCursor: z.string().nullable().optional(),
  prsNextCursor: z.string().nullable().optional(),
});
export type GithubData = z.infer<typeof githubDataSchema>;

/** Query for the cursor-paged open GitHub list. Cursor values are opaque to clients. */
export const githubListQuerySchema = z.object({
  limit: z.string().optional(),
  refresh: z.string().optional(),
  issuesCursor: z.string().max(2_000).optional(),
  prsCursor: z.string().max(2_000).optional(),
  /** `1` = that side is exhausted: skip it instead of restarting it from page one (#1750). */
  issuesDone: z.string().optional(),
  prsDone: z.string().optional(),
});
export type GithubListQuery = z.infer<typeof githubListQuerySchema>;

/**
 * `GET /api/v1/github/checks?prs=…` (#664) — lazy PR checks glyphs, `number → glyph`. The list
 * call no longer ships `statusCheckRollup`, so a row's glyph is hydrated here for the on-screen
 * rows only. An absent number means "no checks / not found".
 */
export const githubChecksDataSchema = z.discriminatedUnion('available', [
  z.object({
    available: z.literal(true),
    checks: z.record(z.number(), checksGlyphSchema),
  }),
  z.object({
    available: z.literal(false),
    reason: z.string(),
  }),
]);
export type GithubChecksData = z.infer<typeof githubChecksDataSchema>;

/**
 * `GET /api/v1/github/search?kind=…&q=…&limit=…` (#730) — issues/PRs in ANY state.
 *
 * `GET /api/v1/github` lists the OPEN set only, and the tab's search is an in-memory filter over
 * exactly that payload, so a closed or merged item is not "outside the fetched window" — it was
 * never fetched, and nothing the user types can reach it. This is the cross-state lookup the tab
 * falls back to.
 *
 * Not a discriminated union, like `githubDataSchema` and unlike `githubChecksDataSchema`: the
 * driver always answers the full record and merely flips `available`, so an unavailable payload
 * still carries `items: []`.
 */
export const githubSearchDataSchema = z.object({
  available: z.boolean(),
  /** Why it could not search (`gh` missing, no remote, rate-limited…). A hint, never an error. */
  reason: z.string().optional(),
  /** The same rows the list ships. `checks` is always `null` here — hydrated lazily through
   *  `/github/checks`, exactly as list rows have been since #664. */
  items: z.array(githubItemSchema),
  /** The hit list filled the server's cap; there may be more matches on the forge. */
  truncated: z.boolean().optional(),
  /** Label name → 6-hex color for the labels these hits carry. A closed item often wears labels
   *  no open one does, which the repo-wide map from the list call would not cover. Additive. */
  labelColors: z.record(z.string(), z.string()).optional(),
});
export type GithubSearchData = z.infer<typeof githubSearchDataSchema>;

/**
 * Where a referenced PR or issue STANDS — the vocabulary a task's tracker chip paints.
 *
 * One flat enum rather than a per-kind union, because the chip renders one status and a union
 * would make every consumer narrow on `kind` before it could pick a color. The kinds share no
 * value on purpose: a closed PR (abandoned — red) and a closed issue (`completed` — done, violet)
 * are opposite outcomes wearing the same English word, and collapsing them is how a merged-looking
 * task turns out to have been dropped.
 *
 * PR values: `merged`, `closed` (closed WITHOUT merging), `draft`, `checks-pending`,
 * `changes-requested`, `checks-failing`, `review-required`, `ready`. Issue values: `open`,
 * `completed`, `not-planned`.
 *
 * Which one a PR gets is `derivePrReferenceStatus`'s ranking (server-side, and documented there):
 * it answers "what is this waiting on right now", so it ranks by how FRESH a signal is rather
 * than by how heavy a blocker it is — running checks mean a commit was just pushed, and a
 * requested change the author has already pushed past is not what the PR is waiting on.
 *
 * `ready` is the honest reading of "nothing is blocking it here": open, not a draft, no failing or
 * running checks, and no review the forge is still waiting on. It is NOT a mergeability probe —
 * that is `githubPrMergeStateResponseSchema`, which costs a request per PR; this is one batched
 * query for a whole table.
 */
export const referenceStatusSchema = z.enum([
  'draft',
  'review-required',
  'changes-requested',
  'checks-pending',
  'checks-failing',
  'ready',
  'merged',
  'closed',
  'open',
  'completed',
  'not-planned',
]);
export type ReferenceStatus = z.infer<typeof referenceStatusSchema>;

/**
 * When the client should ask again — milliseconds, or `null` for "nothing in this answer can
 * change; do not schedule anything".
 *
 * The cockpit does not decide this, and that is the point. Whether a status can still move is
 * forge semantics (a merged pull request is merged forever; a closed one can be reopened; a
 * running check finishes in minutes), and those semantics already live server-side, in the same
 * function that decides how long the answer may be cached. Duplicating them in the cockpit meant
 * two tables of constants that had to agree and nothing making them: too eager and the client
 * burns requests the cache can only answer identically, too lazy and a chip goes stale under a
 * cache that would happily have told it otherwise.
 *
 * So the server answers both questions at once — *what is this* and *when could it differ* — and
 * the cockpit's whole refresh policy becomes "ask again when told to".
 */
const recheckAfterMsSchema = z.number().nullable();

/**
 * `GET /api/v1/github/ref-status?prs=…&issues=…` — batched status for the PR/issue chips a task
 * table is painting. The additive sibling of `/github/checks`: same cache-behind-the-route shape,
 * same in-payload degrade, same "absent number = nothing known" rule (an unknown or unreachable
 * number is simply missing from the map, and its chip stays neutral).
 */
/**
 * How many numbers of ONE kind a single `/github/ref-status` request may name — the route 400s
 * past it, and the cockpit caps its batches to match.
 *
 * It lives in the contract because it is one: a client that believed a larger number would send
 * requests the server rejects outright, costing every chip in the batch its status rather than
 * just the tail. Two constants that must agree, in two packages, with nothing making them, is the
 * drift this export exists to prevent.
 */
export const REFERENCE_STATUS_MAX = 100;

export const githubRefStatusDataSchema = z.discriminatedUnion('available', [
  z.object({
    available: z.literal(true),
    prs: z.record(z.number(), referenceStatusSchema),
    issues: z.record(z.number(), referenceStatusSchema),
    /**
     * The pull request numbers that do NOT merge cleanly into their base right now.
     *
     * A second list rather than a twelfth status, because a conflict is a different AXIS from the
     * one `referenceStatusSchema` ranks. That enum answers *whose move is it*, and it answers with
     * one word; mergeability is an independent fact that can be true alongside any of them — a PR
     * can be green, approved and conflicting at the same time, and folding the two together would
     * force the cockpit to pick which of two true things to say. Kept apart, it paints a second
     * chip next to the first and says both.
     *
     * It rides the same GraphQL node the statuses come from (`mergeable`), so unlike
     * `githubPrMergeStateResponseSchema` — the full per-PR probe, blockers and all — it costs no
     * extra request for the batch.
     *
     * Optional on the wire, and its absence means *nothing is known about mergeability*, never
     * *no conflicts*: a server from before this field simply omits it. Only OPEN pull requests are
     * ever named — GitHub reports `UNKNOWN` for merged and closed ones, and `UNKNOWN` (which is
     * also what it answers while it is still computing) is never listed.
     */
    conflicts: z.array(z.number()).optional(),
    /** Open PRs whose mergeability GitHub is still computing (UNKNOWN); absent when none or unknown. */
    mergeUnknown: z.array(z.number()).optional(),
    /** Open PRs GitHub reports clean and mergeable in a repository the viewer can write to. */
    mergeReady: z.record(z.number(), z.string()).optional(),
    recheckAfterMs: recheckAfterMsSchema,
  }),
  z.object({
    available: z.literal(false),
    reason: z.string(),
    recheckAfterMs: recheckAfterMsSchema,
  }),
]);
export type GithubRefStatusData = z.infer<typeof githubRefStatusDataSchema>;

/** One comment or PR review summary in an issue/PR thread (#499). */
export const githubCommentSchema = z.object({
  id: z.number(),
  /** Author login, `'?'` fallback when gh omits the user. */
  author: z.string(),
  avatarUrl: z.string().optional(),
  createdAt: z.string(),
  body: z.string(),
  kind: z.enum(['comment', 'review']),
  /** Reviews only — drives the state chip. */
  reviewState: z.enum(['approved', 'changes_requested', 'commented', 'dismissed']).optional(),
  url: z.string(),
});
export type GithubComment = z.infer<typeof githubCommentSchema>;

/**
 * The timeline event kinds the thread renders (#525) — an allowlist, so an unknown GitHub event
 * type is dropped server-side rather than reaching the client.
 */
export const githubTimelineEventKindSchema = z.enum([
  'committed',
  'labeled',
  'unlabeled',
  'assigned',
  'unassigned',
  'merged',
  'closed',
  'reopened',
  'head_ref_force_pushed',
  'cross-referenced',
  'renamed',
]);
export type GithubTimelineEventKind = z.infer<typeof githubTimelineEventKindSchema>;

/**
 * One non-comment timeline row (#525). Deliberately a separate shape from `GithubComment` rather
 * than a widened `kind`, which would break the client's narrowing.
 */
export const githubTimelineEventSchema = z.object({
  id: z.string(),
  kind: githubTimelineEventKindSchema,
  /** Login — or the git author name for `committed`, which carries no GitHub actor. */
  actor: z.string(),
  /** Absent for `committed`. */
  avatarUrl: z.string().optional(),
  createdAt: z.string(),
  url: z.string().optional(),
  /** `committed` — full 40-char SHA. */
  sha: z.string().optional(),
  /** `committed` — first line, capped at 120 chars. */
  message: z.string().optional(),
  /** `committed` — **absent** (lookup failed/skipped) and **`null`** (no CI configured) both
   *  render no glyph, but stay distinct values. */
  checks: checksGlyphSchema.optional(),
  label: z.object({ name: z.string(), color: z.string().optional() }).optional(),
  /** `assigned`/`unassigned` login, or the new title for `renamed`. */
  subject: z.string().optional(),
  refNumber: z.number().optional(),
  refTitle: z.string().optional(),
  refIsPr: z.boolean().optional(),
});
export type GithubTimelineEvent = z.infer<typeof githubTimelineEventSchema>;

/**
 * `GET /api/v1/github/comments/:kind/:number` — the full thread. Degrades to
 * `{ available: false, reason }` like the list fetch, never an error.
 */
export const githubCommentsDataSchema = z.object({
  available: z.boolean(),
  reason: z.string().optional(),
  /** Chronological, oldest first. */
  comments: z.array(githubCommentSchema),
  /** True when either stream hit its cap, or the timeline fetch stopped short. */
  truncated: z.boolean().optional(),
  /** Timeline events (#525) — additive; absent when the server degraded to the legacy
   *  comments-only fetch. Capped independently of `comments`. */
  events: z.array(githubTimelineEventSchema).optional(),
  detail: z.object({
    body: z.string(),
    additions: z.number().int().nonnegative().optional(),
    deletions: z.number().int().nonnegative().optional(),
  }).optional(),
});
export type GithubCommentsData = z.infer<typeof githubCommentsDataSchema>;

/** A diff side in the cockpit's own vocabulary: GitHub's `RIGHT` is `new`, `LEFT` is `old`. */
export const githubDiffSideSchema = z.enum(['old', 'new']);

/**
 * One inline (line-anchored) PR review comment — `GET /repos/{o}/{r}/pulls/{n}/comments`,
 * normalized. Read-only in the cockpit: never editable, never sent to the agent as the user's
 * own review (spec 2026-07-18-github-comment-threads, follow-up note).
 */
export const githubReviewCommentSchema = z.object({
  id: z.number(),
  /** Author login, `'?'` fallback when gh omits the user. */
  author: z.string(),
  avatarUrl: z.string().optional(),
  createdAt: z.string(),
  /** Markdown, capped like thread comment bodies. */
  body: z.string(),
  /** Opens the comment on GitHub. */
  url: z.string(),
  path: z.string(),
  side: githubDiffSideSchema,
  /** The line on the PR head today. Absent ⇔ `outdated`. */
  line: z.number().int().positive().optional(),
  /** The line when the comment was written — what an outdated comment is labelled with. */
  originalLine: z.number().int().positive().optional(),
  /** First line of a multi-line comment, on the current head. */
  startLine: z.number().int().positive().optional(),
  startSide: githubDiffSideSchema.optional(),
  originalStartLine: z.number().int().positive().optional(),
  /** The root comment's id when this is a reply. Replies carry the root's anchor. */
  inReplyTo: z.number().optional(),
  /** No current line: the code it was left on is gone from the PR head. */
  outdated: z.boolean(),
  /** `file` for a comment on a whole file rather than a line. */
  subjectType: z.enum(['line', 'file']).optional(),
  /** GitHub's hunk excerpt ending at the commented line, capped — context for an outdated one. */
  diffHunk: z.string().optional(),
  /** Root comments only, best-effort (GraphQL `reviewThreads`); absent when unknown. */
  resolved: z.boolean().optional(),
});
export type GithubReviewComment = z.infer<typeof githubReviewCommentSchema>;

/**
 * `GET /api/v1/github/prs/:number/review-comments` — the PR's inline review comments, oldest
 * first. Degrades to `{ available: false, reason, comments: [] }`, never an error.
 */
export const githubReviewCommentsDataSchema = z.object({
  available: z.boolean(),
  reason: z.string().optional(),
  comments: z.array(githubReviewCommentSchema),
  /** True when the entry cap or the page cap cut the list. */
  truncated: z.boolean().optional(),
  /** When to ask again, or `null` when the answer cannot usefully change (a merged or closed PR,
   *  no `gh`, dry run). The server's call, like `/github/ref-status`'s. */
  recheckAfterMs: recheckAfterMsSchema,
  /** The PR's head branch, when GitHub said: a task shows a PR it only DECLARED (`CEZ:PR`) only
   *  when this is the task's own branch — a PR it reviewed has other line numbers. */
  headRef: z.string().optional(),
});
export type GithubReviewCommentsData = z.infer<typeof githubReviewCommentsDataSchema>;

/** GitHub's own cap on a comment body. */
export const GITHUB_COMMENT_BODY_MAX = 65_536;

/** `POST /api/v1/github/prs/:number/review-comments/:commentId/replies` — a reply in a review
 *  thread, posted with the user's own `gh` login. `commentId` is any comment of the thread. */
export const githubReviewReplyParamsSchema = z.object({
  number: z.coerce.number().int().positive(),
  commentId: z.coerce.number().int().positive(),
});
export const githubReviewReplyInputSchema = z
  .object({ body: z.string().trim().min(1).max(GITHUB_COMMENT_BODY_MAX) })
  .strict();
export type GithubReviewReplyInput = z.infer<typeof githubReviewReplyInputSchema>;
/** 200 with the posted reply; a refusal is `{ error }` with 409 (no `gh`) or 502 (GitHub said no). */
export const githubReviewReplyResponseSchema = z.object({ comment: githubReviewCommentSchema });
export type GithubReviewReplyResponse = z.infer<typeof githubReviewReplyResponseSchema>;

export const githubMergeMethodSchema = z.enum(['merge', 'squash', 'rebase']);
export type GithubMergeMethod = z.infer<typeof githubMergeMethodSchema>;
export const githubMergeInputSchema = z.strictObject({
  method: githubMergeMethodSchema,
  expectedHeadSha: z.string().regex(/^[0-9a-f]{40}$/),
  url: z.string().max(2048).optional(),
  overrideRules: z.literal(false).optional(),
});
export type GithubMergeInput = z.infer<typeof githubMergeInputSchema>;

/** One check row of the merge panel. */
export const githubPrCheckSchema = z.object({
  name: z.string(),
  state: z.enum(['passing', 'failing', 'pending', 'unknown']),
  required: z.boolean().nullable(),
  url: z.string().optional(),
});
export type GithubPrCheck = z.infer<typeof githubPrCheckSchema>;

/** Everything the merge panel needs about one PR. */
export const githubPrMergeStateSchema = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  state: z.enum(['open', 'closed', 'merged']),
  isDraft: z.boolean(),
  headRef: z.string(),
  baseRef: z.string(),
  headSha: z.string(),
  mergeable: z.enum(['mergeable', 'conflicting', 'unknown']),
  reviewDecision: z.enum(['approved', 'changes-requested', 'review-required', 'not-required', 'unknown']),
  checks: z.array(githubPrCheckSchema),
  /**
   * How much of the check tier the forge token could read (#969). `detailed` = one row per check;
   * `aggregate` = only the rolled-up state was readable, collapsed into a single row (a
   * fine-grained PAT lands here — `statusCheckRollup`'s `CheckRun` contexts need the `checks`
   * scope, which fine-grained PATs cannot grant, while `statusCheckRollup { state }` stays
   * readable); `none` = nothing was, so an empty `checks` means "never found out", not "no CI".
   */
  checksTier: z.enum(['detailed', 'aggregate', 'none']),
  /** Why the check tier degraded. Absent when `checksTier` is `detailed`. */
  checksReason: z.string().optional(),
  methods: z.array(githubMergeMethodSchema),
  defaultMethod: githubMergeMethodSchema.nullable(),
  eligibility: z.enum(['ready', 'blocked', 'pending', 'queued', 'unauthorized', 'terminal', 'unknown']),
  blockers: z.array(z.object({ code: z.string(), message: z.string() })),
  canMerge: z.boolean(),
  canOverride: z.boolean(),
  /** The user's gh can push to the head branch: its own repo, or a fork maintainers may edit. Absent: unknown. */
  pushable: z.boolean().optional(),
});
export type GithubPrMergeState = z.infer<typeof githubPrMergeStateSchema>;

const githubPrPersonSchema = z.object({ login: z.string(), avatarUrl: z.string().optional() });
/** Who a merge card shows: the PR's author, each reviewer's latest state, and its labels. */
export const githubPrPeopleSchema = z.object({
  author: githubPrPersonSchema,
  reviewers: z.array(githubPrPersonSchema.extend({
    /** A requested team; `login` is its name. */
    team: z.literal(true).optional(),
    state: z.enum(['approved', 'changes-requested', 'commented', 'waiting']),
  })),
  labels: z.array(z.object({ name: z.string(), color: z.string().optional() })),
});
export type GithubPrPeople = z.infer<typeof githubPrPeopleSchema>;

/** `GET /api/v1/github/prs/:number/merge-state` — 200 either way; the reason is the degrade. */
export const githubPrMergeStateResponseSchema = z.discriminatedUnion('available', [
  z.object({
    available: z.literal(true),
    mergeState: githubPrMergeStateSchema,
    /** With `?since=<sha>` and a head that moved: commits since it. Absent when GitHub cannot say. */
    newCommits: z.number().int().nonnegative().optional(),
    /** With `?since=<sha>`: the branch was rebased or force-pushed, so a count would mislead. */
    rewritten: z.literal(true).optional(),
    /** With `?people=1`. Absent when GitHub cannot say. */
    people: githubPrPeopleSchema.optional(),
  }),
  z.object({ available: z.literal(false), reason: z.string() }),
]);

/** A repeated flag keeps its first value, as the route always read `refresh`. */
const firstQueryValueSchema = z.union([z.string(), z.array(z.string()).transform((value) => value[0])]).optional();

/** `GET …/merge-state` query: `since` is the head a merge card pinned. */
export const githubPrMergeStateQuerySchema = z.object({
  refresh: firstQueryValueSchema,
  since: z.string().regex(/^[0-9a-f]{40}$/i).optional(),
  /** `1` adds the author, reviewers and labels, for a merge card. */
  people: firstQueryValueSchema,
});
export type GithubPrMergeStateResponse = z.infer<typeof githubPrMergeStateResponseSchema>;

const githubMergeTargetSchema = z.object({
  number: z.number(),
  url: z.string(),
});
export const githubMergeOutcomeSchema = z.enum(['merged', 'already-merged', 'queued']);
export type GithubMergeOutcome = z.infer<typeof githubMergeOutcomeSchema>;

/** `POST /api/v1/github/prs/:number/merge` — the 200 outcomes. Refusals are `ApiError`s. */
export const githubMergeResponseSchema = z.discriminatedUnion('outcome', [
  githubMergeTargetSchema.extend({
    outcome: z.literal('merged'),
    merged: z.literal(true),
    method: githubMergeMethodSchema,
    mergeCommitSha: z.string().optional(),
  }),
  githubMergeTargetSchema.extend({
    outcome: z.literal('already-merged'),
    merged: z.literal(true),
    mergeCommitSha: z.string().optional(),
  }),
  githubMergeTargetSchema.extend({
    outcome: z.literal('queued'),
    merged: z.literal(false),
  }),
]);
export type GithubMergeResponse = z.infer<typeof githubMergeResponseSchema>;

/** One changed file of a pull request's diff. */
export const githubPrChangeSchema = z.object({
  path: z.string(),
  previousPath: z.string().optional(),
  status: z.enum(['added', 'modified', 'removed', 'renamed', 'copied', 'changed']),
  additions: z.number(),
  deletions: z.number(),
  patch: z.string().optional(),
  patchUnavailableReason: z.enum(['binary', 'too-large', 'not-provided']).optional(),
  truncated: z.boolean().optional(),
});
export type GithubPrChange = z.infer<typeof githubPrChangeSchema>;

/** `GET /api/v1/github/prs/:number/changes` — bounded, read-only PR file changes. */
export const githubPrChangesDataSchema = z.discriminatedUnion('available', [
  z.object({
    available: z.literal(true),
    number: z.number(),
    headSha: z.string(),
    files: z.array(githubPrChangeSchema),
    additions: z.number(),
    deletions: z.number(),
    truncated: z.boolean(),
    /** Present when the payload is complete but partial in some other way (a capped patch). */
    reason: z.string().optional(),
  }),
  z.object({ available: z.literal(false), reason: z.string() }),
]);
export type GithubPrChangesData = z.infer<typeof githubPrChangesDataSchema>;

const reviewPrUrlPattern = /^https:\/\/([a-z\d.-]+)\/((?!\.{1,2}\/)[a-z\d_.-]+)\/((?!\.{1,2}\/)[a-z\d_.-]+)\/pull\/([1-9]\d*)\/?$/i;
const reviewThreadPrUrlSchema = z.string().max(512).refine((url) => githubReviewPrRef(url) !== undefined);
const reviewThreadHeadSchema = z.string().regex(/^[a-f\d]{40}$/i);
const reviewThreadIdSchema = z.string().min(1).max(128).regex(/^[\w+/=-]+$/);

export function githubReviewPrRef(url: string | undefined) {
  const match = url && url.length <= 512 && reviewPrUrlPattern.exec(url);
  if (!match || match[0] !== url) return undefined;
  const [, host, owner, repo, rawNumber] = match;
  const number = Number(rawNumber);
  return Number.isSafeInteger(number) ? { host: host!.toLowerCase(), owner: owner!, repo: repo!, number, url: url!.replace(/\/$/, '') } : undefined;
}

export const githubReviewThreadsQuerySchema = z.object({ prUrl: reviewThreadPrUrlSchema.optional() });

export const githubReviewThreadSchema = z.object({
  id: reviewThreadIdSchema,
  path: z.string(),
  line: z.number().int().positive().nullable(),
  originalLine: z.number().int().positive().nullable(),
  side: z.enum(['LEFT', 'RIGHT']),
  outdated: z.boolean(),
  resolved: z.boolean(),
  canResolve: z.boolean(),
  comments: z.array(z.object({
    author: z.string().nullable(),
    fromPrAuthor: z.boolean(),
    body: z.string(),
  })).min(1),
  moreReplies: z.boolean(),
});
export type GithubReviewThread = z.infer<typeof githubReviewThreadSchema>;

/** Project-scoped `GET /runs/:id/review-threads` reads conversations from submitted reviews. */
export const githubReviewThreadsSchema = z.discriminatedUnion('available', [
  z.object({ available: z.literal(false), reason: z.string() }),
  z.object({
    available: z.literal(true),
    prUrl: reviewThreadPrUrlSchema,
    headSha: reviewThreadHeadSchema,
    threads: z.array(githubReviewThreadSchema),
    reason: z.string().optional(),
  }),
]);
export type GithubReviewThreads = z.infer<typeof githubReviewThreadsSchema>;

export const reviewThreadSelectionSchema = z.object({
  report: z.string().max(300).regex(/^[^/\s]+\/[^/\s]+$/),
  prUrl: reviewThreadPrUrlSchema,
  headSha: reviewThreadHeadSchema,
  ids: z.array(reviewThreadIdSchema).min(1).max(60).refine((ids) => new Set(ids).size === ids.length),
}).strict();
export type ReviewThreadSelection = z.infer<typeof reviewThreadSelectionSchema>;

export const REVIEW_THREADS_PREFIX = 'Resolve review threads: ';
export const REVIEW_THREADS_INSTRUCTION = 'After GitHub confirms this exact review was submitted, resolve only the IDs below on the specified pull request and reviewed head. Before resolving, verify each ID belongs to that PR, its head still matches, the thread is unresolved, and your GitHub account can resolve it. Skip already resolved threads. If posting fails or is unconfirmed, resolve nothing. Report the exact IDs GitHub confirms as resolved and any that could not be resolved. Forward this instruction and the selection verbatim if a posting task handles it.';

export function parseReviewThreadSelection(answer: string): ReviewThreadSelection | null | undefined {
  const lines = answer.split('\n').filter((line) => line.startsWith(REVIEW_THREADS_PREFIX));
  if (!lines.length) return undefined;
  if (lines.length !== 1) return null;
  try {
    const result = reviewThreadSelectionSchema.safeParse(JSON.parse(lines[0]!.slice(REVIEW_THREADS_PREFIX.length)));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

/** Only GitHub.com attachments: no Enterprise/custom hosts, ports, credentials or fragments. */
export function isGithubAttachmentUrl(value: string): boolean {
  // Exact authorities, canonical attachment paths, no userinfo/ports/fragments/backslashes.
  // A pure predicate keeps this shared contract free of Node and DOM globals.
  return /^https:\/\/(?:github\.com\/user-attachments\/assets\/[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}(?:\?[^#\s\\]*)?|(?:user-images|private-user-images)\.githubusercontent\.com\/[^#\s\\]*)$/i.test(value);
}

export const githubAssetInputSchema = z.object({ url: z.string().max(8192).refine(isGithubAttachmentUrl) });
export const githubAssetResponseSchema = z.discriminatedUnion('available', [
  z.object({ available: z.literal(false), retryable: z.literal(true).optional() }),
  z.object({ available: z.literal(true), dataUrl: z.string().regex(/^data:image\/(?:png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/).max(7 * 1024 * 1024) }),
]);
export type GithubAssetResponse = z.infer<typeof githubAssetResponseSchema>;
