# Remove host credentials from untrusted fork check environments

Source doc: `.ai/specs/2026-10-06-agentic-e2e-checks.md` Phase 3.
Source identity: GHSA-rwmp-5wfq-rhxw
Fingerprint: packages/cezar/src/workflows/run.ts:checkStepEnv:process.env+runCheckStep:bash-login
Status: complete
Engine: om-auto-create-pr (steps: 4, --loop: no)

## Goal and scope

Untrusted fork check steps receive essential toolchain environment and run context, with no inherited host credentials or shell-startup hooks. Preserve trusted checks, vault bindings, default fork skipping and existing context semantics. No dependency, API, CEZ_* input, setting or workflow changes. No issues, advisory-state changes, releases or merges.

## Implementation plan

### Phase 1: Environment and shell boundary

1.1 Add regression coverage proving inherited arbitrary/provider/GitHub credentials, passthrough toggles and shell hooks cannot reach untrusted checks; exercise real Bash and preserve trusted behavior.
1.2 Implement a small explicit essential-variable allowlist for untrusted checks and a non-login, non-interactive Bash launch. Preserve trusted full environment and login shell.

### Phase 2: Verification and publication

2.1 Run focused regressions with before/after proof, then all five ordered npm validation commands and applicable resolution checks. Document any baseline/environment failures.
2.2 Complete the mandatory PR review with independent final review, normalize labels and publish evidence; keep QA gates intact and draft if incomplete.

## Risks and decisions

- Environment curation does not sandbox fork code or make filesystem-resident credentials inaccessible. Fork heads remain opt-in; document this limitation.
- Avoid buildChildEnv: it intentionally forwards backend/GitHub auth, CEZ_* and passthrough switches. Untrusted checks need a smaller immutable allowlist.
- Preserve original variable spelling for Windows and locale families for existing toolchains. Do not pass NODE_OPTIONS, BASH_ENV, ENV, SSH_AUTH_SOCK or arbitrary prefix families.
- Previous scan stopped at the missing atomic-lock operations in the configured GitHub descriptor. The operator explicitly instructed autonomous continuation. Use the exact locally installed om-setup-agent-pipeline/reference GitHub get-lock/acquire-lock/release-lock protocol as the session execution supplement, with unchanged repository configuration. No comment-mode fallback or invented lock semantics. This supersedes the earlier tooling-blocked report only for this run.
- The task limit remains two subtasks. Reuse the existing final-review task for implementation review through its Continue endpoint; do not dispatch a third task.
- GHSA-7359-xf8g-8826 is already fixed on main; GHSA-9p6p-x956-g9hf remains blocked by explicit prohibition on workflow/settings changes. Prior scan evidence stays in the root task artifacts.
- Backport decision: inspect newest release line before final publication; request backport when the vulnerable code exists there.

## Progress

PR: #2109

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Environment and shell boundary

- [x] 1.1 Add credential and shell-startup regression coverage — 6ec4d643929b828efb26e696c48ebf21503123a9
- [x] 1.2 Curate untrusted environments and skip shell profiles — 6ec4d643929b828efb26e696c48ebf21503123a9

### Phase 2: Verification and publication

- [x] 2.1 Prove targeted removal and pass ordered validation — a4bf099f56054047b7ed22392d8d3d32b5d90e6f
- [x] 2.2 Complete PR review and publication evidence — 2367b0a81632d09ce5be85e5224d8d533f6c519e

Phase 1 evidence: original source fails 3 new security assertions (17 pass); fixed focused suites pass 43/43. Separate actual-module synthetic probe confirms credential removal despite agent passthrough toggles. Trusted checks and default fork skipping remain covered. No source/dependency/settings/workflow changes outside stated scope.

Claim-Run: 622f8d2b-fd98-4e0e-a0e5-3f3a6a332c4f
Claim-Comment: 6815761764
Claim-Lock: refs/om-locks/pr-2109
Claim-Lock-SHA: 2cfb7cdc7d4728761cb775eff46eddcd2e108db5

