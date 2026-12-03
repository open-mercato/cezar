# Execution plan — project command discovery from real setup files

**Brief (user, translated from Polish):** The terminal and Preview should detect the real commands
a project defines in its setup files — `package.json` for JavaScript, `composer.json` for PHP, the
equivalent for other technologies. Do not suggest default `npm` commands; build a map of the most
popular ecosystems (which config files they use, which scripts can be extracted) and suggest only
what is actually found in the repository.

## Goal

`discoverCommands` / `installCommand` (`packages/cezar/src/server/terminal/commands.ts`) suggest
only commands derived from files present in the worktree, across the common ecosystems, with the
right runner for each — and the cockpit never shows an `npm` default it did not find.

## Scope

- Server: a table-driven ecosystem map (`terminal/ecosystems.ts`) — JS/TS (package.json with the
  package manager from `packageManager` or the lockfile; deno.json tasks), PHP (composer.json
  scripts, Laravel `artisan`), Python (pyproject task tables + entry points, Pipfile scripts,
  Django `manage.py`), Ruby (Rakefile, `bin/dev`, `bin/rails`), Go (go.mod, `main` packages),
  Rust (Cargo.toml, cargo aliases), JVM (Gradle/Maven wrappers), .NET, Elixir (mix.exs),
  task runners (Makefile, justfile, Taskfile), Procfile, Docker Compose.
- Install command: derived from the detected package manager / lockfile only — no `npm install`
  fallback; PHP/Python/Elixir installs when their vendored dependency dir is missing.
- Contract: optional `start` flag on a discovered command (which ones start the app), additive.
- Cockpit: the Preview "Run the app" suggestion uses the `start` flag instead of matching
  `npm run|make`; input placeholders stop saying `npm run dev`.
- Docs: the ecosystem map in `terminal-discovery.mdx`.

## Non-goals

- Scanning sub-directories / monorepo packages (root of the worktree only, as today).
- Running anything; the discovery stays read-only.
- Changing the start-recipe storage or the lifecycle setup scripts.

## Implementation Plan

### Phase 1: Server discovery map
1.1 Ecosystem map module with parsers per ecosystem + unit tests.
1.2 Package-manager-aware JS scripts and lockfile-only install command; wire into `discoverCommands`.

### Phase 2: Contract and cockpit
2.1 Additive `start` flag in the contract; server marks start commands.
2.2 Preview suggestion by `start` flag; neutral placeholders; tests.

### Phase 3: Docs
3.1 Document the ecosystem map on the terminal-discovery page.

## Risks

- Behavior change: a `package.json` without lockfile or `packageManager` no longer gets an
  automatic `npm install` before "Run the app" (the user's explicit ask). Scripts still show with
  `npm run`, the runner `package.json` scripts belong to.
- TOML/YAML parse failures must degrade to "nothing from that source" (never throw).

## Progress

PR: #2645

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Server discovery map

- [x] 1.1 Ecosystem map module with parsers per ecosystem + unit tests — 42c17b583
- [x] 1.2 Package-manager-aware JS scripts and lockfile-only install command — 42c17b583

### Phase 2: Contract and cockpit

- [x] 2.1 Additive start flag in the contract; server marks start commands — 28ffc4548
- [x] 2.2 Preview suggestion by start flag; neutral placeholders; tests — 28ffc4548

### Phase 3: Docs

- [x] 3.1 Document the ecosystem map on the terminal-discovery page — ea3d64f3c
