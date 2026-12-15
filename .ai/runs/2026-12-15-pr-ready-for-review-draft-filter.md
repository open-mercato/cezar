# Execution Plan: `pull_request.ready_for_review` event and 3-state draft PR filter

**Owner:** kmrosiek
**Branch:** `feat/pr-ready-for-review-draft-filter`
**Base branch:** `main`
**Engine:** `om-auto-create-pr` (steps: 6, `--loop: no`)

## Goal

Add the `pull_request.ready_for_review` GitHub automation event and a 3-state `filters.drafts` (`include` | `exclude` | `only`) pull-request draft filter so users can trigger automations when a draft PR becomes ready for review and control whether draft PRs match any PR automation.

## Scope

- **Contract & backend schemas:** `packages/contract/src/automations.ts`, `packages/cezar/src/automations/types.ts`, `packages/cezar/src/automations/validate-input.ts`, `packages/cezar/src/automations/prompts.ts`.
- **GitHub poller:** `packages/cezar/src/automations/github-poller.ts` — poll `ready_for_review` timeline events on open updated PRs, read `draft` on PR search hits, apply `draft:false`/`draft:true` on PR-only searches and `matchesFilters` on PR candidates, and deduplicate `pull_request.opened` + `pull_request.ready_for_review` for the same PR in a single poll.
- **Web cockpit & docs:** `packages/web/src/routes/automations/{editor-draft.ts,editor-github-fields.tsx,log.tsx}`, `packages/web/src/lib/automation-cli.ts`, `docs/site/content/docs/03-features/git-and-github/automations.mdx`.
- **Tests:** unit tests across `packages/cezar/src/automations/{github-poller,types,prompts}.test.ts` and `packages/web/src/{routes/automations/editor-draft,routes/automations/editor-github-fields,lib/automation-cli}.test.ts(x)`.

### Non-goals

- Changing existing stored automations' default behavior (omitted `filters.drafts` continues to include drafts).
- Adding CLI flags to `cez automation add` beyond existing `--label` / `--author` (JSON `create --file` carries `filters.drafts`, matching other extended filters).
- Modifying webhooks, tracker automations, or scheduled automations.

## Implementation Plan

### Phase 1: Contract, poller, validation, and prompts

- **1.1** Add `pull_request.ready_for_review` to `automationEventSchema` (bumping max events from 11 to 12) and add `automationDraftFilterSchema` (`include` | `exclude` | `only`) + `filters.drafts` to contract, storage, and input validation schemas.
- **1.2** Implement `ready_for_review` timeline polling, `draft` field parsing, `buildSearchQuery` / `matchesFilters` draft filtering, and same-poll `opened`/`ready_for_review` deduplication in `GithubPoller`.
- **1.3** Update `AUTOMATION_SCHEMA_REFERENCE` and `CREATE_AUTOMATION_SKILL_BODY` in `prompts.ts`, and add backend unit tests (`github-poller.test.ts`, `types.test.ts`, `prompts.test.ts`).

### Phase 2: Web editor, log filter, CLI export, and docs

- **2.1** Add `pull_request.ready_for_review` and `filters.drafts` to `editor-draft.ts`, `editor-github-fields.tsx` (3-state `Draft pull requests` selector), `log.tsx`, and `automation-cli.ts` (`flagExpressible`).
- **2.2** Update automation documentation (`docs/site/content/docs/03-features/git-and-github/automations.mdx`).
- **2.3** Add web unit tests for `editor-draft`, `editor-github-fields`, and `automation-cli`, and run the validation gate.

## Risks

- **Search query `draft:` qualifier on mixed queries:** GitHub's `draft:false`/`draft:true` implicitly narrows results to PRs only, so `buildSearchQuery` must emit it only when `family === 'prs'`, relying on `matchesFilters` for mixed issue+PR queries.
- **Same-poll duplicate launch on draft promotion:** When both `pull_request.opened` and `pull_request.ready_for_review` are selected with `drafts: 'exclude'`, promoting a recent draft makes it satisfy both sources in the next poll; `onePerPullRequest` must collapse them to the narrower `pull_request.ready_for_review`.
- **Backward compatibility:** Omitted `filters.drafts` must behave as `'include'` so existing automations do not change behavior on upgrade.

## Progress

PR: #2873

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Contract, poller, validation, and prompts

- [x] 1.1 Add `pull_request.ready_for_review` and `filters.drafts` to contract and backend schemas — 1fcd1abd5
- [x] 1.2 Implement `ready_for_review` polling and 3-state draft filtering in `GithubPoller` — 1fcd1abd5
- [x] 1.3 Update automation prompts reference and add backend unit tests — 1fcd1abd5

### Phase 2: Web editor, log filter, CLI export, and docs

- [x] 2.1 Wire `pull_request.ready_for_review` and `filters.drafts` into web editor, log, and CLI helper — 0590ae963
- [x] 2.2 Update GitHub automations documentation — 0590ae963
- [x] 2.3 Add web unit tests and verify validation gate — 0590ae963
- [x] Post-review fix: keep `createAppParts` under TS7056 (`server.ts`) and merge latest `origin/main` — c1bb0a25b, 397b8e4b8
