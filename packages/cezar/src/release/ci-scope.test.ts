import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// ci.yml's `scope` job (scripts/ci-scope.mjs): a wrong "docs-only" answer merges code with the
// required checks green and nothing run, so the decision and its wiring are pinned here.

const root = new URL('../../../../', import.meta.url);
const script = fileURLToPath(new URL('scripts/ci-scope.mjs', root));
type Scope = { code: boolean; tests: 'none' | 'related' | 'full'; platform: boolean; related: string[] };
const { DOCS_ONLY, TREE_GUARDS, RELATED_CAP, decideScope, suitesNeeded } = (await import(
  new URL('scripts/ci-scope.mjs', root).href
)) as {
  DOCS_ONLY: string[];
  TREE_GUARDS: { tree: string; tests: string[] }[];
  RELATED_CAP: number;
  decideScope: (lines: string[]) => Scope;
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
    expect(run('.ai/specs/x.md\n')).toBe('code=false\ntests=none\nplatform=false\nrelated<<CI_SCOPE_EOF\nCI_SCOPE_EOF');
    expect(run('M\tpackage.json\n')).toContain('code=true\ntests=full\nplatform=true');
    expect(run('')).toContain('tests=full');
    const related = run('M\tpackages/web/src/lib/x.ts\n');
    expect(related).toContain('tests=related\nplatform=false\nrelated<<CI_SCOPE_EOF\n');
    expect(related).toContain('\npackages/web/src/lib/x.ts\n');
  });

  it('runs only the tests a source change reaches, plus the tree guards', () => {
    const scope = decideScope(['M\tpackages/cezar/src/managers/x.ts', 'A\tpackages/cezar/src/managers/x.test.ts', 'M\t.ai/specs/x.md']);
    expect(scope).toMatchObject({ code: true, tests: 'related', platform: true });
    expect(scope.related).toEqual([
      'packages/cezar/src/data-gitignore.test.ts',
      'packages/cezar/src/managers/x.test.ts',
      'packages/cezar/src/managers/x.ts',
    ]);
    expect(decideScope(['packages/web/src/lib/x.ts']).related).toEqual(['packages/web/src/lib/x.ts']);
    for (const test of TREE_GUARDS.flatMap((g) => g.tests)) expect(readFileSync(new URL(test, root), 'utf8'), test).toBeTruthy();
  });

  it('keeps a cockpit-only change off the cross-platform job', () => {
    expect(decideScope(['packages/web/src/routes/x.tsx', 'packages/web/src/x.css'])).toMatchObject({ tests: 'related', platform: false });
    for (const path of ['packages/api-client/src/x.ts', 'packages/contract/src/x.ts', 'alias-cezar/package.json'])
      expect(decideScope([path]).platform, path).toBe(true);
  });

  it('maps data files to the tests that read them, and skips prose no test reads', () => {
    expect(decideScope(['BACKWARD_COMPATIBILITY.md']).related).toContain('packages/cezar/src/server/bc-route-inventory.test.ts');
    expect(decideScope(['docs/webhooks.schema.json']).related).toContain('packages/cezar/src/webhooks/schema.test.ts');
    for (const path of ['README.md', 'docs/reference.md', 'docs/site/content/docs/index.mdx', 'packages/web/e2e/x/flow.e2e.ts'])
      expect(decideScope([path]), path).toMatchObject({ code: true, tests: 'none', platform: false });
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
      '"docs/adr/\\303\\251.md"',
    ]) expect(decideScope(['M\tpackages/web/src/x.ts', `M\t${path}`]).tests, path).toBe('full');
    expect(decideScope(['D\tpackages/cezar/src/x.ts']).tests).toBe('full');
    const many = Array.from({ length: RELATED_CAP + 1 }, (_, i) => `packages/web/src/x${i}.ts`);
    expect(decideScope(many).tests).toBe('full');
  });

  it('keeps codeql.yml paths-ignore equal to the docs-only set', () => {
    const ignored = load('.github/workflows/codeql.yml').on.pull_request['paths-ignore'];
    expect(ignored).toEqual(DOCS_ONLY.map((prefix) => `${prefix}**`));
  });

  it('skips the required shards per step and verify as a whole job', () => {
    const { jobs } = load('.github/workflows/ci.yml');
    expect(jobs.scope.if).toContain('github.event.pull_request.draft == false');
    expect(jobs.scope.steps.some((s: any) => String(s.run).includes('node scripts/ci-scope.mjs'))).toBe(true);
    for (const key of ['code', 'tests', 'platform', 'related']) expect(jobs.scope.outputs[key], key).toContain(`steps.diff.outputs.${key}`);
    // A matrix job skipped whole reports under its unexpanded name, which no required check matches.
    expect(jobs.vitest.needs).toBe('scope');
    expect(jobs.vitest.if).toBeUndefined();
    for (const step of jobs.vitest.steps) expect(step.if, step.name).toMatch(/^needs\.scope\.outputs\.tests (!= 'none'|== 'full'|== 'related')$/);
    expect(jobs.vitest.steps.some((s: any) => String(s.run).includes('npm run test:related'))).toBe(true);
    expect(jobs.verify.if).toBe("needs.scope.outputs.code == 'true'");
    expect(jobs['webhooks-cross-platform'].if).toBe("needs.scope.outputs.platform == 'true'");
    expect(load('.github/workflows/ci.yml').on.pull_request.types).toContain('ready_for_review');
  });

  it('sums the run up in one always-running check', () => {
    const { jobs } = load('.github/workflows/ci.yml');
    expect(jobs['ci-ok'].if).toBe('always()');
    expect(jobs['ci-ok'].needs).toEqual(expect.arrayContaining(['scope', 'vitest', 'verify', 'webhooks-cross-platform']));
    expect(jobs['publish-snapshot'].if).toContain('!cancelled()');
  });
});
