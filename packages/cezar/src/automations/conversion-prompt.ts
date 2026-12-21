import type { AutomationDefinition, AutomationLogRecord } from './types.ts';
import type { RunRecord } from '../runs/store.ts';
import { AUTOMATION_CONVERTER_STEPS } from '@open-mercato/cezar-contract';
import { HISTORY_SAMPLE_LIMIT, type RunStepCommands } from './conversion-signals.ts';

/**
 * The verbatim converter task instruction (spec § 2) plus the structured routine history
 * injected into the converter's task order.
 */

export interface ConverterRunContext {
  occurrenceAt: string;
  result: AutomationLogRecord['result'];
  runId?: string;
  status?: RunRecord['status'];
  tokensUsed?: number;
  costUsd?: number;
  finalMessage?: string;
  commands: string[];
  /** Commands of the run's workflow step child runs, by step. */
  steps?: RunStepCommands[];
  diffStat?: string;
  scriptError?: string;
}

export interface BuildConverterPromptInput {
  automationId: string;
  definition: AutomationDefinition;
  runs: ConverterRunContext[];
  stats14d: {
    /** Heading for these numbers; absent = the last 14 days. */
    label?: string;
    totalOccurrences: number;
    agentRuns: number;
    tokensTotal: number;
  };
  /** Optional user note from "Ask for changes". */
  revisionNote?: string;
  /** True when triggered from "Fix script" after consecutive failures. */
  fixFailures?: boolean;
  /** Optional prior proposal JSON when revising. */
  priorProposalJson?: string;
  /** The named workflow the routine runs (inline `task.steps` are already in the definition). */
  workflow?: { name: string; steps: unknown };
  /** Optional manager job context when converting a manager job. */
  managerJob?: {
    managerId: string;
    jobId: string;
    goalId?: string | null;
    /** The job's interval when it has no schedules. */
    everyMinutes?: number;
    recentAnswers: Array<{ at: string; text: string }>;
  };
}

