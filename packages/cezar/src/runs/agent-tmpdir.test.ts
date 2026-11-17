import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import * as os from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AgentTempDirError,
  agentTmpDir,
  agentTmpDirEnabled,
  agentTmpEnv,
  agentTmpRoots,
  removeAgentTmpDir,
  SOCKET_HEADROOM,
  securePrivateDir,
  sweepAgentTmpDirs,
} from './agent-tmpdir.ts';
import { execFile } from 'node:child_process';
import { createServer } from 'node:net';

/** Occupy every candidate root's project namespace with a file, so no root can mint a directory. */
function blockEveryRoot(dataDir: string): void {
  for (const ns of agentTmpRoots(dataDir)) {
    mkdirSync(dirname(ns), { recursive: true });
    writeFileSync(ns, 'not a directory', 'utf8');
  }
}

vi.mock('node:os', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:os')>(),
}));

function withPlatformTemp(check: (root: string) => void): void {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'cez-platform-fallback-'));
  const spy = vi.spyOn(os, 'tmpdir').mockImplementation(() => {
    expect(process.env.TMPDIR).toBeUndefined();
    expect(process.env.TMP).toBeUndefined();
    expect(process.env.TEMP).toBeUndefined();
    return root;
  });
  try {
    check(root);
    expect(spy).toHaveBeenCalled();
  } finally {
    spy.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
}

function gitInsideWorktree(path: string): Promise<string> {
  return new Promise((resolve) => {
    execFile('git', ['-C', path, 'rev-parse', '--is-inside-work-tree'], (error, stdout) => {
      resolve(error ? '' : stdout.trim());
    });
  });
}

/**
 * #785: every agent shared the host's temp directory, and when that directory
 * stopped accepting writes the Claude backend's output capture silently
 * truncated to nothing. These cover the two properties that fix it — a per-run
 * directory, and a preflight that fails loudly instead of spawning blind — plus
 * the reaping that keeps the first one from becoming its own leak.
 */
