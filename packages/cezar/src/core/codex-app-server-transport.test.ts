import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { parse } from 'smol-toml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EOF_KILL_GRACE_MS, EOF_TERM_GRACE_MS } from './claude-cli-runner.js';
import { ENDPOINT_KEY, ENDPOINT_URL } from './api-key-endpoint.ts';
import { prepareRestrictedCodexHome } from './codex-restricted-home.ts';
import { verifyRestrictedCodexConfig } from './codex-restricted-preflight.ts';
import {
  buildCodexAppServerEnv,
  CodexAppServerRpc,
  endCodexAppServer,
  resolveCodexExecutable,
  spawnCodexAppServer,
  waitForCodexAppServerExit,
} from './codex-app-server-transport.ts';

const spawnMock = vi.hoisted(() => vi.fn<(bin: string, args: string[], opts: { env: NodeJS.ProcessEnv }) => ChildProcessWithoutNullStreams>());
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawn: spawnMock,
}));

const originalBin = process.env.CEZ_CODEX_BIN;
// Codex reports layers over JSON-RPC; smol-toml ≥1.9 parses to null-prototype objects.
const parseLayer = (text: string) => JSON.parse(JSON.stringify(parse(text))) as Record<string, unknown>;

afterEach(() => {
  if (originalBin === undefined) delete process.env.CEZ_CODEX_BIN;
  else process.env.CEZ_CODEX_BIN = originalBin;
  vi.unstubAllEnvs();
  spawnMock.mockReset();
});

function fakeChild(): { child: ChildProcessWithoutNullStreams; writes: string[] } {
  const stdin = new PassThrough();
  const writes: string[] = [];
  stdin.setEncoding('utf8');
  stdin.on('data', (chunk: string) => writes.push(chunk));
  return {
    child: { stdin } as unknown as ChildProcessWithoutNullStreams,
    writes,
  };
}

