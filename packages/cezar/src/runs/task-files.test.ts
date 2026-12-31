import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareRestrictedCodexHome } from '../core/codex-restricted-home.ts';
import { deleteExpiredArchivedTasks } from './archived-cleanup.ts';
import { RunStore } from './store.ts';
import { attachmentLibraryPath, runImagesDir } from './task-files.ts';

// Recursive rmSync paths: artifact and dispatch trees are never deleted on the event loop.
const fsHooks = vi.hoisted(() => ({ syncRmTrees: [] as string[] }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    rmSync: (path: import('node:fs').PathLike, opts?: import('node:fs').RmOptions) => {
      if (opts?.recursive) fsHooks.syncRmTrees.push(String(path));
      fs.rmSync(path, opts);
    },
  };
});

// Spec 2026-11-19-worktree-disk-usage: a task's artifacts and dispatch tree go with the task, and
// the attachment library never does (BACKWARD_COMPATIBILITY.md §3: the user's own files).
describe('task files are cleaned up with the task', () => {
  let dataDir: string;
  const old = new Date(Date.now() - 2 * 60 * 60_000); // past the library grace window

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-taskfiles-'));
    fsHooks.syncRmTrees.length = 0;
  });
  const syncTreeDeletes = () => fsHooks.syncRmTrees.filter((path) => /[/\\](artifacts|dispatch)[/\\]/.test(path));
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  const file = (path: string, body: string) => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, body);
    utimesSync(path, old, old);
  };
  const aged = (dir: string) => utimesSync(dir, old, old);
  const library = (name: string) => join(attachmentLibraryPath(dataDir), name);
  const newRun = (store: RunStore, title: string) => store.createRun({ title, workflow: 'w', task: 't', steps: [] });

  it('deleting a task removes its artifacts and its dispatch tree, never a library file', async () => {
    const store = RunStore.open(dataDir);
    const a = newRun(store, 'a');
    const b = newRun(store, 'b');
    file(join(dataDir, 'artifacts', a.id, 'report.html'), '<p>a</p>');
    file(join(dataDir, 'dispatch', a.id, 'brief.md'), 'brief');
    file(join(runImagesDir(dataDir, a.id), 'pasted-1.pdf'), 'only-a');
    file(join(runImagesDir(dataDir, a.id), 'pasted-2.pdf'), 'shared');
    file(join(runImagesDir(dataDir, b.id), 'pasted-1.pdf'), 'shared');
    file(library('mine.pdf'), 'only-a');
    file(library('shared.pdf'), 'shared');
    file(library('unrelated.pdf'), 'someone else');

    expect(store.deleteRun(a.id)).toBe(true);

    // Artifacts are deleted in the background (#1702), so a slow disk never stalls the cockpit.
    await vi.waitFor(() => expect(existsSync(join(dataDir, 'artifacts', a.id))).toBe(false));
    await vi.waitFor(() => expect(existsSync(join(dataDir, 'dispatch', a.id))).toBe(false));
    expect(existsSync(library('mine.pdf'))).toBe(true);
    expect(existsSync(library('shared.pdf'))).toBe(true);
    expect(existsSync(library('unrelated.pdf'))).toBe(true);
  });

  it('keeps a dispatch tree while a member of it remains', async () => {
    const store = RunStore.open(dataDir);
    const root = newRun(store, 'root');
    const child = newRun(store, 'child');
    store.updateRun(root.id, { dispatch: { rootRunId: root.id } });
    store.updateRun(child.id, { dispatch: { rootRunId: root.id, parentRunId: root.id } });
    file(join(dataDir, 'dispatch', root.id, 'brief.md'), 'brief');

    store.deleteRun(root.id);
    expect(existsSync(join(dataDir, 'dispatch', root.id))).toBe(true);
    store.deleteRun(child.id);
    await vi.waitFor(() => expect(existsSync(join(dataDir, 'dispatch', root.id))).toBe(false));
    expect(syncTreeDeletes()).toEqual([]);
  });

  it('pruning past the run cap removes the pruned tasks\' files too', async () => {
    process.env.CEZ_RUNS_KEEP = '1';
    try {
      const store = RunStore.open(dataDir);
      const first = newRun(store, 'first');
      file(join(dataDir, 'artifacts', first.id, 'a.html'), 'x');
      store.updateRun(first.id, { status: 'done', createdAt: '2026-01-01T00:00:00.000Z' });
      store.updateRun(newRun(store, 'second').id, { status: 'done' });
      expect(store.getRun(first.id)).toBeUndefined();
      await vi.waitFor(() => expect(existsSync(join(dataDir, 'artifacts', first.id))).toBe(false));
    } finally {
      delete process.env.CEZ_RUNS_KEEP;
    }
  });

  it('the startup sweep removes leftovers of gone tasks and keeps everything a known task holds', async () => {
    const store = RunStore.open(dataDir);
    const live = newRun(store, 'live');
    store.updateRun(live.id, { status: 'running', dispatch: { rootRunId: 'root-of-live' } });
    file(join(dataDir, 'artifacts', live.id, 'a.html'), 'x');
    file(join(dataDir, 'artifacts', 'gone-run', 'a.html'), 'x');
    file(join(dataDir, 'dispatch', 'root-of-live', 'brief.md'), 'x');
    file(join(dataDir, 'dispatch', 'gone-root', 'brief.md'), 'x');
    file(join(runImagesDir(dataDir, live.id), 'pasted-1.pdf'), 'held');
    file(library('held.pdf'), 'held');
    file(library('orphan.pdf'), 'nobody');
    file(join(dataDir, 'artifacts', 'fresh-run', 'a.html'), 'x'); // too new: its run may be unsaved
    for (const dir of ['artifacts/gone-run', 'artifacts/' + live.id, 'dispatch/gone-root', 'dispatch/root-of-live']) {
      aged(join(dataDir, dir));
    }

    const swept = await store.sweepOrphanTaskFiles();

    expect(swept.artifacts).toEqual(['gone-run']);
    expect(swept.dispatch).toEqual(['gone-root']);
    expect(syncTreeDeletes()).toEqual([]);
    expect(existsSync(join(dataDir, 'artifacts', live.id))).toBe(true);
    expect(existsSync(join(dataDir, 'artifacts', 'fresh-run'))).toBe(true);
    expect(existsSync(join(dataDir, 'dispatch', 'root-of-live'))).toBe(true);
    expect(existsSync(library('held.pdf'))).toBe(true);
    expect(existsSync(library('orphan.pdf'))).toBe(true); // the user's file, whoever held it
  });

  it('the startup sweep removes nothing when the task index could not be loaded', async () => {
    writeFileSync(join(dataDir, 'runs.json'), '{ truncated');
    const store = RunStore.open(dataDir);
    expect(store.getIndexReadHealth().state).toBe('unavailable');
    file(join(dataDir, 'artifacts', 'some-run', 'a.html'), 'x');
    file(join(dataDir, 'dispatch', 'some-root', 'brief.md'), 'x');
    file(library('held.pdf'), 'held');
    for (const dir of ['artifacts/some-run', 'dispatch/some-root']) aged(join(dataDir, dir));

    expect(await store.sweepOrphanTaskFiles()).toEqual({ artifacts: [], dispatch: [] });
    expect(existsSync(join(dataDir, 'artifacts', 'some-run'))).toBe(true);
    expect(existsSync(join(dataDir, 'dispatch', 'some-root'))).toBe(true);
    expect(existsSync(library('held.pdf'))).toBe(true);
  });

  it('the startup sweep removes nothing behind an empty index', async () => {
    RunStore.open(dataDir);
    file(join(dataDir, 'artifacts', 'some-run', 'a.html'), 'x');
    aged(join(dataDir, 'artifacts', 'some-run'));
    expect(await RunStore.open(dataDir).sweepOrphanTaskFiles()).toEqual({ artifacts: [], dispatch: [] });
    expect(existsSync(join(dataDir, 'artifacts', 'some-run'))).toBe(true);
  });
});

