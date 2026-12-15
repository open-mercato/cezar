import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { currentEntry, activate, activeId, assertSafeId, detectInstallKind, installId, runsFromCheckout, listInstalled, versionDir, versionEntry, versionsDir, writeManifest } from './layout.ts';
import { fetchPackageDocument, RegistryCache, registryPath } from './registry.ts';
import { SelfUpdateService } from './service.ts';
import { RestartGate, type RestartBlockerItems } from '../workspace/restart-gate.ts';
import { restartArgs } from './restart.ts';
import { runSelfUpdateCommand } from './cli.ts';
import { classifyVersion, compareVersions, devVersion, isNewer } from './semver.ts';

describe('semver', () => {
  it('shows a checkout build as -dev of its release', () => {
    expect(devVersion('0.15.2')).toBe('0.15.2-dev');
    expect(devVersion('0.15.2-nightly.20261019.4')).toBe('0.15.2-dev');
    expect(devVersion('0.15.2+cez-abc12345')).toBe('0.15.2-dev');
  });

  it('orders releases numerically, not lexically', () => {
    expect(compareVersions('1.2.10', '1.2.9')).toBe(1);
    expect(compareVersions('0.11.1', '0.9.2')).toBe(1);
    expect(compareVersions('0.11.1', '0.11.1')).toBe(0);
  });

  it('ranks a release above every prerelease of the same core, and nightlies by date', () => {
    expect(isNewer('0.11.1', '0.11.1-nightly.20260924.49')).toBe(true);
    expect(isNewer('0.11.1-nightly.20260924.49', '0.11.1')).toBe(false);
    expect(isNewer('0.11.1-nightly.20260925.50', '0.11.1-nightly.20260924.49')).toBe(true);
    expect(isNewer('0.11.2-nightly.20260901.1', '0.11.1')).toBe(true);
  });

  it('classifies dist-tag families from the prerelease identifier', () => {
    expect(classifyVersion('0.11.1')).toBe('stable');
    expect(classifyVersion('0.11.1-nightly.20260924.49')).toBe('nightly');
    expect(classifyVersion('0.9.2-pr743.1156.2')).toBe('preview');
    expect(classifyVersion('0.1.5-develop.124')).toBe('preview');
  });

  // An unparseable version must never reach the picker as a release: `status()` keeps only
  // non-preview entries, so `preview` is what drops registry junk instead of offering it.
  it('treats an unparseable version as a preview, never as a stable release', () => {
    expect(classifyVersion('not-a-version')).toBe('preview');
    expect(classifyVersion('')).toBe('preview');
    expect(classifyVersion('0.11')).toBe('preview');
  });
});