Phase 2 validation: Node 24.22.2 container, uid/gid 1001 with valid passwd entry, isolated HOME/tmp. Ordered typecheck PASS; npm test PASS (15,328 passed / 8 skipped); test:unit PASS (51); build/check:pack PASS; test:package PASS (34). Git diff --check PASS. First full test attempt had six container userInfo ENOENT failures and one transient unchanged store-concurrency partial-JSON read; all 86 tests in those suites passed focused, then the complete rerun passed. No product workaround or assertion weakening. Logs and actual-module removal probe: root task Assets implementation-evidence.md and gate-*.log. Backport needed: vulnerable code verified on release/v0.19.x. Final independent implementation review/QA signoff remain.

Final independent reviewer aa5f8e54 approved exact head2367b0a8 with no actionable findings, independently executing all five ordered gates and 43 focused cases plus actual-module/unmocked-Bash old/new proof. Parent checked reviewer detached HEAD/status and repeated43 focused cases. Native APPROVE rejected due shared bot/author identity; COMMENT review records verdict without satisfying external approval: https://github.com/open-mercato/cezar/pull/2109#pullrequestreview-5869844299. Needs-QA and required external GitHub review remain merge gates. Implementation-head CI all successful/skipped; later tracking-only commits may trigger new CI. No merging or auto-merge.

Dedup refinement: overlapping #1182 at0a6bf9b3 is a broader lifecycle/scrubbing proposal; its fork path excludes gh auth but still inherits arbitrary host values/startup hooks and allows provider values via passthrough/full-env. It does not fully fix this GHSA. #2109 links overlap; preserve strict untrusted boundary whichever lands first. Neither PR closes the advisory on main before merge.


### Phase 3: Reconcile current main (2026-11-29)

- [x] 3.1 Preserve process-group lifecycle and strict fork startup protection while reconciling main; add integration regression coverage — 5ed78b858c37fe49bc06e13a9543819ee8482a67
- [x] 3.2 Pass current ordered validation, obtain independent review, and publish the reconciled existing PR without waiving QA — ecb9b8aa4bef38e9eee4f9a555fd0479e50ca288

Continuation: main 0d73df804 conflicts with the older direct Bash spawn. Keep main's spawnCheck/signalCheck tracking, isolation and exit cleanup; carry the untrusted non-login shell policy through that helper with a backward-compatible default. Test both modes using real Bash, including startup and process-group behavior. No dependency, workflow, settings or API changes. The operator explicitly requested autonomous continuation after the missing-claim descriptor report; exact installed GitHub atomic operations are a session supplement only, with repository configuration unchanged. New claim run 7e771ccc-eb61-4d04-b092-32fef4a4df00, comment 7255855918, lock 064cef3bb18bc2d3260d0b88d64fa6a75c54eea1. Earlier validation/review is historical and does not prove this integration. Refresh release-line decision against current refs. GHSA-9p6p remains blocked by the express workflow/settings prohibition.

Current parent verification (2026-11-29): typecheck PASS; npm test PASS (19,292 passed/11 skipped, 1,163 passed files/3 skipped); test:unit PASS54; build/check:pack PASS; test:package PASS35. Exact-lock npm ci, focused76, actual-module unmocked credential/startup/process-group probe, git diff --check PASS. Current-main source fails4 security/startup regressions; old shared helper fails2 startup assertions. No tests/assertions weakened. Current implementation SHA 5ed78b858c37fe49bc06e13a9543819ee8482a67. Host Node24.22.2/npm11.19.1; commands use timeout -k10 env -u CEZ_INSTANCE_ID, 600s except npmtest1200s. Evidence current-integration-evidence.md/gate logs in current task Assets. Both release0.19 and newest0.20 remain affected; backport labels retained/applied. Independent current implementation review next; historical review does not cover this reconciliation.

Independent current implementation review (2026-11-29): APPROVE exact82f21509b, no actionable findings; all5 gates independently PASS (19292tests/11skips,54core,build/check:pack,35package,typecheck), focused96 and unmocked boundary/lifecycle probes PASS. Parent verified raw logs/checkout and repeated96 focused cases. Published authoritative review: https://github.com/open-mercato/cezar/pull/2109#pullrequestreview-6103175747. Native bot self-approval rejected; COMMENT records verdict, needsQA/native externalapproval still gate merge. Current proof: .ai/runs/2026-11-29-ghsa-rwmp-reconciliation-evidence.md. Following commits are tracking-only; no source changed after review. Final reporting/ready transition and owned claim release follow without waiting for CI. No merges, auto-merge, issues, workflow/settings or advisory-state changes.
