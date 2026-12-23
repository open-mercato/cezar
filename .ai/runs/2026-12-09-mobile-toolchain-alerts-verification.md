# Mobile toolchain verification — PR #2737

Product commit: `3270ff48b`. Base: `215538b00dfaef950f8ea42306d958965bd9c904`.

Capacitor CLI 8.6.0 is unchanged. Its existing `rimraf: ^6.0.1` admits 6.1.4, which brings glob 14.0.9 and minimatch 11.0.12. Its `tar: ^7.5.3` admits 7.5.24. Path-scurry 3.0.3 and @isaacs/nonrecursive-glob-match 1.1.0 are required descendants. Two incidental brace-expansion/lru-cache updates were discarded; their old versions still satisfy the new parents, confirmed by clean `npm ci` and `npm ls --all`. Manifests, overrides and every unrelated lock entry are unchanged. All selected engines fit the mobile CLI’s existing Node >=22 floor.

Targets: Dependabot #112 (tar, GHSA-ph3c-p786-j4rp), #101/#141 (glob, GHSA-qxr8-q827-836c / GHSA-c6wh-w8c3-cv3g), and #85/#127 (minimatch, GHSA-g3hv-75wg-m249 / GHSA-c859-jr93-m5j4).

Isolated clean original and patched installs confirm actual parent-resolved paths. Original tar 7.5.22, glob 13.0.6 and minimatch 10.2.6 fail the three removal guards; the other three tests pass on the original. Patched locked and installed copies pass all six tests. Twenty comparisons against the exact five source advisory ranges independently confirm original copies are affected and patched copies are unaffected. Runtime tests cover ordinary matching, selective removal and a benign tar pack/extract round trip. No exploit reproduction is claimed.

Each following command ran with `timeout 300` and exited 0:

| Command | Result |
| --- | --- |
| `npm --prefix packages/mobile ci --no-audit --no-fund` | Clean install |
| `node --test packages/mobile/test/toolchain-security.test.mjs` | 6 passed |
| `npm --prefix packages/mobile ls --all` | Valid complete graph |
| `npm --prefix packages/mobile run check` | Framework-free and Xcode source parity pass |
| `npm --prefix packages/mobile test` | 154 passed, 0 skipped |
| `node packages/mobile/node_modules/@capacitor/cli/bin/capacitor --version` | 8.6.0 |
| `git diff --check` | Pass |

The configured gate passed in order on unchanged product inputs at head `67828d62af641d85a43095daf224c0efca2a24e2`:

| Exact command | Exit | Seconds |
| --- | ---: | ---: |
| `timeout 3600 npm run typecheck` | 0 | 22.9 |
| `timeout 3600 npm test -- --maxWorkers=1` | 0 | 2239.4 |
| `timeout 3600 npm run test:unit` | 0 | 20.8 |
| `timeout 3600 npm run build` | 0 | 15.4 |
| `timeout 3600 npm run test:package` | 0 | 21.6 |

The main suite passed 20,363 tests with 16 existing skips; core unit tests passed 58; build passed `check:pack` with 1,926 files; packaged CLI tests passed 37.

The first four commands ran in cached Node 24.23.0 Bookworm Docker (`9a870218441c`), as named uid 1001, with isolated `/tmp` and HOME, no network/ports/secrets, a read-only host public login profile and copied npm cache. The final package command passed on the normal Node 24.22.2 host after nine unchanged dry-run release fixtures timed out with container networking disabled. Only that failed final command was retried; the ordered commands use identical source bindings. One Vitest worker bounds concurrency. No suite, assertion or internal timeout was weakened. Source/lock/config hashes were verified after every command.

Earlier attempts are retained: the host run passed 20,362 tests with 16 skips and failed one unchanged shared `/tmp/cez-agent` ENOTEMPTY fixture. A private-TMPDIR attempt was rejected after two unchanged path-length assertions failed. An initial Docker run passed 20,355 tests with 16 skips and failed eight tests because uid 1001 had no user record and its login profile discarded fixture PATH. All 117 tests in those four unchanged-main files pass in the qualified environment. The offline package attempt passed 28 and cancelled 9; the complete 37-test suite then passed on the host. No product/test source was changed for these failures.

[Independent review](https://github.com/open-mercato/cezar/pull/2737#pullrequestreview-6262776840) approved exact head `70edbc90aa3930dec500f27fcaa21ac8de152fa9`, confidence 0.94, with no actionable findings. The reviewer independently replayed mobile tests, original-red/patched-green checks, 20 installed/locked source comparisons, 83 dependency identities / 662 range comparisons, and 14 CodeQL identities / 19 source bindings / five existing proposal heads. It verified the full gate’s source and log hashes; later changes are documentation only. Parent replay passed with an empty child source diff. GitHub rejected author self-approval; this is a COMMENTED independent APPROVE, not eligible native approval or a merge-gate waiver.

Residual limits: sixteen other mobile tar alerts require 8.x and remain affected. Cross-spawn 7.0.6 is unchanged here and owned by PR #2734. Root dependency PRs #1253/#2724, docs #2723 and five existing CodeQL proposals are not duplicated. No local native platform build was run. Android and iOS CI passed at the reviewed head. The maintainer must verify current-head checks and any configured approval requirements before merging; this review supplies no eligible native approval. No backport: the mobile lock is absent from newest release/v0.20.x.

All 97 source alerts remain open on main: 5 handled on this PR, 69 skipped, 22 blocked, 1 deferred. Source records and main were rechecked unchanged after review. Raw snapshots, command logs, range/installed-path proofs and parent replay are in task Assets `69fb09a4-cdae-4e08-be08-423187873491`; independent evidence is in `602d224d-35b3-48d1-87d3-4d9fda53065b`. No merge, automerge, issue, release, alert dismissal or settings/workflow change occurred.
