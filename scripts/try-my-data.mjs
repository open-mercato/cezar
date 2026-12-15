#!/usr/bin/env node
// `npm run new-view:try-my-data [-- --reset | --delete]`: the new view on a throwaway snapshot of the
// user's REAL cezar state (.ai/specs/2026-11-26-manager-workspace/TRY-ON-MY-DATA.md). The first run
// copies the cezar home and each registered project's `.ai/cezar` into ~/.cache/cez/new-view-trial,
// with each repo as a `git clone --shared --no-checkout` (objects borrowed read-only, no working-tree
// files checked out), and rewrites every path to the copies. Later runs reuse that copy; `--reset`
// rebuilds it, `--delete` removes it. The server runs CEZ_DRY_RUN=1 + CEZ_TRIAL=1: only the AI sort
// and manager chat turns reach the real agent CLIs. With --publish-reviews, an explicit review
// card click reaches GitHub. --forge-actions adds explicit merges. The original home and
// checkouts stay separate.

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, constants, cpSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const log = (line) => console.log(`try-my-data: ${line}`);
const fail = (line) => {
  console.error(`try-my-data: ${line}`);
  process.exit(1);
};

const realHome = path.resolve(process.env.CEZ_HOME || path.join(homedir(), '.cezar'));
const trialDir = path.resolve(option('--snapshot') ?? path.join(homedir(), '.cache', 'cez', 'new-view-trial'));
const trialHome = path.join(trialDir, 'home');
const marker = path.join(trialDir, 'trial.json');
const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep);

if (inside(trialDir, realHome) || inside(realHome, trialDir)) fail(`the snapshot (${trialDir}) and the cezar home (${realHome}) must not contain each other`);

if (flag('--delete') || flag('--reset')) {
  if (existsSync(trialDir)) {
    if (!existsSync(marker) && readdirSync(trialDir).length > 0) fail(`${trialDir} is not a trial snapshot (no trial.json); not deleting it`);
    rmSync(trialDir, { recursive: true, force: true });
    log(`deleted the trial copy at ${trialDir}`);
  }
  if (flag('--delete')) process.exit(0);
}

// ---- snapshot ------------------------------------------------------------------------------------

/** Home entries a trial must not carry: caches, installs, other processes' runtime, and secrets a
 *  copy could rotate or act on (managed agent logins, phone pairing, tracker credentials). */
const HOME_SKIP = new Set([
  'tmp', 'bin', 'cache', 'logs', 'runtime', 'instances', 'versions', 'agent-homes', 'codex-restricted',
  'relay', 'tracker-connections', 'opencode-servers', 'pr-checkouts', 'telemetry', 'server.json', 'server-instances', 'desktop-window.json',
]);
/** A project's `.ai/cezar` without its worktrees (gigabytes of checkouts) or scratch. */
const DATA_SKIP = new Set(['worktrees', 'tmp']);

const clonefile = { recursive: true, mode: constants.COPYFILE_FICLONE, errorOnExist: false, force: true };

function copyTree(from, to, skipTop) {
  cpSync(from, to, {
    ...clonefile,
    filter: (src) => {
      const st = lstatSync(src, { throwIfNoEntry: false });
      // A symlink would point back into the real state; a lock or temp file belongs to a live process.
      if (!st || st.isSymbolicLink()) return false;
      const rel = path.relative(from, src);
      if (!rel) return true;
      const top = rel.split(path.sep)[0];
      if (skipTop.has(top) || top.startsWith('versions.')) return false;
      return !/\.(tmp|lock)$/.test(src) && !/\.\d+\.[0-9a-f]+\.tmp$/.test(src);
    },
  });
}

const git = (cwd, gitArgs) => spawnSync('git', gitArgs, { cwd, encoding: 'utf8' });

/** A `--shared --no-checkout` clone borrows the real repo's objects read-only without writing any
 *  source files. Every local branch and remote ref is mirrored, remotes get an unpushable push URL,
 *  and an empty sparse-checkout keeps `git status` clean and any mock worktree empty too. */
