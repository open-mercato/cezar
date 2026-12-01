# Implementation map: manager workspace (the new view)

For each prototype screen: what to reuse in the cockpit, what is new, and which stack PR owns it. Paths are from
`origin/main` on 1 Dec 2026; `web/` means `packages/web/src/`, `server/` means `packages/cezar/src/server/`,
`contract/` means `packages/contract/src/`. Scenario ids open in the prototype as `manager-goals-desktop.html#uc=<id>`.

The stack below is a proposal. `STACK.md` on `cez/new-view-preview` is authoritative once it exists; when it differs,
it wins and this file is updated. Choices taken by default are in `OPEN-QUESTIONS.md` (ids in brackets below).

## Ground rules from the repo

- Every new shape is a zod schema in `contract/`, routes are chained into a family builder in `server/server.ts`,
  validated with `server/validators.ts`, under `/api/v1` (AGENTS.md § The HTTP API).
- New user state lives in `~/.cezar` (like managers), never in `.ai/cezar`; zero config, degrade quietly.
- The new view is a presentation layer: tasks, workflows and automations stay where they are (prototype choice
  “Classic and the manager preview”). Nothing is migrated away.

## Proposed stack

| PR | Branch | Owns |
| --- | --- | --- |
| S1 | `cez/nv-shell` | View switch, routes, sidebar (workspaces › goals), preview pill, phone tab wiring |
| S2 | `cez/nv-model` | Workspace and goal model (server store, contract, routes); managers become goals |
| S3 | `cez/nv-goal` | Goal page: chat, reply box (decisions), task panel, done goals, goal memory |
| S4 | `cez/nv-workspace-page` | Workspace page (Brief): changes since you looked, needs you, say line with previews, settings chips |
| S5 | `cez/nv-task-states` | One task-state rule and legend, used everywhere tasks show |
| S6 | `cez/nv-routines` | Routines page: automations and manager jobs as one list grouped by goal, outcomes, flags, merge |
| S7 | `cez/nv-workflows` | Workflow page from routines and tasks, edit and create, settings list |
| S8 | `cez/nv-first-run` | First run (agent, chat-like start, project list with access and branch), onboarding of existing users |
| S9 | `cez/nv-phone` | Phone layouts of the above |

## 1. Shell, view switch and sidebar · S1

Scenarios: `classic`, `tour`, `gsmenu`, `pnav-tabs`.

Reuse
- Router: `web/routes.tsx` (`AppRoutes`, `ProjectScopeRoute`, `ManagersGate`, lazy routes via `lazyRoute`); scoped links
  `web/lib/project-router.tsx`.
- Shell: `web/components/app-shell.tsx` (`AppShell`, `Sidebar`, `SidebarContent`, `SidebarIconRail`, `MobileTopBar`),
  `web/components/app-shell-container.tsx`, `web/components/sidebar-frame.tsx`, `web/components/nav-items.ts`.
- Mode switch to extend: `web/components/mode-switch.tsx` (`ModeSwitch`; mode comes from the URL via
  `useShellManagerMode` in `web/components/app-shell.tsx` and `isManagerPathname` in `web/lib/managers.ts`).
- Footer menu: `web/components/sidebar-status-line.tsx` (`SidebarStatusLine`); drop Tools from it in the new view
  (`web/components/tools-menu.tsx` stays for Classic).
- Version dialog: `web/components/self-update-dialog.tsx`, hooks `useSelfUpdate*` in `web/api/queries.ts`.
- Agents icon target: `web/routes/settings/agents-global-section.tsx`, `web/routes/settings/accounts-section.tsx`.
- Brand: `web/components/brand-mark.tsx` (`BrandLockup`).
- Phone: `web/components/phone-bottom-bar.tsx`, `web/components/tab-quick-actions.tsx` (`useTabQuickActions`,
  `LONG_PRESS_MS = 450`).

New
- A persisted view preference: add `view: 'classic' | 'manager'` to `workspaceUiStateSchema` in `contract/workspace.ts`
  (served by `GET/PUT /api/v1/workspace/ui-state`, hook `useWorkspaceUiState`) [default-view]. Settings › View row in
  `web/routes/settings/registry.tsx` (new global section `view`).
- Routes `/w/:workspaceId` and `/w/:workspaceId/g/:goalId` (workspace-level, not project-scoped), lazy, behind the view.
- Sidebar body for the new view: workspaces with their goals, Done, Routines, `+` by “Workspaces”; preview pill by the logo.
  Problems banner and the backup-account state move out of the header.

## 2. Workspace and goal model · S2

Scenarios: `ob-tasks`, `narrow`, `newws`, `settings`, `goalmemory`.

Reuse
- Managers: `packages/cezar/src/managers/` (`engine.ts` `ManagerEngine`, `store.ts` `ManagerStore` incl. jobs,
  `snapshot.ts`, `questions.ts`, `memory.ts`, `task-reports.ts`, `automation-reports.ts`), routes under
  `/api/v1/workspace/managers` (`server/server.ts` ~l. 9716), contract `contract/managers.ts`.
