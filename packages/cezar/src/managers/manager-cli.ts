/**
 * `cez manager …` — the tools a manager's agent calls (spec 2026-10-31-managers). A thin HTTP
 * client over `/workspace/managers`, addressed like `cez task`: `CEZ_API_URL` plus `CEZ_MANAGER_ID`,
 * both set on every manager turn. The `cez-manager` shim on the turn's PATH lands here.
 */
import { readFile, realpath } from 'node:fs/promises';
import { isRoutineTaskEnv } from './routine-env.ts';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { cezarHomeDir } from '../paths.ts';
import { parseArgs } from 'node:util';
import type { GoalItemRemovalCompleteResponse, GoalChecklistItemResponse, GoalChecklistPriorityItem, GoalDetailResponse, GoalListResponse, GoalResponse, ManagerCancelTaskResponse, ManagerCreateTaskResponse, ManagerFollowTaskResponse, ManagerForwarded, ManagerGoalTaskResponse, ManagerMemoryCompaction, ManagerMemoryEntry, ManagerMemoryResponse, ManagerMessage, ManagerSnapshot, ManagerSnapshotProject, ManagerTaskFiles, ManagerTaskLog, ManagerTaskMessageResponse, Routine, RoutinesResponse } from '@open-mercato/cezar-contract';
import { scheduleFromCron, type AutomationSchedule } from '@open-mercato/cezar-contract';
import { jobScheduleIssue } from './job-schedule.ts';
import { GOAL_CHECKLIST_ORDER_MAX, GOAL_COLORS, goalColorSchema, isGoalTryItTarget, type ManagerFailureCallResponse, managerAccessOf, MANAGER_TURN_TOKEN_HEADER, managerMemoryKeySchema, managerMemoryKindSchema, managerTaskEffortSchema, MANAGER_MEMORY_LIMITS, type Manager, type ProposeGoalCompletionResponse } from '@open-mercato/cezar-contract';
import { runAutomationCommand } from '../automations/automation-cli.ts';
import { missingCockpitMessage } from '../cockpit-address.ts';
import { parseConnectorTool } from './connectors.ts';
import { CHECKLIST_ADD_PLACEMENT, CHECKLIST_MOVE_PLACEMENT } from './checklist-placement-prompt.ts';
import { MANAGER_COMMANDS, MANAGER_GOAL_SUBCOMMANDS, MANAGER_JOB_SUBCOMMANDS, MANAGER_MEMORY_SUBCOMMANDS, MANAGER_TASK_SUBCOMMANDS } from './cli-vocabulary.ts';
import { recentTasks } from './snapshot.ts';
import { sameModel } from '../runs/reported-model.ts';

export interface ManagerCliEnv {
  CEZ_API_URL?: string;
  CEZ_MANAGER_ID?: string;
  CEZ_MANAGER_TURN?: string;
  /** The turn's token: sent as `MANAGER_TURN_TOKEN_HEADER`, the server's only word on which turn calls. */
  CEZ_MANAGER_TURN_TOKEN?: string;
  CEZ_TASK_ID?: string;
  /** Set on a goal chat's turns: `propose-split` defaults its goal to it. */
  CEZ_GOAL_ID?: string;
  /** What started the turn: `user` (a chat message), `followup`, `job` or `watch`. */
  CEZ_TURN_TRIGGER?: string;
  [key: string]: string | undefined;
}

export interface ManagerCliIo {
  fetch: typeof fetch;
  log: (line: string) => void;
  error: (line: string) => void;
  /** `--file`; relative to the agent's cwd, its workdir. */
  readFile?: (path: string) => Promise<string>;
  /** `--stdin`. */
  readStdin?: () => Promise<string>;
}

const USAGE = `cez manager — the tools of a cezar manager's agent (CEZ_MANAGERS=0 on the cockpit turns managers off)

  cez manager status | attention | tasks | prs   what is going on (add --json for data)
  cez manager task <run> [--project <id>]        one task, its model, PR, last message, children, worktree
                                                 path, head commit and assets (absolute paths to Read)
  cez manager task files <run> [--project <id>]  files it changed vs its base, committed or not, to Read
  cez manager task log <run> [--project <id>] [--limit n] [--grep text]
                                                 its recent messages, newest last
  cez manager task create --project <id> [--title t] [--workflow w] [--runner r] [--account id] [--model m] [--effort e] [--dispatch] [--pr n | --new] [--goal <id> | --no-goal] "<objective>"
                                                 in a goal chat the task joins that goal; work from the user's
                                                 message stays there (propose-split first, then --approved <card>),
                                                 unless --goal names a goal this turn created for it
  cez manager task say --project <id> <run> [--model m] [--effort e] [--fresh] "<text>"
                                                 --model/--effort/--fresh only when it continues a finished task;
                                                 --fresh starts a new session with no prior conversation
  cez manager task switch --project <id> <run> [--runner r] [--account id] [--model m] [--effort e]
                                                 change the agent and keep the task's history and worktree
  cez manager task cancel --project <id> <run> [--reason "…"]
                                                 stops it and every task it dispatched; worktree and branch stay
  cez manager task retry --project <id> <run> [--runner r] [--account id] [--model m] [--effort e]
                                                 retry in place with agent flags, or start over without them
  cez manager task follow|unfollow [--project <id>] [--goal <id> | --no-goal] <run>
                                                 hear when a task you did not start settles or needs the user
  cez manager task needs-you|retrying [--project <id>] [--why "…"] <run>   |   task clear-call <run>
                                                 your call on a failed task: needs-you puts it in the user's
                                                 For you, retrying keeps it out while you retry it
      content flags for create and say:
        --attach-last-user-message   copy the user's newest message into the task verbatim, attachments too
        --from-message <id>          the same for a given chat message
        --file <path> | --stdin      append the text of a file, or of stdin
        --allow-placeholder          send text holding a marker such as [transcript here] or PASTE anyway
  cez manager workflows --project <id> [--json]  each workflow and what it can do (push, open a PR, post to GitHub)
  cez manager merge --project <id> <number> [--method merge|squash|rebase] [--title t] [--reason "…"]
                                                 proposes a merge; the user approves it in the chat
  cez manager automation --project <id> <cez automation args>
                                                 always paused, editing one pauses it; enable proposes;
                                                 what it creates posts each run's result to this chat
                                                 (--report-mode failure-only|none, --no-report; change
                                                 it later with: report <id> --mode m | --unlink)
  cez manager job add --name <name> (--every <minutes> | --cron "<expr>" [--tz <zone>]) [--goal <goal id>] "<prompt>"
                                                 proposes a job; the user approves it in the chat
  cez manager job list | job run <id> | job remove <id>
  cez manager propose-action --connector <key> --tool <tool> --args '<json>' [--reason "…"]
                                                 proposes one connector call (--tool may also be the full
                                                 mcp__<key>__<tool>); the user approves it in the chat and
                                                 cezar runs exactly that call
  cez manager propose-split [--goal <id>] (--task <run> [--project <id>] | --text "…" | --file <path>) [--title t] [--to <goal id>] [--reason "…"]
                                                 in a goal chat: suggests the task or message belongs to
                                                 another goal, or its own; the user answers in the reply box
  cez manager propose-handoff --project <id> [--to <workspace id>] [--goal <id>] (--text "…" | --file <path>) [--title t] [--task <run> [--task-project <id>]] [--reason "…"]
                                                 in a goal chat: offers a fix in a project this workspace
                                                 cannot write to, to a workspace that can; nothing starts
                                                 there until the user approves the card
  cez manager goal create --title "…" [--purpose "…"] [--step "…"]… [--ask "…"]… [--done "…"]… [--kind once|ongoing] [--projects a,b] [--from-message <id>|last]
                                                 start a new goal for the user's work and print its id;
                                                 then file the work there: task create --goal <id>
  cez manager goal list | goal link|unlink --goal <id> [--project <id>] [--approved <card>] <run>
                                                 the workspace's goals; file an existing task under a
                                                 goal (moving it from another) or take it out of one;
                                                 a task of the user's goal chat stays there unless approved
  cez manager goal routine link|unlink [--goal <id>] <routine>
                                                 file an existing routine (automation or job) under a
                                                 goal, so the tasks it starts show there
  cez manager goal item add|move|link|done|remove|list|complete-removal [--goal <id>] …
                                                 the goal's checklist: one item per problem the user
                                                 raises, linked to its task; ticks when the work lands
  cez manager goal item try [--goal <id>] <item id> --target <path-or-url> [--label "…"] [--note "…"] | try --clear <item id>
                                                 ready to try: the user opens the target and answers
                                                 Looks good or Not yet; it never ticks the item
  cez manager goal color [<goal id>] <color|default>
                                                 tint the goal's icon: ${GOAL_COLORS.join(', ')}
  cez manager goal propose-completion (--evidence "…" | --file <path>)
                                                 show the evidence and ask the user to mark this goal done
  cez manager goal propose-cleanup --mode merge|merge-and-delete|delete --goals <id1,id2,…> [--into <goal id>] [--reason "…"]
                                                 ask the user to merge duplicate goals and/or delete empty ones
  cez manager rename "<role>"                    a short role the user recognizes it by
  cez manager memory list|show|compact|set|remove [--goal <id> | --workspace] …
                                                 read or edit the rules the manager remembers

  Every command and subcommand takes --help.`;

/** All a watch check may run; an allowlist, so a new subcommand is refused until someone decides. */
const READ_ONLY_AUTOMATION = new Set(['list', 'show', 'schema', 'check']);
/** Each of these starts or destroys work no card ever showed the user. */
const REFUSED_AUTOMATION = new Set(['run', 'delete']);

/** A routine named by id, `<project>/<automation>`, a unique id prefix or its exact name. */
export function pickRoutine(routines: readonly Routine[], wanted: string): Routine | { error: string } {
  const sourceId = (routine: Routine) => (routine.source.kind === 'automation' ? routine.source.automationId : routine.source.jobId);
  const exact = routines.filter((routine) => routine.id === wanted
    || (routine.source.kind === 'automation' && `${routine.source.projectId}/${routine.source.automationId}` === wanted));
  const byPrefix = exact.length ? exact : routines.filter((routine) => sourceId(routine).startsWith(wanted));
  const matches = byPrefix.length ? byPrefix : routines.filter((routine) => routine.name.trim().toLowerCase() === wanted.trim().toLowerCase());
  if (matches.length === 1) return matches[0]!;
  if (matches.length === 0) return { error: `no routine ${wanted} in this workspace. List them: cez manager goal routine --list` };
  return { error: `${wanted} matches ${matches.length} routines: ${matches.map((routine) => routine.id).join(', ')}. Give its full id` };
}

function fail(message: string): never {
  throw new Error(message);
}

const COMMANDS = MANAGER_COMMANDS;
const TASK_SUBCOMMANDS = MANAGER_TASK_SUBCOMMANDS;
const JOB_SUBCOMMANDS = MANAGER_JOB_SUBCOMMANDS;
const MEMORY_SUBCOMMANDS = MANAGER_MEMORY_SUBCOMMANDS;
const GOAL_SUBCOMMANDS = MANAGER_GOAL_SUBCOMMANDS;
/** `history` prints at most this much: older chat is a lookup, not a reload. */
const HISTORY_CHARS = 8_000;
const HISTORY_MESSAGE_CHARS = 800;
/** A full run id or its first eight hex digits: anything else after `task` is a mistyped subcommand. */
const RUN_ID_LIKE = /^[0-9a-f]{8}(?:-[0-9a-f-]+)?$/i;
const EFFORTS = managerTaskEffortSchema.options;

const GOAL_HELP = `
  --goal <id>        file it under this goal of the workspace (default: the goal chat you reply in, if any)
  --no-goal          file it under no goal, even in a goal chat
  --approved <id>    the split card the user approved for this move, or question they answered in this
                     turn, that moves work from their message out of this goal chat; without it --goal <other>/--no-goal are refused
                     there (routine and follow-up turns need none)`;

const CONTENT_HELP = `
  --attach-last-user-message   copy the user's newest message into the task verbatim, attachments too
  --from-message <id>          the same for a given chat message
  --file <path> | --stdin      append the text of a file, or of stdin
  --allow-placeholder          send text holding a marker such as [transcript here] or PASTE anyway`;

const SNAPSHOT_HELP = (command: string, what: string) => `cez manager ${command} [--project <id>] [--all] [--json]

${what}
Compact by default: finished tasks the user has not opened, and all but the 20 newest finished tasks per project, are counted, not listed, and the output stops at 8000 characters.
  --project <id>   only this project
  --all            list everything
  --json           the data, as JSON (always everything)`;

