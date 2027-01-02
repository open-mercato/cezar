/** Nightly release decisions — the pure half of `scripts/release-snapshot.mjs`.
 *
 *  Decides *whether* a CI event publishes a nightly, under *which* version and
 *  dist-tag, and how the release set is stamped. Pull requests and branch pushes never
 *  publish: their previews were removed (spec `.ai/specs/2026-07-18-npm-preview-publish.md`).
 *  Kept dependency-free and side-effect-free so the decision is unit-testable; the
 *  script owns file writes, `npm publish`, and the exit code.
 *
 *  Deliberately name-agnostic: package names come from the checked-out manifests
 *  at call time, never from constants.
 */

import { stampManifestSet, type ReleaseManifests as ReleaseManifestSet } from './manifests.ts';

/** The CI facts the decision needs, straight from GitHub Actions' env/event. */
export interface SnapshotContext {
  /** `GITHUB_EVENT_NAME` — only `schedule` and `workflow_dispatch` can publish. */
  eventName: string;
  /** `GITHUB_REF_NAME` — only `main` is ever cut. */
  refName: string;
  /** `CEZ_RELEASE_CHANNEL` — the channel, asked for by name. Only
   *  `.github/workflows/nightly.yml` sets it (to `nightly`), so no other
   *  workflow's manual dispatch can cut a nightly by accident. */
  requestedChannel?: string;
  /** `YYYYMMDD` (UTC) of the day the nightly is cut — its version is named after it. */
  nightlyDate?: string;
  /** The base version from the root `package.json` (e.g. `0.1.5`). */
  baseVersion: string;
  /** `GITHUB_RUN_NUMBER` — monotonic per workflow; makes versions unique. */
  runNumber: number;
  /** `GITHUB_RUN_ATTEMPT` — appended only when > 1 so re-runs never collide. */
  runAttempt?: number;
}

/** A publishable snapshot: prerelease version + the explicit dist-tag.
 *  The dist-tag is structurally never `latest` — snapshots must not become the
 *  default install; stable releases stay owner-driven (spec, resolved Q2). */
export interface SnapshotPlan {
  channel: string;
  version: string;
  distTag: string;
}

export function computeSnapshot(ctx: SnapshotContext): SnapshotPlan | null {
  // An unrecognised channel publishes nothing rather than falling back: a typo in a
  // workflow should be a no-op, not a publish under the wrong tag.
  if (ctx.requestedChannel !== 'nightly') return null;
  if (ctx.eventName !== 'schedule' && ctx.eventName !== 'workflow_dispatch') return null;
  if (ctx.refName !== 'main') return null;
  if (!ctx.baseVersion || !Number.isInteger(ctx.runNumber) || ctx.runNumber <= 0) return null;
  const attempt = ctx.runAttempt !== undefined && Number.isInteger(ctx.runAttempt) && ctx.runAttempt > 1
    ? `.${ctx.runAttempt}`
    : '';
  // A nightly is named after the day it was cut — `0.1.5-nightly.20260813.126` —
  // so `npm view cezar-cli versions` reads as a calendar and a user can tell at a
  // glance how old their build is. The run number still trails the date, because a
  // manual re-cut on the same day must not collide with the scheduled one. Both are
  // plain numeric semver identifiers, so the ordering stays chronological.
  if (!/^\d{8}$/.test(ctx.nightlyDate ?? '')) return null;
  return {
    channel: 'nightly',
    version: `${ctx.baseVersion}-nightly.${ctx.nightlyDate}.${ctx.runNumber}${attempt}`,
    distTag: 'nightly',
  };
}

export type { ManifestLike, ReleaseManifests } from './manifests.ts';

/** Stamp the release set to the snapshot version.
 *
 *  Every intra-release dependency is pinned **exact** (`0.1.5-nightly.20260813.126`, no range)
 *  so `npx <alias>@<version>` runs exactly the code it was cut from and the service resolves exactly the
 *  api-client it was cut with — a `^` range would resolve to whatever newer version exists
 *  (spec, resolved Q5). Stable releases keep their `^` range and never go through this
 *  stamper. */
export function stampManifests(
  manifests: ReleaseManifestSet,
  version: string,
): ReleaseManifestSet {
  return stampManifestSet(manifests, version, (v) => v);
}

/** The copy-pasteable commands for the step summary.
 *  Rendered from the *actual* alias package name so a future rename of the npx
 *  command can never leave stale instructions (spec, resolved Q1). */
export function buildInstallLines(aliasName: string, version: string): string[] {
  const cmd = `npx ${aliasName}@${version}`;
  return [
    `${cmd}                                # cockpit at http://localhost:4321`,
    `${cmd} run "…"                        # headless run`,
    `${cmd} server-deploy --platform <id>  # roll a server to this exact build`,
  ];
}
