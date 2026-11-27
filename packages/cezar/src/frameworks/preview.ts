import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';
import { mockupLaunchSchema, type FrameworkFile, type FrameworkStage, type MockupLaunch, type RunRecord } from '@open-mercato/cezar-contract';
import { resolveArtifacts } from './artifacts.ts';
import { renderCardRefs, resolveCardFields } from './compile.ts';
import { scrubbedEnv } from './state.ts';

/**
 * Live mockup previews (spec 2026-11-15-framework-board § Live mockup preview): a card's mockup
 * started on a click, at most one per cezar process, stopped by every exit the spec lists.
 */

export const PREVIEW_IDLE_MS = 30 * 60_000;
export const PREVIEW_START_TIMEOUT_MS = 60_000;
const KILL_GRACE_MS = 3_000;
const OUTPUT_CAP = 16_384;
const OUTPUT_LINES = 20;
export const PREVIEWS_FILE = 'previews.json';

export class PreviewError extends Error {
  constructor(readonly status: 409 | 422, message: string) {
    super(message);
    this.name = 'PreviewError';
  }
}

// ---- the launch file ------------------------------------------------------------------------

export type LaunchFile =
  | { state: 'ready'; launch: MockupLaunch; path: string }
  | { state: 'missing'; error: string }
  | { state: 'invalid'; error: string; path: string };

export function parseMockupLaunch(text: string): { ok: true; launch: MockupLaunch } | { ok: false; error: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `not JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
  const parsed = mockupLaunchSchema.safeParse(value);
  if (!parsed.success) return { ok: false, error: parsed.error.issues.map((i) => `${i.path.join('.') || 'file'}: ${i.message}`).join('; ') };
  return { ok: true, launch: parsed.data };
}

/** The stage whose launch file a card previews: its current stage, else the latest one before it. */
export function previewStage(fw: FrameworkFile, run: RunRecord): FrameworkStage | undefined {
  const declared = fw.stages.filter((s) => s.preview);
  if (!run.card || !declared.length) return undefined;
  const order = run.card.stageOrder.length ? run.card.stageOrder : fw.stages.map((s) => s.id);
  const at = order.indexOf(run.card.stage);
  const upTo = at < 0 ? order : order.slice(0, at + 1);
  for (const id of [...upTo].reverse()) {
    const s = declared.find((d) => d.id === id);
    if (s) return s;
  }
  return declared[0];
}

/** The card's launch file, resolved in its worktree. Never throws. */
export async function readLaunchFile(worktree: string, fw: FrameworkFile, run: RunRecord, stage: FrameworkStage): Promise<LaunchFile> {
  const glob = renderCardRefs(stage.preview ?? '', resolveCardFields(fw, run.card?.title ?? run.title, run.card?.fields));
  const { files } = await resolveArtifacts(worktree, [glob]);
  const path = files[0];
  if (!path) return { state: 'missing', error: `no launch file at ${glob} — this card's ${stage.name ?? stage.id} stage predates live previews` };
  const text = await readFile(join(worktree, path), 'utf8').catch(() => null);
  if (text === null) return { state: 'missing', error: `cannot read ${path}` };
  const parsed = parseMockupLaunch(text);
  return parsed.ok ? { state: 'ready', launch: parsed.launch, path } : { state: 'invalid', error: `${path} is invalid: ${parsed.error}`, path };
}

// ---- processes ------------------------------------------------------------------------------

export interface PreviewDeps {
  spawn?: (command: string, opts: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcess;
  freePort?: () => Promise<number>;
  /** Resolves true once something answers on 127.0.0.1:port. */
  probe?: (port: number) => Promise<boolean>;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  idleMs?: number;
  startTimeoutMs?: number;
  source?: NodeJS.ProcessEnv;
}

/** What `start` needs to know about a card's store: its run updates are the stage/settle exits. */
export interface PreviewRunSource {
  on(event: 'run', fn: (run: RunRecord) => void): unknown;
  on(event: 'deleted', fn: (id: string) => void): unknown;
  off(event: 'run', fn: (run: RunRecord) => void): unknown;
  off(event: 'deleted', fn: (id: string) => void): unknown;
}

export interface StartPreview {
  /** Which project the card is in (its data dir is unique per project). */
  project: string;
  runId: string;
  dataDir: string;
  cwd: string;
  /** The card's stage when opened; leaving it stops the preview. */
  stage: string;
  launch: MockupLaunch;
  store: PreviewRunSource;
}

export interface PreviewStatus {
  running: boolean;
  url?: string;
  command?: string;
  output?: string;
}

interface Live {
  project: string;
  runId: string;
  dataDir: string;
  command: string;
  url: string;
  children: ChildProcess[];
  output: string;
  ready: Promise<{ url: string }>;
  idle: unknown;
  stopping: boolean;
  unsubscribe: () => void;
}

const SETTLED = new Set(['review', 'done', 'failed', 'cancelled']);
const key = (project: string, runId: string) => `${project}\u0000${runId}`;

function defaultSpawn(command: string, opts: { cwd: string; env: NodeJS.ProcessEnv }): ChildProcess {
  // Own process group, so a stop reaches the dev server's children too (terminal/sessions.ts).
  return nodeSpawn(command, { cwd: opts.cwd, env: opts.env, shell: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
}

function defaultFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error('no free port'))));
    });
  });
}

