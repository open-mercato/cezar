# Automations across projects, with a script gate that fans out

Date: 2026-12-16 · Status: draft design, for approval · Builds on
`2026-12-15-automation-prepare-scripts.md`, `2026-12-15-cron-schedules`, `2026-09-14-automations-redesign.md`,
`2026-07-20-multi-project-workspace.md` and the managers spec (reports).

Design page: `2026-12-16-multi-project-automations/design.html` (task asset: `multi-project-automations-design.html`).

## Problem

An automation belongs to one project. One intent that spans repositories needs one copy per
project: a user who wants "self-review every PR I open" in `acme/web` and `acme/api` keeps two
identical GitHub polls, edits both, reads two logs and approves two scripts.

The polls are also the wrong trigger for that intent. `pull_request.opened` fires when the PR
opens: often still a draft, CI not finished. What the user means is a **state**: *an open,
non-draft PR by octocat, CI green, with no review task yet*. The prepare-script gate (scheduled
kind, already on main) can test a state cheaply, but today it hands its whole output to **one**
agent in **one** project.

## Goals

1. One automation covers several projects of the workspace.
2. A scheduled automation's prepare script can return a list of items; the agent starts only when
   there is at least one new item.
3. Each item becomes its own task, launched in the project that owns it (that project's worktree,
   base branch, skills such as `om-auto-review-pr`, account and `maxParallel` queue).
4. An item that already has a task (live or finished) is never launched again.
5. A single-project automation looks and behaves exactly as it does today.
6. An automation can belong to a goal: it shows in that goal's routines, and every task it
   launches shows in that goal's tasks (§ 6a).

Non-goals (v1): cross-workspace scope (projects of different machines), tracker polls across
projects, per-item agent selection, phone editor (layout follows the desktop one later).

## Summary of the design

```
Schedule → Prepare script (per project) → items → dedupe → one task per new item, in its project
```

- A definition gains **`projects`**: the project ids it covers. One id = today's automation.
- Two or more ids make it a **workspace automation**, stored once in `~/.cezar/`, listed in every
  covered project's Automations page and in the workspace view.
- The prepare script gains **`fanOut: "items"`**: its JSON stdout is a list of items; each new item
  starts one task. `{{item.*}}` fills the prompt.
- An optional **goal** owns the automation: it is one routine on that goal's page, and every task
  it launches, in any project, is one of that goal's tasks.
- Dedupe is by a script-chosen **item key**, recorded as a receipt, so "has a task already" is
  enforced by cezar even if the script forgets to filter.

## 1. Declaring projects

```jsonc
{
  "name": "Self-review my PRs",
  "kind": "schedule",
  "schedules": [{ "type": "cron", "cron": "*/20 8-19 * * 1-5" }],
  "projects": ["acme-web", "acme-api"],          // new; omitted = the project it is stored in
  "prepare": {
    "run": "bash .ai/scripts/my-ready-prs.sh",
    "output": "json",
    "fanOut": "items",                            // new
    "runsIn": "each-project",                     // new: "each-project" (default) | "once"
    "maxItemsPerRound": 5                         // new: default 5, max 25
  },
  "task": {
    "prompt": "/om-auto-review-pr {{item.pr}}",
    "workflow": "quick-task",
    "checkout": "pr-head"                         // allowed when every item carries `pr`
  }
}
```

- `projects` holds project **ids** (registry slugs), never paths. The editor shows each as its
  repository slug (`acme/web`) when the project has a GitHub remote, else its name.
- A covered project that is removed from the registry or whose root is missing is a **skipped
  leg**: logged once per round ("acme/api: project missing"), the others still run.
- Only kinds `schedule` (v1) and `github` (phase 2, § 7) accept more than one project. Tracker
  polls stay single-project; their connection is per project.

## 2. Storage and listing

| | Single-project (unchanged) | Workspace automation (new) |
| --- | --- | --- |
| Definition | `<project>/.ai/cezar/automations.json` (+ `automations-actions.json`) | `~/.cezar/automations/definitions.json` |
| Runtime state, receipts, log | the project's own files | `~/.cezar/automations/{state.json, receipts.ndjson, log.ndjson}`; every row carries `projectId` |
| Script scratch (`CEZ_STATE_DIR`) | `.ai/cezar/automation-state/<id>` | per leg: `<project>/.ai/cezar/automation-state/<id>` (state stays next to the repo it describes) |
| Lease | the project's poll lease | `~/.cezar/automations/leases/<id>.lock`: whichever cockpit holds it runs every leg |

