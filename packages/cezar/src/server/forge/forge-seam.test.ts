import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/** A read called straight from `forge/github.ts` would skip the project's code host. */
it('server.ts reaches the forge reads only through the seam', () => {
  const source = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  for (const name of ['fetchGithub', 'searchGithubItems', 'fetchGithubChecks', 'fetchGithubComments', 'fetchGithubRefStatus', 'fetchGithubPrDiff', 'loadGithubAsset', 'createGithubDriver']) {
    expect(source).not.toMatch(new RegExp(`\\b${name}\\b`));
  }
});
