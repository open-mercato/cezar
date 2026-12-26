import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetGithubHostsCache } from '../../github-hosts.ts';
import type { RepoInfo } from '../git.ts';
import { forgeHostSchema, type ForgeSetting } from '@open-mercato/cezar-contract';
import { workspaceConfigPath } from '../../paths.ts';
import { forgeSettingOf, githubHostFor } from '../../workspace/forge-setting.ts';
import { forgeHosts } from '../../workspace/forge-hosts.ts';
import { detectCodeHost, forgeKindOfRemote, forgeReads, forgeWebRoot, parseRemote, resolveForge } from './index.ts';

/** Forge resolution (spec §"Forge-driver seam"): remote host → driver | null. */

const info = (remote?: string): RepoInfo => ({ root: '/repo', branch: 'main', remote });

describe('parseRemote', () => {
  it.each([
    ['https://github.com/acme/demo.git', { host: 'github.com', owner: 'acme', repo: 'demo' }],
    ['https://github.com/acme/demo', { host: 'github.com', owner: 'acme', repo: 'demo' }],
    ['https://user:token@github.com/acme/demo.git', { host: 'github.com', owner: 'acme', repo: 'demo' }],
    ['git@github.com:acme/demo.git', { host: 'github.com', owner: 'acme', repo: 'demo' }],
    ['ssh://git@github.com/acme/demo.git', { host: 'github.com', owner: 'acme', repo: 'demo' }],
    ['ssh://git@github.com:2222/acme/demo.git', { host: 'github.com', owner: 'acme', repo: 'demo' }],
    ['git://github.com/acme/demo.git', { host: 'github.com', owner: 'acme', repo: 'demo' }],
    ['https://GitHub.com/acme/demo.git', { host: 'github.com', owner: 'acme', repo: 'demo' }],
    ['https://github.com/acme/demo/', { host: 'github.com', owner: 'acme', repo: 'demo' }],
    ['git@gitlab.com:group/sub/project.git', { host: 'gitlab.com', owner: 'sub', repo: 'project' }],
  ])('parses %s', (remote, expected) => {
    expect(parseRemote(remote)).toEqual(expected);
  });

  it.each([
    ['/srv/git/demo.git'], // local bare path — not a forge
    ['../relative/path'],
    ['https://github.com/only-owner'],
    [''],
  ])('rejects %s', (remote) => {
    expect(parseRemote(remote)).toBeNull();
  });
});

describe('forgeKindOfRemote', () => {
  // The registry probe's classification (#698) — same host table as resolveForge,
  // but string-only: no driver, no repo root, no `gh`.
  it.each([
    ['https://github.com/acme/demo.git', 'github'],
    ['git@github.com:acme/demo.git', 'github'],
    ['git@gitlab.com:acme/demo.git', 'gitlab'],
    ['https://git.example.com/acme/demo.git', null],
    ['/srv/git/demo.git', null],
    [undefined, null],
  ])('classifies %s as %s', (remote, expected) => {
    expect(forgeKindOfRemote(remote)).toBe(expected);
  });
});

describe('resolveForge', () => {
  it('maps a github.com https remote to the GitHub driver', () => {
    expect(resolveForge(info('https://github.com/acme/demo.git'))?.kind).toBe('github');
  });

  it('maps a github.com scp-like remote to the GitHub driver', () => {
    expect(resolveForge(info('git@github.com:acme/demo.git'))?.kind).toBe('github');
  });

  it('selects the GitLab driver for a gitlab.com remote with no override', () => {
    expect(resolveForge(info('git@gitlab.com:acme/demo.git'))?.kind).toBe('gitlab');
  });

  it('returns null for a self-hosted host', () => {
    expect(resolveForge(info('https://git.example.com/acme/demo.git'))).toBeNull();
  });

  it('returns null when the repo has no remote', () => {
    expect(resolveForge(info(undefined))).toBeNull();
  });

  it('returns null when not in a git repo at all', () => {
    expect(resolveForge(null)).toBeNull();
  });

  it('returns null for a local-path remote', () => {
    expect(resolveForge(info('/srv/git/demo.git'))).toBeNull();
  });
});

