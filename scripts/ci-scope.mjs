// Decides what ci.yml owes a pull request. Reads `git diff --name-status --no-renames` lines (or
// bare paths, read as modified) on stdin and prints $GITHUB_OUTPUT lines:
//   code=true|false        the Typecheck/build/package job runs
//   tests=none|related|full the vitest shards: nothing, `vitest related <files>`, or everything
//   platform=true|false    the cross-platform webhook/worktree job runs
//   package=true|false     the packaged-CLI legs (macOS, Windows) run
//   related<<…             the files handed to `vitest related` when tests=related
// Any doubt falls toward running more: an unknown path, a deletion or a shared root runs it all.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Root `*.md` is NOT here: `bc-route-inventory.test.ts` reads BACKWARD_COMPATIBILITY.md.
// codeql.yml's `paths-ignore` repeats this set; `ci-scope.test.ts` keeps the two equal.
export const DOCS_ONLY = [
  '.ai/specs/',
  '.ai/plans/',
  '.ai/analysis/',
  '.ai/runs/',
  'docs/adr/',
  'docs/mockups/',
  'docs/screenshots/',
];

// Source a vitest project's import graph reaches: `vitest related` finds every test that imports
// it, directly or not. Packages resolve to source (package `exports`, the web alias), so a
// contract or api-client change reaches the cezar and web tests that use it.
const GRAPH_SOURCE = [
  /^packages\/(cezar|api-client|contract|web)\/src\/.+\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|css)$/,
  /^packages\/desktop\/scripts\/.+\.(mjs|js)$/,
];

// Setup files no test imports, so the graph cannot see them: they run the whole suite.
const SETUP_FILES = new Set(['packages/cezar/vitest.setup.ts', 'packages/web/src/test-setup.ts']);

