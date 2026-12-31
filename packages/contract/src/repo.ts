import { z } from 'zod';
import { repoInfoSchema } from './health.ts';

/**
 * The repo / git family of `/api/v1` — the Repo view, the structured diff shapes the Changes and
 * Files tabs read, and the worktree-retention panel.
 *
 * `RepoInfo` is NOT redeclared here: health already owns it (`./health.ts`), and the Repo view
 * serves the very same record.
 */

/** One `git status --porcelain` row. */
export const statusEntrySchema = z.object({
  status: z.string(),
  path: z.string(),
});
export type StatusEntry = z.infer<typeof statusEntrySchema>;

/** One `git log` row; `when` is git's relative `%cr` ("3 hours ago"), not a timestamp. */
export const logEntrySchema = z.object({
  hash: z.string(),
  subject: z.string(),
  author: z.string(),
  when: z.string(),
});
export type LogEntry = z.infer<typeof logEntrySchema>;

export const repoBranchDetailsSchema = z.object({
  local: z.boolean(),
  remote: z.boolean(),
  /** Tip committer time in Unix seconds; the local tip wins for a combined local/origin row. */
  updatedAt: z.number().int().nullable(),
});
export type RepoBranchDetails = z.infer<typeof repoBranchDetailsSchema>;

/**
 * `GET /api/v1/repo` — the Repo view's one read.
 *
 * A union, and deliberately so: the handler answers a DIFFERENT object when the project root is
 * not a repository (`server.ts:3481`) than when it is (`server.ts:3494`), and the empty branch's
 * `[]` literals make its arrays `never[]` in the route type. Modelling this as the flat
 * `{ info: RepoInfo | null; status: StatusEntry[]; … }` the hand-written DTO used would be WIDER
 * than the route — the parity guard rejects it. Both members still parse the real wire bytes
 * (an empty array satisfies `z.array(z.never())`), so nothing is lost at runtime; it is the
 * compile-time shape that is oddly precise. See the report note on `server.ts:3481`.
 */
export const repoResponseSchema = z.union([
  z.object({
    info: z.null(),
    status: z.array(z.never()),
    log: z.array(z.never()),
    branches: z.array(z.never()),
    checkedOutElsewhere: z.record(z.string(), z.never()),
    baseBranch: z.null(),
  }),
  z.object({
    info: repoInfoSchema,
    status: z.array(statusEntrySchema),
    log: z.array(logEntrySchema),
    branches: z.array(z.string()),
    /** Optional for older servers; keys use the same deduplicated names as `branches`. */
    branchDetails: z.record(z.string(), repoBranchDetailsSchema).optional(),
    /** Branch → path of the OTHER worktree that has it checked out; git refuses to switch to these. */
    checkedOutElsewhere: z.record(z.string(), z.string()),
    baseBranch: z.string().nullable(),
  }),
]);
export type RepoResponse = z.infer<typeof repoResponseSchema>;

/** `POST /api/v1/repo/branch` — switch to an existing branch, or create one and switch. Every
 *  predictable git failure (invalid name, unknown `from`, dirty-tree conflict) is a 409. */
export const repoBranchResponseSchema = z.object({
  branch: z.string(),
  created: z.boolean(),
});
export type RepoBranchResponse = z.infer<typeof repoBranchResponseSchema>;

/** One local branch against its upstream; counts are `null` without one, `gone` when the
 *  upstream was deleted on the remote. */
export const branchTrackingSchema = z.object({
  name: z.string(),
  upstream: z.string().nullable(),
  ahead: z.number().nullable(),
  behind: z.number().nullable(),
  gone: z.boolean(),
});
export type BranchTracking = z.infer<typeof branchTrackingSchema>;

/**
 * `GET /api/v1/repo/sync` — the main checkout against its remote, Source-Control style: the
 * current branch's upstream and ↑ahead ↓behind, the outgoing commits (on HEAD, not on the
 * upstream) and the incoming ones (on the upstream, not on HEAD), and every local branch's
 * tracking. Offline: read from remote-tracking refs as last fetched (`lastFetchedAt`).
 */
