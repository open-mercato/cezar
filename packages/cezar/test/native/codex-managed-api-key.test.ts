import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { ENDPOINT_ACCOUNT, ENDPOINT_KEY, ENDPOINT_REVISION, ENDPOINT_URL } from '../../src/core/api-key-endpoint.ts';
import type { AgentEvent } from '../../src/core/agent-runner.ts';
import { resolveProgram } from '../../src/core/disclaim-spawn.ts';

// From the repo root on macOS, with a stock Codex CLI on PATH:
// RUN_NATIVE_CODEX_TEST=1 node --import tsx --test packages/cezar/test/native/codex-managed-api-key.test.ts
const optedIn = process.env.RUN_NATIVE_CODEX_TEST === '1';
const stockCodex = optedIn && process.platform === 'darwin' ? resolveProgram('codex', process.env.PATH) : null;
const skip = !optedIn ? 'set RUN_NATIVE_CODEX_TEST=1'
  : process.platform !== 'darwin' ? 'requires macOS sandbox-exec and zsh'
  : !stockCodex ? 'stock Codex CLI not found on PATH' : false;

const KEY = 'synthetic-native-codex-test-key';
const DONE = 'Native fixture complete.';
const CALL_ID = 'native_shell_call';
const SHELL_COMMAND = [
  "printf 'key=<%s> excluded=<%s> allowed=<%s>\\n'",
  '"${' + ENDPOINT_KEY + '+present}"',
  '"${NATIVE_EXCLUDED+present}"',
  '"$NATIVE_ALLOWED"',
].join(' ');

type Snapshot = 'shell_snapshot' | 'shell_snapshot_v2';
type ResponsesInput = { type: string; call_id?: string; output?: unknown }[];

function sandboxProfile(stock: string) {
  return [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    `(deny file-read* file-write* (subpath ${JSON.stringify(userInfo().homedir)}))`,
    `(allow file-read* (literal ${JSON.stringify(stock)}))`,
  ].join('\n');
}

