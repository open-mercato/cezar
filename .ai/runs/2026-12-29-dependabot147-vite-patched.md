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
