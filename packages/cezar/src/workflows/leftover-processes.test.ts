import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listTaskProcesses, ownHomeId, resetInstanceTagForTests } from '../core/task-processes.ts';
import { processStarts } from '../runtime/process-identity.ts';
import { RunStore } from '../runs/store.ts';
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
    resetInstanceTagForTests();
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
  type Owner = {
    home?: string | null;
    pid?: number | null;
    start?: string | null;
    orphan?: boolean;
    /** The leftover starts a child of its own, like an agent running `npm test`. */
    withChild?: boolean;
    env?: NodeJS.ProcessEnv;
    args?: string[];
  };
  const IDLE = 'setTimeout(() => {}, 1e8)';
  const leftoverArgs = (owner: Owner): string[] => [
    '-e',
    owner.withChild
      ? `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(IDLE)}, '${MARKER}-child'], { stdio: 'ignore' }); ${IDLE}`
      : IDLE,
    MARKER,
    ...(owner.args ?? []),
  ];
  /** Default owner: this home, started by a cezar process that is gone — a restart. */
  const leave = async (taskId: string, owner: Owner = {}): Promise<void> => {
    spawned.push(taskId);
    // Extra env first: `ps -E` lists it right after argv, where a 120-char note would still reach it.
    const env: NodeJS.ProcessEnv = { ...owner.env, ...process.env, CEZ_TASK_ID: taskId };
    delete env.CEZ_HOME_ID;
    delete env.CEZ_INSTANCE_PID;
    delete env.CEZ_INSTANCE_START;
    const home = owner.home === undefined ? ownHomeId() : owner.home;
    const pid = owner.pid === undefined ? deadCezarPid : owner.pid;
    if (home !== null) env.CEZ_HOME_ID = home;
    if (pid !== null) env.CEZ_INSTANCE_PID = String(pid);
    if (owner.start != null) env.CEZ_INSTANCE_START = owner.start;
    if (owner.orphan) {
      // An intermediate that exits at once: the leftover is re-parented, as when cezar dies.
      const script = `require('child_process').spawn(process.execPath, ${JSON.stringify(leftoverArgs(owner))}, { detached: true, stdio: 'ignore' }).unref()`;
      const mid = spawn(process.execPath, ['-e', script], { env, stdio: 'ignore' });
      await new Promise((r) => mid.once('exit', r));
    } else {
      // `detached` is a `setsid()` on its own; Linux re-parents through the `setsid` binary as in the issue.
      // Node, not `sleep`: macOS `ps -E` hides the environment of SIP platform binaries.
      const leftover = [process.execPath, ...leftoverArgs(owner)];
      const [cmd, ...args] = process.platform === 'linux' && home !== null ? ['setsid', ...leftover] : leftover;
      // A short argv[0], as `claude` has: a long node path would push the env past the note's cap.
      spawn(cmd!, args, { env, argv0: process.platform === 'linux' ? undefined : 'node', detached: true, stdio: 'ignore' }).unref();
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
    resetInstanceTagForTests();

    await manager().recover();

    expect(await running(interrupted)).toBe(false);
    expect(process.env.CEZ_RESTARTED_FROM).toBeUndefined();
  });

  it('treats a live pid with another start time as a reused pid, so the dead cezar’s agent is stopped', async () => {
    const interrupted = makeRun('running');
    await leave(interrupted, { pid: process.ppid, start: '1' });

    await manager().recover();

    expect(await running(interrupted)).toBe(false);
  });

  /** The data dir's previous owner (task-processes.ts `runtime-owner.json`). */
  const recordOwner = (pid: number, start?: string): void =>
    writeFileSync(join(dataRoot, '.ai/cezar/runtime-owner.json'), JSON.stringify({ pid, ...(start ? { start } : {}) }));
  const legacyOrphan = async (ctx: { skip: () => void }, taskId: string): Promise<void> => {
    await leave(taskId, { home: null, pid: null, orphan: true, withChild: true });
    await until(async () => (await listTaskProcesses()).filter((p) => p.taskId === taskId).length === 2);
    const procs = (await listTaskProcesses()).filter((p) => p.taskId === taskId);
    // A subreaper (systemd --user, a container init) adopts orphans instead of pid 1.
    if (!procs.some((p) => p.ppid === 1)) ctx.skip();
  };

  it('stops an untagged older-cezar agent AND its children when its task is live, its tree orphaned and the previous owner gone', async (ctx) => {
    const interrupted = makeRun('running');
    const settled = makeRun('done');
    await legacyOrphan(ctx, interrupted);
    await legacyOrphan(ctx, settled);
    recordOwner(deadCezarPid);

    await manager().recover();

    // `running` matches the agent and its `-child` alike: neither survives (N2).
    expect(await running(interrupted)).toBe(false);
    expect(await running(settled)).toBe(true);
    expect(readFileSync(join(dataRoot, '.ai/cezar/runtime-owner.json'), 'utf8')).toContain(`"pid":${process.pid}`);
  });

  // N4: a copy of someone else's data (no owner record), or a store another cezar still runs.
  it('leaves untagged orphans alone unless the previous owner of this data dir is known to be gone', async (ctx) => {
    const noRecord = makeRun('running');
    await legacyOrphan(ctx, noRecord);
    await manager().recover();
    expect(await running(noRecord)).toBe(true);

    const liveOwner = makeRun('running');
    await legacyOrphan(ctx, liveOwner);
    recordOwner(process.ppid, await startOf(process.ppid));
    await manager().recover();
    expect(await running(liveOwner)).toBe(true);
  });

  // N5: macOS `ps -E` appends the environment to the command; none of it may reach the timeline.
  it('never writes the leftover’s environment, or a secret in its argv, into the task timeline', async () => {
    const interrupted = makeRun('running');
    await leave(interrupted, { env: { FAKE_API_KEY: 'sk-synthetic-env-123' }, args: ['SYNTH_TOKEN=sk-synthetic-argv-456'] });

    await manager().recover();

    expect(await running(interrupted)).toBe(false);
    const timeline = readFileSync(join(dataRoot, '.ai/cezar/runs', `${interrupted}.ndjson`), 'utf8');
    expect(lifecycle(interrupted).some((m) => m.startsWith('stopped 1 process: ') && m.includes(MARKER))).toBe(true);
    expect(timeline).not.toContain('sk-synthetic-env-123');
    expect(timeline).not.toContain('FAKE_API_KEY');
    expect(timeline).not.toContain('sk-synthetic-argv-456');
  });

  // N1: the claim must never reach an agent, whether or not the boot reap runs.
  it('drops CEZ_RESTARTED_FROM from the environment with reaping off and an empty store', async () => {
    process.env.CEZ_TASK_PROCESS_REAP = '0';
    process.env.CEZ_RESTARTED_FROM = String(deadCezarPid);
    resetInstanceTagForTests();

    manager();

    expect(process.env.CEZ_RESTARTED_FROM).toBeUndefined();
  });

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
