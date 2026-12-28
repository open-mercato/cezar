import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// scripts/ci-scope.mjs runs `vitest related`, which only sees imports. A test that reads source
// over the file system, globs it raw or starts it as a child process must be a TREE_GUARD, or a
// PR touching what it reads runs it nowhere. This finds those tests and fails on an unlisted one.

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const { TREE_GUARDS } = (await import(new URL('scripts/ci-scope.mjs', new URL('../../../../', import.meta.url)).href)) as {
  TREE_GUARDS: Record<string, string[]>;
};

const TEST_ROOTS = ['packages/cezar/src', 'packages/api-client/src', 'packages/contract/src', 'packages/web/src', 'packages/desktop/scripts'];
// Anchored at the test's own location, or at the working directory vitest runs in.
const ANCHORED = /import\.meta\.(url|dirname|glob)|__dirname|process\.cwd\(\)/;
// `?raw`, `?inline` and `?url` imports: vite loads the file, vitest's `related` graph cannot see it.
const QUERY_IMPORT = /(?:from\s*|import\s*\(\s*|import\s+)['"`][^'"`]+\?(raw|inline|url)['"`]|query:\s*['"`]\?(raw|inline|url)['"`]/;
const READS = /\b(readFileSync|readFile|readdirSync|readdir|globSync|glob|createReadStream)\(|import\.meta\.glob\s*(<[^>]*>)?\(/;
const STARTS = /new URL\(\s*['"`][^'"`]*\.(ts|tsx|mts|mjs)['"`]\s*,\s*import\.meta\.url\s*\)|'src',\s*'index\.ts'/;
const SOURCE_LITERAL = /['"`][^'"`\s]*\.(ts|tsx|mts|mjs)['"`]/;
const ANCHOR_TOKEN = /import\.meta\.(url|dirname)|__dirname/;

/** A `join`/`resolve` that builds a source path from the test's own location, e.g.
 *  `join(dirname(fileURLToPath(import.meta.url)), 'x.ts')` or `join(here, 'x.ts')`. */
function joinsSourcePath(text: string): boolean {
  const anchored = [...text.matchAll(/(?:const|let|var)\s+(\w+)\s*=[^;\n]*(?:import\.meta\.(?:url|dirname)|__dirname)/g)].map((m) => m[1]!);
  const names = anchored.length ? new RegExp(`\\b(${anchored.join('|')})\\b`) : null;
  return text.split('\n').some((line) =>
    /\b(join|resolve)\(/.test(line) && SOURCE_LITERAL.test(line) && !/\.test\.(ts|tsx|mts|mjs)['"`]/.test(line)
    && (ANCHOR_TOKEN.test(line) || (names?.test(line) ?? false)));
}

// Reviewed: these read or start only paths ci-scope already sends to the full suite (fixtures,
// testkits, `scripts/`, `.github/`, JSON data, files outside a package's `src`), temp dirs they
// made themselves, or a module the test also imports.
const NOT_SOURCE_READERS = new Set([
  // Golden fixtures and fixture processes under `__fixtures__/`, `fixtures/` or `test-fixtures/`.
  'packages/cezar/src/automations/deferred-start.test.ts',
  'packages/cezar/src/core/antigravity-ui-mapper.test.ts',
  'packages/cezar/src/core/claude-ui-mapper.test.ts',
  'packages/cezar/src/core/codex-app-server-runner.test.ts',
  'packages/cezar/src/core/codex-model-catalog.test.ts',
  'packages/cezar/src/core/codex-policy-diagnostics.test.ts',
  'packages/cezar/src/core/codex-restricted-runner.test.ts',
  'packages/cezar/src/core/codex-tool-policy.test.ts',
  'packages/cezar/src/core/codex-ui-mapper.test.ts',
  'packages/cezar/src/core/codex-usage-probe.test.ts',
  'packages/cezar/src/core/copilot-ui-mapper.test.ts',
  'packages/cezar/src/core/cursor-ui-mapper.test.ts',
  'packages/cezar/src/core/gemini-ui-mapper.test.ts',
  'packages/cezar/src/core/junie-ui-mapper.test.ts',
  'packages/cezar/src/core/kimi-ui-mapper.test.ts',
  'packages/cezar/src/core/omp-ui-mapper.test.ts',
  'packages/cezar/src/core/opencode-server-runner.test.ts',
  'packages/cezar/src/core/opencode-ui-mapper.test.ts',
  'packages/cezar/src/core/opencode-v2-runner.test.ts',
  'packages/cezar/src/core/pi-ui-mapper.test.ts',
  'packages/cezar/src/core/runner-factory.test.ts',
  'packages/cezar/src/core/ui-parity.test.ts',
  'packages/cezar/src/core/usage-windows-runner.test.ts',
  'packages/cezar/src/runs/store-concurrency.test.ts',
  'packages/cezar/src/runs/ui-event-sink.test.ts',
  'packages/cezar/src/server/review-publish-real-cards.test.ts',
  'packages/cezar/src/workflows/auth-park.test.ts',
  'packages/cezar/src/workflows/continue-stale-active.test.ts',
  // A `*.testkit.*` child.
  'packages/cezar/src/automations/store.test.ts',
  // Mock agents in `packages/cezar/scripts/` (plus fixtures and temp dirs).
  'packages/cezar/src/core/claude-cli-runner.test.ts',
  'packages/cezar/src/core/copilot-acp-runner.test.ts',
  'packages/cezar/src/core/gemini-acp-runner.test.ts',
  'packages/cezar/src/core/junie-auth-probe.test.ts',
  'packages/cezar/src/core/junie-model-catalog.test.ts',
  'packages/cezar/src/core/junie-runner.test.ts',
  'packages/cezar/src/managers/engine.test.ts',
  'packages/cezar/src/workflows/auto-resume.test.ts',
  'packages/cezar/src/workflows/autonomous-nudge.test.ts',
  'packages/cezar/src/workflows/dispatch-engine.test.ts',
  'packages/cezar/src/workflows/run.test.ts',
  'packages/cezar/src/core/kimi-runner.test.ts',
  'packages/cezar/src/workflows/lifecycle-settlement.test.ts',
  'packages/cezar/src/workflows/opencode-v2-failure.test.ts',
  'packages/cezar/src/workflows/recover-session-failure.test.ts',
  'packages/cezar/src/workflows/quiet-waits.test.ts',
  // JSON data in `src`, `skills/`, `test-vectors/`, `docs/`, root scripts, workflows, desktop
  // assets, `index.html`: none of it is graph source.
  'packages/cezar/src/impact/publish.test.ts',
  'packages/cezar/src/impact/skill-files.test.ts',
  'packages/cezar/src/impact/validate.test.ts',
  'packages/cezar/src/relay/vectors.test.ts',
  'packages/cezar/src/release/ci-scope-plan.test.ts',
  'packages/cezar/src/release/github-client.test.ts',
  'packages/cezar/src/release/release-workflows.test.ts',
  'packages/cezar/src/server/bc-route-inventory.test.ts',
  'packages/cezar/src/webhooks/schema.test.ts',
  'packages/desktop/scripts/bump-homebrew-cask.test.mjs',
  'packages/desktop/scripts/desktop-release-workflow.test.mjs',
  'packages/web/src/boot-guard.test.ts',
  // Temp dirs only, or a child that starts a module the test imports itself.
  'packages/cezar/src/core/secret-redaction.test.ts',
  'packages/cezar/src/server/review-question-lifecycle.test.ts',
  'packages/cezar/src/tracker-association.test.ts',
  'packages/cezar/src/webhooks/ownership.test.ts',
  'packages/cezar/src/webhooks/service-diagnostics.test.ts',
  'packages/cezar/src/webhooks/transport-retry-after.test.ts',
  'packages/cezar/src/workflows/check-step.test.ts',
  'packages/cezar/src/chat/bindings.test.ts',
  'packages/cezar/src/chat/ownership.test.ts',
  'packages/cezar/src/chat/state.test.ts',
  'packages/cezar/src/extensions/manager-process.test.ts',
  'packages/cezar/src/extensions/store.test.ts',
  'packages/cezar/src/workspace/heavy-slots.test.ts',
  // Read or build from `packages/chat-plugins/`, outside the graph: a change there runs the full suite.
  'packages/cezar/src/extensions/chat-bridge-slack.test.ts',
  'packages/cezar/src/extensions/chat-selection-lifetime.test.ts',
  'packages/cezar/src/extensions/chat-selection-policy.test.ts',
  'packages/cezar/src/extensions/chat-selection-recovery.test.ts',
  'packages/cezar/src/extensions/chat-selection-store.test.ts',
  'packages/cezar/src/extensions/delivery-catalog.test.ts',
  'packages/cezar/src/extensions/project-runtime.test.ts',
  'packages/cezar/src/extensions/public-chat-worker.test.ts',
  'packages/cezar/src/extensions/trusted-chat-worker.test.ts',
  'packages/cezar/src/extensions/unreadable-state.test.ts',
  // Use `process.cwd()` only as a value (a spawn cwd, a redaction sample); read temp files.
  'packages/cezar/src/core/antigravity-runner.test.ts',
  'packages/cezar/src/core/codex-app-server-transport.test.ts',
  'packages/cezar/src/core/codex-restricted-pipeline.test.ts',
  'packages/cezar/src/telemetry.test.ts',
  'packages/cezar/src/core/child-kill-guard.test.ts',
  'packages/cezar/src/crash-logging.test.ts',
  'packages/cezar/src/workflows/check-process.test.ts',
]);

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === 'node_modules') return [];
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

const readers = TEST_ROOTS.flatMap((dir) => walk(join(root, dir)))
  .filter((path) => /\.test\.(ts|tsx|mts|mjs)$/.test(path))
  .map((path) => relative(root, path).split('\\').join('/'))
  .filter((path) => {
    const text = readFileSync(join(root, path), 'utf8');
    return QUERY_IMPORT.test(text) || (ANCHORED.test(text) && (READS.test(text) || STARTS.test(text) || joinsSourcePath(text)));
  });

describe('ci scope tree guards', () => {
  it('finds the source readers it is meant to find', () => {
    expect(readers).toEqual(expect.arrayContaining([
      'packages/web/src/design-guardian.test.ts',
      'packages/cezar/src/control-lines.guard.test.ts',
      'packages/cezar/src/core/runner-union.test.ts',
      'packages/web/src/dashboard-loading.test.ts',
    ]));
  });

  it('lists every test that reads or starts source over the file system', () => {
    const unlisted = readers.filter((path) => !(path in TREE_GUARDS) && !NOT_SOURCE_READERS.has(path));
    expect(unlisted, 'add each to TREE_GUARDS in scripts/ci-scope.mjs, or to NOT_SOURCE_READERS here').toEqual([]);
  });

  it('keeps no stale exemption', () => {
    const stale = [...NOT_SOURCE_READERS].filter((path) => !readers.includes(path) || path in TREE_GUARDS);
    expect(stale).toEqual([]);
  });
});
