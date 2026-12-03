import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  capCommand,
  describeReaped,
  listTaskProcesses,
  MAX_REDACT_INPUT,
  ownedByThisInstance,
  ownHomeId,
  fencedDarwinCommands,
  parsePsEnvOutput,
  primeInstanceTag,
  takeRestartPredecessor,
  ppidFromStat,
  splitPsStarts,
  reapTaskProcesses,
  redactCommand,
  taskIdFromEnviron,
  taskProcessReapEnabled,
  taskProcessTags,
  type TaskProcess,
} from './task-processes.ts';
import { processStarts } from '../runtime/process-identity.ts';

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

  it('reads macOS markers and parent links without copying the environment into commands', () => {
    const { procs, parents } = parsePsEnvOutput(
      [
        '  101     1 /usr/bin/program --flag PATH=/bin CEZ_TASK_ID=run-1 HOME=/h',
        '  102   101 node server.js PATH=/bin HOME=/h',
        'garbage',
      ].join('\n'),
    );
    expect(procs).toEqual([{ pid: 101, taskId: 'run-1', command: '', ppid: 1 }]);
    expect(parents.get(102)).toBe(101);
  });

  it('labels a macOS note only with the argv of the same process the environment listing saw', () => {
    const listing = splitPsStarts([
      '  101     1 Thu Dec  3 13:01:25 2026     /usr/bin/program CEZ_TASK_ID=run-1 SECRET=x',
      '  102     1 Thu Dec  3 13:01:26 2026     /usr/bin/reused CEZ_TASK_ID=run-1',
    ].join('\n'), 2);
    expect(parsePsEnvOutput(listing.text).procs.map((p) => p.ppid)).toEqual([1, 1]);
    const commands = fencedDarwinCommands(listing.starts, [
      '  101 Thu Dec  3 13:01:25 2026     /usr/bin/program --flag',
      '  102 Thu Dec  3 13:09:00 2026     /usr/bin/other-process',
    ].join('\n'));
    expect([...commands]).toEqual([[101, '/usr/bin/program --flag']]);
  });

  it('masks secret-looking values an argv carries itself', () => {
    expect(redactCommand('bash -c FAKE_API_KEY=sk-synthetic-1 run')).toBe('bash -c FAKE_API_KEY=[redacted] run');
    expect(redactCommand('tool --api-token sk-synthetic-2 --verbose')).toBe('tool --api-token [redacted] --verbose');
    expect(redactCommand('tool --password=hunter2 x')).toBe('tool --password=[redacted] x');
    expect(redactCommand('node -e setTimeout(()=>{},1e8) marker')).toBe('node -e setTimeout(()=>{},1e8) marker');
  });

  it('masks a secret name after a shell separator, a quote or a query string', () => {
    expect(redactCommand("sh -c true;API_KEY=sk-s1")).toBe('sh -c true;API_KEY=[redacted]');
    expect(redactCommand('sh -c true&&TOKEN=sk-s2 run')).toBe('sh -c true&&TOKEN=[redacted] run');
    expect(redactCommand('a|SECRET=sk-s3')).toBe('a|SECRET=[redacted]');
    expect(redactCommand(`bash -c 'DB_PASSWORD=sk-s4 psql'`)).toBe(`bash -c 'DB_PASSWORD=[redacted] psql'`);
    expect(redactCommand('curl https://x.test/a?access_token=sk-s5&page=2')).toBe('curl https://x.test/a?access_token=[redacted]&page=2');
  });

  it('masks a quoted value whole and keeps its quotes', () => {
    expect(redactCommand('x API_KEY="sk-s9" y')).toBe('x API_KEY="[redacted]" y');
    expect(redactCommand(`bash -c export GITHUB_TOKEN='sk s10'; run`)).toBe(`bash -c export GITHUB_TOKEN='[redacted]'; run`);
    expect(redactCommand('tool --password "sk s11" --verbose')).toBe('tool --password "[redacted]" --verbose');
    expect(redactCommand('x TOKEN="sk-s12')).toBe('x TOKEN="[redacted]');
  });

  it('masks Authorization and Cookie header values', () => {
    expect(redactCommand('curl -H Authorization: Bearer sk-s6 https://x.test')).toBe('curl -H Authorization: Bearer [redacted] https://x.test');
    expect(redactCommand('curl -H Proxy-Authorization:Basic dXNlcjpw')).toBe('curl -H Proxy-Authorization: Basic [redacted]');
    expect(redactCommand('curl -H Cookie: sid=sk-s7; theme=dark https://x.test')).toBe('curl -H Cookie: [redacted] https://x.test');
  });

  it('masks the password of user:password@ in a URL', () => {
    expect(redactCommand('git clone https://bot:sk-s8@git.test/r.git')).toBe('git clone https://[redacted]@git.test/r.git');
    expect(redactCommand('psql postgres://u:p4ss@db:5432/x')).toBe('psql postgres://[redacted]@db:5432/x');
    expect(redactCommand('open https://git.test/r.git')).toBe('open https://git.test/r.git');
  });

  it('hands the masking at most MAX_REDACT_INPUT characters and stays fast on a long adversarial argv', () => {
    const hostile = `${'a'.repeat(200_000)} ${'-x'.repeat(50_000)} ${'key'.repeat(100_000)}`;
    const seen: number[] = [];
    capCommand(hostile, (input) => (seen.push(input.length), input));
    expect(seen).toEqual([MAX_REDACT_INPUT]);
    const startedAt = performance.now();
    expect(capCommand(hostile).length).toBeLessThanOrEqual(120);
    expect(performance.now() - startedAt).toBeLessThan(2_000);
  });

  it('does not mask a harmless flag value whose name only contains a secret word', () => {
    expect(redactCommand('git commit --author Bot')).toBe('git commit --author Bot');
    expect(redactCommand('app --session-store redis')).toBe('app --session-store redis');
    expect(redactCommand('app --tokenizer fast')).toBe('app --tokenizer fast');
    expect(redactCommand('app --no-auth serve')).toBe('app --no-auth serve');
  });

  it('keeps shell text after a cookie header that is not a name=value pair', () => {
    expect(redactCommand('sh -c curl -H Cookie:a=1;rm x')).toBe('sh -c curl -H Cookie: [redacted];rm x');
  });

  it('masks a custom secret-looking header', () => {
    expect(redactCommand('curl -H X-Api-Key:sk-x https://x.test')).toBe('curl -H X-Api-Key: [redacted] https://x.test');
  });

  it('masks the password of curl -u user:password', () => {
    expect(redactCommand('curl -u bot:sk-s9 https://x.test')).toBe('curl -u bot:[redacted] https://x.test');
    expect(redactCommand('curl --user bot:sk-s9 x')).toBe('curl --user bot:[redacted] x');
  });

  it('reads the home and instance tags from macOS ps -E rows', () => {
    const { procs } = parsePsEnvOutput('  101     1 claude CEZ_TASK_ID=run-1 CEZ_HOME_ID=abc123 CEZ_INSTANCE_PID=4242 CEZ_INSTANCE_START=99 HOME=/h');
    expect(procs).toEqual([{ pid: 101, taskId: 'run-1', command: '', homeId: 'abc123', instancePid: 4242, instanceStart: '99', ppid: 1 }]);
  });

  it('takes the LAST tag of a ps -E row: the command line may spell the same key before the env', () => {
    const { procs } = parsePsEnvOutput(
      "  101     7 bash -c CEZ_TASK_ID=fake CEZ_HOME_ID=fake CEZ_INSTANCE_PID=1 run CEZ_TASK_ID=run-1 CEZ_HOME_ID=real CEZ_INSTANCE_PID=4242",
    );
    expect(procs[0]).toMatchObject({ taskId: 'run-1', homeId: 'real', instancePid: 4242 });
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

  it('owns a live predecessor’s agents only while its verified identity matches', async () => {
    const predecessor = { pid: 999_999, start: 's1' };
    expect(await owns(proc({}), { starts: live, predecessor })).toBe(true);
    expect(await owns(proc({}), { starts: live, predecessor: { ...predecessor, start: 's0' } })).toBe(false);
    expect(await owns(proc({}), { starts: live, predecessor: { ...predecessor, pid: 4 } })).toBe(false);
    expect(await owns(proc({}), { starts: () => Promise.reject(new Error('probe failed')), predecessor })).toBe(false);
  });

  it('owns an untagged tree only after a store handoff and when every root is orphaned', async () => {
    const legacy = (over: Partial<TaskProcess>) => proc({ homeId: undefined, instancePid: undefined, instanceStart: undefined, ...over });
    const root = legacy({ pid: 20 });
    const child = legacy({ pid: 21, ppid: 20 });
    const predecessor = { pid: 500, start: 's1' };
    const legacyTaskIds = new Set(['a']);
    const handoff = { legacyTaskIds, predecessor };
    expect(await owns(root, { legacyTaskIds }, [root, child])).toBe(false);
    expect(await owns(root, { predecessor }, [root, child])).toBe(false);
    expect(await owns(root, handoff, [root, child])).toBe(true);
    expect(await owns(child, handoff, [root, child])).toBe(true);
    const attached = legacy({ pid: 22, ppid: 501 });
    expect(await owns(root, handoff, [root, attached])).toBe(false);
    const exiting = legacy({ pid: 22, ppid: predecessor.pid });
    expect(await owns(exiting, { ...handoff, starts: live }, [exiting])).toBe(true);
    expect(await owns(exiting, { ...handoff, starts: live, predecessor: { ...predecessor, start: 's0' } }, [exiting])).toBe(false);
    // A predecessor that had already exited at entry: handed off while its pid stays free.
    const exited = { legacyTaskIds, predecessor: { pid: 500, start: '' } };
    expect(await owns(root, exited, [root, child])).toBe(true);
    expect(await owns(root, { ...exited, starts: live }, [root, child])).toBe(false);
  });
});

