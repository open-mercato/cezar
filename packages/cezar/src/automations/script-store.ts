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
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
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
const SSH_COMMAND = 'ssh -o BatchMode=yes';

export function scriptsDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(cezarHomeDir(env), 'scripts');
}

export function isStorePath(path: string): boolean {
  return routineScriptPathSchema.safeParse(path).success;
}

/** A regular file's bytes through one descriptor (no check-then-read race), or undefined. */
function readRegularFile(file: string, cap = Infinity): Buffer | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > cap) return undefined;
    return readFileSync(fd);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The stored file's bytes, or undefined when it is missing or the path is not a store path. */
export function readStoreFile(path: string): Buffer | undefined {
  return isStorePath(path) ? readRegularFile(join(scriptsDir(), path)) : undefined;
}

export const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

// ---- git -----------------------------------------------------------------------------------

/** Hide credentials in URLs: `user:secret@` anywhere, any user-info in http(s) (a token is a user name there). */
export function scrubUrls(text: string): string {
  return text
    .replace(/(https?:\/\/)[^\s/@]+@/gi, '$1***@')
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s/@:]+):[^\s/@]+@/gi, '$1:***@');
}

/**
 * The only keys the store's own config may hold: what `git init` and attaching write. Anything else
 * (a credential helper, fsmonitor, a diff driver, an extension, a second remote) could make the
 * server run a command or push elsewhere, so git refuses to run there (review of #3043).
 */
const ALLOWED_CONFIG = /^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks)|extensions\.(?:objectformat|refstorage)|remote\.origin\.(?:url|fetch)|cezar\.(?:kind|branch|autopush)|branch\.[^.]+\.(?:remote|merge))$/i;

/**
 * Where the server records what the user attached, outside the repository git reads. It sits in the
 * same agent-writable home as .git/config, so the URL check stops a mistaken remote, not an agent:
 * an unsandboxed agent can already write either file (and the scripts themselves).
 */
const attachedPath = () => join(cezarHomeDir(), 'scripts-remote.json');
function attachedUrl(): string | undefined {
  try { return (JSON.parse(readFileSync(attachedPath(), 'utf8')) as { url?: string }).url; } catch { return undefined; }
}

/** Git's environment for the store: no prompts, no inherited repository, ssh in batch mode. */
function gitEnv(store = false): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_NAMESPACE', 'GIT_COMMON_DIR', 'GIT_CONFIG']) delete env[key];
  return {
    ...env,
    GIT_TERMINAL_PROMPT: '0',
    // `false` fails every credential prompt; the prompt text never becomes the answer.
    GIT_ASKPASS: 'false',
    SSH_ASKPASS: 'false',
    SSH_ASKPASS_REQUIRE: 'never',
    GIT_SSH_COMMAND: SSH_COMMAND,
    // Pinned, so a `.git/commondir` can never point git at a config this check did not read (#3043).
    ...(store ? { GIT_DIR: join(scriptsDir(), '.git'), GIT_COMMON_DIR: join(scriptsDir(), '.git'), GIT_WORK_TREE: scriptsDir() } : {}),
  };
}

interface GitResult { ok: boolean; stdout: string; stderr: string }

/** Git with no checks, outside any repository: reading a config file, the user's global helpers. */
function plainGit(args: string[], cwd: string, store = false): Promise<GitResult> {
  return new Promise((done) => {
    execFile('git', args, { cwd, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 10_000, env: gitEnv(store) },
      (error, stdout, stderr) => done({ ok: !error, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }));
  });
}

let configCache: { key: string; issue: string | undefined } | undefined;
/** Why git must not run in the store, or undefined; cached until the config files change. */
export async function storeConfigIssue(): Promise<string | undefined> {
  const dir = join(scriptsDir(), '.git');
  const stamp = (file: string) => { try { const st = statSync(file); return `${st.mtimeMs}:${st.size}:${st.isDirectory()}`; } catch { return '-'; } };
  const key = [stamp(dir), stamp(join(dir, 'config')), stamp(join(dir, 'config.worktree')), stamp(join(dir, 'commondir')), stamp(attachedPath())].join('|');
  if (configCache?.key === key) return configCache.issue;
  const issue = await (async () => {
    if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return '.git is not a folder';
    if (statSync(join(dir, 'config.worktree'), { throwIfNoEntry: false })) return '.git/config.worktree exists';
    if (statSync(join(dir, 'commondir'), { throwIfNoEntry: false })) return '.git/commondir exists';
    // `--file` reads one file as data: no includes, no repository discovery.
    const listed = await plainGit(['config', '--file', join(dir, 'config'), '--list', '--name-only'], dirname(scriptsDir()));
    if (!listed.ok) return 'its config cannot be read';
    const unknown = listed.stdout.split('\n').map((k) => k.trim()).filter(Boolean).find((k) => !ALLOWED_CONFIG.test(k));
    if (unknown) return unknown;
    const url = await plainGit(['config', '--file', join(dir, 'config'), '--get-all', 'remote.origin.url'], dirname(scriptsDir()));
    const urls = url.ok ? url.stdout.split('\n').filter(Boolean) : [];
    if (urls.length > 1 || (urls.length === 1 && urls[0] !== attachedUrl())) return 'remote.origin.url (not the repository you attached)';
    return undefined;
  })();
  configCache = { key, issue };
  return issue;
}

