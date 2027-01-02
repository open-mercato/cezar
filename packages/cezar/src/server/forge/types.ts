import type { RunRecord } from '../../runs/store.ts';
import type {
  ForgeKind, GithubAssetResponse, GithubItem, GithubMergeResponse, GithubPrMergeState, GithubPrPeople, GithubReviewComment, GithubReviewCommentsData, GithubReviewThreads, ReferenceStatus, RoutineResult,
} from '@open-mercato/cezar-contract';
import type { PrWatchView } from '../../pr-watch.ts';

/**
 * Forge-driver seam (cockpit-ui redesign spec §"Forge-driver seam"): every
 * code-forge integration (GitHub today, GitLab later) implements `ForgeDriver`.
 * The interface is shaped strictly around what the cockpit already does via
 * `gh` — issue/PR listing for the GitHub tab, draft-PR creation for the review
 * gate, a per-branch PR probe, and web-URL building.
 *
 * Adding a forge takes an implementation of each root-bound interface, chosen in `forgeReads`,
 * `forgeTasks`, `forgeStatuses` and `forgeReviews`, and a driver chosen in `resolveForge`. A driver alone leaves the rest on GitHub.
 */

export type { ForgeKind };

/** Availability probe result — mirrors the tab's quiet degradation contract:
 *  no CLI, no remote, offline all land on `available:false` + a human hint. */
export interface ForgeAvailability {
  available: boolean;
  /** Human-readable hint when unavailable (`gh` missing, no remote, offline…). */
  reason?: string;
}

/** One issue or pull request, flattened for the cockpit. `/api/github` serves
 *  exactly this shape (BACKWARD_COMPATIBILITY.md §2 — do not reshape). */
export type ForgeItem = GithubItem;

/** The rest of the wire shapes the seam answers with. Their contract names predate the seam. */
export type ForgeAsset = GithubAssetResponse;
export type ForgeReviewComment = GithubReviewComment;
export type ForgeReviewCommentsData = GithubReviewCommentsData;
export type ForgeReviewThreads = GithubReviewThreads;

/** One comment (or PR review summary) in an issue/PR conversation thread (#499). Served by the
 *  new `GET /api/github/comments/:kind/:number` endpoint; additive, no impact on `ForgeItem`. */
export interface ForgeComment {
  id: number;
  /** Author login, `'?'` fallback when gh omits the user. */
  author: string;
  /** https://avatars.githubusercontent.com/…, when known. */
  avatarUrl?: string;
  /** ISO timestamp. */
  createdAt: string;
  /** Markdown body, sliced to the same 8 000-char cap as item bodies. */
  body: string;
  /** `review` = a submitted PR review summary; `comment` = a conversation comment. */
  kind: 'comment' | 'review';
  /** For reviews only — drives the state chip. */
  reviewState?: 'approved' | 'changes_requested' | 'commented' | 'dismissed';
  /** html_url deep link back to the comment/review on GitHub. */
  url: string;
}

/** The timeline event kinds the thread renders (#525). An allowlist, not a denylist: a new
 *  GitHub event type is dropped rather than rendered, so it can never crash or clutter the
 *  thread. `reviewed` is deliberately absent — reviews stay sourced from `/pulls/{n}/reviews`,
 *  which is already normalized and chipped; sourcing both would render each review twice. */
export type ForgeTimelineEventKind =
  | 'committed'
  | 'labeled'
  | 'unlabeled'
  | 'assigned'
  | 'unassigned'
  | 'merged'
  | 'closed'
  | 'reopened'
  | 'head_ref_force_pushed'
  | 'cross-referenced'
  | 'renamed';

/** One non-comment row in an issue/PR timeline (#525) — a commit, label change, assignment,
 *  merge, force-push, cross-reference or rename. Additive: `ForgeComment` is untouched and its
 *  `kind` deliberately does NOT widen to cover these (widening breaks client narrowing). */
