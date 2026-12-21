/**
 * The routine scripts store: `~/.cezar/scripts/<project>/<file>`, one local git repository that keeps
 * every change with who made it, and optionally pushes to a remote or a local folder. A `tests/`
 * folder may sit beside the project folders. A routine names its script as
 * `$CEZ_SCRIPTS_DIR/<project>/<file>`, so a reset, a switched branch or a reclaimed task worktree can
 * no longer remove the file it runs.
 *
 * Zero config: the folder and the repository are created on the first write. The git settings live
 * in the repository itself (`git remote`, `git config cezar.*`), never in a cezar config file.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  ROUTINE_SCRIPTS_ENV,
  routineScriptCommand,
  routineScriptPathSchema,
  routineScriptRefs,
  type AutomationPrepare,
  type RoutineScriptAuthor,
  type RoutineScriptCommit,
  type RoutineScriptCopy,
  type RoutineScriptGit,
  type RoutineScriptRef,
} from '@open-mercato/cezar-contract';
import { execFile } from '../core/process-launch.ts';
import { cezarHomeDir } from '../paths.ts';

export { ROUTINE_SCRIPTS_ENV, routineScriptCommand, routineScriptRefs };

/** A pin on a stored script; `~` never starts a repository-relative pin. */
export const STORE_PIN_PREFIX = '~scripts/';
const REMOTE = 'origin';
const FILE_CAP = 200_000;
const FETCH_EVERY_MS = 60_000;

export function scriptsDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(cezarHomeDir(env), 'scripts');
}

export function isStorePath(path: string): boolean {
  return routineScriptPathSchema.safeParse(path).success;
}

/** The stored file's bytes, or undefined when it is missing or the path is not a store path. */
export function readStoreFile(path: string): Buffer | undefined {
  if (!isStorePath(path)) return undefined;
  try {
    const file = join(scriptsDir(), path);
    return statSync(file).isFile() ? readFileSync(file) : undefined;
  } catch { return undefined; }
}

export const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

// ---- git -----------------------------------------------------------------------------------

interface GitResult { ok: boolean; stdout: string; stderr: string }

function git(args: string[], options: { cwd?: string; timeoutMs?: number } = {}): Promise<GitResult> {
  return new Promise((done) => {
    execFile('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], {
      cwd: options.cwd ?? scriptsDir(),
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: options.timeoutMs ?? 30_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo' },
    }, (error, stdout, stderr) => done({ ok: !error, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }));
  });
}

const firstLine = (text: string) => text.trim().split('\n').filter(Boolean).pop()?.slice(0, 300) ?? 'git failed';

/** One store write at a time in this process; git's own index lock guards another process. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

async function ensureRepo(): Promise<void> {
  const dir = scriptsDir();
  mkdirSync(dir, { recursive: true });
  if (existsSync(join(dir, '.git'))) return;
  const init = await git(['init', '-q', '-b', 'main']);
  if (!init.ok) throw new Error(`Could not create the scripts repository: ${firstLine(init.stderr)}`);
}

const AUTHOR_EMAIL = (kind: RoutineScriptAuthor['kind']) => `${kind}@scripts.cezar.local`;

function authorOf(name: string, email: string): RoutineScriptAuthor {
  const kind = email.split('@')[0] as RoutineScriptAuthor['kind'];
  return { kind: ['you', 'manager', 'task', 'cli', 'cezar'].includes(kind) ? kind : 'you', label: name };
}

async function commit(paths: string[], message: string, author: RoutineScriptAuthor): Promise<string | undefined> {
  const add = await git(['add', '-A', '--', ...paths]);
  if (!add.ok) throw new Error(`Could not save the script: ${firstLine(add.stderr)}`);
  const staged = await git(['diff', '--cached', '--quiet']);
  if (staged.ok) return undefined;
  const done = await git(['-c', `user.name=${author.label || author.kind}`, '-c', `user.email=${AUTHOR_EMAIL(author.kind)}`, 'commit', '-q', '-m', message]);
  if (!done.ok) throw new Error(`Could not commit the script: ${firstLine(done.stderr)}`);
  const head = await git(['rev-parse', 'HEAD']);
  schedulePush();
  return head.stdout.trim();
}

/** Write a stored script and commit it. Returns the commit, or undefined when nothing changed. */
export function writeStoreFile(path: string, content: string, author: RoutineScriptAuthor, message?: string): Promise<string | undefined> {
  if (!isStorePath(path)) return Promise.reject(new Error('A script path is <project>/<file>.'));
  if (content.length > FILE_CAP) return Promise.reject(new Error('A script is at most 200 KB.'));
  return serial(async () => {
    await ensureRepo();
    const file = join(scriptsDir(), path);
    const existed = existsSync(file);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content, { mode: 0o755 });
    return commit([path], message?.trim() || `${existed ? 'Update' : 'Add'} ${basename(path)}`, author);
  });
}