/** `--help` per command; `task create` adds the project's workflow names when it can reach them. */
const HELP: Record<string, string> = {
  status: SNAPSHOT_HELP('status', 'What needs attention, every task and every pull request, and the agent accounts new tasks may use with their usage-limit state.'),
  attention: SNAPSHOT_HELP('attention', 'What needs attention: waiting, failed, finished and stalled tasks, PRs and automations.'),
  tasks: SNAPSHOT_HELP('tasks', "Every connected project's tasks, the user's own included, with their model, effort and PR."),
  prs: SNAPSHOT_HELP('prs', 'Open pull requests and their status.'),
  task: `cez manager task <run> [--project <id>]
cez manager task files|log|create|say|switch|cancel|retry|follow|unfollow|needs-you|retrying|clear-call …   (each takes --help)

One task as JSON: status, startedBy, runner, model, actualModel (what the agent reported running), effort, prNumber/prUrl, its last message and its children;
also worktreePath (its unpushed work, readable with Read/Grep), branch, head (the commit it sits on) and assets
(what it published for the user: name, kind, title, path to Read).
  --project <id>   the task's project; found from the snapshot when omitted`,
  'task files': `cez manager task files <run> [--project <id>] [--json]

The files the task changed vs its base, committed and uncommitted (untracked included), one per line:
its status letter (A added, M modified, D deleted, ? untracked) and an absolute path to Read or Grep.
Works on a running task's worktree before anything is pushed.
  --project <id>   the task's project; found from the snapshot when omitted
  --json           the data, as JSON`,
  'task log': `cez manager task log <run> [--project <id>] [--limit n] [--grep text] [--json]

The task's recent messages (what it was sent and what its agent said), newest last, each trimmed.
  --limit <n>      the newest n messages that match (default 20, at most 200)
  --grep <text>    only messages containing this text (case-insensitive)
  --project <id>   the task's project; found from the snapshot when omitted
  --json           the data, as JSON`,
  'task create': `cez manager task create --project <id> [flags] "<objective>"

Starts a task.
  --project <id>     the project (required unless only one is connected)
  --title <t>        its title
  --workflow <w>     a workflow name (default quick-task); see cez manager workflows
  --runner <r>       the agent backend, e.g. claude or codex, from the manager's allowed task accounts
  --account <id>     the agent account id from those accounts
                     Omit both to use the manager's settings: its first allowed account with usage capacity,
                     skipping any that is out of limits (cez manager status lists them). With none free the task
                     queues until the first one resets. A usage limit hit mid-task moves it to another allowed
                     account with capacity. The output names the chosen account and why; an explicit --account
                     that is out of limits prints a warning naming an allowed one with capacity.
  --model <m>        a model id or alias the runner can use, e.g. opus; refused with the valid ones otherwise
  --effort <e>       ${EFFORTS.join(' | ')}; refused when the runner or model has no such level
  --dispatch         start it as the root of a dispatch tree, only for work worth splitting;
                     ignored in a trunk-based project, whose tasks work in its checkout
  --pr <n>           the task is about pull request n: continue its open review task (review workflow,
                     read-only manager, or a title/first line that reviews) or else its fix task instead
                     of starting a duplicate. Without it only a title or first line
                     acting on a PR (a PR URL, "fix findings on PR #n") does that; a number in the brief does not.
                     A merged or closed PR never continues a task. The output says "continued:" when it did.
  --new              always start a fresh task, never continue an existing one${GOAL_HELP}${CONTENT_HELP}`,
  'task say': `cez manager task say --project <id> <run> [flags] "<text>"

Messages a running task, or continues a finished one with the text.
  --project <id>     the task's project
  --model <m>        continue on this model (a finished task only)
  --effort <e>       ${EFFORTS.join(' | ')} (a finished task only)
  --fresh            continue in a new agent session with no prior conversation (a finished task only):
                     same task id, worktree, branch and PR, but nothing anchors it on earlier verdicts.
                     The text is all it is told, so make it self-contained, e.g. the PR and what to check${CONTENT_HELP}`,
  'task switch': `cez manager task switch --project <id> <run> [--runner r] [--account id] [--model m] [--effort e]

Choose at least one agent flag. Switches a queued task before it starts, interrupts a live agent turn,
or continues a settled task with its conversation. Keeps the run id, worktree, branch, and history.
The choice applies to unfinished agent steps that use the replaced runner.
Only a task this manager started, unless the user allowed "Cancel or switch any task" in its settings.`,
  'task cancel': `cez manager task cancel --project <id> <run> [--reason "…"]

Stops the task and every task it dispatched, and marks them cancelled. Their worktree and branch stay.
Only a task this manager started, unless the user allowed "Cancel or switch any task" in its settings.
  --project <id>     the task's project
  --reason "…"       why; kept on the task and shown in the cockpit`,
  'task retry': `cez manager task retry --project <id> <run> [--runner r] [--account id] [--model m] [--effort e]

With any agent flag, retry a failed or cancelled task in place using the switch command's permissions.
With no agent flags, start a new task with the same objective, workflow, runner, model and effort.
  --project <id>     the task's project`,
  'task follow': `cez manager task follow [--project <id>] [--goal <id> | --no-goal] <run>

Hear when a task you did not start finishes, fails or needs the user: cezar posts its card here, then wakes you.
In a goal chat the task joins that goal (unless --no-goal), moving out of any other; elsewhere a task already in a goal
stays there unless --goal names another. Moving one out of the goal chat you reply in needs --approved.
  --project <id>     the task's project; found from the snapshot when omitted${GOAL_HELP}`,
  'task needs-you': `cez manager task needs-you [--project <id>] --why "…" <run>

Your call on a failed task: the user must act on it (a login, a decision, something only they can fix).
It shows in the user's For you › Decide with your one-line why. A newer failure of the task drops the call.
  --project <id>     the task's project; found from the snapshot when omitted
  --why "…"          one line, up to 300 characters: what the user must do`,
  'task retrying': `cez manager task retrying [--project <id>] [--why "…"] <run>

Your call on a failed task: you are retrying it yourself, so it stays out of the user's For you.
  --project <id>     the task's project; found from the snapshot when omitted
  --why "…"          one line, up to 300 characters`,
  'task clear-call': `cez manager task clear-call [--project <id>] <run>

Takes back your needs-you or retrying call on a task.
  --project <id>     the task's project; found from the snapshot when omitted`,
  'task unfollow': `cez manager task unfollow [--project <id>] <run>

Stops following a task.
  --project <id>     the task's project; found from the snapshot when omitted`,
  workflows: `cez manager workflows --project <id> [--json]

The project's workflows, each with what it can do: push, open-pr, posts-to-github, or read-only.
For review-only work pick a read-only one (review-pr when it exists).
  --project <id>   the project
  --json           the raw list`,
  merge: `cez manager merge --project <id> <number> [flags]

Proposes merging a pull request; the user approves it in the chat. When the user set merges
to automatic, it merges right away as the user, or leaves the card with GitHub's reason.
  --project <id>     the project
  --method <m>       merge | squash | rebase
  --title <t>        the merge commit title
  --reason "…"       why, shown on the card`,
  automation: `cez manager automation --project <id> <cez automation args>

Creates and inspects automations, always paused; \`enable <id>\` proposes enabling one.
What it creates posts each run's result to this chat (--report-mode failure-only|none, --no-report;
change it later with: report <id> --mode m | --unlink). See cez automation schema for the definition.`,
  job: `cez manager job add|list|run|remove   (each takes --help)

Saved prompts this manager runs on a cadence.`,
  'job add': `cez manager job add --name <name> (--every <minutes> | --cron "<expr>"... [--tz <zone>]) [--goal <goal id>] "<prompt>"

Proposes a saved job; the user approves it in the chat.
  --name <name>        its name
  --every <minutes>    how often it runs (5 to 10080), counted from its last run
  --cron "<expr>"      runs at wall-clock times instead: a standard five-field cron expression,
                       e.g. "0 9 * * 1-5" (weekdays 09:00) or "0 8 L * *" (last day of the month);
                       repeat it for several (at most 16). Runs at most every 5 minutes.
  --tz <zone>          the IANA zone --cron runs in (default: this machine's)
  --goal <goal id>     the goal it serves; approving links it there so the goal's page shows it
                       (default: this goal chat's goal). From the workspace chat, always pass the
                       goal you created or picked for it.`,
  'job list': 'cez manager job list\n\nThis manager\'s jobs, as JSON.',
  'job run': 'cez manager job run <id>\n\nRuns a saved job now, as soon as the current turn ends. Its interval restarts from this run.\nOnly from a chat turn, never a job or watch turn, and never a job the user paused.',
  'job remove': 'cez manager job remove <id>\n\nRemoves a job.',
  'propose-action': `cez manager propose-action --connector <key> --tool <tool> --args '<json>' [--reason "…"]

Proposes one connector call; the user approves it in the chat and cezar runs exactly that call.
  --connector <key>  the connector
  --tool <tool>      the tool, or the full mcp__<key>__<tool>
  --args '<json>'    the tool's input, a JSON object
  --reason "…"       why, shown on the card`,
  'propose-split': `cez manager propose-split [--goal <id>] (--task <run> [--project <id>] | --text "…" | --file <path>) [--title t] [--to <goal id>] [--reason "…"]

Suggests that a task linked to this goal, or a message the user wrote in its chat, belongs elsewhere.
The user answers in the goal's reply box: make it its own goal, move it to --to, or keep it here.
One open split per goal; a second is refused until the user answers the first.
  --goal <id>        the goal it landed in (default: this goal chat's goal)
  --task <run>       the task, with --project when more than one is connected
  --text "…"         or the work the message asks for; --file <path> reads it from a file
  --title t          a short title for it as its own goal (default: the task's title or the text's start)
  --to <goal id>     the goal it reads like, when one fits
  --reason "…"       why, in one line`,
  'propose-handoff': `cez manager propose-handoff --project <id> [--to <workspace id>] [--goal <id>] (--text "…" | --file <path>) [--title t] [--task <run> [--task-project <id>]] [--reason "…"]

Offers the user a card in this goal's chat: hand a fix in a project this workspace cannot write to,
to a workspace that can. Nothing starts there until the user approves; on approval it starts as a new
goal with one task in that workspace, linked back to this goal. "Not now" keeps it here.
Refused when this workspace can write there (do the fix yourself) or when no workspace can (say so
in the goal chat). A repeat for the same goal and workspace updates the waiting card.
  --project <id>     the project the fix is in
  --to <id>          the workspace to hand it to (default: the only one that can write there)
  --goal <id>        the goal asking (default: this goal chat's goal)
  --text "…"         what you found and what the fix is; --file <path> reads it from a file
  --title t          a short title for the goal it starts there (default: the text's first line)
  --task <run>       the task that found it, shown as "See what I found" (--task-project when it is
                     not in --project)
  --reason "…"       why, in one line: shown on the card`,
  goal: `cez manager goal create | list | link | unlink | item | color | propose-completion | propose-cleanup   (each takes --help)

The workspace's goals, the tasks filed under them, and each goal's checklist.`,
  'goal item': `cez manager goal item add [--goal <id>] [--task <projectId>/<runId>] [--from-message <id>|last] ${CHECKLIST_ADD_PLACEMENT} "<short title>"
cez manager goal item move [--goal <id>] ${CHECKLIST_MOVE_PLACEMENT} <item>
cez manager goal item link [--goal <id>] --task <projectId>/<runId> <item id>
cez manager goal item done|remove [--goal <id>] <item id>
cez manager goal item list [--goal <id>] [--json]
cez manager goal item complete-removal <request-id>
cez manager goal item try [--goal <id>] <item id> --target <path-or-url> [--label "…"] [--note "…"]
cez manager goal item try [--goal <id>] --clear <item id>

A goal's checklist: what must be solved before the goal is complete, as the user sees it under
"N left". Add an item for each problem the user raises; it ticks itself when its linked task's work
lands (the task finishes, and its own pull request, if it opened one, merges).
  --goal <id>           the goal (default: this goal chat's goal)
  --task <p>/<run>      the task that fixes it, a dispatched child included; a bare run id is found
                        in the snapshot (--project names its project)
  --from-message <id>   the user's message in this goal chat that raised it (last: their newest)
  placement             list shows open rows top to bottom, highest priority first, with final roles
                        use one flag at most for add, exactly one for move; positions start at 1
                        use a listed open item id for --before/--after; --bottom is move-only
  done                  ticks it by hand; remove drops it
  try                   ready to try: For you shows the item with one button opening --target (an
                        in-app path starting with /, or an http(s) URL), --label its words, --note one
                        line on what to look at. The user answers Looks good or Not yet in this chat;
                        neither ticks the item. A new try asks again; --clear takes it back`,
  'goal color': `cez manager goal color [<goal id>] <color|default>

Tints the goal's icon in the cockpit, so the user tells goals apart at a glance. One of
${GOAL_COLORS.join(', ')}; default takes the tint off. The goal defaults to this goal chat's.`,
  'goal list': 'cez manager goal list [--json]\n\nEvery goal of this workspace: id, status, title and how many tasks it has.',
  'goal create': `cez manager goal create --title "…" [--purpose "…"] [--step "…"]… [--ask "…"]… [--done "…"]… [--kind once|ongoing] [--projects a,b] [--from-message <id>|last]

Starts a new goal in this workspace and prints its id: new multi-part work the user asked for gets
its own goal, chat and tasks. Then file the work under it (task create --goal <id>, or goal link).
The user's message shows a link to the new goal.
  --title "…"           the goal's short title, in the user's words (up to 160 characters)
  --purpose "…"         what the goal achieves, one sentence
  --step "…"            a first step of the plan (repeat, 2-5)
  --ask "…"             a decision or review the user will be asked for (repeat)
  --done "…"            a checkable outcome that means done (repeat)
                        The thread opens with the user's request and a summary of these.
  --kind once|ongoing   once (default) ends when it is done; ongoing keeps going (a standing duty)
  --projects a,b        the projects it works in (default: all this workspace's projects)
  --from-message <id>   the user's message it comes from (default: the newest one this turn answers)`,
  'goal propose-completion': `cez manager goal propose-completion (--evidence "…" | --file <path>)

From this goal's chat, show how its completion criteria were met (up to 2000 characters).
Include the observed result and its source. Only the user can mark the goal done.`,
  'goal propose-cleanup': `cez manager goal propose-cleanup --mode merge|merge-and-delete|delete --goals <id1,id2,…> [--into <goal id>] [--reason "…"]

Asks the user on a confirmation card to consolidate duplicate goals and/or delete empty ones.
  --mode <m>         merge (keep duplicates as done), merge-and-delete (merge then delete now-empty goals), or delete (already-empty goals only)
  --goals <ids>      comma-separated goal ids to merge and/or delete
  --into <goal id>   target goal that receives tasks, routines and checklist items (required for merge and merge-and-delete; defaults to this goal chat when omitted)
  --reason "…"       short explanation shown on the card`,
  'goal link': `cez manager goal link --goal <id> [--project <id>] <run>

Files an existing task under a goal, so it shows in that goal's Tasks. A task belongs to one goal:
linking it here moves it out of any other goal of this workspace.
  --goal <id>        the goal (cez manager goal list)
  --project <id>     the task's project; found from the snapshot when omitted
  --approved <id>    in a goal chat on the user's message, the approved split card or answered
                     question that moves a task of this goal to another; refused without it`,
  'goal unlink': `cez manager goal unlink --goal <id> [--project <id>] <run>

Takes a task out of a goal; the task itself is untouched.
  --goal <id>        the goal it is filed under
  --project <id>     the task's project; found from the snapshot when omitted
  --approved <id>    in a goal chat on the user's message, the approved split card or answered
                     question that takes a task out of this goal; refused without it`,
  'goal routine': `cez manager goal routine link|unlink [--goal <id>] <routine>

Files an existing routine under a goal, or takes it out; the routine itself is untouched.
A routine serves one goal: linking it here moves it out of any other goal of this workspace,
and the tasks it starts from now on show in this goal.
  --goal <id>        the goal (cez manager goal list); defaults to this goal chat's
  <routine>          the routine's id (automation:<project>:<id> or job:<id>), <project>/<automation id>,
                     a unique prefix of the automation or job id, or its exact name
  --list             print the routines with their ids and the goal each serves`,
  rename: 'cez manager rename "<role>"\n\nA short role the user recognizes this manager by, e.g. "Coding Manager".',
  memory: `cez manager memory list|show|compact|set|remove [--goal <id> | --workspace] …   (each takes --help)

Goal threads default to their goal. Elsewhere the default is workspace memory. Use --goal <id>
to select another goal in this workspace, or --workspace for cross-goal preferences.
Each store has a budget of ${MANAGER_MEMORY_LIMITS.entries} rules and ${MANAGER_MEMORY_LIMITS.bytes} bytes. Read stored why notes with show or list --why.`,
  'memory list': 'cez manager memory list [--why] [--json] [--goal <id> | --workspace]\n\nList the stored rules. Add --why to include the full notes in text or JSON.',
  'memory show': 'cez manager memory show <key> [--goal <id> | --workspace]\n\nShow one rule and its full why note when present.',
  'memory compact': 'cez manager memory compact [--json] [--goal <id> | --workspace]\n\nReview the current rules, likely duplicates and longest candidates without making any changes.',
  'memory set': `cez manager memory set <key> --kind preference|feedback|decision|pointer [--goal <id> | --workspace] [--why "…"] [--after-compact <token>] "<text>"

Saves one entry; the same key replaces it. <key> is lowercase-with-dashes, e.g. full-prs-not-drafts.
Text up to ${MANAGER_MEMORY_LIMITS.text} characters. Optional why notes have their own ${MANAGER_MEMORY_LIMITS.why}-character limit and are available
on request. Use --why "" to clear the note. After a budget refusal, run memory compact in the
same scope and use its --after-compact token when retrying the same key.`,
  'memory remove': 'cez manager memory remove <key> [--goal <id> | --workspace]\n\nDrops an entry that no longer holds.',
  history: `cez manager history [--since 2h|1d|<iso>] [--grep <text>] [--limit <n>]

Earlier messages of this chat, oldest first, ${HISTORY_CHARS} characters at most.
  --since    only messages after this: a duration (30m, 2h, 1d) or an ISO time
  --grep     only messages containing this text (case-insensitive)
  --limit    the newest n messages that match (default 20, at most 200)`,
};