export interface ForgeTimelineEvent {
  /** `evt-${id ?? sha ?? node_id ?? index}`. Prefixed so it cannot collide with the thread's
   *  `${kind}-${id}` comment keys. `sha` sits ahead of `node_id` because `committed` rows carry
   *  both and the SHA is the natural, debuggable identifier — it is also the rollup key. */
  id: string;
  kind: ForgeTimelineEventKind;
  /** Login — or the git author name for `committed`, which carries no GitHub actor. */
  actor: string;
  /** Absent for `committed` (a git author has no avatar). */
  avatarUrl?: string;
  /** ISO-8601. Resolved per kind: `committed` reads `author.date`, everything else
   *  `created_at` — `committed` rows return `created_at: null`, and mapping it naively
   *  string-sorts every commit to the top of the thread. */
  createdAt: string;
  url?: string;
  /** `committed` — full 40-char SHA (the rollup query rejects abbreviated ones). */
  sha?: string;
  /** `committed` — first line of the message, capped at 120 chars. */
  message?: string;
  /** `committed` — rolled-up CI state. **Absent** (query failed or skipped) and **`null`** (no CI
   *  configured) both render no glyph but stay distinct values for diagnosis. */
  checks?: 'passing' | 'failing' | 'pending' | null;
  /** `labeled` / `unlabeled`. */
  label?: { name: string; color?: string };
  /** `assigned`/`unassigned` login, or the new title for `renamed`. */
  subject?: string;
  /** `cross-referenced`. */
  refNumber?: number;
  refTitle?: string;
  refIsPr?: boolean;
}

/** The `GET /api/github/comments/:kind/:number` payload — mirrors the tab's quiet-degrade
 *  contract (`available: false` + a hint, never a 5xx). */
export interface ForgeCommentsData {
  available: boolean;
  /** Human-readable hint when unavailable. */
  reason?: string;
  /** Chronological, oldest first. */
  comments: ForgeComment[];
  /** True when either stream hit its cap, or the timeline fetch stopped short. Means "not
   *  showing you everything" — not specifically "comments were cut". */
  truncated?: boolean;
  /** Timeline events (#525) — additive and optional; absent when the timeline fetch degraded to
   *  the legacy comments-only call. Capped independently of `comments`, which keeps its exact
   *  pre-#525 shape, contents and cap (BACKWARD_COMPATIBILITY.md §2). */
  events?: ForgeTimelineEvent[];
  detail?: { body: string; additions?: number; deletions?: number };
}

export interface ForgeListOptions {
  /** Bypass the driver's short cache. */
  refresh?: boolean;
  /** Max items to fetch (driver-capped). */
  limit?: number;
  issuesCursor?: string;
  prsCursor?: string;
}

/** The `GET /api/github/search` payload (#730). The list tier (`listIssues`/`listPRs`) only ever
 *  returns OPEN items, so the tab's in-memory filter structurally cannot find a closed or merged
 *  item — this is the seam that asks the forge instead of re-filtering what we already have.
 *  Mirrors the tab's quiet-degrade contract (`available: false` + a hint, never a throw/5xx). */
export interface ForgeSearchData {
  available: boolean;
  /** Human-readable hint when unavailable. */
  reason?: string;
  /** Hits in forge order, each flattened to the exact `ForgeItem` shape rows already render.
   *  `checks` is `null` and `additions`/`deletions` may be absent — the search tier does not pay
   *  for CI rollups or diffstats (same rationale as the list tier since #664). */
  items: ForgeItem[];
  /** True when the hit list hit the driver's cap, so the caller can say "showing the first N". */
  truncated?: boolean;
  /** `label name → 6-hex color` for the labels these hits carry. A closed PR often wears labels
   *  that no open item does, so its chips would otherwise render neutral; absent when the search
   *  degraded or the forge reports no colors. */
  labelColors?: Record<string, string>;
}

/** Where an existing branch's PR stands — feeds the Create PR → View PR flip. */
export interface ForgePrStatus {
  number: number;
  url: string;
  state: 'open' | 'merged' | 'closed';
  isDraft: boolean;
  checks: 'passing' | 'failing' | 'pending' | null;
}

export type ForgeMergeMethod = 'merge' | 'squash' | 'rebase';

export interface ForgePrCheck {
  name: string;
  state: 'passing' | 'failing' | 'pending' | 'unknown';
  required: boolean | null;
  url?: string;
}