describe.skipIf(process.platform === 'win32')('task deletion prunes restricted Codex homes', () => {
  const dirs: string[] = [];
  afterEach(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
  function fixture() {
    const project = mkdtempSync(join(tmpdir(), 'cez-codex-prune-')); dirs.push(project);
    vi.stubEnv('CEZ_HOME', join(project, 'home'));
    const dataDir = join(project, '.ai', 'cezar');
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 'test', workflow: 'w', task: 't', steps: [] });
    const cwd = join(dataDir, 'worktrees', run.id); mkdirSync(cwd, { recursive: true });
    const home = prepareRestrictedCodexHome({ cwd }, { CEZ_HOME: process.env.CEZ_HOME, CEZ_DRY_RUN: '1' });
    writeFileSync(join(home.path, 'rollout.jsonl'), 'native-history');
    store.updateRun(run.id, { status: 'done', worktreePath: cwd, worktreeReclaimedAt: new Date().toISOString() });
    rmSync(cwd, { recursive: true }); store.flush();
    return { project, dataDir, store, run, home };
  }
  it('keeps a reclaimed task at startup, then removes its home on permanent deletion', () => {
    const f = fixture();
    f.store.sweepOrphanTaskFiles();
    expect(readFileSync(join(f.home.path, 'rollout.jsonl'), 'utf8')).toBe('native-history');
    expect(f.store.deleteRun(f.run.id)).toBe(true);
    expect(existsSync(f.home.path)).toBe(false);
    f.store.flush();
  });
  it('startup removes orphan homes even when the worktree directory was already absent', () => {
    const f = fixture();
    // Simulate a previous version deleting the record while leaving its home behind.
    f.store.createRun({ title: 'retained', workflow: 'w', task: 't', steps: [] }); f.store.flush();
    const index = join(f.dataDir, 'runs.json');
    writeFileSync(index, JSON.stringify(JSON.parse(readFileSync(index, 'utf8')).filter((r: {id: string}) => r.id !== f.run.id)));
    const reopened = RunStore.open(f.dataDir);
    reopened.sweepOrphanTaskFiles();
    expect(existsSync(f.home.path)).toBe(false);
    reopened.flush();
  });
  it('index-cap pruning cleans the forgotten home through the same permanent-delete path', () => {
    const f = fixture();
    vi.stubEnv('CEZ_RUNS_KEEP', '1');
    f.store.updateRun(f.run.id, { createdAt: '2020-01-01T00:00:00Z' });
    const other = f.store.createRun({ title: 'newer', workflow: 'w', task: 't', steps: [] });
    f.store.updateRun(other.id, { status: 'done' });
    expect(f.store.getRun(f.run.id)).toBeUndefined();
    expect(existsSync(f.home.path)).toBe(false);
    f.store.flush();
  });
  it('a partially readable index cannot authorize startup home deletion', () => {
    const f = fixture();
    const index = join(f.dataDir, 'runs.json');
    writeFileSync(index, JSON.stringify([{ id: 'unreadable', future: true }]));
    const partial = RunStore.open(f.dataDir);
    partial.sweepOrphanTaskFiles();
    expect(existsSync(f.home.path)).toBe(true);
    partial.flush();
  });

  it('archived expiry removes native history even after the tree was reclaimed', async () => {
    const f = fixture();
    f.store.updateRun(f.run.id, { archived: true, archivedAt: '2020-01-01T00:00:00Z' });
    const result = await deleteExpiredArchivedTasks(f.project, f.store, 90, { isLive: () => false, now: Date.parse('2026-11-20T00:00:00Z') });
    expect(result.deleted).toEqual([f.run.id]);
    expect(existsSync(f.home.path)).toBe(false);
    f.store.flush();
  });

  it("permanent deletion does not sweep another process's unindexed reclaimed task", () => {
    const f = fixture();
    const cwd = join(f.dataDir, 'worktrees', 'foreign-task'); mkdirSync(cwd);
    const foreign = prepareRestrictedCodexHome({ cwd }, { CEZ_HOME: process.env.CEZ_HOME, CEZ_DRY_RUN: '1' });
    rmSync(cwd, { recursive: true });
    f.store.deleteRun(f.run.id);
    expect(existsSync(f.home.path)).toBe(false);
    expect(existsSync(foreign.path)).toBe(true);
    f.store.flush();
  });

});
