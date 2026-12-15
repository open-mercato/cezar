/**
 * The managed install layout (PoC of the self-update design):
 *
 *   ~/.cezar/versions/<id>/                       one `npm install --prefix` tree per version
 *   ~/.cezar/versions/<id>/.cezar-install.json    manifest: version, source, installedAt
 *   ~/.cezar/versions/<id>/node_modules/@open-mercato/cezar/dist/index.js   the entry
 *   ~/.cezar/versions/current  →  <id>            the active version (a symlink; a junction on
 *                                                 Windows)
 *   ~/.cezar/bin/cezar, cez                       launchers that exec `current`'s entry
 *
 * `<id>` is the version string, plus `+local` for a build installed from a checkout so it never
 * collides with the registry release it was cut from.
 *
 * A LINKED checkout (`cezar link`, source `link`) is the development variant: a worktree's
 * `packages/cezar`, packed and installed into `versions/<version>+<branch>` like any local build
 * (`installCheckout` in installer.ts). It used to be a symlink into the worktree, which made the
 * installed server load its code and native modules from a task worktree that retention may
 * reclaim; a copy keeps every install self-contained. The manifest still names the checkout, so
 * discovery shows it as linked and switching to it again re-installs the newer build. Removing a
 * link removes the copy, never the checkout. Everything is under `cezarHomeDir()` so
 * `CEZ_HOME` keeps tests off the real home. Delete the whole directory and `cezar install`
 * rebuilds it — state, never configuration.
 */

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { z } from 'zod';

import { cezarHomeDir } from '../paths.ts';

export const PACKAGE_NAME = '@open-mercato/cezar';
export const CURRENT_LINK = 'current';
const MANIFEST_FILE = '.cezar-install.json';

export type InstallKind = 'managed' | 'global-npm' | 'npx' | 'checkout' | 'unknown';

export function versionsDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(cezarHomeDir(env), 'versions');
}

export function binDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(cezarHomeDir(env), 'bin');
}

/**
 * A version id becomes a DIRECTORY NAME under `versions/`, and `installSpec` `rm -rf`s the path
 * it resolves to — so an id that can climb out of `versions/` is a wipe of whatever it lands on.
 * The wire schema (`selfUpdateApplyRequestSchema`) bounds the charset but still admits `..`, and
 * npm rejecting `@open-mercato/cezar@..` today is a coincidence of npm's parser, not a guard we
 * own. Require a leading alphanumeric and forbid `..` outright: every real version id
 * (`0.12.0`, `0.12.0+local`, `0.12.0-nightly.20260927.60`) passes untouched.
 */
export function assertSafeId(id: string): string {
  if (!/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(id) || id.includes('..')) throw new Error(`invalid version id: ${id}`);
  return id;
}

export function versionDir(id: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(versionsDir(env), assertSafeId(id));
}

/** The entry file inside one installed version's tree. */
export function versionEntry(id: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(versionDir(id, env), 'node_modules', ...PACKAGE_NAME.split('/'), 'dist', 'index.js');
}

/** The entry the launcher execs: through `current`, so a swap never edits the launcher. */
export function currentEntry(env: NodeJS.ProcessEnv = process.env): string {
  return join(versionsDir(env), CURRENT_LINK, 'node_modules', ...PACKAGE_NAME.split('/'), 'dist', 'index.js');
}

const manifestSchema = z
  .object({
    version: z.string(),
    source: z.enum(['registry', 'local', 'link']),
    installedAt: z.string(),
    /** `link` only: the linked package root (`<worktree>/packages/cezar`) and its branch. */
    checkout: z.string().optional(),
    branch: z.string().optional(),
  })
  .passthrough();
export type InstallManifest = z.infer<typeof manifestSchema>;