export interface ForgePrMergeState {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed' | 'merged';
  isDraft: boolean;
  headRef: string;
  baseRef: string;
  headSha: string;
  mergeable: 'mergeable' | 'conflicting' | 'unknown';
  reviewDecision: 'approved' | 'changes-requested' | 'review-required' | 'not-required' | 'unknown';
  checks: ForgePrCheck[];
  /**
   * How much of the check tier the token could actually read (#969):
   *
   * - `detailed` — one row per check, names and links included.
   * - `aggregate` — only the rolled-up state was readable, collapsed into a single row. A
   *   fine-grained PAT lands here: `statusCheckRollup`'s `CheckRun` contexts need the `checks`
   *   scope, which fine-grained PATs cannot grant at all, while `statusCheckRollup { state }`
   *   stays readable.
   * - `none` — neither was readable; `checks` is empty because nothing was found out, NOT because
   *   the pull request has no CI.
   */
  checksTier: 'detailed' | 'aggregate' | 'none';
  /** Why the check tier degraded — the first line of the failure, for the panel to show. Absent
   *  when `checksTier` is `detailed`. */
  checksReason?: string;
  methods: ForgeMergeMethod[];
  defaultMethod: ForgeMergeMethod | null;
  eligibility: GithubPrMergeState['eligibility'];
  blockers: Array<{ code: string; message: string }>;
  canMerge: boolean;
  canOverride: boolean;
  /** The user's gh can push to the head branch (its own repo, or a fork maintainers may edit). Absent: unknown. */
  pushable?: boolean;
}

export type ForgePrMergeStateResult =
  | { available: true; mergeState: ForgePrMergeState }
  | { available: false; reason: string };

export interface ForgeMergeInput {
  method: ForgeMergeMethod;
  expectedHeadSha: string;
  url?: string | undefined;
  /**
   * The manager's automatic merge only, never the HTTP route: when a missing required review is
   * the one blocker and GitHub says the user may bypass it, merge with `gh pr merge --admin`.
   */
  admin?: boolean;
  /**
   * A merge the user approved on its card: when GitHub blocks it on branch rules alone (a review,
   * a failing or pending check) and says the user may bypass them, merge with `--admin`.
   */
  userApproved?: boolean;
}

export type ForgeMergeRefusal = {
  merged: false;
  status: 403 | 404 | 409 | 502;
  error: string;
  code?: string;
  current?: ForgePrMergeState;
};

/** `bypassed`: merged with `--admin` (`ForgeMergeInput.admin`/`userApproved`); `bypassedRules` says which rules, in plain words. */
export type ForgeMergeResult = (GithubMergeResponse & { bypassed?: true; bypassedRules?: string }) | ForgeMergeRefusal;

export interface ForgePrChange {
  path: string;
  previousPath?: string;
  status: 'added' | 'modified' | 'removed' | 'renamed' | 'copied' | 'changed';
  additions: number;
  deletions: number;
  patch?: string;
  patchUnavailableReason?: 'binary' | 'too-large' | 'not-provided';
  truncated?: boolean;
}

export type ForgePrDiffResult =
  | {
      available: true;
      number: number;
      headSha: string;
      files: ForgePrChange[];
      additions: number;
      deletions: number;
      truncated: boolean;
      reason?: string;
    }
  | { available: false; reason: string };
export type ForgeRefKind = 'repo' | 'issue' | 'pr' | 'branch' | 'commit';

export type DraftPrOutcome =
  | { ok: true; url: string; dryRun: boolean; /** the branch already had an open PR; the push updated it */ updated?: boolean }
  | { ok: false; error: string };

export interface DraftPrInput {
  run: RunRecord;
  /** The task's handoff.md — becomes the PR body (goal + progress skim). */
  handoffText: string;
  /** Open it as a draft. Absent = draft — what every caller got before this flag existed. */
  draft?: boolean;
  /** Immutable commit authorized by the staged harness review. */
  reviewedSha?: string;
  /** Push the task branch to its existing PR without trying to create a second PR. */
  updateExisting?: boolean;
}

/** Purpose-specific creation feed; independent of open lists and relevance search. */
export interface ForgeRecentCreatedData {
  available: boolean;
  reason?: string;
  items: Array<{ number: number; title: string; createdAt: string; url: string }>;
  truncated?: boolean;
}

/** The forge says this pull request does not exist, so a route answers 404 instead of degrading. */
export class ForgePrNotFoundError extends Error {}

