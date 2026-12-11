import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Response header carrying the cockpit build this server booted with. The cockpit compares it to
 *  the build it was loaded from, so a server left running across an in-place update (or a tab
 *  left open across a restart) is named instead of failing on strict schemas. */
export const BUILD_HEADER = 'x-cezar-build';

/** The `<meta name="cezar-build">` the web build stamps into index.html (packages/web/vite.config.ts). */
const BUILD_META = /<meta\s+name="cezar-build"\s+content="([^"]{1,200})"/;

/** The build id in a cockpit index.html, or null (dev, a build that predates the stamp). */
export function buildIdFromHtml(html: string): string | null {
  return BUILD_META.exec(html)?.[1] ?? null;
}

/** Read once at boot: the build this process's routes and schemas shipped with. Never throws. */
export function readWebBuildId(distDir: string): string | null {
  try {
    return buildIdFromHtml(readFileSync(join(distDir, 'index.html'), 'utf8'));
  } catch {
    return null;
  }
}

/** The web build on disk now, when it differs from the boot build (item-c8c69a): the cockpit offers a refresh. */
export const DISK_BUILD_HEADER = 'x-cezar-disk-build';
/** `same` or `changed`: whether the server build on disk is still the one this process booted. Absent when unstamped (tsx dev). */
export const SERVER_DISK_HEADER = 'x-cezar-server-disk';
/** Written into dist/ by the server build (scripts/copy-assets.mjs). */
export const SERVER_STAMP = 'build-id';

const readStamp = (file: string): string | null => {
  try {
    const id = readFileSync(file, 'utf8').trim();
    return id && id.length <= 200 ? id : null;
  } catch {
    return null;
  }
};

/** The server build id stamped into `distRoot`, or null. Never throws. */
export function readServerBuildId(distRoot: string): string | null {
  return readStamp(join(distRoot, SERVER_STAMP));
}

export interface DiskBuild {
  /** The web build in index.html on disk now. */
  web: string | null;
  /** Null without a boot stamp; true once a different stamp landed on disk. */
  serverChanged: boolean | null;
}

/** A cheap view of the builds on disk: stats at most once per `intervalMs`, re-reads a file only
 *  when its mtime or size moved. Driven by requests, no timer of its own. Never throws. */
export function createDiskBuildWatch(opts: {
  webDist: string;
  serverDist: string;
  bootServer: string | null;
  intervalMs?: number;
  now?: () => number;
}): () => DiskBuild {
  const intervalMs = opts.intervalMs ?? 30_000;
  const now = opts.now ?? Date.now;
  const watch = (file: string, read: () => string | null) => {
    let sig: string | null = null;
    let value: string | null = null;
    return () => {
      let next: string | null;
      try {
        const s = statSync(file);
        next = `${s.mtimeMs}:${s.size}`;
      } catch {
        next = null;
      }
      if (next !== sig) {
        sig = next;
        value = next === null ? null : read();
      }
      return value;
    };
  };
  const web = watch(join(opts.webDist, 'index.html'), () => readWebBuildId(opts.webDist));
  const server = watch(join(opts.serverDist, SERVER_STAMP), () => readServerBuildId(opts.serverDist));
  let checkedAt = -Infinity;
  let last: DiskBuild = { web: null, serverChanged: opts.bootServer ? false : null };
  return () => {
    const t = now();
    if (t - checkedAt < intervalMs) return last;
    checkedAt = t;
    const disk = opts.bootServer ? server() : null;
    // A stamp missing mid-build is not a change; only a different id is.
    last = { web: web(), serverChanged: opts.bootServer ? disk !== null && disk !== opts.bootServer : null };
    return last;
  };
}