describe('managed layout', () => {
  let home: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-self-update-'));
    env = { ...process.env, CEZ_HOME: home };
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const fakeInstall = (id: string, version: string, source: 'registry' | 'local') => {
    const entry = versionEntry(id, env);
    mkdirSync(join(entry, '..'), { recursive: true });
    writeFileSync(entry, '// entry\n');
    writeManifest(id, { version, source, installedAt: new Date(Date.parse('2026-09-25T10:00:00Z') + (source === 'local' ? 1 : 0)).toISOString() }, env);
  };

  it('lists complete installs only and flips `current` atomically', () => {
    fakeInstall('0.11.0', '0.11.0', 'registry');
    fakeInstall('0.11.1+local', '0.11.1', 'local');
    // A manifest without an entry file is a torn install and must not be offered.
    writeManifest('0.10.0', { version: '0.10.0', source: 'registry', installedAt: '2026-09-01T00:00:00Z' }, env);

    expect(listInstalled(env).map((entry) => entry.id)).toEqual(['0.11.1+local', '0.11.0']);
    expect(activeId(env)).toBeNull();

    activate('0.11.0', env);
    expect(activeId(env)).toBe('0.11.0');
    // The link's NAME is the id on every platform; its target is relative on POSIX and
    // absolute on Windows, where `current` is a junction.
    expect(basename(readlinkSync(join(versionsDir(env), 'current')))).toBe('0.11.0');
    expect(existsSync(currentEntry(env))).toBe(true);

    activate('0.11.1+local', env);
    expect(activeId(env)).toBe('0.11.1+local');
    expect(listInstalled(env).find((entry) => entry.active)?.id).toBe('0.11.1+local');
    // Replacing a link leaves the version it used to point at in place.
    expect(existsSync(currentEntry(env))).toBe(true);
    expect(existsSync(versionEntry('0.11.0', env))).toBe(true);
    expect(existsSync(join(versionsDir(env), `.current.${process.pid}.tmp`))).toBe(false);
    expect(() => activate('9.9.9', env)).toThrow(/not installed/);
  });

  it('derives the install id from the source', () => {
    expect(installId('0.11.1', 'registry')).toBe('0.11.1');
    expect(installId('0.11.1', 'local')).toBe('0.11.1+local');
  });

  // `versionDir` is the path `installSpec` rm -rf's before it renames staging into place, so an
  // id that climbs out of `versions/` is a wipe of whatever it lands on. The wire schema's
  // charset alone still admits `..`; the layout has to refuse it itself.
  it('refuses a version id that could escape the versions directory', () => {
    for (const id of ['..', '.', '.hidden', '0.11.1/../..', 'a..b', '']) {
      expect(() => assertSafeId(id)).toThrow(/invalid version id/);
      expect(() => versionDir(id, env)).toThrow(/invalid version id/);
    }
    for (const id of ['0.12.0', '0.12.0+local', '0.12.0-nightly.20260927.60', '0.9.2-pr743.1156.2']) {
      expect(assertSafeId(id)).toBe(id);
      expect(versionDir(id, env)).toBe(join(versionsDir(env), id));
    }
  });

  // A bad id must not take the listing down with it. `versionDir` throws for these names now,
  // so the graceful skip has to come from `readManifest`'s own catch — none of them is
  // dot-prefixed, so the pre-existing `startsWith('.')` skip cannot be what saves the listing.
  it('skips an unsafe directory name instead of throwing out of listInstalled', () => {
    fakeInstall('0.11.0', '0.11.0', 'registry');
    for (const junk of ['a..b', '-weird', 'has space', '0.1.0;rm']) {
      mkdirSync(join(versionsDir(env), junk), { recursive: true });
    }
    expect(listInstalled(env).map((entry) => entry.id)).toEqual(['0.11.0']);
  });

  it('tells install kinds apart by where the entry file lives', () => {
    expect(detectInstallKind(versionEntry('0.11.1', env), env)).toBe('managed');
    expect(detectInstallKind('/Users/x/.npm/_npx/abc123/node_modules/@open-mercato/cezar/dist/index.js', env)).toBe('npx');
    expect(detectInstallKind('/opt/homebrew/lib/node_modules/@open-mercato/cezar/dist/index.js', env)).toBe('global-npm');
    const checkout = join(home, 'repo', 'packages', 'cezar');
    mkdirSync(join(checkout, 'src'), { recursive: true });
    mkdirSync(join(checkout, 'dist'), { recursive: true });
    writeFileSync(join(checkout, 'package.json'), '{}');
    expect(detectInstallKind(join(checkout, 'dist', 'index.js'), env)).toBe('checkout');
    expect(detectInstallKind(join(home, 'elsewhere', 'index.js'), env)).toBe('unknown');
  });

  // A worktree linked into versions/ is `managed` by path, yet runs a checkout's code.
  it('counts a checkout linked as a version as running from a checkout', () => {
    const checkout = join(home, 'repo', 'packages', 'cezar');
    mkdirSync(join(checkout, 'src'), { recursive: true });
    mkdirSync(join(checkout, 'dist'), { recursive: true });
    writeFileSync(join(checkout, 'package.json'), '{}');
    writeFileSync(join(checkout, 'dist', 'index.js'), '');
    const link = join(versionDir('0.15.2+cez-abc12345', env), 'node_modules', '@open-mercato', 'cezar');
    mkdirSync(join(link, '..'), { recursive: true });
    symlinkSync(checkout, link, 'dir');
    const entry = join(link, 'dist', 'index.js');
    expect(detectInstallKind(entry, env)).toBe('managed');
    expect(runsFromCheckout(entry, env)).toBe(true);
    fakeInstall('0.15.1', '0.15.1', 'registry');
    expect(runsFromCheckout(versionEntry('0.15.1', env), env)).toBe(false);
  });

  // Links are copies now: the manifest, not the realpath, says the code came from a checkout.
  it('counts an installed copy of a linked checkout as running from a checkout, through `current` too', () => {
    const id = '0.15.2+cez-def67890';
    const entry = versionEntry(id, env);
    mkdirSync(join(entry, '..'), { recursive: true });
    writeFileSync(entry, '');
    writeManifest(id, { version: '0.15.2', source: 'link', installedAt: '2026-09-25T10:00:00Z', checkout: '/x', branch: 'cez/def67890' }, env);
    expect(runsFromCheckout(entry, env)).toBe(true);
    activate(id, env);
    expect(runsFromCheckout(currentEntry(env), env)).toBe(true);
  });
});

