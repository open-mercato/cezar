import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunRecord } from '@open-mercato/cezar-contract';
import { listBuiltinFrameworks } from './load.ts';
import { MockupPreviews, PREVIEWS_FILE, PreviewError, parseMockupLaunch, previewStage, readLaunchFile, reapPreviews, type StartPreview } from './preview.ts';

/** Spec 2026-11-15-framework-board § Live mockup preview. */

const NODE = JSON.stringify(process.execPath);
/** A tiny mockup: answers its env on $PORT/$HOST. */
const MOCKUP = `${NODE} -e "require('http').createServer((q,s)=>s.end(JSON.stringify({port:process.env.PORT,host:process.env.HOST,approval:process.env.SDD_NONINTERACTIVE_APPROVAL||null}))).listen(+process.env.PORT,process.env.HOST)"`;
const SLEEPER = `${NODE} -e "setInterval(()=>{},1000)"`;

const sdd = listBuiltinFrameworks().find((f) => f.id === 'open-mercato-sdd')!.framework!;

function cardRun(stage: string, extra: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'run-1',
    title: 'Demo',
    status: 'waiting',
    archived: false,
    card: { framework: sdd.id, frameworkHash: 'h', title: 'Demo', stage, stages: {}, stageOrder: sdd.stages.map((s) => s.id), fields: { slug: 'demo', ui: true } },
    ...extra,
  } as unknown as RunRecord;
}

const answers = async (url: string): Promise<boolean> => {
  try {
    await fetch(url, { signal: AbortSignal.timeout(1_000) });
    return true;
  } catch {
    return false;
  }
};

describe('the launch file', () => {
  it('parses a valid file and reports an invalid one', () => {
    expect(parseMockupLaunch('{"command":"npm run dev","path":"/backend/x","sidecars":["node review.mjs"]}')).toEqual({
      ok: true,
      launch: { command: 'npm run dev', path: '/backend/x', sidecars: ['node review.mjs'] },
    });
    expect(parseMockupLaunch('nope').ok).toBe(false);
    expect(parseMockupLaunch('{"command":""}').ok).toBe(false);
    expect(parseMockupLaunch('{"command":"x","path":"//evil.example"}').ok).toBe(false);
    expect(parseMockupLaunch('{"command":"x","path":"backend"}').ok).toBe(false);
  });

  it('resolves the stage glob in the worktree: ready, invalid, missing', async () => {
    const wt = mkdtempSync(join(tmpdir(), 'cez-preview-launch-'));
    try {
      const stage = previewStage(sdd, cardRun('mockup'))!;
      expect(stage.id).toBe('mockup');
      expect((await readLaunchFile(wt, sdd, cardRun('mockup'), stage)).state).toBe('missing');
      const dir = join(wt, '.ai/specs/2026-11-27-demo/mockup');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'preview.json'), '{"cmd":"x"}');
      const invalid = await readLaunchFile(wt, sdd, cardRun('mockup'), stage);
      expect(invalid).toMatchObject({ state: 'invalid', path: '.ai/specs/2026-11-27-demo/mockup/preview.json' });
      writeFileSync(join(dir, 'preview.json'), '{"command":"npm run dev"}');
      expect(await readLaunchFile(wt, sdd, cardRun('mockup'), stage)).toEqual({
        state: 'ready',
        launch: { command: 'npm run dev' },
        path: '.ai/specs/2026-11-27-demo/mockup/preview.json',
      });
    } finally {
      rmSync(wt, { recursive: true, force: true });
    }
  });

  it('a later stage previews the latest declaring stage before it; a stage-less framework has none', () => {
    expect(previewStage(sdd, cardRun('implement'))?.id).toBe('mockup');
    const generic = listBuiltinFrameworks().find((f) => f.id === 'generic')!.framework!;
    expect(previewStage(generic, cardRun('plan'))).toBeUndefined();
  });
});

