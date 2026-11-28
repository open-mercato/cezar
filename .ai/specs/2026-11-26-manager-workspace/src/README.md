# Prototype sources

The pages one folder up (`manager-goals-desktop.html`, `index.html`, `round-1-overview.html`) are built from these files. Edit here, never the built pages.

- `parts/goals.js`: the prototype (world data, rendering, actions, and the `UC` scenario list).
- `parts/goals.css`, `parts/svg.html`: styles and icons.
- `parts/build_goals.py`: builds the pages; its `USE_CASES` is the scenario list shown in the index.
- `test/smoke.mjs`: drives scenarios in headless Chrome; `test/csp-run.mjs` runs them under the asset viewer's sandbox.

Run from this folder. Check only the scenarios a change touches; it takes seconds:

    python3 parts/build_goals.py /tmp/proto
    node test/smoke.mjs file:///tmp/proto /tmp/proto-shots manytasks,notify

Publish to the task's assets and this spec folder:

    python3 parts/build_goals.py .. "$CEZ_ARTIFACTS_DIR"

The whole suite (no ids, about 2.5 minutes) and `node test/csp-run.mjs /tmp/proto /tmp/proto-csp` are for closing a round.
