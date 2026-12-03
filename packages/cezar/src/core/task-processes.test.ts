import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  describeReaped,
  listTaskProcesses,
  ownedByThisInstance,
  ownHomeId,
  parsePsArgvOutput,
  parsePsEnvOutput,
  previousOwnerGone,
  primeInstanceTag,
  readDataDirOwner,
  redactCommand,
  resetInstanceTagForTests,
  consumeRestartPredecessor,
  takeRestartPredecessor,
  writeDataDirOwner,
  ppidFromStat,
  reapTaskProcesses,
  taskIdFromEnviron,
  taskProcessReapEnabled,
  taskProcessTags,
  type TaskProcess,
} from './task-processes.ts';

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(check: () => boolean | Promise<boolean>, ms = 5_000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

describe('task-processes parsers', () => {
  it('reads CEZ_TASK_ID from a NUL-separated environ', () => {
    expect(taskIdFromEnviron('PATH=/bin\0CEZ_TASK_ID=abc-123\0HOME=/h\0')).toBe('abc-123');
    expect(taskIdFromEnviron('PATH=/bin\0XCEZ_TASK_ID=nope\0')).toBeUndefined();
    expect(taskIdFromEnviron('CEZ_TASK_ID=\0')).toBeUndefined();
    expect(taskIdFromEnviron('')).toBeUndefined();
  });

  it('reads the ppid after the last paren of /proc/<pid>/stat', () => {
    expect(ppidFromStat('4242 (my (odd) prog) S 17 4242 4242 0 -1')).toBe(17);
    expect(ppidFromStat('1 (systemd) S 0 1 1')).toBe(0);
  });

  it('parses macOS ps -E rows, keeping only marked processes but every parent link', () => {
    const { procs, parents } = parsePsEnvOutput(
      [
        '  101     1 /usr/bin/program --flag PATH=/bin CEZ_TASK_ID=run-1 HOME=/h',
        '  102   101 node server.js PATH=/bin HOME=/h',
        'garbage',
      ].join('\n'),
      parsePsArgvOutput('  101 /usr/bin/program --flag\n  102 node server.js\n'),
    );
    expect(procs).toEqual([{ pid: 101, taskId: 'run-1', command: '/usr/bin/program --flag', ppid: 1 }]);
    expect(parents.get(102)).toBe(101);
  });

  it('reads the home and instance tags from macOS ps -E rows', () => {
    const { procs } = parsePsEnvOutput(
      '  101     1 claude CEZ_TASK_ID=run-1 CEZ_HOME_ID=abc123 CEZ_INSTANCE_PID=4242 CEZ_INSTANCE_START=99 HOME=/h',
      new Map([[101, 'claude']]),
    );
    expect(procs).toEqual([{ pid: 101, taskId: 'run-1', command: 'claude', homeId: 'abc123', instancePid: 4242, instanceStart: '99', ppid: 1 }]);
  });

  it('takes the LAST tag of a ps -E row: the command line may spell the same key before the env', () => {
    const { procs } = parsePsEnvOutput(
      "  101     7 bash -c CEZ_TASK_ID=fake CEZ_HOME_ID=fake CEZ_INSTANCE_PID=1 run CEZ_TASK_ID=run-1 CEZ_HOME_ID=real CEZ_INSTANCE_PID=4242",
    );
    expect(procs[0]).toMatchObject({ taskId: 'run-1', homeId: 'real', instancePid: 4242 });
  });

  // N5: `ps -E` appends the environment, so the command must never be cut from that row.
  it('never takes the command from the environment row: a synthetic secret stays out', () => {
    const { procs } = parsePsEnvOutput(
      '  101     1 node agent.js FAKE_API_KEY=sk-synthetic-env-1 CEZ_TASK_ID=run-1 OTHER=x',
      parsePsArgvOutput('  101 node agent.js\n'),
    );
    expect(procs[0]?.command).toBe('node agent.js');
    expect(JSON.stringify(procs)).not.toContain('sk-synthetic-env-1');
    // Not in the argv listing (exited in between): no command at all, never the env row.
    expect(parsePsEnvOutput('  101     1 node agent.js FAKE_API_KEY=sk-x CEZ_TASK_ID=run-1').procs[0]?.command).toBe('');
  });

  it('masks secret-looking values an argv carries itself', () => {
    expect(redactCommand('bash -c FAKE_API_KEY=sk-synthetic-1 run')).toBe('bash -c FAKE_API_KEY=[redacted] run');
    expect(redactCommand('tool --api-token sk-synthetic-2 --verbose')).toBe('tool --api-token [redacted] --verbose');
    expect(redactCommand('tool --password=hunter2 x')).toBe('tool --password=[redacted] x');
    expect(redactCommand('node -e setTimeout(()=>{},1e8) marker')).toBe('node -e setTimeout(()=>{},1e8) marker');
  });
});

describe('ownedByThisInstance', () => {
  const home = 'h0me';
  const proc = (over: Partial<TaskProcess>): TaskProcess =>
    ({ pid: 10, taskId: 'a', command: 'claude', homeId: home, instancePid: 999_999, instanceStart: 's1', ppid: 1, ...over });
  /** `processStarts` stand-ins: every pid gone, or every pid alive with start `s1`. */
  const dead = async () => new Map<number, string>();
  const live = async (pids: number[]) => new Map(pids.map((pid) => [pid, 's1'] as const));
  const owns = async (p: TaskProcess, opts: Parameters<typeof ownedByThisInstance>[1] = {}, all = [p]) =>
    (await ownedByThisInstance(all, { homeId: home, starts: dead, ...opts }))(p);

  it('owns a same-home process whose cezar is gone (a restart) or is this process', async () => {
    expect(await owns(proc({}))).toBe(true);
    expect(await owns(proc({ instancePid: process.pid }), { starts: live })).toBe(true);
  });

  it('never owns another home, a live other cezar, or a probe it cannot verify', async () => {
    expect(await owns(proc({ homeId: 'other' }))).toBe(false);
    expect(await owns(proc({}), { starts: live })).toBe(false);
    expect(await owns(proc({ instancePid: undefined }))).toBe(false);
    expect(await owns(proc({}), { starts: () => Promise.reject(new Error('probe failed')) })).toBe(false);
  });

  it('owns a live pid whose start differs: the pid was reused, its cezar is gone', async () => {
    expect(await owns(proc({ instanceStart: 's0' }), { starts: live })).toBe(true);
    // No start recorded: a live pid cannot be told apart from its cezar, so it is left alone.
    expect(await owns(proc({ instanceStart: undefined }), { starts: live })).toBe(false);
  });

  it('owns the self-update predecessor’s agents while it is still alive, matched by start time', async () => {
    expect(await owns(proc({}), { starts: live, predecessor: { pid: 999_999, start: 's1' } })).toBe(true);
    expect(await owns(proc({}), { starts: live, predecessor: { pid: 4, start: 's1' } })).toBe(false);
    // N3: the tag names another process that once had the predecessor's pid.
    expect(await owns(proc({ instanceStart: 's1' }), { starts: live, predecessor: { pid: 999_999, start: 's9' } })).toBe(false);
  });

  it('owns an untagged process only for a legacy task whose whole tree is orphaned', async () => {
    const legacy = (over: Partial<TaskProcess>) => proc({ homeId: undefined, instancePid: undefined, instanceStart: undefined, ...over });
    const root = legacy({ pid: 20 });
    const child = legacy({ pid: 21, ppid: 20 });
    const ids = new Set(['a']);
    expect(await owns(root, { legacyTaskIds: ids }, [root, child])).toBe(true);
    // N2: the orphaned agent's own children go with it.
    expect(await owns(child, { legacyTaskIds: ids }, [root, child])).toBe(true);
    expect(await owns(root, {}, [root, child])).toBe(false); // not a live task of this store
    // One process of the task still hangs off a live parent (an older cezar that is running).
    const attached = legacy({ pid: 22, ppid: 500 });
    expect(await owns(root, { legacyTaskIds: ids }, [root, attached])).toBe(false);
    // The exiting restart predecessor counts as gone — only while its start still matches (N3).
    expect(await owns(attached, { legacyTaskIds: ids, starts: live, predecessor: { pid: 500, start: 's1' } }, [attached])).toBe(true);
    expect(await owns(attached, { legacyTaskIds: ids, starts: live, predecessor: { pid: 500, start: 's0' } }, [attached])).toBe(false);
  });
});

describe('previousOwnerGone (N4)', () => {
  const dead = async () => new Map<number, string>();
  const live = async (pids: number[]) => new Map(pids.map((pid) => [pid, 's1'] as const));

  it('allows the legacy rule only when the data dir’s previous owner is known to be gone', async () => {
    expect(await previousOwnerGone({ pid: 77, start: 's1' }, undefined, dead)).toBe(true);
    expect(await previousOwnerGone({ pid: 77, start: 's0' }, undefined, live)).toBe(true); // reused pid
    expect(await previousOwnerGone({ pid: 77, start: 's1' }, undefined, live)).toBe(false); // another cezar runs it
    expect(await previousOwnerGone({ pid: 77 }, undefined, () => Promise.reject(new Error('x')))).toBe(false);
    expect(await previousOwnerGone({ pid: process.pid }, undefined, dead)).toBe(false);
  });

  it('without a record (copied data, an older cezar) only the verified restart predecessor counts', async () => {
    expect(await previousOwnerGone(undefined, undefined, dead)).toBe(false);
    expect(await previousOwnerGone(undefined, { pid: 77, start: 's1' }, dead)).toBe(true);
    expect(await previousOwnerGone({ pid: 77, start: 's1' }, { pid: 77, start: 's1' }, live)).toBe(true);
  });

  it('round-trips the owner record', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cez-owner-'));
    try {
      expect(readDataDirOwner(dir)).toBeUndefined();
      writeDataDirOwner(dir);
      expect(readDataDirOwner(dir)?.pid).toBe(process.pid);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('instance tags', () => {
  const dirs: string[] = [];
  afterEach(() => {
    resetInstanceTagForTests();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('derives the home tag from the resolved, symlink-free CEZ_HOME', () => {
    const root = mkdtempSync(join(tmpdir(), 'cez-home-id-'));
    dirs.push(root);
    mkdirSync(join(root, 'real'));
    symlinkSync(join(root, 'real'), join(root, 'link'));
    expect(ownHomeId({ CEZ_HOME: join(root, 'link') })).toBe(ownHomeId({ CEZ_HOME: join(root, 'real') }));
    expect(ownHomeId({ CEZ_HOME: join(root, 'real') + '/' })).toBe(ownHomeId({ CEZ_HOME: join(root, 'real') }));
    expect(ownHomeId({ CEZ_HOME: '/tmp/a' })).not.toBe(ownHomeId({ CEZ_HOME: '/tmp/b' }));
  });

  it('tags this pid, and its start once primed', async () => {
    expect(taskProcessTags({ CEZ_HOME: '/tmp/a' })).toEqual({ CEZ_HOME_ID: ownHomeId({ CEZ_HOME: '/tmp/a' }), CEZ_INSTANCE_PID: String(process.pid) });
    await primeInstanceTag();
    expect(taskProcessTags().CEZ_INSTANCE_START).toMatch(/^\d+$/);
  });

  it('reads the restart predecessor once and removes it from the env', () => {
    const env: NodeJS.ProcessEnv = { CEZ_RESTARTED_FROM: '4321' };
    expect(consumeRestartPredecessor(env)).toBe(4321);
    expect(env.CEZ_RESTARTED_FROM).toBeUndefined();
    expect(consumeRestartPredecessor({ CEZ_RESTARTED_FROM: '99' })).toBe(4321);
  });

  it('hands the verified predecessor out once, and drops one that is already gone', async () => {
    process.env.CEZ_RESTARTED_FROM = String(process.ppid);
    expect(await takeRestartPredecessor()).toMatchObject({ pid: process.ppid, start: expect.stringMatching(/^\d+$/) });
    expect(await takeRestartPredecessor()).toBeUndefined();
    resetInstanceTagForTests();
    const gone = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await new Promise((r) => gone.once('exit', r));
    process.env.CEZ_RESTARTED_FROM = String(gone.pid);
    expect(await takeRestartPredecessor()).toBeUndefined();
  });
});

describe('reapTaskProcesses', () => {
  const tags = { homeId: ownHomeId(), instancePid: process.pid };
  afterEach(() => resetInstanceTagForTests());
  const procs: TaskProcess[] = [
    { pid: 10, taskId: 'a', command: 'sleep', ...tags },
    { pid: 11, taskId: 'b', command: 'sleep', ...tags },
  ];

  it('signals nothing another cezar owns', async () => {
    const sent: string[] = [];
    const killed = await reapTaskProcesses({
      match: () => true,
      list: async () => procs.map((p) => ({ ...p, homeId: 'another-home' })),
      kill: (pid, sig) => void sent.push(`${pid}:${sig}`),
    });
    expect(killed).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('SIGTERMs matching processes, then SIGKILLs only the survivors', async () => {
    const sent: string[] = [];
    let listed = 0;
    const killed = await reapTaskProcesses({
      match: (id) => id === 'a',
      killGraceMs: 1,
      // second listing: pid 10 survived SIGTERM
      list: async () => (listed++ === 0 ? procs : [procs[0] as TaskProcess]),
      kill: (pid, sig) => void sent.push(`${pid}:${sig}`),
    });
    expect(killed.map((p) => p.pid)).toEqual([10]);
    expect(sent).toEqual(['10:SIGTERM', '10:SIGKILL']);
  });

  it('signals nothing once the task is live again', async () => {
    const sent: string[] = [];
    const killed = await reapTaskProcesses({
      match: () => true,
      stillSettled: () => false,
      list: async () => procs,
      kill: (pid, sig) => void sent.push(`${pid}:${sig}`),
    });
    expect(killed).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('never throws on a failing listing or kill', async () => {
    await expect(
      reapTaskProcesses({ match: () => true, list: () => Promise.reject(new Error('x')) }),
    ).resolves.toEqual([]);
    await expect(
      reapTaskProcesses({
        match: () => true,
        list: async () => procs,
        kill: () => {
          throw new Error('ESRCH');
        },
      }),
    ).resolves.toEqual([]);
  });
});

describe.runIf(process.platform === 'linux')('reaping real processes (linux)', () => {
  it('finds and stops a re-parented setsid process carrying the marker, and nothing else', async () => {
    const taskId = randomUUID();
    const other = randomUUID();
    // `setsid` forks when it already leads a group, so the sleep's pid comes from the listing.
    const spawnSleep = (id: string): void =>
      spawn('setsid', ['sleep', '100000'], { env: { ...process.env, CEZ_TASK_ID: id, ...taskProcessTags() }, detached: true, stdio: 'ignore' }).unref();
    spawnSleep(taskId);
    spawnSleep(other);
    const pidOf = async (id: string): Promise<number | undefined> =>
      (await listTaskProcesses()).find((p) => p.taskId === id && p.command.includes('sleep 100000'))?.pid;
    let target = 0;
    let bystander = 0;
    try {
      expect(await waitFor(async () => (target = (await pidOf(taskId)) ?? 0) > 0)).toBe(true);
      expect(await waitFor(async () => (bystander = (await pidOf(other)) ?? 0) > 0)).toBe(true);
      const killed = await reapTaskProcesses({ match: (id) => id === taskId, killGraceMs: 200 });
      expect(killed.map((p) => p.taskId)).toEqual([taskId]);
      expect(killed[0]?.command).toContain('sleep 100000');
      expect(await waitFor(() => !alive(target))).toBe(true);
      expect(alive(bystander)).toBe(true);
      // cezar's own process is never listed, whatever it inherited
      expect((await listTaskProcesses()).some((p) => p.pid === process.pid)).toBe(false);
    } finally {
      for (const pid of [target, bystander]) {
        if (!pid) continue;
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // already gone
        }
      }
    }
  });
});
