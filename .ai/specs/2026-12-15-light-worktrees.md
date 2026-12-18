# Light task worktrees for media-heavy repositories

Status: implemented (2026-12-15). Code: `packages/cezar/src/worktree-light.ts`, wired into
`materializeWorktree` (`git-worktree.ts`). Opt-out: `CEZ_WORKTREE_SKIP_LARGE=0`.

## Problem

A task worktree is a full checkout (spec 006). A repository that commits rendered video, audio
and image sequences pays that per task. Owner's evidence, 2026-12-15, `animations_biz` on an
exFAT disk: 7.9 GB tracked, of which 7.5 GB in 636 files over 1 MB; one worktree took 12 GB on
disk and `git worktree add` (its internal `git reset --hard`) ran ~6 minutes. 37 of the last 40
runs were dispatch children, each with its own tree. Effects:

- a new task waited minutes before its agent started;
- a message to a task whose tree retention had reclaimed waited minutes, because
  `rematerializeReclaimedWorktree` runs before the continuation's `user-message` is written —
  the owner's "five minutes before my message shows up";
- ten retained trees (#483 default) were 120 GB and filled the disk (`ENOSPC` on `runs.json`).

`taskWorkspace: 'in-place'` does not help: it never applies to dispatch, variants or PR heads.

## Shape

`planLightCheckout(repoRoot, ref)` lists the tree (`git ls-tree -r -l`). When blobs of at least
5 MiB add up to at least 1 GiB, the worktree is added with `--no-checkout`, then: `read-tree
HEAD`, `update-index --skip-worktree` for those paths, `checkout-index --all`, parent folders of
the skipped files created, `update-index --refresh`. The skipped list is written to the
worktree's private git dir (`.git/worktrees/<id>/cezar-skipped-large`). Below the threshold, and
with the opt-out, nothing changes. Any failure falls back to a full checkout (`reset --hard`).

Applies to every materialization: fresh task, dispatch child, reattach of a surviving branch and
retention's rematerialize — they all go through `materializeWorktree`.

## What the full checkout was load-bearing for

| Guarantee | With light worktrees |
| --- | --- |
| The branch tree holds every file | Unchanged: skip-worktree paths stay in the index, so `add -A`, autosave and commits never delete them. |
| A file the agent changes is committed | A skipped file written back is invisible to Git until its bit is cleared. `reviveSkippedFiles` clears it for every skipped path present on disk; called by `autosaveCommit`, both `commitAll`s, `collectChanges`, `worktreeHasUnpreservedWork` and `worktreeRemovalVerdict`. Tests prove the autosave and the removal verdict fail without it. |
| Retention never discards work | Same as above: the removal verdict revives first, so a rewritten skipped file reads as uncommitted and the tree is kept. |
| The agent can read every file in its tree | Not for skipped files. The timeline notes the count and points at the main checkout, where the files are. A task that must have them in its tree: `CEZ_WORKTREE_SKIP_LARGE=0`. |
| Diffs show the task's changes | Unchanged for committed work; uncommitted writes to skipped paths show once revived (Changes tab revives). |

## Restore note

A light checkout still writes every small file: ~15k files in the owner's repo took ~2 minutes
on exFAT, so a Continue on a reclaimed task still waits. `runContinuation` now writes a lifecycle
note (`RESTORING_WORKTREE_NOTE`) before `rematerializeReclaimedWorktree` when the task's tree is
gone, so the thread shows at once that the message is on its way. Test:
`workflows/restore-note.test.ts` (red without the note).

## Not done

- No per-project config key: the threshold is fixed, the opt-out is the env var.
- The agent's system prompt is not told; the timeline note is the only surface.
