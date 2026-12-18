import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp, type ServerDeps } from './server.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import type { PtyBinding, PtyProcess, PtySpawnOptions } from './terminal/pty-module.ts';
import { TerminalSessions } from './terminal/sessions.ts';
import { processSnapshot } from './terminal/foreground.ts';

vi.mock('./terminal/foreground.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./terminal/foreground.ts')>();
  return { ...actual, processSnapshot: vi.fn(async () => []) };
});

/**
 * The workspace terminal's HTTP surface (spec `.ai/specs/2026-10-07-task-workspace.md` §6).
 *
 * Every case drives a FAKE pty through the injected registry: a suite that forked real shells
 * would leave processes behind on a CI box, and the shell is not what these assertions are
 * about — the policy gate, the run/session ownership check, and the cursor contract are.
 */

class FakePty implements PtyProcess {
  readonly pid = 777;
  written: string[] = [];
  resized: Array<[number, number]> = [];
  killed = 0;
  private data?: (chunk: string) => void;
  onData(listener: (chunk: string) => void) { this.data = listener; return { dispose: () => {} }; }
  onExit() { return { dispose: () => {} }; }
  write(data: string) { this.written.push(data); }
  resize(cols: number, rows: number) { this.resized.push([cols, rows]); }
  kill() { this.killed += 1; }
  emit(chunk: string) { this.data?.(chunk); }
}

