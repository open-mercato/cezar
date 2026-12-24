import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detachWindowsSkillLinks } from './git-worktree.ts';
import { PROVISION_SKILL_DIRS } from './skill-dirs.ts';

let root: string | undefined;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

describe('detachWindowsSkillLinks (#2557)', () => {
  it('unlinks the skill links under every provisioned dir, leaving the catalog intact', async () => {
    root = await mkdtemp(join(tmpdir(), 'cez-skill-links-'));
    const catalog = join(root, 'catalog');
    await mkdir(catalog);
    await writeFile(join(catalog, 'SKILL.md'), 'keep');
    const wt = join(root, 'wt');
    for (const dir of PROVISION_SKILL_DIRS) {
      await mkdir(join(wt, dir), { recursive: true });
      await symlink(catalog, join(wt, dir, 'a-skill'), 'dir');
    }
    await detachWindowsSkillLinks(wt);
    for (const dir of PROVISION_SKILL_DIRS) {
      await expect(lstat(join(wt, dir, 'a-skill'))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect(await readFile(join(catalog, 'SKILL.md'), 'utf8')).toBe('keep');
  });

  it('unlinks a linked skills dir itself, for every provisioned dir', async () => {
    root = await mkdtemp(join(tmpdir(), 'cez-skill-links-'));
    const catalog = join(root, 'catalog');
    await mkdir(join(catalog, 'x'), { recursive: true });
    await writeFile(join(catalog, 'x', 'SKILL.md'), 'keep');
    const wt = join(root, 'wt');
    for (const dir of PROVISION_SKILL_DIRS) {
      await mkdir(join(wt, dir, '..'), { recursive: true });
      await symlink(catalog, join(wt, dir), 'dir');
    }
    await detachWindowsSkillLinks(wt);
    for (const dir of PROVISION_SKILL_DIRS) {
      await expect(lstat(join(wt, dir))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect(await readFile(join(catalog, 'x', 'SKILL.md'), 'utf8')).toBe('keep');
  });

  it('does not re-hardcode the provisioned dirs', async () => {
    const src = await readFile(new URL('./git-worktree.ts', import.meta.url), 'utf8');
    expect(src).toContain('PROVISION_SKILL_DIRS');
    for (const dir of PROVISION_SKILL_DIRS) expect(src).not.toContain(`'${dir.split('/')[0]}'`);
  });
});
