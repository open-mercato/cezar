# Prototype sources

The pages one folder up (`manager-goals-desktop.html`, `index.html`, `round-1-overview.html`) are built from these files. Edit here, never the built pages.

- `parts/goals.js`: the prototype (world data, rendering, actions, and the `UC` scenario list).
- `parts/reviews.js`: the Reviews workspace (assisted review); `parts/phone.js`: the phone layout. The build inlines both into goals.js at their markers, so they share one world, state and scenario list.
- `parts/goals.css`, `parts/svg.html`: styles and icons.
- `parts/build_goals.py`: builds the pages; its `USE_CASES` is the scenario list shown in the index.
- `parts/devbar.html` and `parts/design.html`: the PROTO bar and Design mode (pinned comments in localStorage, copied as Markdown). Only deploy builds (`--deploy`) carry them.
- `test/smoke.mjs`: drives scenarios in headless Chrome; `test/csp-run.mjs` runs them under the asset viewer's sandbox.

Run from this folder. Check only the scenarios a change touches; it takes seconds:

    python3 parts/build_goals.py /tmp/proto
    node test/smoke.mjs file:///tmp/proto /tmp/proto-shots manytasks,notify

Check the phone layout with the same flows (narrow viewport, phone page):

    PHONE=1 node test/smoke.mjs file:///tmp/proto /tmp/phone-shots ar-draft,tour

Publish to the task's assets, this spec folder and the static site:

    python3 parts/build_goals.py .. ../site "$CEZ_ARTIFACTS_DIR"

Temporary preview on Cloudflare (static assets only, with the prototype control bar from `parts/devbar.html`). `cf` names the Worker after the folder it deploys, so build into a folder called `cezar-manager-prototype`, outside the repository (cf writes `.cloudflare/` into it), and deploy with a `cf` that is signed in to your Cloudflare account:

    D=/tmp/cfdeploy/cezar-manager-prototype
    python3 parts/build_goals.py --deploy "$D" && (cd "$D" && cf deploy .)
    # prints the preview's workers.dev URL
    cf workers delete cezar-manager-prototype   # removes it when done

`../wrangler.jsonc` describes the same Worker for `wrangler deploy` (assets from `../site`); cf does not read it.

The whole suite (no ids, about 2.5 minutes) and `node test/csp-run.mjs /tmp/proto /tmp/proto-csp` are for closing a round.

## Classic and the manager preview

The manager view is a preview: only a presentation and connection layer over the models cezar already has (tasks, workflows, automations, projects). Nothing is migrated away or deleted; the manager view only adds its own settings (workspaces, goals, managers, jobs that point at automations). Global Settings › View switches back to Classic at any time, and anything made in either view shows up and keeps working in the other. `parts/classic.js` is the Classic stand-in over the same prototype data.

## Jobs

A job is owned by its goal and reads as one sentence (job model, 30 Nov): when → what runs → how it reports → until. What runs is one target: ask the manager (prompt only, a manager saved job underneath) or run a task (project + workflow + optional skill, an automation linked to the goal underneath). Reports go to the goal's chat: every run, only on failure, or silent. Until: the goal is done (default), a date, or N runs. A closed goal pauses its jobs; reopening asks to resume them. `parts/jobs.js` holds the model, the sentence composer (each chip edits inline), runs and the reopen question; `ensureJob` derives the parts from older `how`/`report` strings so Classic and onboarding keep working.


## Round 5 (30 Nov): first run, new goal, workspace overview

`parts/start.js` holds the first run (chat-like box, agent select, one project list with access and branch, workspace named after the repo or its owner), the New goal page, and the workspace overview with its chat as a drawer (recommended), a docked box or a command bar (`WSV`, switch on the overview, stored in localStorage). The sidebar has no Workspace chat item; `+` by Workspaces creates one; the sidebar blends into the background.

## Routines (1 Dec): jobs and automations as one thing

`parts/routines.js`: a routine is a manager job (ask the manager) or an automation (a workflow in a project), grouped under the goal it serves, with week outcomes (`r.week`), run outcomes (`done`, `nothing`, `cancelled`, `failed`, `running`, `queued`) and plain-language reasons, attention flags (`rtAttn`), overlaps with a merge (`m.overlaps`) and approval to turn on. `maintWorld()` builds the maintenance stress case (15 automations from a real instance’s shape, made-up data). One place: the Routines page, one line per goal (the goal digest; the inside-each-goal and day-lanes variants were removed on 2 Dec).

## 2 Dec: the dashboard, Say it, merge proposals, one chip per screen

