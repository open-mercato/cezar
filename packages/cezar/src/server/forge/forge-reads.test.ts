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

import { __clearRefStatusCacheForTests, __seedRefStatusCacheForTests, fetchGithubPrDiff } from './github.ts';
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

  it('re-reads a cached status only when checkedAfter is newer than it', async () => {
    const root = '/repo/reads-ref-status';
    const cached = { available: true, prs: { 7: 'ready' } };
    const readAt = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(readAt);
    try {
      __clearRefStatusCacheForTests();
      __seedRefStatusCacheForTests(root, [[7, { kind: 'pr', status: 'ready' }]]);
      expect(await forgeReads(root).refStatuses({ prs: [7] }, { checkedAfter: readAt })).toMatchObject(cached);
      expect(spawns).toEqual([]);

      expect(await forgeReads(root).refStatuses({ prs: [7] }, { checkedAfter: readAt + 1 })).toMatchObject({ available: false });
      // The project's own repository: `checkedAfter` read as an exact repo would skip this lookup.
      expect(spawns[0]?.args.slice(0, 2)).toEqual(['repo', 'view']);
    } finally {
      now.mockRestore();
      __clearRefStatusCacheForTests();
    }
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