// Tests that read source as text, glob it raw, or start it as a separate process: the import
// graph cannot see those reads, so each test runs whenever a path starting with one of its
// prefixes changes. `ci-scope.test.ts` fails on a test that reads over the file system and is
// neither listed here nor exempted there, so the list stays complete.
const CEZAR = 'packages/cezar/src/';
const WEB = 'packages/web/src/';
const HARNESS_SKILL = 'packages/cezar/vendor/skills/cez-harness/';
export const TREE_GUARDS = {
  // Walk the whole service tree, or start the CLI (`index.ts`) and everything it loads.
  'packages/cezar/src/data-gitignore.test.ts': [CEZAR],
  'packages/cezar/src/control-lines.guard.test.ts': [CEZAR],
  'packages/cezar/src/core/gh-env.test.ts': [CEZAR],
  'packages/cezar/src/core/process-launch.test.ts': [CEZAR],
  'packages/cezar/src/relay/authorization.test.ts': [CEZAR],
  'packages/cezar/src/impact/impact-cli.test.ts': [CEZAR],
  'packages/cezar/src/index-env.test.ts': [CEZAR],
  'packages/cezar/src/unclean-exit.test.ts': [CEZAR],
  'packages/cezar/src/cez-bin-source.test.ts': [CEZAR],
  'packages/cezar/src/server/managers-api.test.ts': [CEZAR],
  'packages/cezar/src/server/manager-routing-e2e.test.ts': [CEZAR],
  'packages/cezar/src/core/runner-union.test.ts': ['packages/contract/src/', 'packages/api-client/src/', CEZAR, WEB],
  // Derives the platform list from live server source (`platformSensitiveFiles`) and pins its size.
  'packages/cezar/src/release/ci-scope.test.ts': ['packages/contract/src/', 'packages/api-client/src/', CEZAR],
  // Scans every test file for unlisted readers of this very map.
  'packages/cezar/src/release/ci-scope-guards.test.ts': [
    'packages/contract/src/',
    'packages/api-client/src/',
    CEZAR,
    WEB,
    'packages/desktop/scripts/',
  ],
  // Read or start one file (and, for a started module, what it imports).
  'packages/cezar/src/api-origin.test.ts': [`${CEZAR}index.ts`],
  'packages/cezar/src/core/heavy-shims.test.ts': [`${CEZAR}workspace/config.ts`],
  'packages/cezar/src/server/forge/forge-seam.test.ts': [CEZAR],
  'packages/cezar/src/git-worktree-skill-links.test.ts': [`${CEZAR}git-worktree.ts`],
  'packages/cezar/src/core/process-signals.test.ts': [`${CEZAR}core/process-signals.ts`],
  'packages/cezar/src/core/usage-windows.test.ts': ['packages/contract/src/usage-windows.ts'],
  // The shell ↔ cezar notification contract, shared with src-tauri's own tests (#2820).
  'packages/cezar/src/managers/system-notify.test.ts': ['packages/desktop/src-tauri/fixtures/notify-contract.json'],
  'packages/cezar/src/webhooks/transport-diagnostics.test.ts': [`${CEZAR}webhooks/`, `${CEZAR}core/secret-redaction.ts`],
  'packages/cezar/src/webhooks/transport-loopback.test.ts': [`${CEZAR}webhooks/`, `${CEZAR}core/secret-redaction.ts`],
  'packages/cezar/src/workflows/node-outputs-parity.test.ts': [`${WEB}lib/workflow-node-outputs.ts`],
  // The staged workflows also read their vendored runtime and the cockpit's source directly.
  'packages/cezar/src/harness/driver.test.ts': [HARNESS_SKILL],
  'packages/cezar/src/harness/git-recovery.test.ts': [HARNESS_SKILL],
  'packages/cezar/src/harness/index-normalization.test.ts': [HARNESS_SKILL, 'docs/multi-model-harness.md'],
  'packages/cezar/src/harness/process-tree-exit.test.ts': [`${CEZAR}harness/process-tree.ts`, `${CEZAR}core/process-launch.ts`, `${CEZAR}core/child-kill-guard.ts`],
  'packages/cezar/src/harness/reviewer-binding.test.ts': [`${CEZAR}harness/reviewer-binding.ts`, `${WEB}routes/new-task-harness-form.ts`],
  'packages/cezar/src/harness/reviewer-prompt.test.ts': [HARNESS_SKILL],
  'packages/cezar/src/harness/runtime-buffers.test.ts': [HARNESS_SKILL],
  'packages/cezar/src/harness/runtime-seam.test.ts': [HARNESS_SKILL],
  'packages/cezar/src/harness/safety.test.ts': [`${CEZAR}harness/issue-claim.ts`],
  'packages/cezar/src/harness/sparse-index-guards.test.ts': [HARNESS_SKILL],
  'packages/cezar/src/harness/sparse-staging.test.ts': [HARNESS_SKILL],
  'packages/cezar/src/harness/stage-path-sets.test.ts': [HARNESS_SKILL],
  'packages/cezar/src/harness/subject-stage-parity.test.ts': [HARNESS_SKILL],
  'packages/cezar/src/vendor-skills.test.ts': ['packages/cezar/vendor/skills/', 'scripts/vendor-skills.mjs'],
  'packages/cezar/src/workflows/cancel-concurrent-sessions.test.ts': [`${CEZAR}workflows/run.ts`],
  'packages/web/src/routes/new-task-bundle.test.ts': [
    `${WEB}routes/new-task.tsx`, `${WEB}routes/new-task-form.ts`, `${WEB}routes/settings/registry.tsx`, `${WEB}routes/task-thread/task-thread.tsx`,
    `${WEB}routes/task-git/run-git-step.tsx`, `${WEB}api/client.ts`, `${WEB}api/queries.ts`,
  ],
  'packages/web/src/routes/task-thread/subagent-dock.test.ts': [`${WEB}routes/task-thread/subagent-dock.ts`],
  'packages/web/src/routes/task-thread/thread-state-ordinary.test.ts': ['packages/web/e2e/fixtures/'],
  'packages/cezar/src/runs/event-history-harness.test.ts': [`${WEB}routes/task-thread/`],
  // Start vitest itself on a sibling test, so that test's whole graph is theirs.
  'packages/cezar/src/workspace/home-safety.test.ts': [`${CEZAR}workspace/`, `${CEZAR}paths.ts`],
  'packages/cezar/src/workspace/home-safety-isolation.test.ts': [`${CEZAR}workspace/`, `${CEZAR}paths.ts`],
  // Cockpit sweeps over source text.
  'packages/web/src/design-guardian.test.ts': [WEB, 'packages/web/e2e/'],
  // Design mode: discover every `*.scenarios.tsx` on disk, and run or read the `design/` CLI and fixtures.
  'packages/web/src/design-mode-exclusion.test.ts': [WEB, 'packages/web/design/'],
  'packages/web/src/design-html-build.test.ts': [WEB, 'packages/web/design/'],
  // `?raw` imports: vitest's graph does not follow them to the file on disk.
  'packages/web/src/dashboard-loading.test.ts': [`${WEB}routes.tsx`],
  'packages/web/src/components/kit-contract.test.ts': [`${WEB}components/`],
  'packages/web/src/routes/automations/design-sweep.test.ts': [
    `${WEB}routes/automations/`,
    `${WEB}routes/workflows/`,
    `${WEB}routes/workflow-graph/`,
    `${WEB}routes/inbox.tsx`,
  ],
  'packages/web/src/routes/settings/ui-strategy.test.ts': [
    `${WEB}routes/settings/`,
    `${WEB}components/telemetry-consent.tsx`,
    `${WEB}components/host-usage-widget.tsx`,
    `${WEB}api/agent-accounts.ts`,
  ],
  'packages/web/src/routes/task-workspace/column-containment.test.ts': [`${WEB}routes/task-workspace/workspace-columns.tsx`],
  'packages/web/src/routes/manager/manager-message.test.tsx': [`${WEB}routes/manager/`],
  'packages/web/src/components/chat/collapsible-message.test.tsx': [
    `${WEB}routes/task-thread/thread-items.tsx`,
    `${WEB}routes/manager/manager-message.tsx`,
    `${WEB}routes/new-view/new-view-shell.tsx`,
  ],
  'packages/web/src/routes/new-view/new-view-task-page-layout.test.ts': [
    `${WEB}routes/new-view/new-view-task-page.tsx`,
    `${WEB}routes/new-view/goal/goal-task-view.tsx`,
    `${WEB}routes/new-view/new-view-shell.tsx`,
    `${WEB}routes/task-workspace/layout-cards.tsx`,
    `${WEB}routes/task-thread/thread-items.tsx`,
  ],
  'packages/web/src/brand-asset.test.ts': [`${WEB}styles/index.css`],
  'packages/web/src/lib/device-identity.test.ts': [`${WEB}styles/index.css`],
  'packages/web/src/routes/task-thread/markdown.test.tsx': [`${WEB}styles/index.css`],
  'packages/web/src/styles/working-shimmer.test.ts': [`${WEB}styles/index.css`],
  'packages/web/src/styles/onboarding-accent.test.ts': [`${WEB}styles/index.css`],
  'packages/desktop/scripts/notch-ui.test.mjs': [`${WEB}routes/manager/manager-avatar.tsx`, 'packages/contract/src/managers.ts'],
  'packages/desktop/scripts/macos-icon.test.mjs': ['packages/desktop/scripts/icon.mjs'],
};

