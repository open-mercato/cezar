import { execFile } from './core/process-launch.ts';
import { constants, existsSync, readFileSync, realpathSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, posix, relative, sep } from 'node:path';
import { gatedSkillsRepos, loadConfig, projectGatedSkillsRepos, type SkillsRepoSource } from './config.ts';
import { frontmatterVersion, parseFrontmatter, type Skill } from './skills.ts';
import { workspaceConfigPath } from './paths.ts';
import { loadWorkspaceConfig } from './workspace/config.ts';
import { linkedTeamSkillDestination, skillDestination } from './skill-destination.ts';

/**
 * Team skills from remote git repos (spec 005), janitor-style: a bare clone
 * without a checkout, listed with `git ls-tree` and read with `git show`.
 * The cache lives in `~/.cache/cez/skills/<owner>__<name>/` — global, so one
 * fetch serves every project. Everything degrades: no network / no access to
 * the skills repo means the team skills quietly disappear from the list while
 * local skills keep working. Nothing here ever blocks startup.
 */

const LIST_TIMEOUT_MS = 10_000; // ls-tree / show / rev-parse
const CLONE_TIMEOUT_MS = 60_000; // clone / fetch

// ---- git plumbing ------------------------------------------------------------

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/**
 * Hardening applied to *every* git invocation here (#428). The `repo`/`ref`
 * strings ultimately come from a file — `.ai/cezar/config.json` — that an
 * attacker might influence (a prompt-injected Write-only agent, a synced
 * config), so git must never be able to pick a remote-helper transport:
 *  - `protocol.ext.allow=never` / `fd.allow=never` kill the `ext::`/`fd::`
 *    helpers — the arbitrary-command-execution vector (`ext::sh -c …`).
 *  - `GIT_ALLOW_PROTOCOL` allowlists only real transports; anything else
 *    (including `ext`) is refused even if a value slips past validation.
 *  - `protocol.file.allow=user` keeps direct local-path clones (a documented
 *    source shape) working while blocking submodule/recursive file abuse.
 *  - `GIT_TERMINAL_PROMPT=0` stops git blocking on a credential prompt — this
 *    runs on cockpit open and must never hang the boot.
 */
const GIT_HARDENING_ARGS = [
  '-c',
  'protocol.ext.allow=never',
  '-c',
  'protocol.fd.allow=never',
  '-c',
  'protocol.file.allow=user',
];
const GIT_HARDENING_ENV = {
  GIT_ALLOW_PROTOCOL: 'https:http:ssh:git:file',
  GIT_TERMINAL_PROMPT: '0',
  // `describeRefreshError` reads git's messages.
  LC_ALL: 'C',
};

function git(args: string[], timeoutMs: number, cwd?: string): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      [...GIT_HARDENING_ARGS, ...args],
      {
        cwd,
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: 16 * 1024 * 1024,
        encoding: 'utf8',
        env: { ...process.env, ...GIT_HARDENING_ENV },
      },
      (err, stdout, stderr) =>
        resolve({ ok: !err, stdout: stdout ?? '', stderr: stderr ?? '', timedOut: Boolean(err?.killed) }),
    );
  });
}

const ALLOWED_URL_SCHEMES = new Set(['https', 'http', 'ssh', 'git', 'file']);

/**
 * The git remote for a configured source, or null when the value is unsafe to
 * hand to `git` (#428). Team-skill repos are code-trusted — their skill bodies
 * become agent system prompts — but the *string* is attacker-influenceable, so
 * it must never be able to select a transport helper or pose as a git option.
 * We accept exactly:
 *  - `owner/name`         GitHub shorthand → canonical https
 *  - `https://` `http://` web URLs
 *  - `ssh://…` or scp-like `git@host:path`
 *  - a local path (`/abs`, `./`, `../`, `~/…`, `C:\…`) or `file://…`
 * and reject the RCE/argument-injection surface: a leading `-`, the `::`
 * remote-helper syntax (`ext::sh -c …`, `fd::…`), and any other URL scheme.
 *
 * Every reject here maps to a real vector. Shapes that are merely *unusual* —
 * a Windows drive path, `~/…` — stay accepted: `BACKWARD_COMPATIBILITY.md` §5
 * protects the `skillsRepos` source shape, so narrowing it is a breaking change
 * and needs a migration path, not a silent refusal.
 */
