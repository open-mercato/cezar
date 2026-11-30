import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { readRootedFilePreview } from './rooted-files.ts';
import { createApp } from './server.ts';

vi.mock('./rooted-files.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('./rooted-files.ts')>(),
  readRootedFilePreview: vi.fn(),
}));

describe('raw Files responses use the rooted reader payload (#2006)', () => {
  let dir: string;
  let root: string;
  let store: RunStore;
  const image = Buffer.from([137, 80, 78, 71, 0, 13, 10, 26, 10]);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cez-rooted-raw-'));
    root = join(dir, 'repo');
    mkdirSync(root);
    execFileSync('git', ['init', '-q', '-b', 'main', root]);
    writeFileSync(join(root, '.gitignore'), '.ai/\n');
    writeFileSync(join(root, 'image.png'), Buffer.from([137, 80, 78, 71, 0, 1, 2, 3, 4]));
    execFileSync('git', ['-C', root, 'add', '.']);
    execFileSync('git', ['-C', root, '-c', 'user.name=test', '-c', 'user.email=test@local', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'demo image']);
    store = RunStore.open(join(root, '.ai/cezar'));
    vi.mocked(readRootedFilePreview).mockResolvedValue({ size: image.length, binary: true, tooLarge: false, bytes: image });
  });

  afterEach(() => {
    vi.mocked(readRootedFilePreview).mockReset();
    store.flush();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(['repo', 'run'] as const)('%s Files uses the validated image payload and refuses a changed file', async surface => {
    const app = createApp({ repoRoot: root, store, manager: {} as unknown as RunManager, version: 'test' });
    const run = store.createRun({ title: 'demo', workflow: 'w', task: 't', worktree: false, steps: [] });
    const path = surface === 'repo' ? '/api/v1/repo/files' : `/api/v1/runs/${run.id}/files`;
    const response = await apiRequest(app, `${path}?path=image.png&raw=1`);
    expect(response.status, response.status === 200 ? undefined : await response.text()).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(response.headers.get('content-security-policy')).toContain('sandbox');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(image);
    expect(readRootedFilePreview).toHaveBeenCalledTimes(1);
    expect(readRootedFilePreview).toHaveBeenCalledWith(expect.any(String), 'image.png', 512_000, true, {
      root: expect.stringMatching(/^\d+:\d+$/),
      file: expect.stringMatching(/^\d+:\d+$/),
    });

    vi.mocked(readRootedFilePreview).mockRejectedValueOnce(new Error('native identity changed'));
    const refused = await apiRequest(app, `${path}?path=image.png&raw=1`);
    expect(refused.status).toBe(409);
    await expect(refused.json()).resolves.toEqual({ error: 'file changed or is unreadable: image.png' });
  });
});
