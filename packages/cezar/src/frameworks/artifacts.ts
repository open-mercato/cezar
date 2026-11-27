import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * "Must leave" artifacts (spec 2026-11-15-framework-board D14): which of a stage's globs match
 * nothing in the card's worktree. A tiny matcher on purpose — `*` and `?` within one path
 * segment, `**` across segments — so no glob dependency is needed for a handful of paths.
 */

const SKIP_DIRS = new Set(['.git', 'node_modules']);
const MAX_VISITS = 20_000;

function segmentRegex(segment: string): RegExp {
  const body = segment.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]');
  return new RegExp(`^${body}$`);
}

/** A glob relative to the worktree; absolute paths and `..` never match (they leave the tree). */
function segmentsOf(glob: string): string[] | null {
  const trimmed = glob.trim().replace(/^\.\//, '');
  if (!trimmed || trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed)) return null;
  const segments = trimmed.split('/').filter(Boolean);
  return segments.some((s) => s === '..') ? null : segments;
}

/** The first worktree-relative path matching `segments`, or null. */
async function firstMatch(root: string, segments: string[]): Promise<string | null> {
  let visits = 0;
  const walk = async (dir: string, rel: string[], i: number): Promise<string | null> => {
    if (++visits > MAX_VISITS) return null;
    if (i === segments.length) return rel.join('/');
    const segment = segments[i]!;
    if (segment === '**') {
      const here = await walk(dir, rel, i + 1);
      if (here !== null) return here;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (!e.isDirectory() || SKIP_DIRS.has(e.name)) continue;
        const found = await walk(join(dir, e.name), [...rel, e.name], i);
        if (found !== null) return found;
      }
      return null;
    }
    if (!/[*?]/.test(segment)) {
      const path = join(dir, segment);
      const info = await stat(path).catch(() => null);
      if (!info) return null;
      if (i === segments.length - 1) return [...rel, segment].join('/');
      return info.isDirectory() ? walk(path, [...rel, segment], i + 1) : null;
    }
    const re = segmentRegex(segment);
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!re.test(e.name)) continue;
      if (i === segments.length - 1) return [...rel, e.name].join('/');
      if (!e.isDirectory()) continue;
      const found = await walk(join(dir, e.name), [...rel, e.name], i + 1);
      if (found !== null) return found;
    }
    return null;
  };
  return walk(root, [], 0);
}

/** Each glob resolved against `root`: the path it matched (first match), or listed as missing. Never throws. */
export async function resolveArtifacts(root: string, globs: readonly string[]): Promise<{ missing: string[]; files: string[] }> {
  const missing: string[] = [];
  const files: string[] = [];
  for (const glob of globs) {
    const segments = segmentsOf(glob);
    const found = segments ? await firstMatch(root, segments) : null;
    if (found === null) missing.push(glob);
    else files.push(found);
  }
  return { missing, files };
}

/** The globs (as written) that match no file or directory under `root`. Never throws. */
export async function missingArtifacts(root: string, globs: readonly string[]): Promise<string[]> {
  return (await resolveArtifacts(root, globs)).missing;
}

/** Whether a worktree-relative path matches a glob (the state watcher's event filter). */
export function globMatches(glob: string, relPath: string): boolean {
  const segments = segmentsOf(glob);
  if (!segments) return false;
  const parts = relPath.split(/[\\/]/).filter(Boolean);
  const match = (i: number, j: number): boolean => {
    if (i === segments.length) return j === parts.length;
    if (segments[i] === '**') return match(i + 1, j) || (j < parts.length && match(i, j + 1));
    return j < parts.length && segmentRegex(segments[i]!).test(parts[j]!) && match(i + 1, j + 1);
  };
  return match(0, 0);
}

/** The directory a glob's matches all live under: its segments before the first wildcard. */
export function globStaticPrefix(glob: string): string[] {
  const segments = segmentsOf(glob) ?? [];
  const out: string[] = [];
  for (const s of segments.slice(0, -1)) {
    if (/[*?]/.test(s)) break;
    out.push(s);
  }
  return out;
}
