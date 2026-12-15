import { execFile } from '../core/process-launch.ts';
import { constants as fsConstants, copyFileSync, rmSync } from 'node:fs';
import { open, readFile, readdir, realpath, stat, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { stripInheritedEndpointEnv } from '../core/agent-env.ts';
import { CEZAR_DATA_EXCLUDE } from '../data-gitignore.ts';
import { resolveTaskDiffBase, type RepointedHead } from '../git-diff-base.ts';
import { isSafeGitRef } from '../git-refs.ts';
import { gitSingleFlight } from '../git-single-flight.ts';
import { resolveTaskRemotes, splitRemoteRef } from '../git-remotes.ts';
import {
  branchesCheckedOutElsewhere,
  disposeScratchIndexPath,
  gitHasIdentity,
  scratchIndexPath,
  seedScratchIndex,
  unresolvedConflicts,
} from '../git-worktree.ts';
import { pinnedGitEnv } from '../git-pin.ts';
import { FILESYSTEM_LISTING_CONCURRENCY, mapWithConcurrency } from './concurrency.ts';

/**
 * Session git plumbing for the cockpit's Changes & Files tabs (redesign spec
 * `.ai/specs/2026-07-14-cockpit-ui-redesign.md` §"Git/session API additions").
 *
 * Structured diff (`collectChanges`), worktree browsing (`readWorktreePath`),
 * commit-all and push — all against an arbitrary directory so the same
 * helpers serve a task worktree today and the main working tree (Step 1.3).
 *
 * Policy mirrors `src/git-worktree.ts`: helpers never throw; every git
 * failure comes back as `{ ok:false, error }` with git's own words, and the
 * route layer turns that into a 409 + human-readable reason (never HTML,
 * never a 500 for a predictable git failure).
 */

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

/** Run git, never throw — degradation is the caller's policy. `env` overrides (e.g. a scratch
 *  `GIT_INDEX_FILE`) merge over the process env. */
function git(cwd: string, args: string[], env?: Record<string, string>): Promise<GitResult> {
  const pinned = pinnedGitEnv(cwd);
  return gitSingleFlight(cwd, args, pinned !== undefined || env !== undefined, () =>
    new Promise<GitResult>((resolvePromise) => {
      execFile(
        'git',
        args,
        {
          cwd,
          maxBuffer: 32 * 1024 * 1024,
          encoding: 'utf8',
          env: stripInheritedEndpointEnv(process.env, pinned ? { ...env, ...pinned } : env),
        },
        (err, stdout, stderr) => resolvePromise({ ok: !err, stdout: stdout ?? '', stderr: stderr ?? '' }),
      );
    }));
}

/** First line of git's stderr (or stdout) as a one-line human reason. */
function gitReason(res: GitResult, fallback: string): string {
  const text = (res.stderr.trim() || res.stdout.trim()).split('\n')[0]?.trim();
  return text || fallback;
}

/** A failed fetch/pull/push in words for the person reading the toast, with the way out
 *  (telemetry 9202a06a: a raw `error: …` line). Known outcomes get a sentence; anything else is
 *  git's own `fatal:`/`error:` line — not its first line, which for a push is `To <remote>`. */
export function syncFailureReason(res: GitResult, fallback: string): string {
  const text = res.stderr.trim() || res.stdout.trim();
  if (/\[rejected\]|failed to push some refs/.test(text)) return 'the remote has commits this branch does not — pull first';
  if (/would be overwritten by (merge|checkout)/.test(text)) return 'uncommitted changes would be overwritten — commit or stash them first';
  if (/Authentication failed|could not read Username|Permission denied \(publickey\)/i.test(text)) {
    return 'git could not sign in to the remote — check your credentials';
  }
  if (/Could not resolve host/i.test(text)) return 'the remote could not be reached — check your connection';
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const line = lines.find((l) => /^(fatal|error):/.test(l)) ?? lines[0];
  return line ? line.replace(/^(fatal|error):\s*/, '') : fallback;
}

// ---- structured changes -----------------------------------------------------

/** Per-file patch cap — the GUI shows a "truncated" note past this. */
const PATCH_CAP = 200_000;
export interface ChangedFile {
  path: string;
  /** Rename/copy source — present only when `status` is renamed/copied. */
  oldPath?: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'copied';
  adds: number;
  dels: number;
  binary: boolean;
  /** True when `path`'s extension is one the raw-bytes route (`/files?raw=1`) will serve as an
   *  `<img>` (#365) — lets the diff pane preview it inline instead of the "Binary file" note,
   *  even for extensions (SVG) git itself doesn't flag `binary`. Present only when true. */
  image?: boolean;
  patch: string;
}

export interface ChangesPayload {
  files: ChangedFile[];
  stat: { adds: number; dels: number; files: number };
  /** Present when a run worktree was repointed away from the task branch (#591). In that case the
   *  payload is intentionally limited to uncommitted changes instead of attributing the
   *  checked-out branch's history to this task. */
  repointedHead?: RepointedHead;
  /** The commit the diff is measured against, resolved to a sha so the old side of an image can
   *  be fetched by it (`/files?raw=1&rev=`). Absent when the anchor does not resolve. */
  baseSha?: string;
  /** The task's worktree was reclaimed: the kept branch these committed changes were read from. */
  fromBranch?: string;
}

export type ChangesResult = { ok: true; changes: ChangesPayload } | { ok: false; error: string };

interface NumstatEntry {
  adds: number;
  dels: number;
  binary: boolean;
  path: string;
  oldPath?: string;
}

/** Parse `git diff --numstat -z -M`: `adds TAB dels TAB path NUL`, or for a
 *  rename/copy `adds TAB dels TAB NUL old NUL new NUL`. Binary files report
 *  `-` for both counters. Exported for tests. */
export function parseNumstatZ(out: string): NumstatEntry[] {
  const tokens = out.split('\0');
  const entries: NumstatEntry[] = [];
  let i = 0;
  while (i < tokens.length) {
    const head = tokens[i] ?? '';
    if (!head) {
      i += 1;
      continue;
    }
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(head);
    if (!m) {
      i += 1;
      continue;
    }
    const binary = m[1] === '-';
    const adds = binary ? 0 : Number(m[1]);
    const dels = m[2] === '-' ? 0 : Number(m[2]);
    if (m[3]) {
      entries.push({ adds, dels, binary, path: m[3] });
      i += 1;
    } else {
      entries.push({ adds, dels, binary, oldPath: tokens[i + 1] ?? '', path: tokens[i + 2] ?? '' });
      i += 3;
    }
  }
  return entries;
}

interface NameStatusEntry {
  status: string;
  path: string;
  oldPath?: string;
}

/** Parse `git diff --name-status -z -M`: `X NUL path NUL`, renames/copies
 *  `Rnnn NUL old NUL new NUL`. Exported for tests. */
export function parseNameStatusZ(out: string): NameStatusEntry[] {
  const tokens = out.split('\0');
  const entries: NameStatusEntry[] = [];
  let i = 0;
  while (i < tokens.length) {
    const status = tokens[i] ?? '';
    if (!status) {
      i += 1;
      continue;
    }
    if (/^[RC]/.test(status)) {
      entries.push({ status, oldPath: tokens[i + 1] ?? '', path: tokens[i + 2] ?? '' });
      i += 3;
    } else {
      entries.push({ status, path: tokens[i + 1] ?? '' });
      i += 2;
    }
  }
  return entries;
}

/** Split one `git diff --patch` blob into per-file sections, in git's file
 *  order (the same order `--numstat`/`--name-status` use). Exported for tests. */
export function splitPatch(patch: string): string[] {
  if (!patch.trim()) return [];
  const starts: number[] = [];
  const re = /^diff --git /gm;
  for (let m = re.exec(patch); m; m = re.exec(patch)) starts.push(m.index);
  return starts.map((start, idx) => patch.slice(start, starts[idx + 1] ?? patch.length));
}

/** Undo git's C-style path quoting (`core.quotePath`): git wraps paths with
 *  special bytes in double-quotes and escapes `\`, `"`, `\t`, `\n`, `\r`, `\f`
 *  plus octal `\NNN` byte escapes. Unquoted input (the common ASCII case, and
 *  anything containing only a space) is returned verbatim. Octal escapes are
 *  decoded per byte, which is lossy for multibyte UTF-8 names — those rare
 *  paths simply miss the map and fall back to positional matching below. */
function unquoteGitPath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"')) return raw;
  const inner = raw.slice(1, -1);
  return inner.replace(/\\([\\"tnrf])|\\([0-7]{3})/g, (_m, esc: string | undefined, oct: string | undefined) => {
    if (oct) return String.fromCharCode(parseInt(oct, 8));
    switch (esc) {
      case 't':
        return '\t';
      case 'n':
        return '\n';
      case 'r':
        return '\r';
      case 'f':
        return '\f';
      default:
        return esc ?? '';
    }
  });
}

/** The new-side ("b/") path a single `git diff` section describes, or null when
 *  it can't be resolved. Renames/copies report their target; a deletion reports
 *  its removed ("a/") path — the exact path `git diff --name-status` lists for
 *  the same entry, so the two associate by path. The `---`/`+++` lines carry one
 *  path each (never ambiguous, even with spaces); only binary/mode-only/submodule
 *  sections, which lack them, fall back to the `diff --git` header. */
function sectionPath(section: string): string | null {
  const renameTo = section.match(/^rename to (.+)$/m) ?? section.match(/^copy to (.+)$/m);
  if (renameTo) return unquoteGitPath(renameTo[1] ?? '');
  const plus = section.match(/^\+\+\+ (.+)$/m);
  if (plus && plus[1] !== '/dev/null') return stripSidePrefix(unquoteGitPath(plus[1] ?? ''));
  const minus = section.match(/^--- (.+)$/m);
  if (minus && minus[1] !== '/dev/null') return stripSidePrefix(unquoteGitPath(minus[1] ?? ''));
  const nl = section.indexOf('\n');
  const header = nl < 0 ? section : section.slice(0, nl);
  const quoted = header.match(/^diff --git (?:"a\/.*"|a\/\S+) (?:"b\/(.*)"|b\/(\S+))$/);
  if (quoted) return unquoteGitPath(quoted[1] != null ? `"${quoted[1]}"` : (quoted[2] ?? ''));
  return null;
}

/** Strip the single leading `a/` or `b/` diff prefix (a real path segment named
 *  `a`/`b` keeps its later segments — only the first prefix is removed). */
function stripSidePrefix(p: string): string {
  return p.replace(/^[ab]\//, '');
}

/** Map each `git diff --patch` section to the file path it describes, so a file's
 *  patch is looked up by path rather than by position. This is robust to the two
 *  listings (`--name-status` and `--patch`) disagreeing on file count — the case
 *  where positional matching used to blank *every* file's patch. Exported for tests. */
export function patchByPath(sections: string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const section of sections) {
    const path = sectionPath(section);
    if (path != null && !map.has(path)) map.set(path, section);
  }
  return map;
}

function statusWord(letter: string): ChangedFile['status'] {
  switch (letter[0]) {
    case 'A':
      return 'added';
    case 'D':
      return 'deleted';
    case 'R':
      return 'renamed';
    case 'C':
      return 'copied';
    default:
      // M, T (typechange), U — the GUI treats them all as "modified".
      return 'modified';
  }
}

/**
 * Structured "what changed here" for a directory vs its base branch:
 * committed + uncommitted + untracked (via `add -N`), anchored by the shared
 * `resolveTaskDiffBase` rule (`src/git-diff-base.ts`) — the merge-base against
 * the freshest base ref, so the diff stays *this task's* changes even after the
 * base moves on, and the branch's state at `runStartedAt` when the agent
 * repointed the worktree onto another branch (#591, #751).
 * `worktreeShortstat` resolves through the same helper; the text-blob `/diff`
 * endpoint (`worktreeDiff`) deliberately does not — see its own note.
 */
export async function collectChanges(
  dir: string,
  baseBranch: string,
  opts: {
    patchCap?: number;
    intentToAdd?: boolean;
    taskBranch?: string;
    runStartedAt?: string;
    /** Leave cezar's own `.ai/cezar/` out — an in-place task's Changes show what would land. */
    excludeCezarData?: boolean;
  } = {},
): Promise<ChangesResult> {
  if (!isSafeGitRef(baseBranch)) return { ok: false, error: 'refusing option-like base ref' };
  const patchCap = opts.patchCap ?? PATCH_CAP;
  // `git add -N .` (intent-to-add) makes untracked files appear in the diff, but it MUTATES the
  // index — fine in a task worktree cezar owns, but forbidden on the user's real main tree (a
  // read-only GET must never stage files, #major-index-mutation). When `intentToAdd` is false we
  // build a SCRATCH index (GIT_INDEX_FILE) seeded from the real index + intent-to-add, so
  // untracked files still show WITHOUT touching the user's real index.
  let env: Record<string, string> | undefined;
  let scratchIndex: string | undefined;
  const harnessTree = opts.intentToAdd !== true && pinnedGitEnv(dir) !== undefined;
  try {
    if (harnessTree) {
      scratchIndex = await scratchIndexPath().catch(() => undefined);
      if (!scratchIndex) return { ok: false, error: 'could not create a scratch index in the temp directory' };
      env = { GIT_INDEX_FILE: scratchIndex };
      await seedScratchIndex(dir, scratchIndex);
      await git(dir, ['add', '-N', '.'], env);
    } else if (opts.intentToAdd === false) {
      scratchIndex = join(tmpdir(), `cez-scratch-index-${process.pid}-${scratchSeq++}`);
      env = { GIT_INDEX_FILE: scratchIndex };
      // Seed by copying the real index, not `read-tree HEAD`: the tree route zeroes every entry's
      // stat data, so the `update-index --refresh` below re-stats the whole worktree (~1s on a
      // repo this size) on an index this call discards. The copy keeps the warm stats and still
      // never writes the user's index (it lives in tmpdir). Without a HEAD — a copy would hide a
      // staged file from a fresh repo's first diff (#2686) — or with no index to copy, fall back
      // to `read-tree HEAD`, which leaves the scratch empty so `add -N` lists everything added.
      const headExists = (await git(dir, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).ok;
      if (!(headExists && await copyRealIndex(dir, scratchIndex))) {
        await git(dir, ['read-tree', 'HEAD'], env);
      }
      await git(dir, ['add', '-N', '.'], env);
    } else {
      await git(dir, ['add', '-N', '.']);
    }
    // Which ref anchors this task's diff — merge-base normally, the checked-out branch's
    // pre-run state when the agent repointed the worktree onto it (#591, #751). The rule is
    // shared with `worktreeShortstat`, and it runs WITH the scratch-index `env`: picking
    // between two repointed anchors compares them with `git diff --shortstat`, and `git diff`
    // refreshes and rewrites the index it reads. On the user's real main tree that would be a
    // read-only GET writing their index, and it would measure against a different index than
    // the listing below. The ref lookups themselves ignore `GIT_INDEX_FILE`.
    const { base, repointedHead } = await resolveTaskDiffBase(
      (args) => git(dir, args, env),
      baseBranch,
      {
        taskBranch: opts.taskBranch,
        runStartedAt: opts.runStartedAt,
      },
    );

    // Three independent read-only listings, run concurrently. `GIT_OPTIONAL_LOCKS=0` keeps them
    // from racing each other for `index.lock` over the opportunistic stat refresh `git diff` writes,
    // so that refresh is written once here instead — else every poll re-reads each stat-dirty file.
    await git(dir, ['update-index', '-q', '--refresh'], env);
    const readEnv = { ...env, GIT_OPTIONAL_LOCKS: '0' };
    const scope = opts.excludeCezarData ? ['--', '.', CEZAR_DATA_EXCLUDE] : [];
    // Before the first commit there is no anchor to diff against (`git diff <base>` exits 128).
    // The scratch index seeded with intent-to-add above IS the whole history, so diffing it
    // against the worktree lists every file as added instead of failing the route.
    const headExists = (await git(dir, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], readEnv)).ok;
    const anchor = headExists ? [base] : [];
    const [nameStatus, numstat, patchOut, baseRev] = await Promise.all([
      git(dir, ['diff', '--name-status', '-z', '-M', ...anchor, ...scope], readEnv),
      git(dir, ['diff', '--numstat', '-z', '-M', ...anchor, ...scope], readEnv),
      git(dir, ['diff', '--patch', '-M', '--no-color', ...anchor, ...scope], readEnv),
      git(dir, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`], readEnv),
    ]);
    for (const listing of [nameStatus, numstat, patchOut]) {
      if (!listing.ok) return { ok: false, error: gitReason(listing, 'git diff failed') };
    }
    const baseSha = baseRev.ok ? baseRev.stdout.trim() : '';

    return {
      ok: true,
      changes: {
        ...assemblePayload(nameStatus.stdout, numstat.stdout, patchOut.stdout, patchCap),
        ...(repointedHead ? { repointedHead } : {}),
        ...(isCommitSha(baseSha) ? { baseSha } : {}),
      },
    };
  } finally {
    if (scratchIndex && harnessTree) await disposeScratchIndexPath(scratchIndex);
    else if (scratchIndex) rmSync(scratchIndex, { force: true });
  }
}

/**
 * A reclaimed task's changes, read from its kept branch in the repository without a checkout
 * (spec 2026-11-19-worktree-disk-usage): what the branch committed since it left `baseBranch`.
 * Tree-to-tree, so it reads no index and writes nothing. Uncommitted work went with the tree.
 */
export async function collectBranchChanges(
  repoRoot: string,
  baseBranch: string,
  branch: string,
  patchCap = PATCH_CAP,
): Promise<ChangesResult> {
  if (!isSafeGitRef(baseBranch) || !isSafeGitRef(branch)) return { ok: false, error: 'refusing option-like ref' };
  const env = { GIT_OPTIONAL_LOCKS: '0' };
  const mergeBase = await git(repoRoot, ['merge-base', baseBranch, branch], env);
  const base = mergeBase.ok && mergeBase.stdout.trim() ? mergeBase.stdout.trim() : baseBranch;
  const [nameStatus, numstat, patchOut] = await Promise.all([
    git(repoRoot, ['diff', '--name-status', '-z', '-M', base, branch], env),
    git(repoRoot, ['diff', '--numstat', '-z', '-M', base, branch], env),
    git(repoRoot, ['diff', '--patch', '-M', '--no-color', base, branch], env),
  ]);
  for (const listing of [nameStatus, numstat, patchOut]) {
    if (!listing.ok) return { ok: false, error: gitReason(listing, 'git diff failed') };
  }
  return {
    ok: true,
    changes: {
      ...assemblePayload(nameStatus.stdout, numstat.stdout, patchOut.stdout, patchCap),
      ...(isCommitSha(base) ? { baseSha: base } : {}),
      fromBranch: branch,
    },
  };
}

/** Copy the repository's real index to `dest` — false when there is none to copy (no index file
 *  yet, unreadable, or not a repository), so the caller falls back to `read-tree HEAD`. */
async function copyRealIndex(dir: string, dest: string): Promise<boolean> {
  const gitPath = (await git(dir, ['rev-parse', '--git-path', 'index'])).stdout.trim();
  if (!gitPath) return false;
  try {
    copyFileSync(resolve(dir, gitPath), dest);
    return true;
  } catch {
    return false;
  }
}

/** Monotonic suffix for scratch index files, so concurrent /api/repo/changes calls never share
 *  one (each is cleaned up in the finally above). */
let scratchSeq = 0;

/** The three raw `git diff` listings (name-status, numstat, patch) → the `{files, stat}`
 *  payload. Shared by the working-tree diff above and the commit diff below. Each file's
 *  patch is matched by path (`patchByPath`), so a mismatch between the name-status and
 *  patch file counts — a typechange, submodule, or any entry that emits no `diff --git`
 *  block — drops at most that one file's patch instead of blanking every file's. Positional
 *  matching remains the fallback for a section whose path can't be parsed, but only when the
 *  counts agree (the same condition the old all-or-nothing guard required). Exported for tests. */
export function assemblePayload(
  nameStatusOut: string,
  numstatOut: string,
  patchOut: string,
  patchCap: number,
): ChangesPayload {
  const statuses = parseNameStatusZ(nameStatusOut);
  const counts = parseNumstatZ(numstatOut);
  const patches = splitPatch(patchOut);
  const countByPath = new Map(counts.map((entry) => [entry.path, entry]));
  const patchesByPath = patchByPath(patches);
  const alignable = patches.length === statuses.length;

  const files: ChangedFile[] = statuses.map((entry, idx) => {
    const count = countByPath.get(entry.path);
    let patch = patchesByPath.get(entry.path) ?? (alignable ? (patches[idx] ?? '') : '');
    if (patch.length > patchCap) patch = `${patch.slice(0, patchCap)}\n… (patch truncated)`;
    return {
      path: entry.path,
      ...(entry.oldPath ? { oldPath: entry.oldPath } : {}),
      status: statusWord(entry.status),
      adds: count?.adds ?? 0,
      dels: count?.dels ?? 0,
      binary: count?.binary ?? false,
      ...(imageMimeType(entry.path) ? { image: true } : {}),
      patch,
    };
  });

  return {
    files,
    stat: {
      adds: files.reduce((sum, f) => sum + f.adds, 0),
      dels: files.reduce((sum, f) => sum + f.dels, 0),
      files: files.length,
    },
  };
}

// ---- run commit log ---------------------------------------------------------

export interface RunCommit {
  sha: string;
  subject: string;
  author: string;
  /** Relative time ("3 hours ago"), git's `%cr`. */
  when: string;
}

export type RunCommitsResult = { ok: true; commits: RunCommit[] } | { ok: false; error: string };

/**
 * The commits reachable from the worktree's current HEAD after its base, newest first. A review
 * task may deliberately repoint HEAD to the reviewed branch, so this list retains that useful
 * history even though `collectChanges` narrows its payload to uncommitted work in that case.
 * Empty (not an error) when the branch has no commits past base.
 */
export async function collectRunCommits(dir: string, baseBranch: string, head = 'HEAD'): Promise<RunCommitsResult> {
  if (!isSafeGitRef(baseBranch) || !isSafeGitRef(head)) return { ok: false, error: 'refusing option-like base ref' };
  const mergeBase = await git(dir, ['merge-base', baseBranch, head]);
  const base = mergeBase.ok && mergeBase.stdout.trim() ? mergeBase.stdout.trim() : baseBranch;
  const log = await git(dir, ['log', '--pretty=format:%H%x1f%s%x1f%an%x1f%cr', `${base}..${head}`]);
  if (!log.ok) return { ok: false, error: gitReason(log, 'git log failed') };
  const commits = log.stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha = '', subject = '', author = '', when = ''] = line.split('\x1f');
      return { sha, subject, author, when };
    });
  return { ok: true, commits };
}

// ---- commit diffs -----------------------------------------------------------

/** `GET /api/repo/commit/:sha?structured=1` — one commit's metadata plus the same
 *  structured `{files, stat}` shape the working-tree routes serve (R5 Step 1.7). The
 *  legacy text-blob answer of that route is a protected surface and stays untouched. */
export interface CommitPayload {
  sha: string;
  subject: string;
  author: string;
  /** Relative time ("3 hours ago") — same `%cr` format the /api/repo log uses. */
  when: string;
  files: ChangedFile[];
  stat: { adds: number; dels: number; files: number };
}

export type CommitChangesResult = { ok: true; commit: CommitPayload } | { ok: false; error: string };

/**
 * Structured diff of ONE commit vs its first parent (`--root` covers the initial commit).
 * A merge commit honestly answers zero files — `git diff-tree` shows no diff for merges
 * without `-m`/`-c`, and inventing one side's diff would misattribute the changes.
 * Unknown/invalid shas degrade to `{ ok:false, error }` for the route's 409.
 */
export async function collectCommitChanges(
  dir: string,
  sha: string,
  patchCap = PATCH_CAP,
): Promise<CommitChangesResult> {
  if (!/^[0-9a-f]{4,40}$/i.test(sha)) return { ok: false, error: `not a commit hash: ${sha}` };

  const meta = await git(dir, ['show', '-s', '--format=%H%x1f%s%x1f%an%x1f%cr', `${sha}^{commit}`]);
  if (!meta.ok) return { ok: false, error: gitReason(meta, `unknown commit: ${sha}`) };
  const [fullSha = '', subject = '', author = '', when = ''] = meta.stdout.trim().split('\x1f');

  const common = ['diff-tree', '--no-commit-id', '--root', '-r', '-M'];
  const nameStatus = await git(dir, [...common, '--name-status', '-z', fullSha]);
  if (!nameStatus.ok) return { ok: false, error: gitReason(nameStatus, 'git diff-tree failed') };
  const numstat = await git(dir, [...common, '--numstat', '-z', fullSha]);
  if (!numstat.ok) return { ok: false, error: gitReason(numstat, 'git diff-tree failed') };
  const patchOut = await git(dir, [...common, '--patch', '--no-color', fullSha]);
  if (!patchOut.ok) return { ok: false, error: gitReason(patchOut, 'git diff-tree failed') };

  const payload = assemblePayload(nameStatus.stdout, numstat.stdout, patchOut.stdout, patchCap);
  return { ok: true, commit: { sha: fullSha, subject, author, when, ...payload } };
}

// ---- repository path index ----------------------------------------------------

/**
 * Max paths `GET /repo/tree` will return. This repository is ~1,900 paths, so the cap is ~10×
 * headroom; past it the answer is `truncated: true` and the Files tab says so, because presenting
 * a partial repository as the whole one is the one failure mode a flat index has.
 */
export const REPO_TREE_CAP = 20_000;

/**
 * Hard byte bound on the captured `git ls-files` output — the cap for unusually long paths, which
 * the entry count alone cannot bound. Deliberately well under `git()`'s 32 MB `maxBuffer`, so the
 * limit that fires is this explicit one with its own message rather than an opaque subprocess
 * failure. Exceeding it is a failure, NEVER a partial successful tree.
 */
export const REPO_TREE_BYTES_CAP = 8 * 1024 * 1024;

export type RepoPathsResult =
  | { ok: true; paths: string[]; truncated: boolean }
  | { ok: false; error: string };

/**
 * The project repository's own path index, for `GET /repo/tree` (spec
 * `.ai/specs/2026-10-05-repo-file-browser.md`, #1279): tracked files plus untracked-but-not-ignored
 * ones, sorted, capped.
 *
 * `git ls-files` rather than a filesystem walk: one bounded subprocess instead of a recursive
 * descent, and it respects `.gitignore` for free — a walk of a monorepo spends its whole budget
 * inside `node_modules` before reaching any source. The set it returns is also what makes the
 * content route safe to point at the user's REAL checkout: `readWorktreePath` knows nothing about
 * `.gitignore`, so membership in this index is the only thing standing between
 * `GET /repo/files?path=.env` and the file.
 *
 * `-z` because a path may contain anything but NUL (git would otherwise quote it and we would be
 * un-quoting git's C escapes by hand). Never throws — `{ ok: false, error }` with git's own first
 * stderr line, which the route turns into a 409.
 */
export async function listRepoPaths(
  root: string,
  cap = REPO_TREE_CAP,
  bytesCap = REPO_TREE_BYTES_CAP,
): Promise<RepoPathsResult> {
  const res = await git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  if (!res.ok) return { ok: false, error: gitReason(res, 'git ls-files failed') };
  // Byte-length, not `.length`: the cap bounds the WIRE, and a UTF-8 path costs more bytes than
  // it has JS code units.
  const bytes = Buffer.byteLength(res.stdout, 'utf8');
  if (bytes > bytesCap) {
    return {
      ok: false,
      error: `repository path index is too large to serve (${bytes} bytes, cap ${bytesCap})`,
    };
  }
  // `-z` terminates every entry, so the split leaves one trailing empty string; an empty repo
  // produces nothing at all. Filtering empties covers both without a special case.
  const all = res.stdout.split('\0').filter((p) => p !== '');
  // Code-unit order, NOT `localeCompare`: the ordering is part of the wire contract, and a
  // locale-sensitive collation would make it depend on the server's environment.
  all.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { ok: true, paths: all.slice(0, cap), truncated: all.length > cap };
}

/**
 * The Q5 guard for `GET /repo/files`: is `relPath` one of the paths the repository index lists?
 *
 * Derived from `listRepoPaths` with the ENTRY cap lifted on purpose. `REPO_TREE_CAP` exists to
 * bound a *response*; applying it here would make a tracked file past the 20,000th path
 * unreadable — a cap on what the viewer may open, which nobody asked for. The byte cap still
 * bounds the subprocess, so this stays bounded.
 *
 * Answers the membership question only. Traversal, `.git` and symlink refusals remain
 * `readWorktreePath`'s job, and both guards run.
 */
export async function repoIndexContains(
  root: string,
  relPath: string,
): Promise<{ ok: true; indexed: boolean } | { ok: false; error: string }> {
  const index = await listRepoPaths(root, Number.MAX_SAFE_INTEGER);
  if (!index.ok) return index;
  return { ok: true, indexed: new Set(index.paths).has(relPath) };
}

// ---- worktree file browsing ---------------------------------------------------

/** Max file content served to the Files tab — past this the GUI shows an
 *  honest "too large" state instead of the bytes. */
export const FILE_CONTENT_CAP = 512_000;

export interface DirEntry {
  name: string;
  type: 'dir' | 'file';
  size?: number;
}

export type FilesResult =
  | { kind: 'dir'; path: string; entries: DirEntry[] }
  | { kind: 'file'; path: string; size: number; binary: boolean; tooLarge: boolean; content?: string }
  | { kind: 'invalid'; error: string }
  | { kind: 'missing'; error: string };

/**
 * Extensions the Files tab renders inline as `<img>` — the only kinds the
 * `/files?raw=1` mode will ever serve as bytes (anything else stays JSON, so a
 * worktree HTML file can never become a same-origin document). SVG is included:
 * inert inside `<img>`, and the raw response carries a no-script CSP for the
 * "opened the URL directly" case. Keep in sync with IMAGE_EXTENSIONS in
 * web/app/src/routes/task-git/file-preview.tsx.
 */
const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
};

/** The image MIME type for a path, or null when it is not an image we serve raw. */
export function imageMimeType(path: string): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  return IMAGE_MIME[name.slice(dot + 1).toLowerCase()] ?? null;
}

/** A full sha-1 or sha-256 object name — never a ref, a range or an option. */
export function isCommitSha(value: string): boolean {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
}

export type ImageAtRevResult =
  | { kind: 'ok'; bytes: Buffer; mime: string }
  | { kind: 'refused'; error: string };

/**
 * An image's bytes as committed at `rev` — the old side of a deleted or modified image in the
 * Changes tab. Same allowlist and cap as the worktree raw route (`imageMimeType`,
 * `FILE_CONTENT_CAP`); the size is asked first so an oversized blob is never read.
 */
export async function readImageAtRev(dir: string, rev: string, path: string): Promise<ImageAtRevResult> {
  if (!isCommitSha(rev)) return { kind: 'refused', error: `invalid rev: ${rev}` };
  const segments = path.split('/');
  if (!path || path.startsWith('/') || path.includes('\0') || segments.some((s) => s === '.' || s === '..' || s === '.git' || s === '')) {
    return { kind: 'refused', error: `invalid path: ${path}` };
  }
  const mime = imageMimeType(path);
  if (mime === null) return { kind: 'refused', error: `raw serving is limited to images: ${path}` };
  const object = `${rev}:${path}`;
  const size = await git(dir, ['cat-file', '-s', object]);
  if (!size.ok) return { kind: 'refused', error: `not found at ${rev.slice(0, 8)}: ${path}` };
  const bytes = Number(size.stdout.trim());
  if (!(bytes <= FILE_CONTENT_CAP)) {
    return { kind: 'refused', error: `file too large to serve raw (${bytes} bytes): ${path}` };
  }
  return new Promise((resolvePromise) => {
    execFile(
      'git', ['cat-file', 'blob', object],
      { cwd: dir, encoding: 'buffer', maxBuffer: FILE_CONTENT_CAP + 1, env: stripInheritedEndpointEnv() },
      (err, stdout) => {
        resolvePromise(err ? { kind: 'refused', error: `not found at ${rev.slice(0, 8)}: ${path}` } : { kind: 'ok', bytes: stdout, mime });
      },
    );
  });
}

/**
 * Extensions the "open in the OS default app" route (#365) will hand to the OS launcher —
 * deliberately NOT `imageMimeType`'s list, even though it is otherwise the same set minus one.
 *
 * `IMAGE_MIME` earns its SVG entry from two mitigations that belong to the HTTP response:
 * the bytes land inside an `<img>` (inert), and the raw route attaches a no-script CSP. The OS
 * launcher has neither — it just asks the OS to open the file, and the default handler for
 * `.svg` is usually a browser, which runs `<script>` inside it from a `file://` origin. A repo
 * can force an SVG down the preview branch on demand (`*.svg binary` in its own `.gitattributes`
 * makes numstat report it binary ⇒ `shouldPreviewImage`), so this is reachable, not theoretical.
 *
 * Raster only: pixels, no document. Sharing the list with the raw route would silently inherit
 * a decision that was justified by a CSP this path never applies.
 */
const OS_OPENABLE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif']);

/** True when `path` is an image safe to hand to the OS's default handler — see OS_OPENABLE_EXT. */
export function isOsOpenableImage(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return false;
  return OS_OPENABLE_EXT.has(name.slice(dot + 1).toLowerCase());
}

/** True when the first 8 KB contain a NUL byte — good enough for a viewer flag. */
async function sniffBinary(handle: FileHandle, size: number): Promise<boolean> {
  const len = Math.min(size, 8192);
  if (len === 0) return false;
  const buf = Buffer.alloc(len);
  await handle.read(buf, 0, len, 0);
  return buf.includes(0);
}

async function listWorktreeDir(dirPath: string, display: string): Promise<FilesResult> {
  let dirents;
  try {
    dirents = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return { kind: 'missing', error: `no such file or directory in the worktree: ${display || '/'}` };
  }
  const entries = (await mapWithConcurrency(dirents, FILESYSTEM_LISTING_CONCURRENCY, async (d): Promise<DirEntry | null> => {
    if (d.name === '.git') return null;
    if (d.isDirectory()) {
      return { name: d.name, type: 'dir' };
    } else if (d.isFile()) {
      const size = await stat(join(dirPath, d.name))
        .then((s) => s.size)
        .catch(() => undefined);
      return { name: d.name, type: 'file', ...(size !== undefined ? { size } : {}) };
    }
    // Symlinks, sockets, … deliberately omitted from the listing.
    return null;
  })).filter((entry): entry is DirEntry => entry !== null);
  entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
  return { kind: 'dir', path: display, entries };
}

/**
 * Directory listing or file content from inside `root`, traversal-safe:
 * anything resolving outside the root (dot-segments, absolute paths, NUL) is
 * rejected — same "not a file we serve" stance as `isSafeAssetFilename` in
 * src/server/static-ui.ts. `.git` and symlinks are off-limits too.
 */
export async function readWorktreePath(
  root: string,
  relPath: string,
  contentCap = FILE_CONTENT_CAP,
): Promise<FilesResult> {
  if (relPath.includes('\0')) return { kind: 'invalid', error: 'invalid path' };
  const rootAbs = resolve(root);
  const target = resolve(rootAbs, relPath);
  if (target !== rootAbs && !target.startsWith(rootAbs + sep)) {
    return { kind: 'invalid', error: `path escapes the worktree: ${relPath}` };
  }
  const gitDir = join(rootAbs, '.git');
  if (target === gitDir || target.startsWith(gitDir + sep)) {
    return { kind: 'invalid', error: '.git internals are not browsable' };
  }
  const display = target === rootAbs ? '' : target.slice(rootAbs.length + 1).split(sep).join('/');

  const checkContained = async (): Promise<{ ok: true; realTarget: string } | { ok: false; result: FilesResult }> => {
    // Intermediate symlinked DIRECTORIES: `resolve()` never follows links and `O_NOFOLLOW`
    // only guards the final component, so a path through a symlinked dir (e.g. `link/secret.txt`
    // where `link -> /etc`) would otherwise be served. Resolve the whole chain and re-check
    // containment against the real root (#blocker-symlink-traversal).
    let realTarget: string;
    let realRoot: string;
    try {
      realTarget = await realpath(target);
      realRoot = await realpath(rootAbs);
    } catch {
      return { ok: false, result: { kind: 'missing', error: `no such file or directory in the worktree: ${relPath || '/'}` } };
    }
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
      return { ok: false, result: { kind: 'invalid', error: `path escapes the worktree: ${relPath}` } };
    }
    return { ok: true, realTarget };
  };

  // Open first with O_NOFOLLOW so there is no check-then-use race on `target`.
  let handle: FileHandle;
  try {
    handle = await open(target, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ELOOP') {
      return { kind: 'invalid', error: `symlinks are not served: ${display}` };
    }
    if (code === 'EISDIR' || code === 'EPERM') {
      // On Windows, opening a directory fails with EISDIR/EPERM instead of returning a handle.
      const contained = await checkContained();
      if (!contained.ok) return contained.result;
      return listWorktreeDir(contained.realTarget, display);
    }
    return { kind: 'missing', error: `no such file or directory in the worktree: ${relPath || '/'}` };
  }

  try {
    const opened = await handle.stat();
    const contained = await checkContained();
    if (!contained.ok) return contained.result;
    if (opened.isDirectory()) {
      return listWorktreeDir(contained.realTarget, display);
    }
    if (!opened.isFile()) return { kind: 'invalid', error: `not a regular file: ${display}` };
    const binary = await sniffBinary(handle, opened.size).catch(() => true);
    const tooLarge = opened.size > contentCap;
    if (binary || tooLarge) {
      return { kind: 'file', path: display, size: opened.size, binary, tooLarge };
    }
    const content = await handle.readFile('utf8');
    return { kind: 'file', path: display, size: opened.size, binary: false, tooLarge: false, content };
  } finally {
    await handle.close();
  }
}

// ---- branches -------------------------------------------------------------

export type BranchResult =
  | { ok: true; branch: string; created: boolean }
  | { ok: false; error: string };

/**
 * Repo-view branch action (`POST /api/repo/branch`): switch to `name` when it
 * already exists locally, otherwise create it from `from` (or HEAD) and switch.
 * Name validation is delegated to `git check-ref-format --branch` — git's own
 * rules, not a reimplementation — behind an explicit dash-guard (#431).
 * Predictable failures (invalid name, unknown `from`, dirty-tree checkout
 * conflict) come back as `{ ok:false, error }`.
 */
export async function createOrSwitchBranch(
  dir: string,
  name: string,
  from?: string,
): Promise<BranchResult> {
  // Dash-guard (#431): `name` reaches `git checkout <name>` / `git checkout -b <name>` as a
  // positional operand, so it gets the same explicit guard as `from` below — check-ref-format
  // already rejects option-like names, and the point is not to rely on that alone.
  if (!isSafeGitRef(name)) return { ok: false, error: `invalid branch name: ${name}` };
  const check = await git(dir, ['check-ref-format', '--branch', name]);
  if (!check.ok) return { ok: false, error: `invalid branch name: ${name}` };

  const exists = await git(dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]);
  if (exists.ok) {
    // git refuses a branch another worktree holds; say where it is instead of a bare `fatal:`.
    const holder = (await branchesCheckedOutElsewhere(dir)).get(name);
    if (holder) {
      return {
        ok: false,
        error: `${name} is checked out in another worktree (${holder}) — open it there, or remove that worktree first`,
      };
    }
    // A deleted worktree's stale registration still blocks the checkout until pruned.
    await git(dir, ['worktree', 'prune']);
    const sw = await git(dir, ['checkout', name]);
    if (!sw.ok) return { ok: false, error: gitReason(sw, `git checkout ${name} failed`) };
    return { ok: true, branch: name, created: false };
  }

  if (from) {
    // Dash-guard (#431): `from` becomes a positional operand of `checkout -b`.
    if (!isSafeGitRef(from)) return { ok: false, error: `invalid start point: ${from}` };
    // `--quiet` keeps git silent on failure, so supply our own reason.
    const start = await git(dir, ['rev-parse', '--verify', '--quiet', `${from}^{commit}`]);
    if (!start.ok) return { ok: false, error: `unknown start point: ${from}` };
  }
  const create = await git(dir, from ? ['checkout', '-b', name, from] : ['checkout', '-b', name]);
  if (!create.ok) return { ok: false, error: gitReason(create, `git checkout -b ${name} failed`) };
  return { ok: true, branch: name, created: true };
}

// ---- commit & push ------------------------------------------------------------

export type CommitResult = { ok: true; sha: string } | { ok: false; error: string };

/** `git add -A && git commit -m <message>` in `dir`. A clean tree, a failing
 *  hook or missing identity all come back as `{ ok:false, error }`.
 *
 *  Refuses a worktree that is mid-merge or still carries conflict markers —
 *  same guard as the graph `git.commit` node's `commitAll` (git-worktree.ts),
 *  so a blind `git add -A` through this manual route cannot commit a
 *  half-resolved merge either (see the #471 incident behind `autosaveCommit`). */
export async function commitAll(dir: string, message: string): Promise<CommitResult> {
  const status = await git(dir, ['status', '--porcelain']);
  if (!status.ok) return { ok: false, error: gitReason(status, 'git status failed') };
  if (!status.stdout.trim()) {
    return { ok: false, error: 'nothing to commit — the working tree is clean' };
  }
  const unresolved = await unresolvedConflicts(dir, status.stdout);
  if (unresolved) return { ok: false, error: `refusing to commit: ${unresolved}` };
  const add = await git(dir, ['add', '-A']);
  if (!add.ok) return { ok: false, error: gitReason(add, 'git add failed') };
  const identityArgs = (await gitHasIdentity(dir)) ? [] : ['-c', 'user.name=cezar', '-c', 'user.email=cezar@local'];
  const commit = await git(dir, [...identityArgs, 'commit', '-m', message]);
  if (!commit.ok) return { ok: false, error: gitReason(commit, 'git commit failed') };
  const head = await git(dir, ['rev-parse', 'HEAD']);
  return { ok: true, sha: head.ok ? head.stdout.trim() : '' };
}

export type GitStatusResult =
  | {
      ok: true
      uncommitted: number
      unpushed: number | null
      behind: number | null
      ahead: number | null
      baseRemote?: string
      baseTracked?: boolean
    }
  | { ok: false; error: string };

/** What has not left the worktree yet: the files `commitAll` would commit, and the commits the
 *  upstream has not seen (`null` with no upstream — the branch was never pushed). Plus how the
 *  branch stands against the task's base: commits the base has that it lacks (`behind`) and the
 *  commits it would propose (`ahead`), both `null` when the base cannot be resolved. Read-only,
 *  and offline on purpose: the base is read from the remote-tracking ref as last fetched, never
 *  fetched here — this is polled. */
export async function worktreeGitStatus(dir: string, baseBranch?: string): Promise<GitStatusResult> {
  const status = await git(dir, ['status', '--porcelain', '-z']);
  if (!status.ok) return { ok: false, error: gitReason(status, 'git status failed') };
  // `-z` ends every entry with NUL, and a rename or copy — in EITHER column of the `XY` code (a
  // worktree-side rename shows in Y once the tree has intent-to-add entries) — carries its old
  // path as one extra NUL field that is not an entry of its own.
  const entries = status.stdout.split('\0').filter(Boolean);
  let uncommitted = 0;
  for (let i = 0; i < entries.length; i++) {
    uncommitted++;
    if (/^(?:[RC].|.[RC])/.test(entries[i] as string)) i++;
  }
  const { behind, ahead, baseRemote, baseTracked } = await baseDivergence(dir, baseBranch);
  const based = baseRemote ? { baseRemote, baseTracked: baseTracked === true } : {};
  const upstream = await git(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (!upstream.ok) return { ok: true, uncommitted, unpushed: null, behind, ahead, ...based };
  const count = await git(dir, ['rev-list', '--count', '@{u}..HEAD']);
  const unpushed = count.ok ? Number.parseInt(count.stdout.trim(), 10) : Number.NaN;
  return { ok: true, uncommitted, unpushed: Number.isFinite(unpushed) ? unpushed : null, behind, ahead, ...based };
}

/** How the worktree's HEAD stands against the task's base branch: commits the base has that HEAD
 *  lacks (`behind`) and commits HEAD has that the base lacks (`ahead` — what a PR would propose).
 *  The freshest base ref first (`<base remote>/<base>`, then the local `<base>`; agents fetch, they
 *  never pull — the same reasoning as `resolveTaskDiffBase`). The base remote is the PR target
 *  (`git-remotes.ts`, #1383), or the remote a recorded `upstream/main` names. Both `null` when there
 *  is no named base: none recorded, a raw sha (a detached-HEAD fork point has no "latest" to be
 *  behind), or a ref this repo lacks. */
export async function baseDivergence(
  dir: string,
  baseBranch: string | undefined,
  tip = 'HEAD',
): Promise<{ behind: number | null; ahead: number | null; baseRemote?: string; baseTracked?: boolean }> {
  const unknown = { behind: null, ahead: null };
  if (!baseBranch || !isSafeGitRef(baseBranch) || /^[0-9a-f]{7,40}$/i.test(baseBranch)) return unknown;
  const remotes = await resolveTaskRemotes((args) => git(dir, args));
  const split = splitRemoteRef(baseBranch, remotes.names);
  const remote = split.remote ?? remotes.base;
  for (const ref of remote ? [`${remote}/${split.branch}`, split.branch] : [split.branch]) {
    const exists = await git(dir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    if (!exists.ok) continue;
    // `--left-right` over `HEAD...ref` prints "<only in HEAD>\t<only in ref>".
    const count = await git(dir, ['rev-list', '--left-right', '--count', `${tip}...${ref}`]);
    if (!count.ok) return unknown;
    const [ahead, behind] = count.stdout.trim().split(/\s+/).map((n) => Number.parseInt(n, 10));
    const counted = {
      behind: Number.isFinite(behind) ? (behind as number) : null,
      ahead: Number.isFinite(ahead) ? (ahead as number) : null,
    };
    if (!remote || ref === split.branch) return counted;
    // The remote whose ref was counted: a land must push there, or `ahead` never reaches 0. Whether
    // the local base tracks it too: `landInPlace` pushes to that upstream, never anywhere else.
    const tracked = await git(dir, ['config', '--get', `branch.${split.branch}.remote`]);
    return { ...counted, baseRemote: remote, baseTracked: tracked.ok && tracked.stdout.trim() === remote };
  }
  return unknown;
}

/** `--force-with-lease` pinned to the remote tip this branch once HELD (found in its own reflog),
 *  for a push the remote refused as non-fast-forward because the branch was rebased (#1758).
 *  null when the remote tip was never ours — someone else's commit — or the branch is the remote's
 *  default or the task's base, which is never rewritten without the user typing it. */
export async function rewriteLeaseArg(
  dir: string,
  remote: string,
  branch: string,
  baseBranches: readonly (string | undefined)[] = [],
): Promise<string | null> {
  // The task's own base counts too: a `develop`/`trunk` default with no `<remote>/HEAD` is otherwise unrecognised.
  const bases = baseBranches.flatMap((b) => (b ? [b, b.startsWith(`${remote}/`) ? b.slice(remote.length + 1) : b] : []));
  if (branch === 'main' || branch === 'master' || bases.includes(branch)) return null;
  const remoteHead = await git(dir, ['symbolic-ref', '-q', '--short', `refs/remotes/${remote}/HEAD`]);
  if (remoteHead.stdout.trim() === `${remote}/${branch}`) return null;
  const tip = await git(dir, ['rev-parse', '--verify', '-q', `refs/remotes/${remote}/${branch}`]);
  if (!tip.ok) return null;
  const sha = tip.stdout.trim();
  const log = await git(dir, ['reflog', 'show', '--format=%H', `refs/heads/${branch}`]);
  return log.ok && log.stdout.split('\n').includes(sha) ? `--force-with-lease=${branch}:${sha}` : null;
}

export type PushResult =
  | { ok: true; branch: string; remote: string; upstreamSet: boolean }
  | { ok: false; error: string };

/** Push the current branch, setting upstream when it has none. No remote,
 *  detached HEAD and rejected pushes all degrade to `{ ok:false, error }`. */
export async function pushCurrentBranch(
  dir: string,
  opts: { leaseRewrites?: boolean; baseBranch?: string; reviewed?: { branch: string; sha: string } } = {},
): Promise<PushResult> {
  const branchRes = await git(dir, opts.reviewed ? ['symbolic-ref', 'HEAD'] : ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (!branchRes.ok) return { ok: false, error: gitReason(branchRes, 'not a git repository') };
  const checkedOut = branchRes.stdout.trim();
  const branch = opts.reviewed?.branch ?? checkedOut;
  if (!branch || branch === 'HEAD') {
    return { ok: false, error: 'detached HEAD — check out a branch before pushing' };
  }
  if (opts.reviewed && checkedOut !== `refs/heads/${branch}`) return { ok: false, error: 'the reviewed task branch is no longer checked out' };
  const remotesRes = await git(dir, ['remote']);
  const remotes = remotesRes.stdout.split('\n').map((r) => r.trim()).filter(Boolean);
  if (remotes.length === 0) {
    return { ok: false, error: 'no remote configured — add one with `git remote add origin <url>`' };
  }
  const remote = (await resolveTaskRemotes((args) => git(dir, args))).push ?? (remotes[0] as string);
  const upstream = await git(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  const refspec = opts.reviewed ? `${opts.reviewed.sha}:refs/heads/${branch}` : branch;
  const args = opts.reviewed ? ['push', remote, refspec] : upstream.ok ? ['push'] : ['push', '-u', remote, branch];
  let push = await git(dir, args);
  // Only a task's own branch: the repo-root Push must keep refusing, it may be on the user's main.
  if (opts.leaseRewrites && !push.ok && /\[rejected\]|non-fast-forward/.test(push.stderr)) {
    const lease = await rewriteLeaseArg(dir, remote, branch, [opts.baseBranch]);
    if (lease) push = await git(dir, ['push', lease, ...(upstream.ok || opts.reviewed ? [] : ['-u']), remote, refspec]);
  }
  if (!push.ok) return { ok: false, error: syncFailureReason(push, 'git push failed') };
  const upstreamSet = !upstream.ok && (!opts.reviewed ||
    (await git(dir, ['branch', `--set-upstream-to=${remote}/${branch}`, branch])).ok);
  return { ok: true, branch, remote, upstreamSet };
}