export const repoSyncSchema = z.object({
  /** `null` on a detached HEAD. */
  branch: z.string().nullable(),
  upstream: z.string().nullable(),
  ahead: z.number().nullable(),
  behind: z.number().nullable(),
  /** Short hashes of the commits `git push` would send. */
  outgoing: z.array(z.string()),
  incoming: z.array(logEntrySchema),
  /** The remote a branch without an upstream would be pushed to; `null` with no remote. */
  pushRemote: z.string().nullable(),
  /** ISO time of the last fetch (`FETCH_HEAD`), `null` when this clone never fetched. */
  lastFetchedAt: z.string().nullable(),
  branches: z.array(branchTrackingSchema),
});
export type RepoSync = z.infer<typeof repoSyncSchema>;

/** `POST /api/v1/repo/{fetch,pull,push,sync}` — what happened, plus the fresh status. Every
 *  predictable git failure (no upstream, non-fast-forward, auth) is a 409 `{ error }`. */
export const repoSyncActionResponseSchema = z.object({
  message: z.string(),
  sync: repoSyncSchema,
});
export type RepoSyncActionResponse = z.infer<typeof repoSyncActionResponseSchema>;

/** The aggregate line counts every structured-diff payload carries. Module-local: the runs family
 *  carries its own `DiffStat` of the same shape, and two `export`s of one name would collide when
 *  `contract/index.ts` re-exports both files. */
const diffStatSchema = z.object({
  adds: z.number(),
  dels: z.number(),
  files: z.number(),
});

/** One changed file of a structured diff (`/runs/:id/changes`, `/repo/changes`, the commit
 *  routes). Assignable to the diff facade's `DiffFileChange` by construction. */
export const changedFileSchema = z.object({
  path: z.string(),
  /** Rename/copy source — present only when `status` is renamed/copied. */
  oldPath: z.string().optional(),
  status: z.enum(['added', 'modified', 'deleted', 'renamed', 'copied']),
  adds: z.number(),
  dels: z.number(),
  /** Binary per numstat — there is no text patch to render. */
  binary: z.boolean(),
  /** True when the path is one the raw-bytes route serves as an `<img>` (#365) — present only
   *  when true, so old clients that never read it stay correct. */
  image: z.boolean().optional(),
  /** This file's unified-diff section; possibly `… (patch truncated)`, possibly empty. */
  patch: z.string(),
});
export type ChangedFile = z.infer<typeof changedFileSchema>;

/** `GET /api/v1/runs/:id/changes` and `GET /api/v1/repo/changes` — the structured diff.
 *  409 (+ reason) when the run's backing directory is unavailable or git itself refuses; never HTML. */
export const changesPayloadSchema = z.object({
  files: z.array(changedFileSchema),
  stat: diffStatSchema,
  /** Additive context for review tasks whose worktree HEAD no longer matches their own branch. */
  repointedHead: z.object({ headBranch: z.string(), taskBranch: z.string() }).optional(),
  /** The diff's anchor commit as a full sha — the `rev` an image's old side is fetched at. */
  baseSha: z.string().optional(),
  /** The task's worktree was reclaimed: these are its kept branch's committed changes. */
  fromBranch: z.string().optional(),
});
export type ChangesPayload = z.infer<typeof changesPayloadSchema>;

/** `GET /api/v1/repo/commit/:sha?structured=1` (and `/runs/:id/commit/:sha`) — one commit's
 *  metadata plus the same `{files, stat}` shape the /changes routes serve. A merge commit
 *  honestly answers zero files. The bare (unstructured) route keeps its legacy text shape. */
export const repoCommitPayloadSchema = z.object({
  sha: z.string(),
  subject: z.string(),
  author: z.string(),
  /** Relative time ("3 hours ago") — same `%cr` format as the /api/v1/repo log. */
  when: z.string(),
  files: z.array(changedFileSchema),
  stat: diffStatSchema,
});
export type RepoCommitPayload = z.infer<typeof repoCommitPayloadSchema>;

/** One row of a `GET /api/v1/runs/:id/files` directory listing. */
export const worktreeDirEntrySchema = z.object({
  name: z.string(),
  type: z.enum(['dir', 'file']),
  size: z.number().optional(),
});
export type WorktreeDirEntry = z.infer<typeof worktreeDirEntrySchema>;

