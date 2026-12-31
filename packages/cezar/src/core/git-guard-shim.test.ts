import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { RunStore } from '../runs/store.ts';
import { RunManager } from '../workflows/run.ts';
import { agentShimEnv, gitGuardDir } from './git-guard-shim.ts';

const run = promisify(execFile);
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true, maxRetries: 5 }); });

/** A remote six commits ahead of `primary`, plus one linked worktree and an agent's env. */
async function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'cez-guard-'));
  roots.push(base);
  const env = {
    ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@local', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@local',
  };
  const g = (cwd: string, ...args: string[]) => run('git', args, { cwd, env }).then((r) => r.stdout.trim());
  const remote = join(base, 'remote.git');
  const seed = join(base, 'seed');
  const primary = join(base, 'primary');
  const wt = join(base, 'wt');
  const commits = async (n: number) => { for (let i = 0; i < n; i++) await g(seed, 'commit', '-q', '--allow-empty', '-m', `c${i}`); await g(seed, 'push', '-q', 'origin', 'HEAD:main'); };
  await g(base, 'init', '-q', '--bare', '-b', 'main', remote);
  await g(base, 'clone', '-q', remote, seed);
  await commits(6);
  await g(base, 'clone', '-q', `file://${remote}`, primary);
  await g(primary, 'worktree', 'add', '-q', '-b', 'task', wt);
  await commits(6);
  const shims = agentShimEnv({ env: { ...env, CEZ_HEAVY_SHIMS: '0' }, dir: join(base, 'shims'), runId: 'r' });
  const agent = { ...env, ...shims };
  // Through `sh`, so `git` is found on the agent's PATH the way an agent's shell finds it.
  const sh = (cwd: string, script: string) => run('sh', ['-c', script], { cwd, env: agent });
  const shallow = async (cwd: string) => (await g(cwd, 'rev-parse', '--is-shallow-repository')) === 'true';
  return { base, remote, primary, wt, g, sh, shallow, shims, env };
}

describe.skipIf(process.platform === 'win32')('agent git guard (#2180)', () => {
  it.each([
    'git fetch --depth=2 origin main',
    'git fetch --no-tags --depth 2 origin main',
    'git fetch --dep=1 origin',
    'git fetch --shallow-since="1 second ago" origin main',
    'git fetch --shallow-exclude main~1 origin',
    'git pull --ff-only --depth=1 origin main',
    'git -C . -c gc.auto=0 fetch --depth=1 origin main',
    'cd ../primary && git fetch --depth=1 origin',
  ])('keeps the shared history whole: %s', async (command) => {
    const { primary, wt, g, sh, shallow } = await fixture();
    const { stderr } = await sh(wt, command);
    expect(stderr).toContain('#2180');
    expect(await shallow(primary)).toBe(false);
    await g(primary, 'pull', '-q', '--ff-only', 'origin', 'main');
  });

  it('runs ordinary git untouched', async () => {
    const { primary, wt, sh, shallow } = await fixture();
    expect((await sh(wt, 'git fetch origin && git log -1 --format=%s origin/main')).stderr).not.toContain('cezar');
    expect((await sh(wt, "git commit -q --allow-empty -m '--depth=1  two  spaces' && git log -1 --format=%s")).stdout)
      .toBe('--depth=1  two  spaces\n');
    await expect(sh(wt, 'git merge-base --is-ancestor HEAD no-such-ref')).rejects.toMatchObject({ code: 128 });
    expect(await shallow(primary)).toBe(false);
  });

  it('leaves a throwaway clone and an existing shallow one able to use depth', async () => {
    const { base, remote, wt, sh, shallow } = await fixture();
    await sh(wt, `git clone -q --depth=1 'file://${remote}' '${join(base, 'scratch')}'`);
    const { stderr } = await sh(join(base, 'scratch'), 'git fetch --depth=2 origin && git fetch --unshallow origin');
    expect(stderr).not.toContain('cezar');
    expect(await shallow(join(base, 'scratch'))).toBe(false);
  });

  it('keeps --unshallow and its numeric spelling in the shared repository', async () => {
    const { wt, sh } = await fixture();
    expect((await sh(wt, 'git fetch --depth=2147483647 origin')).stderr).not.toContain('cezar');
    expect((await sh(wt, 'git fetch --depth 2147483647 origin')).stderr).not.toContain('cezar');
  });

  it('is on by default, survives a reordered PATH for Claude, and CEZ_GIT_SHALLOW_GUARD=0 turns it off', async () => {
    const { base, shims, env } = await fixture();
    const dir = join(base, 'shims');
    expect(shims.PATH!.split(delimiter)[0]).toBe(dir);
    expect(readFileSync(shims.CLAUDE_ENV_FILE!, 'utf8')).toContain(dir);
    expect(existsSync(join(dir, 'git'))).toBe(true);
    expect(agentShimEnv({ env: { ...env, CEZ_HEAVY_SHIMS: '0', CEZ_GIT_SHALLOW_GUARD: '0' }, dir })).toEqual({});
  });

  it('reaches every task agent through RunManager', async () => {
    const { primary } = await fixture();
    const store = RunStore.open(join(primary, '.ai/cezar'));
    const manager = new RunManager(store, primary);
    const record = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] });
    const env = (manager as unknown as { agentEnv(id: string): Record<string, string> }).agentEnv(record.id);
    expect(env.PATH!.split(delimiter)[0]).toBe(gitGuardDir());
    store.flush();
  });

  it('adds its line to an env file an earlier cezar wrote', async () => {
    const { base, env } = await fixture();
    const options = { env: { ...env, CEZ_HEAVY_SHIMS: '0', CLAUDE_ENV_FILE: '' }, dir: join(base, 'shims'), runId: 'old-run' };
    const file = agentShimEnv(options).CLAUDE_ENV_FILE!;
    writeFileSync(file, 'export FROM_A_HOOK=1\n');
    agentShimEnv(options);
    agentShimEnv(options);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('FROM_A_HOOK');
    expect(text.split('\n').filter((line) => line.includes(options.dir))).toHaveLength(1);
  });
});
