import { execFile } from '../../core/process-launch.ts';
import { ghEnv } from '../../core/gh-env.ts';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { link, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { githubReviewPrRef, REFERENCE_STATUS_MAX, type GithubReviewComment, type GithubReviewCommentsData } from '@open-mercato/cezar-contract';
import { autosaveCommit, taskRemotes } from '../../git-worktree.ts';
import { parseRemote, splitRemoteRef } from '../../git-remotes.ts';
import { GITHUB_COM, isGithubHost } from '../../github-hosts.ts';
import { LifecycleConflictError, withLifecycleFileLock } from '../../worktree-lifecycle/store.ts';
import { baseDivergence, rewriteLeaseArg } from '../git-changes.ts';
import { getRepoInfo } from '../git.ts';
import { fetchIssueMetadata } from './github-issue-metadata.ts';
import { reportPrClosed, reportPrObservation } from './pr-closed.ts';
import type { PrWatchView } from '../../pr-watch.ts';
import {
  applyResolved,
  mockGithubReviewComments,
  mockReviewReply,
  normalizeReviewComments,
  parseReviewThreads,
  REVIEW_COMMENT_MAX_PAGES,
  REVIEW_RECHECK_RETRY_MS,
  reviewCommentsRecheckAfter,
  reviewThreadsQuery,
  type ReviewThreadsInfo,
} from './github-review-comments.ts';
import type {
  DraftPrInput,
  DraftPrOutcome,
  ForgeAvailability,
  ForgeComment,
  ForgeCommentsData,
  ForgeDriver,
  ForgeItem,
  ForgeMergeInput,
  ForgeMergeMethod,
  ForgeMergeRefusal,
  ForgeMergeResult,
  ForgePrCheck,
  ForgePrMergeState,
  ForgePrMergeStateResult,
  ForgePrStatus,
  ForgePrDiffResult,
  ForgeRefKind,
  ForgeRecentCreatedData,
  ForgeSearchData,
  ForgeTimelineEvent,
  ForgeTimelineEventKind,
} from './types.ts';

/**
 * The GitHub forge driver — all `gh`-CLI logic in one place, moved here from
 * `src/server/github.ts` (tab listing) and `src/server/pr.ts` (draft PRs)
 * behind the `ForgeDriver` seam. Those modules remain as thin delegates.
 * `/api/github`'s response shape is this driver's serialization and is
 * protected by BACKWARD_COMPATIBILITY.md — additive changes only.
 */

const exec = promisify(execFile);

export const GH_PR_DIFF_FILE_CAP = 300;
export const GH_PR_PATCH_CAP = 512 * 1024;
export const GH_PR_DIFF_JSON_CAP = 4 * 1024 * 1024;

const ghPrFileSchema = z.object({
  filename: z.string().min(1),
  previous_filename: z.string().optional(),
  status: z.enum(['added', 'modified', 'removed', 'renamed', 'copied', 'changed']),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  patch: z.string().optional(),
});
const ghPrHeadSchema = z.object({ headRefOid: z.string().regex(/^[0-9a-f]{40}$/i) });

export class GithubPrNotFoundError extends Error {}

const prDiffCache = new Map<string, { at: number; data: ForgePrDiffResult }>();

export type PrFilesPageRunner = (page: number) => Promise<string>;

/** Fetch no more than the three GitHub pages represented by the public 300-file response cap. */
export async function fetchPrFilePages(runPage: PrFilesPageRunner): Promise<unknown[]> {
  const rows: unknown[] = [];
  for (let page = 1; page <= GH_PR_DIFF_FILE_CAP / 100; page++) {
    const next = z.array(z.unknown()).parse(JSON.parse(await runPage(page)));
    rows.push(...next);
    if (next.length < 100) break;
  }
  return rows;
}

export async function fetchGithubPrDiff(
  repoRoot: string,
  number: number,
  refresh = false,
): Promise<ForgePrDiffResult> {
  if (process.env.CEZ_DRY_RUN === '1') return mockGithubPrDiff(number);
  try {
    const head = ghPrHeadSchema.parse(
      JSON.parse(await gh(repoRoot, ['pr', 'view', String(number), '--json', 'headRefOid'])),
    ).headRefOid;
    const key = `${repoRoot}\0${number}\0${head}`;
    const hit = prDiffCache.get(key);
    if (!refresh && hit && Date.now() - hit.at < CACHE_MS) return hit.data;
    const rows = z.array(ghPrFileSchema).parse(
      await fetchPrFilePages((page) =>
        gh(repoRoot, ['api', `repos/{owner}/{repo}/pulls/${number}/files?per_page=100&page=${page}`], 30_000),
      ),
    );
    const limited = rows.slice(0, GH_PR_DIFF_FILE_CAP);
    // A full third page may have a successor. Without fetching a 301st file, conservatively call
    // the response partial rather than claiming completeness we cannot prove.
    let responseTruncated = rows.length >= GH_PR_DIFF_FILE_CAP;
    const reasons: string[] = responseTruncated ? [`Only the first ${GH_PR_DIFF_FILE_CAP} files are shown.`] : [];
    const files = limited.map((row) => {
      let patch = row.patch;
      let truncated = false;
      let patchUnavailableReason: 'binary' | 'too-large' | 'not-provided' | undefined;
      if (patch !== undefined && Buffer.byteLength(patch, 'utf8') > GH_PR_PATCH_CAP) {
        patch = undefined;
        truncated = true;
        patchUnavailableReason = 'too-large';
        responseTruncated = true;
      } else if (patch === undefined) {
        patchUnavailableReason = row.additions === 0 && row.deletions === 0 ? 'binary' : 'not-provided';
      }
      return {
        path: row.filename,
        ...(row.previous_filename ? { previousPath: row.previous_filename } : {}),
        status: row.status,
        additions: row.additions,
        deletions: row.deletions,
        ...(patch !== undefined ? { patch } : {}),
        ...(patchUnavailableReason ? { patchUnavailableReason } : {}),
        ...(truncated ? { truncated: true } : {}),
      };
    });
    let kept = files;
    while (
      kept.length > 0 &&
      Buffer.byteLength(JSON.stringify({ available: true, number, headSha: head, files: kept }), 'utf8') >
        GH_PR_DIFF_JSON_CAP
    ) {
      kept = kept.slice(0, -1);
      responseTruncated = true;
    }
    if (kept.length < files.length) reasons.push('The response size limit omitted some files.');
    if (files.some((file) => file.truncated)) reasons.push('One or more patches exceeded the per-file limit.');
    const data: ForgePrDiffResult = {
      available: true,
      number,
      headSha: head,
      files: kept,
      additions: rows.reduce((sum, row) => sum + row.additions, 0),
      deletions: rows.reduce((sum, row) => sum + row.deletions, 0),
      truncated: responseTruncated,
      ...(reasons.length ? { reason: reasons.join(' ') } : {}),
    };
    prDiffCache.set(key, { at: Date.now(), data });
    while (prDiffCache.size > 50) prDiffCache.delete(prDiffCache.keys().next().value!);
    return data;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/HTTP 404|Could not resolve to a PullRequest|no pull requests found/i.test(message)) {
      throw new GithubPrNotFoundError(`Pull request #${number} was not found`);
    }
    return {
      available: false,
      reason: /ENOENT/.test(message)
        ? 'gh CLI not found — install it and run `gh auth login`'
        : firstLine(message),
    };
  }
}

function mockGithubPrDiff(number: number): ForgePrDiffResult {
  return {
    available: true,
    number,
    headSha: '0123456789abcdef0123456789abcdef01234567',
    additions: 15,
    deletions: 4,
    truncated: true,
    reason: 'One or more patches were not provided by GitHub.',
    files: [
      { path: 'src/session.ts', status: 'modified', additions: 8, deletions: 3, patch: '@@ -1,3 +1,4 @@\n-old\n+new\n context' },
      { path: 'src/new-name.ts', previousPath: 'src/old-name.ts', status: 'renamed', additions: 7, deletions: 1, patch: '@@ -1 +1 @@\n-old name\n+new name' },
      { path: 'assets/logo.png', status: 'modified', additions: 0, deletions: 0, patchUnavailableReason: 'binary' },
      { path: 'generated/output.txt', status: 'modified', additions: 0, deletions: 0, patchUnavailableReason: 'too-large', truncated: true },
    ],
  };
}

/** One GitHub issue or pull request, flattened for the cockpit's GitHub tab. */
export type GithubItem = ForgeItem;

export interface GithubData {
  available: boolean;
  /** Human-readable hint when unavailable (`gh` missing, no remote, offline…). */
  reason?: string;
  /** owner/name, when known. */
  repo?: string;
  syncedAt?: string;
  issues: GithubItem[];
  prs: GithubItem[];
  /** Repo-wide map of label name → 6-hex color (no `#`), so the UI can tint chips like GitHub
   *  does. Additive (BACKWARD_COMPATIBILITY): absent on old payloads, chips fall back to neutral. */
  labelColors?: Record<string, string>;
  issuesTotal?: number;
  prsTotal?: number;
  issuesNextCursor?: string | null;
  prsNextCursor?: string | null;
}

// `gh … --json` output — validated at the boundary, extras stripped.
const ghAuthor = z.object({ login: z.string() }).nullish();
// `color` is the 6-hex GitHub label color (no `#`), '' when gh omits it.
const ghLabel = z.object({ name: z.string(), color: z.string().default('') });
const ghIssueSchema = z.object({
  number: z.number(),
  title: z.string(),
  author: ghAuthor,
  createdAt: z.string(),
  labels: z.array(ghLabel).default([]),
  body: z.string().nullish(),
  url: z.string(),
});
// One check run's `gh --json statusCheckRollup` entry — every field optional/nullish because
// gh's shape varies by check provider (exported so #400's unit tests can build fixtures).
export const ghCheckRunSchema = z.object({
  state: z.string().nullish(),
  status: z.string().nullish(),
  conclusion: z.string().nullish(),
});
const ghStatusCheckRollup = z.array(ghCheckRunSchema).nullish();

// The list tier no longer requests `statusCheckRollup` (#664) — it is hydrated lazily per
// on-screen PR row (`fetchGithubChecks`). `checks` is set to `null` on list rows; the schema
// keeps no rollup field because the list call never asks for it.
const ghPrSchema = ghIssueSchema.extend({
  isDraft: z.boolean().default(false),
  additions: z.number().default(0),
  deletions: z.number().default(0),
});

const ghListNodeSchema = z.object({
  number: z.number(),
  title: z.string(),
  author: ghAuthor,
  createdAt: z.string(),
  // GraphQL `labels` is a connection (`{ nodes }`), not the flat array `gh … --json` returns.
  labels: z.preprocess(
    (v) => (v && typeof v === 'object' && 'nodes' in v ? (v as { nodes: unknown }).nodes : v),
    z.array(ghLabel).default([]),
  ),
  url: z.string(),
  comments: z.object({ totalCount: z.number().int().nonnegative() }).optional(),
  isDraft: z.boolean().default(false),
  additions: z.number().optional(),
  deletions: z.number().optional(),
  isCrossRepository: z.boolean().optional(),
  maintainerCanModify: z.boolean().optional(),
});

const ghListPageSchema = z.object({
  totalCount: z.number().int().nonnegative(),
  nodes: z.array(ghListNodeSchema),
  pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() }),
});

const ghListResponseSchema = z.object({
  issues: ghListPageSchema,
  pullRequests: ghListPageSchema,
});

export function parseGithubListPage(out: string): z.infer<typeof ghListResponseSchema> {
  const parsed = JSON.parse(out) as { data?: { repository?: unknown } };
  return ghListResponseSchema.parse(parsed?.data && (parsed.data as { repository?: unknown }).repository);
}
const ghPrViewSchema = z.object({
  number: z.number(),
  url: z.string(),
  state: z.string().default('OPEN'),
  isDraft: z.boolean().default(false),
  statusCheckRollup: ghStatusCheckRollup,
});

// A classic commit status (`StatusContext`) names itself `context` and links `targetUrl`, a check run
// `name`/`detailsUrl`: read as one shape, a required status context was never found and read as pending.
const mergeCheckSchema = z.object({
  name: z.string().nullish(),
  context: z.string().nullish(),
  state: z.string().nullish(),
  status: z.string().nullish(),
  conclusion: z.string().nullish(),
  detailsUrl: z.string().nullish(),
  targetUrl: z.string().nullish(),
}).transform(({ name, context, detailsUrl, targetUrl, ...rest }) => ({
  ...rest,
  name: name || context || 'Check',
  ...(detailsUrl ?? targetUrl ? { detailsUrl: detailsUrl ?? targetUrl } : {}),
}));
const mergePrSchema = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  state: z.string(),
  isDraft: z.boolean().default(false),
  headRefName: z.string(),
  baseRefName: z.string(),
  headRefOid: z.string().regex(/^[0-9a-f]{40}$/),
  mergeable: z.string().nullish(),
  mergeStateStatus: z.string().nullish(),
  reviewDecision: z.string().nullish(),
  statusCheckRollup: z.array(mergeCheckSchema).nullish(),
  isCrossRepository: z.boolean().nullish(),
  maintainerCanModify: z.boolean().nullish(),
});
/** The check detail, fetched on its OWN `gh pr view` call (#969) so that a token which cannot read
 *  `statusCheckRollup`'s contexts loses only the detail, never the merge state around it. */
const mergeChecksSchema = z.object({
  statusCheckRollup: z.array(mergeCheckSchema).nullish(),
});
const repoMergePolicySchema = z.object({
  allow_merge_commit: z.boolean().default(false),
  allow_squash_merge: z.boolean().default(false),
  allow_rebase_merge: z.boolean().default(false),
  merge_commit_title: z.string().nullish(),
  squash_merge_commit_title: z.string().nullish(),
  permissions: z.object({ push: z.boolean().nullish() }).nullish(),
});
const mergeReadbackSchema = mergePrSchema.pick({ number: true, url: true, state: true, headRefOid: true }).extend({
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  mergeCommit: z.object({ oid: z.string().regex(/^[0-9a-f]{40}$/) }).nullable(),
});
const mergeClaimSchema = z.object({ head: mergePrSchema.shape.headRefOid, method: z.enum(['squash', 'merge', 'rebase']) });
const mergeQueueStatusSchema = z.object({
  data: z.object({ resource: mergeReadbackSchema.omit({ mergeCommit: true }).extend({ isInMergeQueue: z.boolean() }).nullable() }),
});

/** Exported for unit tests (#400) — collapses a zod-validated `statusCheckRollup` array down to
 *  the single enum the GitHub tab (list rows + detail badge) renders. */
export function rollupToChecks(rollup: z.infer<typeof ghStatusCheckRollup>): GithubItem['checks'] {
  if (!rollup || rollup.length === 0) return null;
  const states = rollup.map((r) => (r.conclusion || r.state || r.status || '').toUpperCase());
  if (states.some((s) => ['FAILURE', 'ERROR', 'TIMED_OUT', 'ACTION_REQUIRED'].includes(s))) return 'failing';
  if (states.some((s) => ['PENDING', 'IN_PROGRESS', 'QUEUED', 'EXPECTED', ''].includes(s))) return 'pending';
  return 'passing';
}

/** The head commit's check suites, asked beside the rollup (#2036). `last:` — re-triggers append.
 *  Never nest `checkRuns` here: a connection per suite blows GitHub's resource limits at 100 PRs. */
const CHECK_SUITES_FIELD =
  'checkSuites(last: 50) { nodes { status conclusion workflowRun { databaseId workflow { id } } } }';

const ghCheckSuitesSchema = z
  .object({
    nodes: z
      .array(
        z
          .object({
            status: z.string().nullish(),
            conclusion: z.string().nullish(),
            workflowRun: z
              .object({ databaseId: z.number().nullish(), workflow: z.object({ id: z.string() }).nullish() })
              .nullish(),
          })
          .nullish(),
      )
      .nullish(),
  })
  .nullish();

// CANCELLED is not here (a user cancel is not a failure) but is not a pass either: see `headChecksGlyph`.
const SUITE_FAILURES = ['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE'];

/**
 * A head commit's glyph from its rollup AND its Actions suites (#2036). The rollup aggregates only
 * check runs that exist, so a queued workflow run, one awaiting approval, or one that died before
 * its first job is invisible to it. A failing or pending rollup is returned as is, so a failed suite
 * under a green or absent one is by construction a failure no check run reports — no need to count
 * its runs. Only the latest suite per workflow counts (a newer run supersedes
 * an empty failure), and suites without a workflow run are ignored (a third-party app can sit
 * QUEUED forever). Without suites (an older reply, a token that cannot read them) this is the rollup.
 */
export function headChecksGlyph(
  rollupState: string | null | undefined,
  hasRollup: boolean,
  suites: z.infer<typeof ghCheckSuitesSchema>,
): ChecksGlyph {
  const rollup = hasRollup ? (rollupToChecks([{ state: rollupState, status: null, conclusion: null }]) ?? null) : null;
  if (rollup === 'failing' || rollup === 'pending') return rollup;
  const latest = new Map<string, NonNullable<NonNullable<NonNullable<typeof suites>['nodes']>[number]>>();
  for (const [index, suite] of (suites?.nodes ?? []).entries()) {
    const run = suite?.workflowRun;
    if (!suite || !run) continue;
    const key = run.workflow?.id ?? `suite:${index}`;
    const prev = latest.get(key);
    if (!prev || (run.databaseId ?? 0) >= (prev.workflowRun?.databaseId ?? 0)) latest.set(key, suite);
  }
  let pending = false;
  for (const suite of latest.values()) {
    const status = (suite.status ?? '').toUpperCase();
    const conclusion = (suite.conclusion ?? '').toUpperCase();
    if (status !== 'COMPLETED') pending = true;
    else if (SUITE_FAILURES.includes(conclusion)) return 'failing';
    // A fork PR's run waiting for a maintainer's approval: not run yet, so not a pass.
    // A cancelled latest suite under a green rollup never reported its check runs: unverified, so not green.
    else if (conclusion === 'ACTION_REQUIRED' || conclusion === 'CANCELLED') pending = true;
  }
  return pending ? 'pending' : rollup;
}

/** Runs the suite-enriched query, falling back to the rollup-only one when it fails: `checkSuites`
 *  needs Checks read access, and a token without it (#969) fails the WHOLE aliased query (#2036). */
async function runChecksQuery(
  runGraphql: GraphqlRunner,
  query: (withSuites: boolean) => string,
  variables: Record<string, string>,
): Promise<string> {
  try {
    return await runGraphql(query(true), variables);
  } catch {
    return runGraphql(query(false), variables);
  }
}

/** repoRoot → its GitHub Enterprise host (`null` = github.com). `gh api` (GraphQL, the
 *  `{owner}/{repo}` placeholders) and `gh repo view` take their host from gh's default, not from
 *  the repo's remote, so every call pins it with `GH_HOST`. Resolved with `getRepoInfo`'s remote
 *  choice (origin, else the first remote) so a worktree cwd or an expired entry pins the same host
 *  the driver was built for. Bounded like `detectCache`: `execTool` sees one key per worktree. */
const HOST_TTL_MS = 60_000;
const HOST_CACHE_MAX = 50;
const enterpriseHostByRoot = new Map<string, { host: string | null; at: number }>();

function rememberHost(repoRoot: string, host: string | null): void {
  enterpriseHostByRoot.delete(repoRoot); // re-insert so this key becomes the newest
  enterpriseHostByRoot.set(repoRoot, { host, at: Date.now() });
  while (enterpriseHostByRoot.size > HOST_CACHE_MAX) {
    const oldest = enterpriseHostByRoot.keys().next().value;
    if (oldest === undefined) break;
    enterpriseHostByRoot.delete(oldest);
  }
}

async function enterpriseHost(repoRoot: string): Promise<string | null> {
  const hit = enterpriseHostByRoot.get(repoRoot);
  if (hit && Date.now() - hit.at < HOST_TTL_MS) return hit.host;
  const parsed = parseRemote((await getRepoInfo(repoRoot))?.remote ?? '');
  const host = parsed && parsed.host !== GITHUB_COM && isGithubHost(parsed.host) ? parsed.host : null;
  rememberHost(repoRoot, host);
  return host;
}

async function runGh(repoRoot: string, args: string[], timeout = 15_000, stillApproved?: () => boolean) {
  const host = await enterpriseHost(repoRoot);
  if (stillApproved && !stillApproved()) throw new Error('Merge approval expired.');
  return exec('gh', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout,
    maxBuffer: 50 * 1024 * 1024,
    env: { ...ghEnv(), ...(host ? { GH_HOST: host } : {}), ...(stillApproved ? { GH_PROMPT_DISABLED: '1' } : {}) },
  });
}

async function gh(repoRoot: string, args: string[], timeout?: number): Promise<string> {
  return (await runGh(repoRoot, args, timeout)).stdout;
}

// ---- comment counts (#499 Phase 1) -----------------------------------------
// `gh … --json comments` is off the table for the list calls — it ships every
// comment body for every row (the reason `comments` was hard-coded to 0). Real
// counts come from one lightweight GraphQL query per kind returning only
// `number → totalCount`, run in parallel with the list calls. This whole seam
// degrades to empty maps on any failure, so the tab renders exactly as before
// when the counts call fails (plan rule: counts never break the tab).

/** Runs a GraphQL query with String variables — injected so pagination is unit-testable
 *  without shelling to `gh`. */
export type GraphqlRunner = (query: string, variables: Record<string, string>) => Promise<string>;

/** GraphQL's max page size; pagination is capped at 10 pages/kind (1000 rows — the GUI's full
 *  background shot). Rows past the window keep `comments: 0`, which the UI reads as "no badge". */
export const GH_COUNTS_MAX_PAGES = 10;