describe('Codex app-server transport', () => {
  it('resolves an explicit executable before the environment fallback', () => {
    process.env.CEZ_CODEX_BIN = '/host/codex';
    expect(resolveCodexExecutable('/configured/codex')).toBe('/configured/codex');
    expect(resolveCodexExecutable()).toBe('/host/codex');
  });

  it('uses the Codex child-env sanitizer and preserves per-run values', () => {
    const previousSecret = process.env.UNRELATED_TRANSPORT_SECRET;
    process.env.UNRELATED_TRANSPORT_SECRET = 'do-not-copy';
    try {
      const env = buildCodexAppServerEnv({ CEZ_TASK_ID: 'task-1' });
      expect(env.CEZ_TASK_ID).toBe('task-1');
      expect(env.UNRELATED_TRANSPORT_SECRET).toBeUndefined();
    } finally {
      if (previousSecret === undefined) delete process.env.UNRELATED_TRANSPORT_SECRET;
      else process.env.UNRELATED_TRANSPORT_SECRET = previousSecret;
    }
  });

  it('grants the selected key to the provider and disables shell snapshots for that launch', () => {
    vi.stubEnv('CEZ_DISCLAIM_EXEC', undefined);
    vi.stubEnv(ENDPOINT_KEY, 'fixture-inherited');
    spawnMock.mockReturnValue(fakeChild().child);
    const endpoint = 'https://codex.example.invalid/v1';
    const cwd = process.cwd();
    spawnCodexAppServer('codex-fixture', cwd, {
      [ENDPOINT_URL]: endpoint,
      [ENDPOINT_KEY]: 'fixture-selected',
      CODEX_HOME: '/fixture/codex',
      CEZ_TASK_ID: 'ordinary-task',
    });
    const [, args, options] = spawnMock.mock.calls[0]!;
    const flags = args.flatMap((arg, index) => arg === '-c' ? [args[index + 1]!] : []);
    expect(parse(flags.join('\n'))).toMatchObject({
      features: { shell_snapshot: false, shell_snapshot_v2: false },
      model_providers: { 'cezar-endpoint': { base_url: endpoint, env_key: ENDPOINT_KEY } },
    });
    expect(options.env).toMatchObject({ [ENDPOINT_KEY]: 'fixture-selected', CODEX_HOME: '/fixture/codex', CEZ_TASK_ID: 'ordinary-task' });
    expect(options.env).not.toHaveProperty(ENDPOINT_URL);
    expect(args.join(' ')).not.toContain('fixture-selected');
    expect(args).not.toContain('--strict-config');

    spawnCodexAppServer('codex-fixture', cwd, { [ENDPOINT_KEY]: 'fixture-unbound' });
    const [, plainArgs, plainOptions] = spawnMock.mock.calls[1]!;
    expect(plainArgs).toEqual(['app-server']);
    expect(plainOptions.env).not.toHaveProperty(ENDPOINT_KEY);
  });

  it.skipIf(process.platform === 'win32')('pins the restricted Codex endpoint across a post-preflight config replacement', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'cez-endpoint-transport-'));
    vi.stubEnv('CEZ_DISCLAIM_EXEC', undefined);
    spawnMock.mockReturnValue(fakeChild().child);
    try {
      const host = { CEZ_HOME: join(cwd, 'cezar'), CODEX_HOME: join(cwd, 'native') };
      const originalEndpoint = 'https://first.example.invalid/v1';
      const replacementEndpoint = 'https://second.example.invalid/v1';
      const firstEnv = { [ENDPOINT_URL]: originalEndpoint, [ENDPOINT_KEY]: 'fixture-first' };
      const first = prepareRestrictedCodexHome({ cwd, env: firstEnv }, host);
      expect(first.env).not.toHaveProperty(ENDPOINT_KEY);
      expect(first.toolEnv).not.toHaveProperty(ENDPOINT_KEY);
      spawnCodexAppServer('codex-fixture', cwd, firstEnv, first.env);

      const [, args, options] = spawnMock.mock.calls[0]!;
      const flags = args.flatMap((arg, index) => arg === '-c' ? [args[index + 1]!] : []);
      const sessionFlags = parseLayer(flags.join('\n'));
      const path = join(first.path, 'config.toml');
      const user = parseLayer(readFileSync(path, 'utf8'));
      const layers = [
        { name: { type: 'user', file: path }, config: user },
        ...(flags.length ? [{ name: { type: 'sessionFlags' }, config: sessionFlags }] : []),
      ];
      // Codex sends config/read over JSON-RPC, which serializes smol-toml's null-prototype tables.
      const verifyConfigRead = (result: unknown) => {
        verifyRestrictedCodexConfig(JSON.parse(JSON.stringify(result)), first);
      };
      verifyConfigRead({ config: { mcp_servers: {}, plugins: {}, ...user, ...sessionFlags }, layers });

      const replacement = prepareRestrictedCodexHome({
        cwd, env: { [ENDPOINT_URL]: replacementEndpoint, [ENDPOINT_KEY]: 'fixture-second' },
      }, host);
      expect(replacement.path).toBe(first.path);
      expect(parse(readFileSync(path, 'utf8'))).toMatchObject({
        model_providers: { 'cezar-endpoint': { base_url: replacementEndpoint } },
      });
      expect(args).toContain('--strict-config');
      expect(options.env[ENDPOINT_KEY]).toBe('fixture-first');
      expect(args.join(' ')).not.toContain('fixture-first');
      expect(sessionFlags).toMatchObject({
        model_provider: 'cezar-endpoint',
        model_providers: { 'cezar-endpoint': { base_url: originalEndpoint, env_key: ENDPOINT_KEY } },
      });
      expect(() => verifyConfigRead({
        config: { mcp_servers: {}, plugins: {}, ...user, ...sessionFlags },
        layers: [layers[0], { name: { type: 'sessionFlags' }, config: { ...sessionFlags, approval_policy: 'on-request' } }],
      })).toThrow(/overrides differ/);
      expect(() => verifyConfigRead({
        config: { mcp_servers: {}, plugins: {}, ...user, ...sessionFlags },
        layers: [{ name: { type: 'user', file: path }, config: replacement.config }, ...layers.slice(1)],
      })).toThrow(/isolated configuration changed/);

      const noLaunchKey = prepareRestrictedCodexHome({ cwd, env: { [ENDPOINT_URL]: originalEndpoint } }, {
        ...host, [ENDPOINT_KEY]: 'fixture-inherited',
      });
      expect(noLaunchKey.env).not.toHaveProperty(ENDPOINT_KEY);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('correlates out-of-order NDJSON responses and performs the shared handshake', async () => {
    const { child, writes } = fakeChild();
    const rpc = new CodexAppServerRpc(child);
    const first = rpc.request('first', {});
    const second = rpc.request('second', {});

    expect(rpc.dispatchResponse({ id: 2, result: { value: 'two' } })).toBe(true);
    expect(rpc.dispatchResponse({ id: 1, result: { value: 'one' } })).toBe(true);
    await expect(first).resolves.toEqual({ value: 'one' });
    await expect(second).resolves.toEqual({ value: 'two' });

    const initialized = rpc.initialize();
    expect(rpc.dispatchResponse({ id: 3, result: {} })).toBe(true);
    await initialized;
    expect(writes.join('')).toContain('"method":"initialize"');
    expect(writes.join('')).toContain('"method":"initialized"');
  });

  it('settles canonical safe integer string ids and ignores invalid string ids', async () => {
    const { child } = fakeChild();
    const rpc = new CodexAppServerRpc(child);
    const requests = Array.from({ length: 7 }, () => rpc.request('thread/start', {}));
    expect(rpc.dispatchResponse({ id: 'abc', result: {} })).toBe(false);
    expect(rpc.dispatchResponse({ id: '007', result: {} })).toBe(false);
    expect(rpc.dispatchResponse({ id: '123456789012345678901234567890', result: {} })).toBe(false);
    expect(rpc.dispatchResponse({ id: '5', result: { thread: { id: 'th' } } })).toBe(true);
    await expect(requests[4]).resolves.toEqual({ thread: { id: 'th' } });
    for (const id of [1, 2, 3, 4, 6, 7]) expect(rpc.dispatchResponse({ id, result: {} })).toBe(true);
    await Promise.all(requests);
  });

  it('rejects a correlated request with the app-server error message', async () => {
    const { child } = fakeChild();
    const rpc = new CodexAppServerRpc(child);
    const request = rpc.request('model/list', {});
    rpc.dispatchResponse({ id: 1, error: { code: -32601, message: 'method unavailable' } });
    await expect(request).rejects.toThrow('method unavailable');
  });

  it('resolves immediately when the child has already exited on a signal', async () => {
    const emitter = new EventEmitter();
    const child = Object.assign(emitter, {
      exitCode: null,
      signalCode: 'SIGTERM',
    }) as unknown as ChildProcessWithoutNullStreams;

    const result = waitForCodexAppServerExit(child);
    expect(emitter.listenerCount('exit')).toBe(0);
    await expect(result).resolves.toBeNull();
  });
});

