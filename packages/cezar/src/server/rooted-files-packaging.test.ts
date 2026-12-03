import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { readWorktreePath } from './git-changes.ts';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    existsSync(path: Parameters<typeof fs.existsSync>[0]) {
      const name = String(path);
      if (name.includes('rooted-files-') && name.endsWith('.node')) return false;
      return fs.existsSync(path);
    },
  };
});

it('keeps directory browsing available while refusing file content without the addon', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cez-rooted-unavailable-'));
  try {
    await writeFile(join(root, 'notes.txt'), 'ordinary notes');
    expect(await readWorktreePath(root, '')).toMatchObject({
      kind: 'dir', entries: [{ name: 'notes.txt', type: 'file' }],
    });
    expect(await readWorktreePath(root, 'notes.txt')).toEqual({
      kind: 'invalid', error: 'File previews are unavailable because the native reader could not be loaded',
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