Why `~/.cezar`: a workspace automation belongs to no single repository, and managers, goals and
the project registry already live there. It follows the zero-config rules: written, never
required; deleting the directory loses the automation, nothing else.

**Listing.** Each covered project's Automations page shows the workspace automation in its normal
list, with a quiet "+1 project" chip beside the name. Opening it opens the one shared editor;
edits apply everywhere. The workspace (manager) view lists it once. The routines read model
(`managers/routines.ts`) reads the workspace store beside the per-project files.

**Promotion.** Adding a second project to a single-project automation and saving moves it: the
workspace row is written first (same id, revision + 1, state, log and receipts copied with
`projectId`), then the project row is tombstoned. Removing projects down to one moves it back.
This one mechanism also performs the migration (§ 9). Promotion pauses nothing that was running;
an in-flight leg finishes under the old lease and records its row in the new log.

## 3. Running the prepare script across projects

**Default: `runsIn: "each-project"`.** One round runs the script once per covered project,
sequentially (one heavy slot at a time; no new parallelism), each with exactly today's semantics:
`cwd` is that project's checkout (or a throwaway worktree of its base branch), timeout and output
caps apply per leg. Added env:

| Var | Value |
| --- | --- |
| `CEZ_PROJECT_ID` | the leg's project id |
| `CEZ_REPO` | `owner/name` of the leg's base remote (`resolveTaskRemotes`), empty without one |
| `CEZ_SEEN_KEYS_FILE` | a file listing item keys that already have a task, one per line |
| `CEZ_PROJECT_DIR`, `CEZ_STATE_DIR`, … | as today, for the leg's project |

Why per project by default: the script is the same one-repo script people already write
(`gh pr list` in the current repo), its files are pinned in the checkout that runs it, and a
failure in one repo does not hide the others.

**Alternative: `runsIn: "once"`.** For scripts that ask one API about every repo (`gh search prs
--author @me --owner acme`). Runs once, in the first covered project (the "home" project, shown in
the editor), with `CEZ_PROJECTS_JSON=[{"id","dir","repo","baseBranch"}…]`. Items must then carry
`repo` or `project` to be routed (§ 4).

## 4. Fan-out: from JSON to one task per item

With `fanOut: "items"` the output must be JSON: an array of items, or `{ "items": [...] }`.
Anything else is a failed round, as invalid JSON is today. An empty list is **nothing to do**.

```jsonc
{ "items": [
  { "key": "acme/web#42", "title": "Self-review acme/web#42: Add invoice export",
    "url": "https://github.com/acme/web/pull/42", "pr": 42, "repo": "acme/web",
    "vars": { "headSha": "a1b2c3d" } }
]}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `key` | yes | Dedupe identity, ≤ 200 chars. The script decides what "same item" means: `acme/web#42` reviews a PR once; `acme/web#42@a1b2c3d` reviews every new head. |
| `title` | no | The task title (else the automation name + key). |
| `url`, `pr`, `issue` | no | Shown in the log; `pr` enables `checkout: "pr-head"` for that item. |
| `repo` / `project` | in `once` mode | Routes the item. `repo` matches a covered project's base or push remote slug, `project` its id. |
| `vars` | no | Free-form strings for the prompt, `{{item.vars.<name>}}`. |

**Routing.** In `each-project` mode an item goes to the project whose leg printed it; an item
naming a different `repo`/`project` is refused and logged, never redirected (a script in one repo
must not start tasks in another). In `once` mode an item without a match among the covered
projects is logged "no covered project for acme/docs" and dropped.

**Prompt.** `{{item.key}}`, `{{item.title}}`, `{{item.url}}`, `{{item.pr}}`, `{{item.issue}}`,
`{{item.repo}}`, `{{item.vars.*}}`, plus `{{project.name}}` and `{{project.repo}}`. The item's
JSON is appended as the untrusted-data block (as `{{script.output}}` is today) unless the prompt
names `{{item.json}}`. The rest of the list is never given to an item's task.

**Launch.** Each task launches through the item's own project context (the same path as
`POST /p/:projectId/runs`), so it gets that project's worktree, skills, workflow lookup, agent
account default and queue. `task.workflow` resolves per project; a workflow missing in one project
fails that item's launch (logged), not the round.

**Cap.** At most `maxItemsPerRound` (default 5, max 25) launches per round across all legs, oldest
first by script order. Items over the cap are **not** marked seen; the next round picks them up.
The log row says "5 started, 3 left for the next round".