- Projects registry: `GET/POST/PATCH/DELETE /api/v1/projects`, contract `contract/projects.ts`;
  `web/components/project-switcher.tsx`, `web/routes/settings/projects-section.tsx`.

New
- Store in `~/.cezar` (own file, like agent accounts): workspaces `{id, name, projects[{id, access, branch}], rules,
  agent, mergeStyle, seenAt}` and goals `{id, workspaceId, title, purpose, kind, projects, done, memory, mergeStyle}`.
- A goal runs on a manager: reuse `ManagerEngine` per goal (one manager per goal, or a goal id on the manager) so chat,
  decisions, memory and task follow-ups come for free. Existing managers show as goals in the smallest workspace whose
  projects cover them (prototype `narrow`) [manager-as-goal].
- Cost: managers default to a 15-minute watch cadence and follow-up turns (AGENTS.md, managers, pending ratification),
  so one manager per goal multiplies unattended spend by the number of goals. Prefer a goal id on the workspace's one
  manager; if goals get their own managers, they start with `cronMinutes: 0` and `followUp: false` [goal-manager-cost].
- Contract `contract/workspaces.ts`: `workspaceSchema`, `goalSchema`, inputs; routes `/api/v1/workspace/spaces[/:id]`,
  `/api/v1/workspace/spaces/:id/goals[/:goalId]` (names to settle in S2).
- Tasks need a goal link: optional `goalId` on the run record (`runs.json`, field optional so old files parse;
  `contract/runs.ts`).
- Compatibility: every new route is inventoried in `BACKWARD_COMPATIBILITY.md` §2 and covered by `contract-parity*.test.ts`;
  new run fields (`goalId`, `closedReason`) stay optional. “Workspace” already names `~/.cezar` config and the
  `/api/v1/workspace/*` routes, so the entity's name is open [ws-name].

## 3. Goal page · S3

Scenarios: `merge`, `onebyone`, `design`, `retry`, `signin`, `handoff`, `taskview`, `goalreached`, `goalchat`,
`limit`, `notify`.

Reuse
- Chat and messages: `web/routes/manager/manager-chat.tsx` (`ManagerChatRoute`), `manager-message.tsx`
  (`ManagerMessageRow`), `manager-session-card.tsx` (`SessionCard`), `manager-reference.tsx` (`ForgeReference`,
  `TaskReference`, `InlineReferences`); API `web/api/managers.ts` (`useManagerChat`, `useManagerMessages`,
  `applyManagerEvent` on SSE `manager-*`).
- Decisions in the reply box: `web/routes/manager/manager-approval.tsx` (`ActionCard`, `useDismissStaleMerges`),
  `decision-sources.tsx`; decide via `POST /workspace/managers/:id/actions/:actionId/decision`.
- Merge: `POST /api/v1/p/:projectId/github/prs/:number/merge`, `GET .../merge-state` (`contract/github.ts`);
  PR chips `web/components/reference-chip.tsx`, `web/components/reference-status.tsx`.
- Task panel rows: `web/components/current-tasks.tsx`, `web/lib/task-groups.ts`, `web/lib/task-filters.ts`.
- Memory: `web/routes/manager/manager-memory.tsx`, `GET/PUT/DELETE /workspace/managers/:id/memory[/:key]`.
- Backup account state: `web/routes/settings/accounts-section.tsx`, manager agent chain
  (`packages/cezar/src/managers/agent-chain.ts`).

New
- Goal header (kind, Mark goal as done, ⋯ with kind, autonomy, notify, merges, memory; Tasks toggle).
- Merge proposals as card or chip, with Dismiss and a settings shortcut [merge-style]: a workspace setting with a goal
  override, read by the reply box.
- Task panel: code changes first (your PR stack), other tasks, “See all tasks” as a toggle, Routines section.
- Done goals list (searchable, grouped by when) and the close proposal when a goal looks reached.

## 4. Workspace page (Brief) · S4

Scenarios: `ws-brief`, `declare-goal`, `declare-routine`, `newgoal`, `route`, `addproject`, `empty`.

Reuse
- Needs you: `web/api/attention.ts` (`useAttention`, `GET /workspace/attention`), `web/lib/attention.ts`
  (`deriveAttention`, `isNeedsYouStatus`).
- Changes since you looked: run events from `web/api/global-events.tsx` (`onWorkspaceEvent`) and
  `GET /workspace/runs-index`; “seen” like `useMarkRunSeen` / `POST /runs/:id/read`.
- Workspace chat: the manager chat of the workspace (S2), `web/routes/manager/manager-new.tsx` for creating goals.
- Settings chips open existing sections (`web/routes/settings/*`).

New
- `seenAt` per workspace and the “What changed” list [seen-at].
- The say line: classify text into goal, routine, one-off task or question, show a preview card to confirm or adjust;
  questions and setup go to the workspace manager. One-off tasks land in a “Quick tasks” goal [quick-tasks].
  Classification can start as the prototype’s rules (`src/parts/start.js` `sayRoute`) and move to the manager later.