const LOG_FORMAT = '@@%H%x1f%aI%x1f%an%x1f%ae%x1f%s';

function parseLog(stdout: string): RoutineScriptCommit[] {
  const commits: RoutineScriptCommit[] = [];
  for (const line of stdout.split('\n')) {
    if (line.startsWith('@@')) {
      const [sha, at, name, email, message] = line.slice(2).split('\x1f');
      commits.push({ sha: sha!, at: at!, author: authorOf(name ?? '', email ?? ''), message: message ?? '', files: [] });
    } else if (line.trim() && commits.length) commits[commits.length - 1]!.files.push(line.trim());
  }
  return commits;
}

/** Newest first; one file's history when `path` is given. */
export async function storeHistory(path?: string, limit = 100): Promise<RoutineScriptCommit[]> {
  if (!existsSync(join(scriptsDir(), '.git'))) return [];
  if (path !== undefined && !isStorePath(path)) return [];
  const out = await git(['log', `-${limit}`, '--name-only', `--format=${LOG_FORMAT}`, ...(path ? ['--', path] : [])]);
  return out.ok ? parseLog(out.stdout) : [];
}

export async function storeCommitCount(): Promise<number> {
  if (!existsSync(join(scriptsDir(), '.git'))) return 0;
  const out = await git(['rev-list', '--count', 'HEAD']);
  return out.ok ? Number(out.stdout.trim()) || 0 : 0;
}

/** A file's content now, or at a commit, with the version before it for a diff. */
export async function storeFileAt(path: string, sha?: string): Promise<{ content: string; previous?: string } | undefined> {
  if (!isStorePath(path)) return undefined;
  if (sha !== undefined && !/^[0-9a-f]{7,64}$/.test(sha)) return undefined;
  const show = async (rev: string) => {
    const out = await git(['show', `${rev}:${path}`]);
    return out.ok ? out.stdout : undefined;
  };
  const content = sha ? await show(sha) : readStoreFile(path)?.toString('utf8');
  if (content === undefined) return undefined;
  const base = sha ?? 'HEAD';
  const before = await git(['log', '-1', '--format=%H', `${base}${sha ? '~1' : ''}`, '--', path]);
  const prevSha = before.ok ? before.stdout.trim() : '';
  // Now: the last committed version is the "before" only when the file differs from it.
  const previous = prevSha ? await show(prevSha) : undefined;
  return { content, ...(previous !== undefined && previous !== content ? { previous } : {}) };
}

/** Every stored file (tests included), with its last commit. */
export async function storeFiles(): Promise<Array<{ path: string; size: number; lastCommit?: RoutineScriptCommit }>> {
  const dir = scriptsDir();
  if (!existsSync(dir)) return [];
  const files: Array<{ path: string; size: number }> = [];
  const walk = (rel: string, depth: number) => {
    if (depth > 4) return;
    for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path, depth + 1);
      else if (entry.isFile() && isStorePath(path)) files.push({ path, size: statSync(join(dir, path)).size });
    }
  };
  walk('', 0);
  const last = new Map<string, RoutineScriptCommit>();
  for (const c of await storeHistory(undefined, 500)) for (const f of c.files) if (!last.has(f)) last.set(f, c);
  return files.sort((a, b) => a.path.localeCompare(b.path)).map((f) => ({ ...f, ...(last.get(f.path) ? { lastCommit: last.get(f.path)! } : {}) }));
}

