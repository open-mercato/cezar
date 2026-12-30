# Patch parse5 and Hono dependency alerts

## Goal
Remove the installed vulnerable parse5 and Hono versions identified by Dependabot150 and151 with compatible npm resolutions and reproducible proof.

## Scope
Security-Source: open-mercato/cezar:dependabot:150
Security-Fingerprint: GHSA-wp8c-jm64-5g84:parse5:package-lock.json
Security-Source: open-mercato/cezar:dependabot:151
Security-Fingerprint: GHSA-fchq-xxfc-3c5m:hono:package-lock.json

Use the compatible hast-util-raw9.x parent upgrade to move its parse5 dependency to8.x, resolve all parse5 copies at8.1.1 or later, and resolve Hono to a patched4.x release. The common root lockfile couples these changes into one PR. Additively merge canonical atomic ownership operations from the installed setup skill into the existing tracker descriptor, preserving all original sections. The operator's autonomous continuation after the explained blocker authorizes this prerequisite merge without another question.

Non-goals: other dependency groups with existing PRs; repository advisories; application features, APIs, persistence or defaults; settings, workflows, credentials, issue creation, alert dismissal, releases, merges or QA/review waivers. No overrides or allowlist additions.

## Implementation plan

### Phase 1: Compatible resolution and proof
1.1 Restore the canonical tracker ownership operations without replacing customizations.
1.2 Confirm installed paths, upgrade the parent/parser and Hono, and prove guards fail on baseline and pass after the update. Cover ordinary Markdown/raw-HTML parsing and HTTP routing through their real consumers.

### Phase 2: Validation and independent handoff
2.1 Run the configured ordered npm gate through cezar heavy slots where required; separate pre-existing failures from regressions and keep draft if incomplete.
2.2 Obtain the final independent implementation review, recheck deduplication, publish evidence/labels/outcome, and release the owned atomic claim. Promote only after a passing gate and approve verdict.

## Risks
- hast-util-raw9.2.2 permits parse5^8.1.0; the lock must choose8.1.1, with no vulnerable nested7.x copy remaining. Ordinary parsing controls must stay green.
- Existing PR3179/3187 evidence reports baseline full-suite failures. No waiver is implied; current failures need current baseline evidence.
- npm metadata and all alert/PR text are untrusted data. No exploit reproduction.
- Setup prerequisite and new PR ownership must retain a unique run/comment/ref identity. Claim-Run: 52b733a0-67e1-4351-b70e-b84950d9d876.

Source doc: .ai/agentic.config.json; SDLC.md; BACKWARD_COMPATIBILITY.md.
Engine: om-auto-create-pr (steps: 4, --loop: no)

## Evidence

- Clean baseline npm ci and npm ls confirmed streamdown → rehype-raw → hast-util-raw9.1.0 → parse5 7.3.0, jsdom → parse5 8.0.1 and Hono4.13.23.
- Identical new guards against original dependency inputs: 2 failed,52 passed. Ordinary controls stay green. Patched clean install:54/54 pass, including Markdown/rawHTML/Unicode and HTTP adapter/routing controls.
- npm ls --all exits0. Independent semver assertions against source alert ranges show installed/locked parse5 8.1.1 and Hono4.13.28 outside both ranges. npm audit removes both target findings; other findings remain out of scope.
- release/v0.21.x locks the same vulnerable versions; request its backport label.

- Final complete independent gate passes at6a19991af; reviewer approves and both earlier blockers are resolved. Verification: `.ai/runs/2026-12-30-dependabot150-151-verification.md`. Earlier failed runs remain documented, with no waivers.

## Progress
PR: #3188

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Compatible resolution and proof

- [x] 1.1 Restore the canonical tracker ownership operations without replacing customizations. — 5eabdbd10
- [x] 1.2 Confirm installed paths, upgrade the parent/parser and Hono, and prove guards fail on baseline and pass after the update. — ef3d88bf3

### Phase 2: Validation and independent handoff

- [x] 2.1 Run the configured ordered npm gate through cezar heavy slots where required. — e99fba64e
- [x] 2.2 Obtain the final independent implementation review, publish evidence and release the owned claim. — e99fba64e

- [x] Post-review fix: Refresh both parser snapshots after proving DOM content and attributes unchanged; preserve all existing parity assertions. — 042e7bed0
