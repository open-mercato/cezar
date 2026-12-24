# Patch mobile cross-spawn command injection

Goal: remove the vulnerable cross-spawn resolution from the mobile build tooling through a compatible patched version.

Scope: `packages/mobile/package-lock.json` only for product changes, plus this execution plan. The mobile app is intentionally separate from the root npm workspaces. Its existing parent `@ionic/utils-subprocess` accepts cross-spawn `^7.0.3`; a patched 7.1.2 needs no manifest change or override.

Sources: open-mercato/cezar Dependabot alerts 126, 138, 140; GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f. Security fingerprint: cross-spawn:packages/mobile/package-lock.json.

Non-goals: other dependency groups, Rust or Windows platform migrations, production code/API/state/default/env changes, issues, repository settings/workflows, merges, automerge, alert dismissal or advisory publication.

Implementation plan:
1. Confirm current alert identities, main, vulnerable dependency path and no existing mobile remediation claim/PR; publish this tracked plan on the existing isolated cezar task branch and open a draft PR.
2. Acquire the canonical atomic PR lock; update only cross-spawn to 7.1.2; verify before/after removal and compatible parent range. Clean-install mobile dependencies, check actual installed resolution and exercise the subprocess parent/Capacitor CLI.
3. Run mobile checks/tests and the five configured root commands in order, record exact results and limits, and obtain an independent review on the existing final-review task. Keep draft on incomplete verification; otherwise publish evidence/labels, promote ready and release only this run's claim.

Risks: the vulnerability affects Windows build tooling. Linux installed-path/smoke checks and source-version interval proof do not claim native Windows exploit reproduction. Existing remediation PRs cover other manifests and are preserved. User continuation authorizes completing implementation autonomously: a run-local descriptor upgrade loads the exact installed canonical atomic helper bodies from `om-setup-agent-pipeline/references/trackers/github.md`, with provenance hashes in task Assets. This uses create-only refs and expected-SHA release, never comment fallback; repository config/settings/workflows remain unchanged. The two-task dispatch limit is preserved by continuing the existing independent reviewer. No installation/build toolchain is introduced into the published CLI.

## Progress

PR: #2734

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Ownership and remediation

- [x] 1.1 Publish plan and claim the dedicated draft PR — eb6ca5c82164eb9f5c00962963de78bf40182788
- [x] 1.2 Patch and verify the mobile dependency resolution — 6b08a0e7acc1840dc4ebd8ed17096a82035f64a4

### Phase 2: Validation and review

- [x] 2.1 Run ordered validation and independent review — 022e3e750b7725bd176ea7f26a79961f53373109
- [x] 2.2 Publish verified outcome and release ownership

Final evidence: `.ai/runs/2026-12-09-mobile-cross-spawn-verification.md`. All five configured gates pass; 20,363 unit/component tests (16 existing skips), 58 core tests, build/check:pack and 37 package tests. Independent final [APPROVE](https://github.com/open-mercato/cezar/pull/2734#pullrequestreview-6256602528) on 022e3e750 clears B1; GitHub rejected author self-approval, so this is a COMMENTED independent verdict, not native approval. Final bookkeeping changes only these Markdown records; product/source/config hashes remain identical to the validated head. Ready promotion and exact-owner claim release are the final publication transaction; no merge or automerge. Eligible GitHub approval and current-head checks still gate merge.
