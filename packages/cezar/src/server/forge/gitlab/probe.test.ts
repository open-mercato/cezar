import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gitlabRemoteCommand } from '../../../gitlab-hosts.ts';
import { checkGitlab, clearGitlabChecks } from './probe.ts';

/** A fake `glab` on PATH: it logs every call with the token it was handed, then plays a scenario. */
const FAKE = `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
const env = process.env;
fs.appendFileSync(env.FAKE_GLAB_LOG, JSON.stringify({ args, token: env.GITLAB_TOKEN || null }) + '\\n');
const fail = (text) => { process.stderr.write(text); process.exit(1); };
if (args[0] === '--version') { console.log(env.FAKE_GLAB_VERSION || 'glab 1.55.0 (abc123)'); process.exit(0); }
if (args[1] === 'user') {
  if (env.FAKE_GLAB_USER === '401') fail('glab: 401 Unauthorized (HTTP 401)');
  if (env.FAKE_GLAB_USER === '403') fail('glab: 403 Forbidden (HTTP 403)');
  if (env.FAKE_GLAB_USER === '404') fail('glab: 404 Not Found (HTTP 404)');
  if (env.FAKE_GLAB_USER === 'down') fail('dial tcp: lookup git.example.com: no such host');
  if (env.FAKE_GLAB_USER === 'html') { console.log('<html></html>'); process.exit(0); }
  console.log(JSON.stringify({ username: 'octo' })); process.exit(0);
}
if (env.FAKE_GLAB_PROJECT === '404') fail('glab: 404 Project Not Found (HTTP 404)');
console.log(JSON.stringify({ id: 1 }));
`;

const VARS = ['PATH', 'CEZ_DRY_RUN', 'GITLAB_TOKEN', 'GITLAB_ACCESS_TOKEN', 'OAUTH_TOKEN', 'GITLAB_HOST', 'GITLAB_URI', 'GITLAB_URL', 'GL_HOST', 'GLAB_HOST', 'GLAB_CONFIG_DIR',
  'FAKE_GLAB_LOG', 'FAKE_GLAB_VERSION', 'FAKE_GLAB_USER', 'FAKE_GLAB_PROJECT'] as const;
const HOST = 'git.example.com';

it('offers a Windows command only when every argument is safe in cmd', () => {
  expect(gitlabRemoteCommand('origin', HOST, 'acme/widget', 'win32')).toBe(`git remote set-url origin git@${HOST}:acme/widget.git`);
  expect(gitlabRemoteCommand('origin', HOST, 'acme/widget copy', 'win32')).toBeUndefined();
  expect(gitlabRemoteCommand('origin', HOST, 'acme/widget copy', 'linux')).toBe(`git remote set-url origin 'git@${HOST}:acme/widget copy.git'`);
});