/**
 * `GET /api/v1/runs/:id/files?path=` — a directory listing or one file (size-capped, binary
 * flagged). `content` is absent exactly when `binary` or `tooLarge`.
 *
 * A discriminated union on `type`. Both handlers now build their literal with `as const`; without
 * it the property widened to `string` during Hono's route-type inference and the route lost the
 * discriminant, so a consumer narrowing on `entry.type === 'dir'` was left with `never`.
 */
export const repoFileEntrySchema = z.object({
  type: z.literal('file'),
  path: z.string(),
  size: z.number(),
  binary: z.boolean(),
  tooLarge: z.boolean(),
  content: z.string().optional(),
});
export type RepoFileEntry = z.infer<typeof repoFileEntrySchema>;

/**
 * A run's worktree file adds the editing fields (spec 2026-07-20-worktree-file-editing, #530),
 * which `/repo/files` — the user's real checkout, read-only — never sends: `hash` is the sha-256 of
 * the file's BYTES (the `baseHash` a save must echo; absent when `binary` or `tooLarge`),
 * `editable` says whether a save would be accepted, `editableReason` why not.
 */
export const runFileEntrySchema = repoFileEntrySchema.extend({
  hash: z.string().optional(),
  editable: z.boolean(),
  editableReason: z.string().optional(),
});

export const worktreeEntrySchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('dir'),
    path: z.string(),
    entries: z.array(worktreeDirEntrySchema),
  }),
  runFileEntrySchema,
]);
export type WorktreeEntry = z.infer<typeof worktreeEntrySchema>;

/** `PUT /api/v1/runs/:id/files?path=` — overwrite one existing text file in the run's worktree. */
export const putRunFileBodySchema = z.object({
  content: z.string(),
  /** The `hash` the editor was seeded from; a mismatch is a 409 (stale base). Required. */
  baseHash: z.string().min(1),
});
export type PutRunFileBody = z.infer<typeof putRunFileBodySchema>;

/** The new version token, so the editor keeps going without a refetch. */
export const putRunFileResponseSchema = z.object({
  path: z.string(),
  size: z.number(),
  hash: z.string(),
});
export type PutRunFileResponse = z.infer<typeof putRunFileResponseSchema>;

/**
 * `GET /api/v1/p/:projectId/repo/tree` — the project repository's whole path index in one bounded
 * response (spec `.ai/specs/2026-10-05-repo-file-browser.md`, #1279), from
 * `git ls-files -z --cached --others --exclude-standard`.
 *
 * A FLAT array rather than nested JSON, deliberately: it is smaller on the wire, the cockpit
 * already owns a flat-paths-to-tree builder, and the Files tab's filter is a client-side pass over
 * exactly this array — which is why search needs no endpoint of its own.
 *
 * `truncated` is REQUIRED, not optional: a client that silently ignored it would present a
 * partial repository as the whole one. 409 (+ reason) outside a repository or when `ls-files` fails.
 */
export const repoTreeSchema = z.object({
  /** Repo-relative POSIX paths, sorted; tracked plus untracked-but-not-ignored. */
  paths: z.array(z.string()),
  /** True when the repository has more paths than the server's cap; `paths` is the first cap. */
  truncated: z.boolean(),
});
export type RepoTree = z.infer<typeof repoTreeSchema>;

/**
 * `GET /api/v1/p/:projectId/repo/files` — the request shape, and the single source for it: the
 * route validates through this as query MIDDLEWARE, so a missing or empty `path` and a `raw` other
 * than `0`/`1` are 400s before the handler runs.
 *
 * Deliberately NOT shared with `GET /runs/:id/files`: that route's query has always accepted any
 * `raw` value and a `path` of `''` (the worktree root listing), and narrowing it here would be a
 * wire change nobody asked for. Every indexed path is a file, so this route has no root listing to
 * serve and can afford the stricter shape — including rejecting a REPEATED key (hono hands those to
 * the validator as an array), which the older route had to keep collapsing to the first value.
 */
export const repoFileQuerySchema = z.object({
  path: z.string().min(1),
  raw: z.enum(['0', '1']).optional(),
});
export type RepoFileQuery = z.infer<typeof repoFileQuerySchema>;

/**
 * The lifecycle states a task can be in. Declared here (module-local, not exported) only because
 * `GET /api/v1/worktrees` echoes a run's `status` verbatim and the runs family's own contract
 * module does not exist yet — replace with that module's `runStatusSchema` when it lands.
 */
