// Decides what ci.yml owes a pull request. Reads `git diff --name-status --no-renames` lines (or
// bare paths, read as modified) on stdin and prints $GITHUB_OUTPUT lines:
//   code=true|false        the Typecheck/build/package job runs
//   tests=none|related|full the vitest shards: nothing, `vitest related <files>`, or everything
//   platform=true|false    the cross-platform webhook/worktree job runs
//   related<<…             the files handed to `vitest related` when tests=related
// Any doubt falls toward running more: an unknown path, a deletion or a shared root runs it all.
import { readFileSync } from 'node:fs';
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

// Tests that read a source tree as text, not through imports: they ride along with any related
// run touching that tree. Route guards need no entry: they import server.ts, so the graph has them.
export const TREE_GUARDS = [
  { tree: 'packages/cezar/src/', tests: ['packages/cezar/src/data-gitignore.test.ts'] },
];

// Non-source files a test reads by path: a change runs exactly those tests.
const DATA_READERS = {
  'BACKWARD_COMPATIBILITY.md': ['packages/cezar/src/server/bc-route-inventory.test.ts'],
  'docs/webhooks.schema.json': ['packages/cezar/src/webhooks/schema.test.ts'],
};

// Files no vitest suite reads: prose, and the browser e2e specs CI never runs. They still run
// `code` (typecheck, and the package job packs READMEs), not the unit tests.
const NO_TESTS = [/^docs\/(?!site\/).+\.md$/, /^docs\/site\//, /^[^/]+\.md$/, /^packages\/web\/e2e\//];

// Only the server side (and what it imports) runs on macOS and Windows; a cockpit-only change
// cannot change filesystem ownership or worktree removal there.
const PLATFORM = /^(packages\/(cezar|api-client|contract)\/|alias-cezar)/;

// Past this many source files a related run walks as much as the full suite does.
export const RELATED_CAP = 300;

/** `[status, path]` from one `--name-status` line or a bare path. */
function parseLine(line) {
  const parts = line.split('\t');
  if (parts.length >= 2) return [parts[0].trim().charAt(0), parts[parts.length - 1].trim()];
  return ['M', line.trim()];
}

/** The scope a PR owes; no paths at all is the full run. */
export function decideScope(lines) {
  const changed = lines.filter((line) => line.trim()).map(parseLine);
  const full = { code: true, tests: 'full', platform: true, related: [] };
  if (changed.length === 0) return full;
  let code = false;
  let platform = false;
  let runsTests = false;
  const related = new Set();
  for (const [status, path] of changed) {
    // A quoted path (non-ASCII under core.quotePath) matches nothing below: it runs everything.
    if (DOCS_ONLY.some((prefix) => path.startsWith(prefix))) continue;
    code = true;
    if (PLATFORM.test(path)) platform = true;
    if (path in DATA_READERS) {
      for (const test of DATA_READERS[path]) related.add(test);
      runsTests = true;
      continue;
    }
    if (NO_TESTS.some((re) => re.test(path))) continue;
    // A deleted module leaves no node in the graph to find its importers by.
    if (SETUP_FILES.has(path) || status === 'D' || !GRAPH_SOURCE.some((re) => re.test(path))) return full;
    related.add(path);
    runsTests = true;
    for (const guard of TREE_GUARDS) if (path.startsWith(guard.tree)) for (const test of guard.tests) related.add(test);
  }
  if (related.size > RELATED_CAP) return full;
  if (!runsTests) return { code, tests: 'none', platform, related: [] };
  return { code, tests: 'related', platform, related: [...related].sort() };
}

/** `true` when any changed path can reach a suite; no paths at all is `true`. */
export function suitesNeeded(paths) {
  return decideScope(paths).code;
}

export function formatOutput(scope) {
  const out = [`code=${scope.code}`, `tests=${scope.tests}`, `platform=${scope.platform}`];
  out.push('related<<CI_SCOPE_EOF', ...scope.related, 'CI_SCOPE_EOF');
  return out.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(formatOutput(decideScope(readFileSync(0, 'utf8').split('\n'))));
}
