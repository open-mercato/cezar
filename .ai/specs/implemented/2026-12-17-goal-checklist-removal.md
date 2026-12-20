# Goal checklist removal

Date: 2026-12-17. Status: implemented in #2924. Source: the checklist-removal audit (§2 server, contract, CLI; §3 R1–R7; §4 migration).

A goal no longer keeps a checklist. Its branches (the tasks it links, with their PR state) are the list, and
the goal chat steers them. Routine steps (`routineItems`) stay: they are a routine's own rows, not the checklist.

## What replaced what

| Removed | Replaced by |
| --- | --- |
| Checklist items, ticks, ranks, removal flow, auto-tick on landing | The goal's `taskRefs`; a task's landing is `landed` on its task entry |
| `fromMessageId` on an item | `taskRefs[].fromMessageIds` (R1), stamped by the engine for every task a goal chat turn starts or follows: the turn's user message ids, merged, deduped, at most 20. Reads without stored ids fall back to the chat: a reply's `startedTasks` belong to the last user message before it. Dispatched children (`leadRunId`) get none |
| Item `tryIt` / `tryVerdict` | `taskRefs[].tryIt` / `tryVerdict`, set by `cez manager goal task try` and the task try-verdict route |
| Checklist guidance in the manager prompt | Three lines: one task per independent problem; a fix lives on one branch; answer under the user's message with what started. The goal context lists branches (needs you first, then newest activity) and "take their newest request first; when two requests compete, ask which comes first" |
| `--goal-item`, `Goal-Item:` trailer, `CHECKLIST_FIXER_REQUIRED` | Nothing: a dispatched child shows as a branch under its lead |
| Completion note "N items still open" | `openBranches`; the completion proposal's evidence gains "Merged pull requests: …" from the goal's own tasks |
| Merges homed through `fixedIn.goalPr` | Merges home through `action.goalId` and the goal's `taskRefs` PRs |

## Migration (§4)

Once per goal, lazily on the first read after upgrade (`GoalsStore.list`), guarded by `checklistCarriedAt` and, since a repair pass dropped the links the first carry-over added for non-goal tasks, `checklistCarryRepairedAt` (a goal that still holds items runs again until both are set):

- an item with a task adds that task to `taskRefs` when missing, its `fromMessageId` joins `fromMessageIds`, and
  its `tryIt`/`tryVerdict` move to that ref unless the ref has its own;
- open items with no task become one quiet notice in the goal chat ("Carried over from the old checklist, not
  started yet:" and the titles). No model turn, no notification.

It is additive and idempotent: the notice has a fixed id, and the old `checklist`, `checklistOrder` and
`routineChecklistHistory` stay on disk and still parse, so a downgrade reads them. A failure (a read-only
home) is warned once and never reaches the caller.

## Shims for one release

- Every old item route stays chained and answers `410 {error: "goal checklists were removed; branches replace them"}`;
  so does `POST /runs/:id/cancel` with `onlyRun`.
- `cez manager goal item …` prints "removed: the goal's branches are the list (goal tasks)" and exits 1;
  `cez task items` / `item link` print a removed message and exit 1; `cez task create --goal-item` is accepted and
  ignored with a stderr warning.
- `PATCH` goal ignores `checklist`; `done` accepts and ignores `openChecklistItems`.

New: `cez manager goal tasks`, `cez manager goal task try`, `POST …/goals/:goalId/tasks/:projectId/:runId/try` and
`…/try-verdict`. See BACKWARD_COMPATIBILITY.md §1 and §2.