export function buildConverterPrompt(input: BuildConverterPromptInput): string {
  const n = Math.min(HISTORY_SAMPLE_LIMIT, input.runs.length || HISTORY_SAMPLE_LIMIT);
  const pollOnly = input.definition.kind === 'github' || input.definition.kind === 'tracker';

  const coreInstruction = [
    'You are making a recurring routine cheaper without changing what it does.',
    '',
    `**The routine.** Its definition, its last ${n} runs and their outcomes are below. Each run`,
    'lists the commands it ran, what it changed, its final message, and the tokens it used.',
    '',
    '**Your job.** Find the cheapest way to get the same result on every future occurrence. Pick',
    'exactly one of:',
    '',
    '1. **script** — a script does the whole job. No agent runs unless the script fails. Choose',
    '   this only when every run you read made the same kind of decision from data a command can',
    '   read, and nothing needed judgement: no writing prose for people, no reading code to decide',
    '   what it means, no choosing between options that are not mechanical.',
    '2. **gate** — a script runs first and decides whether there is work. When there is, it hands',
    '   the agent exactly the data the agent needs, and the prompt says what to do with it. Choose',
    '   this when most runs found nothing to do, or when the agent spent most of its tokens',
    '   collecting data a command could collect.',
    '3. **trim** — keep the agent and cut the prompt: remove instructions the runs never needed,',
    '   point to the exact files and commands, and name a smaller model only if every run you read',
    '   was routine work. Choose this when every run needs judgement and the data is cheap to collect.',
    '4. **keep** — the routine is already cheap, too varied, or too risky to change. Say why.',
    '',
    '**Prefer a schedule with a script check.** Lean toward a cron schedule at a sensible time plus a',
    'script that finds the items to handle, so the agent starts only when the script finds work. When',
    'the routine runs often but its work could wait, propose a calmer schedule (`change.schedules`) too.',
    '',
    '**Rules.**',
    '- Behaviour must stay the same. For each run you read, say what your version would have done',
    '  (would the agent have started, and with what) and whether that matches what really happened.',
    '  If any run would differ, either fix the design or name the difference as a risk.',
    '- Use the gate convention exactly: exit 0 with output means work, exit 0 with no output (or JSON',
    '  `null`, `[]`, `{}`) means nothing to do, anything else is a failure. Use `--json` output when',
    '  the agent needs fields. To start one task per item, print a JSON list of items with `key`.',
    '- **The script is a file.** Write it to `.ai/cezar/scripts/<routine-slug>.<ext>` in your worktree,',
    '  in the language that fits or the one the user asks for (bash, TypeScript, JavaScript, Python, …),',
    '  and make the command run that file through its interpreter, from the project root:',
    '  `bash .ai/cezar/scripts/x.sh`, `node .ai/cezar/scripts/x.ts` (erasable TypeScript only; it needs',
    '  Node 22.18 or newer, so check `node --version` and use `.mjs` on an older Node),',
    '  `python3 .ai/cezar/scripts/x.py`. Naming the interpreter means no executable bit is needed.',
    '  List it in `scriptFiles` with your branch name, and commit it on your branch',
    '  (`git add -f .ai/cezar/scripts/<file>` when the repository ignores `.ai/`) so it survives your',
    '  worktree being cleaned up. When the change is applied, cezar moves it into its scripts store',
    '  and the command becomes `<interpreter> "$CEZ_SCRIPTS_DIR/<project>/<file>"`, so it does not',
    '  need to be merged. Approval pins the file the command names, not files it imports or reads,',
    '  so keep the whole script in that one file.',
    '- Never put a script\'s body in the command: no `node -e`, `python3 -c`, `bash -c \'<script>\'`,',
    '  `--input-type=… -e`, a heredoc or a program piped into an interpreter. Such a proposal is',
    '  refused. Only a single short command with no program body (one `gh … | jq …` pipeline, say)',
    '  may stay inline.',
    '- Read only what the runs already read. Do not add network calls, credentials, or writes that',
    '  the agent did not make. Put no secret value in the script or its env. Read secrets from the',
    '  environment the runs already had.',
    '- Every script must be safe to run twice. Use `$CEZ_STATE_DIR` for anything it remembers, and',
    '  `$CEZ_LAST_RUN_AT` / `$CEZ_LAST_WORK_AT` for "since last time".',
    '- For **script** and **gate**, the fallback is the agent: on failure, it gets the original prompt',
    '  and the script\'s error, so a broken script never silently skips the job.',
    '- If the script changes anything (deletes, pushes, writes outside `$CEZ_STATE_DIR`), it must',
    '  check `CEZ_REPLAY`: when it is set, print what it would do and change nothing.',
    '- Do not run the script against the real project with side effects. You may run its read-only',
    '  parts to check they work, and say which ones you ran.',
    '',
    '**Estimate.** From the runs: tokens per occurrence now, and expected tokens per occurrence with',
    'your version (agent runs you expect per week × tokens per agent run you expect). Give a range',
    'and your confidence (low, medium, high), and say what it depends on.',
    '',
    '**Progress.** The user watches your steps on the routine. When you start each one, run',
    `\`node "$CEZ_BIN" automation progress ${input.automationId} <n>\`:`,
    ...AUTOMATION_CONVERTER_STEPS.map((step, index) => `${index + 1}. ${step}`),
    '',
    `**Report** with \`node "$CEZ_BIN" automation propose ${input.automationId} --file proposal.json\` and nothing else.`,
    'The proposal holds: the choice, a two-sentence summary a busy person can read, the new',
    'definition fields, the per-run comparison, the estimate, and the risks, each in one line.',
    'Then finish. Do not change the routine. The user reviews and applies it.',
  ].join('\n');

  const extraNotes: string[] = [];
  if (pollOnly) {
    extraNotes.push(
      '**Event or poll trigger:** this routine starts on an event or poll hook (for example a pull request opened or updated). Prefer moving it onto a cron schedule: propose `script` or `gate` with `change.schedules` (one or more schedules, e.g. `{ "type": "cron", "expr": "0 9 * * 1-5" }` or `{ "type": "hours", "every": 2 }`) at a time that fits how fast the work needs an answer, and a `change.prepare` script that lists the items the trigger used to deliver (with `gh pr list` / `gh issue list` and its filters, or the tracker\'s API) since `$CEZ_LAST_RUN_AT`, printing a JSON list with `key` per item. Without `change.schedules`, a poll can only be trimmed. Say in the risks how much later an item may now be handled.'
    );
  }
  if (input.runs.length < 3) {
    extraNotes.push(
      '**Limited history:** Fewer than 3 runs are available. Set `estimate.confidence` to `"low"` and explain that the estimate is based on limited history.'
    );
  }
  if (input.fixFailures) {
    extraNotes.push(
      '**Fix failing script:** The current script has failed multiple rounds in a row. Diagnose the errors in the recent runs below and propose a fixed script (or `keep` / `trim` if a script is not viable).'
    );
  }
  if (input.revisionNote) {
    extraNotes.push(`**User requested changes to the previous proposal:**\n${input.revisionNote}`);
  }
  const stepsWorkflow = Boolean(input.workflow || input.definition.task.steps?.length);
  if (stepsWorkflow) {
    extraNotes.push(
      '**Workflow routine.** Each occurrence runs a multi-step workflow; its steps are listed below and every run shows the commands of each step. You cannot edit the steps themselves: a `script` or `gate` runs before the whole workflow (it decides whether the workflow starts and hands it the data), and a `trim` rewrites the task text the steps receive as `{{task}}`. Look for steps that only collect data a script could fetch first.',
    );
  }
  if (input.managerJob) {
    extraNotes.push(
      `**Manager job conversion:** This is a manager job (manager \`${input.managerJob.managerId}\`, job \`${input.managerJob.jobId}\`). It runs ${input.managerJob.everyMinutes && !input.definition.schedules?.length ? `every ${input.managerJob.everyMinutes} minutes` : 'on the schedules in its definition'}; its runs below are its chat turns and the tasks they started. A \`script\` or \`gate\` result will become a scheduled script routine under the same goal (give \`change.schedules\`), and the job will be paused on apply. A \`trim\` rewrites the job's prompt. For goal-scoped task reads, scripts may call \`node "$CEZ_BIN" goal tasks ${input.managerJob.goalId ?? '<goalId>'} --since "$CEZ_LAST_RUN_AT" --json\`.`
    );
  }

  const runsSection = input.runs.length
    ? input.runs.map((r, idx) => {
        const lines = [
          `### Occurrence ${idx + 1} (${r.occurrenceAt})`,
          `- Log result: ${r.result}`,
          ...(r.runId ? [`- Run id: ${r.runId} (status: ${r.status ?? 'unknown'})`] : []),
          ...(r.tokensUsed !== undefined ? [`- Tokens: ${r.tokensUsed}`] : []),
          ...(r.costUsd !== undefined ? [`- Cost USD: $${r.costUsd.toFixed(4)}`] : []),
          ...(r.scriptError ? [`- Script error: ${r.scriptError}`] : []),
          ...(r.diffStat ? [`- Diff stat: ${r.diffStat}`] : []),
          ...(r.finalMessage ? [`- Final message: ${r.finalMessage.slice(0, 600)}`] : []),
          ...(r.commands.length ? [`- Commands (${r.commands.length}):\n${r.commands.slice(0, 200).map((c) => `  - \`${c}\``).join('\n')}`] : []),
          ...(r.steps ?? []).map((st) => `- Step "${st.label}" (run ${st.runId}) commands (${st.commands.length}):\n${st.commands.map((c) => `  - \`${c}\``).join('\n')}`),
        ];
        return lines.join('\n');
      }).join('\n\n')
    : 'No recent runs recorded yet.';

  const managerAnswersSection = input.managerJob?.recentAnswers.length
    ? `\n\n## Recent manager job chat answers\n${input.managerJob.recentAnswers.map((a) => `- [${a.at}] ${a.text.slice(0, 500)}`).join('\n')}`
    : '';

  const schemaHint = JSON.stringify({
    automationId: input.automationId,
    baseRevision: input.definition.revision,
    choice: 'gate',
    summary: 'Two-sentence plain summary.',
    change: {
      prepare: { run: 'bash .ai/cezar/scripts/<routine-slug>.sh', output: 'json', agentWhen: 'always' },
      prompt: '...',
      schedules: [{ type: 'cron', expr: '0 9 * * 1-5' }],
    },
    scriptFiles: [{ path: '.ai/cezar/scripts/<routine-slug>.sh', branch: '<your branch>' }],
    replay: [
      { occurrenceAt: '2026-12-17T03:00:00Z', actual: 'nothing', predicted: 'nothing', note: '' },
    ],
    estimate: {
      tokensPerOccurrenceNow: 39000,
      tokensPerOccurrenceAfter: [7000, 14000],
      agentRunsPerWeekAfter: 2,
      confidence: 'high',
      dependsOn: 'how often work appears',
    },
    risks: ['One-line risk description.'],
    sideEffects: false,
  }, null, 2);

  return [
    coreInstruction,
    ...(extraNotes.length ? ['', ...extraNotes] : []),
    '',
    '## Routine definition',
    '```json',
    JSON.stringify(input.definition, null, 2),
    '```',
    ...(input.workflow ? ['', `## Workflow "${input.workflow.name}" steps`, '```json', JSON.stringify(input.workflow.steps, null, 2), '```'] : []),
    '',
    `## ${input.stats14d.label ?? '14-day stats'}`,
    `- Occurrences: ${input.stats14d.totalOccurrences}`,
    `- Agent runs: ${input.stats14d.agentRuns}`,
    `- Total tokens: ${input.stats14d.tokensTotal}`,
    '',
    `## Last ${input.runs.length} runs`,
    runsSection,
    managerAnswersSection,
    ...(input.priorProposalJson ? ['', '## Previous proposal', '```json', input.priorProposalJson, '```'] : []),
    '',
    '## Proposal JSON shape',
    '```json',
    schemaHint,
    '```',
  ].join('\n');
}
