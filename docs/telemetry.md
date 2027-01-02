# Telemetry

cezar can send usage data and error reports to its maintainers at Open Mercato, so we can see
what breaks and what to build next. **It is opt-in.** Until you say yes, nothing is sent — no
events, no error reports, not even a daily ping — and no install id is created.

## Answering

- **Cockpit** — a bar at the bottom of the main pane asks until you answer; it covers nothing and
  opens no dialog on its own. *Share usage data* and *Don't share* both record your answer;
  *Details* opens the full list of what is and isn't sent.
- **Settings → Privacy** — the same answer as a switch, at any time.
- **Terminal** — `cezar telemetry enable`, `cezar telemetry disable`, `cezar telemetry status`.
  A headless install that nobody answers for sends nothing.

The answer is stored per machine in `~/.cezar/config.json` (`telemetry`). When what we collect
changes, the policy version goes up and cezar asks again; an earlier yes does not carry over.

## What is sent

Every event carries `service`, `version` (release and channel, e.g. `0.15.0-nightly`),
`platform` (`macos`, `linux`, `windows`) and `runtime` (`app` or `cli`), plus an index key:

- `cezarId` — a random UUIDv7 for this installation, created on the first send after you opt in;
- for something done in a browser, `<cezarId>:<sid>`, where `sid` is a random UUIDv7 kept in
  that browser's localStorage (`cezar:sid`).

Events: `cezar_run` (at most once a day), `app_start`, `app_stop` (why: `signal`, `restart`, `supervisor_gone`), `task_start` (agent and model),
`page_viewed` (the route's shape, e.g. `/p/:param/tasks/:param/changes`), `message_sent` (where
from), `open_in` (which app), `add_project_opened` (which Add project dialog: `new`, `clone`,
`folder`), `project_added` (`local`, `github`, `cli`, or for a new project `new_local`,
`new_github`, `new_template`), `project_create_failed` (the step that failed, e.g.
`folder_exists`, `github_create` — never the error text), `diff_comment_added`,
`task_archived` / `task_unarchived` / `task_pinned` / `task_unpinned` (which button: `sidebar`,
`tasks_table`, `all_tasks`, `task_view`, `palette`, `shortcut`; `bulk` for Archive finished, `api` for a non-cockpit
caller; on the two archive events `value` is how many tasks moved — the sweep's count, or 1 plus the finished subtasks that went with the task), `task_deleted` (with the task's status), `provider_login_opened` / `provider_login_not_opened` / `provider_connected`
(what an agent's **Connect** did — the agent and an outcome such as `unknown`, `no_terminal` or
`already_connected` — and whether the login it opened finished within 15 minutes),
`provider_update_opened` (what an agent's **Update** — offered next to an "X or newer is required"
error — did: the agent and `opened`, `unsupported`, `hosted` or `no_terminal`),
`skills_provisioned` (whether a task's selected skill and its companions were `installed` into
its workspace, were `already_present`, or the selected skill was `root_not_found`; the count
installed — never a skill name), `skill_missing_in_session` (the agent's backend, once per task,
when its Skill tool still answered "Unknown skill"), `session_resume_fallback` (whether the fresh
session that replaced a pruned conversation ended without a session error — `recovered` —, or
`fresh_failed`, or was `cancelled`), `task_failed` (the agent's backend and a kind —
`missing_session`, `usage_limit`, `auth`, `billing`, `context_too_large`, `disk_full`, `transient`, `timeout` or
`other` — never the error text; once per transition into failed, not for runs a restart interrupted
nor for an automatic resume or retry failing again),
`skills_update_apply_dropped` (a skills update whose request lost its connection, and whether
following the server then found it `recovered`, `not_applied`, `unreachable` or `timed_out`),
`attachments_sent` (how many attachments a sent message carried, as a bucket —
`1`, `2-4`, `5-10`, `11-20` — never their names, types or contents), `attachments_restaged`
(whether the automatic re-upload after an expired staged attachment was `recovered` or
`failed`), and the command palettes' use: `palette_opened` (`command` for ⌘K, `task` or
`task_switch` for ⌘P), `task_command_run` and `task_shortcut_used` (which task command ran — from
a ⌘P row or from its keyboard shortcut — as a fixed command name such as `pin`, `git:push` or
`view:changes`; saved layouts, Open-in targets and ⌘1–⌘9 are folded into `layout`, `open` and
`tab`; counted in the tab and sent at most once a minute with how many times), `task_switched`
(`enter`, `cycle`, `tab`, `cmdk`, `cmdk_tab`, `arrow` for ⌥↑/⌥↓), `palette_mode_used` (`tasks`, `commands`, `files`,
`pr_number`, `automation` — the shape of a search, never its text; a bare prefix such as the `@`
⌘P pre-fills is not counted), `palette_dismissed` (the view a
palette was closed from with nothing chosen), `shortcut_rebound` (which command's shortcut was
changed; a reset is not counted), `schedule_menu_opened` (the start-time menu beside the new-task
Send button was opened), `start_option_picked` (`now`, `at`, `usage_reset`) and `task_scheduled`
(`at`, `usage_reset` — a task was scheduled; never the time itself). Pins and archives also say `palette` or `shortcut` when they came from there. Every label
comes from a closed set the server enforces.

