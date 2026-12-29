# Dependabot149 verification

Security-Source: open-mercato/cezar:dependabot:149
Security-Fingerprint: GHSA-mc5p-3gj7-h877:es-toolkit:docs/site/package-lock.json
PR: #3187
Baseline main:94d02cc81088b832c2090246021ad8b3eca6b373
Implementation:516e47642

## Dependency and compatibility proof

npm --prefix docs/site explain es-toolkit --json confirms installed1.52.0 via Mermaid12.2.0 dependency range ^1.45.1. The source interval is >=1.26.0,<1.53.1.

The unchanged new test file was executed before the update:
timeout 60 node --test docs/site/scripts/es-toolkit-security.test.mjs
Result: exit1; locked-version and actual Mermaid-selected installed-version guards fail on1.52.0, ordinary Mermaid flowchart parsing passes (2fail/1pass). No exploit reproduction is asserted.

timeout 60 npm --prefix docs/site update es-toolkit --package-lock-only --ignore-scripts --no-audit --no-fund
Result: exit0, selected1.54.0 within existing Mermaid range. Exactly version/resolved/integrity fields for that single dependency change. No direct package dependency, override or root lock change.

timeout 600 npm --prefix docs/site ci --no-audit --no-fund
Result: exit0. All patched test/validation outcomes below use this clean installed tree.

Independent semver.satisfies checks against the actual alert interval confirm every locked es-toolkit copy and the Mermaid-selected installed copy1.54.0 are outside the interval. No main alert closure is claimed.

Audit comparison uses original main package.json/package-lock.json copied into a disposable directory, without installing or modifying the worktree:
timeout 60 npm --prefix <baseline-manifest-directory> audit --json
Baseline exit1: exactly1high issue, es-toolkit interval >=1.26.0 <1.53.1.
timeout 45 npm --prefix docs/site audit --json
Patched exit0:0vulnerabilities, es-toolkit absent.

## Targeted validation

| Exact command | Result |
| --- | --- |
| timeout 120 npm --prefix docs/site run test:security | exit0;20/20pass, including3new tests and17existing security cases |
| timeout 45 npm --prefix docs/site ls --all | exit0; valid dependency resolution |
| timeout 120 npm --prefix docs/site run check | exit0 |
| timeout 300 npm --prefix docs/site run typecheck | exit0 |
| timeout 600 npm --prefix docs/site run build | exit1; existing invalid frontmatter, detailed below |
| bash -n /tmp/cezar-96c-claim-helpers.sh | exit0 |
| git diff --check | exit0 |

Canonical tracker sections copied byte-for-byte from installed om-setup-agent-pipeline/references/trackers/github.md, from get-lock through withdraw-claim. Removing that inserted section exactly restores the original repository descriptor. Existing custom operation bytes remain unchanged. Actual create-only acquisition of refs/om-locks/pr-3187 and subsequent ownership reads passed; comment and verified in-progress secondary signal record this run. Bot assignability404 confirmed; existing assignees preserved. Final exact-SHA release remains pending until reporting.

## Baseline docs build failure

Patched docs build fails in docs/site/content/docs/03-features/settings-and-projects/code-host.mdx: version:preview is not accepted by its existing frontmatter schema (allowed:opt-in,experimental,planned). The lock-only patch changes no content or schema.

A detached clean-main worktree at /tmp/cezar-96c-baseline-main was installed with original npm lock and the exact same docs build command. It fails on the same file and enum error with original es-toolkit1.52.0. No baseline repair, gate waiver or production runtime export success is claimed. Static export/runtime smoke is blocked because no successful build output exists.

## Configured root gate

All five commands are being executed in configured order; final results will be added before review/report. Full tests/typecheck use node CEZ_BIN heavy; timed commands unset CEZ_INSTANCE_ID and set TMPDIR/TMP/TEMP=/tmp for fixture isolation. Detailed logs and machine-readable gate-results.json are in this task's Assets.

## Review and disposition

Independent code review pending. This supersedes the earlier blocked-only scan outcome after the user's explicit autonomous-continuation instruction. The historical independent-review.md approves only that earlier report, not this implementation. A final implementation review uses the remaining child slot.

The resumed deduplication scan found broad open PR1253 in addition to the narrower previously mapped PRs. Its exact head lock has undici7.30.5/6.29.2, Vitest/@vitest-mocker4.1.12, source-map-js1.3.0 and PostCSS8.5.35, covering15additional alert records. No duplicate remediation was opened for those. Updated accounting:45sources;1handled in this draft;35skipped with existing PR coverage;9deferred (Hono151,parse5150 and7unvalidated CodeQL findings). A PR's existence is not proof of a fixed alert on main.
