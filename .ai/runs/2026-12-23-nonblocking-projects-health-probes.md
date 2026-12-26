# Non-blocking `/api/v1/projects` and `/api/v1/health` probes

Engine: om-auto-create-pr (steps: 5, --loop: no)

## Goal

Prevent `GET /api/v1/projects` and `GET /api/v1/health` from stalling under heavy disk/CPU load by bounding git metadata probes, adding SWR + single-flight + tracker caching to project probes, and keeping `/api/v1/health` non-blocking once warm.

## Scope

- `packages/cezar/src/server/git.ts` and `packages/cezar/src/server/git.test.ts` — opt-in `timeout` for `getRepoInfo` (untimed by default); a timeout rejects with `GitProbeTimeoutError` so callers keep their cached repo instead of reading "not a repo".
- `packages/cezar/src/workspace/projects.ts` and `packages/cezar/src/workspace/projects.test.ts` — 30 s `PROBE_TTL_MS`, single-flight `probeInFlight`, stale-while-revalidate, cached tracker classification inside the per-root probe, and generation-detaching `clearProjectProbeCache()`.
- `packages/cezar/src/server/server.ts` (health section `:2450-2635`) and `packages/cezar/src/server/health-topic.test.ts` — non-blocking `detectEnvironment()` refresh once `healthCache` is warm, fast-field refresh with short `getRepoInfo` timeout past `HEALTH_MAX_STALE_MS`.

Non-goals: `disk-space.ts`, `provider-auth.ts`, `git-worktree.ts`, `runs/store.ts`, heavier git commands (`getDiff`/`getLog`/`getCommit`/`getStatus`/`getBranches`), or changes outside the health section of `server.ts`.

## Implementation Plan

### Phase 1: Bounded probes and non-blocking endpoints

1.1 Add an opt-in `timeout` (rejecting with `GitProbeTimeoutError`) to `getRepoInfo`, passed only by the health fast path and the project probe, in `packages/cezar/src/server/git.ts` with tests.
1.2 Add 30 s TTL, single-flight, stale-while-revalidate, cached tracker detection, and generation-detaching `clearProjectProbeCache()` in `packages/cezar/src/workspace/projects.ts` with tests.
1.3 Keep `GET /api/v1/health` non-blocking on slow `detectEnvironment()` once `healthCache` is populated while refreshing fast fields (`repo`, `config`, `workspaceSummary`, `diskHealth`) past `HEALTH_MAX_STALE_MS`, with tests.

### Phase 2: Full validation and PR delivery

2.1 Run full configured validation gate (`typecheck`, `test`, `test:unit`, `build`, `test:package`).
2.2 Run authoritative `om-auto-review-pr` pass, address any actionable findings, finalize PR body/labels, and promote to ready.

## Risks

- Direct on-disk tracker file mutations outside cockpit HTTP routes now wait up to `PROBE_TTL_MS` (30 s) or an explicit `clearProjectProbeCache()` call; cockpit tracker routes already call `clearProjectProbeCache()` via `trackerChanged()`.
- Under extreme disk I/O where `getRepoInfo` exceeds the 600 ms fast health timeout, `/api/v1/health` preserves the last known `repo` until the background full/next probe settles rather than falsely flipping `repo` to `null`.

## Progress

PR: #3120

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Bounded probes and non-blocking endpoints

- [x] 1.1 Add bounded timeouts to lightweight git metadata probes — 6f920722b
- [x] 1.2 Add SWR, single-flight, and cached tracker detection to project probes — 6f920722b
- [x] 1.3 Make `/api/v1/health` non-blocking on slow `detectEnvironment()` once warm — 6f920722b
- [x] Pre-gate hardening: guard zero git timeouts, remove non-null assertion in `healthSnapshot`, add timer-jitter margin — 6fc166587

### Phase 2: Full validation and PR delivery

- [x] 2.1 Run full configured validation gate — 6fc166587
- [x] 2.2 Complete authoritative code review and finalize PR — 6fc166587
