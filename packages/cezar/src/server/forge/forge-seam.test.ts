import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/** A second forge must be able to implement the seam without the GitHub driver. */
it('the neutral types do not import a GitHub module', () => {
  const source = readFileSync(new URL('./types.ts', import.meta.url), 'utf8');
  expect(source).not.toMatch(/from '\.\/github[\w-]*\.ts'/);
});

/** A read called straight from `forge/github.ts` would skip the project's code host. */
it('server.ts reaches the forge reads only through the seam', () => {
  const source = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  for (const name of ['fetchGithub', 'searchGithubItems', 'fetchGithubChecks', 'fetchGithubComments', 'fetchGithubRefStatus', 'fetchGithubPrDiff', 'loadGithubAsset', 'createGithubDriver']) {
    expect(source).not.toMatch(new RegExp(`\\b${name}\\b`));
  }
});

/** Only the modules moved so far; type imports are fine. */
it.each([
  'workflows/run.ts', 'workflows/pr-checkout.ts', 'merged-branch-refork.ts', 'automations/pr-head.ts',
  'impact/launch.ts', 'runs/arm-repo-handle.ts', 'runs/archived-cleanup.ts', 'server/server.ts',
])('%s does not import forge/github.ts', (file) => {
  const source = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
  expect(source).not.toMatch(/^import (?!type\b).*\/forge\/github\.ts'/m);
});