/** Record (or forget) the address the user attached; only attach and detach write it. */
function recordAttached(url: string | undefined): void {
  try {
    if (url === undefined) rmSync(attachedPath(), { force: true });
    else writeFileSync(attachedPath(), JSON.stringify({ url }), { mode: 0o600 });
  } catch { /* the config check then refuses the unrecorded remote */ }
}

const HELPERS_TTL_MS = 60_000;
let helperCache: { key: string; at: number; files: string[]; helpers: Promise<Array<[string, string]>> } | undefined;
const fileStamp = (file: string) => { try { const st = statSync(file); return `${file}:${st.mtimeMs}:${st.size}`; } catch { return `${file}:-`; } };
/** Global config files git may read, whether or not they exist yet. */
function defaultConfigFiles(): string[] {
  const home = process.env.HOME || process.env.USERPROFILE || '';
  const xdg = process.env.XDG_CONFIG_HOME || (home ? join(home, '.config') : '');
  return [process.env.GIT_CONFIG_GLOBAL, process.env.GIT_CONFIG_SYSTEM, home && join(home, '.gitconfig'), xdg && join(xdg, 'git', 'config')].filter((f): f is string => Boolean(f));
}
// The store's config is in the key too: its remote decides an `includeIf "hasconfig:remote.*.url:…"`.
// So is the attached-remote record, which the store's config check reads.
const helperKey = (files: string[]) => [...files, ...defaultConfigFiles(), join(scriptsDir(), '.git', 'config'), attachedPath()].map(fileStamp).join('|');

/**
 * The user's own credential helpers from every scope but the repository's (system, global, git's
 * built-in, includes), with their URL scope and order, re-added after the store clears them. Read
 * again when one of their files changes, and at least once a minute.
 */
export function credentialHelpers(): Promise<Array<[string, string]>> {
  const now = Date.now();
  if (helperCache && now - helperCache.at < HELPERS_TTL_MS && (!helperCache.key || helperCache.key === helperKey(helperCache.files))) return helperCache.helpers;
  const entry = { key: '', at: now, files: [] as string[], helpers: Promise.resolve([] as Array<[string, string]>) };
  // Read in the store only when its config passes the allow-list, so `hasconfig:remote.*.url`
  // matches its remote as in a push; otherwise (no store yet, or a refused config) from outside
  // any repository. `local` entries are skipped either way.
  entry.helpers = (async () => (hasRepo() && !(await storeConfigIssue())))()
    .then((inStore) => plainGit(['config', '--includes', '--show-scope', '--show-origin', '-z', '--get-regexp', '^credential\\..*helper$'], inStore ? scriptsDir() : parse(process.cwd()).root, inStore))
    .then((out) => {
      const helpers: Array<[string, string]> = [];
      const fields = out.ok ? out.stdout.split('\0') : [];
      for (let i = 0; i + 2 < fields.length; i += 3) {
        const [scope, origin, pair] = [fields[i]!, fields[i + 1]!, fields[i + 2]!];
        if (origin.startsWith('file:')) entry.files.push(origin.slice(5));
        const cut = pair.indexOf('\n');
        const [key, value] = cut < 0 ? [pair, ''] : [pair.slice(0, cut), pair.slice(cut + 1)];
        if (['local', 'worktree', 'command'].includes(scope) || key.includes('=')) continue;
        helpers.push([key, value]);
      }
      entry.key = helperKey(entry.files);
      return helpers;
    });
  helperCache = entry;
  return entry.helpers;
}

async function git(args: string[], options: { cwd?: string; timeoutMs?: number } = {}): Promise<GitResult> {
  const cwd = options.cwd ?? scriptsDir();
  // The store's own config is checked before git runs there; a project checkout is the user's repository.
  if (!options.cwd && statSync(join(cwd, '.git'), { throwIfNoEntry: false })) {
    const issue = await storeConfigIssue();
    if (issue) return { ok: false, stdout: '', stderr: `refusing to run git: the scripts repository sets ${issue}` };
  }
  const helpers = (await credentialHelpers()).flatMap(([key, value]) => ['-c', `${key}=${value}`]);
  return new Promise((done) => {
    execFile('git', [
      '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', `core.sshCommand=${SSH_COMMAND}`,
      '-c', 'commit.gpgsign=false', '-c', 'protocol.ext.allow=never', '-c', 'diff.external=',
      // An empty value clears every helper read so far; only the user's own (not the store's) come back.
      '-c', 'credential.helper=', ...helpers, ...args,
    ], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: options.timeoutMs ?? 30_000,
      env: gitEnv(!options.cwd),
    }, (error, stdout, stderr) => done({ ok: !error, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }));
  });
}

const firstLine = (text: string) => scrubUrls(text.trim().split('\n').filter(Boolean).pop()?.slice(0, 300) ?? 'git failed');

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
  try { if (statSync(join(dir, '.git')).isDirectory()) return; } catch { /* create it */ }
  const init = await git(['init', '-q', '-b', 'main'], { cwd: dir });
  if (!init.ok) throw new Error(`Could not create the scripts repository: ${firstLine(init.stderr)}`);
}

const hasRepo = () => { try { return statSync(join(scriptsDir(), '.git')).isDirectory(); } catch { return false; } };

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