/** The forge tab's list. `/api/github` serves exactly this shape. */
export interface ForgeListData {
  available: boolean;
  /** Human-readable hint when unavailable (`gh` missing, no remote, offline…). */
  reason?: string;
  /** owner/name, when known. */
  repo?: string;
  syncedAt?: string;
  issues: ForgeItem[];
  prs: ForgeItem[];
  /** Repo-wide map of label name → 6-hex color (no `#`), so the UI can tint chips like GitHub
   *  does. Additive (BACKWARD_COMPATIBILITY): absent on old payloads, chips fall back to neutral. */
  labelColors?: Record<string, string>;
  issuesTotal?: number;
  prsTotal?: number;
  issuesNextCursor?: string | null;
  prsNextCursor?: string | null;
}

/** Where each side of the list resumes. */
export type ForgeListCursors = { issuesCursor?: string; prsCursor?: string; issuesDone?: boolean; prsDone?: boolean };

export type ForgeChecksData =
  | { available: true; checks: Record<number, 'passing' | 'failing' | 'pending' | null> }
  | { available: false; reason: string };

export type ForgeRefStatusData =
  | {
      available: true;
      prs: Record<number, ReferenceStatus>;
      issues: Record<number, ReferenceStatus>;
      /** The OPEN pull requests among them that do not merge into their base — the second axis,
       *  never folded into a status. Optional on the wire, and absent means "nothing is known"
       *  rather than "no conflicts"; see `conflicts` in the contract. */
      conflicts?: number[];
      /** The OPEN pull requests whose mergeability the forge is still computing. */
      mergeUnknown?: number[];
      mergeReady?: Record<number, string>;
      /** When to ask again, or `null` when nothing here can change. See `recheckAfterMs` in the
       *  contract for why the SERVER answers this. */
      recheckAfterMs: number | null;
    }
  | { available: false; reason: string; recheckAfterMs: number | null };

/**
 * The cockpit's forge reads, bound to a repo root alone: the forge CLI finds the repository from
 * its remotes, so these work where `resolveForge` has no parseable host. None throws unless noted;
 * an unreachable forge answers `available: false`.
 */
export interface ForgeReads {
  readonly kind: ForgeKind;
  /** Open issues and pull requests in one payload, for the forge tab. */
  listItems(opts?: { refresh?: boolean; limit?: number; cursors?: ForgeListCursors }): Promise<ForgeListData>;
  /** Issues/PRs in ANY state (#730): the escape hatch from the open-only list tier. */
  searchItems(kind: 'issue' | 'pr', query: string, opts?: { limit?: number }): Promise<ForgeSearchData>;
  /** An issue or PR conversation with its timeline (#499, #525). */
  comments(kind: 'issue' | 'pr', number: number, opts?: { refresh?: boolean }): Promise<ForgeCommentsData>;
  /** The rolled-up checks glyph of each PR (#664). */
  prChecks(numbers: number[]): Promise<ForgeChecksData>;
  /** Chip status for a batch of refs. `checkedAfter` rejects cached answers read before it. */
  refStatuses(refs: { prs?: number[]; issues?: number[] }, opts?: { checkedAfter?: number }): Promise<ForgeRefStatusData>;
  /** Bounded, read-only file changes. Throws `ForgePrNotFoundError` for a missing pull request. */
  prDiff(number: number, opts?: { refresh?: boolean }): Promise<ForgePrDiffResult>;
  /** An attachment image, fetched with the user's forge sign-in. */
  asset(url: string): Promise<ForgeAsset>;
}

export type HeadChecksVerdict =
  | { kind: 'unavailable' }
  | { kind: 'stale'; headOid: string }
  | { kind: 'conflict' }
  | { kind: 'checks'; glyph: 'passing' | 'failing' | 'pending' | null };

export interface PrEndState { state: 'OPEN' | 'MERGED' | 'CLOSED'; headRefName: string; headRefOid: string }

/** Where a PR from this task belongs — exactly where `createPR` opens it (#1383: a
 *  fork clone targets the canonical repo, not the fork). `findBranchPr` looks the agent's PR up there. */
export interface PrTarget {
  /** `host/owner/name` for `--repo`; absent when the base remote's URL cannot be parsed. */
  repo?: string;
  /** `--head`: the branch, owner-qualified when it is pushed to a fork. */
  head: string;
  /** `--base`; absent for a raw-sha base (the forge then uses the repo default). */
  base?: string;
  /** The remote to push the branch to. */
  pushRemote: string;
}

type ForgeWriteOutcome = { ok: true } | { ok: false; error: string };

