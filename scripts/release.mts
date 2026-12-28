#!/usr/bin/env node
// Stable-release orchestrator (`node scripts/release.mts <bump>`) — the
// side-effect half of src/release/stable.ts, invoked by the manually-triggered
// `Release` workflow (.github/workflows/release.yml) after `npm run build`
// (spec .ai/specs/2026-07-18-npm-preview-publish.md, #482).
//
// Unlike the snapshot pipeline, this is the ONLY thing that ever moves the
// `latest` dist-tag, and it never runs from a push. The Release workflow calls it
// with `existing` after scripts/release-line.mts has committed the version bump to
// the release branch; the other bumps remain for local use. It stamps every manifest in the release set (intra-release
// dependencies kept as caret ranges so a stable cezar-cli follows compatible impl
// releases), then publishes them in DEPENDENCY ORDER — extension SDK, api-client, then the
// service, then the aliases — under `--tag latest` unless told otherwise. Publishing a dependent
// before its dependency would briefly advertise a version that is not on the
// registry yet.
//
// A manifest marked `private` is stamped but NOT published: it is part of the
// release — its version moves in lockstep and the pins against it are rewritten
// — without being on the registry. That is how a package can be consumed inside
// the workspace long before it is offered to anyone else.
//
// Publishes with --ignore-scripts: the workflow ran `npm run build` (whose last
// leg, check:pack, is the tarball-integrity gate) immediately before this.
// Artifacts are rebuilt after stamping so bundled adapter metadata and digests
// describe the versions being published.
//
// Publishes through npm Trusted Publishing: no token, only the job's OIDC identity. Without one
// (a local run, a job without `id-token: write`) it forces --dry-run; an npm too old for the
// exchange fails.
// The workflow reads `version`/`published` from $GITHUB_OUTPUT to tag the
// commit and cut the GitHub Release only on a real publish.
//
// `--dist-tag <tag>` overrides `latest`: the release-line workflow passes `latest-X.Y` for a
// backport to an older line (resolveStableDistTag), so it never moves `latest` backwards.
// A package whose version is already on the registry is skipped, so a re-run after a
// half-finished publish completes instead of failing on E403. `npm publish --tag` sets the dist-tag
// with the version, so `--verify-tag` only checks a skipped package carries it: trusted publishing
// covers `npm publish` alone, so a wrong tag fails the run with the command to fix it by hand. A failed
// publish is retried once: npm's provenance step reads a short-lived OIDC token, and that read
// fails transiently (IDENTITY_TOKEN_READ_ERROR half-published 0.16.2).
//
// Usage: node scripts/release.mts <patch|minor|major|existing> [--dry-run] [--dist-tag <tag>] [--verify-tag]
// Env override for tests: CEZ_RELEASE_ROOT (defaults to the repo root).

import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { adapterManifestWrites, writeAdapterManifests, rebuildReleaseArtifacts } from '../packages/cezar/src/release/artifacts.ts';
import { isAdapterKey, isPublishable, publishedManifest, type ManifestLike, type ReleaseManifests } from '../packages/cezar/src/release/manifests.ts';
import {
  computeStableVersion,
  isReleaseBump,
  stampStableManifests,
} from '../packages/cezar/src/release/stable.ts';
import {
  hasOidcIdentity,
  MIN_TRUSTED_PUBLISH_NPM,
  supportsTrustedPublishing,
} from '../packages/cezar/src/release/trusted-publish.ts';

type SetKey = keyof ReleaseManifests;
const KEYS: readonly SetKey[] = ['extensionSdk', 'telegram', 'slack', 'discord', 'contract', 'apiClient', 'cezar', 'alias', 'runAlias'];

