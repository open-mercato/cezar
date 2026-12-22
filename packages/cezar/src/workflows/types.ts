import { z } from 'zod';
import { stepSecretsSchema } from '@open-mercato/cezar-contract';
import { AGENT_TIMEOUT_MAX_MS, RUNNER_IDS } from '../core/agent-runner.ts';
import { workflowGraphSchema } from './graph.ts';

/**
 * A workflow is an ordered list of steps. Two step kinds:
 *  - `agent` — one claude CLI run (prompt + optional skill + model + tools);
 *  - `check` — a shell command; exit 0 passes, non-zero can loop back to an
 *    earlier step via `onFail` (bounded by `max`).
 *
 * `{{task}}` in a prompt is replaced with the user's task text. When a check
 * loops back, the failing output is appended to the retried agent's prompt.
 *
 * `onFail.retryOn` narrows the loop to the exit codes that mean *the work is
 * wrong*. Omitted, any non-zero code loops back — right for `npm test`, which
 * exits 1 whether a test failed or the runner could not start, and wrong for
 * every richer check. An agentic browser check is the worked example: `e2e`
 * exits 1 on a failed test or a reported defect, but 2 on a config/credential
 * error, 3 on an engine or model-provider failure and 4 on an internal error —
 * none of which the coding agent can fix, and each of which would otherwise
 * spend a full agent attempt (and its tokens) per retry on a cause that is not
 * in the diff. `retryOn: [1]` loops on the verdict and fails the run on the
 * infrastructure, naming the code.
 */
export const workflowStepSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().optional(),
    /** Time limit in ms, on either kind of step; the per-kind bounds are refined below.
     *  - agent step (#880): a window without any output; `0` disables it, at most 24 h. Wins over
     *    the repo's `agentTimeoutMs`, which wins over the runner's built-in 30 minutes. The final
     *    interactive step has no time limit at all (the idle timer rules), so it ignores this.
     *  - check step (#1182): kill the check's whole process tree and fail the step after this long
     *    (default 30 min). Capped at the largest delay `setTimeout` honours; above it Node fires
     *    after 1 ms. */
    timeoutMs: z.number().int().min(0).max(2_147_483_647).optional(),
    // agent step
    prompt: z.string().optional(),
    skill: z.string().optional(),
    /** More skills the same agent step loads, after `skill`. */
    skills: z.array(z.string().trim().min(1)).min(1).max(10).optional(),
    model: z.string().optional(),
    /** Per-step Codex reasoning level; values are discovered from the selected model. */
    reasoningEffort: z.string().trim().min(1).max(64).optional(),
    /** Per-step agent backend override (falls back to the task / config default).
     *
     *  Deliberately NOT widened to the legacy `claude-cli` the way the run store's
     *  `runner`/`backend` were (#547). This enum validates two things a user AUTHORS —
     *  workflow YAML, and the inline chain on `POST /runs` — so the selectable set is the
     *  right one, and rejecting `claude-cli` here is a loud load-time error rather than
     *  data loss. It also gates the persisted `workflowDef` (`runs/store.ts`), but nothing
     *  has ever been able to write the legacy id THERE either, because this same enum was
     *  the only way in: there is no legacy shape to keep parseable. */
    runner: z.enum(RUNNER_IDS).optional(),
    allowedTools: z.array(z.string()).optional(),
    bashAllowlist: z.array(z.string()).optional(),
    // check step
    command: z.string().optional(),
    onFail: z
      .object({
        retry: z.string().min(1),
        max: z.number().int().positive().default(2),
        /** Exit codes that loop back. Omitted (or empty — same thing, so a GUI that
         *  serializes "no selection" as `[]` doesn't accidentally mean "never retry"):
         *  any non-zero code does, which is what every workflow written before this
         *  field expects. `0` is rejected rather than ignored: a check that exits 0
         *  passed and never reaches the loop, so listing it is a misreading of the
         *  field, and a load-time error says so where a silent no-op would not. */
        retryOn: z.array(z.number().int().positive()).optional(),
      })
      .optional(),
    /** Check steps only (spec 2026-10-10-project-secrets-vault-options): which project or
     *  workspace secrets reach this command, by name, each optionally renamed with `as`.
     *  Omitted means every secret whose audiences include `checks`. Refused on an agent step at
     *  load time — the one place YAML could try to route a secret to a backend. */
    secrets: stepSecretsSchema.optional(),
  })
  .refine((s) => Boolean(s.command) !== Boolean(s.prompt ?? s.skill ?? s.skills), {
    message: 'a step is either an agent step (prompt/skill) or a check step (command), not both',
  })
  .refine((s) => !s.command || s.timeoutMs !== 0, {
    message: 'timeoutMs on a check step must be positive (0, no limit, is for agent steps only)',
  })
  .refine((s) => Boolean(s.command) || (s.timeoutMs ?? 0) <= AGENT_TIMEOUT_MAX_MS, {
    message: 'timeoutMs on an agent step is at most 24 h (86400000)',
  })
  .refine((s) => !s.secrets || Boolean(s.command), {
    message: 'secrets: is for check steps only — an agent step never receives a secret',
  });

