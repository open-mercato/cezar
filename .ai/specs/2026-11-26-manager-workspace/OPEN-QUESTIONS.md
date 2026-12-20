# Open questions: manager workspace

Each question names the default being built, so work never waits for an answer. The prototype shows them in its
**Open questions** panel (Concepts line, or Questions in the PROTO bar), where the user picks or writes an answer;
answers stay in the browser and are exported as text.

Keep it short: at most three or four questions open at a time, each a real product choice that is hard to undo or
that the prototype and earlier answers cannot settle, recommended option first. Decide the rest and mark them
`status: decided` (with `decision:` when it differs from the default); they show on one collapsed Decided line.

Build tasks: add a question here on your branch when you choose something the prototype or the spec does not settle.
`src/sync_questions.py` merges new ids from `cez/new-view-preview` and the branches in its `STACK.md`.

Format (keep it; the build parses it):

```
## <id> · <the question>
- default: <what is being built now>
- options: <option> | <option> | …
- scenario: <prototype scenario id it affects>   (or scenarios: id, id)
- type: design   (optional: a choice between prototype variants; shown first)
- from: <who asked: prototype, or a branch>
- status: open | decided
<one or two lines of context>
```

## wschat-variant · Workspace chat page
- decision: One conversation; each thing you say gets a proposal in the reply line (add to a named goal, start and track a new goal, finish or close a goal, move work) and keeps a one-line outcome under it
- type: design
- default: One conversation with proposals in the reply line
- options: One conversation with proposals in the reply line
- scenarios: wc-chat, wcj-bug, wcj-idea, wcj-shipped, wcj-status
- from: you (3 Dec, “propose adding it to an existing goal, creating and tracking a new goal, or closing a goal”)
- status: decided
Decided here: no variants; no cards in the stream or under the reply box; a plain question gets an answer with the goal linked and no proposal; the header says what the chat is for in one line. Journeys: WORKSPACE-CHAT.md.

## hint-place · Hints on the workspace page
- decision: Under the say line
- type: design
- default: Under the say line
- options: Under the say line
- scenarios: hint-say
- from: prototype (3 Dec)
- status: decided
The only hints style; the other variants were removed.

## merge-chips · Merge on pull request chips
- decision: No: pull request chips stay plain chips; a merge is only the Propose merge question in the reply line
- type: design
- default: Plain chips; the merge only as a question in the chat
- options: Plain chips; the merge only as a question in the chat
- scenarios: merge, merge-link
- from: prototype (3 Dec)
- status: decided
The task panel's pull request row and the diff view link to the open question instead of showing Merge buttons.

## workflows · Workflows: where you find them, and what Save does
- decision: Only in workspace settings, as built so far
- type: design
- default: Only in workspace settings, as built so far
- options: Only in workspace settings, as built so far
- scenarios: workflows
- from: prototype (3 Dec, your notes on wf-home and wf-save)
- status: decided
Plus the links from a routine and a task. Save writes the project file, local until you commit it.

## sort-view · Migration review
- decision: No review step: the sort runs in the background from Classic and Switch applies it as is
- type: design
- default: No review step
- options: No review step
- scenarios: prep, goal-edit
- from: you (3 Dec)
- status: decided
Rename, merge and move live in the new view afterwards (a goal’s ⋯, a task’s Move to). Classic stays one click away.

## split-style · Split suggestion
- decision: The question in the reply line, like every other question
- type: design
- default: The question in the reply line, like every other question
- options: The question in the reply line, like every other question
- scenarios: split-card, split-task
- from: prototype (3 Dec)
- status: decided
Make it its own goal, move it, or keep it, answered in the reply line; the chat keeps a quiet “Asked you” marker.

## reply-line · Where do questions and approvals go?
- decision: Merged into the reply line, never a card in the stream
- default: Merged into the reply line, never a card in the stream
- options: Merged into the reply line, never a card in the stream
- scenarios: reply-line, merge, split-card
- from: you (2 Dec, approved; restored 3 Dec)
- status: decided
Every kind (questions, merge, split, enable, jobs, retry, sign-in, hand-off, review sends), in goal chats and the workspace chat. The stream keeps a quiet “Asked you … · in the reply box” marker.

## read-only · Read or write access
- decision: Write by default; read only is one workspace setting, off by default
- default: Write by default; read only is one workspace setting, off by default
- options: Write by default; read only is one workspace setting, off by default
- scenario: wsprojects
- from: you (3 Dec)
- status: decided
Never offered in questions, the reply line or start-work cards; Settings › Read only, with a line on when you’d want it.

## prep-flow · How existing users move to the new view
- decision: A background job from Classic (Try new view), then a banner with Switch; no review step
- default: A background job from Classic, no review
- options: A background job from Classic, no review
- scenarios: prep, prep-fail, prep-tidy, goal-edit
- from: you (3 Dec)
- status: decided
Decided here: the panel is a small dialog over Classic; four batches at once; tasks made meanwhile go to their best goal at Switch; the account select is the shared one with Add an account and Manage agents; a stopped run names the account and the reason. Finished goals are filed under Done (all items merged, closed or done) and a workspace whose work is all finished and quiet since a past month starts closed; a quiet line on the workspace page links to both.

## pr-rows · Code changes in a goal
- decision: One row per pull request, its tasks folded in; five newest (needing you first), then Show all
- default: One row per pull request
- options: One row per pull request
- scenarios: pr-group
- from: you (3 Dec)
- status: decided
Decided here: the row's title is the implementing task's, or the pull request's when only reviews and fixes exist; its state is waiting on you, running, failed, then Merged or Open; the full list (All tasks) groups the same way and gains a Code changes filter.

## whats-left · What's left before a goal is complete
- decision: A checklist that opens from Mark goal as done
- default: A checklist that opens from Mark goal as done
- options: A checklist that opens from Mark goal as done
- scenarios: left-prs, left-none, left-gap
- from: you (3 Dec)
- status: decided
Decided here: the button next to Mark goal as done reads “N left” (or “Nothing left”, and Mark goal as done turns primary); items are open pull requests, running or failed tasks without a pull request, unfixed review findings, uncovered pieces (with Start task, which ties the task to the item) and your own; tick, dismiss and add are per goal; marking done with items open is allowed and logs them in the goal; recurring goals have no checklist. On the phone the ✓ in the goal header opens it, with Mark done anyway.

## reorg · Moving goals and merging workspaces
- decision: Both from ⋯ menus, one step away, with Undo for ten seconds
- default: Both from ⋯ menus, with Undo
- options: Both from ⋯ menus, with Undo
- scenarios: ws-merge, ws-move-goal, ws-merge-closed
- from: you (3 Dec)
- status: decided
Decided here: a goal moves with its tasks, pull requests, routines, open questions, checklist and chat; it lands at the top of the target's goals. Missing projects are added to the target (write access, or read if the target is read only) after one sentence that names them; no prompt when nothing is missing. A merge moves every goal (active and done), routines, the chat (under “From …”), rules, memory and projects; the target's agent, accounts, autonomy and notifications win; the source disappears. A closed workspace can be merged like any other. The workspace ⋯ is in its page header and on its sidebar row (on hover); on the phone, in the header and in the press-and-hold sheet.

