# Chat-first task view, header git button, finish default, clickable checklist

Status: approved by the owner on 2026-12-11 (task ee723b7a); partially implemented in #2924. §1 and §3 shipped. §2 shipped on the phone only, as a row of Changes and App cards above the chat; the desktop right panel and the Status card were not built. §4 was dropped: #2924 also removed the goal checklist (`implemented/2026-12-17-goal-checklist-removal.md`). Mockup: `assets/2026-12-11-chat-first-task-view/task-chat-first-view.html` (screenshot `.png` beside it). The mockup uses only the cockpit's own tokens and components (`styles/index.css`, Button, TabsList, TaskStateDot, ReferenceChip). Implementations must do the same.

## Model
- A **goal** is the *why*: its planning chat and checklist. It has no worktree. A **task** is the *how*: one worktree, one branch, at most one PR, and its own chat.
- A goal and a task use the same layout: the chat in the middle and a panel on the right. A goal's panel holds the checklist; a task's panel holds its work (Changes, App).

## Scope: NEW VIEW ONLY
Classic's `/tasks/:id` (routes.tsx → `TaskWorkspaceRoute`) must not change. The new view reaches the task workspace through `GoalTaskView` (`routes/new-view/goal/goal-task-view.tsx`), which both the goal page and `new-view-task-page.tsx` use. New behaviour is gated there (for example a context or prop that only `GoalTaskView` sets). A test must pin that Classic still renders today's tab strip.

## 1. Header git button (task page, new view)
- A split button in the task header that names the **next** git step. Labels come from the existing git toolbar (`routes/task-git/git-toolbar.tsx`, `run-git-step.tsx`): Commit and push → Push → Create PR. "Push and create PR" is one combined step, run as Push followed by Create PR. When a PR exists, show the PR chip (ReferenceChip); a Push button appears only when there are unpushed commits.
- ▾ opens the toolbar's existing alternatives ("More ways to…": Commit, Commit and push, Create draft PR, Create PR).
- Show nothing while the task is running. Reuse the toolbar's policy and actions; do not write a second git policy.

## 2. Chat-first task layout (new view)
- No tab row. The chat (session view) is always visible in the middle.
- A right panel (~300px) holds live **work cards**:
  - **Status**: the task state, with its step.
  - **Changes**: +/−, the top files, commits and whether they are pushed.
  - **App**: preview running/stopped, with Open and Design buttons (Design Mode).
- Clicking a card opens that view (Changes/Commits/Files behind a TabsList switch; App = the Browser view with Design Mode) as a pane **beside** the chat. The chat narrows but stays, and the panel folds into an icon rail (Changes, App, Terminal). Esc or ✕ closes the pane.
- The terminal is a collapsible bottom strip (reuse `terminal-drawer.tsx`).
- Assets and Notes stay reachable from the icon rail.
- Reuse the existing view components (`ViewId` views in `task-workspace`). This is a new arrangement of them, not new copies.

## 3. "When a task finishes" default
- A global setting in Settings → Behaviour, with a per-project override (Project settings), following the pattern of existing resource settings such as `worktreeIdleDays` / `archivedTaskDeleteDays`.
- Values:
  - `stop` (DEFAULT): today's behaviour, unchanged. A workflow's `gate.human` before `github.draft-pr` still asks, and nothing is pushed automatically.
  - `draft-pr`: when a run reaches that gate, skip the question and open a draft PR.
  - `pr`: the same, but a ready PR.
- Workflows without a PR node are unaffected by every value.
- The shape lives in `packages/contract` (zod). Config keys are optional and use `.catch`. No migration needed.
- The manager must not ask "open a PR?" for a task whose effective setting is `draft-pr` or `pr`.
- With the default `stop`, the default path must behave exactly as before; a test pins it.

## 4. Goal checklist: rows open their task (new view)

> Dropped: the goal checklist was removed in the same PR (`implemented/2026-12-17-goal-checklist-removal.md`); a goal's branch rows open their task instead.

- Clicking an item's title opens its task (`goalTaskPath`) instead of only expanding the row. A chevron or secondary control keeps expand/collapse.
- An item without a task shows "Not started" and a **Start task** action. Reuse the gap start flow; for items it cannot start, link to the chat message that raised the item.
- Each row shows small signals: diff size when known, and the PR chip. Each PR is listed once (no duplicate rows for the same PR).