// ---- remote --------------------------------------------------------------------------------

interface GitState { lastPush?: RoutineScriptGit['lastPush']; lastFetch?: RoutineScriptGit['lastFetch'] }
const statePath = () => join(scriptsDir(), '.git', 'cezar-git.json');
function readState(): GitState {
  try { return JSON.parse(readFileSync(statePath(), 'utf8')) as GitState; } catch { return {}; }
}
function writeState(update: GitState): void {
  try { writeFileSync(statePath(), JSON.stringify({ ...readState(), ...update })); } catch { /* best effort */ }
}

async function config(key: string): Promise<string | undefined> {
  const out = await git(['config', '--get', key]);
  return out.ok ? out.stdout.trim() || undefined : undefined;
}

async function remoteSettings(): Promise<{ kind: 'remote' | 'local'; target: string; branch: string; autoPush: boolean } | undefined> {
  if (!existsSync(join(scriptsDir(), '.git'))) return undefined;
  const target = await config(`remote.${REMOTE}.url`);
  if (!target) return undefined;
  return {
    kind: (await config('cezar.kind')) === 'local' ? 'local' : 'remote',
    target,
    branch: (await config('cezar.branch')) ?? 'main',
    autoPush: (await config('cezar.autopush')) !== 'false',
  };
}

let pushing: Promise<void> | undefined;
let pushAgain = false;
function schedulePush(): void {
  if (pushing) { pushAgain = true; return; }
  pushing = (async () => {
    do {
      pushAgain = false;
      const settings = await remoteSettings();
      if (settings?.autoPush) await pushStore().catch(() => undefined);
    } while (pushAgain);
  })().finally(() => { pushing = undefined; });
}

/** Tests: wait for a background push. */
export async function settledPush(): Promise<void> {
  while (pushing) await pushing;
}

export function pushStore(): Promise<{ ok: boolean; error?: string }> {
  return serial(async () => {
    const settings = await remoteSettings();
    if (!settings) return { ok: false, error: 'No repository is attached.' };
    const out = await git(['push', '--porcelain', REMOTE, `HEAD:refs/heads/${settings.branch}`], { timeoutMs: 60_000 });
    const at = new Date().toISOString();
    if (out.ok) await git(['fetch', '-q', REMOTE, settings.branch], { timeoutMs: 30_000 });
    const result = out.ok ? { ok: true, at } : { ok: false, at, error: firstLine(out.stderr || out.stdout) };
    writeState({ lastPush: result });
    return out.ok ? { ok: true } : { ok: false, error: result.error };
  });
}

async function fetchRemote(branch: string): Promise<void> {
  const out = await git(['fetch', '-q', REMOTE, branch], { timeoutMs: 30_000 });
  writeState({ lastFetch: out.ok ? { ok: true, at: new Date().toISOString() } : { ok: false, at: new Date().toISOString(), error: firstLine(out.stderr) } });
}

/** The attached repository's state; fetches when the last fetch is older than a minute and `fresh`. */
export async function storeGitStatus(fresh = false): Promise<RoutineScriptGit | undefined> {
  const settings = await remoteSettings();
  if (!settings) return undefined;
  const state = readState();
  if (fresh && (!state.lastFetch || Date.now() - Date.parse(state.lastFetch.at) > FETCH_EVERY_MS)) await serial(() => fetchRemote(settings.branch));
  const tracking = `refs/remotes/${REMOTE}/${settings.branch}`;
  const hasTracking = (await git(['rev-parse', '--verify', '--quiet', tracking])).ok;
  const hasHead = (await git(['rev-parse', '--verify', '--quiet', 'HEAD'])).ok;
  let ahead = 0, behind = 0, unpushed: string[] = [];
  if (hasHead) {
    if (hasTracking) {
      const counts = await git(['rev-list', '--left-right', '--count', `HEAD...${tracking}`]);
      [ahead, behind] = counts.stdout.trim().split(/\s+/).map(Number) as [number, number];
      const files = await git(['log', '--name-only', '--format=', `${tracking}..HEAD`]);
      unpushed = [...new Set(files.stdout.split('\n').map((l) => l.trim()).filter(Boolean))];
    } else {
      ahead = Number((await git(['rev-list', '--count', 'HEAD'])).stdout.trim()) || 0;
      unpushed = (await storeFiles()).map((f) => f.path);
    }
  }
  const latest = readState();
  return { ...settings, ahead: ahead || 0, behind: behind || 0, unpushed,
    ...(latest.lastPush ? { lastPush: latest.lastPush } : {}), ...(latest.lastFetch ? { lastFetch: latest.lastFetch } : {}) };
}