const repoRoot = process.env.CEZ_RELEASE_ROOT
  ? path.resolve(process.env.CEZ_RELEASE_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The workspace root publishes nothing; every publishable manifest is named here explicitly.
const dirs: Record<SetKey, string> = {
  extensionSdk: path.join(repoRoot, 'packages/extension-sdk'),
  telegram: path.join(repoRoot, 'packages/chat-plugins/telegram'),
  slack: path.join(repoRoot, 'packages/chat-plugins/slack'),
  discord: path.join(repoRoot, 'packages/chat-plugins/discord'),
  contract: path.join(repoRoot, 'packages/contract'),
  apiClient: path.join(repoRoot, 'packages/api-client'),
  cezar: path.join(repoRoot, 'packages/cezar'),
  alias: path.join(repoRoot, 'alias-cezar'),
  runAlias: path.join(repoRoot, 'alias-cezar-run'),
};

const readManifest = (dir: string): ManifestLike => JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
const writeManifest = (dir: string, pkg: ManifestLike) =>
  writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');

const emitOutput = (result: Record<string, string | boolean>) => {
  console.log(`release result: ${JSON.stringify(result)}`);
  if (process.env.GITHUB_OUTPUT) {
    const lines = Object.entries(result).map(([k, v]) => `${k}=${v}`);
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`, 'utf8');
  }
};

const bump = (process.argv[2] ?? process.env.RELEASE_BUMP ?? '').trim();
if (!isReleaseBump(bump)) {
  console.error(`release: unknown bump "${bump}" — expected patch, minor, major, or existing.`);
  process.exit(1);
}

const manifests: ReleaseManifests = {
  extensionSdk: readManifest(dirs.extensionSdk),
  telegram: readManifest(dirs.telegram),
  slack: readManifest(dirs.slack),
  discord: readManifest(dirs.discord),
  contract: readManifest(dirs.contract),
  apiClient: readManifest(dirs.apiClient),
  cezar: readManifest(dirs.cezar),
  alias: readManifest(dirs.alias),
  runAlias: readManifest(dirs.runAlias),
};

// The service manifest is the base: it is the package whose version the release is named after.
const version = computeStableVersion(bump, manifests.cezar.version);
if (!version) {
  console.error(
    `release: cannot ${bump}-bump base version "${manifests.cezar.version}" — a stable release must start from a plain x.y.z.`,
  );
  process.exit(1);
}

const distTagIndex = process.argv.indexOf('--dist-tag');
const distTag = distTagIndex > 0 ? (process.argv[distTagIndex + 1] ?? '').trim() : 'latest';
if (!/^[a-z][a-z0-9.-]*$/.test(distTag)) {
  console.error(`release: invalid --dist-tag "${distTag}".`);
  process.exit(1);
}

let dryRun = process.argv.includes('--dry-run');
const verifyTag = process.argv.includes('--verify-tag');
if (!dryRun && !hasOidcIdentity(process.env)) {
  console.log('release: no GitHub OIDC identity (id-token: write) — forcing --dry-run.');
  console.log('release: see docs/publishing.md for the one-time admin setup.');
  dryRun = true;
}

const stamped = stampStableManifests(manifests, version);
const adapterWrites = adapterManifestWrites(dirs, manifests, stamped);
writeAdapterManifests(adapterWrites);
for (const key of KEYS) writeManifest(dirs[key], stamped[key]);
rebuildReleaseArtifacts(repoRoot);
// What reaches the registry drops workspace-only exports (publishedManifest) — only after the
// rebuild, which still resolves the SDK through `./source`; this checkout is never committed.
for (const key of KEYS) if (isPublishable(stamped[key])) writeManifest(dirs[key], publishedManifest(stamped[key]));
console.log(
  `release: stamped ${KEYS.map((key) => `${stamped[key].name}@${stamped[key].version}`).join(' + ')} for host ${version} (bump ${bump}, dist-tag ${distTag}${dryRun ? ', dry run' : ''})`,
);

// Provenance needs the job's OIDC token (permissions: id-token: write); only
// meaningful for a real publish from Actions.
const provenance = !dryRun && process.env.GITHUB_ACTIONS === 'true' ? ['--provenance'] : [];
// Same cross-platform npm resolution as scripts/release-snapshot.mjs.
const npmExecpath = process.env.npm_execpath;
// stderr is captured (and always echoed) so a failed publish can be told apart by its code.
class NpmError extends Error {
  readonly stderr: string;
  constructor(args: string[], status: number | null, stderr: string) {
    super(`npm ${args[0]} exited with ${status}`);
    this.stderr = stderr;
  }
}
const runNpm = (args: string[], cwd: string) => {
  const [cmd, argv] = npmExecpath
    ? [process.execPath, [npmExecpath, ...args]]
    : [process.platform === 'win32' ? 'npm.cmd' : 'npm', args];
  const result = spawnSync(cmd, argv, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'inherit', 'pipe'],
    shell: !npmExecpath && process.platform === 'win32',
    timeout: 120_000,
  });
  process.stderr.write(result.stderr ?? '');
  if (result.error) throw result.error;
  if (result.status !== 0) throw new NpmError(args, result.status, result.stderr ?? '');
};
const publishedOverAlready = (error: unknown) =>
  error instanceof NpmError && /EPUBLISHCONFLICT|previously published|cannot publish over/i.test(error.stderr);
const npmOutput = (args: string[], cwd: string) => execFileSync(npmExecpath ? process.execPath : process.platform === 'win32' ? 'npm.cmd' : 'npm', [...(npmExecpath ? [npmExecpath] : []), ...args], {
  cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: !npmExecpath && process.platform === 'win32', timeout: 120_000,
});
const alreadyPublished = (name: string, version: string) => {
  if (dryRun) return false;
  try {
    return npmOutput(['view', `${name}@${version}`, 'version'], repoRoot).trim() === version;
  } catch (error) {
    if (/E404|404 Not Found/.test(String((error as { stderr?: unknown }).stderr))) return false;
    throw error;
  }
};
/** The version `name@tag` resolves to; empty when the tag does not exist. */
const taggedVersion = (name: string, tag: string) => {
  try {
    return npmOutput(['view', `${name}@${tag}`, 'version'], repoRoot).trim();
  } catch {
    return '';
  }
};
if (!dryRun) {
  const npmVersion = npmOutput(['--version'], repoRoot).trim();
  if (!supportsTrustedPublishing(npmVersion)) {
    console.error(`release: npm ${npmVersion} cannot use trusted publishing — needs ${MIN_TRUSTED_PUBLISH_NPM} or newer.`);
    process.exit(1);
  }
}
/** Files an independently released adapter version already has on npm that differ from what
 *  would ship now: a changed adapter must bump its own version, or npm and the host disagree (#2168). */
const adapterDrift = (dir: string, name: string, version: string): string[] => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'adapter-release-'));
  try {
    npmOutput(['pack', `${name}@${version}`, '--pack-destination', tmp], tmp);
    const tarball = readdirSync(tmp).find(file => file.endsWith('.tgz'));
    if (!tarball) throw new Error(`npm pack ${name}@${version} produced no tarball`);
    execFileSync('tar', ['-xzf', path.join(tmp, tarball), '-C', tmp], { timeout: 60_000 });
    const remoteRoot = path.join(tmp, 'package');
    const remote = new Set<string>();
    const walk = (dirPath: string) => {
      for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
        const full = path.join(dirPath, entry.name);
        if (entry.isDirectory()) walk(full); else remote.add(path.relative(remoteRoot, full).split(path.sep).join('/'));
      }
    };
    walk(remoteRoot);
    const local = (JSON.parse(npmOutput(['pack', '--dry-run', '--json', '--ignore-scripts'], dir)) as { files: { path: string }[] }[])[0]!.files.map(file => file.path);
    const drift = local.filter(file => !remote.has(file) || !readFileSync(path.join(dir, file)).equals(readFileSync(path.join(remoteRoot, file))));
    for (const file of remote) if (!local.includes(file) && statSync(path.join(remoteRoot, file)).isFile()) drift.push(file);
    return drift;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
};
const publish = (dir: string, label: string, version: string) => {
  const args = [
    'publish',
    '--tag', distTag,
    '--access', 'public',
    '--ignore-scripts',
    ...provenance,
    ...(dryRun ? ['--dry-run'] : []),
  ];
  console.log(`release: npm ${args.join(' ')}  (${label})`);
  try {
    runNpm(args, dir);
  } catch (error) {
    if (dryRun) throw error;
    console.log(`release: publishing ${label} failed (${(error as Error).message}) — retrying once in 15s.`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15_000);
    if (alreadyPublished(label, version)) return;
    try {
      runNpm(args, dir);
    } catch (retryError) {
      // The first attempt went through after all; `npm view` simply had not caught up yet.
      if (!publishedOverAlready(retryError)) throw retryError;
      console.log(`release: ${label}@${version} was already published by the first attempt — done.`);
    }
  }
};

// Dependency order — see the header. `ReleaseManifests` declares its fields in this order for
// exactly this reason. A `private` manifest is stamped above but never published: it is part of
// the release (its version moves, its pins are rewritten) without being on the registry.
// Before anything publishes: a changed adapter must bump its own version, never half-release the set.
for (const key of KEYS) {
  if (!isAdapterKey(key) || !isPublishable(stamped[key]) || !alreadyPublished(stamped[key].name, stamped[key].version)) continue;
  const drift = adapterDrift(dirs[key], stamped[key].name, stamped[key].version);
  if (drift.length) {
    throw new Error(`release: ${stamped[key].name}@${stamped[key].version} is already on npm but its contents changed (${drift.slice(0, 5).join(', ')}) — bump the adapter's version (package.json and cezar-extension.json) before releasing.`);
  }
}
const published: string[] = [];
const mistagged: string[] = [];
for (const key of KEYS) {
  if (!isPublishable(stamped[key])) {
    console.log(`release: ${stamped[key].name} is private — stamped to ${version}, not published.`);
    continue;
  }
  const { name, version: ownVersion } = stamped[key];
  if (alreadyPublished(name, ownVersion)) {
    console.log(`release: ${name}@${ownVersion} is already on the registry — skipped.`);
    // An adapter versions on its own, so a host release (or backport) says nothing about its tag.
    if (verifyTag && !isAdapterKey(key) && taggedVersion(name, distTag) !== ownVersion) {
      mistagged.push(`npm dist-tag add ${name}@${ownVersion} ${distTag}`);
    }
  } else {
    publish(dirs[key], stamped[key].name, stamped[key].version);
  }
  published.push(stamped[key].name);
}

if (mistagged.length > 0) {
  console.error(`release: these packages are on npm without the "${distTag}" dist-tag. As a package owner run:`);
  for (const command of mistagged) console.error(`  ${command}`);
  console.error('release: then use "Re-run jobs" on this run to finish the release.');
  process.exit(1);
}

emitOutput({
  published: !dryRun,
  dryRun,
  bump,
  version,
  distTag,
  rootName: stamped.cezar.name,
  apiClientName: stamped.apiClient.name,
  aliasName: stamped.alias.name,
  // The documented npx spelling — the release notes' install command uses it.
  runAliasName: stamped.runAlias.name,
  publishedNames: published.join(','),
});