/**
 * What a task and its watches do with a pull request, bound to a repo root like `ForgeReads`.
 * Nothing here throws: a write answers a one-line error, a read `null`/`undefined` for "cannot
 * tell", which a caller must never take as a verdict.
 */
export interface ForgeTasks {
  readonly kind: ForgeKind;
  /** Autosave, push and open the task's PR (spec 009), a draft unless told otherwise. */
  createPR(input: DraftPrInput): Promise<DraftPrOutcome>;
  updatePR(pr: number | string, changes: { ready?: boolean; addLabels?: string[]; reviewers?: string[] }): Promise<ForgeWriteOutcome>;
  comment(kind: 'issue' | 'pr', number: number, body: string): Promise<ForgeWriteOutcome>;
  /** Where the task's PR belongs: the repo, head and base `createPR` uses (#1383). */
  resolvePrTarget(run: { branch?: string; baseBranch?: string }): Promise<PrTarget | null>;
  /** The open PR whose head is this target's branch. */
  findBranchPr(target: PrTarget): Promise<{ url: string; number: number } | null>;
  /** Asked before a branch is deleted: `null` keeps it. */
  branchHasOpenPr(branch: string): Promise<boolean | null>;
  repoHandle(): Promise<{ owner: string; name: string } | null>;
  /** State and head, for the merged-branch refork. */
  prEndState(number: number): Promise<PrEndState | null>;
  /** The CI verdict for one exact commit (#1533). */
  prHeadChecks(number: number, sha: string): Promise<HeadChecksVerdict>;
  /** The PR as `pr-watch.ts` compares it. */
  prWatchView(number: number): Promise<PrWatchView | null>;
  /** Everything a parked monitor waits on, as one comparable string (#2040). */
  prWatchFingerprint(number: number): Promise<string | null>;
  /** The chat's PR lookup: state and head branch only. */
  prRoutingInfo(number: number): Promise<{ headRef?: string; state: 'open' | 'closed' | 'merged' } | undefined>;
  prHeadSha(number: number): Promise<string | null>;
  /** `prHeadSha` from cache alone; `undefined` when only the forge could tell. */
  peekPrHeadSha(number: number): string | null | undefined;
  /** The ref the forge keeps for a PR's head on the base repository. */
  prHeadRef(number: number): string;
}

export interface ForgeRepoRef {
  host?: string;
  owner: string;
  repo: string;
}

/** What one number turned out to be, and where it stands. `kind` is the forge's answer, not the
 *  caller's guess. */
export interface ResolvedReference {
  kind: 'pr' | 'issue';
  status: ReferenceStatus;
  headSha?: string;
  title?: string;
  url?: string;
  /** Where this pull request stands on the OTHER axis, or absent when the question does not
   *  apply (an issue, a merged or closed PR). Deliberately not folded into `status`; see
   *  `conflicts` in the contract. `unknown` is kept as a value rather than
   *  collapsed into "not conflicting", because it is the difference between an answer and a
   *  question the forge has not finished answering. */
  mergeable?: 'mergeable' | 'conflicting' | 'unknown';
  mergeReady?: true;
  /** A merged or closed PR: when it ended (`mergedAt`, else `closedAt`). */
  endedAt?: string;
  approved?: true;
  supersededBy?: string;
  /** Cached CI check rollup (`passing` / `failing` / `pending`), when present on the PR head commit. */
  checks?: 'passing' | 'failing' | 'pending';
}

/** A pull request found by its head branch. */
export interface ForgeBranchPr {
  number: number;
  url: string;
  title?: string;
  status: 'open' | 'draft' | 'merged' | 'closed';
  updatedAt: string;
  checkedAt: number;
  endedAt?: string;
  headSha?: string;
  basePr?: { number: number; url: string };
}

/** One repository's pull request, whatever remotes the project has. */
export type ForgePrRef = ForgeRepoRef & { number: number };

/**
 * Pull request states that goals, question cards, chips and the attention list share. The `cached`
 * reads and `exact` never reach the forge: a missing answer means unknown, not closed.
 */
