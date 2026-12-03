import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readWorktreePath } from './git-changes.ts';

describe('native worktree file previews', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'cez-rooted-files-'));
    await mkdir(join(root, 'notes'));
    await writeFile(join(root, 'notes', 'today.txt'), 'hello');
    await writeFile(join(root, 'image.png'), Buffer.from([137, 80, 78, 71, 0]));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('returns bounded text through the existing Files response', async () => {
    expect(await readWorktreePath(root, 'notes/today.txt', 5)).toEqual({
      kind: 'file', path: 'notes/today.txt', size: 5, binary: false, tooLarge: false, content: 'hello',
    });
    expect(await readWorktreePath(root, 'notes/today.txt', 4)).toEqual({
      kind: 'file', path: 'notes/today.txt', size: 5, binary: false, tooLarge: true,
    });
  });

  it('includes binary payloads only for eligible raw image responses', async () => {
    const metadata = { kind: 'file', path: 'image.png', size: 5, binary: true, tooLarge: false };
    expect(await readWorktreePath(root, 'image.png')).toEqual(metadata);
    expect(await readWorktreePath(root, 'image.png', undefined, true)).toEqual({
      ...metadata, bytes: Buffer.from([137, 80, 78, 71, 0]),
    });
  });

  it('returns an invalid result when the native reader rejects the request', async () => {
    expect(await readWorktreePath(root, 'notes/today.txt', 512_001)).toMatchObject({ kind: 'invalid' });
  });

  it('keeps an empty file distinct from an unavailable preview', async () => {
    await writeFile(join(root, 'empty.txt'), '');
    expect(await readWorktreePath(root, 'empty.txt')).toEqual({
      kind: 'file', path: 'empty.txt', size: 0, binary: false, tooLarge: false, content: '',
    });
  });
});