describe('agentTmpEnv — per-run temp directory (#785)', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(realpathSync(tmpdir()), 'cez-agent-tmpdir-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('gives the run its own directory and creates it before the backend spawns', () => {
    const env = agentTmpEnv(dataDir, 'run-a', {});
    expect(env.TMPDIR).toBe(agentTmpDir(dataDir, 'run-a'));
    expect(env.TMPDIR).not.toContain(dataDir);
    expect(existsSync(env.TMPDIR as string)).toBe(true);
  });

  it('honors an explicit CEZ_HOME and keeps it outside the checkout', () => {
    const home = mkdtempSync(join(realpathSync(tmpdir()), 'ch-'));
    const env = { CEZ_HOME: home };
    try {
      expect(agentTmpEnv(dataDir, 'explicit-home', env).TMPDIR)
        .toBe(agentTmpDir(dataDir, 'explicit-home', env));
      expect(agentTmpDir(dataDir, 'explicit-home', env)).toContain(home);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('falls back outside the checkout when CEZ_HOME is inside it', () => {
    withPlatformTemp((root) => {
      const inside = join(dataDir, 'state');
      const env = { CEZ_HOME: inside };
      const path = agentTmpDir(dataDir, 'inside-home', env);
      expect(path.startsWith(`${dataDir}/`)).toBe(false);
      expect(agentTmpEnv(dataDir, 'inside-home', env).TMPDIR).toBe(path);
      expect(dirname(dirname(path))).toBe(join(root, 'cez-agent'));
    });
  });

  // A tool that reads TMP (or TEMP) would otherwise follow the host value straight
  // back to the exhausted directory this whole change exists to escape.
  it('sets all three spellings, so nothing falls back to the host value', () => {
    const env = agentTmpEnv(dataDir, 'run-b', {});
    expect(env.TEMP).toBe(env.TMPDIR);
    expect(env.TMP).toBe(env.TMPDIR);
  });

  it('keeps runs out of each other’s scratch', () => {
    expect(agentTmpEnv(dataDir, 'run-a', {}).TMPDIR)
      .not.toBe(agentTmpEnv(dataDir, 'run-b', {}).TMPDIR);
  });

  it('keeps scratch outside a checkout when CEZ_HOME is a sibling repo directory', async () => {
    const repo = mkdtempSync(join(realpathSync(tmpdir()), 'cez-agent-boundary-repo-'));
    try {
      await new Promise<void>((resolve, reject) => {
        execFile('git', ['init', '-q', repo], (error) => (error ? reject(error) : resolve()));
      });
      const checkoutData = join(repo, '.ai', 'cezar');
      const scratch = agentTmpDir(checkoutData, 'run-boundary', {
        CEZ_HOME: join(repo, '.cezar'),
      });
      expect(relative(repo, scratch)).toMatch(/^\.\./);
      expect(await gitInsideWorktree(scratch)).not.toBe('true');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('fails with a named, actionable error when the directory cannot be created', () => {
    // The hashed project namespace occupied by a FILE — mkdir cannot make the
    // run's directory. Deterministic and portable, unlike simulating a quota.
    blockEveryRoot(dataDir);
    let thrown: unknown;
    try {
      agentTmpEnv(dataDir, 'run-c', {});
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(AgentTempDirError);
    expect((thrown as Error).message).toContain('agent temp directory is not writable');
    expect((thrown as Error).message).toContain('/run-c');
    // The remedy names the opt-out, so the message alone is enough to act on.
    expect((thrown as Error).message).toContain('CEZ_AGENT_TMPDIR=0');
  });

  // The failure this exists for is a directory that exists and accepts an inode but
  // rejects the write (`EDQUOT`). A read-only directory is the portable stand-in —
  // skipped under root, which ignores the mode bits.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'fails when the directory exists but rejects writes',
    () => {
      const dirs = agentTmpRoots(dataDir).map((ns) => join(ns, 'run-d'));
      for (const dir of dirs) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        chmodSync(dir, 0o500);
      }
      try {
        expect(() => agentTmpEnv(dataDir, 'run-d', {})).toThrow(AgentTempDirError);
      } finally {
        for (const dir of dirs) chmodSync(dir, 0o700);
      }
    },
  );

  it('a writable directory passes, and the probe leaves nothing behind', () => {
    const env = agentTmpEnv(dataDir, 'run-e', {});
    expect(readdirSync(env.TMPDIR as string)).toEqual([]);
  });

  describe('CEZ_AGENT_TMPDIR=0 opt-out', () => {
    it('leaves the host TMPDIR in force and mints no directory', () => {
      const host = mkdtempSync(join(realpathSync(tmpdir()), 'cez-host-tmp-'));
      try {
        const env = agentTmpEnv(dataDir, 'run-f', { CEZ_AGENT_TMPDIR: '0', TMPDIR: host });
        expect(env).toEqual({});
        expect(existsSync(agentTmpDir(dataDir, 'run-f'))).toBe(false);
      } finally {
        rmSync(host, { recursive: true, force: true });
      }
    });

    // The hatch turns the whole feature off, preflight included. An escape hatch
    // that still imposed the new check would be one you cannot escape through,
    // and a run that used to start must still start with it set.
    it('does not preflight anything either, however broken the host TMPDIR is', () => {
      expect(() =>
        agentTmpEnv(dataDir, 'run-g', {
          CEZ_AGENT_TMPDIR: '0',
          TMPDIR: join(dataDir, 'does-not-exist'),
        }),
      ).not.toThrow();
    });

    it('is not fooled by an unusable directory it would otherwise have minted', () => {
      mkdirSync(dirname(dirname(agentTmpDir(dataDir, 'run-h'))), { recursive: true });
      writeFileSync(dirname(agentTmpDir(dataDir, 'run-h')), 'not a directory', 'utf8');
      expect(agentTmpEnv(dataDir, 'run-h', { CEZ_AGENT_TMPDIR: '0' })).toEqual({});
    });

    it('only an exact "0" disables it', () => {
      expect(agentTmpDirEnabled({})).toBe(true);
      expect(agentTmpDirEnabled({ CEZ_AGENT_TMPDIR: '1' })).toBe(true);
      expect(agentTmpDirEnabled({ CEZ_AGENT_TMPDIR: 'false' })).toBe(true);
      expect(agentTmpDirEnabled({ CEZ_AGENT_TMPDIR: '0' })).toBe(false);
    });
  });
});

/**
 * The scratch tree is the agent's whole `TMPDIR`, and the Claude backend
 * round-trips each command's stdout and stderr through a file in it. Default
 * permissions make that world-readable, and the platform-temp fallback root is a
 * fixed path in a directory every local user can write — the pair CodeQL flagged
 * as `js/insecure-temporary-file` (high) on #1129.
 */
describe('agent scratch is private to its owner (#999)', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(realpathSync(tmpdir()), 'cez-agent-tmpdir-perm-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it.skipIf(process.platform === 'win32')('mints the run directory owner-only', () => {
    const dir = agentTmpEnv(dataDir, 'run-private', {}).TMPDIR as string;
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  // The fallback is reached only through CEZ_HOME-inside-the-checkout, so this is
  // also the end-to-end proof that agentTmpEnv vets the shared root before use.
  it.skipIf(process.platform === 'win32')('mints the platform-temp fallback root owner-only', () => {
    withPlatformTemp((root) => {
      const env = { CEZ_HOME: join(dataDir, 'state') };
      const dir = agentTmpEnv(dataDir, 'run-fallback', env).TMPDIR as string;
      expect(dir.startsWith(`${dataDir}/`)).toBe(false);
      // <platform tmp>/cez-agent/<hashed project>/<runId>
      expect(statSync(dirname(dirname(dir))).mode & 0o777).toBe(0o700);
      expect(dirname(dirname(dir))).toBe(join(root, 'cez-agent'));
    });
  });

  describe('securePrivateDir', () => {
    it.skipIf(process.platform === 'win32')('creates a missing base owner-only', () => {
      const base = join(dataDir, 'nested', 'base');
      securePrivateDir(base);
      expect(statSync(base).mode & 0o777).toBe(0o700);
    });

    // The realistic case on a long-lived box: a base minted before this guard
    // existed, left group- and world-readable by the ambient umask.
    it.skipIf(process.platform === 'win32')('re-tightens a loose base it owns', () => {
      const base = join(dataDir, 'loose');
      mkdirSync(base, { recursive: true, mode: 0o755 });
      chmodSync(base, 0o755);
      securePrivateDir(base);
      expect(statSync(base).mode & 0o777).toBe(0o700);
    });

    // The attack the fixed fallback path invites: pre-create it as a symlink into
    // a directory the attacker reads, and every agent's scratch lands there.
    it('refuses a symlinked base instead of following it', () => {
      const target = join(dataDir, 'attacker');
      const base = join(dataDir, 'link');
      mkdirSync(target, { recursive: true });
      symlinkSync(target, base);
      expect(() => securePrivateDir(base)).toThrow(AgentTempDirError);
      expect(readdirSync(target)).toEqual([]);
    });

    // The thread footer renders this message and nothing else, so the one thing it
    // tells the reader to do has to be the thing that helps.
    it('names a remedy that fits, not “free disk space”', () => {
      const base = join(dataDir, 'link-remedy');
      mkdirSync(join(dataDir, 'elsewhere'), { recursive: true });
      symlinkSync(join(dataDir, 'elsewhere'), base);
      expect(() => securePrivateDir(base)).toThrow(/remove or take ownership of that path/);
      expect(() => securePrivateDir(base)).not.toThrow(/free disk space/);
      expect(() => securePrivateDir(base)).toThrow(/CEZ_AGENT_TMPDIR=0/);
    });

    it('is idempotent across runs sharing the base', () => {
      const base = join(dataDir, 'shared');
      securePrivateDir(base);
      expect(() => securePrivateDir(base)).not.toThrow();
    });
  });
});

describe('reaping the per-run temp directories (#785)', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(realpathSync(tmpdir()), 'cez-agent-tmpdir-reap-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('removes one run’s directory and everything in it', () => {
    const dir = agentTmpEnv(dataDir, 'run-a', {}).TMPDIR as string;
    writeFileSync(join(dir, 'scratch.txt'), 'x', 'utf8');
    removeAgentTmpDir(dataDir, 'run-a');
    expect(existsSync(dir)).toBe(false);
  });

  it('is idempotent and never throws on a directory that is already gone', () => {
    expect(() => removeAgentTmpDir(dataDir, 'never-existed')).not.toThrow();
  });

  // Path-traversal guard: a run id is a uuid, and nothing that is not one may ever
  // reach a recursive rmSync.
  it('refuses a run id that is not a plain identifier', () => {
    const sibling = join(dataDir, 'runs');
    mkdirSync(sibling, { recursive: true });
    removeAgentTmpDir(dataDir, '../runs');
    expect(existsSync(sibling)).toBe(true);
  });

  // The one input that turns this helper into data loss: `join(dataDir, 'tmp', '..')`
  // is `<dataDir>` itself, so a guard that admits it would recursively remove every
  // run's state — runs.json included.
  it.each(['.', '..'])('refuses the relative id %j, which would resolve onto dataDir', (id) => {
    writeFileSync(join(dataDir, 'runs.json'), '[]', 'utf8');
    agentTmpEnv(dataDir, 'live', {});
    removeAgentTmpDir(dataDir, id);
    expect(existsSync(join(dataDir, 'runs.json'))).toBe(true);
    expect(existsSync(agentTmpDir(dataDir, 'live'))).toBe(true);
  });

  it('sweeps orphans left by a crash while keeping the live runs', () => {
    agentTmpEnv(dataDir, 'live', {});
    agentTmpEnv(dataDir, 'orphan-1', {});
    agentTmpEnv(dataDir, 'orphan-2', {});
    const reaped = sweepAgentTmpDirs(dataDir, ['live']);
    expect(reaped.sort()).toEqual(['orphan-1', 'orphan-2']);
    expect(existsSync(agentTmpDir(dataDir, 'live'))).toBe(true);
    expect(existsSync(agentTmpDir(dataDir, 'orphan-1'))).toBe(false);
  });

  // BACKWARD_COMPATIBILITY §3: `.ai/cezar/` is a protected surface. The sweep is
  // confined to its own `tmp/` subtree and must never see a sibling.
  it('never touches sibling run state', () => {
    agentTmpEnv(dataDir, 'orphan', {});
    mkdirSync(join(dataDir, 'runs'), { recursive: true });
    writeFileSync(join(dataDir, 'runs.json'), '[]', 'utf8');
    writeFileSync(join(dataDir, 'runs', 'a.ndjson'), '{}', 'utf8');
    sweepAgentTmpDirs(dataDir, []);
    expect(existsSync(join(dataDir, 'runs.json'))).toBe(true);
    expect(existsSync(join(dataDir, 'runs', 'a.ndjson'))).toBe(true);
  });

  // #1702: the recursive delete used to be a synchronous rimraf on the main thread; on a slow
  // volume an agent temp dir full of browser-profile files froze the cockpit for minutes. The
  // path must be free the moment the reap returns, and the delete must finish in the background.
  it('frees the run path at once and deletes the tree in the background', async () => {
    const dir = agentTmpEnv(dataDir, 'run-bg', {}).TMPDIR as string;
    const root = dirname(dir);
    mkdirSync(join(dir, 'profile', 'Default'), { recursive: true });
    writeFileSync(join(dir, 'profile', 'Default', 'Cookies'), 'x', 'utf8');
    removeAgentTmpDir(dataDir, 'run-bg');
    expect(existsSync(dir)).toBe(false);
    // Nothing was deleted on the calling tick: the tree was only detached.
    expect(readdirSync(root).filter((n) => n.startsWith('.trash-run-bg-'))).toHaveLength(1);
    // A Continue re-creates the directory while the old tree is still being deleted.
    const again = agentTmpEnv(dataDir, 'run-bg', {}).TMPDIR as string;
    expect(again).toBe(dir);
    writeFileSync(join(again, 'fresh.txt'), 'x', 'utf8');
    await vi.waitFor(() => {
      expect(readdirSync(root)).toEqual(['run-bg']);
    });
    expect(existsSync(join(again, 'fresh.txt'))).toBe(true);
  });

  it('finishes trash an interrupted background delete left behind', async () => {
    const root = dirname(agentTmpEnv(dataDir, 'live', {}).TMPDIR as string);
    const trash = join(root, '.trash-run-old-1-1');
    mkdirSync(join(trash, 'nested'), { recursive: true });
    writeFileSync(join(trash, 'nested', 'f'), 'x', 'utf8');
    expect(sweepAgentTmpDirs(dataDir, ['live'])).toEqual([]);
    await vi.waitFor(() => {
      expect(existsSync(trash)).toBe(false);
    });
    expect(existsSync(agentTmpDir(dataDir, 'live'))).toBe(true);
  });

  it('is a no-op before any run has minted a directory', () => {
    expect(sweepAgentTmpDirs(dataDir, [])).toEqual([]);
  });
});

/**
 * #1936: tools bind Unix sockets under TMPDIR — tsx at `$TMPDIR/tsx-<uid>/<pid>.pipe` —
 * and `sun_path` is 104 bytes on macOS, 108 on Linux. A scratch path built from a long
 * home and a full run uuid overflowed it, so `tsx` and commit hooks died with
 * `listen EINVAL` before doing anything.
 */
describe('agent scratch leaves room for a Unix socket (#1936)', () => {
  const runId = 'e3c8a976-1b2f-4c3d-9e8f-0123456789ab';
  let dataDir: string;
  let homeRoot: string;
  let longHome: string;
  const minted: string[] = [];

  beforeEach(() => {
    dataDir = mkdtempSync(join(realpathSync(tmpdir()), 'cez-agent-tmpdir-sock-'));
    // A home that alone eats most of the budget, like `/Users/firstname.lastname/…` —
    // outside dataDir, or the inside-the-checkout fallback would mask the overflow.
    homeRoot = mkdtempSync(join(realpathSync(tmpdir()), 'cez-agent-home-'));
    longHome = join(homeRoot, 'h'.repeat(60), '.cezar');
  });

  afterEach(() => {
    for (const dir of minted.splice(0)) rmSync(dirname(dir), { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(homeRoot, { recursive: true, force: true });
  });

  function mint(id: string, env: NodeJS.ProcessEnv): string {
    const dir = agentTmpEnv(dataDir, id, env).TMPDIR as string;
    minted.push(dir);
    return dir;
  }

  it.skipIf(process.platform === 'win32')('binds a tsx-shaped socket under a long home and a full run uuid', async () => {
    const dir = mint(runId, { CEZ_HOME: longHome });
    const socketDir = join(dir, `tsx-${process.getuid?.() ?? 0}`);
    mkdirSync(socketDir, { recursive: true });
    const server = createServer();
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(join(socketDir, `${process.pid}.pipe`), resolve);
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // The Claude Code Linux sandbox bridges its proxy through `$TMPDIR/claude-http-<16 hex>.sock`
  // (35 bytes with the slash) and loses its shell when that does not bind.
  it('leaves room for the longest known socket names under a typical home', () => {
    const limit = process.platform === 'linux' ? 107 : 103;
    const dir = mint(runId, { CEZ_HOME: join(homeRoot, '.cezar') });
    for (const name of [`/claude-http-${'f'.repeat(16)}.sock`, `/tsx-4294967295/${'9'.repeat(10)}.pipe`]) {
      expect(Buffer.byteLength(dir + name)).toBeLessThanOrEqual(limit);
    }
    expect(SOCKET_HEADROOM).toBeGreaterThanOrEqual(36);
  });

  it.skipIf(process.platform === 'win32')('binds a claude-sandbox-shaped socket under a long home', async () => {
    const dir = mint(runId, { CEZ_HOME: longHome });
    const server = createServer();
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(join(dir, `claude-http-${'a'.repeat(16)}.sock`), resolve);
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // The preferred short root is a shared path; one we cannot use must not fail the run.
  it.skipIf(process.platform === 'win32')('quietly falls to the next root when the short root is unusable', () => {
    const dir = mint(runId, { CEZ_HOME: longHome });
    const first = dir.split('/').slice(0, -2).join('/');
    rmSync(first, { recursive: true, force: true });
    writeFileSync(first, 'x');
    try {
      const alt = agentTmpEnv(dataDir, runId, { CEZ_HOME: longHome }).TMPDIR as string;
      minted.push(alt);
      expect(alt).not.toBe(dir);
      expect(existsSync(alt)).toBe(true);
    } finally {
      rmSync(first, { force: true });
    }
  });

  it('still prefers CEZ_HOME when its path fits', () => {
    const home = mkdtempSync(join(realpathSync(tmpdir()), 'ch-'));
    try {
      expect(mint(runId, { CEZ_HOME: home }).startsWith(`${home}/`)).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('gives concurrent runs distinct directories, and Continue the same one', () => {
    const other = 'e3c8a976-77aa-4c3d-9e8f-0123456789ab';
    const env = { CEZ_HOME: longHome };
    const a = mint(runId, env);
    const b = mint(other, env);
    expect(a).not.toBe(b);
    expect(agentTmpEnv(dataDir, runId, env).TMPDIR).toBe(a);
    removeAgentTmpDir(dataDir, other);
    expect(existsSync(a)).toBe(true);
  });

  // A run live across the upgrade still has its #1825-layout directory, named by the full id.
  it('keeps a live run’s pre-#1936 directory and reaps an orphan one', () => {
    const live = mint(runId, {});
    const ns = dirname(live);
    const liveLegacy = join(ns, runId);
    const orphanLegacy = join(ns, 'aaaaaaaa-1b2f-4c3d-9e8f-0123456789ab');
    mkdirSync(liveLegacy, { recursive: true });
    mkdirSync(orphanLegacy, { recursive: true });
    sweepAgentTmpDirs(dataDir, [runId]);
    expect(existsSync(live)).toBe(true);
    expect(existsSync(liveLegacy)).toBe(true);
    expect(existsSync(orphanLegacy)).toBe(false);
    removeAgentTmpDir(dataDir, runId);
    expect(existsSync(live)).toBe(false);
    expect(existsSync(liveLegacy)).toBe(false);
  });
});