const worktreeRunStatusSchema = z.enum([
  'queued',
  'running',
  'waiting',
  'review',
  'done',
  'failed',
  'cancelled',
]);

/** One materialized task worktree in the management panel (#483). `sizeBytes` is null when `du`
 *  is unavailable (Windows / missing). `reclaimable` = not active, has a directory, not yet
 *  reclaimed, not pinned and not in use — what archive, the disk guard and `cez worktrees reclaim`
 *  may take. */
export const worktreeInfoSchema = z.object({
  runId: z.string(),
  title: z.string(),
  status: worktreeRunStatusSchema,
  branch: z.string().nullable(),
  sizeBytes: z.number().nullable(),
  finishedAt: z.string().nullable(),
  /** Latest of the run's record stamps and its event log's mtime — age retention's clock. */
  lastActivityAt: z.string(),
  reclaimable: z.boolean(),
  /** Present when a running cezar or node process uses this worktree: why it is protected from
   *  retention and explicit removal. Gone again once nothing runs from it. */
  inUse: z.string().optional(),
});
export type WorktreeInfo = z.infer<typeof worktreeInfoSchema>;

/** `GET /api/v1/worktrees` (#483): the worktrees on disk, their total size (null when any
 *  degraded), the current keep-limit (0 = unlimited) and age limit in days (0 = off). */
export const worktreesResponseSchema = z.object({
  worktrees: z.array(worktreeInfoSchema),
  totalBytes: z.number().nullable(),
  keep: z.number(),
  idleDays: z.number(),
  /** Present while a null `sizeBytes` is still being measured; absent once every size is known
   *  or cannot be (no `du`, a failed one), so the panel knows when to stop polling. */
  sizesPending: z.literal(true).optional(),
});
export type WorktreesResponse = z.infer<typeof worktreesResponseSchema>;

/** `POST /api/v1/worktrees/reclaim` body. Empty = the configured retention (count + age).
 *  `olderThanDays` reclaims every reclaimable tree idle that long; `allInactive` every reclaimable
 *  tree; `runIds` exactly those; `dryRun` reports what would go without touching anything. */
export const reclaimWorktreesInputSchema = z.object({
  olderThanDays: z.number().min(0).max(3650).optional(),
  allInactive: z.boolean().optional(),
  runIds: z.array(z.string().min(1)).max(1000).optional(),
  dryRun: z.boolean().optional(),
}).passthrough();
export type ReclaimWorktreesInput = z.infer<typeof reclaimWorktreesInputSchema>;

/** `POST /api/v1/worktrees/reclaim` (#483): the run ids whose directory was reclaimed (or, on a
 *  dry run, would be). */
export const reclaimWorktreesResponseSchema = z.object({
  reclaimed: z.array(z.string()),
  dryRun: z.boolean().optional(),
});
export type ReclaimWorktreesResponse = z.infer<typeof reclaimWorktreesResponseSchema>;

/** `POST /api/v1/worktrees/prune` (`cez worktrees prune`): `git worktree prune`, then the run ids
 *  whose orphan directory under `.ai/cezar/worktrees/` (no task record) was removed. No body. */
export const pruneWorktreesResponseSchema = z.object({
  removed: z.array(z.string()),
});
export type PruneWorktreesResponse = z.infer<typeof pruneWorktreesResponseSchema>;

/** `POST /api/v1/runs/archived/delete-expired` body: archived tasks older than `olderThanDays`
 *  (default: the configured lifetime) are deleted; `dryRun` reports without deleting. */
export const deleteExpiredArchivedInputSchema = z.object({
  olderThanDays: z.number().min(0).max(36500).optional(),
  dryRun: z.boolean().optional(),
});
export type DeleteExpiredArchivedInput = z.infer<typeof deleteExpiredArchivedInputSchema>;

/** Its answer: the tasks deleted (or that would be), the branches kept and why, and the tasks
 *  left in place and why. */
export const deleteExpiredArchivedResponseSchema = z.object({
  deleted: z.array(z.string()),
  keptBranches: z.array(z.object({ runId: z.string(), branch: z.string(), reason: z.string() })),
  skipped: z.array(z.object({ runId: z.string(), reason: z.string() })),
  days: z.number(),
  dryRun: z.boolean(),
});
export type DeleteExpiredArchivedResponse = z.infer<typeof deleteExpiredArchivedResponseSchema>;
