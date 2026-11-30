# Prototype sources

The pages one folder up (`manager-goals-desktop.html`, `index.html`, `round-1-overview.html`) are built from these files. Edit here, never the built pages.

- `parts/goals.js`: the prototype (world data, rendering, actions, and the `UC` scenario list).
- `parts/reviews.js`: the Reviews workspace (assisted review); `parts/phone.js`: the phone layout. The build inlines both into goals.js at their markers, so they share one world, state and scenario list.
- `parts/goals.css`, `parts/svg.html`: styles and icons.
- `parts/build_goals.py`: builds the pages; its `USE_CASES` is the scenario list shown in the index.
- `parts/devbar.html` and `parts/design.html`: the PROTO bar and Design mode (pinned comments in localStorage, copied as Markdown). Only deploy builds (`--deploy`) carry them.
- `test/smoke.mjs`: drives scenarios in headless Chrome; `test/csp-run.mjs` runs them under the asset viewer's sandbox.

Run from this folder. Check only the scenarios a change touches; it takes seconds:

    python3 parts/build_goals.py /tmp/proto
    node test/smoke.mjs file:///tmp/proto /tmp/proto-shots manytasks,notify

Check the phone layout with the same flows (narrow viewport, phone page):

    PHONE=1 node test/smoke.mjs file:///tmp/proto /tmp/phone-shots ar-draft,tour

Publish to the task's assets, this spec folder and the static site:

    python3 parts/build_goals.py .. ../site "$CEZ_ARTIFACTS_DIR"

Temporary preview on Cloudflare (static assets only, with the prototype control bar from `parts/devbar.html`). `cf` names the Worker after the folder it deploys, so build into a folder called `cezar-manager-prototype`, outside the repository (cf writes `.cloudflare/` into it). Use the global `~/.vite-plus/bin/cf`, the copy that is signed in:

    D=/tmp/cfdeploy/cezar-manager-prototype
    python3 parts/build_goals.py --deploy "$D" && (cd "$D" && cf deploy .)
    # https://cezar-manager-prototype.patzick.workers.dev
    cf workers delete cezar-manager-prototype   # removes it when done

`../wrangler.jsonc` describes the same Worker for `wrangler deploy` (assets from `../site`); cf does not read it.

The whole suite (no ids, about 2.5 minutes) and `node test/csp-run.mjs /tmp/proto /tmp/proto-csp` are for closing a round.

## Classic and the manager preview

The manager view is a preview: only a presentation and connection layer over the models cezar already has (tasks, workflows, automations, projects). Nothing is migrated away or deleted; the manager view only adds its own settings (workspaces, goals, managers, jobs that point at automations). Global Settings › View switches back to Classic at any time, and anything made in either view shows up and keeps working in the other. `parts/classic.js` is the Classic stand-in over the same prototype data.

## Jobs

A goal's job is a project automation linked to the goal (recommended model, 30 Nov): adding one creates the automation paused in the goal's project with its reports pointed at the goal; turning it on is an approval; when the goal is done its automations pause, and reopening resumes them. A light check is an automation with check steps only. A manager's saved job (`cez manager job add`) is the goal manager's own check-in cadence, not a goal job. Gaps: report links name a manager today, automations are per project, and check-only runs still appear as runs.