describe('restart args', () => {
  it('keeps the command and flags, pins the port and never opens a second tab', () => {
    expect(restartArgs(['serve', '--repo', '/x', '--port', '4000'], 4321)).toEqual(['serve', '--repo', '/x', '--port', '4321', '--no-open']);
    expect(restartArgs(['-p', '4000', '--no-open'], 4321)).toEqual(['--port', '4321', '--no-open']);
    expect(restartArgs(['--port=4000'], 4321)).toEqual(['--port', '4321', '--no-open']);
  });
});

describe('registry document', () => {
  it('sorts versions newest first, stamps channels and publish dates, and survives a bad payload', async () => {
    const doc = await fetchPackageDocument('@open-mercato/cezar', (async () =>
      new Response(
        JSON.stringify({
          'dist-tags': { latest: '0.11.1', nightly: '0.11.1-nightly.20260924.49' },
          versions: { '0.11.0': {}, '0.11.1': {}, '0.11.1-nightly.20260924.49': {}, '0.9.2-pr743.1156.2': {} },
          time: { '0.11.1': '2026-09-20T00:00:00.000Z' },
        }),
        { status: 200 },
      )) as unknown as typeof fetch);
    expect(doc?.versions.map((entry) => entry.version)).toEqual(['0.11.1', '0.11.1-nightly.20260924.49', '0.11.0', '0.9.2-pr743.1156.2']);
    expect(doc?.versions[0]).toMatchObject({ channel: 'stable', publishedAt: '2026-09-20T00:00:00.000Z' });
    expect(doc?.versions[1]?.channel).toBe('nightly');
    expect(doc?.distTags.nightly).toBe('0.11.1-nightly.20260924.49');

    expect(await fetchPackageDocument('x', (async () => new Response('nope', { status: 500 })) as unknown as typeof fetch)).toBeNull();
    expect(await fetchPackageDocument('x', (async () => { throw new Error('offline'); }) as unknown as typeof fetch)).toBeNull();
  });
});

describe('registryPath', () => {
  it('keeps the scope marker and encodes everything after it', () => {
    expect(registryPath('@open-mercato/cezar')).toBe('@open-mercato%2Fcezar');
    expect(registryPath('cezar-cli')).toBe('cezar-cli');
    expect(registryPath('@a/b@c')).toBe('@a%2Fb%40c');
  });
});