export interface ForgeStatuses {
  readonly kind: ForgeKind;
  /** The repository a bare `#N` in this project means. */
  projectRepo(): Promise<ForgeRepoRef | undefined>;
  /** Read these PRs of one exact repository into the cache `exact` answers from, at most `FORGE_REF_STATUS_MAX`.
   *  `acceptAgeMs` serves an answer past its TTL, still bounded by `checkedAfter`. */
  refreshExact(numbers: number[], repo: ForgeRepoRef, opts?: { checkedAfter?: number; acceptAgeMs?: number }): Promise<ForgeRefStatusData>;
  exact(pr: ForgePrRef): (ResolvedReference & { checkedAt: number }) | undefined;
  forgetExact(pr: ForgePrRef): void;
  /** The PRs of each head branch. An empty list means none; an absent entry means unknown. */
  branchPrs(branches: readonly string[]): Promise<Map<string, ForgeBranchPr[]>>;
  cachedBranchPrs(branch: string): ForgeBranchPr[] | undefined;
  cachedPr(number: number): { status: ReferenceStatus; checkedAt: number; endedAt?: string; title?: string; url?: string } | undefined;
  cachedRefs(numbers: Iterable<number>): {
    prs: Record<number, ReferenceStatus>; issues: Record<number, ReferenceStatus>; prChecks?: Record<number, 'passing' | 'failing' | 'pending'>;
  };
  cachedPrEnds(numbers: Iterable<number>): Record<number, { state: 'merged' | 'closed'; endedAt?: string }>;
  /** Called where cezar itself changed the pull request, so the next read is live. */
  forgetRef(number: number): void;
}

/** Review conversations on a pull request. Publishing a review goes through `ReviewForge`. */
export interface ForgeReviews {
  readonly kind: ForgeKind;
  comments(number: number, opts?: { refresh?: boolean; head?: string | undefined }): Promise<ForgeReviewCommentsData>;
  reply(number: number, commentId: number, body: string): Promise<{ ok: true; comment: ForgeReviewComment } | { ok: false; status: 409 | 502; error: string }>;
  /** Earlier threads of the PR this review task is about. */
  threads(run: RunRecord, prUrl?: string): Promise<ForgeReviewThreads>;
  /** The one review this text links that was posted on the attempt's PR, head and time window. */
  findPosted(run: RunRecord, text: string, attempt: ReviewAttempt): Promise<Extract<RoutineResult, { kind: 'review-posted' }> | undefined>;
}

export interface ReviewAttempt { number: number; headSha: string; since: string; finishedAt: string }

export interface ForgeDriver extends ForgeReads {
  /** Workspace dashboard's Recent results feed (optional, so the seam stays additive): a
   *  driver without it simply has no creation feed, and callers must go through `resolveForge`
   *  to reach one — never construct a driver directly, or a future forge silently bypasses the
   *  host allowlist that keeps this feed from mistaking a non-GitHub remote for GitHub. */
  recentCreated?(kind: 'issue' | 'pr', sinceDate: string): Promise<ForgeRecentCreatedData>;
  /** Cheap, cached availability probe. May shell out (used by the GitHub tab). */
  detect(): Promise<ForgeAvailability>;
  /** Non-blocking availability for the health path: cached result, or null while warming — never
   *  shells out on the read (keeps /api/health under the bookmarklet's latency budget). */
  detectCached(): ForgeAvailability | null;
  /** Complete issue report for host-side task context; never throws. */
  getIssue?(number: number): Promise<{ available: true; title: string; body: string; url: string } | { available: false; reason: string }>;
  listIssues(opts?: ForgeListOptions): Promise<ForgeItem[]>;
  listPRs(opts?: ForgeListOptions): Promise<ForgeItem[]>;
  /** The branch's open/merged PR, or null when none (or the forge is down). */
  prStatus(branch: string): Promise<ForgePrStatus | null>;
  prMergeState?(number: number, opts?: { refresh?: boolean }): Promise<ForgePrMergeStateResult>;
  /** The PR's author, reviewers and labels. Undefined when the forge cannot say. */
  prPeople?(number: number, opts?: { refresh?: boolean }): Promise<GithubPrPeople | undefined>;
  mergePR?(number: number, input: ForgeMergeInput, stillApproved?: () => boolean): Promise<ForgeMergeResult>;
  /** How `to` relates to `from`: new commits on top, or a rewritten branch. Undefined when the forge cannot say. */
  commitsSince?(from: string, to: string): Promise<{ newCommits: number } | { rewritten: true } | undefined>;
  /** Web URL for a ref on the forge, or null when the remote isn't parseable. */
  viewUrl(kind: ForgeRefKind, ref: string | number): string | null;
}
