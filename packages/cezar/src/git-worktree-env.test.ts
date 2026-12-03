import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createWorktree } from './git-worktree.ts';

const execFileMock = vi.hoisted(() => vi.fn<(
  bin: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv },
  callback: (error: Error | null, stdout: string, stderr: string) => void,
) => void>());
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: execFileMock,
}));

afterEach(() => {
  execFileMock.mockReset();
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