describe('GitHub driver viewUrl', () => {
  const driver = resolveForge(info('git@github.com:acme/demo.git'))!;

  it.each([
    ['repo', 'x', 'https://github.com/acme/demo'],
    ['issue', 142, 'https://github.com/acme/demo/issues/142'],
    ['pr', 128, 'https://github.com/acme/demo/pull/128'],
    ['branch', 'feat/cockpit ui', 'https://github.com/acme/demo/tree/feat/cockpit%20ui'],
    ['commit', 'abc1234', 'https://github.com/acme/demo/commit/abc1234'],
  ] as const)('%s → %s', (kind, ref, expected) => {
    expect(driver.viewUrl(kind, ref)).toBe(expected);
  });
});

describe('GitHub Enterprise', () => {
  let configDir: string;
  const savedConfigDir = process.env.GH_CONFIG_DIR;
  beforeEach(() => {
    configDir = mkdtempSync(join(tmpdir(), 'cez-ghe-'));
    process.env.GH_CONFIG_DIR = configDir;
    resetGithubHostsCache();
  });
  afterEach(() => {
    rmSync(configDir, { recursive: true, force: true });
    process.env.GH_CONFIG_DIR = savedConfigDir;
    resetGithubHostsCache();
  });

  it.each([
    'https://company.ghe.com/acme/demo.git',
    'git@acme.ghe.com:acme/widgets.git',
  ])('recognizes %s without any gh config', (remote) => {
    expect(forgeKindOfRemote(remote)).toBe('github');
    expect(resolveForge(info(remote))?.kind).toBe('github');
  });

  it.each([
    'git@github.company.com:acme/demo.git',
    'https://github.internal/o/r',
  ])('does not guess GitHub from a github.* name without a login (%s)', (remote) => {
    expect(forgeKindOfRemote(remote)).toBeNull();
  });

  it('recognizes any host gh is signed in to, on any domain', () => {
    const remote = 'git@code.corp.example:acme/demo.git';
    expect(forgeKindOfRemote(remote)).toBeNull();
    writeFileSync(join(configDir, 'hosts.yml'), 'github.com:\n    user: me\ncode.corp.example:\n    user: me\n    oauth_token: x\n');
    resetGithubHostsCache();
    expect(forgeKindOfRemote(remote)).toBe('github');
    expect(forgeKindOfRemote('git@other.example:acme/demo.git')).toBeNull();
  });

  it('honors GH_HOST', () => {
    process.env.GH_HOST = 'code.corp.example';
    try {
      expect(forgeKindOfRemote('git@code.corp.example:acme/demo.git')).toBe('github');
    } finally {
      delete process.env.GH_HOST;
    }
  });

  it('builds web root and view URLs on the enterprise host', () => {
    const remote = 'https://user:token@company.ghe.com/acme/demo.git';
    expect(forgeWebRoot(remote)).toBe('https://company.ghe.com/acme/demo');
    const driver = resolveForge(info(remote))!;
    expect(driver.viewUrl('pr', 7)).toBe('https://company.ghe.com/acme/demo/pull/7');
    expect(driver.viewUrl('issue', 3)).toBe('https://company.ghe.com/acme/demo/issues/3');
  });
});