/** Attach a remote URL or a local repository folder, join its history, and push. */
export function attachStoreRemote(input: { kind: 'remote' | 'local'; target: string; branch?: string; autoPush?: boolean }): Promise<{ ok: boolean; error?: string }> {
  return serial(async () => {
    await ensureRepo();
    let target = input.target.trim();
    if (target.startsWith('-') || /^ext::/i.test(target)) return { ok: false, error: 'That is not a repository address.' };
    if (input.kind === 'local') {
      target = resolve(target.replace(/^~(?=$|\/)/, process.env.HOME ?? '~'));
      if (!isAbsolute(target) || !(await git(['rev-parse', '--git-dir'], { cwd: target })).ok) return { ok: false, error: 'That folder is not a git repository.' };
    }
    const branch = input.branch ?? (input.kind === 'local' ? 'cezar-scripts' : 'main');
    if (!(await git(['rev-parse', '--verify', '--quiet', 'HEAD'])).ok) {
      writeFileSync(join(scriptsDir(), 'README.md'), 'Scripts cezar routines run. Each folder is a project; `tests/` holds their tests.\n');
      await commit(['README.md'], 'Start the scripts repository', { kind: 'cezar', label: 'cezar' });
    }
    await git(['remote', 'remove', REMOTE]);
    const added = await git(['remote', 'add', REMOTE, target]);
    if (!added.ok) return { ok: false, error: firstLine(added.stderr) };
    await git(['config', 'cezar.kind', input.kind]);
    await git(['config', 'cezar.branch', branch]);
    await git(['config', 'cezar.autopush', input.autoPush === false ? 'false' : 'true']);
    const fetched = await git(['fetch', '-q', REMOTE, branch], { timeoutMs: 60_000 });
    if (!fetched.ok && !/couldn't find remote ref|not found/i.test(fetched.stderr)) {
      await git(['remote', 'remove', REMOTE]);
      return { ok: false, error: `Could not reach the repository: ${firstLine(fetched.stderr)}` };
    }
    if (fetched.ok) {
      const merged = await git(['-c', 'user.name=cezar', '-c', `user.email=${AUTHOR_EMAIL('cezar')}`, 'merge', '-q', '--no-edit', '--allow-unrelated-histories', `${REMOTE}/${branch}`]);
      if (!merged.ok) {
        await git(['merge', '--abort']);
        await git(['remote', 'remove', REMOTE]);
        return { ok: false, error: 'The repository has files that conflict with the scripts here. Attach an empty repository or another branch.' };
      }
    }
    writeState({ lastFetch: { ok: true, at: new Date().toISOString() } });
    return { ok: true };
  }).then(async (result) => {
    if (!result.ok) return result;
    const pushed = await pushStore();
    return pushed.ok ? result : { ok: true, error: pushed.error };
  });
}

export function detachStoreRemote(): Promise<void> {
  return serial(async () => {
    if (!existsSync(join(scriptsDir(), '.git'))) return;
    await git(['remote', 'remove', REMOTE]);
    for (const key of ['cezar.kind', 'cezar.branch', 'cezar.autopush']) await git(['config', '--unset', key]);
    writeState({ lastPush: undefined, lastFetch: undefined });
  });
}

export function setStoreAutoPush(autoPush: boolean): Promise<void> {
  return serial(async () => { await git(['config', 'cezar.autopush', autoPush ? 'true' : 'false']); });
}

