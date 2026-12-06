import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { collectChanges, commitAll, createOrSwitchBranch, pushCurrentBranch, readImageAtRev } from './git-changes.ts';
import { syncRepo } from './repo-sync.ts';

const execFileMock = vi.hoisted(() => vi.fn<(
  bin: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv },
  callback: (error: Error | null, stdout: string | Buffer, stderr: string) => void,
) => void>());
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: execFileMock,
}));

const cwd = '/fixture/checkout';
const sha = 'a'.repeat(40);

beforeEach(() => {
  vi.stubEnv('Cezar_Endpoint_Api_Key', 'fixture-key');
  vi.stubEnv('CEZAR_ENDPOINT_URL', 'https://endpoint.example.invalid/v1');
  vi.stubEnv('Cezar_Managed_Anthropic_Key', '1');
  vi.stubEnv('Anthropic_Auth_Token', 'fixture-token');
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('ANTHROPIC_BASE_URL', 'https://claude.example.invalid');
  vi.stubEnv('GIT_AUTHOR_NAME', 'Fixture Author');
  vi.stubEnv('GIT_TERMINAL_PROMPT', '1');
  vi.stubEnv('CEZ_DRY_RUN', undefined);
  const outputs: Record<string, string> = {
    [`cat-file -s ${sha}:fixture.png`]: '3\n',
    'config --get-regexp ^remote\\.': 'remote.origin.url /fixture/origin.git\n',
    'config user.email': 'fixture@example.invalid\n',
    'config user.name': 'Fixture Author\n',
    remote: 'origin\n',
    'rev-list --left-right --count HEAD...@{u}': '0\t1\n',
    'rev-parse --abbrev-ref HEAD': 'main\n',
    'rev-parse --abbrev-ref --symbolic-full-name @{u}': 'origin/main\n',
    'rev-parse HEAD': sha,
    'status --porcelain': '?? changes.txt\n',
  };
  execFileMock.mockImplementation((_bin, args, _options, callback) => {
    const error = args[0] === 'rev-parse' && args[3] === 'refs/heads/topic' ? new Error('branch missing') : null;
    const stdout = args[1] === 'blob' ? Buffer.from([1, 2, 3]) : outputs[args.join(' ')] ?? '';
    callback(error, stdout, '');
  });
});

afterEach(() => {
  execFileMock.mockReset();
  vi.unstubAllEnvs();
});

function expectFilteredGit(args: string[], prompt = '1'): NodeJS.ProcessEnv {
  const call = execFileMock.mock.calls.find(([, actual]) => actual.join(' ') === args.join(' '));
  expect(call?.[0], args.join(' ')).toBe('git');
  const env = call?.[2].env ?? process.env;
  expect(env).toMatchObject({ GIT_AUTHOR_NAME: 'Fixture Author', GIT_TERMINAL_PROMPT: prompt });
  const keys = Object.keys(env).map((name) => name.toUpperCase());
  expect(keys.some((name) => name.startsWith('CEZAR_ENDPOINT_'))).toBe(false);
  expect(keys).not.toContain('CEZAR_MANAGED_ANTHROPIC_KEY');
  expect(keys).not.toContain('ANTHROPIC_AUTH_TOKEN');
  expect(keys).not.toContain('ANTHROPIC_API_KEY');
  expect(keys).not.toContain('ANTHROPIC_BASE_URL');
  return env;
}

it('filters credentials when checking out a branch', async () => {
  await expect(createOrSwitchBranch(cwd, 'topic')).resolves.toMatchObject({ ok: true, created: true });
  expectFilteredGit(['checkout', '-b', 'topic']);
});

it('filters credentials before staging and committing', async () => {
  await expect(commitAll(cwd, 'fixture commit')).resolves.toEqual({ ok: true, sha });
  expectFilteredGit(['add', '-A']);
  expectFilteredGit(['commit', '-m', 'fixture commit']);
});

it('filters credentials when pushing the current branch', async () => {
  await expect(pushCurrentBranch(cwd)).resolves.toMatchObject({ ok: true, remote: 'origin' });
  expectFilteredGit(['push']);
});

it('filters credentials during sync and keeps fetch and merge non-interactive', async () => {
  await expect(syncRepo(cwd)).resolves.toEqual({ ok: true, message: 'synced' });
  expectFilteredGit(['-c', 'credential.interactive=false', 'fetch', '--quiet', '--no-tags', 'origin', 'main'], '0');
  expectFilteredGit(['merge', '--ff-only', '--quiet', '@{u}'], '0');
  expectFilteredGit(['push']);
});

it('filters credentials when using the scratch index and keeps Git overrides', async () => {
  vi.stubEnv('GIT_INDEX_FILE', '/fixture/real-index');
  await expect(collectChanges(cwd, 'main', { intentToAdd: false })).resolves.toMatchObject({ ok: true });
  const env = expectFilteredGit(['read-tree', 'HEAD']);
  expect(env.GIT_INDEX_FILE).toMatch(/cez-scratch-index-/);
  const listing = execFileMock.mock.calls.find(([, args]) => args.includes('--name-status'));
  expect(listing?.[2].env).toMatchObject({ GIT_INDEX_FILE: env.GIT_INDEX_FILE, GIT_OPTIONAL_LOCKS: '0' });
});

it('filters credentials when reading a Git blob as bytes', async () => {
  await expect(readImageAtRev(cwd, sha, 'fixture.png')).resolves.toMatchObject({ kind: 'ok', bytes: Buffer.from([1, 2, 3]) });
  expectFilteredGit(['cat-file', 'blob', `${sha}:fixture.png`]);
});