## sidebar-rows · Workspace rows in the sidebar
- decision: The workspace name, one line, bold when something waits on you and no count beside it (feedback 10 Dec: the number explained nothing; For you keeps its count); a second line only when you gave the workspace a description; roomy rows, compact past a count; no hover ⋯
- default: Name only
- options: Name only
- scenario: ws-brief
- from: you (3 Dec)
- status: decided
Workspace actions (Merge into…, settings) live in the workspace page header ⋯; the phone's press-and-hold sheet keeps its shortcuts but no longer offers Merge. Sizes (decided 3 Dec): rows about 38px on desktop (goal rows 34px) and 44px or more on the phone; past 8 workspaces, or 10 rows under an open workspace, that list turns compact (30px desktop, 36–40px phone). One constant, `SIDE_DENSE`, holds both thresholds; each list decides on its own. The description is the optional Purpose from New workspace; status lines like “Waiting for 4 answers” are gone, the count and bold carry it. Scenario `many-ws`.

## no-timer · Do managers wake on a timer?
- decision: No. Workspace and goal managers wake only on events: a message from you, a task they follow changing state, a goal routine firing on its own schedule. The workspace Checks row (Check now, Every 15 minutes) is gone.
- default: No timer
- options: No timer
- scenario: settings
- from: you (3 Dec, “managers should not wake up just like that, uncontrolled”)
- status: decided
Periodic work is a goal routine (or a recurring goal) that you set up, unchanged. A routine that serves the whole workspace stays a routine you created and can pause; nothing schedules one by default.

## routine-home · Where routines live
- decision: Always inside a goal; no routine serves the workspace itself
- default: Always inside a goal
- options: Always inside a goal
- scenarios: rt-changelog, maint-routines
- from: you (3 Dec, “for periodic jobs we have mechanisms inside goals itself”)
- status: decided
Decided here: a routine without a goal goes to the goal it fits best (strong match on its name and prompt), else into a new recurring goal named after it; the same rule runs when migrating existing workspace-level routines and when you say a routine in the chat. The routine editor's Serves list has the goals plus “A new recurring goal for it”, no “the workspace itself”.

## phone-link · The phone connection icon in the new view
- decision: Classic's phone link, same states, in the sidebar footer (phone: More › Connect a phone); Settings › Connect a phone stays
- default: In the sidebar footer
- options: In the sidebar footer
- scenario: phone-link
- from: you (3 Dec, “where’s the phone connection icon?”)
- status: decided
Not paired: a quiet icon that opens the pairing code. Paired: a small dot for its state (green connected, amber not reachable); a click shows the phone and links to its settings. The build reuses ConnectPhoneLink.

## routines-open · Routines page folding
- decision: Every goal's routines are unfolded when the page opens; folding one is remembered while you stay
- default: All unfolded
- options: All unfolded
- scenario: maint-routines
- from: you (3 Dec)
- status: decided
So the whole page reads as an overview without clicking each goal.

## wc-entry · How you reach the workspace chat
- decision: Chat in the workspace page header (desktop and phone), with a dot when something is new; a quiet “Latest in chat” line under the say line when it asks or says something new; Continue in chat after you say something on the page
- default: Header Chat button
- options: Header Chat button
- scenario: wc-entry
- from: you (3 Dec, “so where will I access this chat?”)
- status: decided
Nothing shows when the chat is quiet. The sidebar stays names only.

## ws-page · Should the workspace page be the Brief?
- answered: by you, 3 Dec (Brief, for now (to be improved later))
- default: Brief
- options: Brief | Launcher | Something else
- scenario: ws-brief
- from: prototype (2 Dec)
- status: decided
Picked by default on 2 Dec: two lines (what changed, what needs you), one line to say what you want, settings chips. The Launcher was removed.

## seen-at · What counts as “since you last looked”?
- answered: by you, 3 Dec
- default: Only Mark as seen moves it
- options: Only Mark as seen moves it | Opening the workspace page moves it | Both
- scenario: ws-brief
- from: prototype (2 Dec)
- status: decided
Opening the page also marking things as seen is less work, but you lose the list the moment you glance at it.

## quick-tasks · Where does a one-off task said on the workspace page go?
- answered: by you, 3 Dec; reversed by #2961 (2026-12). Since #2961 there is no Quick tasks goal: a small one-off request gets a small goal of its own (`--kind once`), and the old Quick tasks goal was retired once, leaving its tasks and routines unfiled (`managers/goals-store.ts`, BC § 2).
- default: Into a “Quick tasks” goal of the workspace
- options: Into a “Quick tasks” goal of the workspace | A task with no goal | Ask which goal each time
- scenario: ws-brief
- from: prototype (2 Dec)
- status: decided
Every task belongs to a goal today; a quiet catch-all goal keeps that rule.

## routine-approval · Does every new routine need a yes before it runs?
- answered: by you, 3 Dec
- default: Yes, two clicks, for every routine
- options: Yes, two clicks, for every routine | Only routines that run tasks (automations) | No
- scenario: declare-routine
- from: prototype (1 Dec)
- status: decided
Turning on an automation is an approval in cezar today; manager jobs are approved in the chat.

## routine-goal-link · How does a routine know the goal it serves?
- answered: by you, 3 Dec
- default: A goal id on the automation or manager job; reports land in that goal’s chat
- options: A goal id on the automation or manager job; reports land in that goal’s chat | Keep reporting to the manager only
- scenario: maint-routines
- from: prototype (1 Dec)
- status: decided
Automations report to a manager today, not a goal. Grouping by goal needs the link stored on both kinds.

## merge-style · How are merges proposed?
- decision: Propose merge, the question in the reply line: Merge (two clicks) or Don’t merge; the task panel and diff link to it; Propose merges on/off in settings
- default: Propose merge, the question in the reply line
- options: Propose merge, the question in the reply line
- scenario: merge
- from: prototype (3 Dec, user comment)
- status: decided
Pull request chips stay plain; no Merge buttons next to them.

## idle-close · When is a task closed for inactivity?
- default: After 7 days with no activity; write to it to reopen
- options: After 7 days with no activity; write to it to reopen | After 3 days | After 14 days | Never
- scenario: task-states
- from: prototype (2 Dec)
- status: decided
Closing is not final: write to a closed task to reopen it, any time until it is deleted; archived tasks can be unarchived. It never looks like a failure.

