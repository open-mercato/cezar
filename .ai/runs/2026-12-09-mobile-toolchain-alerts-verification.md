# Mobile toolchain verification — PR2737

Product commit: 3270ff48b. Original main: 215538b00dfaef950f8ea42306d958965bd9c904.

Capacitor CLI8.6.0 stays unchanged. Its existing rimraf^6.0.1 admits6.1.4, which brings glob14.0.9 and minimatch11.0.12. Its tar^7.5.3 admits7.5.24. Path-scurry3.0.3 and @isaacs/nonrecursive-glob-match1.1.0 are required descendants. Two incidental brace-expansion/lru-cache updates were discarded; their old versions still satisfy the new parents, confirmed by a fresh npm ci and npm ls --all. No manifests, overrides or other lock entries changed. All selected engines fit mobile’s pre-existing Node>=22 floor.

Targets: Dependabot112 (tar GHSA-ph3c-p786-j4rp),101/141 (glob GHSA-qxr8-q827-836c/GHSA-c6wh-w8c3-cv3g),85/127 (minimatch GHSA-g3hv-75wg-m249/GHSA-c859-jr93-m5j4).

Before/after: isolated clean original and patched installs confirm actual parent-resolved paths. Original tar7.5.22/glob13.0.6/minimatch10.2.6 fail the three new removal guards; the other three tests pass against the original. Patched locked and installed copies pass all six tests. Additional checks compare exact source advisory intervals against every committed copy. These are version/range and ordinary behavior checks; no exploit/native-platform reproduction is claimed.

Every following command exited0, each prefixed `timeout 300`:

- `npm --prefix packages/mobile ci --no-audit --no-fund`
- `node --test packages/mobile/test/toolchain-security.test.mjs` —6pass.
- `npm --prefix packages/mobile ls --all` —valid full installed graph.
- `npm --prefix packages/mobile run check` —framework-free and Xcode source parity pass.
- `npm --prefix packages/mobile test` —154pass,0skip.
- `node packages/mobile/node_modules/@capacitor/cli/bin/capacitor --version` —8.6.0.
- `git diff --check` —pass.

The runtime tests perform ordinary filesystem matching/selective removal and a benign tar pack/extract round trip. All data lives in freshly created temporary directories removed through test cleanup. No app UI or native code changes. Native Android/iOS builds were not run.

Residual limits: sixteen other mobile tar advisories require8.x and remain affected; cross-spawn7.0.6 is unchanged here and owned by PR2734. Root dependency PR1253 and Hono2724, docs2723, and five existing CodeQL proposals are not duplicated. Source alerts remain open and main remains unchanged until authorized merge/rescan. No backport: the mobile lock is absent from newest release/v0.20.x.

Full ordered repository validation passed on unchanged product inputs at head `67828d62af641d85a43095daf224c0efca2a24e2`. Each command below ran in order with exit0:

| Exact command | Exit | Seconds |
| --- | ---: | ---: |
| `timeout 3600 npm run typecheck` | 0 | 22.9 |
| `timeout 3600 npm test -- --maxWorkers=1` | 0 | 2239.4 |
| `timeout 3600 npm run test:unit` | 0 | 20.8 |
| `timeout 3600 npm run build` | 0 | 15.4 |
| `timeout 3600 npm run test:package` | 0 | 21.6 |

Test Files  1215 passed | 3 skipped (1218)
Tests  20363 passed | 16 skipped (20379)

Environment: the first four commands passed in cached Node24.23.0 Bookworm Docker (`9a870218441c`), tests as named uid1001, isolated `/tmp` and HOME, no network/ports/secrets, read-only host public login profile and copied npm cache. The final package command was retried on the normal Node24.22.2 host after nine unchanged dry-run release fixtures timed out with container networking disabled. Only that failed final command was repeated; all five commands remain ordered on identical product inputs. One Vitest worker; all suites, assertions and internal timeouts unchanged. Source/lock/config hashes were verified after every command.

Earlier attempts remain disclosed: the host run passed20,362tests with16skips and failed one unchanged shared `/tmp/cez-agent` ENOTEMPTY fixture. A private-TMPDIR attempt was rejected after two unchanged path-length assertions failed. An initial Docker run passed20,355tests with16skips and failed eight tests because uid1001 had no user record and Debian’s login profile discarded fixture PATH. All117tests in those four unchanged-main fixture files pass in the final qualified environment, and the main suite is green. The network-disabled package attempt passed28tests and cancelled9dry-run release fixtures at120seconds; the unchanged complete37-test package suite then passed on the normal host. All five commands have passing results on the same bound inputs. No product/test source was changed to accommodate those failures.

Independent final review is pending, so the PR remains draft. Full raw snapshots, logs, ranges and installed-path evidence are retained in this task’s Assets directory,69fb09a4-cdae-4e08-be08-423187873491.