// Non-source files a test reads by path: a change runs exactly those tests.
export const DATA_READERS = {
  'BACKWARD_COMPATIBILITY.md': ['packages/cezar/src/server/bc-route-inventory.test.ts'],
  'packages/cezar/docs/webhooks.schema.json': ['packages/cezar/src/webhooks/schema.test.ts'],
};

// Files no import reaches: prose, and the browser e2e specs CI never runs. They run only the tree
// guards that read them (`design-guardian` scans `e2e/`), plus `code`: typecheck, and the package
// job packs READMEs.
const NO_TESTS = [/^docs\/(?!site\/).+\.md$/, /^docs\/site\//, /^[^/]+\.md$/, /^packages\/web\/e2e\//];

// Files tests start as separate processes or read as data (`new URL(…, import.meta.url)`): no
// import edge leads to them, so they run the whole suite.
const FIXTURES = [/(^|\/)(__fixtures__|fixtures|test-fixtures)\//, /\.testkit\.[^/]+$/];

// The cross-platform job tests webhook ownership, worktree removal, Windows handoff pipes and test
// home isolation: a PR runs it when one of those changes, when a module they import branches on the
// OS (`platformSensitiveFiles`), or when packaging changes. The source regexes double as the areas
// whose imports that walk follows.
const PLATFORM = [
  /^packages\/cezar\/src\/webhooks\//,
  /^packages\/cezar\/src\/git-worktree/,
  /^packages\/cezar\/src\/handoff/,
  /^packages\/cezar\/src\/workspace\/home-safety/,
  /^packages\/cezar\/src\/paths\.ts$/,
  /^packages\/cezar\/src\/fs-rename\.ts$/,
  /^packages\/cezar\/src\/runtime\//,
  /^packages\/cezar\/src\/core\/process-launch\.ts$/,
  /^packages\/cezar\/src\/core\/secret-redaction\.ts$/,
  /^packages\/cezar\/(package\.json|bin\/|scripts\/|test\/)/,
  /^packages\/(api-client|contract)\/package\.json$/,
  /^alias-cezar/,
];

// The packaged-CLI legs (macOS, Windows) install the release tarball and boot it: they also run for
// the CLI entry, its boot and lock path, the HTTP adapter, the static UI and self-update. Any other
// server change is covered on Linux by `verify`, and on every OS by the full run after merge.
const PACKAGE = [
  /^packages\/cezar\/src\/index\.ts$/,
  /^packages\/cezar\/src\/server\/(node-adapter|static-ui)/,
  /^packages\/cezar\/src\/self-update\//,
];

// The suites the cross-platform job runs, the seeds of `platformSensitiveFiles`.
export const PLATFORM_SUITES = [
  /^packages\/cezar\/src\/webhooks\/.+\.test\.ts$/,
  /^packages\/cezar\/src\/git-worktree-remove\.test\.ts$/,
  /^packages\/cezar\/src\/handoff-cli\.test\.ts$/,
  /^packages\/cezar\/src\/workspace\/home-safety[^/]*\.test\.ts$/,
];
// Hubs a suite imports only to host the code under test: following them reaches most of the
// server, whose OS branches these suites never exercise.
export const PLATFORM_HUBS = new Set([
  'packages/cezar/src/server/project-context.ts',
  'packages/cezar/src/workflows/run.ts',
]);
export const OS_BRANCH = /process\.platform|\bplatform\(\)|['"](win32|darwin)['"]|powershell|\\\\\.\\pipe/i;
const IMPORT = /(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g;
const PACKAGE_ENTRY = {
  '@open-mercato/cezar-contract': 'packages/contract/src/index.ts',
  '@open-mercato/cezar-api-client': 'packages/api-client/src/index.ts',
};

/**
 * Source files the platform suites test for OS behaviour: what the suites and the platform areas
 * import, past no hub, that branches on the OS. A changed file counts when its base version
 * (`readBase`) did, so a PR deleting a file's only OS branch still runs the job.
 */
export function platformSensitiveFiles(root, { changed = [], readBase = () => null } = {}) {
  const isFile = (path) => existsSync(join(root, path)) && statSync(join(root, path)).isFile();
  const resolveImport = (from, spec) => {
    if (PACKAGE_ENTRY[spec]) return PACKAGE_ENTRY[spec];
    if (!spec.startsWith('.')) return null;
    const base = join(dirname(from), spec.replace(/\?.*$/, ''));
    return [base, base.replace(/\.js$/, '.ts'), `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find(isFile) ?? null;
  };
  const walk = (dir) => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
  const isSuite = (path) => PLATFORM_SUITES.some((re) => re.test(path));
  const seen = new Set();
  const stack = walk('packages/cezar/src').filter(isSuite);
  while (stack.length > 0) {
    const file = stack.pop();
    if (seen.has(file) || PLATFORM_HUBS.has(file)) continue;
    seen.add(file);
    if (!isSuite(file) && !PLATFORM.some((re) => re.test(file))) continue;
    for (const m of readFileSync(join(root, file), 'utf8').matchAll(IMPORT)) {
      const next = resolveImport(file, m[1] ?? m[2] ?? m[3]);
      if (next && !seen.has(next)) stack.push(next);
    }
  }
  const touched = new Set(changed);
  return new Set([...seen].filter((path) => !path.includes('.test.')).filter((path) =>
    OS_BRANCH.test(readFileSync(join(root, path), 'utf8')) || (touched.has(path) && OS_BRANCH.test(readBase(path) ?? '')),
  ));
}

// Past this many source files a related run walks as much as the full suite does.
export const RELATED_CAP = 300;

/** `[status, path]` from one `--name-status` line or a bare path. */
function parseLine(line) {
  const parts = line.split('\t');
  if (parts.length >= 2) return [parts[0].trim().charAt(0), parts[parts.length - 1].trim()];
  return ['M', line.trim()];
}

/** The scope a PR owes; no paths at all is the full run. */
export function decideScope(lines, { platformFiles = new Set() } = {}) {
  const changed = lines.filter((line) => line.trim()).map(parseLine);
  const full = { code: true, tests: 'full', platform: true, package: true, related: [] };
  if (changed.length === 0) return full;
  let code = false;
  let platform = false;
  let packaged = false;
  let runsTests = false;
  const related = new Set();
  for (const [status, path] of changed) {
    // A quoted path (non-ASCII under core.quotePath) matches nothing below: it runs everything.
    if (DOCS_ONLY.some((prefix) => path.startsWith(prefix))) continue;
    code = true;
    if (PLATFORM.some((re) => re.test(path)) || platformFiles.has(path)) platform = packaged = true;
    if (PACKAGE.some((re) => re.test(path))) packaged = true;
    for (const [test, reads] of Object.entries(TREE_GUARDS)) {
      if (!reads.some((prefix) => path.startsWith(prefix))) continue;
      related.add(test);
      runsTests = true;
    }
    if (path in DATA_READERS) {
      for (const test of DATA_READERS[path]) related.add(test);
      runsTests = true;
      continue;
    }
    if (NO_TESTS.some((re) => re.test(path))) continue;
    // A deleted module leaves no node in the graph to find its importers by.
    if (SETUP_FILES.has(path) || status === 'D' || FIXTURES.some((re) => re.test(path))) return full;
    if (!GRAPH_SOURCE.some((re) => re.test(path))) return full;
    related.add(path);
    runsTests = true;
  }
  if (related.size > RELATED_CAP) return full;
  if (!runsTests) return { code, tests: 'none', platform, package: packaged, related: [] };
  return { code, tests: 'related', platform, package: packaged, related: [...related].sort() };
}

/** `true` when any changed path can reach a suite; no paths at all is `true`. */
export function suitesNeeded(paths) {
  return decideScope(paths).code;
}

export function formatOutput(scope) {
  const out = [`code=${scope.code}`, `tests=${scope.tests}`, `platform=${scope.platform}`, `package=${scope.package}`];
  out.push('related<<CI_SCOPE_EOF', ...scope.related, 'CI_SCOPE_EOF');
  return out.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const lines = readFileSync(0, 'utf8').split('\n');
  // CI_SCOPE_BASE: the ref the diff is against (the PR merge commit's first parent).
  const baseRef = process.env.CI_SCOPE_BASE;
  const readBase = (path) => {
    if (!baseRef) return null;
    const shown = spawnSync('git', ['show', `${baseRef}:${path}`], { cwd: root, encoding: 'utf8' });
    return shown.status === 0 ? shown.stdout : null;
  };
  const changed = lines.filter((line) => line.trim()).map((line) => parseLine(line)[1]);
  const platformFiles = platformSensitiveFiles(root, { changed, readBase });
  console.error(`ci-scope: ${platformFiles.size} OS-sensitive modules run the platform job`);
  console.log(formatOutput(decideScope(lines, { platformFiles })));
}