## waiting-on-you · Which tasks count as waiting on you?
- default: Only when an open question, review or draft names the task
- options: Only when an open question, review or draft names the task | Also when its pull request waits for your review
- scenario: task-states
- from: prototype (2 Dec)
- status: decided
Counting every pull request that waits on a review would turn most finished tasks amber.

## default-view · Which view does a new user see first?
- default: Classic, with the new view one click away
- options: Classic, with the new view one click away | The new view, with Classic one click away
- scenario: classic
- from: prototype (2 Dec)
- status: decided
The new view is a preview over the same data; nothing moves when you switch.

## run-dest-old · Where do posts older than the goal’s chat go?
- default: The run keeps its result and says where it was posted
- options: The run keeps its result and says where it was posted | Keep the whole chat history and jump to it
- scenario: run-dest
- from: prototype (2 Dec)
- status: decided
A routine run links to its post; very old posts may no longer be in the chat that is loaded.

## manager-as-goal · How does an existing manager become a goal?
- default: Shown as a goal when read; the manager record stays as it is
- options: Shown as a goal when read; the manager record stays as it is | Converted once into a stored goal
- scenario: narrow
- from: review of PR #2596
- status: decided
The new view promises nothing is migrated away, so a stored conversion would need a migration and a way back to Classic.

## goal-manager-cost · Does each goal get its own manager?
- default: No: a goal id on the workspace's one manager
- options: No: a goal id on the workspace's one manager | Yes, with watch cadence and follow-ups off by default | Yes, with the managers' defaults
- scenario: narrow
- from: review of PR #2596
- status: decided
Managers run a 15-minute watch cadence and follow-up turns by default; one per goal multiplies that unattended spend.

## ws-name · What is the new workspace entity called in code and routes?
- default: Workspace in the UI; `spaces` in the API and store
- options: Workspace in the UI; `spaces` in the API and store | Rename it everywhere (for example Area) | Reuse “workspace” and rename the existing config
- scenario: newws
- from: review of PR #2596
- status: decided
“Workspace” already names `~/.cezar` config and `/api/v1/workspace/*`; a second meaning invites mistakes.

## goal-links-storage · Where are goal links to tasks and routines stored?
- default: On the goal record (`taskRefs` and `routineRefs` in `~/.cezar/managers/<id>/goals.json`)
- options: On the goal record (`taskRefs` and `routineRefs` in `~/.cezar/managers/<id>/goals.json`) | Written onto `runs.json` / `automations.json` / `managers.json`
- scenario: maint-routines
- from: cez/9cf88e49
- status: decided
Enforces at most one goal per task/routine within a workspace when linking, avoids rewriting `runs.json` or `automations.json`, keeps Classic view untouched, and keeps `pausedWithGoal` next to the link.

## idle-close-status · How does `deriveTaskState` classify `waiting` with `idleClosedAt`?
- default: Both `waiting` with `idleClosedAt` (when not parked or awaiting an answer) and legacy `failed` with `idleClosedAt` map to `closed_after_inactivity`
- options: Both `waiting` with `idleClosedAt` (when not parked or awaiting an answer) and legacy `failed` with `idleClosedAt` map to `closed_after_inactivity` | Only `failed` with `idleClosedAt` maps to `closed_after_inactivity`
- scenario: task-states
- from: cez/9cf88e49
- status: decided
In cezar, an inactivity-closed waiting session stays `status: 'waiting'` with `idleClosedAt` set while older records have `status: 'failed'`. Unifying both guarantees closed after inactivity is never shown as a failure.

## resume-goal-routines · Does `POST /goals/:goalId/resume` automatically re-enable paused routines?
- default: No — `resumeRoutines` defaults to `false`; the response lists `pausedRoutineIds` and callers pass `{ resumeRoutines: true }` after confirmation
- options: No — `resumeRoutines` defaults to `false`; the response lists `pausedRoutineIds` and callers pass `{ resumeRoutines: true }` after confirmation | Yes — re-enable all routines paused with the goal immediately
- scenario: maint-routines
- from: cez/9cf88e49
- status: decided
Matches the prototype (`jobsOnReopen` asks "Turn its N routines back on?") and cezar's safety rule that unattended routines should not silently re-arm without explicit confirmation.

## goal-chat-turn · Should `POST /goals/:goalId/messages` immediately start a manager model turn?
- default: Yes — immediately wake the workspace manager with the goal as context, stream live `manager-message`/`manager-delta` events with `goalId`, and persist only to the goal's `chat.ndjson`
- options: Yes — immediately wake the workspace manager with the goal as context, stream live `manager-message`/`manager-delta` events with `goalId`, and persist only to the goal's `chat.ndjson` | Persist only without starting a model turn
- scenario: goalchat
- from: cez/9cf88e49
- status: decided
Updated after F1 walkthrough: goal turns run on an isolated per-goal session (`goals/<goalId>/session.json`) and never write to the Classic manager chat.

## workspace-settings-migration · How should new workspace settings and `goals.json` evolve storage?
- default: Additive-zod optional fields on `managerSchema` and versioned `goals.json` (`version: 1`) with no `config.json` `schemaVersion` bump
- options: Additive-zod optional fields on `managerSchema` and versioned `goals.json` (`version: 1`) with no `config.json` `schemaVersion` bump | Bump `WORKSPACE_MIGRATIONS` in `~/.cezar/config.json`
- scenario: settings
- from: cez/9cf88e49
- status: decided
Follows `packages/cezar/src/workspace/migrations.ts`'s rule that state files use additive-zod rather than config migrations, and zero-config defaults when files or keys are absent.

## workspace-settings-defaults · What should existing managers default to for `mergeProposals`, `autonomy`, and `notifyMode`?
- default: `mergeProposals: 'card'`, `autonomy: 'routine'`, `notifyMode: 'decisions'`, with goals inheriting from the workspace by default
- options: `mergeProposals: 'card'`, `autonomy: 'routine'`, `notifyMode: 'decisions'`, with goals inheriting from the workspace by default | `mergeProposals: 'chip'`, `autonomy: 'ask'`, `notifyMode: 'decisions'`
- scenario: settings
- from: cez/9cf88e49
- status: decided
Matches the prototype's defaults (`mergeStyle: 'card'`, `autonomy: 'routine'`, `notify: 'decisions'`) and lets each goal override or inherit from its workspace.

## nv-goal-decisions · Which decisions show in a goal’s reply box?
- default: The goal’s own open questions and approvals, plus the workspace’s that name one of its tasks or pull requests
- options: The goal’s own, plus the workspace’s that name its tasks or pull requests | Only the goal’s own | Every open decision of the workspace
- scenario: merge
- from: cez/nv-goal
- status: decided
The engine does not file decisions under goals yet, so a merge proposal or question reaches a goal when it names one of the goal’s pull requests or tasks. The rest stay in the workspace chat.

