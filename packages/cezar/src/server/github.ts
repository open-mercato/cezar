/**
 * Thin delegate — the gh-CLI listing logic moved behind the forge-driver seam
 * (`src/server/forge/github.ts`, cockpit-ui redesign spec §"Forge-driver
 * seam"). Kept so existing imports and the protected `/api/github` response
 * shape (BACKWARD_COMPATIBILITY.md §2) stay exactly as they were. The reads
 * themselves are reached only through `forgeReads(root)`.
 */
export {
  forgetGithubListCache,
  fetchGithubReviewComments,
  replyToReviewComment,
  forgetRefStatus,
  readCachedPrEnds,
  readCachedRefStatuses,
  refNumberFromUrl,
  GH_MAX_LIMIT,
  GH_CHECKS_MAX,
  GH_SEARCH_MAX,
  GH_REF_STATUS_MAX,
} from './forge/github.ts';
export type {
  GithubItem,
  ReferenceStatus,
} from './forge/github.ts';
export type {
  ForgeListData as GithubData,
  ForgeChecksData as GithubChecksData,
  ForgeRefStatusData as GithubRefStatusData,
  ForgeComment,
  ForgeSearchData,
  ForgeCommentsData,
  ForgeTimelineEvent,
  ForgeTimelineEventKind,
  ForgePrDiffResult,
  ForgePrChange,
} from './forge/types.ts';
