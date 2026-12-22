import { z } from 'zod';

import { runnerSchema } from './health.ts';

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

// ---- Run and Edit with agent (design 2026-12-21 scripts-run-improve) ---------------------------

const scriptShaSchema = z.string().regex(/^[0-9a-f]{7,64}$/);

/** `POST /routine-scripts/run`: run a stored script now, as its routine would, and start nothing. */
export const routineScriptRunInputSchema = z.object({
  path: routineScriptPathSchema,
  /** Run an older version without restoring it. */
  sha: scriptShaSchema.optional(),
  /** Run an unsaved draft (Edit's Test run, or an agent's change). */
  content: z.string().max(200_000).optional(),
  /** The routine to run it as; absent: the only routine that runs it, else none. */
  automationId: z.string().min(1).max(200).optional(),
  /** The Edit with agent task whose change this run tests. */
  taskId: z.string().min(1).max(100).optional(),
}).refine((input) => !(input.sha && input.content !== undefined), { message: 'Run a version or a draft, not both.' });
export type RoutineScriptRunInput = z.infer<typeof routineScriptRunInputSchema>;

/** What a finished run printed and what the routine would do with it (the prepare Try it's answer). */
export const routineScriptRunResultSchema = z.object({
  verdict: z.enum(['work', 'nothing', 'failed']),
  agentStarts: z.boolean(),
  exitCode: z.number(),
  timedOut: z.boolean(),
  durationMs: z.number(),
  stdout: z.string(),
  stderr: z.string(),
  summary: z.string().optional(),
});

/** One test run, kept (the newest 5 per script) in `~/.cezar/script-runs/`, outputs capped and redacted. */
export const routineScriptRunSchema = z.object({
  id: z.string(),
  path: z.string(),
  sha: z.string().optional(),
  draft: z.boolean(),
  taskId: z.string().optional(),
  automationId: z.string().optional(),
  automationName: z.string().optional(),
  /** It ran as the routine's gate (its prepare), so the verdict says whether the agent would start. */
  gate: z.boolean(),
  command: z.string(),
  cwd: z.string(),
  timeoutSec: z.number(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  status: z.enum(['running', 'done', 'stopped', 'error']),
  error: z.string().optional(),
  result: routineScriptRunResultSchema.optional(),
});
export type RoutineScriptRun = z.infer<typeof routineScriptRunSchema>;

export const routineScriptRunStartResponseSchema = z.object({ runId: z.string() });
export const routineScriptRunsResponseSchema = z.object({ runs: z.array(routineScriptRunSchema) });
export type RoutineScriptRunsResponse = z.infer<typeof routineScriptRunsResponseSchema>;
export const routineScriptRunStopResponseSchema = z.object({ ok: z.boolean() });

/** An Edit with agent task's agent: runner, account and, optionally, model. */
export const routineScriptAgentSchema = z.object({
  runner: runnerSchema,
  agentProfile: z.string().min(1).max(64).optional(),
  model: z.string().min(1).max(200).optional(),
});
export type RoutineScriptAgent = z.infer<typeof routineScriptAgentSchema>;

/** `POST /routine-scripts/improve`: an ordinary cezar task that changes a copy of the script. */
export const routineScriptImproveInputSchema = z.object({
  path: routineScriptPathSchema,
  request: z.string().trim().min(1).max(4_000),
  automationId: z.string().min(1).max(200).optional(),
  /** Change it further: start from this earlier task's draft, which is set aside. */
  fromTaskId: z.string().min(1).max(100).optional(),
  /** The agent the user picked; omitted, the task is routed like a workspace task. */
  agent: routineScriptAgentSchema.optional(),
});
export type RoutineScriptImproveInput = z.infer<typeof routineScriptImproveInputSchema>;
export const routineScriptImproveResponseSchema = z.object({ taskId: z.string() });
export const routineScriptSwitchAgentResponseSchema = z.object({ summary: z.string() });
/** `GET /routine-scripts/agents`: what Automatic would pick now, and the accounts out of limits. */
export const routineScriptAgentChoicesResponseSchema = z.object({
  automatic: z.object({ runner: runnerSchema, agentProfile: z.string(), label: z.string(), model: z.string().optional() }).optional(),
  limits: z.array(z.object({ runner: runnerSchema, agentProfile: z.string(), until: z.string() })),
});
export type RoutineScriptAgentChoices = z.infer<typeof routineScriptAgentChoicesResponseSchema>;

/** An Edit with agent round that is still open: working, waiting on you, or a change to review. */
export const routineScriptImprovementSchema = z.object({
  taskId: z.string(),
  path: z.string(),
  request: z.string(),
  createdAt: z.string(),
  /** `ready`: a change waits for Keep or Discard; `unchanged`: the task ended without one. */
  status: z.enum(['working', 'waiting', 'ready', 'unchanged', 'failed']),
  taskStatus: z.string().optional(),
  /** The script the change started from. */
  base: z.string(),
  draft: z.string().optional(),
  /** The draft's sha256, sent back by Keep. */
  draftSha256: z.string().optional(),
  /** The task's last words, when it ended. */
  summary: z.string().optional(),
  /** The agent the task runs on. */
  agent: routineScriptAgentSchema.optional(),
  /** Set while the task waits for its account's usage limit to reset. */
  limitResetsAt: z.string().optional(),
  /** Set while the task waits to retry after a passing provider failure (not a limit). */
  retryAt: z.string().optional(),
});
export type RoutineScriptImprovement = z.infer<typeof routineScriptImprovementSchema>;
export const routineScriptImprovementsResponseSchema = z.object({ improvements: z.array(routineScriptImprovementSchema) });
export type RoutineScriptImprovementsResponse = z.infer<typeof routineScriptImprovementsResponseSchema>;
/** Keep commits exactly the draft the user reviewed: `draftSha256` is that draft's hash. */
export const routineScriptKeepInputSchema = z.object({
  message: z.string().trim().max(200).optional(),
  draftSha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export const routineScriptKeepResponseSchema = z.object({ ok: z.literal(true), sha: z.string().optional() });
export const routineScriptDiscardResponseSchema = z.object({ ok: z.literal(true) });

/** Where an Edit with agent task writes its version of the script, inside its worktree. */
export const ROUTINE_SCRIPT_DRAFT_DIR = '.cezar-script';
