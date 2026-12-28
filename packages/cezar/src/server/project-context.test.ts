import { RunManager } from '../workflows/run.ts';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutomationStore } from '../automations/store.ts';
import { emitUsageForTest } from '../core/process-usage.ts';
import { setRestartHandoff } from '../core/task-processes.ts';
import { ProjectContextError, ProjectContexts, type ProjectContextSource } from './project-context.ts';

/**
 * Lazy per-project context map (spec 2026-07-20-multi-project-workspace,
 * step 2.1): nothing instantiated until first access, one instance per id,
 * missing roots never built, and a disposed context's manager stops
 * receiving usage-sampler ticks. The registry is injected as a plain
 * `listProjects` resolver so nothing here touches `~/.cezar`.
 */
describe('ProjectContexts', () => {
  let rootA: string;
  let rootB: string;

  beforeEach(() => {
    rootA = mkdtempSync(join(tmpdir(), 'cez-ctx-a-'));
    rootB = mkdtempSync(join(tmpdir(), 'cez-ctx-b-'));
  });

  afterEach(() => {
    rmSync(rootA, { recursive: true, force: true });
    rmSync(rootB, { recursive: true, force: true });
  });

  function makeContexts(projects: ProjectContextSource[]): ProjectContexts {
    return new ProjectContexts({ listProjects: async () => projects });
  }

  it('shutdown waits for opened and still-building projects, then prevents new contexts', async () => {
    let releaseRegistry!: () => void;
    let delayRegistry = false;
    const contexts = new ProjectContexts({listProjects: async () => {
      if (delayRegistry) await new Promise<void>(resolve => { releaseRegistry = resolve; });
      return [{id: 'a', root: rootA, status: 'not-git'}, {id: 'b', root: rootB, status: 'not-git'}];
    }});
    const first = await contexts.context('a');
    let finishDrain!: () => void;
    const drain = vi.spyOn(first.manager.lifecycle, 'shutdown').mockImplementation(() => new Promise<void>(resolve => { finishDrain = resolve; }));
    const dispose = vi.spyOn(first.manager, 'dispose');
    delayRegistry = true;
    const building = contexts.context('b');
    const stopping = contexts.shutdownAll();
    expect(contexts.shutdownAll()).toBe(stopping);
    expect(drain).toHaveBeenCalledOnce();
    expect(dispose).not.toHaveBeenCalled();
    await expect(contexts.context('a')).rejects.toThrow('shutting down');
    releaseRegistry();
    const second = await building;
    const secondDrain = vi.spyOn(second.manager.lifecycle, 'shutdown');
    finishDrain();
    await stopping;
    expect(secondDrain).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
    expect(contexts.ids()).toEqual([]);
  });

  it('awaits asynchronous extension cleanup before shutdown completes', async () => {
    const contexts = makeContexts([{ id: 'a', root: rootA, status: 'not-git' }]);
    let release!: () => void;
    const cleanup = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
    contexts.onBeforeRecover(async () => cleanup);
    await contexts.context('a');
    let finished = false;
    const stopping = contexts.shutdownAll().then(() => { finished = true; });
    await vi.waitFor(() => expect(cleanup).toHaveBeenCalledOnce());
    expect(finished).toBe(false);
    release();
    await stopping;
    expect(finished).toBe(true);
  });

  it('builds lazily: nothing on construction, first access builds, second returns the same instance', async () => {
    const contexts = makeContexts([
      { id: 'a', root: rootA, status: 'not-git' },
      { id: 'b', root: rootB, status: 'not-git' },
    ]);

    // Construction instantiated nothing — no store dir, no launch-key.
    expect(existsSync(join(rootA, '.ai/cezar'))).toBe(false);
    expect(existsSync(join(rootB, '.ai/cezar'))).toBe(false);
    expect(contexts.ids()).toEqual([]);

    const first = await contexts.context('a');
    expect(first.id).toBe('a');
    expect(first.dataDir).toBe(join(rootA, '.ai/cezar'));
    expect(first.launchKey).not.toBe('');
    expect(existsSync(join(rootA, '.ai/cezar', 'launch-key'))).toBe(true);
    // Only the accessed project was built.
    expect(existsSync(join(rootB, '.ai/cezar'))).toBe(false);
    expect(contexts.ids()).toEqual(['a']);

    const second = await contexts.context('a');
    expect(second).toBe(first);
  });

  it('dedupes concurrent builds of the same project into one instance', async () => {
    const contexts = makeContexts([{ id: 'a', root: rootA, status: 'not-git' }]);
    const [one, two] = await Promise.all([contexts.context('a'), contexts.context('a')]);
    expect(one).toBe(two);
  });

  it('uses the injected coordinator-owned automation store', async () => {
    const automationStore = AutomationStore.open(join(rootA, '.ai/cezar'));
    const resolveAutomationStore = vi.fn(() => automationStore);
    const contexts = new ProjectContexts({
      listProjects: async () => [{ id: 'a', root: rootA, status: 'not-git' }],
      automationStore: resolveAutomationStore,
    });
    const context = await contexts.context('a');
    expect(context.automationStore).toBe(automationStore);
    expect(resolveAutomationStore).toHaveBeenCalledWith('a', rootA);
    contexts.disposeAll();
  });

  it('settles a fan-out item receipt against the runs of a project that is not open yet', async () => {
    // b's task for the item exists on disk only; b's context is never built here (spec 2026-12-16 § 5).
    mkdirSync(join(rootB, '.ai/cezar'), { recursive: true });
    writeFileSync(join(rootB, '.ai/cezar/runs.json'), JSON.stringify([{
      id: 'b-run', title: 'Self-review', task: 'Review', workflow: 'quick-task', status: 'done', steps: [], tokensUsed: 0,
      createdAt: '2026-12-01T10:00:00.000Z', automationTrigger: { automationId: 'one', automationRevision: 1, receiptId: 'in-b', occurrenceAt: '2026-12-01T10:00:00.000Z', trigger: 'schedule' },
    }]));
    const automationStore = AutomationStore.open(join(rootA, '.ai/cezar'));
    automationStore.appendReceipt({ receiptId: 'in-b', receiptKey: 'one:item:b:k1', eventId: 'item:b:k1', automationId: 'one', revision: 1, status: 'reserved', observedAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z' });
    const contexts = makeContexts([{ id: 'a', root: rootA, status: 'not-git' }, { id: 'b', root: rootB, status: 'not-git' }]);
    const context = await contexts.context('a');
    expect(contexts.peek('b')).toBeUndefined();
    expect(context.automationStore.receiptFor('one', 'item:b:k1')).toMatchObject({ status: 'launched', runId: 'b-run' });
    contexts.disposeAll();
  });

  it('never instantiates a missing-root project (even when the directory happens to exist)', async () => {
    const contexts = makeContexts([{ id: 'gone', root: rootA, status: 'missing' }]);
    await expect(contexts.context('gone')).rejects.toMatchObject({
      name: 'ProjectContextError',
      reason: 'missing-root',
      projectId: 'gone',
    });
    // Not built, and nothing written under the root.
    expect(contexts.peek('gone')).toBeUndefined();
    expect(existsSync(join(rootA, '.ai/cezar'))).toBe(false);
  });

  it('dispose does not recreate a project folder deleted on disk (#2531)', async () => {
    const contexts = makeContexts([{ id: 'a', root: rootA, status: 'not-git' }]);
    await contexts.context('a');
    rmSync(rootA, { recursive: true, force: true });
    contexts.dispose('a');
    expect(existsSync(rootA)).toBe(false);
  });

  it('throws unknown-project for an id the registry does not hold', async () => {
    const contexts = makeContexts([{ id: 'a', root: rootA, status: 'not-git' }]);
    await expect(contexts.context('nope')).rejects.toMatchObject({
      name: 'ProjectContextError',
      reason: 'unknown-project',
      projectId: 'nope',
    });
    expect(contexts.ids()).toEqual([]);
  });

  it('exposes the failure as a typed error instance', async () => {
    const contexts = makeContexts([]);
    const err = await contexts.context('x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectContextError);
  });

  it('dispose(): the manager receives no further usage ticks and the index is flushed', async () => {
    const contexts = makeContexts([{ id: 'a', root: rootA, status: 'not-git' }]);
    const ctx = await contexts.context('a');
    // The constructor's onUsage listener calls `this.enforceMemoryLimit` —
    // spy on the instance and drive the fan-out directly, the way the shared
    // `ps` sampler would. An empty snapshot keeps the real method a sync no-op.
    const spy = vi.spyOn(
      ctx.manager as unknown as { enforceMemoryLimit: (s: Record<string, never>) => Promise<void> },
      'enforceMemoryLimit',
    );

    emitUsageForTest({});
    expect(spy).toHaveBeenCalledTimes(1);

    expect(contexts.dispose('a')).toBe(true);
    emitUsageForTest({});
    expect(spy).toHaveBeenCalledTimes(1); // unsubscribed — no further ticks
    // Store closed: the index landed on disk despite the debounced save.
    expect(existsSync(join(rootA, '.ai/cezar', 'runs.json'))).toBe(true);
    expect(ctx.store.listenerCount('event')).toBe(0);

    // Disposed id is gone from the map; the next access builds a fresh context.
    expect(contexts.peek('a')).toBeUndefined();
    const rebuilt = await contexts.context('a');
    expect(rebuilt).not.toBe(ctx);
    contexts.dispose('a');
  });

  it('onContextBuilt: fires once per build (not cached hits), unsubscribes cleanly, and a throwing listener never fails the build', async () => {
    const contexts = makeContexts([
      { id: 'a', root: rootA, status: 'not-git' },
      { id: 'b', root: rootB, status: 'not-git' },
    ]);
    const built: string[] = [];
    const off = contexts.onContextBuilt((ctx) => built.push(ctx.id));
    contexts.onContextBuilt(() => {
      throw new Error('subscriber boom');
    });

    await contexts.context('a');
    expect(built).toEqual(['a']); // the throwing listener didn't fail the build
    await contexts.context('a');
    expect(built).toEqual(['a']); // cached hit — no re-notify

    off();
    const b = await contexts.context('b');
    expect(b.id).toBe('b'); // built fine with only the throwing listener left
    expect(built).toEqual(['a']); // unsubscribed — not notified for b
    contexts.disposeAll();
  });

  // PR #2430: one server per project data dir.
  it('a project held by another server is never opened: no store, typed in-use error', async () => {
    const contexts = new ProjectContexts({
      listProjects: async () => [{ id: 'a', root: rootA, status: 'not-git' }],
      claimDataDir: async () => ({ kind: 'held', pid: 4242 }),
    });
    const error = await contexts.context('a').catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ProjectContextError);
    expect((error as ProjectContextError).reason).toBe('in-use');
    expect((error as Error).message).toBe(`project a is in use: another cezar (pid 4242) already serves this project's tasks`);
    expect(existsSync(join(rootA, '.ai/cezar', 'runs.json'))).toBe(false);
    expect(contexts.ids()).toEqual([]);
  });

  it('re-probes a held project at most every few seconds, then opens it once free', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      let held = true;
      const claim = vi.fn(async () => (held ? { kind: 'held' as const, pid: 4242 } : { kind: 'owned' as const, release: async () => {} }));
      const contexts = new ProjectContexts({ listProjects: async () => [{ id: 'a', root: rootA, status: 'not-git' }], claimDataDir: claim });
      await expect(contexts.context('a')).rejects.toThrow('in use');
      await expect(contexts.context('a')).rejects.toThrow('in use');
      expect(claim).toHaveBeenCalledOnce();

      held = false;
      vi.setSystemTime(Date.now() + 6_000);
      expect((await contexts.context('a')).id).toBe('a');
      expect(claim).toHaveBeenCalledTimes(2);
      contexts.disposeAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases the data-dir lock on dispose and when the build fails after the claim', async () => {
    const release = vi.fn(async () => {});
    const contexts = new ProjectContexts({
      listProjects: async () => [{ id: 'a', root: rootA, status: 'not-git' }, { id: 'b', root: rootB, status: 'not-git' }],
      claimDataDir: async () => ({ kind: 'owned', release }),
    });
    await contexts.context('a');
    expect(release).not.toHaveBeenCalled();
    contexts.dispose('a');
    expect(release).toHaveBeenCalledOnce();

    const recover = vi.spyOn(RunManager.prototype, 'recover').mockRejectedValueOnce(new Error('recovery blew up'));
    await expect(contexts.context('b')).rejects.toThrow('recovery blew up');
    recover.mockRestore();
    expect(release).toHaveBeenCalledTimes(2);
  });

  it('shutdownAll() waits for every data-dir lock release before it resolves', async () => {
    let released = false;
    let finish!: () => void;
    const release = vi.fn(() => new Promise<void>(resolve => { finish = () => { released = true; resolve(); }; }));
    const contexts = new ProjectContexts({
      listProjects: async () => [{ id: 'a', root: rootA, status: 'not-git' }],
      claimDataDir: async () => ({ kind: 'owned', release }),
    });
    await contexts.context('a');
    let settled = false;
    const stopping = contexts.shutdownAll().then(() => { settled = true; });
    await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    finish();
    await stopping;
    expect(released).toBe(true);
  });

  it('dispose() of a never-built project is a no-op returning false', () => {
    const contexts = makeContexts([{ id: 'a', root: rootA, status: 'not-git' }]);
    expect(contexts.dispose('a')).toBe(false);
  });

  it('disposeAll() tears down every built context', async () => {
    const contexts = makeContexts([
      { id: 'a', root: rootA, status: 'not-git' },
      { id: 'b', root: rootB, status: 'not-git' },
    ]);
    const a = await contexts.context('a');
    const b = await contexts.context('b');
    const spyA = vi.spyOn(
      a.manager as unknown as { enforceMemoryLimit: (s: Record<string, never>) => Promise<void> },
      'enforceMemoryLimit',
    );
    const spyB = vi.spyOn(
      b.manager as unknown as { enforceMemoryLimit: (s: Record<string, never>) => Promise<void> },
      'enforceMemoryLimit',
    );

    contexts.disposeAll();
    expect(contexts.ids()).toEqual([]);
    emitUsageForTest({});
    expect(spyA).not.toHaveBeenCalled();
    expect(spyB).not.toHaveBeenCalled();
  });
  it('awaits optional context preparation before manager recovery and announces readiness afterwards', async () => {
    const contexts = makeContexts([{ id: 'a', root: rootA, status: 'not-git' }]);
    const order: string[] = [];
    const off = contexts.onBeforeRecover(async () => { await Promise.resolve(); order.push('prepared'); });
    const recovered = vi.spyOn(RunManager.prototype, 'recover').mockImplementation(async () => { order.push('recover'); });
    contexts.onContextBuilt(() => { order.push('ready'); });
    try { await contexts.context('a'); expect(order).toEqual(['prepared', 'recover', 'ready']); }
    finally { off(); contexts.disposeAll(); recovered.mockRestore(); }
  });

  it('recovers every project with the process’s verified restart handoff, not only the boot one', async () => {
    const contexts = makeContexts([{ id: 'a', root: rootA, status: 'not-git' }]);
    const predecessor = { pid: 4242, start: '' };
    const recovered = vi.spyOn(RunManager.prototype, 'recover').mockImplementation(async () => {});
    setRestartHandoff(Promise.resolve(predecessor));
    try { await contexts.context('a'); expect(recovered).toHaveBeenCalledWith(predecessor); }
    finally { setRestartHandoff(Promise.resolve(undefined)); contexts.disposeAll(); recovered.mockRestore(); }
  });

});