describe.skipIf(process.platform === 'win32')('checkGitlab', () => {
  const saved = Object.fromEntries(VARS.map((name) => [name, process.env[name]]));
  let dir: string;
  let bin: string;
  let root: string;
  let log: string;

  const remote = (url: string) => execFileSync('git', ['remote', 'add', 'origin', url], { cwd: root });
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { args: string[]; token: string | null }) : []);

  beforeEach(() => {
    for (const name of VARS) if (name !== 'PATH') delete process.env[name];
    dir = mkdtempSync(join(tmpdir(), 'cez-glab-'));
    bin = mkdtempSync(join(dir, 'bin-'));
    root = mkdtempSync(join(dir, 'repo-'));
    log = join(dir, 'calls.log');
    writeFileSync(join(bin, 'glab'), FAKE);
    chmodSync(join(bin, 'glab'), 0o755);
    process.env.PATH = `${bin}${delimiter}${saved.PATH}`;
    process.env.FAKE_GLAB_LOG = log;
    process.env.GLAB_CONFIG_DIR = dir;
    execFileSync('git', ['init', '-q'], { cwd: root });
    clearGitlabChecks();
  });
  afterEach(() => {
    for (const name of VARS) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it('names the account, and asks for the project by its whole path', async () => {
    remote(`git@${HOST}:acme/platform/widget.git`);
    expect(await checkGitlab({ root, host: HOST })).toEqual({ ok: true, text: 'Signed in as octo' });
    expect(calls().map((call) => call.args)).toContainEqual(['api', 'projects/acme%2Fplatform%2Fwidget', '--hostname', HOST]);
  });

  it.each([
    ['signed-out', { FAKE_GLAB_USER: '401' }, `glab auth login --hostname ${HOST}`],
    ['no-access', { FAKE_GLAB_USER: '403' }, undefined],
    ['not-gitlab', { FAKE_GLAB_USER: '404' }, undefined],
    ['not-gitlab', { FAKE_GLAB_USER: 'html' }, undefined],
    ['unreachable', { FAKE_GLAB_USER: 'down' }, undefined],
    ['no-access', { FAKE_GLAB_PROJECT: '404' }, undefined],
    ['outdated', { FAKE_GLAB_VERSION: 'glab 1.39.2 (old)' }, expect.stringContaining('glab')],
  ])('%s when glab answers %o', async (code, env, command) => {
    remote(`git@${HOST}:acme/widget.git`);
    Object.assign(process.env, env);
    const result = await checkGitlab({ root, host: HOST });
    expect(result).toMatchObject({ ok: false, code });
    expect(result.ok ? undefined : result.command).toEqual(command);
  });

  it('missing when glab is not on PATH', async () => {
    remote(`git@${HOST}:acme/widget.git`);
    rmSync(join(bin, 'glab'));
    const git = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nexec "${git}" "$@"\n`);
    chmodSync(join(bin, 'git'), 0o755);
    process.env.PATH = bin;
    expect(await checkGitlab({ root, host: HOST })).toMatchObject({ ok: false, code: 'missing' });
  });

  it('never starts glab for a GitHub remote or without one', async () => {
    expect(await checkGitlab({ root, host: HOST })).toMatchObject({ ok: false, code: 'no-remote' });
    remote('git@github.com:acme/widget.git');
    expect(await checkGitlab({ root, host: HOST })).toMatchObject({ ok: false, code: 'remote' });
    expect(calls()).toEqual([]);
  });

  it('only forwards an unscoped token to gitlab.com or to a host configured outside cezar', async () => {
    remote(`git@${HOST}:acme/widget.git`);
    process.env.GITLAB_TOKEN = 'synthetic-token';
    const tokens = async (host: string) => {
      rmSync(log, { force: true });
      await checkGitlab({ root, host, refresh: true });
      return [...new Set(calls().map((call) => call.token))];
    };
    expect(await tokens(HOST)).toEqual([null]);
    expect(await tokens('other.example.org')).toEqual([null]);
    expect(await tokens('gitlab.com')).toEqual(['synthetic-token']);
    execFileSync('git', ['remote', 'set-url', 'origin', 'git@other.example.org:acme/widget.git'], { cwd: root });
    expect(await tokens('other.example.org')).toEqual([null]);
  });

  it('permits a configured host and port before saving, even with an empty GL_HOST', async () => {
    const host = `${HOST}:8443`;
    remote(`https://${host}/acme/widget.git`);
    writeFileSync(join(dir, 'config.yml'), `hosts:\n  '${host}': {}\n`);
    Object.assign(process.env, { GL_HOST: '', GITLAB_TOKEN: 'synthetic-token' });
    expect(await checkGitlab({ root, host, hosted: true })).toMatchObject({ ok: true, text: 'Signed in with GITLAB_TOKEN' });
    expect(calls().every((call) => call.token === 'synthetic-token')).toBe(true);
    expect(calls().some((call) => call.args.at(-1) === host)).toBe(true);
  });

  it('does not contact an unconfigured hosted remote', async () => {
    remote('https://127.0.0.1:6379/acme/widget.git');
    expect(await checkGitlab({ root, host: '127.0.0.1:6379', hosted: true })).toMatchObject({ ok: false, code: 'no-access' });
    expect(calls()).toEqual([]);
  });

  it.each(['GITLAB_HOST', 'GL_HOST', 'GITLAB_URI'])('keeps a token set for the server in %s away from the remote’s server', async (name) => {
    remote(`git@${HOST}:acme/widget.git`);
    process.env.GITLAB_TOKEN = 'synthetic-token';
    process.env[name] = 'https://gitlab.corp.example/';
    const tokens = async (host: string) => {
      rmSync(log, { force: true });
      clearGitlabChecks();
      await checkGitlab({ root, host });
      return [...new Set(calls().map((call) => call.token))];
    };
    expect(await tokens(HOST)).toEqual([null]);
    expect(await tokens('gitlab.com')).toEqual([null]);
    expect(await tokens('gitlab.corp.example')).toEqual(['synthetic-token']);
  });

  it('says a refused token needs a scope, not a VPN', async () => {
    remote(`git@${HOST}:acme/widget.git`);
    Object.assign(process.env, { FAKE_GLAB_USER: '403', GITLAB_TOKEN: 'synthetic-token', GITLAB_HOST: HOST });
    expect(await checkGitlab({ root, host: HOST })).toMatchObject({ text: `${HOST} refused the token in GITLAB_TOKEN`, help: expect.stringContaining('read_api') });
  });

  it('suggests a remote command that names the real remote and is safe to paste', async () => {
    execFileSync('git', ['remote', 'add', 'work', 'git@github.com:acme/widget.git'], { cwd: root });
    expect(await checkGitlab({ root, host: HOST })).toMatchObject({ command: `git remote set-url work git@${HOST}:acme/widget.git` });
    execFileSync('git', ['remote', 'set-url', 'work', 'https://github.com/acme/$(id).git'], { cwd: root });
    expect(await checkGitlab({ root, host: HOST, refresh: true })).toMatchObject({ command: `git remote set-url work 'git@${HOST}:acme/$(id).git'` });
  });

  it('caches an answer until asked again', async () => {
    remote(`git@${HOST}:acme/widget.git`);
    await checkGitlab({ root, host: HOST });
    const first = calls().length;
    await checkGitlab({ root, host: HOST });
    expect(calls()).toHaveLength(first);
    await checkGitlab({ root, host: HOST, refresh: true });
    expect(calls()).toHaveLength(first * 2);
  });
});
