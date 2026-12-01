# New view: PR stack

## Run the preview

The lead task's worktree (`.ai/cezar/worktrees/78b662fd-…`) is always checked out on `cez/new-view-preview`: the latest
merged stack. From its root:

```bash
git pull --ff-only          # the lead keeps this branch current
npm ci                      # first time, and when package-lock.json changes
```

Then one of:

- **Sample data, safe next to your running cezar** (mock agents, a throwaway home):
  `CEZ_DRY_RUN=1 CEZ_HOME=/tmp/cezar-preview-home npm run dev`
  Workspaces are managers: create one from the new view's `+` by Workspaces (or `/manager/new`).
- **Your own workspaces and tasks:** quit the cezar cockpit you normally run first (both would use `~/.cezar`), then
  `npm run dev`.

`npm run dev` prints the API port and opens Vite at http://localhost:5173. In Classic click **Try the new view** (under
Projects | Manager, or the ✦ icon on the folded rail), or open http://localhost:5173/w. **New view · preview** ›
**Back to Classic** returns; on a phone width, More › Switch to Classic view.

Authoritative over IMPLEMENTATION-MAP.md's proposed stack. Each PR is based on the branch below it.
`cez/new-view-preview` is the top of the stack plus anything not stacked yet (the prototype spec, #2596); its draft PR is
for running everything together and is never merged. When a lower branch moves, the branches above are rebased and
force-pushed with `--force-with-lease`.

Shape (each arrow is a PR's base): `main` ← #2599 data layer ← #2597 shell ← #2602 F2 task states ← #2600 F1 goal ←
#2604 F3 workspace page ← #2605 F7 first run ← #2609 F8 phone. #2601 F4 routines (← #2608 F5 settings and workflows) and #2606 F6
Now/Tasks also sit on F2. The main chain is GitHub native stack #2607; F4, F5 and F6 are linked by base only (a PR can
be in one native stack, and the stack must be linear).

| # | PR | Branch | Base | Task | Covers | Status |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | #2599 | `cez/9cf88e49` | `main` | cezar/9cf88e49 | Data layer: goals, goal memory and settings, routines read model, one task-state rule, API + typed client | Draft, done |
| 2 | #2597 | `cez/78b662fd` | `cez/9cf88e49` | cezar/78b662fd | Shell: Classic/new view switch, `/w` and `/ws/:id/…`, sidebar, page frame, phone tab bar, preview pill, rail entry | Draft |
| F2 | #2602 | `cez/nv-task-states` | `cez/78b662fd` | cezar/5ae86e59 | One task-state dot and legend (contract `deriveTaskState`), new view and Classic; `/w/tasks` tab | Draft |
| F1 | #2600 | `cez/nv-goal` | `cez/nv-task-states` | cezar/826c7961 | Goal page: chat, reply box, task panel (F2 dot), goal memory, Done goals | Draft |
| F3 | #2604 | `cez/nv-workspace-page` | `cez/nv-goal` | cezar/26640d60 | Workspace page (Brief), say line, New goal page, settings chips | Draft |
| F4 | #2601 | `cez/nv-routines` | `cez/nv-task-states` | cezar/07220565 | Routines page, one line per goal; runs use the F2 dot | Draft |
| F5 | #2608 | `cez/nv-settings-workflows` | `cez/nv-routines` | cezar/e1d0bff1 | Workspace and goal settings (sections `#projects`, `#agent`, `#merges`, `#notify`, …), Workflows section and page, Settings › View row | Draft |
| F6 | #2606 | `cez/nv-now-tasks` | `cez/nv-task-states` | cezar/77125546 | Now page; Tasks across workspaces on F2's tab | Draft |
| F7 | #2605 | `cez/nv-first-run` | `cez/nv-workspace-page` | cezar/e9e18f3d | First run (`/w/welcome`), reversible first-visit setup (`/w/setup`), dry-run fixtures | Draft |
| F8 | #2609 | `cez/nv-phone` | `cez/nv-first-run` | cezar/78b662fd | Phone layouts: Manager tab with goals inline, goal top bar, Brief lines and header, More tab | Ready for review |
| — | #2596 | `cez/45579860` | `main` | cezar/45579860 | Prototype and spec (not stacked) | Draft |

The shell's own work happens on `cez/78b662fd` in a separate worktree; this branch only receives merges.

## Seams the feature PRs plug into

- `packages/web/src/routes/new-view/new-view-routes.tsx`: one route element per page; replace the `Coming` placeholder.
- `NewViewPage` (`new-view-shell.tsx`): title, subtitle, leading mark, actions, phone `back`.
- `goals-source.ts`: `useWorkspaceGoals` maps the data layer's `useGoals` for the sidebar; pages use `@/api/goals` directly.
- `paths.ts`: every new-view URL builder.
- Sub-page header (`new-view-shell.tsx`): `useWorkspaceCrumb(workspaceId, 'Routines')` returns `title`, `subtitle` and
  `leading` for `NewViewPage`: the workspace's avatar and name, then "‹ Overview · Routines" (prototype `.whobtn`).
- Sidebar mode (`new-view-shell.tsx`): `useNewViewSidebarMode('bare')` while a page is mounted drops the desktop
  sidebar; the shell draws the lockup and pill top left and `NewViewSidebarFooter` bottom left (prototype
  `.app.nosidebar`). It is also `bare` on its own while there are no workspaces. The phone keeps its tab bar.

## Not stacked yet (preview only)

- `feat(web): show a goal's routines in its task panel` (`goal/goal-routines.tsx`): needs both F1 and F4, which are
  siblings on F2, so it lives here until one sits on the other (or it moves into F5, which is on F4).
- Merge resolutions in `new-view-routes.tsx` (F5 and F6 next to F1, F3 and F7): the branches are siblings, so their
  route lists only meet here. Route order: settings, goal settings, workflows, routines, brief, goal, done, new goal.

## Merge notes (post-review restack)

- After all ten reviews approved, every PR was rebased bottom up onto its parent's head, data layer `72cf87e89`:
  shell `a0d82e2a5`, F2 `94fa1a6bf`, F1 `2862c32aa`, F4 `5e1ba3712`, F6 `f5e264a94`, F3 `ce286d1e0`, F5 `401e6a0a9`,
  F7 `2e3704293`, F8 `b27271afb`. After the re-reviews: F1 `6cbeb2c66`, F6 `5e3a0d339`, F3 `8b58f3111`,
  F7 `fcb31e7fb`, F8 `b5fadef20`. Every review fix commit kept (checked per branch by subject).
- Added during the restack: F1 drops the dot's removed `tooltip` prop; F6 keeps F2's Tasks-tab load error and moves
  F2's Tasks-tab test onto its tab; F8 keeps F7's review links (New workspace → first run, setup row only when available).
- Preview-only integrations, because the branches are siblings: the goal panel's Routines section (F1 + F4), and
  F5's goal settings popover opened from F1's goal page ⚙, Reopen (`#status`) and a merge proposal's ⚙ (`#merges`).
- `new-view-routes.tsx` in the preview is merged by hand from every branch's version.

## Known gaps

- Goal settings exist twice: F1's goal page opens its own settings dialog (⚙), F5 adds `/ws/:id/goals/:goal/settings`.
  One of them should go.

- F1 goal page: tasks open on their Classic page; a message in a goal's chat gets no reply until goal turns exist
  (`goal-chat-turn`).
- Shell-only questions (`nv-urls`, `nv-view-value`, `nv-try-entry`, `nv-ws-order`, `nv-phone-tab`, `nv-no-managers`)
  live on this branch only, to keep doc commits off the shell's base.
- Open questions use the `## <id> · <question>` format only (`sync_questions.py` skips anything else).