**`agentWhen` with fan-out.** `output` (default): one task per new item. `failure`: one task in the
failing leg's project when its script fails (same as today, per leg). `always`: both.
`never`: script only (fan-out disabled). Not offered: one task for the whole list (that is
fan-out off).

## 5. Dedupe

A launch reserves a receipt keyed `item:<projectId>:<key>` before the task starts (the existing
reserve → launched / launch-error flow, so a crash mid-launch cannot launch twice).

| Receipt / task state | Next time the key appears |
| --- | --- |
| launched, task running, queued, waiting, review, done | skipped, counted as "already has a task" |
| launched, task **cancelled** by the user | skipped (the user said no) |
| launched, task **failed** | skipped; the log row offers **Retry** (one click relaunches) |
| launch-error (never started) | retried next round, at most 3 times, then needs Retry |
| task deleted | skipped; the receipt outlives the task |

Receipts live 90 days after the key was last printed, so a key that stops appearing ages out.
`CEZ_SEEN_KEYS_FILE` lets the script skip seen items before doing expensive work; cezar dedupes
again regardless, so a script that ignores it is still correct. A round whose every item is seen
is logged as **nothing to do (all seen)** and stays a quiet check.

> Open decision D1 — relaunch after failure. Recommended: never automatically (a broken item would
> burn a turn every 20 minutes); Retry in the log, and a script can change the key to force a new
> attempt. Alternative: one automatic retry.

## 6. Gate, approval, pins, reporting, pause, logs, counts

**Gate.** Per leg, unchanged: exit 0 + empty list = nothing; non-zero, timeout, bad JSON = failed.
The round's headline is the sum: "Found 2 new items in acme/web, nothing in acme/api".

**Approval and pins.** Approval is for the automation, once. The review dialog lists every pinned
file per project ("`.ai/scripts/my-ready-prs.sh` — acme/web `3f9c…`, acme/api `7a10…`") and sends
the reviewed hashes per project (`pins` becomes `pinsByProject` on workspace rows; single-project
rows keep `pins`). Adding a project is a script change for that project: its leg stays off until
approved. When a pinned file changes in one project, **only that leg pauses** (`scriptChange` per
project), the automation keeps running the others, and the list shows "acme/api needs review".

> Open decision D2 — pause scope on a script change. Recommended: that leg only (the others are
> still pinned, so safety is unchanged and one busy repo does not stop the rest). Alternative:
> pause the whole automation, simpler to explain.

Agents (`x-cez-agent`) may create or edit a workspace automation paused, as today; only the user
approves and enables. A manager may propose one only when every listed project is in its scope.

