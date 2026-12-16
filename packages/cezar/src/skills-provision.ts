import { createHash } from 'node:crypto';
import { copyFile, cp, lstat, mkdir, readdir, readFile, realpath, symlink, unlink, writeFile } from 'node:fs/promises';
import { PROVISION_SKILL_DIRS, SKILL_COPY_MANIFEST } from './skill-dirs.ts';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Skill } from './skills.ts';
import { excludeFromGit, materializeSkillDir, skillPathIsUntracked, TASK_SKILL_IGNORE_MARK } from './skills-remote.ts';
import { reportError } from './telemetry.ts';

/**
 * Install a task's selected skill — and every catalog skill it names, transitively — into the
 * run's working directory, where the agent's own skill lookup finds it.
 *
 * A task worktree is a fresh checkout: the `npx skills` install dirs are gitignored, global
 * `~/.agents/skills` is invisible to Claude, and team skills live only in cezar's bare-clone
 * cache. So the agent answered "Unknown skill" for the selected skill, and a companion it runs
 * verbatim (`om-auto-review-pr` → `om-code-review`) was found nowhere.
 */

export { PROVISION_SKILL_DIRS };

/** Canonical targets of the skill links cezar itself made (or found already made from the same
 *  catalog skill) per worktree — the only links OpenCode's permission reply may follow (#2103). */
const linkedTargets = new Map<string, Set<string>>();

/** The link targets cezar provisioned into `cwd`; a repo-committed or agent-made link is never here. */
export function provisionedLinkTargets(cwd: string): string[] {
  return [...(linkedTargets.get(resolve(cwd)) ?? [])];
}

async function recordLink(cwd: string, dest: string, target: string): Promise<void> {
  const [actual, expected] = await Promise.all([realpath(dest), realpath(target)]).catch(() => [undefined, null]);
  if (actual !== expected) return;
  const key = resolve(cwd);
  const set = linkedTargets.get(key) ?? new Set<string>();
  set.add(expected!);
  linkedTargets.set(key, set);
}

/** Bound on one closure — a skill that names the whole catalog must not copy all of it. */
const MAX_CLOSURE = 24;

/** A skill name that is safe as one directory name (no separators, never `.`/`..`). */
const SAFE_SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** True when `body` names `name` as a skill: hyphenated names by word, plain names only as `/name` or `` `name` ``. */
export function mentionsSkill(body: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = name.includes('-')
    ? `(?<![A-Za-z0-9_.-])${escaped}(?![A-Za-z0-9_-])`
    : `(?:/${escaped}|\`${escaped}\`)(?![A-Za-z0-9_-])`;
  return new RegExp(pattern).test(body);
}