## 5. Task states · S5

Scenarios: `task-states`, `manytasks`, `reviewtab`.

Reuse
- Statuses: `runStatusSchema` in `contract/runs.ts` (queued, running, waiting, review, done, failed, cancelled).
- Rendering: `web/components/status-dot.tsx` (`StatusDot`), `web/components/status-mark.tsx` (`statusMarkState`),
  `web/lib/run-status.ts`, the `StatusChip` in `web/routes/task-thread/run-header.tsx`.
- All tasks: `web/routes/tasks-overview.tsx`, `web/routes/global-tasks.tsx`, bulk actions `web/routes/tasks-bulk-actions.tsx`.

New
- One `taskState(run, attention)` helper in `web/lib/` returning queued, in progress, waiting on you, done, failed,
  cancelled, closed after inactivity; waiting on CI stays in progress [waiting-on-you]. Map `review` to waiting on you.
- Closed after inactivity needs a reason on the run (`closedReason: 'idle'`, optional) [idle-close].
- A legend (one click from the ⓘ next to Tasks, All tasks, routine runs, phone Tasks). Use it in Classic too.

## 6. Routines · S6

Scenarios: `maint-routines`, `rt-failing`, `rt-overlap`, `declare-routine`, `run-dest`.

Reuse
- Automations: `web/routes/automations/*` (`AutomationsRoute`, `AutomationEditor`, `RowActions` enable/pause,
  `AutomationLog`, `RecentRunsCard`, `LastRunCard`, `ManagerReportCard`), hooks `use-automations.ts`;
  routes `/api/v1/p/:projectId/automations[...]`, `/automation-log`; contract `contract/automations.ts`
  (`AUTOMATION_REPORT_MODES`: post-result, notify-on-failure, none).
- Manager jobs: `ManagerStore` jobs, `managerJobSchema` in `contract/managers.ts`, `DELETE /workspace/managers/:id/jobs/:jobId`;
  enabling an automation through a manager uses the `enable-automation` action.
- Schedulers: `packages/cezar/src/automations/scheduler.ts`, `github-poller.ts`, `stats.ts`.

New
- A workspace-level list that merges automations (from each project) and manager jobs, grouped by the goal they serve
  [routine-goal-link]: needs a goal id on automations and jobs, and reports going to that goal’s chat.
- Outcomes per run (opened, merged, fixed, nothing to do) and plain reasons for cancelled and failed runs; extend the
  automation log receipt with an outcome and a link to what it produced (`run-dest`) [run-dest-old].
- Overlap detection (same workflow and target, or same trigger) and a merge action. Every new routine waits for a yes
  [routine-approval].

## 7. Workflows · S7

Scenarios: `workflows`.

Reuse
- `web/routes/workflow-graph/workflow-graph.tsx` (`WorkflowGraphRoute`) at `/p/:id/workflows/:name`;
  `web/components/agent-task-pickers.tsx` (`WorkflowPicker`); `web/lib/workflow-graph.ts`.
- Routes `GET/POST /api/v1/p/:projectId/workflows`, `DELETE /workflows/:name`, `/workflows/validate`, `/workflows/graph`,
  `/workflows/parse`; contract `contract/workflows.ts`; files `<project>/.ai/cezar/workflows/<slug>.yaml`
  (`packages/cezar/src/workflows/load.ts`, `WORKFLOWS_DIR`); built-ins `workflows/templates.ts`.

New
- A workflow page (steps, what it may do, used by, file) opened from a routine sentence and from the task header,
  editing through the existing save routes [wf-save]. Capabilities (read only, pushes a branch, opens pull requests,
  posts on GitHub) derived from steps and allowed tools; add them to the contract if they are not derivable.
- Workspace settings › Workflows: the workflows of every project in the workspace plus built-ins [wf-home].

## 8. First run and onboarding · S8

Scenarios: `first`, `ob-tasks`, `narrow`.

Reuse
- Agent sign-in: `web/components/agent-setup.tsx`, `agent-setup-sheet.tsx`, `add-account/add-account-dialog.tsx`,
  `server/agent-setup-routes.ts` (`/providers/setup[...]`), contracts `agent-setup.ts`, `agent-profiles.ts`.
- Add project: `web/components/add-project-menu.tsx` and its dialogs.
- Branch: `projectListEntrySchema.branch` in `GET /projects`; `GET /api/v1/p/:projectId/repo` (`contract/repo.ts`).

New
- The chat-like first-run box with the agent select, the project list with Read/Write and branch (HEAD default), and
  the workspace name from the repository or its owner.

## 9. Phone · S9

Scenarios: `pnav-tabs` and the phone side of every scenario above.

Reuse: `web/components/phone-bottom-bar.tsx`, `web/components/tab-quick-actions.tsx`, `MobileTopBar` in
`web/components/app-shell.tsx`.

## Not mapped yet

- Assisted review (`ar-*`) and Notes (`nt-*`) scenarios: they follow existing review and trunk features; map them when
  their stack PRs are planned.
- Classic stays today’s cockpit; only the view switch and the legend touch it.