Which features are used, never what they are named: `task_origin` (where a task came from —
`cockpit`, `cli`, `api`, `inbox`, `e2e_setup`, `scheduled_task`, `automation_schedule`,
`automation_github`, `automation_tracker`, `dispatch_implement`, `dispatch_review`),
`workflow_used` (a built-in workflow by name — `quick-task`, `implement-and-verify`, … — or
`custom`, `custom_graph`, `planned`, `dispatch`, `other_builtin`; your own workflow's name is never
sent), `skill_used` (once per session per skill: a public skill by name — Open Mercato's `om-*`
skills and cezar's own `create-cezar-automation` — any other only as `repo`, `global` or `team`),
`variants_started` (`2` or `3`), `dispatch_tree_started` (`toggle` from the composer, `agent` when
a task first dispatches on its own), `automation_created` / `automation_deleted` /
`automation_fired` (what the automation listens to — e.g. `github:pull_request.opened`,
`github:multi`, `schedule:daily`, `tracker:jira` — and for a firing how many tasks it started;
never its name, prompt or filters), `automation_toggled` (`enabled`, `paused`), `workflow_saved`
(`chain_created`, `chain_updated`, `graph_created`, `graph_updated`, `deleted`), `pr_opened`
(`draft`, `ready`, or `agent` when the task's agent opened it), `review_decided` (`accepted`,
`landed`), `design_mode_enabled` (`button`, `shortcut`), and once a day with `cezar_run`,
`feature_inventory`: how many projects, enabled and paused automations, custom workflows, repo
and global skills, projects with their own skills repos, and tracker connections this machine has
— counts only, and only those above zero.

Manager mode, never a manager's name, instructions, messages or projects: `manager_mode_opened`
(how you got there — `sidebar`, `bottom_bar`, `palette`, `phone_default`, `deep_link`,
`notification`, `task_card`, `other`), `manager_created` (whether it was your first, `all` or
`some` projects, watching `on`/`off`, and the agent — e.g. `yes:all:on:claude`),
`manager_deleted` (its age in days: `0`, `1-6`, `7-29`, `30+`), `manager_settings_changed`
(`watch`, `runner`, `model`, `notify`, `projects`, `jobs`, `persona`, `connectors`, `confirm`), `manager_chat_opened`
(`list`, `sidebar`, `notification`, `task_card`, `auto`, `other`), `manager_message_sent` (typed,
a question card's answer or a command chip; with attachments or not; phone or desktop — e.g.
`composer:no:desktop`), `manager_turn_completed` (`user`, `watch` or `job`, and `ok`, `error` or
`stopped`), `manager_task_started` (`builtin` or `custom` workflow, never its name),
`manager_action_proposed` (`merge`, `automation`, `job`, `connector` — never which connector or tool), `manager_action_decided` (that, plus
`approve`, `reject` or `dismiss`), `manager_question_answered` (`card`, `typed`) and
`manager_notification_clicked` (`approval`, `question`, `important`).

Timings, sent in a batch at most every 15 seconds with no index key: `manager_turn` (how long a
manager turn ran; its trigger and agent) and `manager_action_decision` (how long a proposal waited
for your decision, capped at 24 hours).

Error reports carry the error type, message and stack with your home directory, working
directory, temp directory and registered project roots replaced by `~`, `<repo>` and `<tmp>`,
plus technical context: build, uptime, memory, route shape, browser engine, enabled feature flags.
Every red error toast the cockpit shows is reported the same way — except an expected outcome the
toast already tells you how to resolve (a file over the attachment limit, git refusing a pull or
push, an agent CLI that is not installed, the cockpit losing its connection to the cezar server), which is shown and not reported — with the method, status and
route shape of the API call that failed just before it (e.g. `POST
/api/v1/p/:param/runs/:param/messages`, 409). The toast's text is masked first: quoted values,
emails, URLs, slash-bearing names (paths, branches, `owner/repo`), your project names and
anything after a `: ` become placeholders. For a provider or agent-account call the report also
names the agent (`claude`, `codex`, …). When the call got no answer at all, the report names the
browser's own transport error (e.g. `TypeError: Load failed`), masked the same way.

Some uncaught browser errors are not cezar's and are not reported: errors from browser extensions
and from inline scripts, a request the cockpit itself cancelled because a newer one replaced it
(`AbortError`), and the DOM errors a page translator or WebKit's reader causes (`NotFoundError`
from a node React lost).

