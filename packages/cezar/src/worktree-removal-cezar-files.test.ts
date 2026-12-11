import { execFile } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWorktree } from './git-worktree.ts';
import { provisionSkills } from './skills-provision.ts';
import type { Skill } from './skills.ts';
import { worktreeRemovalVerdict } from './worktree-removal.ts';

// A worktree holding only what cezar (or `yarn install`) wrote must not read as the user's work.
const exec = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];
const ID = '12345678-1234-4234-8234-123456789abc';

let repo: string;
beforeEach(async () => {
  repo = mkdtempSync(join(tmpdir(), 'cez-verdict-own-'));
  await exec('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, '.gitignore'), '.claude\n.agents/\n.yarn/*\n.env\n.ai/cezar/\n');
  writeFileSync(join(repo, 'base.txt'), 'base\n');
  await exec('git', ['add', '-A'], { cwd: repo });
  await exec('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repo });
});
afterEach(() => rmSync(repo, { recursive: true, force: true, maxRetries: 5 }));

const skill = { name: 'demo', description: 'd', body: 'x', source: 'builtin', path: 'demo' } as Skill;

async function provisioned() {
  const wt = await createWorktree(repo, ID, 'main');
  await provisionSkills(wt.path, [skill], []);
  return wt;
}
const verdict = (path: string, branch: string, extra: Partial<Parameters<typeof worktreeRemovalVerdict>[1]> = {}) =>
  worktreeRemovalVerdict(path, { repoRoot: repo, branch, into: ['main'], holders: async () => [], ...extra });

describe('worktreeRemovalVerdict and cezar-written files', () => {
  it('removes a tree holding only provisioned skills and their .gitignore', async () => {
    const wt = await provisioned();
    expect(await verdict(wt.path, wt.branch)).toEqual({ remove: true, reasons: [], details: [] });
  });

  it('removes a tree holding a yarn install state', async () => {
    const wt = await createWorktree(repo, ID, 'main');
    mkdirSync(join(wt.path, '.yarn'));
    writeFileSync(join(wt.path, '.yarn/install-state.gz'), 'x');
    expect((await verdict(wt.path, wt.branch)).remove).toBe(true);
  });

  it('keeps a skills .gitignore someone added their own line to', async () => {
    const wt = await provisioned();
    appendFileSync(join(wt.path, '.claude/skills/.gitignore'), '# mine\n');
    expect((await verdict(wt.path, wt.branch)).details[0]).toContain('.claude/skills/.gitignore');
  });

  it('keeps an edited or added file inside a skill copy', async () => {
    const wt = await provisioned();
    const copy = join(wt.path, '.claude/skills/demo/SKILL.md');
    writeFileSync(copy, `${readFileSync(copy, 'utf8')}edited\n`);
    writeFileSync(join(wt.path, '.agents/skills/demo/notes.md'), 'mine');
    const out = await verdict(wt.path, wt.branch);
    expect(out.reasons).toEqual(['ignored-user-files']);
    expect(out.details[0]).toContain('.claude/skills/demo/SKILL.md');
    expect(out.details[0]).toContain('.agents/skills/demo/notes.md');
  });

  it('discardLocalChanges drops local files, but not commits off the kept branch', async () => {
    const wt = await createWorktree(repo, ID, 'main');
    writeFileSync(join(wt.path, '.env'), 'TOKEN=changed\n');
    writeFileSync(join(wt.path, 'base.txt'), 'edited\n');
    writeFileSync(join(wt.path, 'new.txt'), 'new\n');
    expect((await verdict(wt.path, wt.branch)).remove).toBe(false);
    expect((await verdict(wt.path, wt.branch, { discardLocalChanges: true })).remove).toBe(true);

    await exec('git', ['checkout', '-q', '--detach'], { cwd: wt.path });
    await exec('git', [...GIT_ID, 'commit', '-q', '-am', 'detached'], { cwd: wt.path });
    const off = await verdict(wt.path, wt.branch, { discardLocalChanges: true, branchKept: true });
    expect(off.reasons).toEqual(['unpushed']);
  });
});
