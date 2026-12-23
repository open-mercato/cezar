import type { ForgeTerms, ReviewPublishReceipt } from '@open-mercato/cezar-contract';

/** One pull request at an exact address, read from its URL. */
export type ReviewTarget = { host: string; owner: string; repo: string; number: number; url: string };
export type ReviewAction = 'approve' | 'comment' | 'request-changes';
export type ReviewLineComment = { path: string; line: number; side: 'LEFT' | 'RIGHT'; body: string };

export class ReviewForgeHttpError extends Error {
  constructor(
    message: string, readonly status: number, readonly retryAfterMs?: number,
    readonly secondaryLimit = false, readonly forgeReason?: string,
  ) { super(message); }
}
export class ReviewForgeNetworkError extends Error {}

export interface ReviewPullRequest {
  state: 'open' | 'closed';
  /** Absent when the forge did not say. */
  merged?: boolean | undefined;
  headSha: string;
  baseSha?: string | undefined;
}

export interface PostedReview {
  id: number;
  /** Created but not submitted: only its author sees it. */
  pending: boolean;
  author?: string | undefined;
  headSha?: string | undefined;
  submittedAt?: string | undefined;
}

export interface PostedComment {
  id: number;
  url: string;
  body: string;
  createdAt: string;
}

/**
 * What publishing a review needs from a code host. Reads retry inside; a write sends exactly one
 * request, in the same turn it is called, so the caller's last approval check still holds. The
 * claims, journal and retry of writes stay in `review-publish-task.ts`.
 */
export interface ReviewForge {
  readonly terms: ForgeTerms;
  reviewUrl(prUrl: string, id: number): string;
  /** `undefined` when the answer is not this exact pull request. */
  pullRequest(target: ReviewTarget): Promise<ReviewPullRequest | undefined>;
  /** Patch by file; `undefined` for a file sent without one. `complete` is false for a capped list. */
  patches(target: ReviewTarget): Promise<{ patches: Map<string, string | undefined>; complete: boolean }>;
  /** The signed-in account's login. */
  viewer(host: string): Promise<string>;
  review(target: ReviewTarget, id: number): Promise<PostedReview>;
  /** The first pages of the pull request's reviews. */
  reviews(target: ReviewTarget): Promise<PostedReview[]>;
  /** The review at this link, once it matches the receipt's action, head and time. */
  publishedReview(
    receipt: Exclude<ReviewPublishReceipt, { status: 'discarded' }>, url: string,
    options: { expectedCommit?: string | undefined; allowTrialReadback?: boolean; createdReviewId?: number | undefined; withBody?: boolean },
  ): Promise<{ review: { reviewUrl: string; submittedAt: string }; body?: string | undefined } | undefined>;
  /** A review's line comments, or `undefined` when they cannot all be placed. */
  reviewComments(target: ReviewTarget, id: number): Promise<ReviewLineComment[] | undefined>;
  comment(target: ReviewTarget, id: number): Promise<PostedComment>;
  /** The first comment since then that matches. Throws when there are too many to check. */
  findComment(target: ReviewTarget, since: string, matches: (comment: PostedComment & { author?: string | undefined }) => boolean): Promise<PostedComment | undefined>;
  /** Which of these threads are resolved on this pull request at this head. */
  resolvedThreads(target: ReviewTarget, headSha: string, ids: string[]): Promise<string[]>;

  /** No `action` leaves the review pending, for `submitReview`. Answers its id. */
  createReview(target: ReviewTarget, review: { headSha: string; comments: ReviewLineComment[]; body?: string | undefined; action?: ReviewAction | undefined }): Promise<number>;
  submitReview(target: ReviewTarget, id: number, action: ReviewAction): Promise<number>;
  createComment(target: ReviewTarget, body: string): Promise<number>;
  /** Throws unless the forge confirms the thread is resolved. */
  resolveThread(target: ReviewTarget, id: string): Promise<void>;
}
