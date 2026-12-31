# Code Review: fix(deps): patch docs Mermaid es-toolkit dependency

**Verdict: request changes**

**Summary:** At head `102bc6658258dc5b11ff50dda72db6936596ee8a` against `main` (`94d02cc81088b832c2090246021ad8b3eca6b373`), the minimal dependency remediation is correct. I found no actionable defect in the six changed files. Approval is blocked by validation, independently of source correctness. Keep this PR draft.

## Findings

- **blocker — mandatory root gate remains red/incomplete** (`.ai/agentic.config.json:11`; `packages/cezar/src/runs/agent-tmpdir.test.ts:462`, `packages/cezar/src/workflows/agent-profile-wiring.test.ts:272`, `packages/cezar/src/server/review-publish-real-cards.test.ts:323,458,505`). Supplied full-run logs show six failures / 25,573 passes / 17 skips. Matching supplied clean-main diagnostics demonstrate the four review-card failures and missing `CLAUDE_ENV_FILE` expectation predate this change. The `/tmp/cez-agent` EISDIR failure has no baseline proof and is unwaived. Do not attribute all six to baseline or treat green baseline-tolerant CI as this gate passing. Required action: resolve the failures through separately authorized baseline work or establish a safe diagnosis, then obtain a complete passing configured gate and independent approval. This review does not authorize changing unrelated fixtures or rerunning the shared-root destructive fixture.
- **blocker — docs build/export compatibility remains unverified** (`docs/site/content/docs/03-features/settings-and-projects/code-host.mdx:4`). My `npm --prefix docs/site run build` exits 1 because `version: preview` is rejected by the existing enum. The supplied original-lock clean-main build log shows the same error; content/schema are unchanged in this diff. Required action: resolve that baseline content/schema mismatch separately, then rerun the docs build before claiming successful export/runtime smoke. This is a demonstrated baseline blocker, not a defect introduced by the dependency patch.

## Validation Gate

Per the task's explicit lean limit, I did not repeat the approximately 27-minute whole suite or other root gates. Supplied logs are corroborating evidence, not this review's execution gate.

| Configured command, in order | This reviewer | Supplied implementing-run evidence inspected |
| --- | --- | --- |
| `npm run typecheck` | NOT RUN — root checks excluded by order | PASS, exit 0 |
| `npm test` | NOT RUN — full rerun and unsafe temp fixture excluded | FAIL, exit 1; 6 failed / 25,573 passed / 17 skipped |
| `npm run test:unit` | NOT RUN — root checks excluded by order | PASS, exit 0; 58/58 |
| `npm run build` | NOT RUN — root checks excluded by order | PASS, exit 0; includes check:pack |
| `npm run test:package` | NOT RUN — root checks excluded by order | PASS, exit 0; 40/40 |

Independently executed in a linked worktree at the exact reviewed head:

| Command/check | Result |
| --- | --- |
| `timeout 600 npm --prefix docs/site ci --no-audit --no-fund` | PASS; 457 packages; existing esbuild install-script policy warning, no policy changes |
| `timeout 120 npm --prefix docs/site run test:security` | PASS, 20/20; includes locked/installed version guards and normal Mermaid flowchart parsing |
| `timeout 120 npm --prefix docs/site run check` | PASS, 215 pages |
| `timeout 300 npm --prefix docs/site run typecheck` | PASS |
| `timeout 60 npm --prefix docs/site ls --all` | PASS |
| `timeout 60 npm --prefix docs/site audit --json` | PASS, 0 vulnerabilities |
| Original-main manifests in isolated artifact directory: `timeout 60 npm --prefix <baseline-lock> audit --json` | Expected exit 1; exactly one high es-toolkit finding for GHSA-mc5p-3gj7-h877 |
| Unmodified new locked-version guard against original-main lock: `timeout 60 node --test --test-name-pattern='every locked es-toolkit copy' <baseline-lock>/scripts/es-toolkit-security.test.mjs` | Expected exit 1 on 1.52.0; patched guard passes. Supplied original installed-tree log separately records 2 guards failing / 1 Mermaid control passing. |
| `timeout 300 npm --prefix docs/site run build` | FAIL, exit 1; frontmatter error above |
| Semver and registry-integrity comparison | PASS: installed and only locked copy 1.54.0 outside alert interval `>=1.26.0 <1.53.1`, within Mermaid 12.2.0 range `^1.45.1`; registry tarball/hash match |
| Descriptor parity, preserved bytes, `bash -n`, live `gh_get_lock` / `gh_get_claim_reset` | PASS; six sections exactly match installed canonical template; removing insertion restores original descriptor byte-for-byte; inherited run/ref/SHA match and reset history is null |
| `git diff --check origin/main...HEAD` | PASS |

