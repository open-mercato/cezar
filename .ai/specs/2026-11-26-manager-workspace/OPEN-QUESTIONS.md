# Open questions: manager workspace

Each question names the default being built, so work never waits for an answer. The prototype shows them in its
**Open questions** panel (Concepts line, or Questions in the PROTO bar), where the user picks or writes an answer;
answers stay in the browser and are exported as text.

Build tasks: add a question here on your branch when you choose something the prototype or the spec does not settle.
`src/sync_questions.py` merges new ids from `cez/new-view-preview` and the branches in its `STACK.md`.

Format (keep it; the build parses it):

```
## <id> · <the question>
- default: <what is being built now>
- options: <option> | <option> | …
- scenario: <prototype scenario id it affects>
- from: <who asked: prototype, or a branch>
- status: open | decided
<one or two lines of context>
```

## ws-page · Should the workspace page be the Brief?
- default: Brief
- options: Brief | Launcher | Something else
- scenario: ws-brief
- from: prototype (2 Dec)
- status: decided
Picked by default on 2 Dec: two lines (what changed, what needs you), one line to say what you want, settings chips. The Launcher was removed.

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

## seen-at · What counts as “since you last looked”?
- default: Only Mark as seen moves it
- options: Only Mark as seen moves it | Opening the workspace page moves it | Both
- scenario: ws-brief
- from: prototype (2 Dec)
- status: open
Opening the page also marking things as seen is less work, but you lose the list the moment you glance at it.

## quick-tasks · Where does a one-off task said on the workspace page go?
- default: Into a “Quick tasks” goal of the workspace
- options: Into a “Quick tasks” goal of the workspace | A task with no goal | Ask which goal each time
- scenario: ws-brief
- from: prototype (2 Dec)
- status: open
Every task belongs to a goal today; a quiet catch-all goal keeps that rule.

## routine-approval · Does every new routine need a yes before it runs?
- default: Yes, two clicks, for every routine
- options: Yes, two clicks, for every routine | Only routines that run tasks (automations) | No
- scenario: declare-routine
- from: prototype (1 Dec)
- status: open
Turning on an automation is an approval in cezar today; manager jobs are approved in the chat.

## routine-goal-link · How does a routine know the goal it serves?
- default: A goal id on the automation or manager job; reports land in that goal’s chat
- options: A goal id on the automation or manager job; reports land in that goal’s chat | Keep reporting to the manager only
- scenario: maint-routines
- from: prototype (1 Dec)
- status: open
Automations report to a manager today, not a goal. Grouping by goal needs the link stored on both kinds.

## merge-style · How are merges proposed by default?
- default: As a card
- options: As a card | As a chip | Don’t propose
- scenario: merge
- from: prototype (2 Dec)
- status: open
Workspace setting with a per-goal override; every proposal can be dismissed.

## idle-close · When is a task closed for inactivity?
- default: After 7 days with no activity
- options: After 3 days | After 7 days | After 14 days | Never
- scenario: task-states
- from: prototype (2 Dec)
- status: open
Closed after inactivity is not a failure and can be reopened. It is a task status and is separate from `worktreeIdleDays`
(also 7 days), which only reclaims the worktree directory and leaves the status alone.

## waiting-on-you · Which tasks count as waiting on you?
- default: Only when an open question, review or draft names the task
- options: Only when an open question, review or draft names the task | Also when its pull request waits for your review
- scenario: task-states
- from: prototype (2 Dec)
- status: open
Counting every pull request that waits on a review would turn most finished tasks amber.

## default-view · Which view does a new user see first?
- default: Classic, with the new view one click away
- options: Classic, with the new view one click away | The new view, with Classic one click away
- scenario: classic
- from: prototype (2 Dec)
- status: open
The new view is a preview over the same data; nothing moves when you switch.

## run-dest-old · Where do posts older than the goal’s chat go?
- default: The run keeps its result and says where it was posted
- options: The run keeps its result and says where it was posted | Keep the whole chat history and jump to it
- scenario: run-dest
- from: prototype (2 Dec)
- status: open
A routine run links to its post; very old posts may no longer be in the chat that is loaded.

## manager-as-goal · How does an existing manager become a goal?
- default: Shown as a goal when read; the manager record stays as it is
- options: Shown as a goal when read; the manager record stays as it is | Converted once into a stored goal
- scenario: narrow
- from: review of PR #2596
- status: open
The new view promises nothing is migrated away, so a stored conversion would need a migration and a way back to Classic.

## goal-manager-cost · Does each goal get its own manager?
- default: No: a goal id on the workspace's one manager
- options: No: a goal id on the workspace's one manager | Yes, with watch cadence and follow-ups off by default | Yes, with the managers' defaults
- scenario: narrow
- from: review of PR #2596
- status: open
Managers run a 15-minute watch cadence and follow-up turns by default; one per goal multiplies that unattended spend.

## ws-name · What is the new workspace entity called in code and routes?
- default: Workspace in the UI; `spaces` in the API and store
- options: Workspace in the UI; `spaces` in the API and store | Rename it everywhere (for example Area) | Reuse “workspace” and rename the existing config
- scenario: newws
- from: review of PR #2596
- status: open
“Workspace” already names `~/.cezar` config and `/api/v1/workspace/*`; a second meaning invites mistakes.
