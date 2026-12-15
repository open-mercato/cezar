import { afterEach, describe, expect, it } from 'vitest';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_SERVER_INSTANCE,
  agentHomePaths,
  cezarHomeDir,
  claudeStateFilePath,
  instanceSlug,
  runnableCezBin,
  isAbsolutePath,
  serverInstancesDir,
  serverLockPath,
  serverStatePath,
  workspaceConfigPath,
  workspaceUiStatePath,
} from './paths.ts';

describe('paths', () => {
  const original = process.env.CEZ_HOME;
  afterEach(() => {
    if (original === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = original;
  });

  it('defaults cezarHomeDir to ~/.cezar', () => {
    delete process.env.CEZ_HOME;
    expect(cezarHomeDir()).toBe(join(homedir(), '.cezar'));
  });

  it('honors the CEZ_HOME override', () => {
    process.env.CEZ_HOME = '/tmp/cez-home-test';
    expect(cezarHomeDir()).toBe('/tmp/cez-home-test');
    expect(serverStatePath()).toBe('/tmp/cez-home-test/server.json');
    expect(serverLockPath()).toBe('/tmp/cez-home-test/server.install.lock');
  });

  it('the default instance keeps the legacy un-suffixed paths', () => {
    process.env.CEZ_HOME = '/tmp/cez-home-test';
    expect(serverStatePath(DEFAULT_SERVER_INSTANCE)).toBe('/tmp/cez-home-test/server.json');
    expect(serverLockPath(DEFAULT_SERVER_INSTANCE)).toBe('/tmp/cez-home-test/server.install.lock');
  });

  it('workspace config/ui-state live directly under the cezar home', () => {
    delete process.env.CEZ_HOME;
    expect(workspaceConfigPath()).toBe(join(homedir(), '.cezar', 'config.json'));
    expect(workspaceUiStatePath()).toBe(join(homedir(), '.cezar', 'ui-state.json'));
  });

  it('workspace paths honor the CEZ_HOME override', () => {
    process.env.CEZ_HOME = '/tmp/cez-home-test';
    expect(workspaceConfigPath()).toBe('/tmp/cez-home-test/config.json');
    expect(workspaceUiStatePath()).toBe('/tmp/cez-home-test/ui-state.json');
  });

  it('a named instance lives under server-instances/, keyed by slug', () => {
    process.env.CEZ_HOME = '/tmp/cez-home-test';
    expect(serverInstancesDir()).toBe('/tmp/cez-home-test/server-instances');
    expect(serverStatePath('shop-example-com')).toBe('/tmp/cez-home-test/server-instances/shop-example-com.json');
    expect(serverLockPath('shop-example-com')).toBe(
      '/tmp/cez-home-test/server-instances/shop-example-com.install.lock',
    );
  });
});

describe('isAbsolutePath', () => {
  it('accepts native Windows roots on win32: drive, forward-slash drive, UNC', () => {
    expect(isAbsolutePath('C:\\projects\\ProjectName', 'win32')).toBe(true);
    expect(isAbsolutePath('C:/Repos', 'win32')).toBe(true);
    expect(isAbsolutePath('\\\\server\\share\\repo', 'win32')).toBe(true);
  });

  it('refuses relative and drive-relative paths on win32', () => {
    expect(isAbsolutePath('projects\\ProjectName', 'win32')).toBe(false);
    expect(isAbsolutePath('..\\repo', 'win32')).toBe(false);
    expect(isAbsolutePath('C:repo', 'win32')).toBe(false);
    expect(isAbsolutePath('~/cezar/projects', 'win32')).toBe(false);
  });

  it('keeps the POSIX rule on POSIX — a Windows spelling is not absolute there', () => {
    expect(isAbsolutePath('/home/me/repo', 'linux')).toBe(true);
    expect(isAbsolutePath('/Users/me/repo', 'darwin')).toBe(true);
    expect(isAbsolutePath('C:\\projects\\ProjectName', 'linux')).toBe(false);
    expect(isAbsolutePath('relative/repo', 'darwin')).toBe(false);
  });
});

describe('instanceSlug', () => {
  it('lowercases and turns every non-alnum run (incl. dots) into a single dash', () => {
    expect(instanceSlug('Shop.Example.COM')).toBe('shop-example-com');
    expect(instanceSlug('a__b--c')).toBe('a-b-c');
    expect(instanceSlug('  lead.trail.  ')).toBe('lead-trail');
  });

  it('degenerate/empty input can never escape the instance namespace', () => {
    expect(instanceSlug('')).toBe(DEFAULT_SERVER_INSTANCE);
    expect(instanceSlug(undefined)).toBe(DEFAULT_SERVER_INSTANCE);
    expect(instanceSlug('.-.-')).toBe(DEFAULT_SERVER_INSTANCE);
  });
});

it('an EMPTY CEZ_HOME falls back to the default instead of a relative cwd path', () => {
  const original = process.env.CEZ_HOME;
  process.env.CEZ_HOME = '';
  try {
    expect(cezarHomeDir().startsWith('/')).toBe(true);
    expect(cezarHomeDir().endsWith('/.cezar')).toBe(true);
  } finally {
    if (original === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = original;
  }
});

describe('agentHomePaths', () => {
  it('defaults to the agents\' documented home directories', () => {
    const paths = agentHomePaths({ HOME: '/home/u' } as NodeJS.ProcessEnv);
    expect(paths.claude).toBe('/home/u/.claude');
    expect(paths.codex).toBe('/home/u/.codex');
    expect(paths.opencodeConfig).toBe('/home/u/.config/opencode');
    expect(paths.cursor).toBe('/home/u/.cursor');
    expect(paths.pi).toBe('/home/u/.pi/agent');
  });

  it('honors agent-specific home overrides', () => {
    const paths = agentHomePaths({
      HOME: '/home/u',
      CLAUDE_CONFIG_DIR: '/opt/claude-klaudiusz',
      CODEX_HOME: '/opt/codex',
      CURSOR_CONFIG_DIR: '/opt/cursor',
      XDG_CONFIG_HOME: '/xdg',
      PI_CODING_AGENT_DIR: '/opt/pi-agent',
    } as NodeJS.ProcessEnv);
    expect(paths.claude).toBe('/opt/claude-klaudiusz');
    expect(paths.codex).toBe('/opt/codex');
    expect(paths.opencodeConfig).toBe('/xdg/opencode');
    expect(paths.cursor).toBe('/opt/cursor');
    expect(paths.pi).toBe('/opt/pi-agent');
  });

  it('ignores a blank CLAUDE_CONFIG_DIR rather than yielding a relative path', () => {
    const paths = agentHomePaths({ HOME: '/home/u', CLAUDE_CONFIG_DIR: '   ' } as NodeJS.ProcessEnv);
    expect(paths.claude).toBe('/home/u/.claude');
  });

  it('falls back to USERPROFILE when HOME is unset', () => {
    const paths = agentHomePaths({ USERPROFILE: 'C:\\Users\\u' } as unknown as NodeJS.ProcessEnv);
    expect(paths.claude).toContain('.claude');
  });
});

describe('claudeStateFilePath', () => {
  it('is a SIBLING of the default ~/.claude', () => {
    const env = { HOME: '/home/u' } as NodeJS.ProcessEnv;
    expect(claudeStateFilePath(agentHomePaths(env).claude, env)).toBe('/home/u/.claude.json');
  });

  it('moves INSIDE an overridden config dir', () => {
    const env = { HOME: '/home/u', CLAUDE_CONFIG_DIR: '/home/u/.claude-klaudiusz' } as NodeJS.ProcessEnv;
    expect(claudeStateFilePath(agentHomePaths(env).claude, env)).toBe('/home/u/.claude-klaudiusz/.claude.json');
  });

  it('moves inside for a profile dir passed explicitly, with no env override', () => {
    // The agent-profile path: the env still says "default", but the caller resolved
    // a second account's dir. Reading `dirname()` here would hit the WRONG account's file.
    const env = { HOME: '/home/u' } as NodeJS.ProcessEnv;
    expect(claudeStateFilePath('/home/u/.claude-klaudiusz', env)).toBe('/home/u/.claude-klaudiusz/.claude.json');
  });

  it('reads an account\'s OWN state file when the cezar process carries an override', () => {
    // Review case: cezar started with CLAUDE_CONFIG_DIR=/opt/work, and `~/.claude` added as a NAMED
    // account (legal — the discovered account is /opt/work, so it is not a duplicate). The answer is
    // the file INSIDE it, because that is the one the CLI will read when cezar runs that account as
    // `CLAUDE_CONFIG_DIR=~/.claude claude`. The sibling would describe a login it never uses.
    const env = { HOME: '/home/u', CLAUDE_CONFIG_DIR: '/opt/work' } as NodeJS.ProcessEnv;
    expect(claudeStateFilePath('/home/u/.claude', env)).toBe('/home/u/.claude/.claude.json');
    expect(claudeStateFilePath('/opt/work', env)).toBe('/opt/work/.claude.json');
  });

  it('keeps the SIBLING spelling for the discovered account on a plain machine', () => {
    // The zero-config path, and the one case where the file is not inside: no override anywhere, so
    // the CLI never sees the variable.
    const env = { HOME: '/home/u' } as NodeJS.ProcessEnv;
    expect(claudeStateFilePath('/home/u/.claude', env)).toBe('/home/u/.claude.json');
  });
});

describe('runnableCezBin', () => {
  it('maps a source entry to the tsx shim plain node can run', () => {
    expect(runnableCezBin(join('/repo', 'packages', 'cezar', 'src', 'index.ts'))).toBe(
      join('/repo', 'packages', 'cezar', 'bin', 'cez-dev.mjs'),
    );
  });

  it('leaves a built entry untouched', () => {
    const built = join('/usr', 'lib', 'node_modules', 'cezar', 'dist', 'index.js');
    expect(runnableCezBin(built)).toBe(built);
  });

  it('the shim runs the source CLI under plain node', async () => {
    const { spawnSync } = await import('node:child_process');
    const { mkdtempSync, readFileSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { fileURLToPath } = await import('node:url');
    const dir = mkdtempSync(join(tmpdir(), 'cez-bin-'));
    const file = join(dir, 'handoff.md');
    writeFileSync(file, '# H\n\n## Progress log\n\n## Resume notes\n');
    const shim = runnableCezBin(fileURLToPath(new URL('./index.ts', import.meta.url)));
    const res = spawnSync(process.execPath, [shim, 'handoff', 'resume', 'probe notes'], {
      encoding: 'utf8',
      env: { ...process.env, CEZ_HANDOFF_FILE: file },
      timeout: 60_000,
    });
    expect(res.stderr).not.toMatch(/ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX/);
    expect(res.status).toBe(0);
    expect(readFileSync(file, 'utf8')).toContain('probe notes');
    rmSync(dir, { recursive: true, force: true });
  }, 90_000);
});
