import { describe, expect, it } from 'vitest';
import { BACKEND_ALLOW_PREFIXES, buildCheckEnv, buildChildEnv, isClaudeBackend, looksSecret, parentOnlyEnv } from './agent-env.ts';

/**
 * #427: the spawned backend must NOT inherit the full host environment. It
 * gets a curated allowlist — safe shell/toolchain vars + the backend's own
 * auth + gh + cezar's `CEZ_*` — and nothing else.
 */
describe('buildChildEnv — least-privilege child env (#427)', () => {
  const HOST: NodeJS.ProcessEnv = {
    PATH: '/usr/bin:/bin',
    HOME: '/home/dev',
    LANG: 'en_US.UTF-8',
    TERM: 'xterm',
    SSH_AUTH_SOCK: '/tmp/ssh-abc/agent.1',
    NODE_OPTIONS: '--max-old-space-size=4096',
    CARGO_HOME: '/home/dev/.cargo',
    // Secrets that must be dropped:
    AWS_ACCESS_KEY_ID: 'AKIAIOSFODNN7EXAMPLE',
    AWS_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    STRIPE_SECRET_KEY: 'sk_live_supersecretxxxxxxxx',
    NODE_AUTH_TOKEN: 'npm_tokenshouldnotleak',
    RANDOM_PASSWORD: 'hunter2hunter2',
  };

  it('forwards safe base + toolchain vars', () => {
    const env = buildChildEnv({ backend: 'claude', source: HOST });
    expect(env.PATH).toBe('/usr/bin:/bin');
    expect(env.HOME).toBe('/home/dev');
    expect(env.LANG).toBe('en_US.UTF-8');
    expect(env.TERM).toBe('xterm');
    expect(env.SSH_AUTH_SOCK).toBe('/tmp/ssh-abc/agent.1');
    expect(env.NODE_OPTIONS).toBe('--max-old-space-size=4096');
    expect(env.CARGO_HOME).toBe('/home/dev/.cargo');
  });

  it('drops arbitrary host secrets (AWS creds, stripe key, npm token, passwords)', () => {
    const env = buildChildEnv({ backend: 'claude', source: HOST });
    // No Bedrock/Vertex toggle here, so the AWS creds are not auth the backend
    // needs — the default direct-API posture drops them (see the toggle tests).
    expect(env.AWS_ACCESS_KEY_ID).toBeUndefined();
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.STRIPE_SECRET_KEY).toBeUndefined();
    expect(env.NODE_AUTH_TOKEN).toBeUndefined(); // secret name beats NODE_ prefix
    expect(env.RANDOM_PASSWORD).toBeUndefined();
  });

  it('forwards the backend auth it genuinely needs, but not another backend’s', () => {
    const src = { ...HOST, ANTHROPIC_API_KEY: 'sk-ant-xyz', OPENAI_API_KEY: 'sk-openai-xyz' };
    const claude = buildChildEnv({ backend: 'claude', source: src });
    expect(claude.ANTHROPIC_API_KEY).toBe('sk-ant-xyz');
    expect(claude.OPENAI_API_KEY).toBeUndefined();

    const codex = buildChildEnv({ backend: 'codex', source: src });
    expect(codex.OPENAI_API_KEY).toBe('sk-openai-xyz');
    expect(codex.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('keeps GITHUB_TOKEN for the gh handoff and the CEZ_* namespace', () => {
    const src = {
      ...HOST,
      GITHUB_TOKEN: 'gho_token',
      CEZ_DRY_RUN: '1',
      CEZ_MOCK_ARGS_FILE: '/tmp/args',
    };
    const env = buildChildEnv({ backend: 'claude', source: src });
    expect(env.GITHUB_TOKEN).toBe('gho_token');
    expect(env.CEZ_DRY_RUN).toBe('1');
    expect(env.CEZ_MOCK_ARGS_FILE).toBe('/tmp/args');
  });

  it('applies extraEnv (spec.env) last so per-run vars always win', () => {
    const env = buildChildEnv({
      backend: 'claude',
      source: { ...HOST, PATH: '/host' },
      extraEnv: { CEZ_HANDOFF_FILE: '/runs/x.md', PATH: '/override' },
    });
    expect(env.CEZ_HANDOFF_FILE).toBe('/runs/x.md');
    expect(env.PATH).toBe('/override');
  });

  it('removes publish credentials and SSH access for stage-only harness phases', () => {
    const env = buildChildEnv({
      backend: 'claude',
      source: {
        ...HOST,
        GITHUB_TOKEN: 'gho_token',
        GH_TOKEN: 'gh_token',
        SSH_AGENT_PID: '42',
      },
      extraEnv: { CEZ_HARNESS_STAGE_ONLY: '1' },
    });
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.SSH_AGENT_PID).toBeUndefined();
    expect(env.SSH_AUTH_SOCK).toBe('');
    expect(env.GIT_ALLOW_PROTOCOL).toBe('');
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
  });

  // a stage-only phase kept the dispatch CLI's address, so it could ask the
  // unsandboxed server to start a task that may push; only the network sandbox stood in the way.
  it('removes the dispatch channel from stage-only harness phases, and only from them', () => {
    const dispatch = {
      CEZ_API_URL: 'http://127.0.0.1:4321',
      CEZ_BIN: '/opt/cezar/dist/index.js',
      CEZ_PROJECT_ID: 'proj',
      CEZ_TREE_DIR: '/data/tree',
    };
    const staged = buildChildEnv({ backend: 'codex', source: HOST, extraEnv: { ...dispatch, CEZ_HARNESS_STAGE_ONLY: '1' } });
    for (const key of Object.keys(dispatch)) expect(staged[key]).toBeUndefined();
    const ordinary = buildChildEnv({ backend: 'codex', source: HOST, extraEnv: dispatch });
    expect(ordinary).toMatchObject(dispatch);
  });

  /**
   * #785: the run's own temp directory is delivered as `extraEnv`, and it only
   * works if it genuinely REPLACES the host's. The host copy must be gone, not
   * merely shadowed — env names are matched case-insensitively (and Windows
   * treats them that way), so a surviving `Temp`/`Tmp` beside our `TEMP`/`TMP`
   * would hand the backend the exhausted host directory under another spelling.
   */
  describe('per-run temp directory replaces the host’s (#785)', () => {
    it('overrides all three spellings when the host set all three', () => {
      const env = buildChildEnv({
        backend: 'claude',
        source: { ...HOST, TMPDIR: '/tmp', TEMP: '/tmp', TMP: '/tmp' },
        extraEnv: { TMPDIR: '/data/tmp/run-1', TEMP: '/data/tmp/run-1', TMP: '/data/tmp/run-1' },
      });
      expect(env.TMPDIR).toBe('/data/tmp/run-1');
      expect(env.TEMP).toBe('/data/tmp/run-1');
      expect(env.TMP).toBe('/data/tmp/run-1');
    });

    it('leaves no host-cased duplicate pointing back at the shared directory', () => {
      const env = buildChildEnv({
        backend: 'claude',
        source: { ...HOST, Temp: 'C:\\Windows\\Temp', Tmp: 'C:\\Windows\\Temp' },
        extraEnv: { TMPDIR: 'D:\\run-1', TEMP: 'D:\\run-1', TMP: 'D:\\run-1' },
      });
      const tempish = Object.entries(env).filter(([k]) => /^(tmpdir|temp|tmp)$/i.test(k));
      expect(tempish.map(([, v]) => v)).toEqual(['D:\\run-1', 'D:\\run-1', 'D:\\run-1']);
    });

    it('the host value still comes through when the run overrides nothing', () => {
      const env = buildChildEnv({ backend: 'claude', source: { ...HOST, TMPDIR: '/tmp' } });
      expect(env.TMPDIR).toBe('/tmp');
    });

    it('the escape hatch does not resurrect the host value either', () => {
      const env = buildChildEnv({
        backend: 'claude',
        source: { ...HOST, CEZ_AGENT_ENV_FULL: '1', Temp: 'C:\\Windows\\Temp' },
        extraEnv: { TEMP: 'D:\\run-1' },
      });
      expect(env.Temp).toBeUndefined();
      expect(env.TEMP).toBe('D:\\run-1');
    });
  });

  it('opt-in CEZ_ENV_PASSTHROUGH forwards named extras', () => {
    const src = { ...HOST, MY_TOOLCHAIN_DIR: '/opt/tc', CEZ_ENV_PASSTHROUGH: 'MY_TOOLCHAIN_DIR' };
    const env = buildChildEnv({ backend: 'claude', source: src });
    expect(env.MY_TOOLCHAIN_DIR).toBe('/opt/tc');
  });

  it('opt-in CEZ_AGENT_ENV_FULL=1 restores legacy full inheritance (escape hatch)', () => {
    const src = { ...HOST, CEZ_AGENT_ENV_FULL: '1' };
    const env = buildChildEnv({ backend: 'claude', source: src });
    expect(env.AWS_SECRET_ACCESS_KEY).toBe(HOST.AWS_SECRET_ACCESS_KEY);
  });

  /**
   * #456 review: the hatch parsed with an exact `=== '1'` while the
   * Bedrock/Vertex toggles beside it used `isTruthy`, so `=true` silently did
   * nothing. One parser, one answer — and the off/absent spellings must still
   * mean "stay hardened", since this hatch fails OPEN.
   */
  it.each(['1', 'true', 'yes'])('CEZ_AGENT_ENV_FULL=%s enables the hatch', (value) => {
    const env = buildChildEnv({ backend: 'claude', source: { ...HOST, CEZ_AGENT_ENV_FULL: value } });
    expect(env.AWS_SECRET_ACCESS_KEY).toBe(HOST.AWS_SECRET_ACCESS_KEY);
  });

  it.each(['0', 'false', ''])('CEZ_AGENT_ENV_FULL=%s stays hardened', (value) => {
    const env = buildChildEnv({ backend: 'claude', source: { ...HOST, CEZ_AGENT_ENV_FULL: value } });
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
  });
});

/**
 * #427 review (BLOCKER): Windows spells its essentials `Path`, `SystemRoot`,
 * `ComSpec`, `windir` and has no `HOME`. Exact-case matching dropped every one
 * of them, so the child env had no PATH and the backend binary could not be
 * resolved — every run on win32 broke. Matching is case-insensitive; the
 * original spelling must survive, because Windows tooling reads `Path`.
 */
describe('buildChildEnv — antigravity over SSH (#2937)', () => {
  const env = {
    SSH_CONNECTION: '10.0.0.2 50000 10.0.0.1 22',
    SSH_CLIENT: '10.0.0.2 50000 22',
    SSH_TTY: '/dev/pts/0',
  };

  // agy chooses its token store from these; without them an SSH sign-in looks signed out.
  it('forwards the SSH session indicators to antigravity', () => {
    expect(buildChildEnv({ backend: 'antigravity', source: env })).toEqual(env);
  });

  it('keeps them from other backends', () => {
    expect(buildChildEnv({ backend: 'claude', source: env })).toEqual({});
  });
});

describe('buildChildEnv — Windows-shaped env (#427 review)', () => {
  const WIN: NodeJS.ProcessEnv = {
    Path: 'C:\\Windows\\system32;C:\\Program Files\\nodejs',
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    SystemRoot: 'C:\\Windows',
    SystemDrive: 'C:',
    ComSpec: 'C:\\Windows\\system32\\cmd.exe',
    windir: 'C:\\Windows',
    USERPROFILE: 'C:\\Users\\dev',
    APPDATA: 'C:\\Users\\dev\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
    TEMP: 'C:\\Users\\dev\\AppData\\Local\\Temp',
    TMP: 'C:\\Users\\dev\\AppData\\Local\\Temp',
    ProgramFiles: 'C:\\Program Files',
    // No HOME on Windows.
  };

  it('keeps the vars a spawned binary needs, under their original casing', () => {
    const env = buildChildEnv({ backend: 'claude', source: WIN });
    expect(env.Path).toBe('C:\\Windows\\system32;C:\\Program Files\\nodejs');
    expect(env.SystemRoot).toBe('C:\\Windows');
    expect(env.ComSpec).toBe('C:\\Windows\\system32\\cmd.exe');
    expect(env.windir).toBe('C:\\Windows');
    expect(env.USERPROFILE).toBe('C:\\Users\\dev');
    expect(env.APPDATA).toBe('C:\\Users\\dev\\AppData\\Roaming');
    expect(env.LOCALAPPDATA).toBe('C:\\Users\\dev\\AppData\\Local');
    expect(env.PATHEXT).toBe('.COM;.EXE;.BAT;.CMD');
    expect(env.SystemDrive).toBe('C:');
    expect(env.ProgramFiles).toBe('C:\\Program Files');
    expect(env.TEMP).toBe('C:\\Users\\dev\\AppData\\Local\\Temp');
    // The key is NOT normalized: an upper-cased `PATH` would be a second,
    // unrelated var to Windows tooling that reads `Path`.
    expect(Object.keys(env)).toContain('Path');
    expect(Object.keys(env)).not.toContain('PATH');
  });

  it('still drops secrets whatever their casing', () => {
    const env = buildChildEnv({
      backend: 'claude',
      source: { ...WIN, Node_Auth_Token: 'npm_shouldnotleak', Stripe_Secret_Key: 'sk_live_x' },
    });
    expect(env.Node_Auth_Token).toBeUndefined(); // secret name beats the NODE_ prefix
    expect(env.Stripe_Secret_Key).toBeUndefined();
  });

  it('honors lower-cased proxy vars and CEZ_* / passthrough case-insensitively', () => {
    const env = buildChildEnv({
      backend: 'claude',
      source: { ...WIN, http_proxy: 'http://p:3128', CEZ_ENV_PASSTHROUGH: 'my_tool_dir', my_tool_dir: 'C:\\tc' },
    });
    expect(env.http_proxy).toBe('http://p:3128');
    expect(env.my_tool_dir).toBe('C:\\tc');
  });
});

/**
 * #427 review (MAJOR): `CLAUDE_CODE_USE_BEDROCK` / `_USE_VERTEX` ride in on the
 * `CLAUDE_` prefix. Forwarding the toggle while dropping the credentials it
 * switches the SDK over to is a hard auth failure, so each toggle unlocks its
 * own creds — and only while it is on.
 */
describe('buildChildEnv — Bedrock/Vertex toggles (#427 review)', () => {
  const AWS = {
    AWS_ACCESS_KEY_ID: 'AKIAIOSFODNN7EXAMPLE',
    AWS_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    AWS_SESSION_TOKEN: 'FwoGZXIvYXdzEExample',
    AWS_REGION: 'us-east-1',
    AWS_DEFAULT_REGION: 'us-east-1',
    AWS_PROFILE: 'dev',
    AWS_BEARER_TOKEN_BEDROCK: 'bedrock-bearer-xyz',
  };
  const GCP = {
    GOOGLE_APPLICATION_CREDENTIALS: '/home/dev/gcp.json',
    CLOUD_ML_REGION: 'us-east5',
    ANTHROPIC_VERTEX_PROJECT_ID: 'my-project',
    GOOGLE_CLOUD_PROJECT: 'my-project',
  };

  it.each(['claude', 'claude-cli'] as const)('%s forwards the Bedrock toggle AND the AWS creds it needs', backend => {
    const env = buildChildEnv({
      backend,
      source: { PATH: '/usr/bin', CLAUDE_CODE_USE_BEDROCK: '1', ...AWS },
    });
    expect(env.CLAUDE_CODE_USE_BEDROCK).toBe('1');
    for (const [k, v] of Object.entries(AWS)) expect(env[k]).toBe(v);
  });

  it('without the toggle the same AWS creds are dropped (least-privilege default)', () => {
    const env = buildChildEnv({ backend: 'claude', source: { PATH: '/usr/bin', ...AWS } });
    for (const k of Object.keys(AWS)) expect(env[k]).toBeUndefined();
  });

  it('CLAUDE_CODE_USE_BEDROCK=0 is not a toggle — creds stay dropped', () => {
    const env = buildChildEnv({
      backend: 'claude',
      source: { PATH: '/usr/bin', CLAUDE_CODE_USE_BEDROCK: '0', ...AWS },
    });
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
  });

  it.each(['claude', 'claude-cli'] as const)('%s forwards the Vertex GCP config it needs, but not AWS', backend => {
    const env = buildChildEnv({
      backend,
      source: { PATH: '/usr/bin', CLAUDE_CODE_USE_VERTEX: 'true', ...GCP, ...AWS },
    });
    expect(env.GOOGLE_APPLICATION_CREDENTIALS).toBe('/home/dev/gcp.json');
    expect(env.CLOUD_ML_REGION).toBe('us-east5');
    expect(env.ANTHROPIC_VERTEX_PROJECT_ID).toBe('my-project');
    expect(env.GOOGLE_CLOUD_PROJECT).toBe('my-project');
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined(); // vertex ≠ bedrock
  });

  it('a non-Claude allowlist containing CLAUDE_ cannot unlock Bedrock or Vertex creds', () => {
    const original = BACKEND_ALLOW_PREFIXES.codex;
    BACKEND_ALLOW_PREFIXES.codex = [...original, 'CLAUDE_'];
    try {
      const bedrock = buildChildEnv({
        backend: 'codex',
        source: { PATH: '/usr/bin', CLAUDE_CODE_USE_BEDROCK: '1', ...AWS },
      });
      const vertex = buildChildEnv({
        backend: 'codex',
        source: { PATH: '/usr/bin', CLAUDE_CODE_USE_VERTEX: '1', ...GCP },
      });
      expect(bedrock.CLAUDE_CODE_USE_BEDROCK).toBe('1');
      expect(bedrock.AWS_SECRET_ACCESS_KEY).toBeUndefined();
      expect(vertex.CLAUDE_CODE_USE_VERTEX).toBe('1');
      expect(vertex.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();
      expect(vertex.GOOGLE_CLOUD_PROJECT).toBeUndefined();
    } finally {
      BACKEND_ALLOW_PREFIXES.codex = original;
    }
  });

  it('uses backend identity rather than a CLAUDE_ allowlist prefix for cloud unlocks', () => {
    // A future non-Claude runner may add CLAUDE_-prefixed settings to its own
    // allowlist. That must not make it eligible for these credentials.
    expect(isClaudeBackend('codex')).toBe(false);
    expect(isClaudeBackend('opencode')).toBe(false);
    expect(isClaudeBackend('claude')).toBe(true);
    expect(isClaudeBackend('claude-cli')).toBe(true);
  });
});

/**
 * Agent accounts (spec 2026-07-29-agent-profiles) reach the child through `extraEnv`, which is
 * applied AFTER the allowlist and so bypasses it. That makes `profileEnv` the only gatekeeper —
 * these pin the two properties the rest of the design leans on.
 */
describe('agent-profile config dirs reach the child', () => {
  it('CLAUDE_CONFIG_DIR survives for claude, and via the host allowlist too', () => {
    expect(
      buildChildEnv({
        backend: 'claude',
        extraEnv: { CLAUDE_CONFIG_DIR: '/home/u/.claude-klaudiusz' },
        source: { PATH: '/usr/bin' },
      }).CLAUDE_CONFIG_DIR,
    ).toBe('/home/u/.claude-klaudiusz');
    // The `CLAUDE_` prefix means a host-level override also rides in, which is what makes it the
    // DEFAULT profile's dir rather than something cezar has to re-export.
    expect(
      buildChildEnv({
        backend: 'claude',
        source: { PATH: '/usr/bin', CLAUDE_CONFIG_DIR: '/home/u/.claude-host' },
      }).CLAUDE_CONFIG_DIR,
    ).toBe('/home/u/.claude-host');
  });

  it('CODEX_HOME survives for codex', () => {
    expect(
      buildChildEnv({
        backend: 'codex',
        extraEnv: { CODEX_HOME: '/home/u/.codex-klaudiusz' },
        source: { PATH: '/usr/bin' },
      }).CODEX_HOME,
    ).toBe('/home/u/.codex-klaudiusz');
  });

  it('the per-run account still wins under the CEZ_AGENT_ENV_FULL escape hatch', () => {
    // The hatch restores full inheritance, but `extraEnv` is applied last there too — otherwise
    // a host-level CLAUDE_CONFIG_DIR would silently outrank the account the user picked.
    const env = buildChildEnv({
      backend: 'claude',
      extraEnv: { CLAUDE_CONFIG_DIR: '/home/u/.claude-klaudiusz' },
      source: { PATH: '/usr/bin', CEZ_AGENT_ENV_FULL: '1', CLAUDE_CONFIG_DIR: '/home/u/.claude' },
    });
    expect(env.CLAUDE_CONFIG_DIR).toBe('/home/u/.claude-klaudiusz');
  });
});

describe('looksSecret', () => {
  it('flags credential-shaped names', () => {
    for (const n of ['GITHUB_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'FOO_API_KEY', 'DB_PASSWORD', 'NODE_AUTH_TOKEN']) {
      expect(looksSecret(n)).toBe(true);
    }
  });
  it('does not flag ordinary names', () => {
    for (const n of ['PATH', 'HOME', 'NODE_OPTIONS', 'CARGO_HOME', 'LANG']) {
      expect(looksSecret(n)).toBe(false);
    }
  });
});

it.each(['claude', 'codex', 'opencode'] as const)('does not forward tracker credentials to %s by default', backend => {
  const env = buildChildEnv({ backend, source: {
    PATH: '/usr/bin', JIRA_BASE_URL: 'https://acme.atlassian.net',
    JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'jira-token-value', LINEAR_API_KEY: 'linear-key-value',
  } });
  expect(env.JIRA_API_TOKEN).toBeUndefined();
  expect(env.LINEAR_API_KEY).toBeUndefined();
});

describe('buildCheckEnv', () => {
  const host = {
    PATH: '/usr/bin',
    HOME: '/home/u',
    LANG: 'en_US.UTF-8',
    LC_ALL: 'C',
    TERM: 'xterm',
    CI: 'true',
    CEZ_DRY_RUN: '1',
    NODE_OPTIONS: '--max-old-space-size=4096',
    GITHUB_TOKEN: 'gh',
    ANTHROPIC_API_KEY: 'sk-a',
    OPENAI_API_KEY: 'sk-o',
    AWS_SECRET_ACCESS_KEY: 'aws',
    DATABASE_URL: 'postgres://u:p@h/db',
    NODE_AUTH_TOKEN: 'npm',
  };

  it('keeps the host environment and drops only its credentials', () => {
    expect(Object.keys(buildCheckEnv(host)).sort()).toEqual(
      ['CEZ_DRY_RUN', 'CI', 'DATABASE_URL', 'GITHUB_TOKEN', 'HOME', 'LANG', 'LC_ALL', 'NODE_OPTIONS', 'PATH', 'TERM'].sort(),
    );
  });

  it('keeps host settings outside the agent allowlist: a profile PATH, connection URLs, cloud profiles', () => {
    const env = buildCheckEnv({
      PATH: '/home/u/.nvm/versions/node/v20/bin:/usr/bin',
      NVM_DIR: '/home/u/.nvm',
      REDIS_URL: 'redis://localhost:6379',
      AWS_PROFILE: 'dev',
      AWS_REGION: 'eu-central-1',
      MY_APP_MODE: 'test',
    });
    expect(Object.keys(env).sort()).toEqual(['AWS_PROFILE', 'AWS_REGION', 'MY_APP_MODE', 'NVM_DIR', 'PATH', 'REDIS_URL']);
  });

  it('drops every credential-shaped name, in any spelling, but not the non-secret names the pattern catches', () => {
    const env = buildCheckEnv({
      NPM_TOKEN: 'npm',
      aws_secret_access_key: 'aws',
      AWS_ACCESS_KEY_ID: 'akia',
      AWS_SESSION_TOKEN: 'sess',
      POSTGRES_PASSWORD: 'pw',
      STRIPE_API_KEY: 'sk',
      SENTRY_AUTH: 'auth',
      SIGNING_PRIVATE_KEY: 'pk',
      GOOGLE_APPLICATION_CREDENTIALS: '/k.json',
      SSH_AUTH_SOCK: '/tmp/ssh.sock',
      XDG_SESSION_TYPE: 'wayland',
      CEZ_HANDOFF_TOKEN: 'cez',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'safe.directory',
      GIT_CONFIG_VALUE_0: '*',
    });
    expect(Object.keys(env).sort()).toEqual(
      ['CEZ_HANDOFF_TOKEN', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'SSH_AUTH_SOCK', 'XDG_SESSION_TYPE'],
    );
  });

  it('honours CEZ_ENV_PASSTHROUGH and CEZ_AGENT_ENV_FULL for credentials', () => {
    const pass = buildCheckEnv({ ...host, CEZ_ENV_PASSTHROUGH: 'node_auth_token, AWS_SECRET_ACCESS_KEY' });
    expect(pass.NODE_AUTH_TOKEN).toBe('npm');
    expect(pass.AWS_SECRET_ACCESS_KEY).toBe('aws');
    expect(pass.ANTHROPIC_API_KEY).toBeUndefined();
    expect(buildCheckEnv({ ...host, CEZ_AGENT_ENV_FULL: '1' })).toEqual({ ...host, CEZ_AGENT_ENV_FULL: '1' });
  });

  describe('untrusted head', () => {
    const gh = {
      ...host,
      GH_TOKEN: 'ghp',
      GH_ENTERPRISE_TOKEN: 'ghe',
      GH_CONFIG_DIR: '/home/u/.config/gh',
      GH_HOST: 'github.example.com',
    };

    it('drops every gh credential but keeps GH_HOST and the rest of the base', () => {
      const env = buildCheckEnv(gh, { untrusted: true });
      expect(env.GITHUB_TOKEN).toBeUndefined();
      expect(env.GH_TOKEN).toBeUndefined();
      expect(env.GH_ENTERPRISE_TOKEN).toBeUndefined();
      expect(env.GH_CONFIG_DIR).toBeUndefined();
      expect(env.GH_HOST).toBe('github.example.com');
      expect(env.PATH).toBe('/usr/bin');
    });

    it('is not undone by CEZ_AGENT_ENV_FULL or CEZ_ENV_PASSTHROUGH', () => {
      const full = buildCheckEnv({ ...gh, CEZ_AGENT_ENV_FULL: '1' }, { untrusted: true });
      expect(full.GITHUB_TOKEN).toBeUndefined();
      expect(full.GH_TOKEN).toBeUndefined();
      const pass = buildCheckEnv({ ...gh, CEZ_ENV_PASSTHROUGH: 'gh_token' }, { untrusted: true });
      expect(pass.GH_TOKEN).toBeUndefined();
    });

    it('a trusted check still receives them', () => {
      expect(buildCheckEnv(gh).GITHUB_TOKEN).toBe('gh');
      expect(buildCheckEnv(gh, { untrusted: false }).GH_TOKEN).toBe('ghp');
    });
  });
});

it.each(['0', '1', 'true', 'yes'])('drops inherited tracker capabilities but admits an explicitly issued launch grant (FULL=%s)', full => {
  const source = { CEZ_AGENT_ENV_FULL: full, PATH: '/usr/bin', NORMAL_HOST_SETTING: 'preserved-in-full', CEZ_TRACKER_CAPABILITY: 'parent-grant', cez_tracker_capability: 'mixed-case-parent', CEZ_API_URL: 'http://127.0.0.1:3456' };
  const unbound = buildChildEnv({ backend: 'codex', source });
  expect(unbound.CEZ_TRACKER_CAPABILITY).toBeUndefined();
  expect(unbound.cez_tracker_capability).toBeUndefined();
  expect(unbound.CEZ_API_URL).toBe(source.CEZ_API_URL);
  expect(unbound.PATH).toBe(source.PATH);
  if (full !== '0') expect(unbound.NORMAL_HOST_SETTING).toBe(source.NORMAL_HOST_SETTING);
  const bound = buildChildEnv({ backend: 'codex', source, extraEnv: { CEZ_TRACKER_CAPABILITY: 'new-launch-grant' } });
  expect(bound.CEZ_TRACKER_CAPABILITY).toBe('new-launch-grant');
  expect(bound.cez_tracker_capability).toBeUndefined();
  expect(source.CEZ_TRACKER_CAPABILITY).toBe('parent-grant');
});

it.each(['0', '1'])('keeps the desktop shell notify switch out of agents and checks (FULL=%s)', full => {
  const source = { CEZ_AGENT_ENV_FULL: full, PATH: '/usr/bin', CEZ_DESKTOP_NOTIFY: '1', CEZ_API_URL: 'http://127.0.0.1:3456' };
  expect(buildChildEnv({ backend: 'codex', source }).CEZ_DESKTOP_NOTIFY).toBeUndefined();
  expect(buildChildEnv({ backend: 'codex', source }).CEZ_API_URL).toBe(source.CEZ_API_URL);
  expect(buildCheckEnv(source).CEZ_DESKTOP_NOTIFY).toBeUndefined();
  expect(parentOnlyEnv('cez_desktop_notify')).toBe(true);
});

describe('buildChildEnv — gemini (#581)', () => {
  const HOST: NodeJS.ProcessEnv = {
    PATH: '/usr/bin',
    HOME: '/home/dev',
    GEMINI_API_KEY: 'AIza-gemini',
    GEMINI_MODEL: 'gemini-3-flash-preview',
    GOOGLE_API_KEY: 'AIza-google',
    GOOGLE_CLOUD_PROJECT: 'proj',
    GOOGLE_CLOUD_LOCATION: 'us-central1',
    GOOGLE_APPLICATION_CREDENTIALS: '/home/dev/sa.json',
    GOOGLE_CLOUD_QUOTA_PROJECT: 'other',
    ANTHROPIC_API_KEY: 'sk-ant',
    OPENAI_API_KEY: 'sk-openai',
  };

  it('forwards the GEMINI_ family and the exact Google names Gemini CLI reads — nothing wider', () => {
    const env = buildChildEnv({ backend: 'gemini', source: HOST });
    expect(env.GEMINI_API_KEY).toBe('AIza-gemini');
    expect(env.GEMINI_MODEL).toBe('gemini-3-flash-preview');
    expect(env.GOOGLE_API_KEY).toBe('AIza-google');
    expect(env.GOOGLE_CLOUD_PROJECT).toBe('proj');
    expect(env.GOOGLE_CLOUD_LOCATION).toBe('us-central1');
    expect(env.GOOGLE_CLOUD_QUOTA_PROJECT).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
  });

  it('forwards the service-account file only while Gemini’s own Vertex selector is on', () => {
    expect(buildChildEnv({ backend: 'gemini', source: HOST }).GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();
    const vertex = buildChildEnv({ backend: 'gemini', source: { ...HOST, GOOGLE_GENAI_USE_VERTEXAI: 'true' } });
    expect(vertex.GOOGLE_GENAI_USE_VERTEXAI).toBe('true');
    expect(vertex.GOOGLE_APPLICATION_CREDENTIALS).toBe('/home/dev/sa.json');
  });

  it('gives no other backend Gemini’s Google names', () => {
    for (const backend of ['claude', 'codex', 'cursor', 'pi'] as const) {
      const env = buildChildEnv({ backend, source: { ...HOST, GOOGLE_GENAI_USE_VERTEXAI: 'true' } });
      expect(env.GOOGLE_API_KEY).toBeUndefined();
      expect(env.GOOGLE_GENAI_USE_VERTEXAI).toBeUndefined();
      expect(env.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();
    }
  });
});
