# Patch the docs Mermaid dependency

Goal: remove Dependabot149 (GHSA-mc5p-3gj7-h877) from the documentation dependency graph with a compatible es-toolkit resolution.

Scope: docs/site/package-lock.json, its security-test script and focused tests, plus the installed pipeline's canonical missing GitHub ownership operations in .ai/trackers/github.md. Existing custom operations remain unchanged. The user explicitly requested autonomous continuation after the descriptor blocker; use an additive merge of the canonical installed operations as the reversible prerequisite.

Source doc: .ai/runs/2026-11-20-dependabot-next16-4-5.md (independent docs lock/install and validation pattern).
Security-Source: open-mercato/cezar:dependabot:149
Security-Fingerprint: GHSA-mc5p-3gj7-h877:es-toolkit:docs/site/package-lock.json
Claim-Run: 96c046fd-1b28-4b43-b2f2-888443cdf286
Engine: om-auto-create-pr (steps: 4, --loop: no)

## Scope decisions

Current main94d02cc81 has docs es-toolkit1.52.0 via Mermaid12.2.0 (^1.45.1). Patched1.53.1 exists. Keep Mermaid's major and manifest range, update the transitive resolution within that range, and do not add a direct dependency or override. Confirm installed resolution and ordinary Mermaid parsing after installation.

Open broad PR1253 already proposes patched Undici, Vitest, source-map-js and PostCSS, in addition to the narrower Vite/router PRs. Skip those duplicate groups. The docs es-toolkit group is disjoint. No active task currently claims it. The advisory automation is running, so recheck overlap immediately before publication.

Non-goals: root dependency lock/manifest changes, new GitHub issues, advisories, exploit reproduction, alert dismissal, workflow/settings changes, unrelated baseline-fixture repairs, QA/validation waivers, merge or auto-merge.

## Implementation plan

### Phase 1: Minimal dependency patch
1.1 Add the canonical atomic claim/reset/release operations from the installed setup template, preserving every existing repository operation. Verify exact section parity and bash syntax.
1.2 Update the compatible es-toolkit lock resolution and add registered security/version guard tests plus normal Mermaid parsing coverage. Prove the version guards fail on baseline and pass on the patch.

### Phase 2: Validation
2.1 Install with npm, verify all locked/installed copies against the source range, run docs checks/security/build compatibility, and run every configured root command in order through the prescribed heavy runner where required. Distinguish baseline failures; keep draft if incomplete.

### Phase 3: Independent review and delivery
3.1 Use the one remaining child slot for independent om-auto-review-pr review, apply in-scope fixes, record exact outcomes and source accounting on the PR, normalize supported labels, release the owned claim, and promote only with a complete passing gate and approve verdict.

## Risks

Confirmed baseline docs blocker: code-host.mdx has version:preview, rejected by the existing frontmatter enum. Patched and clean-main/original-lock docs builds fail identically. Keep draft; no unrelated content/schema changes or export-success claim.

Owned claim: refs/om-locks/pr-3187 at 78f8a0831db87a78308cf1e918dbff5584ba5bec; original comment 8193555000. Bot assignability endpoint returned404; no assignees changed. Canonical get-lock and in-progress readback verified ownership.

The mandatory root gate has known failures in unrelated review-card/account fixture expectations, as documented by PR3179. Do not waive these or expand this dependency patch to repair them. No alert is declared fixed on main until merged/rescanned. The new descriptor text is documentation for installed skills, not application configuration. Formal GitHub self-approval may be rejected for the shared bot; never manufacture approval or change accounts.

## Progress
PR: #3187

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Minimal dependency patch

- [x] 1.1 Add canonical atomic GitHub claim operations — 9144d5375
- [x] 1.2 Patch compatible es-toolkit resolution with security and Mermaid coverage — 516e47642

### Phase 2: Validation

- [ ] 2.1 Complete ordered root gate and docs validation

### Phase 3: Independent review and delivery

- [x] 3.1 Complete independent review and PR delivery — 597f348b6

Phase1 evidence: npm selected compatible es-toolkit1.54.0 within Mermaid12.2.0 range ^1.45.1. Only its three lock metadata fields changed. Registered focused test: baseline2security guards failed/1Mermaid control passed; patched docs security20/20pass, npm ls --all pass and docs audit0. No direct dependency or override added; root lock unchanged.\n
Phase2 attempted: all5configured commands completed in order. Typecheck/core58/build/check:pack/package40 pass; fulltest6fail/25,573pass/17skip. Five failures reproduced on clean main; shared-temp EISDIR remains unproven and unwaived. Docs check/typecheck/security20/resolution/audit0 pass; docsbuild repeats clean-main frontmatter failure. Step2.1 remains unchecked and draft readiness blocked. Exact commands/results in the verification document.\n
Phase3 review completed: independentbd01c9c9 changesverdict for validationblockers; noinscopesourcefinding. Fullreportcommitted beside verification. FormalGitHubrequestchanges rejected self-review (exacterror inproof). Keepdraft/changesrequested;2.1pending. Finalhandoff: om-auto-continue-pr3187 after separately scoped baseline repair/diagnosis. NoCIwait, nomerge, nowaiver.\n