export function safeRemoteFor(repo: string): string | null {
  const value = repo.trim();
  if (!value) return null;
  // git would read a leading `-` as an option, not a repo — argument injection.
  if (value.startsWith('-')) return null;
  // `ext::`, `fd::`, and friends: remote-helper transports = command execution.
  if (value.includes('::')) return null;
  // Local paths are matched before the `owner/name` shorthand: `.` and `-` are
  // in the shorthand charset, so `./rel` would otherwise be read as the GitHub
  // repo `./rel` and rewritten to `https://github.com/./rel.git`.
  //
  // `~/…` — git runs via execFile with no shell, so expand it here or git would
  // look for a directory literally named `~`.
  if (/^~\//.test(value)) return join(homedir(), value.slice(2));
  if (/^(\/|\.\/|\.\.\/)/.test(value)) return value;
  // Windows drive-letter path (`C:\repo`, `C:/repo`). Not a transport — no
  // scheme, and a leading `-` is already refused above — and win32 is a
  // supported platform, so this shape must keep working (BC §5, local path).
  if (/^[A-Za-z]:[\\/]/.test(value)) return value;
  // GitHub shorthand → the canonical https remote.
  if (/^[\w.-]+\/[\w.-]+$/.test(value)) return `https://github.com/${value}.git`;
  // Explicit URL scheme: allowlist safe transports only (blocks `ext:` etc.).
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(value);
  if (scheme) {
    return ALLOWED_URL_SCHEMES.has(scheme[1]!.toLowerCase()) ? value : null;
  }
  // scp-like `user@host:path` (no scheme, host before the first colon).
  if (/^[\w.-]+@[\w.-]+:/.test(value)) return value;
  return null;
}

/**
 * A ref safe to pass to `git` as a positional revision (#428): a branch, tag,
 * or commit SHA. Rejects a leading `-` (argument injection against git's option
 * surface), range/pathspec metacharacters, and anything outside the git
 * ref-name charset — so `${ref}:${path}` in `git show` can never be a `-`-flag.
 */
export function isSafeRef(ref: string): boolean {
  return (
    ref.length > 0 &&
    ref.length <= 256 &&
    !ref.startsWith('-') &&
    !ref.includes('..') &&
    /^[A-Za-z0-9._/-]+$/.test(ref)
  );
}

/** A full commit SHA (sha-1 or sha-256) — a pinned, immutable ref (#428). */
export function isPinnedSha(ref: string): boolean {
  return /^[0-9a-f]{40}$/i.test(ref) || /^[0-9a-f]{64}$/i.test(ref);
}

/** Stable cache directory name: the last two path segments, `owner__name`. */
export function bareDirFor(repo: string): string {
  const trimmed = repo
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .replace(/^[a-z+]+:\/\//i, '')
    .replace(/^~\//, '');
  const segments = trimmed.split(/[/:]/).filter(Boolean).map(sanitizeSegment);
  const key = segments.slice(-2).join('__') || 'skills';
  return join(homedir(), '.cache', 'cez', 'skills', key);
}

function sanitizeSegment(s: string): string {
  return s.replace(/[^\w.-]/g, '-');
}

/** One warning per bad source per process — this runs on every cockpit open. */
const warnedUnsafeRemotes = new Set<string>();

function warnUnsafeRemoteOnce(repo: string): void {
  if (warnedUnsafeRemotes.has(repo)) return;
  warnedUnsafeRemotes.add(repo);
  console.warn(
    `[cez] ignoring skills repo ${JSON.stringify(repo)} — not an accepted source shape ` +
      `(owner/name, an https/http/ssh/git URL, git@host:path, or a local/file:// path). ` +
      `Check "skillsRepos" in .ai/cezar/config.json.`,
  );
}

/** Clone the skills repo bare (no checkout) into the global cache, once. */
export async function ensureBareClone(repo: string): Promise<{ bareDir: string; created: boolean }> {
  // Validate before anything else, cache hit or not: "this source is refusable"
  // should never depend on whether a clone happens to exist already.
  const remote = safeRemoteFor(repo);
  if (!remote) {
    // Everything else in this module degrades silently (offline, no access —
    // all expected). A refusal is different: it means the config is wrong or
    // tampered with, and the operator otherwise just sees skills disappear.
    warnUnsafeRemoteOnce(repo);
    throw new Error(`refusing unsafe skills repo remote: ${repo}`);
  }
  const bareDir = bareDirFor(repo);
  if (existsSync(join(bareDir, 'HEAD'))) return { bareDir, created: false };
  await mkdir(dirname(bareDir), { recursive: true });
  // `--` separates options from the remote/dir operands: even a value that
  // slipped past validation can't pose as a git option.
  const res = await git(['clone', '--bare', '--', remote, bareDir], CLONE_TIMEOUT_MS);
  if (!res.ok) throw new Error(`git clone --bare ${remote} failed: ${gitFailure(res)}`);
  return { bareDir, created: true };
}

function gitFailure(res: GitResult): string {
  return res.timedOut ? 'timed out' : res.stderr.trim() || res.stdout.trim();
}

/**
 * "Refresh" — update every branch head in the bare clone from origin, following force-pushes.
 * Branches deleted on the remote are kept, so a source tracking one keeps its last version; they
 * are pruned only when an old name blocks a new one (`a` → `a/b`), which git reports by
 * suggesting `git remote prune`.
 */
export async function fetchAll(bareDir: string): Promise<void> {
  const fetch = (...extra: string[]) =>
    git(['fetch', 'origin', ...extra, '+refs/heads/*:refs/heads/*'], CLONE_TIMEOUT_MS, bareDir);
  let res = await fetch();
  if (!res.ok && /remote prune/.test(res.stderr)) res = await fetch('--prune');
  if (!res.ok) throw new Error(`git fetch failed: ${gitFailure(res)}`);
}

/** The local branch a source reads: its ref, else (the ref names nothing) the clone's default
 *  branch. Null for a pinned commit or a tag, which do not move. */
async function trackedBranch(bareDir: string, ref: string): Promise<string | null> {
  if (!isSafeRef(ref) || isPinnedSha(ref)) return null;
  const has = async (rev: string) =>
    (await git(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], LIST_TIMEOUT_MS, bareDir)).ok;
  if (await has(`refs/heads/${ref}`)) return ref;
  if (await has(ref)) return null;
  const head = await git(['symbolic-ref', '--short', 'HEAD'], LIST_TIMEOUT_MS, bareDir);
  return head.ok ? head.stdout.trim() || null : null;
}

/** Throw when the branch a source tracks is gone from the remote (the clone still has it). */
async function assertBranchOnRemote(bareDir: string, ref: string): Promise<void> {
  const branch = await trackedBranch(bareDir, ref);
  if (branch === null) return;
  const res = await git(['ls-remote', 'origin', `refs/heads/${branch}`], CLONE_TIMEOUT_MS, bareDir);
  if (!res.ok) throw new Error(`git ls-remote failed: ${gitFailure(res)}`);
  if (!res.stdout.trim()) throw new SkillRepoRefError(`Branch "${branch}" no longer exists in this repository.`);
}

/** A failure whose message is already written for the user. */
class SkillRepoRefError extends Error {}

/** A git failure as one line for the user, without credentials a remote URL may carry. */
export function describeRefreshError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (error instanceof SkillRepoRefError) return raw;
  if (raw.startsWith('refusing unsafe')) return 'The repository address is not one Cezar accepts.';
  if (/could not resolve host|failed to connect|couldn't connect|could not connect|connection (?:refused|reset|timed out|closed)|network is (?:unreachable|down)|no route to host|operation timed out/i.test(raw)) {
    return 'Could not reach the git server. Check your network and try again.';
  }
  if (/timed out$/.test(raw)) return 'The git server did not answer in time. Try again.';
  if (/authentication failed|could not read (?:username|password)|terminal prompts disabled|permission denied|invalid username|returned error: 40[13]|host key verification failed/i.test(raw)) {
    return 'Git could not sign in to this repository. Check that your git credentials can read it.';
  }
  if (/repository .*not found|does not appear to be a git repository|does not exist/i.test(raw)) {
    return 'The repository was not found. It may be private, renamed or deleted.';
  }
  const lines = raw.split('\n').map((line) => line.trim()).filter(Boolean);
  const line = lines.find((l) => /^(?:fatal|error):/.test(l)) ?? lines[0] ?? 'git failed';
  return line.replace(/(\/\/)[^/@\s]+@/g, '$1').slice(0, 300);
}

/**
 * Resolve a source ref to the immutable commit SHA it names, or null (#428).
 * An unsafe ref is refused outright. A ref pinned to a full commit SHA is
 * verified to name exactly that commit and is *never* replaced by a moving
 * `HEAD` fallback — that is the whole point of pinning against a force-push /
 * supply-chain swap. A branch/tag falls back through the usual candidates.
 *
 * Always returning a SHA (never the mutable name) means one listing reads every
 * skill at a single commit: a concurrent `refreshTeamSkills` can move the branch
 * head mid-read without the list and the bodies drifting apart.
 */
async function resolveRef(bareDir: string, ref: string): Promise<string | null> {
  if (!isSafeRef(ref)) return null;
  if (isPinnedSha(ref)) {
    const sha = ref.toLowerCase();
    const probe = await git(
      ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`],
      LIST_TIMEOUT_MS,
      bareDir,
    );
    // Pinned means pinned: only accept when rev-parse names exactly this commit.
    return probe.ok && probe.stdout.trim() === sha ? sha : null;
  }
  for (const candidate of [ref, `refs/heads/${ref}`, 'HEAD']) {
    const probe = await git(
      ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`],
      LIST_TIMEOUT_MS,
      bareDir,
    );
    if (probe.ok && probe.stdout.trim()) return probe.stdout.trim();
  }
  return null;
}

