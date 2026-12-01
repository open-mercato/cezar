# New view: dry-run fixtures

Click through every page of the workspaces-and-goals view offline, with no agent CLI and no network.

```bash
npm run dev:fixtures            # full (default)
npm run dev:fixtures existing   # an existing user's first visit: managers and automations, no goals
npm run dev:fixtures first      # first run: an empty home, agents and GitHub signed out (every step)
npm run dev:fixtures first-ready  # first run with the agent and GitHub already signed in (straight to the goal)
```

The launcher reseeds `~/.cache/cez/new-view-fixtures/<scenario>` on every start, so a click that changes data
(answer, merge, pause) is undone by restarting. It then boots the same API + Vite pair as `npm run dev`,
with `CEZ_HOME` set to that directory, `CEZ_DRY_RUN=1`, and skill updates, telemetry and the banner off. It
prints the new view's URL (`http://localhost:<port>/w`) and opens it.

The server boots on a fixture repo (`--repo`), never this checkout. Booting here would register this repo in the
fixture home, and the second process would recover this repo's live tasks.

To seed by hand:

```bash
npx tsx packages/cezar/scripts/new-view-fixtures.ts --home /tmp/nv --scenario full [--force]
CEZ_HOME=/tmp/nv CEZ_DRY_RUN=1 npm run dev:server -- --repo /tmp/nv/projects/docs-site
```

The seeder refuses your real `~/.cezar` and your home directory. It also refuses a non-empty directory unless
`--force` is passed, and `--force` only replaces a directory it seeded before (marker file `.new-view-fixtures`).
Every file goes through the real stores (`ManagerStore`, `GoalsStore`, `registerProject`) or their zod schemas
(`runRecordSchema`, the automation file schemas, `managerMessageSchema`). The run index is read back through
`RunStore` and the cold reader before the seeder exits. Timestamps are relative to the moment you seed.

No new `CEZ_*` variable.

## Projects (full and existing)

Four git repos under `<home>/projects`, each on `main` with one commit, registered in the fixture home:
`storefront`, `orders-api`, `mobile-app`, `docs-site`.

**`docs-site` is the boot project, and it holds only settled tasks.** At boot, the server's recovery
revives or fails the boot project's queued, running and waiting runs. Other projects are read cold, so their
live states stay as seeded. Opening a project page in Classic builds that project's context and recovers it.
After that, its running and queued fixtures move on: dry-run tasks finish within seconds. Restart
`dev:fixtures` to get them back.

## Tasks: every task state (full and existing)

