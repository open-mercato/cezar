import { spawn } from 'node:child_process';
import { createServer, type AddressInfo, connect, type Socket } from 'node:net';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { listTaskProcesses, ownHomeId, takeRestartPredecessor, taskProcessTags } from '../core/task-processes.ts';
import { processStarts } from '../runtime/process-identity.ts';
import { RunStore } from '../runs/store.ts';
import { mirroredPorts } from '../server/preview/design-proxy.ts';
import { recordPreviewHeartbeat, resetPreviewHeartbeats } from '../server/preview/heartbeat.ts';
import { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import { RunManager } from './run.ts';

const MARKER = 'cez-leftover-marker';

/** #1411: a process a task left running — re-parented by `setsid`, as in the issue — is stopped. */
describe.runIf(process.platform === 'linux' || process.platform === 'darwin')('recover() reaps processes left by the previous cezar process', () => {
  let dataRoot: string;
  let store: RunStore;
  const spawned: string[] = [];

  beforeEach(() => {
    dataRoot = mkdtempSync(join(tmpdir(), 'cez-leftover-'));
    mkdirSync(join(dataRoot, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(dataRoot, '.ai/cezar'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    store.flush();
    for (const p of await listTaskProcesses()) {
      if (!spawned.includes(p.taskId)) continue;
      try {
        process.kill(p.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
    spawned.length = 0;
    delete process.env.CEZ_TASK_PROCESS_REAP;
    delete process.env.CEZ_RESTARTED_FROM;
    rmSync(dataRoot, { recursive: true, force: true });
  });

  // The previous cezar of a same-home restart: a pid that has exited.
  let deadCezarPid = 0;
  beforeAll(async () => {
    const gone = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await new Promise((r) => gone.once('exit', r));
    deadCezarPid = gone.pid!;
  });

  /** `null` leaves the tag out, as a cezar older than the tags did. */
  type Owner = { home?: string | null; pid?: number | null; start?: string | null; orphan?: boolean; args?: string[]; script?: string };
  const LEFTOVER_DEFAULT = ['-e', 'setTimeout(() => {}, 1e8)', MARKER];
  const SYNTHETIC_VALUE = 'cez-test-env-canary';
  /** Default owner: this home, started by a cezar process that is gone — a restart. */
  const leave = async (taskId: string, owner: Owner = {}): Promise<void> => {
    spawned.push(taskId);
    const env: NodeJS.ProcessEnv = { CEZ_TEST_CREDENTIAL: SYNTHETIC_VALUE, CEZ_TASK_ID: taskId };
    const home = owner.home === undefined ? ownHomeId() : owner.home;
    const pid = owner.pid === undefined ? deadCezarPid : owner.pid;
    if (home !== null) env.CEZ_HOME_ID = home;
    if (pid !== null) env.CEZ_INSTANCE_PID = String(pid);
    if (owner.start != null) env.CEZ_INSTANCE_START = owner.start;
    // From the environment: the argv is capped at 120 characters and must still show `args`.
    if (owner.script) env.CEZ_TEST_SCRIPT = owner.script;
    const LEFTOVER = owner.script ? ['-e', 'eval(process.env.CEZ_TEST_SCRIPT)', MARKER] : LEFTOVER_DEFAULT;
    if (owner.orphan) {
      // An intermediate that exits at once: the leftover is re-parented, as when cezar dies.
      const script = `require('child_process').spawn(process.execPath, ${JSON.stringify([...LEFTOVER, ...(owner.args ?? [])])}, { detached: true, stdio: 'ignore' }).unref()`;
      const mid = spawn(process.execPath, ['-e', script], { env, stdio: 'ignore' });
      await new Promise((r) => mid.once('exit', r));
    } else {
      // `detached` is a `setsid()` on its own; Linux re-parents through the `setsid` binary as in the issue.
      // Node, not `sleep`: macOS `ps -E` hides the environment of SIP platform binaries.
      const leftover = [process.execPath, ...LEFTOVER, ...(owner.args ?? [])];
      // Extra args skip `setsid`: it execs node by its real path, which would push them past the note's cap.
      const [cmd, ...args] = process.platform === 'linux' && home !== null && !owner.args ? ['setsid', ...leftover] : leftover;
      spawn(cmd!, args, { argv0: 'cez-test-node', env, detached: true, stdio: 'ignore' }).unref();
    }
    await until(async () => await running(taskId));
  };
  const startOf = async (pid: number): Promise<string> => (await processStarts([pid])).get(pid)!;
  const running = async (taskId: string): Promise<boolean> =>
    (await listTaskProcesses()).some((p) => p.taskId === taskId && p.command.includes(MARKER));
  const until = async (check: () => Promise<boolean>, ms = 8_000): Promise<boolean> => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await check()) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  };
  const lifecycle = (id: string): string[] => {
    const file = join(dataRoot, '.ai/cezar/runs', `${id}.ndjson`);
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { type: string; message?: string })
      .filter((e) => e.type === 'lifecycle')
      .map((e) => String(e.message));
  };
  const makeRun = (status: 'done' | 'queued' | 'running'): string => {
    const { id } = store.createRun({ title: 't', workflow: 'quick-task', task: 'x', steps: [{ id: 'work', name: 'Work', kind: 'agent' }] });
    store.updateRun(id, { status });
    if (status === 'running') store.updateStep(id, 'work', { status: 'running', sessionId: randomUUID() });
    return id;
  };
  const manager = () => new RunManager(store, dataRoot, { semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 0 } }) });

  it('primes the process tag before reconciliation and leaves trial runs in place', async () => {
    vi.stubEnv('CEZ_TRIAL', '1');
    const interrupted = makeRun('running');
    const runManager = manager();
    const start = await startOf(process.pid);
    expect(start).toBeTruthy();
    const reconcile = vi.spyOn(runManager.lifecycle, 'reconcile').mockImplementation(async () => {
      expect(taskProcessTags().CEZ_INSTANCE_START).toBe(start);
    });

    await runManager.recover();

    expect(reconcile).toHaveBeenCalledOnce();
    expect(store.getRun(interrupted)?.status).toBe('running');
    expect(lifecycle(interrupted)).toEqual([]);
  });

  it('stops a settled run’s leftover and notes it, leaving foreign tasks alone', async () => {
    const settled = makeRun('done');
    const foreign = randomUUID();
    await leave(settled);
    await leave(foreign);

    await manager().recover();

    expect(await running(settled)).toBe(false);
    expect(lifecycle(settled).some((m) => m.startsWith('stopped 1 process: ') && m.includes(MARKER))).toBe(true);
    expect(await running(foreign)).toBe(true);
  });

  it('records only the leftover command and pid in the timeline', async () => {
    const settled = makeRun('done');
    await leave(settled);

    await manager().recover();

    expect(lifecycle(settled)).toContainEqual(expect.stringMatching(/cez-leftover-marker \(pid \d+\)/));
    const events = readFileSync(join(dataRoot, '.ai/cezar/runs', `${settled}.ndjson`), 'utf8');
    expect(events.includes('CEZ_TEST_CREDENTIAL')).toBe(false);
    expect(events.includes(SYNTHETIC_VALUE)).toBe(false);
  });

  it('masks a secret the leftover’s own argv carries before it reaches the timeline', async () => {
    const settled = makeRun('done');
    await leave(settled, { args: ['SYNTH_TOKEN=sk-synthetic-argv-456', '--api-key', 'sk-synthetic-argv-789'] });

    await manager().recover();

    expect(lifecycle(settled)).toContainEqual(expect.stringContaining('SYNTH_TOKEN=[redacted] --api-key [redacted]'));
    const events = readFileSync(join(dataRoot, '.ai/cezar/runs', `${settled}.ndjson`), 'utf8');
    expect(events).not.toContain('sk-synthetic-argv-456');
    expect(events).not.toContain('sk-synthetic-argv-789');
  });

  it('stops the previous process’s agent of a live run BEFORE resuming it, so two sessions never share a worktree', async () => {
    const interrupted = makeRun('running');
    const queued = makeRun('queued');
    await leave(interrupted);
    await leave(queued);

    await manager().recover();

    // Awaited, not eventual: by the time recover() resumes the run, the old session is gone.
    expect(await running(interrupted)).toBe(false);
    expect(await running(queued)).toBe(false);
    const notes = lifecycle(interrupted);
    const stopped = notes.findIndex((m) => m.startsWith('stopped 1 process: ') && m.includes(MARKER) && m.includes('previous cezar process'));
    const resumed = notes.findIndex((m) => m.startsWith('cezar restarted'));
    expect(stopped).toBeGreaterThanOrEqual(0);
    expect(resumed).toBeGreaterThan(stopped);
  });

  // A benchmark or preview with its own CEZ_HOME but a copy of the real runs.json shares every
  // task id with the real cockpit: its boot reap killed the real cockpit's live agents.
  it('leaves another instance’s agents alone, even with the same task ids', async () => {
    const otherHome = makeRun('running');
    const otherLiveCezar = makeRun('running');
    // Untagged (an older cezar) and still hanging off its live parent: not an orphan.
    const untagged = makeRun('running');
    const liveStart = await startOf(process.ppid);
    await leave(otherHome, { home: ownHomeId({ CEZ_HOME: join(dataRoot, 'real-home') }), pid: process.ppid, start: liveStart });
    // Same home, but its cezar is still running (`cezar run` beside `serve`).
    await leave(otherLiveCezar, { pid: process.ppid, start: liveStart });
    await leave(untagged, { home: null, pid: null });

    await manager().recover();

    expect(await running(otherHome)).toBe(true);
    expect(await running(otherLiveCezar)).toBe(true);
    expect(await running(untagged)).toBe(true);
    expect(lifecycle(otherHome).some((m) => m.startsWith('stopped'))).toBe(false);
  });

  // A self-update restart (restart.ts) exits ~300 ms after spawning its successor: the boot reap
  // can run while it is still alive, and its agents must not survive that.
  it('stops the agents of the self-update predecessor even while it is still exiting', async () => {
    const interrupted = makeRun('running');
    await leave(interrupted, { pid: process.ppid, start: await startOf(process.ppid) });
    process.env.CEZ_RESTARTED_FROM = String(process.ppid);

    await manager().recover(await takeRestartPredecessor());

    expect(await running(interrupted)).toBe(false);
    expect(process.env.CEZ_RESTARTED_FROM).toBeUndefined();
  });

  it('treats a live pid with another start time as a reused pid, so the dead cezar’s agent is stopped', async () => {
    const interrupted = makeRun('running');
    await leave(interrupted, { pid: process.ppid, start: '1' });

    await manager().recover();

    expect(await running(interrupted)).toBe(false);
  });

  it('leaves PID 1’s untagged orphans alone without a verified store handoff', async () => {
    const interrupted = makeRun('running');
    await leave(interrupted, { home: null, pid: null, orphan: true });

    await manager().recover();

    expect(await running(interrupted)).toBe(true);
  });

  it('reaps a live task’s untagged orphans after a verified store handoff', async (ctx) => {
    const interrupted = makeRun('running');
    const settled = makeRun('done');
    await leave(interrupted, { home: null, pid: null, orphan: true });
    await leave(settled, { home: null, pid: null, orphan: true });
    const ppids = (await listTaskProcesses()).filter((p) => p.taskId === interrupted).map((p) => p.ppid);
    // A subreaper (systemd --user, a container init) adopts orphans instead of pid 1.
    if (ppids.some((ppid) => ppid !== 1)) ctx.skip();

    await manager().recover(await takeRestartPredecessor({ CEZ_RESTARTED_FROM: String(process.ppid) }));

    expect(await running(interrupted)).toBe(false);
    expect(await running(settled)).toBe(true);
  });

  // Goal item 2: a session closed on inactivity keeps `waiting`, so the settle reap skipped it and
  // its dev servers and browsers ran until the user came back. A live waiting session keeps them.
  it('stops an idle-closed park’s leftovers once its session is gone, but not a live waiting session’s', async () => {
    const idle = makeRun('running');
    store.updateRun(idle, { status: 'waiting' });
    store.updateRun(idle, { idleClosedAt: new Date().toISOString() });
    const waiting = makeRun('running');
    store.updateRun(waiting, { status: 'waiting' });
    await leave(idle, { pid: process.pid });
    await leave(waiting, { pid: process.pid });
    const m = manager() as unknown as { reapLeftoverProcesses(ids: string[], graceMs: number, reason: string): void };
    m.reapLeftoverProcesses([idle, waiting], 0, 'still running after the session closed on inactivity');

    expect(await until(async () => !(await running(idle)))).toBe(true);
    expect(await until(async () => lifecycle(idle).some((m) => m.includes('closed on inactivity')))).toBe(true);
    expect(await running(waiting)).toBe(true);
  }, 20_000);

  // Idle stop: a live session resting with no turn loses its dev servers and orphans after the
  // grace, never the session process itself, and never while a turn runs.
  const pidOf = async (taskId: string, arg: string): Promise<number> =>
    (await listTaskProcesses()).find((p) => p.taskId === taskId && p.command.includes(arg))!.pid;
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  type Fake = { manager: RunManager; id: string; session: number; server: number; plain: number; sent: string[][] };
  type Preview = { port: number; mirrored: (runId: string) => Iterable<number> };
  const liveSession = async (preview?: Preview): Promise<Fake> => {
    const id = makeRun('running');
    // The "agent session" and two leftovers, all started by this cezar process.
    await leave(id, { pid: process.pid, args: ['session-proc'] });
    const serve = preview && `require('http').createServer((q, r) => r.end('ok')).listen(${preview.port}, '127.0.0.1')`;
    await leave(id, { pid: process.pid, args: ['vite', 'dev'], ...(serve ? { script: serve } : {}) });
    await leave(id, { pid: process.pid, args: ['plain-server'] });
    const sent: string[][] = [];
    const session = await pidOf(id, 'session-proc');
    const m = new RunManager(store, dataRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 0 } }),
      idleProcessStopMs: { waiting: 200, monitoring: 200 },
      previewedPorts: preview?.mirrored ?? (() => []),
    });
    const internals = m as unknown as { active: Map<string, unknown>; waiting: Set<string> };
    internals.active.set(id, {
      cancelled: false,
      autosaveExcludedPaths: new Map(),
      session: {
        open: true,
        pid: session,
        sendMessage: (blocks: Array<{ type: string; text?: string }>) => {
          sent.push(blocks.map((b) => b.text ?? ''));
          return true;
        },
      },
    });
    internals.waiting.add(id);
    return { manager: m, id, session, server: await pidOf(id, 'vite'), plain: await pidOf(id, 'plain-server'), sent };
  };

  it('stops a waiting session’s leftovers after the grace, keeps the session, and tells the next turn', async () => {
    const run = await liveSession();
    store.updateRun(run.id, { status: 'waiting' });

    expect(await until(async () => !alive(run.server) && !alive(run.plain))).toBe(true);
    expect(alive(run.session)).toBe(true);
    expect(await until(async () => store.getRun(run.id)?.stoppedProcesses !== undefined)).toBe(true);
    expect(lifecycle(run.id).some((m) => m.startsWith('stopped 2 processes: ') && m.includes('waited on you'))).toBe(true);
    const recorded = store.getRun(run.id)!.stoppedProcesses!.processes;
    expect(recorded.map((p) => p.command).join('\n')).toContain('vite dev');
    expect(recorded.every((p) => typeof p.cwd === 'string' && p.cwd.length > 0)).toBe(true);

    const m = run.manager as unknown as { deliverMessage(id: string, content: unknown[], userAuthored: boolean): boolean };
    expect(m.deliverMessage(run.id, [{ type: 'text', text: 'carry on' }], false)).toBe(true);
    const delivered = run.sent.at(-1)!.join('\n');
    expect(delivered).toContain('carry on');
    expect(delivered).toContain('cezar stopped processes');
    expect(delivered).toContain('vite dev');
    expect(store.getRun(run.id)?.stoppedProcesses).toBeUndefined();
    run.manager.dispose();
  }, 30_000);

  it('a monitoring park loses only dev servers, watchers and browsers', async () => {
    const run = await liveSession();
    store.updateRun(run.id, { status: 'running', activity: 'monitoring' });

    expect(await until(async () => !alive(run.server))).toBe(true);
    expect(await until(async () => store.getRun(run.id)?.stoppedProcesses !== undefined)).toBe(true);
    expect(alive(run.plain)).toBe(true);
    expect(alive(run.session)).toBe(true);
    run.manager.dispose();
  }, 30_000);

  it('stops nothing while a turn runs', async () => {
    const run = await liveSession();
    store.updateRun(run.id, { status: 'waiting' });
    // A message arrives before the grace: the turn is running when the timer would have fired.
    store.updateRun(run.id, { status: 'running', activity: undefined });
    await new Promise((r) => setTimeout(r, 1_500));

    expect(alive(run.server)).toBe(true);
    expect(alive(run.plain)).toBe(true);
    expect(store.getRun(run.id)?.stoppedProcesses).toBeUndefined();
    run.manager.dispose();
  }, 30_000);

  // PR #2657 review, finding 2: the Preview frames the task's dev server; an idle stop must not
  // blank it. Spared while looked at, stopped one grace after the preview goes away.
  const freePort = async (): Promise<number> => {
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', () => r()));
    const port = (probe.address() as AddressInfo).port;
    await new Promise((r) => probe.close(r));
    return port;
  };
  const connected = async (port: number): Promise<Socket> => {
    const end = Date.now() + 8_000;
    for (;;) {
      const socket = await new Promise<Socket | undefined>((resolve) => {
        const s = connect(port, '127.0.0.1', () => resolve(s));
        s.once('error', () => resolve(undefined));
      });
      if (socket) return socket;
      if (Date.now() > end) throw new Error('the server never listened');
      await new Promise((r) => setTimeout(r, 50));
    }
  };

  it.runIf(process.platform === 'darwin' || process.platform === 'linux')('keeps a waiting task’s server the Preview is showing, and stops it once the preview closes', async () => {
    const port = await freePort();
    const run = await liveSession({ port, mirrored: () => [] });
    // The cockpit's framed page holds a connection (hot reload) from outside the task's tree.
    const viewer = await connected(port);
    store.updateRun(run.id, { status: 'waiting' });

    // The stop ran (the unrelated leftover went) and the previewed server stayed.
    expect(await until(async () => !alive(run.plain))).toBe(true);
    await new Promise((r) => setTimeout(r, 600));
    expect(alive(run.server)).toBe(true);
    expect(alive(run.session)).toBe(true);

    viewer.destroy();
    expect(await until(async () => !alive(run.server))).toBe(true);
    expect(alive(run.session)).toBe(true);
    run.manager.dispose();
  }, 30_000);

  it.runIf(process.platform === 'darwin' || process.platform === 'linux')('keeps the server Design Mode mirrors, and stops it once the mirror is gone', async () => {
    const port = await freePort();
    let mirrored = [port];
    const run = await liveSession({ port, mirrored: () => mirrored });
    await connected(port).then((s) => s.destroy());
    store.updateRun(run.id, { status: 'waiting' });

    expect(await until(async () => !alive(run.plain))).toBe(true);
    await new Promise((r) => setTimeout(r, 600));
    expect(alive(run.server)).toBe(true);

    mirrored = [];
    expect(await until(async () => !alive(run.server))).toBe(true);
    expect(alive(run.session)).toBe(true);
    run.manager.dispose();
  }, 30_000);

  // Plain Preview frames a server that may hold no socket open (no keep-alive): the cockpit's
  // heartbeat is what keeps it, through the same `mirroredPorts(…, runId)` run.ts asks by default.
  it.runIf(process.platform === 'darwin' || process.platform === 'linux')('stops the server another task\'s Preview heartbeats on the same port', async () => {
    const port = await freePort();
    resetPreviewHeartbeats();
    recordPreviewHeartbeat(`http://localhost:${port}/`, Date.now(), 'another-run');
    const run = await liveSession({ port, mirrored: (runId) => mirroredPorts(undefined, undefined, runId) });
    await connected(port).then((s) => s.destroy());
    store.updateRun(run.id, { status: 'waiting' });

    // Another task's Preview showing the same port does not spare this task's server (nit 3).
    expect(await until(async () => !alive(run.server))).toBe(true);
    expect(alive(run.session)).toBe(true);
    run.manager.dispose();
  }, 30_000);

  it.runIf(process.platform === 'darwin' || process.platform === 'linux')('keeps the server its own Preview heartbeats, and stops it once the heartbeats stop', async () => {
    const port = await freePort();
    resetPreviewHeartbeats();
    const run = await liveSession({ port, mirrored: (runId) => mirroredPorts(undefined, undefined, runId) });
    recordPreviewHeartbeat(`http://localhost:${port}/`, Date.now(), run.id);
    await connected(port).then((s) => s.destroy());
    store.updateRun(run.id, { status: 'waiting' });

    expect(await until(async () => !alive(run.plain))).toBe(true);
    await new Promise((r) => setTimeout(r, 600));
    expect(alive(run.server)).toBe(true);

    resetPreviewHeartbeats();
    expect(await until(async () => !alive(run.server))).toBe(true);
    expect(alive(run.session)).toBe(true);
    run.manager.dispose();
  }, 30_000);

  it('reaps nothing with CEZ_TASK_PROCESS_REAP=0', async () => {
    process.env.CEZ_TASK_PROCESS_REAP = '0';
    const settled = makeRun('done');
    await leave(settled);

    await manager().recover();
    await new Promise((r) => setTimeout(r, 1_000));

    expect(await running(settled)).toBe(true);
    expect(lifecycle(settled).some((m) => m.startsWith('stopped'))).toBe(false);
  });
});