// ---- change dates ----

/** Per clone and commit: when each file and folder last changed. A commit's history never changes,
 *  so an entry stays right; the oldest is dropped past `CHANGE_DATES_MAX`. */
const changeDates = new Map<string, Promise<Map<string, string>>>();
const CHANGE_DATES_MAX = 20;

function lastChanges(bareDir: string, commit: string): Promise<Map<string, string>> {
  const key = `${bareDir}@${commit}`;
  const cached = changeDates.get(key);
  if (cached) return cached;
  const load = readLastChanges(bareDir, commit);
  changeDates.set(key, load);
  if (changeDates.size > CHANGE_DATES_MAX) changeDates.delete(changeDates.keys().next().value!);
  return load;
}

/** One `git log` pass over the whole history, newest first: the first commit naming a path is the
 *  last one that changed it. */
async function readLastChanges(bareDir: string, commit: string): Promise<Map<string, string>> {
  const log = await git(['log', '--no-renames', '--name-only', '--format=%x00%cI', commit, '--'], LIST_TIMEOUT_MS, bareDir);
  const lines = log.stdout.split('\n');
  // Cut short (timeout, output cap), the newest part is still right; only its last line may be torn.
  if (!log.ok) lines.pop();
  const dates = new Map<string, string>();
  let date = '';
  for (const line of lines) {
    if (line.startsWith('\0')) {
      date = line.slice(1);
      continue;
    }
    if (!line || !date) continue;
    for (let path = line; path && !dates.has(path); path = path.slice(0, Math.max(0, path.lastIndexOf('/')))) {
      dates.set(path, date);
    }
  }
  return dates;
}