/** The roots plus every catalog skill their bodies name, transitively (roots first, bounded). */
export function skillClosure(roots: readonly Skill[], catalog: readonly Skill[]): Skill[] {
  const out: Skill[] = [];
  const seen = new Set<string>();
  const queue = [...roots];
  while (queue.length && out.length < MAX_CLOSURE) {
    const skill = queue.shift()!;
    if (seen.has(skill.name)) continue;
    seen.add(skill.name);
    out.push(skill);
    for (const candidate of catalog) {
      if (!seen.has(candidate.name) && mentionsSkill(skill.body, candidate.name)) queue.push(candidate);
    }
  }
  return out;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

function skillMarkdown(skill: Skill): string {
  const front = [`name: ${JSON.stringify(skill.name)}`];
  if (skill.description) front.push(`description: ${JSON.stringify(skill.description)}`);
  return `---\n${front.join('\n')}\n---\n\n${skill.body.trim()}\n`;
}

/**
 * Keep `<skillsDir>/<name>` out of git in THIS worktree only. The shared `info/exclude` would also
 * hide that path in the user's main checkout, so a self-ignoring `.gitignore` in the skills dir is
 * used instead — unless the repo has its own there, which is never edited.
 */
async function ignoreProvisioned(cwd: string, skillsDir: string, name: string): Promise<void> {
  const file = join(cwd, skillsDir, '.gitignore');
  if ((await lstat(file).catch(() => undefined))?.isSymbolicLink()) return excludeFromGit(cwd, `${skillsDir}/${name}`);
  let prev: string | undefined;
  try {
    prev = await readFile(file, 'utf8');
  } catch {
    // absent: cezar creates and owns it
  }
  if (prev !== undefined && !prev.startsWith(TASK_SKILL_IGNORE_MARK)) return excludeFromGit(cwd, `${skillsDir}/${name}`);
  const lines = prev?.split('\n').filter(Boolean) ?? [TASK_SKILL_IGNORE_MARK, '/.gitignore'];
  if (lines.includes(`/${name}`)) return;
  await writeFile(file, [...lines, `/${name}`].join('\n') + '\n', 'utf8');
}

/** Past either bound a copy gets no manifest, so its tree is kept (#2750). */
const MANIFEST_MAX_FILES = 1_000;
const MANIFEST_MAX_BYTES = 32 * 1024 * 1024;

/** Record what a fresh copy holds, so the removal verdict can tell it from later edits and additions. */
async function writeCopyManifest(dest: string): Promise<void> {
  const files: string[] = [];
  let bytes = 0;
  // Sizes come from lstat first, so nothing is read for a copy that is over a bound.
  const walk = async (rel: string): Promise<boolean> => {
    for (const entry of await readdir(join(dest, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!(await walk(path))) return false;
      } else if (entry.isFile()) {
        files.push(path);
        bytes += (await lstat(join(dest, path))).size;
        if (files.length > MANIFEST_MAX_FILES || bytes > MANIFEST_MAX_BYTES) return false;
      }
    }
    return true;
  };
  if (!(await walk('')) || !files.length) return;
  const lines: string[] = [];
  for (const path of files) lines.push(`${createHash('sha256').update(await readFile(join(dest, path))).digest('hex')}  ${path}`);
  await writeFile(join(dest, SKILL_COPY_MANIFEST), `${lines.join('\n')}\n`, 'utf8');
}

/** One skill into one skills dir. An existing entry (tracked, or the user's own) is never touched. */
async function provisionOne(cwd: string, skillsDir: string, skill: Skill): Promise<boolean> {
  // The name is frontmatter verbatim; it becomes a path segment, so it must be exactly one.
  if (!SAFE_SKILL_NAME.test(skill.name)) return false;
  const dest = join(cwd, skillsDir, skill.name);
  if (skill.extension && (await lstat(dest).catch(() => undefined))?.isSymbolicLink()) {
    const [extension, linked, ignore] = await Promise.all([
      realpath(skill.extension.path).catch(() => undefined),
      realpath(join(dest, 'SKILL.md')).catch(() => undefined),
      readFile(join(cwd, skillsDir, '.gitignore'), 'utf8').catch(() => ''),
    ]);
    // Older cezar versions linked the extension as the skill. Replace links we own without
    // touching their targets, which still hold the project's extension instructions.
    if (extension && linked === extension && ignore.startsWith(TASK_SKILL_IGNORE_MARK) && ignore.split('\n').includes(`/${skill.name}`)
      && await skillPathIsUntracked(cwd, `${skillsDir}/${skill.name}`)) {
      await unlink(dest);
    }
  }
  // Team copies are rewritten so a Continue picks up a fetched update; everything else stays put.
  if (skill.source === 'team' && skill.team?.dir) {
    return materializeSkillDir(cwd, skill, skillsDir, () => ignoreProvisioned(cwd, skillsDir, skill.name)).catch(
      () => false,
    );
  }
  const onDisk = skill.source !== 'team' && skill.source !== 'builtin' && isAbsolute(skill.path);
  // A skill directory cezar ships in its package (`skills/change-impact`), references/ included.
  const bundled = skill.source === 'builtin' && basename(skill.path) === 'SKILL.md' && (await exists(skill.path));
  // Already part of this checkout (an in-place run): the agent finds it where it is.
  const inCwd = relative(cwd, skill.path);
  if (onDisk && inCwd && !inCwd.startsWith('..') && !isAbsolute(inCwd)) return false;
  const linkable = onDisk && basename(skill.path) === 'SKILL.md';
  if (await exists(dest)) {
    // Continue / restart: the link a previous run made still points at this catalog skill.
    if (linkable && (await lstat(dest)).isSymbolicLink()) await recordLink(cwd, dest, dirname(skill.path));
    return false;
  }
  await mkdir(dirname(dest), { recursive: true });
  if (bundled) {
    // Copied, never linked: a link would let the agent edit cezar's installed package.
    await cp(dirname(skill.path), dest, { recursive: true, dereference: true });
  } else if (linkable) {
    // Link, not copy: the agent reads the current installed copy, references/ included.
    // A junction needs no privilege on Windows; a copy covers a filesystem with no links at all.
    await symlink(dirname(skill.path), dest, process.platform === 'win32' ? 'junction' : 'dir').then(
      () => recordLink(cwd, dest, dirname(skill.path)),
      () => cp(dirname(skill.path), dest, { recursive: true, dereference: true }),
    );
  } else if (onDisk) {
    await mkdir(dest);
    await symlink(skill.path, join(dest, 'SKILL.md')).catch(() => copyFile(skill.path, join(dest, 'SKILL.md')));
  } else {
    await mkdir(dest);
    await writeFile(join(dest, 'SKILL.md'), skillMarkdown(skill), 'utf8');
  }
  // A link holds nothing to lose; a copy gets its manifest. Best-effort: without one the tree is just kept.
  if (!(await lstat(dest)).isSymbolicLink()) await writeCopyManifest(dest).catch(() => undefined);
  // No trailing slash: a symlink is a file to git, and `name/` would not match it.
  await ignoreProvisioned(cwd, skillsDir, skill.name).catch(() => excludeFromGit(cwd, `${skillsDir}/${skill.name}`));
  return true;
}

/**
 * Provision `roots` and their companions into `cwd`. Never throws — a skill that cannot be
 * installed still reaches the agent as its system prompt. Returns the names newly installed.
 */
export async function provisionSkills(
  cwd: string,
  roots: readonly Skill[],
  catalog: readonly Skill[],
): Promise<string[]> {
  const installed: string[] = [];
  // Commands are delivered inline: a link would point the task at the main checkout's file.
  const skills = (list: readonly Skill[]) => list.filter((skill) => skill.kind !== 'command');
  for (const skill of skillClosure(skills(roots), skills(catalog))) {
    let any = false;
    for (const dir of PROVISION_SKILL_DIRS) {
      const ok = await provisionOne(cwd, dir, skill).catch((err: unknown) => {
        const errno = (err as { code?: unknown }).code;
        const code = typeof errno === 'string' ? errno : 'unknown';
        reportError(
          err,
          { 'skill.source': skill.source, 'skill.dir': dir.split('/')[0]!.slice(1), 'skill.errno': code },
          { code: 'skill_provision_failed', fingerprint: `skill_provision_failed:${code}` },
        );
        return false;
      });
      if (ok) any = true;
    }
    if (any) installed.push(skill.name);
  }
  return installed;
}