export function readManifest(id: string, env: NodeJS.ProcessEnv = process.env): InstallManifest | null {
  try {
    const parsed = manifestSchema.safeParse(JSON.parse(readFileSync(join(versionDir(id, env), MANIFEST_FILE), 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeManifest(id: string, manifest: InstallManifest, env: NodeJS.ProcessEnv = process.env): void {
  const dir = versionDir(id, env);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** Directory id for a version from a given source — local builds get the `+local` suffix. */
export function installId(version: string, source: 'registry' | 'local'): string {
  return source === 'local' ? `${version}+local` : version;
}

export interface InstalledEntry extends InstallManifest {
  id: string;
  active: boolean;
}

/** Every complete install under `versions/` (a manifest AND an entry file), newest first. */
export function listInstalled(env: NodeJS.ProcessEnv = process.env): InstalledEntry[] {
  const dir = versionsDir(env);
  if (!existsSync(dir)) return [];
  const active = activeId(env);
  const out: InstalledEntry[] = [];
  for (const name of readdirSync(dir)) {
    if (name === CURRENT_LINK || name.startsWith('.')) continue;
    const manifest = readManifest(name, env);
    if (!manifest || !existsSync(versionEntry(name, env))) continue;
    out.push({ ...manifest, id: name, active: name === active });
  }
  return out.sort((a, b) => b.installedAt.localeCompare(a.installedAt));
}

/** Resolve an apply target to an installed entry: an exact id (`0.11.1+local`) first, else a
 *  REGISTRY install of that version — a local build never stands in for the published release
 *  it was cut from, or `cezar update` on a checkout would only ever re-activate the checkout. */
export function findInstalled(target: string, env: NodeJS.ProcessEnv = process.env): InstalledEntry | undefined {
  const installed = listInstalled(env);
  return installed.find((entry) => entry.id === target) ?? installed.find((entry) => entry.source === 'registry' && entry.version === target);
}

/** The id `current` points at, or null when nothing is activated. */
export function activeId(env: NodeJS.ProcessEnv = process.env): string | null {
  const link = join(versionsDir(env), CURRENT_LINK);
  // Read, never check-then-read: `readlink` on something that is not a link fails, and that
  // failure is what selects the text-file fallback.
  try {
    return basename(readlinkSync(link));
  } catch {
    try {
      return readFileSync(link, 'utf8').trim() || null;
    } catch {
      return null;
    }
  }
}

/**
 * Point `current` at `id`. Atomic on POSIX: the new link is created beside the old one and
 * renamed over it, so a reader never sees a missing `current`.
 *
 * Windows links with a JUNCTION — a directory link that needs no privilege, where a symlink
 * needs developer mode or elevation. Two things differ there: a junction's target must be
 * absolute (Node resolves a relative one against the working directory, not against the link),
 * and Windows will not rename a link over an existing one, so the old link is removed first.
 * The desktop shell does the same (`activate` in packages/desktop/src-tauri/src/lib.rs).
 */
/** Remove `current` itself — a junction, a symlink or the legacy text file — and never the
 *  version behind it: `unlink` and `rmdir` both act on a link, not through it. */
function removeLink(link: string): void {
  for (const remove of [unlinkSync, rmdirSync]) {
    try {
      remove(link);
      return;
    } catch {
      // Not that kind of entry, or not there at all: the next one, then the create decides.
    }
  }
}

export function activate(id: string, env: NodeJS.ProcessEnv = process.env): void {
  if (!existsSync(versionEntry(id, env))) throw new Error(`version ${id} is not installed`);
  const dir = versionsDir(env);
  const link = join(dir, CURRENT_LINK);
  const tmp = join(dir, `.${CURRENT_LINK}.${process.pid}.tmp`);
  if (process.platform === 'win32') {
    removeLink(link);
    symlinkSync(versionDir(id, env), link, 'junction');
    return;
  }
  rmSync(tmp, { force: true });
  symlinkSync(id, tmp, 'dir');
  renameSync(tmp, link);
}

export function removeInstalled(id: string, env: NodeJS.ProcessEnv = process.env): void {
  if (id === activeId(env)) throw new Error(`version ${id} is active — switch first`);
  // `rmSync` never follows symlinks, so a linked checkout loses its link, not its files.
  rmSync(versionDir(id, env), { recursive: true, force: true });
}

/** Build metadata for a branch name: `cez/cb28888e` → `cez-cb28888e`. */
export function branchSlug(branch: string): string {
  return branch
    .replace(/[^0-9A-Za-z-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

/** The id a linked checkout gets: `<version>+<branch slug>` — semver build metadata, so it
 *  orders as its version everywhere and still reads as the branch in every version list. */
export function linkId(version: string, branch: string): string {
  const slug = branchSlug(branch) || 'checkout';
  return assertSafeId(`${version}+${slug}`);
}

export interface LinkPlan {
  /** The checkout's package root, by real path. */
  root: string;
  version: string;
  id: string;
}

/**
 * Validate a built checkout's package root (the directory holding `@open-mercato/cezar`'s
 * package.json and `dist/index.js`) and pick the id it installs under. The same checkout keeps
 * its id; a DIFFERENT checkout that would get the same id gets a path-derived suffix instead.
 */
export function planLink(packageRoot: string, branch: string, env: NodeJS.ProcessEnv = process.env, preferredId?: string): LinkPlan {
  let root = resolve(packageRoot);
  try {
    root = realpathSync(root);
  } catch {
    // Missing: the package.json read below says so.
  }
  let pkg: { name?: unknown; version?: unknown } | null = null;
  try {
    pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name?: unknown; version?: unknown };
  } catch {
    pkg = null;
  }
  if (!pkg || pkg.name !== PACKAGE_NAME || typeof pkg.version !== 'string') throw new Error(`${root} is not a ${PACKAGE_NAME} package`);
  if (!existsSync(join(root, 'dist', 'index.js'))) throw new Error(`${root} is not built — run \`npm run build\` in the checkout first`);
  const version = pkg.version;

  // Discovery may already have told this checkout apart from a sibling on the same slug
  // (`preferredId`, the suffixed form): link it under the id the picker showed.
  const base = linkId(version, branch);
  const suffixed = suffixedLinkId(base, root);
  let id = preferredId === suffixed ? suffixed : base;
  const clash = readManifest(id, env);
  if (clash && clash.checkout !== root) id = suffixed;
  return { root, version, id };
}

/** After `keepId` installed: drop this checkout's older entries (its version or branch moved),
 *  never the active one. */
export function removeOtherLinks(root: string, keepId: string, env: NodeJS.ProcessEnv = process.env): void {
  const active = activeId(env);
  for (const entry of listLinks(env)) {
    if (entry.checkout === root && entry.id !== keepId && entry.id !== active) removeInstalled(entry.id, env);
  }
}

/** Whether an installed version's package is a symlink into a checkout — a link made before
 *  links became copies. Its code, native modules included, lives in that checkout. */
export function isSymlinkedInstall(id: string, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    return lstatSync(join(versionDir(id, env), 'node_modules', ...PACKAGE_NAME.split('/'))).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Every linked checkout, dangling ones included (a worktree that was removed) — `listInstalled`
 *  hides those, but they still need finding to be pruned or replaced. */
export function listLinks(env: NodeJS.ProcessEnv = process.env): InstalledEntry[] {
  const dir = versionsDir(env);
  if (!existsSync(dir)) return [];
  const active = activeId(env);
  const out: InstalledEntry[] = [];
  for (const name of readdirSync(dir)) {
    if (name === CURRENT_LINK || name.startsWith('.')) continue;
    const manifest = readManifest(name, env);
    if (manifest?.source === 'link') out.push({ ...manifest, id: name, active: name === active });
  }
  return out;
}

/** The id a checkout gets when `base` already belongs to another checkout or install. */
export function suffixedLinkId(base: string, packageRoot: string): string {
  return assertSafeId(`${base}.${shortHash(packageRoot)}`);
}

function shortHash(value: string): string {
  let hash = 5381;
  for (let i = 0; i < value.length; i++) hash = ((hash << 5) + hash + value.charCodeAt(i)) >>> 0;
  return hash.toString(36).slice(0, 6);
}

/**
 * How the running entry file was installed. Decides what the dialog offers:
 *   managed     → `~/.cezar/versions/…` — self-update works
 *   global-npm  → `npm i -g` prefix (`…/lib/node_modules/@open-mercato/cezar/…`) — update via npm
 *   npx         → the `_npx` cache — nothing to update in place; offer `cezar install`
 *   checkout    → a git checkout (`packages/cezar/dist/index.js` beside `src/`) — dev mode
 */
export function detectInstallKind(entry: string, env: NodeJS.ProcessEnv = process.env): InstallKind {
  const normalized = resolve(entry).split(sep).join('/');
  const managedRoot = resolve(versionsDir(env)).split(sep).join('/');
  if (normalized.startsWith(`${managedRoot}/`)) return 'managed';
  if (normalized.includes('/_npx/')) return 'npx';
  if (normalized.includes('/node_modules/')) return 'global-npm';
  // A checkout: dist/index.js with a sibling src/ (published tarballs ship no src/).
  const packageRoot = dirname(dirname(resolve(entry)));
  if (existsSync(join(packageRoot, 'src')) && existsSync(join(packageRoot, 'package.json'))) return 'checkout';
  return 'unknown';
}

/** Whether `entry` runs a source checkout's code — through its realpath, so a legacy symlinked
 *  link still counts, and through the manifest, so a linked checkout's installed copy does too. */
export function runsFromCheckout(entry: string, env: NodeJS.ProcessEnv = process.env): boolean {
  let real = entry;
  try {
    real = realpathSync(entry);
  } catch {
    // A missing entry keeps its own path.
  }
  if (detectInstallKind(real, env) === 'checkout') return true;
  let root = resolve(versionsDir(env));
  try {
    root = realpathSync(root);
  } catch {
    return false;
  }
  if (!resolve(real).startsWith(root + sep)) return false;
  const id = resolve(real).slice(root.length + 1).split(sep)[0] ?? '';
  try {
    return readManifest(id, env)?.source === 'link';
  } catch {
    return false; // an id that is not a safe directory name
  }
}

/** The package root (the directory holding package.json) for a running entry file. */
export function packageRootOf(entry: string): string {
  return dirname(dirname(resolve(entry)));
}
