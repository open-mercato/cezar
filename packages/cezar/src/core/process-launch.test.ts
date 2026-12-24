import { execFile as rawExecFile, spawn as rawSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { probeInstallEnv } from '../server/agent-setup.ts';
import type { PtyProcess } from '../server/terminal/pty-module.ts';
import { buildChildEnv } from './agent-env.ts';
import { execFile, execFileSync, managedClaudeLaunchAuth, PROVIDER_DISCLAIM_EXEC_FLAG, spawn, spawnOperatorScript, spawnProvider, spawnSync, spawnWindowsNpm, windowsStartCommand, wrapPtyModule } from './process-launch.ts';

vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  return {
    ...original,
    spawn: vi.fn(original.spawn),
    execFile: Object.assign(vi.fn(original.execFile), { [promisify.custom]: promisify(original.execFile) }),
  };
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

  it.each([true, 'fixture-shell'])('rejects a shell option of %s before starting a subprocess', (shell) => {
    // JavaScript callers can bypass the declared option type.
    const options = { shell, timeout: 1000 } as unknown as { shell: false; timeout: number };
    const start = () => spawn(process.execPath, ['--version'], options);
    const mock = vi.mocked(rawSpawn).mockClear().mockReturnValueOnce({} as ChildProcessWithoutNullStreams);
    try {
      expect(start).toThrow('Shell options are not supported');
      expect(mock).not.toHaveBeenCalled();
      expect(() => spawnSync(process.execPath, ['--version'], options)).toThrow('Shell options are not supported');
      expect(() => execFileSync(process.execPath, options)).toThrow('Shell options are not supported');
      expect(() => execFile(process.execPath, ['--version'], options)).toThrow('Shell options are not supported');
      expect(() => promisify(execFile)(process.execPath, options)).toThrow('Shell options are not supported');
      expect(() => spawnProvider(process.execPath, ['--version'], options)).toThrow('Shell options are not supported');
    } finally {
      mock.mockReset();
    }
  });

  it('passes literal characters and argument boundaries to the executable', async () => {
    const values = ['a b', 'quoted "value"', 'a&b', '$HOME', '%PATH%', ''];
    const args = ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', '--', ...values];
    expect(await reportChild(spawn(process.execPath, args, { timeout: 5000 }))).toEqual(values);
    expect(JSON.parse(execFileSync(process.execPath, args, { timeout: 5000, encoding: 'utf8' }))).toEqual(values);
  });

  it('uses Windows command lookup for the npm prefix probe', async () => {
    vi.stubEnv('SystemRoot', 'D:\\Fixture Windows');
    vi.stubEnv('CEZAR_ENDPOINT_API_KEY', 'synthetic-parent');
    const mock = vi.mocked(rawExecFile).mockClear();
    const child = {} as ChildProcessWithoutNullStreams;
    const probe = (...args: Parameters<typeof rawExecFile>) => {
      const [, , , done] = args;
      done?.(null, process.cwd(), '');
      return child;
    };
    mock.mockImplementationOnce(probe).mockImplementationOnce(probe);
    expect(await probeInstallEnv('win32')).toMatchObject({ npm: true, npmGlobalWritable: true });
    expect(await probeInstallEnv('linux')).toMatchObject({ npm: true, npmGlobalWritable: true });
    expect(mock).toHaveBeenNthCalledWith(1, 'D:\\Fixture Windows\\System32\\cmd.exe', [
      '/d', '/s', '/v:off', '/c', 'npm prefix -g',
    ], expect.objectContaining({
      shell: false, windowsHide: true, env: expect.objectContaining({ NoDefaultCurrentDirectoryInExePath: '1' }),
    }), expect.any(Function));
    expect(mock).toHaveBeenNthCalledWith(2, 'npm', ['prefix', '-g'], expect.objectContaining({ shell: false }), expect.any(Function));
    for (const [, , options] of mock.mock.calls) {
      expect(options?.env).not.toHaveProperty('CEZAR_ENDPOINT_API_KEY');
    }
  });

  it('opens the Windows browser with cmd start and a literal HTTP URL', () => {
    vi.stubEnv('SystemRoot', 'D:\\Fixture Windows');
    vi.stubEnv('CEZAR_ENDPOINT_API_KEY', 'fixture-parent');
    vi.stubEnv('cezar_cockpit_browser_url', 'fixture-stale-value');
    const url = 'http://localhost:4321/preview?url=http%3A%2F%2F127.0.0.1%3A8080&mode=%PATH%!';
    const child = {} as ChildProcessWithoutNullStreams;
    const mock = vi.mocked(rawSpawn).mockClear().mockReturnValueOnce(child);
    expect(() => windowsStartCommand('file:///fixture')).toThrow('Expected an HTTP(S) cockpit URL');
    expect(() => windowsStartCommand('http://a".fixture.invalid')).toThrow('Unsupported character in cockpit URL');
    expect(mock).not.toHaveBeenCalled();
    spawn(...windowsStartCommand(url));
    expect(mock).toHaveBeenCalledExactlyOnceWith(
      'D:\\Fixture Windows\\System32\\cmd.exe',
      ['/d', '/s', '/v:off', '/c', 'start "" "%CEZAR_COCKPIT_BROWSER_URL%"'],
      expect.objectContaining({
        shell: false, argv0: 'cmd.exe', windowsVerbatimArguments: true, detached: true, stdio: 'ignore',
        env: expect.objectContaining({ CEZAR_COCKPIT_BROWSER_URL: url }),
      }),
    );
    const env = mock.mock.calls[0]?.[2].env;
    expect(env).not.toHaveProperty('cezar_cockpit_browser_url');
    expect(env).not.toHaveProperty('CEZAR_ENDPOINT_API_KEY');
  });

  it('passes an explicit heavy command to fixed Windows cmd without inherited provider credentials', () => {
    vi.stubEnv('SystemRoot', 'D:\\Fixture Windows');
    vi.stubEnv('ComSpec', 'untrusted-shell.exe');
    vi.stubEnv('CEZAR_ENDPOINT_API_KEY', 'fixture-parent');
    const cwd = 'D:\\fixture-worktree';
    const command = 'echo "fixture" && exit 3';
    const child = {} as ChildProcessWithoutNullStreams;
    const mock = vi.mocked(rawSpawn).mockClear().mockReturnValueOnce(child);

    expect(spawnOperatorScript(command, cwd, 'win32')).toBe(child);
    expect(mock).toHaveBeenCalledExactlyOnceWith(
      'D:\\Fixture Windows\\System32\\cmd.exe',
      ['/d', '/s', '/v:off', '/c', `"${command}"`],
      expect.objectContaining({ cwd, shell: false, stdio: 'inherit', windowsVerbatimArguments: true }),
    );
    expect(mock.mock.calls[0]?.[2].env).not.toHaveProperty('CEZAR_ENDPOINT_API_KEY');
  });

  it('keeps Windows npm arguments and managed credentials out of the command source', () => {
    vi.stubEnv('SystemRoot', 'D:\\Fixture Windows');
    const options = {
      stdio: ['ignore', 'pipe', 'pipe'] satisfies ['ignore', 'pipe', 'pipe'],
      env: {
        CEZAR_ENDPOINT_API_KEY: 'fixture-codex', CEZAR_MANAGED_ANTHROPIC_KEY: '1', ANTHROPIC_AUTH_TOKEN: 'fixture-claude',
        cezar_npm_arg_2: 'fixture-stale-value', nodeFixture: 'preserved',
      },
    };
    const child = {} as ChildProcessWithoutNullStreams;
    const mock = vi.mocked(rawSpawn).mockClear().mockReturnValueOnce(child);
    expect(() => spawnWindowsNpm(['install', 'quoted "value"'], options)).toThrow('Unsupported character in Windows npm argument');
    expect(mock).not.toHaveBeenCalled();
    spawnWindowsNpm(['install', '--prefix', 'D:\\A & B %PATH%!\\', ''], options);
    expect(mock).toHaveBeenCalledExactlyOnceWith('D:\\Fixture Windows\\System32\\cmd.exe', [
      '/d', '/s', '/v:off', '/c', 'npm.cmd "%CEZAR_NPM_ARG_0%" "%CEZAR_NPM_ARG_1%" "%CEZAR_NPM_ARG_2%" ""',
    ], expect.objectContaining({
      shell: false, argv0: 'cmd.exe', windowsVerbatimArguments: true,
      env: {
        NoDefaultCurrentDirectoryInExePath: '1', nodeFixture: 'preserved',
        CEZAR_NPM_ARG_0: 'install', CEZAR_NPM_ARG_1: '--prefix', CEZAR_NPM_ARG_2: 'D:\\A & B %PATH%!\\\\',
      },
    }));
  });

  it.each(['', ';tools'])('uses native npm when no npm.cmd is on PATH (directory suffix %j)', (suffix) => {
    const cwd = mkdtempSync(join(tmpdir(), 'cez-npm-launch-'));
    try {
      const bin = join(cwd, `native bin${suffix}`);
      const batchBin = join(cwd, `batch bin${suffix}`);
      mkdirSync(bin);
      mkdirSync(batchBin);
      const native = join(bin, 'npm.exe');
      writeFileSync(native, '');
      writeFileSync(join(cwd, 'npm.cmd'), '');
      writeFileSync(join(cwd, 'npm.exe'), '');
      const options = {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'] satisfies ['ignore', 'pipe', 'pipe'],
        env: { Path: `;"${bin}";"${batchBin}"`, CEZAR_ENDPOINT_API_KEY: 'fixture-parent' },
      };
      const args = ['install', '--prefix', 'D:\\A & B %PATH%!\\', ''];
      const child = {} as ChildProcessWithoutNullStreams;
      const mock = vi.mocked(rawSpawn).mockClear().mockReturnValueOnce(child);
      expect(spawnWindowsNpm(args, options)).toBe(child);
      expect(mock).toHaveBeenCalledExactlyOnceWith(native, args, expect.objectContaining({
        cwd, shell: false, env: { Path: options.env.Path, NoDefaultCurrentDirectoryInExePath: '1' },
      }));
      expect(mock.mock.calls[0]?.[2].windowsVerbatimArguments).not.toBe(true);

      // An earlier native executable must not shadow the batch wrapper.
      writeFileSync(join(batchBin, 'npm.cmd'), '');
      mock.mockClear().mockReturnValueOnce(child);
      spawnWindowsNpm(args, options);
      expect(mock).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\\cmd\.exe$/i), [
        '/d', '/s', '/v:off', '/c', 'npm.cmd "%CEZAR_NPM_ARG_0%" "%CEZAR_NPM_ARG_1%" "%CEZAR_NPM_ARG_2%" ""',
      ], expect.objectContaining({ shell: false, windowsVerbatimArguments: true }));
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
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
    expect(wrapPtyModule({ spawn }).spawn('fixture-shell', ['-l'], options).pid).toBe(123);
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
      env: { GIT_AUTHOR_NAME: 'Fixture author' }, shell: false, stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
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
    // The kill guard patches the prototype to track children created at the boundary.
    if (path === 'core/child-kill-guard.ts') source = source.replace("import { ChildProcess } from 'node:child_process';", '');
    const rawNode = /(['"`])(?:node:)?child_process\1|\bprocess\.execve\b/.test(source);
    const rawPty = path !== 'server/terminal/pty-module.ts'
      && /(['"`])(?:node-pty|@lydell\/node-pty(?:-[a-z0-9-]+)?)(?:\/[^'"`]*)?\1|\bwrapPtyModule\b/.test(source);
    const scriptLaunch = /\bspawnScript\b/.test(source)
      && !['server-install/steps.ts', 'workflows/check-process.ts', 'worktree-lifecycle/executor.ts'].includes(path);
    const providerLaunch = /\bspawnProvider\b/.test(source)
      && !['core/claude-cli-runner.ts', 'core/codex-app-server-transport.ts'].includes(path);
    return rawNode || rawPty || scriptLaunch || providerLaunch ? [path] : [];
  });
  expect(violations).toEqual([]);
});
