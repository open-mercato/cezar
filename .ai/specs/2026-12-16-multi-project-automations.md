# Routines across projects, owned by a goal

Date: 2026-12-16 · Status: draft design, for approval (revision 2) · Builds on
`.ai/specs/2026-12-15-automation-prepare-scripts.md`, `.ai/specs/2026-12-15-cron-schedules.md`,
`.ai/specs/2026-11-26-manager-workspace/` (goals, routines) and
`.ai/specs/implemented/2026-10-31-managers.md` (reports).

Design page: `2026-12-16-multi-project-automations/design.html` (task asset:
`multi-project-automations-design.html`). Revision 1 targeted the per-project Automations page;
this revision moves the whole design into the manager workspace view, around goals.

## 1. Where automations live in the goal view today

Read from the code on main (`packages/web/src/routes/new-view/`, `packages/cezar/src/managers/`).

- **Workspace.** A manager is a workspace with `connectedProjectIds`. Its sidebar lists its open
  goals, then one **Routines** row with a count.
- **Routine.** A read model (`managers/routines.ts`) that joins two stores without owning either:
  the manager's jobs ("Ask the manager") and the automations of every connected project, read
  from each project's `.ai/cezar/automations.json`.
- **Goal link.** A goal owns `routineRefs` (`{kind: "automation", projectId, automationId}` or
  `{kind: "manager-job", jobId}`). A routine shows on a goal only through one of those refs.
- **Goal page.** The chat sits in the middle. The side panel holds the checklist, then a Routines
  dock (only routines linked to this goal), then "See all tasks". A linked routine's runs are
  projected into the checklist as routine items, one per PR or issue, so its tasks do show in the
  goal once it is linked.
- **Routines page.** Every routine of the workspace, grouped by goal. An automation that serves no goal
  falls into a group named after its **project**; a job that serves none falls into "The workspace
  itself".