describe('instance tags', () => {
  const dirs: string[] = [];
  afterEach(() => {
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

  it('tags this pid and its start without a recovery call', async () => {
    const env = { CEZ_HOME: '/tmp/a' };
    await primeInstanceTag();
    expect(taskProcessTags(env)).toEqual({
      CEZ_HOME_ID: ownHomeId(env),
      CEZ_INSTANCE_PID: String(process.pid),
      CEZ_INSTANCE_START: process.platform === 'linux' || process.platform === 'darwin' ? expect.stringMatching(/^\d+$/) : '',
    });
  });

  it.runIf(process.platform === 'linux' || process.platform === 'darwin')('consumes and verifies the restart marker even with reaping disabled', async () => {
    const pid = process.ppid;
    const env = { CEZ_RESTARTED_FROM: String(pid), CEZ_TASK_PROCESS_REAP: '0' };
    const start = (await processStarts([pid])).get(pid);
    await expect(takeRestartPredecessor(env)).resolves.toEqual({ pid, start });
    expect(env.CEZ_RESTARTED_FROM).toBeUndefined();
    await expect(takeRestartPredecessor(env)).resolves.toBeUndefined();
  });

  it.runIf(process.platform === 'linux' || process.platform === 'darwin')('keeps the handoff when the restarting parent exited before the marker was read', async () => {
    // The restarting cezar exits 300 ms after spawning us — often before `main()` runs — and pid 1 adopts us.
    const exited = 999_999;
    const env = { CEZ_RESTARTED_FROM: String(exited) };
    await expect(takeRestartPredecessor(env, 1)).resolves.toEqual({ pid: exited, start: '' });
    expect(env.CEZ_RESTARTED_FROM).toBeUndefined();
    // A live pid is not our gone parent, and a non-orphan never trusts a marker naming someone else.
    await expect(takeRestartPredecessor({ CEZ_RESTARTED_FROM: String(process.pid) }, 1)).resolves.toBeUndefined();
    await expect(takeRestartPredecessor({ CEZ_RESTARTED_FROM: String(exited) }, 4242)).resolves.toBeUndefined();
  });

  it.runIf(process.platform === 'linux' || process.platform === 'darwin')('takes the desktop supervisor’s marker for the sidecar it reaped', async () => {
    const reaped = 999_999;
    const supervised = (marker: number, supervisor: number) =>
      takeRestartPredecessor({ CEZ_RESTARTED_FROM: String(marker), CEZ_SUPERVISOR_PID: String(supervisor) }, 4242);
    await expect(supervised(reaped, 4242)).resolves.toEqual({ pid: reaped, start: '' });
    // A live pid is not the reaped sidecar, and a supervisor that is not our parent proves nothing.
    await expect(supervised(process.pid, 4242)).resolves.toBeUndefined();
    await expect(supervised(reaped, 4343)).resolves.toBeUndefined();
  });

  it('clears a marker naming a process other than the parent without trusting it', async () => {
    const env = { CEZ_RESTARTED_FROM: String(process.pid) };
    await expect(takeRestartPredecessor(env)).resolves.toBeUndefined();
    expect(env.CEZ_RESTARTED_FROM).toBeUndefined();
  });
});

describe('reapTaskProcesses', () => {
  const tags = { homeId: ownHomeId(), instancePid: process.pid };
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

  it('signals an orphaned legacy agent’s child even before it is reparented', async () => {
    const sent: string[] = [];
    const root = { pid: 20, ppid: 1, taskId: 'a', command: 'agent' };
    const child = { pid: 21, ppid: 20, taskId: 'a', command: 'dev server' };
    let listed = 0;
    await reapTaskProcesses({
      match: () => true,
      killGraceMs: 1,
      ownership: {
        predecessor: { pid: 500, start: 's1' },
        legacyTaskIds: new Set(['a']),
        starts: async () => new Map(),
      },
      list: async () => listed++ === 0 ? [root, child] : [{ ...child, ppid: 1 }],
      kill: (pid, sig) => void sent.push(`${pid}:${sig}`),
    });
    expect(sent).toEqual(['20:SIGTERM', '21:SIGTERM', '21:SIGKILL']);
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
    await primeInstanceTag();
    const ownTags = taskProcessTags();
    // `setsid` forks when it already leads a group, so the sleep's pid comes from the listing.
    const spawnSleep = (id: string): void =>
      spawn('setsid', ['sleep', '100000'], { env: { CEZ_TASK_ID: id, ...ownTags }, detached: true, stdio: 'ignore' }).unref();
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
