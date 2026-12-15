import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { cachedChildSizes, resetDirSizeCacheForTests } from './disk-space.ts';
import { createWorktree, DU_TIMEOUT_MS, folderSizeBytes, killLiveDu } from './git-worktree.ts';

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
  execFileMock.mockImplementation((_bin, _args, _options, callback) => callback(null, '4\t/fixture/worktree\n', ''));

  await expect(folderSizeBytes('/fixture/worktree')).resolves.toBe(4096);
  const [bin, , options] = execFileMock.mock.calls[0]!;
  expect(bin).toBe('du');
  const env = options.env ?? process.env;
  expect(env).not.toHaveProperty('CEZAR_ENDPOINT_API_KEY');
  expect(env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN');
});

it('sizes every worktree from ONE du of the worktrees folder', async () => {
  execFileMock.mockImplementation((_bin, _args, _options, callback) => {
    setTimeout(() => callback(null, '3\t/fixture/wts/run-a\n5\t/fixture/wts/run-b\n9\t/fixture/wts\n', ''), 0);
  });
  const paths = ['/fixture/wts/run-a', '/fixture/wts/run-b'];

  expect(cachedChildSizes('/fixture/wts', paths, folderSizeBytes)).toEqual({ sizes: [null, null], pending: true });
  await vi.waitFor(() => expect(cachedChildSizes('/fixture/wts', paths, folderSizeBytes).sizes).toEqual([3072, 5120]));
  expect(cachedChildSizes('/fixture/wts', paths, folderSizeBytes).pending).toBe(false);
  expect(execFileMock).toHaveBeenCalledTimes(1);
  expect(execFileMock.mock.calls[0]![1]).toEqual(['-k', '-d', '1', '/fixture/wts']);
});

it('keeps the sizes du printed when it exits 1 over one unreadable entry', async () => {
  execFileMock.mockImplementation((_bin, _args, _options, callback) =>
    callback(Object.assign(new Error('du: /fixture/wts/run-a/locked: Permission denied'), { code: 1 }), '3\t/fixture/wts/run-a\n9\t/fixture/wts\n', ''));
  const children = new Map<string, number>();

  await expect(folderSizeBytes('/fixture/wts', (child, bytes) => children.set(child, bytes))).resolves.toBe(9216);
  expect(children.get('/fixture/wts/run-a')).toBe(3072);
});

it('logs why a code-1 du undercounts, once per folder and reason', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  execFileMock.mockImplementation((_bin, _args, _options, callback) =>
    callback(Object.assign(new Error('Command failed: du'), { code: 1 }), '9\t/fixture/warned\n', 'du: /fixture/warned/run-a/locked: Permission denied\n'));

  await folderSizeBytes('/fixture/warned');
  await folderSizeBytes('/fixture/warned');
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0]![0]).toContain('Permission denied');
  warn.mockRestore();
});

it('treats a missing du (ENOENT) as unknown', async () => {
  execFileMock.mockImplementation((_bin, _args, _options, callback) =>
    callback(Object.assign(new Error('spawn du ENOENT'), { code: 'ENOENT' }), '', ''));

  await expect(folderSizeBytes('/fixture/wts')).resolves.toBeNull();
});

it('bounds du with a timeout and degrades a timed-out du to null', async () => {
  execFileMock.mockImplementation((_bin, _args, _options, callback) =>
    callback(Object.assign(new Error('Command failed: du'), { killed: true, signal: 'SIGTERM' }), '', ''));

  await expect(folderSizeBytes('/fixture/slow')).resolves.toBeNull();
  expect(execFileMock.mock.calls[0]![2].timeout).toBe(DU_TIMEOUT_MS);
});

it('kills a still-running du when the server exits, instead of orphaning it', () => {
  const child = Object.assign(new EventEmitter(), { kill: vi.fn() });
  execFileMock.mockImplementation((() => child) as never);

  void folderSizeBytes('/fixture/huge');
  expect(killLiveDu()).toBe(1);
  expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  expect(killLiveDu()).toBe(0);
});