The workspace dashboard (`start.js`) starts with a box to declare a goal or a routine and shows goals as a list or a board. `WSV = 'say'` (“Say it”) makes that box the workspace conversation too: `sayKind` reads the text as goal, routine, task or question, `intentCard` previews it in the thread. Merge proposals follow `mergeStyle` (workspace, then goal: card, chip or off) and can be dismissed. The scenario panel follows `parts/scenarios.json`: one chip per distinct screen; folded scenarios keep their ids for deep links and tests.

## 2 Dec, round 3: workspace page, task states, workflows, run destinations

`start.js`: the workspace page is the Brief (changes since you looked, needs you, one line to say what you want, settings chips; the Launcher was removed on 3 Dec); the say line routes chat-like text to `wsHandle` and creation to a preview card. `goals.js`: `taskState`/`TSTATES` is the one rule for task dots, with a legend drawer (`legend:x`). `workflows.js`: workflows per project (`W.wfs`), opened from routines, tasks and settings, editable. `jobs.js` `runDest`: where each run's result went. The view switch is a visible pill in the sidebar (and a card in Classic); Tools left the More menu.

## Open questions and the build (3 Dec)

`../OPEN-QUESTIONS.md` lists every choice made by default; the prototype shows them in the **Open questions** panel (Concepts line, or Questions in the PROTO bar). Answers stay in the browser (`cezar-proto-answers`) and are copied out as text. Build tasks add questions on their branches; `python3 sync_questions.py` merges new ids from `cez/new-view-preview` and the branches in its `STACK.md`, then rebuild. `../IMPLEMENTATION-MAP.md` maps each screen to the cockpit code it reuses. When a build task makes a different choice, update the prototype to match or add a question, then redeploy.

## 3 Dec: variants side by side, merge as one question, rules that fit

Every design with variants has a small **Variants** bar (`vbar` in `sorting.js`) that flips them in place on the same data; `variants.html` links each variant on desktop and phone. A merge proposal is always the inline `mergeInline` question (no setting), with `mergeMini` next to the PR's code-change row. Rules are removable, with workspace-specific suggestions (`ruleSugs`) and a cap. Every page shows its build time (`BUILD_ISO`, in the reader's local time).

## 3 Dec (later): every question in the chat, everything sorted into a goal

`decCard` renders every open question and approval in the chat stream; `responseArea` is the composer in a chat and a compact box only off the chat. `m.proposeMerges` (workspace setting) turns merge questions off. The migration sort assigns every item to a goal (`Other work` as the catch-all; no-AI starts from a guess by project) and marks unsure items “not sure”. Design questions (`type: design` in OPEN-QUESTIONS.md) show first in the Open questions panel; their answers go into Design mode’s “Copy as Markdown” under Decisions.

## 3 Dec (late): fewer questions, workflows, routine row actions

At most four open questions; everything else is on one collapsed **Decided** line in the panel. Workflows has four
variants (`wf-everywhere` recommended, `wf-personal`, `wf-save-pr`, `wf-settings-only`). Routine rows offer Open failed
run and Rerun when the last run failed (`rt-row-acts`). Closed after 7 days is quiet and reopens when you write
(`task-reopen`).

## 3 Dec (night): the chat page redesigned, three decisions in

The workspace chat page has one job: get work moving. Variants `wc-route` (recommended: the reply box says where it
goes), `wc-say` and `wc-find`. Hints sit under the say line only; workflows stay in workspace settings only; pull request
chips are plain and a merge is only the Propose merge question in the chat (`merge-link`).

## 3 Dec (late night): reply line back, the chat page from journeys

Questions and approvals are merged into the reply line again (the approved design), every kind, with a quiet marker in
the stream; split-chip and split-inline are gone. The workspace chat page was redesigned from ten journeys
(`../WORKSPACE-CHAT.md`): `wc-chat` (recommended) and `wc-list`, plus one scenario per journey (`wcj-*`). Bare pull
request numbers in text render as PR chips. Read only is one workspace setting; no question offers it.

## 3 Dec (night): background move to the new view, PR rows, What's left

Existing users prepare the new view from Classic (`prep`, `prep-fail`): a panel with the account, Start and live progress;
a banner offers Switch, which applies the grouping as is and files finished goals and quiet workspaces (`prep-tidy`).
Rename, merge and move live on the goal page (`goal-edit`). A goal's code changes are one row per pull request
(`pr-group`). Mark goal as done opens What's left (`left-prs`, `left-none`, `left-gap`).