// ---- skill discovery --------------------------------------------------------

interface SkillPathHit {
  /** null → the name comes from the file's frontmatter (markdown convention). */
  name: string | null;
  kind: 'skill' | 'command' | 'markdown';
}

/** A markdown file is under a `skills/` folder when a directory so named is among its ancestors. */
function isUnderSkillsDir(line: string): boolean {
  return line.endsWith('.md') && line.split('/').slice(0, -1).includes('skills');
}

/**
 * Default discovery — the three conventions (BACKWARD_COMPATIBILITY §5, additive only):
 *  - `**\/SKILL.md`          → skill named after the parent directory (with references/)
 *  - `**\/commands/<n>.md`   → skill `<n>`
 *  - `.ai/skills/**\/*.md` or `.ai/cezar/skills/**\/*.md` → frontmatter/basename name
 */
function matchSkillPath(line: string): SkillPathHit | null {
  if (line === 'SKILL.md' || line.endsWith('/SKILL.md')) {
    const parts = line.split('/');
    if (parts.length < 2) return null;
    const parent = parts[parts.length - 2];
    return parent && parent !== '.' ? { name: parent, kind: 'skill' } : null;
  }
  const cmd = /(?:^|\/)commands\/([^/]+)\.md$/.exec(line);
  if (cmd) return { name: cmd[1] as string, kind: 'command' };
  if (/(?:^|\/)\.ai\/(?:cezar\/)?skills\/.+\.md$/.test(line)) return { name: null, kind: 'markdown' };
  return null;
}

/**
 * Strict discovery for organisation repos: only what lives under a `skills/` folder, at any depth.
 *  - `…/skills/**\/<name>/SKILL.md` → directory skill named after its folder; the other files
 *    in that folder (`references/…`) belong to it and are not skills of their own
 *  - any other `…/skills/**\/*.md` → a flat skill (frontmatter name, else the file name)
 */
function matchSkillsDirPath(line: string, skillDirs: readonly string[]): SkillPathHit | null {
  if (!isUnderSkillsDir(line)) return null;
  const parts = line.split('/');
  if (parts[parts.length - 1] === 'SKILL.md') {
    const parent = parts[parts.length - 2];
    return parent && parent !== 'skills' ? { name: parent, kind: 'skill' } : null;
  }
  if (skillDirs.some((dir) => line.startsWith(`${dir}/`))) return null;
  return { name: null, kind: 'markdown' };
}

/**
 * Read one file from the bare clone at the source's ref. Null on any failure.
 * `atCommit` pins the read to an already-resolved commit, so a caller listing
 * many files reads them all at the same commit (and skips re-resolving).
 */
export async function readRemoteSkill(
  src: SkillsRepoSource,
  path: string,
  atCommit?: string,
): Promise<string | null> {
  const bareDir = bareDirFor(src.repo);
  if (!existsSync(join(bareDir, 'HEAD'))) return null;
  const ref = atCommit ?? (await resolveRef(bareDir, src.ref));
  if (ref === null) return null;
  const res = await git(['show', `${ref}:${path}`], LIST_TIMEOUT_MS, bareDir);
  return res.ok ? res.stdout : null;
}

/**
 * List every skill the repo defines at `src.ref`. Reads from the local bare
 * clone only — no network. Empty list when the clone doesn't exist yet or
 * the ref can't be resolved.
 */
export async function listRemoteSkills(
  src: SkillsRepoSource,
  opts: { skillsDirOnly?: boolean } = {},
): Promise<Skill[]> {
  const bareDir = bareDirFor(src.repo);
  if (!existsSync(join(bareDir, 'HEAD'))) return [];
  // An immutable SHA (#428): the tree listing and every body below are read at
  // this one commit, and it is what gets recorded on each skill.
  const commit = await resolveRef(bareDir, src.ref);
  if (commit === null) return [];
  // `--` after the ref keeps a `-`-leading value out of git's option surface.
  const ls = await git(['ls-tree', '-r', '--name-only', commit, '--'], LIST_TIMEOUT_MS, bareDir);
  if (!ls.ok) return [];

  const changes = await lastChanges(bareDir, commit);
  const skills: Skill[] = [];
  const seen = new Set<string>();
  const lines = ls.stdout.split('\n').filter(Boolean);
  const skillDirs = lines
    .filter((line) => isUnderSkillsDir(line) && line.endsWith('/SKILL.md'))
    .map((line) => line.slice(0, -'/SKILL.md'.length))
    .filter((dir) => dir.split('/').pop() !== 'skills');
  for (const line of lines) {
    const hit = opts.skillsDirOnly ? matchSkillsDirPath(line, skillDirs) : matchSkillPath(line);
    if (!hit) continue;
    const raw = await readRemoteSkill(src, line, commit);
    if (raw === null) continue;
    const { frontmatter, body } = parseFrontmatter(raw);
    const name =
      hit.name ??
      (typeof frontmatter.name === 'string' && frontmatter.name.trim()
        ? frontmatter.name.trim()
        : basename(line, '.md'));
    if (seen.has(name)) continue;
    seen.add(name);
    const description =
      typeof frontmatter.description === 'string' && frontmatter.description.trim()
        ? frontmatter.description.trim()
        : undefined;
    const version = frontmatterVersion(frontmatter);
    const updatedAt = changes.get(hit.kind === 'skill' ? dirname(line) : line);
    skills.push({
      name,
      description,
      ...(version ? { version } : {}),
      body,
      path: `${src.repo}@${src.ref}:${line}`,
      source: 'team',
      team: { repo: src.repo, ref: src.ref, path: line, dir: hit.kind === 'skill', commit, ...(updatedAt ? { updatedAt } : {}) },
    });
  }
  return skills;
}

