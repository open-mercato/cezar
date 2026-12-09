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

Full ordered repository validation and final independent review are pending. The PR stays draft until they pass. Detailed raw snapshots, command logs, ranges, and installed-path evidence are retained in this scheduled task’s Assets directory,69fb09a4-cdae-4e08-be08-423187873491.
