# Execution plan — fix OpenCode 2.x auth probe reviving background daemon

## Goal

Stop Cezar's OpenCode authentication probe from reviving OpenCode 2.x's persistent background daemon (`opencode serve --service`) on macOS by probing with `auth list --standalone --format json` first and falling back to plain `auth list` only when OpenCode 1.x explicitly rejects `--standalone` or `--format`.

## Scope

- `packages/cezar/src/core/provider-auth.ts` — invert OpenCode `statusArgs` / `openCodeFallbackArgs`, restrict fallback to rejected-flag errors, and memoize confirmed OpenCode 1.x executables per `ProviderAuthService` instance with eviction if output stops matching 1.x.
- `packages/cezar/src/core/provider-auth.test.ts` — update primary-arg expectations and add unit tests for OpenCode 2.x primary probing, OpenCode 1.x fallback + memoization + upgrade eviction, and no fallback on non-flag failures.
- `.ai/runs/2026-12-23-fix-opencode-standalone-auth-probe.md` — this execution plan.

## Non-goals

- Modifying `server.ts`, runner implementations, or unrelated provider descriptors.
- Changing `parseOpenCodeStatus()` / `parseOpenCodeJson()` parsing semantics.

## Implementation Plan

### Phase 1: Invert OpenCode auth probe and validate

- **1.1** Invert OpenCode `statusArgs` to `['auth', 'list', '--standalone', '--format', 'json']`, restrict `openCodeFallbackArgs` to rejected `--standalone`/`--format` errors, memoize confirmed OpenCode 1.x executables per `ProviderAuthService` instance, and update/add unit tests in `provider-auth.test.ts`.
- **1.2** Run the full configured validation gate (`npm run typecheck`, `npm test`, `npm run test:unit`, `npm run build`, `npm run test:package`).
- **1.3** Complete code review (`om-auto-review-pr`), normalize PR body/labels, post outcome summary, and flip PR to ready.

## Risks

- An OpenCode 1.x build using an unusual CLI flag-rejection phrasing could miss `REJECTED_OPENCODE_STANDALONE_FLAGS`; mitigated by matching yargs/commander/clap/cobra wordings (`unknown|unrecognized|unexpected|invalid` + `option|argument|flag` + `standalone|format`) after stripping ANSI sequences.
- In-place upgrade from OpenCode 1.x to 2.x while Cezar is running could reuse a memoized legacy entry once; mitigated by clearing `openCodeLegacyExecutables` whenever plain `auth list` stops returning 1.x output.

## Progress

PR: #3119

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Invert OpenCode auth probe and validate

- [x] 1.1 Invert OpenCode auth probe order, narrow fallback, memoize 1.x executables, and add unit tests — f1486b2ce
- [x] 1.2 Run full validation gate — 47f2acff4
- [x] 1.3 Complete code review and finalize PR — 47f2acff4