// ---- materialization (directory skills) ---------------------------------------

export { TASK_SKILL_IGNORE_MARK } from './skill-dirs.ts';
import { TASK_SKILL_IGNORE_MARK } from './skill-dirs.ts';
const MATERIALIZATION_MARK = '.cezar-skill';

async function regularFileText(path: string): Promise<string> {
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const file = await open(path, flags).catch(() => undefined);
  if (!file) return '';
  try {
    return (await file.stat()).isFile() ? await file.readFile('utf8') : '';
  } catch {
    return '';
  } finally {
    await file.close();
  }
}

export async function skillPathIsUntracked(repoRoot: string, path: string): Promise<boolean> {
  const tracked = await git(['ls-files', '-z', '--', path], LIST_TIMEOUT_MS, repoRoot);
  return tracked.ok ? tracked.stdout === '' : /not a git repository/i.test(tracked.stderr);
}

/** Walk from the worktree root without following existing links. */
async function ensureSkillDirectory(root: string, segments: readonly string[]): Promise<string | undefined> {
  let dir = root;
  for (const segment of segments) {
    dir = join(dir, segment);
    try {
      await mkdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (!(await lstat(dir)).isDirectory()) return undefined;
  }
  return dir;
}

/**
 * Copy a directory skill (SKILL.md + references/…) out of the bare clone into
 * `<repoRoot>/.claude/skills/<name>/` so claude sees the references on disk,
 * and keep it out of the user's git via `.git/info/exclude`. Returns false
 * when there is nothing to materialize (not a directory skill, no clone…).
 */
export async function materializeSkillDir(
  repoRoot: string,
  skill: Skill,
  skillsDir = '.claude/skills',
  { allowDirectoryLinks = true, ignore }: {
    allowDirectoryLinks?: boolean;
    ignore?: (canonicalSkillsDir: string, installedName: string) => Promise<void>;
  } = {},
): Promise<boolean> {
  if (!skill.team?.dir || !skill.team.path.endsWith('SKILL.md') || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(skill.name)) return false;
  const segments = skillsDir.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.includes('\\'))) return false;
  const bareDir = bareDirFor(skill.team.repo);
  if (!existsSync(join(bareDir, 'HEAD'))) return false;
  const ref = await resolveRef(bareDir, skill.team.commit ?? skill.team.ref);
  if (ref === null) return false;
  const srcDir = skill.team.path.slice(0, -'/SKILL.md'.length);
  const ls = await git(['ls-tree', '-r', '--name-only', ref, '--', srcDir], LIST_TIMEOUT_MS, bareDir);
  if (!ls.ok) return false;
  if (!(await skillPathIsUntracked(repoRoot, `${skillsDir}/${skill.name}`))) return false;

  const destDir = (allowDirectoryLinks ? linkedTeamSkillDestination : skillDestination)(repoRoot, join(skillsDir, skill.name));
  const installed = relative(realpathSync(repoRoot), destDir).split(sep).join('/');
  if (!(await skillPathIsUntracked(repoRoot, installed))) return false;
  const parent = await ensureSkillDirectory(realpathSync(repoRoot), installed.split('/').slice(0, -1));
  if (!parent) return false;
  const marker = join(destDir, MATERIALIZATION_MARK);
  const existing = await lstat(destDir).catch(() => undefined);
  if (existing) {
    if (!existing.isDirectory()) return false;
    const ignoreText = await regularFileText(join(parent, '.gitignore'));
    const legacy = ignoreText.startsWith(TASK_SKILL_IGNORE_MARK) && ignoreText.split('\n').includes(`/${skill.name}`);
    const managed = (await regularFileText(marker)) === `${skill.name}\n`;
    // Released in-place copies were owned through `info/exclude` only (#2319 review).
    const excluded = !legacy && !managed
      && (await regularFileText(await gitExcludePath(repoRoot))).split('\n').includes(`${skillsDir}/${skill.name}/`);
    if (!legacy && !managed && !excluded) return false;
    if (!managed) await writeFile(marker, `${skill.name}\n`, { flag: 'wx' }).catch(() => undefined);
  } else {
    await mkdir(destDir);
    await writeFile(marker, `${skill.name}\n`, { flag: 'wx' });
  }
  if (ignore) await ignore(posix.dirname(installed), posix.basename(installed));
  else await excludeFromGit(repoRoot, `${installed}/`);

  const targets: Array<{ file: string; rel: string; target: string }> = [];
  for (const file of ls.stdout.split('\n').filter(Boolean)) {
    if (!file.startsWith(`${srcDir}/`)) continue;
    const rel = file.slice(srcDir.length + 1);
    const targetSegments = rel.split('/');
    if (rel === MATERIALIZATION_MARK || targetSegments.some((segment) => !segment || segment === '.' || segment === '..' || segment.includes('\\'))) continue;
    const targetName = targetSegments.pop()!;
    const targetDir = await ensureSkillDirectory(destDir, targetSegments);
    if (!targetDir) return false;
    const target = join(targetDir, targetName);
    const entry = await lstat(target).catch(() => undefined);
    if (entry && !entry.isFile()) return false;
    targets.push({ file, rel, target });
  }
  const staging = await mkdtemp(join(destDir, '.cezar-copy-'));
  try {
    const staged = join(staging, 'file');
    let entryWritten = false;
    for (const { file, rel, target } of targets) {
      const show = await git(['show', `${ref}:${file}`], LIST_TIMEOUT_MS, bareDir);
      if (!show.ok) return false;
      // Replace the directory entry so an existing hard link cannot mutate an external file.
      await writeFile(staged, show.stdout, { encoding: 'utf8', flag: 'wx' });
      await rename(staged, target);
      entryWritten ||= rel === 'SKILL.md';
    }
    return entryWritten;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** The real exclude file: in a linked worktree (spec 006) `.git` is a file and `info/exclude`
 *  lives in the shared common dir — which also means one exclude entry covers every task worktree. */
async function gitExcludePath(repoRoot: string): Promise<string> {
  const probe = await git(['rev-parse', '--path-format=absolute', '--git-common-dir'], LIST_TIMEOUT_MS, repoRoot);
  const gitDir = probe.ok && probe.stdout.trim() ? probe.stdout.trim() : join(repoRoot, '.git');
  return join(gitDir, 'info', 'exclude');
}

/** Append a pattern to git's `info/exclude` (idempotent, non-fatal). */
export async function excludeFromGit(repoRoot: string, pattern: string): Promise<void> {
  try {
    const excludePath = await gitExcludePath(repoRoot);
    let prev = '';
    try {
      prev = await readFile(excludePath, 'utf8');
    } catch {
      // no exclude file yet
    }
    if (prev.split('\n').includes(pattern)) return;
    await mkdir(dirname(excludePath), { recursive: true });
    await writeFile(excludePath, prev + (prev && !prev.endsWith('\n') ? '\n' : '') + pattern + '\n', 'utf8');
  } catch {
    // non-fatal — `.git` might be a linked file (worktree) or absent entirely
  }
}

// ---- repository status ---------------------------------------------------------

/** One skills repo and the version of it in use (`skillRepoSchema` in the contract). */
export interface SkillRepoStatus extends SkillsRepoSource {
  added: boolean;
  commit?: string;
  committedAt?: string;
  refreshedAt?: string;
  error?: string;
}

// ---- in-process cache ----------------------------------------------------------

// Clone attempts are expensive when the network is down (git can hang on
// DNS/TCP), so each source gets one implicit attempt per process. "Refresh"
// always retries.
const cloneAttempted = new Set<string>();
// Isolated review worktrees have no local `.agents/skills` (gitignored, absent
// in a fresh checkout), so codex reads skills straight from this global bare
// cache. A clone left by an earlier run — or one this long-running process
// fetched hours ago — silently serves a stale template. Passive loads therefore
// fetch on the first touch per process and then at most once per TTL, keeping
// the cache current without a manual "Refresh" and without fetching on every
// catalog read. `refresh` (the explicit button / #613's post-update
// invalidateCatalog) still fetches unconditionally.
const PASSIVE_FETCH_TTL_MS = 6 * 60 * 60 * 1_000;
const lastFetchByRepo = new Map<string, number>();

/**
 * Whether a passive (non-`refresh`) load should `git fetch` an existing bare
 * clone: yes on the first touch this process, and yes once the last fetch is
 * older than `ttlMs`. Pure so the freshness policy is unit-tested without git.
 */
export function shouldPassiveFetch(opts: {
  attempted: boolean;
  fetchedAt: number;
  now: number;
  ttlMs: number;
}): boolean {
  return !opts.attempted || opts.now - opts.fetchedAt > opts.ttlMs;
}
// Both maps are keyed by `repoRoot` (multi-project workspace, step 2.6): each
// project resolves its own `.ai/cezar/config.json` → `skillsRepos`, so one
// project's team-skill list must never be served under another project's scope.
const teamSkillsByRoot = new Map<string, Skill[]>();
const firstLoadByRoot = new Map<string, Promise<Skill[]>>();

/** Forget every project's team-skill list — the workspace's org repos changed. */
let teamSkillsGeneration = 0;
let lastOrgSignature: string | undefined;

/** The org repos as currently on disk. `~/.cezar/` is shared by every cezar process, so another
 *  server's save must invalidate this process's cache too — a local callback cannot see it. */
function orgReposSignature(): string {
  try {
    const raw: unknown = JSON.parse(readFileSync(workspaceConfigPath(), 'utf8'));
    return JSON.stringify((raw as { orgSkillsRepos?: unknown } | null)?.orgSkillsRepos ?? null);
  } catch {
    return 'null';
  }
}

export function invalidateTeamSkills(): void {
  teamSkillsGeneration++;
  teamSkillsByRoot.clear();
  firstLoadByRoot.clear();
}

/** Drop every cached list when the org repos on disk differ from the ones last loaded. */
function syncOrgSignature(): void {
  const signature = orgReposSignature();
  if (signature === lastOrgSignature) return;
  lastOrgSignature = signature;
  invalidateTeamSkills();
}

function initialTeamSkillsLoad(repoRoot: string): Promise<Skill[]> {
  syncOrgSignature();
  const existing = firstLoadByRoot.get(repoRoot);
  if (existing) return existing;
  const load = loadTeamSkills(repoRoot, 'passive').catch(() => teamSkillsByRoot.get(repoRoot) ?? []);
  firstLoadByRoot.set(repoRoot, load);
  return load;
}

/**
 * The current team-skill list for this project, straight from memory. The
 * first call per `repoRoot` kicks off an async background load (clone + list)
 * and returns immediately — the GUI refetches, so remote skills appear moments
 * later instead of blocking the first `GET /api/skills`.
 */
export function getTeamSkillsCached(repoRoot: string): Skill[] {
  void initialTeamSkillsLoad(repoRoot);
  return teamSkillsByRoot.get(repoRoot) ?? [];
}

/**
 * Wait for the same non-refreshing load kicked off by `getTeamSkillsCached`.
 * The normal catalog read stays immediate; callers use this only for a
 * background convergence read after they have already rendered local skills.
 */
export function waitForTeamSkills(repoRoot: string): Promise<Skill[]> {
  return initialTeamSkillsLoad(repoRoot);
}

/** Refresh: clone missing sources, `git fetch` existing ones, reload the list. */
export async function refreshTeamSkills(repoRoot: string): Promise<Skill[]> {
  const load = loadTeamSkills(repoRoot, 'refresh').catch(() => teamSkillsByRoot.get(repoRoot) ?? []);
  firstLoadByRoot.set(repoRoot, load);
  return load;
}

/** Which repository a source names: the cache directory, with GitHub's case-insensitive
 *  owner/name folded (shorthand and github.com URLs); local paths keep their case. */
export function sourceIdentity(repo: string): string {
  const key = basename(bareDirFor(repo));
  const github = /^[\w.-]+\/[\w.-]+$/.test(repo) || /^(?:[a-z+]+:\/\/|git@)(?:[^@/]+@)?github\.com[/:]/i.test(repo);
  return github ? key.toLowerCase() : key;
}

type TeamSource = SkillsRepoSource & { skillsDirOnly?: boolean };

/** Every skills repo this project reads, in precedence order. */
async function teamSources(repoRoot: string): Promise<TeamSource[]> {
  const config = await loadConfig(repoRoot);
  const org = (await loadWorkspaceConfig().catch(() => null))?.orgSkillsRepos ?? [];
  // Org repos are the user's own: strict `skills/` discovery, so docs and commands stay out.
  // Order: what the project lists itself, then the org repos, then the implicit default. The
  // project's own list is kept as written (one repo at several refs is legitimate); org and
  // default entries are dropped when their repository (by cache identity) is already present.
  const implicit = await projectGatedSkillsRepos(repoRoot);
  const orgSources = org.map((src) => ({ repo: src.repo, ref: src.ref, skillsDirOnly: true }));
  const own = config.skillsRepos.filter((src) => !implicit.has(src.repo));
  const defaults = config.skillsRepos.filter((src) => implicit.has(src.repo));
  const sources: TeamSource[] = [...own];
  const seenRepos = new Set(own.map((src) => sourceIdentity(src.repo)));
  for (const src of [...orgSources, ...defaults]) {
    const identity = sourceIdentity(src.repo);
    if (seenRepos.has(identity)) continue;
    seenRepos.add(identity);
    sources.push(src);
  }
  return sources;
}

/** Written into the clone after a successful clone or fetch, so "last refreshed" survives restarts. */
const REFRESHED_FILE = 'cezar-refreshed-at';
/** Why a source's last refresh failed; cleared by the next success. */
const refreshErrors = new Map<string, string>();
/** One clone or fetch at a time per clone: git writes `HEAD` before a clone is usable. */
const updating = new Map<string, Promise<unknown>>();

function sourceKey(src: SkillsRepoSource): string {
  return `${bareDirFor(src.repo)}@${src.ref}`;
}

/** Clone or fetch one source. A failure is remembered and rethrown; the clone keeps what it had. */
async function updateSource(src: SkillsRepoSource): Promise<void> {
  const dir = bareDirFor(src.repo);
  const run = (updating.get(dir) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    try {
      cloneAttempted.add(src.repo);
      const { bareDir, created } = await ensureBareClone(src.repo);
      if (!created) {
        await fetchAll(bareDir);
        await assertBranchOnRemote(bareDir, src.ref);
      }
      if ((await resolveRef(bareDir, src.ref)) === null) {
        throw new SkillRepoRefError(`"${src.ref}" was not found in this repository.`);
      }
      const now = new Date();
      lastFetchByRepo.set(src.repo, now.getTime());
      await writeFile(join(bareDir, REFRESHED_FILE), `${now.toISOString()}\n`).catch(() => undefined);
      refreshErrors.delete(sourceKey(src));
    } catch (error) {
      refreshErrors.set(sourceKey(src), describeRefreshError(error));
      throw error;
    }
  });
  updating.set(dir, run);
  try {
    await run;
  } finally {
    if (updating.get(dir) === run) updating.delete(dir);
  }
}

