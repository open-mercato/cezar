import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync as realpathOf, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentEvent } from './agent-runner.ts';
import { createRunner } from './runner-factory.ts';
import {
  cursorLaunch,
  buildCursorArgs,
  CursorAgentRunner,
  mockCursorAgentPath,
} from './cursor-agent-runner.ts';
import { mapCursorStreamEvent } from './cursor-ui-mapper.ts';

describe('buildCursorArgs', () => {
  it('runs a read-only task in ask mode, without --force', () => {
    const args = buildCursorArgs({ userPrompt: 'hi', enforceReadOnly: true });
    expect(args).toEqual(expect.arrayContaining(['--mode', 'ask']));
    expect(args).not.toContain('--force');
  });

  it('builds print-mode args with force and stream-json', () => {
    expect(buildCursorArgs({ userPrompt: 'hi' })).toEqual(
      expect.arrayContaining(['-p', '--force', '--output-format', 'stream-json']),
    );
    expect(buildCursorArgs({ userPrompt: 'hi' }).at(-1)).toBe('hi');
  });
});

describe('mapCursorStreamEvent', () => {
  it('maps assistant text and terminal result', () => {
    expect(
      mapCursorStreamEvent({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
      }),
    ).toEqual([{ type: 'text', text: 'hello' }]);
    // `done` is owned by the runner (emitted once, post-loop) — the mapper's own contribution
    // to the terminal result frame is `turn-end`, not a second `done`.
    expect(mapCursorStreamEvent({ type: 'result', subtype: 'success', is_error: false })).toEqual([
      { type: 'turn-end' },
    ]);
  });
});

describe('createRunner(cursor)', () => {
  it('returns CursorAgentRunner', () => {
    const runner = createRunner('cursor');
    expect(runner.backend).toBe('cursor');
  });
});

describe('CursorAgentRunner mock bin', () => {
  it('feeds stream-json and emits text + done, with no duplicate terminal events', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'cursor-runner-'));
    try {
      const events: Array<{ type: string }> = [];
      const runner = new CursorAgentRunner({ bin: mockCursorAgentPath(), timeoutMs: 15_000 });
      const result = await runner.run({ userPrompt: 'hi', cwd }, (e) => events.push(e));
      expect(result.text).toContain('mock: cursor');
      expect(events.map((e) => e.type)).toEqual(['session', 'text', 'turn-end', 'done']);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('rejects instead of crashing the process when the binary is missing', async () => {
    // Regression test for the unhandled 'error' event: spawn() reports ENOENT asynchronously,
    // not by throwing — without a synchronous listener this takes down the whole cezar process.
    const cwd = mkdtempSync(join(tmpdir(), 'cursor-runner-'));
    try {
      const runner = new CursorAgentRunner({ bin: '/nonexistent/agent-binary-xyz', timeoutMs: 15_000 });
      await expect(runner.run({ userPrompt: 'hi', cwd })).rejects.toThrow(/not found on PATH/);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('rejects on a result frame reporting is_error:true even though the process exits 0', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'cursor-runner-'));
    try {
      const events: Array<{ type: string }> = [];
      const runner = new CursorAgentRunner({ bin: mockCursorAgentPath(), timeoutMs: 15_000 });
      await expect(runner.run({ userPrompt: 'mock:error', cwd }, (e) => events.push(e))).rejects.toThrow(
        /scripted failure/,
      );
      expect(events.filter((e) => e.type === 'done')).toHaveLength(0);
      expect(events.some((e) => e.type === 'error')).toBe(true);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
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

describe('backend child exit', () => {
  it.each([false, true])('refuses messages after autonomous exit (stdout held open: %s)', async (heldOpen) => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exitCode: null as number | null,
      signalCode: null,
      pid: 5150,
      kill: vi.fn(() => true),
    });
    spawnHook.override = () => child as unknown as ChildProcessWithoutNullStreams;
    const events: AgentEvent[] = [];
    const session = new CursorAgentRunner({ bin: 'backend', timeoutMs: 0 }).startSession({
      userPrompt: 'go',
      cwd: process.cwd(),
    }, (event) => events.push(event));
    let settled = false;
    let failure: unknown;
    const result = session.result.then(
      () => { settled = true; },
      (error: unknown) => { settled = true; failure = error; },
    );
    try {
      expect(session.open).toBe(true);
      child.exitCode = 1;
      child.emit('exit', 1, null);
      if (!heldOpen) child.stdout.end();

      expect.soft(session.open).toBe(false);
      expect.soft(session.sendMessage([{ type: 'text', text: 'x' }])).toBe(false);
      if (heldOpen) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(settled).toBe(false);
        expect(child.stdout.readableEnded).toBe(false);
        expect(child.stdin.writable).toBe(true);
        child.stdout.write(JSON.stringify({
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'buffered final text' }] },
        }) + '\n');

      }
    } finally {
      child.stdout.end();
      child.emit('close', 1, null);
      await result;
      spawnHook.override = null;
    }
    expect(settled).toBe(true);
    if (heldOpen) expect(events).toContainEqual({ type: 'text', text: 'buffered final text' });
    expect(failure).toEqual(new Error('cursor agent exited with code 1'));
    expect(child.kill).not.toHaveBeenCalled();
  });
});