async function freshHome(t: TestContext) {
  // A cezar task sets TMPDIR inside its worktree. Keep Codex out of that repo's
  // project configuration and give its login shell a fresh startup directory.
  const home = await realpath(await mkdtemp('/tmp/cez-native-managed-codex-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const codexHome = join(home, 'codex-home');
  await mkdir(codexHome);
  return {
    HOME: home, CODEX_HOME: codexHome, CEZ_HOME: join(home, 'cezar-home'),
    SHELL: '/bin/zsh', ZDOTDIR: home, TMPDIR: home, PATH: '/usr/bin:/bin',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  };
}

async function runCase(t: TestContext, stock: string, managed: boolean, snapshot?: Snapshot) {
  const env = await freshHome(t);
  const requests: { matchesAuthorization: boolean; input: ResponsesInput }[] = [];
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/responses') {
      res.writeHead(404).end();
      return;
    }

    req.setEncoding('utf8');
    let body = '';
    for await (const chunk of req) body += chunk;
    const { input } = JSON.parse(body) as { input: ResponsesInput };
    const expectedAuth = managed ? `Bearer ${KEY}` : undefined;
    requests.push({ matchesAuthorization: req.headers.authorization === expectedAuth, input });

    const id = requests.length;
    const item = snapshot && id === 1
      ? {
          type: 'function_call', name: 'exec_command', call_id: CALL_ID,
          arguments: JSON.stringify({ cmd: SHELL_COMMAND, login: true }),
        }
      : { type: 'message', role: 'assistant', id: `msg_${id}`, content: [{ type: 'output_text', text: DONE }] };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const event = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    event('response.created', { response: { id: `resp_${id}` } });
    event('response.output_item.done', { item });
    event('response.completed', { response: { id: `resp_${id}`, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
    res.end();
  });
  server.listen(0, '127.0.0.1');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const endpoint = `http://127.0.0.1:${address.port}/v1`;

  const wrapper = join(env.HOME, 'launch-codex');
  await writeFile(`${wrapper}.sb`, `${sandboxProfile(stock)}\n(allow network-outbound (remote ip "localhost:${address.port}"))\n`);
  // Keep the installed executable as the app-server process while blocking any
  // network fallback outside this case's Responses server.
  await writeFile(wrapper, '#!/bin/sh\nexec /usr/bin/sandbox-exec -f "$0.sb" "$NATIVE_CODEX_STOCK_BIN" "$@"\n', { mode: 0o700 });
  await writeFile(join(env.CODEX_HOME, 'config.toml'), [
    'model = "gpt-5.5"',
    'model_provider = "fixture"',
    'check_for_update_on_startup = false',
    'cli_auth_credentials_store = "file"',
    '[analytics]',
    'enabled = false',
    '[model_providers.fixture]',
    'name = "Loopback Responses fixture"',
    `base_url = ${JSON.stringify(endpoint)}`,
    'wire_api = "responses"',
    'requires_openai_auth = false',
    ...(snapshot ? [
      '[shell_environment_policy]',
      'exclude = ["NATIVE_EXCLUDED"]',
      '[features]',
      'shell_snapshot = true',
      `shell_snapshot_v2 = ${snapshot === 'shell_snapshot_v2'}`,
    ] : []),
  ].join('\n'));
  await writeFile(join(env.HOME, '.zshenv'),
    'printf \'key=%s\\n\' "${' + ENDPOINT_KEY + '+present}" >> "${ZDOTDIR:?}/startup.log"\n');

  const previousEnv = process.env;
  process.env = { ...env, CEZ_CODEX_BIN: wrapper };
  try {
    const { createRunner } = await import('../../src/core/runner-factory.ts');
    const events: AgentEvent[] = [];
    const session = createRunner('codex').startSession({
      cwd: env.HOME,
      userPrompt: 'Run the native compatibility fixture.',
      timeoutMs: 8_000,
      env: {
        ...env,
        NATIVE_CODEX_STOCK_BIN: stock,
        NATIVE_EXCLUDED: 'excluded-value',
        NATIVE_ALLOWED: 'allowed-value',
        ...(managed ? {
          [ENDPOINT_ACCOUNT]: 'native-fixture',
          [ENDPOINT_REVISION]: 'fixture-revision',
          [ENDPOINT_URL]: endpoint,
          [ENDPOINT_KEY]: KEY,
        } : {}),
      },
    }, (event) => events.push(event), { autoEndAfterFirstTurn: true });
    const deadline = setTimeout(() => session.end(), 10_000);
    const result = await session.result.finally(() => clearTimeout(deadline));
    assert.deepEqual(events.filter(({ type }) => type === 'error'), []);
    assert.ok(result.sessionId, 'native thread must open');
    assert.equal(result.text, DONE);
    assert.equal(requests.length, snapshot ? 2 : 1);
    assert.ok(requests.every(({ matchesAuthorization }) => matchesAuthorization), 'Responses requests must use the expected authorization');
  } finally {
    process.env = previousEnv;
  }

  if (snapshot) {
    const shellOutput = requests[1]?.input.find(({ type, call_id }) => type === 'function_call_output' && call_id === CALL_ID)?.output;
    assert.match(String(shellOutput), /key=<> excluded=<> allowed=<allowed-value>/);
    const startupLog = await readFile(join(env.HOME, 'startup.log'), 'utf8');
    if (managed) {
      assert.equal(startupLog, 'key=\n', 'only the key-free tool shell may run its startup hook');
    } else {
      assert.match(startupLog, /^(key=\n){2,}$/, 'the startup hook must run for the tool and snapshot shells');
    }
  }
}

test('stock Codex managed API key compatibility', { skip, timeout: 100_000 }, async (t) => {
  assert.ok(stockCodex);
  const stock = await realpath(stockCodex);
  const env = await freshHome(t);
  const version = spawnSync('/usr/bin/sandbox-exec', ['-p', sandboxProfile(stock), stock, '--version'], {
    env, cwd: env.HOME, encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL',
  });
  assert.ifError(version.error);
  assert.equal(version.status, 0, version.stderr);
  assert.match(version.stdout, /^codex-cli \d+\.\d+\.\d+/);
  t.diagnostic(version.stdout.trim());

  await t.test('managed session starts with the native nullable shell policy', (t) => runCase(t, stock, true));
  for (const snapshot of ['shell_snapshot', 'shell_snapshot_v2'] as const) {
    await t.test(`managed session with ${snapshot} enabled runs only the key-free tool shell`, (t) => runCase(t, stock, true, snapshot));
  }
  // The legacy snapshot path exercises this startup hook on stock 0.173.0.
  await t.test('ordinary session still starts a snapshot and runs a tool shell', (t) => runCase(t, stock, false, 'shell_snapshot'));
});