function cloneRepo(real, copy) {
  const cloned = git(repoRoot, ['clone', '--quiet', '--shared', '--no-checkout', real, copy]);
  if (cloned.status !== 0) return false;
  git(copy, ['remote', 'remove', 'origin']);
  git(copy, ['fetch', '--quiet', '--no-tags', '--update-head-ok', real, '+refs/heads/*:refs/heads/*', '+refs/remotes/*:refs/remotes/*', '+refs/tags/*:refs/tags/*']);
  const remotes = git(real, ['remote', '-v']).stdout.split('\n');
  for (const line of remotes) {
    const match = /^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line);
    if (!match) continue;
    git(copy, ['remote', 'add', match[1], match[2]]);
    git(copy, ['remote', 'set-url', '--push', match[1], 'trial-copy-cannot-push']);
  }
  const head = git(real, ['symbolic-ref', '--quiet', 'HEAD']).stdout.trim();
  const rev = git(real, ['rev-parse', '--verify', '--quiet', 'HEAD']).stdout.trim();
  if (head) git(copy, ['symbolic-ref', 'HEAD', head]);
  else if (rev) git(copy, ['update-ref', '--no-deref', 'HEAD', rev]);
  const infoDir = path.join(copy, '.git', 'info');
  mkdirSync(infoDir, { recursive: true });
  git(copy, ['config', 'core.sparseCheckout', 'true']);
  writeFileSync(path.join(infoDir, 'sparse-checkout'), '/*\n!/*\n');
  appendFileSync(path.join(infoDir, 'exclude'), '\n.ai/cezar/\n');
  if (rev) git(copy, ['read-tree', '-mu', 'HEAD']);
  return true;
}

function dirBytes(root) {
  let total = 0;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const st = lstatSync(full, { throwIfNoEntry: false });
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(full);
      else if (st.isFile()) total += typeof st.blocks === 'number' && st.blocks > 0 ? st.blocks * 512 : st.size;
    }
  };
  if (existsSync(root)) walk(root);
  return total;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** Atomically replace `file` via a sibling temp file, avoiding read-only chmod races on `file`. */
function writeFileAtomic(file, content) {
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  try {
    renameSync(tmp, file);
  } catch (err) {
    if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
      try {
        rmSync(file, { force: true });
        renameSync(tmp, file);
        return;
      } catch {
        // Fall through to clean up the temp file and surface the original error.
      }
    }
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** Every `*.json` under `dir` (no NDJSON logs), with each real path swapped for its copy. */
function rewritePaths(dir, swaps, skipFiles = new Set()) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) rewritePaths(file, swaps, skipFiles);
    else if (entry.isFile() && entry.name.endsWith('.json')) {
      if (skipFiles.has(file)) continue;
      // Read through one descriptor, close it, then atomically swap in a sibling temp file.
      const fd = openSync(file, 'r');
      let next;
      try {
        const st = fstatSync(fd);
        if (st.size >= 64 * 1024 * 1024) continue;
        const text = readFileSync(fd, 'utf8');
        next = text;
        for (const [from, to] of swaps) next = next.replace(from, to);
        if (next === text) continue;
      } finally {
        closeSync(fd);
      }
      writeFileAtomic(file, next);
    }
  }
}

/**
 * Keep every user agent account usable from the trial without copying credentials:
 * - rewrite project selection keys (`selections`) to the copied repo roots,
 * - keep every `configDir` pointing at the real profile directory (including `~/.cezar/agent-homes/...`),
 * - strip `managed` so removing an account inside the trial can never delete a real directory on disk.
 */
function prepareTrialAgentAccounts(accountsFile, repoSwaps, fromHome, toRealHome) {
  if (!existsSync(accountsFile)) return;
  const store = readJson(accountsFile, null);
  if (!store || typeof store !== 'object') return;
  let changed = false;
  if (Array.isArray(store.accounts)) {
    const trialAgentHomes = path.join(fromHome, 'agent-homes');
    const realAgentHomes = path.join(toRealHome, 'agent-homes');
    for (const account of store.accounts) {
      if (!account || typeof account !== 'object') continue;
      if (typeof account.configDir === 'string' && inside(account.configDir, trialAgentHomes)) {
        account.configDir = realAgentHomes + account.configDir.slice(trialAgentHomes.length);
        changed = true;
      }
      if ('managed' in account) {
        delete account.managed;
        changed = true;
      }
    }
  }
  if (repoSwaps.length > 0 && store.selections && typeof store.selections === 'object') {
    const nextSelections = {};
    for (const [key, val] of Object.entries(store.selections)) {
      let nextKey = key;
      for (const [from, to] of repoSwaps) nextKey = nextKey.replace(from, to);
      if (nextKey !== key) changed = true;
      nextSelections[nextKey] = val;
    }
    store.selections = nextSelections;
  }
  if (changed) writeJson(accountsFile, store);
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A path as JSON writes it, only where the whole segment matches: /a/shop never rewrites /a/shopfront. */
const swap = (from, to) => [new RegExp(`${escape(from)}(?=[/"\\\\]|$)`, 'g'), to];

const readJson = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};
const writeJson = (file, value) => {
  writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
};