/** The help key for `args`: `task create` when the subcommand is known, else the command. */
function helpKey(command: string, rest: string[]): string {
  const sub = rest[0];
  const subs: readonly string[] = command === 'task' ? TASK_SUBCOMMANDS : command === 'job' ? JOB_SUBCOMMANDS : command === 'memory' ? MEMORY_SUBCOMMANDS : command === 'goal' ? GOAL_SUBCOMMANDS : [];
  return sub && subs.includes(sub) ? `${command} ${sub}` : command;
}

/** `--help`/`-h` before a `--`; automation forwards its own flags, so only a bare one counts there. */
function wantsHelp(command: string, rest: string[]): boolean {
  if (command === 'automation') return rest.length === 1 && (rest[0] === '--help' || rest[0] === '-h');
  const end = rest.indexOf('--');
  return (end >= 0 ? rest.slice(0, end) : rest).some((arg) => arg === '--help' || arg === '-h');
}

type Options = Parameters<typeof parseArgs>[0] extends infer C ? C extends { options?: infer O } ? NonNullable<O> : never : never;

/** `parseArgs` in strict mode, its errors turned into what to type instead. */
function parse<O extends Options>(key: string, args: string[], options: O, allowPositionals = false) {
  try {
    return parseArgs({ args, options, allowPositionals, strict: true });
  } catch (error) {
    const flags = Object.keys(options).map((name) => `--${name}`).join(', ');
    const message = error instanceof Error ? error.message : String(error);
    const unknown = /Unknown option '([^']+)'/.exec(message)?.[1];
    if (unknown) fail(`unknown flag '${unknown}' for '${key}'. Flags: ${flags}. See: cez manager ${key} --help`);
    if (/Unexpected argument/.test(message)) fail(`'${key}' takes no arguments besides its flags (${flags}). See: cez manager ${key} --help`);
    fail(`${message.split('. ')[0]}. See: cez manager ${key} --help`);
  }
}

const checklistPlacementOptions = {
  before: { type: 'string', multiple: true },
  after: { type: 'string', multiple: true },
  top: { type: 'boolean', multiple: true },
  position: { type: 'string', multiple: true },
} as const;

function checklistPlacement(values: {
  before?: string[] | undefined;
  after?: string[] | undefined;
  top?: boolean[] | undefined;
  position?: string[] | undefined;
}) {
  const count = (values.before?.length ?? 0) + (values.after?.length ?? 0) + (values.top?.length ?? 0) + (values.position?.length ?? 0);
  if (count > 1) fail('choose exactly one placement flag');
  if (values.before) {
    const anchor = values.before[0];
    if (!anchor?.trim()) fail('--before needs a checklist item id');
    return { before: anchor };
  }
  if (values.after) {
    const anchor = values.after[0];
    if (!anchor?.trim()) fail('--after needs a checklist item id');
    return { after: anchor };
  }
  if (values.position) {
    const raw = values.position[0] ?? '';
    const position = Number(raw);
    if (!/^\d+$/.test(raw) || position < 1 || position > GOAL_CHECKLIST_ORDER_MAX) fail('--position needs a positive one-based integer');
    return { position };
  }
  if (values.top?.length) return { top: true as const };
  return undefined;
}

/** The engine's refusal, word for word (`keepsUserWorkInGoal`). */
const KEEP_IN_GOAL = 'this work came from the user\'s message in this goal, so it stays here: drop --goal/--no-goal. '
  + 'If it belongs elsewhere, ask first with `cez-manager propose-split` (or a question card); once the user approves, pass --approved <that card\'s id>.';

const GOAL_OPTIONS = { goal: { type: 'string' }, 'no-goal': { type: 'boolean' }, approved: { type: 'string' } } as const;
const MEMORY_SCOPE_OPTIONS = { goal: { type: 'string', multiple: true }, workspace: { type: 'boolean' } } as const;

function memoryScopePath(values: { goal?: string[]; workspace?: boolean }, env: ManagerCliEnv): string {
  if (values.workspace && values.goal !== undefined) fail('--goal and --workspace: pick one');
  if ((values.goal?.length ?? 0) > 1) fail('pass --goal once');
  const named = values.goal?.[0];
  if (named !== undefined && !named.trim()) fail('--goal needs a goal id');
  const goalId = values.workspace ? undefined : named ?? env.CEZ_GOAL_ID;
  return goalId ? `/goals/${encodeURIComponent(goalId)}/memory` : '/memory';
}

/** `--goal`/`--no-goal`; neither leaves it to the engine: the goal chat the turn replies in.
 *  Work from the user's message in a goal chat stays there without `--approved` (the engine enforces it too).
 *  `task follow` passes `guard: false`: only the engine knows whether the followed task is in this goal (#2616). */
function goalFiling(values: { goal?: unknown; 'no-goal'?: unknown; approved?: unknown }, env: ManagerCliEnv, guard = true): { goalId?: string; noGoal?: true; approved?: string } {
  if (values['no-goal'] && values.goal !== undefined) fail('--goal and --no-goal: pick one');
  const approved = typeof values.approved === 'string' && values.approved ? { approved: values.approved } : {};
  const moves = Boolean(values['no-goal']) || (typeof values.goal === 'string' && values.goal !== '' && values.goal !== env.CEZ_GOAL_ID);
  if (guard && moves && env.CEZ_GOAL_ID && env.CEZ_TURN_TRIGGER === 'user' && !approved.approved) {
    fail(KEEP_IN_GOAL);
  }
  if (values['no-goal']) return { noGoal: true, ...approved };
  return typeof values.goal === 'string' && values.goal ? { goalId: values.goal, ...approved } : {};
}

const goalLine = (goal: { id: string; title: string }) => `filed under goal “${goal.title}” (${goal.id}): it shows in that goal's Tasks`;

/** A compact listing's size: past it, the rest is counted, not printed. */
const OUTPUT_CHARS = 8_000;

/** Lines up to `limit` characters, then one line counting the rest. */
export function capped(lines: string[], limit: number | undefined): string[] {
  if (limit === undefined) return lines;
  const out: string[] = [];
  let size = 0;
  for (const [index, line] of lines.entries()) {
    if (size + line.length + 1 > limit) {
      out.push(`… ${lines.length - index} more line${lines.length - index === 1 ? '' : 's'}: narrow with --project, or use --all or --json`);
      break;
    }
    out.push(line);
    size += line.length + 1;
  }
  return out;
}

/** `30m`, `2h`, `1d` before `now`, or an ISO time; undefined when it is neither. */
export function sinceOf(value: string, now: number): number | undefined {
  const match = /^(\d+)\s*([mhd])$/.exec(value.trim());
  if (match) return now - Number(match[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2] as 'm' | 'h' | 'd'];
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
}

/** One chat message as `history` prints it; notices and streaming drafts are skipped. */
function historyLine(message: ManagerMessage): string | undefined {
  const clip = (text: string) => (text.length > HISTORY_MESSAGE_CHARS ? `${text.slice(0, HISTORY_MESSAGE_CHARS)}…` : text);
  const at = message.at.slice(0, 16).replace('T', ' ');
  if (message.kind === 'user') return `${at}  user (message id: ${message.id}): ${clip(message.text)}`;
  if (message.kind === 'assistant' && message.text && !message.streaming) return `${at}  you: ${clip(message.text)}`;
  if (message.kind === 'action') return `${at}  card ${message.action.type}: ${message.status}`;
  return undefined;
}

function memoryEntryLine(entry: Pick<ManagerMemoryEntry, 'key' | 'kind' | 'text' | 'why'>): string {
  return `${entry.key}  [${entry.kind}]  ${entry.text}${entry.why ? `  (why: ${entry.why})` : ''}`;
}

function effortOf(value: string | undefined): (typeof EFFORTS)[number] | undefined {
  if (value === undefined) return undefined;
  const effort = EFFORTS.find((level) => level === value);
  if (!effort) fail(`--effort must be one of ${EFFORTS.join(', ')}, not '${value}'`);
  return effort;
}

/** `task create --help`'s workflow list; help still prints when the cockpit is out of reach. */
async function workflowNames(url: string | undefined, env: ManagerCliEnv, io: ManagerCliIo, rest: string[]): Promise<string> {
  const at = rest.indexOf('--project');
  let project = at >= 0 ? rest[at + 1] : undefined;
  try {
    if (!url || !env.CEZ_MANAGER_ID) throw new Error('run it inside a manager turn to list them');
    if (!project) {
      const response = await io.fetch(`${url}/api/v1/workspace/managers/${encodeURIComponent(env.CEZ_MANAGER_ID)}/snapshot`);
      const projects = response.ok ? ((await response.json()) as ManagerSnapshot).projects : [];
      if (projects.length !== 1) throw new Error('add --project <id> to list them');
      project = projects[0]?.projectId;
    }
    const response = await io.fetch(`${url}/api/v1/p/${encodeURIComponent(project ?? '')}/workflows`);
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    const workflows = ((await response.json()) as { workflows?: WorkflowRow[] }).workflows ?? [];
    return `\nWorkflows in ${project}:\n${workflows.map((workflow) => `  ${workflowLine(workflow)}`).join('\n') || '  none'}`;
  } catch (error) {
    return `\nWorkflows: unavailable (${error instanceof Error ? error.message : String(error)}); see cez manager workflows --project <id>`;
  }
}

/** One workflow's line: name, description and, when the cockpit says, what it can do. */
interface WorkflowRow { name: string; description?: string; capabilities?: { push?: boolean; openPr?: boolean; postToGithub?: boolean } }
function workflowLine(workflow: WorkflowRow): string {
  const caps = workflow.capabilities;
  const can = caps ? [caps.push && 'push', caps.openPr && 'open-pr', caps.postToGithub && 'posts-to-github'].filter(Boolean) : [];
  const tag = caps ? `[${can.length > 0 ? can.join(', ') : 'read-only'}]` : '[capabilities unknown]';
  return `${workflow.name}  ${workflow.description?.replace(/\s+/g, ' ').trim() || '-'}  ${tag}`;
}