**Reporting to a manager.** One `report` link per automation. `post-result` posts one message per
round that started tasks ("Self-review my PRs started 2 tasks: [[task:acme-web/…]],
[[task:acme-api/…]]") and each task's result as today; `notify-on-failure` posts failed legs and
failed tasks. The editor refuses a manager whose scope misses a covered project.

**Pause/enable.** One switch for the whole automation. Enabling runs a **baseline round**: the
script runs, every printed key is marked seen, no task starts ("Start from now", default on, same
promise as the poll baseline: enabling never launches a backlog). Turning it off shows "Start
from now" off for a deliberate catch-up. A project can be removed from the list; there is no
per-project switch (one place to look). Delete removes the workspace row, its log and receipts, and
each leg's scratch dir.

**Logs.** One log. Each row carries `projectId`; a round with several legs is one row per leg plus
one row per launched item, grouped under the round's headline. The Runs card gets a project
filter only when there are two or more projects. Quiet checks stay hidden behind "Show quiet
checks".

**Run counts.** The stats strip counts tasks started, agent runs avoided and script time for the
week, with a per-project split on hover ("12 tasks · acme/web 8 · acme/api 4"). Each covered
project's dashboard counts only its own tasks; the workspace view counts the total, never twice.

**Overlap.** One round at a time per automation (the #2860 guard, via the workspace lease). A due
occurrence while a round runs logs "skipped". Tasks started by a round do not block the next
round: dedupe, not overlap, stops a second launch.

## 6a. Belonging to a goal

**Today.** A goal lists a project automation only through a `goal.routineRefs` entry
(`{kind: "automation", projectId, automationId}`), which only the goal/routine side creates. The
project Automations editor has no goal field, and a task the automation launches is not added to
the goal's `taskRefs`, so the goal page shows neither the automation nor its tasks unless someone
linked them by hand.

**Design.**

- The editor sentence gets one more chip, **for [goal]** (the routine editor's "Serves" field,
  same picker): a goal of the workspace, or "no goal" (default). It is stored on the goal side, as
  today, so a goal remains the one owner of its links: picking a goal writes a routine ref, and
  the automation definition keeps only a read-only echo for display.
- A workspace automation is linked with a new ref kind
  `{kind: "workspace-automation", automationId, linkedAt, pausedWithGoal?}`. One automation, one
  ref, however many projects it covers. Single-project automations keep the existing ref kind.
- Every task the automation launches is appended to the goal's `taskRefs`
  (`{projectId, runId, linkedAt, automation: {id, itemKey}}`) at launch, from any project. The
  goal page shows it in its tasks with an "auto" source chip, and the routine row shows the
  round's items.
- Scope: a goal can hold an automation only when its workspace (manager) covers every project the
  automation covers. Adding a project outside that scope is refused in the editor with the reason
  ("acme/docs is not in this goal's workspace").
- Goal pause and done reuse `pausedWithGoal`: pausing the goal pauses the automation (all legs),
  resuming re-checks pins (§ 6) before it runs again. A done goal leaves it paused.
- Report default: linked to a goal and no explicit `report`, results go to the goal's chat with
  `notify-on-failure`, the same default routines already use for goal-linked automations.

> Open decision D9 — store the link on the goal (as today) or on the automation. Recommended: the
> goal, as today, with a display echo on the automation. One owner, no second source of truth,
> and older cezars still read the goal's refs.

## 7. The GitHub-poll alternative: a poll over several repositories

A GitHub poll could take `projects` too: each round polls every covered project's repository with
its own cursor (`state.cursors[projectId]`), receipts already carry `repo`, and each candidate
launches in the project whose repo it came from. No script, no approval, ETag-cheap.

| | GitHub poll over several repos | Scheduled script with fan-out |
| --- | --- | --- |
| Setup | Pick events + author filter | Write (or pick from a template) a script |
| Trigger | An event: the PR **opened** | A state: open, not a draft, CI green, no task yet |
| Draft PRs, red CI at open time | Reviews too early, or never if filtered out | Waits until ready |
| PR marked ready later | Missed (no such event today) | Picked up on the next round |
| "No review task yet" | Only via its own receipts | Receipts plus any check the script makes |
| Approval / pins | None | Yes (script) |
| Cost per round | 1–2 API calls per repo | One script per repo (seconds) |
| Other intents (dependency check, flaky tests) | Not expressible | Yes |

**Recommendation.** Build the scope layer (`projects`, the workspace store, routing, item
receipts) once and kind-agnostic. Ship the scheduled script with fan-out first, because it is the
only one that expresses the self-review intent correctly and it also covers the nightly
dependency check. Let GitHub polls take `projects` in phase 2 on the same layer, since it is cheap
and helps plain "on every new issue" automations. Do not stretch polls toward state checks.
Templates give users a ready self-review script instead.

> Open decision D3 — a `pull_request.ready_for_review` event would fix half of the poll's
> problem. Recommended: later, independent of this spec.

## 8. Use cases

**Self-review across two repos.** As in § 1. `my-ready-prs.sh` (synthetic):

```bash
gh pr list --author @me --state open --json number,title,url,isDraft,statusCheckRollup \
| jq --arg repo "$CEZ_REPO" '[.[]
    | select(.isDraft | not)
    | select([.statusCheckRollup[]?.conclusion] | all(. == "SUCCESS" or . == "SKIPPED" or . == "NEUTRAL"))
    | {key: "\($repo)#\(.number)", title: "Self-review \($repo)#\(.number): \(.title)", pr: .number, url}]'
```

Every 20 minutes on weekdays; each repo prints its ready PRs; new ones start
`/om-auto-review-pr <n>` in their own project on the PR head. Nothing ready → no agent, a quiet
check.

**Nightly dependency check across repos.** `projects: [acme-web, acme-api, acme-docs]`, daily at
03:00, `npm outdated --json | jq …` printing one item per major bump keyed
`acme/web:react@19`; each starts "Upgrade {{item.vars.package}} to {{item.vars.latest}}" in its
repo. The same key next night is seen, so a bump is proposed once.

**Single-project automation unchanged.** No `projects` key, stored in the project, same editor,
same list row. The Projects chip shows just the project, as plain text until clicked.

## 9. Migration: two per-project automations into one

### 9a. Two GitHub polls into one

The Automations page notices two or more automations in different projects with the same kind,
prompt and filters (or the user selects them and picks **Combine**). The dialog shows what will
happen:

1. A new workspace automation is created **paused**, with the chosen kind (offered: keep the
   GitHub poll with both projects, or switch to the scripted self-review template).
2. Every launched receipt of the originals becomes a seen item key (`<repo>#<number>`), so no PR
   that already got a task is reviewed again.
3. The originals are **paused, not deleted**, and show "Replaced by Self-review my PRs". A
   follow-up **Delete originals** link sits on the new automation for 30 days.
4. The user approves the script (if any) and enables. Enabling runs the baseline round.

### 9b. Script-gated per-project automations into one

The more common case: each project has a **schedule + prepare script** that prints **one** ready
PR per run (the script keeps its own "seen" list in `CEZ_STATE_DIR`) and starts
`/om-auto-review-pr` on it. Combine detects them the same way (same kind, prompt and command) and
the dialog does five things:

1. **Script.** Fan-out needs a list with a key per item. The dialog offers two choices:
   - **Use the self-review template** (recommended): a reviewed script that prints every ready PR as
     an item, keyed `<repo>#<number>`. The user sees the full command before approval.
   - **Keep my script as is**: allowed when its output is JSON with a `pr` or `url` field. A single
     object counts as a one-item list and gets the key `<repo>#<pr>`. Plain text cannot be
     routed or deduped, so for a text-only script only the template choice is offered.
2. **Seen items.** Every task an original launched that declared a PR (the run record's PR) becomes a
   seen key `<repo>#<number>`, so nothing already reviewed is reviewed again. Each original's
   scratch dir is copied to the new automation's leg in the same project, so a kept script's own
   seen list still works.
3. **Pace.** The originals started at most one task per project per run. The new one keeps that:
   `maxItemsPerRound` = number of originals (2). The user can raise it later.
4. **Goal.** If either original was linked to a goal, the new one takes that goal (if both were
   linked to different goals, the dialog asks the user to pick one, defaulting to the first). The originals' routine refs are
   replaced by one `workspace-automation` ref, so the goal shows one routine instead of two.
5. **Originals.** Paused, marked "Replaced by …", deleted from the 30-day link as in § 9.

Same schedule: the union is kept when the originals differ (both cron lines run the one
automation), with a notice to simplify.

A downgrade to a cezar without workspace automations ignores `~/.cezar/automations/` and keeps
the paused originals paused: nothing runs twice, nothing runs unexpectedly.

## 10. Contract and API sketch

- `packages/contract`: `projects` on the definition; `fanOut`, `runsIn`, `maxItemsPerRound` on
  prepare; `pinsByProject`; item schema; log rows gain `projectId`, `itemKey`, `itemTitle`.
- Routes (workspace-level, single-mount, never `/p/`): `GET/POST /api/v1/workspace/automations`,
  `GET/PUT/DELETE /api/v1/workspace/automations/:id`, `…/:id/enable|pause|run|try|log`,
  `POST /api/v1/workspace/automations/combine`. Each project's `GET /p/:projectId/automations`
  also returns covering workspace automations, flagged `scope: "workspace"`.
- CLI: `cez automation create --project acme-web --project acme-api …`, `cez automation combine
  <id> <id>`.
- BACKWARD_COMPATIBILITY: new optional keys only; old single-project rows unchanged.

## 11. Phases

1. Workspace store, `projects`, promotion and listing (no new behaviour for single-project).
2. Fan-out items, routing, receipts, `{{item.*}}`, per-leg pins and log rows.
3. Goal link: the "for [goal]" chip, `workspace-automation` refs, launched tasks in `taskRefs`.
4. Combine (migration of polls and script-gated schedules), self-review and dependency templates.
5. GitHub polls over several projects.
6. Phone layout.

## Open decisions (recommendations applied in this draft)

| # | Decision | Recommendation |
| --- | --- | --- |
| D1 | Relaunch after a failed item task | No; Retry in the log |
| D2 | Pause scope on a script change | That project's leg only |
| D3 | `ready_for_review` poll event | Later, separate |
| D4 | Where a workspace automation is stored | `~/.cezar/automations/`; per-leg scratch stays in each project |
| D5 | Default `runsIn` | `each-project`; `once` behind Details |
| D6 | Per-round launch cap | 5, max 25; overflow waits for the next round |
| D7 | UI variant | A, "Projects in the sentence" (see the design page) |
| D8 | Promotion on adding a 2nd project | Automatic on save, with a one-line notice in the editor |
| D9 | Where the goal link lives | On the goal (`routineRefs`), new `workspace-automation` kind; display echo on the automation |
| D10 | Migrating a one-PR-per-run script | Offer the self-review template; keep the script only when its JSON carries `pr`/`url` |
| D11 | Pace after migration | `maxItemsPerRound` = number of originals |
