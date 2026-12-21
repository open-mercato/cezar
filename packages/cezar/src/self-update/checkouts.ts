/**
 * Finding cezar's OWN checkouts — the worktrees a developer might want the desktop app (or the
 * `cezar` launcher) to run instead of a published release. Nothing to configure: every
 * registered project whose tree holds the `@open-mercato/cezar` package is a cezar repo, and
 * `git worktree list` in it names every task branch cezar (or the developer) checked out. A
 * worktree is switchable once it is built (`dist/index.js` and the cockpit's `web/dist`); the
 * switch itself is `installCheckout` in installer.ts.
 */

import { execFile } from '../core/process-launch.ts';
import { cpSync, existsSync, readFileSync, realpathSync, renameSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { CezarCheckout as WireCheckout, CheckoutReview } from '@open-mercato/cezar-contract';

import { workspaceConfigPath } from '../paths.ts';
import { loadWorkspaceConfig } from '../workspace/config.ts';
import { runNpm } from './installer.ts';
import { isSymlinkedInstall, linkId, listLinks, PACKAGE_NAME, readManifest, suffixedLinkId } from './layout.ts';

const exec = promisify(execFile);

export interface CezarCheckout {
  /** The package root to link: `<worktree>/packages/cezar` (or the worktree itself for the
   *  single-package layout older branches have). */
  packageRoot: string;
  worktree: string;
  /** Branch name, or the worktree's directory name when HEAD is detached. */
  branch: string;
  version: string;
  built: boolean;
  /** The id this checkout has (when linked) or would get (when not yet). */
  id: string;
  linked: boolean;
  commit: { sha: string; subject: string; at: string } | null;
  builtAt: string | null;
  /** Built, but the last commit is newer than the build. */
  stale: boolean;
  /** Linked, but built again since its copy was installed: switching to it re-installs. */
  outdated: boolean;
  /** The cezar task that owns the worktree, from the repo's own run index. */
  task: { id: string; title: string; status: string } | null;
  /** Internal task metadata from `runs.json` used by `foldDevelopmentCheckouts`. */
  taskWorkflow?: string | null;
  hasBranchChanges?: boolean | undefined;
  taskPr?: number | null;
}

function packageVersion(dir: string): string | null {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: unknown; version?: unknown };
    return pkg.name === PACKAGE_NAME && typeof pkg.version === 'string' ? pkg.version : null;
  } catch {
    return null;
  }
}

/** The cezar package root inside a checkout, or null when the tree is not cezar's. */
export function cezarPackageRoot(worktree: string): string | null {
  for (const dir of [join(worktree, 'packages', 'cezar'), worktree]) {
    if (packageVersion(dir)) return dir;
  }
  return null;
}

export function isBuilt(packageRoot: string): boolean {
  return existsSync(join(packageRoot, 'dist', 'index.js')) && existsSync(join(packageRoot, 'web', 'dist', 'index.html'));
}

/** When the server build was last written — the older of the two halves would be more honest,
 *  but `npm run build` writes both in one go and the server is what a restart picks up. */
function builtAtOf(packageRoot: string): string | null {
  try {
    return statSync(join(packageRoot, 'dist', 'index.js')).mtime.toISOString();
  } catch {
    return null;
  }
}

/** HEAD's sha, subject and commit time. Null when git cannot answer. */
async function lastCommit(worktree: string): Promise<{ sha: string; subject: string; at: string } | null> {
  try {
    const { stdout } = await exec('git', ['log', '-1', '--format=%h%x1f%cI%x1f%s'], { cwd: worktree, timeout: 5_000 });
    const [sha, at, subject] = stdout.trim().split('\x1f');
    return sha && at ? { sha, subject: subject ?? '', at: new Date(at).toISOString() } : null;
  } catch {
    return null;
  }
}

