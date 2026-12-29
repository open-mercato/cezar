import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// ci.yml's `scope` job (scripts/ci-scope.mjs): a wrong "docs-only" answer merges code with the
// required checks green and nothing run, so the decision and its wiring are pinned here.

const root = new URL('../../../../', import.meta.url);
const script = fileURLToPath(new URL('scripts/ci-scope.mjs', root));
type Scope = { code: boolean; tests: 'none' | 'related' | 'full'; platform: boolean; package: boolean; related: string[] };
const { DOCS_ONLY, TREE_GUARDS, DATA_READERS, RELATED_CAP, decideScope, suitesNeeded, platformSensitiveFiles } = (await import(
  new URL('scripts/ci-scope.mjs', root).href
)) as {
  DOCS_ONLY: string[];
  TREE_GUARDS: Record<string, string[]>;
  DATA_READERS: Record<string, string[]>;
  RELATED_CAP: number;
  decideScope: (lines: string[], options?: { platformFiles?: Set<string> }) => Scope;
  platformSensitiveFiles: (root: string, options?: { changed?: string[]; readBase?: (path: string) => string | null }) => Set<string>;
  suitesNeeded: (paths: string[]) => boolean;
};
const load = (rel: string) => parse(readFileSync(new URL(rel, root), 'utf8')) as Record<string, any>;