async function sourceStatus(src: SkillsRepoSource, added: boolean): Promise<SkillRepoStatus> {
  const bareDir = bareDirFor(src.repo);
  const status: SkillRepoStatus = { repo: src.repo, ref: src.ref, added };
  const error = refreshErrors.get(sourceKey(src));
  if (error) status.error = error;
  if (!existsSync(join(bareDir, 'HEAD'))) return status;
  const refreshedAt = (await readFile(join(bareDir, REFRESHED_FILE), 'utf8').catch(() => '')).trim();
  if (!Number.isNaN(Date.parse(refreshedAt))) status.refreshedAt = refreshedAt;
  const commit = await resolveRef(bareDir, src.ref);
  if (commit === null) return status;
  status.commit = commit;
  const date = await git(['log', '-1', '--format=%cI', commit, '--'], LIST_TIMEOUT_MS, bareDir);
  if (date.ok && date.stdout.trim()) status.committedAt = date.stdout.trim();
  return status;
}

/** Which version of each skills repo this project reads, from the local clones only. */
export async function listSkillRepos(repoRoot: string): Promise<SkillRepoStatus[]> {
  const [sources, gated] = await Promise.all([teamSources(repoRoot), gatedSkillsRepos(repoRoot)]);
  return Promise.all(sources.map((src) => sourceStatus(src, !gated.has(src.repo))));
}

