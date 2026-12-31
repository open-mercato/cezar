# Patch the Vite development toolchain

## Goal
Remove vulnerable Vite resolutions from cezar's root workspace lock and prevent reinstalling versions below the patched floor.

## Scope
One remediation group: Dependabot 147 (critical), 47, 46, 45, 44 and 43, all the same Vite/package-lock.json fingerprint. Upgrade the direct web workspace Vite dependency within 8.1.x and synchronize the root lock. Add resolution/manifest regression coverage and a safe Vite transform/build integration smoke check. No exploit reproduction.

The operator requested autonomous continuation after the installed claim-contract mismatch was reported. Upgrade only the missing GitHub atomic-claim operation documentation from the installed canonical tracker template as a prerequisite; preserve repository operations and runtime settings. No app settings, workflows, env flags, overrides, advisory state, release or merge changes.

## Non-goals
Other dependency groups, existing CodeQL remediation PRs, unrelated test fixes, GitHub issues, auto-merge and merges. No second implementation subtask: only one coupled remediation group is selected and one remaining child slot is reserved for the required final independent review.

## Implementation Plan
### Phase 1: Claim support and patched resolution
1.1 Import canonical atomic GitHub claim operations and acquire the draft PR claim.
1.2 Add patched-floor guards, demonstrate failure on the old lock, and upgrade Vite with npm workspace tooling.

### Phase 2: Validation and review
2.1 Verify installed/locked resolution and safe toolchain integration, then run all configured validation commands in order through cezar's prescribed runner.
2.2 Obtain independent authoritative PR review, address findings, publish final evidence/labels, and promote only with complete verification.

## Risks
The root lock is shared with the test toolchain; inspect transitive lock churn and run existing package checks. No target-vulnerability removal is claimed on main until merged by an authorized maintainer. A failing full gate keeps the PR draft unless independently demonstrated unrelated; incomplete verification remains explicit. The initial blocked scan and independent blocker review are preserved in task artifacts.

## Validation and handoff

Status: in-progress — PR #3179 stays draft. The patch and its focused checks are complete; the required full gate blocks readiness. No review or QA waiver is authorized.

Reviewed implementation: 9871dc8c8a6618a43d7f47b27648f5d6ac82743c. Independent review task b408385a returned changes with no remaining source correctness, security, compatibility or scope defect. It independently proved all six alert intervals exclude every locked/installed Vite8.1.7 copy; clean install, npm ls and7/7focused checks passed. Baseline audit11records includingcriticalVite becomes10unchangednon-Vite records.

Exact author wrappers: `timeout 2400 env -u CEZ_INSTANCE_ID TMPDIR=/tmp TMP=/tmp TEMP=/tmp node "$CEZ_BIN" heavy typecheck -- npm run typecheck`; the same prefix with `heavy test --` for `npm test`, `npm run test:unit` and `npm run test:package`; build uses the same timeout/env prefix directly before `npm run build`. The reviewer used the heavy test runner for build as well. Commands executed in configured order; an interrupted queued author unit command was restarted after parked-task cleanup, without claiming it passed.

| Configured command | Author | Independent reviewer |
| --- | --- | --- |
| `npm run typecheck` | pass | pass |
| `npm test` | exit1:25546passed/8failed/17skipped | exit124 after2400s including~15min lease wait; incomplete |
| `npm run test:unit` |58/58pass |58/58pass |
| `npm run build` | pass, including check:pack | pass, including check:pack |
| `npm run test:package` |40/40pass |40/40pass |

Five mandatory failures reproduce on clean main/Vite8.1.4 and independently on the reviewed head: four `server/review-publish-real-cards.test.ts` cases (two missingv3, mismatched IDs, missing updated body), and `workflows/agent-profile-wiring.test.ts` expecting CLAUDE_ENV_FILE. Baseline5failed/48passed/1skipped; independent focused diagnostic5failed/30passed. The initial CI-source-reader registration failure was ours and fixed9871dc8c8 (focused7/7pass). Two additional full-run timing/process observations pass isolated patched reruns: design-mode CLI14/14; process cleanup18pass/1skip. These are not asserted as baseline-proven. No unrelated source fix or gate waiver was applied.

Normal formal GitHub review submission failed: `failed to create review: GraphQL: Review Can not request changes on your own pull request (addPullRequestReview)`. No formal review or substitute approval was created. Independent verdict remains changes. [Reviewer completion](https://github.com/open-mercato/cezar/pull/3179#issuecomment-8185267470).

Before final reporting, main advanced to4b36844f40fdf4a42fd5c10fee004a84066fbb60 through unrelated release/CI work; no changed path overlaps this patch or the five baseline failures. PR remained mergeable. No main merge or alert closure is claimed. Final authenticated pagination still found31Dependabot+14CodeQL alerts. Six Vite records are addressed in this draft;14records have existing remediation PR coverage;25are deferred outside this single coupled remediation group.

Resume with `om-auto-continue-pr 3179` after separately authorized supported-baseline/fixture repairs permit a complete green ordered gate. The remaining Progress steps intentionally stay pending while readiness is blocked.

## Progress
PR: #3179

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Claim support and patched resolution

- [x] 1.1 Import canonical atomic GitHub claim operations and acquire the draft PR claim.
- [x] 1.2 Add patched-floor guards, demonstrate failure on the old lock, and upgrade Vite with npm workspace tooling. — 33324c1d0

### Phase 2: Validation and review

- [ ] 2.1 Verify installed/locked resolution and safe toolchain integration, then run all configured validation commands in order through cezar's prescribed runner.
- [ ] 2.2 Obtain independent authoritative PR review, address findings, publish final evidence/labels, and promote only with complete verification.

Validation evidence so far: baseline installed/lock/manifest 8.1.4 fails three guards (bundle control passes); patched 8.1.7 passes all four. `npm ci --no-audit --no-fund` and `npm ls vite --all` pass after the change. Compiler optional bindings follow required Rolldown 1.1.8; no overrides added.