describe('ci scope', () => {
  it('skips the suites when every path is docs-only', () => {
    expect(suitesNeeded(['.ai/specs/2026-11-23-x.md'])).toBe(false);
    expect(suitesNeeded(['.ai/specs/x.md', '.ai/specs/assets/x/shot.png', 'docs/mockups/a.html', '.ai/runs/r/notes.md'])).toBe(false);
  });

  it('runs them for any other path, including root and docs Markdown', () => {
    for (const path of [
      'BACKWARD_COMPATIBILITY.md',
      'README.md',
      'docs/reference.md',
      'docs/site/content/docs/index.mdx',
      '.ai/specsx/a.md',
      '.ai/skills/x/SKILL.md',
      '"docs/adr/\\303\\251.md"',
      'packages/cezar/src/index.ts',
    ]) expect(suitesNeeded(['.ai/specs/x.md', path]), path).toBe(true);
  });

  it('fails toward running them on an empty list', () => {
    expect(suitesNeeded([])).toBe(true);
    expect(suitesNeeded(['', '  '])).toBe(true);
  });

  it('prints GITHUB_OUTPUT lines', () => {
    const run = (input: string) => execFileSync('node', [script], { input, encoding: 'utf8' }).trim();
    expect(run('.ai/specs/x.md\n')).toBe('code=false\ntests=none\nplatform=false\npackage=false\nrelated<<CI_SCOPE_EOF\nCI_SCOPE_EOF');
    expect(run('M\tpackage.json\n')).toContain('code=true\ntests=full\nplatform=true\npackage=true');
    // The CLI derives the OS-branching modules the platform suites reach.
    expect(run('M\tpackages/cezar/src/runtime/process-identity.ts\n')).toContain('platform=true\npackage=true');
    expect(run('')).toContain('tests=full');
    const related = run('M\tpackages/web/src/lib/x.ts\n');
    expect(related).toContain('tests=related\nplatform=false\npackage=false\nrelated<<CI_SCOPE_EOF\n');
    expect(related).toContain('\npackages/web/src/lib/x.ts\n');
  });

  it('runs only the tests a source change reaches, plus the tree guards that read it', () => {
    const scope = decideScope(['M\tpackages/cezar/src/managers/x.ts', 'A\tpackages/cezar/src/managers/x.test.ts', 'M\t.ai/specs/x.md']);
    expect(scope).toMatchObject({ code: true, tests: 'related', platform: false });
    const cezarGuards = Object.entries(TREE_GUARDS)
      .filter(([, reads]) => reads.includes('packages/cezar/src/'))
      .map(([test]) => test);
    expect(cezarGuards).toEqual(expect.arrayContaining([
      'packages/cezar/src/data-gitignore.test.ts',
      'packages/cezar/src/control-lines.guard.test.ts',
      'packages/cezar/src/core/runner-union.test.ts',
    ]));
    expect(scope.related).toEqual(
      [...new Set(['packages/cezar/src/managers/x.ts', 'packages/cezar/src/managers/x.test.ts', ...cezarGuards])].sort(),
    );
    expect(decideScope(['packages/web/src/routes/task-workspace/workspace-columns.tsx']).related).toEqual(expect.arrayContaining([
      'packages/web/src/routes/task-workspace/column-containment.test.ts',
      'packages/web/src/design-guardian.test.ts',
      'packages/cezar/src/core/runner-union.test.ts',
    ]));
    expect(decideScope(['packages/cezar/src/index.ts']).related).toContain('packages/cezar/src/api-origin.test.ts');
    expect(decideScope(['packages/cezar/src/git-worktree.ts']).related).toContain('packages/cezar/src/git-worktree-skill-links.test.ts');
    // `?raw` imports are invisible to `vitest related`.
    expect(decideScope(['packages/web/src/routes.tsx']).related).toContain('packages/web/src/dashboard-loading.test.ts');
  });

  it('names only tests and paths that exist', () => {
    for (const [test, reads] of Object.entries({ ...TREE_GUARDS, ...DATA_READERS })) {
      for (const path of [test, ...reads]) expect(existsSync(new URL(path, root)), path).toBe(true);
    }
  });

  it('runs the cross-platform job only for the code it tests', () => {
    for (const path of ['packages/web/src/routes/x.tsx', 'packages/cezar/src/managers/x.ts', 'packages/contract/src/x.ts', 'packages/api-client/src/x.ts'])
      expect(decideScope([path]).platform, path).toBe(false);
    for (const path of [
      'packages/cezar/src/webhooks/outbox.ts',
      'packages/cezar/src/git-worktree-remove.ts',
      'packages/cezar/src/handoff-cli.ts',
      'packages/cezar/src/workspace/home-safety.test.ts',
      'packages/cezar/src/paths.ts',
      'packages/cezar/package.json',
      'packages/cezar/test/e2e/x.test.ts',
      'alias-cezar/package.json',
    ]) expect(decideScope([path]).platform, path).toBe(true);
    expect(decideScope(['package-lock.json']).platform).toBe(true);
    for (const path of ['packages/cezar/src/runtime/process-identity.ts', 'packages/cezar/src/core/process-launch.ts', 'packages/cezar/src/core/secret-redaction.ts'])
      expect(decideScope([path]).platform, path).toBe(true);
  });

  it('derives the OS-branching modules the platform suites test, past no hub', () => {
    const rootPath = fileURLToPath(root);
    const files = platformSensitiveFiles(rootPath);
    for (const path of [
      'packages/cezar/src/runtime/process-identity.ts',
      'packages/cezar/src/core/process-launch.ts',
      'packages/cezar/src/webhooks/platform.ts',
    ]) expect(files.has(path), path).toBe(true);
    // The win32 EPERM/EBUSY rename retry, two hops past the walk (runs/store, server-install):
    // `PLATFORM` names it, since following those hops reaches most of the server.
    expect(decideScope(['packages/cezar/src/fs-rename.ts'], { platformFiles: files })).toMatchObject({ platform: true, package: true });
    for (const path of files) expect(existsSync(new URL(path, root)), path).toBe(true);
    expect([...files].some((path) => path.includes('.test.'))).toBe(false);
    // Narrow on purpose: following project-context or RunManager reached ~46 modules, most PRs.
    expect(files.size).toBeLessThan(20);
    for (const path of [
      'packages/cezar/src/server/goals-routes.ts',
      'packages/cezar/src/managers/x.ts',
      'packages/cezar/src/managers/engine.ts',
      'packages/cezar/src/workflows/run.ts',
      'packages/cezar/src/core/shell-env.ts',
    ]) expect(decideScope([path], { platformFiles: files }), path).toMatchObject({ platform: false, package: false });
    const run = decideScope(['packages/cezar/src/workflows/x.ts'], { platformFiles: new Set(['packages/cezar/src/workflows/x.ts']) });
    expect(run).toMatchObject({ platform: true, package: true });
  });

  it('counts a changed module whose base version branched on the OS', () => {
    const rootPath = fileURLToPath(root);
    // Reached by the webhook suites, with no OS branch of its own today.
    const path = 'packages/cezar/src/webhooks/service.ts';
    expect(platformSensitiveFiles(rootPath).has(path)).toBe(false);
    const readBase = (p: string) => (p === path ? "if (process.platform === 'win32') {}" : null);
    expect(platformSensitiveFiles(rootPath, { changed: [path], readBase }).has(path)).toBe(true);
    // Only changed files are read at base, and a module the suites never reach stays out.
    expect(platformSensitiveFiles(rootPath, { changed: [], readBase }).has(path)).toBe(false);
    const far = 'packages/cezar/src/core/shell-env.ts';
    expect(platformSensitiveFiles(rootPath, { changed: [far], readBase: () => "'win32'" }).has(far)).toBe(false);
  });

  it('runs the packaged CLI legs for platform, boot and packaging paths only', () => {
    for (const path of ['packages/cezar/src/index.ts', 'packages/cezar/src/server/node-adapter.ts', 'packages/cezar/src/self-update/installer.ts'])
      expect(decideScope([path]), path).toMatchObject({ platform: false, package: true });
    for (const path of ['packages/cezar/src/webhooks/outbox.ts', 'packages/cezar/package.json'])
      expect(decideScope([path]).package, path).toBe(true);
    for (const path of ['packages/cezar/src/managers/x.ts', 'packages/web/src/x.tsx', 'packages/cezar/src/server/goals-routes.ts'])
      expect(decideScope([path]).package, path).toBe(false);
  });

  it('maps data files to the tests that read them, and skips prose no test reads', () => {
    expect(decideScope(['BACKWARD_COMPATIBILITY.md']).related).toContain('packages/cezar/src/server/bc-route-inventory.test.ts');
    expect(decideScope(['packages/cezar/docs/webhooks.schema.json']).related).toContain('packages/cezar/src/webhooks/schema.test.ts');
    for (const path of ['README.md', 'docs/reference.md', 'docs/site/content/docs/index.mdx'])
      expect(decideScope([path]), path).toMatchObject({ code: true, tests: 'none', platform: false });
    // design-guardian scans e2e/ as well as src/.
    expect(decideScope(['packages/web/e2e/x/flow.e2e.ts'])).toMatchObject({
      tests: 'related',
      platform: false,
      related: ['packages/web/src/design-guardian.test.ts'],
    });
  });

  it('falls back to the full suite on a shared root, a deletion or an unknown path', () => {
    for (const path of [
      'package.json',
      'package-lock.json',
      'packages/web/package.json',
      'packages/cezar/tsconfig.json',
      'vitest.config.ts',
      'packages/cezar/vitest.config.ts',
      'packages/cezar/vitest.setup.ts',
      'packages/web/src/test-setup.ts',
      '.github/workflows/ci.yml',
      'scripts/ci-scope.mjs',
      'packages/cezar/scripts/mock-claude.mjs',
      'packages/cezar/src/workflows/fixtures/x.yaml',
      // Started as child processes or read as data: no import edge reaches them.
      'packages/cezar/src/core/__fixtures__/codex/mock-codex-app-server.mjs',
      'packages/cezar/src/automations/store-lease-child.testkit.ts',
      'packages/cezar/src/runs/fixtures/index-writer.mjs',
      'packages/cezar/src/test-fixtures/x.mjs',
      '"docs/adr/\\303\\251.md"',
    ]) expect(decideScope(['M\tpackages/web/src/x.ts', `M\t${path}`]).tests, path).toBe('full');
    expect(decideScope(['D\tpackages/cezar/src/x.ts']).tests).toBe('full');
    const many = Array.from({ length: RELATED_CAP + 1 }, (_, i) => `packages/web/src/x${i}.ts`);
    expect(decideScope(many).tests).toBe('full');
  });

  it('typechecks in CI exactly what `npm run typecheck` does, minus the server build', () => {
    const scripts = (JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { scripts: Record<string, string> }).scripts;
    const steps = (script: string) => script.split('&&').map((step) => step.trim());
    expect(scripts['typecheck:web']).toBe('npm run build:server && npm run typecheck -w @open-mercato/cezar-web');
    const expected = steps(scripts.typecheck!).flatMap((step) => (step === 'npm run typecheck:web' ? steps(scripts['typecheck:web']!).slice(1) : [step]));
    expect(steps(scripts['typecheck:ci']!)).toEqual(expected);
    const verify = load('.github/workflows/ci.yml').jobs.verify.steps;
    expect(verify.some((s: any) => s.run === 'npm run typecheck:ci')).toBe(true);
    expect(verify.findIndex((s: any) => s.run === 'npm run build')).toBeLessThan(verify.findIndex((s: any) => s.run === 'npm run typecheck:ci'));
  });

  it('keeps codeql.yml paths-ignore equal to the docs-only set', () => {
    const ignored = load('.github/workflows/codeql.yml').on.pull_request['paths-ignore'];
    expect(ignored).toEqual(DOCS_ONLY.map((prefix) => `${prefix}**`));
  });

  it('plans the shards, keeps the required shard names, and skips verify as a whole job', () => {
    const { jobs } = load('.github/workflows/ci.yml');
    expect(jobs.scope.if).toContain('github.event.pull_request.draft == false');
    expect(jobs.scope.steps.some((s: any) => String(s.run).includes('node scripts/ci-scope.mjs'))).toBe(true);
    // A PR's diff base reaches ci-scope.mjs, which reads deleted OS branches from it.
    expect(jobs.scope.steps.some((s: any) => String(s.run).includes('export CI_SCOPE_BASE=HEAD^1'))).toBe(true);
    for (const key of ['code', 'tests', 'platform', 'related']) expect(jobs.scope.outputs[key], key).toContain(`steps.diff.outputs.${key}`);
    expect(jobs.plan.needs).toBe('scope');
    expect(jobs.plan.steps.some((s: any) => String(s.run).includes('node scripts/ci-plan-tests.mjs plan'))).toBe(true);
    expect(jobs.unit.needs).toBe('plan');
    expect(jobs.unit.strategy.matrix).toContain('needs.plan.outputs.matrix');
    // Exact paths through the planner, never substring filters or word splitting.
    const runStep = jobs.unit.steps.find((s: any) => String(s.run).includes('ci-plan-tests.mjs run'));
    expect(runStep.env.FILES).toBe('${{ toJSON(matrix.files) }}');
    expect(jobs['packaged-cli'].if).toBe("needs.scope.outputs.package == 'true'");
    expect(jobs.scope.outputs.package).toContain('steps.diff.outputs.package');
    // The required names: a matrix job skipped whole reports under its unexpanded name, so the
    // summary runs unless the run was cancelled and fails on a failed scope, plan or shard.
    expect(jobs.vitest.name).toBe('Server and cockpit unit suites (${{ matrix.shard }}/3)');
    expect(jobs.vitest.strategy.matrix.shard).toEqual([1, 2, 3]);
    expect(jobs.vitest.needs).toEqual(['scope', 'plan', 'unit']);
    expect(jobs.vitest.if).toBe('${{ !cancelled() }}');
    expect(jobs.verify.name).toBe('Typecheck, build, E2E, and package');
    expect(jobs.verify.if).toBe("needs.scope.outputs.code == 'true'");
    expect(jobs['webhooks-cross-platform'].if).toBe("needs.scope.outputs.platform == 'true'");
    expect(load('.github/workflows/ci.yml').on.pull_request.types).toContain('ready_for_review');
  });

  it('sums the run up in one check: cancelled fails unless a newer commit superseded the run', () => {
    const { jobs } = load('.github/workflows/ci.yml');
    expect(jobs['ci-ok'].if).toBe('always()');
    expect(jobs['ci-ok'].needs).toEqual(expect.arrayContaining(['scope', 'plan', 'unit', 'vitest', 'verify', 'webhooks-cross-platform', 'packaged-cli']));
    const script = String(jobs['ci-ok'].steps[0].run);
    expect(script).toContain('cancelled) cancelled=true');
    expect(script).toContain('"$head" != "$SHA"');
    // The sum covers every other job, so a new one cannot fail unnoticed.
    expect([...jobs['ci-ok'].needs, 'ci-ok'].sort()).toEqual(Object.keys(jobs).sort());
  });
});