function buildSnapshot() {
  if (!existsSync(path.join(realHome, 'config.json'))) fail(`no cezar home at ${realHome} (set CEZ_HOME or run cezar once first)`);
  const building = `${trialDir}.building`;
  rmSync(building, { recursive: true, force: true });
  mkdirSync(building, { recursive: true });
  const started = Date.now();
  log(`copying ${realHome} …`);
  copyTree(realHome, path.join(building, 'home'), HOME_SKIP);

  const config = readJson(path.join(realHome, 'config.json'), {});
  const projects = [];
  const swaps = [];
  for (const project of Array.isArray(config.projects) ? config.projects : []) {
    if (!project?.id || !project?.root) continue;
    const copy = path.join(trialDir, 'repos', String(project.id).replace(/[^A-Za-z0-9._-]/g, '_'));
    const staged = path.join(building, path.relative(trialDir, copy));
    const real = path.resolve(project.root);
    let kind = 'missing';
    if (existsSync(real)) {
      kind = existsSync(path.join(real, '.git')) && cloneRepo(real, staged) ? 'git clone --shared --no-checkout' : 'data only';
      const data = path.join(real, '.ai', 'cezar');
      if (existsSync(data)) copyTree(data, path.join(staged, '.ai', 'cezar'), DATA_SKIP);
      else mkdirSync(staged, { recursive: true });
    }
    log(`  ${project.id}: ${kind}`);
    projects.push({ id: project.id, real, copy, kind });
    if (kind !== 'missing') swaps.push(swap(real, copy));
  }
  // Longest first, so a nested project root never loses to its parent's rewrite.
  swaps.sort((a, b) => b[0].source.length - a[0].source.length);
  const repoSwaps = [...swaps];
  swaps.push(swap(realHome, trialHome));
  const stagedAccountsFile = path.join(building, 'home', 'agent-accounts.json');
  rewritePaths(path.join(building, 'home'), swaps, new Set([stagedAccountsFile]));
  prepareTrialAgentAccounts(stagedAccountsFile, repoSwaps, trialHome, realHome);
  for (const project of projects) {
    const data = path.join(building, path.relative(trialDir, project.copy), '.ai', 'cezar');
    if (existsSync(data)) rewritePaths(data, swaps);
  }

  // Nothing in the copy runs on its own: no manager cadence, job, connector or automation.
  const managersFile = path.join(building, 'home', 'managers.json');
  const managers = readJson(managersFile, null);
  if (managers && Array.isArray(managers.managers)) {
    for (const manager of managers.managers) {
      manager.cronMinutes = 0;
      if (Array.isArray(manager.jobs)) for (const job of manager.jobs) job.enabled = false;
      delete manager.connectors;
      delete manager.bashAllow;
    }
    writeJson(managersFile, managers);
  }
  // A copied agent session id would resume the REAL transcript (in the agent's own config dir), and a
  // copied follow-up or usage-limit replay would wake a turn nobody asked for: the trial starts clean.
  const managersDir = path.join(building, 'home', 'managers');
  for (const entry of existsSync(managersDir) ? readdirSync(managersDir, { withFileTypes: true }) : []) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(managersDir, entry.name);
    const stateFile = path.join(dir, 'state.json');
    const state = readJson(stateFile, null);
    if (state && typeof state === 'object') {
      for (const key of ['sessionId', 'watchSessionId', 'sessionKey', 'parkedSessions', 'resume']) delete state[key];
      state.followups = [];
      writeJson(stateFile, state);
    }
    const goals = path.join(dir, 'goals');
    for (const goal of existsSync(goals) ? readdirSync(goals) : []) rmSync(path.join(goals, goal, 'session.json'), { force: true });
  }
  for (const project of projects) {
    const file = path.join(building, path.relative(trialDir, project.copy), '.ai', 'cezar', 'automations.json');
    const automations = readJson(file, null);
    if (!automations || !Array.isArray(automations.automations)) continue;
    for (const automation of automations.automations) automation.enabled = false;
    writeJson(file, automations);
  }
  // A project created in the trial lands in the copy, never in the real projects folder.
  const homeConfigFile = path.join(building, 'home', 'config.json');
  const homeConfig = readJson(homeConfigFile, {});
  homeConfig.projectsDir = path.join(trialDir, 'new-projects');
  writeJson(homeConfigFile, homeConfig);
  rmSync(path.join(building, 'home', 'config.json.bak'), { force: true });

  const sizeBytes = dirBytes(building);
  writeJson(path.join(building, 'trial.json'), { createdAt: new Date().toISOString(), realHome, sizeBytes, projects });
  rmSync(trialDir, { recursive: true, force: true });
  renameSync(building, trialDir);
  log(`snapshot ready in ${Math.round((Date.now() - started) / 1000)} s (${formatBytes(sizeBytes)}, no working trees) at ${trialDir}`);
}