const countsQuery = (root: 'issues' | 'pullRequests'): string => `
query ($owner: String!, $name: String!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    ${root}(first: 100, after: $endCursor, states: OPEN,
           orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes { number comments { totalCount } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

const ghCountsPageSchema = z.object({
  nodes: z.array(z.object({ number: z.number(), comments: z.object({ totalCount: z.number() }) })),
  pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() }),
});

/** Validate + flatten one gh GraphQL counts response into a `number → count` map plus the page
 *  cursor. Exported for unit tests (the zod boundary + shape). Throws on a malformed envelope. */
export function parseCountsPage(
  out: string,
  root: 'issues' | 'pullRequests',
): { counts: Record<number, number>; hasNextPage: boolean; endCursor: string | null } {
  const parsed = JSON.parse(out) as { data?: { repository?: Record<string, unknown> | null } };
  const page = ghCountsPageSchema.parse(parsed?.data?.repository?.[root]);
  const counts: Record<number, number> = {};
  for (const node of page.nodes) counts[node.number] = node.comments.totalCount;
  return { counts, hasNextPage: page.pageInfo.hasNextPage, endCursor: page.pageInfo.endCursor ?? null };
}

async function paginateCounts(
  runGraphql: GraphqlRunner,
  owner: string,
  name: string,
  root: 'issues' | 'pullRequests',
  maxPages: number,
): Promise<Record<number, number>> {
  const counts: Record<number, number> = {};
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const variables: Record<string, string> = { owner, name };
    if (cursor) variables.endCursor = cursor;
    const res = parseCountsPage(await runGraphql(countsQuery(root), variables), root);
    Object.assign(counts, res.counts);
    if (!res.hasNextPage || !res.endCursor) break;
    cursor = res.endCursor;
  }
  return counts;
}

/** Comment counts for open issues and PRs as `number → count` maps. Two independent paginated
 *  queries (issues and PRs need separate cursors) run in parallel; any failure degrades the whole
 *  thing to empty maps so the tab is never held up by counts. Exported for unit tests. */
export async function fetchCommentCounts(
  runGraphql: GraphqlRunner,
  owner: string,
  name: string,
  maxPages = GH_COUNTS_MAX_PAGES,
): Promise<{ issues: Record<number, number>; prs: Record<number, number> }> {
  try {
    const [issues, prs] = await Promise.all([
      paginateCounts(runGraphql, owner, name, 'issues', maxPages),
      paginateCounts(runGraphql, owner, name, 'pullRequests', maxPages),
    ]);
    return { issues, prs };
  } catch {
    return { issues: {}, prs: {} };
  }
}

/** `owner/name` → `{ owner, name }`, or null when the handle isn't a clean two-part slug. */
export function parseOwnerName(nameWithOwner: string): { owner: string; name: string } | null {
  const [owner, name, ...rest] = nameWithOwner.trim().split('/');
  return owner && name && rest.length === 0 ? { owner, name } : null;
}

/* Reads degrade to `available: false` with a hint — never an error (plan rule
   7): no `gh`, no remote, offline all land on the same quiet path. A short
   cache keeps tab switches from hammering the GitHub API; a cached fetch with
   a bigger limit than asked serves fine (it's a superset). Keyed by `repoRoot`
   (multi-project workspace, step 2.6): one project's — possibly private —
   issues/PRs must never be served under another project's scope. Bounded like
   `commentsCache` so an unbounded workspace can't grow it without limit. */
const listCache = new Map<string, { at: number; limit: number; data: GithubData }>();
const LIST_CACHE_MAX = 50;
const CACHE_MS = 60_000;

/** A sign-in changes what every cached `unavailable` answer means: a GitHub tab that cached "gh is
 *  not authenticated" would keep saying so for a minute after the user just signed in. Called by
 *  the login route the moment `gh` exits 0; the signed-in state is the only thing that moves. */
export function forgetGithubListCache(): void {
  listCache.clear();
  branchPrCache.clear();
  enterpriseHostByRoot.clear();
  mergeStateCache.clear();
  mergePolicyCache.clear();
  for (const [key, entry] of mergeQueueCache) {
    if (entry.status !== 'queued') mergeQueueCache.delete(key);
  }
}
export const GH_MAX_LIMIT = 1000;
/** GitHub GraphQL rejects `first` above 100 (EXCESSIVE_PAGINATION); larger limits page. */
const GH_GRAPHQL_PAGE_MAX = 100;

const githubListQuery = `
query ($owner: String!, $name: String!, $issuesLimit: Int!, $prsLimit: Int!, $issuesCursor: String, $prsCursor: String) {
  repository(owner: $owner, name: $name) {
    issues(first: $issuesLimit, after: $issuesCursor, states: OPEN, orderBy: {field: CREATED_AT, direction: DESC}) {
      totalCount
      nodes { number title author { login } createdAt labels(first: 20) { nodes { name color } } url comments { totalCount } }
      pageInfo { hasNextPage endCursor }
    }
    pullRequests(first: $prsLimit, after: $prsCursor, states: OPEN, orderBy: {field: CREATED_AT, direction: DESC}) {
      totalCount
      nodes { number title author { login } createdAt labels(first: 20) { nodes { name color } } url comments { totalCount } isDraft additions deletions isCrossRepository maintainerCanModify }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

type GithubListPage = ReturnType<typeof parseGithubListPage>;
type GithubListCursors = { issuesCursor?: string; prsCursor?: string; issuesDone?: boolean; prsDone?: boolean };

/** Walks both open connections up to `limit` rows each, at most `GH_GRAPHQL_PAGE_MAX` per request,
 *  keeping each side's cursor exact so the returned next cursors resume where the rows stop. */
export async function fetchGithubListPages(
  runGraphql: GraphqlRunner,
  owner: string,
  name: string,
  limit: number,
  cursors: GithubListCursors = {},
): Promise<GithubListPage> {
  let issuesCursor = cursors.issuesCursor;
  let prsCursor = cursors.prsCursor;
  // An exhausted side must stay exhausted: a missing cursor alone means "first page" (#1750).
  let issuesDone = cursors.issuesDone === true;
  let prsDone = cursors.prsDone === true;
  let result: GithubListPage | null = null;
  while (!result || !issuesDone || !prsDone) {
    const issuesSize = issuesDone ? 0 : Math.min(GH_GRAPHQL_PAGE_MAX, limit - (result?.issues.nodes.length ?? 0));
    const prsSize = prsDone ? 0 : Math.min(GH_GRAPHQL_PAGE_MAX, limit - (result?.pullRequests.nodes.length ?? 0));
    const variables: Record<string, string> = {
      owner,
      name,
      issuesLimit: String(issuesSize),
      prsLimit: String(prsSize),
    };
    if (issuesCursor) variables.issuesCursor = issuesCursor;
    if (prsCursor) variables.prsCursor = prsCursor;
    const page = parseGithubListPage(await runGraphql(githubListQuery, variables));
    const acc: GithubListPage = result ?? page;
    if (issuesSize > 0) {
      if (acc !== page) {
        acc.issues.nodes.push(...page.issues.nodes);
        acc.issues.pageInfo = page.issues.pageInfo;
      }
      issuesCursor = page.issues.pageInfo.endCursor ?? issuesCursor;
      issuesDone = !page.issues.pageInfo.hasNextPage || page.issues.nodes.length === 0 || acc.issues.nodes.length >= limit;
    }
    if (prsSize > 0) {
      if (acc !== page) {
        acc.pullRequests.nodes.push(...page.pullRequests.nodes);
        acc.pullRequests.pageInfo = page.pullRequests.pageInfo;
      }
      prsCursor = page.pullRequests.pageInfo.endCursor ?? prsCursor;
      prsDone = !page.pullRequests.pageInfo.hasNextPage || page.pullRequests.nodes.length === 0 || acc.pullRequests.nodes.length >= limit;
    }
    result = acc;
  }
  // A side skipped from the start fetched `first: 0`; its pageInfo says nothing about exhaustion.
  if (cursors.issuesDone) result.issues.pageInfo = { ...result.issues.pageInfo, hasNextPage: false };
  if (cursors.prsDone) result.pullRequests.pageInfo = { ...result.pullRequests.pageInfo, hasNextPage: false };
  return result;
}

export async function fetchGithub(
  repoRoot: string,
  refresh = false,
  limit = 30,
  cursors: GithubListCursors = {},
): Promise<GithubData> {
  if (process.env.CEZ_DRY_RUN === '1') return mockGithubPage(limit, cursors);
  const capped = Math.min(Math.max(limit, 1), GH_MAX_LIMIT);
  const cacheKey = `${repoRoot}\0${cursors.issuesCursor ?? ''}\0${cursors.prsCursor ?? ''}\0${cursors.issuesDone ? 1 : 0}${cursors.prsDone ? 1 : 0}`;
  const hit = listCache.get(cacheKey);
  if (!refresh && hit && Date.now() - hit.at < CACHE_MS && hit.limit >= capped) {
    return hit.data;
  }
  try {
    const timeout = capped > 100 ? 30_000 : 15_000;
    const ownerName = await resolveRepoHandle(repoRoot);
    if (!ownerName) return { available: false, reason: 'repository handle unavailable', issues: [], prs: [] };
    // `-f` sends every value as a String; the page sizes must go typed (`-F`) or GitHub rejects
    // the whole query with "Could not coerce value to Int".
    const runGraphql: GraphqlRunner = (query, variables) => {
      const args = ['api', 'graphql', '-f', `query=${query}`];
      for (const [key, value] of Object.entries(variables)) {
        args.push(key.endsWith('Limit') ? '-F' : '-f', `${key}=${value}`);
      }
      return gh(repoRoot, args, timeout);
    };
    const page = await fetchGithubListPages(runGraphql, ownerName.owner, ownerName.name, capped, cursors);
    // One repo-wide label→color map, filled as we flatten each item's labels.
    const labelColors: Record<string, string> = {};
    const recordColor = (l: { name: string; color: string }) => {
      if (l.color && !labelColors[l.name]) labelColors[l.name] = l.color;
    };
    const issues = page.issues.nodes.map(
      (i): GithubItem => {
        i.labels.forEach(recordColor);
        return {
          kind: 'issue',
          number: i.number,
          title: i.title,
          author: i.author?.login ?? '?',
          createdAt: i.createdAt,
          labels: i.labels.map((l) => l.name),
          url: i.url,
          comments: i.comments?.totalCount ?? 0,
        };
      },
    );
    const prs = page.pullRequests.nodes.map(
      (p): GithubItem => {
        p.labels.forEach(recordColor);
        return {
          kind: 'pr',
          number: p.number,
          title: p.title,
          author: p.author?.login ?? '?',
          createdAt: p.createdAt,
          labels: [...p.labels.map((l) => l.name), ...(p.isDraft ? ['draft'] : [])],
          url: p.url,
          comments: p.comments?.totalCount ?? 0,
          isDraft: p.isDraft,
          additions: p.additions,
          deletions: p.deletions,
          // A fork's branch takes a push only when its author allows maintainer edits.
          ...(p.isCrossRepository !== undefined ? { pushable: !p.isCrossRepository || p.maintainerCanModify === true } : {}),
          // Hydrated lazily by `fetchGithubChecks` for on-screen rows (#664) — the list no
          // longer pays for the CI rollup of every open PR.
          checks: null,
        };
      },
    );
    await hydrateIssueItems(repoRoot, issues, ownerName);
    const data: GithubData = {
      available: true,
      repo: `${ownerName.owner}/${ownerName.name}`,
      syncedAt: new Date().toISOString(),
      issues,
      prs,
      labelColors,
      issuesTotal: page.issues.totalCount,
      prsTotal: page.pullRequests.totalCount,
      issuesNextCursor: page.issues.pageInfo.hasNextPage ? page.issues.pageInfo.endCursor ?? null : null,
      prsNextCursor: page.pullRequests.pageInfo.hasNextPage ? page.pullRequests.pageInfo.endCursor ?? null : null,
    };
    listCache.delete(cacheKey); // re-insert so this key becomes the newest
    listCache.set(cacheKey, { at: Date.now(), limit: capped, data });
    while (listCache.size > LIST_CACHE_MAX) {
      const oldest = listCache.keys().next().value;
      if (oldest === undefined) break;
      listCache.delete(oldest);
    }
    return data;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const reason = /ENOENT/.test(message)
      ? 'gh CLI not found — install it and run `gh auth login`'
      : whyLine(ghStderr(err) ?? message);
    return { available: false, reason, issues: [], prs: [] };
  }
}

function firstLine(s: string): string {
  return s.split('\n').find((l) => l.trim().length > 0)?.trim() ?? 'gh failed';
}

/**
 * The line of a `gh` failure that says WHY, not just that it failed (#969).
 *
 * Node prefixes a failed subprocess with `Command failed: <the whole argv>` and puts the forge's
 * own message on the lines after it. `firstLine` therefore reports the command back at the reader —
 * which is how "your token cannot read check runs" came out looking like a GitHub outage. This
 * skips that preamble whenever there is something behind it, and falls back to it when there isn't.
 */
/** gh's own stderr, when present: a multi-line `query=` argv makes the Node message unreadable. */
function ghStderr(err: unknown): string | undefined {
  const stderr = (err as { stderr?: unknown } | null)?.stderr;
  return typeof stderr === 'string' && stderr.trim() ? stderr : undefined;
}

export function whyLine(s: string): string {
  const lines = s.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
  return lines.find((l) => !/^Command failed:/i.test(l)) ?? lines[0] ?? 'gh failed';
}

// ---- search across states (#730) -------------------------------------------
// `fetchGithub` above lists the OPEN set only (`gh issue/pr list` defaults to `--state open`),
// and the tab's search is an in-memory filter over exactly that payload — so a closed or merged
// item is not "past the window", it was never fetched at all and no amount of scrolling reaches
// it. This tier asks GitHub instead of re-filtering what we already hold. It is deliberately a
// SECOND, on-demand path rather than widening the list to `--state all`: the list is the tab's
// hot path, and making every load pay for hundreds of closed rows to serve an occasional lookup
// would trade a search bug for a performance one.

/** Hits per search. `gh search`'s own default is 30; 50 matches the page size the incremental-
 *  loading spec settled on and keeps one search to a single `gh` round-trip. */
export const GH_SEARCH_MAX = 50;

/** The `--json` field set each search path requests. Neither path asks for `additions`/`deletions`
 *  or `statusCheckRollup` — the same reason the list tier stopped (#664), those are the expensive
 *  per-PR lookups.
 *
 *  `isDraft` is added for PRs only, and that is a hard requirement rather than a nicety: `gh search
 *  issues` does not define the field at all and rejects the whole call with `Unknown JSON field:
 *  "isDraft"`, which would turn every text query on the Issues tab into the "could not be searched"
 *  degrade. `gh {issue,pr} view` is the opposite — it tolerates the field for both kinds — so only
 *  the search path needs to discriminate. */
const SEARCH_FIELDS = 'number,title,author,createdAt,labels,body,url';

async function hydrateIssueItems(
  repoRoot: string,
  items: ForgeItem[],
  handle?: { owner: string; name: string },
): Promise<void> {
  const issues = items.filter(item => item.kind === 'issue');
  if (!issues.length) return;
  const deadline = Date.now() + 5_000;
  const repo = handle ?? await resolveRepoHandle(repoRoot, 5_000);
  if (!repo) return;
  const metadata = await fetchIssueMetadata((query, variables) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return Promise.reject(new Error('Issue metadata budget exhausted'));
    return gh(repoRoot, [
      'api', 'graphql', '-f', `query=${query}`,
      '-f', `owner=${variables.owner}`, '-f', `name=${variables.name}`,
    ], remaining);
  }, repo.owner, repo.name, issues.map(item => item.number));
  for (const issue of issues) Object.assign(issue, metadata.get(issue.number));
}

/** `gh search {prs,issues} --json` field list for `kind`. See `SEARCH_FIELDS` on why `isDraft`
 *  cannot be sent to the issues search. */
function searchJsonFields(kind: 'issue' | 'pr'): string {
  return kind === 'pr'
    ? `${SEARCH_FIELDS},isDraft,commentsCount`
    : `${SEARCH_FIELDS},commentsCount`;
}

/** `gh search issues|prs` returns `commentsCount` where the list tier gets its counts from a
 *  separate GraphQL walk. Same value, different spelling — normalized into `ForgeItem.comments`. */
const ghSearchHitSchema = ghIssueSchema.extend({
  isDraft: z.boolean().default(false),
  commentsCount: z.number().default(0),
});

/** The bounded metadata shape returned by the exact-number REST lookup. GitHub's REST issue and
 * pull-request resources expose `comments` as a numeric count, unlike `gh view --json comments`,
 * which serializes every comment body. */
const ghNumericHitSchema = ghIssueSchema.extend({
  isDraft: z.boolean().default(false),
  additions: z.number().default(0),
  deletions: z.number().default(0),
  commentsCount: z.number().int().nonnegative().default(0),
});

function urlKind(url: string): 'issue' | 'pr' | null {
  if (/\/issues\/\d+(?:[/?#]|$)/.test(url)) return 'issue';
  if (/\/pull\/\d+(?:[/?#]|$)/.test(url)) return 'pr';
  return null;
}

/** Flatten one validated hit into the `ForgeItem` the tab's rows already render. `checks: null`
 *  is what the list tier ships too since #664 — the glyph hydrates lazily via `/api/github/checks`.
 *  Both search paths carry comment counts now; text-search PR rows intentionally omit additions /
 *  deletions because supplying them would require one expensive view lookup per result. */
function toSearchItem(
  kind: 'issue' | 'pr',
  hit: z.infer<typeof ghSearchHitSchema> | z.infer<typeof ghNumericHitSchema>,
  labelColors: Record<string, string>,
): ForgeItem {
  for (const label of hit.labels) {
    if (label.color && !labelColors[label.name]) labelColors[label.name] = label.color;
  }
  const item: ForgeItem = {
    kind,
    number: hit.number,
    title: hit.title,
    author: hit.author?.login ?? '?',
    createdAt: hit.createdAt,
    labels: hit.labels.map((l) => l.name),
    body: (hit.body ?? '').slice(0, 8_000),
    url: hit.url,
    comments: hit.commentsCount,
  };
  if (kind === 'pr') {
    item.isDraft = hit.isDraft;
    // Draft is a label on list rows as well as a flag — keep the parity so filtering by the
    // `draft` chip behaves the same on a searched row.
    if (hit.isDraft) item.labels = [...item.labels, 'draft'];
    if ('additions' in hit) item.additions = hit.additions;
    if ('deletions' in hit) item.deletions = hit.deletions;
    item.checks = null;
  }
  return item;
}

/**
 * Find issues/PRs in ANY state (#730).
 *
 * Two query shapes, because they want different GitHub calls:
 *  - **A bare number** (`4507`, `#4507`) is a lookup, not a search: `gh {pr,issue} view <n>` is
 *    one cheap, state-agnostic call that finds a PR merged two years ago as readily as one opened
 *    today. GitHub's search index cannot be relied on to surface an exact number at all.
 *  - **Anything else** is a text search: `gh search {prs,issues} <query> --repo owner/name`, with
 *    `--state` deliberately OMITTED — the flag only accepts `open|closed`, and leaving it off is
 *    what searches every state.
 *
 * A numeric query that resolves to nothing (wrong repo, deleted, or simply a number the user meant
 * as text) falls through to the text path rather than reporting "not found" — `4507` should still
 * find a PR whose title contains it.
 *
 * Never throws: every failure lands on `{available: false, reason}`, the same quiet degrade the
 * rest of the tab uses. Exported for unit tests.
 */
export async function searchGithubItems(
  repoRoot: string,
  kind: 'issue' | 'pr',
  query: string,
  limit = GH_SEARCH_MAX,
): Promise<ForgeSearchData> {
  const trimmed = query.trim();
  if (trimmed === '') return { available: true, items: [] };
  const capped = Math.min(Math.max(limit, 1), GH_SEARCH_MAX);
  if (process.env.CEZ_DRY_RUN === '1') {
    const mock = mockGithub();
    const pool = kind === 'issue' ? mock.issues : mock.prs;
    const needle = trimmed.replace(/^#/, '').toLowerCase();
    // The fixture obeys `limit` and flags `truncated` on the live path's own rule (#838). The
    // catalog is a handful of rows, so the cap never bites in the demo itself — but offline mode
    // is the only place anyone developing without `gh` exercises cap-and-truncate at all, and a
    // dry-run that returned the whole pool unflagged would hide a regression in it.
    const items = pool
      .filter((i) => String(i.number).includes(needle) || i.title.toLowerCase().includes(needle))
      .slice(0, capped);
    return { available: true, items, truncated: items.length >= capped };
  }
  const labelColors: Record<string, string> = {};
  const numeric = trimmed.replace(/^#/, '');
  try {
    if (/^\d+$/.test(numeric)) {
      // `Number()` before interpolation: the regex already guarantees digits, but the number is
      // user input reaching an argv, so it is normalized rather than passed through verbatim.
      const number = Number(numeric);
      try {
        // Use the REST resource's numeric `comments` field. `gh issue/pr view --json comments`
        // returns every comment body, so a popular issue would turn this one-result lookup into
        // an unbounded response. jq reshapes the bounded REST metadata to the shared schema while
        // retaining one subprocess for the numeric lookup.
        const jq =
          '{number,title,author:{login:.user.login},createdAt:.created_at,labels,url:.html_url,body,commentsCount:(.comments // 0),isDraft:(.draft // false),additions:(.additions // 0),deletions:(.deletions // 0)}';
        const out = await gh(repoRoot, [
          'api',
          `repos/{owner}/{repo}/${kind === 'pr' ? 'pulls' : 'issues'}/${number}`,
          '--jq',
          jq,
        ]);
        const hit = ghNumericHitSchema.parse(JSON.parse(out));
        // GitHub's issues endpoint accepts a PR number because PRs are issues too. The
        // requested tab kind is still part of the search contract, so verify the canonical URL
        // before flattening; a wrong-kind hit falls through to the normal text search.
        const actualKind = urlKind(hit.url);
        if (actualKind !== kind) {
          throw new Error(`GitHub returned a ${actualKind ?? 'unknown'} for an ${kind} lookup`);
        }
        const items = [toSearchItem(kind, hit, labelColors)];
        await hydrateIssueItems(repoRoot, items);
        return { available: true, items, labelColors };
      } catch {
        // Not a number in this repo (or not this kind) — fall through to the text search below.
      }
    }
    // The memoized handle first (usually a hit). Its `null` is deliberately ambiguous — it swallows
    // "gh is missing" and "no remote" alike — so on a miss, ask once more directly and let the real
    // failure reach the catch below, where it becomes the same honest hint the list tier gives.
    // Only a genuinely unparseable slug reaches the "no remote" reason.
    const handle =
      (await resolveRepoHandle(repoRoot)) ??
      parseOwnerName(
        await gh(repoRoot, ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']),
      );
    if (!handle) {
      return { available: false, reason: 'no GitHub remote to search', items: [] };
    }
    const out = await gh(repoRoot, [
      'search',
      kind === 'pr' ? 'prs' : 'issues',
      '--repo',
      `${handle.owner}/${handle.name}`,
      '--limit',
      String(capped),
      '--json',
      searchJsonFields(kind),
      // End-of-flags, then the query: `gh` parses a leading `-`/`--` as a flag otherwise, so a
      // flag-shaped query would degrade the tab to "GitHub could not be searched: unknown flag",
      // and the exact text `--web` would match `gh search`'s own `-w, --web` and open a browser
      // on the cockpit's host. Behind `--` it is search text, which is all the box ever means.
      '--',
      trimmed,
    ]);
    const hits = z.array(ghSearchHitSchema).parse(JSON.parse(out));
    const items = hits.map((hit) => toSearchItem(kind, hit, labelColors));
    await hydrateIssueItems(repoRoot, items, handle);
    return {
      available: true,
      items,
      truncated: hits.length >= capped,
      labelColors,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const reason = /ENOENT/.test(message)
      ? 'gh CLI not found — install it and run `gh auth login`'
      : firstLine(message);
    return { available: false, reason, items: [] };
  }
}

/** CEZ_DRY_RUN=1 — a small fixed catalog so the GitHub tab is demoable offline. */
function mockGithub(): GithubData {
  const mk = (over: Partial<GithubItem> & Pick<GithubItem, 'kind' | 'number' | 'title' | 'body'>): GithubItem => ({
    author: 'mock',
    // A HIGHER number is MORE RECENT, because GitHub hands numbers out in creation order. The
    // subtraction used to run the other way, which made the demo's hand-written descending list
    // ascending by age — invisible until the tab grew a newest/oldest sort that reads this field.
    createdAt: new Date(Date.now() - (200 - over.number) * 3_600_000).toISOString(),
    labels: [],
    url: `https://github.com/mock/repo/${over.kind === 'pr' ? 'pull' : 'issues'}/${over.number}`,
    comments: 0,
    ...(over.kind === 'issue' ? {
      assignees: over.number === 142 ? ['ada', 'grace'] : [],
      linkedPrs: over.number === 142
        ? [{ number: 128, title: 'Fix the session refresh', url: 'https://github.com/mock/repo/pull/128', state: 'open' as const, isDraft: false }]
        : over.number === 139
          ? [{ number: 126, title: 'Add JSON output', url: 'https://github.com/mock/repo/pull/126', state: 'merged' as const, isDraft: false }]
          : [],
    } : {}),
    ...over,
  });
  return {
    available: true,
    repo: 'mock/repo',
    syncedAt: new Date().toISOString(),
    issues: [
      mk({ kind: 'issue', number: 142, title: 'Login form drops session on refresh', labels: ['bug', 'auth'], comments: 3, body: 'Repro: log in, hit reload — you land back on /login. The session cookie is set correctly, but the client store rehydrates before the cookie check resolves, so the auth guard redirects.' }),
      mk({ kind: 'issue', number: 139, title: 'Add --json flag to cez CLI output', labels: ['enhancement', 'cli'], comments: 1, body: 'For scripting it would help if `cez list` and `cez status` could emit machine-readable JSON instead of the table view.' }),
      mk({ kind: 'issue', number: 135, title: 'Flaky e2e: worktree cleanup race on cancel', labels: ['bug', 'flaky-test'], comments: 6, body: 'Cancelling a run while the agent holds a file lock leaves a dangling worktree. The next run on the same branch then fails with "worktree already exists".' }),
    ],
    prs: [
      mk({ kind: 'pr', number: 128, title: 'Fix flaky auth test in CI', labels: ['tests'], checks: 'passing', additions: 6, deletions: 3, body: 'Loosens the timing assertion in refresh.test.ts to a realistic budget.' }),
      mk({ kind: 'pr', number: 124, title: 'Rate limit /api/runs', labels: ['server', 'draft'], isDraft: true, checks: 'failing', additions: 118, deletions: 7, comments: 4, body: 'Draft: token-bucket middleware on the runs router. Still needs the config surface and README docs before review.' }),
    ],
    labelColors: {
      bug: 'd73a4a',
      auth: '5319e7',
      enhancement: 'a2eeef',
      cli: '0e8a16',
      'flaky-test': 'fbca04',
      tests: 'c5def5',
      server: '1d76db',
      draft: '6a737d',
    },
  };
}

function mockGithubPage(limit: number, cursors: GithubListCursors): GithubData {
  const full = mockGithub();
  const issueStart = Number(cursors.issuesCursor ?? 0);
  const prStart = Number(cursors.prsCursor ?? 0);
  const issues = cursors.issuesDone ? [] : full.issues.slice(issueStart, issueStart + limit);
  const prs = cursors.prsDone ? [] : full.prs.slice(prStart, prStart + limit);
  return {
    ...full,
    issues,
    prs,
    issuesTotal: full.issues.length,
    prsTotal: full.prs.length,
    issuesNextCursor: !cursors.issuesDone && issueStart + issues.length < full.issues.length ? String(issueStart + issues.length) : null,
    prsNextCursor: !cursors.prsDone && prStart + prs.length < full.prs.length ? String(prStart + prs.length) : null,
  };
}

// ---- comment threads (#499 Phase 2) ----------------------------------------
// A lazy per-thread fetch behind `GET /api/github/comments/:kind/:number`: the
// conversation comments (issues endpoint — GitHub serves PR conversation
// comments there too), plus submitted reviews for PRs, normalized into one
// chronological `ForgeComment[]`. Its own bounded 60 s cache keeps an open
// detail view from re-fetching on every focus. Degrades to `available: false`
// exactly like the list fetch — never a 5xx.

const ghCommentUser = z.object({ login: z.string(), avatar_url: z.string().nullish() }).nullish();
const ghIssueCommentSchema = z.object({
  id: z.number(),
  user: ghCommentUser,
  created_at: z.string(),
  body: z.string().nullish(),
  html_url: z.string(),
});
const ghDetailSchema = z.object({
  body: z.string().nullish(),
  additions: z.number().int().nonnegative().nullish(),
  deletions: z.number().int().nonnegative().nullish(),
});
const ghReviewSchema = z.object({
  id: z.number(),
  user: ghCommentUser,
  body: z.string().nullish(),
  state: z.string(),
  submitted_at: z.string().nullish(),
  html_url: z.string(),
});

// ---- timeline events (#525) -------------------------------------------------
// The thread's non-comment history — commits, label changes, assignments, merges, force-pushes,
// cross-references. Sourced from `/issues/{n}/timeline`, which returns comments AND events in one
// chronological stream, so the `commented` rows keep flowing through `normalizeComments` unchanged
// and `comments[]` stays exactly what BACKWARD_COMPATIBILITY.md §2 promises.

/** The event kinds rendered in v1 — an allowlist, so a new GitHub event type is dropped rather
 *  than rendered and can never crash or clutter the thread. Real timelines carry plenty that
 *  github.com itself doesn't surface (`subscribed`, `mentioned`, `review_requested`).
 *
 *  `reviewed` is deliberately absent: timeline `reviewed` rows DO carry a body and would work,
 *  but `/pulls/{n}/reviews` is already normalized, chipped and empty-body-filtered, so sourcing
 *  both would render every review twice. */
export const TIMELINE_EVENT_KINDS = new Set<ForgeTimelineEventKind>([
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

/** Events get their OWN cap, independent of `THREAD_ENTRY_CAP`. A combined cap would mean a
 *  thread with 150 comments and 100 events returns ~120 comments — silently removing contents
 *  from a §2-protected response. */
export const TIMELINE_EVENT_CAP = 200;
/** `gh api --paginate` has no page limit, so the timeline fetch hand-rolls a bounded loop. */
export const TIMELINE_MAX_PAGES = 10;
/** ONE budget shared by every page. `gh()`'s timeout is per invocation, so ten pages at the 15 s
 *  default would put the ceiling at 150 s — an order of magnitude worse than the single
 *  `--paginate` spawn this replaces. The loop tracks a deadline and passes what's left. */
export const TIMELINE_BUDGET_MS = 15_000;
/** Never spawn a page that cannot finish. A bare `remaining <= 0` guard catches only the exact
 *  boundary; the realistic case is 300 ms left, which spawns `gh` with a 300 ms timeout, throws,
 *  and is indistinguishable from a real endpoint failure. */
export const TIMELINE_MIN_PAGE_MS = 2_000;
/** `committed` messages are trimmed to their first line, then this. */
const COMMIT_MESSAGE_CAP = 120;

/** One timeline row. `event` stays a loose `z.string()` so unknown kinds parse and are dropped by
 *  the allowlist rather than throwing the whole page. Extras are stripped by default — notably
 *  `author.email`, which is read for nothing and must not reach the wire type. */
export const ghTimelineEventSchema = z.object({
  event: z.string(),
  id: z.number().nullish(),
  node_id: z.string().nullish(),
  created_at: z.string().nullish(),
  actor: z.object({ login: z.string(), avatar_url: z.string().nullish() }).nullish(),
  url: z.string().nullish(),
  html_url: z.string().nullish(),
  // `committed`
  sha: z.string().nullish(),
  message: z.string().nullish(),
  author: z.object({ name: z.string().nullish(), date: z.string().nullish() }).nullish(),
  // `labeled` / `unlabeled`
  label: z.object({ name: z.string(), color: z.string().nullish() }).nullish(),
  // `assigned` / `unassigned`
  assignee: z.object({ login: z.string() }).nullish(),
  // `renamed`
  rename: z.object({ from: z.string().nullish(), to: z.string().nullish() }).nullish(),
  // `cross-referenced`
  source: z
    .object({
      issue: z
        .object({
          number: z.number().nullish(),
          title: z.string().nullish(),
          html_url: z.string().nullish(),
          pull_request: z.unknown().nullish(),
        })
        .nullish(),
    })
    .nullish(),
});

const REVIEW_STATE: Record<string, ForgeComment['reviewState']> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes_requested',
  COMMENTED: 'commented',
  DISMISSED: 'dismissed',
};

/** First 200 thread entries, then `truncated`; each body sliced to 8 000 chars (same cap as
 *  item bodies). */
export const THREAD_ENTRY_CAP = 200;
const COMMENT_BODY_CAP = 8_000;

/** `gh api …/issues/{n}/comments` JSON → `ForgeComment[]`. Exported for unit tests. */
export function normalizeComments(raw: unknown): ForgeComment[] {
  return z.array(ghIssueCommentSchema).parse(raw).map((c) => ({
    id: c.id,
    author: c.user?.login ?? '?',
    avatarUrl: c.user?.avatar_url ?? undefined,
    createdAt: c.created_at,
    body: (c.body ?? '').slice(0, COMMENT_BODY_CAP),
    kind: 'comment' as const,
    url: c.html_url,
  }));
}

/** `gh api …/pulls/{n}/reviews` JSON → `ForgeComment[]`. Reviews with an empty body AND state
 *  COMMENTED/PENDING carry no signal in a flat thread and are dropped; the rest map to
 *  `kind: 'review'` (Q4). Exported for unit tests. */
export function normalizeReviews(raw: unknown): ForgeComment[] {
  return z
    .array(ghReviewSchema)
    .parse(raw)
    .filter((r) => {
      const state = r.state.toUpperCase();
      const emptyBody = (r.body ?? '').trim().length === 0;
      return !(emptyBody && (state === 'COMMENTED' || state === 'PENDING'));
    })
    .map((r) => ({
      id: r.id,
      author: r.user?.login ?? '?',
      avatarUrl: r.user?.avatar_url ?? undefined,
      createdAt: r.submitted_at ?? '',
      body: (r.body ?? '').slice(0, COMMENT_BODY_CAP),
      kind: 'review' as const,
      reviewState: REVIEW_STATE[r.state.toUpperCase()],
      url: r.html_url,
    }));
}

/**
 * `gh api …/issues/{n}/timeline` JSON → `ForgeTimelineEvent[]`, plus whether the cap fired.
 *
 * Returns `truncated` rather than just the array because the caller has no other way to learn it:
 * `events.length === TIMELINE_EVENT_CAP` is ambiguous on a thread with exactly that many.
 *
 * Three details here are load-bearing and were verified against a real timeline, not assumed:
 *
 * 1. **`committed` rows return `created_at: null`** — the real timestamp is at `author.date`.
 *    Mapping `created_at` naively yields `createdAt: null` on every commit, which string-sorts to
 *    the top and silently reorders the entire thread.
 * 2. **`committed` carries a git author, not a GitHub actor** — a name, no login, no avatar.
 * 3. **The cap keeps the NEWEST events — `slice(-cap)`**, the opposite of the neighbouring
 *    `mergeThread`, which head-slices. The timeline arrives oldest-first, so `slice(0, cap)` would
 *    retain 200 stale day-one `labeled` rows and discard the merge and the recent commits — the
 *    exact rows #525 asks for.
 *
 * Exported for unit tests.
 */
export function normalizeEvents(
  raw: unknown,
  cap = TIMELINE_EVENT_CAP,
): { events: ForgeTimelineEvent[]; truncated: boolean } {
  const rows = z.array(ghTimelineEventSchema).parse(raw);
  const mapped: ForgeTimelineEvent[] = [];

  rows.forEach((row, index) => {
    const kind = row.event as ForgeTimelineEventKind;
    if (!TIMELINE_EVENT_KINDS.has(kind)) return; // unknown//noise → dropped, never rendered

    // Per-kind timestamp resolution — see (1) above.
    const rawAt = kind === 'committed' ? row.author?.date : row.created_at;
    if (!rawAt) return; // no resolvable timestamp → drop, rather than merge at an arbitrary spot
    // `author.date` arrives with a numeric offset (`+02:00`); normalize so the string compare the
    // thread sorts by stays correct across zones.
    const parsedAt = new Date(rawAt);
    if (Number.isNaN(parsedAt.getTime())) return;
    const createdAt = parsedAt.toISOString();

    // Per-kind actor resolution — see (2) above.
    const actor = (kind === 'committed' ? row.author?.name : row.actor?.login) ?? '?';

    // Identity: `sha` sits ahead of `node_id` deliberately. `committed` rows carry both, and a
    // node_id-first order would key commits by an opaque `C_kwDO…` blob instead of the SHA, which
    // is the natural, debuggable identifier and is already the rollup key. The bare-index fallback
    // reaches only `cross-referenced`, the one kind with no identity at all — as a general scheme
    // it would be wrong, since the id becomes the React key and an index over the post-sort array
    // shifts for every row below an insertion, remounting them on each 60 s refetch.
    const identity = row.id ?? row.sha ?? row.node_id ?? index;

    const event: ForgeTimelineEvent = {
      id: `evt-${identity}`,
      kind,
      actor,
      createdAt,
    };
    // A git author has no avatar, so `committed` deliberately carries none.
    if (kind !== 'committed' && row.actor?.avatar_url) event.avatarUrl = row.actor.avatar_url;

    switch (kind) {
      case 'committed': {
        // Enforce the full-40-hex invariant the rollup query depends on rather than assuming it:
        // `oid` rejects anything else, and a malformed value embedded in the batched query would
        // cost the whole chunk its glyphs instead of just this commit.
        if (row.sha && /^[0-9a-f]{40}$/i.test(row.sha)) event.sha = row.sha;
        if (row.message) event.message = (row.message.split('\n')[0] ?? '').slice(0, COMMIT_MESSAGE_CAP);
        if (row.html_url) event.url = row.html_url;
        break;
      }
      case 'labeled':
      case 'unlabeled': {
        if (row.label) {
          event.label = { name: row.label.name };
          if (row.label.color) event.label.color = row.label.color;
        }
        break;
      }
      case 'assigned':
      case 'unassigned': {
        if (row.assignee?.login) event.subject = row.assignee.login;
        break;
      }
      case 'renamed': {
        if (row.rename?.to) event.subject = row.rename.to;
        break;
      }
      case 'cross-referenced': {
        const issue = row.source?.issue;
        if (issue?.number != null) event.refNumber = issue.number;
        if (issue?.title) event.refTitle = issue.title;
        if (issue) event.refIsPr = Boolean(issue.pull_request);
        if (issue?.html_url) event.url = issue.html_url;
        break;
      }
      default:
        break;
    }

    mapped.push(event);
  });

  const truncated = mapped.length > cap;
  // slice(-cap), NOT slice(0, cap) — see (3) above.
  return { events: truncated ? mapped.slice(-cap) : mapped, truncated };
}

/** Merge comment/review lists chronologically (oldest first) and apply the entry cap. Exported
 *  for unit tests. */
export function mergeThread(
  parts: ForgeComment[][],
  cap = THREAD_ENTRY_CAP,
): { comments: ForgeComment[]; truncated: boolean } {
  const all = parts.flat().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const truncated = all.length > cap;
  return { comments: truncated ? all.slice(0, cap) : all, truncated };
}

// Per-thread cache: keyed `repoRoot␀kind#number` (the root scopes the key — two projects each
// having a PR #42 must not collide; step 2.6), same 60 s TTL as the list cache but BOUNDED — a
// long browsing session can't grow it without limit (Map preserves insertion order → oldest
// first).
const commentsCache = new Map<string, { at: number; data: ForgeCommentsData }>();
const COMMENTS_CACHE_MAX = 50;

function cacheComments(key: string, data: ForgeCommentsData): void {
  commentsCache.delete(key); // re-insert so this key becomes the newest
  commentsCache.set(key, { at: Date.now(), data });
  while (commentsCache.size > COMMENTS_CACHE_MAX) {
    const oldest = commentsCache.keys().next().value;
    if (oldest === undefined) break;
    commentsCache.delete(oldest);
  }
}

/** Test-only: drop the per-thread cache so cases don't leak state into each other. */
export function __clearCommentsCacheForTests(): void {
  commentsCache.clear();
}

const TIMELINE_PER_PAGE = 100;

// The repo handle for the per-commit checks query (#525 Phase 2). Memoized per repoRoot — stable
// in practice, and keyed per root rather than globally for multi-project forward-compatibility.
// `null` is a cached PERMANENT negative (the slug isn't a clean two-part name, so retrying cannot
// help). A *thrown* gh failure is transient and deliberately NOT cached: caching it would disable
// glyphs until process restart on one network blip.
const repoHandleCache = new Map<string, { owner: string; name: string } | null>();

/** Test-only: drop the memoized repo handles. */
export function __clearRepoHandleCacheForTests(): void {
  repoHandleCache.clear();
}

/** The `owner/name` for `repoRoot`, memoized. Returns null when the handle isn't a clean two-part
 *  slug or `gh` failed — the caller then skips checks entirely and commits render unglyphed. */
export async function resolveRepoHandle(
  repoRoot: string,
  timeout = 15_000,
): Promise<{ owner: string; name: string } | null> {
  const memo = repoHandleCache.get(repoRoot);
  if (memo !== undefined) return memo;
  let handle: { owner: string; name: string } | null;
  try {
    handle = parseOwnerName(
      await gh(repoRoot, ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], timeout),
    );
  } catch {
    // Transient — do NOT memoize, so the next thread retries.
    return null;
  }
  repoHandleCache.set(repoRoot, handle); // includes the permanent negative
  return handle;
}

/** What the bounded timeline page loop returns. `stoppedShort` means "the timeline may have more
 *  rows than we fetched" and has exactly three causes — the page cap, the budget floor, and a
 *  failure on page ≥ 2. All three shorten the `commented` stream the same way, so all three feed
 *  `truncated` and arm the comments top-up; the cause does not change the remedy. A short page is
 *  the one exit that does NOT set it: that is the timeline genuinely ending. */
type TimelinePages = { rows: unknown[]; stoppedShort: boolean };

/**
 * Walk `/issues/{n}/timeline` under ONE shared time budget.
 *
 * `gh api --paginate` is not used here: it pages *"until there are no more pages of results"* and
 * exposes no page-limit flag, so the only way to bound the walk is to hand-roll it. The cap that
 * `paginateCounts` gets comes from being a JS cursor loop, not from a `gh` flag.
 *
 * The budget is a **total**, not a per-page allowance. `gh()` takes its timeout per invocation, so
 * ten sequential spawns at the 15 s default would put the ceiling at 150 s — an order of magnitude
 * worse than the single `--paginate` spawn this replaces. The loop tracks a deadline and passes
 * each page whatever remains.
 *
 * Exported for unit tests; `run` is injected so the loop is testable without shelling out.
 */
export async function fetchTimelinePages(
  run: (page: number, timeoutMs: number) => Promise<string>,
  opts: { maxPages?: number; budgetMs?: number; minPageMs?: number; now?: () => number } = {},
): Promise<TimelinePages> {
  const maxPages = opts.maxPages ?? TIMELINE_MAX_PAGES;
  const budgetMs = opts.budgetMs ?? TIMELINE_BUDGET_MS;
  const minPageMs = opts.minPageMs ?? TIMELINE_MIN_PAGE_MS;
  const now = opts.now ?? Date.now;

  const deadline = now() + budgetMs;
  const rows: unknown[] = [];
  let stoppedShort = false;
  let page = 1;

  for (; page <= maxPages; page++) {
    const remaining = deadline - now();
    // Never spawn a page that cannot finish. A bare `remaining <= 0` guard catches only the exact
    // boundary; the realistic case is 300 ms left, which spawns gh with a 300 ms timeout, throws,
    // and looks indistinguishable from a real endpoint failure.
    if (remaining < minPageMs) {
      stoppedShort = true;
      break;
    }
    let parsed: unknown[];
    try {
      parsed = z.array(z.unknown()).parse(JSON.parse(await run(page, remaining)));
    } catch (err) {
      // Page 1 rethrows so the caller's inner catch can decide whether substitution helps —
      // nothing was fetched, so there is nothing to lose. A failure on any later page keeps the
      // pages already in hand: discarding nine good pages to re-fetch comments-only is strictly
      // worse than what the loop already holds.
      if (page === 1) throw err;
      stoppedShort = true;
      break;
    }
    rows.push(...parsed);
    if (parsed.length < TIMELINE_PER_PAGE) break; // short page — the real end of the timeline
  }
  if (page > maxPages) stoppedShort = true; // fell out on the page cap

  return { rows, stoppedShort };
}

/** SHAs per rollup query. Aliases resolve independently, so a chunk that fails costs only its own
 *  glyphs — but an unbounded alias list would eventually blow the query size limit. */
export const COMMIT_CHECKS_CHUNK = 50;

/** One aliased `object(oid:)` per SHA. `oid` requires a FULL 40-char SHA in both literal and
 *  variable form (`Could not coerce value "babda63" to GitObjectID`), which constrains fixtures
 *  rather than production data — the timeline always supplies full SHAs. */
function commitChecksQuery(shas: string[]): string {
  const aliases = shas
    .map((sha, i) => `    c${i}: object(oid: "${sha}") { ... on Commit { statusCheckRollup { state } } }`)
    .join('\n');
  return `query ($owner: String!, $name: String!) {\n  repository(owner: $owner, name: $name) {\n${aliases}\n  }\n}`;
}

const ghCommitChecksSchema = z.record(
  z.string(),
  z.object({ statusCheckRollup: z.object({ state: z.string().nullish() }).nullish() }).nullish(),
);

/**
 * Rolled-up CI state per commit SHA, as a `sha → checks` map.
 *
 * Batched and aliased so a 40-commit PR costs one subprocess, not forty. Verified against the live
 * API: each alias resolves independently and an unknown SHA comes back `null` rather than erroring
 * the batch, so partial results degrade cleanly.
 *
 * Degrades to an empty map on any failure — exactly as `fetchCommentCounts` does for counts. The
 * caller then leaves `checks` **absent**, which the UI renders as no glyph. Exported for tests;
 * `runGraphql` is injected so this is testable without shelling out.
 */
export async function fetchCommitChecks(
  runGraphql: GraphqlRunner,
  owner: string,
  name: string,
  shas: string[],
  chunkSize = COMMIT_CHECKS_CHUNK,
): Promise<Record<string, ForgeTimelineEvent['checks']>> {
  const out: Record<string, ForgeTimelineEvent['checks']> = {};
  if (shas.length === 0) return out;

  for (let i = 0; i < shas.length; i += chunkSize) {
    const chunk = shas.slice(i, i + chunkSize);
    try {
      const raw = JSON.parse(await runGraphql(commitChecksQuery(chunk), { owner, name })) as {
        data?: { repository?: unknown };
      };
      const repository = ghCommitChecksSchema.parse(raw?.data?.repository ?? {});
      chunk.forEach((sha, index) => {
        const node = repository[`c${index}`];
        if (!node) return; // unknown SHA → alias resolved null; leave `checks` absent
        // Adapt the single rollup state into the array shape `rollupToChecks` expects, so the
        // existing FAILURE/PENDING/SUCCESS vocabulary is reused rather than duplicated.
        out[sha] = node.statusCheckRollup
          ? rollupToChecks([{ state: node.statusCheckRollup.state, status: null, conclusion: null }])
          : null; // no CI configured — distinct from absent
      });
    } catch {
      // A failed chunk costs only its own glyphs; the rest still resolve.
    }
  }
  return out;
}

// ---- lazy PR checks hydration (#664) ---------------------------------------
// The list call (`fetchGithub`) no longer fetches `statusCheckRollup` — the dominant cost on
// repos with many open PRs — so the tab paints fast even at a high limit. Each PR row's checks
// glyph is hydrated afterwards, on demand, for the on-screen rows only, through this batched
// query. Mirrors `fetchCommentCounts` / `fetchCommitChecks`: aliased so N PRs cost one
// subprocess, and any failure degrades to absent glyphs rather than failing the tab.

/** The single enum a PR row's checks glyph renders (never `undefined` on the wire). */
export type ChecksGlyph = 'passing' | 'failing' | 'pending' | null;

export type GithubChecksData =
  | { available: true; checks: Record<number, ChecksGlyph> }
  | { available: false; reason: string };

/** PR numbers per checks query. Aliases resolve independently (a failed chunk costs only its own
 *  glyphs); bounded so an unbounded number list can't blow the query size limit. Also the route's
 *  hard cap on how many PRs one request may ask about. */
export const GH_CHECKS_MAX = 100;

/** One aliased `pullRequest(number:)` per PR; the rolled-up CI state lives on the head commit. */
function prChecksQuery(numbers: number[], withSuites = true): string {
  const suites = withSuites ? ` ${CHECK_SUITES_FIELD}` : '';
  const aliases = numbers
    .map(
      (n, i) =>
        `    p${i}: pullRequest(number: ${n}) { commits(last: 1) { nodes { commit { statusCheckRollup { state }${suites} } } } }`,
    )
    .join('\n');
  return `query ($owner: String!, $name: String!) {\n  repository(owner: $owner, name: $name) {\n${aliases}\n  }\n}`;
}

const ghPrChecksSchema = z.record(
  z.string(),
  z
    .object({
      commits: z.object({
        nodes: z.array(
          z.object({
            commit: z.object({
              statusCheckRollup: z.object({ state: z.string().nullish() }).nullish(),
              checkSuites: ghCheckSuitesSchema,
            }),
          }),
        ),
      }),
    })
    .nullish(),
);

/**
 * Rolled-up CI state per PR number, as a `number → glyph` map.
 *
 * Batched and aliased so a 100-PR window costs one subprocess, not a hundred. Each alias resolves
 * independently and an unknown number comes back `null` (alias resolved null → left absent), so
 * partial results degrade cleanly. Degrades to an empty map on any failure — exactly as
 * `fetchCommitChecks` does. Exported for tests; `runGraphql` is injected so this is testable
 * without shelling out.
 */
export async function fetchPrChecks(
  runGraphql: GraphqlRunner,
  owner: string,
  name: string,
  numbers: number[],
  chunkSize = GH_CHECKS_MAX,
): Promise<Record<number, ChecksGlyph>> {
  const out: Record<number, ChecksGlyph> = {};
  if (numbers.length === 0) return out;

  for (let i = 0; i < numbers.length; i += chunkSize) {
    const chunk = numbers.slice(i, i + chunkSize);
    try {
      const raw = JSON.parse(
        await runChecksQuery(runGraphql, (withSuites) => prChecksQuery(chunk, withSuites), { owner, name }),
      ) as { data?: { repository?: unknown } };
      const repository = ghPrChecksSchema.parse(raw?.data?.repository ?? {});
      chunk.forEach((number, index) => {
        const node = repository[`p${index}`];
        if (!node) return; // unknown PR → alias resolved null; leave the glyph absent
        const head = node.commits.nodes[0]?.commit;
        // `null` = no CI configured — distinct from absent.
        out[number] = headChecksGlyph(head?.statusCheckRollup?.state, !!head?.statusCheckRollup, head?.checkSuites);
      });
    } catch {
      // A failed chunk costs only its own glyphs; the rest still resolve.
    }
  }
  return out;
}

// Per-PR checks cache: keyed `repoRoot␀number`, same 60 s TTL as the list cache but BOUNDED. Lets
// a repeated visible-window hydration within a minute serve cached glyphs instead of re-querying.
const checksCache = new Map<string, { at: number; glyph: ChecksGlyph }>();
const CHECKS_CACHE_MAX = 500;

/** Test hook — the per-PR checks cache would otherwise leak state across cases in one process. */
export function __clearChecksCacheForTests(): void {
  checksCache.clear();
}

/** Test hook — warm one PR's checks glyph, as a checks hydration would have. */
export function __seedChecksCacheForTests(repoRoot: string, number: number, glyph: ChecksGlyph): void {
  checksCache.set(`${repoRoot}\0${number}`, { at: Date.now(), glyph });
}

/**
 * Lazy checks glyphs for the given PR numbers (route-facing). Resolves the repo handle once,
 * serves fresh cache entries, queries only the misses, and degrades to `{ available: false,
 * reason }` when `gh` or the handle is unavailable — never a throw, never a 5xx (plan rule 7).
 * Numbers are de-duplicated, validated, and capped at `GH_CHECKS_MAX`.
 */
export async function fetchGithubChecks(repoRoot: string, numbers: number[]): Promise<GithubChecksData> {
  if (process.env.CEZ_DRY_RUN === '1') return mockGithubChecks(numbers);
  const wanted = [...new Set(numbers)].filter((n) => Number.isInteger(n) && n > 0).slice(0, GH_CHECKS_MAX);
  const checks: Record<number, ChecksGlyph> = {};
  const misses: number[] = [];
  const now = Date.now();
  for (const n of wanted) {
    const hit = checksCache.get(`${repoRoot}\0${n}`);
    if (hit && now - hit.at < CACHE_MS) checks[n] = hit.glyph;
    else misses.push(n);
  }
  if (misses.length === 0) return { available: true, checks };
  try {
    const repoOut = await gh(repoRoot, ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']);
    const ownerName = parseOwnerName(repoOut);
    if (!ownerName) return { available: false, reason: 'repository handle unavailable' };
    const runGraphql: GraphqlRunner = (query, variables) => {
      const args = ['api', 'graphql', '-f', `query=${query}`];
      for (const [key, value] of Object.entries(variables)) args.push('-f', `${key}=${value}`);
      return gh(repoRoot, args);
    };
    const fetched = await fetchPrChecks(runGraphql, ownerName.owner, ownerName.name, misses);
    for (const n of misses) {
      // Absent (unknown/closed PR) caches as `null` so a nonexistent number isn't re-queried.
      const glyph: ChecksGlyph = n in fetched ? fetched[n]! : null;
      checks[n] = glyph;
      checksCache.set(`${repoRoot}\0${n}`, { at: now, glyph });
    }
    while (checksCache.size > CHECKS_CACHE_MAX) {
      const oldest = checksCache.keys().next().value;
      if (oldest === undefined) break;
      checksCache.delete(oldest);
    }
    return { available: true, checks };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      available: false,
      reason: /ENOENT/.test(message)
        ? 'gh CLI not found — install it and run `gh auth login`'
        : firstLine(message),
    };
  }
}

export type HeadChecksVerdict =
  | { kind: 'unavailable' }
  | { kind: 'stale'; headOid: string }
  | { kind: 'conflict' }
  | { kind: 'checks'; glyph: ChecksGlyph };

/**
 * CI verdict for one exact commit of a PR (#1533), never the 60 s PR-number cache: `stale` while
 * the PR's head is not `sha` yet (a push not landed), `conflict` for a CONFLICTING PR at that head,
 * else the rollup for `sha` itself. Offline or gh logged out is `unavailable`, not a verdict.
 */
export async function fetchPrHeadChecks(repoRoot: string, number: number, sha: string): Promise<HeadChecksVerdict> {
  try {
    const pr = JSON.parse(await gh(repoRoot, ['pr', 'view', String(number), '--json', 'headRefOid,mergeable'])) as {
      headRefOid?: unknown;
      mergeable?: unknown;
    };
    if (typeof pr.headRefOid !== 'string' || !pr.headRefOid) return { kind: 'unavailable' };
    if (pr.headRefOid.toLowerCase() !== sha.toLowerCase()) return { kind: 'stale', headOid: pr.headRefOid };
    if (pr.mergeable === 'CONFLICTING') return { kind: 'conflict' };
    const ownerName = parseOwnerName(await gh(repoRoot, ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']));
    if (!ownerName) return { kind: 'unavailable' };
    const runGraphql: GraphqlRunner = (query, variables) => {
      const args = ['api', 'graphql', '-f', `query=${query}`];
      for (const [key, value] of Object.entries(variables)) args.push('-f', `${key}=${value}`);
      return gh(repoRoot, args);
    };
    const checks = await fetchCommitChecks(runGraphql, ownerName.owner, ownerName.name, [sha]);
    // The query failed or the SHA is unknown to GitHub yet: keep polling, do not guess.
    if (!(sha in checks)) return { kind: 'unavailable' };
    return { kind: 'checks', glyph: checks[sha] ?? null };
  } catch {
    return { kind: 'unavailable' };
  }
}

const prWatchSchema = z.object({
  state: z.string().nullish(),
  headRefOid: z.string().min(1),
  mergeable: z.string().nullish(),
  reviewDecision: z.string().nullish(),
  statusCheckRollup: z
    .array(
      z.object({
        name: z.string().nullish(),
        context: z.string().nullish(),
        workflowName: z.string().nullish(),
        status: z.string().nullish(),
        conclusion: z.string().nullish(),
        state: z.string().nullish(),
      }),
    )
    .nullish(),
  reviews: z.array(z.unknown()).nullish(),
  comments: z.array(z.unknown()).nullish(),
});

const prEndStateSchema = z.object({
  state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
  headRefName: z.string(),
  // Passed to `git fetch` as an argument, so only a full sha may pass.
  headRefOid: z.string().regex(/^[0-9a-f]{40}$/i),
});
export type PrEndState = z.infer<typeof prEndStateSchema>;

/** A PR's state and head, for the merged-branch refork on Continue. `null` = cannot tell. */
export async function fetchPrEndState(repoRoot: string, number: number): Promise<PrEndState | null> {
  if (process.env.CEZ_DRY_RUN === '1') return null;
  try {
    const raw = await gh(repoRoot, ['pr', 'view', String(number), '--json', 'state,headRefName,headRefOid']);
    const parsed = prEndStateSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * What a parked monitor is waiting on, as one comparable string (#2040): the PR's state, head,
 * conflict flag, review decision, every check's status and the review/comment counts. Timings
 * are left out so a still-running check reads the same on every poll. `null` = cannot tell.
 */
export async function fetchPrWatchFingerprint(repoRoot: string, number: number): Promise<string | null> {
  if (process.env.CEZ_DRY_RUN === '1') return null;
  try {
    const raw = await gh(repoRoot, [
      'pr', 'view', String(number),
      '--json', 'state,headRefOid,mergeable,reviewDecision,statusCheckRollup,reviews,comments',
    ]);
    const parsed = prWatchSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    const pr = parsed.data;
    const checks = (pr.statusCheckRollup ?? [])
      .map((c) => [c.workflowName ?? '', c.name ?? c.context ?? '', c.status ?? '', c.conclusion ?? c.state ?? ''].join('\u0000'))
      .sort();
    return JSON.stringify({
      state: pr.state ?? null,
      head: pr.headRefOid,
      // UNKNOWN ↔ MERGEABLE flips while GitHub recomputes; only a conflict is actionable.
      conflicting: pr.mergeable === 'CONFLICTING',
      reviewDecision: pr.reviewDecision ?? null,
      checks,
      reviews: pr.reviews?.length ?? 0,
      comments: pr.comments?.length ?? 0,
    });
  } catch {
    return null;
  }
}

/**
 * A parked task's CI wait (`PrWatchHub`): the PR as `pr-watch.ts` compares it, from the same
 * `gh pr view` fields as the fingerprint. The rollup carries no required flag, so every check gates.
 */
export async function fetchPrWatchView(repoRoot: string, number: number): Promise<PrWatchView | null> {
  if (process.env.CEZ_DRY_RUN === '1') return null;
  try {
    const raw = await gh(repoRoot, ['pr', 'view', String(number), '--json', 'state,headRefOid,mergeable,reviewDecision,statusCheckRollup']);
    const parsed = prWatchSchema.safeParse(JSON.parse(raw));
    return parsed.success ? prWatchViewOfGh(parsed.data) : null;
  } catch {
    return null;
  }
}

export function prWatchViewOfGh(pr: z.infer<typeof prWatchSchema>): PrWatchView {
  const states = (pr.statusCheckRollup ?? []).map((check) => (check.conclusion || check.state || check.status || '').toUpperCase());
  const glyph = states.length === 0 ? null
    : states.some((state) => ['FAILURE', 'ERROR', 'TIMED_OUT', 'ACTION_REQUIRED', 'CANCELLED', 'STARTUP_FAILURE'].includes(state)) ? 'failing'
      : states.some((state) => ['PENDING', 'IN_PROGRESS', 'QUEUED', 'EXPECTED', 'WAITING', 'REQUESTED', ''].includes(state)) ? 'pending'
        : 'passing';
  const state = (pr.state ?? '').toUpperCase();
  const review = (pr.reviewDecision ?? '').toUpperCase();
  return {
    state: state === 'MERGED' ? 'merged' : state === 'CLOSED' ? 'closed' : 'open',
    head: pr.headRefOid.toLowerCase(),
    checks: glyph === 'failing' ? 'failed' : glyph === 'pending' ? 'pending' : glyph === 'passing' ? 'passed' : 'none',
    mergeable: pr.mergeable === 'MERGEABLE' ? 'mergeable' : pr.mergeable === 'CONFLICTING' ? 'conflicting' : 'unknown',
    review: review === 'APPROVED' ? 'approved' : review === 'CHANGES_REQUESTED' ? 'changes-requested' : review === 'REVIEW_REQUIRED' ? 'review-required' : 'unknown',
  };
}

/** CEZ_DRY_RUN=1 — glyphs straight from the mock catalog so the offline demo shows checks. */
function mockGithubChecks(numbers: number[]): GithubChecksData {
  const byNumber = new Map(mockGithub().prs.map((p) => [p.number, (p.checks ?? null) as ChecksGlyph]));
  const checks: Record<number, ChecksGlyph> = {};
  for (const n of numbers) checks[n] = byNumber.get(n) ?? null;
  return { available: true, checks };
}

// ---- reference status (task chips) -----------------------------------------
// The task tables paint a PR/issue chip per row and, until this seam existed, had nothing to
// paint it WITH: `RunRecord` stores the number and the URL, never the state, so a merged PR and
// an abandoned one looked identical. This is the batched read behind those chips — one aliased
// GraphQL query for a whole table, mirroring `fetchPrChecks` in shape, cache and degrade.
//
// Deliberately NOT `prMergeState`: that answers "may I press Merge on THIS one" and costs a
// request (plus a merge-policy lookup) per PR. A table needs a glyph per row, not a merge gate.

/** Where a referenced PR or issue stands. Mirrored by `referenceStatusSchema` in the contract —
 *  see there for why PR `closed` and issue `completed` are separate words. */
export type ReferenceStatus =
  | 'draft'
  | 'review-required'
  | 'changes-requested'
  | 'checks-pending'
  | 'checks-failing'
  | 'ready'
  | 'merged'
  | 'closed'
  | 'open'
  | 'completed'
  | 'not-planned';

export type GithubRefStatusData =
  | {
      available: true;
      prs: Record<number, ReferenceStatus>;
      issues: Record<number, ReferenceStatus>;
      /** The OPEN pull requests among them that do not merge into their base — the second axis,
       *  never folded into a status. Optional on the wire, and absent means "nothing is known"
       *  rather than "no conflicts"; see `conflicts` in the contract. */
      conflicts?: number[];
      /** The OPEN pull requests whose mergeability GitHub is still computing (UNKNOWN). */
      mergeUnknown?: number[];
      mergeReady?: Record<number, string>;
      /** When to ask again, or `null` when nothing here can change. See `recheckAfterMs` in the
       *  contract for why the SERVER answers this. */
      recheckAfterMs: number | null;
    }
  | { available: false; reason: string; recheckAfterMs: number | null };

/** Numbers per kind in one ref-status query — the same bound, and for the same reasons, as
 *  `GH_CHECKS_MAX`: aliases resolve independently, and the query size stays finite. Taken from the
 *  contract rather than restated, because the cockpit caps its batches by the same number and a
 *  client that guessed high would have every chip in a batch 400 instead of losing its tail. */
export const GH_REF_STATUS_MAX = REFERENCE_STATUS_MAX;

/** A requested reviewer, as either connection spells them. `login` covers `User` and `Bot`, `slug`
 *  covers `Team`; `reviewerKey` folds them into one comparable string. */
const reviewerRefSchema = z
  .object({
    __typename: z.string().nullish(),
    login: z.string().nullish(),
    slug: z.string().nullish(),
  })
  .nullish();

/** One reviewer as a comparable key, or `null` when GitHub named nobody we can match on — which
 *  must never compare equal to another unnamed reviewer, hence `null` rather than a shared "". */
function reviewerKey(ref: z.infer<typeof reviewerRefSchema>): string | null {
  const name = ref?.login ?? ref?.slug;
  return name ? `${ref?.__typename ?? '?'}:${name}` : null;
}

const ghRefStatusPrSchema = z
  .object({
    state: z.string(),
    title: z.string().nullish(),
    url: z.string().nullish(),
    /** When it merged or closed: Needs you settles an item only for a PR that ended after it began. */
    mergedAt: z.string().nullish(),
    closedAt: z.string().nullish(),
    isDraft: z.boolean().nullish(),
    reviewDecision: z.string().nullish(),
    /** `MERGEABLE` | `CONFLICTING` | `UNKNOWN` — GitHub computes it in the background, so
     *  `UNKNOWN` is normal on a PR that was just pushed and must never read as "clean". */
    mergeable: z.string().nullish(),
    mergeStateStatus: z.string().nullish(),
    commits: z
      .object({
        nodes: z.array(
          z.object({
            commit: z.object({
              committedDate: z.string().nullish(),
              /** `totalCount` says whether the head is a merge; the first parent is the branch's
               *  previous tip, which is the newest commit that is actual WORK when it is. */
              parents: z
                .object({
                  totalCount: z.number(),
                  nodes: z.array(z.object({ committedDate: z.string().nullish() }).nullish()).nullish(),
                })
                .nullish(),
              statusCheckRollup: z.object({ state: z.string().nullish() }).nullish(),
              checkSuites: ghCheckSuitesSchema,
            }),
          }),
        ),
      })
      .nullish(),
    reviews: z.object({ nodes: z.array(z.object({ submittedAt: z.string().nullish() })) }).nullish(),
    /** Who is on the hook RIGHT NOW. The reviewers are carried, not just the count, because a
     *  request's date has to be matched to a request that still stands — see `reviewRequestedAt`. */
    reviewRequests: z
      .object({
        totalCount: z.number(),
        nodes: z.array(z.object({ requestedReviewer: reviewerRefSchema }).nullish()).nullish(),
      })
      .nullish(),
    duplicates: z.object({ nodes: z.array(z.object({
      __typename: z.string(),
      duplicate: z.object({ url: z.string() }).nullish(),
      canonical: z.object({ url: z.string() }).nullish(),
    }).nullable()) }).nullish().catch(undefined),
    timelineItems: z
      .object({
        nodes: z
          .array(z.object({ createdAt: z.string().nullish(), requestedReviewer: reviewerRefSchema }).nullish())
          .nullish(),
      })
      .nullish(),
  })
  .nullish();

type GhRefStatusPr = NonNullable<z.infer<typeof ghRefStatusPrSchema>>;

/**
 * When was the newest STILL-STANDING review request made?
 *
 * The two connections answer different halves and neither answers both: `reviewRequests` says who
 * is on the hook right now but carries no date, while a `ReviewRequestedEvent` carries the date and
 * survives the request being withdrawn. Reading the newest event on its own therefore dates a
 * request that may no longer exist — and a request added after a review and then removed would make
 * a live rejection read as answered, which is the exact bug the precedence above exists to fix.
 * Matching the two by reviewer is what keeps the date attached to a request that is really there.
 *
 * `null` when nothing matches, which the precedence reads as an undated request and treats
 * conservatively: the review stands rather than being dismissed on a guess.
 */
function standingReviewRequestedAt(
  requests: GhRefStatusPr['reviewRequests'],
  timeline: GhRefStatusPr['timelineItems'],
): string | null {
  const standing = new Set<string>();
  for (const node of requests?.nodes ?? []) {
    const key = reviewerKey(node?.requestedReviewer);
    if (key) standing.add(key);
  }
  if (standing.size === 0) return null;
  let newest: string | null = null;
  for (const node of timeline?.nodes ?? []) {
    if (!node?.createdAt) continue;
    const key = reviewerKey(node.requestedReviewer);
    if (!key || !standing.has(key)) continue;
    if (!newest || isAfter(node.createdAt, newest)) newest = node.createdAt;
  }
  return newest;
}

const ghRefStatusIssueSchema = z.object({ state: z.string(), stateReason: z.string().nullish() }).nullish();

// The aliases hold two DIFFERENT shapes, so the record stays unvalidated here and each alias is
// parsed by its own schema below. A union at this level would be wrong, not merely loose: zod
// strips unknown keys, so a PR node matched by the issue arm would come back with `isDraft` and
// `commits` silently removed.
const ghRefStatusSchema = z.record(z.string(), z.unknown());

/**
 * One alias per NUMBER, asking `issueOrPullRequest` rather than `pullRequest`/`issue`.
 *
 * Issues and pull requests share one numbering space in a repository, so a number is exactly one
 * of the two and asking which is a question the forge can answer — where asking `issue(number:)`
 * about a pull request is a question with no answer, and GitHub says so with a NOT_FOUND *error*
 * rather than a null. That mattered far more than it looks: `gh api graphql` exits non-zero the
 * moment a response carries an `errors` array, so one mis-guessed kind used to fail the whole
 * batch and report every reference in it as "not found" (see `refStatusGraphql`).
 *
 * It also fixes the reference whose kind the cockpit guessed wrong — `taskReferences` infers it
 * from which field carried the number, and a bare `#774` can land in either — because the answer
 * carries `__typename` and is filed under what the number REALLY is.
 *
 * `committedDate`, the head commit's `parents.totalCount` (`first: 0` — the COUNT is the whole
 * question, so no parent is fetched) and the last CHANGES_REQUESTED review's `submittedAt` cost
 * nothing extra, riding the same node, and are what let the precedence tell a review the author has
 * already responded to from one still about the code on screen. The last `ReviewRequestedEvent` is
 * asked for the same reason: `reviewRequests` says only THAT someone is on the hook, never since
 * when, and the difference between a request made before the review and one made after it is the
 * difference between a reviewer who has not looked yet and an author who has answered.
 *
 * `mergeable` rides it too, and is the reason the batch can answer "this one conflicts" without
 * the per-PR probe `prMergeState` runs for the merge box. It is NOT folded into the status: see
 * `conflicts` in the contract for why the two stay separate axes.
 */
function refStatusQuery(numbers: number[], withSuites = true): string {
  const suites = withSuites ? ` ${CHECK_SUITES_FIELD}` : '';
  const aliases = numbers
    .map(
      (n, i) =>
        `    r${i}: issueOrPullRequest(number: ${n}) { __typename ... on PullRequest { title url state mergedAt closedAt isDraft reviewDecision mergeable mergeStateStatus commits(last: 1) { nodes { commit { committedDate parents(first: 1) { totalCount nodes { committedDate } } statusCheckRollup { state }${suites} } } } reviews(last: 1, states: CHANGES_REQUESTED) { nodes { submittedAt } } reviewRequests(first: 20) { totalCount nodes { requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Team { slug } } } } duplicates: timelineItems(last: 1, itemTypes: [MARKED_AS_DUPLICATE_EVENT, UNMARKED_AS_DUPLICATE_EVENT]) { nodes { __typename ... on MarkedAsDuplicateEvent { duplicate { ... on PullRequest { url } } canonical { ... on PullRequest { url } } } } } timelineItems(last: 20, itemTypes: [REVIEW_REQUESTED_EVENT]) { nodes { ... on ReviewRequestedEvent { createdAt requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Team { slug } } } } } } ... on Issue { state stateReason } }`,
    )
    .join('\n');
  return `query ($owner: String!, $name: String!) {\n  repository(owner: $owner, name: $name) {\n    viewerPermission\n${aliases}\n  }\n}`;
}

/**
 * The one place a PR's signals collapse into a single word.
 *
 * The question the chip answers is "what is this waiting on RIGHT NOW", so the ranking is by
 * freshness of the signal, not by how heavy a blocker it is:
 *
 * Read the ranking as **whose move is it**, which is the question a table is scanned for:
 *
 *  1. `merged` / `closed` — nobody's. Terminal, whatever checks or reviews say.
 *  2. `draft` — the author's, and they have said so themselves.
 *  3. `checks-pending` — the machine's. CI running means a commit was JUST pushed, the newest
 *     thing that has happened to this PR, so it outranks a requested change unconditionally.
 *  4. `changes-requested` — the AUTHOR's, and only while that is still true: the review must be
 *     about the code that is there now, with no re-review already asked for.
 *  5. `checks-failing` — the author's again. A reviewer cannot approve a red PR anyway.
 *  6. `review-required` — the REVIEWER's: they have been asked, or the author has answered and
 *     the merge is now blocked on someone coming back to look.
 *  7. `ready` — open, not a draft, nothing failing, nothing running, nobody waited on.
 *
 * The subtle one is (4) → (6), and it is not a preference but a data finding. `reviewDecision`
 * stays `CHANGES_REQUESTED` after the author has responded — GitHub does not clear it until a
 * reviewer submits again — so on its own it points at the author forever. Two signals say the ball
 * has moved back:
 *
 *  - **a review request made AFTER the review**, which is the author clicking re-request.
 *    Authoritative, and observed live alongside a stale `CHANGES_REQUESTED` and an EMPTY
 *    `latestReviews` — the case that has no other tell.
 *  - **a non-merge commit newer than the review**, the fallback for an author who pushed without
 *    clicking anything. Merges are excluded because GitHub's "Update branch" button writes one,
 *    dated now, that answers nothing — the reflexive click on a stale PR must not clear a
 *    rejection.
 *
 * The "after" in the first one is load-bearing, and its absence was a reported bug. A request that
 * PREDATES the review is a reviewer who has not looked yet, and on a PR where several people were
 * asked and one of them rejected it the others stay listed forever — so a bare
 * `reviewRequests.totalCount > 0` reads a live "changes requested" as answered and hides it behind
 * "waiting for review" (observed live: three reviewers asked at 10:28, changes requested
 * the next day, one reviewer still pending).
 *
 * Either way the words change from "you owe edits" to "they owe a look", and so does the colour:
 * danger is the author's move, info is the reviewer's.
 *
 * Both timestamps are optional and their ABSENCE is conservative: with no dates to compare and no
 * re-request, a review counts as current, and the chip keeps pointing at the author.
 *
 * `reviewDecision` is null on a repo with no review policy, which is exactly why `ready` is not
 * spelled "approved": on such a repo a green PR IS ready, and no approval will ever arrive — but a
 * requested reviewer still moves it to `review-required`, because someone was explicitly asked.
 */
export function derivePrReferenceStatus(pr: {
  state: string;
  isDraft?: boolean | null;
  reviewDecision?: string | null;
  checks: ChecksGlyph;
  /** ISO-8601 commit date of the head commit. `committedDate`, not a push time: GitHub's
   *  `pushedDate` is deprecated and comes back null on new PRs. */
  headCommittedAt?: string | null;
  /** How many parents the head commit has. 2+ means a MERGE — "Update branch" pulling the base in,
   *  not work on the review. See `answered` below. Absent reads as an ordinary commit: the push
   *  rule is the common path and must not switch off on a field GitHub declined to send. */
  headParentCount?: number | null;
  /** ISO-8601 `committedDate` of the head's FIRST parent, which on a merge is the branch's previous
   *  tip — the newest commit that is actual work. Only read when the head is a merge. */
  headFirstParentCommittedAt?: string | null;
  /** ISO-8601 `submittedAt` of the most recent CHANGES_REQUESTED review, when there is one. */
  changesRequestedAt?: string | null;
  /** Is a reviewer currently ON THE HOOK — `reviewRequests.totalCount > 0`? True after the author
   *  clicks re-request, which is the one thing that says so while `reviewDecision` still reads
   *  `CHANGES_REQUESTED` — but also true of a reviewer asked long ago who never looked, hence
   *  `reviewRequestedAt`. */
  reviewRequested?: boolean | null;
  /** ISO-8601 `createdAt` of the most recent `ReviewRequestedEvent`, which is WHEN the standing
   *  request was made. Only a request younger than the review can be an answer to it. */
  reviewRequestedAt?: string | null;
}): ReferenceStatus {
  const state = pr.state.toUpperCase();
  if (state === 'MERGED') return 'merged';
  if (state === 'CLOSED') return 'closed';
  if (pr.isDraft) return 'draft';
  if (pr.checks === 'pending') return 'checks-pending';

  const decision = (pr.reviewDecision ?? '').toUpperCase();
  const changesRequested = decision === 'CHANGES_REQUESTED';
  // Has the author already answered the review — by asking for another look, or by pushing?
  // A standing request counts as the ask only if it POSTDATES the review; one made before it is a
  // reviewer who has not got to the PR yet, and on a PR where someone else rejected it that
  // request would otherwise mask the rejection indefinitely. With no review date at all it still
  // counts — that is the empty-`reviews` case above, where it is the only signal there is.
  const reRequested =
    pr.reviewRequested === true && (!pr.changesRequestedAt || isAfter(pr.reviewRequestedAt, pr.changesRequestedAt));
  // A push counts as the answer, judged by the newest commit that is actual WORK. GitHub's "Update
  // branch" button (and this cockpit's own "Resolve conflicts") writes `Merge branch 'main' into
  // <branch>` dated NOW, newer than any review while addressing none of it: the click people make
  // reflexively on a stale PR must not wipe a rejection off the chip. Two parents is what tells
  // that commit apart from work.
  //
  // Which is why a merge is not simply DISQUALIFYING: it is transparent. Reading only the head
  // would let a merge landing on top of a genuine fix erase that fix's answer and flip the chip
  // back to red, blaming an author who already responded — the same misattribution this whole
  // function exists to prevent, just pointed the other way. The merge's FIRST parent is the
  // branch's previous tip, so it carries the date of the work the merge sat on top of.
  const workCommittedAt =
    (pr.headParentCount ?? 1) < 2 ? pr.headCommittedAt : pr.headFirstParentCommittedAt;
  const pushed = isAfter(workCommittedAt, pr.changesRequestedAt);
  const answered = reRequested || pushed;
  if (changesRequested && !answered) return 'changes-requested';
  if (pr.checks === 'failing') return 'checks-failing';
  // `APPROVED` is the forge saying the review requirement IS MET, and it outranks a pending
  // request: a reviewer left on the list after someone else approved is a courtesy ask, not an
  // unmet gate. (A repo needing two approvals reports `REVIEW_REQUIRED` until it has both, so
  // `APPROVED` never arrives early.) Without this, an approved, green, mergeable pull request
  // reads "waiting for review" for as long as anyone stays listed — which is indefinitely.
  if (decision === 'APPROVED') return 'ready';
  if (changesRequested || decision === 'REVIEW_REQUIRED' || pr.reviewRequested === true) {
    return 'review-required';
  }
  return 'ready';
}

/**
 * Whether this pull request's branch merges into its base — the OTHER axis, kept out of
 * `derivePrReferenceStatus` on purpose (see `conflicts` in the contract).
 *
 * Three values, and the third is the one that matters. GitHub does not store mergeability; it
 * COMPUTES it when asked, and answers `UNKNOWN` while the background job runs — which is the
 * normal answer for the first seconds after every push, and therefore for exactly the moment a
 * cockpit is most likely to be looking. `UNKNOWN` means *we were not told*, never *it is clean*,
 * and the caller must be able to tell those apart: it is what decides how soon to ask again
 * (`refStatusTtl`), and answering it as "not conflicting" with a one-minute TTL is precisely how a
 * conflicting pull request came to sit there wearing "Ready to merge".
 *
 * `undefined` for anything the question does not apply to: an issue, and a merged or closed pull
 * request (GitHub says `UNKNOWN` for those too, forever, and a terminal PR has no conflict left to
 * resolve — a merged PR wearing a conflict chip is a lie the state alone rules out).
 */
export type Mergeability = 'mergeable' | 'conflicting' | 'unknown';

export function mergeabilityOf(state: string, mergeable: string | null | undefined): Mergeability | undefined {
  if (state.toUpperCase() !== 'OPEN') return undefined;
  switch (mergeable?.toUpperCase()) {
    case 'MERGEABLE':
      return 'mergeable';
    case 'CONFLICTING':
      return 'conflicting';
    default:
      // Includes a field GitHub omitted entirely: not being told is not being told.
      return 'unknown';
  }
}

/** Did `later` happen AFTER `earlier` — a commit, or a re-request, landing past the review?
 *  Unparseable or missing dates answer `false`, which is the conservative direction for both
 *  callers: they only ever use a `true` to demote a review, so no answer must keep the review
 *  current rather than silently dismiss one. */
function isAfter(later?: string | null, earlier?: string | null): boolean {
  const a = later ? Date.parse(later) : NaN;
  const b = earlier ? Date.parse(earlier) : NaN;
  return Number.isFinite(a) && Number.isFinite(b) && a > b;
}

/**
 * An issue's two signals as one word. `NOT_PLANNED` is kept apart from `completed` because they
 * are opposite outcomes — "we did it" vs "we won't" — and a task whose issue was declined must
 * not read as a task that landed.
 */
export function deriveIssueReferenceStatus(issue: {
  state: string;
  stateReason?: string | null;
}): ReferenceStatus {
  if (issue.state.toUpperCase() !== 'CLOSED') return 'open';
  return (issue.stateReason ?? '').toUpperCase() === 'NOT_PLANNED' ? 'not-planned' : 'completed';
}

/** What one number turned out to be, and where it stands. `kind` is the forge's answer, not the
 *  caller's guess — see `refStatusQuery`. */
export interface ResolvedReference {
  kind: 'pr' | 'issue';
  status: ReferenceStatus;
  title?: string;
  url?: string;
  /** Where this pull request stands on the OTHER axis, or absent when the question does not
   *  apply (an issue, a merged or closed PR). Deliberately not folded into `status`; see
   *  `mergeabilityOf`, and `conflicts` in the contract. `unknown` is kept as a value rather than
   *  collapsed into "not conflicting", because it is the difference between an answer and a
   *  question GitHub has not finished answering. */
  mergeable?: Mergeability;
  mergeReady?: true;
  /** A merged or closed PR: when it ended (`mergedAt`, else `closedAt`). */
  endedAt?: string;
  approved?: true;
  supersededBy?: string;
  /** Cached CI check rollup (`passing` / `failing` / `pending`), when present on the PR head commit. */
  checks?: 'passing' | 'failing' | 'pending';
}

function exactSupersession(pr: GhRefStatusPr): string | undefined {
  const event = pr.duplicates?.nodes.at(-1);
  if (pr.state !== 'CLOSED' || event?.__typename !== 'MarkedAsDuplicateEvent') return undefined;
  const source = githubReviewPrRef(pr.url ?? undefined);
  const duplicate = githubReviewPrRef(event.duplicate?.url);
  const canonical = githubReviewPrRef(event.canonical?.url);
  if (!source || duplicate?.url.toLowerCase() !== source.url.toLowerCase() || !canonical) return undefined;
  const repo = (ref: typeof source) => `${ref.host}/${ref.owner}/${ref.repo}`.toLowerCase();
  return repo(source) === repo(canonical) && canonical.number !== source.number ? canonical.url : undefined;
}

/**
 * The outcome of one batched lookup. `failed` is what separates *this number is not in the
 * repository* from *we could not ask about this number* — an absence and a failure, which look
 * identical in a `number → status` map and mean opposite things to a reader ("that reference is
 * bogus" vs "GitHub is down"). Keeping them apart is what stops a transient error being cached,
 * and shown, as "not found".
 */
export interface RefStatusBatch {
  resolved: Record<number, ResolvedReference>;
  /** Numbers whose chunk threw. Nothing is known about them either way. */
  failed: number[];
  /** First failure's message, for the payload's `reason`. */
  reason?: string;
}

/**
 * Status per NUMBER, resolved to whatever that number actually is.
 *
 * Batched and aliased like `fetchPrChecks`: one subprocess per chunk, each alias resolving
 * independently, and a number the forge does not have simply staying absent from `resolved` (its
 * chip then renders neutral, as it did before this seam existed). A failed chunk costs only its
 * own numbers, and says so rather than letting them look absent. Exported for tests; `runGraphql`
 * is injected so this is testable without shelling out.
 */
export async function fetchRefStatuses(
  runGraphql: GraphqlRunner,
  owner: string,
  name: string,
  numbers: number[],
  chunkSize = GH_REF_STATUS_MAX,
): Promise<RefStatusBatch> {
  const out: RefStatusBatch = { resolved: {}, failed: [] };
  if (numbers.length === 0) return out;

  for (let i = 0; i < numbers.length; i += chunkSize) {
    const chunk = numbers.slice(i, i + chunkSize);
    try {
      const raw = JSON.parse(
        await runChecksQuery(runGraphql, (withSuites) => refStatusQuery(chunk, withSuites), { owner, name }),
      ) as { data?: { repository?: unknown } };
      const repository = ghRefStatusSchema.parse(raw?.data?.repository ?? {});
      const canWrite = repository.viewerPermission === 'ADMIN' || repository.viewerPermission === 'MAINTAIN' || repository.viewerPermission === 'WRITE';
      chunk.forEach((number, index) => {
        const node = repository[`r${index}`] as { __typename?: string } | null | undefined;
        // Absent alias → the number is not in this repository at all. Left out of the map, which
        // is what the route reports as "not found" and the chip paints as neutral.
        if (!node) return;
        if (node.__typename === 'PullRequest') {
          const pr = ghRefStatusPrSchema.parse(node);
          if (!pr) return;
          const head = pr.commits?.nodes[0]?.commit;
          const rollup = head?.statusCheckRollup;
          const checks = headChecksGlyph(rollup?.state, !!rollup, head?.checkSuites);
          const mergeability = mergeabilityOf(pr.state, pr.mergeable);
          const mergeReady = canWrite && pr.state === 'OPEN' && pr.isDraft === false &&
            mergeability === 'mergeable' && pr.mergeStateStatus === 'CLEAN' &&
            checks !== 'pending' && checks !== 'failing' &&
            pr.reviewDecision !== 'REVIEW_REQUIRED' && pr.reviewDecision !== 'CHANGES_REQUESTED';
          const supersededBy = exactSupersession(pr);
          out.resolved[number] = {
            kind: 'pr',
            ...(pr.title ? { title: pr.title } : {}),
            ...(pr.url ? { url: pr.url } : {}),
            ...(pr.reviewDecision === 'APPROVED' ? { approved: true } : {}),
            ...(supersededBy ? { supersededBy } : {}),
            status: derivePrReferenceStatus({
              state: pr.state,
              isDraft: pr.isDraft,
              reviewDecision: pr.reviewDecision,
              // The same glyph the GitHub tab paints, so chip and tab agree (#2036).
              checks,
              headCommittedAt: head?.committedDate,
              // Two parents = "Update branch", which is dated now and answers nothing on its own —
              // so the first parent's date, the work it sat on top of, is carried with it.
              headParentCount: head?.parents?.totalCount,
              headFirstParentCommittedAt: head?.parents?.nodes?.[0]?.committedDate,
              // `reviews(last: 1, states: CHANGES_REQUESTED)` — the timestamp only. WHETHER changes
              // are requested stays `reviewDecision`'s answer, which is the one that accounts for
              // dismissed and superseded reviews.
              changesRequestedAt: pr.reviews?.nodes[0]?.submittedAt,
              reviewRequested: (pr.reviewRequests?.totalCount ?? 0) > 0,
              // WHEN that standing request was made. `reviewRequests` carries no date of its own,
              // and without one an old request looks exactly like a re-request.
              reviewRequestedAt: standingReviewRequestedAt(pr.reviewRequests, pr.timelineItems),
            }),
            // The tri-state, not a boolean: `unknown` has to survive as far as the cache, which
            // is what decides to ask again within the 5 s mergeability window.
            ...(mergeability ? { mergeable: mergeability } : {}),
            ...(mergeReady ? { mergeReady: true } : {}),
            ...((pr.mergedAt ?? pr.closedAt) ? { endedAt: (pr.mergedAt ?? pr.closedAt)! } : {}),
            ...(checks ? { checks } : {}),
          };
        } else if (node.__typename === 'Issue') {
          const issue = ghRefStatusIssueSchema.parse(node);
          if (!issue) return;
          out.resolved[number] = { kind: 'issue', status: deriveIssueReferenceStatus(issue) };
        }
      });
    } catch (err) {
      // A failed chunk costs only its own numbers; the rest still resolve. They are recorded as
      // FAILED rather than left absent, so nothing downstream mistakes them for "no such number".
      out.failed.push(...chunk);
      out.reason ??= firstLine(err instanceof Error ? err.message : String(err));
    }
  }
  return out;
}

// Per-reference cache: keyed `repoRoot␀number` — by NUMBER, not by kind, because the kind is now
// something the forge answers rather than something the caller asserts. Same 60 s TTL and bounded
// shape as the checks cache; `null` is a cached "this repository has no such number", so a
// transcript-scraped number from another repo is not re-queried on every table repaint.
//
// `unknownSince` is when this reference FIRST came back with its mergeability still being
// computed, carried across refreshes so the fast recheck below is bounded to that first window
// rather than restarting on every answer that is still `unknown`.
const refStatusCache = new Map<
  string,
  { at: number; resolved: ResolvedReference | null; unknownSince?: number }
>();
const REF_STATUS_CACHE_MAX = 500;

/** Test-only: drop the per-reference cache so cases don't leak state into each other. */
export function __clearRefStatusCacheForTests(): void {
  refStatusCache.clear();
}

/** Test-only: warm the cache the way the lazy route would have, so a reader can be tested
 *  without a forge behind it. */
export function __seedRefStatusCacheForTests(
  repoRoot: string,
  entries: Array<[number, ResolvedReference]>,
): void {
  for (const [number, resolved] of entries) {
    refStatusCache.set(refStatusKey(repoRoot, number), { at: Date.now(), resolved });
  }
}

/**
 * Forget what we knew about one reference, so the next read asks GitHub again.
 *
 * Called where cezar itself CHANGES a pull request — it merges one, it opens one — because those
 * are the only forge changes this process can know about without asking. Everything else has to
 * be polled (GitHub cannot push to a cockpit with no public endpoint), but waiting out a TTL to
 * notice our own merge is a self-inflicted staleness: until the TTL ran out every chip would keep
 * showing the pre-merge status of a pull request the user watched this server merge.
 *
 * Deleting rather than overwriting with a guessed `merged`: the forge is the authority on what a
 * reference is, and a mutation that reports success is still not the same as having read the
 * result. The next reader pays one query and gets the truth — after which the answer is `merged`,
 * `recheckAfterMs` goes null, and the cockpit stops polling that batch entirely. Invalidating here
 * therefore REDUCES long-run traffic rather than adding to it.
 */
export function forgetRefStatus(repoRoot: string, number: number): void {
  refStatusCache.delete(refStatusKey(repoRoot, number));
  for (const key of refStatusCache.keys()) {
    if (key.startsWith(`${repoRoot}\0`) && key.endsWith(`#${number}`)) refStatusCache.delete(key);
  }
  // The merge box too: after cezar's own push or merge its next read must be live. A read already
  // in flight began before the action, so it is neither joined nor allowed to cache its answer.
  const thisPr = (key: string) => key.startsWith(`${repoRoot}\0`) && key.endsWith(`/pull/${number}`);
  for (const key of mergeStateCache.keys()) if (thisPr(key)) mergeStateCache.delete(key);
  for (const key of mergeStateReads.keys()) {
    if (!thisPr(key)) continue;
    abandonedMergeReads.add(mergeStateReads.get(key)!.token);
    mergeStateReads.delete(key);
  }
  forgetBranchPrs(repoRoot);
}

/**
 * Everything the cache ALREADY knows about these numbers. Never spawns `gh`, never awaits.
 *
 * This is what lets a status ride along with the rows that carry the references, instead of the
 * cockpit fetching it separately a moment later: the run index reads whatever is warm and ships
 * it, and a cold entry is simply absent — the lazy `/github/ref-status` route stays the thing that
 * actually goes and asks.
 *
 * Because it cannot cost anything, the caller may pass a SUPERSET of the numbers it will really
 * display. That matters: deciding which of a run's references a chip shows is the cockpit's rule
 * (#407, #526), deliberately not duplicated server-side, and a cache read does not need to know —
 * it can look up every number a run mentions and let the client pick.
 */
export function readCachedRefStatuses(
  repoRoot: string,
  numbers: Iterable<number>,
): {
  prs: Record<number, ReferenceStatus>;
  issues: Record<number, ReferenceStatus>;
  prChecks?: Record<number, 'passing' | 'failing' | 'pending'>;
} {
  const prs: Record<number, ReferenceStatus> = {};
  const issues: Record<number, ReferenceStatus> = {};
  const prChecks: Record<number, 'passing' | 'failing' | 'pending'> = {};
  const now = Date.now();
  for (const number of new Set(numbers)) {
    const hit = refStatusCache.get(refStatusKey(repoRoot, number));
    if (hit && hit.resolved && now - hit.at < refStatusTtl(hit.resolved, hit.unknownSince, now)) {
      if (hit.resolved.kind === 'pr') {
        prs[number] = hit.resolved.status;
        if (hit.resolved.checks) prChecks[number] = hit.resolved.checks;
      } else {
        issues[number] = hit.resolved.status;
      }
    }
    if (prChecks[number] === undefined) {
      const checkHit = checksCache.get(`${repoRoot}\0${number}`);
      if (checkHit && checkHit.glyph && now - checkHit.at < CACHE_MS) {
        prChecks[number] = checkHit.glyph;
      }
    }
  }
  return {
    prs,
    issues,
    ...(Object.keys(prChecks).length > 0 ? { prChecks } : {}),
  };
}

/** Pull requests the cache already knows have ended, with when. Like `readCachedRefStatuses`, never asks
 *  the forge (spec 2026-11-23-needs-you-triage). */
export function readCachedPrEnds(
  repoRoot: string,
  numbers: Iterable<number>,
): Record<number, { state: 'merged' | 'closed'; endedAt?: string }> {
  const out: Record<number, { state: 'merged' | 'closed'; endedAt?: string }> = {};
  const now = Date.now();
  for (const number of new Set(numbers)) {
    const hit = refStatusCache.get(refStatusKey(repoRoot, number));
    const resolved = hit?.resolved;
    if (!hit || !resolved || resolved.kind !== 'pr' || now - hit.at >= refStatusTtl(resolved, hit.unknownSince, now)) continue;
    if (resolved.status !== 'merged' && resolved.status !== 'closed') continue;
    out[number] = { state: resolved.status, ...(resolved.endedAt ? { endedAt: resolved.endedAt } : {}) };
  }
  return out;
}

/** One already-read PR status and its observation time, for consumers with a second forge source. */
export function readCachedPrStatus(repoRoot: string, number: number): {
  status: ReferenceStatus; checkedAt: number; endedAt?: string; title?: string; url?: string;
} | undefined {
  const hit = refStatusCache.get(refStatusKey(repoRoot, number));
  const resolved = hit?.resolved;
  const now = Date.now();
  if (!hit || resolved?.kind !== 'pr' || now - hit.at >= refStatusTtl(resolved, hit.unknownSince, now)) return undefined;
  return {
    status: resolved.status, checkedAt: hit.at,
    ...(resolved.endedAt ? { endedAt: resolved.endedAt } : {}),
    ...(resolved.title && resolved.url ? { title: resolved.title, url: resolved.url } : {}),
  };
}

/** The `#N` in a forge URL — `…/pull/774` → 774. Null when the tail is not a number, so a URL
 *  shape we do not recognise invalidates nothing rather than inventing a key. */
export function refNumberFromUrl(url: string): number | null {
  const last = /\/(\d+)\/?$/.exec(url.trim());
  const parsed = last ? Number(last[1]) : Number.NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

/** Anything that can still change — an open, draft or ready PR, CI running, an open issue — is
 *  re-read every 15 s, so a chip changes colour within seconds of GitHub. The cost stays bounded:
 *  final answers are cached (below), a hidden cockpit tab schedules nothing, and each poll queries
 *  only the batch's non-final numbers. */
const REF_STATUS_LIVE_TTL = 15_000;

/** A closed issue or PR can be REOPENED, so it is not final: re-read every few minutes (and on tab
 *  focus once that old), slower than live references. Only a merged PR is never re-read. */
const REF_STATUS_CLOSED_TTL = 3 * 60_000;
/** A merged pull request is merged forever: GitHub has no un-merge. Capped at a day only so a
 *  long-lived server eventually re-reads rather than trusting a value from another era. */
const REF_STATUS_MERGED_TTL = 24 * 60 * 60_000;

/**
 * How long a cached answer stays fresh — by how changeable that answer IS.
 *
 * One TTL for everything gets both ends wrong: it re-asks about a merged PR (which cannot change)
 * every minute, and it is the only thing standing between a running CI job and a stale chip. What
 * a reader wants rechecked is precisely what is still moving.
 *
 * A number the repository does not have keeps the short TTL: it is usually a wrong number, but it
 * is also what a reference to a not-yet-created PR looks like, and re-asking is cheap.
 */
function refStatusTtl(entry: ResolvedReference | null, unknownSince?: number, now = Date.now()): number {
  if (!entry) return CACHE_MS;
  // Mergeability GitHub has not finished computing is not an answer to cache for the usual 15 s. It is
  // the normal reply for the first seconds after a push, and holding it that long is what let a
  // conflicting pull request read "Ready to merge" until the page was reloaded. Ask again in
  // 5 s instead — and only while it is still plausibly being computed, so a repository that
  // answers `UNKNOWN` indefinitely settles back to the ordinary cadence rather than spawning `gh`
  // every few seconds forever.
  if (
    entry.mergeable === 'unknown' &&
    unknownSince !== undefined &&
    now - unknownSince < MERGEABILITY_UNKNOWN_WINDOW_MS
  ) {
    return MERGEABILITY_UNKNOWN_TTL_MS;
  }
  switch (entry.status) {
    case 'merged':
      return REF_STATUS_MERGED_TTL;
    case 'closed':
    case 'completed':
    case 'not-planned':
      return REF_STATUS_CLOSED_TTL;
    default:
      return REF_STATUS_LIVE_TTL;
  }
}

/** How long a status can be trusted to stay put — `null` when it can never change again. The
 *  cadence half of `refStatusTtl`, and deliberately the same function: a value the cache would
 *  still be serving is a value there is no point asking for, and a value it would NOT serve —
 *  mergeability still being computed — is one the cockpit should come back for just as soon. */
function refStatusRecheckAfter(entry: ResolvedReference | null, unknownSince?: number, now = Date.now()): number | null {
  if (entry?.status === 'merged') return null; // GitHub has no un-merge
  return refStatusTtl(entry, unknownSince, now);
}

/** How long the WHOLE answer holds — the soonest any single reference in it could differ. `null`
 *  only when every one of them is immutable, which is what tells the cockpit to stop scheduling.
 *  Taking the per-reference values rather than the entries, because one of them may be on the fast
 *  mergeability cadence and the batch has to travel at the speed of its most impatient member. */
function batchRecheckAfter(rechecks: (number | null)[]): number | null {
  let soonest: number | null = null;
  for (const after of rechecks) {
    if (after === null) continue;
    soonest = soonest === null ? after : Math.min(soonest, after);
  }
  return soonest;
}

/**
 * How long a still-computing mergeability holds, and for how long that fast cadence applies.
 *
 * Five seconds because that is the shape of the thing being waited for: GitHub kicks off the
 * merge-base computation when asked and usually has it by the next request. Bounded to a minute
 * because a value that is STILL unknown after that is not a computation in flight any more — it is
 * a repository that will not answer, and re-asking it every five seconds forever costs a `gh`
 * subprocess a second for nothing.
 */
const MERGEABILITY_UNKNOWN_TTL_MS = 5_000;
const MERGEABILITY_UNKNOWN_WINDOW_MS = 60_000;

/** A forge that could not be reached is worth retrying, and worth not hammering: a workspace with
 *  no `gh` installed would otherwise spawn a subprocess a minute, forever, to be told the same
 *  thing. Five minutes is the same order as the cockpit's own reconnect cadence. */
const REF_STATUS_RETRY_MS = 5 * 60_000;

/**
 * GraphQL through `gh`, tolerating a PARTIALLY failed response.
 *
 * `gh api graphql` exits non-zero whenever the reply carries an `errors` array — even when `data`
 * is fully populated for every alias that DID resolve. With one alias per reference that is not an
 * edge case, it is the normal case: a single number that no longer exists (or never did, having
 * been scraped from a transcript that named another repository) makes GitHub answer
 * `{data: {...everything else...}, errors: [NOT_FOUND]}` and `gh` exit 1.
 *
 * `execFile` rejects on a non-zero exit, so that used to throw away a whole batch's worth of
 * perfectly good statuses and report every reference in it as "not found" — including, in the bug
 * that produced this function, an open pull request in the project's own repository.
 *
 * So: a non-zero exit whose stdout still carries a usable `data.repository` is a partial success
 * and is used as-is. Anything else — no stdout, unparseable stdout, or a null `repository`, which
 * means the repo handle itself did not resolve — rethrows, so a real failure still degrades to
 * `{available: false}` instead of masquerading as "none of these exist".
 */
function refStatusGraphql(repoRoot: string, host?: string): GraphqlRunner {
  return async (query, variables) => {
    const args = ['api', 'graphql', ...(host ? ['--hostname', host] : []), '-f', `query=${query}`];
    for (const [key, value] of Object.entries(variables)) args.push('-f', `${key}=${value}`);
    try {
      return await gh(repoRoot, args);
    } catch (err) {
      const stdout = (err as { stdout?: unknown }).stdout;
      if (typeof stdout === 'string' && hasResolvedRepository(stdout)) return stdout;
      throw err;
    }
  };
}

const branchPrNodeSchema = z.object({
  number: z.number().int().positive(),
  url: z.string(),
  title: z.string().optional(),
  state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
  isDraft: z.boolean(),
  headRefName: z.string(),
  headRefOid: z.string().regex(/^[0-9a-f]{40}$/).nullish().catch(undefined),
  headRepository: z.object({ nameWithOwner: z.string() }).nullable(),
  updatedAt: z.string(),
  mergedAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  baseRef: z.object({
    name: z.string(),
    associatedPullRequests: z.object({
      totalCount: z.number(),
      nodes: z.array(z.object({ number: z.number().int().positive(), url: z.string() }).nullable()),
    }),
  }).nullish().catch(undefined),
});
const branchPrPageSchema = z.object({ nodes: z.array(branchPrNodeSchema) });

export interface GithubBranchPr {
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

function stackBasePr(pr: z.infer<typeof branchPrNodeSchema>, defaultBranch: string | undefined, repo: { owner: string; name: string }): GithubBranchPr['basePr'] {
  const base = pr.baseRef;
  if (!defaultBranch || !base || base.name === defaultBranch || pr.state !== 'OPEN') return;
  const { totalCount, nodes: [parent] } = base.associatedPullRequests;
  if (totalCount !== 1 || !parent || parent.number === pr.number) return;
  // The ref is the parent's actual head. Check the URL namespace too: PR numbers belong to a repository.
  const scope = /^https:\/\/[^/?#]+\/[^/?#]+\/[^/?#]+(?=\/pull\/\d+$)/i.exec(pr.url)?.[0];
  if (!scope?.toLowerCase().endsWith(`/${repo.owner}/${repo.name}`.toLowerCase())) return;
  if (parent.url.toLowerCase() === `${scope}/pull/${parent.number}`.toLowerCase()) return parent;
}

const branchPrCache = new Map<string, { at: number; prs?: GithubBranchPr[] }>();
const branchPrKey = (repoRoot: string, branch: string) => `${repoRoot}\0${branch}`;

function forgetBranchPrs(repoRoot: string): void {
  for (const key of branchPrCache.keys()) {
    if (key.startsWith(`${repoRoot}\0`)) branchPrCache.delete(key);
  }
}

function cachedBranchPrs(repoRoot: string, branch: string) {
  const hit = branchPrCache.get(branchPrKey(repoRoot, branch));
  return hit && Date.now() - hit.at < CACHE_MS ? hit : undefined;
}

/** An empty list means the forge found no PR for this head. An absent entry means unknown. */
export function readCachedGithubBranchPrs(repoRoot: string, branch: string): GithubBranchPr[] | undefined {
  return cachedBranchPrs(repoRoot, branch)?.prs;
}

/** Branch ownership requires the head repository as well as the name. A fork can reuse a name. */
export async function fetchBranchPrs(
  runGraphql: GraphqlRunner,
  repo: { owner: string; name: string },
  headRepo: string,
  branches: readonly string[],
): Promise<Map<string, GithubBranchPr[]>> {
  const out = new Map<string, GithubBranchPr[]>();
  for (let start = 0; start < branches.length; start += GH_REF_STATUS_MAX) {
    const chunk = branches.slice(start, start + GH_REF_STATUS_MAX);
    const fields = 'number url title state isDraft headRefName headRefOid headRepository { nameWithOwner } updatedAt mergedAt closedAt';
    // At most one extra node per open result, in the same query. The count detects ambiguity
    // even when a branch is the head of several PRs, and no separate branch search is needed.
    const stack = 'baseRef { name associatedPullRequests(first: 1, states: [OPEN]) { totalCount nodes { number url } } }';
    const aliases = chunk.map((branch, i) => {
      const args = `first: 8, headRefName: ${JSON.stringify(branch)}, orderBy: {field: UPDATED_AT, direction: DESC}`;
      return `open${i}: pullRequests(${args}, states: [OPEN]) { nodes { ${fields} ${stack} } }
        ended${i}: pullRequests(${args}, states: [MERGED, CLOSED]) { nodes { ${fields} } }`;
    }).join('\n');
    try {
      const raw = JSON.parse(await runGraphql(
        `query ($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { defaultBranchRef { name } ${aliases} } }`, repo,
      )) as { data?: { repository?: unknown } };
      const repository = ghRefStatusSchema.parse(raw?.data?.repository);
      const defaultBranch = z.object({ name: z.string() }).safeParse(repository.defaultBranchRef).data?.name;
      const checkedAt = Date.now();
      chunk.forEach((branch, i) => {
        const open = branchPrPageSchema.safeParse(repository[`open${i}`]);
        const ended = branchPrPageSchema.safeParse(repository[`ended${i}`]);
        if (!open.success || !ended.success) return;
        const matches = [...open.data.nodes, ...ended.data.nodes].filter((pr) =>
          pr.headRefName === branch && pr.headRepository?.nameWithOwner.toLowerCase() === headRepo.toLowerCase());
        out.set(branch, matches.map((pr) => {
          const endedAt = pr.mergedAt ?? pr.closedAt;
          const basePr = stackBasePr(pr, defaultBranch, repo);
          return {
            number: pr.number, url: pr.url, updatedAt: pr.updatedAt, checkedAt,
            ...(pr.title ? { title: pr.title } : {}),
            status: pr.state === 'OPEN' ? (pr.isDraft ? 'draft' : 'open') : pr.state === 'MERGED' ? 'merged' : 'closed',
            ...(endedAt ? { endedAt } : {}),
            ...(pr.headRefOid ? { headSha: pr.headRefOid } : {}),
            ...(basePr ? { basePr } : {}),
          };
        }));
      });
    } catch { /* Offline, a missing repo or an unavailable forge leaves these heads unknown. */ }
  }
  return out;
}

/** Fill the branch cache once for the goal's distinct heads, alongside the by-number status cache. */
export async function fetchGithubBranchPrs(repoRoot: string, branches: readonly string[]): Promise<Map<string, GithubBranchPr[]>> {
  const wanted = [...new Set(branches)];
  const misses = wanted.filter((branch) => !cachedBranchPrs(repoRoot, branch));
  if (misses.length && !githubReadsMocked()) {
    let results: Map<string, GithubBranchPr[]> | undefined;
    try {
      const remotes = await taskRemotes(repoRoot);
      if (remotes.base && remotes.push) {
        // `get-url` without --push keeps read-only trial clones' intentionally blocked push URL out.
        const remote = async (name: string) => {
          const { stdout } = await exec('git', ['remote', 'get-url', name], { cwd: repoRoot, timeout: 5_000 });
          return parseRemote(stdout);
        };
        const target = await remote(remotes.base);
        const head = remotes.push === remotes.base ? target : await remote(remotes.push);
        if (target && head?.host === target.host && isGithubHost(target.host)) {
          const repo = { owner: target.owner, name: target.repo };
          results = await fetchBranchPrs(refStatusGraphql(repoRoot, target.host), repo, `${head.owner}/${head.repo}`, misses);
        }
      }
    } catch { /* Unknown heads retain the goal's stored PR links. */ }
    for (const branch of misses) {
      const prs = results?.get(branch);
      branchPrCache.set(branchPrKey(repoRoot, branch), { at: Date.now(), ...(prs ? { prs } : {}) });
    }
    while (branchPrCache.size > REF_STATUS_CACHE_MAX) branchPrCache.delete(branchPrCache.keys().next().value!);
  }
  return new Map(wanted.flatMap((branch) => {
    const prs = readCachedGithubBranchPrs(repoRoot, branch);
    return prs ? [[branch, prs] as const] : [];
  }));
}

/**
 * The repo handle, memoized in the same map `resolveRepoHandle` uses — but rethrowing instead of
 * answering `null`.
 *
 * The memo is the point: without it every recheck tick spawned a second subprocess to re-learn an
 * `owner/name` that changes approximately never, doubling the cost of the one query that actually
 * carries information. The difference from `resolveRepoHandle` is the failure: this route turns a
 * `gh` error into the payload's `reason` — "gh CLI not found — install it and run `gh auth login`"
 * is what the chip's tooltip now shows a user — and a `null` would erase which failure it was.
 */
async function resolveRepoHandleStrict(repoRoot: string): Promise<{ owner: string; name: string } | null> {
  const memo = repoHandleCache.get(repoRoot);
  if (memo !== undefined) return memo;
  // A throw here is transient and deliberately NOT memoized, exactly as in `resolveRepoHandle`.
  const handle = parseOwnerName(
    await gh(repoRoot, ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']),
  );
  repoHandleCache.set(repoRoot, handle); // includes the permanent negative
  return handle;
}

/** Is this a reply we can still read aliases out of? `repository: null` says the handle did not
 *  resolve, which is a real failure and must not be read as "the numbers are all missing". */
function hasResolvedRepository(stdout: string): boolean {
  try {
    const parsed = JSON.parse(stdout) as { data?: { repository?: unknown } };
    const repository = parsed?.data?.repository;
    return typeof repository === 'object' && repository !== null;
  } catch {
    return false;
  }
}

/**
 * Dry runs mock GitHub. The try-my-data trial (`CEZ_TRIAL=1`, also a dry run) reads chip statuses for
 * real with the user's own `gh`: read-only, and it is the user's own data (#2616).
 */
export function githubReadsMocked(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CEZ_DRY_RUN === '1' && env.CEZ_TRIAL !== '1';
}

/**
 * Route-facing reference status. Resolves the repo handle once, serves fresh cache entries,
 * queries only the misses, and degrades to `{ available: false, reason }` when `gh` or the handle
 * is unavailable — never a throw, never a 5xx.
 *
 * The two request lists are merged into ONE set of numbers: issues and pull requests share a
 * repository's numbering space, so a number is one thing and asking about it twice would be asking
 * the same question twice. What comes back is filed by what each number turned out to BE, which is
 * why a chip whose kind the cockpit guessed wrong still gets the right status.
 */
export async function fetchGithubRefStatus(
  repoRoot: string,
  input: { prs?: number[]; issues?: number[] },
  exactRepo?: GithubRepoRef,
  checkedAfter?: number,
  /** Serve a cached answer up to this old even past its TTL (still bounded by `checkedAfter`): the
   *  review-card path re-reads once a minute; only chips need the 15 s cadence. */
  acceptAgeMs = 0,
): Promise<GithubRefStatusData> {
  const asPrs = sanitizeRefNumbers(input.prs);
  const asIssues = sanitizeRefNumbers(input.issues);
  if (githubReadsMocked()) return exactRepo
    ? { available: false, reason: 'GitHub reads disabled', recheckAfterMs: REF_STATUS_RETRY_MS }
    : mockGithubRefStatus(asPrs, asIssues);
  const wanted = [...new Set([...asPrs, ...asIssues])];

  const resolved = { prs: {} as Record<number, ReferenceStatus>, issues: {} as Record<number, ReferenceStatus> };
  // How soon each reference in the answer could differ — what the batch's cadence is the minimum
  // of. Per reference rather than per batch because mergeability still being computed is worth
  // coming back for in 5 s while other open references hold for 15 s and settled ones far longer.
  const rechecks: (number | null)[] = [];
  // The second axis, and a list rather than a map because it is nearly always empty: only the
  // pull requests the forge actively called CONFLICTING are named (see `mergeabilityOf`).
  const conflicts: number[] = [];
  const mergeUnknown: number[] = [];
  const mergeReady: Record<number, string> = {};
  const file = (number: number, entry: ResolvedReference | null, unknownSince?: number) => {
    rechecks.push(refStatusRecheckAfter(entry, unknownSince));
    if (!entry) return;
    resolved[entry.kind === 'pr' ? 'prs' : 'issues'][number] = entry.status;
    if (entry.mergeable === 'conflicting') conflicts.push(number);
    if (entry.mergeable === 'unknown') mergeUnknown.push(number);
    if (entry.mergeReady && entry.url) mergeReady[number] = entry.url;
  };
  const key = (n: number) => exactRepo ? exactPrStatusKey(repoRoot, exactRepo, n) : refStatusKey(repoRoot, n);
  const misses: number[] = [];
  const now = Date.now();
  for (const n of wanted) {
    const hit = refStatusCache.get(key(n));
    if (!hit || (checkedAfter !== undefined && hit.at < checkedAfter) || now - hit.at >= Math.max(refStatusTtl(hit.resolved, hit.unknownSince, now), acceptAgeMs)) misses.push(n);
    else file(n, hit.resolved, hit.unknownSince);
  }
  if (misses.length === 0) {
    return {
      available: true,
      prs: resolved.prs,
      issues: resolved.issues,
      conflicts,
      ...(mergeUnknown.length > 0 ? { mergeUnknown } : {}),
      mergeReady,
      recheckAfterMs: batchRecheckAfter(rechecks),
    };
  }
  try {
    const ownerName = exactRepo ? { owner: exactRepo.owner, name: exactRepo.repo } : await resolveRepoHandleStrict(repoRoot);
    if (!ownerName) {
      return { available: false, reason: 'repository handle unavailable', recheckAfterMs: REF_STATUS_RETRY_MS };
    }
    const host = exactRepo?.host ?? (await enterpriseHost(repoRoot)) ?? GITHUB_COM;
    const repo = { host, owner: ownerName.owner, repo: ownerName.name };
    const uncached = exactRepo ? misses : misses.filter((n) => {
      const known = refStatusCache.get(exactPrStatusKey(repoRoot, repo, n));
      if (known?.resolved?.kind !== 'pr' || Date.now() - known.at >= refStatusTtl(known.resolved, known.unknownSince)) return true;
      refStatusCache.set(key(n), known);
      file(n, known.resolved, known.unknownSince);
      if (known.resolved?.status === 'merged' || known.resolved?.status === 'closed') {
        reportPrClosed(repoRoot, n, known.resolved.status);
      }
      return false;
    });
    const batch = await fetchSharedRefStatuses(repoRoot, repo, uncached);
    const failed = new Set(batch.failed);
    // Stamped when the answer ARRIVED, not when the request was assembled: `now` above predates
    // the round trip, and dating an entry by it would age a slow query's results by its own
    // duration — shortening the TTL of exactly the answers that cost the most to get.
    const storedAt = Date.now();
    for (const n of uncached) {
      // A number we could not ask about is NOT cached: caching it would pin "this repository has
      // no such number" for a minute on the strength of a network blip.
      if (failed.has(n)) continue;
      const answer = batch.resolved[n];
      const pr = githubReviewPrRef(answer?.url);
      const entry = exactRepo && (!pr || exactPrStatusKey(repoRoot, pr, pr.number) !== key(n)) ? null : answer ?? null;
      // Kept from the previous answer, not restarted: the fast cadence is bounded from when this
      // reference FIRST came back still-computing, so a forge that never resolves it cannot hold
      // the batch on a five-second poll indefinitely.
      const unknownSince =
        entry?.mergeable === 'unknown'
          ? (refStatusCache.get(key(n))?.unknownSince ?? storedAt)
          : undefined;
      file(n, entry, unknownSince);
      const cached = {
        at: storedAt,
        resolved: entry,
        ...(unknownSince === undefined ? {} : { unknownSince }),
      };
      refStatusCache.set(key(n), cached);
      if (entry?.kind === 'pr' && pr) {
        refStatusCache.set(exactPrStatusKey(repoRoot, pr, n), cached);
        reportPrObservation(repoRoot, pr.url);
      }
      if (!exactRepo && entry?.kind === 'pr' && (entry.status === 'merged' || entry.status === 'closed')) {
        reportPrClosed(repoRoot, n, entry.status);
      }
    }
    while (refStatusCache.size > REF_STATUS_CACHE_MAX) {
      const oldest = refStatusCache.keys().next().value;
      if (oldest === undefined) break;
      refStatusCache.delete(oldest);
    }
    // Anything unasked makes the whole answer `unavailable`, deliberately. The alternative is a
    // payload where a number we could not reach is indistinguishable from one that does not exist,
    // and the cockpit would paint "not found on this repository" over a perfectly good PR — the
    // exact defect this route was reported for. The successes are cached either way, so the next
    // request costs only the numbers that failed and usually answers in full.
    if (failed.size > 0) {
      return {
        available: false,
        reason: batch.reason ?? 'GitHub could not be reached',
        recheckAfterMs: REF_STATUS_RETRY_MS,
      };
    }
    return {
      available: true,
      prs: resolved.prs,
      issues: resolved.issues,
      conflicts,
      ...(mergeUnknown.length > 0 ? { mergeUnknown } : {}),
      mergeReady,
      recheckAfterMs: batchRecheckAfter(rechecks),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      available: false,
      reason: /ENOENT/.test(message)
        ? 'gh CLI not found — install it and run `gh auth login`'
        : firstLine(message),
      recheckAfterMs: REF_STATUS_RETRY_MS,
    };
  }
}

/** NUL separator, as everywhere else here: two projects each having a #42 must not collide. */
function refStatusKey(repoRoot: string, number: number): string {
  return `${repoRoot}\0#${number}`;
}

function exactPrStatusKey(root: string, repo: GithubRepoRef, number: number): string {
  return `${root}\0${`${repo.host}/${repo.owner}/${repo.repo}`.toLowerCase()}#${number}`;
}

export function readExactPrStatus(root: string, pr: GithubRepoRef & { number: number }) {
  const hit = refStatusCache.get(exactPrStatusKey(root, pr, pr.number));
  if (hit?.resolved?.kind !== 'pr' || Date.now() - hit.at >= refStatusTtl(hit.resolved, hit.unknownSince)) return undefined;
  return { ...hit.resolved, checkedAt: hit.at };
}

export function forgetExactPrStatus(root: string, pr: GithubRepoRef & { number: number }): void {
  refStatusCache.delete(exactPrStatusKey(root, pr, pr.number));
}

export async function resolveGithubProjectRepo(root: string): Promise<GithubRepoRef | undefined> {
  if (githubReadsMocked()) return undefined;
  const remote = parseRemote((await getRepoInfo(root))?.remote ?? '');
  if (!remote || !isGithubHost(remote.host)) return undefined;
  const view = (await gh(root, ['repo', 'view', '--json', 'url', '--jq', '.url'])).trim();
  const repo = githubReviewPrRef(`${view.replace(/\/$/, '')}/pull/1`);
  return repo && isGithubHost(repo.host) ? { host: repo.host, owner: repo.owner, repo: repo.repo } : undefined;
}

// A chip and a background reconciliation can request overlapping aliases at the same time.
type RefStatusResult = { entry?: ResolvedReference; failed?: string };
const pendingRefStatuses = new Map<string, Promise<RefStatusResult>>();

async function fetchSharedRefStatuses(root: string, repo: GithubRepoRef, numbers: number[]): Promise<RefStatusBatch> {
  const missing = numbers.filter((number) => !pendingRefStatuses.has(exactPrStatusKey(root, repo, number)));
  if (missing.length) {
    const batch = fetchRefStatuses(refStatusGraphql(root, repo.host), repo.owner, repo.repo, missing);
    for (const number of missing) {
      const key = exactPrStatusKey(root, repo, number);
      const pending = batch.then((result): RefStatusResult => result.failed.includes(number)
        ? { failed: result.reason ?? 'GitHub could not be reached' }
        : { ...(result.resolved[number] ? { entry: result.resolved[number] } : {}) });
      pendingRefStatuses.set(key, pending);
      void pending.then(() => pendingRefStatuses.delete(key));
    }
  }
  const out: RefStatusBatch = { resolved: {}, failed: [] };
  await Promise.all(numbers.map(async (number) => {
    const result = await pendingRefStatuses.get(exactPrStatusKey(root, repo, number))!;
    if (result.entry) out.resolved[number] = result.entry;
    if (result.failed) {
      out.failed.push(number);
      out.reason ??= result.failed;
    }
  }));
  return out;
}

function sanitizeRefNumbers(numbers: number[] | undefined): number[] {
  return [...new Set(numbers ?? [])].filter((n) => Number.isInteger(n) && n > 0).slice(0, GH_REF_STATUS_MAX);
}

/** CEZ_DRY_RUN=1 — statuses derived from the mock catalog so the offline demo paints real chips. */
function mockGithubRefStatus(prs: number[], issues: number[]): GithubRefStatusData {
  const catalog = mockGithub();
  const byPr = new Map(catalog.prs.map((p) => [p.number, p]));
  const byIssue = new Set(catalog.issues.map((i) => i.number));
  const out: GithubRefStatusData = { available: true, prs: {}, issues: {}, recheckAfterMs: CACHE_MS };
  // Filed under what the number IS, whichever list asked — the real `issueOrPullRequest` does.
  for (const n of new Set([...prs, ...issues])) {
    const pr = byPr.get(n);
    if (pr) {
      out.prs[n] = derivePrReferenceStatus({
        state: 'OPEN',
        isDraft: pr.isDraft,
        reviewDecision: null,
        checks: (pr.checks ?? null) as ChecksGlyph,
      });
    } else if (byIssue.has(n)) out.issues[n] = 'open';
  }
  return out;
}

/**
 * The conversation thread for one issue/PR, lazily. `{owner}`/`{repo}` in the gh api paths are
 * filled from the worktree's remote by gh itself, so no extra handle lookup. Everything degrades:
 * gh missing/offline → `{ available: false, reason }`, a 404 → a "not found" hint — never a throw.
 *
 * Since #525 the thread is sourced from `/issues/{n}/timeline`, which returns comments AND events
 * in one stream: `commented` rows go through the unchanged `normalizeComments`, the rest through
 * `normalizeEvents`. `comments[]` therefore keeps its exact pre-#525 shape, contents and cap
 * (BACKWARD_COMPATIBILITY.md §2) — see the top-up below for the one case that needed defending.
 */
export async function fetchGithubComments(
  repoRoot: string,
  kind: 'issue' | 'pr',
  number: number,
  refresh = false,
): Promise<ForgeCommentsData> {
  if (process.env.CEZ_DRY_RUN === '1') return mockGithubComments(kind);
  // NUL separator: cannot appear in a filesystem path, so roots can never alias.
  const key = `${repoRoot}\0${kind}#${number}`;
  const hit = commentsCache.get(key);
  if (!refresh && hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  // PR conversation comments live on the issues endpoint too — always use it for the body thread.
  const legacyComments = () =>
    gh(repoRoot, ['api', `repos/{owner}/{repo}/issues/${number}/comments`, '--paginate']);
  try {
    let detail: { body: string; additions?: number; deletions?: number } | undefined;
    let commentRows: unknown[] = [];
    let events: ForgeTimelineEvent[] | undefined;
    let eventsTruncated = false;
    let stoppedShort = false;

    try {
      const pages = await fetchTimelinePages((page, timeoutMs) =>
        gh(
          repoRoot,
          [
            'api',
            '-H',
            'Accept: application/vnd.github+json',
            `repos/{owner}/{repo}/issues/${number}/timeline?per_page=${TIMELINE_PER_PAGE}&page=${page}`,
          ],
          timeoutMs,
        ),
      );
      stoppedShort = pages.stoppedShort;
      commentRows = pages.rows.filter(
        (r) => (r as { event?: unknown } | null)?.event === 'commented',
      );
      const normalized = normalizeEvents(pages.rows);
      events = normalized.events;
      eventsTruncated = normalized.truncated;

      // Comments top-up. The two ENTRY caps are independent, but the FETCH budget is not: today's
      // call is an unbounded --paginate over a comments-only endpoint, so every comment is fetched
      // and mergeThread picks the oldest 200 from the complete set. Under the timeline those same
      // 200 slots are filled from at most 1000 rows in which events compete with comments — so on
      // a 1500-row thread with 250 interleaved comments, comments[] would return ~167 where today
      // it returns 200. Same §2 defect class as a combined entry cap, arriving via the source set.
      //
      // The trigger deliberately over-fires: it cannot distinguish "comments were cut off" from
      // "this thread just has few comments", because the second is only knowable by fetching them.
      // So on an event-heavy thread with 30 comments it re-fetches 30 complete comments. Accepted
      // — it fires only past ~1000 timeline rows, behind the 60 s LRU, and the alternative is a §2
      // regression. In the other direction the threshold is provably sound: with ≥200 commented
      // rows already in the oldest-first prefix, mergeThread's oldest-200 cut lies inside it.
      if (stoppedShort && commentRows.length < THREAD_ENTRY_CAP) {
        // Its OWN nested catch. The inner handler's remedy is the fallback — which is this very
        // call — and the outer handler returns { available: false, comments: [] }, emptying a
        // thread that was about to render. So a thrown top-up is swallowed: keep the commented
        // rows the timeline already returned and carry on. That is at worst the short list the
        // safeguard existed to avoid, never worse than not having attempted it.
        try {
          commentRows = z.array(z.unknown()).parse(JSON.parse(await legacyComments()));
        } catch {
          // keep the timeline's own commented rows
        }
      }
    } catch (timelineErr) {
      // Scoped INSIDE the existing outer catch on purpose: the outer handler's /404|not found/i
      // branch would otherwise turn a timeline 404 into an empty thread. ENOENT is the one failure
      // the fallback cannot rescue — nothing will work, and a second spawn fails identically.
      const message = timelineErr instanceof Error ? timelineErr.message : String(timelineErr);
      if (/ENOENT/.test(message)) throw timelineErr;
      // Every other endpoint-level failure substitutes the legacy comments call. It is a
      // substitution, not a retry — a different endpoint, which typically still answers. (A 403
      // attaches to the token rather than the endpoint, so it cannot succeed either; not
      // special-cased, since rate-limit replies are immediate and it costs one fast spawn.)
      commentRows = z.array(z.unknown()).parse(JSON.parse(await legacyComments()));
      events = undefined;
    }

    // Body is a separate, best-effort detail tier. Fetch it only after the thread succeeds so a
    // missing CLI does not create a second failing subprocess on the ordinary degrade path.
    try {
      const fields = kind === 'pr' ? 'body,additions,deletions' : 'body';
      const detailOut = await gh(repoRoot, [kind === 'pr' ? 'pr' : 'issue', 'view', String(number), '--json', fields]);
      const parsed = ghDetailSchema.parse(JSON.parse(detailOut));
      if (parsed.body !== null && parsed.body !== undefined) {
        detail = {
          body: parsed.body,
          ...(parsed.additions !== null && parsed.additions !== undefined ? { additions: parsed.additions } : {}),
          ...(parsed.deletions !== null && parsed.deletions !== undefined ? { deletions: parsed.deletions } : {}),
        };
      }
    } catch {
      // The detail tier is best-effort: a missing body must not hide an otherwise readable thread.
    }

    // Per-commit CI (#525 Phase 2). One extra subprocess per opened thread that contains commits,
    // behind the same 60 s LRU — a per-thread-open cost, not per-render. Every failure path here
    // leaves `checks` ABSENT rather than null, so commits simply render unglyphed: the fetch
    // degrades to "no data" and the render decides what absence looks like.
    const commitShas = (events ?? []).flatMap((e) => (e.kind === 'committed' && e.sha ? [e.sha] : []));
    if (commitShas.length > 0) {
      const handle = await resolveRepoHandle(repoRoot);
      if (handle) {
        const runGraphql: GraphqlRunner = (query, variables) => {
          const args = ['api', 'graphql', '-f', `query=${query}`];
          for (const [k, v] of Object.entries(variables)) args.push('-f', `${k}=${v}`);
          return gh(repoRoot, args);
        };
        const checks = await fetchCommitChecks(runGraphql, handle.owner, handle.name, commitShas);
        for (const event of events ?? []) {
          if (event.kind !== 'committed' || !event.sha) continue;
          if (event.sha in checks) event.checks = checks[event.sha];
        }
      }
    }

    const parts: ForgeComment[][] = [normalizeComments(commentRows)];
    if (kind === 'pr') {
      const reviewsOut = await gh(repoRoot, ['api', `repos/{owner}/{repo}/pulls/${number}/reviews`, '--paginate']);
      parts.push(normalizeReviews(JSON.parse(reviewsOut)));
    }
    const { comments, truncated } = mergeThread(parts);
    const data: ForgeCommentsData = {
      available: true,
      comments,
      // OR-folded exactly as before, so the pre-existing >200-comments trigger is preserved
      // rather than replaced.
      truncated: truncated || eventsTruncated || stoppedShort || undefined,
    };
    if (detail) data.detail = { ...detail, body: detail.body.slice(0, COMMENT_BODY_CAP) };
    if (events) data.events = events;
    cacheComments(key, data);
    return data;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const reason = /ENOENT/.test(message)
      ? 'gh CLI not found — install it and run `gh auth login`'
      : /404|not found/i.test(message)
        ? 'not found on GitHub — it may be closed or deleted'
        : firstLine(message);
    return { available: false, reason, comments: [] };
  }
}

/** CEZ_DRY_RUN=1 — a small fixed thread (one image-bearing comment, plus a review for PRs) so
 *  the whole feature is demoable and e2e-testable offline. */
function mockGithubComments(kind: 'issue' | 'pr'): ForgeCommentsData {
  const base = Date.now() - 3_600_000;
  const at = (offset: number) => new Date(base + offset).toISOString();
  const comments: ForgeComment[] = [
    {
      id: 1,
      author: 'ada',
      avatarUrl: 'https://avatars.githubusercontent.com/u/1?v=4',
      createdAt: at(0),
      body: 'Thanks for the report — I can reproduce. Which browser were you on?\n\n```\nchrome 126, macOS\n```',
      kind: 'comment',
      url: 'https://github.com/mock/repo/issues/1#issuecomment-1',
    },
    {
      id: 2,
      author: 'lin',
      createdAt: at(600_000),
      body: 'Here is the failing screen:\n\n![failure](https://avatars.githubusercontent.com/u/2?v=4)',
      kind: 'comment',
      url: 'https://github.com/mock/repo/issues/1#issuecomment-2',
    },
  ];
  if (kind === 'pr') {
    comments.push({
      id: 3,
      author: 'grace',
      avatarUrl: 'https://avatars.githubusercontent.com/u/3?v=4',
      createdAt: at(1_200_000),
      body: 'Looks good overall — please add a regression test before this lands.',
      kind: 'review',
      reviewState: 'changes_requested',
      url: 'https://github.com/mock/repo/pull/1#pullrequestreview-3',
    });
  }

  // Timeline events (#525) so the whole feature is demoable and e2e-testable offline. Deliberately
  // covers the cases that are easy to get wrong rather than one of each: a multi-commit run by ONE
  // author (exercises the client-side grouping) with MIXED check states (passing/failing/pending
  // plus one `null` = no CI configured), a label change, a cross-reference, and — for PRs — a
  // merge. SHAs are full 40-char because the rollup query's `oid` rejects abbreviated ones, and a
  // fixture that cheated there would not survive being pasted into a real query.
  const sha = (seed: string) => seed.repeat(40).slice(0, 40);
  const events: ForgeTimelineEvent[] = [
    {
      id: 'evt-100',
      kind: 'labeled',
      actor: 'ada',
      avatarUrl: 'https://avatars.githubusercontent.com/u/1?v=4',
      createdAt: at(300_000),
      label: { name: 'bug', color: 'd73a4a' },
    },
    {
      id: `evt-${sha('a')}`,
      kind: 'committed',
      actor: 'Lin Zhao',
      createdAt: at(900_000),
      sha: sha('a'),
      message: 'fix(session): keep the refresh token on reload',
      checks: 'passing',
    },
    {
      id: `evt-${sha('b')}`,
      kind: 'committed',
      actor: 'Lin Zhao',
      createdAt: at(960_000),
      sha: sha('b'),
      message: 'test(session): cover the reload path',
      checks: 'failing',
    },
    {
      id: `evt-${sha('c')}`,
      kind: 'committed',
      actor: 'Lin Zhao',
      createdAt: at(1_020_000),
      sha: sha('c'),
      message: 'chore: appease the linter',
      checks: 'pending',
    },
    {
      id: `evt-${sha('d')}`,
      kind: 'committed',
      actor: 'Lin Zhao',
      createdAt: at(1_080_000),
      sha: sha('d'),
      message: 'docs: note the new behavior',
      checks: null, // no CI configured — renders no glyph, distinct from absent
    },
    {
      id: 'evt-101',
      kind: 'cross-referenced',
      actor: 'grace',
      avatarUrl: 'https://avatars.githubusercontent.com/u/3?v=4',
      createdAt: at(1_500_000),
      refNumber: 42,
      refTitle: 'Session handling rewrite',
      refIsPr: true,
      url: 'https://github.com/mock/repo/pull/42',
    },
  ];
  if (kind === 'pr') {
    events.push({
      id: 'evt-102',
      kind: 'merged',
      actor: 'grace',
      avatarUrl: 'https://avatars.githubusercontent.com/u/3?v=4',
      createdAt: at(1_800_000),
    });
  }

  return {
    available: true,
    comments,
    events,
    detail: { body: kind === 'pr' ? 'Mock pull request body.' : 'Mock issue body.' },
  };
}

// ---- inline review comments (Changes tab) ----------------------------------
// `pulls/{n}/comments` for the task Changes tab: the same bounded page walk, LRU and in-payload
// degrade as the thread above. Pure half in `github-review-comments.ts`.

const reviewCommentsCache = new Map<string, { at: number; data: GithubReviewCommentsData }>();

function rememberReviewComments(key: string, data: GithubReviewCommentsData): void {
  reviewCommentsCache.delete(key);
  reviewCommentsCache.set(key, { at: Date.now(), data });
  while (reviewCommentsCache.size > COMMENTS_CACHE_MAX) {
    const oldest = reviewCommentsCache.keys().next().value;
    if (oldest === undefined) break;
    reviewCommentsCache.delete(oldest);
  }
}

/** Test-only: drop the review-comments cache. */
export function __clearReviewCommentsCacheForTests(): void {
  reviewCommentsCache.clear();
}

/**
 * The PR's inline review comments, oldest first, replies threaded by `inReplyTo`. Resolved state
 * is one best-effort GraphQL call; when it fails, `resolved` is simply absent. Never throws.
 *
 * `head` is set for a PR a task only declared (`CEZ:PR`): the GraphQL call then runs first and is
 * required, and the comments are fetched only when the PR's head is that branch — a PR a review
 * task declared answers `comments: []` with its `headRef` and no recheck.
 */
export async function fetchGithubReviewComments(
  repoRoot: string,
  number: number,
  refresh = false,
  head?: string,
): Promise<GithubReviewCommentsData> {
  if (process.env.CEZ_DRY_RUN === '1') return mockGithubReviewComments();
  const key = `${repoRoot}\0pr#${number}#review${head === undefined ? '' : `\0${head}`}`;
  const hit = reviewCommentsCache.get(key);
  if (!refresh && hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  try {
    // One GraphQL call for resolved state, the PR's state (the recheck cadence) and its head.
    let info: ReviewThreadsInfo | undefined;
    const readThreads = async () => {
      const handle = await resolveRepoHandle(repoRoot);
      if (!handle) return undefined;
      const out = await gh(repoRoot, [
        'api', 'graphql',
        '-f', `query=${reviewThreadsQuery(number)}`,
        '-f', `owner=${handle.owner}`,
        '-f', `name=${handle.name}`,
      ]);
      return parseReviewThreads(out);
    };
    if (head !== undefined) {
      info = await readThreads();
      if (info?.headRef !== head) {
        const data: GithubReviewCommentsData = info?.headRef
          ? { available: true, comments: [], recheckAfterMs: null, headRef: info.headRef }
          : { available: false, reason: 'could not confirm the pull request head branch', comments: [], recheckAfterMs: REVIEW_RECHECK_RETRY_MS };
        rememberReviewComments(key, data);
        return data;
      }
    }
    const pages = await fetchTimelinePages((page, timeoutMs) =>
      gh(
        repoRoot,
        ['api', '-H', 'Accept: application/vnd.github+json', `repos/{owner}/{repo}/pulls/${number}/comments?per_page=${TIMELINE_PER_PAGE}&page=${page}`],
        timeoutMs,
      ),
      { maxPages: REVIEW_COMMENT_MAX_PAGES },
    );
    const { comments, truncated } = normalizeReviewComments(pages.rows);
    if (head === undefined) {
      try {
        info = await readThreads();
      } catch {
        // Optional: the comments render without resolved state, and the recheck falls back.
      }
    }
    if (info) applyResolved(comments, info.resolved);
    const data: GithubReviewCommentsData = {
      available: true,
      comments,
      recheckAfterMs: reviewCommentsRecheckAfter(info, comments),
    };
    if (truncated || pages.stoppedShort) data.truncated = true;
    if (info?.headRef) data.headRef = info.headRef;
    rememberReviewComments(key, data);
    return data;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Classify on gh's own stderr, never `message`: that starts with the command line, whose URL
    // carries the PR number, so PR 404 or 1404 would read as "not found" (#969's `ghStderr`).
    const stderr = ghStderr(err);
    const missingGh = (err as { code?: unknown } | null)?.code === 'ENOENT' || /\bENOENT\b/.test(message);
    // The head-first GraphQL call reports a missing PR as `Could not resolve to a PullRequest`.
    const notFound = !missingGh && stderr !== undefined && /HTTP 404|\bNot Found\b|Could not resolve to a PullRequest/i.test(stderr);
    const reason = missingGh
      ? 'gh CLI not found — install it and run `gh auth login`'
      : notFound
        ? 'pull request not found on GitHub'
        : whyLine(stderr ?? message);
    // A missing `gh` or PR will not fix itself in minutes; a network blip may.
    const permanent = missingGh || notFound;
    return { available: false, reason, comments: [], recheckAfterMs: permanent ? null : REVIEW_RECHECK_RETRY_MS };
  }
}

/**
 * Reply in a PR review thread with the user's own `gh` login. GitHub threads replies under the
 * ROOT comment only, so `commentId` is resolved to its thread's root by the caller. Forgets the
 * cached list, so the next read shows the reply. Never throws.
 */
export async function replyToReviewComment(
  repoRoot: string,
  number: number,
  commentId: number,
  body: string,
): Promise<{ ok: true; comment: GithubReviewComment } | { ok: false; status: 409 | 502; error: string }> {
  if (process.env.CEZ_DRY_RUN === '1') {
    const comment = mockReviewReply(commentId, body);
    return comment ? { ok: true, comment } : { ok: false, status: 502, error: 'review comment not found on GitHub' };
  }
  try {
    // `-f` (raw field), never `-F`: a body starting with `@` must not be read as a file path.
    const out = await gh(
      repoRoot,
      ['api', '-X', 'POST', '-H', 'Accept: application/vnd.github+json',
        `repos/{owner}/{repo}/pulls/${number}/comments/${commentId}/replies`, '-f', `body=${body}`],
      30_000,
    );
    reviewCommentsCache.delete(`${repoRoot}\0pr#${number}#review`);
    const [comment] = normalizeReviewComments([JSON.parse(out) as unknown]).comments;
    if (!comment) return { ok: false, status: 502, error: 'GitHub answered with an unreadable comment' };
    return { ok: true, comment };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // The code, not `message`: that carries the command line, and so the reply's own text.
    if ((err as { code?: unknown } | null)?.code === 'ENOENT') {
      return { ok: false, status: 409, error: 'gh CLI not found — install it and run `gh auth login`' };
    }
    return { ok: false, status: 502, error: whyLine(ghStderr(err) ?? message) };
  }
}

// ---- draft-PR creation (review gate, spec 009) ------------------------------
// Final autosave-commit → `git push -u <push remote> cez/<id8>` → `gh pr create
// --draft --repo <base repo>`, all executed in the task worktree. Every failure
// maps to a one-line human error — the GUI
// shows it as a toast plus the manual `git merge <branch>` fallback. Never throws.

const PR_URL_RE = /https:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+\/pull\/\d+/;
const PUSH_TIMEOUT_MS = 60_000;
const PROGRESS_LINES_MAX = 10;
const PR_CREATE_ATTEMPTS = 2;
const PR_CREATE_RETRY_MS = 2_000;
// GitHub answers these while a just-pushed head is not yet visible to the PR API, or under load.
const TRANSIENT_PR_CREATE_RE =
  /head sha can't be blank|head ref must be a branch|not all refs are readable|submitted too quickly|something went wrong|HTTP 5\d\d|timed? ?out|ECONNRESET/i;

const existingPrSchema = z.array(
  z.object({ url: z.string(), headRepositoryOwner: z.object({ login: z.string() }).nullish() }),
);

/** URL of the open PR whose head is this `gh pr create` head (`branch` or `owner:branch`), if any. */
async function existingPrUrl(worktree: string, repoArgs: string[]): Promise<string | null> {
  const headAt = repoArgs.indexOf('--head');
  const head = headAt >= 0 ? repoArgs[headAt + 1] : undefined;
  if (!head) return null;
  const repoAt = repoArgs.indexOf('--repo');
  const repo = repoAt >= 0 ? repoArgs[repoAt + 1] : undefined;
  const colon = head.indexOf(':');
  // An unqualified head lives in the target repo itself (`host/owner/repo`).
  const owner = (colon >= 0 ? head.slice(0, colon) : repo?.split('/').at(-2))?.toLowerCase();
  const branch = colon >= 0 ? head.slice(colon + 1) : head;
  const res = await execTool(
    ['pr', 'list', ...(repo ? ['--repo', repo] : []), '--head', branch, '--state', 'open', '--json', 'url,headRepositoryOwner'],
    worktree,
    'gh',
  );
  if (!res.ok) return null;
  let parsed: z.infer<typeof existingPrSchema>;
  try {
    parsed = existingPrSchema.parse(JSON.parse(res.stdout));
  } catch {
    return null;
  }
  // `gh pr list --head` matches the branch NAME only; a fork head must also match its owner.
  const hit = parsed.find((p) => !owner || p.headRepositoryOwner?.login.toLowerCase() === owner);
  return hit && PR_URL_RE.test(hit.url) ? hit.url : null;
}

const nothingToPropose = (branch: string, base: string | undefined) =>
  `nothing to propose — ${branch} has no commits that ${base ?? 'the base branch'} does not already have`;

export async function createDraftPr(input: DraftPrInput): Promise<DraftPrOutcome> {
  const { run } = input;
  const worktree = run.worktreePath;
  const branch = run.branch;
  const existing = input.updateExisting ? run.pullRequestUrl : undefined;
  if (!worktree || !branch) {
    return { ok: false, error: 'this task has no worktree/branch to publish' };
  }

  // Final autosave: the branch must hold everything before it leaves the box.
  // This is the LAST flush — unlike the turn-end and run-finalize ones there is
  // no later autosave to pick the work up, so a refusal (conflicted tree) or a
  // failed commit has to stop the publish instead of silently opening a PR from
  // a branch that is missing the run's final state.
  const saved = await autosaveCommit(worktree, 'pre-PR');
  if (saved === 'refused') {
    return {
      ok: false,
      error: 'worktree has unresolved merge conflicts — resolve them, then publish again',
    };
  }
  if (saved === 'failed') {
    return { ok: false, error: 'could not commit the final changes — check git status in the worktree' };
  }

  // DRY-RUN (CEZ_DRY_RUN=1): no push, no gh — simulate success with a fake PR
  // URL so the whole review → PR flow is testable without GitHub.
  if (process.env.CEZ_DRY_RUN === '1') {
    return existing
      ? { ok: true, url: existing, dryRun: true, updated: true }
      : { ok: true, url: 'https://github.com/open-mercato/demo/pull/777', dryRun: true };
  }

  // Push to the push remote, open the PR on the base remote the task forked from (#1383).
  const remotes = await taskRemotes(worktree);
  if (!remotes.push || !remotes.base) {
    return { ok: false, error: 'no git remote — add one (git remote add origin <url>) or merge the branch locally' };
  }

  const prBase = run.baseBranch ? splitRemoteRef(run.baseBranch, remotes.names).branch : undefined;
  // Refuse an empty branch BEFORE pushing it (telemetry 16aef26d): gh would only refuse after the
  // push, leaving a branch on the remote with nothing in it. Unknown base → let gh decide.
  if (!existing && (await baseDivergence(worktree, run.baseBranch)).ahead === 0) {
    return { ok: false, error: nothingToPropose(branch, prBase) };
  }

  let push = await execTool(['push', '-u', remotes.push, branch], worktree, 'git', PUSH_TIMEOUT_MS);
  if (!push.ok && /\[rejected\]|non-fast-forward/.test(push.stderr)) {
    // A rebased branch is rejected as non-fast-forward; lease only against a tip this branch held (#1758).
    const lease = await rewriteLeaseArg(worktree, remotes.push, branch, [run.baseBranch, prBase]);
    if (lease) push = await execTool(['push', lease, '-u', remotes.push, branch], worktree, 'git', PUSH_TIMEOUT_MS);
  }
  if (!push.ok) {
    return { ok: false, error: `git push failed — ${tail(push.stderr) || 'unknown error'}` };
  }
  if (existing) return { ok: true, url: existing, dryRun: false, updated: true };

  const body = buildPrBody(input.handoffText, run.task);
  // Target the branch the worktree forked from (config `baseBranch`) — without
  // --base, gh aims at the repo default (main) even when work started on
  // develop. `<remote>/x` normalizes to `x`; a raw sha (detached-HEAD fork
  // point) can't be a PR base, so gh falls back to the default branch.
  const baseArgs = prBase && !/^[0-9a-f]{7,40}$/i.test(prBase) ? ['--base', prBase] : [];
  const repoArgs = await prRepoArgs(worktree, remotes.base, remotes.push, branch);
  const createArgs = ['pr', 'create', ...(input.draft === false ? [] : ['--draft']), ...repoArgs, ...baseArgs, '--title', run.title, '--body', body];
  let pr = await execTool(createArgs, worktree, 'gh', PUSH_TIMEOUT_MS);
  for (let attempt = 1; !pr.ok && !pr.notFound; attempt++) {
    // The PR may already exist — opened by the agent, an earlier click whose response was
    // lost, or a create GitHub committed before it errored. Publishing is idempotent: adopt it.
    const existing = await existingPrUrl(worktree, repoArgs);
    if (existing) return { ok: true, url: existing, dryRun: false, updated: true };
    if (attempt >= PR_CREATE_ATTEMPTS || !TRANSIENT_PR_CREATE_RE.test(pr.stderr)) break;
    await new Promise((r) => setTimeout(r, PR_CREATE_RETRY_MS));
    pr = await execTool(createArgs, worktree, 'gh', PUSH_TIMEOUT_MS);
  }
  if (!pr.ok) {
    if (pr.notFound) {
      return { ok: false, error: 'gh not found — install the GitHub CLI and run `gh auth login`, or merge the branch locally' };
    }
    if (/no commits between/i.test(pr.stderr)) {
      return { ok: false, error: nothingToPropose(branch, prBase) };
    }
    const hint = /auth|log ?in|credential/i.test(pr.stderr) ? ' (try `gh auth login`)' : '';
    return { ok: false, error: `gh pr create failed — ${tail(pr.stderr) || 'unknown error'}${hint}` };
  }

  // gh prints the PR URL on stdout; some versions echo it to stderr instead.
  const match = PR_URL_RE.exec(`${pr.stdout}\n${pr.stderr}`);
  if (!match) {
    return { ok: false, error: 'gh pr create returned no PR URL — check `gh pr list` manually' };
  }
  return { ok: true, url: match[0], dryRun: false };
}

/** The PR's base branch: `<remote>/x` normalizes to `x`; a raw sha (detached-HEAD fork point) can't
 *  be a PR base, so it is undefined and gh falls back to the repo default. */
function prBaseBranch(baseBranch: string | undefined, remoteNames: string[]): string | undefined {
  const branch = baseBranch ? splitRemoteRef(baseBranch, remoteNames).branch : undefined;
  return branch && !/^[0-9a-f]{7,40}$/i.test(branch) ? branch : undefined;
}

/** Where a PR from this task belongs — exactly what `createDraftPr` hands `gh pr create` (#1383: a
 *  fork clone targets the canonical repo, not the fork). `findBranchPr` looks the agent's PR up there. */
export interface PrTarget {
  /** `host/owner/name` for `--repo`; absent when the base remote's URL cannot be parsed. */
  repo?: string;
  /** `--head`: the branch, owner-qualified when it is pushed to a fork. */
  head: string;
  /** `--base`; absent for a raw-sha base (gh then uses the repo default). */
  base?: string;
  /** The remote to push the branch to. */
  pushRemote: string;
}

export async function resolvePrTarget(run: { worktreePath?: string; branch?: string; baseBranch?: string }): Promise<PrTarget | null> {
  if (!run.worktreePath || !run.branch) return null;
  const remotes = await taskRemotes(run.worktreePath);
  if (!remotes.push || !remotes.base) return null;
  const args = await prRepoArgs(run.worktreePath, remotes.base, remotes.push, run.branch);
  const flag = (name: string) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const base = prBaseBranch(run.baseBranch, remotes.names);
  const repo = flag('--repo');
  return { ...(repo ? { repo } : {}), head: flag('--head') ?? run.branch, ...(base ? { base } : {}), pushRemote: remotes.push };
}

const branchPrsSchema = z.array(
  z.object({
    url: z.string(),
    number: z.number(),
    state: z.string(),
    headRepositoryOwner: z.object({ login: z.string() }).nullish(),
  }),
);

/** The newest OPEN PR whose head is this task's branch, on the repo `resolvePrTarget` names — how the
 *  cockpit records a PR the agent opened even when it never declared `CEZ:PR`. Null on no match
 *  and on any failure (no gh, offline): adoption is best-effort, never an error. */
export async function findBranchPr(worktree: string, target: PrTarget): Promise<{ url: string; number: number } | null> {
  // Dry-run has no forge: stand in with the same demo PR `createDraftPr` fakes, so the flow completes.
  if (process.env.CEZ_DRY_RUN === '1') return { url: 'https://github.com/open-mercato/demo/pull/777', number: 777 };
  const [forkOwner, branch] = target.head.includes(':') ? target.head.split(':', 2) : [undefined, target.head];
  // `--head` matches the branch NAME across every fork; the head's owner is what makes it ours —
  // the fork's for a fork push, else the base repo's (`host/owner/name`).
  const owner = forkOwner ?? target.repo?.split('/')[1];
  const res = await execTool(
    [
      'pr', 'list', ...(target.repo ? ['--repo', target.repo] : []), '--head', branch as string,
      ...(target.base ? ['--base', target.base] : []),
      '--state', 'open', '--json', 'url,number,state,headRepositoryOwner', '--limit', '10',
    ],
    worktree,
    'gh',
  );
  if (!res.ok) return null;
  let parsed: z.infer<typeof branchPrsSchema>;
  try {
    parsed = branchPrsSchema.parse(JSON.parse(res.stdout));
  } catch {
    return null;
  }
  return pickBranchPr(parsed, owner);
}

/** `gh pr list --head` matches the branch NAME only, so the PR must also come from `owner` — the
 *  fork's for a fork push, the base repo's for a same-repo one — or another fork's same-named branch
 *  would be adopted. Only an open PR counts — a closed or merged one on a reused name is not it. */
export function pickBranchPr(
  prs: z.infer<typeof branchPrsSchema>,
  owner: string | undefined,
): { url: string; number: number } | null {
  const match = prs.find(
    (pr) => pr.state === 'OPEN' && (!owner || pr.headRepositoryOwner?.login.toLowerCase() === owner.toLowerCase()),
  );
  return match ? { url: match.url, number: match.number } : null;
}

/** `gh pr create` target: `--repo <base repo>`, head owner-qualified when pushed to a fork. */
export async function prRepoArgs(worktree: string, baseRemote: string, pushRemote: string, branch: string): Promise<string[]> {
  const url = async (name: string) => {
    const res = await execTool(['remote', 'get-url', name], worktree, 'git');
    return res.ok ? parseRemote(res.stdout.trim()) : null;
  };
  const target = await url(baseRemote);
  if (!target) return ['--head', branch];
  const repoArgs = ['--repo', `${target.host}/${target.owner}/${target.repo}`];
  if (pushRemote === baseRemote) return [...repoArgs, '--head', branch];
  const source = await url(pushRemote);
  const sameRepo =
    source &&
    source.host === target.host &&
    source.owner.toLowerCase() === target.owner.toLowerCase() &&
    source.repo.toLowerCase() === target.repo.toLowerCase();
  return [...repoArgs, '--head', source && !sameRepo ? `${source.owner}:${branch}` : branch];
}

/**
 * PR body from the handoff journal: the "## Goal" section (task text as
 * fallback) + the first ~10 lines of "## Progress log" (newest first) +
 * the cezar footer.
 */
export function buildPrBody(handoffText: string, task: string): string {
  const goal = section(handoffText, '## Goal') || task.trim() || '(given as attachments only)';
  const progress = section(handoffText, '## Progress log')
    .split('\n')
    .filter((l) => l.trim())
    .slice(0, PROGRESS_LINES_MAX)
    .join('\n');
  const parts = ['## Goal', '', goal];
  if (progress) parts.push('', '## Progress log', '', progress);
  parts.push('', '---', '', '🤖 made with cezar');
  return parts.join('\n');
}

/** Text of one `## Header` section, up to the next `## ` header. */
function section(text: string, header: string): string {
  const start = text.indexOf(`${header}\n`);
  if (start < 0) return '';
  const rest = text.slice(start + header.length + 1);
  const next = rest.indexOf('\n## ');
  return (next >= 0 ? rest.slice(0, next) : rest).trim();
}

/** Last 3 stderr lines, pipe-joined — enough context, toast-sized. */
function tail(stderr: string): string {
  return stderr.trim().split('\n').slice(-3).join(' | ').slice(0, 300);
}

interface ExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  /** True when the binary itself is missing (ENOENT). */
  notFound: boolean;
}

/**
 * Post a comment on a PR through `gh` — the graph `github.pr-comment` node (spec
 * 2026-09-30-workflow-node-editor). Never throws: every failure is a one-line error, and
 * `CEZ_DRY_RUN=1` answers ok without touching the network.
 */
/** Mark a PR ready and/or add labels and reviewers (the graph `github.pr-update` node). Never
 *  throws; `CEZ_DRY_RUN=1` answers ok offline. */
export async function updatePr(
  repoRoot: string,
  pr: number | string,
  changes: { ready?: boolean; addLabels?: string[]; reviewers?: string[] },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (process.env.CEZ_DRY_RUN === '1') return { ok: true };
  const fail = (res: ExecResult, what: string) =>
    res.notFound ? 'gh is not installed' : (res.stderr || res.stdout).trim().split('\n')[0] || `${what} failed`;
  if (changes.ready) {
    const res = await execTool(['pr', 'ready', String(pr)], repoRoot, 'gh', 60_000);
    if (!res.ok) return { ok: false, error: fail(res, 'gh pr ready') };
  }
  const edit = [
    ...(changes.addLabels ?? []).flatMap((l) => ['--add-label', l]),
    ...(changes.reviewers ?? []).flatMap((r) => ['--add-reviewer', r]),
  ];
  if (edit.length) {
    const res = await execTool(['pr', 'edit', String(pr), ...edit], repoRoot, 'gh', 60_000);
    if (!res.ok) return { ok: false, error: fail(res, 'gh pr edit') };
  }
  return { ok: true };
}

/** Comment on an issue (the graph `github.issue-comment` node). Same contract as `commentOnPr`. */
export async function commentOnIssue(
  repoRoot: string,
  number: number,
  body: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (process.env.CEZ_DRY_RUN === '1') return { ok: true };
  const res = await execTool(['issue', 'comment', String(number), '--body', body], repoRoot, 'gh', 60_000);
  if (res.notFound) return { ok: false, error: 'gh is not installed' };
  if (res.ok) return { ok: true };
  return { ok: false, error: (res.stderr || res.stdout).trim().split('\n')[0] || 'gh issue comment failed' };
}

export async function commentOnPr(
  repoRoot: string,
  number: number,
  body: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (process.env.CEZ_DRY_RUN === '1') return { ok: true };
  const res = await execTool(['pr', 'comment', String(number), '--body', body], repoRoot, 'gh', 60_000);
  if (res.notFound) return { ok: false, error: 'gh is not installed' };
  if (res.ok) return { ok: true };
  return { ok: false, error: (res.stderr || res.stdout).trim().split('\n')[0] || 'gh pr comment failed' };
}

async function execTool(args: string[], cwd: string, bin: string, timeoutMs = 30_000): Promise<ExecResult> {
  // Same pin as `gh()`: PR create/comment/update must hit the repo's own host, not gh's default.
  const ghHost = bin === 'gh' ? await enterpriseHost(cwd) : null;
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
        // Nobody can answer a prompt here: git opens /dev/tty directly, so
        // piped stdio is not enough to stop it. Without this a `git push` that
        // cannot authenticate hangs for the whole timeout and surfaces as a
        // blank one-minute stall instead of git's own "could not read Username".
        env: { ...ghEnv(), GIT_TERMINAL_PROMPT: '0', ...(ghHost ? { GH_HOST: ghHost } : {}) },
      },
      (err, stdout, stderr) =>
        resolve({
          ok: !err,
          stdout: stdout ?? '',
          stderr: stderr ?? '',
          notFound: err?.code === 'ENOENT',
        }),
    );
  });
}

// ---- the driver -------------------------------------------------------------

/** Cached availability probe so `GET /api/health` never pays a full listing. One entry per
 *  project, `listCache`'s own pattern: a single shared slot would let one project's probe evict
 *  another's, and a project whose GitHub is perfectly reachable would still read as unavailable
 *  in `GET /automations` (and `/api/health`'s `forge` field) whenever a DIFFERENT project's probe
 *  ran more recently — the toggle going dark for reasons that have nothing to do with that
 *  project's own GitHub reachability. */
const detectCache = new Map<string, { at: number; result: ForgeAvailability }>();
/** Probes in flight, keyed by repo root: a cold read joins the revalidation the previous line of
 *  the same request already started, rather than shelling out to `gh repo view` a second time. */
const detectInflight = new Map<string, Promise<ForgeAvailability>>();
const DETECT_CACHE_MAX = 50;

function detectGithub(repoRoot: string): Promise<ForgeAvailability> {
  if (process.env.CEZ_DRY_RUN === '1') return Promise.resolve({ available: true });
  const hit = detectCache.get(repoRoot);
  if (hit && Date.now() - hit.at < CACHE_MS) return Promise.resolve(hit.result);
  const inflight = detectInflight.get(repoRoot);
  if (inflight) return inflight;
  const probe = probeGithub(repoRoot).finally(() => detectInflight.delete(repoRoot));
  detectInflight.set(repoRoot, probe);
  return probe;
}

async function probeGithub(repoRoot: string): Promise<ForgeAvailability> {
  let result: ForgeAvailability;
  try {
    await gh(repoRoot, ['repo', 'view', '--json', 'nameWithOwner'], 5_000);
    result = { available: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    result = {
      available: false,
      reason: /ENOENT/.test(message)
        ? 'gh CLI not found — install it and run `gh auth login`'
        : firstLine(message),
    };
  }
  detectCache.delete(repoRoot); // re-insert so this key becomes the newest
  detectCache.set(repoRoot, { at: Date.now(), result });
  while (detectCache.size > DETECT_CACHE_MAX) {
    const oldest = detectCache.keys().next().value;
    if (oldest === undefined) break;
    detectCache.delete(oldest);
  }
  return result;
}

/**
 * Non-blocking availability for `GET /api/health` (#major-health-latency): serves the last-known
 * probe immediately (stale-while-revalidate) and only returns `null` on a cold start, before the
 * first probe has ever warmed the cache. It NEVER shells out to `gh` on the request that reads it,
 * so health stays under the bookmarklet's 800 ms port budget (a `gh repo view` round-trip is
 * ~500–650 ms on its own). `null` is contract-safe — the whole `forge` field is additive, so
 * "unknown until warm" is a valid answer.
 *
 * Serving the stale value while revalidating is what keeps the GitHub nav item from flickering:
 * without it, every time the 60 s cache expired this returned `null` for one 5 s health poll,
 * dropping `forge.available` and blinking the sidebar item out until the background probe warmed.
 */
export function detectGithubCached(repoRoot: string): ForgeAvailability | null {
  if (process.env.CEZ_DRY_RUN === '1') return { available: true };
  const hit = detectCache.get(repoRoot);
  const fresh = hit && Date.now() - hit.at < CACHE_MS;
  if (!fresh) {
    void detectGithub(repoRoot).catch(() => {}); // revalidate off the request path
  }
  return hit?.result ?? null; // last-known value while revalidating; null only until the first probe warms
}

const mergeStateCache = new Map<string, { at: number; value: ForgePrMergeStateResult }>();
/** One read per PR at a time: two merge boxes, a chat card and a manager check share it. */
const mergeStateReads = new Map<string, { read: Promise<ForgePrMergeStateResult>; token: object }>();
/** Reads `forgetRefStatus` abandoned: they finish but cache nothing. Weak, so nothing to clear. */
const abandonedMergeReads = new WeakSet<object>();
const mergeInflight = new Set<string>();
const MERGE_CACHE_MS = 15_000;

/** Classic branch protection and the repository's merge methods change rarely, yet every merge
 *  state refresh read them (three REST calls). One answer now serves a repository and base for five
 *  minutes; an explicit refresh or a merge still reads them live. Rulesets stay live: they carry
 *  `merge_queue`, which is queue evidence the 15 s refresh must see. */
const MERGE_POLICY_TTL_MS = 5 * 60_000;
const MERGE_POLICY_CACHE_MAX = 200;
const mergePolicyCache = new Map<string, { at: number; value: Promise<unknown> }>();

/** Shared in flight and cached only when `keep` accepts the answer: a failed read is retried. */
function cachedMergePolicy<T>(key: string, refresh: boolean, read: () => Promise<T>, keep: (value: T) => boolean): Promise<T> {
  const hit = mergePolicyCache.get(key);
  if (!refresh && hit && Date.now() - hit.at < MERGE_POLICY_TTL_MS) return hit.value as Promise<T>;
  const value = read();
  const entry = { at: Date.now(), value };
  mergePolicyCache.delete(key);
  mergePolicyCache.set(key, entry);
  const drop = () => { if (mergePolicyCache.get(key) === entry) mergePolicyCache.delete(key); };
  void value.then((answer) => { if (!keep(answer)) drop(); }, drop);
  while (mergePolicyCache.size > MERGE_POLICY_CACHE_MAX) mergePolicyCache.delete(mergePolicyCache.keys().next().value!);
  return value;
}
// Longer than the CLI's dispatch timeout. The claim's mtime also dates legacy claims and survives a crash.
const MERGE_CLAIM_GRACE_MS = 30_000;

type MergeQueueStatus = 'queued' | 'clear' | 'unavailable';
const mergeQueueCache = new Map<string, { at: number; head: string; evidence?: string; status: MergeQueueStatus }>();
const MERGE_QUEUE_CACHE_MAX = 200;
const MERGE_QUEUE_RECHECK_MS = 60_000;

const mergeTargetKey = (repoRoot: string, url: string) => `${repoRoot}\0${url.toLowerCase()}`;

async function readMergeQueue(
  repoRoot: string, url: string, number: number, head: string, evidence?: string,
): Promise<MergeQueueStatus> {
  const target = githubReviewPrRef(url);
  if (!target || target.number !== number) return 'unavailable';
  const key = mergeTargetKey(repoRoot, target.url);
  const cached = mergeQueueCache.get(key);
  if (evidence !== undefined && cached?.evidence === evidence && cached.head === head
    && cached.status !== 'queued' && Date.now() - cached.at < MERGE_QUEUE_RECHECK_MS) {
    return cached.status;
  }

  let status: MergeQueueStatus = 'unavailable';
  const query = 'query($url: URI!) { resource(url: $url) { ... on PullRequest { number url state headRefOid isInMergeQueue } } }';
  try {
    const out = await gh(repoRoot, ['api', 'graphql', '--hostname', new URL(target.url).hostname, '-f', `query=${query}`, '-f', `url=${target.url}`], 5_000);
    const pr = mergeQueueStatusSchema.parse(JSON.parse(out)).data.resource;
    if (pr?.number === number && githubReviewPrRef(pr.url)?.url.toLowerCase() === target.url.toLowerCase()
      && pr.state === 'OPEN' && pr.headRefOid === head) {
      status = pr.isInMergeQueue ? 'queued' : 'clear';
    }
  } catch {
    // Older enterprise schemas and some tokens cannot read queue membership.
  }
  // Keep the last confirmed queue entry as a hint to keep checking, even on a failed read.
  if (status !== 'unavailable' || cached?.status !== 'queued') {
    mergeQueueCache.delete(key);
    mergeQueueCache.set(key, { at: Date.now(), head, evidence, status });
    if (mergeQueueCache.size > MERGE_QUEUE_CACHE_MAX) {
      const oldest = mergeQueueCache.keys().next().value;
      if (oldest !== undefined) mergeQueueCache.delete(oldest);
    }
  }
  return status;
}

function mergeCheckState(check: z.infer<typeof mergeCheckSchema>): ForgePrCheck['state'] {
  const value = (check.conclusion || check.state || check.status || '').toUpperCase();
  if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(value)) return 'passing';
  if (['FAILURE', 'ERROR', 'TIMED_OUT', 'ACTION_REQUIRED', 'CANCELLED'].includes(value)) return 'failing';
  if (['PENDING', 'IN_PROGRESS', 'QUEUED', 'EXPECTED', 'WAITING', 'REQUESTED'].includes(value)) return 'pending';
  return 'unknown';
}

/** The single row an `aggregate` check tier collapses to — see `ForgePrMergeState['checksTier']`. */
export const AGGREGATE_CHECK_NAME = 'All checks';

/**
 * The base branch's merge rules, from classic branch protection AND repository rulesets.
 * `reviewsRequired` is `false` only when both sources were read and neither asks for a review.
 */
export type MergeRequirements = { readable: boolean; requiredChecks: string[]; reviewsRequired?: boolean; queueRequired?: boolean };

export function normalizeMergeState(
  raw: unknown,
  policyRaw: unknown,
  requirements: MergeRequirements = {
    readable: false,
    requiredChecks: [],
  },
  checkTier: { tier: ForgePrMergeState['checksTier']; reason?: string } = { tier: 'detailed' },
  queued = false,
  /** The ladder with the review rung removed: what an `--admin` merge past a missing review would still face. */
  skipReviews = false,
): ForgePrMergeState {
  const pr = mergePrSchema.parse(raw);
  const policy = repoMergePolicySchema.parse(policyRaw);
  const state: ForgePrMergeState['state'] =
    pr.state.toUpperCase() === 'MERGED' ? 'merged' : pr.state.toUpperCase() === 'CLOSED' ? 'closed' : 'open';
  const mergeable: ForgePrMergeState['mergeable'] =
    pr.mergeable?.toUpperCase() === 'MERGEABLE'
      ? 'mergeable'
      : pr.mergeable?.toUpperCase() === 'CONFLICTING'
        ? 'conflicting'
        : 'unknown';
  const decision = (pr.reviewDecision ?? '').toUpperCase();
  const reviewDecision: ForgePrMergeState['reviewDecision'] =
    decision === 'APPROVED'
      ? 'approved'
      : decision === 'CHANGES_REQUESTED'
        ? 'changes-requested'
        : decision === 'REVIEW_REQUIRED'
          ? 'review-required'
          : // GitHub leaves the decision empty when no review is required — trust that only once the
            // rules were read and agree, so an unreadable ruleset never turns into "not required".
            decision === '' && requirements.readable && requirements.reviewsRequired === false
            ? 'not-required'
            : 'unknown';
  const checks: ForgePrCheck[] = (pr.statusCheckRollup ?? []).map((check) => ({
    name: check.name,
    state: mergeCheckState(check),
    // An `aggregate` row stands for every check at once, required ones included, so its
    // requiredness is unknowable — never `false`, which would read as "not required".
    required:
      checkTier.tier === 'aggregate' || !requirements.readable
        ? null
        : requirements.requiredChecks.includes(check.name),
    ...(check.detailsUrl?.startsWith('https://') || check.detailsUrl?.startsWith('http://')
      ? { url: check.detailsUrl }
      : {}),
  }));
  const methods: ForgeMergeMethod[] = [];
  if (policy.allow_squash_merge) methods.push('squash');
  if (policy.allow_merge_commit) methods.push('merge');
  if (policy.allow_rebase_merge) methods.push('rebase');
  const defaultMethod =
    policy.squash_merge_commit_title && methods.includes('squash')
      ? 'squash'
      : policy.merge_commit_title && methods.includes('merge')
        ? 'merge'
        : methods[0] ?? null;
  const blockers: ForgePrMergeState['blockers'] = [];
  let eligibility: ForgePrMergeState['eligibility'] = 'ready';
  // GitHub lets a PR merge past a pending or failing check it does not require, so one is ignored
  // only when readable rules name required checks; with none named, a review bypass, or an unknown
  // requiredness (`null`), every reported check counts.
  const optionalIgnored = !skipReviews && requirements.readable && requirements.requiredChecks.length > 0;
  const counts = (check: ForgePrCheck) => !optionalIgnored || check.required !== false;
  const status = pr.mergeStateStatus?.toUpperCase() ?? '';
  if (state !== 'open') {
    eligibility = 'terminal';
    blockers.push({ code: 'terminal', message: state === 'merged' ? 'This pull request is merged.' : 'This pull request is closed.' });
  } else if (queued) {
    eligibility = 'queued';
  } else if (pr.isDraft) {
    eligibility = 'blocked';
    blockers.push({ code: 'draft', message: 'Mark the pull request ready for review before merging.' });
  } else if (mergeable === 'conflicting') {
    eligibility = 'blocked';
    blockers.push({ code: 'conflicts', message: 'Conflicts must be resolved before merging.' });
  } else if (requirements.queueRequired) {
    eligibility = 'blocked';
    blockers.push({ code: 'merge-queue', message: 'GitHub requires its merge queue for this branch.' });
  } else if (checks.some((check) => check.state === 'failing' && counts(check))) {
    eligibility = 'blocked';
    blockers.push({ code: 'checks-failing', message: 'One or more checks are failing.' });
  } else if (!skipReviews && (reviewDecision === 'changes-requested' || reviewDecision === 'review-required')) {
    eligibility = 'blocked';
    blockers.push({ code: 'reviews', message: reviewDecision === 'changes-requested' ? 'Changes were requested.' : 'A required review is missing.' });
  } else if (checkTier.tier === 'none') {
    // Empty `checks` here means "never found out", not "no CI" — never let that read as ready.
    eligibility = 'unknown';
    blockers.push({
      code: 'checks-unknown',
      message: 'This token cannot read the checks on this pull request.',
    });
  } else if ((reviewDecision === 'unknown' && !skipReviews) || !requirements.readable) {
    eligibility = 'unknown';
    blockers.push({
      code: 'rules-unknown',
      message: 'GitHub could not confirm review and branch-protection requirements.',
    });
  } else if (checks.some((check) => check.state === 'pending' && counts(check))
    || requirements.requiredChecks.some((name) => checkTier.tier === 'detailed' && !checks.some((check) => check.name === name && check.state === 'passing'))
    || (checkTier.tier === 'aggregate' && requirements.requiredChecks.length > 0 && !checks.some((check) => check.state === 'passing'))
    // UNSTABLE: some check is not passing. That blocks only when it is one that counts (always for a bypass).
    || (status === 'UNSTABLE' && (skipReviews || checks.some((check) => counts(check) && check.state !== 'passing')))) {
    eligibility = 'pending';
    blockers.push({ code: 'pending', message: 'Checks or GitHub mergeability are still pending.' });
  } else if (skipReviews && pr.mergeStateStatus?.toUpperCase() === 'BEHIND') {
    eligibility = 'blocked';
    blockers.push({ code: 'behind', message: 'The branch is behind its base and must be updated first.' });
  } else if (
    mergeable !== 'mergeable' ||
    // A missing review reads BLOCKED: the one state `--admin` may pass, never BEHIND, DIRTY or UNSTABLE.
    // BLOCKED can hide other branch rules too; `unmetBypassRules` reads those before any bypass.
    !['CLEAN', 'HAS_HOOKS', ...(skipReviews ? ['BLOCKED'] : optionalIgnored ? ['UNSTABLE'] : [])].includes(status) ||
    methods.length === 0
  ) {
    eligibility = 'unknown';
    blockers.push({ code: 'unknown', message: 'GitHub could not confirm every merge requirement.' });
  }
  const canMerge = eligibility === 'ready';
  // Whether the user's gh can push a conflict fix to the head branch; unknown stays absent.
  const writable = policy.permissions?.push ?? undefined;
  const crossRepo = pr.isCrossRepository ?? undefined;
  const pushable = writable === false ? false
    : crossRepo === undefined || writable === undefined ? undefined
      : !crossRepo || pr.maintainerCanModify === true;
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state,
    isDraft: pr.isDraft,
    headRef: pr.headRefName,
    baseRef: pr.baseRefName,
    headSha: pr.headRefOid,
    mergeable,
    reviewDecision,
    checks,
    checksTier: checkTier.tier,
    ...(checkTier.reason ? { checksReason: checkTier.reason } : {}),
    methods,
    defaultMethod,
    eligibility,
    blockers,
    canMerge,
    canOverride: false,
    ...(pushable !== undefined ? { pushable } : {}),
  };
}

/** What one attempt at the check tier came back with — the rollup rows plus how they were read. */
type MergeChecksTier = {
  tier: ForgePrMergeState['checksTier'];
  rollup: Array<z.infer<typeof mergeCheckSchema>>;
  reason?: string;
};

/**
 * The check tier for the merge panel, fetched independently of the merge state's core fields
 * (#969).
 *
 * `gh pr view --json statusCheckRollup` expands `CheckRun` contexts, and reading a check run needs
 * the `checks` scope — which fine-grained PATs cannot grant, because they have no Checks permission
 * at all. On such a token `gh` exits 1 with empty stdout, which is why this call is kept out of the
 * one that carries `mergeable`, `mergeStateStatus` and `reviewDecision`.
 *
 * The fallback is the aggregate `statusCheckRollup { state }` on the head commit — the one part of
 * the tier the same token CAN read, and already what the list-row glyphs use (`fetchPrChecks`). It
 * collapses to a single row so the eligibility ladder still sees a red CI as red. Only when that
 * fails too does the tier go dark, and then it says so rather than looking like "no CI".
 */
async function fetchMergeChecks(
  repoRoot: string,
  repoRef: GithubRepoRef,
  number: number,
): Promise<MergeChecksTier> {
  try {
    const out = await gh(repoRoot, ['pr', 'view', String(number), '--repo', `${repoRef.host ?? GITHUB_COM}/${repoRef.owner}/${repoRef.repo}`, '--json', 'statusCheckRollup']);
    return { tier: 'detailed', rollup: mergeChecksSchema.parse(JSON.parse(out)).statusCheckRollup ?? [] };
  } catch (error) {
    const reason = whyLine(error instanceof Error ? error.message : String(error));
    const runGraphql: GraphqlRunner = (query, variables) => {
      const args = ['api', 'graphql', '-f', `query=${query}`];
      for (const [key, value] of Object.entries(variables)) args.push('-f', `${key}=${value}`);
      return gh(repoRoot, args);
    };
    const glyphs = await fetchPrChecks(runGraphql, repoRef.owner, repoRef.repo, [number]);
    // Absent key = the aggregate query failed too; `null` = it answered "this head has no CI".
    if (!(number in glyphs)) return { tier: 'none', rollup: [], reason };
    const glyph = glyphs[number] ?? null;
    if (glyph === null) return { tier: 'aggregate', rollup: [], reason };
    return {
      tier: 'aggregate',
      reason,
      rollup: [
        {
          name: AGGREGATE_CHECK_NAME,
          // Back into the rollup's own vocabulary so `mergeCheckState` stays the single mapper.
          state: glyph === 'passing' ? 'SUCCESS' : glyph === 'failing' ? 'FAILURE' : 'PENDING',
        },
      ],
    };
  }
}

/** GitHub's 404s for a rule that is simply not configured — anything else (403, 401, a bare
 *  "Not Found", a network error) means the rule could not be read. */
const PROTECTION_ABSENT = /Branch not protected|Required status checks not enabled|Required pull request reviews not enabled/i;

function protectionAbsent(err: unknown): boolean {
  const text = [err instanceof Error ? err.message : String(err), ghStderr(err) ?? '', (err as { stdout?: unknown } | null)?.stdout]
    .filter((part): part is string => typeof part === 'string')
    .join('\n');
  return /HTTP 404/.test(text) && PROTECTION_ABSENT.test(text);
}

/** GitHub's 403 when the repository's plan has no branch protection at all — a private repo on
 *  GitHub Free (#2173). Matched on the body's exact message; any other 403 stays unreadable. */
const PLAN_GATED_MESSAGE = 'Upgrade to GitHub Pro or make this repository public to enable this feature.';
const PLAN_GATED = Symbol('plan-gated');
const NOT_CONFIGURED = Symbol('not-configured');

function planGated(err: unknown): boolean {
  const stdout = (err as { stdout?: unknown } | null)?.stdout;
  if (typeof stdout !== 'string') return false;
  try {
    const body = z.object({ message: z.string(), status: z.union([z.string(), z.number()]).nullish() }).parse(JSON.parse(stdout));
    // Older GitHub Enterprise bodies carry no `status`; `gh` still names the code on stderr.
    const forbidden = body.status != null ? String(body.status) === '403' : /\(HTTP 403\)/.test(ghStderr(err) ?? '');
    return forbidden && body.message === PLAN_GATED_MESSAGE;
  } catch {
    return false;
  }
}

const rulesetRulesSchema = z.array(
  z.object({ type: z.string(), parameters: z.record(z.string(), z.unknown()).nullish() }).passthrough(),
);

/**
 * The base branch's required checks and reviews, merged from classic branch protection and
 * repository rulesets — classic protection alone misses every ruleset-based requirement. Any read
 * that fails for a reason other than "not configured" leaves the whole answer unreadable — except
 * a plan-gated 403 on a branch GitHub itself reports unprotected (#2173).
 */
async function fetchMergeRequirements(
  repoRoot: string,
  repoRef: GithubRepoRef,
  base: string,
  policyKey: string,
  refresh: boolean,
): Promise<MergeRequirements> {
  const repo = `repos/${repoRef.owner}/${repoRef.repo}`;
  const branch = encodeURIComponent(base);
  const pinnedHost = ['--hostname', repoRef.host ?? GITHUB_COM];
  const classic = <T>(path: string, parse: (output: string) => T) =>
    cachedMergePolicy(`${policyKey}\0protection\0${base}\0${path}`, refresh, () =>
      gh(repoRoot, ['api', `${repo}/branches/${branch}/protection/${path}`, ...pinnedHost])
        .then(parse)
        .catch((err: unknown) => (protectionAbsent(err) ? NOT_CONFIGURED : planGated(err) ? PLAN_GATED : null)),
    (answer) => answer !== null);
  const [checksRead, reviewsRead, rulesRead] = await Promise.all([
    classic('required_status_checks', (output) => {
      const body = z
        .object({ contexts: z.array(z.string()).nullish(), checks: z.array(z.object({ context: z.string() })).nullish() })
        .parse(JSON.parse(output));
      return [...(body.contexts ?? []), ...(body.checks ?? []).map((check) => check.context)];
    }),
    classic('required_pull_request_reviews', (output) => {
      const body = z
        .object({ required_approving_review_count: z.number().nullish(), require_code_owner_reviews: z.boolean().nullish() })
        .parse(JSON.parse(output));
      return (body.required_approving_review_count ?? 0) > 0 || body.require_code_owner_reviews === true;
    }),
    gh(repoRoot, ['api', `${repo}/rules/branches/${branch}?per_page=100`, ...pinnedHost])
      .then((output) => rulesetRulesSchema.parse(JSON.parse(output)))
      .catch((err: unknown) => (planGated(err) ? PLAN_GATED : null)),
  ]);
  const queueRequired = Array.isArray(rulesRead) && rulesRead.some((rule) => rule.type === 'merge_queue');
  const unreadable: MergeRequirements = { readable: false, requiredChecks: [], ...(queueRequired ? { queueRequired } : {}) };
  if (checksRead === null || reviewsRead === null || rulesRead === null) {
    return unreadable;
  }
  if (checksRead === PLAN_GATED || reviewsRead === PLAN_GATED || rulesRead === PLAN_GATED) {
    // The plan hides the rules, so only the branch's own `protected` flag (which covers classic
    // protection and rulesets) can say there are none — and nothing we did read may disagree.
    const quiet =
      (checksRead === PLAN_GATED || checksRead === NOT_CONFIGURED) &&
      (reviewsRead === PLAN_GATED || reviewsRead === NOT_CONFIGURED) &&
      (rulesRead === PLAN_GATED || rulesRead.length === 0);
    if (!quiet || !(await branchUnprotected(repoRoot, repo, base, pinnedHost))) return unreadable;
    return { readable: true, requiredChecks: [], reviewsRequired: false };
  }
  const classicChecks = checksRead === NOT_CONFIGURED ? [] : checksRead;
  const classicReviews = reviewsRead === NOT_CONFIGURED ? false : reviewsRead;
  const rules = rulesRead;
  if (rules.length >= 100) return unreadable;
  const requiredChecks = new Set(classicChecks);
  let reviewsRequired = classicReviews;
  for (const rule of rules) {
    if (rule.type === 'required_status_checks') {
      const parsed = z
        .object({ required_status_checks: z.array(z.object({ context: z.string() })) })
        .safeParse(rule.parameters);
      // A rule we cannot read is a requirement we cannot honour — never drop it silently.
      if (!parsed.success) return unreadable;
      for (const check of parsed.data.required_status_checks) requiredChecks.add(check.context);
    } else if (rule.type === 'pull_request') {
      const params = rule.parameters ?? {};
      const count = typeof params.required_approving_review_count === 'number' ? params.required_approving_review_count : 1;
      if (count > 0 || params.require_code_owner_review === true) reviewsRequired = true;
    }
  }
  return { readable: true, requiredChecks: [...requiredChecks].sort(), reviewsRequired, queueRequired };
}

/** True only when GitHub's answer for exactly `base` parses and says `protected: false`. */
async function branchUnprotected(repoRoot: string, repo: string, base: string, pinnedHost: string[]): Promise<boolean> {
  try {
    const output = await gh(repoRoot, ['api', `${repo}/branches/${encodeURIComponent(base)}`, ...pinnedHost]);
    const body = z.object({ name: z.string(), protected: z.boolean() }).parse(JSON.parse(output));
    return body.name === base && body.protected === false;
  } catch {
    return false;
  }
}

/** Test hook — the merge-state cache would otherwise leak state across cases in one process. */
export function __clearMergeStateCacheForTests(): void {
  mergeStateCache.clear();
  mergeStateReads.clear();
  mergePolicyCache.clear();
  mergeQueueCache.clear();
}

const MERGEABILITY_RETRIES = 2;
let mergeabilityRetryMs = 1_000;
/** Test hook: the lazy-mergeability re-read waits this long between reads. */
export function __setMergeabilityRetryMsForTests(ms: number): void {
  mergeabilityRetryMs = ms;
}
const mergeabilityUnknown = (pr: { mergeable?: string | null; mergeStateStatus?: string | null }) =>
  (pr.mergeable ?? 'UNKNOWN').toUpperCase() === 'UNKNOWN' || (pr.mergeStateStatus ?? 'UNKNOWN').toUpperCase() === 'UNKNOWN';

/** Exported for unit tests (#969): the split-call behaviour is only observable end to end. */
export async function fetchPrMergeState(
  repoRoot: string,
  repoRef: GithubRepoRef | null,
  number: number,
  refresh = false,
  mergeLiveInTrial = false,
): Promise<ForgePrMergeStateResult> {
  if (process.env.CEZ_DRY_RUN === '1' && !mergeLiveInTrial) {
    return {
      available: true,
      mergeState: normalizeMergeState(
        {
          number,
          title: 'Dry-run pull request',
          url: `https://github.com/mock/repo/pull/${number}`,
          state: 'OPEN',
          isDraft: false,
          headRefName: 'feat/dry-run',
          baseRefName: 'main',
          headRefOid: '0123456789abcdef0123456789abcdef01234567',
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          reviewDecision: 'APPROVED',
          statusCheckRollup: [{ name: 'test', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/mock/repo/actions' }],
        },
        { allow_merge_commit: true, allow_squash_merge: true, allow_rebase_merge: true },
        { readable: true, requiredChecks: ['test'] },
      ),
    };
  }
  if (!repoRef) return { available: false, reason: 'GitHub remote could not be resolved' };
  const target = `https://${repoRef.host ?? GITHUB_COM}/${repoRef.owner}/${repoRef.repo}/pull/${number}`;
  const key = mergeTargetKey(repoRoot, target);
  const hit = mergeStateCache.get(key);
  if (!refresh && hit && Date.now() - hit.at < MERGE_CACHE_MS) return hit.value;
  const pending = refresh ? undefined : mergeStateReads.get(key);
  if (pending) return pending.read;
  const token = {};
  const read = readPrMergeState(repoRoot, repoRef, number, refresh, target, key, token);
  const entry = { read, token };
  mergeStateReads.set(key, entry);
  void read.finally(() => { if (mergeStateReads.get(key) === entry) mergeStateReads.delete(key); });
  return read;
}

async function readPrMergeState(
  repoRoot: string,
  repoRef: GithubRepoRef,
  number: number,
  refresh: boolean,
  target: string,
  key: string,
  token: object,
): Promise<ForgePrMergeStateResult> {
  try {
    // The core fields ONLY (#969) — `statusCheckRollup` is deliberately absent. It used to ride
    // along here, and on a token that cannot read its contexts `gh` exits 1 with empty stdout,
    // taking `mergeable`, `mergeStateStatus` and `reviewDecision` down with it even though the same
    // token reads all three. The check detail now has its own call, and its own way to degrade.
    const readPr = async () => mergePrSchema.parse(JSON.parse(await gh(repoRoot, [
      'pr', 'view', String(number), '--repo', `${repoRef.host ?? GITHUB_COM}/${repoRef.owner}/${repoRef.repo}`, '--json',
      'number,title,url,state,isDraft,headRefName,baseRefName,headRefOid,mergeable,mergeStateStatus,reviewDecision,isCrossRepository,maintainerCanModify',
    ])));
    let parsedPr = await readPr();
    // GitHub computes mergeability lazily: the first read after a push often says UNKNOWN. A fresh
    // read (a merge, a manager's check) asks again a bounded number of times instead of stalling.
    for (let attempt = 0; refresh && parsedPr.state === 'OPEN' && mergeabilityUnknown(parsedPr) && attempt < MERGEABILITY_RETRIES; attempt += 1) {
      await delay(mergeabilityRetryMs);
      parsedPr = await readPr();
    }
    const policyKey = `${repoRoot}\0${`${repoRef.host ?? GITHUB_COM}/${repoRef.owner}/${repoRef.repo}`.toLowerCase()}`;
    const [policyOut, requirements, checks] = await Promise.all([
      cachedMergePolicy(`${policyKey}\0policy`, refresh,
        () => gh(repoRoot, ['api', `repos/${repoRef.owner}/${repoRef.repo}`, '--hostname', repoRef.host ?? GITHUB_COM])
          .then((out): { out: string } | { error: unknown } => ({ out })).catch((error: unknown) => ({ error })),
        (answer) => 'out' in answer),
      fetchMergeRequirements(repoRoot, repoRef, parsedPr.baseRefName, policyKey, refresh),
      fetchMergeChecks(repoRoot, repoRef, number),
    ]);
    const exact = parsedPr.number === number && githubReviewPrRef(parsedPr.url)?.url.toLowerCase() === target.toLowerCase();
    const wasQueued = mergeQueueCache.get(key)?.status === 'queued';
    const terminal = parsedPr.state === 'MERGED' || parsedPr.state === 'CLOSED';
    if (wasQueued && !exact) {
      return { available: false, reason: 'GitHub returned a different pull request.' };
    }
    let queued = false;
    if (exact && parsedPr.state === 'OPEN') {
      // Reuse a short-lived miss while GitHub's rule visibility and PR status agree. The
      // periodic recheck also discovers queues configured through classic branch protection.
      // Explicit refresh and checked merge execution always read queue membership live.
      const evidence = refresh || requirements.queueRequired ? undefined : JSON.stringify([
        parsedPr.baseRefName, parsedPr.mergeStateStatus, requirements.readable, requirements.queueRequired, 'out' in policyOut,
      ]);
      const status = await readMergeQueue(repoRoot, target, number, parsedPr.headRefOid, evidence);
      if (wasQueued && status === 'unavailable') {
        return { available: false, reason: 'GitHub could not confirm the pull request’s current merge queue status.' };
      }
      queued = status === 'queued';
    }
    // Queue membership and a terminal PR state are still readable if access to merge methods is
    // lost. An ejected PR can show its new state with merging disabled until policy is readable.
    if ('error' in policyOut && !queued && !wasQueued && !terminal) throw policyOut.error;
    const ladder = (skipReviews: boolean) => normalizeMergeState(
      { ...parsedPr, statusCheckRollup: checks.rollup },
      'out' in policyOut ? JSON.parse(policyOut.out) : {},
      requirements,
      { tier: checks.tier, ...(checks.reason ? { reason: checks.reason } : {}) },
      queued,
      skipReviews,
    );
    const value: ForgePrMergeStateResult = { available: true, mergeState: ladder(false) };
    if (value.mergeState.reviewDecision === 'review-required') withoutReview.set(value.mergeState, ladder(true));
    const closed = value.mergeState.state;
    if (exact && wasQueued && !queued) {
      if (closed !== 'open') mergeQueueCache.delete(key);
      evictGithubProjectCaches(repoRoot);
    }
    if (!abandonedMergeReads.has(token)) mergeStateCache.set(key, { at: Date.now(), value });
    if (closed === 'merged' || closed === 'closed') {
      reportPrClosed(repoRoot, number, closed);
      reportPrObservation(repoRoot, parsedPr.url, { at: new Date().toISOString(), status: closed });
    }
    return value;
  } catch (error) {
    // `whyLine`, not `firstLine`: a reason of "Command failed: gh pr view 353 --json …" is the
    // command echoed back, and reads like an outage. The line after it says what actually went
    // wrong (#969).
    return { available: false, reason: whyLine(error instanceof Error ? error.message : String(error)) };
  }
}

const prHeadCache = new Map<string, { at: number; sha: string | null }>();
const PR_HEAD_CACHE_MS = 30_000;

const routingPrSchema = z.object({
  headRefName: z.string().min(1),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
});

/** The chat's explicit PR lookup does not need the merge panel's checks or branch rules. */
export async function fetchPrRoutingInfo(repoRoot: string, number: number): Promise<{
  headRef?: string; state: 'open' | 'closed' | 'merged';
} | undefined> {
  if (process.env.CEZ_DRY_RUN === '1') {
    return mockGithub().prs.some((pr) => pr.number === number) ? { state: 'open' } : undefined;
  }
  const cached = mergeStateCache.get(`${repoRoot}:${number}`);
  if (cached?.value.available && Date.now() - cached.at < MERGE_CACHE_MS) {
    const { headRef, state } = cached.value.mergeState;
    return { headRef, state };
  }
  const remote = parseRemote((await getRepoInfo(repoRoot))?.remote ?? '');
  if (!remote || !isGithubHost(remote.host)) return undefined;
  try {
    const repo = `${remote.host}/${remote.owner}/${remote.repo}`;
    const result = await gh(repoRoot, ['pr', 'view', String(number), '--repo', repo, '--json', 'headRefName,state'], 5000);
    const pr = routingPrSchema.parse(JSON.parse(result));
    return { headRef: pr.headRefName, state: pr.state === 'OPEN' ? 'open' : pr.state === 'CLOSED' ? 'closed' : 'merged' };
  } catch {
    return undefined;
  }
}

/**
 * A pull request's current head sha, for "is this impact report stale?" (spec
 * 2026-10-22-html-artifacts-and-impact Q10). The merge box's fresh answer when there is one, else
 * one `gh pr view` memoized for 30 s. `null` when GitHub cannot say — never throws.
 */
export async function fetchPrHeadSha(repoRoot: string, number: number): Promise<string | null> {
  const merge = mergeStateCache.get(`${repoRoot}:${number}`);
  if (merge && Date.now() - merge.at < MERGE_CACHE_MS && merge.value.available) return merge.value.mergeState.headSha;
  const key = `${repoRoot}\0${number}`;
  const hit = prHeadCache.get(key);
  if (hit && Date.now() - hit.at < PR_HEAD_CACHE_MS) return hit.sha;
  let sha: string | null;
  try {
    sha = ghPrHeadSchema.parse(JSON.parse(await gh(repoRoot, ['pr', 'view', String(number), '--json', 'headRefOid']))).headRefOid.toLowerCase();
  } catch {
    sha = null;
  }
  prHeadCache.set(key, { at: Date.now(), sha });
  while (prHeadCache.size > 200) prHeadCache.delete(prHeadCache.keys().next().value!);
  return sha;
}

/**
 * The head sha `fetchPrHeadSha` would answer from cache alone — `undefined` when only a `gh` call
 * could tell. For list routes (the project Assets page), which must never shell out per row.
 */
export function peekPrHeadSha(repoRoot: string, number: number): string | null | undefined {
  const merge = mergeStateCache.get(`${repoRoot}:${number}`);
  if (merge && Date.now() - merge.at < MERGE_CACHE_MS && merge.value.available) return merge.value.mergeState.headSha;
  const hit = prHeadCache.get(`${repoRoot}\0${number}`);
  return hit && Date.now() - hit.at < PR_HEAD_CACHE_MS ? hit.sha : undefined;
}

export function evictGithubProjectCaches(repoRoot: string): void {
  forgetBranchPrs(repoRoot);
  const prefix = `${repoRoot}\0`;
  for (const cache of [prHeadCache, listCache, mergeStateCache, commentsCache]) {
    for (const key of cache.keys()) {
      if (key.startsWith(prefix)) cache.delete(key);
    }
  }
}

const ghApiErrorBodySchema = z.object({ message: z.string(), status: z.union([z.string(), z.number()]).optional() });

/**
 * A failed GitHub merge, as the forge reported it (telemetry a2c8474c). The old mapping read
 * Node's `Command failed: gh api …` line — the argv — so every refusal (rules, reviews, method,
 * a moved head) came out as one 502. GitHub's body is on stdout, `gh: <why> (HTTP n)` on stderr.
 */
export function ghMergeFailure(error: unknown): ForgeMergeRefusal {
  const io = (error ?? {}) as { stdout?: unknown; stderr?: unknown; message?: unknown };
  const stdout = typeof io.stdout === 'string' ? io.stdout : '';
  const stderr = ghStderr(error) ?? '';
  let body: z.infer<typeof ghApiErrorBodySchema> | undefined;
  try {
    const parsed = ghApiErrorBodySchema.safeParse(JSON.parse(stdout));
    if (parsed.success) body = parsed.data;
  } catch {
    // not a GitHub error body: gh failed before or without one
  }
  const httpStatus = Number(body?.status ?? stderr.match(/\(HTTP (\d{3})\)/)?.[1] ?? Number.NaN);
  // Never Node's `Command failed: <argv>` preamble: it names the command, not the reason.
  const fallback = whyLine(stderr || (typeof io.message === 'string' ? io.message : ''));
  const said = (body?.message ?? (/^Command failed:|^gh failed$/i.test(fallback) ? '' : fallback))
    .replace(/^gh:\s*/, '')
    .replace(/\s*\(HTTP \d{3}\)\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
  const reason = said ? `: ${said.replace(/[.\s]+$/, '')}.` : '.';
  if (httpStatus === 403) return { merged: false, status: 403, error: `GitHub permission denied${reason}` };
  if (httpStatus === 404) return { merged: false, status: 404, error: 'Pull request or repository not found.' };
  // 409 is GitHub's "head branch was modified"; 405/422 are its precondition refusals.
  if (httpStatus === 409) return { merged: false, status: 409, error: `GitHub refused the merge${reason}`, code: 'stale-head' };
  if (httpStatus === 405 || httpStatus === 422) {
    return { merged: false, status: 409, error: `GitHub refused the merge${reason}`, code: 'github-blocked' };
  }
  return { merged: false, status: 502, error: `GitHub could not complete the merge${reason}` };
}

const mergeConnectionFailure = /^(?:Get|Post) "https:\/\/[^"]+": dial tcp[ :].* (?:i\/o timeout|connection refused|network is unreachable|no such host)/im;
const mergeRateLimited = /^HTTP 429(?:: | \()/m;
const mergeAlreadyQueued = /^(?:GraphQL:\s*|[!⚠]\s+)?(?:(?:this )?pull request(?: (\S+#\d+))? is )?already (?:queued to merge|in (?:the )?merge queue)[.!]?(?: \([\w.]+\))?$/im;

/** A definitive refusal from `gh pr merge`, which uses GraphQL and CLI preflight checks. */
function mergeCliRefusal(error: unknown): ForgeMergeRefusal | undefined {
  const stderr = ghStderr(error) ?? '';
  const headMoved = /head (?:branch|commit) (?:was |has (?:been )?)?(?:modified|changed)|expected head (?:commit|oid|sha)|head commit does not match/i;
  const http = /^HTTP (401|403|404|405|409|422|429)(?:: (.+?))? \(https:\/\/[^\s)]+\)/m.exec(stderr);
  if (http) {
    const status = Number(http[1]);
    const detail = http[2]?.slice(0, 500);
    if (status === 401 || status === 403) return { merged: false, status: 403, error: detail ?? 'GitHub refused access.' };
    if (status === 404) return { merged: false, status: 404, error: detail ?? 'Pull request or repository not found.' };
    if (status === 429) return { merged: false, status: 502, error: detail ?? 'GitHub is rate limiting requests. Try again shortly.' };
    if (detail && headMoved.test(detail)) return { merged: false, status: 409, code: 'stale-head', error: detail };
    return { merged: false, status: 409, code: 'github-blocked', error: detail ?? 'GitHub refused the merge.' };
  }
  const reason = stderr.split('\n').map((line) => line.trim()).find((line) =>
    /(?:^GraphQL: )|(?: is not mergeable: )/i.test(line));
  if (reason) {
    const detail = reason.replace(/^GraphQL:\s*/i, '').replace(/\s*\([\w.]+\)$/, '').slice(0, 500);
    // Transport and internal errors can't tell us whether the mutation ran.
    if (/something went wrong|internal (?:server )?error|(?:temporarily |service )unavailable|timed? out|timeout|try again later|unable to process/i.test(detail)) return undefined;
    if (headMoved.test(detail)) {
      return { merged: false, status: 409, code: 'stale-head', error: detail };
    }
    if (/merge queue/i.test(detail)) {
      return { merged: false, status: 409, code: 'merge-queue', error: detail };
    }
    if (/resource not accessible|permission|not authorized|forbidden/i.test(detail)) {
      return { merged: false, status: 403, error: detail };
    }
    if (/could not resolve to|not found/i.test(detail)) return { merged: false, status: 404, error: detail };
    return { merged: false, status: 409, code: 'github-blocked', error: detail };
  }
  if (mergeConnectionFailure.test(stderr)
    || /^(?:To get started with GitHub CLI, please run:\s+gh auth login|gh: To use GitHub CLI in a GitHub Actions workflow)/m.test(stderr)
    || ['ENOENT', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException | undefined)?.code ?? '')) {
    return ghMergeFailure(error);
  }
  return undefined;
}

/** Blockers a user-approved `--admin` merge may pass: branch rules, never a conflict, a draft, a closed PR or the merge queue. */
const BRANCH_RULE_BLOCKERS = new Set(['reviews', 'checks-failing', 'pending', 'behind', 'rules-unknown', 'checks-unknown', 'unknown']);

const checkNames = (checks: readonly { name: string }[]) =>
  `${checks.slice(0, 3).map((check) => check.name).join(', ')}${checks.length > 3 ? ` and ${checks.length - 3} more` : ''}`;

/** The branch rules a merge is blocked on, in plain words: "review required; check failing: build". */
export function branchRuleReasons(state: ForgePrMergeState): string {
  const parts = branchRuleParts(state);
  return parts.length > 0 ? parts.join('; ') : 'GitHub reports the merge as blocked';
}

function branchRuleParts(state: ForgePrMergeState): string[] {
  const parts: string[] = [];
  if (state.reviewDecision === 'review-required') parts.push('review required');
  if (state.reviewDecision === 'changes-requested') parts.push('changes requested');
  const failing = state.checks.filter((check) => check.state === 'failing');
  if (failing.length > 0) parts.push(`${failing.some((check) => check.required === true) ? 'required check' : 'check'} failing: ${checkNames(failing)}`);
  const pending = state.checks.filter((check) => check.state === 'pending');
  if (pending.length > 0) parts.push(`${pending.some((check) => check.required === true) ? 'required check' : 'check'} pending: ${checkNames(pending)}`);
  if (state.blockers.some((blocker) => blocker.code === 'behind')) parts.push('branch is behind its base');
  return parts;
}

/** Every blocker GitHub reports, in plain words: "Blocked: review required.", "Merge conflict: …". */
export function mergeBlockedReason(state: ForgePrMergeState): string {
  const parts: string[] = [];
  let rules = false;
  for (const blocker of state.blockers) {
    if (blocker.code === 'conflicts') parts.push('Merge conflict: resolve the conflicts before merging.');
    else if (blocker.code === 'draft') parts.push('Draft: mark the pull request ready for review before merging.');
    else if (BRANCH_RULE_BLOCKERS.has(blocker.code)) {
      if (!rules) parts.push(`Blocked: ${branchRuleReasons(state)}.`);
      rules = true;
    } else parts.push(blocker.message);
  }
  return parts.join(' ') || 'The pull request is not eligible to merge.';
}

const NO_BYPASS = 'Your GitHub account cannot bypass branch rules here.';
const PERMISSION_UNKNOWN = 'GitHub could not confirm whether your account may bypass branch rules. Try again.';

/**
 * `gh pr merge` refusals that are branch rules, and the rule each names (undefined: unnamed policy).
 * Only these retry with `--admin`; anything else ("Base branch was modified", a conflict) is final (#2763).
 */
const RULE_REFUSALS: ReadonlyArray<readonly [RegExp, string | undefined]> = [
  [/base branch policy prohibits the merge/i, undefined],
  [/approving reviews?|reviews? (?:is |are )?required|review required|changes (?:were )?requested/i, 'review required'],
  [/required status checks?|status checks? (?:is |are )?(?:expected|failing|pending|required)/i, 'required checks'],
  [/verified signatures|signed commits|required signatures/i, 'signed commits'],
  [/conversations? (?:must be |to be )?resolved|unresolved (?:review )?(?:conversations?|threads?)/i, 'resolved conversations'],
  [/linear history/i, 'linear history'],
  [/required deployments?|deployments? (?:must|to) succeed/i, 'required deployments'],
  [/(?:must be|not) up[- ]to[- ]date|out[- ]of[- ]date with the base|branch is behind/i, 'branch is behind its base'],
  [/repository rule violations?/i, 'repository rules'],
  [/protected branch (?:rules?|hook)/i, undefined],
];
const NEVER_BYPASSED = /conflict|cannot be cleanly created|\bdraft\b|merge queue|is closed|was modified|head (?:branch|commit) (?:was |has (?:been )?)?(?:modified|changed)/i;

/** The rules a refusal names, `[]` for an unnamed policy, or `undefined` when it is not a branch-rule refusal. */
export function ruleRefusalNames(text: string): string[] | undefined {
  if (NEVER_BYPASSED.test(text)) return undefined;
  const hits = RULE_REFUSALS.filter(([pattern]) => pattern.test(text));
  if (hits.length === 0) return undefined;
  return [...new Set(hits.flatMap(([, name]) => (name ? [name] : [])))];
}

/** A review-blocked merge state's ladder without the review rung (`fetchPrMergeState`), for the `--admin` bypass. */
const withoutReview = new WeakMap<ForgePrMergeState, ForgePrMergeState>();

/** Why a review-blocked PR must still not be merged with `--admin`, which would bypass everything else too. */
function bypassHold(state: ForgePrMergeState): string | undefined {
  const rest = withoutReview.get(state);
  if (!rest) return 'GitHub could not confirm every other merge requirement.';
  if (!rest.canMerge) return rest.blockers[0]?.message ?? 'GitHub could not confirm every other merge requirement.';
  // Only per-check rows prove every required check reported; a rolled-up summary does not.
  if (rest.checksTier !== 'detailed') return 'GitHub could not read every check on this pull request.';
  // A repository with no CI has nothing proving the change works: never bypass a review there.
  if (!rest.checks.some((check) => check.state === 'passing')) return 'No check has passed on this pull request.';
  return undefined;
}

/** Ruleset rules an `--admin` merge past a missing review may pass: the review itself, and rules cezar already checked or that never concern a merge. */
const BYPASS_SAFE_RULES = new Set(['pull_request', 'required_status_checks', 'deletion', 'non_fast_forward', 'creation']);

const bypassProtectionSchema = z.object({
  required_signatures: z.object({ enabled: z.boolean() }).nullish(),
  required_conversation_resolution: z.object({ enabled: z.boolean() }).nullish(),
  required_linear_history: z.object({ enabled: z.boolean() }).nullish(),
  lock_branch: z.object({ enabled: z.boolean() }).nullish(),
});

/**
 * `--admin` bypasses every branch rule, not just the review, and the eligibility ladder reads only
 * reviews, checks and the merge queue. Any other rule on the base branch (signed commits, resolved
 * conversations, deployments, a locked branch…) refuses the bypass, as does a read that fails.
 */
async function readBranchRules(repoRoot: string, repoRef: GithubRepoRef, base: string) {
  const repo = `repos/${repoRef.owner}/${repoRef.repo}`;
  const pinnedHost = ['--hostname', repoRef.host ?? GITHUB_COM];
  const [protection, rules] = await Promise.all([
    gh(repoRoot, ['api', `${repo}/branches/${encodeURIComponent(base)}/protection`, ...pinnedHost], 10_000)
      .then((out) => bypassProtectionSchema.parse(JSON.parse(out)))
      .catch((err: unknown) => {
        if (protectionAbsent(err)) return {} as z.infer<typeof bypassProtectionSchema>;
        throw err;
      }),
    gh(repoRoot, ['api', `${repo}/rules/branches/${encodeURIComponent(base)}?per_page=100`, ...pinnedHost], 10_000)
      .then((out) => rulesetRulesSchema.parse(JSON.parse(out))),
  ]);
  return { protection, rules };
}

async function unmetBypassRules(repoRoot: string, repoRef: GithubRepoRef, base: string, method: ForgeMergeMethod): Promise<string | undefined> {
  const refuse = (what: string) => `The base branch requires ${what}, which a review bypass would skip.`;
  try {
    const { protection, rules } = await readBranchRules(repoRoot, repoRef, base);
    if (protection.required_signatures?.enabled) return refuse('signed commits');
    if (protection.required_conversation_resolution?.enabled) return refuse('resolved conversations');
    if (protection.lock_branch?.enabled) return 'The base branch is locked.';
    if (protection.required_linear_history?.enabled && method === 'merge') return refuse('linear history');
    if (rules.length >= 100) return 'GitHub could not confirm every branch rule.';
    for (const rule of rules.filter((candidate) => candidate.type === 'pull_request')) {
      const params = rule.parameters ?? {};
      if (params.required_review_thread_resolution === true) return refuse('resolved conversations');
      const methods = params.allowed_merge_methods;
      if (methods !== undefined && methods !== null && (!Array.isArray(methods) || !methods.includes(method))) return `The base branch’s rules do not allow a ${method} merge.`;
    }
    const other = rules.find((rule) => !BYPASS_SAFE_RULES.has(rule.type) && !(rule.type === 'required_linear_history' && method !== 'merge'));
    return other ? refuse(`the “${other.type.replaceAll('_', ' ')}” rule`) : undefined;
  } catch {
    return 'GitHub could not confirm every branch rule.';
  }
}

const adminMergeSchema = z.object({
  data: z.object({ repository: z.object({ pullRequest: z.object({ viewerCanMergeAsAdmin: z.boolean() }).nullable() }).nullable() }),
});

/** GitHub's own answer to "may this user bypass branch protection here" (admin or a bypass allowance). False on any doubt. */
async function viewerCanMergeAsAdmin(repoRoot: string, repoRef: GithubRepoRef | null, number: number): Promise<boolean> {
  return (await adminPermission(repoRoot, repoRef, number)) === 'yes';
}

/** The same answer, telling "no" from a lookup that failed (network, GraphQL), which the user can retry. */
async function adminPermission(repoRoot: string, repoRef: GithubRepoRef | null, number: number): Promise<'yes' | 'no' | 'unknown'> {
  if (!repoRef) return 'no';
  let out: string;
  try {
    out = await gh(repoRoot, [
      'api', 'graphql', '--hostname', repoRef.host ?? GITHUB_COM,
      '-f', 'query=query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$number){viewerCanMergeAsAdmin}}}',
      '-f', `owner=${repoRef.owner}`, '-f', `repo=${repoRef.repo}`, '-F', `number=${number}`,
    ], 10_000);
  } catch {
    return 'unknown';
  }
  const parsed = adminMergeSchema.safeParse((() => { try { return JSON.parse(out); } catch { return undefined; } })());
  // A GraphQL error answers with no pull request: that is a failed lookup, not a "no".
  const answer = parsed.success ? parsed.data.data.repository?.pullRequest?.viewerCanMergeAsAdmin : undefined;
  return answer === undefined || answer === null ? 'unknown' : answer ? 'yes' : 'no';
}

const compareSchema = z.object({ status: z.string(), ahead_by: z.number().int().nonnegative() });

/**
 * A merge card's "new commits": a count only for a plain fast-forward. After a rebase `ahead_by` also
 * counts the base's commits, so a diverged (or rewound) branch reads as rewritten instead.
 */
async function countCommitsSince(repoRoot: string, repoRef: GithubRepoRef, from: string, to: string): Promise<{ newCommits: number } | { rewritten: true } | undefined> {
  try {
    const out = await gh(repoRoot, ['api', `repos/${repoRef.owner}/${repoRef.repo}/compare/${from}...${to}`, '--hostname', repoRef.host ?? GITHUB_COM]);
    const compare = compareSchema.parse(JSON.parse(out));
    if (compare.status === 'ahead') return { newCommits: compare.ahead_by };
    return compare.status === 'diverged' || compare.status === 'behind' ? { rewritten: true } : undefined;
  } catch {
    return undefined;
  }
}

async function mergePullRequest(
  repoRoot: string,
  repoRef: GithubRepoRef | null,
  number: number,
  input: ForgeMergeInput,
  stillApproved: () => boolean = () => true,
  mergeLiveInTrial = false,
): Promise<ForgeMergeResult> {
  const key = `${repoRoot}:${number}`;
  if (mergeInflight.has(key)) return { merged: false, status: 409, error: 'A merge is already in progress.', code: 'concurrent' };
  mergeInflight.add(key);
  try {
    if (!repoRef) return { merged: false, status: 404, error: 'GitHub repository not found.' };
    const dryRun = process.env.CEZ_DRY_RUN === '1' && !mergeLiveInTrial;
    const target = githubReviewPrRef(`https://${repoRef.host ?? GITHUB_COM}/${repoRef.owner}/${repoRef.repo}/pull/${number}`);
    const matchesUrl = (url: string) => !!target && githubReviewPrRef(url)?.url.toLowerCase() === target.url.toLowerCase();
    if (!target || (!dryRun && input.url !== undefined && !matchesUrl(input.url))) {
      return { merged: false, status: 409, error: 'This approval is for a different pull request.' };
    }

    const directory = join(repoRoot, '.ai', 'cezar', 'runs', '.forge-merges');
    const path = join(directory, createHash('sha256').update(target.url.toLowerCase()).digest('hex'));
    const approval = { head: input.expectedHeadSha, method: input.method };
    const readback = async () => {
      try {
        const out = await gh(repoRoot, ['pr', 'view', target.url, '--json', 'number,url,state,headRefOid,mergeCommit']);
        const pr = mergeReadbackSchema.parse(JSON.parse(out));
        if (pr.number === number && matchesUrl(pr.url)) return pr;
      } catch {
        // A failed readback cannot establish the result of a write.
      }
    };
    const alreadyMerged = (mergeCommitSha?: string): ForgeMergeResult => {
      evictGithubProjectCaches(repoRoot);
      return { outcome: 'already-merged', merged: true, number, url: target.url, ...(mergeCommitSha ? { mergeCommitSha } : {}) };
    };
    const queued = (): ForgeMergeResult => {
      evictGithubProjectCaches(repoRoot);
      return { outcome: 'queued', merged: false, number, url: target.url };
    };
    const ambiguous = (detail?: string): ForgeMergeResult => ({
      merged: false, status: 409, code: 'merge-unconfirmed',
      error: ['GitHub has not confirmed the earlier merge. Check the pull request on GitHub and try again shortly if it is still open.', detail].filter(Boolean).join(' '),
    });
    const releaseClaim = () => rm(path, { force: true });
    const closed = async (): Promise<ForgeMergeResult> => {
      await releaseClaim();
      return { merged: false, status: 409, error: 'The pull request is closed.' };
    };
    const observed = async (
      pr: Awaited<ReturnType<typeof readback>>,
      method?: ForgeMergeMethod,
    ): Promise<ForgeMergeResult | undefined> => {
      if (pr?.state === 'MERGED') {
        // A read alone cannot attribute a merge to this attempt or prove its method.
        if (!method || pr.headRefOid !== approval.head || !pr.mergeCommit) return alreadyMerged(pr.mergeCommit?.oid);
        evictGithubProjectCaches(repoRoot);
        return { outcome: 'merged', merged: true, number, url: target.url, method, mergeCommitSha: pr.mergeCommit.oid };
      }
      if (pr?.state === 'CLOSED') return closed();
      if (pr && await readMergeQueue(repoRoot, target.url, number, pr.headRefOid) === 'queued') {
        await releaseClaim();
        return queued();
      }
    };

    /** `forced`: GitHub refused on branch rules (the ones it named) and the user may bypass them: retry with `--admin`. */
    const perform = async (retries = 0, forced?: string[]): Promise<ForgeMergeResult> => {
      if (!dryRun) {
        const claimed = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
          return undefined;
        });
        if (claimed !== undefined) {
          let previous: z.infer<typeof mergeClaimSchema>;
          try {
            previous = mergeClaimSchema.parse(JSON.parse(claimed));
          } catch {
            return ambiguous();
          }
          const graceElapsed = Date.now() - (await stat(path)).mtimeMs >= MERGE_CLAIM_GRACE_MS;
          const pr = await readback();
          if (!pr) return ambiguous();
          const settled = await observed(pr);
          if (settled) return settled;
          // Wait for a fresh read taken after the grace before reusing the same head.
          // A different head immediately makes the earlier expected-head write obsolete.
          if (pr.headRefOid === previous.head && !graceElapsed) return ambiguous();
          await releaseClaim();
        }
      }
      const fresh = await fetchPrMergeState(repoRoot, repoRef, number, true, mergeLiveInTrial);
      if (!fresh.available) return { merged: false, status: 502, error: fresh.reason };
      const current = fresh.mergeState;
      if (!dryRun && (current.number !== number || !matchesUrl(current.url))) {
        return { merged: false, status: 409, error: 'GitHub returned a different pull request.' };
      }
      if (current.state === 'merged') return alreadyMerged();
      if (current.eligibility === 'queued') return queued();
      if (current.headSha !== input.expectedHeadSha) {
        // The user approved this merge: new commits are a warning on the card, never a block. The head
        // just read is pinned instead, so nothing pushed after this read merges unseen.
        if (input.userApproved !== true) {
          return { merged: false, status: 409, error: 'The pull request head changed. Review the new commits before merging.', code: 'stale-head', current };
        }
        approval.head = current.headSha;
      }
      if (!current.methods.includes(input.method)) {
        return { merged: false, status: 409, error: 'That merge method is no longer enabled.', code: 'disabled-method', current };
      }
      // Only a missing required review is bypassed, and only when GitHub says this user may.
      const reviewBlocked = !current.canMerge && input.admin === true && current.reviewDecision === 'review-required'
        && current.blockers.length === 1 && current.blockers[0]?.code === 'reviews';
      const held = reviewBlocked ? bypassHold(current) ?? await unmetBypassRules(repoRoot, repoRef, current.baseRef, input.method) : undefined;
      const autoBypass = reviewBlocked && !held && await viewerCanMergeAsAdmin(repoRoot, repoRef, number);
      // The user approved this merge: branch rules alone never stop it, gh runs and GitHub decides (#2760).
      const ruleBlocked = current.blockers.length > 0 && current.blockers.every(({ code }) => BRANCH_RULE_BLOCKERS.has(code));
      const userMay = input.userApproved === true && !current.canMerge && ruleBlocked;
      // A forced retry checks the fresh state again: a queue, a draft or a closed PR is never bypassed (#2763).
      // A fresh read that says mergeable merges plainly: nothing is bypassed, nothing reported as such (#2763).
      const forcedOk = forced !== undefined && input.userApproved === true && !current.canMerge && ruleBlocked;
      const bypass = autoBypass || forcedOk;
      if (!current.canMerge && !bypass && !userMay) {
        const error = reviewBlocked
          ? held ?? 'A required review is missing and your GitHub account cannot bypass it.'
          : input.userApproved === true ? mergeBlockedReason(current) : current.blockers[0]?.message ?? 'The pull request is not eligible to merge.';
        return { merged: false, status: 409, error, code: current.blockers.find(({ code }) => code === 'merge-queue')?.code ?? current.eligibility, current };
      }
      if (dryRun) {
        // A dry run never asks GitHub: the mock user may bypass what the mock state blocks.
        evictGithubProjectCaches(repoRoot);
        const rules = autoBypass ? 'review required' : userMay || forcedOk ? branchRuleReasons(current) : undefined;
        return { outcome: 'merged', merged: true, number, url: current.url, method: input.method, mergeCommitSha: 'abcdef0123456789abcdef0123456789abcdef01', ...(rules ? { bypassed: true as const, bypassedRules: rules } : {}) };
      }
      let bypassedRules: string | undefined;
      if (autoBypass) bypassedRules = 'review required';
      else if (forcedOk && forced) {
        // Only rules GitHub reported unmet: the read state and the refusal's own words, never merely configured ones.
        const read = branchRuleParts(current);
        // GitHub's generic words add nothing once the read names the same rule ("check failing: build").
        const said = forced.filter((name) => !(name === 'required checks' && read.some((part) => /check/.test(part)))
          && !(name === 'review required' && read.some((part) => /review|changes requested/.test(part))));
        const names = [...new Set([...read, ...said])];
        bypassedRules = names.length > 0 ? names.join('; ') : 'branch rules GitHub did not name';
      }
      const temp = `${path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, JSON.stringify(approval), { flag: 'wx', mode: 0o600, flush: true });
        await link(temp, path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return ambiguous();
        throw error;
      } finally {
        await rm(temp, { force: true }).catch(() => undefined);
      }
      let dispatchedMethod: ForgeMergeMethod | undefined;
      try {
        const { stderr } = await runGh(repoRoot, ['pr', 'merge', target.url, `--${input.method}`, '--match-head-commit', approval.head, ...(bypass ? ['--admin'] : [])], 15_000, stillApproved);
        // gh can exit zero without sending the selected merge (an already merged PR or a queue race).
        if (!/was already merged|merge strategy for .* is set by the merge queue/i.test(stderr)) dispatchedMethod = input.method;
      } catch (error) {
        if (error instanceof Error && error.message === 'Merge approval expired.') {
          await releaseClaim();
          return { merged: false, status: 409, error: error.message };
        }
        const stderr = ghStderr(error) ?? '';
        const queueNotice = mergeAlreadyQueued.exec(stderr);
        const alreadyQueued = queueNotice && (!queueNotice[1]
          || queueNotice[1].toLowerCase() === `${repoRef.owner}/${repoRef.repo}#${number}`.toLowerCase());
        // Confirm the queue notice by readback like any dispatch with an uncertain result.
        const refusal = alreadyQueued ? undefined : mergeCliRefusal(error);
        if (refusal) {
          await releaseClaim();
          if (retries < 2 && (mergeConnectionFailure.test(stderr) || mergeRateLimited.test(stderr))) {
            await delay(500 * 2 ** retries);
            return perform(retries + 1, forced);
          }
          // Refused on a known branch rule: retry once as admin when GitHub says the user may bypass it.
          const ruleNames = input.userApproved === true && !bypass && forced === undefined && refusal.code === 'github-blocked' ? ruleRefusalNames(refusal.error) : undefined;
          if (ruleNames) {
            const permission = await adminPermission(repoRoot, repoRef, number);
            if (permission === 'yes') return perform(retries, ruleNames);
            const said = userMay ? mergeBlockedReason(current) : `GitHub refused the merge: ${refusal.error.replace(/[.\s]+$/, '')}.`;
            return permission === 'unknown'
              ? { ...refusal, code: 'permission-unknown', error: `${said} ${PERMISSION_UNKNOWN}`, current }
              : { ...refusal, error: `${said} ${NO_BYPASS}`, current };
          }
          return refusal;
        }
        const pr = await readback();
        const settled = await observed(pr);
        if (settled) return settled;
        if (pr?.state === 'OPEN' && pr.headRefOid !== approval.head) {
          await releaseClaim();
          return { merged: false, status: 409, code: 'stale-head', error: 'The pull request head changed. Review the new commits before merging.' };
        }
        return ambiguous(ghStderr(error) && ghMergeFailure(error).error);
      }
      const result = await observed(await readback(), dispatchedMethod) ?? ambiguous();
      return bypass && result.merged && result.outcome === 'merged' ? { ...result, bypassed: true, ...(bypassedRules ? { bypassedRules } : {}) } : result;
    };
    return dryRun ? await perform() : await withLifecycleFileLock(`${path}.lock`, perform, { wait: false });
  } catch (error) {
    if (error instanceof LifecycleConflictError) return { merged: false, status: 409, error: 'A merge is already in progress.', code: 'concurrent' };
    return ghMergeFailure(error);
  } finally {
    mergeInflight.delete(key);
  }
}

/** owner/repo parsed out of the origin remote — feeds `viewUrl`. */
export interface GithubRepoRef {
  host?: string;
  owner: string;
  repo: string;
}

const GH_PR_STATES: Record<string, ForgePrStatus['state']> = {
  MERGED: 'merged',
  CLOSED: 'closed',
};

export function createGithubDriver(repoRoot: string, repoRef: GithubRepoRef | null, mergeLiveInTrial = false): ForgeDriver {
  rememberHost(repoRoot, repoRef?.host && repoRef.host !== GITHUB_COM ? repoRef.host : null);
  return {
    kind: 'github',

    recentCreated: (kind, sinceDate) => recentGithubCreated(repoRoot, repoRef, kind, sinceDate),

    detect: () => detectGithub(repoRoot),
    detectCached: () => detectGithubCached(repoRoot),

    listIssues: async (opts) => (await fetchGithub(repoRoot, opts?.refresh, opts?.limit)).issues,

    listPRs: async (opts) => (await fetchGithub(repoRoot, opts?.refresh, opts?.limit)).prs,

    // The open-only list tier's escape hatch (#730) — this is the only path that can reach a
    // closed or merged item.
    searchItems: (kind, query, opts) => searchGithubItems(repoRoot, kind, query, opts?.limit),

    prDiff: (number, opts) => fetchGithubPrDiff(repoRoot, number, opts?.refresh),

    createPR: (input) => createDraftPr(input),

    // Null covers everything from "no PR yet" to "gh missing" — the callers
    // (Create PR → View PR flip) treat all of it as "nothing to link".
    prStatus: async (branch) => {
      if (process.env.CEZ_DRY_RUN === '1') return null;
      try {
        const out = await gh(repoRoot, ['pr', 'view', branch, '--json', 'number,url,state,isDraft,statusCheckRollup']);
        const pr = ghPrViewSchema.parse(JSON.parse(out));
        return {
          number: pr.number,
          url: pr.url,
          state: GH_PR_STATES[pr.state.toUpperCase()] ?? 'open',
          isDraft: pr.isDraft,
          checks: rollupToChecks(pr.statusCheckRollup) ?? null,
        };
      } catch {
        return null;
      }
    },

    prMergeState: (number, opts) => fetchPrMergeState(repoRoot, repoRef, number, opts?.refresh, mergeLiveInTrial),

    commitsSince: (from, to) => (repoRef ? countCommitsSince(repoRoot, repoRef, from, to) : Promise.resolve(undefined)),

    mergePR: (number, input, stillApproved) => mergePullRequest(repoRoot, repoRef, number, input, stillApproved, mergeLiveInTrial),

    viewUrl: (kind: ForgeRefKind, ref: string | number): string | null => {
      if (!repoRef) return null;
      const base = `https://${repoRef.host ?? GITHUB_COM}/${repoRef.owner}/${repoRef.repo}`;
      // Branch names may contain '/' — encode per segment, keep the slashes.
      const path = String(ref).split('/').map(encodeURIComponent).join('/');
      switch (kind) {
        case 'repo':
          return base;
        case 'issue':
          return `${base}/issues/${path}`;
        case 'pr':
          return `${base}/pull/${path}`;
        case 'branch':
          return `${base}/tree/${path}`;
        case 'commit':
          return `${base}/commit/${path}`;
      }
    },
  };
}


const ghCreatedSchema = z.object({
  number: z.number().int().positive(), title: z.string(), created_at: z.iso.datetime(),
  html_url: z.url().refine((url) => /^https?:\/\//.test(url)),
});

/** Search's explicit created ordering includes subsequently closed issues and merged PRs.
 * No user query reaches this operation; every qualifier is validated before building argv. */
async function recentGithubCreated(
  root: string, ref: GithubRepoRef | null, kind: 'issue' | 'pr', sinceDate: string,
): Promise<ForgeRecentCreatedData> {
  if (!ref || !/^[a-zA-Z0-9.-]+$/.test(ref.host ?? GITHUB_COM) ||
      !/^[a-zA-Z0-9_.-]+$/.test(ref.owner) || !/^[a-zA-Z0-9_.-]+$/.test(ref.repo) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(sinceDate) || !Number.isFinite(Date.parse(sinceDate))) {
    return { available: false, reason: 'GitHub repository or creation date is invalid', items: [] };
  }
  if (process.env.CEZ_DRY_RUN === '1') {
    return { available: true, truncated: false, items: [{
      number: kind === 'issue' ? 101 : 102,
      title: kind === 'issue' ? 'Dashboard example issue' : 'Dashboard example pull request',
      createdAt: new Date().toISOString(),
      url: `https://${ref.host ?? GITHUB_COM}/${ref.owner}/${ref.repo}/${kind === 'issue' ? 'issues' : 'pull'}/${kind === 'issue' ? 101 : 102}`,
    }] };
  }
  try {
    const output = await gh(root, [
      'api', '--hostname', ref.host ?? GITHUB_COM, '--method', 'GET', 'search/issues',
      '-f', `q=repo:${ref.owner}/${ref.repo} is:${kind} created:>=${sinceDate}`,
      '-f', 'sort=created', '-f', 'order=desc', '-f', 'per_page=30',
    ]);
    const parsed = z.object({ items: z.array(ghCreatedSchema), incomplete_results: z.boolean().optional() }).parse(JSON.parse(output));
    const items = parsed.items.slice(0, 30).map((item) => ({
      number: item.number, title: item.title, createdAt: item.created_at, url: item.html_url,
    }));
    return { available: true, items, truncated: parsed.items.length >= 30 || parsed.incomplete_results === true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { available: false, items: [], reason: /ENOENT/.test(message)
      ? 'gh CLI not found — install it and run `gh auth login`' : firstLine(message) };
  }
}