/** Write stored files and commit them as one change. Returns the commit, or undefined when nothing changed. */
export function writeStoreFiles(files: Array<{ path: string; content: string }>, author: RoutineScriptAuthor, message: string): Promise<string | undefined> {
  for (const file of files) {
    if (!isStorePath(file.path)) return Promise.reject(new Error('A script path is <project>/<file>.'));
    if (file.content.length > FILE_CAP) return Promise.reject(new Error('A script is at most 200 KB.'));
  }
  return serial(async () => {
    await ensureRepo();
    // What each path held before, so a write or commit that fails puts every file back.
    const before = new Map<string, Buffer | undefined>();
    try {
      for (const file of files) {
        const target = join(scriptsDir(), file.path);
        if (!before.has(file.path)) before.set(file.path, readRegularFile(target));
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, file.content, { mode: 0o755 });
      }
      return await commit(files.map((f) => f.path), message, author);
    } catch (error) {
      for (const [path, bytes] of before) {
        try {
          if (bytes) writeFileSync(join(scriptsDir(), path), bytes, { mode: 0o755 });
          else rmSync(join(scriptsDir(), path), { force: true });
        } catch { /* best effort: the next write commits what is there */ }
      }
      await git(['reset', '-q', '--', ...before.keys()]);
      throw error;
    }
  });
}

/** Write a stored script and commit it. Returns the commit, or undefined when nothing changed. */
export async function writeStoreFile(path: string, content: string, author: RoutineScriptAuthor, message?: string): Promise<string | undefined> {
  if (!isStorePath(path)) throw new Error('A script path is <project>/<file>.');
  // Add or Update from what git has, not from a file check that could race the write.
  const tracked = hasRepo() && (await git(['cat-file', '-e', `HEAD:${path}`])).ok;
  return writeStoreFiles([{ path, content }], author, message?.trim() || `${tracked ? 'Update' : 'Add'} ${basename(path)}`);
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
  if (!hasRepo()) return [];
  if (path !== undefined && !isStorePath(path)) return [];
  const out = await git(['log', `-${limit}`, '--name-only', `--format=${LOG_FORMAT}`, ...(path ? ['--', path] : [])]);
  return out.ok ? parseLog(out.stdout) : [];
}