## nv-goal-chat-reply · Who answers what you write in a goal’s chat?
- default: The workspace manager, in the goal’s own chat (`POST /goals/:goalId/messages` starts a goal turn)
- options: The workspace manager, in the goal’s own chat | Also sent to the workspace manager’s chat, prefixed with the goal | Hide the box until goal turns exist
- scenario: goalchat
- from: cez/nv-goal
- status: decided
Follows the data layer’s `goal-chat-turn`: goal turns run on their own session and never write to the Classic manager chat.

## nv-goal-task-open · Where does a task open from the goal’s panel?
- default: Inside the goal page, in place of the chat (its changes when it has a pull request)
- options: Its Classic task page | Inside the goal page, in place of the chat | A side sheet over the goal page
- scenario: taskview
- from: cez/nv-goal
- status: decided
As the prototype does: `/ws/:id/goals/:goal/tasks/:project/:run` mounts the task workspace in place of the chat, with a way back to it.

## nv-goal-settings · One ⚙ for the goal, or ⚙ and ⋯?
- default: One ⚙ that opens the goal’s settings page (F5): kind, does alone, merges, notify me, memory, status
- options: One ⚙ to the goal settings page | ⚙ for settings and ⋯ for memory and reopen
- scenario: merge
- from: cez/nv-goal
- status: decided
Goal settings live in one place, F5’s page; the merge proposal’s ⚙ opens its Merges section and Reopen its Status section.

## nv-goal-close-proposal · Who proposes closing a goal that looks reached?
- default: Nobody yet: you mark it done from the title row
- options: Nobody yet | The manager proposes it as a decision in the reply box
- scenario: goalreached
- from: cez/nv-goal
- status: decided
The prototype’s “looks reached, mark it as done?” needs the engine to judge a goal reached; the data layer has no such decision kind yet.

## nv-goal-stack · Is a pull request stack shown in the task panel?
- default: No: code changes are listed newest first, live ones on top, without “stacked on #N”
- options: No stack yet | Show “↳ on #N” from the pull request’s base branch
- scenario: taskview
- from: cez/nv-goal
- status: decided
Goal tasks carry a pull request number but not its base, so a stack needs one more read per pull request.

## nv-ws-seen-store · Where is “since you last looked” kept?
- default: In this browser (localStorage, per workspace); only Mark as seen moves it
- options: In this browser | On the workspace, shared by every device | Both: the workspace’s, overridden by this browser
- scenario: ws-brief
- from: cez/nv-workspace-page
- status: decided
The data layer has no `seenAt` yet. Kept per browser, a phone and a laptop each have their own line; without a mark the line counts from midnight.

## nv-ws-changes · What counts as a change on the workspace page?
- default: Tasks of the workspace’s open goals that finished, wait on you, failed or are in progress, by their last activity
- options: Tasks only | Tasks, landed commits and routine reports, as the prototype | Everything the workspace chat posted
- scenario: ws-brief
- from: cez/nv-workspace-page
- status: decided
Landed changes and routine reports need a feed per workspace that does not exist yet; tasks come from each goal’s detail. The list opens inline under the line, not in a drawer.

## nv-ws-needs · What does the workspace page’s Needs you line name?
- default: Goals with a task waiting on you, then the workspace chat’s own open questions and approvals as one link
- options: Goals, then the workspace chat’s questions | Every open decision answerable in place | Goals only
- scenario: ws-brief
- from: cez/nv-workspace-page
- status: decided
The prototype answers a workspace-level question in the say thread. The engine files those in the workspace chat, so the line links there rather than copying the cards.

## nv-say-routine · What does a routine said on the workspace page become?
- default: A manager job on the workspace (an interval, not a clock time), on after two clicks; “when a pull request…” goes to the workspace chat
- options: A manager job | A project automation when it runs tasks, a job otherwise | Always ask the manager to set it up
- scenario: declare-routine
- from: cez/nv-workspace-page
- status: decided
Jobs run every N minutes, so “every night” is every 24 hours from now. Event routines need an automation, which the manager can propose for approval.

## nv-say-ask · Where does a question typed on the workspace page go?
- default: To the workspace’s manager chat; its reply shows in place under the line, with a link to continue in the chat
- options: The workspace chat, reply shown in place | A short-lived thread on the page only | The goal it is about, when one matches
- scenario: ws-brief
- from: cez/nv-workspace-page
- status: decided
Rules (“always…”, “never…”) and “add the X repository” go the same way, since the manager handles setup.