/**
 * A workflow file names either full `steps` or the portable `skills` shorthand
 * (spec 012 — what the builder exports): an ordered list of skill names, each
 * becoming one agent step that applies that skill to `{{task}}`.
 */
export const workflowFileSchema = z
  .object({
    name: z.string().min(1),
    description: z.string().optional(),
    steps: z.array(workflowStepSchema).min(1).optional(),
    skills: z.array(z.string().trim().min(1)).min(1).optional(),
  })
  .refine((d) => Boolean(d.steps) !== Boolean(d.skills), {
    message: 'a workflow lists either "steps" or "skills", not both',
  });

export type WorkflowStepDef = z.infer<typeof workflowStepSchema>;
export type WorkflowDoc = z.infer<typeof workflowFileSchema>;

/**
 * A resolved workflow: a catalog entry, or the ad-hoc "(planned)" chain a task
 * was started with. A SCHEMA and not an interface because `RunStore` persists
 * one of these on the run record (`workflowDef`) and has to parse it back —
 * `src/server/contract-parity.workflows.test.ts` is what keeps this shape and
 * the contract's `workflowDefSchema` from drifting.
 */
export const workflowDefSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  steps: z.array(workflowStepSchema),
  /** A `version: 2` graph workflow (spec 2026-09-30-workflow-node-editor). When present the
   *  executor walks the graph; `steps` is then derived from its agent/check nodes
   *  (`graphToSteps`) so every step-reading path keeps working. Absent on v1 workflows. */
  graph: workflowGraphSchema.optional(),
  source: z.enum(['built-in', 'file']),
  path: z.string().optional(),
});

export type WorkflowDef = z.infer<typeof workflowDefSchema>;

/** `skills: [a, b]` → agent steps, one per skill, each running `{{task}}`. */
export function skillsToSteps(skills: string[]): WorkflowStepDef[] {
  const used = new Set<string>();
  return skills.map((skill) => {
    let id = skill;
    for (let n = 2; used.has(id); n++) id = `${skill}-${n}`;
    used.add(id);
    return { id, name: skill, skill, prompt: '{{task}}' };
  });
}

/** Resolve the steps/skills XOR into plain steps. */
export function normalizeWorkflowDoc(doc: WorkflowDoc): {
  name: string;
  description?: string;
  steps: WorkflowStepDef[];
} {
  return {
    name: doc.name,
    ...(doc.description ? { description: doc.description } : {}),
    steps: doc.steps ?? skillsToSteps(doc.skills ?? []),
  };
}

/**
 * The inverse of `skillsToSteps`: when every step is a plain "apply this
 * skill to the task" agent step, return the skill list — the workflow can be
 * written in the portable compact form. Anything richer (checks, custom
 * prompts, per-step models/tools, loops) returns null.
 */
export function skillStackOf(steps: WorkflowStepDef[]): string[] | null {
  const skills: string[] = [];
  for (const s of steps) {
    if (stepKind(s) !== 'agent' || !s.skill || s.skills?.length) return null;
    if (s.prompt !== undefined && s.prompt !== '{{task}}') return null;
    if (s.name !== undefined && s.name !== s.skill) return null;
    if (s.model || s.reasoningEffort || s.runner || s.allowedTools || s.bashAllowlist || s.timeoutMs !== undefined || s.onFail) return null;
    skills.push(s.skill);
  }
  return skills.length ? skills : null;
}

export function stepKind(step: WorkflowStepDef): 'agent' | 'check' {
  return step.command ? 'check' : 'agent';
}

/**
 * Does this failing exit code buy the agent another attempt? With no `retryOn`
 * list — every workflow written before the field, and every one that doesn't
 * care — any failure does, unchanged. With one, only the codes it names: an
 * agentic check reports "your change is wrong" and "I could not run" as
 * different codes, and only the first is worth re-running an agent step for.
 * Called for a check that already FAILED, so `0` never reaches it.
 */