describe('a silent print-mode turn (live run 78b662fd)', () => {
  it('is still bounded when the engine passes timeoutMs 0 for an interactive session', async () => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exitCode: null as number | null,
      signalCode: null,
      pid: 5151,
      kill: vi.fn((signal?: string) => {
        child.exitCode = 143;
        child.stdout.end();
        child.emit('exit', null, signal ?? 'SIGTERM');
        child.emit('close', null, signal ?? 'SIGTERM');
        return true;
      }),
    });
    spawnHook.override = () => child as unknown as ChildProcessWithoutNullStreams;
    const events: AgentEvent[] = [];
    try {
      const session = new CursorAgentRunner({ bin: 'backend', timeoutMs: 50 }).startSession({
        userPrompt: 'go',
        cwd: process.cwd(),
        timeoutMs: 0,
      }, (event) => events.push(event));
      expect(session.acceptsMessages).toBe(false);
      await session.result;
    } finally {
      spawnHook.override = null;
    }
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(events.some((event) => event.type === 'error' && /cursor agent/.test(event.message))).toBe(true);
  });
});

describe('cursorLaunch', () => {
  // Fixtures are built in beforeAll, not at collection: an unprivileged win32 account cannot
  // create symlinks, and an EPERM at collection would fail the whole file (#2146).
  let dir = '';
  let linked = false;
  const write = (path: string, body: string) => {
    writeFileSync(join(dir, path), body);
    chmodSync(join(dir, path), 0o755);
  };
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cez-cursor-launch-'));
    mkdirSync(join(dir, 'v1'));
    mkdirSync(join(dir, 'bin'));
    write('v1/node', '');
    write('v1/index.js', '');
    write('v1/cursor-agent', '#!/usr/bin/env bash\nexec -a "$0" "$NODE_BIN" --use-system-ca "$SCRIPT_DIR/index.js" "$@"\n');
    write('trampoline', '');
    try {
      symlinkSync(join(dir, 'v1', 'cursor-agent'), join(dir, 'bin', 'agent'));
      linked = true;
    } catch {
      // No symlink privilege: both cases below need the launcher link, so they skip.
    }
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const desktop = () => ({ platform: 'darwin' as const, hostEnv: { CEZ_DISCLAIM_EXEC: join(dir, 'trampoline') } });
  const env = () => ({ PATH: join(dir, 'bin'), NODE_COMPILE_CACHE: '/cache' });

  it("starts the launcher's own node in the desktop app, as the launcher would", (ctx) => {
    if (!linked) ctx.skip();
    const real = join(realpathOf(dir), 'v1');
    expect(cursorLaunch('agent', ['-p'], env(), desktop())).toEqual({
      program: join(real, 'node'),
      args: ['--use-system-ca', join(real, 'index.js'), '-p'],
      env: { ...env(), CURSOR_INVOKED_AS: 'agent' },
    });
  });

  it('leaves the launcher alone outside the desktop app or when it is not the known one', (ctx) => {
    if (!linked) ctx.skip();
    expect(cursorLaunch('agent', ['-p'], env(), { platform: 'darwin', hostEnv: {} })).toEqual({ program: 'agent', args: ['-p'], env: env() });
    write('v1/cursor-agent', '#!/usr/bin/env bash\nexec node elsewhere.js "$@"\n');
    expect(cursorLaunch('agent', ['-p'], env(), desktop())).toEqual({ program: 'agent', args: ['-p'], env: env() });
  });
});
