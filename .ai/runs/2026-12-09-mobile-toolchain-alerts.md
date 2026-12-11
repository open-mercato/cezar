# Patch mobile toolchain alert sources

Goal: remove Dependabot alerts 112, 101, 141, 85 and 127 from the mobile build-tool lock through compatible parent upgrades, with independent removal and integration proof.

Source doc: .ai/specs/2026-10-31-mobile-apps-manager-first.md
Engine: om-auto-create-pr (steps: 4, --loop: no)
Base: main, 215538b00dfaef950f8ea42306d958965bd9c904
Claim-Run: 69fb09a4-cdae-4e08-be08-423187873491

## Scope

Only packages/mobile/package-lock.json, focused mobile dependency tests, this execution plan and verification notes. Capacitor CLI 8.6.0 already admits rimraf ^6.0.1 and tar ^7.5.3. Rimraf 6.1.4 admits glob ^14.0.3, which admits minimatch ^11.0.5. Verified patched releases: glob 14.0.7, minimatch 11.0.8, tar 7.5.24. Engine floors fit the mobile CLI’s existing Node >=22 requirement. No configured dependency age policy was found in the repository npm/Dependabot configuration.

Security-Source: open-mercato/cezar:dependabot:112
Security-Source: open-mercato/cezar:dependabot:101
Security-Source: open-mercato/cezar:dependabot:141
Security-Source: open-mercato/cezar:dependabot:85
Security-Source: open-mercato/cezar:dependabot:127
Security-Fingerprint: tar,glob,minimatch:packages/mobile/package-lock.json

Non-goals: manifests, broad overrides, application/runtime behavior, native mobile builds, settings/workflows, issues/advisory selection, merges/automerge, alert dismissal or QA waivers. Other tar alerts require major8 and are not fixed here. Cross-spawn alerts126/138/140 belong to PR2734. Root dependency proposals1253/2724 and docs2723 are not duplicated.

## Implementation plan

### Phase 1: Minimal compatible remediation

1.1 Update only the mobile toolchain chain and add version/removal tests. Prove the version tests reject the original lock, then pass the patched locked and clean-installed graph. Record parent resolution and ordinary tar/glob/rimraf integration behavior.
1.2 Run mobile checks/tests and full installed resolution; inspect the lock diff and preserve all unrelated entries including cross-spawn. Record residual vulnerable sources and release-line applicability.

### Phase 2: Validation and review

2.1 Run the configured gate in order: npm run typecheck; npm test; npm run test:unit; npm run build; npm run test:package. Use bounded commands and record exact environment/concurrency details and any pre-existing failures.
2.2 Dispatch the final independent review of this branch, resolve findings without rewriting history, refresh alert/PR/claim inputs, publish verification on the same PR, promote only with complete evidence and approve verdict, and release owned claim.

## Risks

Glob/minimatch upgrade via an admitted parent crosses their internal major versions, requiring ordinary filesystem behavior coverage. Tar7.5.24 fixes only112; sixteen other tar sources remain. The full root gate is large and environment-sensitive; incomplete verification keeps the PR draft. Native Windows/macOS/iOS/Android execution is not claimed. The installed skill’s canonical GitHub atomic helpers are used run-locally when the old tracked descriptor omits them; no repository settings or workflow changes.

The first read-only dependency child failed before model startup because Codex rejected its restricted tool grant. Parent performs tightly coupled implementation and eligibility; the second/final child slot is reserved for independent review. No unreviewed child code is merged.

## Progress

PR: #2737

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Minimal compatible remediation

- [x] 1.1 Update mobile toolchain and prove target removal — 3270ff48b
- [x] 1.2 Verify mobile resolution and integration — 3270ff48b

### Phase 2: Validation and review

- [x] 2.1 Pass ordered repository validation gate — 3270ff48b (product); validated 67828d62a
- [x] 2.2 Complete independent review and publish evidence — f650d2158
