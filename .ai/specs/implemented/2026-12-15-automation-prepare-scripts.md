# Automation prepare scripts

Date: 2026-12-15 · Status: implemented (v1: scheduled automations only)

## Problem

Every automation occurrence starts an agent task, even when there is nothing to do. A nightly
dependency audit that finds nothing still spends a full agent turn finding that out, and an agent
asked to "look at failing CI" first spends tokens fetching and trimming logs that a short script
could prepare.

## Design (variant A, "Pipeline")

A scheduled automation may name a **prepare script**: a shell command that runs before the agent.

```
Schedule → Prepare script → (gate) → Agent task
```

- **Gate.** Exit 0 with stdout = work. Exit 0 with empty stdout (or, with `output: "json"`,
  `null`, `[]` or `{}`) = nothing to do. Non-zero exit, timeout, overflow or invalid JSON = failed.
  No special exit code means "nothing".
- **When the agent starts** (`agentWhen`): `output` (default, "when it prints something"),
  `failure` ("only if it fails"), `always` ("when it prints something or fails"; never on nothing
  to do) and `never` ("script only", prompt may be empty).
- **Hand-over.** `{{script.output}}`, `{{script.exitCode}}`, `{{script.summary}}`,
  `{{script.durationSec}}` and `{{script.json.<path>}}` fill the prompt. Unless the prompt names
  `{{script.output}}`, the output is appended as an untrusted-data block. On failure the block says
  the script failed, with the exit code and the stderr tail.
- **Limits.** Timeout 300 s by default (5–3600). Output capped at 8 KB by default (max 20 KB)
  before it reaches the prompt; secrets are redacted. On timeout the process group gets SIGTERM,
  then SIGKILL after 10 s.
- **Where it runs.** The project checkout by default (`cwd: "project"`), or a throwaway detached
  worktree of the base branch (`cwd: "worktree"`). The cockpit sweeps abandoned prepare worktrees
  from `.ai/cezar/automation-worktrees/` at boot. The environment starts with the check-step env plus `prepare.env`,
  `CEZ_AUTOMATION_ID`, `CEZ_AUTOMATION_NAME`, `CEZ_OCCURRENCE_AT`, `CEZ_LAST_RUN_AT`,
  `CEZ_LAST_WORK_AT` (advances only when an agent launched on work), `CEZ_PROJECT_DIR` and
  `CEZ_STATE_DIR` (`.ai/cezar/automation-state/<id>`, kept between runs).
  Try it uses the saved automation's identity and timestamps and runs against a temporary copy
  of its scratch state under the same overlap guard. The copy is limited to 32 MiB and 4,096
  entries. An ad hoc preview starts with empty scratch. Boot removes abandoned preview copies.
- **Overlap.** While the script runs the automation is in flight under the #2860 guard: a due
  occurrence logs a skipped row, Run now and Retry answer 409. The script runs outside the poll
  lease and holds an automation-specific lease visible to other cockpits. The agent launch takes
  the poll lease afterwards. While Try it holds the lock, a scheduled occurrence stays due for
  the next retry after the preview. A preview hold older than the 24-hour catch-up window follows
  the normal missed-run rules. Lease contention and shutdown leave the round retryable from the
  log. A stopped one-time schedule uses up its automatic occurrence. After shutdown the
  interrupted round can still be retried from the log. Pause and delete stop in-flight scripts.
  Deleting the automation removes its scratch directory. Renaming or relinking the automation
  preserves in-flight work.
- **Log and stats.** Rows carry a `script` summary; `nothing-to-do` and `script-ok` are new results.
  The stats strip shows agent runs avoided this week and script time.

## Safety

- The local cockpit and CLI can approve scripts. An agent (`x-cez-agent`, sent by `cez automation`
  inside a task or manager turn) can save scripts paused. A user must approve a script before Run
  now or Retry, and Try it is available to the user on the local cockpit and CLI.
- **Pins.** Enabling hashes literal repository file arguments in the selected checkout. If a
  named file appears, changes or disappears, the next run pauses the automation (`scriptChange`)
  and logs why. Both cockpit views show the saved command and files before approval, and send
  the reviewed definition revision and file hashes. If either changed, the server refuses
  approval and asks the user to review again. In Classic, save a new or changed script paused
  and review it from the automations list.
- `cez automation enable` and an approved manager enable card pin the files as they are when
  enabled. The manager card also checks the automation revision from the proposal. Goal resume
  checks the existing pins. Shell expansions and files loaded by a script are outside the pin check.

## Downgrade

A prepare row is stored as `{…, action: {prepare, task}}` without a top-level `task`, so an older
cezar rejects it (shows nothing, runs nothing). The mirror `automations-actions.json` restores rows
an older cezar dropped while rewriting `automations.json`. See BACKWARD_COMPATIBILITY.md.

## Later

GitHub and tracker polls. Per-item fan-out shipped in #2888: `prepare.fanOut: "items"` (needs
`output: "json"`) starts one task per new item, at most `maxItemsPerRound` a round, with a receipt per
item; a routine across projects pins its script per project (`pinsByProject`).
