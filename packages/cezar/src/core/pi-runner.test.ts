import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import type { AgentEvent } from './agent-runner.js';
import { buildChildEnv } from './agent-env.js';
import { detectEnvironment } from './backend-detect.js';
import { createRunner } from './runner-factory.js';
import { buildPiArgs, piSupportsSessionId, probePiSessionIdFlag, PiRunner } from './pi-runner.js';

/**
 * The `pi` runner (#387): a new AgentBackend slotted into the runner seam as
 * ONE class. These lock the three seam-level guarantees the issue asks for —
 * the factory hands back a pi runner, detection degrades gracefully when the
 * pi CLI is absent, and the documented RPC protocol emits the normalized
 * streams every backend shares.
 */

describe('createRunner returns the pi runner', () => {
  it('maps the "pi" id to a PiRunner with backend "pi"', () => {
    const runner = createRunner('pi');
    expect(runner).toBeInstanceOf(PiRunner);
    expect(runner.backend).toBe('pi');
  });
});

describe('backend-detect handles an absent pi CLI', () => {
  const saved = { bin: process.env.CEZ_PI_BIN, dry: process.env.CEZ_DRY_RUN };

  beforeEach(() => {
    delete process.env.CEZ_DRY_RUN; // real probe, not the mock short-circuit
    process.env.CEZ_PI_BIN = join(tmpdir(), 'cez-pi-does-not-exist-xyz');
  });
  afterEach(() => {
    if (saved.bin === undefined) delete process.env.CEZ_PI_BIN;
    else process.env.CEZ_PI_BIN = saved.bin;
    if (saved.dry === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = saved.dry;
  });

  it('reports pi as unavailable with a hint, and never rejects (no boot failure)', async () => {
    const checks = await detectEnvironment();
    const pi = checks.find((c) => c.name === 'pi');
    expect(pi).toBeDefined();
    expect(pi!.available).toBe(false);
    expect(pi!.hint).toContain('pi');
    // The probe also runs `--version` on every agent CLI the host really has, which can take
    // longer than the default timeout — and this PR adds omp to that set.
  }, 30_000);
});

describe('a dry-run pi session emits normalized AgentEvents', () => {
  const saved = process.env.CEZ_DRY_RUN;
  let cwd: string;

  beforeEach(() => {
    process.env.CEZ_DRY_RUN = '1'; // swap in the shared mock CLI
    cwd = mkdtempSync(join(tmpdir(), 'cez-pi-run-'));
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = saved;
    rmSync(cwd, { recursive: true, force: true });
  });

  it('streams text, a tool call/result and a terminal done over the mock', async () => {
    const runner = new PiRunner();
    expect(runner.backend).toBe('pi');

    const events: AgentEvent[] = [];
    const result = await runner.run(
      { userPrompt: 'investigate the login redirect bug', cwd, timeoutMs: 20_000 },
      (event) => events.push(event),
    );

    const types = events.map((e) => e.type);
    expect(types).toContain('text');
    expect(types).toContain('tool-call');
    expect(types).toContain('tool-result');
    // Every backend's stream is terminated by exactly one `done`.
    expect(types.filter((t) => t === 'done')).toHaveLength(1);
    expect(result.text.length).toBeGreaterThan(0);
  });
});

describe('pi RPC argv', () => {
  it('uses pi RPC mode, exact session selection, provider/model, and pi tool names', () => {
    expect(
      buildPiArgs({
        cwd: '/repo',
        userPrompt: 'task',
        sessionId: 'session-1',
        resume: true,
        model: 'openai/gpt-5.1',
        systemPrompt: 'Keep changes focused.',
        allowedTools: ['Read', 'Bash', 'Edit', 'Write', 'Grep', 'Glob'],
      }),
    ).toEqual([
      '--mode',
      'rpc',
      '--session-id',
      'session-1',
      '--append-system-prompt',
      'Keep changes focused.',
      '--model',
      'openai/gpt-5.1',
      '--tools',
      'read,bash,edit,write,grep,find',
    ]);
  });

  it('creates a new exact session id instead of invoking the interactive resume picker', () => {
    expect(buildPiArgs({ cwd: '/repo', userPrompt: 'task', sessionId: 'session-1' })).toEqual([
      '--mode',
      'rpc',
      '--session-id',
      'session-1',
    ]);
  });

  it('old pi (no --session-id): fresh run passes no session flag, resume uses --session', () => {
    const old = { sessionIdFlag: false };
    expect(buildPiArgs({ cwd: '/repo', userPrompt: 'task', sessionId: 's1' }, old)).toEqual(['--mode', 'rpc']);
    expect(buildPiArgs({ cwd: '/repo', userPrompt: 'task', sessionId: 's1', resume: true }, old)).toEqual([
      '--mode',
      'rpc',
      '--session',
      's1',
    ]);
  });

  it.skipIf(process.platform === 'win32')('never waits for `pi --help`: a cold cache answers the flag-free default, a warm one the probe', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pi-help-'));
    const mk = (name: string, script: string): string => {
      const f = join(dir, name);
      writeFileSync(f, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
      return f;
    };
    const help = (text: string) => `echo '${text}'`;
    vi.stubEnv('CEZ_DRY_RUN', '');
    try {
      const slow = mk('slow', `sleep 1; ${help('--session-id <id>\n--session <id>')}`);
      const started = Date.now();
      expect(piSupportsSessionId(slow, process.env)).toBe(false);
      expect(Date.now() - started).toBeLessThan(500);
      // Joins the probe the cold call started.
      await probePiSessionIdFlag(slow, process.env);
      expect(piSupportsSessionId(slow, process.env)).toBe(true);

      const old = mk('old', help('--session <path|id>  Use specific session'));
      await probePiSessionIdFlag(old, process.env);
      expect(piSupportsSessionId(old, process.env)).toBe(false);

      // A failed probe is not cached: the next call asks again.
      const flaky = mk('flaky', 'exit 1');
      await probePiSessionIdFlag(flaky, process.env);
      mk('flaky', help('--session-id <id>'));
      await probePiSessionIdFlag(flaky, process.env);
      expect(piSupportsSessionId(flaky, process.env)).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('dry run answers supported without probing', () => {
    vi.stubEnv('CEZ_DRY_RUN', '1');
    try {
      expect(piSupportsSessionId('/nonexistent/pi', process.env)).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('fails closed by disabling bash when a command-prefix allowlist cannot be represented', () => {
    expect(
      buildPiArgs({
        cwd: '/repo',
        userPrompt: 'task',
        allowedTools: ['Read', 'Bash'],
        bashAllowlist: ['npm test'],
      }),
    ).toEqual(['--mode', 'rpc', '--tools', 'read']);
  });
});

describe('pi spawns under pi credentials, not another runner', () => {
  const source: NodeJS.ProcessEnv = {
    PATH: '/usr/bin',
    ANTHROPIC_API_KEY: 'ant',
    OPENAI_API_KEY: 'oai',
    OPENROUTER_API_KEY: 'orr',
    SOME_UNRELATED_SECRET: 'nope',
  };

  it('gives pi the multi-provider set a provider/model id can name', () => {
    const env = buildChildEnv({ backend: 'pi', source });
    expect(env.ANTHROPIC_API_KEY).toBe('ant');
    expect(env.OPENAI_API_KEY).toBe('oai');
    expect(env.OPENROUTER_API_KEY).toBe('orr');
  });

  it('still withholds everything outside the allowlist — pi is not a full-env escape hatch', () => {
    expect(buildChildEnv({ backend: 'pi', source }).SOME_UNRELATED_SECRET).toBeUndefined();
  });

  it('leaves claude Anthropic-only — widening pi must not widen claude', () => {
    const env = buildChildEnv({ backend: 'claude', source });
    expect(env.ANTHROPIC_API_KEY).toBe('ant');
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.OPENROUTER_API_KEY).toBeUndefined();
  });

  it('never inherits Claude Code’s cloud credentials — pi does not read its toggles', () => {
    // `CLAUDE_CODE_USE_BEDROCK` / `_USE_VERTEX` unlock the AWS/GCP credential families for the
    // backend that is given the `CLAUDE_` prefix to read them. pi is not Claude Code and reads
    // neither toggle, so a host that configured Claude Code for Bedrock must not thereby hand a
    // pi process its cloud keys. OpenCode — the same `provider/model` shape — is the control.
    const cloudSource: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_USE_VERTEX: '1',
      CLAUDE_CONFIG_DIR: '/home/u/.claude',
      AWS_ACCESS_KEY_ID: 'akid',
      AWS_SECRET_ACCESS_KEY: 'asak',
      GOOGLE_APPLICATION_CREDENTIALS: '/home/u/gcp.json',
      GOOGLE_CLOUD_PROJECT: 'proj',
    };
    for (const backend of ['pi', 'opencode'] as const) {
      const env = buildChildEnv({ backend, source: cloudSource });
      expect(env.AWS_ACCESS_KEY_ID).toBeUndefined();
      expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
      expect(env.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();
      expect(env.GOOGLE_CLOUD_PROJECT).toBeUndefined();
      expect(env.CLAUDE_CONFIG_DIR).toBeUndefined();
    }
    // …and claude still gets exactly what the toggles exist to deliver.
    expect(buildChildEnv({ backend: 'claude', source: cloudSource }).AWS_ACCESS_KEY_ID).toBe('akid');
  });

  it('keeps the seam identity pi-specific', () => {
    expect(new PiRunner().backend).toBe('pi');
  });
});

const spawnHook = vi.hoisted(() => ({ override: null as null | (() => unknown) }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) =>
      spawnHook.override ? spawnHook.override() : actual.spawn(...args),
  };
});

describe('pi session input after child exit', () => {
  it.each([false, true])(
    'stops accepting messages after spontaneous child exit (stdout held open: %s)',
    async (holdStdoutOpen) => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        exitCode: null as number | null, signalCode: null, pid: 4244,
        kill: vi.fn(() => true),
      }) as unknown as ChildProcessWithoutNullStreams;
      const stdout = child.stdout as PassThrough;
      spawnHook.override = () => child;
      const session = new PiRunner({ bin: 'pi', timeoutMs: 0 }).startSession({
        userPrompt: 'do it', cwd: process.cwd(),
      });
      let resultSettled = false;
      void session.result.then(() => { resultSettled = true; }, () => { resultSettled = true; });
      try {
        expect(session.open).toBe(true);
        expect(child.stdin.writable).toBe(true);
        Object.assign(child, { exitCode: 0 });
        child.emit('exit', 0, null);
        if (!holdStdoutOpen) stdout.end();

        expect(session.open).toBe(false);
        expect(session.sendMessage([{ type: 'text', text: 'x' }])).toBe(false);
        if (holdStdoutOpen) {
          // A grandchild can inherit stdout and keep the result loop waiting after exit.
          await new Promise<void>((resolve) => setImmediate(resolve));
          expect(stdout.readableEnded).toBe(false);
          expect(resultSettled).toBe(false);
          expect(session.open).toBe(false);
          expect(session.sendMessage([{ type: 'text', text: 'x' }])).toBe(false);
        }
      } finally {
        stdout.end();
        await session.result;
        child.stdin.destroy();
        child.stderr.destroy();
        spawnHook.override = null;
      }
    },
  );
});

describe('a stop cezar sent is not a pi failure', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

  it('settles an interrupt that comes back as exit 143 without an error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cez-pi-term-'));
    dirs.push(dir);
    const bin = join(dir, 'pi.mjs');
    writeFileSync(
      bin,
      `#!/usr/bin/env node\nif (process.argv.includes('--help')) { console.log('--session-id'); process.exit(0); }\nprocess.on('SIGTERM', () => process.exit(143));\nconsole.log(JSON.stringify({type:'response',command:'get_state',success:true,data:{sessionId:'s1'}}));\nsetInterval(() => {}, 1000);\n`,
      { mode: 0o755 },
    );
    const events: AgentEvent[] = [];
    let ready!: () => void;
    const started = new Promise<void>((resolve) => { ready = resolve; });
    const session = new PiRunner({ bin, timeoutMs: 0 }).startSession({ cwd: dir, userPrompt: 'hi' }, (e) => {
      events.push(e);
      if (e.type === 'session') ready();
    });
    await started;
    session.interrupt();
    await expect(session.result).resolves.toMatchObject({ sessionId: 's1' });
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(events.at(-1)).toEqual({ type: 'done' });
  });

  it('still reports a real exit 143 nobody asked for', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cez-pi-term-'));
    dirs.push(dir);
    const bin = join(dir, 'pi.mjs');
    writeFileSync(bin, `#!/usr/bin/env node\nif (process.argv.includes('--help')) { console.log('--session-id'); process.exit(0); }\nprocess.exit(143);\n`, { mode: 0o755 });
    await expect(new PiRunner({ bin, timeoutMs: 0 }).run({ cwd: dir, userPrompt: 'hi' })).rejects.toThrow('exited with code 143');
  });
});
