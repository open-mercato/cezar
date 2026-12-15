# Current-main reconciliation proof — PR2109

Security-Source: open-mercato/cezar:repository-advisory:GHSA-rwmp-5wfq-rhxw
Fingerprint: packages/cezar/src/workflows/run.ts:checkStepEnv:process.env+runCheckStep:bash-login
Source doc: .ai/specs/2026-10-06-agentic-e2e-checks.md

Implementation5ed78b858c37fe49bc06e13a9543819ee8482a67 reconciles main0d73df80489b8b9f0e454c342ae6fb79b118bdf2 into the existing PR. Independent review covers exact head82f21509bfe27683c10e3c5b22c8ed753020f8cb. Later commits record evidence/progress only. No source, dependencies, workflow, settings, API or persisted-format changes followed the verified implementation.

Untrusted checks keep the exact-name essential environment allowlist and use Bash without profiles. They now do so through main's shared spawnCheck/signalCheck helper, retaining detached groups, the live registry, cancellation of descendants and exit cleanup. The new optional loginShell argument defaults true, preserving trusted and landing-check behavior. No new input or exposure default.

## Ordered validation, independently repeated

Host Node24.22.2/npm11.19.1, exact committed package-lock installed using npm ci. Parent prefix: timeout -k 10 LIMIT env -u CEZ_INSTANCE_ID; LIMIT600 except npm test1200. Independent reviewer prefix: timeout --kill-after=15s 1200s env -u CEZ_INSTANCE_ID. All commands ran in configured order in both isolated worktrees.

| Command | Parent | Independent reviewer |
| --- | --- | --- |
| npm run typecheck | PASS | PASS |
| npm test | PASS19292/11skipped;1163 files/3skipped | PASS19292/11skipped;1163 files/3skipped |
| npm run test:unit | PASS54 | PASS54 |
| npm run build | PASS,including check:pack | PASS,1860 packed files/401 web assets |
| npm run test:package | PASS35 | PASS35 |

Both reviewer and parent run the following six focused suites through npm test --: packages/cezar/src/workflows/check-process.test.ts, packages/cezar/src/workflows/secrets.test.ts, packages/cezar/src/workflows/untrusted-check-env.test.ts, packages/cezar/src/workflows/pr-checkout.test.ts, packages/cezar/src/workflows/check-step-instructions.test.ts, packages/cezar/src/automations/pr-head.test.ts. Both PASS96/96.

Current-main run.ts/check-process.ts temporarily restored with current regression tests: expected RED4 failed/27 passed, proving credential/startup/login leakage. Both modules restored in finally. Old helper with reconciled caller: expected RED2 failed/31 passed. Fixed focused suites PASS. No assertion weakening or audit exceptions.

The actual-module probe, independently inspected and executed in both worktrees using node --import tsx, imports real RunManager/RunStore with no mocks and synthetic credentials. It confirms exclusion of host, arbitrary, passthrough and BASH_ENV values, retained PATH/run context, real Bash absent/absent/plain output and PID=PGID. Reviewer additionally probes live-check registration and exit-hook descendant cleanup in both shell modes. git diff --check passes; review and parent worktrees clean. Detailed reports, scripts and raw logs are retained in task7e771ccc Assets and child6db92725 Assets.

## Review and remaining gates

Independent task6db92725 verdict APPROVE, no actionable findings. Published review: https://github.com/open-mercato/cezar/pull/2109#pullrequestreview-6103175747. Native APPROVE was rejected by GitHub because author and reviewer share a bot identity; COMMENT records the independent verdict without granting native external approval. needs-qa, required checks and external approval remain. No merge or auto-merge.

Environment filtering is not filesystem/network sandboxing; fork code still has its OS user's file/network access. No Windows runtime or browser QA was performed. npm ci reports existing audit findings, outside this advisory-only source fix; no dependencies changed. Existing build chunk advisory is unrelated to this diff. Backport requested for affected release/v0.19.x and newest release/v0.20.x. main/released versions are not called fixed before merge/release. No advisory state or publication changed.

Other inventory dispositions: GHSA-7359-xf8g-8826 is fixed on inspected main by aad51073b; GHSA-9p6p-x956-g9hf remains blocked because robust remediation requires the workflow/settings changes this automation forbids. No issue was created.
