import { spawn as rawSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PtyProcess } from '../server/terminal/pty-module.ts';
import { buildChildEnv } from './agent-env.ts';
import { execFile, execFileSync, managedClaudeLaunchAuth, PROVIDER_DISCLAIM_EXEC_FLAG, spawn, spawnProvider, spawnPty, spawnSync } from './process-launch.ts';

vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return { ...original, spawn: vi.fn(original.spawn) };
});

const reportEnv = ['-e', `
  const { env } = process;
  console.log(JSON.stringify({
    endpoint: env.CEZAR_ENDPOINT_API_KEY === 'fixture-codex',
    managed: env.CEZAR_MANAGED_ANTHROPIC_KEY === '1',
    bearer: env.ANTHROPIC_AUTH_TOKEN === 'fixture-claude',
    xApiKeyCleared: env.ANTHROPIC_API_KEY === '',
    endpointMetadata: env.CEZAR_ENDPOINT_ACCOUNT !== undefined,
    parentOnly: env.CEZ_TEST_PROCESS_PARENT !== undefined,
    author: env.GIT_AUTHOR_NAME,
  }));
`];

async function reportChild(child: ChildProcessWithoutNullStreams): Promise<unknown> {
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => { output += text; });
  const [code] = await once(child, 'close');
  expect(code).toBe(0);
  return JSON.parse(output);
}

afterEach(() => vi.unstubAllEnvs());

describe('subprocess environment boundary', () => {
  it('filters both inherited and explicit inputs while preserving argv, PATH and Git overrides', async () => {
    vi.stubEnv('CEZAR_MANAGED_ANTHROPIC_KEY', '1');
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'fixture-claude');
    vi.stubEnv('CEZAR_ENDPOINT_API_KEY', 'fixture-codex');
    vi.stubEnv('CEZ_TEST_PROCESS_PARENT', 'fixture-parent');
    const expected = { endpoint: false, managed: false, bearer: false, xApiKeyCleared: false, endpointMetadata: false };
    expect(await reportChild(spawn(process.execPath, reportEnv, { timeout: 5000 }))).toMatchObject({ ...expected, parentOnly: true });

    const env = {
      PATH: dirname(process.execPath),
      CEZAR_MANAGED_ANTHROPIC_KEY: '0',
      ANTHROPIC_AUTH_TOKEN: 'fixture-claude',
      CEZAR_ENDPOINT_API_KEY: 'fixture-codex',
      CEZAR_ENDPOINT_ACCOUNT: 'fixture-account',
      GIT_AUTHOR_NAME: 'Fixture author',
    };
    const options = { env, timeout: 5000, encoding: 'utf8' as const };
    const file = basename(process.execPath);
    const result = { ...expected, parentOnly: false, author: 'Fixture author' };
    expect(JSON.parse(execFileSync(file, reportEnv, options))).toEqual(result);
    expect(JSON.parse(spawnSync(file, reportEnv, options).stdout)).toEqual(result);
    const callbackResult = new Promise<string>((resolve, reject) => {
      execFile(file, reportEnv, options, (err, stdout) => err ? reject(err) : resolve(stdout));
    });
    expect(JSON.parse(await callbackResult)).toEqual(result);
    const pending = promisify(execFile)(file, reportEnv, { ...options, encoding: 'buffer' });
    expect(pending.child.pid).toBeGreaterThan(0);
    const { stdout, stderr } = await pending;
    expect(Buffer.isBuffer(stdout)).toBe(true);
    expect(JSON.parse(stdout.toString())).toEqual(result);
    expect(stderr.toString()).toBe('');
    await expect(promisify(execFile)(file, ['-e', 'console.error("fixture failure"); process.exit(3)'], options))
      .rejects.toMatchObject({ code: 3, stderr: 'fixture failure\n' });
  });

  it('filters merged PTY overrides even when only the options carry the managed marker', () => {
    const spawn = vi.fn(() => ({ pid: 123 } as PtyProcess));
    const options = {
      cwd: '/fixture', name: 'xterm-256color', cols: 80, rows: 24,
      env: {
        PATH: '/fixture/bin', TERM: 'xterm-256color',
        Cezar_Managed_Anthropic_Key: '1', CEZAR_MANAGED_ANTHROPIC_KEY: '0',
        Anthropic_Auth_Token: 'fixture-claude', ANTHROPIC_API_KEY: '',
        Cezar_Endpoint_Api_Key: 'fixture-codex',
      },
    };
    expect(spawnPty({ spawn }, 'fixture-shell', ['-l'], options).pid).toBe(123);
    expect(spawn).toHaveBeenCalledWith('fixture-shell', ['-l'], {
      ...options, env: { PATH: '/fixture/bin', TERM: 'xterm-256color' },
    });
  });

  it('authorizes only the selected account at the provider launch', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'fixture-unmanaged');
    vi.stubEnv('CEZAR_ENDPOINT_API_KEY', 'fixture-codex');
    const endpoint = 'https://claude.example.invalid';
    const extraEnv = {
      CEZAR_ENDPOINT_ACCOUNT: 'fixture-account', CEZAR_ENDPOINT_URL: endpoint,
      ANTHROPIC_BASE_URL: endpoint, ANTHROPIC_AUTH_TOKEN: 'fixture-claude',
      CEZAR_ENDPOINT_API_KEY: 'fixture-codex', GIT_AUTHOR_NAME: 'Fixture author',
    };
    const env = buildChildEnv({ backend: 'claude', extraEnv });
    expect(env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN');
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(env).not.toHaveProperty('CEZAR_ENDPOINT_API_KEY');
    expect(managedClaudeLaunchAuth({ ANTHROPIC_AUTH_TOKEN: 'fixture-claude' })).toBeUndefined();
    const options = { env, timeout: 5000 };
    expect(await reportChild(spawnProvider(process.execPath, reportEnv, options, managedClaudeLaunchAuth(extraEnv))))
      .toMatchObject({ endpoint: false, managed: true, bearer: true, xApiKeyCleared: true, endpointMetadata: false, author: 'Fixture author' });
    expect(await reportChild(spawn(process.execPath, reportEnv, { ...options, env: extraEnv })))
      .toMatchObject({ endpoint: false, managed: false, bearer: false, endpointMetadata: false, author: 'Fixture author' });
  });

  it('recognizes a managed environment when the account metadata and auth are split across inputs', () => {
    const endpoint = 'https://claude.example.invalid';
    const source = { CEZAR_ENDPOINT_ACCOUNT: 'fixture-account', CEZAR_ENDPOINT_URL: endpoint };
    const extraEnv = { ANTHROPIC_BASE_URL: endpoint, ANTHROPIC_AUTH_TOKEN: 'fixture-claude', CEZ_TASK_ID: 'fixture-task' };
    expect(buildChildEnv({ backend: 'claude', source, extraEnv })).toEqual({ CEZ_TASK_ID: 'fixture-task' });
    expect(buildChildEnv({ backend: 'claude', source: {}, extraEnv })).toEqual(extraEnv);
  });

  it.each([
    { provider: 'claude', auth: 'bearer', key: 'synthetic-claude', baseUrl: 'https://claude.example.invalid' },
    { provider: 'codex', key: 'synthetic-codex' },
  ] as const)('sends only $provider auth on the desktop provider pipe', async (auth) => {
    const trampoline = '/fixture/Cezar';
    vi.stubEnv('CEZ_DISCLAIM_EXEC', trampoline);
    vi.stubEnv('CEZAR_DISCLAIM_PROVIDER_EXEC', '1');
    const env = {
      CEZAR_MANAGED_ANTHROPIC_KEY: '1', ANTHROPIC_AUTH_TOKEN: 'synthetic-parent',
      CEZAR_ENDPOINT_API_KEY: 'synthetic-parent', GIT_AUTHOR_NAME: 'Fixture author',
    };
    const pipe = new PassThrough();
    const closed = once(pipe, 'end');
    let payload = '';
    pipe.setEncoding('utf8').on('data', (text: string) => { payload += text; });
    const child = { stdio: [null, null, null, pipe] } as unknown as ChildProcessWithoutNullStreams;
    const mock = vi.mocked(rawSpawn).mockClear().mockReturnValueOnce(child);
    const args = [PROVIDER_DISCLAIM_EXEC_FLAG, `/fixture/${auth.provider}`, '--preserve-argv'];
    expect(spawnProvider(trampoline, args, { env }, auth)).toBe(child);
    await closed;
    expect(JSON.parse(payload)).toEqual(auth);
    expect(mock).toHaveBeenCalledExactlyOnceWith(trampoline, args, {
      env: { GIT_AUTHOR_NAME: 'Fixture author' }, stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    });
    expect(() => spawnProvider(trampoline, ['--cez-disclaim-exec', args[1]!], { env }, auth)).toThrow('Invalid desktop provider launch');
    expect(() => spawnProvider(trampoline, args, { env }, { ...auth, key: 'a'.repeat(65_536) })).toThrow('exceed the launch limit');
    vi.stubEnv('CEZAR_DISCLAIM_PROVIDER_EXEC', undefined);
    expect(() => spawnProvider(trampoline, args, { env }, auth)).toThrow('Invalid desktop provider launch');
    expect(mock).toHaveBeenCalledTimes(1);
  });
});

function productionFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return ['__fixtures__', '__tests__', 'fixtures', 'test-fixtures'].includes(entry.name) ? [] : productionFiles(path);
    }
    return /\.[cm]?[jt]s$/.test(entry.name) && !/\.(?:test|testkit)\./.test(entry.name) ? [path] : [];
  });
}

it('routes production process creation through the boundary', () => {
  const src = fileURLToPath(new URL('../', import.meta.url));
  const violations = productionFiles(src).flatMap((file) => {
    const path = relative(src, file).split(sep).join('/');
    if (path === 'core/process-launch.ts') return [];
    let source = readFileSync(file, 'utf8').replace(
      /\bimport\s+type\s+\{[^}]*\}\s+from\s+(['"])(?:node:)?child_process\1/g,
      '',
    );
    // Only the kill guard needs the prototype. The parent will migrate the Claude runner.
    if (path === 'core/child-kill-guard.ts') source = source.replace("import { ChildProcess } from 'node:child_process';", '');
    if (path === 'core/claude-cli-runner.ts') source = source.replace(
      "import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';",
      '',
    );
    const rawNode = /(['"`])(?:node:)?child_process\1|\bprocess\.execve\b/.test(source);
    const rawPty = path !== 'server/terminal/pty-module.ts' && /(['"`])(?:@lydell\/)?node-pty\1/.test(source);
    const bypassPty = /\.module\s*\.spawn\s*\(/.test(source);
    const providerLaunch = /\bspawnProvider\b/.test(source)
      && !['core/claude-cli-runner.ts', 'core/codex-app-server-transport.ts'].includes(path);
    return rawNode || rawPty || bypassPty || providerLaunch ? [path] : [];
  });
  expect(violations).toEqual([]);
});