if (!existsSync(marker)) buildSnapshot();
else {
  log(`reusing the trial copy from ${readJson(marker, {}).createdAt ?? '?'} (start over with --reset)`);
  // Older snapshots rewrote managed agent-homes into the trial copy; point them back to the real profile dirs.
  prepareTrialAgentAccounts(path.join(trialHome, 'agent-accounts.json'), [], trialHome, realHome);
}
if (flag('--snapshot-only')) process.exit(0);

// ---- boot ----------------------------------------------------------------------------------------

const { projects = [] } = readJson(marker, {});
const bootRepo = projects.find((project) => project.kind !== 'missing')?.copy;
if (!bootRepo) fail('no registered project to boot on');

const canListenOn = (port, host) =>
  new Promise((done) => {
    const probe = createServer();
    probe.once('error', (error) => done(error.code === 'EADDRNOTAVAIL' || error.code === 'EAFNOSUPPORT'));
    probe.once('listening', () => probe.close(() => done(true)));
    probe.listen(port, host);
  });
const canListen = async (port) => (await canListenOn(port, '127.0.0.1')) && (await canListenOn(port, '::1'));
const freePort = async (from) => {
  let port = from;
  while (!(await canListen(port))) port++;
  return port;
};
const apiPort = await freePort(4421);
const webPort = await freePort(5273);
const forgeActions = flag('--forge-actions');
const publishReviews = forgeActions || flag('--publish-reviews');

// Every inherited CEZ_* goes (a cezar task's shell carries its own), then the trial's switches.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CEZ_')));
Object.assign(env, {
  CEZ_HOME: trialHome,
  CEZ_DRY_RUN: '1',
  CEZ_TRIAL: '1',
  CEZ_API_PORT: String(apiPort),
  ...(publishReviews ? { CEZ_DEV_REVIEW_SECRET: randomBytes(32).toString('hex') } : {}),
  ...(forgeActions ? { CEZ_DEV_MERGE: '1' } : {}),
  CEZ_PROJECTS_DIR: path.join(trialDir, 'new-projects'),
  CEZ_TELEMETRY: '0',
  DO_NOT_TRACK: '1',
  CEZ_PUSH: '0',
  CEZ_RELAY: '0',
  CEZ_RELAY_KEEP_AWAKE: '0',
  CEZ_WEBHOOKS: '0',
  CEZ_WORKFLOW_WEBHOOKS: '0',
  CEZ_TERMINAL: '0',
  CEZ_SKILLS_AUTO_UPDATE: '0',
  CEZ_AGENT_VERSION_CHECK: '0',
  CEZ_MONITORING_PR_WATCH: '0',
  // The copied runs carry the real cockpit's task ids: never signal a process by them.
  CEZ_TASK_PROCESS_REAP: '0',
  CEZ_NO_BANNER: '1',
  // The preview is the fast loop for web tweaks: poll for edits so HMR survives a wedged macOS
  // fseventsd, which silently drops every file event (read by packages/web/vite.config.ts).
  CHOKIDAR_USEPOLLING: process.env.CHOKIDAR_USEPOLLING ?? '1',
});

const npmExecpath = process.env.npm_execpath;
const npmCli = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (script, extraArgs) => {
  const runArgs = ['run', script, '--', ...extraArgs];
  return npmExecpath
    ? spawn(process.execPath, [npmExecpath, ...runArgs], { cwd: repoRoot, stdio: 'inherit', env })
    : spawn(npmCli, runArgs, { cwd: repoRoot, stdio: 'inherit', env, shell: process.platform === 'win32' });
};

const server = run('dev:server', ['--port', String(apiPort), '--no-open', '--repo', bootRepo]);
const deadline = Date.now() + 30_000;
while (Date.now() < deadline) {
  if (server.exitCode !== null) break;
  try {
    if ((await fetch(`http://127.0.0.1:${apiPort}/api/v1/health`)).ok) break;
  } catch {
    // not listening yet
  }
  await new Promise((r) => setTimeout(r, 250));
}

const web = server.exitCode === null ? run('dev:web', ['--port', String(webPort), '--strictPort', ...(flag('--no-open') ? [] : ['--open', '/w'])]) : null;
log(`trial copy (CEZ_HOME=${trialHome}): tasks are dry runs, the AI sort and manager chats are real`);
if (publishReviews) log('Review cards publish to GitHub when you click Publish.');
if (forgeActions) log('Merge cards merge on GitHub when you click Merge.');
log(`new view → http://localhost:${webPort}/w   (API on ${apiPort}). Ctrl-C stops; --reset starts over.\n`);

const children = [server, web].filter(Boolean);
let shuttingDown = false;
const shutdown = (code) => {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  process.exitCode = code;
};
for (const child of children) child.on('exit', (code) => shutdown(code ?? 0));
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
