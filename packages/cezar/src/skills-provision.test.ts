import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Skill } from './skills.ts';
import { mentionsSkill, provisionSkills, provisionedLinkTargets, skillClosure } from './skills-provision.ts';
import { reportError } from './telemetry.ts';
import { ignoredUserFiles } from './worktree-removal.ts';

vi.mock('./telemetry.ts', () => ({ reportError: vi.fn() }));

const skill = (name: string, body: string, extra: Partial<Skill> = {}): Skill => ({
  name,
  body,
  path: `/nowhere/${name}/SKILL.md`,
  source: 'builtin',
  ...extra,
});

describe('mentionsSkill', () => {
  it('matches a hyphenated name as a word and a plain name only as /name or `name`', () => {
    expect(mentionsSkill('runs the `om-code-review` engine', 'om-code-review')).toBe(true);
    expect(mentionsSkill('see om-code-review-extra', 'om-code-review')).toBe(false);
    expect(mentionsSkill('then review the diff', 'review')).toBe(false);
    expect(mentionsSkill('then run /review', 'review')).toBe(true);
    expect(mentionsSkill('use `review`', 'review')).toBe(true);
  });
});

describe('skillClosure', () => {
  it('pulls companions transitively, roots first, each once', () => {
    const a = skill('om-a', 'runs om-b verbatim');
    const b = skill('om-b', 'then om-c, and back to om-a');
    const c = skill('om-c', 'leaf');
    const d = skill('om-d', 'unrelated');
    expect(skillClosure([a], [a, b, c, d]).map((s) => s.name)).toEqual(['om-a', 'om-b', 'om-c']);
  });
});