Every error an agent shows in a task's thread is reported the same way, as an `AgentError` named
by the agent (`opencode: OpenCode 1.18.0 or newer is required to use the free tier`), with whether
it ended the session and whether it asks for a newer CLI. The text is masked first: quoted values,
emails, URLs and slash-bearing names (paths, branches, `owner/repo`) become placeholders, and
times, dates and delays become `<time>` / `<n>`. Failures that are not bugs are not reported
(`src/core/agent-failure-class.ts`): account and conversation state — a usage limit, a dead login,
an empty credit balance, a conversation too large to send — is counted by `task_failed`'s kind and
explained in the thread instead, and a transient provider failure (an overload, no response) is
reported only once cezar stops retrying it, tagged with why (`agent.transient`).

When cezar cannot read whether an agent's CLI is signed in, it reports why (timed out, could not
start, unexpected exit, unrecognised output) with the shape of the answer only: exit code, Node's
error code, output sizes, whether it was JSON, how the binary was found (an override, an absolute
location or `PATH`, and its extension) and the CLI's `--version`. Never its output.

`cezar telemetry inspect` prints the envelope an event would carry, without sending it.

### Unclean shutdowns

A process killed outright (SIGKILL, an out-of-memory kill) runs no handler and cannot report
itself. So a running cockpit keeps a small marker, `~/.cezar/telemetry/live/<pid>-<host>.json` (the
host part is a hash of a local machine id, never sent in telemetry, so containers or hosts sharing
a home stay apart), with its
version, start time, memory and number of running tasks. The marker is refreshed every minute and
deleted on every exit Node sees, a closed terminal included, and the moment a stop signal arrives (a slow shutdown the terminal or supervisor SIGKILLs is a stop, not a crash). When the next cockpit starts and
finds a marker whose process is gone, it reports an `UncleanShutdown` (code `unclean_shutdown`)
under the dead build's own version, carrying those numbers. When the desktop app's
`~/.cezar/logs/cockpit.log` exists, the report also carries the time of that process's last output
line and the app's own start/stop lines, rewritten without paths. It never sends what the cockpit
printed. Nothing is sent when the machine restarted since the marker's last update, or when the
desktop app stopped the process itself (a quit, a restart) or already saw it end and reported it.
Under the desktop app, a cockpit whose shell disappeared without stopping it first reports
`SupervisorGone` (code `supervisor_gone`) before shutting down. Without a yes, the marker is still
kept and cleaned up, and nothing is sent.

### The desktop shell

The desktop app's native shell reports its own failures — Node.js could not be downloaded,
cezar could not be installed, the cockpit process never answered or exited — under runtime
`app-shell` with the shell's version. It reads the same answer: with a yes, a failure is reported
on its own (code, message, cezar and shell version, architecture, how Node was found) and the
failure page says so. Without one, nothing is sent; the failure page offers a **Send error
report** button instead, which sends that one report — the error and the log the page shows, paths
masked as above, no install id — and only when clicked. `CEZ_TELEMETRY=0` / `DO_NOT_TRACK=1` hide
the button too.

## What is never sent

Prompts, messages, code, file contents or diffs; file paths; repository, branch or project
names; emails, names, tokens, keys or credentials. Your IP address is visible to the receiving
server as with any HTTPS request; cezar does not put it in any payload.

## Where it goes

`https://stats.openmercato.cloud` (override with `CEZ_TELEMETRY_URL`). Sends are fire-and-forget
with a 3 s timeout and never block or break cezar.

## Withdrawing

`cezar telemetry disable` or the switch in Settings → Privacy stops sending immediately — a
running cockpit re-reads the answer before every send — and deletes the install id. If you
later opt in again, you start as a new installation.

## Environment

| Var | Effect |
|---|---|
| `CEZ_TELEMETRY=0` / `DO_NOT_TRACK=1` | Block sending, whatever the stored answer. |
| `CEZ_TELEMETRY=1` | Lift the automatic block under CI, test runners and `CEZ_DRY_RUN=1`. It does **not** grant consent. |
| `CEZ_TELEMETRY_URL` | Send to another endpoint. |
| `CEZ_TELEMETRY_DEBUG=1` | Log each request's status and body to the server console. |
