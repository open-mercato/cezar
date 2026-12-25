# Unreleased

## ⚠️ Breaking
- ⚠️ Goal checklists are removed; a goal's branches replace them. Goal summaries, the goal list and goal detail no longer carry `checklist`, `checklistOrder`, `routineChecklistHistory`, `itemWork` or `checklistPriorities`, and goal task entries no longer carry `items`/`viaItem`. The 13 checklist, item and priority routes stay registered for one release and answer `410`. `cez manager goal item …` and `cez task items|item …` exit 1 with a "removed" message, and `--goal-item` is ignored with a warning. Stored checklists stay on disk and still parse, and a goal that is not done lists its not-yet-started items once in its chat. (#2924) *(@patzick)*

## ✨ Features
- ✨ New view: a goal's page is its chat beside a list of its branches, one row per task branch with its PR, one urgent action (Resolve conflicts, Fix CI or Create PR) and a ⋯ menu. Opening a branch shows it as a sub-view beside the goal chat, with Changes, App, Assets, its own terminal and Hand off; the goal chat is the only chat. A task with a live worktree stays in the open branches even without a PR or changes. A branch row opens from anywhere on its card, and its shimmering title replaces the Working pill. (#2924, #2939, #2994) *(@martaradziszewska, @patzick)*
- ✨ **Propose merge** on a goal's branch row (open PRs only) files the PR's merge card under the goal, docked by its reply box, and never merges on the click. The goal and manager chats now share one merge card, which shows the PR's author, where its review stands and its labels, with every reviewer and label one tap away, and fits a phone. (#2984, #2987, #2992, #3017, #3116, #3136) *(@patzick)*
- ✨ When a merge leaves sibling PRs on the same base conflicting, the merge card follows through on them. An automatic merge never takes a head nobody judged after the conflict, and a same-head retry no longer loops. (#2971, #2974, #2978) *(@patzick)*
- ✨ Managers hear from GitHub directly: `cez-manager watch add|list|remove` subscribes to a PR for CI green or failed, mergeable, conflicting, a review, or merge and close. A task parked on `CEZ:MONITORING` with a declared PR wakes when its checks finish, it conflicts, a review lands or it merges, without waiting for its next tick. (#2981) *(@patzick)*
- ✨ A manager wakes when a task it follows reports mid-run (`cez task notify` or `CEZ:NOTIFY`), not only when the task settles. (#2970) *(@patzick)*
- ✨ A task a manager started or follows, or that a routine launched, no longer sits in **Needs you** when its turn ends, even on plain prose. It reports to its manager, which decides or puts a question card in front of you in the chat. A routine run in that state reads as with its manager instead of Running, and deactivating a manager gives the waits it took over back to For you. (#3014, #3071, #3074, #3089, #3090, #3108) *(@patzick)*
- ✨ The Quick tasks goal is gone: a manager files new work under the goal it clearly belongs to, or in a new goal (a small one-off gets a small `once` goal). (#2961) *(@patzick)*
- ✨ Continuing a task whose PR merged or closed starts the new turn on a fresh branch off the newest base, carrying over any commits the merged head lacks, instead of piling work onto the merged branch. (#2968, #2972, #2975) *(@patzick)*
- ✨ A queued task says why it waits (`Queued · 4/4 slots busy`, `accounts at limit · resets 15:40`, `restart pending`) in the goal footer, branch rows, chat branch chips and routine cards, with a quiet **Start now** when only a soft cap holds it. (#2942) *(@patzick)*
- ✨ An automation linked to a workspace that pins neither an agent nor an account starts on the workspace's task accounts, with their routing, limits and fallback, as a task the workspace starts would. The automation's agent picker gains **Automatic**, the default. (#2944) *(@patzick)*
- ✨ A routine's Cost section shows what it spends (tokens a week, per run, and the share of runs that found nothing to do), and **Optimize automation…** asks a converter for a cheaper version: a trimmed prompt, a script that checks first, or a script only. It covers agent routines, workflow steps and manager jobs. The converter shows its progress live and runs on the workspace's task accounts. A proposal's script can be read and test-run before Apply. A replaced manager job keeps its old cost beside the new routine's, in the same units. A revert is refused once the prompt was edited after the apply. (#2941, #2962, #2982, #2985, #2990, #2993, #2995, #2996, #3006, #3007, #3008, #3009, #3021, #3049) *(@patzick)*
- ✨ Routine scripts live in a git-backed store under `~/.cezar`, so a reset, a branch switch or a worktree cleanup no longer breaks a routine; a script that loads files outside its folder stays in the project. Routines › Scripts runs a stored script as its routine would and edits it with an agent you can pick and switch. (#3043, #3051, #3056, #3062, #3103) *(@patzick)*
- ✨ Edit a routine's steps in place on its page: prompt steps can load several skills, script → agent routines show the prepare script before the steps, and linear workflow steps expand inline. (#3057) *(@patzick)*
- ✨ A script routine can check several repos: add or remove them on the routine, the script gets the list as `CEZ_PROJECTS`, and each item's task starts in its own repo's checkout. (#3109) *(@patzick)*
- ✨ A goal's routine runs show in its chat as timed status rows between messages, a routine's plain run report stays a compact row, and with two or more routines each log row names its routine. (#2977, #3020, #3067) *(@patzick)*
- ✨ Before refusing a task for a nearly full disk, cezar reclaims finished tasks' worktrees (branches kept; trees with uncommitted or unpushed work stay), then retries a task a low-disk refusal stopped once there is room. Settings → Behaviour → Worktrees → **Reclaim automatically when the disk runs low** turns it off. (#3063) *(@patzick)*
- ✨ On a phone with two or more workspaces, For you opens on a stack of one card per workspace, with its count, next item and briefing; tap one for that workspace's queue. (#3010) *(@patzick)*
- ✨ A manager's approved connector call that could not reach its connector now says why (still starting, disconnected, sign-in expired, tool missing) with the fix and a Retry, which runs the same approved call once more without a new approval. The last card of a run that failed the same way offers Retry all. (#3045) *(@patzick)*

## ⚡ Performance
- ⚡ A long single-session task's history opens in milliseconds instead of seconds or minutes (a 2.7 MB run went from over 9 minutes to 28 ms). (#2912, fixes #2886) *(@pat-lewczuk)*
- ⚡ Opening a branch from a goal, and its Changes and Assets, no longer waits on git sweeps: seconds the first time and about 340 ms every time after are gone. (#2940) *(@patzick)*
- ⚡ Task worktrees clone `node_modules` with one clonefile, and the disk guard no longer runs `du` on trees it is removing, which ends the `cp`/`du`/fseventsd CPU storms on macOS. (#3047) *(@patzick)*

## 🔒 Security
- 🔒 The Linux terminal follows cezar's own descendants through `/proc` children links instead of reading other users' processes (fixes #2349). (#2371)
- 🔒 Patched dependencies: `semver` 7.8.6 in the docs site (fixes #2904), and Tauri 2.13.1 in the desktop app, which drops the vulnerable `glib` (fixes #2964). (#2910, #2967)

## 🐛 Fixes
- 🐛 Waiting tasks no longer pile up. A read-only task (a manager's PR review or re-review) that finishes its turn without a question settles done once its session idles out, and any other idle task with no open question settles done when its own PR merges or closes, or after 7 quiet days, restarts included. History stays and writing to the task reopens it; a task with an open question keeps waiting. (#2943) *(@patzick)*
- 🐛 An approved claude.ai connector call (Google Calendar, Gmail, …) no longer fails as "temporarily unavailable" when the connector is just still loading: the call waits for it, and the Connectors dialog shows claude.ai connectors again. An account without claude.ai connectors no longer waits for them on every connector call. (#3040, #3044) *(@patzick)*
- 🐛 A Claude or OpenCode session that is silent on purpose (parked on `CEZ:MONITORING` between turns, or waiting on an OpenCode question or permission card) is no longer killed after 30 minutes without output. (#2917) *(@pat-lewczuk)*
- 🐛 The desktop app attaches to an already-running cockpit when it launches cezar 0.20.0, instead of reporting the handoff as a crash. (#2914) *(@pat-lewczuk)*
- 🐛 When Antigravity no longer offers a saved model, the run says which model is gone and where to change it, and cezar passes agy only a model name it still lists. (#2916, #3139) *(@pat-lewczuk)*
- 🐛 Antigravity signs in when cezar runs under systemd, through agy's unified token, and over SSH (fixes #2937). (#2958) *(@pcbeingused33, @pat-lewczuk)*
- 🐛 agy's stream-cancel echo of a stop cezar asked for is recorded as a cancel, not an agent error. (#3141) *(@pat-lewczuk)*
- 🐛 Asking a manager in a goal chat to make some work its own goal creates one goal, not a second empty one with the same title. (#2925) *(@patzick)*
- 🐛 `cez-manager task follow` in a goal chat files the task under that goal, even when it was filed in another goal before. (#2950) *(@patzick)*
- 🐛 A manager continues an old PR's task only when the request targets that PR, not when a brief merely cites it, and the task that opened a PR no longer counts as its review task. (#2951) *(@patzick)*
- 🐛 An automation's prepare script loads in a goal's routine panel, and **Approve script** works, when the automation lives in a project other than the one cezar started in; a paused script routine's review loads offline and shows its inline steps. (#2946, #2953) *(@patzick)*
- 🐛 A routine's agent gets its manager's environment, so `cez-manager` works from a script → agent routine, and run summaries stay valid Markdown. (#3028) *(@patzick)*
- 🐛 Opening a routine from a goal shows it in a side card beside the chat, Cost and Optimize included, instead of leaving for the Routines page. (#2979) *(@patzick)*
- 🐛 Routine cards stay current: a run leaves **Queued** when its task starts, a card moves past a scheduled slot once it fires, and a failure banner goes once a later run answers it. (#3022, #3087, #3097) *(@patzick)*
- 🐛 An automation keeps its earlier runs in its goal after an edit, a move or a delete. (#3033) *(@patzick)*
- 🐛 A fan-out item whose task failed or was cancelled launches again on the next round instead of being skipped for good. (#3038) *(@patzick)*
- 🐛 A prepare script's full output is saved for the agent when the prompt gets a shortened copy, so a long list no longer loses its middle. (#3088) *(@patzick)*
- 🐛 A goal keeps a task continued after its PR merged among its open work while it runs, and keeps every PR it produced. (#2963) *(@patzick)*
- 🐛 A queued task whose transcript already holds a note (e.g. "model naming unavailable") still shows its queue card and **Start now**. (#2957) *(@amtmich, @pat-lewczuk)*
- 🐛 **Start now** on a run that already started succeeds, and a queue race no longer reports a crash. (#3142) *(@pat-lewczuk)*
- 🐛 Composer drafts, text and attachments, survive reloads, navigation, and switches between modes and threads. (#2969, #2973) *(@patzick)*
- 🐛 A goal chat's composer no longer offers the per-task Options popover; workspace chats never had it. (#2965) *(@patzick)*
- 🐛 A queued manager follow-up no longer shows the manager or its goal as working until it runs. (#3041) *(@patzick)*
- 🐛 A manager chat that hits usage limits on every account queues the message instead of showing the provider's limit text as a reply. (#3058) *(@patzick)*
- 🐛 The Manager agent dialog removes any agent from the chain, #1 included when a backup exists. (#3059) *(@patzick)*
- 🐛 A review card takes its PR, review and drafts from its structured data, not from PRs or tasks its text mentions: Approve no longer refuses a card that names a second PR, a dispatched child's drafts stay pinned to the reviewed commit, the newest drafts win, and a same-number PR in another repository never lends its drafts. (#3061, #3068, #3070, #3073) *(@patzick)*
- 🐛 A review card that cannot publish says why and offers Retry, and a card made from a task's question can be published. (#3098, #3101) *(@patzick)*
- 🐛 A hosted cockpit publishes approved reviews and merges with its own GitHub credentials, once they can read the card's pull request, instead of "Your computer is unavailable". A refused merge decision shows as a toast, not a crash. (#3030, #3140) *(@patzick, @pat-lewczuk)*
- 🐛 Pinned goal questions and open question cards can be dismissed (a dismissed review stays unpublished), and a goal's question closes when its work ends, a newer card replaces it or the reviewed head moves. (#3106) *(@patzick)*
- 🐛 A signed-out card clears once its account is reconnected, in goal chats too. (#3125) *(@patzick)*
- 🐛 A finished Codex sign-in is confirmed even when its CLI carries a macOS quarantine flag, and a failed confirm says why. (#3029) *(@patzick)*
- 🐛 A run resumes after a restart in its own worktree even when its agent checked out another branch there (`gh pr checkout`). (#3032) *(@patzick)*
- 🐛 A task that only declares a PR (a review task) no longer downloads every page of that PR's review comments: the server checks the PR's head first. (#2976) *(@patzick)*
- 🐛 The terminal's Project commands use the project's package manager (yarn, pnpm or bun) instead of always `npm run`. (#2986) *(@pat-lewczuk)*
- 🐛 A `CEZ:ASK` card renders when a weaker model leaves trailing junk or an unescaped quote in its JSON (fixes #3002). (#3012) *(@pat-lewczuk)*
- 🐛 A message ending in a hidden directive (`CEZ:VERDICT`, `CEZ:REVIEW-RESULT`, `MANAGER:QUIET`) no longer shows twice (fixes #2921). (#3013) *(@musaaak, @pat-lewczuk)*
- 🐛 A gateway timeout on a remote bulk delete reports the result as unconfirmed, not "N failed". (#3137) *(@pat-lewczuk)*
- 🐛 An empty file is refused before it is staged as an attachment, with a clear message. (#3138) *(@pat-lewczuk)*
- 🐛 A message too long with no review comments attached says so plainly, and a missing workflow is a notice, not an error. (#3143) *(@pat-lewczuk)*
- 🐛 cezar no longer reports an unclean shutdown after a supervisor kills it while it drains on a stop signal. (#3144) *(@pat-lewczuk)*

# 0.21.0 (2026-12-17)

## Highlights
Managers do more on their own: backup agents, switching a task's agent in place, a Questions page and richer approval cards, and merges they can carry through, waiting for CI and handing conflicts back to the task. Phones join through the new Android and iOS apps, paired by QR code over a built-in relay. Agent CLIs install, update and sign in from the cockpit, API keys included, and task worktrees no longer fill the disk. Automations, routines and manager jobs get cron schedules with time zones and prepare scripts, and an experimental new view organises work as workspaces of goals. The server spends far less idle CPU; the rest is fixes and patched dependencies.

## ⚠️ Breaking
- ⚠️ Archiving now deletes, later: an archived task is deleted 90 days after archiving, with its files, worktree and branch. A branch with an open PR or with commits that are neither merged nor pushed is kept. Set `archivedTaskDeleteDays` (per repo) or `resources.archivedTaskDeleteDaysDefault` to 0 to keep archived tasks forever. (#2329) *(@patzick)*
- ⚠️ Workflow check steps no longer see credential-shaped host variables (`*_TOKEN`, `*_SECRET`, `*_PASSWORD`, `*_KEY`, …); the rest of the host environment still reaches them. A check that needs one sets `CEZ_ENV_PASSTHROUGH=NPM_TOKEN`, and `CEZ_AGENT_ENV_FULL=1` keeps them all. (#1182) *(@lbajsarowicz)*

## ✨ Features
- ✨ Task worktrees no longer fill the disk. The worktree of any task that is not running (review, waiting, done, failed or cancelled) is reclaimed after 7 idle days, and Archive reclaims it at once. The branch is kept: Continue restores the tree, and Changes, Commits and the PR route restore it on demand. A disk guard reclaims the oldest idle trees when free space runs low and otherwise warns "Disk almost full". `cez worktrees list|reclaim|prune|remove` and `cez versions prune` do it by hand, old cezar versions are pruned to the running one plus two, and Settings → Resources → Worktrees sets every limit (0 turns each off). (#2329, #2338) *(@patzick)*
- ✨ Plan-limit usage by task and manager: Dashboard → Usage & cost → Plan limits shows how much of each account's 5-hour and weekly limit each task and manager used (`≈` marks estimates), with a chip on the task page, an optional Plan limit column in Tasks, a chip in manager chats and `cezar usage [--json]`. The history is a local, metadata-only ledger in `~/.cezar/usage-ledger/` kept 90 days; `CEZ_USAGE_LOG=0` or a per-account switch turns it off. (#2337) *(@patzick)*
- ✨ Reconnect an expired agent account inline: the manager chat or task that hit the expired login shows a reconnect card that signs the account back in without a terminal (Claude Code, Codex, Cursor, Copilot and OpenCode in the card, the others through the watched terminal hand-off). Once signed in, every task and manager chat blocked on that account resumes. (#2314) *(@patzick)*
- ✨ The cockpit stores and shows the model that actually ran. On "auto" or an alias, the agent badge reads `auto → claude-opus-…`, its menu lists the other models used and each step's model, and the dashboard groups by the model that ran. Claude and Codex report it. (#2317) *(@patzick)*
- ✨ A Questions page next to Approvals lists every open question from managers and tasks, with a live count. Answer inline, dismiss with undo, or open the question in context. Questions close themselves when they are replaced, withdrawn (`CEZ:ASK-CLOSE`), expired or their task ends, and an answered or dismissed card stays in place for 30 s, as approval cards do, without moving what you are reading. A typed manager reply no longer answers every open card. (#2310, #2335, #2351, #2353) *(@patzick)*
- ✨ PR, issue and task chips inside manager decision cards, approval reasons and the Questions page, including `project/N` and `project#N` references. An answered decision reads back as chips, and a card that came from a task links to that task. (#2306, #2313, #2315, #2253, #2269) *(@patzick)*
- ✨ Approval cards: a Merge pull request card lists the tasks behind its PR, every approval card can be dismissed without deciding, and Workspace → Approvals gathers the pending cards of every manager. (#2241, #2267) *(@patzick)*
- ✨ A manager's Watching panel shows each started task's pull request, opens as a sheet on phones, and links **View all (N)** to the Tasks table filtered by a new **Started by** facet. (#2178, #2171, #2224) *(@patzick)*
- ✨ Pick a manager's account and the agent for the tasks it starts from its agent menu; the server enforces the chosen task agent. (#2245) *(@patzick)*
- ✨ The Manager composer is the shared rounded composer, and agent, account, model, effort and task-agent choices move into the gear's **Manager agent…** dialog. (#2266) *(@patzick)*
- ✨ Prompt buttons replace the manager composer's fixed `status` / `attention` / `prs` chips: up to six of your own, edited from the gear. (#2104) *(@patzick)*
- ✨ Jump between your own messages in task and manager chats: once you scroll up, ▲ / ▼ move to your previous or next message and 💬 lists them all. (#2290) *(@patzick)*
- ✨ Connect a phone: Settings → Connect a phone pairs the cezar phone app by QR code or typed code through a built-in relay, with an end-to-end encrypted tunnel and push notifications. A custom relay address sits under Advanced. Nothing connects before you click, and `CEZ_RELAY=0` blocks all of it. (#1900, #1906) *(@patzick)*
- ✨ The Android and iOS apps connect to a paired cezar through the relay, with an optional app lock and notifications, and their Devices screen becomes **Your cezars**: a card per cezar with live status and a one-tap fix when it cannot open. (#1901, #2340) *(@patzick)*
- ✨ Phones and the apps get a Now, Tasks, Manager and More bar, kept inside task threads with Manager current for a task opened from a manager; Tasks opened from a manager is a dismissible sheet. The desktop Managers sidebar gains a Now row. (#2272, #2220, #2348) *(@patzick)*
- ✨ macOS desktop: a Manager notch around the camera housing shows active managers and opens their chat; a Settings toggle turns it off. (#1899) *(@patzick)*
- ✨ Install the desktop app with Homebrew (`brew install --cask open-mercato/tap/cezar`); the app ships the `cez` command and can install it in your PATH. (#2350) *(@patzick)*
- ✨ Per-project **Skip all permission prompts (Claude Code)** in Settings → Agents → Permissions, off by default: the project's Claude tasks run with `bypassPermissions`. Read-only tasks and manager turns are never affected, and a hosted cockpit refuses it. (#2259) *(@martaradziszewska)*
- ✨ Deactivate a manager without deleting it: it keeps its chat, memory, jobs and automation links, but runs no checks, jobs or follow-ups and makes no model calls until you reactivate it. Its tasks and automations keep running and posting to its chat, approvals stay answerable, its questions can be dismissed, and its avatar turns grey. Toggle it from the gear, the sidebar's right-click menu or Settings → Manager, or **Deactivate all…** at once; reactivating is quiet unless you tick **Catch me up**. (#2339) *(@patzick)*
- ✨ Assess Impact reports are easier to read: the verdict, what changes for the user and whether the public API breaks come first, each Public API change says what to do (the condition to settle before merge, the consumers' migration, *Copy as review comment*), labels and grey text meet WCAG AA in light and dark, `code` in the report renders as code, evidence chips preview their source on hover, and the report reads well on a phone and in print. (#2242) *(@patzick)*
- ✨ A Claude manager's shell matches what its prompt says: it can also run `gh pr status` and `gh release view|list`, pipe into `tail`, `sort`, `uniq` and `cut`, use `--jq` filters with `//`, and pass a long multi-line objective to `cez-manager` on the first try. Its prompt lists exactly what is allowed and refused, and Settings → **Shell access** shows the commands it was refused with a one-click *Allow (read-only)* for read-only `gh` ones. `gh pr merge|review|comment`, `gh issue comment`, `gh api` writes and `git push` stay refused. (#2222) *(@patzick)*
- ✨ A first Android and iOS shell in `packages/mobile`: connect to a hosted cezar, keep the login in the OS keychain, and open on Manager. Debug builds only for now. (#1883) *(@patzick)*
- ✨ A Claude manager can read more of GitHub without asking: `gh search`, `gh api` GET requests, and pipes from read-only `gh` commands into `jq`, `grep`, `head` and `wc`. A hook checks every shell command and still refuses `gh pr merge`, every `gh api` write, chained or compound commands, redirects and pipes into anything else. (#2111) *(@patzick)*
- ✨ New built-in `review-pr` workflow: give it a pull request URL and correctness, security and tests reviewers plus a judge write a verdict (approve, changes or reject), findings with `path:line` and draft review comments, without pushing, opening a PR or posting to GitHub. It runs on Claude Code, Pi and Codex, which enforce its read-only tools; other agents refuse it. (#2113, #2330) *(@patzick)*
- ✨ The workflow list reports what each workflow can do outside the machine (`capabilities`: push, open a PR, post to GitHub), so a manager can pick a safe one. (#2113) *(@patzick)*
- ✨ A manager can stop and steer the tasks it starts: `cez-manager task cancel <run> --reason "…"` cancels a task and everything it dispatched, keeps the worktree and branch, and the task shows who cancelled it and why. It cancels only its own tasks unless you turn on **Cancel any task** in its settings. `task create --model opus --effort max` (and `task say` on a finished task) picks the model and effort, refusing an unknown one with the valid choices; `task retry` restarts a failed task. Its task list now marks tasks you started yourself and the pull request each task opened, `workflows` marks what each workflow can do, and every `cez-manager` command takes `--help` and names the valid subcommands on a typo. (#2112) *(@patzick)*
- ✨ Backup agents for a manager: its agent, account, model and effort are row #1 of a chain, with up to three backups. A turn that runs out of usage limits or credits, loses its login or cannot start its CLI goes to the next row, and the manager returns to #1 after its reset. Chat, follow-ups, watch checks and jobs all use the chain. (#2481, #2492, #2496, #2497) *(@patzick)*
- ✨ A manager's new tasks follow its allowed accounts: without `--account`, `task create` and `task retry` pick the first account with capacity, Main accounts share new tasks and Backup accounts are used top to bottom. An unusable model is refused, and `--runner` warns when it leaves only exhausted accounts. (#2463, #2464, #2465, #2485) *(@patzick)*
- ✨ `cez-manager task switch` changes a task's agent, account, model or effort in place, keeping its id, history, branch, worktree and remaining workflow steps; `task retry` with agent flags reopens a failed or cancelled task the same way. (#2462, #2466) *(@patzick)*
- ✨ A manager keeps one review task and one fix task per PR instead of a new task for each re-review, and `cez-manager task say <run> --fresh "…"` continues a finished task in a new session with no earlier conversation. A secret in a fresh Continue's instruction is redacted before it is saved. (#2513, #2518, #2526) *(@patzick)*
- ✨ Managers spend less of your plan: chats resume only short, recent sessions and start new ones from a cezar-owned memory, connectors the manager may not use are no longer loaded, and `cez-manager` output is more compact. (#2385, #2386, #2387, #2401) *(@patzick)*
- ✨ The manager chat has a plan-limit popover showing the account's 5-hour and weekly use, what the manager and the tasks it started used, and why its largest turns cost what they did. Each reply again shows its share of the 5-hour limit. (#2363, #2388, #2406) *(@patzick)*
- ✨ Install, update and sign in to agent CLIs from the cockpit: every agent you cannot pick yet offers **Install**, **How to install**, **Sign in** or **Update**, and Settings → Agents shows when a newer release is out (`CEZ_AGENT_VERSION_CHECK=0` turns that lookup off). (#2474) *(@patzick)*
- ✨ Add an agent account from Settings → Agents → Accounts with a sign-in wizard, on desktop and phone, with no terminal. cezar keeps the account's login in its own folder, apart from the CLI's default login. (#2461) *(@patzick)*
- ✨ Settings → Global instructions reach every agent: tasks, managers, jobs, workflow steps and subagents. A vitest, jest or pytest check step follows them too and, when the instructions ask for it, runs only the tests that cover the change (`CEZ_CHECK_INSTRUCTIONS=0` turns that off). (#2519, #2523) *(@patzick)*
- ✨ Now is the one list behind every count: the phone badge, the Now tab, Questions and Approvals count the same items. Each phone picks which kinds push and count, with quiet hours. In Needs you, rows can be dismissed or snoozed, and rows that are probably finished fold into a collapsed **Probably done** group. Now opened from Manager mode shows every manager's items, with a filter for one. (#2367, #2440, #2443, #2444) *(@patzick)*
- ✨ The task thread folds setup notes and runs of tool calls into summary rows such as "Read 3 files, ran 4 commands", and expands them on click. (#2504) *(@martaradziszewska)*
- ✨ Comment on elements of an HTML asset and send those comments to the agent in the same review as diff line comments. (#2446) *(@martaradziszewska)*
- ✨ Long-press (or right-click) a phone bottom-bar tab for quick actions instead of the browser's link menu. (#2459) *(@patzick)*
- ✨ **Refresh models…** in the model picker reads the agent's model list again without restarting. (#2490) *(@patzick)*
- ✨ Antigravity enforces a step's read-only tool limits, so `review-pr` runs on it, can be the default model in Settings and for managers, and maps `--effort` to the model's variant instead of dropping it. (#2501, #2527) *(@patzick)*
- ✨ The Graph tab appears only for real workflow runs, not for quick tasks and skill runs. (#2277) *(@pat-lewczuk)*
- ✨ A hosted cockpit started with `CEZ_REMOTE_AGENT_ACCOUNTS=1` can set the agent fallback policy (fixes #2332). (#2452) *(@pat-lewczuk)*
- ✨ With telemetry consent, the next launch reports a cockpit that was killed without shutting down. A desktop quit does not count. (#2493, #2498) *(@patzick)*
- ✨ cezar cleans up after its own tasks and limits their load on the machine. A sweep at boot and every 15 minutes removes the worktrees of finished tasks and orphans 24 hours after their last activity. It never removes uncommitted, unpushed or stashed work or gitignored files it cannot regenerate, and it always keeps the branch. Leftover dev servers, watchers and test runners are stopped once a task settles or has waited a while, but never a server shown in Preview. Settings → Resources caps active worktrees (6) and heavy runs (2). Agents' installs, builds and tests wait briefly for a heavy slot through `PATH` shims (`CEZ_HEAVY_SHIMS=0` turns them off). New worktrees get a copy-on-write `node_modules` from a cache that cezar fills in the background from the base branch's lockfile (`CEZ_WORKTREE_DEPS=0` turns it off). On macOS, Spotlight skips worktrees. **Reclaim now** previews exactly what the real pass removes. (#2657, #2666) *(@patzick)*
- ✨ Task tags: tag a task when you create it or at any time, and filter the Tasks list by tag. Tags come from a personal registry, and a new tag gets a random colour. Dispatching agents add tags only when you ask for them. (#2434, #2630) *(@kmrosiek)*
- ✨ Quote a passage of an agent's reply, in a task thread or a manager chat: select it, then **Add to chat** (⌘L / Ctrl+L) or **Reply** with a note. The quotes go out with your next message as one review block. (#2554, #2590) *(@martaradziszewska)*
- ✨ Bulk **Stop**, **Archive** and **Delete** on a project's Tasks list, each confirmed first. Stop also cancels the tasks a parent dispatched. (#2594) *(@patzick)*
- ✨ Connect Claude Code and Codex accounts with an API key as well as with browser sign-in. cezar checks the key against the endpoint before saving it and keeps it encrypted per account. Pay-per-token accounts show their status, a manager can use an endpoint's model, and a rejected key or exhausted credit moves the task to your configured backups. (#2642, #2647) *(@patzick)*
- ✨ On desktop, agent sign-in offers **Sign in with a code instead** for Claude Code and Codex, the same code flow a phone uses. (#2637) *(@patzick)*
- ✨ Question cards, in the task chat and the Questions inbox, keep the line breaks a workflow or agent wrote. Text after a line that is exactly `---` folds under a collapsed **Details**, so a gate with long context shows its question first. One-line views (closed rows, Now, Slack and Discord) show only the part above `---`. The `review-council` gate now asks first and folds the judge's summary (fixes #2477). (#2502) *(@msuchy96)*
- ✨ `cezar-run --repo X --preview-url http://127.0.0.1:3000` opens a project's Preview beside its terminal before any task exists. (#2539) *(@pat-lewczuk)*
- ✨ Automations can start on `pull_request.labeled` and `pull_request.unlabeled`, with the same filters as the issue label events (fixes #2475). (#2508) *(@pat-lewczuk)*
- ✨ Design Mode on a hosted cockpit, opt-in with both `CEZ_REMOTE=1` and `CEZ_DESIGN_MODE=hosted`. The host injects the picker, and the toggle starts off. (#2555) *(@dominikpalatynski)*
- ✨ Jira and Linear credentials can be reused across projects: untick **Visible only for this project** when saving them, then pick the shared connection under **Use a shared connection** in another project's Settings; **Share with other projects** promotes an existing project connection, and `cez tracker-connections list|remove` covers shared records. A project only uses a shared connection after you pick it. (#2311) *(@pelkamarcin)*
- ✨ Tasks started by automations keep their own history: the newest 300 settled hand-started tasks and the newest 300 automation tasks are kept separately, so a busy automation no longer deletes the tasks you started. Settings → Behaviour → Task history sets both sizes (`CEZ_RUNS_KEEP` / `CEZ_AUTOMATION_RUNS_KEEP`). (#2479) *(@pat-lewczuk)*
- ✨ `CEZ:ASK` option labels can be up to 120 characters instead of 60. (#2691) *(@pat-lewczuk)*
- ✨ An experimental new view: **Try new view** in Classic opens workspaces of goals, each with its own chat, tasks grouped one row per PR, a checklist of what's left and its routines. Classic stays the default. (#2616, #2756, #2758, #2759, #2760, #2761, #2762, #2764, #2766, #2767, #2768, #2770, #2794, #2808, #2895) *(@patzick)*
- ✨ A new goal opens with your request in your own words and a fixed-shape summary (Goal, Plan), and its title shimmers in the sidebar while work runs on it. (#2779, #2786, #2861, #2882) *(@patzick)*
- ✨ Goal checklists: items that share one open PR group into one row, a row links back to the chat message that raised it, Ask for status can tick routine and derived rows, and the 100-item cap is gone. (#2774, #2783, #2784, #2791, #2799, #2809) *(@patzick)*
- ✨ **Merges › Merge automatically** lets a manager merge a ready PR right away, using `--admin` only when a missing review you can bypass is the only blocker. (#2755, #2763, #2769) *(@patzick)*
- ✨ Merge cards: **Wait for checks to finish** holds a card until CI is done, a conflicting PR offers **Resolve conflicts**, the last merge method is remembered, and a pending card follows the goal that owns its PR. (#2780, #2788, #2857, #2870, #2894) *(@patzick)*
- ✨ A manager can read a task's worktree, changed files, assets and messages through `cez manager task files` and `task log`. (#2845) *(@patzick)*
- ✨ Cron schedules for automations, routines and manager jobs, with a Builder editor and a per-automation time zone; Daily and Weekly are one editor. (#2864, #2875) *(@patzick)*
- ✨ Scheduled automations can run a prepare script first, pass its output to the agent, or skip the agent when there is nothing to do (fixes #2869). (#2866, #2876) *(@patzick)*
- ✨ Routines can be filed under a goal, and per-project copies of one script routine can be combined into one routine across projects. (#2888, #2889, #2891, #2893) *(@patzick)*
- ✨ An All tasks view lists every task in the workspace, paged and filtered, reached from a goal's task list. (#2789, #2819) *(@patzick)*
- ✨ Reference chips (`#1234`) keep their last known status across tabs and restarts and refresh within seconds while they can still change. (#2859, #2863) *(@patzick)*
- ✨ The Changes tab shows the task PR's GitHub inline review comments on their lines. (#2486) *(@martaradziszewska)*
- ✨ The branch list filters by location and tracking status and sorts by name or latest commit. (#2628) *(@camilla007)*
- ✨ `POST /api/v1/runs` takes an optional `baseBranch`, so one task can fork from a chosen branch (fixes #2660). (#2688) *(@pat-lewczuk)*
- ✨ `npm run design -- <Component>` renders cockpit components across scenarios, themes and widths for development, with scenarios for the shared components; clicking a composer attachment now previews it. (#2793, #2822, #2834) *(@patzick)*

## ⚡ Performance
- ⚡ Large graph workflows load and start in milliseconds instead of minutes. A ~600-node workflow took about 50 s on every workflow-catalog load and over a minute to start a run, because each edge lookup rescanned every edge and node. (#2445) *(@msuchy96)*
- ⚡ The Changes tab stays responsive on large tasks: syntax highlighting now runs line by line in short slices. Before, a single file could block the page for up to 12 s. (#2631) *(@patzick)*
- ⚡ The cockpit opens about 0.6–0.9 s sooner on a warm start, and the desktop start screen no longer shows the entry path. (#2635) *(@patzick)*
- ⚡ The Changes tab of an in-place task and the Git page list files about 4× faster on a large repository (fixes #2696). (#2697) *(@anismagdouli19)*
- ⚡ The server's idle CPU drops: agent CLI probes are cached instead of spawned every 5 s, `runs.json` saves skip a full re-read, large deletes leave the event loop, and idle PR status reads back off. (#2849, #2852, #2854, #2855) *(@patzick)*
- ⚡ Task state changes no longer block goal and task pages, and a big goal opens without a long spinner. (#2790, #2892) *(@patzick)*
- ⚡ Worktree sizes come from one cached `du`, which is killed when the server exits. (#2839, #2841) *(@patzick)*
- ⚡ Goal-thread manager sessions rotate and stop resending goal context, the largest cut to manager plan usage. (#2785) *(@patzick)*
- ⚡ A dropped run-event stream reopens with exponential backoff, capped at 30 s, instead of every 1.5 s forever. (#2885) *(@acrosion)*

## 🔒 Security
- 🔒 Codex enforces per-step read-only capabilities: a restricted step runs in an isolated profile with an empty environment, native approvals denied, and every read checked by a cezar broker, so writes, pushes, PR changes, unrestricted shell and private MCP calls stay blocked. Unknown versions or grants fail closed before a model turn. (#2330) *(@patzick)*
- 🔒 The desktop app's Rustls is patched to 0.23.46 (fixes #2393). (#2394)
- 🔒 The desktop release fails closed on signing: an unsigned, test-signed or ad-hoc-signed build can no longer be published as a release, `desktop-latest` or the Homebrew cask. (#2547) *(@pat-lewczuk)*
- 🔒 Leftover-process notes mask secret-looking arguments (`API_KEY=…`, `--token …`) before showing an agent's command. (#2638) *(@patzick)*
- 🔒 Checks on a fork's pull request no longer get your host credentials or login-shell startup files: they run with a minimal environment, vault values withheld, under non-login Bash. (#2109)
- 🔒 An automation launched with Dispatch off cannot dispatch child tasks, on any path: the engine and `POST …/runs/:id/dispatch` refuse before anything is created, and its sessions get no dispatch instructions (fixes #2382). (#2675) *(@pat-lewczuk)*
- 🔒 A run's event history reads its size from the file it opened, so a file swapped in between cannot be read with another file's size (fixes #2005). (#2673) *(@pat-lewczuk)*
- 🔒 `ws` is upgraded to 8.23.0 (fixes #2693) and `@hono/node-server` to 2.1.6, which rejects raw backslash paths before routing. (#2699, #2204)
- 🔒 Patched dependencies: Hono 4.13.23 in the cockpit (fixes #2722), `smol-toml` 1.9.0 (fixes #2846), and the desktop app's ZIP crates and `cookie` 0.18.3 (fixes #2836, #2744). (#2724, #2848, #2837, #2746)
- 🔒 Patched docs and mobile toolchain dependencies: Next.js, DOMPurify, `cross-spawn`, `glob`, `minimatch` and `tar` (fixes #2694, #2721, #2835). (#2364, #2698, #2723, #2734, #2737)
- 🔒 KaTeX is gone from the cockpit: Streamdown 2.6.0 drops its built-in Mermaid, and TeX stays plain Markdown text (fixes #2745). (#2747)

## 🐛 Fixes
- 🐛 A worktree you switch to (`cezar link`, Cezar ▸ Versions, the development channel) is installed as a self-contained copy instead of a symlink into the task worktree, so the installed server no longer loads its code and native modules (the keyring) from a worktree that retention may reclaim. *(@patzick)*
- 🐛 Read-only Codex steps run again on Codex 0.170 and newer: `review-pr` and other restricted steps were refused with "the installed Codex protocol has not been verified" because cezar accepted only Codex 0.169.0. A newer Codex now has every native feature turned off for the step, and checked, before the model starts. ChatGPT workspace accounts that set a model policy work too. A refusal that every step repeats is shown once. (#2458) *(@patzick)*
- 🐛 A manager whose agent is Codex works again: instead of refusing every message, it runs in Codex's isolated read-only mode, and cezar runs each of its shell commands only after the same check a Claude manager's commands get (`cez-manager` and read-only `gh`, nothing else). Codex is offered again in the manager agent picker. (#2458, #2460) *(@patzick)*
- 🐛 A manager's scheduled checks follow its instructions: a manager set up for something other than watching repositories, such as a self-assessment, no longer raises open pull requests or offers to merge them, and stays silent when nothing serves its goal. A manager with no instructions, or one created from the watch presets, checks as before. (#2360) *(@martaradziszewska)*
- 🐛 Managers, and task sessions that continue after you edit them, get the current global instructions, and those instructions never override cezar's safety rules. (#2488, #2495) *(@patzick)*
- 🐛 "You're out of usage credits" counts as a usage limit, so a manager's backup takes over and the task resumes at the reset, monthly resets included. Credits running out, per-minute rate limits, a temporarily unavailable model and Codex's cybersecurity flag each get their own message instead of a generic failure. (#2507, #2517, #2521) *(@patzick, @pat-lewczuk)*
- 🐛 A task resumed after a usage limit stops holding its account once it sees the window open, so queued tasks on that account start again (fixes #2525). (#2537) *(@pat-lewczuk)*
- 🐛 `review-pr` checks the pull request out before any reviewer runs, and checks it out again on Continue and follow-ups. (#2491, #2522) *(@patzick)*
- 🐛 A check step whose command fails to start no longer kills the desktop app and every agent with it. (#2489) *(@martaradziszewska)*
- 🐛 **Restart when idle** waits for monitoring tasks, manager turns and setup terminals instead of cutting them off. (#2478) *(@patzick)*
- 🐛 A cancelled task is released once its agent process exits, so Continue works again on Windows Codex tasks (fixes #1929). (#2471) *(@HusnainMaroof, via @pat-lewczuk)*
- 🐛 Stopping an OpenCode 2.x task aborts its subagent sessions too, so OpenCode does not resume them later. (#2509) *(@pat-lewczuk)*
- 🐛 A Continue waiting for another task to release the repository's working tree shows your message and which task holds the tree (fixes #2396). (#2403) *(@pat-lewczuk)*
- 🐛 Finish on a task that is already done succeeds, and jumping to one of your messages that has no row of its own lands on the nearest one instead of an error. (#2511) *(@pat-lewczuk)*
- 🐛 Claude reports each resumed turn's own cost instead of the whole session's running total, which had inflated manager replies and continued tasks. (#2384) *(@patzick)*
- 🐛 In a trunk-based project, a manager's `--dispatch` keeps the task in the checkout and says it was ignored, and a task that already has its own worktree can commit to main. (#2426, #2428) *(@patzick)*
- 🐛 A start no longer wedges on a lock left by a dead process after the hostname changed (fixes #2398). (#2402) *(@pat-lewczuk)*
- 🐛 Nested artifacts such as `shots/a.png` load on Windows (fixes #2359). (#2375) *(@pat-lewczuk)*
- 🐛 Large Open Mercato skill updates apply in chunks with their own timeout instead of failing as a timed-out check (fixes #2369). (#2376) *(@pat-lewczuk)*
- 🐛 API requests no longer scan `PATH` for `notify-send` each time, which cost about 350 ms per request on WSL (fixes #2413). (#2415) *(@pat-lewczuk)*
- 🐛 The desktop shell's New task hotkey no longer takes AltGr+N on Windows and Linux; it is now Super+Shift+N there and stays Cmd+Alt+N on macOS (fixes #2409). (#2416) *(@pat-lewczuk)*
- 🐛 macOS desktop: the app icon is rounded on macOS 15 and older and an Icon Composer icon on macOS 26, the notch shows each manager's mascot, and on a display without a notch the Manager pill stays inside the menu bar. (#2437, #2429, #2425) *(@patzick)*
- 🐛 The phone app's icon badge can drop to 0 and clears handled notifications, and the app never stays on a black screen after an app or server update. (#2361, #2362) *(@patzick)*
- 🐛 Phone layout: approvals, chat and Now no longer scroll sideways, popovers open below their trigger while the keyboard is up, and the task thread fits a 320px screen. (#2407, #2456, #2534) *(@patzick, @pat-lewczuk)*
- 🐛 Mermaid diagrams no longer race when several render at once. (#2500) *(@patzick)*
- 🐛 Pausing a webhook receiver with many queued deliveries syncs to disk once per batch instead of once per delivery. (#2194) *(@pat-lewczuk)*
- 🐛 A session closed for inactivity no longer changes the task: it keeps its state (usually **needs you**), its thread ends on the agent's last message, and writing to it reopens the session. No failure, no "closed · idle" mark, no notification, and managers are not woken or told about it. Dispatched child tasks still settle so their parent gets a report. (#2286) *(@patzick)*
- 🐛 `review-council` asks you before opening a draft PR, also when the judge says ship, and a Draft PR node on a branch with no new commits opens nothing and ends the run as a success instead of failing. A saved copy of `review-council` keeps its old graph; the Draft PR change protects it too. (#2113) *(@patzick)*
- 🐛 A typed reply or `cez-manager task say` at a workflow's review gate answers that gate: free text approves with instructions the agent applies before the graph moves on, instead of being read as a rejection. (#2318) *(@patzick)*
- 🐛 Retention never reclaims a worktree that holds uncommitted edits or untracked files, or whose git state it cannot read. (#2229) *(@pat-lewczuk)*
- 🐛 An interrupted worktree setup always offers Cancel task, even when its leftover processes cannot be verified. (#2231) *(@pat-lewczuk)*
- 🐛 Open Mercato skills a repository extends locally reach the task together with the shared skill, and a missing one offers **Install skills**. (#2319) *(@patzick)*
- 🐛 Manager-created and dispatched tasks keep your global and project instructions instead of replacing them with an internal prompt. (#2257) *(@patzick)*
- 🐛 With Claude Code's Bash sandbox on, a Claude manager's `cez-manager` calls reach the cockpit instead of failing with `fetch failed`. (#2258) *(@martaradziszewska)*
- 🐛 A dispatched task told to maintain a PR no longer stops to ask before an ordinary push to it (fixes #2320). (#2322) *(@pat-lewczuk)*
- 🐛 Codex keeps the final answer last when it abandoned earlier commentary, so a trailing `CEZ:MONITORING` is read (fixes #2197). (#2232) *(@pat-lewczuk)*
- 🐛 OpenCode tasks may read the dispatch tree, the artifacts folder and linked skills outside the worktree (fixes #2115, #2103). (#2118) *(@pat-lewczuk)*
- 🐛 Manager cards: answered and superseded question cards lock (supersedes #2293) (#2307) *(@wppoland, via @patzick)*; a card still answers a server older than its `askId` (#2205); a merge card names the task that opened its PR, keeps one waiting card per PR and closes as soon as the PR is merged or closed (#2316, #2292); its PR chip opens the PR (#2212) and offers Resolve conflicts (#2199) *(@patzick)*; an outdated Enable automation card closes when the automation changes (#2284) *(@martaradziszewska)*.
- 🐛 A followed task's follow-ups are no longer lost when it waits twice, and each followed task triggers at most 5 follow-up turns an hour. (#2176) *(@patzick)*
- 🐛 A failed manager watch check shows the agent's real reason (expired login, usage limit, prompt too long) instead of "claude CLI exited with code 1", and an oversized watch transcript starts fresh. (#2104) *(@patzick)*
- 🐛 The cockpit flags a server and cockpit from different builds and offers a restart. (#2208) *(@patzick)*
- 🐛 A dropped relay connection recovers: the macOS app is no longer put to sleep by App Nap, the manager composer never stays stuck on a lost send, and a resend never posts twice. When requests still get through, the banner says only "Live updates paused" and the page refreshes every 30 s. (#2219, #2236) *(@patzick)*
- 🐛 The desktop app attaches to an already running cockpit instead of showing "cezar stopped". (#2344) *(@pat-lewczuk)*
- 🐛 The cockpit no longer crashes on Windows when a process probe fails to start (fixes #2312). (#2323) *(@pat-lewczuk)*
- 🐛 Ctrl/Cmd+K opens the command palette from the composer and other text fields (fixes #2321). (#2324) *(@pat-lewczuk)*
- 🐛 The task header's Answer focuses the open question card instead of the composer (fixes #2297). (#2299) *(@pat-lewczuk)*
- 🐛 The workflow editor turns a node id like "Run tests" into a valid one and says why a rename is refused. (#2343) *(@pat-lewczuk)*
- 🐛 A truncated run replay refills the part it left out (#882). (#1909) *(@patzick)*
- 🐛 A private repo on a plan without branch protection reads as having no merge policy instead of "rules unknown" (refs #2173). (#2175) *(@patzick)*
- 🐛 A self-update to a version npm cannot see yet retries with backoff and then says to try again in a few minutes. (#2249) *(@patzick)*
- 🐛 Settings → Agents keeps Cursor's sign-in, verify and model refresh reachable, with a reason when one is unavailable. (#2251) *(@patzick)*
- 🐛 Reference chips give each status its own colour: merged purple, ready green, closed dark grey. (#2235) *(@patzick)*
- 🐛 The Projects tab drops its constant waiting dot. (#2334) *(@patzick)*
- 🐛 Phone and tablet: Tasks table titles no longer vanish on iPads and narrow windows, the manager chat no longer scrolls past its composer, the apps open on Manager after setup, a paired app's Reload shows the updated cockpit, and the More menu links Global Settings. (#2274, #2252, #2268, #2271, #2263, #2267) *(@patzick)*
- 🐛 After a restart, cezar stops the previous process's agent before it resumes the task, so two sessions no longer edit one worktree. Desktop relaunches and every project get the same cleanup, and leftover processes whose owner cannot be verified are left running. (#2634, #2636, #2641) *(@patzick)*
- 🐛 Global instructions come first in every agent's system prompt, including dispatched children, workflow steps and resumed sessions. The built-in dispatch, review and automation prompts ask agents to run the tests related to the change instead of the whole suite. (#2617) *(@patzick)*
- 🐛 A long `CEZ:ASK` question (up to 2000 characters) shows as a card instead of raw JSON. Only a real trailing `CEZ:ASK` line counts as a card attempt, and a refused card's JSON never reaches the chat. (#2586, #2589) *(@patzick)*
- 🐛 A project whose folder was deleted while a task waited can be removed, and that task can be ended. Removing the project no longer recreates its `.ai/cezar` folder (fixes #2531). (#2524, #2552) *(@kmrosiek, @pat-lewczuk)*
- 🐛 OpenCode 2.x tasks reopen their session on Continue, resume and a graph's `session.continue` instead of starting a fresh one (fixes #2543). (#2544) *(@glothriel)*
- 🐛 pi tasks start and resume on both older and newer pi versions; cezar picks the session flag from `pi --help`. (#2506) *(@pat-lewczuk)*
- 🐛 A stop that cezar sent no longer fails a pi or Antigravity task with a fatal error. (#2651) *(@pat-lewczuk)*
- 🐛 Claude Code and Antigravity dispatch children no longer fail at spawn because the dispatch tree folder does not exist yet (fixes #1485). (#2566) *(@pat-lewczuk)*
- 🐛 Windows task cleanup detaches skill links before removing a worktree, so skill files in the main checkout and in other worktrees are never deleted (fixes #2476). (#2480)
- 🐛 One unreadable automation log or attachment (macOS `EPERM`) no longer fails every request for its project, and Windows retries creating a config temp file. (#2654) *(@pat-lewczuk)*
- 🐛 Desktop: a cockpit that exits at start says why, and Windows retries the managed Node install when antivirus holds its files. (#2652) *(@pat-lewczuk)*
- 🐛 The phone app restarts cezar reliably from its stale-page banner, and Android reloads fetch the new cockpit instead of a cached one. (#2618) *(@patzick)*
- 🐛 On a phone, tapping a question card's text no longer picks the option one row lower (fixes #2561). (#2562) *(@pat-lewczuk)*
- 🐛 On a phone, a project's Now page shows the **New task** button again when Manager is on. (#2595) *(@patzick)*
- 🐛 With a second project open, sidebar PR and issue chips link to that project's repository instead of the boot project's. (#2530) *(@pat-lewczuk)*
- 🐛 Settings → Agents no longer offers to open an account config file that does not exist yet; it shows "(not created yet)". (#2650) *(@pat-lewczuk)*
- 🐛 The task chip in a manager chat no longer causes a React nesting warning while the task list loads. (#2610) *(@patzick)*
- 🐛 Error reports leave out superseded request aborts, unreachable-server toasts and errors from scripts injected by Safari extensions. (#2653, #2655) *(@pat-lewczuk)*
- 🐛 Worktree lifecycle scripts run under Git Bash on Windows instead of booting WSL: a bare `bash` resolved to `System32\bash.exe`, the WSL launcher, so every setup and teardown command started a Linux distro. cezar now skips that launcher, falls back to Git for Windows when it is installed but off `PATH`, and reports a visible failure when no real Bash exists (fixes #2680). (#2682) *(@anismagdouli19)*
- 🐛 A task stuck at running with no agent output recovers: after `resources.stallTimeoutMinutes` (default 10, Settings → Resources → Stalled-task timeout, 0 turns it off) cezar restarts the agent once, and a second stall parks the task as needing you and tells its parent. A silent Cursor turn is ended, and a message sent to a busy Cursor turn waits for the turn to end instead of being refused. (#2670) *(@patzick)*
- 🐛 Continue no longer answers "run is still active" forever after a session hung on teardown; it stops the stale session and takes over (fixes #798). (#2676) *(@lbajsarowicz, @wojciechszyjka, via @pat-lewczuk)*
- 🐛 Background processes a check step leaves behind are cleaned up with the task, like an agent's (fixes #2467). (#2674) *(@pat-lewczuk)*
- 🐛 A verdict agent after a graph `fork` or `dispatch` node routes its verdict instead of parking as a monitor (fixes #2289). (#2298) *(@pat-lewczuk)*
- 🐛 Tools that open a Unix socket in `$TMPDIR`, such as `tsx` and Claude Code's Linux sandbox, no longer fail with `listen EINVAL`: a task's temp folder path is now short enough (fixes #1936). (#1955) *(@pat-lewczuk)*
- 🐛 Automatic Open Mercato skill updates run again: an update check that reports outdated skills was read as a failure. (#2106) *(@fuleinist)*
- 🐛 When the cockpit port is taken, cezar exits with one line naming the port and `--port <n>` instead of crashing. (#2342) *(@pat-lewczuk)*
- 🐛 A dry-run test cockpit started in a project's main checkout no longer takes over that project's live tasks: a second cockpit on the same project refuses to start, or answers 409 for that project. (#2430) *(@kmrosiek)*
- 🐛 While selecting tasks on the Tasks page, a click on a row toggles it instead of opening the task and losing the selection. (#2646) *(@kmrosiek)*
- 🐛 PR and issue chips known only by number link to GitHub on the Tasks page instead of opening the task (fixes #2678). (#2690) *(@pat-lewczuk)*
- 🐛 The automations stats strip counts time from a run's start, not its queue wait, keeps the runs of removed automations, and says "elapsed" (fixes #1957, #1988). (#2714) *(@HusnainMaroof, via @pat-lewczuk)*
- 🐛 A reply that withdraws a question with `CEZ:ASK-CLOSE` renders once, without the protocol line. (#2648) *(@kmrosiek)*
- 🐛 A slow disk no longer freezes the cockpit: task temp folders are deleted in the background and identical git status reads share one call. (#1702) *(@lilivin)*
- 🐛 A repository with no commit yet shows its Git page instead of "Not a git repository" (fixes #2685). (#2686) *(@anismagdouli19)*
- 🐛 A queued task on an account out of usage limits moves to another allowed account with capacity. (#2787) *(@patzick)*
- 🐛 A switched or limit-fallback task's record stays in step with the agent that actually starts. (#2847) *(@patzick)*
- 🐛 A scheduled automation skips a round while its previous run is still running, and only a user Continue of a settled run releases the schedule. (#2860, #2862) *(@patzick)*
- 🐛 A rate-limited manager chat resumes at the reported reset instead of a one-hour guess. (#2872) *(@patzick)*
- 🐛 A declared PR keeps its link past the referenced-URL cap, and a PR known only by number gets Open PR (fixes #2773, #2772). (#2775, #2776) *(@kmrosiek)*
- 🐛 Archiving a parent task archives its dispatched subtasks too. (#2729) *(@kmrosiek)*
- 🐛 The phone Tasks tab shows the New task button with Manager on. (#2731) *(@kmrosiek)*
- 🐛 Session-closing notes stay short instead of listing every slimmed directory. (#2832) *(@kmrosiek)*
- 🐛 macOS no longer pops Gatekeeper dialogs for a quarantined agent CLI during background probes (fixes #2801). (#2802) *(@kmrosiek)*
- 🐛 Claude losing an OAuth refresh race to another task is no longer recorded as a sign-out. (#2829) *(@patzick)*
- 🐛 Codex restricted steps run again on Codex 0.174+, where `daemon_updates` can no longer be turned off. (#2826) *(@patzick)*
- 🐛 OpenCode waits for the session-tree drain before every terminate, so interrupted subagents are aborted (fixes #2765). (#2796) *(@pat-lewczuk)*
- 🐛 Review cards: a comment outside the current diff is not posted, an earlier try's claim no longer dead-ends a publish, and Revise re-reviews the new diff on the same card. (#2818, #2844, #2881, #2883) *(@patzick)*
- 🐛 Prompt templates Save merges into the stored list, so two sessions no longer erase each other's templates (fixes #2749). (#2797) *(@pat-lewczuk)*
- 🐛 Markdown links whose text names a PR number render whole. (#2827) *(@patzick)*
- 🐛 Commenting on an HTML asset works from a phone. (#2806) *(@patzick)*
- 🐛 Swift `.build` and Xcode `DerivedData` count as regenerable worktree output (fixes #842). (#2815) *(@pat-lewczuk)*
- 🐛 A linked development checkout installs as a self-contained copy, so a reclaimed worktree no longer breaks the next start. (#2851) *(@patzick)*
- 🐛 `CEZ_BIN` runs under plain `node` from a source checkout (fixes #2057). (#2838) *(@pat-lewczuk)*
- 🐛 Desktop: a released shell update applies in one restart, a clicked macOS notification opens cezar instead of Script Editor, and releases ship again while Windows is test-signed. (#2820, #2823, #2880) *(@patzick)*
- 🐛 Preview of a cezar task in this repository runs the task's branch, not the installed cockpit. (#2757) *(@martaradziszewska)*
- 🐛 Copilot ends a turn on a streamed `CEZ:DONE` instead of nudging it again until the continue cap. (#2812) *(@nomed)*
- 🐛 A task stopped by the memory limit settles as failed, not done. (#2878) *(@AHKSammich)*
- 🐛 Cursor's model list is read from the CLI's unified format again (fixes #2805). (#2811) *(@fuleinist)*
- 🐛 Kimi skips additional directories that do not exist instead of refusing the session (fixes #2800). (#2803) *(@pcbeingused33)*

## 👥 Contributors

- @acrosion
- @AHKSammich
- @anismagdouli19
- @camilla007
- @dominikpalatynski
- @fuleinist
- @glothriel
- @HusnainMaroof
- @kmrosiek
- @lbajsarowicz
- @lilivin
- @martaradziszewska
- @msuchy96
- @nomed
- @pat-lewczuk
- @patzick
- @pcbeingused33
- @pelkamarcin
- @wojciechszyjka
- @wppoland

# 0.19.0 (2026-11-08)

## Highlights
Four new agent runners (Gemini CLI, Kimi Code, Antigravity and omp) and HTML artifacts, with Assess Impact for PRs and specs as the first feature built on them. Onboarding installs an agent and signs you in without leaving cezar, a task that runs out of usage can fall back to another provider or account, and the task header shows live Claude usage. Jira and Linear tokens are now encrypted and tracker automation agents no longer receive them, so read **Breaking** before upgrading. The sidebar groups projects into folders and folds into an icon rail.

## ⚠️ Breaking
- ⚠️ Jira and Linear tokens move from plaintext files to encrypted vault records, migrated on first read. Older binaries cannot read migrated records, so stop older processes before upgrading and use a separate home to downgrade. (#1720) *(@matwiatrzyk)*
- ⚠️ Tracker automation agents no longer receive Jira/Linear tokens. They get server-fetched issue context and `cez tracker read|comment|transition`, bound to their task's project and issue. Comments and status changes need an explicit grant in the automation. (#1721) *(@matwiatrzyk)*

## ✨ Features
- ✨ HTML artifacts: agents publish pages that show live inside the task. Assess Impact, the first feature built on them, covers PRs and specs. (#1624) *(@pat-lewczuk)*
- ✨ New agent runners: Gemini CLI over ACP (fixes #581) (supersedes #1049) (#1917) *(@aleksanderw1992, via @pat-lewczuk)*, Kimi Code over ACP (supersedes #1686) (#1916) *(@wppoland, via @pat-lewczuk)*, Antigravity CLI (`agy`) (#1506) *(@Exsilium122)* and omp, pi's successor (#1139) *(@aleksanderw1992)*.
- ✨ Onboarding installs an agent and signs you in inside cezar, in a terminal on the page. (#1890) *(@pat-lewczuk)*
- ✨ `cezar serve` joins a verified running cockpit and opens the current project there, instead of starting a second server (fixes #1732). (#1739) *(@pkarw)*
- ✨ Opt-in automatic fallback when a task's agent runs out of usage: an ordered provider/account list in Settings → Agents continues the same task. (#1603) *(@matwiatrzyk)*
- ✨ Live Claude usage gauges in the task header: 5-hour and 7-day windows plus context fill, toggled in Settings → Appearance. (#1625) *(@wppoland)*
- ✨ Pick the reasoning effort per task from an Effort pill next to Model: Codex (supersedes #815) (#1888) *(@vloneskorpion, via @pat-lewczuk)* and Claude, with the levels discovered per model (part of #808) (#1968) *(@pat-lewczuk)*.
- ✨ Run First: a queued task moves to the front of its project's queue and takes the next free slot. (#1065) *(@wojciechszyjka)*
- ✨ Idle-closed tasks show as "closed · idle" instead of a red "failed", with no failure notification. (#1935) *(@kmrosiek)*
- ✨ Export and import automations per project, and the cezar configuration as a whole, from Global Settings → Transfer. Files carry no secret values or credentials, imported automations arrive paused, and a failed import restores every file it touched (fixes #1942). (#1953) *(@pat-lewczuk)*
- ✨ One scheduled automation can hold up to 16 times (fixes #1818). (#1864) *(@haxiorz)*
- ✨ Automation details list the five most recent launched tasks (fixes #1623). (#1834) *(@haxiorz)*
- ✨ The automation list keeps a manual order or sorts by Name or Next run, saved per project (fixes #1819). (#1836) *(@haxiorz)*
- ✨ Archive, restore and mark read/unread from the Tasks list, for one task or a selection (fixes #1599). (#1843) *(@haxiorz)*
- ✨ Remove a finished task's worktree from its menu. The branch, task and transcript stay (fixes #1600). (#1857) *(@haxiorz)*
- ✨ GitHub issue rows show assignees and linked PRs with their status (fixes #1620). (#1845) *(@haxiorz)*
- ✨ At the browse root, the folder picker explains why Up is unavailable and links to the setting (fixes #1688). (#1832) *(@haxiorz)*
- ✨ Group sidebar projects into folders. (#1685) *(@wppoland)*
- ✨ Fold the desktop sidebar into a rail with the Hide sidebar button or Mod+B. (#1626) *(@wppoland)*
- ✨ The folded sidebar is a full icon rail (new task plus every project area, with badge dots), and the main column shows the selected project in a header. Mod+B also leaves Focus on the task assets view. (#1967, #2010) *(@pat-lewczuk)*
- ✨ Keyboard task switching: ⌥↑/⌥↓ in the cockpit (with ⇧ for tasks that need you), and ⌃⌥-arrows from any app in the desktop shell. (#1591) *(@matgren)*
- ✨ Cmd/Ctrl+Alt+N opens New task from any app in the desktop shell. (#1250) *(@matgren)*
- ✨ `cez handoff log|resume` lets agents update the handoff file without writing their own scripts. (#1251) *(@matgren)*
- ✨ Copy a diff file's path from its header. (#1915) *(@pat-lewczuk)*
- ✨ Every agent command card has a copy button, short commands such as `git status` included (fixes #1931). (#1932) *(@kmrosiek)*
- ✨ The one-click e2e setup uses e2e 0.21's non-interactive host flags. (#1868) *(@pat-lewczuk)*
- ✨ The sidebar ⭐ count has no timer of its own. It refreshes with other requests, at most every 15 minutes. (#1944) *(@pat-lewczuk)*

## 🔒 Security
- 🔒 The desktop shell opens external links without `cmd /C start` on Windows, and opens only `http`, `https` and `mailto` links on every platform. *(@pat-lewczuk)*
- 🔒 Webhook outbox reads and torn-tail repair act on the file that was checked, through one no-follow descriptor (fixes #1981). (#1982)
- 🔒 API base URLs and attachment names are normalized in linear time, closing two CodeQL polynomial-regex findings. (#1978)
- 🔒 Images in private GitHub issues and PRs load through the authenticated project API, which allows only GitHub attachment hosts, checks every redirect and sends the `gh` token only to github.com (fixes #1902). (#1979)
- 🔒 A task's handoff file is created exclusively, so a concurrent writer's journal is never overwritten and an existing or dangling symlink is refused. (#1999)
- 🔒 The repo's GitHub tracker descriptor is re-synced with upstream. (#1188) *(@lbajsarowicz)*

## 🐛 Fixes
- 🐛 OpenCode 2.x works: the runner probes the server API and picks the matching protocol (fixes #1513) (supersedes #1275). (#1826) *(@righttime, via @pat-lewczuk)*
- 🐛 Continue starts a fresh session with the task's context when Claude, Codex or OpenCode reports that the session is gone (fixes #1193). (#1281) *(@pat-lewczuk)*
- 🐛 An autonomous run that keeps ending empty turns parks after five instead of spinning, and supervision turns no longer use up the nudge budget. (#1198) *(@piotrchabros)*
- 🐛 Codex, Copilot, Cursor, OpenCode and Pi sessions are marked closed when the agent exits by itself, so messages are no longer reported as delivered to a dead process. (#1396) *(@lbajsarowicz)*
- 🐛 A task's `TMPDIR`/`TMP`/`TEMP` point outside the checkout (fixes #999) (supersedes #1129). (#1825) *(@pat-lewczuk)*
- 🐛 A run event stream without a cursor reads only the tail of the file and sends a gap frame, instead of replaying the whole transcript (fixes #882) (supersedes #888). (#1821) *(@blabbler78, via @pat-lewczuk)*
- 🐛 Pasted screenshots with an empty MIME type are accepted, and later workflow steps still see the attachment paths (supersedes #915). (#1392) *(@wojciechszyjka, via @lbajsarowicz)*
- 🐛 `cez task create` refuses an explicit `--model` that the child's runner cannot run (fixes #1578). (#1815) *(@pat-lewczuk)*
- 🐛 A closed run's Continue and question answers no longer stay disabled while provider status loads (fixes #719). (#1850) *(@pat-lewczuk)*
- 🐛 A task linked to several PRs shows one chip plus `+N` in the sidebar and palette, so its title stays visible. (#1748) *(@martaradziszewska)*
- 🐛 Nested task titles get their indent back in the Task column (fixes #979). (#1849) *(@pat-lewczuk)*
- 🐛 Up, Page Up and Home release the thread's stick-to-bottom after you click its text (fixes #1800). (#1810) *(@pat-lewczuk)*
- 🐛 When Codex hits its usage limit, the task shows the provider's message and continues automatically at the stated reset, instead of waiting for you with no explanation. (#1081) *(@amtmich)*
- 🐛 Pausing an automation stops the tasks it launched from dispatching subtasks, and Pause first lists its queued and running tasks, with an option to cancel the queued ones (fixes #1980). (#1986) *(@pat-lewczuk)*
- 🐛 A Continue or message sent while a run is settling is taken instead of failing with a 409. (#1971) *(@pat-lewczuk)*
- 🐛 A 143 exit caused by the shutdown signal cezar itself received (Ctrl-C, `systemctl stop`, logout) is no longer reported as an agent crash. (#1972) *(@pat-lewczuk)*
- 🐛 The Settings → Webhooks event stream closes when you leave the page, so repeated visits no longer use up the browser's connections and stall navigation. (#1998) *(@matwiatrzyk, via @pat-lewczuk)*
- 🐛 A sidebar row's status dot opens the task, so a row whose PR chips fill the column can still be opened (fixes #1975). (#1976) *(@sapersky)*
- 🐛 Usage limits that name no reset, and models a ChatGPT login cannot use, are no longer reported as agent errors. (#1970) *(@pat-lewczuk)*
- 🐛 Aborts and errors injected by browser extensions are no longer reported as cockpit crashes. (#1973) *(@pat-lewczuk)*

## 🧪 Testing
- 🧪 Windows home-safety fixtures pin `USERPROFILE` as well as `HOME`, so a test run cannot replace the real project registry (fixes #1853). (#1876) *(@haxiorz)*
- 🧪 The test environment proves its identity before it is reused or torn down (fixes #898) (supersedes #900). (#1389) *(@sapersky, via @lbajsarowicz)*
- 🧪 The Mermaid previews test survives a loaded runner. (#1874) *(@pat-lewczuk)*
- 🧪 The served-project health fixture includes the webhook capability. (#1723) *(@matwiatrzyk)*
- 🧪 The browse-root hint and issue ownership row use the type scale, so the design-guardian check passes. (#1873) *(@pat-lewczuk)*

## 🚀 CI/CD & Infrastructure
- 🚀 The desktop release can sign the Windows installer through SignPath Foundation. It stays off until the SignPath secrets exist. (#1141) *(@patzick)*

## 📝 Specs & Documentation
- 📝 Specs for the safe singleton cockpit handoff (#1738) *(@pkarw)*, task preview apps (#1878) *(@pkarw)*, a Kiro CLI agent (#1724) *(@dominikpalatynski)* and repository Systems (#1476) *(@dmarczydlo)*.
- 📝 Specs for the browse-root hint (#1831), automation recent runs (#1833) and list ordering (#1835), Tasks quick and bulk actions (#1842), GitHub issue ownership (#1844) and worktree removal (#1854). *(@haxiorz)*
- 📝 Specs for the "closed · idle" task state (#1934) *(@kmrosiek)* and project slash commands in `/` autocomplete and the Skills list (#1951) *(@adam-the-hero)*.
- 📝 ADR 0002: sanitizing first-turn task input and guarding outbound PII (fixes #1156). (#1160) *(@marcinorocz)*

## 👥 Contributors

- @pat-lewczuk
- @haxiorz
- @matwiatrzyk
- @wppoland
- @matgren
- @lbajsarowicz
- @pkarw
- @aleksanderw1992
- @Exsilium122
- @vloneskorpion
- @righttime
- @blabbler78
- @sapersky
- @wojciechszyjka
- @kmrosiek
- @piotrchabros
- @martaradziszewska
- @patzick
- @dominikpalatynski
- @dmarczydlo
- @marcinorocz
- @amtmich
- @adam-the-hero

# 0.18.0 (2026-10-31)

## Highlights
New users get a guided start: first-run onboarding signs you in to an agent, helps you pick or create a project, and connects GitHub without a terminal. Agents stall less: OpenCode's native questions now reach an ask card, and a parked parent no longer takes the parallel slot its queued reviewer needs. Windows skill runs no longer fail on long system prompts, and large or slow filesystems list faster.

## ✨ Features
- ✨ First-run and returning-user onboarding: sign in to an agent, pick or create a project, connect GitHub without a terminal, and start from a welcome page. (#1725) *(@zielivia)*

## ⚡ Performance
- ⚡ Folder-picker and Files-tab listings read entry metadata through a bounded pool, so large or slow filesystems answer faster (fixes #1217). (#1369) *(@pat-lewczuk)*
- ⚡ Skill catalogs over 6,000 characters no longer inflate every planner request: mentioned skills come first, other descriptions are ranked and capped (fixes #1213). (#1345) *(@pat-lewczuk)*
- ⚡ Repeated authentication failures no longer re-read the whole transcript (fixes #1223). (#1344) *(@pat-lewczuk)*
- ⚡ Reference tracking stops rebuilding its search text once both candidate sets are full (fixes #540). (#1388) *(@pat-lewczuk)*

## 🔒 Security
- 🔒 The vault keeps its keys across initialization, reset and restore, and never overwrites the shared legacy keychain entry. New keychain keys use one account per home, which older binaries cannot read. (#1719) *(@matwiatrzyk)*

## 🐛 Fixes
- 🐛 OpenCode's native question tool shows an ask card and sends your answer back to it, so the session no longer stays blocked (fixes #1652). (#1777) *(@pat-lewczuk)*
- 🐛 Skill runs no longer fail on Windows with `spawn ENAMETOOLONG`: long system prompts go through a temporary file (fixes #1584). (#1768) *(@pat-lewczuk)*
- 🐛 A usage-limit hold lands on the account the run really used, including a run that picked no account (fixes #1722). (#1775) *(@pat-lewczuk)*
- 🐛 Runs that lose Claude's OAuth refresh race retry at spread-out times, up to three times, instead of colliding again in lockstep (fixes #1480). (#1799) *(@pat-lewczuk)*
- 🐛 A parked parent stays out of the parallel slots while its children run, so it no longer starves its queued reviewer (fixes #1697). (#1767) *(@pat-lewczuk)*
- 🐛 An autonomous run overrides at most two consecutive questions, then waits for your answer (fixes #1221). (#1227) *(@pat-lewczuk)*
- 🐛 Graph workflow `git.commit` nodes leave unchanged check-owned files out of the commit, and check state is released when a run ends (fixes #1359). (#1367) *(@pat-lewczuk)*
- 🐛 An over-limit upload gets a 413 that names the limit, a proxy's 413 gets an actionable message, and the cockpit no longer retries it inline (#1735). (#1781) *(@pat-lewczuk)*
- 🐛 A hidden tab releases its event streams after 30 seconds, including one opened or restored in the background, unless run notifications need them (fixes #1753, #1782). (#1769, #1792) *(@pat-lewczuk)*
- 🐛 Paging the GitHub tab no longer lists PRs or issues again once that side has run out (fixes #1750). (#1778) *(@pat-lewczuk)*
- 🐛 Numeric GitHub issue and PR search keeps discussion comment counts (fixes #889). (#1354) *(@pat-lewczuk)*
- 🐛 An automation edited during a check stops polling with its old definition, and a shorter interval applies right away (fixes #1736). (#1755) *(@pat-lewczuk)*
- 🐛 An automation's Review child stays off whenever Dispatch is off (fixes #1742). (#1743) *(@pat-lewczuk)*
- 🐛 The automation editor warns about review-request logins named only in the prompt and offers to add them to Reviewers (fixes #1737). (#1795) *(@pat-lewczuk)*
- 🐛 Design Mode shows apps that forbid embedding instead of a blank frame. (#1751) *(@pat-lewczuk)*
- 🐛 The remove-project dialog stays inside its box on long paths and shows the full path. (#1746) *(@pat-lewczuk)*
- 🐛 Pi's non-secret settings and instructions appear in Settings → Agent config (#894). (#1296) *(@pat-lewczuk)*
- 🐛 The skills check no longer reports updates when every skill is current, ending needless `npx skills update` runs (fixes #1740). (#1790) *(@pat-lewczuk)*
- 🐛 The skills-update coordinator checks a root shared by several project ids once and keeps its cache until the last id is removed (fixes #875). (#1259) *(@pat-lewczuk)*
- 🐛 A `copilot` binary that isn't GitHub's CLI reads as not installed instead of sending a crash report on every boot (fixes #1580). (#1791) *(@pat-lewczuk)*
- 🐛 A tab still running a pre-0.17 bundle no longer blanks the task view: slim workspace run frames go only to clients that ask for them (fixes #1848). (#1851) *(@pat-lewczuk)*
- 🐛 The `github.wait-ci` workflow node judges the commit the worktree is on and stops at once on a merge conflict (fixes #1533). (#1808) *(@pat-lewczuk)*
- 🐛 macOS privacy grants survive an agent update in the desktop app, because the agent clone keeps a stable path (fixes #1696). (#1822) *(@pat-lewczuk)*
- 🐛 A turn OpenCode rejects for a usage limit no longer adds its estimated cost to Reported USD (fixes #1756). (#1828) *(@pat-lewczuk)*
- 🐛 Provider 402 credit errors and Claude's `N-hour limit` count as account state instead of agent errors, and that limit's reset time now schedules auto-resume (fixes #1581). (#1827) *(@pat-lewczuk)*
- 🐛 Panel drag highlights no longer flicker as the pointer crosses child elements (fixes #1556). (#1830) *(@pat-lewczuk)*

## 🧪 Testing
- 🧪 Queued screenshots are covered at the HTTP boundary (#926). (#1386) *(@pat-lewczuk)*
- 🧪 Issue-701 fixtures drain their stores and managers before teardown (fixes #701). (#1295) *(@pat-lewczuk)*
- 🧪 The workspace config parity check now catches a missing optional key; the two mismatches it surfaced are fixed at the source, with no wire change (fixes #1234). (#1860) *(@pat-lewczuk)*

## 📝 Specs & Documentation
- 📝 Spec for up to 16 schedules on one automation (#1818). (#1863) *(@haxiorz)*

## 👥 Contributors

- @zielivia
- @pat-lewczuk
- @matwiatrzyk
- @haxiorz

# 0.17.0 (2026-10-29)

## Highlights
Tasks can start later: schedule one for a date or for when a usage limit resets, straight from the split Send button, or start a queued task now over the parallel cap. Projects can go trunk-based, so tasks work in the checkout and you commit to the base branch after review. You can answer an agent's question in your own words, set global instructions that every task receives, and add your organisation's skills repositories. Projects can send webhook notifications to Slack, Discord or your own receiver, and a self-hosted cockpit can manage agent accounts. Agent failures that are not bugs, such as an overloaded API, billing, a usage limit or a full disk, are retried or explained instead of reported as crashes. The cockpit gets faster on big workspaces, and conversations render Mermaid diagrams. The rest is fixes: `cezar serve` opens the project it was started in, workflows resume after a usage limit, a task's leftover processes are stopped when it settles, and monitoring runs no longer wait on a human to leave that state.

## ⚠️ Breaking
- ⚠️ `GET /api/v1/runs` no longer embeds each run's `workflowDef` (about 1.3 MB per run); pass `?full=1` to get it back. `GET /runs/:id` is unchanged. (#1609) *(@rareba)*

## ✨ Features
- ✨ Trunk-based development model per project: tasks work in the checkout, then you review and Commit to the base branch. (#1597) *(@patzick)*
- ✨ Schedule a task's start for a date and time or for after a Claude/Codex usage limit resets, and manage scheduled tasks from the Tasks view (fixes #1340). (#1434) *(@matwiatrzyk)*
- ✨ Scheduling moves into a split Send button (Now / Pick date & time / After usage limit resets). (#1657) *(@patzick)*
- ✨ Start now: run a queued task right away, over the `maxParallel` cap. (#1653) *(@patzick)*
- ✨ Answer an agent's question card with your own text, or tell it you need more context. (#1605) *(@pat-lewczuk)*
- ✨ Global instructions in General settings, merged into every task's system prompt ahead of the project's own. (#1693) *(@patzick)*
- ✨ Organisation skills repositories in Global settings, loaded as team skills in every project and grouped by repository. (#1479) *(@adam-the-hero)*
- ✨ Project-scoped webhooks (`CEZ_WEBHOOKS=1`): signed JSON, Slack or Discord notifications when a task needs attention, reaches review, completes, fails or is cancelled. (#1604) *(@matwiatrzyk)*
- ✨ Manage agent accounts on an authenticated self-hosted cockpit (`CEZ_REMOTE_AGENT_ACCOUNTS=1`) (supersedes #970). (#1631) *(@piotrchabros, via @pat-lewczuk)*
- ✨ Transient agent failures (overloaded, no response, model at capacity) are retried, and account, billing, usage-limit, context-size and disk-full failures are explained instead of reported as crashes. (#1690) *(@pat-lewczuk)*
- ✨ Design Mode collects notes and sends them to the agent together, deletes only on purpose, and toggles with ⌥D. (#1658) *(@patzick)*
- ✨ Mermaid diagrams render as previews in conversations (fixes #1691). (#1692) *(@dominikpalatynski)*
- ✨ Swipe a GitHub issue or PR row on mobile to start a run with a workflow or skill in one tap. (#1683) *(@pat-lewczuk)*
- ✨ The file tree on the Changes and Files views can be dragged wider. (#1650) *(@pat-lewczuk)*
- ✨ The Changes tab previews the old side of deleted and modified images. (#1568) *(@martaradziszewska)*
- ✨ JSON agent config files are autoformatted on save. (#1695) *(@martaradziszewska)*
- ✨ Telemetry (opt-in) measures use of automations, workflows, skills and dispatch, with closed label sets that never carry your names. (#1676) *(@pat-lewczuk)*

## ⚡ Performance
- ⚡ The task tables re-render only changed rows, and the idle cockpit stops polling what the stream already updates. (#1191) *(@lbajsarowicz)*
- ⚡ Workspace run frames carry only summary fields and are serialized once for every open stream. (#1190) *(@lbajsarowicz)*
- ⚡ The base-branch picker is virtualized, so it opens fast with thousands of branches. (#1694) *(@martaradziszewska)*

## 🔒 Security
- 🔒 The local request-origin guard accepts IPv4-mapped IPv6 loopback authorities and rejects malformed dotted tails, keeping DNS-rebinding and CSRF protection. (#1371) *(@pat-lewczuk)*

## 🐛 Fixes
- 🐛 `cezar serve` opens the project it was started in instead of the last one this browser used (fixes #1432) (supersedes #1471). (#1712) *(@alwoodm, via @pat-lewczuk)*
- 🐛 An installed `CEZ_REMOTE=1` service keeps its configured port instead of moving to the next free one (fixes #1007). (#1128) *(@pat-lewczuk)*
- 🐛 A hosted cockpit can run the task's app from the Preview and preview it through an SSH tunnel. (#1684) *(@pat-lewczuk)*
- 🐛 A run parked on `CEZ:MONITORING` can leave that state without a human. (#1183) *(@lbajsarowicz)*
- 🐛 A workflow interrupted by a usage limit resumes its remaining steps after recovery (fixes #1300). (#1315) *(@MarkiEC13)*
- 🐛 Processes a task leaves running are stopped when it settles (fixes #1411). (#1419) *(@pat-lewczuk)*
- 🐛 Reported costs are kept when a runner errors. (#1346) *(@strzesniewski)*
- 🐛 cezar no longer crashes when an agent CLI exits before reading its prompt. (#1598) *(@rareba)*
- 🐛 Run retention is configurable with `CEZ_RUNS_KEEP` and `CEZ_ARCHIVED_RUNS_KEEP`. (#1609) *(@rareba)*
- 🐛 Fixes for 15 telemetry error groups across message delivery, the cockpit, auth probes and runners. (#1689) *(@pat-lewczuk)*
- 🐛 OpenCode errors name the server's error and the early-exit cause instead of a bare status (telemetry 919887a0, d75fcecc). (#1576, #1714) *(@pat-lewczuk)*
- 🐛 Cursor and pi read as not installed when the binary on PATH isn't their CLI (telemetry 8d304c50, f67df9d2). (#1548) *(@patzick)*
- 🐛 The cockpit follows the active project's forge, not the boot folder's (fixes #1410). (#1465) *(@alwoodm)*
- 🐛 The GitHub tab stays for a recognized remote while the forge probe is cold or failing (fixes #1412). (#1427) *(@alwoodm)*
- 🐛 `gh` runs without a session bus, so no `dbus-daemon` is left behind per call. (#1469) *(@michalgacek-espeo)*
- 🐛 The workspace config is never overwritten with defaults when it could not be read. (#1629) *(@Exsilium122)*
- 🐛 The nginx vhost written by the server install forwards `Host` with its port. (#1570) *(@krzysztofr)*
- 🐛 Task detail uses the full width by default; Narrow is still available in Settings → Appearance. (#976) *(@matgren)*
- 🐛 Relative file links in transcripts are no longer shown as `[blocked]`. (#1425) *(@matgren)*
- 🐛 The folder browser's Back keeps Windows drive and UNC share roots. (#1335) *(@matwiatrzyk)*
- 🐛 A dashboard project name links to its Tasks overview (fixes #1496). (#1569) *(@mszewcz)*
- 🐛 The dashboard's Delivered card shows large line counts compactly instead of cutting them off. (#1715) *(@pat-lewczuk)*
- 🐛 The build reads npm 12's object-keyed `npm pack --json` output. (#1682) *(@rafalwolak)*

## 📝 Specs & Documentation
- 📝 Searchable feature reference and guides on the docs site. (#1648) *(@zielivia)*
- 📝 Spec for showing a tool card's full command when expanded (#1306). (#1309) *(@kmrosiek)*
- 📝 A runbook for resolving a conflicted backport, and the backport decision as part of opening a fix PR, with a PR template. (#1644, #1535) *(@patzick)*

## 🚀 CI/CD & Infrastructure
- 🚀 Backports run from a scan of merged PRs, so fork PRs and labels added after a merge are covered. (#1699) *(@patzick)*
- 🚀 The nightly publish workflow is skipped on forks. (#1628) *(@Exsilium122)*
- 🚀 vitest's tmpdir stays outside every git work tree. (#1630) *(@Exsilium122)*
- 🚀 Desktop shell bumped to 0.1.11. (#1638) *(@patzick)*

## 👥 Contributors

- @rareba
- @patzick
- @matwiatrzyk
- @pat-lewczuk
- @adam-the-hero
- @piotrchabros
- @dominikpalatynski
- @martaradziszewska
- @lbajsarowicz
- @alwoodm
- @MarkiEC13
- @strzesniewski
- @michalgacek-espeo
- @Exsilium122
- @krzysztofr
- @matgren
- @mszewcz
- @rafalwolak
- @zielivia
- @kmrosiek

# 0.16.3 (2026-10-24)

<!-- Release notes generated using configuration in .github/release.yml at d99fc243f631754e4f20371c7d4d1b82eec57f06 -->

## What's Changed
### 🐛 Fixes
* fix(composer): keep the thread still while the composer autosizes by @patzick in https://github.com/open-mercato/cezar/pull/1607
* fix(preview): follow in-page URL changes in the address bar and Reload by @patzick in https://github.com/open-mercato/cezar/pull/1637
* fix(runs): carry pasted attachments into a fresh-session continuation by @open-mercato-assistant[bot] in https://github.com/open-mercato/cezar/pull/1646
* fix(models): know `fable` as a Claude tier alias so a runner switch clears it by @open-mercato-assistant[bot] in https://github.com/open-mercato/cezar/pull/1647
* fix(auto-resume): resume now when a clock-only usage-limit reset just passed by @open-mercato-assistant[bot] in https://github.com/open-mercato/cezar/pull/1649
* fix(cli): preserve the cockpit API origin for dispatch by @open-mercato-assistant[bot] in https://github.com/open-mercato/cezar/pull/1651
* fix(opencode): fail a turn stuck in a long session.status retry by @open-mercato-assistant[bot] in https://github.com/open-mercato/cezar/pull/1656
* fix(agents): attribute errors to the step's backend; copilot add-dir and mid-turn exit by @open-mercato-assistant[bot] in https://github.com/open-mercato/cezar/pull/1671
* fix(provider-auth): read probe failures as what they are by @open-mercato-assistant[bot] in https://github.com/open-mercato/cezar/pull/1670
* fix(agents): latch real vendor auth failures, read JSON error envelopes (+ spec) by @open-mercato-assistant[bot] in https://github.com/open-mercato/cezar/pull/1674
* fix(engine): drop a foreign model pin when Continue switches runner by @open-mercato-assistant[bot] in https://github.com/open-mercato/cezar/pull/1675
* fix: deliver Continue through a settling run, a lost POST and a refused history write by @open-mercato-assistant[bot] in https://github.com/open-mercato/cezar/pull/1672
* fix(cockpit): fix toast bugs and stop reporting expected outcomes as errors by @open-mercato-assistant[bot] in https://github.com/open-mercato/cezar/pull/1673
* fix(desktop): boot the sidecar from home, take wry's drag-drop fix; guard child stdin EPIPE by @open-mercato-assistant[bot] in https://github.com/open-mercato/cezar/pull/1677
* fix(provider-auth): recognize configured Codex API keys by @open-mercato-assistant[bot] in https://github.com/open-mercato/cezar/pull/1679
* fix(models): accept Copilot/Cursor vendor ids; automations drop a cross-runner model by @open-mercato-assistant[bot] in https://github.com/open-mercato/cezar/pull/1680
### 🧹 Maintenance
* ci(release): GitHub App token, tag-triggered publish, resume-safe release lines by @open-mercato-assistant[bot] in https://github.com/open-mercato/cezar/pull/1642

## New Contributors
* @open-mercato-assistant[bot] made their first contribution in https://github.com/open-mercato/cezar/pull/1642

**Full Changelog**: https://github.com/open-mercato/cezar/compare/v0.16.2...v0.16.3

# 0.16.2 (2026-10-21)

<!-- Release notes generated using configuration in .github/release.yml at 9e3f35c7 -->

## What's Changed
### 🐛 Fixes
* fix(opencode): name OpenCode 2.x instead of failing with a bare 405 (telemetry dc1a91a6) by @patzick in https://github.com/open-mercato/cezar/pull/1577
* fix(provider-auth): stop reporting an OpenCode CLI that fails to start as unrecognized output (telemetry 107e44a9) by @patzick in https://github.com/open-mercato/cezar/pull/1582
* fix(web): retry a transient transport failure on background reads before surfacing it (telemetry 4678fce9) by @patzick in https://github.com/open-mercato/cezar/pull/1583
* fix(dispatch): don't hand a child another runner's model (telemetry 43bdda11) by @patzick in https://github.com/open-mercato/cezar/pull/1593


**Full Changelog**: https://github.com/open-mercato/cezar/compare/v0.16.1...v0.16.2

# 0.16.1 (2026-10-20)

<!-- Release notes generated using configuration in .github/release.yml at c2d4ba0cb8769bb05640755fd18ccbf1016c836c -->

## What's Changed
### 🐛 Fixes
* fix(desktop): load the task Preview in the app, keep colored ports in detected addresses (shell 0.1.9) by @patzick in https://github.com/open-mercato/cezar/pull/1545
* fix(provider-auth): hold Copilot's probe stdin open until session/new is answered (telemetry 298c2e1f) by @patzick in https://github.com/open-mercato/cezar/pull/1547
* fix(provider-auth): report Cursor and pi not-installed when the binary on PATH isn't the CLI (telemetry 8d304c50, f67df9d2) by @patzick in https://github.com/open-mercato/cezar/pull/1549
* fix(codex): wait out or fork a thread another app-server still holds on resume (telemetry 4c9de01a) by @patzick in https://github.com/open-mercato/cezar/pull/1557
* fix(telemetry): group usage-limit agent errors across reset instants; honor a weekly reset's day (telemetry 987e8238) by @patzick in https://github.com/open-mercato/cezar/pull/1562
* fix(provider-auth): ask OpenCode 2.x with a private server when its background service fails (telemetry 107e44a9) by @patzick in https://github.com/open-mercato/cezar/pull/1563
* fix(settings): disable Add project for a launch folder the server refuses (telemetry 48dc0f71) by @patzick in https://github.com/open-mercato/cezar/pull/1564
* fix(telemetry): scrub every attachable file name from toast reports (telemetry 5fc3ffbb, d77d0047) by @patzick in https://github.com/open-mercato/cezar/pull/1565
* fix(provider-auth): keep a dead Claude login latched instead of self-checking it away (telemetry 9e4a95db) by @patzick in https://github.com/open-mercato/cezar/pull/1566
### Other changes
* fix(desktop): let the macOS app use the microphone for dictation (shell 0.1.10, telemetry c55c7b0b) by @patzick in https://github.com/open-mercato/cezar/pull/1558


**Full Changelog**: https://github.com/open-mercato/cezar/compare/v0.16.0...v0.16.1

# 0.16.0 (2026-10-20)

<!-- Release notes generated using configuration in .github/release.yml at c4c3ebab5f17426abaa8c4d2f54a12ffe3930da9 -->

## What's Changed
### ✨ Features
* feat(telemetry): label task archive/pin events with the button used by @patzick in https://github.com/open-mercato/cezar/pull/1452
* feat: task terminal and workspace layouts from brutus, with the terminal as a view by @pat-lewczuk in https://github.com/open-mercato/cezar/pull/1424
* feat(telemetry): report agent errors shown in a thread; offer Update for an outdated agent CLI by @patzick in https://github.com/open-mercato/cezar/pull/1481
* feat(worktrees): run lifecycle scripts with explicit recovery by @pat-lewczuk in https://github.com/open-mercato/cezar/pull/1495
* feat(settings): one full-screen settings surface with a shared sidebar by @martaradziszewska in https://github.com/open-mercato/cezar/pull/1413
* feat(web): ⌘P task palette — act on tasks, switch fast, keyboard shortcuts by @patzick in https://github.com/open-mercato/cezar/pull/1505
* feat(self-update): update when idle by @patzick in https://github.com/open-mercato/cezar/pull/1512
* feat(web): task tab row, Terminal as a view, layouts saved by name for every task by @patzick in https://github.com/open-mercato/cezar/pull/1525
* feat(web): agent-driven git steps with loading states in the run header by @martaradziszewska in https://github.com/open-mercato/cezar/pull/1529
* ci(release): release lines — cut, patch-first release and backport workflows; main → 0.16.0 by @patzick in https://github.com/open-mercato/cezar/pull/1531
### 🐛 Fixes
* fix: accept attachment-only tasks on POST /runs (telemetry 18c930de) by @patzick in https://github.com/open-mercato/cezar/pull/1451
* feat(attachments): stage uploads on attach — up to 20 per message, 20 MB of images by @patzick in https://github.com/open-mercato/cezar/pull/1448
* fix(dictation): hide the mic where it can't work, group dictation failures as one (telemetry 38ccdbdc) by @patzick in https://github.com/open-mercato/cezar/pull/1453
* fix(provider-auth): probe Copilot with --no-auto-update and name a non-ACP copilot by @patzick in https://github.com/open-mercato/cezar/pull/1456
* fix(cockpit): reload once when a stale shell's chunk fails to load by @patzick in https://github.com/open-mercato/cezar/pull/1454
* fix(cockpit): hide Terminal resume in hosted mode (telemetry f179cc7d) by @patzick in https://github.com/open-mercato/cezar/pull/1455
* fix(pr): survive a dropped response to the PR publish (telemetry 9119d21a) by @patzick in https://github.com/open-mercato/cezar/pull/1458
* fix(repo): don't offer to switch to a branch another worktree holds (telemetry da5ca728) by @patzick in https://github.com/open-mercato/cezar/pull/1462
* fix(install): retry with a cezar-owned npm cache when ~/.npm is root-owned (telemetry 7a3f659a) by @patzick in https://github.com/open-mercato/cezar/pull/1461
* fix(spawn): run Windows npm .cmd shims as node <script> (telemetry a330744e) by @patzick in https://github.com/open-mercato/cezar/pull/1460
* fix(pr): don't offer or push an empty branch as a PR (telemetry 16aef26d) by @patzick in https://github.com/open-mercato/cezar/pull/1459
* fix(provider-auth): re-ask a CLI that exits 0 having printed nothing (telemetry 35838a52) by @patzick in https://github.com/open-mercato/cezar/pull/1466
* fix(thread): wait out a session gap instead of failing a reply with 409 session closed (telemetry 1408d7cb) by @patzick in https://github.com/open-mercato/cezar/pull/1467
* fix(spawn): run npm's .ps1 and native-binary shims without a shell (telemetry 3626ac13) by @patzick in https://github.com/open-mercato/cezar/pull/1470
* fix(thread): a one-click Continue on an already-live run is not a failure (telemetry 77117b95) by @patzick in https://github.com/open-mercato/cezar/pull/1473
* test(thread): address #1473 review — pin review send-back recovery, keep footer Continue out of message_sent by @patzick in https://github.com/open-mercato/cezar/pull/1474
* fix(automations): copy filters and skill steps from another project's automation; flag prompt-only author conditions by @patzick in https://github.com/open-mercato/cezar/pull/1472
* fix(composer): accept HTML, CSV, JSON and source files as attachments (telemetry 6c4b3066) by @patzick in https://github.com/open-mercato/cezar/pull/1482
* fix(provider-gate): name a signed-out selected account, and check it before Start (telemetry ac53a6ef) by @patzick in https://github.com/open-mercato/cezar/pull/1497
* fix(opencode): answer permission prompts so a run never hangs on one by @patzick in https://github.com/open-mercato/cezar/pull/1500
* fix(provider-auth): resolve Cursor's cursor-agent first, read older CLIs' plain status (telemetry 8d304c50) by @patzick in https://github.com/open-mercato/cezar/pull/1503
* fix(telemetry): scrub file names from toast reports so attachment refusals group (telemetry 0f1255b6) by @patzick in https://github.com/open-mercato/cezar/pull/1502
* fix(provider-auth): a version-manager shim with nothing behind it is not-installed (telemetry f67df9d2) by @patzick in https://github.com/open-mercato/cezar/pull/1504
* fix(web): highlight each diff hunk and side separately by @martaradziszewska in https://github.com/open-mercato/cezar/pull/1457
* fix(attachments): take any file as a path-only binary attachment instead of refusing it (telemetry 48850f4a) by @patzick in https://github.com/open-mercato/cezar/pull/1510
* fix(provider-auth): latch a runtime auth rejection on the agent account that ran (telemetry 9e4a95db) by @patzick in https://github.com/open-mercato/cezar/pull/1511
* fix(windows): retry transient EPERM in the async atomic writers too by @patzick in https://github.com/open-mercato/cezar/pull/1515
* fix(provider-auth): re-ask a status probe a signal interrupted instead of reporting it (telemetry ce0c5d1f) by @patzick in https://github.com/open-mercato/cezar/pull/1516
* fix(provider-auth): ask a timed-out status probe once more with a longer budget (telemetry e316b141) by @patzick in https://github.com/open-mercato/cezar/pull/1517
* fix(agent-profiles): resolve an unregistered boot project when saving an account selection (telemetry d81f8db7) by @patzick in https://github.com/open-mercato/cezar/pull/1518
* fix(provider-auth): a hung status probe keeps a recent connected answer (telemetry b28d2993) by @patzick in https://github.com/open-mercato/cezar/pull/1519
* fix(runs): never prune a live run or its dispatch ancestors (telemetry 73c6e796) by @patzick in https://github.com/open-mercato/cezar/pull/1520
* fix(web): stop the host widget's per-frame effect setState from tripping React #185 (telemetry 21762d83) by @patzick in https://github.com/open-mercato/cezar/pull/1521
* fix(runs): honor a cancel that lands while a continuation awaits its lifecycle gate by @patzick in https://github.com/open-mercato/cezar/pull/1522
* fix(runs): honor Finish while a closed session is still settling (telemetry 6a3cecee) by @patzick in https://github.com/open-mercato/cezar/pull/1527
* fix(self-update): show a worktree-linked version as -dev by @patzick in https://github.com/open-mercato/cezar/pull/1530
* fix(self-update): count running tasks across every project; when idle for every picker by @patzick in https://github.com/open-mercato/cezar/pull/1524
* fix(provider-auth): fall back on any --format rejection, read more plain Cursor status shapes (telemetry 1cd541cc) by @patzick in https://github.com/open-mercato/cezar/pull/1536
* fix(boot): don't exit when a project's .ai/cezar cannot be created (telemetry 5af5aec6) by @patzick in https://github.com/open-mercato/cezar/pull/1541
### Other changes
* fix(skills): follow a dropped skills-update apply to its result by @patzick in https://github.com/open-mercato/cezar/pull/1447
* chore(desktop): bump the shell to 0.1.7 (#1461 npm-cache fix) by @patzick in https://github.com/open-mercato/cezar/pull/1463
* feat(web): sort Tasks by last activity, with a Recent/Created toggle by @martaradziszewska in https://github.com/open-mercato/cezar/pull/1433
* feat: Design Mode and Preview as the task workspace's Browser view (supersedes #1422, #1423) by @pat-lewczuk in https://github.com/open-mercato/cezar/pull/1492
* test(worktrees): wait for the record to release a settled lifecycle operation by @pat-lewczuk in https://github.com/open-mercato/cezar/pull/1501
* fix(windows): retry transient EPERM when atomically replacing state files by @patzick in https://github.com/open-mercato/cezar/pull/1514
* perf(web): make the Changes tab instant to revisit and responsive on large diffs by @martaradziszewska in https://github.com/open-mercato/cezar/pull/1523
* feat(git): Source-Control sync for the main checkout + in-place tasks on a new branch by @kinelm in https://github.com/open-mercato/cezar/pull/1528
* feat(preview): run the task's app from an empty Preview, with per-project start recipes by @pat-lewczuk in https://github.com/open-mercato/cezar/pull/1494
* fix(opencode): don't fail a run whose server starts slowly or prints its URL elsewhere (telemetry 2d01c3c9) by @patzick in https://github.com/open-mercato/cezar/pull/1538


**Full Changelog**: https://github.com/open-mercato/cezar/compare/v0.15.2...v0.16.0

# 0.15.2 (2026-10-14)

## Highlights
GitHub Enterprise works on any domain, and sidebar rows get pin and archive actions on hover. The rest is fixes, most of them found through the new error reports: Continue works on tasks whose Claude conversation was pruned, a task's selected skill and its companions are installed into its worktree, runs check the agent account you actually picked, and publishing a PR adopts one that already exists.

## ✨ Features
- ✨ GitHub Enterprise works on any domain: the GitHub tab, PRs and automations follow each repo's own host, with no new config. (#1426) *(@hunger-programmer)*
- ✨ Hovering a sidebar task shows pin and archive actions; the Tasks table groups pinned tasks under their own header. (#1417) *(@martaradziszewska)*
- ✨ Telemetry counts session-resume fallbacks and task failures per backend, after you opt in. (#1440) *(@patzick)*
- ✨ "Cannot reach the cezar server" error reports say which transport failure caused them (fixes #1437). (#1441) *(@patzick)*

## 🐛 Fixes
- 🐛 Continue on a task whose Claude conversation was pruned starts a fresh session in the same worktree instead of failing. (#1435) *(@martaradziszewska)*
- 🐛 A task's selected skill and the skills it names are installed into its worktree, so the agent can run them. (#1429) *(@patzick)*
- 🐛 Runs check the selected agent account's sign-in, not only the default login. (#1428) *(@patzick)*
- 🐛 Publishing a PR adopts one that already exists for the branch and retries GitHub's transient errors once. (#1430) *(@patzick)*
- 🐛 Connect opens the agent's login when its auth state cannot be read, instead of a "Try again" dead end. (#1431) *(@patzick)*
- 🐛 The server outlives the browser's keep-alive pool, so a request no longer lands on a closed socket ("cannot reach the cezar server" in Safari). (#1436) *(@patzick)*
- 🐛 Issue and PR numbers from another repository are no longer linked into the project's repo (fixes #819, #854). (#1390) *(@wojciechszyjka, via @lbajsarowicz)*

## 👥 Contributors

- @patzick
- @martaradziszewska
- @wojciechszyjka
- @lbajsarowicz
- @hunger-programmer

# 0.15.1 (2026-10-13)

## Highlights
Create a brand-new project from cezar, optionally with a private GitHub repo. Task branches can be named from the first prompt, and project settings are regrouped into Agents, Instructions and Tasks. The run header gets one next-step git button, automations fire on merged or closed pull requests, and cezar can send anonymous usage metrics and error reports after you opt in. Forks work end to end: tasks fork from, and open PRs on, the PR-target remote. The desktop app installs its own Node.js when none is found. The rest is fixes.

## ✨ Features
- ✨ Create a new project: a fresh git repo, optionally a private GitHub repo, from a template. (#1402) *(@patzick)*
- ✨ Branch naming instructions in Settings → Instructions: task branches are named from the first prompt; empty keeps `cez/<id>`. (#1398) *(@martaradziszewska)*
- ✨ Project settings regrouped into Agents, Instructions and Tasks; old prompt-templates links redirect. (#1398) *(@martaradziszewska)*
- ✨ Automations can fire when a pull request is merged (`pull_request.merged`) or closed without merging (`pull_request.closed`). (#1415) *(@patzick)*
- ✨ The run header is regrouped around one git button that shows the next step: Create PR, Commit and push, Push, Update branch, Resolve conflicts or Fix errors. (#1337) *(@martaradziszewska)*
- ✨ An expanded tool card shows the full command the agent ran (fixes #1306). (#1310) *(@kmrosiek)*
- ✨ Anonymous telemetry: usage metrics and error reports, sent only after you opt in; `CEZ_TELEMETRY=0` or `DO_NOT_TRACK=1` turns it off. Error popups are reported too. (#1381, #1408) *(@patzick)*
- ✨ The desktop app installs a managed Node.js when it finds no Node 20+ (shell 0.1.5). (#1405) *(@patzick)*
- ✨ The desktop shell reports its own failures, or offers a button to (shell 0.1.6). (#1406) *(@patzick)*
- ✨ The sidebar ⭐ star count refreshes every 10 seconds. (#1379) *(@pat-lewczuk)*

## ⚡ Performance
- ⚡ Reopening a task is cheap: history context is cached, replay is streamed and SSE resumes from the tail seq. (#1187) *(@lbajsarowicz)*

## 🐛 Fixes
- 🐛 Tasks fork from, and open PRs on, the PR-target remote instead of a hard-coded `origin`. (#1383) *(@martaradziszewska)*
- 🐛 `issue.labeled` and `issue.unlabeled` automations no longer fail on every poll against a real repository (fixes #914). (#916) *(@sapersky)*
- 🐛 `CEZ:DONE` and `CEZ:ASK` survive trailing task-reference markers (fixes #997). (#1154) *(@pat-lewczuk)*
- 🐛 Multi-line code blocks in the thread keep their line breaks. (#1384) *(@patzick)*
- 🐛 Oversized Markdown stays inside task-thread bubbles and scrolls horizontally. (#1356) *(@martaradziszewska)*
- 🐛 Jumping to a file in the Changes tab scrolls only the diff, not the whole cockpit. (#1380) *(@martaradziszewska)*
- 🐛 Buttons and menu items show the pointer cursor. (#1414) *(@martaradziszewska)*
- 🐛 The desktop app finds Node 20+ wherever an installer or version manager put it (shell 0.1.4). (#1404) *(@patzick)*
- 🐛 macOS privacy prompts in the desktop app name the agent, not "2.1.295" or "node". (#1407) *(@patzick)*

## 🧪 Testing
- 🧪 Telemetry tests key sends by endpoint, not arrival order. (#1395) *(@patzick)*

## 🚀 CI/CD & Infrastructure
- 🚀 CI runs vitest in three parallel shards. (#1416) *(@patzick)*
- 🚀 The macOS desktop release legs get room for Apple notarization. (#1409) *(@patzick)*

## 👥 Contributors

- @patzick
- @martaradziszewska
- @pat-lewczuk
- @lbajsarowicz
- @kmrosiek
- @sapersky

# 0.15.0 (2026-10-11)

## Highlights
Workflows become graphs: a node editor with loops, gates, fan-out/join and a live graph view on every run, while v1 YAML workflows keep working. The Git tab gains a repository file browser, the Changes tab takes line comments that go to the agent as a review plus a Markdown preview, each project can keep private MCP servers for every agent, and check steps get encrypted secrets that agents never see. The GitHub tab loads faster, page by page. The cockpit can carry your own name and logo, and tasks started by automations no longer bury the ones you started. Plan mode is gone from the composer. The rest is fixes, mostly to runs, git and the runners.

## ⚠️ Breaking
- ⚠️ The composer's Start | Plan first switch and the plan review overlay are removed; Start always creates a run. (#1328) *(@pat-lewczuk)*
- ⚠️ GitHub list rows no longer require `body`; it is optional during the deprecation window and comes from the detail payload. (#1362) *(@pat-lewczuk)*

## ✨ Features
- ✨ Workflow node editor and graph engine — loops, gates, dispatch/fork/join, composition, git and GitHub nodes, YAML import/export, simulation and a live graph on task runs; v1 workflows still run. (#1322) *(@kinelm)*
- ✨ Browse the repository from the Git tab: file tree, viewer and path filter (fixes #1279). (#1299, #1280) *(@pat-lewczuk)*
- ✨ Comment on diff lines in the Changes tab and send them to the agent as one review. (#1283) *(@martaradziszewska)*
- ✨ Markdown preview toggle in the Changes diff. (#1349) *(@martaradziszewska)*
- ✨ Private per-project MCP servers in `.ai/cezar/mcp.local.json`, git-ignored and passed to every agent that accepts MCP at launch. (#1324) *(@patzick)*
- ✨ Customizable cockpit branding: display name and logo, set in Appearance settings. (#1327) *(@kinelm)*
- ✨ Filter tasks by origin (Regular, Automations, All), defaulting to Regular. (#1336) *(@pat-lewczuk)*
- ✨ Skills browsing, activation and preview live in one place. (#1082) *(@Igloczek)*
- ✨ Check steps can gate their retry loop by exit code, so an e2e check that could not run stops blaming the diff. (#1265) *(@pat-lewczuk)*
- ✨ Check steps get run context: run, branch, attempt, shared cache and GitHub provenance. (#1292) *(@pat-lewczuk)*
- ✨ Automations can verify a pull request's head with `checkout: 'pr-head'`. (#1293) *(@pat-lewczuk)*
- ✨ `cez runs list`, a human message for a missing `CEZ_API_URL`, and docs for the `/api/v1` API. (#1133) *(@KamilMichalski0)*
- ✨ Encrypted project and workspace secrets for check steps and cezar, never for agents — Settings → Secrets and `cezar secrets`. (#1291) *(@pat-lewczuk)*

## ⚡ Performance
- ⚡ Per-run SSE connections share one store listener per project (fixes #1222). (#1342) *(@pat-lewczuk)*
- ⚡ Runner model catalogs refresh in the background instead of blocking the picker (fixes #1220). (#1343) *(@pat-lewczuk)*
- ⚡ The process sampler builds its PID indexes once per sample (fixes #1214). (#1333) *(@pat-lewczuk)*
- ⚡ Repeated handoff heartbeats are coalesced and capped (fixes #1215). (#1332) *(@pat-lewczuk)*
- ⚡ The GitHub tab loads faster: cursor-paged lists that load more on scroll and background detail hydration (fixes #1261). (#1362, #1366, #1374) *(@pat-lewczuk)*

## 🔒 Security
- 🔒 Cloud credentials are forwarded by backend identity, not by an env-prefix match (fixes #850). (#1228) *(@pat-lewczuk)*
- 🔒 `server-install` allocates loopback ports machine-wide, so two unix users no longer share a cockpit (fixes #913). (#1003) *(@pat-lewczuk)*

## 🐛 Fixes
- 🐛 An unanswered `CEZ:ASK` stays under Needs you after the idle close, a crash or a restart. (#1290) *(@pat-lewczuk)*
- 🐛 A workflow step that parked and later finished with `CEZ:DONE` no longer fails. (#1282) *(@pat-lewczuk)*
- 🐛 A dispatched child stopped on an unanswered ask no longer reports a false outcome to its parent (fixes #1307). (#1331) *(@pat-lewczuk)*
- 🐛 `CEZ:ASK` accepts more than four questions and options. (#1312) *(@pat-lewczuk)*
- 🐛 A multi-question ask card keeps its picks when the thread unmounts it (fixes #1247). (#1249) *(@matgren)*
- 🐛 A queued run starts with the workflow as it is at dequeue. (#1134) *(@KamilMichalski0)*
- 🐛 SHA-pinned task diffs stay fresh when the base advances (fixes #1325). (#1329) *(@pat-lewczuk)*
- 🐛 Concurrent worktree creation no longer fights over `.git/config` locks (fixes #1301). (#1318) *(@pat-lewczuk)*
- 🐛 Numeric issue search no longer returns pull requests (fixes #949). (#1320) *(@pat-lewczuk)*
- 🐛 Live sessions get the attachment library in their grants (fixes #987). (#1257) *(@pat-lewczuk)*
- 🐛 Runner fixes: OpenCode port 0, string Codex RPC ids, a dead Claude stdin. (#1179) *(@lbajsarowicz)*
- 🐛 Codex events stop after teardown (fixes #1105). (#1230) *(@pat-lewczuk)*
- 🐛 Pi keeps markers intact across content parts (fixes #902, #903). (#1208) *(@pat-lewczuk)*
- 🐛 OpenCode 2.x credential rows are recognized (fixes #1270). (#1271) *(@pat-lewczuk)*
- 🐛 Claude explains headless permission denials instead of retrying (fixes #1248). (#1256) *(@pat-lewczuk)*
- 🐛 Unsupported agent identities get a provider-specific explanation (fixes #1233). (#1258) *(@pat-lewczuk)*
- 🐛 Dispatch and automation help derive their runner lists from the registry (fixes #1236). (#1278) *(@pat-lewczuk)*
- 🐛 Dispatch settings offer the subtask runner's own models. (#1269) *(@pat-lewczuk)*
- 🐛 The engine pick is remembered on the GitHub and Inbox hand-offs (fixes #906). (#907) *(@sapersky)*
- 🐛 Drafts with only attachments survive a project switch (fixes #1095). (#1255) *(@pat-lewczuk)*
- 🐛 Discarding a plan keeps its attachments (fixes #1094). (#1229) *(@pat-lewczuk)*
- 🐛 Bookmark autostart keeps the form open when its runner is unavailable (fixes #874). (#1210) *(@pat-lewczuk)*
- 🐛 The idle timeout setting is persisted (fixes #1232). (#1242) *(@pat-lewczuk)*
- 🐛 Skills keep valid YAML frontmatter, and workspace JSON writes are atomic (fixes #1218). (#1231) *(@pat-lewczuk)*
- 🐛 Reusable prompt templates hold up to 20,000 characters (fixes #908). (#1273) *(@pat-lewczuk)*
- 🐛 Automation receipts with legacy keys deduplicate correctly. (#1127) *(@pat-lewczuk)*
- 🐛 Directories are no longer accepted as launchers (fixes #1066). (#1153) *(@pat-lewczuk)*
- 🐛 Rootless Linux finds staged agent-browser dependencies (fixes #890). (#1294) *(@pat-lewczuk)*
- 🐛 `server-install` fails on nginx parse errors and on macOS restart errors (fixes #1001, #1011). (#1174, #1149) *(@pat-lewczuk)*
- 🐛 Jump to latest lands at the tail without reloading the thread. (#1313) *(@martaradziszewska)*
- 🐛 The Changes tree and diff scroll in their own columns. (#1305) *(@martaradziszewska)*
- 🐛 Nested sidebar rows fit at minimum width; unread is shown by weight only. (#1311) *(@martaradziszewska)*
- 🐛 The Subtasks panel collapses and scrolls instead of growing the header (fixes #1050). (#1051) *(@piotrchabros)*
- 🐛 Long model-picker descriptions wrap (fixes #870). (#1298) *(@pat-lewczuk)*
- 🐛 The mobile step-rail has a usable touch target (fixes #958). (#1244) *(@pat-lewczuk)*
- 🐛 Each workflow step keeps the model it actually ran on (fixes #545). (#1353) *(@pat-lewczuk)*
- 🐛 A follow-up to a parked task shows up at once, even without worktrees. (#1357) *(@matgren)*
- 🐛 A brief stall no longer makes a live automation lease look compromised (fixes #1106). (#1355) *(@pat-lewczuk)*
- 🐛 Autosave commits leave out artifacts written by failed checks (fixes #1079). (#1126) *(@pat-lewczuk)*
- 🐛 Secret redaction no longer eats words like `task-…`. (#1373) *(@zawstudio)*
- 🐛 Windows absolute paths are accepted in the project registry, checkout and workspace settings. (#1334) *(@matwiatrzyk)*
- 🐛 macOS RAM matches Activity Monitor, and the host glance keeps updating. (#1363) *(@pat-lewczuk)*
- 🐛 The Agents dock collapses once every sub-agent has settled (fixes #1237). (#1350) *(@pat-lewczuk)*

## 🧪 Testing
- 🧪 The test suite no longer calls a real model to name tasks. (#1254) *(@matgren)*
- 🧪 Deterministic automation-gate warm-up and issue-804 teardown (fixes #930, #804). (#1330, #1297) *(@pat-lewczuk)*
- 🧪 The parked-gate `maxParallel` test carries `mock:done` again. (#1348) *(@martaradziszewska)*
- 🧪 Four stale e2e assertions repaired. (#1339) *(@kinelm)*
- 🧪 Screenshots queued before task startup are covered. (#1246) *(@pat-lewczuk)*
- 🧪 Browser e2e smoke tests. (#1364) *(@pat-lewczuk)*

## 📝 Specs & Documentation
- 📝 AGENTS.md asks for short comments, PR bodies and changelog entries. (#1361) *(@pat-lewczuk)*

## 👥 Contributors

- @pat-lewczuk
- @kinelm
- @martaradziszewska
- @patzick
- @KamilMichalski0
- @matgren
- @Igloczek
- @lbajsarowicz
- @piotrchabros
- @sapersky
- @zawstudio
- @matwiatrzyk

# 0.14.0 (2026-10-02)

## Highlights
Two more agent CLIs join the roster — GitHub Copilot CLI and JetBrains' Junie, both over the Agent Client Protocol — so a task now runs on any of seven backends. Claude's replies stream into the cockpit as they are written instead of landing whole, so the first words arrive while the agent is still typing. The workspace Dashboard is redesigned toward the cockpits it sits beside — underline tabs, a live connection pill, flat metric tiles — and gains four views of data cezar already kept but never showed: what was delivered, why tasks failed, what each backend and model costs per completed task, and how every automation is doing. The desktop app learns a development channel, so it can run any cezar worktree or an open PR's preview build, and the GitHub tab can finally be worked from the oldest row up. The fixes are mostly about a run telling the truth about itself: a task stays on the account you picked, a new worktree forks from a freshly fetched base tip rather than a stale one, a renamed task keeps its title, every PR a task touched is remembered instead of only the last, a monitoring park survives an autonomous nudge, and a skill invocation stops counting as a running sub-agent. The waiting-session idle timeout is configurable now, from 0 to 1440 minutes. Two display-layer holes are closed: an attachment name can no longer carry bidi controls, and a transcript's local filesystem path renders as text instead of a link. And cezar asks — once, quietly, and only when you are actually at the screen — for a GitHub star.

## ✨ Features
- ✨ GitHub Copilot CLI is a first-class runner, driven over its Agent Client Protocol server — launch, follow up, cancel and resume a task on Copilot exactly as on the runners before it, with golden fixtures and an offline mock under `CEZ_DRY_RUN=1` (fixes #582). The shared ACP client it carries is taken verbatim from @aleksanderw1992's #1049. (#1113) *(@pat-lewczuk)*
- ✨ JetBrains' Junie CLI joins as a backend on the same ACP seam — provider detection, profiles, model settings, accounts, the composer and thread recovery, with a dry-run mock and golden fixtures. (#1111) *(@rengare)*
- ✨ The Dashboard is redesigned — underline tabs, a LIVE/OFFLINE pill, flat metric tiles, lucide chevrons and compact task rows — and adds `GET /api/v1/workspace/dashboard/insights`: what was delivered (PRs, issues, lines, files), why tasks failed grouped by reason, backend and model cost per completed task, and per-automation outcomes, all derived from retained run records alone. (#1197) *(@pat-lewczuk)*
- ✨ A development release channel runs the desktop app (or `cezar`) on any cezar worktree or an open PR's preview build — `cezar link`/`unlink`, worktree and pull-request tabs in the version dialog, and a build-before-switch for stale checkouts. (#1195) *(@patzick)*
- ✨ The GitHub tab sorts newest or oldest first, remembered across reloads, so the backlog can be worked from the other end. (#1201) *(@pat-lewczuk)*
- ✨ cezar asks for a GitHub star: a ⭐ chip with the live count in the sidebar, a line in the `serve` banner, and one dialog that opens only after three successful runs and only while you are demonstrably at the screen. Nothing is gated, delayed or degraded for anyone who never stars, and there is no way for cezar to learn whether they did. (#1200, #1239) *(@pat-lewczuk)*

## ⚡ Performance
- ⚡ Claude runs with `--print --include-partial-messages` and the v2 mapper turns `content_block_delta` frames into `item.delta`, so an answer appears in the cockpit as it is generated instead of only when the whole block closes — seven to eight seconds earlier in an indicative two-run measurement. (#1178) *(@lbajsarowicz)*

## 🔒 Security
- 🔒 Attachment filenames are stripped of bidi display-control characters, so a name can no longer reorder what the cockpit shows it as; ordinary Unicode names and media-type extension pinning are preserved (fixes #988). (#1177) *(@pat-lewczuk)*

## 🐛 Fixes
- 🐛 A transcript's local filesystem path renders as non-navigating text; supported web and cockpit links keep their confirmation before navigation (fixes #923). (#1175) *(@pat-lewczuk)*
- 🐛 A task stays on the account you picked — the runner pill resolves the machine-wide default the same way the server does, and a Continue that switches account records its own session id instead of resuming the old account's session. Ships desktop shell 0.1.3. (#1196) *(@patzick)*
- 🔧 A new task worktree forks from a freshly fetched base tip: the base ref is fetched before it is resolved, and the zero-config current-branch default consults origin instead of the stale local branch. (#1199) *(@patzick)*
- 🐛 A skill invocation no longer counts as a running sub-agent, so `Agents · 1/1 — starting…` stops appearing above the composer when nothing was dispatched. (#1202) *(@pat-lewczuk)*
- 🐛 The waiting-session idle timeout is configurable from 0 to 1440 minutes, keeping the 15-minute default; null or zero disables it and monitoring behaviour is unchanged (fixes #992). (#1176) *(@pat-lewczuk)*
- 🐛 A renamed task keeps its title against stale SSE and reconnect frames, and every relevant cockpit cache follows the rename (fixes #1059). (#1125) *(@pat-lewczuk)*
- 🐛 A task remembers every PR it touched, not just the last one — created, declared, derived and cross-repository associations stay distinct, and an authoritatively closed-unmerged PR is deprioritized rather than dropped (fixes #779). (#1151) *(@pat-lewczuk)*
- 🐛 An inbox re-prompt survives a monitoring park, and an autonomous `CEZ:MONITORING` turn stays in running/monitoring at both turn-end sites; a sticky over-budget waiting park now explains itself with spent-versus-ceiling values (fixes #1046). (#1150) *(@pat-lewczuk)*
- 🐛 Native selects carry the cockpit's focus ring instead of the browser's default blue one. (#1122) *(@pat-lewczuk)*

## 🧪 Testing
- 🧪 A `RunStore` cancels the `runs.json` save still pending when a case ends, so a timer firing into a deleted temp dir can no longer fail the whole suite with an `EnvironmentTeardownError` — the race that failed the 0.13.0 Release run while CI on the same commit passed. (#1147) *(@pat-lewczuk)*
- 🧪 A browser-level spec pins the foldable Tasks-table columns (fixes #822). (#866) *(@wojciechszyjka)*

## 📝 Specs & Documentation
- 📝 Container-aware effective host telemetry v2.3 — cgroup quota, cpuset and a pressure pin. (#1041) *(@michal-codes)*
- 📝 An adaptive admission governor that reduces dispatch below the user's ceiling. (#1043) *(@michal-codes)*

## 👥 Contributors

- @pat-lewczuk
- @rengare
- @patzick
- @lbajsarowicz
- @wojciechszyjka
- @michal-codes
- @aleksanderw1992

# 0.13.0 (2026-09-28)

## Highlights
cezar learns to install and update itself. `cezar install` puts it under `~/.cezar/versions/` with a `current` link and launchers on `PATH`, `cezar update`, `cezar versions` and `cezar use` manage it from the terminal, and the cockpit's version chip opens a dialog that picks a release channel — stable or nightly — shows the newest version, installs it and restarts on the same port. Beside that arrives a desktop app: a Tauri 2 shell over the same local server, with installers for macOS, Windows, Debian and now Arch Linux published under permanent download links, and a release workflow that has been dry-run and fixed until it works — ad-hoc sealed macOS builds that open instead of reporting themselves damaged, a versionless `.deb`, and rolling links that refresh on every release rather than only the first. Cursor's `agent` CLI joins Claude, Codex and OpenCode as a first-class backend. The README is refreshed for 0.12.0 with new screenshots, a website pill and a heading-sized hero, and the brand now has written guidelines and logo files.

## ✨ Features
- ✨ A managed install and self-update: `cezar install`, `update`, `versions` and `use` keep versions under `~/.cezar/versions/`, and the cockpit's version chip installs any stable or nightly release and restarts on the same port. A desktop app (`packages/desktop`, Tauri 2) wraps the same local server. (#1132) *(@patzick)*
- ✨ Cursor's `agent` CLI is a first-class backend on the same seam as Claude, Codex and OpenCode — protocol v2 events, health and Settings wiring, model discovery, and the bundled mock under `CEZ_DRY_RUN=1` (fixes #805). (#807) *(@dmarczydlo)*
- ✨ The desktop shell ships an Arch Linux pacman package, built on the system's own WebKit so Omarchy, Manjaro and EndeavourOS get a working window. (#1140) *(@patzick)*

## 🐛 Fixes
- 🐛 macOS desktop builds without a Developer ID are sealed ad-hoc and verified, so the downloaded app opens instead of being reported as damaged. (#1138) *(@patzick)*
- 🐛 In the desktop app the version chip sits in the title band beside the window controls instead of on top of the sidebar logo (shell 0.1.2). (#1144) *(@patzick)*

## 📝 Specs & Documentation
- 📝 Brand guidelines under `docs/brand/` — construction grid, colour versions, wordmark, clear space and misuse — with the logo files. (#1123) *(@zielivia)*
- 📝 The README is refreshed for 0.12.0: new desktop and mobile screenshots, Dashboard, Usage & cost and Automations captured, and sections on Automations and Task dispatch. (#1136) *(@matwiatrzyk)*
- 📝 The README hero no longer shows permalink icons on phones, keeps its heading-sized text, and carries the black brand icon. (#1130, #1131) *(@pat-lewczuk)*
- 📝 A website pill in the badge row of all three READMEs links to cezar.run. (#1145) *(@pat-lewczuk)*

## 🚀 CI/CD & Infrastructure
- 🚀 The desktop release workflow gains a dry-run mode, reads the version from `tauri.conf.json`, and fixes the three defects that would have failed its first real run. (#1137) *(@patzick)*
- 🚀 Refreshing the rolling `desktop-latest` links works on every release, not only the first — the workflow no longer tries to move a tag its token cannot update. (#1142) *(@patzick)*
- 🚀 The Debian package is published under a versionless name, so its permanent download link matches every other installer's. (#1143) *(@patzick)*

## 👥 Contributors

- @patzick
- @dmarczydlo
- @zielivia
- @matwiatrzyk
- @pat-lewczuk

# 0.12.0 (2026-09-27)

## Highlights
This release is about seeing the work. A workspace Dashboard arrives with Overview and Usage & cost — task counters and outcomes, project comparisons, live work, automation deadlines and reported cost, exportable as PDF or CSV — and the Machine card now reads the process's own cgroup, so a cockpit inside a container or a systemd scope reports the CPU and memory it actually has rather than the host's totals, with a sidebar glance beside it. Jira and Linear join GitHub: browse issues, launch a task carrying the issue's context, trigger automations on tracker events. Alongside that, a run stops misreporting its own state — a non-final step that says it is still monitoring stays parked instead of handing half-done work to the next check, cancelling a stale run is terminal, a finished run's plan dock settles instead of pulsing forever, and a Codex turn that ended in compaction keeps working. Automations gain an exclusive lease reclaim and an escape from a saturated poll band that could pin a cursor for days. In the cockpit, clicking a project's name in the sidebar selects it and what you were writing travels with you, and task lists stay in the project you are pointing at. Security is versioned now: a CodeQL workflow in the repo, a `SECURITY.md`, and three real findings closed — a ReDoS on agent output, an incomplete Jira table escape and a win32 command injection. The sidebar and the lists beside it get a pass of polish to close the release: dispatched subtasks fold under their parent row in both task lists, the usage glance becomes two labelled CPU and RAM meters on a single line, a selected project reads as one pill instead of three stacked signals, the Dashboard row finally matches All tasks, and no sheet's header text runs under its close button. And `npx cezar-run` starts the cockpit, from a second alias package published beside `cezar-cli`.

## ✨ Features
- ✨ A workspace Dashboard — task counters and outcomes, project comparisons, live work, automation deadlines and reported cost, with PDF and CSV export. (#1047) *(@matwiatrzyk)*
- ✨ The parallel-task and monitoring limits in Settings are typed integer steppers, and a per-project limit left empty inherits the workspace one. (#1075) *(@pat-lewczuk)*
- ✨ Inside a container or a systemd scope, the Machine card and a new sidebar glance show the capacity this process actually has, not the host's totals. (#1042) *(@michal-codes)*
- ✨ The sidebar brand tile and the browser favicon carry the new Open Mercato mark — a black tile with a white mark — served from `/icon.svg`. (#1090, #1112) *(@pat-lewczuk)*
- ✨ The sidebar usage glance reads as two labelled meters on one line — CPU and RAM with their percentages, amber past 80% and red past 90% — in half the height it took. (#1120) *(@pat-lewczuk)*
- ✨ Connect Jira or Linear in Settings: browse issues, launch tasks with the issue's context, and trigger automations on tracker events. (#1045) *(@matwiatrzyk)*
- ✨ The Working… indicator carries a live clock — elapsed time on the current turn, and when the agent was last active. (#1069) *(@patzick)*
- ✨ Dispatched subtasks fold under their parent in the Tasks and All tasks lists — collapsed by default, opened by the parent row's "N subtasks" chip. (#1110) *(@pat-lewczuk)*
- ✨ `npx cezar-run` starts the cockpit, from a second unscoped alias package published alongside `cezar-cli`. (#1115) *(@pat-lewczuk)*

## 🔒 Security
- 🔒 Three CodeQL findings closed: a cubic-backtracking ReDoS on agent output, an incomplete Jira table escape, and a win32 `cwd` command injection. (#1093) *(@pat-lewczuk)*

## 🐛 Fixes
- 🐛 A non-final workflow step still reporting that it is monitoring stays parked, so the next step no longer runs against half-done work (fixes #1076). (#1102) *(@pat-lewczuk)*
- 🐛 A Pi turn with several assistant messages keeps each one distinct, so earlier text and reasoning are no longer overwritten (fixes #1074). (#1101) *(@pat-lewczuk)*
- 🐛 Reclaiming an abandoned automation lease is exclusive, so two cockpits cannot both launch the same automation run (fixes #998). (#1099) *(@pat-lewczuk)*
- 🐛 Cancelling a stale run is terminal — a startup failure persists its state, and an old run generation can no longer clear its replacement's (fixes #1087). (#1098) *(@pat-lewczuk)*
- 🔧 `server-install` verifies that the cockpit answering on the expected port is the one it just installed, not a different instance (fixes #1008). (#1100) *(@pat-lewczuk)*
- 🐛 The merge panel no longer goes dark for every PR under a fine-grained PAT — an unreadable check rollup degrades to the aggregate state (fixes #969). (#996) *(@pat-lewczuk)*
- 🐛 A GitHub poll whose overlap band is saturated no longer pins its cursor forever — the record budget climbs once, and the stall is logged (fixes #982). (#1002) *(@pat-lewczuk)*
- 🐛 The sidebar, command palette and quick task list keep their task lists in the project you are pointing at, instead of serving another project's cache. (#1060) *(@matgren)*
- 🐛 Clicking a project's name in the sidebar selects it, and what you were writing travels with you when you switch the composer's project. (#1018) *(@pat-lewczuk)*
- 🐛 A Codex turn that ended in compaction keeps working, and a follow-up the backend rejected is surfaced instead of silently dropped (fixes #955). (#1010) *(@pat-lewczuk)*
- 🐛 A finished run's plan dock settles — no pulse, no in-progress item, and an incomplete plan says it was left unfinished. (#1072) *(@patzick)*
- 🐛 A cezar started without `~/.local/bin` on its PATH finds a natively installed claude instead of reporting it not installed. (#1061) *(@patzick)*
- 🔧 `.cmd` shims stay away from the no-shell spawn sites, and a mistyped `CEZ_CLAUDE_BIN` no longer breaks the terminal handoff. (#1064) *(@patzick)*
- 🐛 The launch folder is no longer listed as a project once the registry holds one — it is still served, so deep links keep resolving. (#1057) *(@patzick)*
- 🐛 A review-request burst spanning two poll boundaries launches one automation run instead of several. (#1056) *(@patzick)*
- 🐛 A cockpit save no longer drops the `cezar run` tasks another process wrote to the run index. (#1025) *(@matkowalski)*
- 🐛 A selected project's chevron and name sit on one background in the sidebar, hovering either lights the whole row, and the separate accent bar is gone. (#1119) *(@pat-lewczuk)*
- 🐛 A sheet's header text no longer runs underneath its close button — the primitive reserves the button's footprint, so no call site has to patch it. (#1118) *(@pat-lewczuk)*
- 🐛 The sidebar's Dashboard row matches All tasks — one height, one type scale and one violet icon, from a row skin the two now share. (#1116) *(@pat-lewczuk)*

## 🧪 Testing
- 🧪 The sidebar test targets the separate disclosure button #1018 introduced (fixes #1096). (#1097) *(@tayfuryldz)*
- 🧪 An end-to-end test pins the invariant that a resumed step keeps its own `bashAllowlist` (fixes #877). (#1006) *(@pat-lewczuk)*

## 📝 Specs & Documentation
- 📝 Live host resource telemetry — the Machine card in Settings → Resources. (#1035) *(@michal-codes)*
- 📝 A `SECURITY.md` with the vulnerability reporting policy, response targets and scope. (#1091) *(@pat-lewczuk)*
- 📝 Simplified and Traditional Chinese READMEs, with language navigation from the English one. (#1086) *(@michal-codes)*
- 📝 The README header names what cezar does — orchestrate hundreds of AI coding agents, 24/7. (#1088) *(@pat-lewczuk)*
- 📝 Browse Jira and Linear tasks alongside GitHub. (#1026) *(@matwiatrzyk)*
- 📝 A dispatch admission cap — an opt-in ceiling on how many children a dispatching task may admit. (#1033) *(@michal-codes)*
- 📝 Runner seam native backends — seam de-dup, codex providers, Gemini and Copilot over ACP. (#1030) *(@aleksanderw1992)*
- 📝 The README carries an Open Mercato Cloud banner. (#1063) *(@pat-lewczuk)*

## 🚀 CI/CD & Infrastructure
- 🚀 Code scanning is versioned in the repo as a CodeQL advanced-setup workflow on the `security-extended` suite, with test code out of scope. (#1092) *(@pat-lewczuk)*

## 👥 Contributors

- @matwiatrzyk
- @pat-lewczuk
- @michal-codes
- @patzick
- @matgren
- @matkowalski
- @tayfuryldz
- @aleksanderw1992

# 0.11.1 (2026-09-18)

## Highlights
A patch release that makes the cockpit tell the truth about what it is doing. A reply typed into a task that looks finished, but is still running, now reaches the live session instead of bouncing into the draft, and a turn parked on its own dispatched subagents stops reading as "needs you". Starting cezar in a folder no longer adds it to the project list you curated. Three more failures that all looked like "nothing is happening" are fixed: a stale poll lock that silenced every project for ten minutes, an OpenCode turn over five minutes parked under Needs you, and a provider disabled by an auth rejection nobody verified. Automations gain a PR-review trigger with account and skill pickers, a picked or dropped image keeps a named copy in the attachment library so a later task can name the file it means, and the server install stops emitting an nginx directive older servers reject while `server-deploy` fails when the service did not actually restart. The README is a short front page again — demo video, screenshots, a reference doc beside it — and it reads correctly on a phone.

## ✨ Features
- ✨ Starting cezar in a folder registers it only while your project list is empty, so a worktree or scratch checkout is served without joining the list you curated (fixes #872). (#774) *(@patzick)*
- ✨ Automations can trigger on PR reviews, and pick the agent account and skills a triggered run uses. (#1016) *(@patzick)*
- ✨ A picked or dropped image keeps a named copy in the project's attachment library, so a later task can refer to `architecture-v2.png` — clipboard screenshots stay out of it (fixes #960). (#1012) *(@matwiatrzyk)*

## 🐛 Fixes
- 🐛 A reply typed into a task that looks done, but is running, lands in the live session instead of bouncing into the draft. (#986) *(@patzick)*
- 🐛 A stale automations poll lock no longer silences every project for ten minutes (fixes #983). (#993) *(@pat-lewczuk)*
- 🐛 An OpenCode turn longer than five minutes no longer parks the run under Needs you (fixes #897). (#1005) *(@pat-lewczuk)*
- 🔐 A runtime auth rejection verifies itself before it sticks, so a provider is not disabled by a transient refusal. (#1014) *(@pat-lewczuk)*
- 🐛 A dispatching parent is told `--budget` is optional, so uncapped task trees stop inventing caps for their children. (#1015) *(@patzick)*
- 🐛 A turn parked on its own dispatched subagents stops reading as "needs you" (fixes #654, #933). (#995) *(@pat-lewczuk)*
- 🔧 The ubuntu-vps vhost no longer emits a standalone `http2` directive that nginx older than 1.25.1 rejects (fixes #910). (#994) *(@pat-lewczuk)*
- 🔧 `server-deploy` fails the deploy when the service did not actually restart (fixes #912). (#1009) *(@pat-lewczuk)*

## 📝 Specs & Documentation
- 📝 The README is a short front page again — demo video, screenshots and a mobile gallery — with the long reference moved to `docs/reference.md`. (#1013) *(@pat-lewczuk)*
- 📝 The README's link row and screenshot gallery read correctly on a phone. (#1022) *(@pat-lewczuk)*

## 👥 Contributors

- @patzick
- @pat-lewczuk
- @matwiatrzyk

# 0.11.0 (2026-09-15)

## Highlights
The cockpit learns to delegate: a running task may now dispatch other tasks with `cez task` and they report back into its session, which replaces the missions experiment. Automations come on by default in the same release, with a schedule as a second trigger kind beside the GitHub poll and a rebuilt surface to run them from. Around that, what you attach and what you type stop being disposable — every attachment lands in a per-project library under its own name, an unsent reply survives leaving the task, and the conversation finally carries a clock. The left drawer takes the order you drag it into and keeps it across browsers, a task can switch runner, model or account mid-thread without a handoff file, and a question from a mid-workflow step now pauses the workflow instead of being ignored. The phone gets a smooth transcript while an agent works, the task view stops burning CPU while one streams, and cloning a repository behind organization SAML walks you through authorization instead of printing a raw token.

## ⚠️ Breaking
- ⚠️ Automations are on by default, reversing the `CEZ_AUTOMATIONS=1` opt-in from #802 — only the exact value `CEZ_AUTOMATIONS=0` turns them off, and a GitHub poll left enabled and idle past its own lookback is re-baselined at boot rather than replayed, so an upgrade never launches a backlog of missed polls. (#985) *(@pat-lewczuk)*

## ✨ Features
- ✨ A running task may dispatch other tasks with `cez task` and they report back into its session, replacing the missions experiment. (#972) *(@pat-lewczuk)*
- ✨ An automation can run on a schedule as well as a GitHub poll — daily, weekdays, one weekday or every N hours, DST-safe in the cockpit's own zone — on a rebuilt Automations surface with week and day calendars, a template palette and creation from a prompt. (#985) *(@pat-lewczuk)*
- ✨ Every file you attach to a task lands in a per-project attachment library, under its own name (carries forward @Damian-Szczepanski's #929). (#957) *(@pat-lewczuk)*
- ✨ Drag the projects in the left drawer into the order you want, stored on the server so every browser agrees (fixes #952). (#953) *(@piotrchabros)*
- ✨ Switch a task's runner, model or account from the header badge, with its conversation carried over instead of a handoff file. (#954) *(@piotrchabros)*
- ✨ The task conversation has a clock: a stamp on each turn, how long the turn took, and a dated rule between days (fixes #941). (#942) *(@piotrchabros)*
- ✨ What you typed into a task is still there when you come back, across navigation and restarts (fixes #939). (#940) *(@piotrchabros)*
- ✨ The new-task base branch picker filters by name. (#973) *(@piotrchabros)*
- ✨ Copy a task's branch name straight from the thread header. (#956) *(@piotrchabros)*

## 🐛 Fixes
- 🐛 A question from a mid-workflow step now pauses the workflow instead of being ignored (supersedes #917). (#984) *(@piotrchabros, via @pat-lewczuk)*
- 🐛 The autonomous auto-continue nudge is reachable again, so an `#autonomous` run stops parking after its first turn. (#967) *(@pat-lewczuk)*
- 🐛 Opening a task, or watching one stream, no longer burns CPU and drops frames. (#966) *(@Igloczek)*
- 🐛 Cloning a repository behind GitHub organization SAML walks you through authorization and retries, instead of printing a raw token. (#968) *(@piotrchabros)*
- 🐛 The task conversation scrolls smoothly on a phone while the agent is working. (#965) *(@piotrchabros)*
- 🐛 Folded CPU and Mem columns stay folded while tasks sit in the queue (fixes #821). (#861) *(@wojciechszyjka)*
- 🐛 The composer's `/` skill menu scrolls to follow arrow-key navigation. (#809) *(@zawoj)*

## 📝 Specs & Documentation
- 📝 A task remembers every PR it has been associated with. (#839) *(@wojciechszyjka)*
- 📝 Every release entry is one line again, in 0.9.0's format. (#963) *(@pat-lewczuk)*

## 👥 Contributors

- @pat-lewczuk
- @piotrchabros
- @Igloczek
- @wojciechszyjka
- @zawoj
- @Damian-Szczepanski

# 0.10.1 (2026-09-04)

## Highlights
The cockpit gets easier to live in on a phone and harder to be wrong about. Pinned tasks keep the two or three you're actively working on at the top of the list, a follow-up can be sent to a different Claude login than the one that started it, and the composer now takes PDF, TXT and MD files the same way it's always taken a screenshot. The Claude model picker reads from your own CLI instead of a hand-written list, and a run's reference chips get several correctness passes: a conflicting PR now says so, a task can no longer borrow another repository's pull request as its own, and a stale review request or an "Update branch" click can no longer paint over a real rejection.

## ✨ Features
- ✨ Pin the two or three tasks you are actually living in — a per-project Pinned group above `Needs you` (fixes #935). (#938) *(@piotrchabros)*
- ✨ Continue a task on another agent account, not just another agent. (#924) *(@patzick)*
- ✨ The composer takes a PDF, TXT or MD file the same way it already takes a screenshot (fixes #950). (#951) *(@pat-lewczuk)*

## 🐛 Fixes
- 🐛 A question one closing brace short is now a card, not a wall of JSON (fixes #936). (#937) *(@piotrchabros)*
- 🐛 A pull request with merge conflicts no longer reads "ready to merge", and carries a Resolve conflicts button. (#904) *(@patzick)*
- 🐛 A task that opens its own PR keeps the chip for the PR it was working on. (#901) *(@patzick)*
- 🐛 A task can no longer be credited with a PR it only read about. (#901) *(@patzick)*
- 🐛 A reference chip on a task's own page links, in every project. (#901) *(@patzick)*
- 🐛 A pull request's own repository decides whether cezar trusts it, not just the URL (fixes #945). (#946) *(@pat-lewczuk)*
- 🐛 A stale review request, and GitHub's own "Update branch" merge, can no longer clear a real rejection. (#909) *(@patzick)*
- 🐛 Opening another project's task from All tasks or the sidebar no longer 404s until you reload. (#905) *(@patzick)*
- 🐛 The Changes tab's file tree scrolls on its own. (#918) *(@piotrchabros)*
- 🐛 The composer's skill picker can be cleared, and no longer haunts the next task. (#919) *(@pat-lewczuk)*
- 🐛 A resumed session keeps the tools its step was actually granted. (#928) *(@AGmakonts)*
- 🐛 Typing a Polish letter in the composer no longer sends a canned reply. (#943) *(@matgren)*
- 🐛 The Claude model picker lists what your own CLI actually offers (fixes #784). (#841) *(@wojciechszyjka)*
- 🐛 The GitHub tab's search finds an issue or PR whatever its state (fixes #730). (#732) *(@wojciechszyjka)*
- 🐛 Mobile task history reclaims the screen space its chrome was taking. (#764) *(@blabbler78)*
- 🐛 The run header's metadata row collapses behind a disclosure on phones, not the whole page (fixes #765). (#873) *(@pat-lewczuk)*
- 🐛 A fresh task started with a `/skill` command actually runs it. (#947) *(@matgren)*

## 🚀 CI/CD & Infrastructure
- 🚀 A CI re-run no longer fails the packaged-CLI e2e regardless of the diff. (#911) *(@wojciechszyjka)*

## 👥 Contributors

- @pat-lewczuk
- @wojciechszyjka
- @piotrchabros
- @blabbler78
- @matgren
- @AGmakonts
- @patzick

# 0.10.0 (2026-08-14)

## Highlights
The cockpit stops being one-project-at-a-time: All tasks shows every registered repo's work in a single filterable table, grouped by tags you give your repositories, and every PR or issue chip in cezar now says where that PR or issue stands. Alongside that, agent accounts let one project run on your work login and another on your personal one, `pi` joins claude, codex and opencode as a runner, and a task killed by a provider usage limit resumes itself when the window reopens.

## ⚠️ Breaking
- ⚠️ GitHub Automations are now opt-in via `CEZ_AUTOMATIONS=1` — they used to run for any project with a GitHub remote with no way to switch them off, and are off by default now, so every automations route answers `409` and `GET /api/v1/health` reports the new required `capabilities.automations` (fixes #801). (#802) *(@pat-lewczuk)*

## ✨ Features
- ✨ All tasks: one table for every project, grouped by the repository tags you give them. (#845) *(@patzick)*
- ✨ A task's PR or issue chip now says where that PR or issue stands. (#871) *(@patzick)*
- ✨ Agent accounts: run one project on your work login and another on your personal one.
- ✨ Handing an issue or PR to the agent can pick which account runs it. (#878) *(@patzick)*
- ✨ `pi` is a fourth agent backend. (#470) *(@pat-lewczuk)*
- ✨ A task killed by a provider usage limit resumes itself when the window reopens. (#778) *(@patzick)*
- ✨ Long sessions load progressively. (#739) *(@pkarw)*
- ✨ Foldable task table columns. (#743) *(@pkarw)*
- ✨ A General page for the project you are inside (`/p/<id>/settings`). (#772) *(@patzick)*
- ✨ Readable task names in the sidebar quick-list. (#789) *(@pat-lewczuk)*
- ✨ The agent badge shows the canonical model identity (fixes #546). (#833) *(@pat-lewczuk)*
- ✨ Toasts animate in and out from the top right. (#820) *(@pat-lewczuk)*
- ✨ Advanced users can opt out of repository-root run serialization with `CEZ_DISABLE_REPO_LOCK=1`. (#762) *(@dominikpalatynski)*

## 🐛 Fixes
- 🐛 `npx cezar-cli` starts again (fixes #851). (#852) *(@wojciechszyjka)*
- 🐛 Killing a run really kills it — the SIGKILL escalation no longer trusts `ChildProcess.killed` (fixes #844, #858). (#857, #867) *(@wojciechszyjka)*
- 🐛 The sidebar's Tools dot is green when cezar can actually start a task. (#884) *(@pat-lewczuk)*
- 🐛 The settings gear and the theme toggle stay inside the sidebar on a nightly build. (#879) *(@patzick)*
- 🐛 A malformed history response degrades instead of throwing mid-render (fixes #827). (#863) *(@wojciechszyjka)*
- 🐛 A task's diff stat means something again — it is anchored at the freshest base instead of a drifting branch name. (#782) *(@pat-lewczuk)*
- 🐛 The global Tasks page reacts to work happening in other projects.
- 🐛 A reference's status is shared across every surface again.
- 🐛 Opening the cockpit on your phone no longer rearranges it on your desktop. (#786) *(@patzick)*
- 🐛 Each task gets its own `TMPDIR`, preflighted (fixes #785). (#787) *(@pkarw)*
- 🐛 The composer reads git state from the project, not the folder cezar booted in (fixes #791). (#792) *(@sapersky)*
- 🐛 The `/new` header follows the run mode the composer resolved (fixes #793). (#835) *(@pat-lewczuk)*
- 🐛 A `CEZ:MONITORING` run resumes on its own again, and `/skill` expands on continuations (fixes #810, #811). (#812) *(@pat-lewczuk)*
- 🐛 "Mark all read" no longer stamps a run that is waiting out a usage limit (fixes #803). (#834) *(@pat-lewczuk)*
- 🐛 A legacy `claude-cli` runner id in `runs.json` stays parseable (fixes #547). (#832) *(@pat-lewczuk)*
- 🐛 OpenCode models are discovered, not hard-coded. (#799) *(@pat-lewczuk)*
- 🐛 Answers to an Ask reach the agent through idle teardown. (#758) *(@pkarw)*
- 🐛 `server-install` refuses to uninstall a registered project again (fixes #535). (#790) *(@andrzejewsky)*
- 🐛 `npm test` no longer opens a real Terminal window (fixes #824). (#825) *(@pat-lewczuk)*

## 🔧 Changed
- 🔧 Dropped the unused `KNOWN_PROVIDERS` export (fixes #548). (#831) *(@pat-lewczuk)*

## 🚀 CI/CD & Infrastructure
- 🚀 `npx cezar-cli@nightly` is always the trunk. (#876) *(@patzick)*
- 🚀 Allow releasing from `release/*` branches. (#780) *(@pat-lewczuk)*
- 🚀 Synchronize the repository-root lease test instead of racing a timer (fixes #797). (#800) *(@pat-lewczuk)*
- 🚀 Stop the JetBrains launcher case racing a real process (fixes #823). (#862) *(@wojciechszyjka)*
- 🚀 Give the health-topic probe waits a realistic budget (fixes #701). (#733) *(@wojciechszyjka)*

## 📝 Specs & Documentation
- 📝 Design spec for publishable Cezar React components. (#710) *(@andrzejewsky)*
- 📝 Spec for linked-PR chips on the GitHub Issues list. (#816) *(@sheeerth)*
- 📝 Disambiguate cezar (OSS) from the hosted team SaaS. (#883) *(@pat-lewczuk)*
- 📝 Add the missing root `LICENSE` file (MIT). (#796) *(@pat-lewczuk)*

## 👥 Contributors

- @pat-lewczuk
- @patzick
- @pkarw
- @wojciechszyjka
- @andrzejewsky
- @sheeerth
- @sapersky
- @dominikpalatynski

# 0.9.2 (2026-08-04)

## ⚠️ Breaking
- ⚠️ The HTTP API moved to `/api/v1` (`/api/v1/p/<projectId>/…` when project-scoped, `/api/v1/ws` for the WebSocket bus) and the unversioned `/api/*` spelling is gone — the bundled cockpit ships in lockstep, so only a script calling the API directly needs the `/v1`.

## ✨ Features
- ✨ The two mixed-format routes do real HTTP content negotiation — `GET /api/v1/repo/commit/:sha` and `GET /api/v1/runs/:id/files` honour `Accept` and answer `Vary: Accept`, additively, so every current caller's answer is byte-identical.
- ✨ Finished tasks now carry a read/unread marker, with an unread count on the Tasks nav item and a "Mark all read" sweep. (#767) *(@pat-lewczuk)*
- ✨ ⌘K searches the whole workspace — every project and every project's tasks — backed by the new `GET /api/v1/workspace/runs-index`.

## 🔧 Changed
- 🔧 Every mutating route is now visible to the typed client, `POST /api/v1/todos/:id/start` included.
- 🔧 Validation errors (`400 {error}`) are worded differently and now name the field; the `{ error: string }` shape and the 400 status are unchanged.
- 🔧 Every mutating route validates its body as route middleware rather than inside the handler, and 17 more routes validate their query and path params — behaviour unchanged by design.

## 🐛 Fixes
- 🐛 Running the test suite no longer wipes your project registry.
- 🐛 The registry survives a lost config file — a `config.json.bak` snapshot is restored when the config is missing, empty or corrupt.
- 🐛 Structured questions render as a form, not raw JSON (fixes #754). (#757) *(@pkarw)*
- 🐛 Subagent sessions render like the main thread (fixes #557). (#756) *(@pkarw)*
- 🐛 The task diff stat stops counting a repointed HEAD's branch (fixes #751).

## 👥 Contributors

- @pkarw
- @pat-lewczuk
- @patzick
- @andrzejewsky
- @sheeerth
- @wojciechszyjka

# 0.9.1 (2026-07-24)

## Highlights
A stabilization release that hardens single-project mode and sharpens the cockpit. Project edits and the registry are now correctly gated and isolated when `CEZ_SINGLE_PROJECT` is set (#625, #626), the diff and task commit list are virtualized for snappier scrolling on large runs (#599), and browser tabs finally carry project-aware titles (#543). Codex sessions read more clearly with labeled image-view tool calls and context compaction (#593, #596), while streamed deltas coalesce into whole text events (#633). A batch of run-fidelity fixes keeps task titles, issue-number provenance, and tool issue links accurate (#623, #539, #538).

## ✨ Features
- ✨ Project-aware browser page titles (fixes #543). (#592) *(@pkarw)*

## 🐛 Fixes
- ⚡ Settings → Agent accounts opens instantly — logins are warmed once at boot instead of probed per listing (2.5s → 12ms), and a disconnected answer is still re-checked within seconds.
- ✨ An added agent account can now be signed in from cezar — the row grows Connect and Check again, aimed at that account's own config dir.
- ✨ A task now says which agent, account and model produced it (`claude · Klaudiusz · opus`), naming the account its step actually spawned under.
- ✨ Settings → Agent accounts now sets the default agent, account and models once, not per repo — a project that has already chosen is never moved by it.
- ✨ Settings → Agents picks the default agent and its account in one flat list — `claude · Default`, `claude · Klaudiusz`, `codex`.
- ✨ The composer's runner pill now lists agents and logins as one flat list, so which subscription a task will bill is readable without opening anything.
- ⚡ `GET /api/v1/providers/status` no longer stalls for ~1–3s whenever its cache lapses — reads are stale-while-revalidate and the run gate re-checks a provider before refusing to start (817ms → 1–7ms).
- 🐛 `CLAUDE_CONFIG_DIR` is honoured by the Agent config pane, and the MCP listing reads `~/.claude.json` from the right place under an override.
- 🐛 `CEZ_CLAUDE_BIN` counts as "installed", so a host whose only Claude install is at a custom path is no longer reported as missing it.
- ⚡ Virtualize the diff and the task commit list. (#599) *(@patzick)*
- 🐛 Repair concatenated task titles (fixes #623). (#627) *(@pkarw)*
- 🐛 Prevent single-project registry leak (fixes #626). (#629) *(@pkarw)*
- 🔐 Gate project edits in single-project mode (fixes #625). (#630) *(@pkarw)*
- 🐛 Label Codex image view tool calls (fixes #593). (#631) *(@pkarw)*
- 🐛 Keep the composer's runner and model aligned. (#632) *(@pkarw)*
- 🔄 Coalesce codex/opencode streamed deltas into whole v1 text events. (#633) *(@pkarw)*
- 🐛 Link per-project resource limits (fixes #634). (#635) *(@pkarw)*
- 🐛 Preserve task title message boundaries. (#636) *(@pkarw)*
- 🐛 Label Codex context compaction (fixes #596). (#639) *(@pkarw)*
- 🐛 Avoid boot slug collisions (fixes #558). (#641) *(@pkarw)*
- 🐛 Track issue number provenance (fixes #539). (#642) *(@pkarw)*
- 🐛 Keep tool issue links display-only (fixes #538). (#643) *(@pkarw)*
- 🐛 Auto-refresh the team-repo cache so codex reviews use current skills. (#644) *(@pkarw)*

## 📝 Specs & Documentation
- 📝 Document `CEZ_SINGLE_PROJECT` mode. (#597) *(@pkarw)*

## 🚀 CI/CD & Infrastructure
- 🚀 Pin `CEZ_HOME` in specs that boot their own server. (#619) *(@pat-lewczuk)*
- 🚀 Cover detached launcher lifecycle (fixes #574). (#640) *(@pkarw)*

## 👥 Contributors

- @pkarw
- @patzick
- @pat-lewczuk

# 0.9.0 (2026-07-21)

## Highlights
The cockpit learns to delegate: a running task may now dispatch other tasks with `cez task` and they report back into its session, which replaces the missions experiment. Around that, what you attach and what you type stop being disposable — every attachment lands in a per-project library under its own name, an unsent reply survives leaving the task, and the conversation finally carries a clock. The left drawer takes the order you drag it into and keeps it across browsers, a task can switch runner, model or account mid-thread without a handoff file, and a question from a mid-workflow step now pauses the workflow instead of being ignored. The phone gets a smooth transcript while an agent works, the task view stops burning CPU while one streams, and cloning a repository behind organization SAML walks you through authorization instead of printing a raw token.

## ✨ Features
- ✨ Edit the coding agents' own config files (global vs local, raw + highlighted). (#418) *(@pkarw)*
- ✨ Canonical provider/model identity shared across runners (fixes #405). (#466) *(@pat-lewczuk)*
- ✨ Runner + model selection for the Continue flow (fixes #401). (#468) *(@pat-lewczuk)*
- ✨ AskUser structured questions across claude, codex & opencode (fixes #473). (#502) *(@pkarw)*
- ✨ Multi-project workspace — per-user registry, project-scoped cockpit, config migrations (fixes #520). (#521) *(@pkarw)*
- ✨ Discover PR/issue refs from skill report lines and GitHub links. (#534) *(@pkarw)*
- ✨ Grouped sub-agent display — Agents dock + drill-down sheet (fixes #474). (#550) *(@pkarw)*
- ✨ Render full timeline (commits, labels, merges) with per-commit CI markers (fixes #525). (#552) *(@pkarw)*
- ✨ Stack, edit and remove prompt messages on a queued run (fixes #472). (#553) *(@pkarw)*
- ✨ Link clone root to project settings (fixes #561). (#571) *(@pkarw)*
- ✨ Separate browse and checkout roots. (#572) *(@pkarw)*

## 🔒 Security
- 🔒 Guard the localhost API against CSRF and DNS rebinding (fixes #426). (#467) *(@pat-lewczuk)*

## 🐛 Fixes
- 📦 Never push a release commit to protected main. (#514) *(@pat-lewczuk)*
- 🔄 Stop GitHub nav item flickering — stale-while-revalidate forge probe. (#516) *(@pat-lewczuk)*
- 🔄 Resolve a stale local base ref to `origin/<base>` to stop phantom diffs. (#518) *(@pat-lewczuk)*
- 🐛 Skill pickers order most-used → project → global (fixes #519). (#523) *(@pkarw)*
- 🐛 Label Skill and Agent tool rows in the Session tab (fixes #529). (#532) *(@pkarw)*
- 🐛 Name the autosave trigger in the commit subject + refuse conflicted trees (#471). (#533) *(@pkarw)*
- 🐛 Keep reasoning text alive across replay and drop empty "Thinking" rows (fixes #528). (#536) *(@pkarw)*
- 🐛 A custom hand-off prompt extends the item context instead of replacing it (fixes #524). (#541) *(@pkarw)*
- 🐛 Preserve thinking across resumed steps (fixes #556). (#564) *(@pkarw)*
- 🐛 Isolate cross-backend continuation sessions (fixes #562). (#566) *(@pkarw)*
- 🔐 Default to full permissions (fixes #563). (#568) *(@pkarw)*
- 🔄 Refresh checkout root after save (fixes #567). (#569) *(@pkarw)*
- 🐛 Make picker tiers deterministic (fixes #555). (#570) *(@pkarw)*
- 🐛 Render reasoning snapshot arrays. (#573) *(@pkarw)*
- 🐛 Show queued task references immediately (fixes #554). (#578) *(@pkarw)*
- 🐛 Bridge subagents and native questions (fixes #565). (#579) *(@pkarw)*
- 🐛 Scope subtasks by session id (fixes #551). (#587) *(@pkarw)*

## 📝 Specs & Documentation
- 📝 Multi-project workspace — per-user `~/.cezar` registry, project-scoped cockpit, config migrations. (#517) *(@pkarw)*
- 📝 Grouped sub-agent display within a single session. (#522) *(@pkarw)*
- 📝 GitHub tab timeline events (commits, labels, merges) + per-commit CI markers. (#527) *(@pkarw)*
- 📝 Worktree file editing from the Files tab (#530). (#531) *(@pkarw)*
- 📝 Stack, edit and remove prompt messages on a queued run. (#537) *(@pkarw)*
- 📝 Correct the linting constraint — oxlint, not typescript-eslint. (#560) *(@patzick)*
- 📝 Discover latest Codex models. (#585) *(@pkarw)*

## 🚀 CI/CD & Infrastructure
- 🚀 Migrate to TypeScript 7 (native compiler). (#559) *(@patzick)*

## 👥 Contributors

- @pkarw
- @pat-lewczuk
- @patzick