function defaultProbe(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1_000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

function signalGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid) return;
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // No group (already gone) — try the process itself.
    }
  }
  try {
    process.kill(pid, signal);
  } catch {
    // Already gone.
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const tail = (text: string) => text.split('\n').filter((l) => l.trim()).slice(-OUTPUT_LINES).join('\n');

interface PreviewsRecord {
  owner: number;
  previews: { project: string; runId: string; pids: number[]; startedAt: string }[];
}

function writeRecord(dataDir: string, record: PreviewsRecord | null): void {
  const path = join(dataDir, PREVIEWS_FILE);
  try {
    if (!record) return rmSync(path, { force: true });
    writeFileSync(`${path}.tmp`, JSON.stringify(record));
    renameSync(`${path}.tmp`, path);
  } catch {
    // A read-only data dir loses only the boot reap.
  }
}

/** Boot: kill what a previous cezar left running (its pids in `previews.json`), unless that cezar still lives. */
export function reapPreviews(dataDir: string): number {
  const path = join(dataDir, PREVIEWS_FILE);
  let record: PreviewsRecord;
  try {
    record = JSON.parse(readFileSync(path, 'utf8')) as PreviewsRecord;
  } catch {
    return 0;
  }
  if (typeof record?.owner === 'number' && record.owner !== process.pid && alive(record.owner)) return 0;
  let killed = 0;
  for (const p of Array.isArray(record?.previews) ? record.previews : []) {
    for (const pid of Array.isArray(p.pids) ? p.pids : []) {
      if (typeof pid !== 'number' || pid <= 1 || !alive(pid)) continue;
      signalGroup(pid, 'SIGKILL');
      killed++;
    }
  }
  writeRecord(dataDir, null);
  return killed;
}

export class MockupPreviews {
  private live: Live | undefined;
  /** Starts run one after another, so two quick clicks never spawn twice. */
  private lock: Promise<unknown> = Promise.resolve();
  /** The last preview that exited on its own, so its card can show why. */
  private exited: { key: string; output: string } | undefined;
  private readonly spawn: NonNullable<PreviewDeps['spawn']>;
  private readonly freePort: NonNullable<PreviewDeps['freePort']>;
  private readonly probe: NonNullable<PreviewDeps['probe']>;
  private readonly setTimer: NonNullable<PreviewDeps['setTimer']>;
  private readonly clearTimer: NonNullable<PreviewDeps['clearTimer']>;
  private readonly idleMs: number;
  private readonly startTimeoutMs: number;
  private readonly onExit = () => this.killNow('SIGTERM');

  constructor(private readonly deps: PreviewDeps = {}) {
    this.spawn = deps.spawn ?? defaultSpawn;
    this.freePort = deps.freePort ?? defaultFreePort;
    this.probe = deps.probe ?? defaultProbe;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms).unref());
    this.clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout));
    this.idleMs = deps.idleMs ?? PREVIEW_IDLE_MS;
    this.startTimeoutMs = deps.startTimeoutMs ?? PREVIEW_START_TIMEOUT_MS;
  }

  status(project: string, runId: string): PreviewStatus {
    const k = key(project, runId);
    const live = this.live;
    if (live && key(live.project, live.runId) === k && !live.stopping) return { running: true, url: live.url, command: live.command };
    return this.exited?.key === k ? { running: false, output: this.exited.output } : { running: false };
  }

  /** Starts (or reuses) the card's preview; resolves once its port answers. Throws `PreviewError`. */
  async start(req: StartPreview): Promise<{ url: string }> {
    const begun = this.lock.then(() => this.begin(req));
    this.lock = begun.catch(() => undefined);
    return (await begun).ready;
  }

  private async begin(req: StartPreview): Promise<{ ready: Promise<{ url: string }> }> {
    const k = key(req.project, req.runId);
    if (this.live && key(this.live.project, this.live.runId) === k && !this.live.stopping) {
      this.armIdle(this.live);
      return { ready: this.live.ready };
    }
    if (this.live) await this.stop(this.live.project, this.live.runId);
    if (this.exited?.key === k) this.exited = undefined;

    const port = await this.freePort();
    const env: NodeJS.ProcessEnv = { ...scrubbedEnv(this.deps.source ?? process.env), HOST: '127.0.0.1' };
    const main = this.spawn(req.launch.command, { cwd: req.cwd, env: { ...env, PORT: String(port) } });
    const sidecarEnv = { ...env };
    delete sidecarEnv.PORT;
    const sidecars = (req.launch.sidecars ?? []).map((command) => this.spawn(command, { cwd: req.cwd, env: sidecarEnv }));
    const live: Live = {
      project: req.project,
      runId: req.runId,
      dataDir: req.dataDir,
      command: req.launch.command,
      url: `http://127.0.0.1:${port}${req.launch.path ?? '/'}`,
      children: [main, ...sidecars],
      output: '',
      ready: Promise.resolve({ url: '' }),
      idle: undefined,
      stopping: false,
      unsubscribe: () => {},
    };
    this.live = live;
    for (const child of live.children) {
      const append = (chunk: Buffer | string) => {
        live.output = (live.output + String(chunk)).slice(-OUTPUT_CAP);
      };
      child.stdout?.on('data', append);
      child.stderr?.on('data', append);
      child.on('error', (err) => append(`\n${err.message}\n`));
    }
    let mainExited = false;
    main.once('exit', (code, signal) => {
      mainExited = true;
      if (this.live !== live || live.stopping) return;
      live.output += `\n[exited ${signal ?? `with code ${code}`}]`;
      this.exited = { key: k, output: tail(live.output) };
      void this.stop(req.project, req.runId);
    });
    writeRecord(req.dataDir, {
      owner: process.pid,
      previews: [{ project: req.project, runId: req.runId, pids: live.children.map((c) => c.pid).filter((p): p is number => typeof p === 'number'), startedAt: new Date().toISOString() }],
    });
    process.on('exit', this.onExit);
    live.unsubscribe = this.watch(req, live);
    this.armIdle(live);

    live.ready = (async () => {
      const deadline = Date.now() + this.startTimeoutMs;
      while (Date.now() < deadline) {
        if (mainExited || this.live !== live || live.stopping) break;
        if (await this.probe(port)) return { url: live.url };
        await new Promise((r) => setTimeout(r, 200));
      }
      const why = mainExited ? 'the mockup exited before it answered' : this.live !== live ? 'the preview was stopped' : `nothing answered on port ${port} within ${Math.round(this.startTimeoutMs / 1000)} s`;
      const output = tail(live.output);
      if (this.live === live) await this.stop(req.project, req.runId);
      throw new PreviewError(422, `${why}${output ? `:\n${output}` : ''}`);
    })();
    live.ready.catch(() => undefined); // the caller gets it; never an unhandled rejection
    return { ready: live.ready };
  }

  /** Stops the card's preview, children first SIGTERM then SIGKILL. False when it was not running. */
  async stop(project: string, runId: string): Promise<boolean> {
    const live = this.live;
    if (!live || key(live.project, live.runId) !== key(project, runId)) return false;
    this.live = undefined;
    live.stopping = true;
    this.release(live);
    await Promise.all(live.children.map((child) => this.terminate(child)));
    return true;
  }

  /** A removed project takes its preview with it. */
  async stopProject(project: string): Promise<void> {
    if (this.live?.project === project) await this.stop(project, this.live.runId);
  }

  /** Server shutdown: signal now, without waiting. */
  dispose(): void {
    this.killNow('SIGTERM');
  }

  private killNow(signal: NodeJS.Signals): void {
    const live = this.live;
    if (!live) return;
    this.live = undefined;
    live.stopping = true;
    this.release(live);
    for (const child of live.children) signalGroup(child.pid, signal);
  }

  private release(live: Live): void {
    if (live.idle !== undefined) this.clearTimer(live.idle);
    live.unsubscribe();
    process.off('exit', this.onExit);
    writeRecord(live.dataDir, null);
  }

  private terminate(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) {
      signalGroup(child.pid, 'SIGTERM'); // its group may outlive the shell
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const kill = setTimeout(() => signalGroup(child.pid, 'SIGKILL'), KILL_GRACE_MS);
      const give = setTimeout(resolve, KILL_GRACE_MS + 1_000);
      child.once('exit', () => {
        clearTimeout(kill);
        clearTimeout(give);
        signalGroup(child.pid, 'SIGTERM');
        resolve();
      });
      signalGroup(child.pid, 'SIGTERM');
    });
  }

  private armIdle(live: Live): void {
    if (live.idle !== undefined) this.clearTimer(live.idle);
    live.idle = this.setTimer(() => {
      if (this.live === live) void this.stop(live.project, live.runId);
    }, this.idleMs);
  }

  /** The card leaving its stage, settling, archived or deleted stops its preview. */
  private watch(req: StartPreview, live: Live): () => void {
    const onRun = (run: RunRecord) => {
      if (run.id !== req.runId || this.live !== live) return;
      if (!run.card || run.archived || SETTLED.has(run.status) || run.card.stage !== req.stage) void this.stop(req.project, req.runId);
    };
    const onDeleted = (id: string) => {
      if (id === req.runId && this.live === live) void this.stop(req.project, req.runId);
    };
    req.store.on('run', onRun);
    req.store.on('deleted', onDeleted);
    return () => {
      req.store.off('run', onRun);
      req.store.off('deleted', onDeleted);
    };
  }
}
