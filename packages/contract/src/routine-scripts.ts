import { z } from 'zod';

/**
 * Routine scripts store: the scripts routines run live in `~/.cezar/scripts/<project>/`, one local
 * git repository with every change, its author and, optionally, a remote it pushes to. A routine
 * names its script as `$CEZ_SCRIPTS_DIR/<project>/<file>`, so nothing points into a checkout or a
 * task worktree that a reset or a cleanup can remove.
 */

/** The variable a routine's command uses to name its stored script. */
export const ROUTINE_SCRIPTS_ENV = 'CEZ_SCRIPTS_DIR';

/** A store path: `<project>/<file>` or `tests/<file>`, no `..`, no hidden parts. */
export const routineScriptPathSchema = z.string().min(3).max(300)
  .regex(/^(?!\.)(?!.*\/\.)(?!.*\.\.)[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/, 'a script path is <project>/<file>');

/** The command that runs a stored script. */
export function routineScriptCommand(path: string): string {
  return `bash "$${ROUTINE_SCRIPTS_ENV}/${path}"`;
}

/** Store paths a command names through `$CEZ_SCRIPTS_DIR`. */
export function routineScriptRefs(command: string): string[] {
  const found = new Set<string>();
  for (const match of command.matchAll(/\$\{?CEZ_SCRIPTS_DIR\}?\/([A-Za-z0-9._\/-]+)/g)) {
    // Trim trailing dots and slashes by hand: a `[.\/]+$` regex is quadratic on a long run of dots.
    let end = match[1]!.length;
    while (end > 0 && (match[1]![end - 1] === '.' || match[1]![end - 1] === '/')) end -= 1;
    const path = match[1]!.slice(0, end);
    if (routineScriptPathSchema.safeParse(path).success) found.add(path);
  }
  return [...found];
}

/** Who made a change, as shown in its history. */
export const routineScriptAuthorSchema = z.object({
  kind: z.enum(['you', 'manager', 'task', 'cli', 'cezar']),
  label: z.string().max(200),
});
export type RoutineScriptAuthor = z.infer<typeof routineScriptAuthorSchema>;

export const routineScriptCommitSchema = z.object({
  sha: z.string(),
  at: z.string(),
  message: z.string(),
  author: routineScriptAuthorSchema,
  files: z.array(z.string()),
});
export type RoutineScriptCommit = z.infer<typeof routineScriptCommitSchema>;

export const routineScriptGitSchema = z.object({
  /** A remote URL or a local folder the store pushes to. */
  kind: z.enum(['remote', 'local']),
  target: z.string(),
  branch: z.string(),
  autoPush: z.boolean(),
  ahead: z.number().int(),
  behind: z.number().int(),
  /** Paths changed in commits the remote does not have yet. */
  unpushed: z.array(z.string()),
  lastPush: z.object({ ok: z.boolean(), at: z.string(), error: z.string().optional() }).optional(),
  lastFetch: z.object({ ok: z.boolean(), at: z.string(), error: z.string().optional() }).optional(),
});
export type RoutineScriptGit = z.infer<typeof routineScriptGitSchema>;

export const routineScriptRoutineSchema = z.object({
  id: z.string(),
  name: z.string(),
  enabled: z.boolean(),
});

/** Where a routine's script lives now. `project` paths sit in a checkout or a task worktree. */
export const routineScriptRefSchema = z.object({
  kind: z.enum(['store', 'project']),
  path: z.string(),
  exists: z.boolean(),
  /** For a `project` path: inside a task worktree, which a cleanup removes. */
  inWorktree: z.boolean().optional(),
  /** For a `project` path that only works where it is (it reaches above its folder): why, with file and line. */
  notMoved: z.string().optional(),
});
export type RoutineScriptRef = z.infer<typeof routineScriptRefSchema>;

export const routineScriptFileSchema = z.object({
  path: z.string(),
  size: z.number().int(),
  lastCommit: routineScriptCommitSchema.optional(),
  routines: z.array(routineScriptRoutineSchema),
});
export type RoutineScriptFile = z.infer<typeof routineScriptFileSchema>;

/** `GET /routine-scripts`: this project's stored scripts, every routine's script and the git state. */
export const routineScriptsResponseSchema = z.object({
  dir: z.string(),
  project: z.string(),
  commits: z.number().int(),
  files: z.array(routineScriptFileSchema),
  routines: z.array(routineScriptRoutineSchema.extend({
    refs: z.array(routineScriptRefSchema),
    /** The files belonging to the prepare action, before any task step. */
    prepareRefs: z.array(routineScriptRefSchema).optional(),
  })),
  git: routineScriptGitSchema.optional(),
});
export type RoutineScriptsResponse = z.infer<typeof routineScriptsResponseSchema>;

export const routineScriptHistoryResponseSchema = z.object({ commits: z.array(routineScriptCommitSchema) });
export type RoutineScriptHistoryResponse = z.infer<typeof routineScriptHistoryResponseSchema>;

export const routineScriptFileResponseSchema = z.object({
  path: z.string(),
  content: z.string(),
  sha: z.string().optional(),
  /** The content one commit earlier, for a diff. */
  previous: z.string().optional(),
});
export type RoutineScriptFileResponse = z.infer<typeof routineScriptFileResponseSchema>;

export const routineScriptWriteInputSchema = z.object({
  path: routineScriptPathSchema,
  content: z.string().max(200_000),
  message: z.string().trim().max(200).optional(),
});
export type RoutineScriptWriteInput = z.infer<typeof routineScriptWriteInputSchema>;
/** `sha` is absent when the content did not change. */
export const routineScriptWriteResponseSchema = z.object({ ok: z.literal(true), sha: z.string().optional() });
export const routineScriptRestoreResponseSchema = z.object({ ok: z.literal(true), revision: z.number().int() });
export const routineScriptDetachResponseSchema = z.object({ ok: z.literal(true) });

/** A copy of a missing script found on a task branch, in a task worktree, or in history. */
export const routineScriptCopySchema = z.object({
  id: z.string(),
  source: z.enum(['worktree', 'branch', 'history']),
  /** The branch, the worktree's task id, or the commit. */
  ref: z.string(),
  at: z.string().optional(),
  sha256: z.string(),
  size: z.number().int(),
  content: z.string(),
});
export type RoutineScriptCopy = z.infer<typeof routineScriptCopySchema>;

export const routineScriptCopiesResponseSchema = z.object({ path: z.string(), copies: z.array(routineScriptCopySchema) });
export type RoutineScriptCopiesResponse = z.infer<typeof routineScriptCopiesResponseSchema>;

export const routineScriptRestoreInputSchema = z.object({ copyId: z.string().min(1).max(500) });
export const routineScriptMigrateInputSchema = z.object({ ids: z.array(z.string().min(1).max(200)).min(1).max(200) });
export const routineScriptMigrateResponseSchema = z.object({
  moved: z.array(z.object({ id: z.string(), paths: z.array(z.string()) })),
  failed: z.array(z.object({ id: z.string(), error: z.string() })),
});
export type RoutineScriptMigrateResponse = z.infer<typeof routineScriptMigrateResponseSchema>;

export const routineScriptGitAttachInputSchema = z.object({
  kind: z.enum(['remote', 'local']),
  target: z.string().trim().min(1).max(1_000),
  branch: z.string().trim().regex(/^[A-Za-z0-9._\/-]{1,100}$/).optional(),
  autoPush: z.boolean().optional(),
});
export type RoutineScriptGitAttachInput = z.infer<typeof routineScriptGitAttachInputSchema>;
export const routineScriptGitSettingsInputSchema = z.object({ autoPush: z.boolean() });
export const routineScriptGitResultSchema = z.object({ ok: z.boolean(), error: z.string().optional(), git: routineScriptGitSchema.optional() });
export type RoutineScriptGitResult = z.infer<typeof routineScriptGitResultSchema>;