/** Bring in commits made elsewhere: fast-forward, else replay local commits on top. */
export function pullStore(): Promise<{ ok: boolean; error?: string }> {
  return serial(async () => {
    const settings = await remoteSettings();
    if (!settings) return { ok: false, error: 'No repository is attached.' };
    await fetchRemote(settings.branch);
    const upstream = `${REMOTE}/${settings.branch}`;
    if ((await git(['merge', '-q', '--ff-only', upstream])).ok) return { ok: true };
    const rebased = await git(['-c', 'user.name=cezar', '-c', `user.email=${AUTHOR_EMAIL('cezar')}`, 'rebase', '-q', upstream]);
    if (rebased.ok) return { ok: true };
    await git(['rebase', '--abort']);
    return { ok: false, error: 'The same lines changed here and in the repository. Resolve it in ~/.cezar/scripts with git.' };
  });
}

// ---- scripts still in a project ------------------------------------------------------------

const WORD = /(?:'[^']*'|"[^"]*"|\\[^\n]|[^\s;|&()<>'"\\])+/g;
const unquote = (word: string) => word.replace(/'([^']*)'|"([^"]*)"|\\(.)/g, (_, single, double, escaped) => single ?? double ?? escaped);
const CEZAR_DATA = `${sep}.ai${sep}cezar${sep}`;
const SCRIPT_FILE = /\.(?:sh|bash|zsh|mjs|cjs|js|mts|ts|py|rb|pl)$/;

