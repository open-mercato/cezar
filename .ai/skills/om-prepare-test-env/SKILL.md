---
name: om-prepare-test-env
description: Set up and reuse the local cezar test environment for QA. Covers bootstrapping the built server, keeping it alive after the bootstrap shell exits, reusing a healthy instance, and the platform-specific detached-process details. Use when a task needs to launch or troubleshoot the repository's test environment.
---

# Repository test-environment notes

- Launch the built cezar server through `.ai/scripts/test-env-up.sh`; its app process must use `nohup` with stdin detached so it survives non-interactive bootstrap shells. This prevents a descriptor from reporting a server that is terminated as soon as the bootstrap command exits.
- Fresh worktrees have no workspace links or runtime dependencies. The generated entrypoint must run the compound `npm ci && npm run build` chain through `sh -c`, include `packages/contract/src` in its build fingerprint, and require `node_modules/zod/package.json` as a cache artifact. This prevents `@open-mercato/cezar-contract` from resolving as missing/unknown during `tsc` and prevents a cached build from starting without runtime dependencies. Do not require `packages/api-client/dist`: the web build aliases that workspace to source and the root build does not emit that directory. Run `CEZ_AGENT_MODELS_LOCKED=1 sh .ai/scripts/test-env-up.sh --force` for locked-model QA.

- On macOS without a `setsid` utility, the launcher uses Node `spawn({ detached: true })` with detached stdin and log file descriptors. `nohup` alone keeps the tool runner process group and the server can disappear immediately after a successful health check. Verify with two separate invocations of `sh .ai/scripts/test-env-up.sh`; the second must report `TEST_ENV_REUSED=1`.
