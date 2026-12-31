import assert from 'node:assert/strict';
import { execFile as execFileCallback, spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { firstPackReport } from '../../src/pack-check.ts';

const execFile = promisify(execFileCallback);
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
// npm supplies its JS entry point to scripts; invoking it through Node also works on Windows.
const npmCli = process.env.npm_execpath;

// Windows CI runs this in 87–105s; the steps' own 30–60s caps already bound a hang.
test('the release tarball installs and runs the dry-run CLI workflow', { timeout: 300_000 }, async () => {
  assert.ok(npmCli, 'run this suite through npm run test:package');
  const root = await mkdtemp(join(tmpdir(), 'cezar-package-e2e-'));

  try {
    const packDir = join(root, 'pack');
    await mkdir(packDir);
    const packed = await execFile(
      process.execPath,
      [npmCli, 'pack', '--json', '--ignore-scripts', '--pack-destination', packDir],
      { cwd: repoRoot, maxBuffer: 10 * 1024 * 1024 },
    );
    const record = firstPackReport(JSON.parse(packed.stdout));
    assert.ok(record?.filename && record.files, 'npm pack should describe the generated tarball');

    const packagedPaths = new Set(record.files.map((file) => file.path));
    for (const requiredPath of ['dist/index.js', 'web/dist/index.html', 'scripts/mock-claude.mjs', 'README.md', 'dist/impact/template.html', 'skills/change-impact/SKILL.md']) {
      assert.ok(packagedPaths.has(requiredPath), `release tarball should contain ${requiredPath}`);
    }
    assert.equal(packagedPaths.has('src/index.ts'), false, 'release tarball should not contain TypeScript sources');
    assert.equal(packagedPaths.has('test/e2e/package-cli.test.ts'), false, 'release tarball should not contain tests');

    const consumerDir = join(root, 'consumer');
    await mkdir(consumerDir);
    await writeFile(join(consumerDir, 'package.json'), '{"private":true}\n', 'utf8');
    const tarball = join(packDir, record.filename);
    await execFile(
      process.execPath,
      [npmCli, 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', tarball],
      { cwd: consumerDir, maxBuffer: 10 * 1024 * 1024 },
    );

    const packageRoot = join(consumerDir, 'node_modules', '@open-mercato', 'cezar');
    const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as {
      bin: { cezar: string; cez: string; 'cezar-cli': string; 'cezar-run': string };
    };
    assert.equal(manifest.bin.cezar, 'dist/index.js');
    assert.equal(manifest.bin.cez, 'dist/index.js');
    assert.equal(manifest.bin['cezar-cli'], 'dist/index.js');
    assert.equal(manifest.bin['cezar-run'], 'dist/index.js');
    const cliPath = join(packageRoot, manifest.bin.cezar);

    const initRepo = join(root, 'init-repo');
    await mkdir(initRepo);
    await execFile('git', ['init', '--initial-branch=main'], { cwd: initRepo });
    const initOptions = { cwd: initRepo, timeout: 30_000 };
    const initialized = await execFile(process.execPath, [cliPath, 'init'], initOptions);
    assert.match(initialized.stdout, /Done\. Start the cockpit/);
    const example = join(initRepo, '.ai/cezar/workflows/fix-and-verify.yaml');
    assert.match(await readFile(example, 'utf8'), /name: fix-and-verify/);
    await writeFile(example, 'user workflow', 'utf8');
    const repeated = await execFile(process.execPath, [cliPath, 'init'], initOptions);
    assert.match(repeated.stdout, /exists, left untouched/);
    assert.equal(await readFile(example, 'utf8'), 'user workflow');

    const help = await execFile(process.execPath, [cliPath, '--help'], {
      cwd: consumerDir,
      maxBuffer: 10 * 1024 * 1024,
    });
    assert.match(help.stdout, /cezar — local cockpit/);
    assert.match(help.stdout, /cezar run "<task>"/);
    assert.match(help.stdout, /--effort <value>/);

    // Shutdown's compiled proc helper must still recognise direct execution once packed (#2349):
    // a broken entry check prints nothing, and every shutdown silently falls back.
    const helper = await execFile(
      process.execPath,
      [join(packageRoot, 'dist/server/terminal/linux-proc.js'), '--terminal-proc-tree', String(process.pid)],
      { cwd: consumerDir, timeout: 30_000 },
    );
    const tree = JSON.parse(helper.stdout) as Array<{ pid: number }> | null;
    if (process.platform === 'linux') assert.ok(tree?.some((row) => row.pid === process.pid), 'helper should list its root');
    else assert.equal(tree, null, 'without /proc the helper reports unknown');

    // The installed CLI renders an impact report from its packed template (spec 2026-10-22).
    const impact = await execFile(process.execPath, [cliPath, 'impact', 'render', '--demo', '--out', join(root, 'impact-demo.html')], {
      cwd: consumerDir,
      maxBuffer: 10 * 1024 * 1024,
    });
    assert.match(impact.stdout, /^ok: .*impact-demo\.html \(2 views\)/);
    assert.match(await readFile(join(root, 'impact-demo.html'), 'utf8'), /Created by the Open Mercato Team/);

    // The bundled change-impact skill is discovered from the INSTALLED layout, as source builtin.
    const { discoverSkills } = (await import(pathToFileURL(join(packageRoot, 'dist', 'skills.js')).href)) as {
      discoverSkills: (repo: string) => Promise<Array<{ name: string; source: string; path: string }>>;
    };
    // `skillsRepos: []` — no team repo is cloned in the background.
    await mkdir(join(consumerDir, '.ai', 'cezar'), { recursive: true });
    await writeFile(join(consumerDir, '.ai', 'cezar', 'config.json'), '{"skillsRepos": []}\n', 'utf8');
    const shipped = (await discoverSkills(consumerDir)).find((skill) => skill.name === 'change-impact');
    assert.equal(shipped?.source, 'builtin');
    // realpath on both sides: the import resolves through a symlinked tmpdir (macOS /tmp → /private/tmp),
    // and on Windows it keeps an 8.3 short temp path (RUNNER~1) that realpath expands.
    assert.ok(shipped?.path);
    assert.equal(await realpath(shipped.path), await realpath(join(packageRoot, 'skills', 'change-impact', 'SKILL.md')));

    // `cez mcp` (#1109) from the tarball: its own JSON-RPC layer needs no MCP package, the
    // handshake needs no cockpit (discovery is lazy), stdout carries JSON-RPC only, and the
    // process leaves once its stdin closes.
    const mcp = await new Promise<{ messages: Array<{ id?: number; result?: { tools?: Array<{ name: string }>; isError?: boolean } }>; code: number | null }>(
      (resolveMcp, reject) => {
        // Outside a task: inside one (CEZ_TASK_ID) cez mcp serves only the read tools.
        const { CEZ_TASK_ID: _insideTask, ...env } = process.env;
        const child = spawn(process.execPath, [cliPath, 'mcp', '--url', 'http://127.0.0.1:9'], { cwd: consumerDir, env });
        let out = '';
        const timer = setTimeout(() => {
          child.kill();
          reject(new Error(`cez mcp did not answer and exit; stdout: ${out}`));
        }, 30_000);
        child.stdout.on('data', (chunk: Buffer) => {
          out += chunk.toString('utf8');
          if (out.includes('"id":3')) child.stdin.end();
        });
        child.on('error', reject);
        child.on('exit', (code) => {
          clearTimeout(timer);
          try {
            resolveMcp({ messages: out.trim().split('\n').map((line) => JSON.parse(line)), code });
          } catch (error) {
            reject(new Error(`cez mcp wrote something other than JSON-RPC to stdout: ${out}`, { cause: error }));
          }
        });
        const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);
        send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '0' } } });
        send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
        send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_projects', arguments: {} } });
      },
    );
    const toolNames = mcp.messages.find((m) => m.id === 2)?.result?.tools?.map((t) => t.name) ?? [];
    assert.ok(toolNames.includes('list_tasks') && toolNames.includes('start_task'), `cez mcp lists its tools: ${toolNames.join(', ')}`);
    assert.equal(mcp.messages.find((m) => m.id === 3)?.result?.isError, true, 'no cockpit is a tool error, not a protocol error');
    assert.equal(mcp.code, 0);

    const fixtureRepo = join(root, 'fixture-repo');
    await mkdir(fixtureRepo);
    await execFile('git', ['init', '--initial-branch=main'], { cwd: fixtureRepo });
    await writeFile(join(fixtureRepo, 'README.md'), '# E2E fixture\n', 'utf8');
    await execFile('git', ['add', 'README.md'], { cwd: fixtureRepo });
    await execFile(
      'git',
      ['-c', 'user.name=Cezar CI', '-c', 'user.email=ci@example.invalid', 'commit', '-m', 'test fixture'],
      { cwd: fixtureRepo },
    );

    // CEZ_HOME pins every workspace write (migrations, project registry,
    // server.json) to a temp dir — booting the real CLI must never touch the
    // developer's real ~/.cezar.
    const cezHome = join(root, 'cez-home');
    const run = await execFile(process.execPath, [cliPath, 'run', 'mock:done', '--repo', fixtureRepo], {
      cwd: consumerDir,
      env: { ...process.env, CEZ_DRY_RUN: '1', CEZ_HOME: cezHome },
      timeout: 60_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    assert.match(run.stdout, /run (done|review)/);

    const runs = JSON.parse(await readFile(join(fixtureRepo, '.ai', 'cezar', 'runs.json'), 'utf8')) as Array<{
      status: string;
    }>;
    assert.equal(runs.length, 1);
    assert.ok(['done', 'review'].includes(runs[0]?.status ?? ''), 'the dry-run workflow should finish successfully');

    // Boot wiring (spec 2026-07-20-multi-project-workspace, step 1.5): the
    // headless run migrated ~/.cezar and registered the boot repo.
    const workspace = JSON.parse(await readFile(join(cezHome, 'config.json'), 'utf8')) as {
      schemaVersion: number;
      disabledProviders?: string[];
      projects: Array<{ name: string; root: string }>;
    };
    assert.ok(workspace.schemaVersion >= 1, 'boot runs the workspace migrations');
    assert.ok(
      workspace.projects.some((p) => p.name === 'fixture-repo'),
      'a headless run registers the boot repo in the workspace registry',
    );

    workspace.disabledProviders = ['claude'];
    await writeFile(join(cezHome, 'config.json'), `${JSON.stringify(workspace, null, 2)}\n`, 'utf8');
    await assert.rejects(
      execFile(process.execPath, [cliPath, 'run', 'mock:done must stay blocked', '--repo', fixtureRepo], {
        cwd: consumerDir,
        env: { ...process.env, CEZ_DRY_RUN: '1', CEZ_HOME: cezHome },
        timeout: 60_000,
        maxBuffer: 10 * 1024 * 1024,
      }),
      (error: unknown) => {
        const result = error as { stderr?: string };
        assert.match(result.stderr ?? '', /Claude Code is disabled/);
        return true;
      },
      'headless run must honor the global provider preference',
    );
    const runsAfterDisabledAttempt = JSON.parse(
      await readFile(join(fixtureRepo, '.ai', 'cezar', 'runs.json'), 'utf8'),
    ) as Array<{ status: string }>;
    assert.equal(runsAfterDisabledAttempt.length, 1, 'a disabled provider must not create a run');
    workspace.disabledProviders = [];
    await writeFile(join(cezHome, 'config.json'), `${JSON.stringify(workspace, null, 2)}\n`, 'utf8');

    const claudeShim = join(root, 'claude-shim.mjs');
    await writeFile(
      claudeShim,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.join(' ') === 'auth status --json') {
  process.stdout.write('{"loggedIn":true}\\n');
} else {
  process.stdout.write('{"type":"system","subtype":"init","session_id":"auth-failure-session"}\\n');
  process.stdout.write('{"type":"result","subtype":"success","is_error":true,"result":"Failed to authenticate. API Error: 401 OAuth access token has been revoked.","usage":{"input_tokens":0,"output_tokens":0},"total_cost_usd":0}\\n');
}
`,
      { mode: 0o755 },
    );
    await execFile(
      process.execPath,
      [cliPath, 'run', 'exercise runtime auth rejection', '--repo', fixtureRepo],
      {
        cwd: consumerDir,
        env: {
          ...process.env,
          CEZ_CLAUDE_BIN: claudeShim,
          CEZ_HOME: cezHome,
        },
        timeout: 60_000,
        maxBuffer: 10 * 1024 * 1024,
      },
    ).catch(() => undefined);
    const runsAfterAuthFailure = JSON.parse(
      await readFile(join(fixtureRepo, '.ai', 'cezar', 'runs.json'), 'utf8'),
    ) as Array<{ id: string }>;
    assert.equal(runsAfterAuthFailure.length, 2, 'the runtime-auth fixture creates exactly one run');
    const authFailureRun = runsAfterAuthFailure.at(0);
    assert.ok(authFailureRun, 'the auth-failure fixture creates a run');
    const authFailureEvents = (await readFile(
      join(fixtureRepo, '.ai', 'cezar', 'runs', `${authFailureRun.id}.ndjson`),
      'utf8',
    )).trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.ok(
      authFailureEvents.some((event) =>
        event.type === 'provider-auth-required'
        && event.provider === 'claude'
        && typeof event.authFailureId === 'string'),
      'headless runtime rejection must persist provider recovery guidance',
    );

    // The headless Codex path uses the same AgentRunSpec seam as the cockpit.
    // Reuse the complete app-server fixture the runner contract tests use. It
    // records requests and exits on EOF, so the packaged CLI is exercised over
    // the real JSON-RPC lifecycle rather than a partial test double.
    const codexShim = resolve(repoRoot, 'src/core/__fixtures__/codex/mock-codex-app-server.mjs');
    const codexCapture = join(root, 'codex-requests.ndjson');
    const codexWorkflowDir = join(fixtureRepo, '.ai', 'cezar', 'workflows');
    await mkdir(codexWorkflowDir, { recursive: true });
    await writeFile(join(fixtureRepo, '.ai', 'cezar', 'config.json'), '{"defaultRunner":"codex"}\n', 'utf8');
    await writeFile(
      join(codexWorkflowDir, 'cli-codex.yaml'),
      // A trailing check keeps the agent step non-interactive. Without it, a
      // one-step workflow rightly remains open for a human follow-up unless
      // the model emits CEZ:DONE, which would make this CLI wiring test hang.
      'name: cli-codex\nsteps:\n  - id: work\n    prompt: "{{task}}"\n  - id: verify\n    command: "true"\n',
      'utf8',
    );
    const codexRun = await execFile(
      process.execPath,
      [cliPath, 'run', 'check CLI effort forwarding', '--repo', fixtureRepo, '--workflow', 'cli-codex', '--effort', 'high'],
      {
        cwd: consumerDir,
        env: {
          ...process.env,
          CEZ_CODEX_BIN: codexShim,
          CEZ_MOCK_CODEX_REQUESTS_FILE: codexCapture,
          CEZ_HOME: cezHome,
        },
        timeout: 60_000,
        maxBuffer: 10 * 1024 * 1024,
      },
    );
    assert.match(codexRun.stdout, /run (done|review)/);
    const codexRequests = (await readFile(codexCapture, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { method?: string; params?: { effort?: string; input?: unknown } });
    const turns = codexRequests.filter((request) => request.method === 'turn/start');
    const isNaming = (request: (typeof turns)[number]): boolean => JSON.stringify(request.params?.input).includes('[cez-namer]');
    assert.deepEqual(
      turns.filter((t) => !isNaming(t)).map((t) => t.params?.effort),
      ['high'],
      'cezar run --effort forwards the value only for the task Codex turn, not task naming',
    );
    // Naming runs at the namer's own cheap effort, never the task's (#2012).
    assert.ok(turns.filter(isNaming).every((t) => t.params?.effort === 'medium'));

    // `cezar projects` (step 5.2) reads the same registry with no server
    // running — the ssh-into-the-box view of Settings → Projects.
    const projects = await execFile(process.execPath, [cliPath, 'projects'], {
      cwd: consumerDir,
      env: { ...process.env, CEZ_HOME: cezHome },
      timeout: 30_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    assert.match(projects.stdout, /fixture-repo/);
    assert.match(projects.stdout, /1 project\(s\)/);

    // server-install / server-uninstall dry-run round-trip. A separate CEZ_HOME
    // isolates ~/.cezar/server.json from the project-registry fixture above;
    // CEZ_DRY_RUN performs no real sudo.
    assert.match(help.stdout, /cezar server-install/);
    const serverHome = join(root, 'server-home');
    const serverEnv = { ...process.env, CEZ_DRY_RUN: '1', CEZ_HOME: serverHome };
    const serverExec = { cwd: consumerDir, env: serverEnv, timeout: 60_000, maxBuffer: 10 * 1024 * 1024 } as const;

    await execFile(
      process.execPath,
      [cliPath, 'server-install', '--platform', 'ubuntu-vps', '--yes', '--repo', fixtureRepo],
      serverExec,
    );
    const state = JSON.parse(await readFile(join(serverHome, 'server.json'), 'utf8')) as {
      platform: string;
      installed: boolean;
      steps: Record<string, unknown>;
    };
    assert.equal(state.platform, 'ubuntu-vps', 'server-install records the platform');
    assert.equal(state.installed, true, 'server-install flips installed=true when all required steps are done');
    assert.ok(state.steps['nginx-proxy'], 'server-install ran the nginx-proxy step');

    await execFile(
      process.execPath,
      [cliPath, 'server-uninstall', '--platform', 'ubuntu-vps', '--yes'],
      serverExec,
    );
    const reversed = JSON.parse(await readFile(join(serverHome, 'server.json'), 'utf8')) as {
      installed: boolean;
      steps: Record<string, unknown>;
    };
    assert.deepEqual(reversed.steps, {}, 'server-uninstall reverses every step');
    assert.equal(reversed.installed, false, 'server-uninstall clears installed');

    await execFile(
      process.execPath,
      [cliPath, 'server-install', '--platform', 'ubuntu-vps', '--external-proxy', '--yes', '--repo', fixtureRepo],
      serverExec,
    );
    await execFile(
      process.execPath,
      [cliPath, 'server-install', '--platform', 'ubuntu-vps', '--yes', '--repo', fixtureRepo],
      serverExec,
    );
    const resumedExternal = JSON.parse(await readFile(join(serverHome, 'server.json'), 'utf8')) as {
      externalProxy?: boolean;
      steps: Record<string, unknown>;
    };
    assert.equal(resumedExternal.externalProxy, true, 'a flag-less resume preserves external-proxy mode');
    assert.ok(!resumedExternal.steps['nginx-proxy'], 'a flag-less resume does not add cezar-managed nginx');

    // Unknown platform exits non-zero.
    await assert.rejects(
      execFile(process.execPath, [cliPath, 'server-install', '--platform', 'nope'], serverExec),
      'unknown platform should exit 1',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