## nv-say-task-project · Where does a one-off task said on the workspace page run?
- default: The project its text names, else the workspace’s first; Adjust picks another; filed under a “Quick tasks” goal (since #2961: a small goal of its own)
- options: Named, else the first | Always ask which project | The project of the last task you started here
- scenario: ws-brief
- from: cez/nv-workspace-page
- status: decided
It runs the built-in `quick-task` workflow and ends at review, as every task does.

## nv-new-goal-kickoff · Does a new goal start work on its own?
- default: Its first message is what you said, kept in the goal’s chat; work starts once goal turns exist
- options: Kept until goal turns exist | Also ask the workspace manager to plan it now | Wait for you to write in the goal
- scenario: declare-goal
- from: cez/nv-workspace-page
- status: decided
The prototype says the goal’s manager plans the first step. The data layer stores goal messages without a model turn (its question 4), so nothing runs unattended yet.

## nv-ws-chips · Which settings chips does the workspace page show?
- default: Projects, Agent, Merges, Notify, Routines (when any are on) and All settings
- options: These | The prototype’s Projects, Agent, Merges, Rules, Workflows, Routines | Only All settings
- scenario: ws-brief
- from: cez/nv-workspace-page
- status: decided
Rules and workflow counts have no data yet; the chips open the workspace settings page at `#projects`, `#agent`, `#merges` and `#notify`, which F5 builds.

## nv-setup-managers · What does an existing manager become on the first visit?
- default: Its own workspace, unchanged (same projects, rules, agent, memory and chat); goals are suggested inside it
- options: Its own workspace | A recurring goal in the smallest workspace that sees its projects (prototype `ob-managers`)
- scenario: ob-managers
- from: cez/nv-first-run (F7)
- status: decided
The build brief and the data layer make a manager the workspace; the prototype folds managers into goals of one “All projects” workspace. Folding would move memory and chat, which undo could not cleanly reverse.

## nv-setup-no-manager · Without any manager, where does existing work go?
- default: Set it up creates one workspace, “All projects”, on every project, and the suggested goals land in it
- options: One “All projects” workspace | One workspace per project | Nothing until the user starts one
- scenario: ob-tasks
- from: cez/nv-first-run (F7)
- status: decided
As the prototype's `obAccept`. Undo removes the goals it made but keeps the workspace (a manager is never deleted unattended).

## nv-setup-grouping · How are open tasks grouped into suggested goals?
- default: In order: the chat request a manager-started task followed, a shared tag, one pull request, a shared significant title word; the rest in “Finish open work”
- options: That heuristic | One “Finish open work” goal (prototype) | Ask a model to name groups
- scenario: ob-tasks
- from: cez/nv-first-run (F7)
- status: decided
Deterministic and free: no model call on a first visit. Open means queued, running or waiting on you, plus failed or closed after inactivity in the last 14 days.

## nv-setup-earlier-work · Do finished tasks become an “Earlier work” goal?
- default: No: finished tasks stay in Tasks and in Classic, unlinked
- options: Leave them unlinked | A done goal “Earlier work” holding them (prototype)
- scenario: ob-tasks
- from: cez/nv-first-run (F7)
- status: decided
A goal holds at most 2,000 task links, and hundreds of links would add nothing the Tasks page does not already show.

## nv-setup-routines · Does every routine get a recurring goal?
- default: Only when its name or prompt matches a known kind (tests, reviews, dependencies, releases, triage, docs); the rest stay with the workspace
- options: Matching kinds only | Every routine gets a goal (prototype `ob-auto`) | None, all stay with the workspace
- scenario: ob-auto
- from: cez/nv-first-run (F7)
- status: decided
Routines are linked, never edited: they keep their schedule, enabled state and history. An automation seen by several workspaces goes to the smallest one.

## nv-setup-undo · Where does the user undo the setup?
- default: More › First-visit setup (`/w/setup`): Undo removes only the goals setup made, and shows the review again
- options: There | Workspace settings | Nowhere after the first day
- scenario: ob-tasks
- from: cez/nv-first-run (F7)
- status: decided
Goals the user made later, and links the user changed by hand inside a setup goal, go with that goal on undo.

## nv-first-run-goal-landing · Where does Start land on the first run?
- default: The new goal's page, on its own chat, after a short "Your workspace is ready" summary (prototype)
- options: The workspace page | The new goal's page (prototype)
- scenario: first-ready
- from: cez/nv-first-run (F7)
- status: decided
Decided 1 Dec: follow the prototype. The summary also offers "Open the workspace".

## nv-first-run-steps · Does the first run show a step rail and a GitHub step?
- default: Yes: Agent · GitHub · First goal, with Back and the done steps clickable; GitHub is skippable, and a signed-in agent or GitHub shows as done
- options: Agent · GitHub · First goal | Agent · Goal (prototype) | No rail when the agent is already signed in (prototype first-ready)
- scenario: first
- from: cez/nv-first-run (F7)
- status: decided
The prototype has no GitHub step and shows its rail only when sign-in is needed. The step lives in the URL (`?step=`), so the browser's Back works too.

## nv-first-run-branch · What does the branch picked on the first run change?
- default: It is saved on the workspace (`projectBranches`) and shown; tasks still start from the project's configured base branch until the manager engine reads it
- options: Save only, for now | Start the workspace's tasks from it | Set the project's base branch (Classic sees it too)
- scenario: first-ready
- from: cez/nv-first-run (F7)
- status: decided
No run input takes a start branch yet, and changing the project's own base would change Classic.

## nv-first-run-agent · What does the agent picked on the first run set?
- default: The workspace's own agent and the agent its tasks run on (`runner`, `taskRunner`, `agentProfile`)
- options: Both | The workspace's agent only
- scenario: first-ready
- from: cez/nv-first-run (F7)
- status: decided
"Add an account…" opens Classic's add-account dialog in place; "Manage agents…" goes back to the Agent step.

## nv-first-run-found-repos · Which repositories does the first run offer?
- default: Registered projects first, then "Found on this computer" (Classic's repo suggestions: agent CLI history and the browse root), four at a time, one click to add
- options: Registered and found | Registered only (prototype)
- scenario: first-ready
- from: cez/nv-first-run (F7)
- status: decided
Add project keeps the user in the flow: folder, GitHub clone and new project tick the new project instead of opening it.

## nv-setup-layout · How much does the first-visit review show at once?
- default: The prototype's compact lines: one per workspace, one for automations and jobs, one for task history; goals and their tasks open under Adjust
- options: Compact lines (prototype) | Every suggested goal as its own line
- scenario: ob-auto
- from: cez/nv-first-run (F7)
- status: decided
Applying shows a "Set up from what was here" summary, then opens the first workspace.

## nv-routines-shared-project · Which workspace lists an automation of a project several workspaces share?
- default: The routines read model lists it in every workspace connected to the project; first-visit setup links it only in the smallest one
- options: Every connected workspace | Only the workspace named by its report (`report.managerId`) | Only the smallest workspace
- scenario: maint-routines
- from: cez/nv-first-run (F7 fixtures)
- status: decided
Seen with the fixtures: `review-prs` shows in both Delivery and Reviews.

## sort-threshold · What does AI do with a task it isn’t sure about?
- decision: Its best goal, with nothing shown about it being unsure
- default: Its best goal
- options: Its best goal | Leaves it without a goal | Asks about each one
- scenario: prep
- from: prototype (2 Dec)
- status: decided
Wrong guesses scatter work; tasks without a goal get hints on the workspace page later.

## routines-unlinked-groups · How does the Routines page group routines that serve no goal?
- default: One line per project for automations, one “The workspace itself” line for manager jobs
- options: One line per project for automations, one “The workspace itself” line for manager jobs | All of them under “The workspace itself”
- scenario: maint-routines
- from: cez/nv-routines
- status: open
Existing routines have no goal yet, so one workspace line would hold all of them; a line per project keeps the page readable until they are linked from each routine’s “Serves”.

## routine-run-now-job · Can a manager job be run by hand?
- default: No Run now for manager jobs; only scheduled automations have it
- options: No Run now for manager jobs; only scheduled automations have it | Add a run-job-now route
- scenario: maint-routines
- from: cez/nv-routines
- status: open
There is no route that runs one job now. Asking the manager in its chat does the same thing today.

## routine-ask-schedule · Can “ask the manager” run at a time of day?
- default: No, manager jobs repeat every N minutes; a time of day needs “run a workflow”
- options: No, manager jobs repeat every N minutes; a time of day needs “run a workflow” | Add daily and weekday times to manager jobs
- scenario: declare-routine
- from: cez/nv-routines
- status: open
Manager jobs store only `everyMinutes`. The prototype’s “Every weekday at 08:30 → ask the manager” needs a schedule on jobs.

## routine-event-editor · Where is a routine on a GitHub event set up?
- default: In the automation editor of its project, linked from the routine sentence
- options: In the automation editor of its project, linked from the routine sentence | In the routine sentence, with event chips
- scenario: declare-routine
- from: cez/nv-routines
- status: open
The new sentence editor covers schedules. Events need filters (author, labels) that the automation editor already handles.

## routine-merge · What does “Merge into one” do?
- default: Keeps the busiest routine as it is and pauses the others, which keep their history
- options: Keeps the busiest routine as it is and pauses the others, which keep their history | Creates one new routine and deletes the others
- scenario: rt-overlap
- from: cez/nv-routines
- status: open
Pausing can be undone and loses nothing. Overlaps are found by the same workflow on a timer, or the same GitHub events; “Keep them apart” is remembered in this browser only.

## routine-new-report · Where do reports of a new automation routine go?
- default: The workspace chat, linked to this workspace’s manager; “only on failure” by default
- options: The workspace chat, linked to this workspace’s manager; “only on failure” by default | After every run by default
- scenario: declare-routine
- from: cez/nv-routines
- status: open
A routine added for a goal is linked to that goal at once, so its reports belong to the goal once goal chats receive them.

## settings-timed-pause · Does workspace pause support timed durations ("for an hour", "until tomorrow")?
- default: Pause until resumed (`active: false`), reusing the existing manager deactivation toggle
- options: Pause until resumed | Add a `pausedUntil` wake timer on managers
- scenario: pause
- from: cez/nv-settings-workflows
- status: open
The manager store currently persists `active: boolean`. Reusing it avoids adding a new wake-timer field now; timed pause can layer on top later.

## wf-capabilities-edit · Are workflow capabilities edited as flags or derived from step tools?
- default: Displayed as server-derived badges (Read only, Pushes a branch, Opens pull requests, Posts on GitHub); the editor offers Standard vs Read only (`allowedTools: ['Read', 'Grep', 'Glob', 'LS']`)
- options: Standard vs Read only mapped to step tools | Independent capability flags stored in workflow YAML
- scenario: workflows
- from: cez/nv-settings-workflows
- status: open
Keeps what the UI promises honest with what the runner and `workflows/capabilities.ts` actually enforce.

## wf-v2-graph-edit · How should the new view edit `version: 2` graph workflows?
- default: Show derived steps and capabilities, with "Open in graph editor" as the only edit action
- options: Open in graph editor only | Also offer "Edit as steps" (saves a linear file over the graph)
- scenario: workflows
- from: cez/nv-settings-workflows
- status: open
Saving a step list over a `version: 2` file would drop its graph, so the new view never offers it; every workflow can still be inspected from one place.

## nv-now-placement · Which workspace and goal does a task belong to in Now and Tasks?
- default: A goal's link wins, then a workspace that started or follows it, then the smallest workspace whose projects cover its project (shown under “Started in the classic view”)
- options: Goal link, follow, smallest covering workspace | Only goal links and follows | Every workspace that sees the project
- scenario: classic-same
- from: cez/nv-now-tasks (F6)
- status: open
Read-only placement in the web app (`workspace-index.ts` `placeTasks`); nothing is written to goals until you hand a task over.

## nv-now-unplaced · Do Now and Tasks show work no workspace looks after?
- default: Yes: Tasks lists it under “Not in a workspace”, Now lists its items without a workspace name
- options: Show it | Hide it in the new view (Classic only)
- scenario: tour
- from: cez/nv-now-tasks (F6)
- status: open
Hiding it would make a question or failure from an unconnected project invisible in the new view.

## nv-now-handoff · What does “Hand to another workspace” create?
- default: A new goal in the chosen workspace (title from the task, editable), or an open goal you pick; the task's old goal link is removed; only workspaces that see the task's project are offered
- options: New goal by default | Pick an existing goal first | Ask the target workspace's manager to place it
- scenario: handoff
- from: cez/nv-now-tasks (F6)
- status: open
Offered from a task row's ⋯ on Tasks. The manager-proposed hand-off card (prototype “Hand the fix to Delivery?”) needs a decision kind on the server and is not built.

## nv-now-failing-routine · When does a routine show in Now?
- default: When it is on and its newest run failed; the row opens the workspace's Routines
- options: Newest run failed | Two failures in a row | Any failure this week
- scenario: rt-failing
- from: cez/nv-now-tasks (F6)
- status: open
Not counted in the Now badge (the attention list's count stays the server's).

## nv-now-backup · How does a workspace on a backup account show in Now?
- default: One row per workspace “answers with backup #N”, with its reason and when #1 is back; the ⓘ opens Switch back now and Agent settings
- options: A row in Now | Only in the workspace header
- scenario: limit
- from: cez/nv-now-tasks (F6)
- status: open
Reuses Classic's `ActiveAgentInfo`; not counted in the badge, since nothing is blocked.

## nv-now-palette · What does ⌘K list in the new view?
- default: Now, Tasks and workspaces first; goals, routines and “New goal in …” once you type; tasks as in Classic; settings, New workspace and Switch to Classic. Classic's Views and Projects groups step aside
- options: New-view groups only | New-view groups plus Classic's Views and Projects
- scenario: palette
- from: cez/nv-now-tasks (F6)
- status: open
Pull requests are found through their task (Classic's task search matches `#2318`).

## nv-now-bulk · Do bulk Stop, Archive and Delete work across projects in the new view's Tasks?
- default: Yes: one bulk call per project, Classic's confirmation and result toast; archived tasks are not listed
- options: Across projects | One project at a time
- scenario: manytasks
- from: cez/nv-now-tasks (F6)
- status: open

## wf-home · Where do workflows live?
- default: In each project, listed in workspace settings
- options: In each project, listed in workspace settings | In the workspace only | In each project only
- scenario: workflows
- from: prototype (2 Dec)
- status: decided
A workflow is a file in its project, reviewed like code; built-ins ship with cezar. Workspace settings list every workflow of the workspace’s projects.

## wf-save · What does saving a workflow do?
- default: Writes the file in the project’s main checkout as an uncommitted change
- options: Writes the file in the project’s main checkout as an uncommitted change | Opens a pull request with the change | Commits it to the default branch
- scenario: workflows
- from: prototype (2 Dec)
- status: open
Editing a workflow changes a file the whole project shares; the safe default leaves the commit to you.

## nv-urls · Which URLs does the new view use?
- default: /w for the cross-workspace pages (/w/now, /w/tasks, /w/more), /ws/<workspace> for a workspace, /ws/<workspace>/goals/<goal> for a goal
- options: /w and /ws as built | /w/<workspace>/g/<goal> (map's proposal) | Something else
- scenario: classic
- from: cez/78b662fd (shell)
- status: open
Workspace ids are generated (UUIDs), so one prefix would also work; two keep the cross-workspace pages from ever sharing a namespace with workspace ids.

## nv-view-value · How is the view choice stored?
- default: `view: 'classic' | 'new'` in ~/.cezar/ui-state.json, mirrored in the browser; absent means Classic
- options: Per user on the server (as built) | Per browser only | Per device
- scenario: classic
- from: cez/78b662fd (shell)
- status: open
One answer for every browser and the phone, like appearance. A deep link always opens the view it names; only a bare launch follows the choice.

## nv-try-entry · Where does Classic offer the new view?
- default: A “Try the new view” row under the Projects | Manager switch, in the desktop sidebar and the phone drawer
- options: Sidebar row (as built) | Only in the ⚙ menu | A dismissible banner
- scenario: classic
- from: cez/78b662fd (shell)
- status: open
The folded icon rail has no entry yet. A Settings › View row is planned with the switch's later polish.

## nv-ws-order · In what order are workspaces listed?
- default: The order they were created, inactive ones last
- options: Creation order | Most recent activity first (Manager's order) | Drag to reorder
- scenario: tour
- from: cez/78b662fd (shell)
- status: open
The prototype keeps a fixed order; Manager's most-recent-first list would make rows jump while you work.

## nv-phone-tab · What is the phone's third tab called?
- decision: Decided by the user (item-4beeca). The tab names the place a tap opens, one level up, never the current page: "Workspaces" on the list or a workspace, the workspace's name in a goal, the goal's name (or the workspace's) on a task.
- default: as decided
- options: Name the destination | Name the current place | Always "Workspaces"
- scenario: pnav-tabs
- from: cez/78b662fd (shell)
- status: decided
The bar is To-dos · Tasks · <destination> · + (spec 2026-12-04-phone-bottom-nav, Variant B).

## nv-no-managers · What does the new view do with managers turned off (CEZ_MANAGERS=0)?
- default: The entry is hidden and /w sends you back to Classic
- options: Hide it (as built) | Show it with a notice
- scenario: classic
- from: cez/78b662fd (shell)
- status: open
A workspace is a manager, so there is nothing to show without them.

## nv-bare-phone · Does the phone keep its tab bar during onboarding?
- default: yes: the bare mode drops the desktop sidebar only; the phone keeps Now · Tasks · Manager · More, as the prototype's phoneBar() does on the first run
- options: Keep the tab bar | Hide it until the first goal exists
- scenario: first
- from: cez/78b662fd (shell)
- status: open
F7 hid it on its own branch; the prototype keeps it, so the shell keeps it until you decide.

## nv-sidebar-width · How wide is the new view's sidebar?
- default: Classic's width (264px, resizable, one width shared by both views) instead of the prototype's fixed 268px
- options: Share Classic's width | Fixed 268px for the new view
- scenario: classic
- from: cez/78b662fd (shell)
- status: open
A 4px difference; sharing keeps one remembered width when you switch views.

## nv-sort-scope · How much does the first-visit AI sort cover?
- decision: As the prototype says: open work and work finished in the last 30 days are read, one call per 100 items, then one merge call names and de-duplicates the goals (title match is the fallback); work finished earlier goes, unread, to a done "Earlier work" goal per workspace. Where the prototype is silent, the calmest option: one review for the whole cockpit, a goal lands in the workspace most of its items come from, a pull request with no task is not read (a goal holds tasks and routines only), and the call's usage is booked under the namer model's consumer.
- default: as decided
- options: Keep these defaults | Per-project proposals | Read untasked PRs too
- scenario: existing
- from: cez/new-view-preview (F7 #2605, data layer #2599)
- status: decided
Source: AI-SORTING.md § 1 and the prototype's `sort-list` intro ("The N tasks finished more than a month ago go to Earlier work without being read").

## nv-sort-no-skip · Can the first visit leave existing work without a goal?
- decision: No. The first visit offers only "Propose goals" (with AI) and "Sort them myself"; the review offers Apply and Start over. "Leave them as they are" is gone: users could not tell where unsorted work would show up, and the prototype files everything (unplaced work in "Other work", work finished more than a month ago in a done "Earlier work"). The review is offered while any task or routine has no goal. A first run that starts a workspace from nothing records `fresh` and is not offered the review; More › First-visit setup can still start it. A `skipped` an earlier preview wrote reads as unset, so that user gets the review again.
- default: as decided
- options: Keep these defaults | Offer "Put everything in one goal for now" (prototype tertiary)
- scenario: existing
- from: cez/new-view-preview (F7 #2605, data layer #2599)
- status: decided
User feedback on the preview (2 Dec).

## nv-idle-period · What period does "Closed after …" name?
- decision: 7 days, as the prototype's decided `idle-close`: a task reads "Closed after 7 days · write to reopen it" once it saw 7 days without activity. The session reap after idleTimeoutMinutes (15 minutes by default) stays invisible: until the 7 days, the task is still waiting on you (spec 2026-11-04 § Revision).
- default: as decided
- options: 7 days, as the prototype | The session's real idle period
- scenario: task-states
- from: cez/new-view-preview (data layer #2599, F2 #2602)
- status: decided
Legacy records (`failed` with `idleClosedAt`) keep their own idle period in the label.

## nv-now-idle · Should Now list a task closed after inactivity as "Needs you"?
- decision: No. A task closed after inactivity is no attention item and no count: idle-close is not news (user, 2 Dec). A question it is parked on still shows. The attention list is shared, so Classic's Now, the badge and phone push follow it; the manager watch does not change.
- default: as decided
- options: Leave it out of Now | Keep it under Needs you
- from: cez/new-view-preview (data layer #2599, F6 #2606)
- status: decided

## nv-handoff-card · How does a goal manager hand a fix to another workspace that can write there (#uc=handoff)?
- default: Not built yet; the user passes work across workspaces from the chat ("Pass it to <workspace>")
- options: A new agent-raised action card through `cez-manager` (approve hands the fix over) | Keep it user-initiated from the chat only
- scenario: handoff
- from: cez/new-view
- status: decided
- decision: Build it as the prototype shows: an agent-raised card that only proposes; offered only for workspaces with write access to the target project (none → said in the goal chat, no card); approval creates a task in the target workspace linked back to the asking goal, shown as handed off until it finishes; one open card per goal and target; the manager cannot approve its own card or hand off what its workspace can already write
The chat covers user-started passes. A manager-raised card is a new action type the agent proposes, with its own approval and safety rules, so it waits for a product decision.

## nv-routine-project-move · What happens to a routine's history when its project chip is changed?
- default: The automation is re-created in the new project (same name, schedule, workflow, prompt, on/off, report mode and goal) and the old one is deleted; its past runs stay in the old project
- options: Re-create in the new project; past runs stay behind | Move the run history along | Refuse project changes on an existing routine
- scenario: rt-changelog
- from: cez/new-view
- status: decided
Automations are stored per project, so a move is a re-create. History is still reachable from the old project's tasks; moving it would mean rewriting another project's run store.

## nv-pr-ended · Does a merged or closed PR settle its task's stale question?
- decision: Yes. Once a GitHub read sees the task's own PR merged or closed, the run is stamped (`prEnded`) and a wait that began before that reads Done everywhere (Classic and the new view): no Asked chip, no Answer, no Waiting on you, no count. The task's open questions asked before it expire ("PR #N merged"). A question asked after the merge still waits on you. A closed (not merged) PR counts the same as merged.
- default: as decided
- options: Merged and closed both settle it | Only merged settles it; closed keeps the wait
- scenario: task-states
- from: cez/new-view (task 36e5ee88)
- status: open
User report: goal "Shepherd telemetry PRs into the merge queue" listed four merged PRs as Waiting on you · 49d.

## nv-rail-done · Where do a goal's merged PRs go in the task rail?
- decision: A Done section under Code changes and Other tasks: merged or closed PRs and finished tasks, newest first (the last three when the goal has many; See all tasks has the rest). Code changes keeps only PRs still in play (live, waiting on you or failed). The prototype's rail has no Done section.
- default: as decided
- options: Done section | Keep finished PRs under Code changes, sorted last
- scenario: rail-select
- from: cez/new-view (task 36e5ee88)
- status: open

## nv-chat-card-menu · Should chat cards (task, PR, question cards) get a row menu?
- default: No. Phone long-press opens a menu only on rows that have a desktop menu: sidebar workspaces and goals, phone workspace and goal rows, Tasks tab rows, routine rows, goal rail task and PR rows. Chat cards have no desktop menu, so a hold on them does nothing.
- options: No menu on chat cards | Give task and PR cards the rail task's menu (open, merge question, pull request)
- from: cez/new-view (task 7f7fe77c)
- status: open
User report: "In phone version context menu is not working". Cards were named in the request, but there was no existing menu to reuse, and the brief said not to build a second one.

## nv-goal-pr · Which PR is the goal PR when a checklist has several merge-gate PRs?
- decision: The merge-gate PR most checklist items' dispatched work flows into (stacked PRs that base on another candidate are excluded). A tie means there is no goal PR, so those items keep the merge-into-main rule. Legacy `fixedIn` stamps without `goalPr` still read "done, work landed".
- default: as decided
- options: The PR most items flow into; a tie has none | Always the lead task's PR | Always the first merge-gate row
- from: cez/new-view (task eb8e214b, item-d346a7)
- status: decided
A goal shipped as one PR ticks linked items "done, in goal PR" once their work is on that PR's pushed head. Review and merge gates never tick from this.

## nv-review-not-posted · What does Don't post on a routine review card do to its checklist item?
- decision: Decided by the user. When the verdict was approve or no changes, the PR item closes with "Reviewed, nothing to post". When it was request changes or comment, the item stays open with "Not posted, still needs a decision". A card with no state reads its "(recommended)" option. With no verdict, the item stays open.
- default: as decided
- options: Close on approve or no changes, else keep open | Always close | Never close
- from: cez/new-view (task 9a5f3e62)
- status: decided
Settled means a discarded receipt, on the goal chat card or the task's own card, or an older card's "Post items: none" with no state and no body. An unposted review whose PR has since ended leaves the list as before.

## nv-routine-stale-rows · When does a routine goal's checklist row stop waiting on you, and what does it say?
- decision: A row ticks itself once its review is posted, its PR is approved, merged or closed, or its card is answered, skipped or replaced. A routine's declared action also ticks when its PR ends, when a chat reply resolves its key (`CEZ:ROUTINE-FOLLOW-UP` resolved, read from goal-chat turns too) or when its own card is answered "Leave it" / "None for now" on the question that names its PR. A parked task whose card was answered after the park began no longer shows a reply row.
- default: as decided
- options: Tick on every settled signal | Tick only on a posted review | Leave stale rows for the user to tick
- from: cez/new-view (task 70170be4, item-226b11)
- status: decided
A waiting row names the ask ("Post your review of PR 22945", "Reply to the task on PR 23331", or the card's own question) and opens that card; a row with no open card never reads "Awaiting you". Rows are derived on every read, so an existing goal's stale rows clear on the next load with no migration. A routine goal's checklist starts with one line: "2 things need you: post #22426, post #23713" or "Nothing needs you", counting the rows the To-dos bold rule marks, so the line, the bold rows and the "N left" header agree (a routine's declared action with no other owner counts as yours).

## nv-chat-new-message · How does a chat show a message that arrived while you were scrolled up?
- default: The chat stays put. The navigator's Latest reads "New message" or "N new messages" in violet; on the phone it shows ↓ with the count.
- options: Latest becomes "New message" | A separate "New messages" pill | Only a dot on ↓
- from: cez/new-view (task 12709acb)
- status: open
The prototype has no new-message state for the navigator, so this follows the task page's Latest control.

## nv-home-undo-after-send · Does the home's answer card offer Undo after work has started?
- default: No. Undo exists only in the 4-second window before the request is sent; the answer card offers Open, Move (to another goal) and Back to suggestions.
- options: Keep pre-send Undo only | Add Undo that cancels the started task and unlinks it
- from: cez/new-view (workspace home V1, tasks 0e80b566 and 36a78187)
- status: open
The V1 prototype shows Undo on the routed card, but there is no cancel-after-start path yet.

## nv-home-predictions-coverage · Which predicted shortcuts need server data?
- default: Built from client data only: failing CI, requested changes, goals with open items and recent activity, follow-ups after a landing, repeated requests, recently used goals.
- options: Keep client-only | Add a server read for PRs behind main or conflicting, and for new PRs without a review task
- from: cez/new-view (task 36a78187)
- status: open
"Merge main into PR N" and "Review PR N" need PR mergeability and an open-PR list the cockpit does not cache today.

## nv-do-something · The global composer's name and look
- decision: "Do something" (was "Say something"): the sidebar button, the desktop modal title, the phone + and sheet. A primary-colour button (the main-action accent), with more room below it before Search everything; the C shortcut stays.
- default: Do something
- options: Do something
- from: you (10 Dec)
- status: decided

## nv-routine-next-steps · What tells you what a routine goal still needs, and when are you notified?
- default: One rule (`routineItemNeedsYou`, in the contract) marks the rows that wait on you; the checklist line, For you, the sidebar's bold goal (`attention.routineSteps`) and the system notification all read it. A declared "decide on PR N" also ticks once PR N's review row is done (posted, skipped, approved or ended), a pin-less assess run's own posted review counts, a manager-added item ticks with the routine row its reply started, and a failed review post becomes "Posting your review of PR N failed: check it on GitHub, then retry or dismiss". For you drops a parked routine task's Reply card when the goal's rows speak for it. A new step raises one OS notification (goal title, step title), deduped per row id in `goals/<goalId>/notified-steps.json`; the first read records the existing backlog silently. Nothing left reads "All caught up · next run tomorrow at 09:00".
- options: As described | Notify the existing backlog once too | No OS notification for routine steps
- from: cez/new-view (task c5ad6692, item-e188be)
- status: open
A failed post marked "ambiguous" may have reached GitHub anyway (the real goal's did); the row says to check it rather than guessing.
