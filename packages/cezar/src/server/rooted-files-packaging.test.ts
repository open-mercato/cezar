import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { readWorktreePath } from './git-changes.ts';

const distribution = vi.hoisted(() => ({ required: false }));

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    existsSync(path: Parameters<typeof fs.existsSync>[0]) {
      const name = String(path);
      if (name.endsWith('/rooted-files-required')) return distribution.required;
      if (name.includes('rooted-files-') && name.endsWith('.node')) return false;
      return fs.existsSync(path);
    },
  };
});

it('refuses file content in a distribution with a missing addon', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cez-rooted-distribution-'));
  try {
    await writeFile(join(root, 'notes.txt'), 'ordinary notes');
    distribution.required = true;
    expect(await readWorktreePath(root, 'notes.txt')).toMatchObject({ kind: 'invalid' });
    distribution.required = false;
    expect(await readWorktreePath(root, 'notes.txt')).toMatchObject({ kind: 'file', content: 'ordinary notes' });
  } finally {
    distribution.required = false;
    await rm(root, { recursive: true, force: true });
  }
});