- **Routine sheet** (`routine-detail.tsx`): the sentence editor ("Every 4 hours → run a script in
  acme/web → …"), a **Serves** picker (a goal, a new goal, or the workspace), one **project**
  picker, the script option (Script only / agent), approval, runs, and "More settings", which links
  to the classic per-project Automations page.
- **New routine** (from a goal or the Routines page): Ask the manager / Run an agent task / Run a
  script, in **one** project; it is created in that project and linked to the goal.

### What is missing

1. **Existing automations are not in their goal.** An automation made on the classic page (or
   before goals existed) has no `routineRef`. It shows on the Routines page under its project's
   group and nowhere on the goal. Nothing suggests attaching it, and the goal page has no "add an
   existing routine". The only path is Routines page → open it → Serves → pick the goal.
   (The server's `findFittingGoalForRoutine` suggests a goal for manager jobs only.) An automation in a project that is not connected
   to the workspace is invisible in the goal view altogether.
2. **One routine = one project.** A self-review routine for two repositories is two routines,
   two approvals, two rows on the goal.
3. **One run = one agent.** A script that finds three ready PRs can only hand all of them to a
   single agent, in a single project.

## 2. The model

> **A routine belongs to a goal.** It is created, edited and watched from the goal. It may cover
> several projects of the workspace. Every task it starts, in any of those projects, is one of the
> goal's tasks.

- **Owner.** Each routine has one goal, or none ("not in a goal yet"). The link stays on the
  goal (`routineRefs`), as today. No second source of truth.
- **Projects.** A routine names one or more of the workspace's connected projects. One project is
  exactly today's project automation, unchanged on disk. Two or more make it a **workspace
  routine**, stored with the workspace in `~/.cezar/managers/<managerId>/automations/`
  (definitions, state, receipts, log; every row carries `projectId`) and linked with a new ref
  kind `{kind: "workspace-automation", automationId}`. Per-project scratch (`CEZ_STATE_DIR`) stays
  in each project's `.ai/cezar/automation-state/<id>`.
- **Tasks.** Each task the routine starts is launched through its project's own context (worktree,
  base branch, skills such as `om-auto-review-pr`, account, `maxParallel` queue) and appended to
  the goal's `taskRefs` with `{automation: {id, itemKey}}`. The checklist already turns a routine's
  PR runs into routine items, so the goal page needs no new section.
- **Scope.** A goal can only hold a routine whose projects are all connected to its workspace.
  The project picker offers only those.

### The classic per-project Automations page

It **stays, as the advanced raw list** of one project, reached from a routine's "More settings →
Open in project automations" and from the classic cockpit. It shows workspace routines that cover
the project as read-only rows ("Edited in the Keep my PRs moving goal"). New features (goal,
several projects, per-item tasks) are edited in the goal view only. It does not go away in this
work: it is the only view of a project not connected to any workspace, and it carries the GitHub
and tracker polls the goal view does not edit yet.

> Open decision D1 — retire the classic page later. Recommended: decide after GitHub polls are
> editable in the routine sheet (phase 5); until then it stays as the raw list.

## 3. Attaching existing automations to a goal (ships first)

This is the concrete need today, and it needs no storage change: it writes the `routineRefs` the
model already reads.

1. **"Not in a goal yet."** The Routines page groups unlinked automations under one heading,
   "Not in a goal yet", instead of one heading per project. Each row has **Add to goal ▾**.
2. **Suggestions on the goal.** The goal panel's Routines dock shows, under the goal's own
   routines, a quiet line when unlinked routines look like this goal's work: "2 routines in this
   workspace look like this goal's work · Review". Review opens a small list with a checkbox per
   routine (name, schedule, project) and **Add to this goal**. The match reuses
   `findFittingGoalForRoutine` (name and prompt against the goal title and purpose; today jobs
   only), called for automations too. It also matches the goal's own checklist and tasks: a routine whose recent tasks
   carry the same skill or PRs as the goal's tasks counts as a fit. That signal is a new input:
   the helper gains an optional `recentWork` (skills and PR keys of the routine's last runs and of
   the goal's tasks) and adds to its score when they overlap; the threshold stays 5. Dismissing hides it for that
   goal.
3. **Add existing routine.** The dock's **+ Routine** menu gets a second entry: "Add an existing
   routine…", the same list without the suggestion filter.
4. **On attach.** Write the ref. Runs from the last 30 days come in through the existing
   projection, so the goal's checklist fills with the PRs the routine already reviewed. The
   routine's report target becomes the goal's chat (`notify-on-failure`) unless it already had one.
   The list says so beside each routine ("Reports go to this goal's chat"), so the change is never
   silent.
5. **Projects not connected.** When the routine's project is not connected to the workspace, the
   list shows it disabled with "acme/api is not in this workspace · Connect it" (the workspace's
   own connect flow). Connecting makes it attachable.

After step 2 the two self-review automations show on the goal as two routines. The next step
(§ 6) makes them one.

## 4. A routine across several projects

The routine sheet's sentence gains the projects chip, the same picker as today, now multi-select:

```
Every 20 min on weekdays → run a script → a task for each ready PR in [acme/web, acme/api] → tell me failures only
```

- Adding a second project and saving **promotes** the routine: the workspace row is written (same
  id, revision + 1; state, log and receipts copied with `projectId`), the project row is
  tombstoned and the goal's ref is rewritten to `workspace-automation`. Removing projects down to
  one moves it back. Nothing in flight is stopped.
- **Promotion is crash-safe.** It spans three files in two homes, so it runs in a fixed order,
  under the routine's workspace lease (§ 5, Overlap). Only the **workspace row** carries the
  marker, `movingFrom: {projectId, enabled, at}`, where `enabled` is the project row's state
  saved before anything changes (deleting the project row drops its definition):
  1. Write the workspace row **disabled**, with `movingFrom`.
  2. Copy state, log and receipts (idempotent: a receipt already present is kept).
  3. Rewrite the goal's ref.
  4. Arm the workspace row with `movingFrom.enabled`.
  5. Tombstone the project row (the store's existing deletion tombstone), then clear
     `movingFrom`.

  The routine is armed in at least one store at every step. Between steps 4 and 5 both rows can
  be armed; the reconcile rule below settles that before any round runs, and the workspace lease
  plus the per-item receipts (§ 5) keep one PR from starting twice meanwhile. At boot, and before
  any round, a workspace row with `movingFrom` is finished forward from the first step not done;
  the same id live in both stores resolves to the workspace row, and the project row is
  tombstoned.
- **Same id both ways.** The project store refuses a tombstoned id for 90 days
  (`automations/store.ts`, `RETENTION_MS`). Demotion (back to one project) and a later
  re-promotion keep the id, so the store gains one internal operation, `restore(id, definition)`,
  that clears that id's tombstone and writes the row in one mutation, used only by
  demotion. Demotion runs the same five steps in the other direction, with the marker on the
  workspace row until it is tombstoned last.
- A project removed from the workspace becomes a skipped leg ("acme/api: not in this workspace"),
  shown on the routine's state line.

## 5. Script gate with one task per item (kept from revision 1)

Unchanged in substance; restated briefly.

- **Where the script runs.** Once per covered project (`runsIn: "each-project"`, default),
  sequentially, with that project's checkout and today's limits, plus `CEZ_PROJECT_ID`, `CEZ_REPO`
  and `CEZ_SEEN_KEYS_FILE`. `runsIn: "once"` runs it in the first project with
  `CEZ_PROJECTS_JSON`, and each item must name its `repo` or `project`.
- **Items.** `fanOut: "items"`: the JSON stdout is a list (or `{items: [...]}`) of
  `{key, title?, url?, pr?, issue?, repo?, project?, vars?}`. An empty list is nothing to do.
  Each new item starts one task in its project; `{{item.*}}` fills the prompt; the item's JSON is
  appended as untrusted data. An item routed to a project other than the one whose leg printed it
  is refused and logged.
- **Seen-PR memory (dedupe).** A launch reserves a receipt `item:<projectId>:<key>` first. A key
  with a launched task (running, waiting, review, done, cancelled or deleted) never launches
  again. A failed task offers Retry instead of relaunching on its own. A launch error retries up to 3
  times. Receipts age out 90 days after the key was last printed. The script may read
  `CEZ_SEEN_KEYS_FILE` to skip seen items early.
- **Pace.** At most `maxItemsPerRound` launches per round (default 5, max 25), across projects;
  the rest wait for the next round, unmarked.
- **Turning on.** The first round marks every printed key as seen and starts nothing ("Start from
  now", on by default), so enabling never launches a backlog.
- **Script approval and pins.** One approval per routine. The review lists each pinned file per
  project (`pinsByProject`). A newly added project's leg waits for approval. A pinned file that
  changes in one project pauses **that project's leg** only, and the goal shows "acme/api needs
  your review".
- **Overlap.** One round at a time per routine (workspace lease in `~/.cezar`).

## 6. One routine instead of one per repository

The self-review case: each repository has a scheduled routine whose script prints **one** ready
PR per run and starts `/om-auto-review-pr` on it. After § 3 both sit on the goal; the goal
notices they are the same (same kind, command and prompt) and offers **Combine into one**:

1. **Script.** Use the self-review template (recommended: prints every ready PR, open, not a
   draft, CI green, as an item keyed `<repo>#<number>`), or keep the existing script when it prints
   JSON with `pr` or `url` (one object = a one-item list). A text-only script offers only the
   template.
2. **Seen PRs.** Every PR either routine already started a task for (the run record's PR) becomes
   a seen key; each original's scratch dir is copied to the new routine's leg in that project.
3. **Pace.** `maxItemsPerRound` = the number of originals (2): no faster than before.
4. **Goal.** The new routine replaces both refs on this goal with one.
5. **Originals.** Paused and marked "Replaced by …", not deleted; "Delete the originals" stays
   on the new routine for 30 days. A cezar without workspace routines keeps them paused.

The new routine is created paused; the user approves the script and turns it on (baseline round).

## 7. Reporting, pause, logs, counts

- **Report.** A goal routine reports into its goal's chat: `notify-on-failure` by default,
  `post-result` posts one message per round that started tasks, listing them as task chips.
- **Pause.** One switch for the routine. Pausing the goal pauses its routines (`pausedWithGoal`,
  as today); resuming re-checks pins.
- **Runs.** The routine sheet's Runs list shows rounds; a round with several projects lists one
  line per project and one per started task. A project filter appears only with two or more
  projects. Quiet checks stay folded.
- **Counts.** The sheet's week line counts tasks started, quiet checks (agent runs avoided) and
  script time, split by project on hover. The Routines page verdict counts the routine once.

## 8. GitHub polls (unchanged recommendation)

A poll could take several projects on the same layer (a cursor per project). It is cheaper but
event-based: `pull_request.opened` fires while a PR is often a draft or CI is red, and a PR
marked ready later is missed. Recommendation: the scheduled script with per-item tasks for
self-review; polls over several projects later (phase 5), editable from the routine sheet then.

## 9. Backward compatibility

Every change is additive (`BACKWARD_COMPATIBILITY.md`, manager goals and routines; stored data).

| Surface | Change | Older cezar reading it |
| --- | --- | --- |
| `goals.json` `routineRefs` | New kind `workspace-automation` (phase 2) | `goalRoutineRefSchema` is a closed union, and `GoalsStore.readRows` keeps a goal that fails to parse only as a raw row: it is written back, but the **whole goal is hidden** from lists and pages. Phase 1 makes both refs arrays tolerant first. The read parses each ref on its own: a ref of an unknown kind is left out of the parsed goal and kept, verbatim and in place, in a per-goal `unknownRefs` carry (`{field, index, raw}`). `mergeGoalRow`, which today keeps only unknown top-level keys, re-inserts those raw refs on write. The goal stays visible, and a write never loses the unknown ref. Phase 2 writes the new kind only once that tolerant read has shipped in a release. The release before it still hides the goal until upgraded, which the release notes say. |
| `goals.json` `taskRefs[]` | Optional `automation: {id, itemKey}` (phase 3) | `goalTaskRefSchema` is a plain `z.object`, and `mergeGoalRow` writes the parsed goal over the raw row, so an older cezar's next write **strips** the field. The task stays linked, and only its item tag is lost. Phase 1 makes `goalTaskRefSchema` `.passthrough()`, a release before phase 3 writes the field. A stripped tag is rebuilt from the run record's own `automation` provenance and the routine's receipt for that run. |
| `~/.cezar/managers/<id>/automations/` | New store (phase 2) | Not read. The routine does not run there; its project rows are tombstoned, so it does not run twice either. |
| Project `automations.json` | A promoted row is tombstoned with the existing deletion tombstone; demotion clears it through `restore` (§ 4) | Reads the tombstone as a deletion, as today. |
| `GET …/managers/:id/routines` | `routineSourceSchema` gains a `workspace-automation` source with `projectIds` (phase 2) | `routineSourceSchema` is a closed union too. The cockpit ships with the server, so only a stale tab or a paired phone app on an older build sees the new member. Their routine list must skip a row it cannot parse, not fail; phase 1 makes that change too. `contract-parity` tests cover the new member. |
| Automation definition | Optional `fanOut`, `runsIn`, `maxItemsPerRound`, `pinsByProject` (phase 3) | Unknown keys pass through; such a routine lives only in the workspace store. |

Breaking, and out of scope: removing the `automation` ref kind, moving a one-project routine out of its project store, or reading routines from anywhere but `routineRefs`.

## 10. What changed from revision 1

| Revision 1 | Revision 2 |
| --- | --- |
| Designed for the per-project Automations page | Designed for the goal view: goal panel, routine sheet, Routines page |
| Goal was an extra chip | The goal owns the routine; created and edited from it |
| Workspace store `~/.cezar/automations/` | Stored with the workspace: `~/.cezar/managers/<id>/automations/` |
| Combine banner on the Automations list | Attach first (suggestions on the goal), then Combine on the goal |
| Classic page edits everything | Classic page stays as the raw per-project list; new features edit in the goal view |
| Kept | Script items, seen-PR memory, pace limit, start-from-now, per-project approval, GitHub poll comparison |

## 11. Phases

Each phase ships on its own PR; its acceptance checks are the tests that PR adds.

1. **Attach** (§ 3): "Not in a goal yet" group, goal suggestions, "Add an existing routine",
   automation goal-fit, and the tolerant `routineRefs` read (§ 9). No storage change.
   Done when: an attached automation's runs from the last 30 days appear as routine items on the
   goal's checklist; a dismissed suggestion stays hidden for that goal; an automation in a project
   the workspace does not connect is listed disabled with Connect; a goal holding an unknown ref
   kind still lists, and a write leaves that ref in place (the `unknownRefs` carry, § 9); a
   `taskRefs` entry's unknown field survives a write; a routine list skips an unparsable row.
2. Workspace routines: several projects, promotion, workspace store, `workspace-automation` ref.
   Done when: promoting, demoting and promoting again keep the id, receipts and goal link (demotion
   through `restore`); a crash injected after
   each promotion step (§ 4) recovers at boot to exactly one armed row; a project removed from the
   workspace shows as a skipped leg.
3. Script items, routing, seen-PR receipts, per-project pins and runs.
   Done when: a key with a launched task never launches again; a round launches at most
   `maxItemsPerRound`; the baseline round launches nothing; an item routed to another project's
   leg is refused; a pin change pauses only that project's leg.
4. Combine into one (§ 6), self-review and dependency templates.
   Done when: PRs either original started become seen keys; each original's scratch dir is
   copied to the new routine's leg in its project; `maxItemsPerRound` equals the number of
   originals; the originals are paused (not deleted); the goal holds one ref instead of two.
5. GitHub polls over several projects; revisit the classic page (D1).
6. Phone layout.

## Open decisions (recommendations applied)

| # | Decision | Recommendation |
| --- | --- | --- |
| D1 | Retire the classic Automations page | Not now; raw list until polls are editable in the goal view |
| D2 | UI variant | A, "Routine in the goal panel" (design page) |
| D3 | Where a workspace routine is stored | With the workspace, `~/.cezar/managers/<id>/automations/` |
| D4 | Suggestion signal for attaching | Name and prompt fit plus shared skill/PRs with the goal's tasks; dismissible per goal |
| D5 | Relaunch after a failed item task | No; Retry |
| D6 | Pause scope on a script change | That project's leg only |
| D7 | Default `runsIn` | Each project |
| D8 | Pace | 5 a round, max 25; after Combine, the number of originals |
| D9 | A routine in no goal | Allowed ("Not in a goal yet"); the goal view nudges, never forces |