describe('the workspace terminal routes', () => {
  let repoRoot: string;
  let worktree: string;
  let store: RunStore;
  let sessions: TerminalSessions;
  let ptys: FakePty[];
  let spawned: PtySpawnOptions[];
  const savedRemote = process.env.CEZ_REMOTE;
  const savedTerminal = process.env.CEZ_TERMINAL;
  const savedDryRun = process.env.CEZ_DRY_RUN;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-terminal-'));
    worktree = join(repoRoot, 'wt');
    mkdirSync(worktree, { recursive: true });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    delete process.env.CEZ_REMOTE;
    delete process.env.CEZ_TERMINAL;
    process.env.CEZ_DRY_RUN = '1';
    ptys = [];
    spawned = [];
    const binding = async (): Promise<PtyBinding> => ({
      available: true,
      module: {
        spawn: (_file: string, _args: string[], options: PtySpawnOptions) => {
          spawned.push(options);
          const pty = new FakePty();
          ptys.push(pty);
          return pty;
        },
      },
    });
    sessions = new TerminalSessions(binding);
  });

  afterEach(() => {
    sessions.dispose();
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
    for (const [key, saved] of [
      ['CEZ_REMOTE', savedRemote],
      ['CEZ_TERMINAL', savedTerminal],
      ['CEZ_DRY_RUN', savedDryRun],
    ] as const) {
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
    }
  });

  const makeApp = (over: Partial<ServerDeps> = {}) =>
    createApp({
      repoRoot,
      store,
      manager: {} as RunManager,
      version: '0.0.0-test',
      terminalSessions: sessions,
      ...over,
    });

  /** A run with a worktree the terminal is allowed to open. */
  const seedRun = (over: Record<string, unknown> = {}) => {
    const run = store.createRun({ title: 't', workflow: 'quick-task', task: 'do a thing', steps: [] });
    store.updateRun(run.id, { worktreePath: worktree, ...over } as never);
    return run.id;
  };

  const openSession = async (runId: string) => {
    const res = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cols: 90, rows: 20 }),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string; topic: string; cwd: string; exitCode: number | null };
  };

  describe('the policy gate', () => {
    it('reports the terminal available on a local cockpit', async () => {
      const runId = seedRun();
      const res = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ available: true, sessions: [] });
    });

    it('refuses on a hosted cockpit, with a reason rather than a code', async () => {
      process.env.CEZ_REMOTE = '1';
      const runId = seedRun();
      const state = await (await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal`)).json();
      expect(state).toMatchObject({ available: false, sessions: [] });
      expect((state as { reason: string }).reason).toContain('CEZ_TERMINAL=1');

      const created = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(created.status).toBe(409);
    });

    it('opens on a hosted cockpit only when CEZ_TERMINAL=1 says so', async () => {
      process.env.CEZ_REMOTE = '1';
      process.env.CEZ_TERMINAL = '1';
      const runId = seedRun();
      const session = await openSession(runId);
      expect(session.cwd).toBe(worktree);
    });

    it('CEZ_TERMINAL=0 turns it off locally too', async () => {
      process.env.CEZ_TERMINAL = '0';
      const runId = seedRun();
      const state = await (await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal`)).json();
      expect(state).toMatchObject({ available: false });
    });
  });

  describe('the start recipe', () => {
    const put = (body: unknown) =>
      apiRequest(makeApp(), '/api/v1/start-app', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    it('saves the team recipe in the repo config and hands it to the task as the one in force', async () => {
      const res = await put({ scope: 'project', recipe: { services: ['npm run dev'], url: 'http://localhost:5173' } });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ project: { services: ['npm run dev'] } });
      const runId = seedRun();
      const commands = await (await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/commands`)).json();
      expect(commands).toMatchObject({ recipe: { services: ['npm run dev'], url: 'http://localhost:5173', scope: 'project' } });
    });

    it("installs nothing itself where the project's own setup scripts prepare the worktree (#1495)", async () => {
      writeFileSync(join(worktree, 'package.json'), '{}');
      writeFileSync(join(worktree, 'package-lock.json'), '{}');
      const runId = seedRun();
      const before = await (await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/commands`)).json();
      expect(before).toMatchObject({ install: 'npm ci' });

      mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
      writeFileSync(
        join(repoRoot, '.ai/cezar/config.json'),
        JSON.stringify({
          worktreeLifecycle: {
            afterCreate: [{ id: '0d7c3c1e-6f2a-4b8e-9d1a-2f4c5b6a7e8f', command: 'npm ci' }],
            beforeRemove: [],
          },
        }),
      );
      const after = await (await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/commands`)).json();
      expect(after).not.toHaveProperty('install');
    });

    it('rejects a recipe with no services or a non-http address at the boundary', async () => {
      expect((await put({ scope: 'project', recipe: { services: [] } })).status).toBe(400);
      expect((await put({ scope: 'project', recipe: { services: ['x'], url: 'ftp://x' } })).status).toBe(400);
    });

    it('refuses to store a command where the terminal is off', async () => {
      process.env.CEZ_TERMINAL = '0';
      expect((await put({ scope: 'project', recipe: { services: ['npm run dev'] } })).status).toBe(409);
    });
  });

  describe('opening a session', () => {
    it('starts the shell in the task worktree and names its topic', async () => {
      const runId = seedRun();
      const session = await openSession(runId);
      expect(session.cwd).toBe(worktree);
      expect(session.topic).toBe(`terminal:${session.id}`);
      expect(session.exitCode).toBeNull();
      expect(ptys).toHaveLength(1);
    });

    it('refuses a task with no worktree rather than falling back to the boot repo', async () => {
      const runId = seedRun({ worktreePath: undefined });
      const res = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      // Spec §3.3: a panel must never silently show the boot repo instead of the task's tree.
      expect(res.status).toBe(409);
      expect((await res.json() as { error: string }).error).toContain('no worktree');
      expect(ptys).toHaveLength(0);
    });

    it('opens a worktree-off task in the repo checkout it ran in', async () => {
      // Not the fallback the case above refuses: this task never had a worktree, so the repo
      // working tree IS its tree — the same answer its Changes and Commits views read.
      const runId = seedRun({ worktreePath: undefined, worktree: false });
      const session = await openSession(runId);
      expect(session.cwd).toBe(repoRoot);
      expect(ptys).toHaveLength(1);
    });

    it('discovers a worktree-off task’s commands in the repo checkout', async () => {
      writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }));
      const off = seedRun({ worktreePath: undefined, worktree: false });
      const found = await (await apiRequest(makeApp(), `/api/v1/runs/${off}/terminal/commands`)).json();
      expect(JSON.stringify(found)).toContain('dev');

      // A task that merely lost its worktree is still offered nothing from the boot repo.
      const reclaimed = seedRun({ worktreePath: undefined });
      const none = await (await apiRequest(makeApp(), `/api/v1/runs/${reclaimed}/terminal/commands`)).json();
      expect(none).toEqual({ commands: [] });
    });

    it('404s for a task that does not exist', async () => {
      const res = await apiRequest(makeApp(), '/api/v1/runs/nope/terminal', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(res.status).toBe(404);
    });

    it('reads no process table for a task with no live shell: the branch list polls every row (#2924 loading)', async () => {
      const idle = seedRun();
      const busy = seedRun();
      await openSession(busy);
      vi.mocked(processSnapshot).mockClear();
      expect((await apiRequest(makeApp(), `/api/v1/runs/${idle}/terminal`)).status).toBe(200);
      expect(processSnapshot).not.toHaveBeenCalled();
      expect((await apiRequest(makeApp(), `/api/v1/runs/${busy}/terminal`)).status).toBe(200);
      expect(processSnapshot).toHaveBeenCalledTimes(1);
    });

    it('lists only this task’s sessions', async () => {
      const mine = seedRun();
      const other = seedRun();
      const session = await openSession(mine);
      await openSession(other);

      const state = await (await apiRequest(makeApp(), `/api/v1/runs/${mine}/terminal`)).json();
      expect((state as { sessions: Array<{ id: string }> }).sessions.map((s) => s.id)).toEqual([session.id]);
    });
  });

  describe('busy terminals (one read for the branch list, #2924)', () => {
    it('names only this project’s runs with a command running, from one process snapshot', async () => {
      const busy = seedRun();
      seedRun(); // no shell at all
      await openSession(busy);
      // The project's own terminal has the same fake pid; it is not a run, so it never answers.
      const project = await apiRequest(makeApp(), '/api/v1/terminal', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(project.status).toBe(201);
      vi.mocked(processSnapshot).mockClear();
      vi.mocked(processSnapshot).mockResolvedValueOnce([{ pid: 900, ppid: 777, command: 'npm run dev' }]);
      const res = await apiRequest(makeApp(), '/api/v1/terminals/busy');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ runIds: [busy] });
      expect(processSnapshot).toHaveBeenCalledTimes(1);
    });

    it('answers no run for an idle shell, and reads no process table when no run has a shell', async () => {
      vi.mocked(processSnapshot).mockClear();
      expect(await (await apiRequest(makeApp(), '/api/v1/terminals/busy')).json()).toEqual({ runIds: [] });
      expect(processSnapshot).not.toHaveBeenCalled();
      await openSession(seedRun());
      expect(await (await apiRequest(makeApp(), '/api/v1/terminals/busy')).json()).toEqual({ runIds: [] });
      expect(processSnapshot).toHaveBeenCalledTimes(1);
    });

    it('refuses where the terminal is off, like its sibling routes', async () => {
      process.env.CEZ_REMOTE = '1';
      const res = await apiRequest(makeApp(), '/api/v1/terminals/busy');
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toContain('CEZ_TERMINAL=1');
    });
  });

  describe('output', () => {
    it('replays from cursor 0 and advances', async () => {
      const runId = seedRun();
      const session = await openSession(runId);
      ptys[0]!.emit('compiling…');

      const first = await (await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/${session.id}/output`)).json();
      expect(first).toMatchObject({ data: 'compiling…', truncated: false, exitCode: null });

      ptys[0]!.emit(' done');
      const cursor = (first as { cursor: number }).cursor;
      const next = await (await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/${session.id}/output?cursor=${cursor}`)).json();
      expect(next).toMatchObject({ data: ' done' });
    });

    it('is never cached — a terminal read must not come from a proxy', async () => {
      const runId = seedRun();
      const session = await openSession(runId);
      const res = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/${session.id}/output`);
      expect(res.headers.get('cache-control')).toBe('no-store');
    });
  });

  describe('input, resize and stop', () => {
    it('forwards keystrokes', async () => {
      const runId = seedRun();
      const session = await openSession(runId);
      const res = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/${session.id}/input`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ data: 'npm test\r' }),
      });
      expect(res.status).toBe(200);
      expect(ptys[0]!.written).toEqual(['npm test\r']);
    });

    it('rejects an oversized paste at the boundary, not in the shell', async () => {
      const runId = seedRun();
      const session = await openSession(runId);
      const res = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/${session.id}/input`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ data: 'x'.repeat(70_000) }),
      });
      expect(res.status).toBe(400);
      expect(ptys[0]!.written).toEqual([]);
    });

    it('propagates a resize', async () => {
      const runId = seedRun();
      const session = await openSession(runId);
      await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/${session.id}/resize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cols: 120, rows: 40 }),
      });
      expect(ptys[0]!.resized).toEqual([[120, 40]]);
    });

    it('stops a session', async () => {
      const runId = seedRun();
      const session = await openSession(runId);
      const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
      try {
        const res = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/${session.id}`, { method: 'DELETE' });
        expect(res.status).toBe(200);
        if (process.platform === 'win32') {
          // No process groups on Windows: the binding's own kill is the documented path there.
          expect(kill).not.toHaveBeenCalled();
          expect(ptys[0]!.killed).toBe(1);
          return;
        }
        // The whole process group, so what the shell started dies with it.
        expect(kill).toHaveBeenCalledWith(-777, 'SIGHUP');
      } finally {
        kill.mockRestore();
      }
    });
  });

  describe('ownership', () => {
    it('refuses to drive another task’s session through this task’s url', async () => {
      const mine = seedRun();
      const other = seedRun();
      const session = await openSession(other);

      for (const [path, init] of [
        [`/api/v1/runs/${mine}/terminal/${session.id}/output`, undefined],
        [`/api/v1/runs/${mine}/terminal/${session.id}/input`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: 'x' }),
        }],
        [`/api/v1/runs/${mine}/terminal/${session.id}`, { method: 'DELETE' }],
      ] as const) {
        const res = await apiRequest(makeApp(), path, init as RequestInit | undefined);
        expect(res.status).toBe(404);
      }
      expect(ptys[0]!.written).toEqual([]);
    });

    it('404s an unknown session id', async () => {
      const runId = seedRun();
      const res = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/made-up/output`);
      expect(res.status).toBe(404);
    });
  });
});
