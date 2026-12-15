import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { cachedDirSize, resetDirSizeCacheForTests } from './disk-space.ts';
import { createWorktree, DU_MAX_CONCURRENT, DU_TIMEOUT_MS, folderSizeBytes, FOLDER_DU_TIMEOUT_MS, worktreeSizeBytes } from './git-worktree.ts';

const execFileMock = vi.hoisted(() => vi.fn<(
  bin: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; timeout?: number },
  callback: (error: Error | null, stdout: string, stderr: string) => void,
) => void>());
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: execFileMock,
}));

afterEach(() => {
  execFileMock.mockReset();
  resetDirSizeCacheForTests();
  vi.unstubAllEnvs();
});

it.each([false, true])('filters managed credentials during worktree add (reattach: %s)', async (reattach) => {
  const cwd = mkdtempSync(join(tmpdir(), 'cez-worktree-env-'));
  const runId = '12345678-1234-4123-8123-123456789abc';
  vi.stubEnv('cezar_endpoint_api_key', 'fixture-key');
  vi.stubEnv('CEZAR_ENDPOINT_URL', 'https://endpoint.example.invalid/v1');
  vi.stubEnv('cezar_managed_anthropic_key', '1');
  vi.stubEnv('Anthropic_Auth_Token', 'fixture-token');
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('ANTHROPIC_BASE_URL', 'https://claude.example.invalid');
  vi.stubEnv('GIT_TERMINAL_PROMPT', '1');
  vi.stubEnv('OPENAI_API_KEY', 'fixture-unmanaged-key');
  execFileMock.mockImplementation((_bin, args, _options, callback) => {
    callback(args[0] === 'show-ref' && !reattach ? new Error('branch missing') : null, '', '');
  });
  try {
    const worktree = await createWorktree(cwd, runId, 'main');
    const add = execFileMock.mock.calls.find(([, args]) => args[0] === 'worktree' && args[1] === 'add');
    expect(add?.[1]).toEqual(reattach
      ? ['worktree', 'add', worktree.path, worktree.branch]
      : ['worktree', 'add', '--no-track', '-b', worktree.branch, worktree.path, 'main']);
    for (const [bin, , options] of execFileMock.mock.calls) {
      expect(bin).toBe('git');
      const env = options.env ?? process.env;
      expect(env).toMatchObject({ GIT_TERMINAL_PROMPT: '1', OPENAI_API_KEY: 'fixture-unmanaged-key' });
      const keys = Object.keys(env).map(name => name.toUpperCase());
      for (const key of ['CEZAR_ENDPOINT_API_KEY', 'CEZAR_ENDPOINT_URL', 'CEZAR_MANAGED_ANTHROPIC_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL']) {
        expect(keys).not.toContain(key);
      }
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it('filters managed credentials from the worktree disk usage probe', async () => {
  vi.stubEnv('CEZAR_ENDPOINT_API_KEY', 'fixture-key');
  vi.stubEnv('CEZAR_MANAGED_ANTHROPIC_KEY', '1');
  vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'fixture-token');
  execFileMock.mockImplementation((_bin, _args, _options, callback) => callback(null, '4 fixture\n', ''));

  await expect(worktreeSizeBytes('/fixture/worktree')).resolves.toBe(4096);
  const [bin, , options] = execFileMock.mock.calls[0]!;
  expect(bin).toBe('du');
  const env = options.env ?? process.env;
  expect(env).not.toHaveProperty('CEZAR_ENDPOINT_API_KEY');
  expect(env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN');
});

it('caps concurrent du processes and starts the next as one finishes', async () => {
  const pending: Array<(error: Error | null, stdout: string, stderr: string) => void> = [];
  execFileMock.mockImplementation((_bin, _args, _options, callback) => { pending.push(callback); });

  const sizes = Array.from({ length: DU_MAX_CONCURRENT + 2 }, (_, i) => worktreeSizeBytes(`/fixture/wt-${i}`));
  await vi.waitFor(() => expect(execFileMock).toHaveBeenCalledTimes(DU_MAX_CONCURRENT));
  pending.shift()!(null, '1 fixture\n', '');
  await vi.waitFor(() => expect(execFileMock).toHaveBeenCalledTimes(DU_MAX_CONCURRENT + 1));
  for (let i = 1; i < sizes.length; i++) {
    await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
    pending.shift()!(null, '1 fixture\n', '');
  }
  await expect(Promise.all(sizes)).resolves.toEqual(sizes.map(() => 1024));
});

it('bounds du with a timeout and degrades a timed-out du to null', async () => {
  execFileMock.mockImplementation((_bin, _args, _options, callback) =>
    callback(Object.assign(new Error('Command failed: du'), { killed: true, signal: 'SIGTERM' }), '', ''));

  await expect(worktreeSizeBytes('/fixture/slow')).resolves.toBeNull();
  expect(execFileMock.mock.calls[0]![2].timeout).toBe(DU_TIMEOUT_MS);
});

it('does not spawn du again for a size asked twice within the cache window', async () => {
  execFileMock.mockImplementation((_bin, _args, _options, callback) => callback(null, '2 fixture\n', ''));

  expect(cachedDirSize('/fixture/cached', worktreeSizeBytes)).toBeUndefined();
  await vi.waitFor(() => expect(cachedDirSize('/fixture/cached', worktreeSizeBytes)).toBe(2048));
  expect(cachedDirSize('/fixture/cached', worktreeSizeBytes)).toBe(2048);
  expect(execFileMock).toHaveBeenCalledTimes(1);
});

it('sizes a folder for the disk guard outside the panel queue, with its own long timeout', async () => {
  const pending: Array<(error: Error | null, stdout: string, stderr: string) => void> = [];
  execFileMock.mockImplementation((_bin, args, _options, callback) => {
    if (args[1] === '/fixture/worktrees') callback(null, '8 fixture\n', '');
    else pending.push(callback);
  });

  const queued = Array.from({ length: DU_MAX_CONCURRENT + 2 }, (_, i) => worktreeSizeBytes(`/fixture/wt-${i}`));
  await vi.waitFor(() => expect(execFileMock).toHaveBeenCalledTimes(DU_MAX_CONCURRENT));
  await expect(folderSizeBytes('/fixture/worktrees')).resolves.toBe(8192);
  expect(execFileMock.mock.calls.at(-1)![2].timeout).toBe(FOLDER_DU_TIMEOUT_MS);

  for (let i = 0; i < queued.length; i++) {
    await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
    pending.shift()!(null, '1 fixture\n', '');
  }
  await Promise.all(queued);
});
