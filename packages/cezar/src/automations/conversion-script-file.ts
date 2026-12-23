import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { AutomationConversionScriptFileStatus } from '@open-mercato/cezar-contract';
import { execFileSync } from '../core/process-launch.ts';

const SCRIPT_FILE_MAX_BYTES = 64 * 1024;

/** Reject absolute paths, traversal segments, and `.git` segments before touching the filesystem. */
export function isSafeScriptRelPath(relPath: string): boolean {
  if (!relPath || isAbsolute(relPath)) return false;
  const parts = relPath.split(/[/\\]/);
  return !parts.some((p) => p === '..' || p === '.git');
}

/**
 * Safely inspect a script file inside `root`:
 * - verifies containment with `realpathSync` and rejects `.git` paths;
 * - opens one fd, checks `fstatSync(fd).isFile()`, and enforces a 64 KB read cap before reading;
 * - omits `content` (and `sha256`) when `includeContent` is false (e.g. remote mode).
 */
export function inspectScriptFile(
  root: string,
  relPath: string,
  branch: string,
  options: { prNumber?: number; prUrl?: string; includeContent?: boolean } = {},
): AutomationConversionScriptFileStatus {
  const base: AutomationConversionScriptFileStatus = {
    path: relPath,
    branch,
    landed: false,
    ...(options.prNumber ? { prNumber: options.prNumber } : {}),
    ...(options.prUrl ? { prUrl: options.prUrl } : {}),
  };
  if (!isSafeScriptRelPath(relPath)) return base;
  try {
    const realRoot = realpathSync(root);
    const realFile = realpathSync(resolve(realRoot, relPath));
    if (!realFile.startsWith(realRoot + sep)) return base;
    if (relative(realRoot, realFile).split(sep).includes('.git')) return base;
    const fd = openSync(realFile, 'r');
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > SCRIPT_FILE_MAX_BYTES) return base;
      if (options.includeContent === false) {
        return { ...base, landed: true };
      }
      const buf = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < stat.size) {
        const bytesRead = readSync(fd, buf, offset, stat.size - offset, offset);
        if (bytesRead <= 0) break;
        offset += bytesRead;
      }
      const slice = buf.subarray(0, offset);
      const sha256 = createHash('sha256').update(slice).digest('hex');
      return {
        ...base,
        landed: true,
        content: slice.toString('utf8'),
        sha256,
      };
    } finally {
      closeSync(fd);
    }
  } catch {
    return base;
  }
}

/**
 * Whether apply can take a store-bound script (#3043) from the converter: its task worktree, else
 * its own branch. One rule for the proposal card and the routine list.
 */
export function converterHasScript(root: string, relPath: string, converter: { runId?: string; branch?: string }): boolean {
  if (!isSafeScriptRelPath(relPath)) return false;
  if (converter.runId && /^[A-Za-z0-9._-]+$/.test(converter.runId)
    && inspectScriptFile(join(root, '.ai', 'cezar', 'worktrees', converter.runId), relPath, '', { includeContent: false }).landed) return true;
  const branch = converter.branch;
  if (!branch || !/^[A-Za-z0-9._/-]+$/.test(branch) || branch.startsWith('-')) return false;
  try {
    execFileSync('git', ['--literal-pathspecs', 'cat-file', '-e', `${branch}:${relPath.split(sep).join('/')}`], { cwd: root, stdio: 'ignore', timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}
