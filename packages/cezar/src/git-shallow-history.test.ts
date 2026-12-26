import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { chooseForkBase, createWorktree, syncWithBase } from './git-worktree.ts';
import { pullRepo } from './server/repo-sync.ts';

// #2180. Only long-standing APIs here, so the file also runs against the code before the fix.
const run = promisify(execFile);
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@local'];
const HINT = /history is shallow.*git fetch --unshallow/;
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true, maxRetries: 5 }); });

const g = (cwd: string, ...args: string[]) => run('git', [...ID, ...args], { cwd, env: { ...process.env, CEZ_GIT_SHALLOW_GUARD: '0' } }).then((r) => r.stdout.trim());
async function commits(cwd: string, n: number, tag: string) {
  for (let i = 0; i < n; i++) { writeFileSync(join(cwd, `${tag}${i}.txt`), `${i}\n`); await g(cwd, 'add', '-A'); await g(cwd, 'commit', '-q', '-m', `${tag}${i}`); }
}

/** A remote six commits ahead of a full clone that has one linked task worktree. */
async function fixture(cloneArgs: string[] = []) {
  const base = mkdtempSync(join(tmpdir(), 'cez-shallow-'));
  roots.push(base);
  const remote = join(base, 'remote.git');
  const seed = join(base, 'seed');
  const primary = join(base, 'primary');
  await run('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  await run('git', ['clone', '-q', remote, seed]);
  await g(seed, 'checkout', '-q', '-b', 'main');
  await commits(seed, 6, 'a');
  await g(seed, 'push', '-q', 'origin', 'main');
  await run('git', ['clone', '-q', ...cloneArgs, `file://${remote}`, primary]);
  const wt = (await createWorktree(primary, 'c36f0570-aaaa-bbbb-cccc-000000000001', 'main')).path;
  await commits(seed, 6, 'b');
  await g(seed, 'push', '-q', 'origin', 'main');
  return { base, remote, seed, primary, wt, tip: await g(seed, 'rev-parse', 'HEAD') };
}

describe('shallow ancestry is not divergence (#2180)', () => {
  it('pull, sync-base and the fork note name the shallow history', async () => {
    const { primary, wt, tip } = await fixture();
    await g(wt, 'fetch', '--no-tags', '--depth=2', 'origin', tip);
    await commits(wt, 1, 'task');
    await g(primary, 'fetch', '-q', 'origin');

    expect(await pullRepo(primary)).toEqual({ ok: false, error: expect.stringMatching(HINT) });
    expect(await syncWithBase(wt, 'main')).toEqual({ result: 'failed', error: expect.stringMatching(HINT) });
    const notes: string[] = [];
    await chooseForkBase(primary, 'main', undefined, (m) => notes.push(m));
    expect(notes).toEqual([expect.stringMatching(HINT)]);
  });

  it('a genuine divergence still says diverged, in a full and in a pre-existing shallow clone', async () => {
    for (const cloneArgs of [[], ['--depth=3']]) {
      const { primary } = await fixture(cloneArgs);
      await commits(primary, 1, 'local');
      expect(await pullRepo(primary)).toEqual({ ok: false, error: expect.stringContaining('has diverged (1 local, 6 incoming)') });
    }
  });
});
