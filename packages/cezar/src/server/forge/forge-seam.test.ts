import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/** A value import of `forge/github.ts`: on one line, wrapped, re-exported or `import()`. */
const importsDriver = (source: string) =>
  /^(?:import|export)\s+(?!type\b)(?:[^;'"]*?\bfrom\s*)?['"][^'"]*\/forge\/github\.ts['"]|\bimport\(\s*['"][^'"]*\/forge\/github\.ts['"]/m.test(source);

it.each([
  ['one line', "import { fetchGithub } from '../server/forge/github.ts';", true],
  ['wrapped', "import {\n  fetchGithub,\n  type PrTarget,\n} from '../server/forge/github.ts';", true],
  ['namespace', "import * as github from './forge/github.ts';", true],
  ['side effect', "import './forge/github.ts';", true],
  ['re-export', "export {\n  fetchGithub,\n} from './forge/github.ts';", true],
  ['dynamic', "const { fetchGithub } = await import('./forge/github.ts');", true],
  ['wrapped dynamic', "const github = await import(\n  './forge/github.ts'\n);", true],
  ['type only', "import type {\n  PrTarget,\n} from '../server/forge/github.ts';", false],
  ['another module', "import {\n  forgeTasks,\n} from '../server/forge/index.ts';\nimport type { PrTarget } from '../server/forge/github.ts';", false],
])('recognizes a GitHub driver import: %s', (_shape, source, expected) => {
  expect(importsDriver(source)).toBe(expected);
});

/** A second forge must be able to implement the seam without the GitHub driver. */
it('the neutral types do not import a GitHub module', () => {
  const source = readFileSync(new URL('./types.ts', import.meta.url), 'utf8');
  expect(source).not.toMatch(/['"]\.\/github[\w-]*\.ts['"]/);
});

/** A read called straight from `forge/github.ts` would skip the project's code host. */
it('server.ts reaches the forge reads only through the seam', () => {
  const source = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  for (const name of ['fetchGithub', 'searchGithubItems', 'fetchGithubChecks', 'fetchGithubComments', 'fetchGithubRefStatus', 'fetchGithubPrDiff', 'loadGithubAsset', 'createGithubDriver', 'fetchGithubReviewThreads', 'fetchGithubReviewComments', 'replyToReviewComment', 'forgetRefStatus', 'readCachedPrEnds', 'readCachedRefStatuses']) {
    expect(source).not.toMatch(new RegExp(`\\b${name}\\b`));
  }
});

it('publishing a review reads its threads through forgeReviews', () => {
  expect(readFileSync(new URL('./review-publish-task.ts', import.meta.url), 'utf8')).not.toContain('fetchGithubReviewThreads');
});

/** Only the modules moved so far; type imports are fine. */
it.each([
  'workflows/run.ts', 'workflows/pr-checkout.ts', 'merged-branch-refork.ts', 'automations/pr-head.ts',
  'impact/launch.ts', 'runs/arm-repo-handle.ts', 'runs/archived-cleanup.ts', 'server/server.ts',
  'managers/goal-prs.ts', 'managers/goal-routine-checklist.ts', 'managers/goal-routine-reconcile.ts', 'managers/routine-review-result.ts',
  'server/review-question-lifecycle.ts',
])('%s does not import forge/github.ts', (file) => {
  const source = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
  expect(importsDriver(source)).toBe(false);
});
