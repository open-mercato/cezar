import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listTaskProcesses, ownHomeId } from '../core/task-processes.ts';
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
    rmSync(dataRoot, { recursive: true, force: true });
  });

  // The previous cezar of a same-home restart: a pid that has exited.
  let deadCezarPid = 0;
  beforeAll(async () => {
    const gone = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await new Promise((r) => gone.once('exit', r));
    deadCezarPid = gone.pid!;
  });

  type Owner = { home: string; instance: number };
  /** Default owner: this home, started by a cezar process that is gone — a restart. */
  const leave = async (taskId: string, owner?: Owner): Promise<void> => {
    spawned.push(taskId);
    const tags = { CEZ_HOME_ID: owner?.home ?? ownHomeId(), CEZ_INSTANCE: String(owner?.instance ?? deadCezarPid) };
    // `detached` is a `setsid()` on its own; Linux re-parents through the `setsid` binary as in the issue.
    // Node, not `sleep`: macOS `ps -E` hides the environment of SIP platform binaries.
    const leftover = [process.execPath, '-e', 'setTimeout(() => {}, 1e8)', MARKER];
    const [cmd, ...args] = process.platform === 'linux' ? ['setsid', ...leftover] : leftover;
    spawn(cmd!, args, { env: { ...process.env, CEZ_TASK_ID: taskId, ...tags }, detached: true, stdio: 'ignore' }).unref();
    await until(async () => await running(taskId));
  };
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
    const untagged = makeRun('done');
    await leave(otherHome, { home: ownHomeId({ CEZ_HOME: join(dataRoot, 'real-home') }), instance: process.ppid });
    // Same home, but its cezar is still running (`cezar run` beside `serve`).
    await leave(otherLiveCezar, { home: ownHomeId(), instance: process.ppid });
    await leave(untagged, { home: '', instance: 0 });

    await manager().recover();

    expect(await running(otherHome)).toBe(true);
    expect(await running(otherLiveCezar)).toBe(true);
    expect(await running(untagged)).toBe(true);
    expect(lifecycle(otherHome).some((m) => m.startsWith('stopped'))).toBe(false);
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