| Task | Project | Run shape | Task state | Exercises |
| --- | --- | --- | --- | --- |
| Add VAT breakdown… / Regenerate App Store screenshots | storefront / mobile-app | `queued` | Queued | queued row, goal active count |
| Wire checkout v2… / Draft the 3.4 release notes | storefront / mobile-app | `running`, started by a manager | In progress | live row, "started by" |
| Fix flaky checkout e2e on CI (PR #214) | storefront | `running` + `activity: monitoring` | In progress | monitoring / waiting-on-CI badge |
| Checkout error messages: pick a tone / Android crash on resume | storefront / mobile-app | `waiting` + `askParked` + `awaitingAnswerSince` | Waiting on you | task question, waiting count |
| Retry policy for outgoing webhooks | orders-api | `failed` + `awaitingAnswerSince` (the after-restart form) | Waiting on you | waiting from a failed run |
| Checkout v2 summary step (#212), Partial refunds (#88), iOS 18 warnings (#341), getting-started (#57) | several | `review` + PR | Waiting on you | review rows with PR links |
| Cart rounding (#198), dark mode (#322), tablet (#330), auth review (#79), API reference (#52), automation runs | several | `done` | Done | done goals, history |
| Bump Playwright, Fix broken links, Nightly e2e failing, Review PR #90 | several | `failed` + error | Failed | failure line |
| Benchmark Postgres 16, Try Algolia DocSearch | orders-api / docs-site | `cancelled` | Cancelled | cancelled row |
| Migrate orders schema, Offline queue, Embed setup video | several | `waiting` + `idleClosedAt` | Closed after inactivity | reopen affordance |
| Refactor the product image loader | storefront | `failed` + `autoResumeAt` (+3 h) + `usageLimitHolds` | In progress (usage limit) | usage-limit resume |

## full

Four workspaces (managers). Each has chat, memory and goals.

| Workspace | Projects | Goals | Notable |
| --- | --- | --- | --- |
| **Delivery** | storefront, orders-api | Ship checkout v2 (once, active, 7 tasks, goal memory + goal chat) · Keep main green (ongoing, routines: Morning PR sweep job + Nightly e2e automation) · Move orders to Postgres 16 (once, **paused**, its Replica lag job paused with it) · Fix cart rounding (once, **done**) | open **CEZ:ASK** card "Error tone" (`checkout-tone`), **pending merge** proposal for storefront #212, a done merge (#198), job turns done / failed (`error`) / cancelled (`stopped`), an automation report, a task report, an agent-switch notice, and a **usage-limit hold** (`state.chain`: Claude held, Codex answering). 6 unread. |
| **Mobile app** | mobile-app | Release 3.4 (once, goal setting mergeProposals=card) · Crash-free sessions (ongoing, routine: Crash triage automation) · Dark mode (**done**) · Tablet layout (**done**) | enabled job and a disabled job, neither linked to a goal; mergeProposals=chip |
| **Reviews** | storefront, orders-api, mobile-app (read access) | Review every PR within a day (ongoing, routines: Review new PRs automation + Review digest job) · Security review of auth (**done**) | watch cadence 60 min; a failed digest job turn |
| **Docs site** | docs-site | One-page getting started (once, active) · API reference from OpenAPI (**done**) | no jobs; the link-check and digest automations are not linked to any goal |

Routines (`GET /workspace/managers/:id/routines`):

| Routine | Enabled | Linked goal | Run outcomes in its log |
| --- | --- | --- | --- |
| job `morning-sweep` (Delivery) | yes | Keep main green | done ×2, failed |
| job `dependency-check` (Delivery) | no | none | cancelled |
| job `replica-lag` (Delivery) | no | Move orders… (pausedWithGoal) | none |
| automation `storefront:nightly-e2e` (schedule, daily 02:00) | yes | Keep main green | done ×2, **failed ×2**, **cancelled** |
| automation `storefront:triage-issues` (GitHub `issue.opened`) | no | none | manual run |
| automation `orders-api:review-prs` (GitHub `pull_request.opened`) | yes | Review every PR… | done, nothing, **failed ×3** (rate-limited, error, task failed), **cancelled** |
| automation `mobile-app:crash-triage` (GitHub, label `crash`) | yes | Crash-free sessions | done, **failed**, **cancelled** |
| automation `docs-site:link-check` (schedule, daily 03:30) | yes | none | **failed ×2**, **cancelled** |
| automation `docs-site:docs-digest` (schedule, weekly) | no | none | none |
| jobs `store-reviews` (on), `beta-feedback` (off) (Mobile) and `review-digest` (Reviews) | | see above | done / failed |

Automations show in every workspace connected to their project, because the read model lists them per
connected project. `review-prs` therefore appears in Delivery (unlinked) and in Reviews (linked).

## existing

The same four projects and all the tasks above. There are two workspaces, **Delivery** and **Mobile app**,
with their jobs, chat (open question, pending merge and usage-limit hold included) and memory. There are
four automations: `nightly-e2e`, `review-prs`, `crash-triage` and `link-check`. **There are no goals.** This
drives the first-visit review (`#uc=existing`, ob-auto, ob-managers): managers become workspaces, jobs and
automations become routines, and open tasks are grouped under suggested goals. `link-check` lives in
`docs-site`, which neither workspace connects, so it is an automation with no workspace.

## first

The home is empty apart from one unregistered repo, `projects/my-app`. No managers, goals or automations
exist. The server registers `my-app` when it boots, as a first `cezar` run does. This drives the first-run
flow (`#uc=first-ready`, "Start from nothing").

## First run: signed-out agents and GitHub

`first` sets two dry-run-only knobs (documented in `.env.example`): `CEZ_MOCK_PROVIDERS_SIGNED_OUT=claude,codex`
starts those agents signed out, and a Sign in "succeeds" a few seconds later without opening a terminal;
`CEZ_MOCK_GITHUB_SIGNED_OUT=1` reads GitHub as not connected until the fake GitHub login (code `DRY1-RUN2`)
approves. Restart to replay. `first-ready` leaves both signed in.
