# Machine-wide caps on active worktrees and heavy runs

Goal item 3 of "cezar is cautious with machine resources" (2026-12-04). fseventsd ran at ~96% CPU
on a Mac with ~17 task worktrees, each with its own install, builds, test output, browsers and
watchers. `maxParallel` alone did not bound that: a waiting or monitoring session holds no
parallel slot (#347) but keeps its tree, servers and watchers, and a check step runs inside a task
that already holds its slot.

## Decisions

- **Two new gates, both workspace-wide** (`~/.cezar/config.json` `resources`), next to
  `maxParallel` rather than folded into it. `maxParallel` governs agent turns (tokens and CPU);
  the new caps govern what lingers on disk and in the file watcher.
- **Active worktree** = a task worktree with a live engine session: running, starting, or parked
  `waiting`/monitoring with its session open. Not counted: finished tasks (their trees are the
  retention sweep's job, `runs/retention.ts`), idle-closed sessions (`idleClosedAt`), in-place
  runs (`worktree: false`), non-git roots, and a parent parked on its own dispatch (exempt as in
  `busySlots`, or a dispatch tree would wait on itself). A run counts from the moment it starts
  starting, not when `prepare` lands, so a burst cannot slip past.
- **`resources.maxActiveWorktrees`**, default **6**, 1–64. `pump()` starts a queued run that would
  add a live worktree only while `semaphore.activeWorktrees() < maxActiveWorktrees`. Resumes into
  a waiting session never pass the gate (that session is already counted). "Start now" goes over
  it, as it goes over `maxParallel`. Exits: a task ends, is cancelled, or its waiting session idles
  out (the idle timeout is on by default) — each goes through `dropActive` → `semaphore.release()`.
- **Heavy run** = a workflow check step (`runCheckStep`). Each takes a slot from
  `workspace/heavy-slots.ts`: lock files `slot-<i>.lock` under `<cezar home>/heavy-slots/`, shared
  by every project and every cezar process on the machine. Stale holders (dead pid, or no
  heartbeat for 10 min) are reclaimed; a waiter runs anyway after 30 min and an unwritable home runs
  unguarded — the gate may slow a task, never wedge it. Cancel aborts the wait.
- **`resources.maxHeavyRuns`**, default **2**, 1–16.
- **Visible on the task**: `queueWaitReason` gains `{ kind: 'worktree-slot', limit }` (a queued
  run; the pump owns it) and `{ kind: 'heavy-slot', limit }` (a running run whose check waits; the
  check owns it). The task list row and the queued placeholder show the label; the thread also
  gets a note when a check starts waiting.

## Not done here

`cez heavy` (agent-run full suites) is not on this branch's base (it lives on
`cez/lean-work-defaults`, per repository). When it lands it should take a slot from
`heavy-slots.ts` too, so agent-run suites and check steps share one machine-wide budget.