describe('provisionSkills', () => {
  let root: string;
  let cwd: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cez-provision-'));
    cwd = join(root, 'worktree');
    mkdirSync(cwd);
    execFileSync('git', ['init', '-q'], { cwd });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('never links a command into the task worktree', async () => {
    const file = join(root, 'main/.claude/commands/speckit.plan.md');
    mkdirSync(join(root, 'main/.claude/commands'), { recursive: true });
    writeFileSync(file, 'plan $ARGUMENTS');
    const command = skill('speckit.plan', 'plan $ARGUMENTS', { path: file, source: 'agents', kind: 'command' });
    expect(await provisionSkills(cwd, [command], [command])).toEqual([]);
    expect(existsSync(join(cwd, '.claude/skills'))).toBe(false);
    expect(existsSync(join(cwd, '.agents/skills'))).toBe(false);
  });

  it('installs the selected skill and its companion into both agent skill dirs, git-excluded', async () => {
    // The selected skill lives in a gitignored install dir of ANOTHER checkout (the main repo).
    const installed = join(root, 'main/.claude/skills/om-auto-review-pr');
    mkdirSync(join(installed, 'references'), { recursive: true });
    writeFileSync(join(installed, 'SKILL.md'), '---\nname: om-auto-review-pr\n---\nRun om-code-review.\n');
    const selected = skill('om-auto-review-pr', 'Run om-code-review.', {
      path: join(installed, 'SKILL.md'),
      source: 'agents',
    });
    // The companion exists only in cezar's catalog (no install dir at all).
    const companion = skill('om-code-review', 'Review engine.', { description: 'Reviews code.' });

    const names = await provisionSkills(cwd, [selected], [selected, companion]);

    expect(names).toEqual(['om-auto-review-pr', 'om-code-review']);
    for (const dir of ['.claude/skills', '.agents/skills']) {
      expect(readlinkSync(join(cwd, dir, 'om-auto-review-pr'))).toBe(installed);
      const companionMd = readFileSync(join(cwd, dir, 'om-code-review/SKILL.md'), 'utf8');
      expect(companionMd).toContain('name: "om-code-review"');
      expect(companionMd).toContain('Review engine.');
    }
    expect(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd, encoding: 'utf8' })).toBe('');
  });

  it('records only the links it made, and re-records them on a Continue (#2103)', async () => {
    const installed = join(root, 'main/.claude/skills/om-linked');
    mkdirSync(installed, { recursive: true });
    writeFileSync(join(installed, 'SKILL.md'), '---\nname: om-linked\n---\nBody\n');
    const linked = skill('om-linked', 'Body', { path: join(installed, 'SKILL.md'), source: 'agents' });
    // A committed link elsewhere is never recorded.
    mkdirSync(join(cwd, '.agents/skills'), { recursive: true });
    symlinkSync(root, join(cwd, '.agents/skills/om-evil'), 'dir');

    await provisionSkills(cwd, [linked], []);
    expect(provisionedLinkTargets(cwd)).toEqual([realpathSync(installed)]);

    // A restarted server (fresh module state) relearns the existing link without recreating it.
    vi.resetModules();
    const fresh = await import('./skills-provision.ts');
    expect(fresh.provisionedLinkTargets(cwd)).toEqual([]);
    expect(await fresh.provisionSkills(cwd, [linked], [])).toEqual([]);
    expect(fresh.provisionedLinkTargets(cwd)).toEqual([realpathSync(installed)]);
    expect(fresh.provisionedLinkTargets(join(root, 'other'))).toEqual([]);
  });

  it('never touches an entry that already exists (a tracked or user-installed skill)', async () => {
    mkdirSync(join(cwd, '.claude/skills/om-x'), { recursive: true });
    writeFileSync(join(cwd, '.claude/skills/om-x/SKILL.md'), 'mine');
    const names = await provisionSkills(cwd, [skill('om-x', 'cezar copy')], []);
    expect(readFileSync(join(cwd, '.claude/skills/om-x/SKILL.md'), 'utf8')).toBe('mine');
    expect(lstatSync(join(cwd, '.agents/skills/om-x')).isDirectory()).toBe(true);
    expect(names).toEqual(['om-x']);
  });

  it('replaces the provisioned links from an older task that installed a repo extension as its shared skill', async () => {
    const extension = join(root, 'main/.ai/skills/om-x');
    const shared = join(root, 'main/.agents/skills/om-x');
    mkdirSync(extension, { recursive: true });
    mkdirSync(shared, { recursive: true });
    const extensionPath = join(extension, 'SKILL.md');
    const sharedPath = join(shared, 'SKILL.md');
    writeFileSync(extensionPath, 'Local extension');
    writeFileSync(sharedPath, 'Shared workflow');
    await provisionSkills(cwd, [skill('om-x', 'Local extension', { source: 'ai', path: extensionPath })], []);

    const merged = skill('om-x', 'Shared workflow', { source: 'agents', path: sharedPath, extension: { path: extensionPath } });
    expect(await provisionSkills(cwd, [merged], [])).toEqual(['om-x']);
    for (const dir of ['.claude/skills', '.agents/skills']) {
      expect(readFileSync(join(cwd, dir, 'om-x/SKILL.md'), 'utf8')).toBe('Shared workflow');
    }
    expect(readFileSync(extensionPath, 'utf8')).toBe('Local extension');
  });

  it('reports a failed install as skill_provision_failed, grouped by errno, and carries on', async () => {
    // `.claude` is a FILE, so nothing can be created under it: ENOTDIR.
    writeFileSync(join(cwd, '.claude'), 'not a dir');
    const names = await provisionSkills(cwd, [skill('om-y', 'body')], []);
    expect(names).toEqual(['om-y']); // `.agents/skills` still got it
    expect(vi.mocked(reportError)).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ 'skill.source': 'builtin', 'skill.dir': 'claude' }),
      expect.objectContaining({ code: 'skill_provision_failed', fingerprint: expect.stringMatching(/^skill_provision_failed:E/) }),
    );
  });

  it("keeps a linked worktree's installs out of git without hiding those paths in the main checkout", async () => {
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd });
    const wt = join(root, 'linked');
    execFileSync('git', ['worktree', 'add', '-q', '--detach', wt], { cwd });

    expect(await provisionSkills(wt, [skill('om-x', 'cezar copy')], [])).toEqual(['om-x']);

    expect(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: wt, encoding: 'utf8' })).toBe('');
    // The same path created in the main checkout must still show up as untracked.
    mkdirSync(join(cwd, '.agents/skills/om-x'), { recursive: true });
    writeFileSync(join(cwd, '.agents/skills/om-x/SKILL.md'), 'mine');
    expect(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd, encoding: 'utf8' })).toContain(
      '.agents/skills/om-x/SKILL.md',
    );
  });

  it('skips a skill whose name is not one safe path segment', async () => {
    const names = await provisionSkills(cwd, [skill('../escape', 'nope')], []);
    expect(names).toEqual([]);
    expect(existsSync(join(cwd, '.claude/escape'))).toBe(false);
    expect(existsSync(join(root, 'escape'))).toBe(false);
  });

  // #2750: SKILL.md counts towards both bounds.
  it.each([
    { name: 'at the file-count bound', files: 999, bytes: 0, manifest: true },
    { name: 'over the file-count bound', files: 1_000, bytes: 0, manifest: false },
    { name: 'under the total-size bound', files: 1, bytes: 1024, manifest: true },
    { name: 'over the total-size bound', files: 1, bytes: 32 * 1024 * 1024, manifest: false },
  ])('a skill copy $name provisions, with a manifest: $manifest', async ({ files, bytes, manifest }) => {
    const pkg = join(root, 'pkg/skills/heavy');
    mkdirSync(join(pkg, 'assets'), { recursive: true });
    writeFileSync(join(pkg, 'SKILL.md'), 'Body');
    for (let i = 0; i < files; i++) {
      writeFileSync(join(pkg, 'assets', `${i}`), '');
      if (bytes) truncateSync(join(pkg, 'assets', `${i}`), bytes);
    }
    const heavy = skill('heavy', 'Body', { path: join(pkg, 'SKILL.md'), source: 'builtin' });
    expect(await provisionSkills(cwd, [heavy], [heavy])).toEqual(['heavy']);
    for (const dir of ['.claude/skills', '.agents/skills']) {
      expect(existsSync(join(cwd, dir, 'heavy', 'SKILL.md'))).toBe(true);
      expect(existsSync(join(cwd, dir, 'heavy', '.cezar-files'))).toBe(manifest);
    }
    // The verdict's own walk limit would decide the thousand-file cases.
    if (!bytes) return;
    const kept = await ignoredUserFiles(cwd, root);
    if (manifest) expect(kept).toEqual([]);
    else expect(kept).toEqual(expect.arrayContaining([expect.stringContaining('heavy')]));
  }, 60_000);

  it('copies a bundled built-in skill directory (references/ included) and never links into the package', async () => {
    const pkg = join(root, 'pkg/skills/change-impact');
    mkdirSync(join(pkg, 'references'), { recursive: true });
    writeFileSync(join(pkg, 'SKILL.md'), '---\nname: change-impact\n---\nBody');
    writeFileSync(join(pkg, 'references/analysis-contract.md'), '# contract');
    const shipped = skill('change-impact', 'Body', { path: join(pkg, 'SKILL.md'), source: 'builtin' });
    expect(await provisionSkills(cwd, [shipped], [shipped])).toEqual(['change-impact']);
    for (const dir of ['.claude/skills', '.agents/skills']) {
      const dest = join(cwd, dir, 'change-impact');
      expect(lstatSync(dest).isSymbolicLink()).toBe(false);
      expect(readFileSync(join(dest, 'references/analysis-contract.md'), 'utf8')).toBe('# contract');
    }
    expect(execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' })).toBe('');
  });
});
