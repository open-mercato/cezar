import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Every `gh` spawn fails, so a read shows its argv and its in-payload degrade. */
const spawns = vi.hoisted(() => [] as { args: string[]; host: string | undefined }[]);
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: (file: string, args: string[], opts: { env?: NodeJS.ProcessEnv }, done: (error: Error) => void) => {
    if (file === 'gh') spawns.push({ args, host: opts.env?.GH_HOST });
    done(new Error('gh: HTTP 500'));
  },
}));

import { fetchGithubPrDiff } from './github.ts';
import { dryRunForge, forgeReads, resolveForge } from './index.ts';

describe('forgeReads', () => {
  const dryRun = process.env.CEZ_DRY_RUN;
  const host = process.env.GH_HOST;
  beforeEach(() => {
    spawns.length = 0;
    delete process.env.CEZ_DRY_RUN;
    delete process.env.GH_HOST;
  });
  afterEach(() => {
    if (dryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = dryRun;
    if (host === undefined) delete process.env.GH_HOST;
    else process.env.GH_HOST = host;
  });

  it('still asks gh for a root without a GitHub remote, and degrades in the payload', async () => {
    const root = '/repo/reads-no-remote';
    expect(resolveForge({ root, branch: 'main', remote: 'git@git.example.com:acme/widget.git' })).toBeNull();
    const list = await forgeReads(root).listItems();
    expect(spawns.length).toBeGreaterThan(0);
    expect(list).toMatchObject({ available: false, issues: [], prs: [] });
  });

  it('runs the same command as the direct GitHub read', async () => {
    await fetchGithubPrDiff('/repo/reads-diff', 7);
    const direct = spawns.splice(0);
    await forgeReads('/repo/reads-diff').prDiff(7);
    expect(spawns).toEqual(direct);
    expect(direct[0]!.args).toEqual(['pr', 'view', '7', '--json', 'headRefOid']);
  });

  it('keeps the Enterprise host a driver already pinned for the root', async () => {
    const root = '/repo/reads-ghe';
    resolveForge({ root, branch: 'main', remote: 'git@acme.ghe.com:acme/widget.git' });
    await forgeReads(root).prDiff(7);
    expect(spawns[0]!.host).toBe('acme.ghe.com');
  });

  it('gives a dry run a driver without a remote', () => {
    expect(dryRunForge('/repo/reads-dry').viewUrl('pr', 7)).toBe('https://github.com/mock/repo/pull/7');
  });
});

/** A new read called straight from `forge/github.ts` would skip the project's code host. */
it('server.ts reaches the moved reads only through the seam', () => {
  const source = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  for (const name of ['fetchGithub', 'searchGithubItems', 'fetchGithubChecks', 'fetchGithubComments', 'fetchGithubRefStatus', 'fetchGithubPrDiff', 'loadGithubAsset', 'createGithubDriver']) {
    expect(source).not.toMatch(new RegExp(`\\b${name}\\b`));
  }
});
