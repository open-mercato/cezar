# Mobile cross-spawn remediation verification

PR: #2734
Product commit: `6b08a0e7a` (reviewed source is three changed lockfile fields).
Validated head: `7b477f67a3196230b6fe336ce3931ba7d9fed7dd`.
Base: `main` at `215538b00dfaef950f8ea42306d958965bd9c904`.

## Source identity and removal proof

- Security-Source: open-mercato/cezar:dependabot:126 — GHSA-ghv9-86vm-4v8m (`>=7.0.0,<7.1.0`, critical).
- Security-Source: open-mercato/cezar:dependabot:138 — GHSA-m6qr-m48x-3xhh (`>=7.0.4,<7.1.0`, high).
- Security-Source: open-mercato/cezar:dependabot:140 — GHSA-w3gc-668g-rf8f (`>=7.0.0,<7.1.1`, high).
- Security-Fingerprint: cross-spawn:packages/mobile/package-lock.json.

A clean install before the change resolves `@capacitor/cli@8.6.0 → @ionic/utils-subprocess@3.0.1 → cross-spawn@7.0.6`. Both the committed and installed copies are inside all three source intervals. The removal guard fails with exit 1 against the original lock, including when rerun unchanged against the saved main lock.

A clean patched install resolves **7.1.2** through the same actual parent. Every locked cross-spawn copy and that parent-resolved installed copy is outside all three intervals. The parent's existing `^7.0.3` range, cross-spawn dependency map and Node floor are unchanged. Only version, tarball URL and integrity differ; no manifest, override, root lock or other resolution changes. The independent reviewer reproduced original/patched clean installs and all 12 locked/installed advisory comparisons with npm semver.

Actual cross-spawn and `@ionic/utils-subprocess.Subprocess` launches round-trip literal whitespace, quote, percent, ampersand and backslash arguments through a Node child on Linux. Capacitor's installed CLI still reports 8.6.0. These are compatibility smoke checks, not Windows exploit reproduction.

## Commands and results

Each targeted command was bounded by `timeout 120` (clean installs by `timeout 300`).

| Command/check | Result |
| --- | --- |
| `npm --prefix packages/mobile ci --no-audit --no-fund` | PASS, before and after; independently repeated by reviewer |
| Installed parent resolution plus original-lock guard | Expected FAIL/exit 1 for 7.0.6 |
| Same guard on patched lock/installed resolution and real subprocess parent smoke | PASS/exit 0 for 7.1.2 |
| `npm --prefix packages/mobile ls --all` | PASS |
| `npm --prefix packages/mobile run check` | PASS, framework-free classes and iOS source registration |
| `npm --prefix packages/mobile test` | PASS, 148/148, no skips |
| `npm --prefix packages/mobile exec --offline -- cap --version` | PASS, 8.6.0 |
| `npm --prefix packages/mobile audit --json` | Expected exit 1 for unrelated glob/minimatch/tar; cross-spawn absent, 3 residual findings |
| `git diff --check` | PASS |

The full configured root gate completed **in order**, each command bounded by `timeout 3600`:

| Configured command | Exact executed command | Result |
| --- | --- | --- |
| `npm run typecheck` | `npm run typecheck` | PASS/exit 0, 24.5s |
| `npm test` | `npm test -- --maxWorkers=1` | PASS/exit 0, 20,363 tests; 16 existing skips across 3 skipped files; 2368.3s |
| `npm run test:unit` | `npm run test:unit` | PASS/exit 0, 58/58; 22.0s |
| `npm run build` | `npm run build` | PASS/exit 0, including check:pack; 13.1s |
| `npm run test:package` | `npm run test:package` | PASS/exit 0, 37/37; 19.8s |

Tests use the lockfile-installed npm runners. Inherited `CEZ_*`/`CLAUDE_*`/`CLAUDECODE` values were removed and `TMPDIR`/`TMP`/`TEMP` set to `/tmp`. Only Vitest worker concurrency was limited; no assertion, suite selection, internal test/hook timeout, repository configuration or production source was changed. Normal CPU affinity was retained. Source/head/environment hashes and exact results are preserved in task Assets → `remediation/gate-environment.json`, `gate-results.json`, and the corresponding logs.

Earlier attempts are preserved, not treated as passing: default two-worker execution reported an unchanged shared-temp-root fixture failure and reached its 1200s outer timeout; a one-CPU retry hit unchanged subprocess-fixture timeouts and was stopped by its verified PID. All 71 affected timing tests passed with one worker and normal CPU access, then the entire gate above passed. The earlier independent changes verdict is superseded by final independent [APPROVE6256602528](https://github.com/open-mercato/cezar/pull/2734#pullrequestreview-6256602528), which verified the complete gate, immutable source hashes and independent mobile evidence. Native author self-approval was rejected; the posted review is COMMENTED, not native approval. Current-head CI and eligible GitHub review remain merge gates.

## Scope, ownership and limits

The operator's explicit continuation uses exact installed canonical atomic helper bodies as a run-local descriptor upgrade, with source/helper hashes and independent verification. GitHub create-only refs and expected-SHA release remain the same protocol; no repository settings/workflows/descriptor or foreign claim changed. Existing docs PR #2723 covers a different manifest; root PR #1253 covers other groups. The final authenticated publication snapshot still has 83 Dependabot and 14 CodeQL alerts and only PR #2734 with these mobile source identities.

No backport label: the freshly fetched newest release line `release/v0.20.x` at `31235fca6f013730343ac17b44272da31beed163` has no mobile lockfile. No new UI/API/state/env/default surface exists; dependency-only skip-qa is the repository policy, not a QA approval. Native Windows behavior and exploit reproduction were not run locally; remote iOS/Android check results are separate from local evidence. No installed/native/runtime claim is made for other alert groups. These alerts remain open on main until a permitted merge and subsequent scan. Nothing is merged, auto-merged, released or dismissed by this run.