export function retryableExit(retryOn: number[] | undefined, exitCode: number): boolean {
  if (!retryOn?.length) return true;
  return retryOn.includes(exitCode);
}

/**
 * A guard note prepended to an agent step's prompt when the workflow chains
 * 2+ AGENT steps (#410): every step gets the SAME `input.task` text and shares
 * one run-level handoff journal, so a later step's fresh session can read an
 * earlier step's own "done" signal (its final report, its handoff Resume
 * notes) and — with nothing in its prompt saying otherwise — conclude the
 * OVERALL task is already achieved. Since only the chain's last step honors
 * `CEZ:DONE` as an early-completion signal (`run.ts`'s `interactive` gate),
 * this silently skipped exactly the last selected skill: it ended its first
 * turn with the marker instead of doing its own step's work.
 *
 * `index` is the position in `steps`; both the gate and the "step N of M"
 * numbering count agent steps only. Check steps are shell commands, not
 * sessions the model reasons about, so a workflow with one agent step and any
 * number of checks around it (the README's `implement` + `verify` shape) is
 * not a chain and gets no note — that single-step case stays byte-for-byte
 * unchanged. Returns undefined for check steps.
 */
export function chainStepNote(steps: WorkflowStepDef[], index: number): string | undefined {
  const step = steps[index];
  if (!step || stepKind(step) !== 'agent') return undefined;
  const total = steps.filter((s) => stepKind(s) === 'agent').length;
  if (total <= 1) return undefined;
  const position = steps.slice(0, index).filter((s) => stepKind(s) === 'agent').length + 1;
  // `name` first: it is what the author called the step and what the GUI rail
  // shows. A `skill` is only ever a support for the step's goal, so naming it
  // as the goal would displace the task text the note sits above.
  const label = step.name ? `"${step.name}"` : step.skill ? `the "${step.skill}" skill` : 'this step';
  const sentences = [
    `This run is a chain of ${total} agent steps; you are running step ${position} of ${total}.`,
    `Your job in THIS step is ${label} — do its work in full.`,
  ];
  // Only steps that HAVE a predecessor; on step 1 the premise would be false.
  if (position > 1) {
    sentences.push(
      `An earlier step in this same run may already have reported its own work done (in its ` +
        `report, or in this run's handoff file); that does not mean step ${position}'s work is done.`,
    );
  }
  sentences.push(
    `Only end this turn with CEZ:DONE once step ${position}'s own goal is achieved, not just the run's overall task.`,
  );
  return sentences.join(' ');
}

/**
 * Structural checks beyond the per-step schema: ids must be unique and every
 * `onFail.retry` must reference an *earlier* step (loops only go backwards).
 * Returns a human-readable problem, or null when the list is sound. Shared by
 * the file loader and the inline-steps / save-workflow API routes (spec 008).
 */
export function stepsIssue(steps: WorkflowStepDef[]): string | null {
  const ids = steps.map((s) => s.id);
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dup) return `duplicate step id "${dup}"`;
  for (const [i, s] of steps.entries()) {
    if (!s.onFail) continue;
    const target = ids.indexOf(s.onFail.retry);
    if (target < 0 || target >= i) {
      return `step "${s.id}": onFail.retry must reference an earlier step (got "${s.onFail.retry}")`;
    }
  }
  return null;
}

/**
 * The time limit an agent step hands its runner (`AgentRunSpec.timeoutMs`, #880).
 * Precedence: the step's own `timeoutMs`, then the repo's `agentTimeoutMs`, then `undefined`,
 * which leaves the runner's built-in default (`DEFAULT_RUN_TIMEOUT_MS`, 30 minutes) in charge.
 * The final interactive step always answers `0`: its session stays open for follow-ups and the
 * idle timer, not a time limit, is what ends it.
 */
export function agentStepTimeoutMs(
  step: Pick<WorkflowStepDef, 'timeoutMs'>,
  repoDefault: number | undefined,
  interactive: boolean,
): number | undefined {
  if (interactive) return 0;
  return step.timeoutMs ?? repoDefault;
}

/** Tools an agent step gets when the workflow doesn't say otherwise. */
export { DEFAULT_ALLOWED_TOOLS } from '../core/agent-runner.ts';

/** The zero-config workflow: one agent step that just does the task. */
export const QUICK_TASK_WORKFLOW: WorkflowDef = {
  name: 'quick-task',
  description: 'One agent run on your task — no ceremony.',
  source: 'built-in',
  steps: [
    {
      id: 'task',
      name: 'Do the task',
      prompt: '{{task}}',
    },
  ],
};
