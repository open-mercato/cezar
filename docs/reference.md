# cezar reference

Everything the [README](../README.md) leaves out: the full configuration, every environment variable, agent backends, remote access, multiple projects and local development.

- [Core concepts](#core-concepts)
- [Cockpit tour](#cockpit-tour)
- [Multiple projects, one cockpit](#multiple-projects-one-cockpit)
- [Workflow format](#workflow-format)
- [How it runs agents](#how-it-runs-agents) (environment variables, troubleshooting)
- [Impact reports: `cez impact`](#impact-reports-cez-impact)
- [Talking to a running cockpit](#talking-to-a-running-cockpit) (`cez runs`, `cez task`, `cez automation`, `cez mcp`, the HTTP API)
- [Coding agent backends](#coding-agent-backends)
- [Remote access (host cezar on a server)](#remote-access-host-cezar-on-a-server)
- [Configuration](#configuration-optional)
- [Worktree lifecycle scripts](#worktree-lifecycle-scripts)
- [Nightly and preview builds](#nightly-and-preview-builds)
- [Local development](#local-development)

---

## Core concepts

Three words, no jargon — **task**, **skill**, **chain**:

- 📋 **Tasks** are the unit of work. Every task is a **run**: `queued → running →
  review / done / failed / cancelled`, with a live event log, per-step token and
  cost usage, cancel/delete, and — for anything with a diff — a review gate. Attach
  screenshots, PDFs, `.txt` or `.md` files to the task (paperclip, ⌘V or drag-drop;
  the agent gets each one as a real file on disk), or send follow-up messages into
  the live session while it works.
- 📖 **Skills** are Markdown playbooks. Drop them in `.ai/skills/` or
  `.ai/cezar/skills/`, or pull them from a shared **team skills repo** (a bare
  git clone cached globally in `~/.cache/cez/`). A workflow step references one by
  `skill: <name>` and its body becomes the agent's extra system prompt — so you
  shape *how* the agent reasons without touching code. A skill a task uses — selected,
  a leading `/name`, or named in the prompt's text — is installed with its companions
  into the task worktree's `.claude/skills` and `.agents/skills`. A repo's
  `.ai/skills/<name>/SKILL.md` that extends a shared skill of the same name is layered
  onto the shared skill. The default team repository is `open-mercato/skills`.
  An explicit request for an `om-*` skill waits for a cold catalog and retries once
  if the skill is missing. If it stays unavailable, select **Install skills** in the
  task transcript to refresh the catalog. **Settings → Agents → Skill repositories**
  shows which agent accounts can use the project's catalog and lets you repair it.
- 🔗 **Chains (workflows)** stitch steps into a pipeline: agent steps plus shell
  checks, with bounded `onFail` retry loops. Write the YAML yourself, build one by
  drag-ordering skills in the **Workflows** tab, or press **Plan first** and let the
  AI draft a chain for your task that you review, trim and start. The built-in
  `quick-task` (one agent step) works with zero setup.

Five moves that make the cockpit worth the browser tab:

- 🗃️ **Queue + orchestration.** Start as many tasks as you like: cezar runs up to
  `maxParallel` at once across every project (default **2**; a non-git directory
  always runs one) and
  holds the rest in a FIFO queue with visible positions (`#1`, `#2`, …). Cancel a
  queued task before it starts, or press **Run First** on its waiting screen to move it to the
  front so it takes the first free slot. It still waits for that slot and never goes past
  a cap. The most recent **Run First** wins, and when a slot frees anywhere in the workspace
  a promoted task is preferred over older ones in other projects. The queue even survives
  a cockpit restart: everything still `queued` is re-enqueued in order, promotions
  included. It's the orchestration layer
  that turns "one agent at a time" into a backlog that drains itself.
- 🧠 **Memory-aware runs.** Each run's whole process tree is sampled (~2 s) for CPU
  and RSS, and its **peak memory** is recorded and shown in the task table. Set an
  optional per-task **memory ceiling** (`memoryLimitMb`) and a run that crosses it
  is *paused* — freeing its tree so the queue keeps advancing — and resumes on
  demand. Event logs are append-only NDJSON and streamed rather than re-serialized,
  and live UI deltas are coalesced so they never hit disk.
- 🪞 **Parallel variants (×2 / ×3).** Run the same task as competing agents in
  separate worktrees, then compare their diffs side by side and **pick** one —
  the losers are archived and their worktrees cleaned up.
- 🧹 **Bounded worktree disk.** Each task runs in its own full checkout, so a busy
  cockpit would otherwise grow without limit. cezar keeps only the last
  `worktreeRetention` **finished** worktrees on disk (default **10**; `0` =
  unlimited and never auto-reclaims: no landed reclaim, no slimming), reclaims any non-running task's tree after `worktreeIdleDays`
  days without activity (default **7**, review included; a `waiting` task is never touched), frees a
  task's tree when you archive it, and runs a disk guard when free space or the
  worktrees' total crosses a threshold. Reclaiming removes the directory only:
  the branch is always kept and Continue restores the tree. Project settings →
  Worktrees shows every worktree's size and last activity with per-row delete
  and a **Reclaim now** button; `cez worktrees` does the same from a terminal
  (see [Worktree disk usage](#worktree-disk-usage)).
- 🛡️ **Review gate.** A finished run with changes waits in `review`. Read the diff,
  type notes that go straight back into the agent's session, or push a
  `gh pr create --draft`. You stay the merge button.
- 📱 **Runs on your coding server, drives from your pocket.** The cockpit is a
  responsive web app streaming over SSE, so the box running cezar can be a
  **VPS, cloud, or dedicated server** you never sit in front of. Point a browser
  — laptop or **phone** — at it and run an **always-on coding team** on the move:
  start tasks, watch them live, and hit the review gate from anywhere.

---

## Cockpit tour

One browser window, with live task updates over Server-Sent Events:

| View | What's in it |
|---|---|
| **Dashboard** | **Overview** shows attention, completed/failed outcomes, median cycle time, project comparisons, live work, enabled automations with next run/check times, and recent results; **Usage & cost** shows reported usage and trends. Counters open matching tasks. Drag widgets to reorder them, customize optional tiles and export the current view to PDF/CSV; saved layout is shared by browsers using this workspace. |
| **Tasks** | Every task with its status, live event stream (agent text · tool calls · tool results · pasted/generated screenshots and file attachments), tokens and cost. Continue, cancel, open in terminal (`claude --resume`), review the diff, or push a draft PR. The composer can also **start a task later** — at a date and time in the server's time zone, or after the account's observed usage-limit reset — and such tasks wait under **Scheduled** until then (#1340). They are stored with the project's automations in `.ai/cezar/automations.json`; observed reset times are cached, without any model call, in `~/.cezar/usage-windows.json`. The server must be running at the start time. |
| **All tasks** | Every *registered project's* tasks in one table, filtered and grouped by tag, project, status or workflow — see [Grouping connected repositories](#grouping-connected-repositories-tags-and-the-all-tasks-page). Appears once a second project is registered. |
| **Inbox** | **Opt-in** (`CEZ_FOLLOWUPS=1`; hidden by default). Follow-ups an agent left behind (`todos.json`) — one click turns a suggestion into the next task, pre-wired to its suggested skill. Off, agents are never asked to leave follow-ups; each task's own **Notes** handoff journal is unaffected. |
| **Git** | Branch, working-tree status, diff vs HEAD, recent commits (click one for its inline patch + GitHub link), and the configurable base branch that worktrees fork from and PRs target. **Files** browses the whole repository — the tree on the left, the file on the right (syntax-highlighted, images inline, Markdown rendered with a toggle to the source), and a filter box that finds a path as you type. Every file is its own URL (`/git/files/<path>`), so a view can be refreshed or pasted to a colleague. The tree is git's own view of the repository, so `.gitignore`d build output and `node_modules` never appear — and a file git does not list cannot be opened, which is what keeps an ignored `.env` out of reach. Read-only: nothing here edits the checkout. |
| **GitHub** | Open issues and PRs of the repo's origin, read through your logged-in `gh`. Hand an issue straight to the agent — pick a workflow and skills, one click runs it. GitHub Enterprise works the same on any domain: a remote counts as GitHub when its host is `github.com`, `*.ghe.com`, or one `gh` is signed in to (`gh auth login --hostname <host>`, or `GH_HOST`). A self-hosted server on any other domain needs that login first. github.com and Enterprise projects work side by side; cezar pins the right host per repo, so `GH_HOST` never has to be exported. |
| **Skills** | Local skills plus the team skills repo, with a rendered body + prompt preview. Refresh pulls the latest from the remote. |
| **Workflows** | Build a workflow as a node graph, or let the planner draft one from a description; save it as YAML (a plain stack of skills stays in the portable `skills:` form), import/export, or delete. Built-ins always come back. |
| **Settings** | Appearance (dark/light theme, accent, density), agent backends, notifications, and the skills catalog. |

**Scheduled-start recovery:** a creation-key replay does not create another schedule, and the scheduler reconciles retained run records before retrying a partial start. This is not a global exactly-once execution guarantee: independent cockpits can recover the same queued run, and **Start missing runs** can recreate a variant whose record was deleted manually or by retention. Check existing work before retrying; **Dismiss** closes an ambiguous entry without starting work.


The cockpit is a React app served pre-built from the package — `npx cezar-run`
still means no build step and no dev server on your machine — with a dark/light
theme, a ⌘K command palette, and bookmarklets that launch a task straight from
a GitHub page.

**⌘P / Ctrl+P** acts on one task: on a task page it lists that task's actions
(pin, archive, rename, stop, the git step, views, layouts, Open in…, copy). The
prefix picks the mode: `@` to switch tasks (a PR or issue number finds every task about it — in ⌘K too), `>` for commands only, `#` for the task's files.
Repeated ⌘P walks back through recent tasks; Tab on a task row (here or in ⌘K)
acts on that task without opening it; ⌥↵ opens a view beside the current one.
Shortcuts run those commands with the palette closed: ⌘1–⌘9 switch the task's tabs and
⌘/ opens the terminal in a column; hold ⌘ to see each tab's number. Rebind any command with ⇧↵ on its row, or in
Settings → Keyboard. Shortcuts are saved in `~/.cezar/ui-state.json`.
**⌥↑ / ⌥↓** (Alt on Windows and Linux) open the previous / next task in the sidebar's order,
**⌥⇧↑ / ⌥⇧↓** the previous / next task that needs you — Slack's channel keys, from any page,
wrapping at the ends. In the desktop app **⌃⌥↑ / ⌃⌥↓** do the Needs-you step from any
application: the window comes to the front on the task.

---

## Multiple projects, one cockpit

One `cezar serve` hosts **every repo you work in**, not just the one you started
it in. Projects live in a per-user registry at `~/.cezar/config.json` — the
workspace file that also holds the global knobs
(the parallel cap, the memory ceiling, the browse root, and the checkout root). Nothing is added to
the repo: per-project state stays exactly where it was, in that repo's
`.ai/cezar/`.

**Every normal serve launch registers the eligible repo you start it in** — that is the whole
setup. Starting cezar somewhere else adds that folder when needed, reuses the compatible running
cockpit, and opens its `/p/<slug>/` page. Task worktrees and `$HOME` stay deliberately unsaved; a
guarded or unreadable launch root is still served through its temporary boot identity without
polluting the registry. A bare `/` opens the page you were last on, or the most recent project.
You can also curate the registry explicitly through **Add project** in Settings or
`cezar projects add/remove` from a terminal; launching a removed eligible project again adds it
back by design.

Project views are scoped to their repository; **Dashboard** at `/dashboard`, **All tasks**, and global settings span the workspace:

```
/p/<projectId>/            tasks · git · github · skills · workflows · settings
```

`<projectId>` is a slug derived from the folder name (`my-app`, then `my-app-2`
on a collision), and `/p/default/…` always means the project cezar was started
in. The sidebar shows one collapsible group per project — each with its own nav
and task list — and the new-task composer names the project it will run in.

**Adding a project** — the **+** button beside *New task*:

- 📂 **Open local folder…** browses from the configured browse root
  (**Settings → Projects**, default `~/`) in a folder picker and
  registers the folder you pick.
- ⬇️ **Clone from GitHub…** clones with your logged-in `gh` into the checkout
  root (**Settings → Projects**, default `~/cezar/projects`) with live progress,
  then registers the clone. Close the dialog and the clone is killed and its
  partial directory removed.

Removing a project (**Settings → Projects**) drops the registry entry only — the
repo and its `.ai/cezar/` are never touched, so re-adding it later finds all its
tasks intact. The project cezar is currently serving can't be removed from the
cockpit — stop the server and use `cezar projects remove <id>` instead.

**From the terminal** — the same registry, no cockpit required (handy over ssh):

```bash
cezar projects                    # list: id, branch or status, path, tags
cezar projects add ~/code/api     # register a folder (defaults to the current repo)
cezar projects remove api         # drop the registry entry; the repo is untouched
cezar projects tag api storefront backend   # set the grouping tags (no tags clears them)
```

These read and write `~/.cezar/config.json` directly, so they work with the
server stopped, and `CEZ_HOME` selects which workspace they operate on.

Settings is one full-screen surface with one navigation (the app sidebar is
hidden there; **Back** or Escape returns to the page you came from). The
**General settings** group — **Appearance**, **Notifications**, **Resources**,
**Skills**, **Secrets**, **Agent accounts**, **Projects**, **Privacy** — is yours
or the machine's and lives at `/settings/global`. Below it, a **Project
settings** tree lists every registered project; each opens into **General**
(the project's folder, its registry facts, its parallel-task ceiling, and
Remove), **Tracker**, **Secrets**, **External integrations**, **Agents**,
**Instructions** (system prompt, branch naming, prompt templates), **Tasks**,
**Agent config**, **Worktrees** and **Bookmarklets**, which describe that one
repo and live under `/p/<projectId>/settings`. On any project page, clicking
another project in the tree opens the same place there: the same section, or
its General page when General is open; the previous project folds.

### Automatic agent fallback

In project **Settings → Agents → Automatic fallback**, add agents in the order they should
continue a task after its current agent exhausts its usage allowance. Add up to ten unique
provider/account pairs, optionally selecting a model for each. Drag the row handles or use the
arrow buttons to reorder agents; remove rows with the remove button, then enable the header switch. Handles also support Space to pick up, arrow keys to move,
Space to drop and Escape to cancel. Adding rows alone leaves fallback off; removing
the last row turns it off. This setting is available on local cockpits, and on a hosted cockpit started with `CEZ_REMOTE_AGENT_ACCOUNTS=1` (agents already signed in on the host).

Fallback continues the same task and checkout. It applies to **Quick task** and sequential
step-list workflows only while their last step is running, provided that step is an agent step.
Subsequent continuations of those tasks are also covered. Workflow graphs, check steps and
earlier workflow steps retain ordinary reset-time auto-resume where eligible. Detection uses
recognized provider exhaustion messages; generic HTTP 429 and temporary rate-limit messages
do not transfer the task. Explicit billing quota exhaustion can trigger fallback even with 429.

Each provider/account pair is considered once per automatic episode. The exhausted starting
account, held accounts, removed accounts and disabled providers are skipped; the cockpit also
checks provider/account connectivity. If a successor fails before producing assistant text or
tool activity, cezar tries the next candidate. If nobody can continue, the task stops with a
summary and waits for manual action. If the reset time is known, the exhausted account remains
held for queued tasks until that time, even if the original task is completed or deleted.

While choosing a successor, the task shows “switching agent” without a failure notification.
The transcript records skips and handovers, and identifies the automatic continuation message.
The next provider receives the task and repository context and may bill its own plan. Existing
task budgets apply; tool restrictions depend on the backend. Codex supports explicit subsets of
`Read`, `Grep`, `Glob` and a read-only `Bash` allowlist, including an empty tool grant, through an
isolated runtime. `review-pr` can use Codex when the installed protocol passes verification.
The omitted or exact historical default (`Read`, `Edit`, `Write`, `Grep`, `Glob`, `Bash`, with
unrestricted shell) keeps its existing behavior. Unsupported write/MCP grants, shell hooks and
unknown Bash prefixes refuse; they never become unrestricted.

Restricted Codex steps omit native execution settings and run approved reads through cezar.
Native execution environments and native network access stay disabled on every turn, including
resume/fork. Supported file-backed account authentication and model/provider settings follow
the selected account. Keyring-only authentication, active managed/system policy, Windows and
Codex versions older than 0.169.0, and its prereleases, are unavailable for this path. On a newer
Codex, cezar lists its native features at startup, turns every enabled one off for the thread and
verifies that before the first model turn; a feature that stays on refuses the step. A ChatGPT workspace's
model policy and requirements that only narrow (login methods, features forced off) are
accepted. Unsupported controls fail before a model turn. Grep and Glob need `rg`; missing tools return a
named read error. `CEZ_CODEX_NETWORK=0` also blocks brokered GitHub reads, and a Codex manager's
shell then runs only `cez-manager` and its pipe filters.

Continue and restart preserve each step’s recorded tools and mutation policy. Old unrestricted
Codex sessions are kept separate; missing-session recovery can open a fresh restricted session.
A legacy graph step with no recoverable policy refuses with a diagnostic. Dispatch preserves an
explicit empty tool list. Codex managers still refuse their unsupported `cez-manager` shell grant;
planning and naming can use the isolated no-tools path and keep their existing fallbacks when
unavailable. OpenCode and Cursor do not enforce Claude’s `allowedTools`.


**Settings changes apply to new tasks.** Existing tasks retain their saved list; tasks created
with fallback off do not acquire it later. Turning it off cancels unstarted handovers, but does
not interrupt an already running successor. Turning it on again does not restore consent for
old task snapshots. Manual Continue starts a new attempt episode without refreshing the list
or clearing account holds, and retains the usual requirement for an existing agent session.

An explicit candidate model is retained. Auto clears the preceding agent's model pin and uses
the successor's native model choice, not the project's composer preset. With model selection
locked, add candidates using native settings; replace any previously pinned rows. A successful
handover changes the task's current agent, not the project's default agent.

### Grouping connected repositories: tags and the All tasks page

Work rarely stops at a repo boundary. A storefront is an API, a web app and a
design system; a platform is a handful of services plus the infra that runs
them. **Tags** are how you say so, and **All tasks** is where saying so pays off.

**Tag a repo** in **Settings → Projects**: type into the *Tags* cell on its row
and press Enter (comma works too; the × on a chip, or Backspace in an empty
field, removes one). The field **autocompletes from the tags already used in the
workspace** — click the field to see them all, arrow keys and Enter to pick —
which is what keeps the second repo landing on the first one's spelling instead
of inventing `store-front` next to `storefront`. Anything not on the list is
just typed. A tag is a free-form label — `storefront`, `infra`, `client-acme` —
and a project can carry several, because a repo can belong to more than one
piece of work. Tags are trimmed, deduplicated case-insensitively (`API` and
`api` are one tag) and stored in `~/.cezar/config.json` beside the rest of the
registry, so they are yours and this machine's, never something added to the
repo.

**All tasks** — the top item in the sidebar, `/tasks`, or `⌘K → All tasks` —
then shows every registered project's work in one table:

- **Filter** by tag, status and workflow. Tags are one-click chips; status and
  workflow are searchable multi-selects. Every facet ORs inside itself and ANDs
  across, so *"anything running or waiting in storefront or infra"* is one set
  of clicks. Each option carries how many tasks it would leave, so a filter that
  would empty the table says so before you click it. The search box matches
  title, project, workflow, branch and tags.
- **Group by** tag, project, status or workflow — click the pressed one again to
  ungroup. Grouping by tag is the reason tags exist: three repos tagged
  `storefront` become one section, and a repo tagged twice appears under both —
  it genuinely belongs to both.

The filters, the grouping and the Active/Archived tab live in the **URL**, so a
filtered view survives a refresh, pastes into a chat, and sits in a bookmark —
`/tasks?tag=storefront&status=running&group=tag` is a link to exactly what you
were looking at. Only what you changed shows up: Active is the default, so the
Archived view is `?archived=1` and a normal link carries no key for it.

Each row shows **every** PR and issue it references — a task opened on an issue
that landed a PR shows both — plus its cost and live CPU/memory, and can be
marked **read/unread** (the eye) or **archived** (or restored) right there. Every task title, project name and project group heading links into that
project, so the thread, its diff and its worktree are one click away and stay
exactly where they were.

There is deliberately **no project filter**: narrowing this page to one project
is that project's own Tasks page, which is a better version of the same answer
(live updates, the full column set, the composer). So picking a project *leaves*
for it rather than turning the global view into a worse local one.

Nothing else in cezar reads tags, on purpose: a tag is a lens, not a permission,
a queue or a routing rule. Removing one changes what you see and nothing else.

> The page reads a workspace-wide index capped at the newest 200 tasks per
> project — it says so, and names the projects it capped, rather than showing a
> short list as if it were complete. Older tasks are always in that project's own
> Tasks page.

### Task tags

Project tags group repositories. **Task tags** group tasks: the eight reviews you
started this morning, the five tasks on one feature, or your own status markers.

- **Tag while you write the task.** The `+ Tag` chip sits in the composer's main
  row, after the workflow pill. Type to search; a name that does not exist yet
  offers `Create "<name>"`, which makes a tag for this project. Tags are not
  remembered for the next task.
- **Tag any task, in any state.** Use the tags in the task header or its ⋯ menu
  (`Tags…`), the tag button in a row's quick actions, or select several rows and
  press `Tag… (N)` in the selection bar. A queued, running, finished or archived
  task can be tagged; tagging never touches its session.
- **Filter by tag.** The project task list shows a tag facet once any task has a
  tag. All tasks has a **Task tags** row under **Project tags**; a name used in
  several projects is one chip there. "No tag" finds untagged tasks.
- **Manage tags** in **Settings → Task tags**: rename, recolor, describe, make a
  project tag global, or delete. A deleted tag disappears from every task.

Tags live in `~/.cezar/task-tags.json`; each task stores the tag id plus a copy
of its name, so a rename changes every task at once and a lost registry still
shows the names. A task carries at most 10 tags. Agents tag tasks with
`cez task create --tag` and `cez task tag` (see
[From a shell](#from-a-shell-cez-runs-cez-task-cez-automation-cez-tracker)).
Like project tags, task tags are a lens: nothing in cezar routes, queues or
limits by them.

**Old page URLs keep working.** Every unprefixed page path — `/`, `/tasks/<id>`,
`/settings` — still answers, bound to the project cezar was started in; the
cockpit redirects flat paths to their `/p/<boot>/…` twin, so existing bookmarks
and bookmarklets need no change. The HTTP API is the exception: it moved to
`/api/v1/…` (see the CHANGELOG and [The HTTP API](#the-http-api)), so a script
that calls it needs the extra segment.

> **Hosted cockpit?** The folder picker is confined to the independent browse
> root. Set `CEZ_BROWSE_ROOT` narrowly before first boot (or save it in
> **Settings → Projects**) when a remote viewer should not enumerate the host's
> whole home. Clones continue to use the separate checkout root.

---

## Workflow format

A workflow is a small YAML file in `.ai/cezar/workflows/`:

```yaml
name: fix-and-verify
description: Implement the task, then verify; retry with failing output on red.
steps:
  - id: implement
    name: Implement
    prompt: "{{task}}"
    skill: project-conventions   # optional — from .ai/skills or .ai/cezar/skills
    # model: opus                # optional per-step model override
    # runner: codex              # optional per-step backend: claude · codex · junie · opencode · pi
    # allowedTools: [Read, Edit, Write, Grep, Glob, Bash]
  - id: verify
    name: Verify
    command: "npm test"          # a check step: exit 0 passes
    # timeoutMs: 600000          # optional; default 30 min, then the check is killed and fails
                                 # (a background process still holding the check's output is
                                 # killed 5 s after bash exits: no daemon left for a later step)
    onFail:
      retry: implement           # loop back to an earlier step…
      max: 2                     # …at most twice
      # retryOn: [1]             # optional: only these exit codes loop back
```

`{{task}}` is replaced with the task text you typed. When a check fails and loops
back, the command, its exit code and its output — with host secrets, the run's
registered secrets and known token shapes redacted — are appended to the retried
agent's prompt so the next attempt can see what broke. That output is capped at
20,000 characters — the first quarter and the last three quarters, so the final
assertion survives — with ANSI colour codes stripped.

A check step runs `bash -lc <command>` in the task's worktree with the server's
environment minus its credential-shaped variables — the names transcript
redaction treats as secrets (`*_TOKEN`, `*_SECRET`, `*_PASSWORD`, `*_API_KEY`,
…), except `CEZ_*` and `gh` auth; `DATABASE_URL`-style connection settings and
the profile's PATH stay. `CEZ_ENV_PASSTHROUGH` forwards a credential a check
needs (`NPM_TOKEN`), or store it as a `checks` secret. On top of that come the
**secrets** it may read, which no agent step ever receives. A check's process
group is killed after `timeoutMs` (default 30 minutes) and the step fails; the
group is also killed on cancel and when cezar exits. When `bash` exits while a
process it backgrounded still holds the check's output, the whole group is
killed 5 seconds later (SIGTERM, then SIGKILL after 2 s), so a daemon a check
starts for a later step (`npm run dev &`) does not survive it — start it in the
step that uses it. A process that escapes the group into its own session is
beyond every signal, but the step still fails at the bound. Every non-zero
exit's failure text names `CEZ_ENV_PASSTHROUGH` (fork-head checks excepted, which it cannot widen); exit 127 points at PATH. A secret has a scope — the project (Settings → *Secrets*,
`cezar secrets …`) or the whole workspace (Settings → Global → *Secrets*,
`cezar secrets … --workspace`) — and audiences: `checks` (check steps) and/or
`cezar` (cezar's own features). By default a check step gets every
`checks`-audience secret of the workspace and the project, the project's
winning on a shared name; a step can bind exactly the ones it needs instead:

```yaml
- id: e2e
  command: npx e2e run
  secrets:
    - E2E_GATEWAY_KEY                        # as itself
    - { name: STAGING_LOGIN, as: APP_PASSWORD }   # renamed on the way in
```

A bound name that is not stored, or that `checks` may not read, is said on the
step as a note; `secrets:` on an agent step is a load-time error. Manage secrets
with `cezar secrets list | set <NAME> [--audience checks,cezar] | unset <NAME>`
(`set` reads the value from stdin; nothing is taken from argv or printed back)
or in Settings. Names are `[A-Z_][A-Z0-9_]*`; `CEZ_*`, `DYLD_*` and shell/loader
variables (`PATH`, `HOME`, `NODE_OPTIONS`, `LD_PRELOAD`, …) are refused. This is
where an e2e runner's model key belongs: an exported `ANTHROPIC_API_KEY` or
`OPENAI_API_KEY` also reaches the agents and switches them to API billing.

Values are stored encrypted (AES-256-GCM) under `~/.cezar/secrets/`, with one
per-machine data key in the OS keychain (macOS Keychain, Linux Secret Service,
Windows Credential Manager) through the optional `@napi-rs/keyring` package.
Without a usable keychain — a server, a container, an install that skipped
optional packages, or `CEZ_SECRETS_KEYCHAIN=0` — the data key is a `0600` file
beside the secrets, which makes the store exactly as strong as a private
plaintext file; Settings and `cezar secrets list` say which one is in use. A
secret is written for one machine: a reset keychain or a deleted key file
leaves the store unreadable (reported on the run as a note) until the secrets
are stored again.

cezar also tells a check step about the run it is verifying. These are set by
cezar, not settings — a variable the run does not have is absent (never empty),
and a value inherited from the server's own environment is replaced:

| Variable | Value |
|---|---|
| `CEZ_RUN_ID` | the run id |
| `CEZ_PROJECT_ID` | the project id |
| `CEZ_WORKTREE` | absolute path of the task's worktree (the check's cwd) |
| `CEZ_BRANCH` | the run's branch |
| `CEZ_BASE` | the recorded fork point |
| `CEZ_DIFF_BASE` | the commit the task's diff is measured from (the Changes tab's anchor); only for a check whose command names it |
| `CEZ_TEST_RUNNER` | `vitest` or `jest` when `npm test` is one such command; only for a check whose command names it |
| `CEZ_STEP_ID` | this check step's id |
| `CEZ_ATTEMPT` | 1-based attempt number of this check within the run |
| `CEZ_TEST_COMMAND_FILE` | the file an agent records its related-tests command in (`.ai/cezar/artifacts/<runId>/.test-command`, set for agents too); the built-in Run tests check runs it, else the vitest/jest tests related to the diff since `CEZ_DIFF_BASE`, else (also when none relate) `npm test` through `cez heavy` |
| `CEZ_BIN` | this cezar's own entrypoint, so a check can run `node "$CEZ_BIN" heavy test -- …` |
| `CEZ_SHARED_CACHE_DIR` | `~/.cezar/cache/<projectId>` (`0700`), shared by the project's tasks — e.g. an e2e replay cache |
| `CEZ_GITHUB_REPO`, `CEZ_GITHUB_NUMBER`, `CEZ_GITHUB_EVENT` | runs a GitHub automation launched only |
| `CEZ_PR_HEAD_SHA`, `CEZ_PR_HEAD_REF`, `CEZ_PR_BASE_REF` | runs a `checkout: "pr-head"` automation launched on a pull request's head only |

`CEZ_PROJECT_ID` is the one name in that table cezar also reads as an *input*
(it is how `cez task` and `cez automation` address a cockpit, see
[backward compatibility](../BACKWARD_COMPATIBILITY.md) §1). A run that knows its
own project replaces it; a headless `cezar run` that does not leaves whatever
you exported alone, so a check step can still reach the cockpit you named.

A GitHub automation whose events are all `pull_request.*` can set `"checkout": "pr-head"` in its `task`: each launched run forks its worktree from the matched PR's head (fetched into `refs/cezar/pr/<n>`) instead of the base branch, so its check steps verify the PR itself. A closed PR or a fork head launches nothing (`skipped` in the execution log) unless `"allowForkHeads": true` admits forks — whose checks then run without secrets. Such a run cannot open a draft PR (`409`). See [Verify a pull request](e2e-verification.md#verify-a-pull-request).

`onFail.retryOn` narrows the loop to the exit codes that mean *the work is
wrong*. Omitted, any non-zero code loops back — right for `npm test`, which
exits 1 whether a test failed or the runner could not start. A richer check
distinguishes the two: an `e2e` browser run exits 1 on a failed test, but 2 on a
config or credential error and 3 on an engine failure, none of which the agent
can fix and each of which would otherwise cost a full agent attempt per retry.
`retryOn: [1]` loops on the verdict and fails the run on the infrastructure,
naming the code. A check killed at its `timeoutMs` counts as exit -1, which no
list names: with `retryOn` a timeout fails the run, without it a timeout loops
back like any other failure. See [browser and mobile e2e as a verification
step](e2e-verification.md) for the worked chains, including an independent QA
exploration as the gate.

Prefer skills over steps? A workflow can also be written in the portable
shorthand — an ordered list of skill names, each becoming one agent step:

```yaml
name: triage-and-fix
skills: [reproduce, root-cause, implement, self-review]
```

---

### Workflow graphs (`version: 2`)

The **Workflows** page is a node editor: every step is a block on a canvas, and the
graph shows exactly how a task will run — which edge a failing check takes, where a
loop goes back, what happens when it gives up. It saves a `version: 2` file next to
the step-list ones (both keep loading; a step-list file opens as a graph):

```yaml
version: 2
name: implement-test-review
nodes:
  - { id: start, type: start }
  - { id: implement, type: agent, prompt: "{{task}}" }
  - { id: tests, type: check, command: npm test }
  - { id: retry, type: loop, max: 3 }
  - id: fix
    type: agent
    session: { continue: implement }    # reopen implement's session (claude · codex · pi)
    prompt: "Tests failed ({{nodes.retry.iteration}}/{{nodes.retry.max}}): {{nodes.tests.output}}"
  - { id: review, type: agent, skill: code-review, verdicts: [approve, changes] }
  - { id: ok, type: end, status: success }
edges:
  - { from: start, to: implement }
  - { from: implement.done, to: tests }
  - { from: tests.pass, to: review }
  - { from: tests.fail, to: retry }
  - { from: retry.repeat, to: fix }
  - { from: fix.done, to: tests }
  - { from: review.approve, to: ok }
  - { from: review.changes, to: retry }
```

**How a graph runs.** One node runs at a time. A node finishes by leaving through
exactly one **output port**; the edge wired to that port is the next step. An unwired
port ends the run — failed for failure ports (`failed`, `fail`, `exhausted`, `reject`,
`red`, `timeout`), successful otherwise. Every cycle must pass through a **loop** node,
whose counter never resets within a run, so every run is finite.

| Node | Ports | Outputs (`{{nodes.<id>.<field>}}`) |
| --- | --- | --- |
| `start` / `end` | `next` / — (`status: success\|failed`) | — |
| `loop` (`max`) | `repeat`, `exhausted` | `iteration`, `max` |
| `agent` (`prompt`, `skill`, `runner`, `model`, `session.continue`, `verdicts`; after a fork also `review`, `budgetUsd`) | `done`, `failed` — or one port per verdict | `summary`, `verdict`, `costUsd` (a fork branch: `runId`, `status`, `summary`) |
| `check` (`command`, optional `timeoutMs` — default 30 min, then the check and its process group are killed; a background process still holding the output 5 s after bash exits gets the group killed, so no such daemon outlives the node — and `retryOn`, the exit codes a loop retries) | `pass`, `fail` | `exitCode`, `output` |
| `gate.human` (`message`, `timeoutMs?`) | `approve`, `reject` (+`timeout`) | `comment` (the reply text) |
| `ask-user` (`question`, `options?`, `timeoutMs?`) | `answered` (+`timeout`) | `answer` |
| `dispatch` (`prompt`, `runner?`, `budgetUsd?`) | `done`, `failed` | `runId`, `status`, `summary` |
| `git.commit` (`message`) | `done`, `nothing`, `failed` | `sha` |
| `github.draft-pr` (`title?`) | `created`, `failed` | `url`, `number` |
| `github.wait-ci` (`timeoutMs`, `pollMs`) | `green`, `red`, `timeout`, `failed` (the task has no PR) | `status` |
| `github.pr-comment` (`body`) | `done`, `failed` | — |
| `fork` (`branches: 2–4`) | `1` … `4`, each wired to an agent | `runIds` |
| `join` (`wait: all\|any`) | `done`, `failed` | `succeeded`, `failed` |
| `workflow` (`workflow`, `prompt?`, `runner?`, `budgetUsd?`) | `done`, `failed` | `runId`, `status`, `summary` |
| `if` (`condition`) | `true`, `false` | `result`, `value` |
| `git.push` | `done`, `failed` | — |
| `github.pr-checkout` | `done`, `failed` | `number`, `head`, `tree`, `diff`, `meta`, `checkedOut` |
| `git.sync-base` | `done`, `conflict`, `failed` | `conflicts` |
| `github.pr-update` (`ready?`, `addLabels?`, `reviewers?`) | `done`, `failed` | — |
| `github.issue-comment` (`body`, `issue?` — default: the task's issue) | `done`, `failed` | `issue` |
| `notify.webhook` (`url`, `body?` — needs `CEZ_WORKFLOW_WEBHOOKS=1`) | `done`, `failed` | `status` |

- **Fork / join.** Each fork port leads to one agent node, and every one of those agents
  leads into the same `join`. The agents run at once as subtasks through dispatch — fresh
  sessions, each in its own worktree forked from the task branch (the fork commits the
  task's work first), with a budget carved from the parent's, at most four in flight. An
  agent with `review: true` runs as a reviewer of the task branch instead of an
  implementer. `wait: any` takes the first branch to succeed and cancels the rest.
  Sub-workflows run as subtasks the same way.
- **`if` conditions**: `diff-lines` / `diff-files` (`op`, `value`) on the task's own diff,
  `paths-changed` (`glob`: `*` within a folder, `**` across), `output` (`ref:
  <node>.<field>`, `op`, `value` — numeric when both sides are numbers) and `branch`
  (`equals` / `matches` on the base branch).
- **`github.pr-checkout`** takes the first PR URL in the task whose repository this checkout has a
  remote for (same owner/repo on the PR's host, or an SSH URL on a host alias such as
  `git@github-work:o/r` that is no other forge — used only when GitHub names the PR's head), and
  fetches its `pull/<n>/head` from that remote into a private ref deleted afterwards (never
  `FETCH_HEAD`); with no such remote it fetches nothing. SSH runs with `-o BatchMode=yes` appended
  to your own `GIT_SSH_COMMAND` or `core.sshCommand` (a `GIT_SSH` program is left as it is). When GitHub
  reports the PR's head, the two must agree (one re-fetch after a short wait if
  `refs/pull/<n>/head` lags a push). It exports that head under
  `~/.cezar/pr-checkouts/<repo>/<run>/tree` (symlinks as plain files, no LFS download, and on git
  2.42+ none of the PR's `.gitattributes` filter drivers), outside every working directory —
  in-place runs included — so the task's branch, files, Changes and merge/push/PR actions stay the
  base's. Beside the tree it saves read-only `pr-<n>.json` and `pr-<n>.diff` (`gh pr diff`, else a
  diff against the PR's base fetched fresh; `headVerified` and `diffBase` say how much GitHub
  confirmed, and `diffBase` names the task's base when GitHub did not name the PR's); the run's
  artifacts get read-only copies. Every Claude step can read that folder once it exists (added at
  the folder root, never `tree/`) and may write none of it, nor the artifacts copies (deny rules,
  in every permission mode). No step runs in it, so the PR's `.claude`/`.pi` settings, hooks and
  `.mcp.json` never load; a check against Claude Code 2.1.328 also found that a `CLAUDE.md` or
  `.claude/skills` nested in `tree/` did not load on reading files there, and review steps have no
  Skill tool. The exported `tree/` is freed on the idle-worktree schedule (default 7 days), on
  archive and on a manual reclaim (`pr-<n>.json` and its artifacts copy then say `checkedOut: false`; a re-run exports
  it again), and the whole folder is deleted with the task. It never throws: a disk error, no
  remote, an old git without `--no-write-fetch-head` (2.29+) or a private repo the remote cannot
  reach leaves by `failed`, and the reviewers fall back to `gh pr view`/`gh pr diff`. It posts
  nothing, and under `CEZ_DRY_RUN=1` fetches nothing.
  Your own Claude settings still apply to these steps: a broad allow rule there (say
  `Bash(npm run:*)`) widens what a reviewer may run, now with the PR's code on disk.
- **`git.sync-base`** merges the freshest base into the task branch. On a conflict it
  leaves the merge in progress and leaves by `conflict` — wire that to an agent to
  resolve it (`{{nodes.<id>.conflicts}}` lists the files).
- **Built-in templates** — `implement-and-verify`, `implement-review-pr`, `review-council`
  (three fresh reviewers at once, then a judge that ships or sends it back), `fix-ci` — sit
  next to `quick-task` (still the default). Open one in the editor; it saves as your copy.
  The Run tests check of the two implement templates runs only the tests related to the
  change: the implement agent records the command it ran in `$CEZ_TEST_COMMAND_FILE`, and
  the check re-runs it. With nothing recorded it runs the tests related to the diff (vitest
  `--changed`, jest `--changedSince`), and the whole `npm test` only when there is no such
  mapping, one at a time per repository (`cez heavy`).
- **Human gates.** Choose **Approve** or **Reject**, or reply in the task composer or
  through `cez-manager task say`. Plain replies such as “approve” and “reject” take the
  corresponding path. “Request changes”, “stop here”, “not yet” and “don’t push” take the reject path. Other text, such as
  “rebase first”, approves with instructions. An agent applies them on the task branch
  before the workflow advances. If the agent cannot confirm completion, the gate asks again; if it
  reads the reply as “do not continue”, the gate takes the reject path.
  In `implement-review-pr`, `review-council`, and custom graphs whose approve port leads
  directly to a PR node, **Approve** opens a draft. Choose **Approve, open a full PR** or
  include “open a full PR” in your reply to open it ready for review.
- **Restarts** resume a walk parked at a gate, question, CI wait or subtask (or mid-check)
  at that node; an interrupted agent node keeps the usual Continue path.
- **Verdicts.** An agent with `verdicts` ends its turn with `CEZ:VERDICT <name>`; the
  graph branches on it. No verdict → one reminder in the same session, then `failed`.
- **Waits hold no slot.** A gate, question, subtask or CI wait gives its `maxParallel`
  slot back while it waits, and always has an exit: the answer, Cancel, Finish, its
  timeout, or a restart.
- **`CEZ_DRY_RUN=1`** fakes the PR and reports CI green, so a graph can be walked end
  to end offline. In the editor, **Simulate** walks it without running anything.
- **Watching a run.** A task started from a graph workflow gets a **Graph** tab: each
  node's status, iterations and cost, loop counters, and the edges the run took.

## How it runs agents

cezar shells out to your locally installed, logged-in agent CLI —
**your subscription, no API key**. With the default Claude Code backend that
means headless `stream-json` mode, tool access via `--allowedTools`, with
unapproved tools denied without prompting (`--permission-mode dontAsk`) inside
the task's worktree — but note the zero-config default list (`Read`, `Edit`,
`Write`, `Grep`, `Glob`, `Bash`) grants unrestricted `Bash` unless a step sets
`bashAllowlist`, so treat a run as having full shell access in its worktree,
not a sandboxed allowlist. Set `CEZ_APPROVAL_GATE=1` to select Claude's
`acceptEdits` mode, but cezar has no cockpit permission response channel, so
approval prompts are not actionable in the cockpit. A project can instead turn
**Settings → Agents → Skip all permission prompts** on (`"bypassPermissions": true`
in `.ai/cezar/config.json`): its Claude tasks then run with
`--permission-mode bypassPermissions`, so every tool call — including commands
outside the Claude Code Bash sandbox and tools a step did not list — is approved
without asking. It is off by default, never applies to read-only tasks or a manager's
own turns, and is ignored on a hosted cockpit (which also refuses to turn it on), while
`config.json` is tracked by git, or when cezar runs as root (Claude Code refuses
bypass mode for root). Codex, Junie and OpenCode are driven through their own
native protocols and don't honor `allowedTools` at all — see
[Coding agent backends](#coding-agent-backends) for what each one actually
locks down. Nothing runs on a server you don't own.

Useful environment variables:

| Var | Effect |
|---|---|
| `CEZ_DRY_RUN=1` | Run every agent's tasks on its bundled mock instead of the real CLI (`claude`, `codex`, `opencode` and the rest); the Codex and OpenCode health checks and model catalogs use the mock too — the entire cockpit works offline, for demos and development. |
| `CEZ_TRIAL=1` | Trial-copy mode (used by `npm run new-view:try-my-data`). Off by default. Combined with `CEZ_DRY_RUN=1`, shows a quiet trial banner, stops background watch/job/automation/follow-up/recovery/reap loops, never resumes pre-copy manager sessions or connectors, and lets only the first-visit AI sort and user-typed manager/goal chat messages reach the real Claude CLI. The trial launcher’s `--publish-reviews` option lets an explicit click on a review card publish to GitHub from the local preview. The `--forge-actions` option adds explicitly chosen merges. |
| `CEZ_REMOTE_AGENT_ACCOUNTS=1` | Allow **Settings → Agent accounts** and **Automatic fallback** (#2332) in a remote/self-hosted cockpit. Enable this only behind an authenticated perimeter: account folders expose absolute host paths and the details view can expose account identity. Remotely added folders are confined to `CEZ_BROWSE_ROOT`, including symlink ancestry. Local desktop actions stay disabled; **Connect** returns the exact login command to run on the host. |
| `CEZ_USAGE_LOG=0` | Stop recording plan-limit usage. On by default and local only: Claude (Pro/Max) and Codex (ChatGPT) limit readings plus per-turn activity go to `~/.cezar/usage-ledger/` (kept 90 days, no prompts or code) and feed Dashboard → Usage & cost → Plan limits and `cezar usage`. One account can also be opted out in Settings → Agent accounts. |
| `CEZ_TELEMETRY=0` | Block usage telemetry even after you opted in. Telemetry is opt-in — nothing is sent until you answer yes in the cockpit, Settings → Privacy or `cezar telemetry enable` ([docs/telemetry.md](telemetry.md)). `DO_NOT_TRACK=1` works too. `CEZ_TELEMETRY=1` only lifts the CI / test-runner / `CEZ_DRY_RUN=1` block; it never grants consent. |
| `CEZ_INSTANCE_ID` | Internal server-install identity set automatically in generated systemd/launchd services; normally leave unset. It is surfaced additively by `/api/v1/health` for install verification. |
| `CEZ_AGENT_MODELS_LOCKED=1` | Globally lock each runner to the model configured in its native Claude/Codex/OpenCode settings while keeping runner selection available. Exact `1` also delegates authentication and provider enablement to those native agents, so Cezar skips its credential probes and provider-disable preferences. Existing Cezar presets are preserved but ignored, and an environment change requires a restart. The config-file equivalent is `"modelsLocked": true` in global `~/.cezar/config.json` or one repository's `.ai/cezar/config.json`; config-file locks do not disable provider checks. |
| `CEZ_APPROVAL_GATE=1` | Select Claude's `acceptEdits` mode. Cezar has no cockpit permission response channel; by default, unapproved tools are denied without interrupting the run. |
| `CEZ_RUNS_KEEP=<n>` / `CEZ_AUTOMATION_RUNS_KEEP=<n>` / `CEZ_ARCHIVED_RUNS_KEEP=<n>` | How many settled runs a project's index keeps before the oldest are pruned: tasks you started, tasks an automation launched (a separate pool), and archived ones. Defaults 300 / 300 / 500, minimum 1. Settings → Behaviour → Task history overrides the first two. Live runs, runs pinned by an active dispatch tree and tasks the user pinned are never pruned. |
| `CEZ_RELAY_URL=<origin>` | Overrides the phone relay's built-in default and the address in **Settings → Connect a phone → Advanced**, which then shows read-only (spec `.ai/specs/2026-11-01-relay-qr-pairing.md`). You do not need it: Connect a phone works out of the box, and Advanced saves a custom address to `~/.cezar/config.json`. `https://` anywhere; `http://` only for `127.0.0.1`, `localhost` or `[::1]`. One trailing `/` is accepted. Set but invalid, it still wins and phones cannot connect, so nothing falls through to a relay you did not name. Nothing connects before **Test** or **Connect a phone**, and the socket lasts only while a phone is paired. |
| `CEZ_RELAY=0` | Blocks everything relay-related: hides the section, refuses its routes, and leaves no socket for phones already paired. |
| `CEZ_RELAY_KEEP_AWAKE=0` | Never keeps the computer awake for a paired phone. By default, on macOS with the relay on and a phone paired, cezar runs `caffeinate -i -w <pid>`: idle system sleep is held off so the phone can still reach a screen-locked computer, display sleep is not. **Settings → Connect a phone → Keep this computer awake for your phone** turns it off for one computer; it costs battery on a laptop. Never runs under `CEZ_DRY_RUN=1`. |
| `CEZ_PUSH=0` | Turns phone push off. Unset, nothing is sent until a paired phone switches notifications on for this computer in its own app; then a manager's approval, question or important reply, or a task newly waiting on you, sends one text-free signal through the relay (at most one a minute, none while the app is open), and the phone shows "Cezar needs you". With `CEZ_PUSH=0` cezar takes no grant and sends nothing. |
| `CEZ_DESIGN_MODE=0` | Turn off Design Mode in a task's **Preview** tab (spec `.ai/specs/2026-10-09-design-mode.md`). Unset, it is on for a local cockpit: switching it on makes cezar re-serve the previewed local `http://` dev server on a second `127.0.0.1` port with an element picker injected, so you can click an element and send the agent a note about it. The port opens only on that click and closes when idle. Off on a hosted cockpit, where a loopback port reaches nobody — there is no `=1`. `CEZ_DESIGN_MODE=hosted` (with `CEZ_REMOTE=1`) opts a hosted cockpit in (spec `.ai/specs/implemented/2026-11-28-hosted-design-mode.md`): nothing is mirrored; the host's ingress injects the picker. See *Hosting Design Mode* below. |
| `CEZ_FOLLOWUPS=1` | Turn on the global follow-up **Inbox**: agents are asked to leave follow-ups in `todos.json` when they finish, and the Inbox view appears. Off by default — each task's own **Notes** handoff journal runs either way. |
| `CEZ_MANAGERS=0` | Turn **managers** off (spec `.ai/specs/implemented/2026-10-31-managers.md`). On by default, and nothing runs until you create one: a manager is a global, long-lived agent you chat with, connected to one or more projects. It watches them on its cadence (a check with no new attention item makes no model call), starts and steers tasks, and proposes merges and automation enables that only happen when you approve them in the chat. Tool limits (`Read`, `Grep`, `Glob`, a `Bash` allowlist of `cez-manager` plus read-only `gh` — no `git` — and Write only under the manager's own `files/` folder) are enforced on Claude, Pi and Codex: Claude through its hook, Pi by dropping `Bash`, Codex through cezar's shell broker (see the Codex manager notes above). Other backends do not honor `allowedTools`, so there the system prompt is the only fence. Only the exact value `0` opts out; opted out, the Manager mode is absent, the endpoints answer `409` and no timer starts. Read at boot; definitions and chats in `~/.cezar/` are kept either way. |
| `CEZ_AUTOMATIONS=0` | Turn **automations** off. On by default since the automations redesign (spec `.ai/specs/2026-09-14-automations-redesign.md`): the Automations view lists GitHub-triggered and scheduled automations, and cezar polls GitHub or fires schedules on each enabled one while it is running — nothing runs until you enable an automation yourself. An agent can also **create an automation from a prompt**: type "whenever a PR is opened, review it" into New task — pick the built-in `create-cezar-automation` skill, or just ask; every task's system prompt teaches it to recognise the intent — and the agent writes the definition and creates it through `cez automation create` (paused, with a `cez automation check` preview of what it would match), then links the Automations page. Only the exact value `0` opts out (`CEZ_AUTOMATIONS=1`, the old opt-in, is accepted and changes nothing); opted out, the nav item is absent, the endpoints answer `409`, and the workspace scheduler never starts. Read at boot, so restart after changing it; definitions, receipts and high-watermarks are kept either way. |
| `CEZ_WEBHOOKS=1` | Enable project lifecycle notifications in Settings → Webhooks. Off by default; independent of graph workflow notifications. See the [receiver guide](../packages/cezar/docs/webhooks.md). |
| `CEZ_WORKFLOW_WEBHOOKS=1` | Let a workflow graph's **`notify.webhook`** node POST to the URL it names (JSON: `text`, `run`, `node`). Off by default: a workflow file — which can be imported from anywhere — calling out to an arbitrary URL widens exposure, so it is opt-in. Off, the node leaves by `failed` with a note; under `CEZ_DRY_RUN=1` nothing is sent either way. |
| `CEZ_TERMINAL=1` / `=0` | The task view's interactive **terminal** (spec `.ai/specs/2026-10-07-task-workspace.md` §6). Unset it is on for a local cockpit and off on a hosted one (`CEZ_REMOTE=1` or a non-loopback bind). `1` allows it there too — without a sign-in in front of cezar this hands a shell on the server to anyone your reverse proxy admits. `0` turns it off everywhere. The same policy gates every other host terminal: Settings → Agents install, update and sign-in sessions, and the project workspace terminal opened by `--preview-url`. A platform with no prebuilt PTY binary reports the terminal unavailable with a reason instead of failing. |
| `CEZ_DISPATCH=0` | Turn OFF **task dispatch**, which is on by default: a running task may start other cezar tasks with `cez task create` — each in its OWN worktree forked off the parent's branch, with a budget carved out of the parent's — and they report back into the parent's session when they settle (`cez task report`). Children appear nested under their parent in the task lists. Tasks talk through a tree directory (`.ai/cezar/dispatch/<root>/`: the brief, each task's order/notes/report, an inbox per task) and cezar wakes a parked recipient when a file lands. A `--kind review` child judges another task's branch and answers with a verdict. ON by default (the owner-approved exception to "cost-widening features are opt-in" — see `AGENTS.md`), and only the exact value `0` turns it off; with it off the `/runs/:id/dispatch` and `/runs/:id/report` routes answer `409`, no task is told about the CLI, and the cockpit hides the "Review open PRs" template. A headless `cezar run` never dispatches either way — there is no cockpit for the CLI to reach, so no task is told about it. Read at boot, so restart after changing it. This is the widest cost-widening flag here — one task can start four more agents — so give dispatching tasks a budget. |
| `CEZ_MONITORING_PR_WATCH=0` | Spend a model turn on every automatic monitoring wake-up again. On by default (#2040): when a task parked on `CEZ:MONITORING` has a PR, each wake-up first reads that PR with one `gh pr view`, and if its head, checks, review state, reviews and comments are the same as when the task parked, the tick is noted in the timeline and spent without waking the agent. A change wakes it at once; after five quiet ticks in a row it wakes anyway. Quiet ticks count toward the 40 automatic wake-ups, so a parked task hands off to you no later than before. When `gh` cannot answer (not installed, logged out, offline, `CEZ_DRY_RUN=1`) every tick wakes the agent as before. Between ticks the same park reads its PR every 15–30 seconds and wakes the agent at once when a check run finishes, it conflicts, a review lands or it merges or closes, once per commit and change, counted toward the 40 wake-ups. Only the exact value `0` turns both off. |
| `CEZ_FORGE_PROBE=0` | Turn off the anonymous HTTPS check for unknown code hosts. By default, when you open a project on a local cockpit, cezar can send one background `GET /api/v4/version` to the host of its git remote. The request sends no token, cookie, or repository path. Remote names, local CLI configuration, and saved choices still work with the check off. Dry runs skip network detection. |
| `CEZ_PR_EVENTS=1` | Listen to GitHub's pull request events for watched PRs (manager `cez manager watch` and tasks waiting on CI). Off by default. When on, each watched github.com PR runs one `gh event listen --follow` with your own `gh` login, and an event (a check suite finishing, a review, a push, a conflict, a merge or close) makes Cezar read the PR at once instead of at its next 15–30 second read. Each listener is a process and a GitHub event subscription, and accounts get a limited number of those. If `gh` cannot attach (older `gh`, GitHub Enterprise, preview not enabled), events stay off until restart. Polling always continues underneath. |
| `CEZ_TASK_PROCESS_REAP=0` | Turn OFF **leftover-process reaping**, which is on by default (#1411). When a task settles, cezar sends its owned processes still carrying `CEZ_TASK_ID` (or, for a `command:` check step, the ownership tag that carries no task authority, #2467) SIGTERM after five seconds and SIGKILL three seconds later. A task you Continue within the grace is left alone. On boot and on a project's first open, cezar also stops owned leftovers from tasks that were running or already inactive, and waits before resuming. The timeline records command arguments and PIDs. As a best-effort safety net, common secret-looking forms in those arguments are masked (`NAME=value`, `--name value`, `Authorization`/`Cookie` and other secret-named headers, a URL's `user:password@`, `-u user:password`); other spellings can still pass, so keep secrets out of a command line. Ownership uses `CEZ_HOME_ID` and `CEZ_INSTANCE_PID` plus `CEZ_INSTANCE_START` to identify processes started by this cezar, its verified self-update predecessor, or a cezar that has exited. Older, untagged processes are eligible only after a verified self-update handoff (an in-cockpit restart or the desktop app's relaunch), in any project, for a task being resumed whose whole tree is orphaned. Its roots must be children of PID 1 or the exiting predecessor. Orphans adopted by a different Linux subreaper are left running. Linux and macOS only. Only the exact value `0` turns it off. |
| `CEZ_HEAVY_SHIMS=0` | Turn OFF the **heavy-run shims**, which are on by default. Every task agent gets `~/.cezar/heavy-shims/bin` first on its PATH (manager turns do not); its `npm`, `npx`, `pnpm`, `yarn`, `bun`, `tsc`, `vitest`, `jest` and `playwright` shims run light commands directly and installs, builds, tests and type checks through `cez heavy`, which waits for one of `resources.maxHeavyRuns` machine-wide slots and runs anyway after 90 seconds, below agents' default command timeouts (an explicit `cez heavy -- <cmd>` waits up to 30 minutes). A nested heavy command reuses its parent's slot, even when its script scrubbed `CEZ_*` variables. Watch modes, dev servers and UIs never take one. Linux and macOS only. Only the exact value `0` turns it off. |
| `CEZ_AUTOSAVE=1` | Re-enable the periodic (90 s) autosave commit in task worktrees. Off by default (#471) — turn-end and pre-PR flushes always run, so branches still end complete. Every autosave names its trigger in the commit subject (`cezar autosave (periodic)` vs `(turn end)` / `(run finalize)` / `(pre-PR)`), so the flushes you keep are distinguishable from the timer you disabled. |
| `CEZ_CLAUDE_BIN=/path/to/claude` | Override which `claude` binary is used. Rarely needed: when it is unset, cezar takes `claude` from PATH, and failing that looks where Claude Code's own installers put it — `~/.local/bin`, `~/.claude/local`, `/opt/homebrew/bin`, `/usr/local/bin` — so an install the launching shell never added to PATH is still found. |
| `CEZ_CODEX_BIN=/path/to/codex` | Override which `codex` binary is used. |
| `CEZ_JUNIE_BIN=/path/to/junie` | Override which `junie` binary is used. |
| `CEZ_OPENCODE_BIN=/path/to/opencode` | Override which `opencode` binary is used. |
| `CEZ_CURSOR_AGENT_BIN=/path/to/cursor-agent` | Override which Cursor Agent CLI binary is used. Unset: `cursor-agent` on PATH, then `~/.local/bin/cursor-agent`, then `agent` on PATH. |
| `CEZ_PI_BIN=/path/to/pi` | Override which `pi` binary is used. |
| `CEZ_COPILOT_BIN=/path/to/copilot` | Override which GitHub Copilot CLI binary is used. |
| `CEZ_OMP_BIN=/path/to/omp` | Override which `omp` binary is used. |
| `CEZ_AGY_BIN=/path/to/agy` | Override which Google Antigravity CLI (`agy`) binary is used. |
| `CEZ_GEMINI_BIN=/path/to/gemini` | Override which `gemini` binary (Gemini CLI, run as `gemini --acp`) is used. |
| `CEZ_KIMI_BIN=/path/to/kimi` | Override which Kimi Code CLI binary is used. |
| `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `KIMI_CODE_HOME` | The agents' **own** variables, honoured where the vendor documents one. Setting one moves that agent's **default account** - the config folder cezar discovers. A *second* login of the same CLI is deliberately not an environment setting, since one process-wide value cannot differ per project: add it under **Settings → Agent accounts** and pick it per project. |
| `CEZ_BROWSE_ROOT=~/` | Default root for **Add project → Open local folder…**. The picker cannot navigate above it; a saved workspace value overrides the environment default and must name an existing folder. |
| `CEZ_PROJECTS_DIR=~/cezar/projects` | Default destination for **Clone from GitHub**. Saved workspace settings override it, and missing directories are created recursively. |
| `CEZ_SKILLS_AUTO_UPDATE=0` | Disable automatic checks and updates for upstream-CLI-tracked Open Mercato skill installations. On by default; a saved global Skills setting overrides this environment default. Checks are delayed, bounded, cached, and non-blocking. |
| `CEZ_AGENT_VERSION_CHECK=0` | Turn off the newest-release lookup behind the agent version chips in Settings → Agents. On by default; it asks the npm registry only while that page is open, at most once per six hours per agent, and sends nothing but the package name. Installed versions and minimums still show. |
| `CEZ_UPDATE_CHANNEL=nightly` | Release channel the self-updater follows: `stable` (npm `latest`, the default), `nightly`, or `development` (no automatic updates; pick a cezar worktree or an open PR's preview build by hand). A channel saved from the version chip's dialog overrides this seed. |
| `CEZ_SUPERVISED=1` | A supervisor relaunches cezar (the desktop shell sets `CEZ_DESKTOP=1`, which implies it): after an update the process exits with status 75 instead of re-exec'ing itself, so the supervisor starts the new version. Off by default. |
| `CEZ_AUTONOMOUS_DEFAULT=0` | Seed the New Task Autonomous default (`0` or `1`). Without a seed, skills default on and workflows off; a saved global Resources setting overrides it. |
| `CEZ_WORKTREE_DEFAULT=1` | Seed the New Task Worktree default (`0` or `1`). Without a seed, eligible runs default on; a saved global Resources setting overrides it. |
| `CEZ_WORKTREE_DEPS=0` | Turn OFF **dependency cloning** for task worktrees, which is on by default. cezar copy-on-write clones `node_modules` (root and workspace packages) into a new, resumed or rematerialized worktree that lacks it — APFS clonefile on macOS, `cp --reflink=always` on Linux, never a symlink, hardlink or full copy — from its own cache (`~/.cezar/cache/node-modules`) only, never from the main checkout or another task's worktree. A cache miss makes cezar run a clean `npm ci` or `pnpm install --frozen-lockfile` in the background, under a heavy-run slot, only when the worktree's lockfile and manifests match a commit on the project's base branch (the configured `baseBranch`, else the base remote's default branch, read from the remote-tracking ref; never a fork point, a sha or a `cez/*` branch), never for a pull-request-head run and never under `CEZ_DRY_RUN=1`, with root and workspace lifecycle scripts removed; the next worktree with the same inputs (lockfile, every `package.json`, `pnpm-workspace.yaml`, `.npmrc`, platform, arch, Node major) hits it. The 3 most recently used entries per project are kept; yarn and bun lockfiles are not cached. Cloning is skipped when `node_modules` is not gitignored, disk space is low or the 2-minute budget runs out, and never fails or delays worktree creation. The task timeline notes the clone. Only the exact value `0` turns it off. |
| `CEZ_DISABLE_REPO_LOCK=1` | **Dangerous escape hatch:** allow any run executing in the repository root — an explicit `worktree=false` run, non-Git degradation, or a continuation whose worktree cannot be restored — to proceed without Cezar’s repository-root lease. Agents can overwrite each other’s files or Git state; isolated worktree runs are unaffected. Off by default; only the exact value `1` enables it. |
| `CEZ_SINGLE_PROJECT=1` | Opt into a launch-project-only cockpit: only the exact value `1` enables it. Project add, edit, checkout, folder browsing, and removal are refused and only the launch project is shown. Off by default; stored registry rows are retained, so unsetting it and restarting restores the full multi-project workspace without migration or data loss. |
| `CEZ_HIDE_TOKEN_USAGE=1` | Hide raw input/output token counts throughout the browser cockpit while leaving backend-reported cost visible. Only the exact value `1` enables it; telemetry and API payloads are unchanged, and a restart is required after changing it. |
| `CEZ_HIDE_COST=1` | Hide backend-reported monetary cost throughout the browser cockpit while leaving raw input/output token counts visible. Only the exact value `1` enables it; telemetry and API payloads are unchanged, and a restart is required after changing it. |
| `CEZ_HIDE_TOKEN_METRICS=1` | Legacy master switch that hides both token usage and cost. It takes precedence over the two independent flags; only the exact value `1` enables it, payloads are unchanged, and a restart is required. |
| `GITHUB_TOKEN` | Fallback for GitHub reads/PRs when `gh` isn't authenticated. |
| `CEZ_ENV_PASSTHROUGH=A,B` | Forward these extra host env vars to spawned agents and to trusted workflow check commands. By default agents get a least-privilege env (safe shell/toolchain vars + the backend's own auth + `GITHUB_TOKEN` + `CEZ_*`), not your full environment, and trusted checks get the full host env minus credential-shaped names (`*_TOKEN`, `*_SECRET`, `*_PASSWORD`, `*_API_KEY`, …; `gh` auth stays) — use this to add a var an agent needs or a credential a check needs. Does not widen untrusted fork check environments. |
| `CEZ_AGENT_ENV_FULL=1` | Escape hatch: give spawned agents the full host environment except inherited `CEZ_TRACKER_CAPABILITY` (any casing; explicit per-launch task grants still apply), and trusted workflow check commands their credentials back (pre-hardening behavior). Off by default; only set it if you understand that this hands other host secrets to the agent process. Does not widen untrusted fork check environments. |
| `CEZ_REMOTE=1` | Hosted/server-install mode. The configured port is authoritative so an occupied port fails the real bind with `EADDRINUSE` instead of drifting away from the reverse-proxy upstream; interactive local launches keep bounded auto-increment. Read at startup. |
| `CEZ_AGENT_TMPDIR=0` | Stop giving each task its own temp directory and hand agents the host `TMPDIR` again (pre-#785 behavior). On by default: every run gets `TMPDIR`/`TEMP`/`TMP` pointing at `~/.cezar/tmp/agent/<project>/<task-id>` (or a shorter system temp root when `CEZ_HOME` is inside the checkout or the path would leave no room for a Unix socket), created and write-probed before the agent spawns and reaped when the run ends, so concurrent tasks stop sharing one directory and a task refuses to start rather than run against a temp directory that silently swallows its shell output (see Troubleshooting below). Only an exact `0` disables it, and it disables the whole thing — the pre-spawn check included, so this stays an escape hatch you can actually take. |
| `CEZ_SECRETS_KEYCHAIN=0` | Keep the secret store's data key out of the OS keychain and use the `0600` key file `~/.cezar/secrets/.key` only. By default the key goes to the keychain (macOS Keychain, Linux Secret Service, Windows Credential Manager, via the optional `@napi-rs/keyring`) when one is usable, and to the file otherwise; Settings → Secrets and `cezar secrets list` say which. Only the exact value `0`. |
| `CEZ_REDACT_SECRETS=0` | Disable ambient redaction of recognized token shapes and values from secret-named environment variables in run events and state. Ambient redaction is on by default. Managed agent API keys remain protected. |
| `CEZ_AUTOMATION_ID`, `CEZ_AUTOMATION_NAME` | The scheduled automation's ID and name, supplied to its prepare script. |
| `CEZ_OCCURRENCE_AT`, `CEZ_LAST_RUN_AT`, `CEZ_LAST_WORK_AT` | UTC ISO timestamps for the current occurrence, previous recorded run, and latest occurrence that handed work to an agent. The previous timestamps are empty until recorded. |
| `CEZ_PROJECT_DIR`, `CEZ_STATE_DIR` | The project checkout and the automation's persistent scratch directory, supplied to its prepare script. |
| `CEZ_SCRIPTS_DIR` | The routine scripts store, `~/.cezar/scripts`: one git repository with a folder per project. A routine runs a stored script as `bash "$CEZ_SCRIPTS_DIR/<project>/<file>"`. |
| `CEZ_API_URL`, `CEZ_PROJECT_ID` | Cockpit API URL and project id supplied to prepare scripts for read-only CLI queries such as `cez goal tasks`. |
| `CEZ_REPLAY` | Set to `1` only during a conversion proposal replay run so scripts with side effects print what they would do without changing anything. |
| `CEZ_TITLE_UPDATES=0` | Turn off the live task-title refresh (the namer renames a task once, at its first turn end, then the title stays put). The Settings → Tasks toggle overrides this default. |
| `CEZ_CHECK_INSTRUCTIONS=0` | Run every workflow check step as written. By default, when Settings → Global instructions mention checks or tests, a vitest, jest or pytest check (direct, or a single-command npm script without `passWithNoTests`) costs one cheap, read-only namer-model call, memoised per command, instructions and changed files; the answer may only append existing test files or folders of that runner. Other runners, compound commands, a fork head's checks and landing gates run as written, and so does everything when the instructions never mention checks. Off under `CEZ_DRY_RUN=1` unless set to `1`. |
| `CEZ_AUTONAME=0` | Disable ALL LLM task naming (creation + live) — titles stay heuristic (`437: /om-auto-review-pr`). Under `CEZ_DRY_RUN=1` naming is already off unless forced with `CEZ_AUTONAME=1`. |
| `CEZ_REVIEW_GATE=1` | Turn ON the optional diff-first review gate (#489): a successful, non-autonomous run with changes parks at `review` (Accept / Send back / Draft PR) instead of finishing. Off by default — changed runs settle to `done` with the diff left in the worktree. Only `1` enables. The Settings → Tasks toggle overrides this; autonomous runs always skip it. |
| `CEZ_NO_BANNER=1` | Silence every promo: the `open-mercato/skills` banner and the star-ask line on `cezar serve` startup, the sidebar's ⭐ chip, and the star-ask dialog (shown at most three times per browser, only after a task ends well once three have, and only while you are at the screen). It is also the star count's off switch — with it set, `GET /api/v1/star-count` answers `available: false` and cezar makes no request to github.com for it. Unset, the count refreshes at most every 15 minutes, and only alongside the cockpit's other requests — further paced to GitHub's rate limit (`GITHUB_TOKEN`/`GH_TOKEN`, when set, is sent with the request). Dismissing the banner in the cockpit (back when it had one) still silences the terminal half on its own. |
| `CEZAR_NO_OPEN=1` | `cezar serve` never opens the browser. It already skips opening without a TTY and inside a cezar task (`CEZ_TASK_ID`/`CEZ_TREE_DIR` set), so an agent's QA server never opens a tab. |
| `CEZ_ARTIFACTS_CDN=0` | Close the CDN allowlist of **HTML artifacts** (spec `.ai/specs/implemented/2026-10-22-html-artifacts-and-impact.md`). Agents publish pages into `.ai/cezar/artifacts/<runId>/` (cezar hands each agent the path as `CEZ_ARTIFACTS_DIR`), and the cockpit serves them sandboxed: an opaque origin, `connect-src 'none'`, images only from `data:`/`blob:`. On by default, an artifact may load scripts from cdnjs, jsDelivr and unpkg, styles from those and Google Fonts — the CDN sees the request. `0` drops every `https:` source from the artifact CSP and tells agents to inline everything instead. |
| `VITE_CEZ_API_BASE=http://localhost:4321` | **Build time only**, and only when the cockpit bundle is deployed apart from the service it talks to. Empty (the default) means "the origin that served this page", which is right for both normal cases: the CLI serves the bundle itself, and `npm run dev` proxies `/api` to the local service. A deployment that must be configured without a rebuild can put `<meta name="cez-api-base" content="…">` in the served HTML instead, which wins over this. |

### Hosting Design Mode (`CEZ_DESIGN_MODE=hosted`)

For an operator whose ingress already authenticates and rewrites the task's app (spec `.ai/specs/implemented/2026-11-28-hosted-design-mode.md`). With `CEZ_REMOTE=1`, `GET /api/v1/health` reports `capabilities.designPicker: "host"` and the Preview frames the app's public address as typed. The host must:

- inject `<script src="/__cezar_design__/picker.js" data-cezar-design></script>` into **owner-authenticated** HTML of the app, and nothing for share links;
- answer that path on the **app's own origin** (so a `script-src 'self'` allows it) with the body of `GET /api/v1/preview/picker.js?upstream=<app origin>&parent=<cockpit origin>[&parent=…]`, fetched server-side. `parent` repeats 1–4 times, and must name every hostname the cockpit answers on; derive it from the host's own routing configuration, never from client-supplied headers. The route answers `400` for an invalid origin, a loopback or link-local `upstream`, or an `upstream` that is a `parent` or this cockpit, and `409` unless this mode is on;
- let the cockpit frame the app (`frame-ancestors`), and not send a CSP that blocks same-origin scripts.

Without a conforming host the toggle toasts "Design Mode is not available on this page" after 5 s. Unset the variable to roll back.

### Troubleshooting: the agent's shell returns nothing

**Symptom.** A task on the Claude backend keeps working, but every shell command
comes back with no output and a spurious non-zero exit status — `echo hello`
included. Redirecting into a file inside the worktree still produces the right
content, so the commands genuinely run; only the *capture* is lost. Codex tasks
on the same machine are unaffected, because that backend streams over stdio
pipes instead of round-tripping a command's output through a temp file.

**Diagnosis.** The temp directory the agent was given is out of space or out of
quota. One line tells you:

```bash
echo probe > "${TMPDIR:-/tmp}/probe"   # "Disk quota exceeded" / "No space left on device"
df -i "${TMPDIR:-/tmp}"                # a tmpfs can exhaust inodes long before bytes
```

Under quota the file is *created* and the write then fails, so the backend reads
back a zero-byte capture file and hands the agent an empty result.

**Fix.** Since #785 cezar gives each task its own `TMPDIR` under
`~/.cezar/tmp/agent/<project>/<task-id>` (outside the checkout; a system temp
fallback is used when `CEZ_HOME` is inside it, and an owner-only `/tmp/cez-<uid>` when
either path is too long for a tool's Unix socket, #1936) and write-probes it before spawning, so a broken temp
directory fails the task with `agent temp directory is not writable: …` on the
task thread instead of corrupting its work. If you see that error, free space on
the disk holding the repo. `CEZ_AGENT_TMPDIR=0` turns the whole mechanism off —
per-task directory and pre-spawn check alike — and hands agents the host
`TMPDIR` again, which is the way out if the check itself is wrong on your
platform.

---

## Impact reports: `cez impact`

`cez impact` validates and renders a change-impact report: an architect's and product
owner's view of a pull request or a spec (spec
[`2026-10-22-html-artifacts-and-impact`](../.ai/specs/implemented/2026-10-22-html-artifacts-and-impact.md)).
It is local. It needs no running cockpit and no `CEZ_API_URL`, never fetches and never
checks anything out. Paths default to `$CEZ_ARTIFACTS_DIR` when it is set, otherwise the
current directory.

```bash
cez impact evidence --base main --head HEAD    # commit-pinned evidence.json for a range
cez impact evidence --pr 123                   # the PR's exact base/head SHAs, via gh
cez impact evidence --spec .ai/specs/x.md      # spec text, its blob SHA at HEAD, cited paths
cez impact render                              # review.json (model v4) → impact.html
cez impact render --input r.json --out r.html
cez impact render --demo                       # the made-up example → impact-demo.html
```

- **`evidence`** writes `evidence.json`: the pinned comparison, the changed files, context
  documents, and `public_surface_candidates` (changed paths that look like a public API in
  their ecosystem: package exports, OpenAPI, Shopware/PHP routes, events, `services.xml`,
  entity definitions, migrations, CLI, env, config). A commit that is not available locally
  is reported, not fetched. `--repo <dir>` points it at another checkout.
- **`render`** validates the model and prints `ok: <file> (N views)`. An invalid model prints
  one `path: problem` line per issue, exits `1` and writes nothing, so an older report is
  never overwritten by a broken one. Usage errors exit `2`.
- The report is one self-contained HTML file with a strict CSP that allows no network. It
  follows the system theme; `impact.html#theme=dark` or `#theme=light` forces one.

---

## Starting or reusing the cockpit

A plain `cezar` / `npx cezar-run` is an add-and-open gesture. It reuses the verified compatible
cockpit already running for this user, registers the current project there when it is not known,
and opens (or, with `--no-open`, prints) its canonical `/p/<project>/` URL. If no compatible owner
exists, the command starts the server normally. `--port` chooses the preferred port only for that
new-server path; it does not request a second interactive cockpit.

`--preview-url <http(s) address>` (#1608) opens the project's **workspace** instead,
`/p/<project>/workspace?preview=<address>`: that app in the Preview beside a terminal in the
project checkout, before any task exists. Nothing is started — no task, worktree, prompt or app
command — and the address keeps its path and query; it is normalized as a WHATWG URL, so a default
port (`:80`/`:443`) is dropped, an empty path becomes `/` and the host is lower-cased. Only `http:`/`https:` without
credentials is accepted (anything else exits 1), the terminal keeps its own policy (`CEZ_TERMINAL`,
hosted mode), and an app that is not up yet stays retryable in the Preview. A loopback address
loads at once; any other host waits for an **Open** click, so a crafted link cannot frame a remote page. A launcher can detect
support from `capabilities.projectWorkspace` on `/api/v1/health`; an older cockpit rejects the flag.

The disposable ownership records live under `~/.cezar/runtime/cockpits/` with user-only
permissions. A PID is never trusted by
itself: cezar checks the process's OS start/boot identity and a random identity echoed by health.
Stale records are reclaimed only after the exact owner is proven dead; an alive but unreachable or
mismatched owner fails closed rather than starting duplicate schedulers. The private lease token
authorizes only the same-user CLI's project-registration handoff (including to a hosted service);
the public health `runtimeId` grants no authority. Deleting the runtime directory is safe only
while all cockpits are stopped.

Installed and strict remote services keep role-specific singleton slots, so named installs may
coexist and a service manager never abandons its configured endpoint. A human launch automatically
prefers the verified default installed service, then the ordinary interactive slot.

---

## Secret storage and recovery

The vault encrypts values with AES-256-GCM. It reads the data key on each use from
an existing private `secrets/.key` file or the OS keychain. A readable legacy shared key
is reused, including by a new home. When initialization creates a new keychain key,
`secrets/.keychain-account` records its separate account.
Keep the marker with backups and when moving a home. Older versions cannot read new
keychain identities: use a separate home for downgrade and never mix old/new writers.

If the keychain is locked, unlock it and retry; do not delete secrets. Damaged account
metadata blocks writes. Settings and `cezar secrets list` show unreadable values by name,
without revealing their contents.

For a lost key, restore the key and account marker from backup. If restoration is
impossible, remove all unreadable values with `cezar secrets list/unset` (including
`--workspace`) and any encrypted connections with `cez tracker-connections list/remove`.
Remove orphaned `secrets/<project>.json` files for unregistered projects manually.
A replacement key is created only when no ciphertext remains. If the lost key belonged
to a keychain this environment cannot use, also remove the stale `secrets/.backend`
hint after removing the ciphertext. Paths are relative to `CEZ_HOME` (default `~/.cezar`).

---

## Talking to a running cockpit

The cockpit is a local HTTP server; CLI commands, MCP clients (through `cez mcp`) and scripts
can talk to it while it runs. They find it through `CEZ_API_URL` — the address the cockpit
printed after `cockpit →` when it started (`http://127.0.0.1:4321` unless that
port was busy or you passed `--port`).

### From a shell: `cez runs`, `cez task`, `cez automation`, `cez tracker`

Inside a task, cezar sets `CEZ_API_URL`, `CEZ_PROJECT_ID` and `CEZ_TASK_ID` for
the agent. From your own terminal, set the address yourself:

```bash
export CEZ_API_URL=http://127.0.0.1:4321
cez runs list                       # this project's tasks, newest first
cez runs list --status running,review --json
cez automation list                 # automations, with state and counts
cez task tree <run id>              # a dispatch tree
cez task tag <run id> --add "review batch" --remove old   # edit a task's tags
```

`cez task create … --tag <name|id>` (repeatable) and `cez task tag [<run id>]
[--add <name|id>]… [--remove <name|id>]…` work with [task tags](#task-tags): a
name reuses the tag visible in the task's project or creates a project tag, an
id (`tt-…`) names one exactly, and `--remove` by name matches the task's current
tags. `task tag` defaults to `CEZ_TASK_ID` and prints the resulting tag names.

A task started by a Jira/Linear automation also gets `CEZ_TRACKER_CAPABILITY`, a
per-session secret for `cez tracker read|comment|transition` on its own issue only
(see [issue trackers](issue-trackers.md)). It is generated by cezar, dies with the
session and is never a setting; it replaces the Jira/Linear tokens tasks used to get.
Inherited `CEZ_TRACKER_CAPABILITY` values (any casing) are stripped from agent environments, including with `CEZ_AGENT_ENV_FULL=1`; only a grant supplied explicitly through the launch's `extraEnv` is passed. Trusted and untrusted check environments also strip this inherited variable. Trusted checks retain host environment and PATH inheritance and may source login profiles. Untrusted fork checks receive only essential shell/locale/platform variables and run context, with no inherited credentials, runtime startup hooks or shell profiles. This is not an OS isolation boundary: fork code can still read accessible credential files. Its value is treated as a secret for transcript redaction.

On a cockpit that serves several projects, add `CEZ_PROJECT_ID=<id>`
(`cezar projects` lists the ids); without it every command addresses the
project the cockpit was started in.

`CEZ_API_URL` is never guessed. For an agent, its absence is how the cockpit
says dispatch or automations are unavailable, and a fallback would let a task
write to whatever cockpit owns the port. So a command run without it exits `2`
and explains how to set it (inside a task, it tells the agent to stop and
report instead). `cez mcp`, below, is the one client that looks for a cockpit
by itself — the one this user is running — and only outside a task.

An automation's **Dispatch off** setting denies cezar child creation for each run it launches,
including variants, Continue and restart recovery. `cez task create` exits `1` with the reason,
and the dispatch HTTP endpoint answers `409 { error }`, even with a known cockpit address.
Tracker commands, automations, handoff and reports from existing children keep their transport.
Backend-native subagents and graph-workflow fan-out are separate from this setting.
Ordinary tasks still have dispatch on by default. Older automation runs without a saved grant
need a saved dispatch intent to create children; otherwise launch a new run with Dispatch on.
Editing the automation later does not change an existing run's authorization.

`cez runs` is read-only. Cancel, relaunch and archive from the cockpit, or call
the API below.

### From another agent: `cez mcp`

`cez mcp` is an [MCP](https://modelcontextprotocol.io) server on stdio for
agents that run *outside* cezar — Claude Code, Codex, OpenCode or your own
orchestrator — so they can hand work to a running cockpit and follow it. It is
a thin client of the API below (spec `.ai/specs/2026-11-08-cez-mcp.md`). Start
the cockpit as usual, then add one entry to the agent's MCP config:

```bash
claude mcp add cezar -- npx -y cezar-run mcp      # Claude Code
```

```toml
# Codex, ~/.codex/config.toml — wait_for_tasks holds a call up to 45 s
[mcp_servers.cezar]
command = "npx"
args = ["-y", "cezar-run", "mcp"]
startup_timeout_sec = 60
tool_timeout_sec = 60
```

OpenCode takes a `"type": "local"` entry with the same command. Use `cez mcp`
instead of `npx -y cezar-run mcp` when cezar is installed as a command. Codex
asks before every write tool; under `codex exec`, which cannot ask, set
`default_tools_approval_mode = "approve"` (or approve tools one at a time).

**Finding the cockpit.** `--url`, else `CEZ_API_URL`, else the cockpit your user
is running (its record under `~/.cezar/runtime/cockpits/`, confirmed through
`/api/v1/health`), else one look at `http://127.0.0.1:4321` — never a port
scan. A running cockpit that cannot be verified is an error asking for `--url`.
The handshake needs no cockpit; a missing one is a tool error, and one restarted
on another port is found on the next call.

**Which project.** Tools that name no `projectId` target `--project`, else
`CEZ_PROJECT_ID`, else the registered project holding the working directory.
When none holds it, or the registry cannot be read, reads use the boot project
and `start_task` without `projectId` refuses (with the project list, when it has
one) — unless the cockpit serves only its boot project. A task in another
project needs its `projectId`; the 404 says so.

**Flags.** `--project <id>`; `--read-only` (the write tools are not registered
at all); `--header "Name: value"`, repeatable, for a cockpit behind a proxy.
From a laptop to a cockpit on the LAN:

```bash
claude mcp add cezar-ro -- npx -y cezar-run mcp --url http://192.168.1.20:4321 --read-only
claude mcp add cezar    -- npx -y cezar-run mcp --url http://192.168.1.20:4321 --project my-app
```

**Inside a cezar task** (`CEZ_TASK_ID` set) `cez mcp` is read-only whatever the
flags, and tells the agent to start sub-tasks with `cez task create`, where
dispatch's limits apply. An absent `CEZ_API_URL` there means the cockpit
withheld it, so `cez mcp` does not look for one.

**Tools.** snake_case names in the cockpit's word *task*, camelCase arguments,
all four hints declared, `structuredContent` matching each `outputSchema`.

| Tool | What it does | Route |
| --- | --- | --- |
| `list_projects` | projects the cockpit serves | `GET /projects` |
| `list_workflows` | workflows `start_task` accepts | `GET /workflows` |
| `list_models` | models a runner can use here | `GET /models` |
| `list_tasks` | tasks across projects, newest first; filter by project/status | `GET /workspace/runs-index` |
| `get_task` | the full task record, long text clipped | `GET /runs/:id` |
| `get_task_status` | compact status — cheap to poll | `GET /runs/:id` |
| `list_task_events` | transcript events, oldest first; `afterSeq` reads only what is new | `GET /runs/:id/history` |
| `wait_for_tasks` | wait (≤ 45 s) until tasks settle | `GET /runs/:id`, polled |
| `start_task` | start a task from a named workflow; returns at once | `POST /runs` |
| `cancel_task` | stop a task (destructive) | `POST /runs/:id/cancel` |
| `push_task_branch` | push the task's branch, never forced | `POST /runs/:id/git/push` |
| `send_task_message` | answer a `waiting` task (also `running`, `queued`) | `POST /runs/:id/messages` |
| `review_task` | the review gate: `accept`, or `send_back` with `notes` | `POST /runs/:id/finish` / `/continue` |

The first eight are the `--read-only` set. The write tools do what the cockpit's
buttons do, and only that: `send_task_message` never reopens a finished task;
`review_task` `accept` marks the task `done` with no merge, commit, push or PR,
and refuses a task working in place (`worktree: false`), whose finish may commit
to the base branch; `push_task_branch` never forces — a rejected push is an
error, not retried.

```text
start_task { workflow: "quick-task", task: "…" }                   → { id: "4f1c…", projectId: "repob", status: "queued" }
wait_for_tasks { taskIds: ["4f1c…"] }                              → { tasks: [{ status: "running" }], timedOut: true }
wait_for_tasks { taskIds: ["4f1c…"] }                              → { tasks: [{ status: "waiting" }], timedOut: false }
send_task_message { taskId: "4f1c…", text: "Option B." }           → { delivered: true, status: "waiting" }
review_task { taskId: "4f1c…", decision: "accept" }                → { finished: true, status: "done" }
push_task_branch { taskId: "4f1c…" }                               → { pushed: true, branch: "cez/4f1c…", remote: "origin", upstreamSet: true }
```

Answer size (40 000 characters), `list_task_events` paging (`truncated`,
`nextAfterSeq`, `skippedAfterSeq`, `gap`), `activity: "closed · idle"` and what
cancelling a call does are on the feature page,
[Drive Cezar from another agent](site/content/docs/03-features/setup-and-integrations/mcp.mdx).

### The HTTP API

- **Everything is under `/api/v1`.** The unversioned `/api/*` spelling was
  removed on purpose and answers `404` — `GET /api/v1/runs` is right,
  `GET /api/runs` is not.
- **Project scope.** Every project route also answers under
  `/api/v1/p/<projectId>/…`; the unscoped path is bound to the project the
  cockpit was started in. Workspace-wide routes (`/api/v1/projects`,
  `/api/v1/workspace/…`) have no scoped twin.
- **Discovery.** `GET /api/v1/health` answers without the request-origin guard,
  so it is the call to probe whether a cockpit is up and which version it runs.
- **Routes and shapes.** The route inventory is section 2 of
  [BACKWARD_COMPATIBILITY.md](../BACKWARD_COMPATIBILITY.md); every request and
  response is a zod schema in [`packages/contract`](../packages/contract/src).
  The common ones: `GET/POST /runs`, `GET /runs/:id`,
  `POST /runs/:id/{cancel,messages,continue,archive}`, `GET /automations`.
- **No built-in auth.** The cockpit binds `127.0.0.1` and trusts the machine;
  see [Remote access](#remote-access-host-cezar-on-a-server) before exposing it.

---

## Coding agent backends

cezar is not married to one vendor. Every agent step runs through a single
`AgentRunner` seam with five built-in backends:

| Backend | CLI | How cezar drives it | Tool access |
|---|---|---|---|
| **Claude Code** (default) | [`claude`](https://github.com/anthropics/claude-code) | Headless `stream-json` mode. | Per-tool `--allowedTools` (`bashAllowlist` scopes `Bash`); `dontAsk` denies unapproved tools without prompting (`CEZ_APPROVAL_GATE=1` selects `acceptEdits`, but cezar cannot answer permission prompts). |
| **Codex** | [`codex`](https://github.com/openai/codex) | `codex app-server` — JSON-RPC over stdio, the same transport the Codex IDE extensions use. | Explicit read-only grants use an isolated, verified runtime and cezar’s read broker. Omitted/exact-default grants retain `danger-full-access` with `approvalPolicy: never`. `CEZ_CODEX_NETWORK=0` selects network-blocked `workspace-write` for unrestricted tasks and denies brokered GitHub reads for restricted steps. |
| **Junie** _(experimental)_ | [`junie`](https://junie.jetbrains.com/cli) | `junie --acp=true` — the real Agent Client Protocol over stdio, the same transport JetBrains IDEs use. | Ignores `allowedTools`; every permission is auto-approved. |
| **OpenCode** _(experimental)_ | [`opencode`](https://opencode.ai) | `opencode serve` — a local HTTP server with an SSE event stream. | Ignores `allowedTools` entirely; OpenCode's own permission config applies; a prompt it raises shows up as a card to allow or reject in a non-autonomous cockpit run, and is refused in autonomous and headless (`cezar run`) runs. |
| **Cursor** | [`agent`](https://cursor.com/docs/cli/overview) (Cursor Agent CLI) | Headless print mode: `agent -p --force --trust --output-format stream-json`. Continue is fresh-session in v1 (print mode exits per turn). Its documented output carries no token/cost figures, so a Cursor run's header always reads zero tokens and no cost — that is the backend not reporting usage, not the run using nothing. | Ignores `allowedTools`; `--force` / `--trust` auto-approves tool use for unattended runs. |
| **pi** _(experimental)_ | [`pi`](https://github.com/badlogic/pi-mono) | Persistent `--mode rpc` over JSONL; models are picked with the `provider/model` convention. | Maps `allowedTools` onto pi's `--tools` allowlist; a configured `bashAllowlist` disables Bash because pi cannot express command-prefix rules. |

> ⚠️ **Junie, OpenCode and pi support are experimental.** All three runners work
> but are less battle-tested than the Claude Code and Codex backends, and Junie
> and OpenCode ignore `allowedTools` (Junie auto-approves every permission). Treat
> them as previews and expect rough edges.

On startup cezar probes which CLIs are installed and the cockpit only offers
the backends it found — install any one of the five and you're operational.

**Models come from your own machine.** The model picker does not ship a list of
vendor releases that goes stale between cezar versions. For Claude, Codex, Cursor, Junie and
OpenCode cezar asks the CLI on your host what *it* currently offers (Claude
Code's `list_models` control request; the Codex app-server's `model/list`;
Junie's ACP `session/new` config options; `opencode models`) and shows exactly
that, in that order — so a model your account gained yesterday is selectable
today with no cezar release, and one your provider retired stops being offered.
Discovery is read-only, costs no tokens, and is cached briefly in memory;
the picker's **Refresh models…** re-asks the CLI now (a failed re-ask keeps
the last list it had). If the
CLI is missing, logged out, too old or slow, the picker quietly falls back to
that runner's built-in entries (`auto` plus Claude's tier aliases) and says so
in a status row; `pi`, which has no host-local catalog yet, always shows its
built-in entries. `auto` — send no model at all and let the CLI decide — is
always available, and a model you pinned by hand stays selectable even when it
is no longer advertised.

**Pick a backend at three levels** (most specific wins):

1. **Config default** — `"defaultRunner": "codex"` in `.ai/cezar/config.json`.
2. **Per task** — the backend picker next to the task box in the cockpit.
3. **Per workflow step** — `runner:` on any step in the YAML.

Per-step overrides are what make **mixed-agent strategies** a one-liner:
implement with one agent, review with another, and let a shell check referee:

```yaml
name: implement-and-cross-review
steps:
  - id: implement
    name: Implement
    prompt: "{{task}}"
    runner: codex                # one vendor writes the code…
  - id: review
    name: Cross-review
    prompt: "Review the diff produced for: {{task}}. Fix real issues only."
    runner: claude               # …another one reviews it
  - id: verify
    name: Verify
    command: "npm test"
    onFail: { retry: implement, max: 2 }
```

Parallel variants (×2/×3) of one task share that task's backend — mixing
happens per task and per step, not inside a variant group.

The seam is deliberately small: a backend is one class implementing the
`AgentRunner` interface (`packages/cezar/src/core/agent-runner.ts`) that turns a prompt into
a stream of normalized events. Other CLIs — pi, aider, whatever ships next —
can slot in the same way.

---

## Remote access (host cezar on a server)

cezar runs on `localhost` by default. To reach the cockpit from another machine —
a shared team box, a VPS, your phone — put an **authenticated public front** in
front of it. The built-in installer does this interactively, per **platform
strategy**, and never escalates silently: every privileged command is printed
and verified, and it ends with a real authenticated end-to-end check.

```bash
npx cezar-run server-install   --platform ubuntu-vps   # stand it up
npx cezar-run server-deploy    --platform ubuntu-vps   # roll out a new version (reload the service)
npx cezar-run server-uninstall --platform ubuntu-vps   # reverse it

# host a SECOND cockpit for another domain on the same box (ubuntu-vps):
npx cezar-run server-install   --platform ubuntu-vps --domain shop.example.com
```

On `ubuntu-vps` a single host can run several independent cockpits — add
`--domain <host>` and each gets its own port, nginx site, login and service; a
new domain never resumes or clobbers the first install.

**Already running a reverse proxy?** If Dokploy, Coolify, Caddy or your own
nginx already owns `:80/:443`, cezar's would fight it for the ports. Install the
service only and let your proxy front it:

```bash
npx cezar-run server-install --platform ubuntu-vps \
  --external-proxy --domain cezar.example.com --bind-host 172.17.0.1
```

`--bind-host` is only needed when the proxy runs in a **container** (Traefik
can't reach the host's loopback); a host-installed proxy uses the `127.0.0.1`
default. In this mode **your proxy must enforce authentication** — cezar has
none of its own. [Details →](server-install/ubuntu-vps.md#the-box-already-has-a-reverse-proxy-dokploy-coolify-caddy)

| Provider | `--platform` | Public front | Guide |
|----------|--------------|--------------|-------|
| Ubuntu / Debian VPS | `ubuntu-vps` | nginx + Let's Encrypt HTTPS, htpasswd login, systemd | [Step-by-step →](server-install/ubuntu-vps.md) |
| Ubuntu + existing proxy | `ubuntu-vps --external-proxy` | your Dokploy/Traefik/Caddy front; cezar ships the service only | [Step-by-step →](server-install/ubuntu-vps.md#the-box-already-has-a-reverse-proxy-dokploy-coolify-caddy) |
| macOS + ngrok | `macosx-ngrok` | ngrok tunnel + `--basic-auth`, launchd | [Step-by-step →](server-install/macosx-ngrok.md) |

See the **[Remote access overview](server-install/README.md)** for how it
works and how to redeploy new versions.

---

## Configuration (optional)

Zero config is the default — everything below is opt-in via
`.ai/cezar/config.json` (a missing or invalid file simply uses the defaults, and
never blocks startup; configured lifecycle transitions pause on malformed configuration rather than treating it as an empty cleanup list):

```jsonc
{
  "skillsRepos": [{ "repo": "open-mercato/skills", "ref": "main" }], // team skills; [] disables
  // Team-skill repos are code-trusted: a skill body becomes an agent system prompt.
  // Only owner/name, https/ssh URLs, or local paths (`/abs`, `./rel`, `~/dir`,
  // `C:\dir`) are accepted — no ext::/fd:: transport helpers. Write a relative
  // path as `./name`, not a bare `name`. Pin `ref` to a full commit SHA to freeze
  // the source against a moving branch head — cezar verifies it resolves to
  // exactly that commit, and reports it as `team.commit`.
  // Skills repos shared by every project (e.g. your organisation's) are added in Settings →
  // Global → Skills, not here; they are stored in `~/.cezar/config.json` (`orgSkillsRepos`)
  // and merged after this list, with the same source rules. Only markdown under a folder named
  // `skills/` (any depth) is picked up from them: `…/skills/<name>/SKILL.md` is a directory skill
  // (its other files are its references), any other `…/skills/**/*.md` a flat one.
  "worktreeRetention": 10,   // keep the last N finished worktrees on disk; 0 = unlimited (branch always kept)
  "worktreeIdleDays": 7,     // reclaim a non-running task's worktree after N idle days; 0 = off;
                             // absent = the workspace's resources.worktreeIdleDaysDefault (7)
  "defaultRunner": "claude", // agent backend: "claude" (default) · "codex" · "junie" · "opencode" · "pi"
  "modelsLocked": true,      // optional: native per-runner model is fixed/read-only; runner stays selectable
  "plannerModel": "sonnet",  // model the "Plan first" button uses to draft chains
  "namerModel": "haiku",     // Claude model for task titles and landing commit subjects
  "namerModels": { "copilot": "gpt-5-mini" },
                             // optional, per runner (#2012); unset = the cheapest tier the runner's
                             // model discovery lists (`serve` only), else a built-in default (Codex,
                             // Gemini), else no model call: the task keeps its heuristic title
                             // (a branch under `branchNaming` is still named on the default model)
  "baseBranch": "develop",   // branch worktrees fork from + PRs target (also settable in the Git tab)
  "branchNaming": "your branch naming preferences",
                             // optional: task branches are named from the first prompt under these
                             // instructions (Settings → Instructions); absent = cez/<id8>
  // Trunk-based projects (Settings → Tasks → Development model); every key optional:
  "taskWorkspace": "in-place", // tasks work in the checkout, write tasks one at a time
  "landing": "auto",           // finished in-place tasks commit, rebase, run requiredChecks, push
                               // (ignored while this file is tracked by git)
  "requiredChecks": ["npm test"],
  "defaultSkill": "my-skill",   // composer preselect; "askSkill" for read-only Ask tasks
  "startApp": { "services": ["npm run api", "npm run web"], "url": "http://localhost:5173" }
                             // optional: what the Preview's Start app runs, each service in its own
                             // terminal tab; url = the address to show (absent: the first one printed).
                             // A `startApp` in your project entry of ~/.cezar/config.json wins.
}
```

**Trunk-based projects** (many small changes that should land straight on the
base branch — a docs or notes repo, a config repo, a solo project): set
**Settings → Tasks → Development model** to *Trunk-based*. Tasks then run in the
repo checkout instead of a worktree, write tasks take turns so two tasks never
conflict. A finished task waits for your review in Changes; reply with
corrections, then **Finish** commits, rebases on the remote, runs
`requiredChecks` and pushes to the base branch. Autonomous tasks land on their
own. A failed rebase or check goes back to the agent. The composer's **Ask** chip starts a
read-only question: no branch, no lease, runs beside a write task. Spec:
`.ai/specs/2026-10-20-trunk-based-projects.md`.

Put the same `"modelsLocked": true` key in `~/.cezar/config.json` to apply it
to every registered project. When the key is absent or `false` in both config
files (and `CEZ_AGENT_MODELS_LOCKED` is not `1`), each runner's normal model
selector uses that runner's discovered model list. While locked, the model is
shown read-only and follows the selected runner's native settings; the runner
itself remains selectable.

Run data (`runs.json`, NDJSON event logs, worktrees, `todos.json`) is
git-ignored automatically; your workflows and skills stay committable.

Settings that belong to *you* rather than to a repo — the parallel cap
(`maxParallel`, default **2**), the per-task memory ceiling and the checkout
root — live once in `~/.cezar/config.json`, alongside the
[project registry](#multiple-projects-one-cockpit), and are edited from
**Settings → Behaviour** (its Resources card) and **Settings → Projects**. A `maxParallel` left over
in a repo's `.ai/cezar/config.json` is imported into the workspace file the
first time cezar boots there, and ignored afterwards.

Two more machine-wide caps live in the same `resources` block (spec
`.ai/specs/implemented/2026-12-04-machine-resource-caps.md`), shared by every cezar process using
that `~/.cezar`:

| Key | Default | Meaning |
| --- | --- | --- |
| `resources.maxActiveWorktrees` | `6` | Task worktrees with a live agent session across every project (1–64). A fresh start beyond it queues with `queueWaitReason` `{ kind: 'worktree-slot' }`. |
| `resources.maxHeavyRuns` | `2` | Heavy runs at once on this machine (1–16): workflow check steps, agent commands routed through the heavy-run shims and dependency-cache installs. A check step waiting for one shows `queueWaitReason` `{ kind: 'heavy-slot' }`. |

### When a task finishes

What a workflow does when it reaches a human gate whose approve leads straight to its
draft-PR step (the built-in templates' "Open a PR?" question). Spec
`.ai/specs/2026-12-11-chat-first-task-view.md` §3.

| Key | File | Default | Meaning |
| --- | --- | --- | --- |
| `taskFinish` | repo `.ai/cezar/config.json` | inherits | `stop`, `draft-pr` or `pr`. Absent (or `null` through the API) inherits the workspace default. |
| `resources.taskFinishDefault` | `~/.cezar/config.json` | `stop` | The value for every repo that sets none. |

`stop` keeps the question and pushes nothing, exactly as before. `draft-pr` skips it and
opens a draft PR; `pr` opens a PR ready for review. Workflows without a PR step, and gates
that lead anywhere else, ask under every value. A manager does not ask whether to open a PR
for a task in a project set to `draft-pr` or `pr`. Edit the repo key in Project settings →
Tasks and the workspace key in Settings → Behaviour → New task defaults.

### Worktree disk usage

Task worktrees are full checkouts and the largest thing cezar writes. These keys
bound them (spec `.ai/specs/2026-11-19-worktree-disk-usage.md`); every one has a
working default, and a reclaim removes the directory only (branch kept, Continue
restores it, a tree with uncommitted changes is skipped):

| Key | File | Default | Meaning |
| --- | --- | --- | --- |
| `worktreeRetention` | repo `.ai/cezar/config.json` | `10` | Keep the last N done/failed/cancelled worktrees; `0` = unlimited and never reclaims automatically: no landed, count, age, archive or disk-guard removal and no slimming. Only an explicit **Reclaim** / delete and deleting the task still free a tree. |
| `worktreeIdleDays` | repo `.ai/cezar/config.json` | inherits | Reclaim a review/done/failed/cancelled task's tree after N days without activity (a `waiting` task is never touched); `0` = off. Absent (or `null` through the API) inherits the workspace default. |
| `resources.worktreeIdleDaysDefault` | `~/.cezar/config.json` | `7` | The age limit for every repo that sets none. |
| `resources.worktreeRemoveGraceHours` | `~/.cezar/config.json` | `24` | Hours after a task last did anything before any automatic pass may remove its worktree; 0 = as soon as it is safe. |
| `resources.diskGuard.minFreePercent` | `~/.cezar/config.json` | `10` | Guard triggers when free space on the worktrees' volume is below the smaller of this percentage and `minFreeGb`; `0` = off. |
| `resources.diskGuard.minFreeGb` | `~/.cezar/config.json` | `5` | See above; `0` = off. |
| `resources.diskGuard.maxWorktreesGb` | `~/.cezar/config.json` | `20` | Guard triggers when task worktrees across all projects total more than this; `0` = off. |
| `archivedTaskDeleteDays` | repo `.ai/cezar/config.json` | inherits | Delete a task N days after it was archived; `0` = never. Absent (or `null` through the API) inherits the workspace default. |
| `resources.archivedTaskDeleteDaysDefault` | `~/.cezar/config.json` | `90` | The archived-task lifetime for every repo that sets none (0–3650). |
| `versionRetention` | `~/.cezar/config.json` | `3` | Installed cezar versions kept in `~/.cezar/versions` (the running one included); `0` = never prune automatically. |

Age retention skips running, queued and parked tasks, pinned tasks, tasks with a
pending auto-resume or monitoring wake-up, and trees a running process uses. It
runs at boot, after a task settles, hourly and on **Reclaim now**. Archiving a
task (or **Archive finished**) reclaims its tree too. The disk guard reclaims the
oldest idle trees across every project until it is back under its threshold, and
warns ("Disk almost full — N GB in task worktrees") in the cockpit, the
attention list and a notification when that is not enough; it never stops a
running task. It checks at boot and every 10 minutes, and
`GET /api/v1/workspace/disk-guard` returns its thresholds and last pass. Edit the
repo keys in Project settings → Worktrees and the workspace keys in Settings →
Behaviour.

With `resources.autoReclaimOnLowDisk` on (the default; Settings → Behaviour →
Worktrees → **Reclaim automatically when the disk runs low**), a task about to be
refused for a nearly full disk first runs that same reclaim up to 4 GB above the
refusal floor and notes "Freed … by removing N finished worktrees" in its history;
a pass that fell short is not repeated on that disk for a minute. While a free-space
threshold is on, the guard's regular check keeps that margin too (both at `0` keep
the trigger off). A task that failed for low disk in the last 7 days is retried
once there is room, at most twice per task (`lowDiskRetries` on the run record,
so a restart does not reset it); a dispatched child is never retried. Turning it
off stops only these; the guard's own thresholds keep reclaiming.

An archived task is deleted after `archivedTaskDeleteDays`, counted from
`archivedAt` (older records: `finishedAt`, else last activity): its record,
event log, handoff, images, drafts, artifacts, dispatch files, worktree and branch. The branch is kept, and only the task
deleted, when it has an open pull request (or `gh` cannot tell for a task that
opened one) or commits neither merged into the default branch nor pushed to a
remote. Unarchived, running and pinned tasks are never touched, and a tree with
uncommitted changes keeps its task. It runs at boot and on the hourly sweep and
logs a summary; the 500-archived-tasks cap stays as a safety net.
`POST /api/v1/runs/archived/delete-expired` `{ olderThanDays?, dryRun? }` runs it
on demand.

`cez worktrees` works against the running cockpit when one serves the project
and straight on the project directory otherwise (`--project <path>` picks
another repo):

```bash
cez worktrees list [--json]                 # run, status, last activity, size, reclaimable
cez worktrees reclaim                       # the configured count + age retention, now
cez worktrees reclaim --older-than 7d       # every inactive tree idle that long (d or h)
cez worktrees reclaim --all-inactive        # every inactive tree
cez worktrees reclaim --all-inactive --dry-run   # list, change nothing
cez worktrees prune                         # orphan tree dirs + `git worktree prune`
cez worktrees prune --archived-older-than 90d [--dry-run]   # also delete tasks archived that long; --dry-run previews only them
cez worktrees remove <runId>                # one task's tree (branch kept); refuses active tasks
cez versions prune [--keep N] [--dry-run] [--backups]   # old installed versions; backups only with --backups
```

Deleting a task also deletes its `.ai/cezar/artifacts/<runId>` and
`dispatch/<runId>`, as does pruning old runs past the run-count cap; a startup
sweep removes leftovers whose run no longer exists. The attachment library
(`.ai/cezar/attachments/`) is never deleted: it holds your own files. The cockpit-side
details and a manual SSH cleanup walkthrough are on the docs site's **Disk usage
and worktrees** page.

**Settings → Behaviour** opens on a live **Machine** card, and the sidebar carries
the same numbers as a one-row **glance** (CPU, its 60 s sparkline, compact RAM)
that links here. Samples arrive every ~2 s: a local cockpit gets them pushed over
the `host` WebSocket topic, a remote one reads `GET /api/v1/workspace/host-usage`
on mount, on a reconnect and when the tab becomes visible again - and follows a
first answer that carries no CPU figure with exactly **one** warm-up read ~2.5 s
later. That gap is honest, not a bug: CPU utilization is a delta between two
samples, so the first read after an idle period has no window to measure and the
readout shows `sampling…` instead of a number it cannot back. A metric the OS
does not expose (swap outside Linux, load on Windows) is omitted rather than
printed as a zero. The `updated N s ago` line is the age of the sample's own
server timestamp and ticks every second while the card is mounted, so a cockpit
that has stopped receiving data counts up instead of freezing at a fresh-looking
value. The 60 s sparkline is **local-only**: a remote cockpit's route answers are
sparse, so it shows the instantaneous bar and no chart rather than plotting
minutes as if they were seconds. A remount always re-reads the route (the host
query overrides the workspace's five-minute `staleTime`), so a cached sample can
never be stamped as fresh.

**Which numbers are effective.** The plain process reads **host totals**. When
cezar runs inside a cgroup with a real limit - a Docker `--cpus`/`--cpuset-cpus`,
a systemd scope, a sandbox - the same payload carries an optional `container`
object with the process's OWN cgroup limits and usage, and the card and the
glance show those as the effective values, labelled, with the host totals kept as
context (`host 64 CPU · 755 GB`). A usage-only cgroup emits no `container` at
all, so a normal host reads exactly as it always did. A limit whose value cannot
be read shows `—`; the host figure is never substituted for it. When one is
present, cpu/memory labels say `(effective)` and the load chip pairs with the host
core count. One case is deliberately NOT rendered as "no limit": when the probe
cannot read the process's cgroup at all (a masked `/proc`, no cgroupfs mounted)
the payload carries `cgroupProbe: 'unavailable'` and the card says **no cgroup
information available** — the process may well be capped, and host totals are not
evidence that it is not.

**When the sampler runs.** Below `md` the card's own subscription is the demand
(sampling lasts while the card is on screen, exactly as before). On a local
desktop the topic is held for the session, because the sidebar glance is always
there; the sidebar's machine row carries the staleness clock (`stale` after ~10 s
without a frame). A remote cockpit never opens a socket and keeps reading the
route. The `host` topic is **trusted-only**: the hub admits a socket whose page
origin matches the server's authority, and refuses the subscription (`forbidden
topic`) for anything else - a dev server proxying a `localhost` page to
`127.0.0.1` without `Sec-Fetch-Site: same-origin` is the common case. The card
says so and falls back to the authenticated same-origin route instead of showing
`sampling…` forever.

### Editing the agents' own config (Settings → Agent config)

cezar picks *which* agent runs; **Settings → Agent config** lets you edit *how* it
behaves — the raw config files Claude, Codex and OpenCode read for settings,
MCP, and memory. In the multi-project cockpit the section is project-scoped:
repo-relative files resolve from the selected project's root, while user-scope
files continue to resolve from the agent's home.

Each file keeps its native format and vendor-documented precedence. Tracked
files reach task worktrees after commit; Claude's gitignored personal layer is
seeded into each run's worktree. Editing is a local-machine capability, so a
hosted cockpit (`CEZ_REMOTE=1`) is read-only and never serves home-file contents.

---

## Worktree lifecycle scripts

**Project Settings → Worktrees** contains two optional ordered lists: **After
worktree creation** prepares a new directory before the agent starts; **Before
worktree removal** cleans up while its files still exist. Both lists default to
empty. There is no required config file, global inheritance, environment switch,
or command execution for projects without hooks. These are local settings for
the selected project, saved under `worktreeLifecycle` in `.ai/cezar/config.json`.
Saving scripts does not execute them.

Setup also runs when Continue recreates a reclaimed directory. Continuing in an
already prepared directory does not repeat setup. Cleanup covers explicit
worktree removal, task deletion, retention/Reclaim now, discarded variants, and
known managed orphans. Finishing or archiving a task alone runs neither list;
non-Git and worktree-disabled tasks run neither list. Retention keeps its original
branch-preserving scope even when cleanup is forced. A failed cleanup may leave
the project temporarily above its retention limit; the Worktrees page shows the
operation requiring attention.

Add a display name, multiline Bash command, and optional timeout for each entry;
move entries up/down to set their order, then **Save**. Lists accept at most 32
commands each, command text up to 32 KiB and names up to 120 characters. Every
entry has a stable UUID: editing or reordering keeps it; adding a new entry creates
a new identity. Hand-authored entries must supply their own unique `id`.

The **Variables** disclosure inserts these tokens at the command editor's caret:

| Variable | Value |
| --- | --- |
| `{{ root_path }}` | Canonical absolute root of this project. |
| `{{ worktree_path }}` | The actual directory being prepared or removed; never a fallback to the project root. |
| `{{ worktree_id }}` | Stable resource identity `cez-<lowercase UUID>`, retained across reclamation and recreation. |
| `{{ task_id }}` | Original task ID, retained even if its task record is gone. |

Tokens accept optional inner whitespace. **Leave them unquoted**: Cezar adds
shell escaping, so spaces and shell punctuation in paths remain inert data.
Static suffixes are supported:

```sh
cp {{ root_path }}/.env.local {{ worktree_path }}/.env.local
docker compose --project-directory {{ worktree_path }} -p {{ worktree_id }} up -d --build
```

For cleanup, a separate entry might use:

```sh
docker compose --project-directory {{ worktree_path }} -p {{ worktree_id }} down --volumes
```

These are examples, never installed defaults. Unknown or unclosed tokens and
tokens inside quotes, substitutions, backticks, arithmetic, comments, or
here-documents are rejected before execution. Put complex logic in a script and
pass variables as ordinary arguments. To pass literal double braces to another
tool, type `\{{` in the editor, including inside quoted strings:

```sh
docker inspect --format '\{{ .Name }}' {{ worktree_id }}
```

Cezar consumes the escape and sends `{{ .Name }}` literally. A JSON-authored
command needs the usual additional JSON escaping for its backslash. **Preview**
only renders and redacts the command; it never runs a shell. Choose a real
worktree, or use the explicitly labelled example context.

Commands run sequentially as noninteractive `bash -c`, without a login profile,
in the worktree directory with closed stdin. Bash must be available on the host;
Cezar does not install it or silently substitute another shell. Windows also uses
native `taskkill /PID … /T /F` to terminate an owned command tree. Native Windows
execution was not exercised by the implementation's local fixture tests. Each
command has a **30-minute wall-clock timeout**, with an optional
`timeoutSeconds` override from **1 through 86,400**. Silence is not an idle-timeout
trigger. Stop/timeout terminates supervised children; uncertain process exit
keeps the worktree protected until quiescence can be established.

Commands inherit the Cezar host's environment and privileges. Repository `.env`
files are not automatically loaded and managed tracker/account credentials are
not injected. Source a file explicitly if your command needs it. The visiting
browser does not run these commands, including in remote mode. Output is
redacted before persistence/live delivery, limited to 1 MiB per execution with
16 KiB frames and a truncation marker; redaction covers known secrets and token
patterns, not arbitrary sensitive text a script invents.

Task Session and Worktrees show progress, attempts and expandable output.
**Retry loads the current saved lists**, in their current order. Durable
successes are reused only for the same operation, generation, entry ID, exact
command, resolved context and renderer contract. Editing a successful command
runs it again; changing only its name or timeout does not. Removed entries remain
in history but no longer run. Changing a script file alone does not invalidate a
successful entry: remove and add the entry to deliberately give it a new identity.
Saving, including clearing both lists, never resumes a failed operation; choose
**Retry** explicitly. Changes made while a command runs apply to later entries,
and configuration is checked again before the transition commits.

Setup recovery offers **Retry**, **Edit scripts**, **Start task anyway**, or
**Cancel task**. Bypass accepts an incomplete environment; cancellation retains
the directory and any resources already created. Cleanup recovery offers
**Retry**, **Edit scripts**, **Keep worktree**, or **Force delete**. Keep suppresses
automatic cleanup for that generation. Force skips remaining commands and carries
out the original removal intent: reclamation keeps its branch, whereas deleting
a task also deletes its record and managed branch. Partially stopped containers,
volumes and other resources may remain after Keep, Cancel or Force. There is no
automatic rollback of command effects.

**Stop scripts** parks the operation after stopping the current command; it does
not itself cancel a task or remove its directory. Normal shutdown and restart
wait for owned scripts to stop and save their recovery state, including scripts
in other opened projects. A crash leaves uncertain
execution for an explicit choice, never an automatic replay. There is no
exactly-once guarantee for external side effects. Completed scripts followed by a
filesystem failure appear as a commit failure; Retry rechecks current settings
before attempting the remaining transition.

Headless `cezar run` uses the same preparation gate. If recovery is required, it
prints the operation ID and cockpit recovery instruction and exits **1**, rather
than waiting indefinitely or starting the agent. Normal done/review still exits
0. `CEZ_DRY_RUN=1` does not execute lifecycle commands or delete real worktrees
through this mechanism.

Lifecycle records and bounded output live independently under the ignored
`.ai/cezar/lifecycle/` directory. Completed history is retained for **7 days**;
active/attention operations and retained directories are not age-pruned. Stable
identity survives as long as the task does, including after its directory was
reclaimed, so a later recreation uses the same resource identity.

**Before downgrading to a version without lifecycle support**, finish, Keep, or
explicitly Force pending operations, then disable the configured hooks. Older
binaries cannot enforce these gates and may remove directories without cleanup.
Deleting Cezar state cannot undo external resources or reconstruct lost ownership
information.


---

## Nightly and preview builds

Every night we publish the trunk to npm, so the features landing in the next
release are one command away:

```bash
npx cezar-run@nightly      # everything merged as of last night
```

**Come build this with us.** cezar is shaped by the people who run it on real
repos: if you try a nightly and something feels wrong — a workflow that stalls, a
diff that reads badly, a runner that should exist — [open an
issue](https://github.com/open-mercato/cezar/issues) and tell us. That feedback,
early, is worth more than a bug report six weeks after a release, and it is how
most of the features here got their final shape.

**Know what you're installing.** A nightly is verified (typecheck, unit suites,
packaged-CLI e2e — the same gate a release runs) but it is *not* a release: it
can be rough, a flag or a screen may change under you, and something occasionally
breaks in a way no test caught. Nothing is at risk beyond your patience — every
task runs in its own git worktree and cezar never auto-merges — but if you need a
boring day, stay on the stable release. Pin a nightly you liked with its exact
version (`npx cezar-run@0.9.2-nightly.20260813.126` — the cockpit prints the
version it booted, and the date in it tells you how old the build is), and drop
back to stable any time with a plain `npx cezar-run`.

### Preview builds

Every green CI run also publishes an installable npm snapshot
([how it works](publishing.md)), so you can try code that has not even
merged yet:

```bash
npx cezar-run@develop      # current develop head
```

Every pull request gets its own preview too — the CI bot posts a sticky comment
on the PR with the exact pinned version to copy-paste
(`npx cezar-run@<version>-pr<N>.<run>`). Nightlies and previews are all
prerelease versions under their own dist-tags; a plain `npx cezar-run` always
resolves to the latest stable release.

---

## Local development

End-to-end, from a fresh clone to a global `cezar` command you can run in **any**
repo on your machine — no npm publish required.

**1. Prerequisites** — Node 20+ and `git` (plus at least one logged-in agent CLI,
as in [Quick start](../README.md#quick-start)).

**2. Clone & install**

```bash
git clone https://github.com/open-mercato/cezar.git
cd cezar
npm install
```

**3. Build** — compiles the api-client and the server (`tsc → packages/cezar/dist/`) and the cockpit
(`vite build → packages/cezar/web/dist/`), then runs the pack gate:

```bash
npm run build
```

**4. Install as a global command** — build + put `cezar` / `cez` / `cezar-cli` / `cezar-run` on
your PATH pointing at *this checkout*:

```bash
npm run install-as-command            # live link (default) — see the change loop below
#   or: npm run install-as-command:global   # self-contained snapshot copy
```

Now `cd` into any other repo and run it:

```bash
cd ~/some-other-project
cezar            # cockpit for that repo, straight off your checkout
cezar-run --help # same binary; the name matches `npx cezar-run`
```

**5. The change loop**

- **Link mode** (default): edit source → `npm run build` → the global command
  reflects it immediately. No relink needed. (It is a live symlink into this
  checkout — don't move or delete the checkout while it's linked.)
- **Snapshot mode** (`:global`): re-run `npm run install-as-command:global` to
  refresh the installed copy. It survives moving/deleting the checkout.

**6. Uninstall**

```bash
npm run uninstall-as-command    # removes cezar / cez / cezar-cli / cezar-run (either flavor)
```

**7. Troubleshooting**

- **`cezar: command not found`** after install → your npm global bin dir isn't on
  PATH. The script prints the exact dir; add it to your shell profile
  (`export PATH="$(npm prefix -g)/bin:$PATH"`).
- **`EACCES` / permission denied** → your global prefix is root-owned. Point npm
  at a user-writable one and retry — **never** sudo:
  `npm config set prefix ~/.npm-global`.
- **Already installed the published `@open-mercato/cezar` globally?** The
  link/snapshot install replaces it; `uninstall-as-command` removes ours, and
  `npm i -g @open-mercato/cezar` brings the published one back.

### Run the desktop app (or `cezar`) on a worktree

The desktop app and the managed `cezar` launcher both run whatever `~/.cezar/versions/current`
points at. A **linked checkout** puts a worktree there as an installed copy of its built
`packages/cezar`, with its own dependencies, so it keeps running after the worktree is deleted. A
rebuild is not live: install it again to run the new code.

A worktree has to be built to run. The cockpit does that for you; the desktop menu and the
terminal need it done by hand (`npm install && npm run build` in the worktree). Pick one of:

- **Cockpit**: open the version chip and switch the release channel to **Development**. The
  **Worktrees** tab lists every worktree of every registered cezar repo (task worktrees included),
  newest commit first, each with its task title, last commit, open PR and build age (a build older
  than the last commit is marked **needs rebuild**). The filter matches task, branch, commit
  subject or `#PR`. Pick one and choose **Switch & restart**. A worktree marked **not built** or
  **needs rebuild** offers **Build & switch** / **Rebuild & switch** instead: cezar runs
  `npm install` (when its dependencies are missing or its lockfile changed) and the server and
  cockpit builds in the worktree, with the output in the dialog, then switches. Picking the
  running worktree while it needs a rebuild offers **Rebuild & restart**. A linked worktree built
  again since it was installed is marked **rebuilt since install** and offers **Reinstall & switch**
  (**Reinstall & restart** when it is the running one). The **Pull requests** tab lists
  cezar's open pull requests with the preview build CI published for them (npm dist-tag
  `pr-<N>`); pick one and choose **Install & restart**. A PR without a build (a fork, CI not green
  yet) is listed but cannot be picked. The development channel never offers updates on its own;
  switch back to **Stable** or **Nightly** to follow releases again.
- **Desktop menu**: **Cezar ▸ Versions** lists linked worktrees by branch
  (`cez/cb28888e — 0.13.0 (worktree)`). Clicking one switches to its installed copy and restarts;
  it does not install a newer build.
- **Terminal**:

  ```bash
  cezar link [<dir>] --use   # install the built checkout (default: cwd) and make it current
  cezar versions             # installs, links, and cezar worktrees not linked yet
  cezar use 0.13.0           # back to a published release
  cezar unlink <id>          # forget a link (the worktree is untouched)
  ```

  The desktop app picks up a terminal switch on its next start, and the Versions menu refreshes
  when the window regains focus.

A linked worktree is installed as a copy, with its own dependencies, so the installed version keeps
running after the worktree is deleted. After a rebuild, run `cezar link` again or pick it in the
cockpit (**Reinstall & …**) to install the new code. Links made by older releases are symlinks into the worktree: the worktree stays protected while
such a link is the selected version, and running `cezar link` in it again turns it into a copy. Cockpits in hosted mode never list worktrees and never link
one. Releases older than this feature ignore links, but the desktop menu still switches from them.

### In-checkout scripts

```bash
npm run dev          # server (API :4321) + Vite dev server, opens the cockpit in the browser
npm run dev:server   # tsx packages/cezar/src/index.ts — the API server alone
npm run dev:web      # Vite dev server alone (proxies /api to :4321)
npm run build        # tsc → packages/cezar/dist/, vite build → packages/cezar/web/dist/, then the pack gate
npm run typecheck    # server + web (tsc --noEmit)
npm test             # vitest — server + cockpit unit suites
npm run test:unit    # node:test — fast core-module tests
npm run test:package # pack/install and exercise the built CLI
npm run test:e2e     # real-browser cockpit suite (agent-browser)
```

The stack is deliberately small: **TypeScript** (strict, ESM), **Hono** + SSE for
the server, **Zod** at every boundary, **YAML** for workflows, and a **React 19 +
Vite + Tailwind v4 + shadcn/ui** cockpit shipped pre-built in `packages/cezar/web/dist/` — the
published package carries the built app, so `npx` users never run a bundler.
Every module is meant to be read in one sitting.

---