## Compatibility, security, scope and coverage

Only es-toolkit version/resolved/integrity change in the docs lock. No direct dependency, override, parent Mermaid version, root lock, published API, CLI, persisted format, runtime default, workflow, settings or credentials change. es-toolkit remains MIT with no install/postinstall script. The unchanged docs Mermaid component retains strict security configuration. Ordinary parsing is integration evidence, not browser render/export proof.

The existing security script registers all three new tests. The guard checks every locked copy and Mermaid's actual installed resolution; an empty lock match fails. No exploit reproduction or missing protected material is required. The tracker descriptor addition is the exact installed ownership prerequisite: create-only acquisition and expected-SHA lease release preserve existing operations; live release/acquisition is deliberately not repeated because this review inherits the active lock.

PR metadata, all conversation comments, inline comments and reviews were read. No outstanding external actionable review feedback was found. Current-head CI is success/skipped, with no pending/failing/held runs observed; branch-protection lookup returns HTTP 404, so all reported checks were considered. That does not supersede the red local mandatory gate. No duplicate fix is present on fetched main, which still locks es-toolkit 1.52.0.

`--autofix` was requested, but the explicit read-only review order prohibits implementation or unrelated baseline repairs. No source fix is proposed; no commit, push, history rewrite, ready promotion or waiver was made. The inherited claim remains active for the parent to report and release.

## Formal publication and final ownership outcome

Attempted the descriptor's normal `review-pr` operation:

```sh
timeout 30 gh pr review 3187 --repo open-mercato/cezar --request-changes --body-file "$CEZ_ARTIFACTS_DIR/review-body.md"
```

Exit 1, exact output:

```text
failed to create review: GraphQL: Review Can not request changes on your own pull request (addPullRequestReview)
```

No review was published (`reviews: []` verified after the attempt). No credential change, alternative approval, pending review or substitute review-body comment was created. Pipeline moved through the descriptor guard to `changes-requested`; the existing rationale comment was refreshed with QA triage. The short completion notice is https://github.com/open-mercato/cezar/pull/3187#issuecomment-8194868120 and is not a formal review.

Final readback: exact head unchanged, `isDraft: true`, assignees empty/preserved, `in-progress` retained, exactly one priority/risk and pipeline label. Original comment 8193555000 remains active under Claim-Run 96c046fd-1b28-4b43-b2f2-888443cdf286. Exact lock `refs/om-locks/pr-3187` remains at `78f8a0831db87a78308cf1e918dbff5584ba5bec`; no reset history. The parent owns final reporting/release. No acquisition/release/rewrite occurred in this review.

The implementation/tracker source at 102bc6658 is identical to 516e47642; subsequent commits only update the plan/proof. Worktree is clean. No test/build/dev-server process started by this review remains running; the resident coding-agent host was preserved. No new worktree was created; this existing linked task worktree was reused.

Evidence directory for independent raw logs: /home/maintenance/cezar/projects/cezar/.ai/cezar/artifacts/bd01c9c9-3e93-4286-9bc0-fd9d7e4599c7. Supplied gate/baseline logs inspected in the parent artifact directory. Baseline diagnostic worktrees have been removed, so their runs were assessed from the retained logs, not re-executed or re-attested as this review's own runs.

Parent next action: retain draft, report this changes verdict and the exact self-review rejection, release the parent-owned claim when its chain ends. Obtain a complete passing mandatory gate and valid independent approval before ready; baseline repairs require their own authorized scope. No in-scope source fix was identified.