/**
 * #703 — the runner can only tell its own teardown apart from a codex failure
 * if the watchdog reports every signal it sends. Without the callback firing,
 * the SIGTERM the escalation issues comes back as an unexplained 143.
 */
describe('endCodexAppServer watchdog', () => {
  function signallableChild(): {
    child: ChildProcessWithoutNullStreams;
    signals: NodeJS.Signals[];
    exit: (code: number) => void;
  } {
    const signals: NodeJS.Signals[] = [];
    const emitter = new EventEmitter();
    const child = Object.assign(emitter, {
      stdin: new PassThrough(),
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      killed: false,
      // Mirrors Node: `killed` records that a signal was *delivered*, not that
      // the child died. An app-server with its own SIGTERM handler stays alive
      // with the flag already set (#844).
      kill: (signal: NodeJS.Signals) => {
        signals.push(signal);
        Object.assign(child, { killed: true });
        return true;
      },
    }) as unknown as ChildProcessWithoutNullStreams;
    const exit = (code: number) => {
      Object.assign(child, { exitCode: code });
      emitter.emit('exit', code, null);
    };
    return { child, signals, exit };
  }

  it('reports each escalation step so the runner can classify the exit', () => {
    vi.useFakeTimers();
    try {
      const { child, signals } = signallableChild();
      // How many signals had been sent when the callback fired — the flag must
      // be set BEFORE each kill, or the exit can race ahead of it.
      const reportedBeforeKill: number[] = [];
      endCodexAppServer(child, undefined, () => reportedBeforeKill.push(signals.length));

      // EOF alone: the server is given the full grace period first.
      expect(signals).toEqual([]);

      vi.advanceTimersByTime(EOF_TERM_GRACE_MS);
      expect(signals).toEqual(['SIGTERM']);
      expect(reportedBeforeKill).toEqual([0]);

      vi.advanceTimersByTime(EOF_KILL_GRACE_MS);
      expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
      expect(reportedBeforeKill).toEqual([0, 1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays silent when the app-server exits on EOF by itself', () => {
    vi.useFakeTimers();
    try {
      const { child, signals, exit } = signallableChild();
      let reported = 0;
      endCodexAppServer(child, undefined, () => {
        reported += 1;
      });
      exit(0);

      vi.advanceTimersByTime(EOF_TERM_GRACE_MS + EOF_KILL_GRACE_MS);
      expect(signals).toEqual([]);
      expect(reported).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  // #844 — the regression that gating on `child.killed` produced: the SIGTERM
  // this watchdog sends sets the flag, so the escalation vetoed itself and an
  // app-server that handles SIGTERM survived the entire teardown window.
  it('escalates to SIGKILL even though Node already flagged the child as killed', () => {
    vi.useFakeTimers();
    try {
      const { child, signals } = signallableChild();
      endCodexAppServer(child);

      vi.advanceTimersByTime(EOF_TERM_GRACE_MS);
      expect(signals).toEqual(['SIGTERM']);
      // Delivery, not death: the app-server handled the signal and runs on.
      expect(child.killed).toBe(true);
      expect(child.exitCode).toBeNull();

      vi.advanceTimersByTime(EOF_KILL_GRACE_MS);
      expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops escalating once the app-server really exits after SIGTERM', () => {
    vi.useFakeTimers();
    try {
      const { child, signals, exit } = signallableChild();
      endCodexAppServer(child);

      vi.advanceTimersByTime(EOF_TERM_GRACE_MS);
      expect(signals).toEqual(['SIGTERM']);
      exit(143);

      vi.advanceTimersByTime(EOF_KILL_GRACE_MS);
      expect(signals).toEqual(['SIGTERM']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('CodexAppServerRpc stdin errors', () => {
  it('swallows an async EPIPE from a child that already exited instead of leaving it unhandled', () => {
    const { child } = fakeChild();
    new CodexAppServerRpc(child);
    expect(() => child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))).not.toThrow();
  });
});