describe('activeId without a symlink', () => {
  it('reads the text-file fallback, and answers null when nothing is there', () => {
    const home = mkdtempSync(join(tmpdir(), 'cez-active-'));
    const env = { ...process.env, CEZ_HOME: home };
    try {
      expect(activeId(env)).toBeNull();
      mkdirSync(versionsDir(env), { recursive: true });
      writeFileSync(join(versionsDir(env), 'current'), '0.11.1\n');
      expect(activeId(env)).toBe('0.11.1');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('update when idle', () => {
  let home: string;
  let env: NodeJS.ProcessEnv;
  let idle: boolean;
  let restart: ReturnType<typeof vi.fn<() => void>>;
  let service: SelfUpdateService;
  let gate: RestartGate;

  const fakeInstall = (id: string) => {
    const entry = versionEntry(id, env);
    mkdirSync(join(entry, '..'), { recursive: true });
    writeFileSync(entry, '// entry\n');
    writeManifest(id, { version: id, source: 'registry', installedAt: '2026-10-18T10:00:00Z' }, env);
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-update-idle-'));
    env = { ...process.env, CEZ_HOME: home };
    fakeInstall('0.12.0');
    fakeInstall('0.12.1');
    activate('0.12.0', env);
    idle = false;
    restart = vi.fn<() => void>();
    gate = new RestartGate();
    gate.addSource(() => (idle ? [] : [{ kind: 'task', names: ['a running task'] }]));
    const offline = (async () => new Response('', { status: 503 })) as unknown as typeof fetch;
    service = new SelfUpdateService({
      pkgName: '@open-mercato/cezar',
      version: '0.12.0',
      entry: versionEntry('0.12.0', env),
      restart,
      runs: { activeRuns: () => (idle ? 0 : 1) },
      gate,
      idlePollMs: 10,
      env,
      registry: new RegistryCache('@open-mercato/cezar', offline),
    });
  });
  afterEach(() => {
    service.cancelScheduled();
    rmSync(home, { recursive: true, force: true });
  });

  it('waits while tasks run, then installs and restarts once the workspace is idle', async () => {
    service.scheduleWhenIdle('0.12.1');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await service.status()).scheduled?.target).toBe('0.12.1');
    expect((await service.status()).job).toBeNull();
    expect(activeId(env)).toBe('0.12.0');

    idle = true;
    await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1), { timeout: 3_000 });
    expect(activeId(env)).toBe('0.12.1');
    const status = await service.status();
    expect(status.scheduled).toBeNull();
    expect(status.job?.status).toBe('restarting');
  });

  it('keeps the hosted limits of the request that scheduled it, whoever the timer runs as', async () => {
    const repo = join(home, 'repo');
    mkdirSync(join(repo, 'packages', 'cezar'), { recursive: true });
    writeFileSync(join(repo, 'packages', 'cezar', 'package.json'), JSON.stringify({ name: '@open-mercato/cezar', version: '0.12.2' }));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-q', '-m', 'init');
    writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ id: 'cezar', root: realpathSync(repo) }] }));

    let hosted = true;
    const buildCheckout = vi.fn(async () => {});
    const offline = (async () => new Response('', { status: 503 })) as unknown as typeof fetch;
    const scoped = new SelfUpdateService({
      pkgName: '@open-mercato/cezar',
      version: '0.12.0',
      entry: versionEntry('0.12.0', env),
      restart,
      runs: { activeRuns: () => (idle ? 0 : 1) },
      gate,
      idlePollMs: 10,
      env,
      registry: new RegistryCache('@open-mercato/cezar', offline),
      trimPaths: () => hosted,
      buildCheckout,
    });
    // Refusing the link falls through to the registry: a closed port makes that npm fail at once, with no
    // network and no retry (#2249 retries only a version npm cannot see), so nothing outlives the test.
    vi.stubEnv('npm_config_registry', 'http://127.0.0.1:9/');
    vi.stubEnv('npm_config_fetch_retries', '0');
    try {
      scoped.scheduleWhenIdle('0.12.2+main');
      hosted = false; // The timer fires outside the request's relay scope.
      idle = true;
      await vi.waitFor(async () => expect((await scoped.status()).job?.status).toBe('failed'), { timeout: 10_000 });
    } finally {
      vi.unstubAllEnvs();
    }
    expect((await scoped.status()).job?.log.some((line) => line.startsWith('npm install '))).toBe(true);
    expect(buildCheckout).not.toHaveBeenCalled();
    expect(activeId(env)).toBe('0.12.0');
  });

  it('applies at once when nothing is running', async () => {
    idle = true;
    service.scheduleWhenIdle('0.12.1');
    // Still shown as pending until the restart actually fires.
    expect((await service.status()).scheduled?.target).toBe('0.12.1');
    expect((await service.status()).job?.target).toBe('0.12.1');
    await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1), { timeout: 3_000 });
    expect((await service.status()).scheduled).toBeNull();
  });

  it('never applies a cancelled schedule', async () => {
    service.scheduleWhenIdle('0.12.1');
    service.cancelScheduled();
    idle = true;
    await new Promise((resolve) => setTimeout(resolve, 50));
    const status = await service.status();
    expect(status.scheduled).toBeNull();
    expect(status.job).toBeNull();
    expect(activeId(env)).toBe('0.12.0');
  });

  it('an explicit apply supersedes the schedule', async () => {
    service.scheduleWhenIdle('0.12.1');
    service.apply('0.12.1');
    expect((await service.status()).scheduled).toBeNull();
    await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1), { timeout: 3_000 });
    idle = true;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('a plain restart when idle keeps a pending update to another version', async () => {
    service.scheduleWhenIdle('0.12.1');
    service.restartActive({ whenIdle: true });
    expect((await service.status()).scheduled?.target).toBe('0.12.1');
    idle = true;
    await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1), { timeout: 3_000 });
    expect(activeId(env)).toBe('0.12.1');
  });

  it('a plain restart now applies a pending update instead of dropping it', async () => {
    service.scheduleWhenIdle('0.12.1');
    service.restartActive({ whenIdle: false });
    await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1), { timeout: 3_000 });
    expect(activeId(env)).toBe('0.12.1');
  });

  it('a plain restart with nothing pending restarts into the active install', async () => {
    service.restartActive({ whenIdle: false });
    await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1), { timeout: 3_000 });
    expect(activeId(env)).toBe('0.12.0');
  });

  // A checkout shows `0.12.0-dev`; `cezar update` must still compare the raw `0.12.0`.
  it('cezar update from a checkout of the latest release is already up to date', async () => {
    vi.stubEnv('CEZ_HOME', home);
    activate('0.12.1', env);
    const registry = (async () =>
      new Response(JSON.stringify({ 'dist-tags': { latest: '0.12.0' }, versions: { '0.12.0': {} } }), { status: 200 })) as unknown as typeof fetch;
    const checkout = new SelfUpdateService({
      pkgName: '@open-mercato/cezar',
      version: '0.12.0',
      displayVersion: '0.12.0-dev',
      entry: join(home, 'repo', 'dist', 'index.js'),
      restart,
      env: { ...env, CEZ_UPDATE_CHANNEL: 'stable' },
      registry: new RegistryCache('@open-mercato/cezar', registry),
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(await runSelfUpdateCommand('update', [], { service: checkout, modifyPath: false })).toBe(0);
      expect(log.mock.calls.flat().join('\n')).toContain('already up to date');
      expect(activeId(env)).toBe('0.12.1');
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  describe('waits for every kind of work, not just held slots', () => {
    // The bug: a task monitoring its CI, a manager mid-turn and a setup terminal hold no parallel
    // slot, so the old slot-count "idle" restarted under all three.
    let work: Record<RestartBlockerItems['kind'], string[]>;
    let gated: SelfUpdateService;
    beforeEach(() => {
      idle = true;
      work = { task: [], manager: [], setup: [] };
      const kinds = new RestartGate();
      for (const kind of ['task', 'manager', 'setup'] as const) kinds.addSource(() => [{ kind, names: work[kind] }]);
      gate = kinds;
      gated = new SelfUpdateService({
        pkgName: '@open-mercato/cezar',
        version: '0.12.0',
        entry: versionEntry('0.12.0', env),
        restart,
        gate,
        idlePollMs: 10,
        env,
        registry: new RegistryCache('@open-mercato/cezar', (async () => new Response('', { status: 503 })) as unknown as typeof fetch),
      });
    });
    afterEach(() => gated.cancelScheduled());

    const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

    it.each([
      ['a task monitoring its CI', 'task'],
      ['a manager turn', 'manager'],
      ['an agent setup terminal', 'setup'],
    ] as const)('is deferred while %s runs, and fires once it is done', async (_label, kind) => {
      work[kind] = ['busy one'];
      gated.scheduleWhenIdle('0.12.1');
      await settle();
      const pending = await gated.status();
      expect(pending.scheduled?.target).toBe('0.12.1');
      expect(pending.restartBlockers).toEqual([`1 ${{ task: 'task', manager: 'manager', setup: 'agent setup' }[kind]} (busy one)`]);
      expect(pending.job).toBeNull();
      expect(gate.holding).toBe(true);
      expect(restart).not.toHaveBeenCalled();

      work[kind] = [];
      await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1), { timeout: 3_000 });
      expect(activeId(env)).toBe('0.12.1');
      expect((await gated.status()).scheduled).toBeNull();
    });

    it('waits until ALL of them are idle', async () => {
      work = { task: ['t'], manager: ['m'], setup: ['s'] };
      gated.scheduleWhenIdle('0.12.1');
      work.task = [];
      await settle();
      work.manager = [];
      await settle();
      expect(restart).not.toHaveBeenCalled();
      work.setup = [];
      await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1), { timeout: 3_000 });
    });

    it('re-checks right before restarting: work that started during the install is waited for', async () => {
      gated.scheduleWhenIdle('0.12.1');
      // Idle at schedule time, so the install started. Work slips in before the restart fires.
      expect((await gated.status()).job?.target).toBe('0.12.1');
      work.manager = ['a chat the user just sent'];
      await vi.waitFor(async () => expect((await gated.status()).job?.status).toBe('restarting'));
      await new Promise((resolve) => setTimeout(resolve, 900));
      expect(restart).not.toHaveBeenCalled();
      expect((await gated.status()).scheduled?.target).toBe('0.12.1');

      work.manager = [];
      await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1), { timeout: 3_000 });
    });

    it('holds new work while pending and lets it go on cancel', async () => {
      work.task = ['t'];
      const released = vi.fn();
      gate.onRelease(released);
      gated.scheduleWhenIdle('0.12.1');
      expect(gate.holding).toBe(true);
      gated.cancelScheduled();
      expect(gate.holding).toBe(false);
      expect(released).toHaveBeenCalledTimes(1);
      work.task = [];
      await settle();
      expect(restart).not.toHaveBeenCalled();
    });

    it('"Restart now" on the scheduled target restarts without waiting', async () => {
      work.task = ['t'];
      gated.scheduleWhenIdle('0.12.1');
      gated.apply('0.12.1');
      await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1), { timeout: 3_000 });
    });

    it('cancelling an activated restart that is still waiting keeps the process running', async () => {
      gated.scheduleWhenIdle('0.12.1');
      work.task = ['started during install'];
      await vi.waitFor(async () => expect((await gated.status()).job?.status).toBe('restarting'));
      gated.cancelScheduled();
      work.task = [];
      await new Promise((resolve) => setTimeout(resolve, 900));
      expect(restart).not.toHaveBeenCalled();
      const status = await gated.status();
      expect(status.job?.status).toBe('failed');
      expect(status.job?.error).toMatch(/restart cancelled/);
      expect(gate.holding).toBe(false);
    });
  });

  it('refuses up front when this install cannot update itself', () => {
    const unmanaged = new SelfUpdateService({ pkgName: 'x', version: '0.12.0', entry: join(home, 'elsewhere.js'), restart, env });
    expect(() => unmanaged.scheduleWhenIdle('0.12.1')).toThrow();
  });
});