interface TaskRow {
  id: string;
  title: string;
  status: string;
  workflow: string | null;
  worktree: string | null;
  branch: string | null;
  hasBranchChanges: boolean | undefined;
  pr: number | null;
}

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function prFromUrl(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /\/(?:pull|merge_requests)\/(\d+)(?:[/?#]|$)/.exec(value);
  return match ? Number(match[1]) : null;
}

/** Exported for tests. */
export function taskPrOf(row: Record<string, unknown>, title: string): number | null {
  const markerPr = row.markerRefs && typeof row.markerRefs === 'object'
    ? positiveInt((row.markerRefs as Record<string, unknown>).pr)
    : null;
  const headPr = row.prHead && typeof row.prHead === 'object'
    ? positiveInt((row.prHead as Record<string, unknown>).number)
    : null;
  const refPr = Array.isArray(row.prRefs) && row.prRefs.length > 0 && row.prRefs[0] && typeof row.prRefs[0] === 'object'
    ? positiveInt((row.prRefs[0] as Record<string, unknown>).number)
    : null;
  const titleMatch = /^(?:(?:re-?)?review\s+pr\s+#?(\d+)\b|(\d+):\s*(?:re-?)?review)/i.exec(title.trim());
  const titlePr = titleMatch ? Number(titleMatch[1] ?? titleMatch[2]) : null;
  return (
    positiveInt(row.prNumber) ??
    markerPr ??
    headPr ??
    prFromUrl(row.pullRequestUrl) ??
    prFromUrl(row.referencedPullRequestUrl) ??
    refPr ??
    titlePr
  );
}

/** Exported for tests. */
export function taskHasBranchChanges(row: Record<string, unknown>): boolean | undefined {
  if (row.readOnly === true || row.enforceReadOnly === true) return false;
  if (row.diffStat && typeof row.diffStat === 'object') {
    const stat = row.diffStat as Record<string, unknown>;
    const files = typeof stat.files === 'number' ? stat.files : 0;
    const adds = typeof stat.adds === 'number' ? stat.adds : 0;
    const dels = typeof stat.dels === 'number' ? stat.dels : 0;
    return files > 0 || adds > 0 || dels > 0;
  }
  return undefined;
}

/** Workflows that never write: their checkouts fold before the first diffStat says so. */
const READ_ONLY_REVIEW_WORKFLOWS: ReadonlySet<string> = new Set(['review-pr']);
/** "Review …", "77: re-reviewing …" — a whole word, never "Reviewer avatars". */
const REVIEW_TITLE_RE = /^(?:\d+:\s*)?(?:re-?)?review(?:s|ed|ing)?\b/i;

const isReadOnlyReviewWorkflow = (workflow?: string | null): boolean => Boolean(workflow && READ_ONLY_REVIEW_WORKFLOWS.has(workflow));

function isReviewCheckoutTask(title: string, workflow?: string | null): boolean {
  return isReadOnlyReviewWorkflow(workflow) || REVIEW_TITLE_RE.test(title.trim());
}

/** The display fields of a repo's run index (`.ai/cezar/runs.json`), read leniently: this is a
 *  label lookup, not the store — a row it cannot read is simply not a label. */
function tasksOf(root: string): TaskRow[] {
  try {
    const rows = JSON.parse(readFileSync(join(root, '.ai', 'cezar', 'runs.json'), 'utf8')) as unknown;
    if (!Array.isArray(rows)) return [];
    const str = (value: unknown) => (typeof value === 'string' && value ? value : null);
    return rows.flatMap((row: Record<string, unknown>) => {
      const id = str(row?.id);
      const title = str(row?.titleSummary) ?? str(row?.title) ?? str(row?.task);
      if (!id || !title) return [];
      const worktree = str(row.worktreePath);
      return [{
        id,
        title,
        status: str(row.status) ?? 'unknown',
        workflow: str(row.workflow),
        worktree: worktree ? real(worktree) : null,
        branch: str(row.branch),
        hasBranchChanges: taskHasBranchChanges(row),
        pr: taskPrOf(row, title),
      }];
    });
  } catch {
    return [];
  }
}

/** `git worktree list --porcelain` → [path, branch]. Never throws: not a repo is no worktrees. */
async function worktreesOf(root: string): Promise<{ path: string; branch: string | null }[]> {
  try {
    const { stdout } = await exec('git', ['worktree', 'list', '--porcelain'], { cwd: root, timeout: 5_000, maxBuffer: 4 * 1024 * 1024 });
    const out: { path: string; branch: string | null }[] = [];
    for (const block of stdout.split(/\n\n+/)) {
      const path = /^worktree (.+)$/m.exec(block)?.[1];
      if (!path || /^prunable/m.test(block)) continue;
      const ref = /^branch (.+)$/m.exec(block)?.[1];
      out.push({ path, branch: ref ? ref.replace(/^refs\/heads\//, '') : null });
    }
    return out;
  } catch {
    return [];
  }
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The branch a single checkout is on (`link` from a terminal), else its directory name. */
export async function branchOf(worktree: string): Promise<string> {
  try {
    const { stdout } = await exec('git', ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: worktree, timeout: 5_000 });
    if (stdout.trim()) return stdout.trim();
  } catch {
    // detached HEAD, or not a repo
  }
  return worktree.split(/[\\/]/).filter(Boolean).pop() ?? 'checkout';
}

/**
 * Every cezar checkout reachable from the project registry (and from existing links, so a repo
 * that was never registered but was linked once keeps showing its siblings), newest commit
 * first, each with what it takes to tell it apart: its task, its last commit, its build age.
 */
export async function discoverCheckouts(env: NodeJS.ProcessEnv = process.env): Promise<CezarCheckout[]> {
  const config = await loadWorkspaceConfig(workspaceConfigPath(env));
  const links = listLinks(env);
  const roots = [...config.projects.map((project) => project.root), ...links.map((link) => link.checkout).filter((p): p is string => !!p)];
  const seen = new Set<string>();
  const found: Omit<CezarCheckout, 'commit'>[] = [];
  for (const root of roots) {
    if (!existsSync(root) || !cezarPackageRoot(root)) continue;
    const trees = await worktreesOf(root);
    // Task worktrees live under the main checkout, whose run index names them.
    const tasks = trees.length > 0 ? tasksOf(trees[0]!.path) : [];
    for (const tree of trees) {
      const worktree = real(tree.path);
      if (seen.has(worktree)) continue;
      seen.add(worktree);
      const packageRoot = cezarPackageRoot(worktree);
      const version = packageRoot ? packageVersion(packageRoot) : null;
      if (!packageRoot || !version) continue;
      const branch = tree.branch ?? worktree.split(/[\\/]/).filter(Boolean).pop() ?? 'checkout';
      const link = links.find((entry) => entry.checkout === packageRoot);
      const task = tasks.find((row) => row.worktree === worktree) ?? (tree.branch ? tasks.find((row) => row.branch === tree.branch) : undefined);
      const built = isBuilt(packageRoot);
      const builtAt = built ? builtAtOf(packageRoot) : null;
      found.push({
        packageRoot,
        worktree,
        branch,
        version,
        built,
        builtAt,
        stale: false,
        // A legacy symlinked link runs the rebuild live; only a copy falls behind.
        outdated: !!(link && builtAt && builtAt > link.installedAt && !isSymlinkedInstall(link.id, env)),
        task: task ? { id: task.id, title: task.title, status: task.status } : null,
        ...(task ? { taskWorkflow: task.workflow, hasBranchChanges: task.hasBranchChanges, taskPr: task.pr } : {}),
        id: link?.id ?? '',
        linked: !!link,
      });
    }
  }
  assignUniqueIds(found, links, env);
  const out = await Promise.all(
    found.map(async (checkout): Promise<CezarCheckout> => {
      const commit = await lastCommit(checkout.worktree);
      const stale = !!(checkout.builtAt && commit && commit.at > checkout.builtAt);
      return { ...checkout, commit, stale };
    }),
  );
  // Newest work first: that is the branch a developer is most likely reaching for.
  return out.sort((a, b) => (b.commit?.at ?? '').localeCompare(a.commit?.at ?? ''));
}

/**
 * Collapses read-only review task worktrees and worktrees with no commits of their own into the
 * implementing checkout row for the same PR (matched by PR number or shared head commit SHA), or
 * hides them when no such implementing row exists. Linked checkouts, non-task worktrees and built
 * non-review worktrees stay.
 */
export function foldDevelopmentCheckouts(
  checkouts: readonly CezarCheckout[],
  prByBranch: ReadonlyMap<string, number>,
): WireCheckout[] {
  const kept: Array<{ checkout: CezarCheckout; pr: number | null; effectivePr: number | null; reviews: CheckoutReview[] }> = [];
  const foldable: Array<{ checkout: CezarCheckout; isReview: boolean; effectivePr: number | null }> = [];

  for (const checkout of checkouts) {
    const pr = prByBranch.get(checkout.branch) ?? null;
    const effectivePr = pr ?? checkout.taskPr ?? null;
    const isReview = Boolean(checkout.task && isReviewCheckoutTask(checkout.task.title, checkout.taskWorkflow));
    // Only a read-only workflow folds before its first diffStat: a review-ish title may still write code.
    const shouldFoldOrHide =
      !checkout.linked &&
      checkout.task !== null &&
      ((isReadOnlyReviewWorkflow(checkout.taskWorkflow) && checkout.hasBranchChanges !== true) || checkout.hasBranchChanges === false);
    // A non-review row is hidden only when it also holds no build: a built one can still be run.
    if (shouldFoldOrHide && (isReview || !checkout.built)) {
      foldable.push({ checkout, isReview, effectivePr });
    } else {
      kept.push({ checkout, pr, effectivePr, reviews: [] });
    }
  }

  for (const { checkout, isReview, effectivePr } of foldable) {
    if (!isReview || !checkout.task) continue;
    const target =
      (effectivePr !== null
        ? kept.find((entry) => entry.effectivePr === effectivePr && entry.checkout.task !== null)
        : undefined) ??
      (checkout.commit?.sha
        ? kept.find(
            (entry) =>
              entry.checkout.task !== null &&
              entry.effectivePr !== null &&
              entry.checkout.commit?.sha === checkout.commit!.sha,
          )
        : undefined);
    if (target) {
      target.reviews.push({
        id: checkout.task.id,
        title: checkout.task.title,
        status: checkout.task.status,
        branch: checkout.branch,
      });
    }
  }

  return kept.map(({ checkout, pr, reviews }) => ({
    id: checkout.id,
    branch: checkout.branch,
    version: checkout.version,
    worktree: checkout.worktree,
    built: checkout.built,
    linked: checkout.linked,
    commit: checkout.commit,
    builtAt: checkout.builtAt,
    stale: checkout.stale,
    outdated: checkout.outdated,
    task: checkout.task,
    pr,
    ...(reviews.length > 0 ? { reviews } : {}),
  }));
}

/**
 * Give every unlinked checkout an id no other checkout or install answers to: `apply` resolves a
 * target by id, so two clones on `main` (or `cez/foo` beside `cez-foo`) sharing
 * `<version>+main` would let a pick of one build and run the other. Links keep theirs; the
 * first unlinked checkout on a slug keeps the plain id, later ones get `planLink`'s
 * path-hash suffix — which `linkDiscovered` then passes back so the link lands under it.
 */
function assignUniqueIds(found: Omit<CezarCheckout, 'commit'>[], links: { id: string; checkout?: string }[], env: NodeJS.ProcessEnv): void {
  const owner = new Map<string, string>();
  for (const link of links) owner.set(link.id, link.checkout ?? '');
  for (const checkout of found) {
    if (checkout.linked) continue;
    const base = safeLinkId(checkout.version, checkout.branch);
    if (!base) continue;
    // Taken by another checkout, or by any install on disk (`+local` builds included).
    const taken = owner.get(base) ?? (readManifest(base, env) ? '' : undefined);
    checkout.id = taken === undefined || taken === checkout.packageRoot ? base : safeSuffixed(base, checkout.packageRoot);
    if (checkout.id) owner.set(checkout.id, checkout.packageRoot);
  }
}

function safeSuffixed(base: string, packageRoot: string): string {
  try {
    return suffixedLinkId(base, packageRoot);
  } catch {
    return '';
  }
}

function safeLinkId(version: string, branch: string): string {
  try {
    return linkId(version, branch);
  } catch {
    return '';
  }
}

/** `npm install` is due when the checkout has never installed, or its lockfile changed since. An
 *  empty `node_modules` is not an install: without one, a task worktree resolves its workspace
 *  packages from the parent checkout's `node_modules`, i.e. another branch's code. */
function needsInstall(worktree: string): boolean {
  const marker = join(worktree, 'node_modules', '.package-lock.json');
  if (!existsSync(marker)) return true;
  try {
    return statSync(join(worktree, 'package-lock.json')).mtimeMs > statSync(marker).mtimeMs;
  } catch {
    return false;
  }
}

/**
 * Build a checkout so it can be linked: `npm install` when its dependencies are missing or out of
 * date, then the server and cockpit builds. The workspace layout skips the root `build`'s
 * `check:pack` tarball gate — it proves the release tarball, which a link never uses.
 */
export async function buildCheckout(
  checkout: Pick<CezarCheckout, 'worktree' | 'packageRoot'>,
  onLog: (line: string) => void,
  npm: typeof runNpm = runNpm,
): Promise<void> {
  const { worktree, packageRoot } = checkout;
  if (needsInstall(worktree)) {
    onLog(`npm install in ${worktree}`);
    await npm(['install', '--no-audit', '--no-fund'], worktree, onLog);
  }
  const scripts = (() => {
    try {
      return (JSON.parse(readFileSync(join(worktree, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
    } catch {
      return {};
    }
  })();
  const steps = packageRoot !== worktree && scripts['build:server'] && scripts['build:web'] ? ['build:server', 'build:web'] : ['build'];
  // A rebuild of the worktree cezar is running from empties the `web/dist` it serves (vite's
  // `emptyOutDir`): keep a copy, so a build that fails leaves the old cockpit, not none.
  const webDist = join(packageRoot, 'web', 'dist');
  const backup = join(packageRoot, 'web', '.dist-before-build');
  // Async: this runs inside the server (Settings → link a checkout), and a sync delete blocks it.
  await rm(backup, { recursive: true, force: true });
  if (existsSync(join(webDist, 'index.html'))) cpSync(webDist, backup, { recursive: true });
  try {
    for (const step of steps) {
      onLog(`npm run ${step} in ${worktree}`);
      await npm(['run', step], worktree, onLog);
    }
    if (!isBuilt(packageRoot)) throw new Error(`${worktree} built, but dist/index.js or web/dist is still missing`);
  } catch (error) {
    if (existsSync(backup) && !existsSync(join(webDist, 'index.html'))) {
      await rm(webDist, { recursive: true, force: true });
      renameSync(backup, webDist);
      onLog('the build failed — restored the previous cockpit build');
    }
    throw error;
  } finally {
    await rm(backup, { recursive: true, force: true }).catch(() => {});
  }
}