describe('the Code host setting', () => {
  const savedHome = process.env.CEZ_HOME;
  let home: string;
  const save = (forge?: ForgeSetting | Record<string, unknown>) => {
    mkdirSync(home, { recursive: true });
    writeFileSync(workspaceConfigPath(), JSON.stringify({ projects: [{ id: 'repo', root: '/repo', ...(forge ? { forge } : {}) }] }));
  };
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-forge-setting-'));
    process.env.CEZ_HOME = home;
  });
  afterEach(() => {
    if (savedHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  });
  const GITHUB = 'git@github.com:acme/demo.git';
  const OWN = 'git@git.example.com:acme/platform/demo.git';

  it('without one, the remote alone decides, as before', () => {
    save();
    expect(resolveForge(info(GITHUB))?.kind).toBe('github');
    expect(resolveForge(info(OWN))).toBeNull();
    expect(githubHostFor('/repo', 'github.com')).toBe('github.com');
    expect(githubHostFor('/repo', 'git.example.com')).toBeNull();
    expect(forgeReads('/repo').kind).toBe('github');
  });

  it('an unknown kind, written by a newer cezar, counts as no setting', () => {
    save({ kind: 'forgejo', host: 'git.example.com' });
    expect(forgeSettingOf('/repo')).toBeUndefined();
    expect(resolveForge(info(GITHUB))?.kind).toBe('github');
  });

  it('GitLab wins over the remote, for the project and its task worktrees only', () => {
    save({ kind: 'gitlab', host: 'git.example.com' });
    expect(resolveForge(info(OWN))?.kind).toBe('gitlab');
    expect(resolveForge({ ...info(OWN), root: '/repo/.ai/cezar/worktrees/0a1b' })?.kind).toBe('gitlab');
    expect(resolveForge({ ...info(GITHUB), root: '/repo-two' })?.kind).toBe('github');
    expect(githubHostFor('/repo', 'github.com')).toBeNull();
    expect(forgeWebRoot(OWN, forgeSettingOf('/repo'))).toBeNull();
  });

  it('GitLab reads answer unavailable instead of asking gh', async () => {
    save({ kind: 'gitlab', host: 'git.example.com' });
    const reads = forgeReads('/repo');
    expect(reads.kind).toBe('gitlab');
    expect(await reads.prChecks([7])).toMatchObject({ available: false });
  });

  it('GitHub on another server uses the server the user named', () => {
    save({ kind: 'github', host: 'github.example.com' });
    expect(resolveForge(info('git@ssh.example.com:acme/demo.git'))?.kind).toBe('github');
    expect(githubHostFor('/repo', 'ssh.example.com')).toBe('github.example.com');
    expect(forgeWebRoot('git@ssh.example.com:acme/demo.git', forgeSettingOf('/repo'))).toBe('https://github.example.com/acme/demo');
  });

  it('omits a GitHub override from both the registry and health when there is no remote', () => {
    save({ kind: 'github', host: 'github.example.com' });
    expect(forgeKindOfRemote(undefined, forgeSettingOf('/repo'))).toBeNull();
    expect(resolveForge(info())).toBeNull();
  });

  it('None turns a github.com project off', () => {
    save({ kind: 'none' });
    expect(resolveForge(info(GITHUB))).toBeNull();
    expect(forgeKindOfRemote(GITHUB, { kind: 'none' })).toBeNull();
  });

  it('takes any server name, with or without a dot, and nothing else', () => {
    for (const host of ['gitlab', 'ghe', 'git.example.com', 'git.example.com:8443', 'gitlab:8080']) expect(forgeHostSchema.safeParse(host).success, host).toBe(true);
    for (const host of ['', 'a b', '-git', 'git-', 'git..example', 'git.', 'git/acme', 'https://git', 'git;id']) expect(forgeHostSchema.safeParse(host).success, host).toBe(false);
  });

  it('picks up an edit without a restart', () => {
    save({ kind: 'none' });
    expect(forgeSettingOf('/repo')).toEqual({ kind: 'none' });
    save({ kind: 'gitlab', host: 'git.example.com' });
    expect(forgeSettingOf('/repo')).toEqual({ kind: 'gitlab', host: 'git.example.com' });
  });

  it('detection reports the remote with its whole path', () => {
    expect(detectCodeHost(OWN)).toEqual({ remote: { host: 'git.example.com', path: 'acme/platform/demo' }, detected: null });
    expect(detectCodeHost(GITHUB).detected).toEqual({ kind: 'github', host: 'github.com', via: 'remote' });
    expect(detectCodeHost(undefined)).toEqual({ remote: null, detected: null });
  });

  it('identifies GitHub Enterprise from an anonymous probe without authorizing gh calls', async () => {
    const detected = vi.spyOn(forgeHosts, 'detect').mockReturnValue({ kind: 'github', host: 'git.example.com', via: 'server' });
    try {
      expect(forgeKindOfRemote(OWN)).toBe('github');
      expect(githubHostFor('/repo', 'git.example.com')).toBeNull();
      const driver = resolveForge(info(OWN));
      expect(await driver?.detect()).toMatchObject({ available: false, reason: 'Sign in with gh auth login --hostname git.example.com.' });
      expect(await driver?.listItems()).toMatchObject({ available: false });
    } finally {
      detected.mockRestore();
    }
  });
});
