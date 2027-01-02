import { z } from 'zod';

/**
 * Run artifacts (spec `.ai/specs/2026-10-22-html-artifacts-and-impact.md`): the files an agent
 * writes into `.ai/cezar/artifacts/<runId>/` for the user to see in the task's Assets view.
 */

export const runArtifactKindSchema = z.enum(['html', 'markdown', 'image', 'json', 'other']);
export type RunArtifactKind = z.infer<typeof runArtifactKindSchema>;

export const runArtifactSchema = z.object({
  /** File name, `<folder>/<file>` one level down — also the URL path under `GET /runs/:id/artifacts/`. */
  name: z.string(),
  kind: runArtifactKindSchema,
  /** HTML `<title>` (first 8 KB) or the first `# ` heading. */
  title: z.string().optional(),
  size: z.number().int(),
  /** mtime, ISO-8601. */
  updatedAt: z.string(),
});
export type RunArtifact = z.infer<typeof runArtifactSchema>;

/**
 * One kept revision under `.versions/<version>/` (spec R4): a successful impact render archives
 * the report and the model it came from. The highest `version` is the one served without `?v=`.
 */
export const runArtifactVersionSchema = z.object({
  version: z.number().int().positive(),
  /** When the revision was cut, ISO-8601. */
  updatedAt: z.string(),
  /** The file names `?v=<version>` can serve. */
  files: z.array(z.string()),
});
export type RunArtifactVersion = z.infer<typeof runArtifactVersionSchema>;

/**
 * `GET /runs/:id/artifacts`. `truncated`: the directory held more than the 64-file cap.
 * `versions` (oldest first) only when at least one revision was kept.
 */
export const runArtifactsResponseSchema = z.object({
  artifacts: z.array(runArtifactSchema),
  truncated: z.boolean(),
  versions: z.array(runArtifactVersionSchema).optional(),
});
export type RunArtifactsResponse = z.infer<typeof runArtifactsResponseSchema>;

/** One path segment of an artifact: a file name, or the folder it sits in. */
export const ARTIFACT_NAME_RE = /^[A-Za-z0-9._-]{1,128}$/;
/** A folder segment never starts with a dot: `..` and `.versions` are not addressable folders. */
const ARTIFACT_DIR_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;
/** A listed artifact's name: a file at the top, or `<folder>/<file>` one level down. */
export const ARTIFACT_PATH_RE = /^(?:[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}\/)?[A-Za-z0-9._-]{1,128}$/;
const artifactRunId = z.string().min(1).max(128).regex(/^[A-Za-z0-9._-]+$/);
/** `:name` may carry an encoded `/` (`dir%2Ffile`), which is how the cockpit addresses a nested file. */
export const artifactNameParamSchema = z.object({
  id: artifactRunId,
  name: z.string().regex(ARTIFACT_PATH_RE),
});
export type ArtifactNameParam = z.infer<typeof artifactNameParamSchema>;
/** `GET /runs/:id/artifacts/:dir/:name`: where a page's relative `<img src="dir/x.png">` lands. */
export const artifactNestedParamSchema = z.object({
  id: artifactRunId,
  dir: z.string().regex(ARTIFACT_DIR_RE),
  name: z.string().regex(ARTIFACT_NAME_RE),
});
export type ArtifactNestedParam = z.infer<typeof artifactNestedParamSchema>;

/**
 * `GET /runs/:id/artifacts/:name?v=<n>` — serve kept revision `n` (spec R4), same headers.
 * `picker=1` appends the Design Mode picker to an HTML artifact (other kinds are unchanged).
 * `parent` is the cockpit's own loopback origin, honoured only for a request that came through
 * the phone relay, whose server-side URL cannot name the phone's page (`artifactPickerOrigins`).
 */
export const artifactFileQuerySchema = z.object({
  v: z.string().regex(/^[1-9][0-9]{0,5}$/).optional(),
  picker: z.literal('1').optional(),
  parent: z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/).optional(),
  /** An element id: an HTML page scrolls to it and outlines it (a question card's View). */
  focus: z.string().regex(/^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/).optional(),
});
export type ArtifactFileQuery = z.infer<typeof artifactFileQuerySchema>;

/**
 * The `artifacts` SSE frame, on `/api/v1/events` and `/api/v1/workspace/events` (where `project`
 * is stamped). Sent when a run's listing changed; carries the whole listing, so a client replaces
 * its cached `GET /runs/:id/artifacts` answer rather than merging.
 */
export const runArtifactsEventSchema = runArtifactsResponseSchema.extend({
  type: z.literal('artifacts'),
  runId: z.string(),
  project: z.string().optional(),
});
export type RunArtifactsEvent = z.infer<typeof runArtifactsEventSchema>;

/** What an impact run assessed (spec Q10, Phase 2). Pinned so the cockpit can call it stale. */
export const runSubjectSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pr'), number: z.number().int().positive(), headSha: z.string() }),
  z.object({ kind: z.literal('spec'), path: z.string(), blobSha: z.string() }),
]);
export type RunSubject = z.infer<typeof runSubjectSchema>;

/**
 * One of the two messages an Assets frame may post to the cockpit (spec R4, "Ask and correct"): a
 * reference to a report element, which only becomes a removable chip in the docked composer.
 * `label` is unbounded here on purpose — the cockpit caps it at 200 chars rather than dropping
 * the whole reference over a long title.
 */
export const artifactRefMessageSchema = z.object({
  type: z.literal('cezar.artifact.ref'),
  ref: z.string().min(1).max(128),
  label: z.string(),
});
export type ArtifactRefMessage = z.infer<typeof artifactRefMessageSchema>;

export const artifactStepStatusSchema = z.enum(['done', 'failed', 'blocked', 'skipped']);
export type ArtifactStepStatus = z.infer<typeof artifactStepStatusSchema>;

/** No spaces, quotes or newlines, so an id is inert wherever it is printed. */
const artifactStepIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);

/**
 * The other message an Assets frame may post: the user reported a step of a plan page. The cockpit
 * holds it, latest per plan + step, until the user clicks "Send to task". `status: null` withdraws
 * a held update (the user unticked the step). `note` is unbounded here for `label`'s reason: the
 * cockpit caps it rather than dropping the whole update. `at` is when the user clicked, ISO 8601
 * with an offset; an unusable one reads as absent and the cockpit uses the time of receipt.
 */
export const artifactStepMessageSchema = z.object({
  type: z.literal('cezar.artifact.step'),
  plan: artifactStepIdSchema,
  step: artifactStepIdSchema,
  status: artifactStepStatusSchema.nullable(),
  note: z.string().optional(),
  at: z.string().max(40).pipe(z.iso.datetime({ offset: true })).optional().catch(undefined),
});
export type ArtifactStepMessage = z.infer<typeof artifactStepMessageSchema>;
