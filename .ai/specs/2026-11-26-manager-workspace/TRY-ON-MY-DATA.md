# Try the new view on your real data

Run the preview against a throwaway snapshot of your real cezar state (`~/.cezar` and every registered project's `.ai/cezar/`), without touching your real home, repositories, or onboarding state.

## Start

From the repo root:

```bash
npm ci                       # once, if node_modules is not installed
npm run new-view:try-my-data
```

- First run creates the snapshot under `~/.cache/cez/new-view-trial/` (using `git clone --shared --no-checkout` for each registered repo so git objects are borrowed read-only and **no working-tree source files are checked out**, copying only `.git` metadata and `.ai/cezar/`), prints the snapshot size and copy time, and opens the new view (default `http://localhost:5273/w`, API on `4421` — picks the next free port if busy).
- If you already have an older full-checkout snapshot, `--reset` deletes it and rebuilds it without working trees.
- Your usual cezar can keep running at the same time; the trial uses separate ports and its own `CEZ_HOME`.
- Later runs reuse the same snapshot so you can pick up where you left off.
- Look for the quiet top banner: **Trial copy of your data · nothing here changes your real cezar**.

## Start over or remove the copy

```bash
# Throw the trial copy away, take a fresh snapshot, and boot again:
npm run new-view:try-my-data -- --reset

# Delete the trial copy without starting the server:
npm run new-view:try-my-data -- --delete
```

Press `Ctrl-C` in the terminal to stop the trial server.

Useful flags:
- `--no-open` — start without opening a browser tab.
- `--snapshot-only` — build (or reuse) the snapshot and exit without booting.
- `--snapshot <dir>` — store the snapshot in a custom directory instead of `~/.cache/cez/new-view-trial`.

## What is real vs. mocked in the trial

| Feature | In the trial copy |
| --- | --- |
| First-visit AI sort into goals | **Real AI** (uses your signed-in agent CLIs and configured accounts — Claude, Codex, Antigravity, etc. — on their main model, picking Main accounts before Backup and skipping accounts out of limits) |
| Messages you type in goal / workspace chat | **Real AI** (starts fresh sessions inside the copy; never resumes your real cockpit's sessions) |
| Task launches (new tasks, retries, dispatches) | **Dry-run mocked** (`CEZ_DRY_RUN=1`) — no real coding agent runs against your code |
| Manager follow-ups, watch ticks, scheduled jobs | **Off** — mock task state changes never wake managers or spend AI calls |
| Project automations & timers | **Off** — all automations paused in the copy and the automation scheduler never starts |
| Publishing from a review card | Off by default. With `npm run new-view:try-my-data -- --publish-reviews`, clicking Publish in the local preview publishes the selected review and verifies the result on GitHub. |
| Merges | Off by default. Launch with `--forge-actions` to publish reviews and merge only after choosing a method and clicking Merge. GitHub checks the expected head and its protections. |
| Other GitHub writes (PR creation, labels) | **Mocked** (`CEZ_DRY_RUN=1`) |
| `git push` | **Blocked** — every copied repo's remote push URL is rewritten to `trial-copy-cannot-push` |
| Phone relay, push notifications, OS notifications, telemetry, webhooks, connectors | **Off** — relay/push/telemetry/webhooks/connectors are stripped or disabled |
| Task process reaper & disk retention sweeps | **Off** — never signals real tasks' processes (even though task IDs are copied) and never runs deletion sweeps |
| Real `~/.cezar` and real `<repo>/.ai/cezar/` | **Read-only during snapshot, never touched afterward** |

## What the snapshot skips

- From `~/.cezar`: `tmp`, `bin`, `cache`, `logs`, `runtime`, `instances`, `versions`, `agent-homes`, `codex-restricted`, `relay`, `tracker-connections`, `opencode-servers`, `pr-checkouts`, `telemetry`, `server.json`, `server-instances`, `desktop-window.json`, symlinks, and `.tmp`/`.lock` files.
- From each `<repo>/.ai/cezar/`: `worktrees` and `tmp` (avoids duplicating gigabytes of worktree checkouts).
- From each registered git repo: the entire working tree (cloned with `--shared --no-checkout` and an empty sparse-checkout so `git status`, branches, remotes, PR metadata and mock worktrees all work cleanly with zero source files checked out).
