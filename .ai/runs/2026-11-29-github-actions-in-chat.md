# GitHub Actions in task chat

## Goal

Show the GitHub Actions runs the agent starts or watches directly in the task conversation. A row starts with the workflow name and status. Expanding it shows job results and the original agent commands.

Source doc: .ai/prototypes/discovery/chat-actions/revision-002/README.md at 6b1a14b10 (task prototype)

## Scope

Use explicit run IDs from `gh run watch`, `gh run view`, or the successful dispatch response. Group repeated references and preserve command output. Hydrate job and run status through the project's read-only GitHub integration. Keep the thread UI useful on saved runs and in dry run. Exclude workflow mutations, uncorrelated guesses from recent runs, and remote job-log downloads.

## Implementation plan

1. Detect workflow runs from normalized tool activity and define a typed, opt-in status read for the project.
2. Render one compact group within the turn with expandable runs, jobs, and command history. Verify the task-thread path and fallback behavior.

## Risks

A dispatch on an older GitHub or gh may return no run ID. Wait for a later concrete reference. A shell tool's exit status is independent of the GitHub workflow conclusion. GitHub traffic requires the operator's opt-in and is bounded by the visible thread and cache. Read failures retain the last observation.

The GitHub tracker descriptor in `.ai/trackers/github.md` lacks the atomic claim operations required by `om-auto-review-pr`. The draft stays open for review.

The full Vitest run finished with three failed tests and two worker startup timeouts. All 32 tests in the five affected files passed on the focused rerun. The full-run result keeps the validation gate open.

## Browser verification

The built cockpit replayed two runs, grouped repeat references, showed failed and skipped jobs, and reopened the original commands. The [desktop and mobile screenshots](https://github.com/open-mercato/cezar/pull/2568#issuecomment-7252832967) were captured from the fixture. With live status enabled, a stubbed API response changed from In progress to Succeeded after the 30-second refresh. The GitHub payload schema also accepted the response from an existing run on this PR.

## Local validation

`npm run typecheck`, `npm run test:unit`, `npm run build`, and `npm run test:package` completed successfully. The focused GitHub and chat suites passed 287 tests. The route inventory test passed after the status endpoint was documented.

## Progress

PR: #2568

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Observe workflow runs

- [x] 1.1 Add run detection and the status read — d2e5016d3

### Phase 2: Show workflow runs in chat

- [x] 2.1 Render and verify the thread widget — a32d269e2