/** The words of a command that name a file under a project's `.ai/cezar/` (its data folder or a task worktree). */
function projectWords(run: string, root: string): Array<{ word: string; abs: string }> {
  const found: Array<{ word: string; abs: string }> = [];
  for (const word of run.match(WORD) ?? []) {
    const token = unquote(word);
    if (!token || /[$`*?\[\]{}]/.test(token) || token.startsWith('-')) continue;
    const abs = resolve(root, token);
    const inData = abs.includes(`${CEZAR_DATA}scripts${sep}`) || abs.includes(`${CEZAR_DATA}worktrees${sep}`);
    if (inData && SCRIPT_FILE.test(abs)) found.push({ word, abs });
  }
  return found;
}

/** Where every script a command runs lives now: in the store, or under a project's `.ai/cezar/`. */
export function prepareScriptRefs(run: string, root: string): RoutineScriptRef[] {
  const refs: RoutineScriptRef[] = routineScriptRefs(run).map((path) => ({ kind: 'store' as const, path, exists: readStoreFile(path) !== undefined }));
  for (const { abs } of projectWords(run, root)) {
    const rel = relative(root, abs);
    const path = rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : abs;
    refs.push({ kind: 'project', path, exists: existsSync(abs), ...(abs.includes(`${CEZAR_DATA}worktrees${sep}`) ? { inWorktree: true } : {}) });
  }
  return refs;
}

/** The path inside a repository that a project-data path stands for: a worktree path drops `.ai/cezar/worktrees/<id>/`. */
function repoPathOf(abs: string): string | undefined {
  const at = abs.indexOf(`${CEZAR_DATA}worktrees${sep}`);
  if (at >= 0) {
    const rest = abs.slice(at + `${CEZAR_DATA}worktrees${sep}`.length).split(sep);
    return rest.length > 1 ? rest.slice(1).join('/') : undefined;
  }
  const data = abs.indexOf(CEZAR_DATA);
  return data >= 0 ? abs.slice(data + 1).split(sep).join('/') : undefined;
}

/**
 * Copies of a project script that is gone: the same path in this project's task worktrees and on
 * any branch or commit that ever had it. Newest first, one per distinct content.
 */
export async function findScriptCopies(root: string, path: string): Promise<RoutineScriptCopy[]> {
  const abs = resolve(root, path);
  const inner = repoPathOf(abs);
  if (!inner || inner.split('/').includes('..')) return [];
  const copies: RoutineScriptCopy[] = [];
  const seen = new Set<string>();
  const add = (copy: Omit<RoutineScriptCopy, 'sha256' | 'size' | 'id'> & { id?: string }) => {
    if (copy.content.length > FILE_CAP) return;
    const hash = sha256(copy.content);
    if (seen.has(hash)) return;
    seen.add(hash);
    copies.push({ ...copy, id: copy.id ?? `${copy.source}:${copy.ref}`, sha256: hash, size: Buffer.byteLength(copy.content) });
  };
  const worktrees = join(root, '.ai', 'cezar', 'worktrees');
  try {
    const dirs = readdirSync(worktrees, { withFileTypes: true }).filter((d) => d.isDirectory());
    const found = dirs.map((d) => {
      const file = join(worktrees, d.name, ...inner.split('/'));
      try { const st = statSync(file); return st.isFile() ? { id: d.name, file, at: st.mtime.toISOString() } : undefined; } catch { return undefined; }
    }).filter((x): x is { id: string; file: string; at: string } => Boolean(x)).sort((a, b) => b.at.localeCompare(a.at));
    for (const w of found) add({ source: 'worktree', ref: w.id, at: w.at, content: readFileSync(w.file, 'utf8') });
  } catch { /* no worktrees */ }
  const log = await git(['log', '--all', '-20', '--diff-filter=AM', '--format=%H%x1f%aI%x1f%D', '--', inner], { cwd: root });
  for (const line of log.ok ? log.stdout.split('\n').filter(Boolean) : []) {
    const [sha, at, refs] = line.split('\x1f');
    const shown = await git(['show', `${sha}:${inner}`], { cwd: root });
    if (!shown.ok) continue;
    const branch = refs?.split(',').map((r) => r.trim().replace(/^HEAD -> /, '')).find((r) => r && !r.startsWith('tag:'));
    add({ source: branch ? 'branch' : 'history', ref: branch ?? sha!, at: at!, content: shown.stdout, id: `commit:${sha}` });
  }
  return copies;
}

/** A free store path for a file name in a project folder: the name, or name-2, name-3, … */
function freePath(project: string, name: string, content: string): string {
  const safe = name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '') || 'script.sh';
  const dot = safe.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [safe.slice(0, dot), safe.slice(dot)] : [safe, ''];
  for (let n = 1; n < 100; n++) {
    const path = `${project}/${n === 1 ? stem : `${stem}-${n}`}${ext}`;
    const existing = readStoreFile(path);
    if (!existing || existing.toString('utf8') === content) return path;
  }
  throw new Error('Too many scripts with this name.');
}

export function storeProjectKey(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '') || 'project';
}

/**
 * Move every script a command runs from a project's `.ai/cezar/` into the store and rewrite the
 * command to `$CEZ_SCRIPTS_DIR/…`. A file that is gone is taken from its newest copy (a task
 * worktree or a branch); one with no copy is left as it is and reported.
 */
export async function adoptPrepareScripts(prepare: AutomationPrepare, options: {
  root: string; project: string; author: RoutineScriptAuthor; copy?: RoutineScriptCopy;
}): Promise<{ prepare: AutomationPrepare; moved: string[]; missing: string[] }> {
  let run = prepare.run;
  const moved: string[] = [];
  const missing: string[] = [];
  for (const { word, abs } of projectWords(prepare.run, options.root)) {
    let content: string | undefined;
    let from = relative(options.root, abs).split(sep).join('/');
    if (options.copy) content = options.copy.content;
    else if (existsSync(abs)) {
      const st = statSync(abs);
      if (st.isFile() && st.size <= FILE_CAP) content = readFileSync(abs, 'utf8');
    } else {
      const copy = (await findScriptCopies(options.root, abs))[0];
      if (copy) { content = copy.content; from = `${copy.source} ${copy.ref}`; }
    }
    if (content === undefined) { missing.push(from); continue; }
    const path = freePath(storeProjectKey(options.project), basename(abs), content);
    await writeStoreFile(path, content, options.author, `Move ${basename(abs)} from ${from}`);
    run = run.split(word).join(`"$${ROUTINE_SCRIPTS_ENV}/${path}"`);
    moved.push(path);
  }
  return { prepare: { ...prepare, run }, moved, missing };
}

/** Whether a command still runs something from a project's `.ai/cezar/`. */
export function runsProjectScript(run: string, root: string): boolean {
  return projectWords(run, root).length > 0;
}
