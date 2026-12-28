import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

/** A value import of `forge/github.ts` or a `forge/github-*.ts` beside it: on one line, wrapped, re-exported or `import()`. */
const importsDriver = (source: string) =>
  /^(?:import|export)\s+(?!type\b)(?:[^;'"]*?\bfrom\s*)?['"][^'"]*\/forge\/github[\w-]*\.ts['"]|\bimport\(\s*['"][^'"]*\/forge\/github[\w-]*\.ts['"]/m.test(source);

it.each([
  ['one line', "import { fetchGithub } from '../server/forge/github.ts';", true],
  ['wrapped', "import {\n  fetchGithub,\n  type PrTarget,\n} from '../server/forge/github.ts';", true],
  ['namespace', "import * as github from './forge/github.ts';", true],
  ['side effect', "import './forge/github.ts';", true],
  ['re-export', "export {\n  fetchGithub,\n} from './forge/github.ts';", true],
  ['dynamic', "const { fetchGithub } = await import('./forge/github.ts');", true],
  ['wrapped dynamic', "const github = await import(\n  './forge/github.ts'\n);", true],
  ['sibling module', "import { createGithubTasks } from '../server/forge/github-tasks.ts';", true],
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

/**
 * Type imports are fine. The one exception is `server/github.ts`, the barrel from before the seam:
 * it re-exports GitHub's list caps, which `server.ts` still reads, and types for older tests. It
 * runs no `gh` call, so a project on another forge never reaches GitHub through it. Add no function.
 */
it('nothing outside forge/ imports a GitHub module directly', () => {
  const src = fileURLToPath(new URL('../../', import.meta.url));
  const direct = readdirSync(src, { recursive: true, encoding: 'utf8' }).map((file) => file.replaceAll('\\', '/'))
    .filter((file) => file.endsWith('.ts') && !/\.(?:test|testkit)\.ts$/.test(file) && !file.startsWith('server/forge/'))
    .filter((file) => importsDriver(readFileSync(join(src, file), 'utf8')));
  expect(direct).toEqual(['server/github.ts']);
});