/** "opus → claude-opus-5-5", "auto → …" when no model was asked for; one name when the two agree. */
export function taskModelLabel(requested: string | undefined, actual: string | undefined): string {
  const asked = requested || 'auto';
  return actual && !sameModel(asked, actual) ? `${asked} → ${actual}` : asked;
}

/** A long paste never has to fit a shell argument: Claude Code refuses commands over ~10k characters. */
const CONTENT_OPTIONS = {
  'attach-last-user-message': { type: 'boolean' },
  'from-message': { type: 'string' },
  file: { type: 'string' },
  stdin: { type: 'boolean' },
  'allow-placeholder': { type: 'boolean' },
} as const;

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks).toString('utf8');
}

interface ContentValues {
  'attach-last-user-message'?: boolean;
  'from-message'?: string;
  file?: string;
  stdin?: boolean;
  'allow-placeholder'?: boolean;
}

/** The typed words, then the file or stdin; and what the server should copy in on its own. */
/**
 * A manager turn's `--file` reads only the manager's own workdir (where `files/` lives) and its
 * attachments: the vetted shell accepts any `cez-manager` call, so this is not a way past the
 * turn's read roots (`--file ~/.ssh/id_rsa`). Without a manager id there is no turn to confine.
 */
export async function readManagerFile(path: string, env: ManagerCliEnv): Promise<string> {
  const real = await realpath(resolve(path));
  const id = env.CEZ_MANAGER_ID;
  // A routine's task already reads anything through its own tools: nothing to confine. A manager turn
  // cannot claim this: bash-policy.ts refuses any command not led by `cez-manager`, so no `VAR=… ` prefix.
  const routineTask = isRoutineTaskEnv(env);
  if (id && !routineTask) {
    const base = join(cezarHomeDir(env), 'managers', id);
    const roots = (await Promise.all(['workdir', 'attachments'].map((dir) => realpath(join(base, dir)).catch(() => undefined))))
      .filter((root): root is string => root !== undefined);
    const inside = (root: string) => { const rel = relative(root, real); return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${'/'}`) && !rel.startsWith('..\\')); };
    if (!roots.some(inside)) throw new Error('only files in the manager\'s workdir (files/) or its attachments can be read');
  }
  return readFile(real, 'utf8');
}

async function contentOf(words: string[], values: ContentValues, io: ManagerCliIo, env: ManagerCliEnv): Promise<{ text: string; fromMessage?: string; allowPlaceholder?: true }> {
  if (values['attach-last-user-message'] && values['from-message']) fail('use --attach-last-user-message or --from-message, not both');
  if (values.file !== undefined && values.stdin) fail('use --file or --stdin, not both');
  let extra = '';
  if (values.file !== undefined) {
    try {
      extra = await (io.readFile ?? ((path: string) => readManagerFile(path, env)))(values.file);
    } catch (error) {
      fail(`cannot read ${values.file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else if (values.stdin) {
    extra = await (io.readStdin ?? readStdin)();
  }
  const fromMessage = values['attach-last-user-message'] ? 'last' : values['from-message'];
  return {
    text: [words.join(' ').trim(), extra.trim()].filter(Boolean).join('\n\n'),
    ...(fromMessage ? { fromMessage } : {}),
    ...(values['allow-placeholder'] ? { allowPlaceholder: true as const } : {}),
  };
}

const forwardedLine = (forwarded: ManagerForwarded): string =>
  `forwarded the user's message ${forwarded.messageId} verbatim: ${forwarded.chars} characters, ${forwarded.attachments} attachment${forwarded.attachments === 1 ? '' : 's'}`
  + (forwarded.skipped?.length ? `. Too large to forward, tell the user: ${forwarded.skipped.join(', ')}` : '');

export async function runManagerCommand(
  args: string[],
  env: ManagerCliEnv = process.env,
  io: ManagerCliIo = { fetch, log: console.log, error: console.error },
): Promise<number> {
  const [command, ...rest] = args;
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    const [topic, ...more] = rest;
    if (command === 'help' && topic && HELP[topic]) {
      io.log(HELP[helpKey(topic, more)] ?? USAGE);
      return 0;
    }
    io.log(USAGE);
    return command ? 0 : 2;
  }
  if (!(COMMANDS as readonly string[]).includes(command)) {
    io.error(`cez manager: unknown command '${command}'. Valid: ${COMMANDS.join(', ')}\n\n${USAGE}`);
    return 2;
  }
  const url = env.CEZ_API_URL?.replace(/\/+$/, '');
  if (wantsHelp(command, rest)) {
    const key = helpKey(command, rest);
    io.log(HELP[key] ?? USAGE);
    if (key === 'task create') io.log(await workflowNames(url, env, io, rest));
    return 0;
  }
  if (!url) {
    io.error(missingCockpitMessage({
      command: 'cez manager',
      example: 'CEZ_MANAGER_ID=<id> cez manager status',
      insideTask: 'this command only works inside a manager turn.',
    }, env));
    return 2;
  }
  if (!env.CEZ_MANAGER_ID) {
    io.error('cez manager: CEZ_MANAGER_ID is not set — every manager turn sets it.');
    return 2;
  }
  const base = `${url}/api/v1/workspace/managers/${encodeURIComponent(env.CEZ_MANAGER_ID)}`;

  const turnHeader: Record<string, string> = env.CEZ_MANAGER_TURN_TOKEN ? { [MANAGER_TURN_TOKEN_HEADER]: env.CEZ_MANAGER_TURN_TOKEN } : {};
  const call = async <T>(path: string, init?: { method: string; body?: unknown }): Promise<T> => {
    const headers = { ...turnHeader, ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}) };
    const response = await io.fetch(`${base}${path}`, {
      method: init?.method ?? 'GET',
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: unknown };
      throw new Error(typeof body.error === 'string' ? body.error : `${response.status} ${response.statusText}`);
    }
    return (await response.json()) as T;
  };
  const snapshot = () => call<ManagerSnapshot>('/snapshot');

  /**
   * The engine answers a repeat proposal with the card already waiting, not a new one. Said so,
   * or the agent tells the user to approve a card that sits far up the chat.
   */
  const propose = async (body: { action: Record<string, unknown>; reason?: string }, what: string) => {
    const before = await call<{ messages: Array<{ id: string; at: string }> }>('/messages?pending=1&limit=500');
    const proposed = await call<{ actionId: string; replaced?: string[]; alsoWaitingIn?: string[]; surfaced?: true; waitingOnChecks?: true; autoMerge?: { outcome: string; result: string } }>('/actions', { method: 'POST', body });
    if (proposed.waitingOnChecks) {
      io.log(`waiting on checks: ${what} has CI still running, and merges wait for checks here, so no card yet. cezar proposes it in this chat (or merges it, when merges are automatic) once the checks finish. Tell the user CI is still running; do not propose it again.`);
      return;
    }
    if (proposed.autoMerge && proposed.autoMerge.outcome !== 'fallback') {
      io.log(`${proposed.autoMerge.result}: merges are automatic in this workspace, so no card was needed. cezar already posted the result in the chat.`);
      return;
    }
    if (proposed.autoMerge) io.log(`not merged automatically: ${proposed.autoMerge.result}. cezar posted why in the chat; it now waits on a merge card instead.`);
    const waiting = before.messages.find((message) => message.id === proposed.actionId);
    io.log(proposed.surfaced
      ? `surfaced ${proposed.actionId}: ${what} now waits for the user's approval in this chat (reused the existing pending card; no duplicate was created).`
      : waiting
        ? `already pending ${proposed.actionId} (proposed ${waiting.at}): ${what} still waits for the user's approval on that card, earlier in the chat. No new card was added; point the user to it instead of asking again.`
        : `proposed ${proposed.actionId}: ${what} waits for the user's approval in the chat`);
    if (proposed.replaced?.length) io.log(`replaced ${proposed.replaced.join(', ')}: the older card for the same target was closed, only the new one waits.`);
    if (proposed.alsoWaitingIn?.length) io.log(`also waiting in ${proposed.alsoWaitingIn.join(', ')}: another manager's chat has a card for the same target. Either approval does it; say so to the user.`);
  };
  const printJson = (value: unknown) => io.log(JSON.stringify(value, null, 2));

  /** The named project, or the only connected one. */
  const projectOf = async (named: string | undefined): Promise<ManagerSnapshotProject> => {
    const { projects } = await snapshot();
    const found = named ? projects.find((project) => project.projectId === named) : projects.length === 1 ? projects[0] : undefined;
    if (found) return found;
    fail(named
      ? `this manager is not connected to project ${named}. Connected: ${projects.map((project) => project.projectId).join(', ') || 'none'}`
      : `name a project with --project. Connected: ${projects.map((project) => project.projectId).join(', ') || 'none'}`);
  };

  /** The named project, else the one whose snapshot holds the task, else the only connected one. */
  const projectForRun = async (named: string | undefined, runId: string): Promise<string> => {
    if (named) return (await projectOf(named)).projectId;
    const data = await snapshot();
    return data.projects.find((project) => project.tasks.some((task) => task.runId === runId || task.runId.startsWith(runId)))?.projectId
      ?? (await projectOf(undefined)).projectId;
  };

  try {
    switch (command) {
      case 'status':
      case 'attention':
      case 'tasks':
      case 'prs': {
        const { values } = parse(command, rest, { json: { type: 'boolean' }, project: { type: 'string' }, all: { type: 'boolean' } });
        const data = await snapshot();
        const projects = data.projects.filter((project) => !values.project || project.projectId === values.project);
        if (values.json) {
          if (command === 'status') printJson(data);
          else if (command === 'attention') printJson(data.attention);
          else if (command === 'tasks') printJson(projects.flatMap((project) => project.tasks.map((task) => ({ projectId: project.projectId, ...task }))));
          else printJson(projects.flatMap((project) => project.prs.map((pr) => ({ projectId: project.projectId, ...pr }))));
          return 0;
        }
        // Compact by default (spec 2026-11-21 § 2.4): finished work is history, read on demand.
        const lines: string[] = [];
        if (command === 'status' || command === 'attention') {
          const attention = values.all ? data.attention : data.attention.filter((item) => item.kind !== 'task-finished');
          const hidden = data.attention.length - attention.length;
          if (attention.length === 0) lines.push(hidden > 0 ? 'Nothing needs attention besides finished tasks.' : 'Nothing needs attention.');
          for (const item of attention) lines.push(`${item.kind}  ${item.projectId}  ${item.runId ?? (item.number !== undefined ? `#${item.number}` : '')}  ${item.title}${item.detail ? ` — ${item.detail}` : ''}`);
          if (hidden > 0) lines.push(`(${hidden} finished task${hidden === 1 ? '' : 's'} the user has not opened yet: --all lists them)`);
        }
        if (command === 'status' || command === 'tasks') {
          for (const project of projects) {
            const { shown, hidden } = values.all ? { shown: project.tasks, hidden: 0 } : recentTasks(project.tasks);
            for (const task of shown) {
              const facts = [
                task.startedBy === 'manager' ? `by ${task.startedByManager ?? 'a manager'}` : 'by the user',
                (task.model || task.actualModel) && `${taskModelLabel(task.model, task.actualModel)}${task.effort ? `/${task.effort}` : ''}`,
                task.prNumber !== undefined && `PR #${task.prNumber}`,
                task.childCount > 0 && `${task.childCount} dispatched`,
                task.agentSwitch,
              ].filter(Boolean).join(', ');
              lines.push(`${project.projectId}  ${task.runId}  ${task.status}  ${task.title}  (${facts})`);
            }
            if (hidden > 0) lines.push(`${project.projectId}: ${hidden} older finished task${hidden === 1 ? '' : 's'} not shown (--all lists them)`);
          }
        }
        if (command === 'status' && data.accounts?.length) {
          for (const account of data.accounts) {
            const flags = `--runner ${account.runner}${account.agentProfile ? ` --account ${account.agentProfile}` : ' (automatic account)'}`;
            lines.push(`account  ${flags}  ${account.label}  ${account.outOfLimitsUntil ? `out of usage limits until ${account.outOfLimitsUntil}` : 'has capacity'}`);
          }
        }
        if (command === 'status' || command === 'prs') {
          for (const project of projects) {
            if (project.prsUnavailable) lines.push(`${project.projectId}: pull requests unavailable — ${project.prsUnavailable}`);
            for (const pr of project.prs) lines.push(`${project.projectId}  #${pr.number}  ${pr.draft ? 'draft' : (pr.status ?? 'open')}${pr.mergeable === false ? '  conflicts' : ''}${pr.pushable === false ? '  no-push' : ''}  ${pr.title}`);
          }
        }
        for (const line of capped(lines, values.all ? undefined : OUTPUT_CHARS)) io.log(line);
        return 0;
      }

      case 'task': {
        const [sub, ...taskArgs] = rest;
        if (sub === 'create') {
          const { values, positionals } = parse('task create', taskArgs, {
            project: { type: 'string' }, title: { type: 'string' }, workflow: { type: 'string' },
            runner: { type: 'string' }, account: { type: 'string' }, model: { type: 'string' }, effort: { type: 'string' }, dispatch: { type: 'boolean' },
            pr: { type: 'string' }, new: { type: 'boolean' },
            ...GOAL_OPTIONS, ...CONTENT_OPTIONS,
          }, true);
          const effort = effortOf(values.effort);
          const pr = values.pr === undefined ? undefined : Number(values.pr.replace(/^#/, ''));
          if (pr !== undefined && !(Number.isSafeInteger(pr) && pr > 0)) fail(`--pr takes a pull request number, got "${values.pr}"`);
          if (pr !== undefined && values.new) fail('--pr and --new contradict each other: --pr continues that PR\'s task, --new never continues one');
          const filing = goalFiling(values, env);
          const { text: task, ...content } = await contentOf(positionals, values, io, env);
          if (!task && !content.fromMessage) fail('an objective is required: cez manager task create --project <id> "<objective>" (or --attach-last-user-message)');
          const project = await projectOf(values.project);
          const created = await call<ManagerCreateTaskResponse>('/tasks', {
            method: 'POST',
            body: {
              projectId: project.projectId,
              ...(task ? { task } : {}),
              ...content,
              ...(values.title ? { title: values.title } : {}),
              ...(values.workflow ? { workflow: values.workflow } : {}),
              ...(values.runner ? { runner: values.runner } : {}),
              ...(values.account ? { agentProfile: values.account } : {}),
              ...(values.model ? { model: values.model } : {}),
              ...(effort ? { effort } : {}),
              ...(values.dispatch ? { dispatch: true } : {}),
              ...(pr !== undefined ? { pr } : {}),
              ...(values.new ? { new: true } : {}),
              ...filing,
            },
          });
          if (created.continued) io.log(`continued: no new task — sent to the existing ${created.continued.kind} task for PR #${created.continued.prNumber}; rerun with --new to force a fresh task`);
          io.log(`[[task:${created.projectId}/${created.runId}]]`);
          if (created.forwarded) io.log(forwardedLine(created.forwarded));
          if (created.notice) io.log(created.notice);
          if (created.goal) io.log(goalLine(created.goal));
          if (created.agent) {
            const { agent } = created;
            io.log(`agent: --runner ${agent.runner}${agent.agentProfile ? ` --account ${agent.agentProfile}` : ' (automatic account)'} — ${agent.label}; ${agent.reason}`);
            // A warning means another allowed account is free: only this explicit one is waiting.
            if (agent.queuedUntil) {
              io.log(created.warning
                ? `queued: ${agent.label} is out of usage limits; the task starts when it resets at ${agent.queuedUntil}`
                : `queued: no allowed account has capacity; the task starts when ${agent.label} resets at ${agent.queuedUntil}`);
            }
          }
          if (created.warning) io.log(`warning: ${created.warning}`);
          return 0;
        }
        if (sub === 'files' || sub === 'log') {
          const { values, positionals } = parse(`task ${sub}`, taskArgs, {
            project: { type: 'string' }, json: { type: 'boolean' },
            ...(sub === 'log' ? { limit: { type: 'string' }, grep: { type: 'string' } } : {}),
          }, true);
          const [runId, ...extra] = positionals;
          if (!runId || extra.length > 0) fail(`usage: cez manager task ${sub} <run> [--project <id>]${sub === 'log' ? ' [--limit n] [--grep text]' : ''}`);
          const projectId = await projectForRun(values.project, runId);
          if (sub === 'files') {
            const files = await call<ManagerTaskFiles>(`/task-files?${new URLSearchParams({ projectId, runId })}`);
            if (values.json) {
              printJson(files);
              return 0;
            }
            io.log(`worktree ${files.worktreePath}${files.head ? ` at ${files.head.slice(0, 12)}` : ''}, compared with ${files.base.slice(0, 12)}`);
            if (files.files.length === 0) io.log('no changed files');
            for (const file of files.files) io.log(`${file.status}  ${file.absolutePath}`);
            if (files.truncated) io.log(`(more files not listed: Glob or Grep under ${files.worktreePath})`);
            return 0;
          }
          const { limit: rawLimit, grep } = values as { limit?: string; grep?: string };
          const limit = rawLimit === undefined ? undefined : Number(rawLimit);
          if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 200)) fail('--limit is a whole number from 1 to 200');
          const query = new URLSearchParams({ projectId, runId, ...(limit ? { limit: String(limit) } : {}), ...(grep ? { grep } : {}) });
          const log = await call<ManagerTaskLog>(`/task-log?${query}`);
          if (values.json) {
            printJson(log);
            return 0;
          }
          if (log.messages.length === 0) io.log(grep ? `no message of ${runId} contains “${grep}”` : `${runId} has no messages yet`);
          if (log.omitted) io.log(`(${log.omitted} older message${log.omitted === 1 ? '' : 's'} not shown: raise --limit or narrow with --grep)`);
          for (const message of log.messages) io.log(`[${message.at ?? ''} ${message.role}] ${message.text}`);
          return 0;
        }
        if (sub === 'say') {
          const { values, positionals } = parse('task say', taskArgs, { project: { type: 'string' }, model: { type: 'string' }, effort: { type: 'string' }, fresh: { type: 'boolean' }, ...CONTENT_OPTIONS }, true);
          const effort = effortOf(values.effort);
          const [runId, ...words] = positionals;
          const { text, ...content } = runId ? await contentOf(words, values, io, env) : { text: '' };
          if (!runId || (!text && !content.fromMessage)) fail('usage: cez manager task say --project <id> <run> "<text>" (or --attach-last-user-message)');
          const project = await projectOf(values.project);
          const sent = await call<ManagerTaskMessageResponse>('/task-message', {
            method: 'POST',
            body: { projectId: project.projectId, runId, ...(text ? { text } : {}), ...content, ...(values.model ? { model: values.model } : {}), ...(effort ? { effort } : {}), ...(values.fresh ? { freshContext: true } : {}) },
          });
          io.log(values.fresh ? `continued ${runId} in a fresh session` : `sent to ${runId}`);
          if (sent.forwarded) io.log(forwardedLine(sent.forwarded));
          if (sent.notice) io.log(sent.notice);
          return 0;
        }
        if (sub === 'cancel') {
          const { values, positionals } = parse('task cancel', taskArgs, { project: { type: 'string' }, reason: { type: 'string' } }, true);
          const [runId, ...extra] = positionals;
          if (!runId || extra.length > 0) fail('usage: cez manager task cancel --project <id> <run> [--reason "…"]');
          if (env.CEZ_MANAGER_TURN === 'watch') fail('a watch check is read-only: ask the user instead');
          const projectId = await projectForRun(values.project, runId);
          const result = await call<ManagerCancelTaskResponse>('/task-cancel', { method: 'POST', body: { projectId, runId, ...(values.reason ? { reason: values.reason } : {}) } });
          const children = result.children.length > 0 ? `, and ${result.children.length} dispatched task${result.children.length === 1 ? '' : 's'}: ${result.children.join(', ')}` : '';
          io.log(result.cancelled
            ? `cancelled ${result.runId}${children}. Its worktree and branch are kept.`
            : `${result.runId} is ${result.status}, so there was nothing to stop${children ? `; cancelled${children.slice(1)}` : ''}.`);
          return 0;
        }
        if (sub === 'switch' || sub === 'retry') {
          const { values, positionals } = parse(`task ${sub}`, taskArgs, {
            project: { type: 'string' }, runner: { type: 'string' }, account: { type: 'string' }, model: { type: 'string' }, effort: { type: 'string' },
          }, true);
          const [runId, ...extra] = positionals;
          if (!runId || extra.length > 0) fail(`usage: cez manager task ${sub} --project <id> <run> [--runner r] [--account id] [--model m] [--effort e]`);
          const effort = effortOf(values.effort);
          const { runner, account, model } = values;
          if (sub === 'switch' && !(runner || account || model || effort)) fail('choose at least one of --runner, --account, --model or --effort');
          if (env.CEZ_MANAGER_TURN === 'watch') fail('a watch check is read-only: ask the user instead');
          const projectId = await projectForRun(values.project, runId);
          const created = await call<ManagerCreateTaskResponse>(`/task-${sub}`, {
            method: 'POST', body: { projectId, runId, runner, agentProfile: account, model, effort },
          });
          io.log(`[[task:${created.projectId}/${created.runId}]]`);
          if (created.notice) io.log(created.notice);
          return 0;
        }
        if (sub === 'needs-you' || sub === 'retrying' || sub === 'clear-call') {
          const { values, positionals } = parse(`task ${sub}`, taskArgs, { project: { type: 'string' }, ...(sub === 'clear-call' ? {} : { why: { type: 'string' } }) }, true);
          const [runId, ...extra] = positionals;
          const why = (values as { why?: string }).why?.trim();
          if (!runId || extra.length > 0) fail(`usage: cez manager task ${sub} [--project <id>]${sub === 'clear-call' ? '' : ' [--why "…"]'} <run>`);
          if (sub === 'needs-you' && !why) fail('say what the user must do: cez manager task needs-you --why "…" <run>');
          if (why && why.length > 300) fail('--why is one line, up to 300 characters');
          if (env.CEZ_MANAGER_TURN === 'watch') fail('a watch check is read-only: ask the user instead');
          const projectId = await projectForRun(values.project, runId);
          const result = await call<ManagerFailureCallResponse>('/failure-call', {
            method: 'POST', body: { projectId, runId, call: sub === 'clear-call' ? null : sub, ...(why ? { why } : {}) },
          });
          io.log(sub === 'clear-call'
            ? `cleared your call on ${result.runId}`
            : sub === 'needs-you'
              ? `marked ${result.runId} needs you: it shows in the user's For you with your why`
              : `marked ${result.runId} retrying: it stays out of the user's For you. Retry it now (cez manager task retry)`);
          return 0;
        }
        if (sub === 'follow' || sub === 'unfollow') {
          const { values, positionals } = parse(`task ${sub}`, taskArgs, { project: { type: 'string' }, ...(sub === 'follow' ? GOAL_OPTIONS : {}) }, true);
          const [runId, ...extra] = positionals;
          if (!runId || extra.length > 0) fail(`usage: cez manager task ${sub} [--project <id>]${sub === 'follow' ? ' [--goal <id> | --no-goal]' : ''} <run>`);
          const filing = sub === 'follow' ? goalFiling(values, env, false) : {};
          const projectId = await projectForRun(values.project, runId);
          const followed = await call<ManagerFollowTaskResponse>('/follows', { method: 'POST', body: { projectId, runId, follow: sub === 'follow', ...filing } });
          io.log(sub === 'follow'
            ? `following ${runId}: cezar posts its card here when it finishes, fails or needs the user, then wakes you`
            : `no longer following ${runId}`);
          if (followed.notice) io.log(followed.notice);
          if (followed.goal) io.log(goalLine(followed.goal));
          return 0;
        }
        // `task cancel` on an older cockpit, or a typo, must not be read as a run id.
        if (sub !== undefined && !sub.startsWith('-') && !RUN_ID_LIKE.test(sub)) {
          fail(`unknown subcommand '${sub}' for 'task'. Valid: ${TASK_SUBCOMMANDS.join(', ')}, or a run id. See: cez manager task --help`);
        }
        const { values, positionals } = parse('task', rest, { project: { type: 'string' } }, true);
        const runId = positionals[0];
        if (!runId || positionals.length > 1) fail('usage: cez manager task <run> [--project <id>]');
        const projectId = await projectForRun(values.project, runId);
        printJson(await call(`/task?${new URLSearchParams({ projectId, runId })}`));
        return 0;
      }

      case 'goal': {
        const [sub, ...goalArgs] = rest;
        if (sub === 'propose-completion') {
          const { values } = parse('goal propose-completion', goalArgs, { evidence: { type: 'string' }, file: { type: 'string' } });
          if (!env.CEZ_GOAL_ID || !env.CEZ_MANAGER_TURN_TOKEN) fail('propose completion from the goal’s chat turn');
          if ((values.evidence === undefined) === (values.file === undefined)) fail('name exactly one of --evidence or --file');
          const evidence = (values.evidence ?? await (io.readFile ?? ((path: string) => readManagerFile(path, env)))(values.file!)).trim();
          const { actionId } = await call<ProposeGoalCompletionResponse>(`/goals/${encodeURIComponent(env.CEZ_GOAL_ID)}/completion-proposals`, {
            method: 'POST',
            body: { evidence },
          });
          io.log(`Completion proposal ${actionId} waits for the user's decision in this goal's reply box.`);
          return 0;
        }
        if (sub === 'propose-cleanup') {
          const { values } = parse('goal propose-cleanup', goalArgs, {
            mode: { type: 'string' },
            goals: { type: 'string' },
            into: { type: 'string' },
            reason: { type: 'string' },
          });
          const usage = 'usage: cez manager goal propose-cleanup --mode merge|merge-and-delete|delete --goals <id1,id2,…> [--into <goal id>] [--reason "…"]';
          const mode = values.mode;
          if (mode !== 'merge' && mode !== 'merge-and-delete' && mode !== 'delete') fail(`--mode must be merge, merge-and-delete, or delete. ${usage}`);
          const goalIds = (values.goals ?? '').split(',').map((entry) => entry.trim()).filter(Boolean);
          if (goalIds.length === 0) fail(`name at least one goal id with --goals. ${usage}`);
          const targetGoalId = mode === 'delete' ? undefined : (values.into?.trim() || env.CEZ_GOAL_ID);
          if (mode !== 'delete' && !targetGoalId) fail(`name the target goal with --into <goal id>. ${usage}`);
          await propose({
            action: {
              type: 'cleanup-goals',
              mode,
              goalIds,
              ...(targetGoalId ? { targetGoalId } : {}),
              ...(env.CEZ_GOAL_ID ? { goalId: env.CEZ_GOAL_ID } : {}),
            },
            ...(values.reason?.trim() ? { reason: values.reason.trim() } : {}),
          }, `goal cleanup (${mode}, ${goalIds.length} ${goalIds.length === 1 ? 'goal' : 'goals'})`);
          return 0;
        }
        const goals = async () => (await call<GoalListResponse>('/goals')).goals;
        if (sub === 'create') {
          const { values, positionals } = parse('goal create', goalArgs, {
            title: { type: 'string' }, purpose: { type: 'string' }, kind: { type: 'string' }, projects: { type: 'string' }, 'from-message': { type: 'string' },
            step: { type: 'string', multiple: true }, ask: { type: 'string', multiple: true }, done: { type: 'string', multiple: true },
          }, true);
          // A bare title works too: `goal create "Make search faster"`.
          const title = (values.title ?? positionals.join(' ')).trim();
          if (!title || (values.title !== undefined && positionals.length > 0)) fail('usage: cez manager goal create --title "…" [--purpose "…"] [--step "…"]… [--ask "…"]… [--done "…"]… [--kind once|ongoing] [--projects a,b] [--from-message <id>|last]');
          if (title.length > 160) fail('--title is up to 160 characters: keep it short, put the rest in --purpose');
          if (values.kind !== undefined && values.kind !== 'once' && values.kind !== 'ongoing') fail('--kind is once or ongoing');
          if (env.CEZ_MANAGER_TURN === 'watch') fail('a watch check is read-only: ask the user instead');
          const projects = values.projects?.split(',').map((project) => project.trim()).filter(Boolean);
          // The opening summary's lists (goal opening variant B): blank lines drop, each capped as the route caps it.
          const lines = (flag: 'step' | 'ask' | 'done') => {
            const kept = (values[flag] ?? []).map((line) => line.trim()).filter(Boolean);
            if (kept.length > 10) fail(`--${flag} is up to 10 lines`);
            if (kept.some((line) => line.length > 300)) fail(`each --${flag} is up to 300 characters`);
            return kept;
          };
          const [steps, asks, done] = [lines('step'), lines('ask'), lines('done')];
          const opening = { ...(steps.length ? { steps } : {}), ...(asks.length ? { asks } : {}), ...(done.length ? { done } : {}) };
          if (projects?.length) {
            const connected = (await snapshot()).projects.map((project) => project.projectId);
            const unknown = projects.filter((project) => !connected.includes(project));
            if (unknown.length) fail(`this manager is not connected to ${unknown.join(', ')}. Connected: ${connected.join(', ') || 'none'}`);
          }
          const { goal } = await call<GoalResponse>('/goals', {
            method: 'POST',
            body: {
              title,
              ...(values.purpose?.trim() ? { purpose: values.purpose.trim() } : {}),
              ...(values.kind ? { kind: values.kind } : {}),
              ...(projects?.length ? { projects } : {}),
              ...(values['from-message'] ? { fromMessage: values['from-message'] } : {}),
              ...(Object.keys(opening).length ? { opening } : {}),
            },
          });
          io.log(goal.id);
          io.log(`created goal “${goal.title}” (${goal.id}). File the work under it now: cez manager task create --goal ${goal.id} …, or goal link --goal ${goal.id} <run>`);
          return 0;
        }
        if (sub === 'list') {
          const { values } = parse('goal list', goalArgs, { json: { type: 'boolean' } });
          const list = await goals();
          if (values.json) printJson(list.map(({ id, title, status, kind, taskCount }) => ({ id, title, status, kind, taskCount })));
          else if (list.length === 0) io.log('This workspace has no goals.');
          else for (const goal of list) io.log(`${goal.id}  ${goal.status}  ${goal.title}  (${goal.taskCount} task${goal.taskCount === 1 ? '' : 's'})`);
          return 0;
        }
        if (sub === 'link' || sub === 'unlink') {
          const { values, positionals } = parse(`goal ${sub}`, goalArgs, { goal: { type: 'string' }, project: { type: 'string' }, approved: { type: 'string' } }, true);
          const [run, ...extra] = positionals;
          const usage = `usage: cez manager goal ${sub} --goal <id> [--project <id>] [--approved <card>] <run>`;
          if (!values.goal || !run || extra.length > 0) fail(usage);
          if (env.CEZ_MANAGER_TURN === 'watch') fail('a watch check is read-only: ask the user instead');
          const list = await goals();
          const goal = list.find((candidate) => candidate.id === values.goal);
          if (!goal) fail(`no goal ${values.goal} in this workspace. Its goals: ${list.map((other) => `${other.id} (${other.title})`).join(', ') || 'none'}`);
          const projectId = await projectForRun(values.project, run);
          // A short id is completed from the snapshot: a link holds the full run id.
          const tasks = (await snapshot()).projects.find((project) => project.projectId === projectId)?.tasks ?? [];
          const matches = tasks.filter((task) => task.runId === run || task.runId.startsWith(run));
          const runId = matches.length === 1 ? matches[0]!.runId : run;
          if (sub === 'link' && matches.length !== 1) fail(matches.length === 0 ? `no task ${run} in ${projectId}` : `${run} matches ${matches.length} tasks in ${projectId}: give more of its id`);
          // A task of the user's goal chat stays there, as `task create` work does; the engine enforces it too.
          const here = env.CEZ_TURN_TRIGGER === 'user' ? list.find((candidate) => candidate.id === env.CEZ_GOAL_ID) : undefined;
          const inHere = here?.taskRefs.some((ref) => ref.projectId === projectId && ref.runId === runId) ?? false;
          if (inHere && !values.approved && (sub === 'link' ? goal.id !== here!.id : goal.id === here!.id)) fail(KEEP_IN_GOAL);
          const body = { goalId: goal.id, projectId, runId, ...(sub === 'unlink' ? { unlink: true } : {}), ...(values.approved ? { approved: values.approved } : {}) };
          await call<ManagerGoalTaskResponse>('/goal-task', { method: 'POST', body });
          if (sub === 'link') {
            io.log(`filed [[task:${projectId}/${runId}]] under goal “${goal.title}” (${goal.id}); it left any other goal it was in`);
          } else {
            io.log(`took ${runId} out of goal “${goal.title}” (${goal.id})`);
          }
          return 0;
        }
        if (sub === 'routine') {
          const usage = 'usage: cez manager goal routine link|unlink [--goal <id>] <routine>   (or: goal routine --list)';
          // Options may come before the action: `goal routine --goal g link r`.
          const { values, positionals: words } = parse('goal routine', goalArgs, { goal: { type: 'string' }, list: { type: 'boolean' } }, true);
          const [action, ...positionals] = words;
          const { routines } = await call<RoutinesResponse>('/routines');
          if (values.list) {
            if (routines.length === 0) io.log('This workspace has no routines.');
            for (const routine of routines) io.log(`${routine.id}  ${routine.enabled ? 'on    ' : 'paused'}  ${routine.name}  (${routine.goalId ? `goal ${routine.goalId}` : 'no goal'})`);
            return 0;
          }
          if (action !== 'link' && action !== 'unlink') fail(usage);
          const [wanted, ...extra] = positionals;
          if (!wanted || extra.length > 0) fail(usage);
          if (env.CEZ_MANAGER_TURN === 'watch') fail('a watch check is read-only: ask the user instead');
          const goalId = values.goal ?? env.CEZ_GOAL_ID;
          if (!goalId) fail(`name the goal with --goal: this turn is not in a goal chat. ${usage}`);
          const list = await goals();
          const goal = list.find((candidate) => candidate.id === goalId);
          if (!goal) fail(`no goal ${goalId} in this workspace. Its goals: ${list.map((other) => `${other.id} (${other.title})`).join(', ') || 'none'}`);
          const routine = pickRoutine(routines, wanted);
          if ('error' in routine) fail(routine.error);
          if (action === 'unlink') {
            if (routine.goalId !== goal.id) fail(`${routine.name} (${routine.id}) is not in goal “${goal.title}”`);
            await call<GoalResponse>(`/goals/${encodeURIComponent(goal.id)}/routines/${encodeURIComponent(routine.id)}`, { method: 'DELETE' });
            io.log(`took routine “${routine.name}” (${routine.id}) out of goal “${goal.title}” (${goal.id}); it still runs`);
            return 0;
          }
          const source = routine.source;
          const projectIds = routine.target.kind === 'run-task' ? routine.target.projectIds : undefined;
          const body = source.kind === 'automation'
            ? { kind: 'automation', projectId: source.projectId, automationId: source.automationId, ...(projectIds?.length ? { projectIds } : {}) }
            : { kind: 'manager-job', jobId: source.jobId };
          await call<GoalResponse>(`/goals/${encodeURIComponent(goal.id)}/routines`, { method: 'POST', body });
          io.log(`filed routine “${routine.name}” (${routine.id}) under goal “${goal.title}” (${goal.id}); the tasks it starts show there${routine.goalId && routine.goalId !== goal.id ? `, and it left goal ${routine.goalId}` : ''}`);
          return 0;
        }
        if (sub === 'item') {
          const [action, ...itemArgs] = goalArgs;
          const ITEM_USAGE = 'usage: cez manager goal item add|move|link|done|remove|list|complete-removal [--goal <id>] … (see: cez manager goal item --help)';
          // In a goal chat the goal defaults to that chat's, as `task create` files there.
          const goalOf = async (named: string | undefined) => {
            const goalId = named ?? env.CEZ_GOAL_ID;
            if (!goalId) fail(`name the goal with --goal: this turn is not in a goal chat. ${ITEM_USAGE}`);
            const list = await goals();
            const goal = list.find((candidate) => candidate.id === goalId);
            if (!goal) fail(`no goal ${goalId} in this workspace. Its goals: ${list.map((other) => `${other.id} (${other.title})`).join(', ') || 'none'}`);
            return goal;
          };
          /** `<projectId>/<runId>`, or a run id (short ids completed from the snapshot) with --project or found there. */
          const taskOf = async (spec: string, project: string | undefined): Promise<{ projectId: string; runId: string }> => {
            const slash = spec.indexOf('/');
            const run = slash > 0 ? spec.slice(slash + 1) : spec;
            const projectId = slash > 0 ? spec.slice(0, slash) : await projectForRun(project, spec);
            const tasks = (await snapshot()).projects.find((entry) => entry.projectId === projectId)?.tasks ?? [];
            const matches = tasks.filter((task) => task.runId === run || task.runId.startsWith(run));
            if (matches.length > 1 && !matches.some((task) => task.runId === run)) fail(`${run} matches ${matches.length} tasks in ${projectId}: give more of its id`);
            return { projectId, runId: matches.find((task) => task.runId === run)?.runId ?? matches[0]?.runId ?? run };
          };
          const itemPath = (goalId: string, itemId?: string) =>
            `/goals/${encodeURIComponent(goalId)}/items${itemId ? `/${encodeURIComponent(itemId)}` : ''}`;
          const describe = (item: GoalChecklistPriorityItem) =>
            `${item.id}  ${item.done ? `done${item.doneBy === 'landed' ? ' (its task landed)' : item.doneBy === 'goal-pr' ? ' (in goal PR)' : item.doneBy ? ` (by the ${item.doneBy})` : ''}` : 'open'}  ${item.title}`
            + (item.task ? `  [[task:${item.task.projectId}/${item.task.runId}]]` : '')
            + (item.fromMessageId ? `  raised in message ${item.fromMessageId}` : '')
            + (item.kind ? '  (derived)' : '')
            + (item.finalRole ? `  (final: ${item.finalRole})` : '')
            + (item.tryIt ? `  ready to try: ${item.tryIt.target}` : '')
            + (item.tryVerdict ? `  (user: ${item.tryVerdict.verdict === 'good' ? 'looks good' : `not yet${item.tryVerdict.note ? ` — ${item.tryVerdict.note}` : ''}`})` : '');
          if (action === 'complete-removal') {
            const { positionals: [requestId, ...extra] } = parse('goal item', itemArgs, {}, true);
            if (!requestId || extra.length) fail('usage: cez manager goal item complete-removal <request-id>');
            if (!env.CEZ_GOAL_ID || !env.CEZ_MANAGER_TURN_TOKEN) fail('The request must be handled during its goal manager turn.');
            await call<GoalItemRemovalCompleteResponse>(`/goals/${encodeURIComponent(env.CEZ_GOAL_ID)}/complete-item-removal`, {
              method: 'POST', body: { requestId },
            });
            io.log('Removed the requested checklist item. Its worktree and branch are kept.');
            return 0;
          }
          if (action === 'list') {
            const { values } = parse('goal item', itemArgs, { goal: { type: 'string' }, json: { type: 'boolean' } });
            const goal = await goalOf(values.goal);
            const detail = await call<GoalDetailResponse>(`/goals/${encodeURIComponent(goal.id)}`);
            const items = detail.checklistPriorities ?? goal.checklist?.mine ?? [];
            if (values.json) printJson(items);
            else if (items.length === 0) io.log(`goal “${goal.title}” (${goal.id}) has no checklist items. Add one: cez manager goal item add "<short title>"`);
            else for (const item of items) io.log(describe(item));
            return 0;
          }
          if (env.CEZ_MANAGER_TURN === 'watch' && action !== undefined && ['add', 'move', 'link', 'done', 'remove', 'try'].includes(action)) fail('a watch check is read-only: ask the user instead');
          if (action === 'try') {
            const { values, positionals } = parse('goal item', itemArgs, { goal: { type: 'string' }, target: { type: 'string' }, label: { type: 'string' }, note: { type: 'string' }, clear: { type: 'boolean' } }, true);
            const [itemId, ...extra] = positionals;
            const usage = 'usage: cez manager goal item try [--goal <id>] <item id> --target <path-or-url> [--label "…"] [--note "…"] (or: try --clear <item id>)';
            if (!itemId || extra.length > 0) fail(usage);
            if (values.clear && (values.target !== undefined || values.label !== undefined || values.note !== undefined)) fail(`--clear takes no --target, --label or --note. ${usage}`);
            const target = values.target?.trim();
            if (!values.clear && !target) fail(usage);
            if (target && !isGoalTryItTarget(target)) fail(`--target must be an in-app path starting with / (e.g. /ws/…) or an http(s) URL, not '${target}'`);
            const goal = await goalOf(values.goal);
            if (!(goal.checklist?.mine ?? []).some((item) => item.id === itemId)) {
              fail(`no checklist item ${itemId} in goal ${goal.id}. Its items: ${(goal.checklist?.mine ?? []).map((item) => `${item.id} (${item.title})`).join(', ') || 'none'}`);
            }
            const label = values.label?.trim();
            const note = values.note?.trim();
            const tryIt = values.clear ? null : { target: target!, ...(label ? { label } : {}), ...(note ? { note } : {}) };
            const { item } = await call<GoalChecklistItemResponse>(itemPath(goal.id, itemId), { method: 'PATCH', body: { tryIt } });
            io.log(tryIt
              ? `${item.id} is ready to try: For you shows “${item.title}” with a button to ${tryIt.target}. The user's Looks good or Not yet lands in this chat; it does not tick the item`
              : `${item.id} is no longer ready to try`);
            return 0;
          }
          if (action === 'add') {
            const { values, positionals } = parse('goal item', itemArgs, { goal: { type: 'string' }, task: { type: 'string' }, project: { type: 'string' }, 'from-message': { type: 'string' }, ...checklistPlacementOptions }, true);
            const title = positionals.join(' ').trim();
            if (!title) fail(`usage: cez manager goal item add [--goal <id>] [--task <projectId>/<runId>] [--from-message <id>|last] ${CHECKLIST_ADD_PLACEMENT} "<short title>"`);
            const placement = checklistPlacement(values);
            const goal = await goalOf(values.goal);
            const task = values.task ? await taskOf(values.task, values.project) : undefined;
            const added = await call<GoalChecklistItemResponse>(itemPath(goal.id), {
              method: 'POST',
              body: { title, addedBy: 'manager', ...(task ? { task } : {}), ...(values['from-message'] ? { fromMessageId: values['from-message'] } : {}), ...(placement ? { placement } : {}) },
            });
            const { item } = added;
            io.log(`added ${item.id} to goal “${goal.title}” (${goal.id}): ${item.title}`
              + (item.task ? `, linked to [[task:${item.task.projectId}/${item.task.runId}]]; it ticks itself when that task's work lands` : '; link the task that fixes it with: cez manager goal item link --task <projectId>/<runId> ' + item.id)
              + (item.fromMessageId ? `. Raised in message ${item.fromMessageId}` : ''));
            return 0;
          }
          if (action === 'move') {
            const { values, positionals } = parse('goal item', itemArgs, { goal: { type: 'string' }, ...checklistPlacementOptions, bottom: { type: 'boolean', multiple: true } }, true);
            const [itemId, ...extra] = positionals;
            const placement = checklistPlacement(values);
            if (values.bottom && (values.bottom.length > 1 || placement)) fail('choose exactly one placement flag');
            if (!itemId || extra.length > 0 || (!placement && !values.bottom)) {
              fail(`usage: cez manager goal item move [--goal <id>] ${CHECKLIST_MOVE_PLACEMENT} <item>`);
            }
            const goal = await goalOf(values.goal);
            await call<GoalResponse>(`/goals/${encodeURIComponent(goal.id)}/checklist-order`, {
              method: 'PATCH',
              body: { itemId, placement: placement ?? { bottom: true } },
            });
            io.log(`moved ${itemId} in goal “${goal.title}” (${goal.id})`);
            return 0;
          }
          if (action === 'link' || action === 'done' || action === 'remove') {
            const { values, positionals } = parse('goal item', itemArgs, { goal: { type: 'string' }, ...(action === 'link' ? { task: { type: 'string' }, project: { type: 'string' } } : {}) }, true);
            const [itemId, ...extra] = positionals;
            const taskSpec = (values as { task?: string }).task;
            if (!itemId || extra.length > 0 || (action === 'link' && !taskSpec)) {
              fail(`usage: cez manager goal item ${action} [--goal <id>]${action === 'link' ? ' --task <projectId>/<runId>' : ''} <item id>`);
            }
            const goal = await goalOf(values.goal);
            if (!(goal.checklist?.mine ?? []).some((item) => item.id === itemId)) {
              // Routine, PR, task and gap rows are not stored items: `done` ticks them through the manager tick route.
              const rows = action === 'done' ? (await call<GoalDetailResponse>(`/goals/${encodeURIComponent(goal.id)}`)).checklistPriorities ?? [] : [];
              const row = rows.find((candidate) => candidate.id === itemId);
              if (row) {
                if (!row.done) await call<GoalResponse>(`${itemPath(goal.id, itemId)}/tick`, { method: 'POST' });
                io.log(`${row.done ? 'already ticked' : 'ticked'} ${itemId} in goal “${goal.title}”: ${row.title}`);
                return 0;
              }
              // A done gap, PR or task row leaves the list (`goal-priorities.ts`); its tick stays on the goal.
              if (action === 'done' && goal.checklist?.ticked?.[itemId] === true) {
                io.log(`already ticked ${itemId} in goal “${goal.title}”`);
                return 0;
              }
              const known = action === 'done' ? rows : goal.checklist?.mine ?? [];
              fail(`no checklist item ${itemId} in goal ${goal.id}. Its items: ${known.map((item) => `${item.id} (${item.title})`).join(', ') || 'none'}`);
            }
            if (action === 'remove') {
              await call<GoalResponse>(itemPath(goal.id, itemId), { method: 'DELETE' });
              io.log(`removed ${itemId} from goal “${goal.title}” (${goal.id})`);
              return 0;
            }
            const body = action === 'done'
              ? { done: true, by: 'manager' as const }
              : { task: await taskOf(taskSpec!, (values as { project?: string }).project) };
            const { item } = await call<GoalChecklistItemResponse>(itemPath(goal.id, itemId), { method: 'PATCH', body });
            io.log(action === 'done'
              ? `ticked ${item.id} in goal “${goal.title}”: ${item.title}`
              : `linked ${item.id} to [[task:${item.task!.projectId}/${item.task!.runId}]]; it ticks itself when that task's work lands${item.done ? ' (it already has: ticked)' : ''}`);
            return 0;
          }
          fail(`unknown subcommand '${action ?? ''}' for 'goal item'. Valid: add, move, link, done, remove, list, complete-removal, try. See: cez manager goal item --help`);
        }
        if (sub === 'color') {
          const { positionals } = parse('goal color', goalArgs, {}, true);
          const usage = `usage: cez manager goal color [<goal id>] <${GOAL_COLORS.join('|')}|default>`;
          const [first, second, ...extra] = positionals;
          const goalId = second !== undefined ? first : env.CEZ_GOAL_ID;
          const name = second ?? first;
          if (!name || extra.length > 0) fail(usage);
          if (!goalId) fail(`name the goal: this turn is not in a goal chat. ${usage}`);
          const color = name === 'default' ? null : goalColorSchema.safeParse(name).data;
          if (color === undefined) fail(`unknown color ${name}. ${usage}`);
          if (env.CEZ_MANAGER_TURN === 'watch') fail('a watch check is read-only: ask the user instead');
          const list = await goals();
          const goal = list.find((candidate) => candidate.id === goalId);
          if (!goal) fail(`no goal ${goalId} in this workspace. Its goals: ${list.map((other) => `${other.id} (${other.title})`).join(', ') || 'none'}`);
          await call<GoalResponse>(`/goals/${encodeURIComponent(goal.id)}`, { method: 'PATCH', body: { color } });
          io.log(color ? `goal “${goal.title}” (${goal.id}) is ${color} now` : `goal “${goal.title}” (${goal.id}) has the default color again`);
          return 0;
        }
        fail(`unknown subcommand '${sub ?? ''}' for 'goal'. Valid: ${GOAL_SUBCOMMANDS.join(', ')}. See: cez manager goal --help`);
      }

      case 'rename': {
        const name = rest.join(' ').trim();
        if (!name) fail('usage: cez manager rename "<role>"');
        if (env.CEZ_MANAGER_TURN === 'watch') fail('a watch check is read-only: ask the user instead');
        await call('', { method: 'PATCH', body: { name } });
        io.log(`renamed to ${name}`);
        return 0;
      }

      case 'workflows': {
        const { values } = parse('workflows', rest, { project: { type: 'string' }, json: { type: 'boolean' } });
        const project = await projectOf(values.project);
        const response = await io.fetch(`${url}/api/v1/p/${encodeURIComponent(project.projectId)}/workflows`);
        if (!response.ok) fail(`${response.status} ${response.statusText}`);
        const data = (await response.json()) as { workflows?: WorkflowRow[] };
        const workflows = data.workflows ?? [];
        // A cockpit that does not report capabilities yet gets its raw list, as before.
        if (values.json || !workflows.some((workflow) => workflow.capabilities)) {
          printJson(data);
          return 0;
        }
        for (const workflow of workflows) io.log(workflowLine(workflow));
        return 0;
      }

      case 'merge': {
        const { values, positionals } = parse('merge', rest, { project: { type: 'string' }, method: { type: 'string' }, title: { type: 'string' }, reason: { type: 'string' }, goal: { type: 'string' } }, true);
        const number = Number(positionals[0]);
        if (!Number.isInteger(number) || number <= 0) fail('usage: cez manager merge --project <id> <number>');
        const project = await projectOf(values.project);
        const goalId = values.goal?.trim() || env.CEZ_GOAL_ID;
        await propose({
          action: {
            type: 'merge-pr',
            projectId: project.projectId,
            number,
            ...(values.title ? { title: values.title } : {}),
            ...(values.method ? { method: values.method } : {}),
            ...(goalId ? { goalId } : {}),
          },
          ...(values.reason ? { reason: values.reason } : {}),
        }, `merging #${number}`);
        return 0;
      }

      case 'automation': {
        const projectAt = rest.indexOf('--project');
        const named = projectAt >= 0 ? rest[projectAt + 1] : undefined;
        const forwarded = projectAt >= 0 ? rest.filter((_, index) => index !== projectAt && index !== projectAt + 1) : rest;
        const project = await projectOf(named);
        const [sub, ...subArgs] = forwarded;
        if (sub === 'enable') {
          const automationId = subArgs[0];
          if (!automationId) fail('usage: cez manager automation --project <id> enable <automation id>');
          await propose({ action: { type: 'enable-automation', projectId: project.projectId, automationId } }, `enabling ${automationId}`);
          return 0;
        }
        if (forwarded.includes('--enable')) fail('a manager creates automations paused: drop --enable, then propose it with `cez manager automation enable <id>`');
        if (forwarded.includes('--execute') || (sub && REFUSED_AUTOMATION.has(sub))) fail('a manager cannot launch or delete automations: ask the user to do it in the cockpit');
        if (env.CEZ_MANAGER_TURN === 'watch' && !(sub && READ_ONLY_AUTOMATION.has(sub))) fail('a watch check is read-only: ask the user instead');
        if (!(sub && READ_ONLY_AUTOMATION.has(sub)) && managerAccessOf(await call<Manager>(''), project.projectId) === 'read') {
          fail(`${project.projectId} is read-only for this manager: it cannot set up automations there`);
        }
        // What it creates reports its results to this chat unless it passes --no-report.
        return runAutomationCommand(forwarded, { ...env, CEZ_PROJECT_ID: project.projectId }, io, { neverEnable: true, reportTo: env.CEZ_MANAGER_ID });
      }

      case 'job': {
        const [sub, ...jobArgs] = rest;
        if (sub === 'list') {
          const summary = await call<{ jobs: unknown[] }>('');
          printJson(summary.jobs);
          return 0;
        }
        if (sub === 'run') {
          if (!jobArgs[0]) fail('usage: cez manager job run <id>');
          // Only a chat turn runs a job by hand (#2616); the server decides from the turn token, this only says it sooner.
          if (env.CEZ_MANAGER_TURN === 'job' || env.CEZ_MANAGER_TURN === 'watch' || isRoutineTaskEnv(env)) fail('a job or watch turn, or a routine, cannot run a job: say it is worth running and let the user click Run now');
          await call(`/jobs/${encodeURIComponent(jobArgs[0])}/run`, { method: 'POST' });
          io.log(`job ${jobArgs[0]} queued: it runs as soon as this turn ends`);
          return 0;
        }
        if (sub === 'remove') {
          if (!jobArgs[0]) fail('usage: cez manager job remove <id>');
          await call(`/jobs/${encodeURIComponent(jobArgs[0])}`, { method: 'DELETE' });
          io.log(`removed job ${jobArgs[0]}`);
          return 0;
        }
        if (sub === 'add') {
          const { values, positionals } = parse('job add', jobArgs, { name: { type: 'string' }, every: { type: 'string' }, cron: { type: 'string', multiple: true }, tz: { type: 'string' }, goal: { type: 'string' } }, true);
          const prompt = positionals.join(' ').trim();
          const crons = values.cron ?? [];
          if (crons.length && values.every) fail('give --every <minutes> OR --cron "<expr>", not both');
          if (values.tz && !crons.length) fail('--tz applies to --cron only');
          // A scheduled job still stores a daily interval, so an older cezar can read it.
          const everyMinutes = crons.length ? 1440 : Number(values.every);
          if (!values.name || !prompt || !Number.isInteger(everyMinutes)) fail('usage: cez manager job add --name <name> (--every <minutes> | --cron "<expr>" [--tz <zone>]) [--goal <goal id>] "<prompt>"');
          const schedules = crons.map((expr) => {
            const result = scheduleFromCron(expr);
            if ('error' in result) fail(`--cron "${expr}": ${result.error}`);
            return (result as { schedule: AutomationSchedule }).schedule;
          });
          const scheduleIssue = crons.length ? jobScheduleIssue({ schedules, ...(values.tz ? { timeZone: values.tz } : {}) }) : null;
          if (scheduleIssue) fail(`--cron: ${scheduleIssue}`);
          // In a goal chat the job serves that goal; without one it stays a workspace job until linked.
          const goalId = values.goal?.trim() || env.CEZ_GOAL_ID;
          await propose({ action: { type: 'add-job', name: values.name, prompt, everyMinutes, ...(schedules.length ? { schedules } : {}), ...(values.tz ? { timeZone: values.tz } : {}), ...(goalId ? { goalId } : {}) } }, `the job ${values.name}`);
          if (!goalId) io.log('no goal named: approval links it only to a recurring goal with no routines that clearly fits it. Pass --goal <goal id> to choose the goal it serves');
          return 0;
        }
        fail(sub === undefined
          ? `usage: cez manager job ${JOB_SUBCOMMANDS.join('|')}`
          : `unknown subcommand '${sub}' for 'job'. Valid: ${JOB_SUBCOMMANDS.join(', ')}. See: cez manager job --help`);
      }
      // falls through: `fail` never returns

      case 'memory': {
        const [sub, ...memoryArgs] = rest;
        if (sub === 'list') {
          const { values } = parse('memory list', memoryArgs, { ...MEMORY_SCOPE_OPTIONS, json: { type: 'boolean' }, why: { type: 'boolean' } });
          const memory = await call<ManagerMemoryResponse>(memoryScopePath(values, env));
          const entries = values.why ? memory.entries : memory.entries.map(({ why, ...entry }) => entry);
          if (values.json) printJson({ ...memory, entries });
          else if (entries.length === 0) io.log('Memory is empty.');
          else for (const entry of entries) io.log(memoryEntryLine(entry));
          return 0;
        }
        if (sub === 'show') {
          const { values, positionals: [key, ...extra] } = parse('memory show', memoryArgs, MEMORY_SCOPE_OPTIONS, true);
          if (!key || extra.length > 0) fail('usage: cez manager memory show <key> [--goal <id> | --workspace]');
          const memory = await call<ManagerMemoryResponse>(memoryScopePath(values, env));
          const entry = memory.entries.find((candidate) => candidate.key === key);
          if (!entry) fail(`no memory "${key}"`);
          io.log(memoryEntryLine(entry));
          return 0;
        }
        if (sub === 'compact') {
          const { values } = parse('memory compact', memoryArgs, { ...MEMORY_SCOPE_OPTIONS, json: { type: 'boolean' } });
          const review = await call<ManagerMemoryCompaction>(`${memoryScopePath(values, env)}/compact`);
          if (values.json) {
            printJson(review);
            return 0;
          }
          io.log(`Current rules (${review.entries.length}/${review.limits.entries} entries, ${review.usedBytes}/${review.limits.bytes} bytes)`);
          for (const entry of review.entries) io.log(memoryEntryLine(entry));
          for (const { source, keys } of review.duplicates) io.log(`Likely duplicates with ${source}: ${keys.join(', ')}`);
          if (review.longest.length) io.log(`Longest rules: ${review.longest.map(({ key, bytes }) => `${key} (${bytes} bytes)`).join(', ')}`);
          if (review.retry) io.log(`After reviewing and editing the rules, retry "${review.retry.key}" with --after-compact ${review.retry.token}.`);
          return 0;
        }
        if (sub === 'set' || sub === 'remove') {
          if (env.CEZ_MANAGER_TURN === 'watch') fail('a watch check is read-only: ask the user instead');
        }
        if (sub === 'set') {
          const { values, positionals } = parse('memory set', memoryArgs, {
            ...MEMORY_SCOPE_OPTIONS,
            kind: { type: 'string' }, why: { type: 'string' }, 'after-compact': { type: 'string' },
          }, true);
          const [key, ...words] = positionals;
          const text = words.join(' ').trim();
          const kind = managerMemoryKindSchema.safeParse(values.kind);
          if (!key || !text || !kind.success) fail('usage: cez manager memory set <key> --kind preference|feedback|decision|pointer [--goal <id> | --workspace] [--why "…"] [--after-compact <token>] "<text>"');
          if (!managerMemoryKeySchema.safeParse(key).success) fail(`'${key}' is not a key: use lowercase letters, digits and dashes, e.g. full-prs-not-drafts`);
          const memory = await call<ManagerMemoryResponse>(`${memoryScopePath(values, env)}/${encodeURIComponent(key)}`, {
            method: 'PUT',
            body: {
              kind: kind.data, text, source: 'manager',
              ...(values.why !== undefined ? { why: values.why } : {}),
              ...(values['after-compact'] !== undefined ? { retryToken: values['after-compact'] } : {}),
            },
          });
          io.log(`remembered ${key} (${memory.entries.length}/${memory.limits.entries} entries, ${memory.usedBytes}/${memory.limits.bytes} bytes)`);
          return 0;
        }
        if (sub === 'remove') {
          const { values, positionals: [key, ...extra] } = parse('memory remove', memoryArgs, MEMORY_SCOPE_OPTIONS, true);
          if (!key || extra.length > 0) fail('usage: cez manager memory remove <key> [--goal <id> | --workspace]');
          await call(`${memoryScopePath(values, env)}/${encodeURIComponent(key)}`, { method: 'DELETE' });
          io.log(`forgot ${key}`);
          return 0;
        }
        fail(sub === undefined
          ? `usage: cez manager memory ${MEMORY_SUBCOMMANDS.join('|')}`
          : `unknown subcommand '${sub}' for 'memory'. Valid: ${MEMORY_SUBCOMMANDS.join(', ')}. See: cez manager memory --help`);
      }
      // falls through: `fail` never returns

      case 'history': {
        const { values } = parse('history', rest, { since: { type: 'string' }, grep: { type: 'string' }, limit: { type: 'string' } });
        const limit = values.limit === undefined ? 20 : Number(values.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 200) fail('--limit must be a whole number from 1 to 200');
        const since = values.since === undefined ? undefined : sinceOf(values.since, Date.now());
        if (values.since !== undefined && since === undefined) fail(`--since takes a duration such as 30m, 2h or 1d, or an ISO time, not '${values.since}'`);
        const needle = values.grep?.toLowerCase();
        const lines: string[] = [];
        let before: number | undefined;
        // Newest pages first, until enough matches or the start of the chat.
        for (let page = 0; page < 20 && lines.length < limit; page++) {
          const query = new URLSearchParams({ limit: '200', ...(before !== undefined ? { before: String(before) } : {}) });
          const { messages } = await call<{ messages: ManagerMessage[] }>(`/messages?${query}`);
          if (messages.length === 0) break;
          before = Math.min(...messages.map((message) => message.seq));
          for (const message of [...messages].reverse()) {
            if (lines.length >= limit) break;
            if (since !== undefined && Date.parse(message.at) < since) continue;
            const line = historyLine(message);
            if (!line || (needle && !line.toLowerCase().includes(needle))) continue;
            lines.push(line);
          }
          if (since !== undefined && messages.every((message) => Date.parse(message.at) < since)) break;
        }
        if (lines.length === 0) {
          io.log('No messages match.');
          return 0;
        }
        let out = lines.reverse().join('\n\n');
        if (out.length > HISTORY_CHARS) out = `… (older matches cut; narrow with --since or --grep)\n${out.slice(-HISTORY_CHARS)}`;
        io.log(out);
        return 0;
      }

      case 'propose-action': {
        const { values } = parseArgs({
          args: rest,
          options: { connector: { type: 'string' }, tool: { type: 'string' }, args: { type: 'string' }, reason: { type: 'string' } },
        });
        const usage = 'usage: cez manager propose-action --connector <key> --tool <tool> --args \'<json>\' [--reason "…"]';
        if (!values.tool) fail(usage);
        const full = values.tool.startsWith('mcp__') ? parseConnectorTool(values.tool) : undefined;
        if (values.tool.startsWith('mcp__') && !full) fail(`${values.tool} is not a connector tool name (mcp__<connector>__<tool>)`);
        if (full && values.connector && values.connector !== full.key) fail(`--connector ${values.connector} does not match the tool's connector ${full.key}`);
        const connector = full?.key ?? values.connector;
        const tool = full?.tool ?? values.tool;
        if (!connector) fail(usage);
        let args: unknown = {};
        if (values.args !== undefined) {
          try {
            args = JSON.parse(values.args);
          } catch (error) {
            fail(`--args is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        if (args === null || typeof args !== 'object' || Array.isArray(args)) fail('--args must be a JSON object, the tool\'s input');
        await propose({ action: { type: 'connector-call', connector, tool, args }, ...(values.reason ? { reason: values.reason } : {}) }, `calling ${tool} on ${connector}`);
        return 0;
      }

      case 'propose-split': {
        const { values } = parse('propose-split', rest, { goal: { type: 'string' }, task: { type: 'string' }, project: { type: 'string' }, text: { type: 'string' }, file: { type: 'string' }, title: { type: 'string' }, to: { type: 'string' }, reason: { type: 'string' } });
        const usage = 'usage: cez manager propose-split [--goal <id>] (--task <run> [--project <id>] | --text "…" | --file <path>) [--title t] [--to <goal id>] [--reason "…"]';
        const goalId = values.goal ?? env.CEZ_GOAL_ID;
        if (!goalId) fail(`name the goal with --goal: this turn is not in a goal chat. ${usage}`);
        if ([values.task, values.text, values.file].filter((value) => value !== undefined).length !== 1) fail(`name exactly one of --task, --text or --file. ${usage}`);
        let subject: { projectId: string; runId: string } | { text: string };
        let fallbackTitle: string;
        if (values.task !== undefined) {
          const projectId = await projectForRun(values.project, values.task);
          const found = (await snapshot()).projects.find((project) => project.projectId === projectId)?.tasks
            .find((task) => task.runId === values.task || task.runId.startsWith(values.task!));
          subject = { projectId, runId: found?.runId ?? values.task };
          fallbackTitle = found?.title ?? values.task;
        } else {
          const text = (values.text ?? await (io.readFile ?? ((path: string) => readManagerFile(path, env)))(values.file!)).trim();
          if (!text) fail('the text is empty: say what work the message asks for');
          subject = { text };
          fallbackTitle = text.split('\n')[0]!;
        }
        const title = (values.title ?? fallbackTitle).trim().slice(0, 160);
        await propose({
          action: { type: 'split', goalId, title, ...(values.to ? { targetGoalId: values.to } : {}), ...subject },
          ...(values.reason ? { reason: values.reason } : {}),
        }, `the split of "${title}"`);
        return 0;
      }

      case 'propose-handoff': {
        const { values } = parse('propose-handoff', rest, { project: { type: 'string' }, to: { type: 'string' }, goal: { type: 'string' }, text: { type: 'string' }, file: { type: 'string' }, title: { type: 'string' }, task: { type: 'string' }, 'task-project': { type: 'string' }, reason: { type: 'string' } });
        const usage = 'usage: cez manager propose-handoff --project <id> [--to <workspace id>] [--goal <id>] (--text "…" | --file <path>) [--title t] [--task <run> [--task-project <id>]] [--reason "…"]';
        const goalId = values.goal ?? env.CEZ_GOAL_ID;
        if (!goalId) fail(`name the goal with --goal: this turn is not in a goal chat. ${usage}`);
        if (!values.project) fail(`name the project the fix is in with --project. ${usage}`);
        if ((values.text === undefined) === (values.file === undefined)) fail(`name exactly one of --text or --file. ${usage}`);
        const text = (values.text ?? await (io.readFile ?? ((path: string) => readManagerFile(path, env)))(values.file!)).trim();
        if (!text) fail('the text is empty: say what you found and what the fix is');
        const title = (values.title ?? text.split('\n')[0]!).trim().slice(0, 160);
        const evidence = values.task ? { projectId: values['task-project'] ?? values.project, runId: values.task } : undefined;
        // The server answers who can write there; its refusal is the sentence to relay.
        const proposed = await call<{ actionId: string; updated?: true }>('/actions', {
          method: 'POST',
          body: {
            action: { type: 'handoff', goalId, projectId: values.project, title, text: text.slice(0, 20_000), ...(values.to ? { workspaceId: values.to } : {}), ...(evidence ? { evidence } : {}) },
            ...(values.reason ? { reason: values.reason } : {}),
          },
        });
        io.log(proposed.updated
          ? `updated ${proposed.actionId}: the handoff card already waiting for this goal and workspace took the new words; no new card was added`
          : `proposed ${proposed.actionId}: handing "${title}" waits for the user's approval in this goal's reply box. Nothing starts there until they approve; you cannot approve it yourself`);
        return 0;
      }

      default:
        io.error(`cez manager: unknown command '${command}'. Valid: ${COMMANDS.join(', ')}\n\n${USAGE}`);
        return 2;
    }
  } catch (error) {
    io.error(`cez manager: ${error instanceof Error ? error.message : String(error)}${sandboxBlocked(error) ? `\n${SANDBOX_BLOCKED_HINT}` : ''}`);
    return 1;
  }
}

/** Claude Code's Bash sandbox refuses the loopback connect outright (#2258); a stopped cockpit
 *  answers ECONNREFUSED instead. */
function sandboxBlocked(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown } } | undefined)?.cause;
  return error instanceof TypeError && cause?.code === 'EPERM';
}

export const SANDBOX_BLOCKED_HINT =
  'The Bash sandbox blocked this call. cez-manager leaves the sandbox only as one plain command: no heredoc, no line breaks and no ? * [ ~ anywhere in it. Write any text to files/<name>.md with Write, pass --file files/<name>.md, keep titles and reasons to plain words, and run it again.';
