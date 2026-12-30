# Dependabot150/151 verification

Security-Source: open-mercato/cezar:dependabot:150
Security-Fingerprint: GHSA-wp8c-jm64-5g84:parse5:package-lock.json
Security-Source: open-mercato/cezar:dependabot:151
Security-Fingerprint: GHSA-fchq-xxfc-3c5m:hono:package-lock.json

Reviewed functional head: `6a19991afde185a41aa7b06106301b55cd73c06f`.
Base/default main: `94d02cc81088b832c2090246021ad8b3eca6b373`.
PR: https://github.com/open-mercato/cezar/pull/3188
Independent review: https://github.com/open-mercato/cezar/pull/3188#issuecomment-8205498739

## Target removal and compatibility

Baseline clean npm install confirmed `streamdown → rehype-raw → hast-util-raw9.1.0 → parse5 7.3.0`, `jsdom → parse5 8.0.1`, and Hono4.13.23 in the service/API-client. The compatible parent upgrade to hast-util-raw9.2.2 removes nested parse5 7.x and permits the shared8.1.1 parser. Required entities8→9 follows parse5's declared dependency. Both Hono importing manifests now require^4.13.26; all installed/locked Hono copies resolve4.13.28.

Author and independent reviewer verify installed/locked versions against source150's actual `>=7.0.0,<8.1.1` and source151's `<4.13.26` intervals, incoming semver constraints, registry tarball/integrity/license metadata and clean-install resolution. `npm ls --all` exits0; npm audit removes both target advisory identities. Eight unrelated audit entries remain outside this run, with existing remediation work. No override or allowlist exception. No vulnerability is claimed fixed on main before merge and a subsequent main verification.

Identical changed guards and ordinary consumer tests: clean baseline2failed/52passed; patched54/54passed. The wider streaming suite exposed two introduced snapshot mismatches (baseline6/6passed, old patched head2failed/4passed). Commit042e7bed0 corrects both canonical and raw snapshots, preserving every assertion. Independent DOM-tree comparisons prove equal element tags, decoded attributes and text after ignoring whitespace-only nodes; raw attribute `>`/`&gt;` escaping is equivalent. Author's final scoped command passes60/60:

```sh
timeout 300 env -u CEZ_INSTANCE_ID -u CLAUDE_ENV_FILE CEZ_REMOTE=0 TMPDIR=/tmp TEMP=/tmp TMP=/tmp npm test -- packages/web/src/routes/task-thread/markdown.test.tsx packages/web/src/routes/task-thread/markdown-streaming.test.tsx packages/cezar/src/server/node-adapter-security.test.ts packages/cezar/src/release/ci-scope-guards.test.ts
```

## Complete independent ordered gate

All configured commands passed in order at the exact reviewed functional head. No new exclusions, relaxed assertions or failure waivers.

| Configured command | Exit/result |
| --- | --- |
| `npm run typecheck` | 0; all package/release checks |
| `npm test` | 0;25,583passed,17existing skips;1,542files passed,3skipped |
| `npm run test:unit` | 0;58/58passed |
| `npm run build` | 0;server/cockpit/check:pack;2,464package files,564web |
| `npm run test:package` | 0;40/40passed, including installed CLI and singleton recovery |

Exact UTC start/end records:

```text
typecheck	0	2026-12-30T00:28:09Z	2026-12-30T00:28:50Z
test	0	2026-12-30T00:28:50Z	2026-12-30T00:55:28Z
test:unit	0	2026-12-30T00:55:28Z	2026-12-30T00:55:48Z
build	0	2026-12-30T00:55:48Z	2026-12-30T00:56:09Z
test:package	0	2026-12-30T00:56:09Z	2026-12-30T00:56:33Z

```

Exact command wrapper used by the independent reviewer:

```sh
#!/bin/bash
set -u
cez_review_container=cezar-pr3188-rereview-7a425366
: > "$CEZ_ARTIFACTS_DIR/rereview/gate-results.tsv"
for cez_review_step in typecheck test test:unit build test:package; do
  cez_review_log=${cez_review_step//:/-}
  cez_review_started=$(date -u +%FT%TZ)
  if [ "$cez_review_step" = typecheck ]; then
    timeout 2400 node "$CEZ_BIN" heavy typecheck -- docker exec "$cez_review_container" npm run typecheck > "$CEZ_ARTIFACTS_DIR/rereview/gate-$cez_review_log.log" 2>&1
  elif [ "$cez_review_step" = test ]; then
    timeout 3000 node "$CEZ_BIN" heavy test -- docker exec "$cez_review_container" npm test > "$CEZ_ARTIFACTS_DIR/rereview/gate-$cez_review_log.log" 2>&1
  elif [ "$cez_review_step" = build ]; then
    timeout 600 docker exec "$cez_review_container" npm run build > "$CEZ_ARTIFACTS_DIR/rereview/gate-$cez_review_log.log" 2>&1
  else
    timeout 600 node "$CEZ_BIN" heavy test -- docker exec "$cez_review_container" npm run "$cez_review_step" > "$CEZ_ARTIFACTS_DIR/rereview/gate-$cez_review_log.log" 2>&1
  fi
  cez_review_rc=$?
  printf '%s\t%s\t%s\t%s\n' "$cez_review_step" "$cez_review_rc" "$cez_review_started" "$(date -u +%FT%TZ)" >> "$CEZ_ARTIFACTS_DIR/rereview/gate-results.tsv"
  printf '%s exit=%s\n' "$cez_review_step" "$cez_review_rc"
  tail -8 "$CEZ_ARTIFACTS_DIR/rereview/gate-$cez_review_log.log"
done

```

Disposable environment: already-local node:24-bookworm, Node24.23.0/npm11.21.3, Docker `--init`, synthetic passwd/group entry for UID1001, private `/tmp` and HOME, and an isolated login profile preserving fixture PATH. Host Git2.53.0/git-core and necessary libraries are mounted read-only. No host root/home/scratch or credentials exposed. `CEZ_REMOTE=0`; inherited `CEZ_INSTANCE_ID`/`CLAUDE_ENV_FILE` absent. Before the full gate, all14previously failing Vitest files pass290tests/2existing skips; launchers8/8; official package40/40.

Earlier runs were not passing: author's inherited-environment full test stopped143 after fixture failures, original package12passed/28failed; first review container full test28failed/25,554passed/18skipped, core56passed/2failed, package39passed/1failed. Independent clean-base comparisons establish inherited instance/Claude values contaminate two fixtures; ordinary temp paths resolve fixture nesting. The first container additionally lacked a passwd mapping and process reaper, used older Git and reset fixture PATH. These limitations were corrected before the final complete passing run; no blanket baseline waiver. Author separately has typecheck/core58/build/check:pack and isolated package40/40 passing.

## Independent review and publication limits

Independent reviewer7a425366 approves at6a19991af, superseding its earlier changes verdict at53f048cc. The root inspected the report, all five exit records, exact wrapper, logs, updated source ranges and clean working tree. Formal GitHub approval was attempted and refused: `GraphQL: Review Can not approve your own pull request (addPullRequestReview)`. No alternate approval or merge workaround; human GitHub review remains available. Readiness is supported by the independently reported approve verdict and complete gate.

No application API/state/defaults/CLI/CEZ_* change. Canonical atomic tracker operations are an additive211-line prerequisite; removing that block reconstructs every original byte. Existing descriptor customizations, application settings, workflows, credentials and QA gates remain intact. The newest maintained release/v0.21.x locks the vulnerable versions; its backport label is applied.

## Scan scope and remaining work

Authenticated paginated reads initially and immediately before finalization return31open Dependabot and14open code-scanning alerts. All291open/2,042closed PRs were correlated during intake; active scheduler records across all four remediation automations and reserved claims were checked. Final open-PR search finds only3188 for either target GHSA/source identity. Main remains94d02cc. This run addresses2dependency alerts in one coupled PR, skips36sources with existing PRs and defers7unvalidated code candidates at the two-group cap (43skipped/deferred,0blocked selected groups). No independent repository-advisory selection, issues, alert dismissal or settings changes.

Pre-existing fixture follow-up: `packages/cezar/src/runs/agent-tmpdir.test.ts:460–470` recursively removes the shared `/tmp/cez-agent` fallback root. Use isolated temporary storage for full validation until separately scoped fixture repair; this PR does not change it.

Raw logs/proofs remain in root task52b733a0 Assets and reviewer7a425366 Assets (`rereview/gate-*.plain.log`, `gate-results.tsv`, `snapshot-proof.log`, `range-integrity-proof.json`). The linked independent outcome and this tracked document preserve the externally reviewable results. Finalization changes only tracked run documentation after the reviewed functional head; manual diff/read checks apply. Final documentation-head CI is rechecked without waiting; required checks still gate any future merge.
