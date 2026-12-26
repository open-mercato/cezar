import { randomBytes } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { open, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { FILE_CONTENT_CAP, fileHash, readWorktreePath } from './git-changes.ts';

/**
 * Overwrite ONE existing text file in a run's worktree (#530, spec 2026-07-20-worktree-file-editing).
 *
 * Containment is `readWorktreePath`'s — traversal, NUL, symlinks (final and intermediate) and the
 * root `.git` — not a second implementation. A write needs more than a read does: `.git` and
 * `node_modules` at ANY depth are executed by git and the toolchain, so they are refused here
 * (the read keeps serving them). No file is ever created: a missing path is refused.
 */

export type WriteWorktreeResult =
  | { ok: true; path: string; size: number; hash: string; baseHash: string }
  | { ok: false; error: string };

export const STALE_BASE_ERROR = 'file changed on disk since it was opened — reload to see the current content';

/** Write `bytes` to a fresh sibling of `abs` and rename it over `abs`, keeping the mode.
 *  `rename(2)` replaces a final-component symlink instead of following it, so a swap of the
 *  target for a link cannot redirect the write. `beforeRename` runs last, for the stale re-check. */
export async function atomicReplace(
  abs: string,
  bytes: Buffer,
  mode: number,
  beforeRename?: () => Promise<string | null>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const tmp = join(dirname(abs), `.${basename(abs)}.cez-tmp-${randomBytes(6).toString('hex')}`);
  try {
    // O_EXCL never reuses an existing name; O_NOFOLLOW is belt and braces.
    const handle = await open(tmp, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0), mode);
    try {
      await handle.writeFile(bytes);
      await handle.chmod(mode); // the open() mode is masked by the umask
      await handle.sync();
    } finally {
      await handle.close();
    }
    const refused = beforeRename ? await beforeRename() : null;
    if (refused) {
      await rm(tmp, { force: true });
      return { ok: false, error: refused };
    }
    await rename(tmp, abs);
    return { ok: true };
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function writeWorktreeFile(
  root: string,
  relPath: string,
  content: string,
  baseHash: string,
): Promise<WriteWorktreeResult> {
  const bytes = Buffer.from(content, 'utf8');
  if (bytes.length > FILE_CONTENT_CAP) {
    return { ok: false, error: `content is over the ${FILE_CONTENT_CAP}-byte editing cap` };
  }
  const target = await readWorktreePath(root, relPath);
  if (target.kind === 'invalid' || target.kind === 'missing') return { ok: false, error: target.error };
  if (target.kind === 'dir') return { ok: false, error: `not a file: ${target.path || '/'}` };
  if (target.binary) return { ok: false, error: `binary files are not editable: ${target.path}` };
  if (target.tooLarge) return { ok: false, error: `file is too large to edit: ${target.path}` };
  if (!target.utf8 || target.abs === undefined || target.hash === undefined) {
    return { ok: false, error: `not valid UTF-8, so not editable: ${target.path}` };
  }
  const segments = target.path.split('/');
  if (segments.includes('.git')) return { ok: false, error: 'git internals are not editable' };
  if (segments.includes('node_modules')) return { ok: false, error: 'installed dependencies are not editable' };
  if (target.hash !== baseHash) return { ok: false, error: STALE_BASE_ERROR };

  const abs = target.abs;
  const mode = (await stat(abs)).mode & 0o7777;
  const written = await atomicReplace(abs, bytes, mode, async () => {
    // Narrows (does not close) the race with a concurrent writer: re-hash right before the rename.
    const now = await readFile(abs).then(fileHash, () => null);
    return now === baseHash ? null : STALE_BASE_ERROR;
  });
  if (!written.ok) return written;
  return { ok: true, path: target.path, size: bytes.length, hash: fileHash(bytes), baseHash };
}
