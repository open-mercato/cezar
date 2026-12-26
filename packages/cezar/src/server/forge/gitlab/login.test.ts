import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { glab } from './cli.ts';
import { createDryRunGitlabLogin, createGitlabLogin, gitlabTokenUrl } from './login.ts';

vi.mock('./cli.ts', async (importOriginal) => ({ ...(await importOriginal<typeof import('./cli.ts')>()), glab: vi.fn() }));

const HOST = 'git.example.com';
const CODE = `Copy your one-time code: ABCD1234\nOpen https://${HOST}/oauth/device in your browser\n`;

class FakeGlab extends EventEmitter {
  stdout = Object.assign(new EventEmitter(), { resume: () => {} });
  stderr = Object.assign(new EventEmitter(), { resume: () => {} });
  input = '';
  stdin = Object.assign(new EventEmitter(), { end: (text?: string) => { this.input += text ?? ''; } });
  killed = false;
  constructor(readonly args: string[], readonly env: NodeJS.ProcessEnv) { super(); }
  kill(): boolean {
    this.killed = true;
    return true;
  }
}
describe('createGitlabLogin', () => {
  const spawned: FakeGlab[] = [];
  /** Every spawned `glab` prints `output`, then exits with `code` unless it keeps waiting. */
  const login = (output: string, code?: number, onDone?: () => void) => createGitlabLogin({
    ...(onDone ? { onDone } : {}),
    spawn: (args, env) => {
      const child = new FakeGlab(args, env);
      spawned.push(child);
      setTimeout(() => {
        child.stderr.emit('data', Buffer.from(output));
        if (code !== undefined) child.emit('exit', code, null);
      }, 0);
      return child as unknown as ChildProcess;
    },
  });

  beforeEach(() => {
    spawned.length = 0;
    vi.mocked(glab).mockReset().mockRejectedValue(new Error('401'));
    vi.stubEnv('GITLAB_TOKEN', 'synthetic-old-token');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('hands out the one-time code, then reports the account once', async () => {
    const onDone = vi.fn();
    const machine = login(CODE, undefined, onDone);
    expect(await machine.start('/repo', HOST)).toEqual({ status: 'pending', host: HOST, code: 'ABCD1234', url: `https://${HOST}/oauth/device` });
    expect(spawned[0]!.args).toEqual(['auth', 'login', '--hostname', HOST, '--device']);
    expect(spawned[0]!.env).not.toHaveProperty('GITLAB_TOKEN');
    spawned[0]!.stderr.emit('data', Buffer.from('Logged in as ada\n'));
    spawned[0]!.emit('exit', 0, null);
    expect(machine.read('/repo')).toEqual({ status: 'done', host: HOST, login: 'ada' });
    machine.read('/repo');
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('treats an explicit default HTTPS port as the same sign-in host', async () => {
    const machine = login(CODE);
    const first = await machine.start('/repo', `${HOST}:443`);
    expect(first).toMatchObject({ status: 'pending', host: HOST, code: 'ABCD1234' });
    expect(await machine.start('/repo', HOST)).toEqual(first);
    expect(spawned).toHaveLength(1);
    machine.cancel('/repo');
  });

  it('keeps the first project’s code when another project tries to sign in or cancel', async () => {
    const machine = login(CODE);
    const first = await machine.start('/repo', HOST);
    for (const host of [HOST, 'gitlab.example.org']) {
      expect(await machine.start('/other', host)).toMatchObject({ status: 'failed', error: expect.stringContaining('Another GitLab sign-in is in progress') });
    }
    expect(await machine.submitToken('/other', HOST, 'synthetic-new-token')).toMatchObject({ status: 'failed' });
    expect(machine.read('/other')).toEqual({ status: 'idle' });
    machine.cancel('/other');
    expect(machine.read('/repo')).toEqual(first);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.killed).toBe(false);
    machine.cancel('/repo');
    expect(spawned[0]!.killed).toBe(true);
    expect(machine.read('/repo')).toEqual({ status: 'idle' });
  });

  it('asks for a token when glab or the server has no codes', async () => {
    expect(await login('unknown flag: --device\n', 1).start('/repo', HOST)).toEqual({ status: 'token', host: HOST, url: gitlabTokenUrl(HOST) });
  });

  it('never hands out a sign-in page on another server', async () => {
    const machine = login(CODE.replaceAll(HOST, 'evil.example.net'));
    expect(await machine.start('/repo', HOST)).toMatchObject({ status: 'token', url: gitlabTokenUrl(HOST) });
    expect(spawned[0]!.killed).toBe(true);
  });

  it('says the server cannot be reached instead of asking for a token', async () => {
    expect(await login('dial tcp: lookup: no such host\n', 1).start('/repo', HOST)).toEqual({ status: 'failed', host: HOST, error: `cezar can’t reach ${HOST}` });
  });

  it('checks a pasted token, then gives it to glab through its input only', async () => {
    vi.mocked(glab).mockResolvedValue('{"username":"ada"}');
    const machine = login('', 0);
    expect(await machine.submitToken('/repo', HOST, 'synthetic-new-token')).toEqual({ status: 'done', host: HOST, login: 'ada' });
    expect(spawned[0]!.args).toEqual(['auth', 'login', '--hostname', HOST, '--stdin']);
    expect(spawned[0]!.input).toBe('synthetic-new-token\n');
    expect(JSON.stringify(spawned[0]!.env)).not.toContain('synthetic-new-token');
  });

  it('refuses a token the server does not accept, without storing it', async () => {
    vi.mocked(glab).mockRejectedValue(Object.assign(new Error('failed'), { stderr: 'glab: 401 Unauthorized (HTTP 401)' }));
    expect(await login('', 0).submitToken('/repo', HOST, 'synthetic-new-token')).toMatchObject({
      status: 'token', error: `${HOST} didn’t accept this token. It needs the read_api scope.`,
    });
    expect(spawned).toEqual([]);
  });

  it('approves itself in a dry run', async () => {
    const machine = createDryRunGitlabLogin(1);
    expect((await machine.start('/repo', HOST)).status).toBe('pending');
    await vi.waitFor(() => expect(machine.read('/repo')).toMatchObject({ status: 'done', host: HOST }));
  });

  it('allows the project that owns the dry-run code to paste a token instead', async () => {
    vi.useFakeTimers();
    const machine = createDryRunGitlabLogin(100);
    try {
      const code = await machine.start('/repo', HOST);
      expect(code.status).toBe('pending');
      expect(await machine.submitToken('/other', HOST, 'synthetic-token')).toMatchObject({ status: 'failed' });
      expect(machine.read('/repo')).toEqual(code);
      const accepted = await machine.submitToken('/repo', 'other.example.test', 'synthetic-token');
      expect(accepted).toEqual({ status: 'done', host: 'other.example.test', login: 'dry-run' });
      await vi.advanceTimersByTimeAsync(100);
      expect(machine.read('/repo')).toEqual(accepted);
    } finally {
      machine.cancel('/repo');
      vi.useRealTimers();
    }
  });
});
