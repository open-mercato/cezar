// The repo's own list of generated paths (`worktreeRegenerablePaths` in `.ai/cezar/config.json`):
// code or docs a build writes under a name only this repo knows (`gen/go`, `docs/dist-*`). Ignored
// files under them never hold a finished task's worktree back (`worktree-removal.ts`).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

/** One `*` at most per segment, and never a segment of only `*`: an entry names something. */
const SEGMENT = /^(?:[^*]+|[^*]+\*[^*]*|\*[^*]+)$/;

function segmentsOf(path: string): string[] {
  return path.replace(/\/+$/, '').split('/');
}

const regenerablePathSchema = z.string().trim().min(1).max(300).refine(
  (entry) => !entry.includes('\\') && segmentsOf(entry).every((part) => part !== '.' && part !== '..' && SEGMENT.test(part)),
  'a repo-relative path; one * per folder name at most',
);

export const worktreeRegenerablePathsSchema = z.array(regenerablePathSchema).max(100);

function segmentMatches(pattern: string, name: string): boolean {
  const star = pattern.indexOf('*');
  if (star === -1) return pattern === name;
  const head = pattern.slice(0, star);
  const tail = pattern.slice(star + 1);
  return name.length >= head.length + tail.length && name.startsWith(head) && name.endsWith(tail);
}

/** Is `rel` (POSIX, repo-relative) one of the listed paths, or inside one? */
export function matchesRegenerablePath(rel: string, entries: readonly string[]): boolean {
  const parts = segmentsOf(rel);
  return entries.some((entry) => {
    const pattern = segmentsOf(entry);
    return pattern.length <= parts.length && pattern.every((part, i) => segmentMatches(part, parts[i]!));
  });
}

/** The list of the MAIN checkout — never the task's tree, whose files the task wrote. An absent,
 *  unreadable or invalid list is empty: everything it would have named stays. */
export function readRegenerablePaths(repoRoot: string): readonly string[] {
  try {
    const raw = JSON.parse(readFileSync(join(repoRoot, '.ai/cezar', 'config.json'), 'utf8')) as Record<string, unknown> | null;
    const parsed = worktreeRegenerablePathsSchema.safeParse(raw?.worktreeRegenerablePaths);
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}