export async function storeCommitCount(): Promise<number> {
  if (!hasRepo()) return 0;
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
  const files: Array<{ path: string; size: number }> = [];
  const walk = (rel: string, depth: number) => {
    if (depth > 4) return;
    let entries;
    try { entries = readdirSync(join(dir, rel), { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path, depth + 1);
      else if (entry.isFile() && isStorePath(path)) {
        try { files.push({ path, size: statSync(join(dir, path)).size }); } catch { /* removed meanwhile */ }
      }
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
  if (!hasRepo()) return undefined;
  const target = await config(`remote.${REMOTE}.url`);
  if (!target) return undefined;
  return {
    kind: (await config('cezar.kind')) === 'local' ? 'local' : 'remote',
    target: scrubUrls(target),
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

/** Network calls (push, fetch) take their own lock, never the write lock: a slow remote never blocks a save. */
let network: Promise<unknown> = Promise.resolve();
let networkBusy = 0;
function onNetwork<T>(work: () => Promise<T>): Promise<T> {
  networkBusy += 1;
  const next = network.then(work, work).finally(() => { networkBusy -= 1; });
  network = next.catch(() => undefined);
  return next;
}

export function pushStore(): Promise<{ ok: boolean; error?: string }> {
  return onNetwork(async () => {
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
  // A push in flight already refreshes the tracking ref; the page never waits behind it.
  if (fresh && !networkBusy && (!state.lastFetch || Date.now() - Date.parse(state.lastFetch.at) > FETCH_EVERY_MS)) await onNetwork(() => fetchRemote(settings.branch));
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
  const scrub = <T extends { error?: string }>(entry: T): T => (entry.error ? { ...entry, error: scrubUrls(entry.error) } : entry);
  return { ...settings, ahead: ahead || 0, behind: behind || 0, unpushed,
    ...(latest.lastPush ? { lastPush: scrub(latest.lastPush) } : {}), ...(latest.lastFetch ? { lastFetch: scrub(latest.lastFetch) } : {}) };
}

/** Why an address cannot be attached: options, `ext::` and credentials written into the URL. */
export function attachAddressIssue(target: string): string | undefined {
  if (target.startsWith('-') || /^ext::/i.test(target)) return 'That is not a repository address.';
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/@]*:[^/@]*@/i.test(target) || /^https?:\/\/[^/@]+@/i.test(target)) {
    return 'Leave credentials out of the address: git’s credential helper or an SSH key signs in.';
  }
  return undefined;
}

/** Attach a remote URL or a local repository folder, join its history, and push. */
export function attachStoreRemote(input: { kind: 'remote' | 'local'; target: string; branch?: string; autoPush?: boolean }): Promise<{ ok: boolean; error?: string }> {
  return serial(async () => {
    await ensureRepo();
    let target = input.target.trim();
    const issue = attachAddressIssue(target);
    if (issue) return { ok: false, error: issue };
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
    recordAttached(target);
    const added = await git(['remote', 'add', REMOTE, target]);
    if (!added.ok) { recordAttached(undefined); return { ok: false, error: firstLine(added.stderr) }; }
    await git(['config', 'cezar.kind', input.kind]);
    await git(['config', 'cezar.branch', branch]);
    await git(['config', 'cezar.autopush', input.autoPush === false ? 'false' : 'true']);
    const fetched = await git(['fetch', '-q', REMOTE, branch], { timeoutMs: 60_000 });
    if (!fetched.ok && !/couldn't find remote ref|not found/i.test(fetched.stderr)) {
      await git(['remote', 'remove', REMOTE]);
      recordAttached(undefined);
      return { ok: false, error: `Could not reach the repository: ${firstLine(fetched.stderr)}` };
    }
    if (fetched.ok) {
      const merged = await git(['-c', 'user.name=cezar', '-c', `user.email=${AUTHOR_EMAIL('cezar')}`, 'merge', '-q', '--no-edit', '--allow-unrelated-histories', `${REMOTE}/${branch}`]);
      if (!merged.ok) {
        await git(['merge', '--abort']);
        await git(['remote', 'remove', REMOTE]);
        recordAttached(undefined);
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
    if (!hasRepo()) return;
    await git(['remote', 'remove', REMOTE]);
    recordAttached(undefined);
    for (const key of ['cezar.kind', 'cezar.branch', 'cezar.autopush']) await git(['config', '--unset', key]);
    writeState({ lastPush: undefined, lastFetch: undefined });
  });
}

export function setStoreAutoPush(autoPush: boolean): Promise<void> {
  return serial(async () => { await git(['config', 'cezar.autopush', autoPush ? 'true' : 'false']); });
}

/** Bring in commits made elsewhere: fast-forward, else replay local commits on top. */
export async function pullStore(): Promise<{ ok: boolean; error?: string }> {
  const settings = await remoteSettings();
  if (!settings) return { ok: false, error: 'No repository is attached.' };
  await onNetwork(() => fetchRemote(settings.branch));
  return serial(async () => {
    const upstream = `${REMOTE}/${settings.branch}`;
    if ((await git(['merge', '-q', '--ff-only', upstream])).ok) return { ok: true };
    const rebased = await git(['-c', 'user.name=cezar', '-c', `user.email=${AUTHOR_EMAIL('cezar')}`, 'rebase', '-q', upstream]);
    if (rebased.ok) return { ok: true };
    await git(['rebase', '--abort']);
    return { ok: false, error: 'The same lines changed here and in the repository. Resolve it in ~/.cezar/scripts with git.' };
  });
}

// ---- scripts still in a project ------------------------------------------------------------

const CEZAR_DATA = `${sep}.ai${sep}cezar${sep}`;
const SCRIPT_FILE = /\.(?:sh|bash|zsh|mjs|cjs|js|mts|ts|py|rb|pl)$/;
/** A shell word, quotes and escapes kept; `index` is where it starts. */
const WORD = /(?:'[^']*'|"[^"]*"|\\[^\n]|[^\s;|&()<>'"\\])+/g;

/** The path a word stands for when the WHOLE word is one path: bare, or wholly single- or double-quoted. */
function exactPath(word: string): string | undefined {
  const inner = /^'([^']*)'$/.exec(word)?.[1] ?? /^"([^"$`\\]*)"$/.exec(word)?.[1] ?? (/^[^'"\\$`=\s]+$/.test(word) ? word : undefined);
  if (!inner || /\s|[$`*?[\]{}=]/.test(inner) || inner.startsWith('-')) return undefined;
  return inner;
}

interface ProjectWord { start: number; end: number; abs: string }

/** Words that are exactly a script file under a project's `.ai/cezar/` (its data folder or a task worktree). */
function projectWords(run: string, root: string): ProjectWord[] {
  const found: ProjectWord[] = [];
  for (const match of run.matchAll(WORD)) {
    const start = match.index!;
    // A redirect target is written to, never run.
    if (/[<>]\s*$/.test(run.slice(0, start))) continue;
    const path = exactPath(match[0]);
    if (!path) continue;
    const abs = resolve(root, path);
    const inData = abs.includes(`${CEZAR_DATA}scripts${sep}`) || abs.includes(`${CEZAR_DATA}worktrees${sep}`);
    if (inData && SCRIPT_FILE.test(abs)) found.push({ start, end: start + match[0].length, abs });
  }
  return found;
}

const posixRel = (root: string, abs: string) => {
  const rel = relative(root, abs);
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : abs;
};

/** Where every script a command runs lives now: in the store, or under a project's `.ai/cezar/`. */
export async function prepareScriptRefs(run: string, root: string): Promise<RoutineScriptRef[]> {
  const refs: RoutineScriptRef[] = routineScriptRefs(run).map((path) => ({ kind: 'store' as const, path, exists: readStoreFile(path) !== undefined }));
  for (const { abs } of projectWords(run, root)) {
    const bytes = readRegularFile(abs, FILE_CAP);
    const stays = bytes ? await stayIssue(abs, bytes.toString('utf8')) : undefined;
    refs.push({ kind: 'project', path: posixRel(root, abs), exists: readRegularFile(abs) !== undefined, ...(abs.includes(`${CEZAR_DATA}worktrees${sep}`) ? { inWorktree: true } : {}), ...(stays ? { notMoved: stays } : {}) });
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

/** A folder a script and its siblings are read from: on disk, or a tree in git. */
interface ScriptSource {
  read(name: string): Promise<string | undefined>;
  /** Files under the folder, as posix paths relative to it (subfolders included, bounded). */
  list(): Promise<string[]>;
}

/** Files under a folder on disk, relative and posix, three levels deep at most. */
function listDisk(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string, depth: number) => {
    if (depth > 3 || out.length >= 300) return;
    let entries;
    try { entries = readdirSync(join(dir, ...rel.split('/').filter(Boolean)), { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path, depth + 1);
      else if (entry.isFile()) out.push(path);
    }
  };
  walk('', 0);
  return out;
}

function diskSource(dir: string): ScriptSource {
  return {
    read: async (name) => (name.split('/').includes('..') ? undefined : readRegularFile(join(dir, ...name.split('/')), FILE_CAP)?.toString('utf8')),
    list: async () => listDisk(dir),
  };
}

function gitSource(root: string, rev: string, dir: string): ScriptSource {
  const prefix = dir ? `${dir}/` : '';
  return {
    read: async (name) => {
      const out = await git(['show', `${rev}:${prefix}${name}`], { cwd: root });
      return out.ok && out.stdout.length <= FILE_CAP ? out.stdout : undefined;
    },
    list: async () => {
      const out = await git(['ls-tree', '-r', '--name-only', `${rev}:${dir}`], { cwd: root });
      return out.ok ? out.stdout.split('\n').filter(Boolean).slice(0, 300) : [];
    },
  };
}

/**
 * Copies of a project script that is gone: the same path in this project's task worktrees and on
 * any branch or commit that ever had it. Newest first, one per distinct content. For Restore only:
 * the user picks one; nothing applies a copy on its own.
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
  let dirs: string[] = [];
  try { dirs = readdirSync(worktrees, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { /* no worktrees */ }
  const found: Array<{ id: string; at: string; content: string }> = [];
  for (const id of dirs) {
    const file = join(worktrees, id, ...inner.split('/'));
    let fd: number | undefined;
    try {
      fd = openSync(file, 'r');
      const st = fstatSync(fd);
      if (st.isFile() && st.size <= FILE_CAP) found.push({ id, at: st.mtime.toISOString(), content: readFileSync(fd, 'utf8') });
    } catch { /* not there */ } finally { if (fd !== undefined) closeSync(fd); }
  }
  for (const w of found.sort((a, b) => b.at.localeCompare(a.at))) add({ source: 'worktree', ref: w.id, at: w.at, content: w.content });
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

/** Where a copy's siblings are read from: its worktree folder, or its commit's tree. */
function copySource(root: string, inner: string, copy: RoutineScriptCopy): ScriptSource | undefined {
  const dir = inner.split('/').slice(0, -1).join('/');
  if (copy.source === 'worktree') return /^[A-Za-z0-9._-]+$/.test(copy.ref) ? diskSource(join(root, '.ai', 'cezar', 'worktrees', copy.ref, ...dir.split('/'))) : undefined;
  const sha = /^commit:([0-9a-f]{7,64})$/.exec(copy.id)?.[1] ?? (/^[0-9a-f]{7,64}$/.test(copy.ref) ? copy.ref : undefined);
  return sha ? gitSource(root, sha, dir) : undefined;
}

/**
 * A converter's own copy of a script: its task worktree first, then the branch it named. Never
 * another task's copy (review of #3043).
 */
export async function converterScriptSource(root: string, path: string, from: { runId?: string; branches?: readonly string[] }): Promise<{ source: ScriptSource; label: string } | undefined> {
  const inner = repoPathOf(resolve(root, path));
  if (!inner || inner.split('/').includes('..')) return undefined;
  const name = inner.split('/').pop()!;
  const dir = inner.split('/').slice(0, -1).join('/');
  if (from.runId && /^[A-Za-z0-9._-]+$/.test(from.runId)) {
    const source = diskSource(join(root, '.ai', 'cezar', 'worktrees', from.runId, ...dir.split('/')));
    if (await source.read(name) !== undefined) return { source, label: `task worktree ${from.runId.slice(0, 8)}` };
  }
  for (const branch of from.branches ?? []) {
    if (!/^[A-Za-z0-9._\/-]+$/.test(branch) || branch.startsWith('-')) continue;
    const source = gitSource(root, branch, dir);
    if (await source.read(name) !== undefined) return { source, label: `branch ${branch}` };
  }
  return undefined;
}

// The script's own path, maybe resolved: "$0", "${BASH_SOURCE[0]}", "$(realpath "$0")", "$(readlink -f "$0")".
const SELF = String.raw`\$\{?(?:0|BASH_SOURCE(?:\[0\])?)\}?`;
const RESOLVED_SELF = String.raw`(?:\$\(\s*(?:realpath|readlink\s+-[A-Za-z]+)\s+(?:--\s+)?["']?${SELF}["']?\s*\)|${SELF})`;
/** `$(dirname "$0")` and its `dirname --`, `realpath` and `readlink -f` spellings: the script's own folder. */
const OWN_DIRNAME = String.raw`\$\(\s*dirname\s+(?:--\s+)?["']?${RESOLVED_SELF}["']?\s*\)`;
/** `source` or `.` as a command (line start, or after `;`, `&&`, `||`, `|`, `(`, `then`, `do`, `else`), never `ls . ..`. */
const SOURCE_CMD = String.raw`(?:^|[;&|(]\s*|\b(?:then|do|else)\s+)\s*(?:source|\.)\s+["']?`;
/** A script that loads files beside it (its own `dirname`, `BASH_SOURCE`, relative imports). */
const LOADS_SIBLINGS = new RegExp(String.raw`${OWN_DIRNAME}|\$\{BASH_SOURCE(?:\[0\])?%\/\*\}|__dirname|import\.meta\.(?:url|dirname)|(?:from|require\(|import\()\s*["']\.\.?\/|${SOURCE_CMD}\.\.?\/`, 'm');
const loadsSiblings = (text: string) => LOADS_SIBLINGS.test(text);
const esc = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether a text names a file at `rel` (relative to the script's folder). */
function mentions(content: string, rel: string): boolean {
  const stem = rel.replace(/\.[^./]+$/, '');
  if (new RegExp(`["']\\./${esc(stem)}["']`).test(content)) return true;
  return rel.includes('/')
    ? new RegExp(`(^|[\\s"'/=])(?:\\./)?${esc(rel)}($|[^A-Za-z0-9_-])`).test(content)
    : new RegExp(`(^|[^A-Za-z0-9._-])${esc(rel)}($|[^A-Za-z0-9_-])`).test(content);
}

/**
 * The relative paths a script loads through its own folder: after `$(dirname …)`, `BASH_SOURCE`,
 * a variable set from either, `__dirname`, `source ./…`, or a relative import.
 */
/** The script's own folder in shell: `$(dirname "$0")`, `BASH_SOURCE`, or a variable set from either; never `dirname` of another path. */
function dirExpression(content: string): string {
  const assigned = new RegExp(String.raw`^\s*(?:export\s+|local\s+|readonly\s+|declare\s+\S+\s+)?([A-Za-z_][A-Za-z0-9_]*)=.*(?:${OWN_DIRNAME}|\$\{BASH_SOURCE(?:\[0\])?%\/\*\})`, 'gm');
  const vars = [...content.matchAll(assigned)].map((m) => m[1]!);
  return [OWN_DIRNAME, String.raw`\$\{BASH_SOURCE(?:\[0\])?%\/\*\}`, ...vars.map((v) => String.raw`\$\{?${v}\}?`)].join('|');
}

/**
 * The first line that climbs above the script's own folder from its location, like the repo-root
 * idiom `ROOT="$(cd "$(dirname "$0")/../.." && pwd)"`: once moved into the store, that path is gone.
 */
function climbingLine(content: string): { line: number; text: string } | undefined {
  // From its own folder (`$(dirname "$0")/..`, `__dirname, '..'`), or a relative `source ../`, `require('../')` or import.
  const climbs = new RegExp(`(?:(?:${dirExpression(content)})"?\\/|__dirname\\s*,\\s*["']|${SOURCE_CMD}|(?:from|require\\(|import\\()\\s*["'])\\.\\.(?:[\\/"'\\s)]|$)`);
  const lines = content.split('\n');
  const at = lines.findIndex((line) => climbs.test(line));
  return at < 0 ? undefined : { line: at + 1, text: lines[at]!.trim().slice(0, 120) };
}

/** A script that only works where it is now: adoption leaves it in place unless the move was asked for. */
export class ScriptStaysError extends Error {}

/** Why a script must stay in the repository (the repo-root idiom), naming the file and line, or undefined. */
function climbIssue(file: string, content: string): string | undefined {
  const climb = climbingLine(content);
  return climb && `${file} line ${climb.line} reaches above its own folder (${climb.text}). In the scripts folder that path no longer leads to the repository; a routine runs in the project, so use paths relative to the working directory, or move it by hand.`;
}

/** For a script's card: why adoption would leave it where it is, by the same check the move runs. */
async function stayIssue(abs: string, content: string): Promise<string | undefined> {
  try {
    await withSiblings(basename(abs), content, diskSource(dirname(abs)));
    return undefined;
  } catch (error) {
    return error instanceof ScriptStaysError ? error.message : undefined;
  }
}

const isGlob = (ref: string) => /[*?]/.test(ref);
/** A shell glob over relative paths as a regex: `*` and `?` never cross a `/`. */
const globRe = (glob: string) => new RegExp(`^${glob.split(/([*?])/).map((part) => (part === '*' ? '[^/]*' : part === '?' ? '[^/]' : esc(part))).join('')}$`);

function folderRefs(content: string): string[] {
  const dirExpr = dirExpression(content);
  const refs = new Set<string>();
  const add = (ref: string | undefined) => { const clean = ref?.replace(/^\.\//, '').replace(/["']+$/, ''); if (clean) refs.add(clean); };
  for (const m of content.matchAll(new RegExp(`(?:${dirExpr})"?\\/"?([A-Za-z0-9._\\/*?-]+)`, 'g'))) add(m[1]);
  for (const m of content.matchAll(/__dirname\s*,\s*["']([A-Za-z0-9._\/-]+)["']/g)) add(m[1]);
  for (const m of content.matchAll(new RegExp(`${SOURCE_CMD}(\\.\\.?\\/[A-Za-z0-9._\\/-]+)`, 'gm'))) add(m[1]);
  for (const m of content.matchAll(/(?:from|require\(|import\()\s*["'](\.\.?\/[^"']+)["']/g)) add(m[1]);
  return [...refs];
}

/**
 * The script and the helper files it loads from its folder (subfolders included), by relative
 * path. Throws, naming the file, when a helper is outside its folder or cannot be found: a helper
 * is never left behind silently (review of #3043).
 */
async function withSiblings(name: string, content: string, source: ScriptSource): Promise<Map<string, string>> {
  const files = new Map([[name, content]]);
  if (!loadsSiblings(content)) return files;
  const names = (await source.list()).filter((n) => n !== name);
  const queue: Array<[string, string]> = [[name, content]];
  while (queue.length) {
    const [file, text] = queue.shift()!;
    const base = file.split('/').slice(0, -1).join('/');
    const within = (rel: string) => (base ? `${base}/${rel}` : rel);
    for (const candidate of names) {
      if (files.has(candidate)) continue;
      const rel = base ? (candidate.startsWith(`${base}/`) ? candidate.slice(base.length + 1) : undefined) : candidate;
      if (rel === undefined || !mentions(text, rel)) continue;
      const body = await source.read(candidate);
      if (body === undefined) continue;
      if (files.size >= 20) throw new ScriptStaysError(`${name} loads more than 20 files. Move it by hand, with what it loads.`);
      files.set(candidate, body);
      if (loadsSiblings(body)) queue.push([candidate, body]);
    }
    const climb = climbIssue(file, text);
    if (climb) throw new ScriptStaysError(climb);
    for (const ref of folderRefs(text)) {
      if (ref.split('/').includes('..')) throw new ScriptStaysError(`${name} loads files outside its folder (${ref}). Move it by hand, with what it loads.`);
      const path = within(ref);
      if (isGlob(ref)) {
        // Every file the glob matches goes with the script, so it is moved and pinned (review of #3043).
        for (const candidate of names.filter((n) => !files.has(n) && globRe(path).test(n))) {
          const body = await source.read(candidate);
          if (body === undefined) continue;
          if (files.size >= 20) throw new ScriptStaysError(`${name} loads more than 20 files. Move it by hand, with what it loads.`);
          files.set(candidate, body);
          if (loadsSiblings(body)) queue.push([candidate, body]);
        }
        continue;
      }
      const found = files.has(path) || [...files.keys()].some((known) => known.replace(/\.[^./]+$/, '') === path);
      if (!found) throw new ScriptStaysError(`${name} loads ${ref}, which cezar could not find beside it. Move it by hand, with what it loads.`);
    }
  }
  return files;
}

/**
 * The stored files a stored script loads, as store paths, pinned with it: helpers in its folder
 * (named, or matched by a glob) and other stored scripts it names through `$CEZ_SCRIPTS_DIR/…`.
 * Only the literal `$CEZ_SCRIPTS_DIR` is followed: an alias (`S="$CEZ_SCRIPTS_DIR"; source "$S/x.sh"`)
 * is not. Past 20 helpers one more is returned: it has no pin, so the routine pauses for approval
 * instead of skipping the rest silently (and approval refuses more than 20 pins).
 */
const HELPER_CAP = 20;
export function storeHelpers(path: string): string[] {
  const listings = new Map<string, string[]>();
  const listed = (top: string) => listings.get(top) ?? listings.set(top, listDisk(join(scriptsDir(), top)).map((rel) => `${top}/${rel}`).filter(isStorePath)).get(top)!;
  const helpers: string[] = [];
  const seen = new Set([path]);
  const queue = [path];
  while (queue.length && helpers.length <= HELPER_CAP) {
    const from = queue.shift()!;
    const text = readStoreFile(from)?.toString('utf8');
    if (!text) continue;
    const found: string[] = [];
    for (const m of text.matchAll(new RegExp(`\\$\\{?${ROUTINE_SCRIPTS_ENV}\\}?"?\\/"?([A-Za-z0-9._\\/*?-]+)`, 'g'))) {
      const ref = m[1]!.replace(/["']+$/, '');
      found.push(...(isGlob(ref) ? listed(ref.split('/')[0]!).filter((p) => globRe(ref).test(p)) : [ref]));
    }
    if (loadsSiblings(text)) {
      const base = from.split('/').slice(0, -1).join('/');
      const candidates = listed(from.split('/')[0]!).filter((p) => p.startsWith(`${base}/`));
      found.push(...candidates.filter((c) => mentions(text, c.slice(base.length + 1))));
      for (const ref of folderRefs(text)) if (isGlob(ref)) found.push(...candidates.filter((c) => globRe(`${base}/${ref}`).test(c)));
    }
    for (const file of found) {
      if (helpers.length > HELPER_CAP) break;
      if (seen.has(file) || !isStorePath(file) || !readStoreFile(file)) continue;
      seen.add(file);
      helpers.push(file);
      queue.push(file);
    }
  }
  return helpers;
}

/** Store paths for a group: one file takes a free name; a group keeps its names, or is refused. */
function storePathsFor(project: string, files: Map<string, string>, reserved: ReadonlyMap<string, string> = new Map()): Map<string, string> {
  const held = (path: string) => reserved.get(path) ?? readStoreFile(path)?.toString('utf8');
  const paths = new Map<string, string>();
  const safe = (name: string) => name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '') || 'script.sh';
  if (files.size === 1) {
    const [name, content] = [...files][0]!;
    const clean = safe(name);
    const dot = clean.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ''];
    for (let n = 1; n < 100; n++) {
      const path = `${project}/${n === 1 ? stem : `${stem}-${n}`}${ext}`;
      const existing = held(path);
      if (existing === undefined || existing === content) return new Map([[name, path]]);
    }
    throw new Error('Too many scripts with this name.');
  }
  for (const [name, content] of files) {
    if (name.split('/').some((part) => safe(part) !== part)) throw new Error(`${name} has a name the scripts folder cannot keep. Rename it first.`);
    const path = `${project}/${name}`;
    const existing = held(path);
    if (existing !== undefined && existing !== content) throw new Error(`cezar’s scripts already hold a different ${name}. Rename one of them first.`);
    paths.set(name, path);
  }
  return paths;
}

export function storeProjectKey(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '') || 'project';
}

/** One script moved into the store: the project path it came from, where it went, and its content's hash. */
export interface ScriptMove {
  from: string;
  to: string;
  sha256: string;
  /** A helper the script at `of` (a store path) loads; it is not named in the command. */
  of?: string;
}

/**
 * Move the scripts a command runs from a project's `.ai/cezar/` into the store, with the sibling
 * files they load, and rewrite exactly those words to `$CEZ_SCRIPTS_DIR/…`.
 *
 * Where each script is read from:
 * - `copy`: the copy the user picked for the ONE script at `copy.path` (Restore);
 * - `from`: a converter's own worktree and branch, before the checkout (conversion apply);
 * - otherwise the file named, as it is on disk now.
 * A script found nowhere is left as it is and reported missing. A script that only works where it is
 * (the repo-root idiom) is left as it is and reported in `notMoved`, unless `strict` (an explicit
 * Move, Restore or conversion apply), which refuses it.
 */
export async function adoptPrepareScripts(prepare: AutomationPrepare, options: {
  root: string;
  project: string;
  author: RoutineScriptAuthor;
  copy?: { path: string; copy: RoutineScriptCopy };
  from?: { runId?: string; branches?: readonly string[] };
  strict?: boolean;
}): Promise<{ prepare: AutomationPrepare; moved: string[]; moves: ScriptMove[]; missing: string[]; notMoved: Array<{ path: string; reason: string }> }> {
  const words = projectWords(prepare.run, options.root);
  const replacements: Array<{ start: number; end: number; text: string }> = [];
  const moves: ScriptMove[] = [];
  const missing: string[] = [];
  const notMoved: Array<{ path: string; reason: string }> = [];
  const planned: Array<{ files: Map<string, string>; paths: Map<string, string>; label: string }> = [];
  /** Store paths this call will write, with their content, so two scripts never take one name. */
  const reserved = new Map<string, string>();
  const project = storeProjectKey(options.project);
  for (const word of words) {
    const rel = posixRel(options.root, word.abs);
    const name = basename(word.abs);
    let found: { content: string; source: ScriptSource; label: string } | undefined;
    if (options.copy && options.copy.path === rel) {
      const inner = repoPathOf(word.abs);
      const source = inner ? copySource(options.root, inner, options.copy.copy) : undefined;
      if (source) found = { content: options.copy.copy.content, source, label: `${options.copy.copy.source} ${options.copy.copy.ref}` };
    }
    if (!found && options.from) {
      const own = await converterScriptSource(options.root, rel, options.from);
      const content = own ? await own.source.read(name) : undefined;
      if (own && content !== undefined) found = { content, source: own.source, label: own.label };
    }
    if (!found) {
      const source = diskSource(dirname(word.abs));
      const content = await source.read(name);
      if (content !== undefined) found = { content, source, label: rel };
    }
    if (!found) { missing.push(rel); continue; }
    let files: Map<string, string>;
    try { files = await withSiblings(name, found.content, found.source); }
    catch (error) {
      if (options.strict || !(error instanceof ScriptStaysError)) throw error;
      notMoved.push({ path: rel, reason: error.message });
      continue;
    }
    const paths = storePathsFor(project, files, reserved);
    for (const [file, content] of files) reserved.set(paths.get(file)!, content);
    planned.push({ files, paths, label: found.label });
    const to = paths.get(name)!;
    replacements.push({ start: word.start, end: word.end, text: `"$${ROUTINE_SCRIPTS_ENV}/${to}"` });
    moves.push({ from: rel, to, sha256: sha256(found.content) });
    const relDir = rel.split('/').slice(0, -1).join('/');
    for (const [file, content] of files) {
      if (file !== name) moves.push({ from: relDir ? `${relDir}/${file}` : file, to: paths.get(file)!, sha256: sha256(content), of: to });
    }
  }
  // Every script is read and checked first, then all are written in one commit: a refusal, or a
  // failing git, leaves the store as it was.
  if (planned.length) {
    await writeStoreFiles(planned.flatMap(({ files, paths }) => [...files].map(([file, content]) => ({ path: paths.get(file)!, content }))), options.author,
      planned.map(({ files, label }) => `Move ${[...files.keys()].join(', ')} from ${label}`).join('; '));
  }
  let run = prepare.run;
  for (const r of replacements.sort((a, b) => b.start - a.start)) run = run.slice(0, r.start) + r.text + run.slice(r.end);
  return { prepare: { ...prepare, run }, moved: moves.filter((m) => !m.of).map((m) => m.to), moves, missing, notMoved };
}

/** Whether a command still runs something from a project's `.ai/cezar/`. */
export function runsProjectScript(run: string, root: string): boolean {
  return projectWords(run, root).length > 0;
}