describe('MockupPreviews', () => {
  let dataDir: string;
  let store: EventEmitter;
  let previews: MockupPreviews;
  let idle: (() => void) | undefined;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-preview-'));
    store = new EventEmitter();
    idle = undefined;
    previews = new MockupPreviews({
      source: { ...process.env, SDD_NONINTERACTIVE_APPROVAL: '1' },
      setTimer: (fn) => {
        idle = fn;
        return fn;
      },
      clearTimer: () => {},
      startTimeoutMs: 15_000,
    });
  });
  afterEach(async () => {
    previews.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const req = (runId = 'run-1', command = MOCKUP, extra: Partial<StartPreview> = {}): StartPreview => ({
    project: dataDir,
    runId,
    dataDir,
    cwd: dataDir,
    stage: 'mockup',
    launch: { command, path: '/app' },
    store: store as unknown as StartPreview['store'],
    ...extra,
  });

  it('answers the url once the port answers, with PORT/HOST set and the env scrubbed; a second start reuses it', async () => {
    const { url } = await previews.start(req());
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/app$/);
    const body = (await (await fetch(url)).json()) as { port: string; host: string; approval: string | null };
    expect(body).toEqual({ port: new URL(url).port, host: '127.0.0.1', approval: null });
    expect(await previews.start(req())).toEqual({ url });
    expect(previews.status(dataDir, 'run-1')).toEqual({ running: true, url, command: MOCKUP });
    const record = JSON.parse(readFileSync(join(dataDir, PREVIEWS_FILE), 'utf8')) as { owner: number; previews: { pids: number[] }[] };
    expect(record.owner).toBe(process.pid);
    expect(record.previews[0]!.pids.length).toBe(1);
  }, 30_000);

  it('two quick starts for one card spawn it once', async () => {
    let spawned = 0;
    previews.dispose();
    previews = new MockupPreviews({
      spawn: (command, opts) => {
        spawned++;
        return spawn(command, { ...opts, shell: true, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      },
    });
    const [a, b] = await Promise.all([previews.start(req()), previews.start(req())]);
    expect(a).toEqual(b);
    expect(spawned).toBe(1);
  }, 30_000);

  it('runs one at a time: starting B stops A', async () => {
    const a = await previews.start(req('run-a'));
    const b = await previews.start(req('run-b'));
    expect(previews.status(dataDir, 'run-a').running).toBe(false);
    expect(await answers(a.url)).toBe(false);
    expect(await answers(b.url)).toBe(true);
  }, 30_000);

  it('the Stop button stops it and clears the record', async () => {
    const { url } = await previews.start(req());
    expect(await previews.stop(dataDir, 'run-1')).toBe(true);
    expect(await answers(url)).toBe(false);
    expect(existsSync(join(dataDir, PREVIEWS_FILE))).toBe(false);
    expect(await previews.stop(dataDir, 'run-1')).toBe(false);
  }, 30_000);

  it.each([
    ['leaving the stage', { stage: 'implement', status: 'running', archived: false }],
    ['settling', { stage: 'mockup', status: 'review', archived: false }],
    ['being archived', { stage: 'mockup', status: 'waiting', archived: true }],
  ])('the card %s stops it', async (_name, change) => {
    const { url } = await previews.start(req());
    store.emit('run', cardRun('mockup', { id: 'other' } as Partial<RunRecord>));
    expect(previews.status(dataDir, 'run-1').running).toBe(true);
    const run = cardRun(change.stage, { status: change.status, archived: change.archived } as Partial<RunRecord>);
    store.emit('run', run);
    expect(previews.status(dataDir, 'run-1').running).toBe(false);
    await expect.poll(() => answers(url), { timeout: 5_000 }).toBe(false);
    expect(store.listenerCount('run')).toBe(0);
  }, 30_000);

  it('the card being deleted stops it', async () => {
    await previews.start(req());
    store.emit('deleted', 'run-1');
    expect(previews.status(dataDir, 'run-1').running).toBe(false);
  }, 30_000);

  it('stops after the idle timeout, and a POST re-arms the clock', async () => {
    const { url } = await previews.start(req());
    const first = idle;
    await previews.start(req());
    expect(idle).not.toBe(first);
    idle!();
    expect(previews.status(dataDir, 'run-1').running).toBe(false);
    await expect.poll(() => answers(url), { timeout: 5_000 }).toBe(false);
  }, 30_000);

  it('dispose signals every child', async () => {
    const { url } = await previews.start(req('run-1', MOCKUP, { launch: { command: MOCKUP, sidecars: [SLEEPER] } }));
    previews.dispose();
    expect(previews.status(dataDir, 'run-1').running).toBe(false);
    await expect.poll(() => answers(url), { timeout: 5_000 }).toBe(false);
  }, 30_000);

  it('a mockup that exits before answering fails the start with its output', async () => {
    const start = previews.start(req('run-1', `${NODE} -e "console.error('boom: no deps');process.exit(3)"`));
    await expect(start).rejects.toBeInstanceOf(PreviewError);
    await expect(start).rejects.toThrow(/exited before it answered[\s\S]*boom: no deps/);
    expect(previews.status(dataDir, 'run-1')).toMatchObject({ running: false, output: expect.stringContaining('boom') });
  }, 30_000);

  it('a child that exits on its own clears the record and keeps its last lines', async () => {
    const script = `require('http').createServer((q,s)=>{s.end('ok');console.log('bye');setTimeout(()=>process.exit(0),50)}).listen(+process.env.PORT,process.env.HOST)`;
    const { url } = await previews.start(req('run-1', `${NODE} -e "${script}"`));
    await fetch(url).catch(() => undefined);
    await expect.poll(() => previews.status(dataDir, 'run-1').running, { timeout: 5_000 }).toBe(false);
    expect(previews.status(dataDir, 'run-1').output).toContain('bye');
    expect(existsSync(join(dataDir, PREVIEWS_FILE))).toBe(false);
  }, 30_000);
});

describe('the boot reap', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-preview-reap-'));
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  const orphan = () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore' });
    child.unref();
    return child;
  };
  const deadPid = async () => {
    const child = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' });
    await new Promise((r) => child.once('exit', r));
    return child.pid!;
  };
  const isAlive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  it('kills what a dead cezar left running and removes the record', async () => {
    const child = orphan();
    writeFileSync(join(dataDir, PREVIEWS_FILE), JSON.stringify({ owner: await deadPid(), previews: [{ project: dataDir, runId: 'r', pids: [child.pid], startedAt: '' }] }));
    expect(reapPreviews(dataDir)).toBe(1);
    await expect.poll(() => isAlive(child.pid!), { timeout: 5_000 }).toBe(false);
    expect(existsSync(join(dataDir, PREVIEWS_FILE))).toBe(false);
  });

  it('leaves a live cezar’s preview alone; a missing or corrupt file is nothing to do', async () => {
    const child = orphan();
    try {
      writeFileSync(join(dataDir, PREVIEWS_FILE), JSON.stringify({ owner: process.ppid, previews: [{ pids: [child.pid] }] }));
      expect(reapPreviews(dataDir)).toBe(0);
      expect(isAlive(child.pid!)).toBe(true);
      writeFileSync(join(dataDir, PREVIEWS_FILE), '{');
      expect(reapPreviews(dataDir)).toBe(0);
      rmSync(join(dataDir, PREVIEWS_FILE));
      expect(reapPreviews(dataDir)).toBe(0);
    } finally {
      process.kill(-child.pid!, 'SIGKILL');
    }
  });
});