/**
 * Refresh one of the project's skills repos and rescan it. `undefined` when the project has no such
 * source. On failure `error` is set and the skills stay at the previous commit.
 */
export async function refreshSkillRepo(repoRoot: string, repo: string, ref: string): Promise<SkillRepoStatus | undefined> {
  const src = (await teamSources(repoRoot)).find((s) => s.repo === repo && s.ref === ref);
  if (!src) return undefined;
  const failed = await updateSource(src).then(() => false, () => true);
  if (!failed) {
    // The project's first load, if still due, keeps fetching the other sources on its own.
    void initialTeamSkillsLoad(repoRoot);
    await loadTeamSkills(repoRoot, 'scan').catch(() => undefined);
    // The clone is shared: other open projects move to the new commit too, in the background.
    for (const root of teamSkillsByRoot.keys()) {
      if (root !== repoRoot) void loadTeamSkills(root, 'scan').catch(() => undefined);
    }
  }
  return sourceStatus(src, !(await gatedSkillsRepos(repoRoot)).has(src.repo));
}

/** `passive` fetches what is due, `refresh` fetches everything, `scan` only reads the clones. */
type LoadMode = 'passive' | 'refresh' | 'scan';
let loadSeq = 0;
const publishedSeqByRoot = new Map<string, number>();

async function loadTeamSkills(repoRoot: string, mode: LoadMode): Promise<Skill[]> {
  syncOrgSignature();
  const generation = teamSkillsGeneration;
  const sources = await teamSources(repoRoot);
  for (const src of sources) {
    try {
      // A clone left by an earlier run is very likely behind origin; a due passive load fetches it
      // so worktree reviews never read a stale skills template.
      if (
        mode === 'refresh' ||
        (mode === 'passive' && shouldPassiveFetch({
          attempted: cloneAttempted.has(src.repo),
          fetchedAt: lastFetchByRepo.get(src.repo) ?? 0,
          now: Date.now(),
          ttlMs: PASSIVE_FETCH_TTL_MS,
        }))
      ) {
        await updateSource(src);
      }
    } catch {
      // offline / no access — list whatever an older clone has (or nothing)
    }
  }
  // Counted from here: a list read from the clones later is at least as new.
  const sequence = ++loadSeq;
  const out: Skill[] = [];
  const seen = new Set<string>();
  for (const src of sources) {
    try {
      for (const skill of await listRemoteSkills(src, { skillsDirOnly: src.skillsDirOnly })) {
        if (seen.has(skill.name)) continue;
        seen.add(skill.name);
        out.push(skill);
      }
    } catch {
      // degrade: this source contributes nothing
    }
  }
  // An invalidation during this load means its source list is stale: don't publish it.
  // Nor may a slow read overwrite the list of one that started after it.
  if (generation === teamSkillsGeneration && sequence > (publishedSeqByRoot.get(repoRoot) ?? 0)) {
    publishedSeqByRoot.set(repoRoot, sequence);
    teamSkillsByRoot.set(repoRoot, out);
  }
  return out;
}
