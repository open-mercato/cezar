import { describe, expect, it, vi } from 'vitest';
import type { RunRecord } from '../runs/store.ts';
import { surfaceUnmarkedWaitIn, wireUnmarkedWaits, type UnmarkedWaitsProject, type UnmarkedWaitsWiring } from './unmarked-waits-wiring.ts';

const tick = () => new Promise((resolve) => setImmediate(resolve));

function project(runs: Record<string, Partial<RunRecord>> = {}) {
  let probe: ((runId: string) => boolean) | undefined;
  const surface = vi.fn((_only?: string) => 1);
  const ctx: UnmarkedWaitsProject = {
    manager: {
      setFollowedProbe: (next) => { probe = next; },
      surfaceUnmarkedWaits: surface,
    },
    store: { getRun: (runId) => runs[runId] as RunRecord | undefined },
  };
  return { ctx, surface, probe: () => probe };
}

function wiring(overrides: Partial<UnmarkedWaitsWiring> = {}): UnmarkedWaitsWiring & { follows: ReturnType<typeof vi.fn> } {
  const follows = vi.fn((_projectId: string, _runId: string, _root?: string) => true);
  return { cardId: () => 'alpha', managersOn: () => true, trial: () => false, followsTask: follows, follows, ...overrides };
}

describe('wireUnmarkedWaits', () => {
  it('arms a probe that asks the engine with the card id and the dispatch root, and sweeps once attached', async () => {
    const { ctx, surface, probe } = project({ child: { dispatch: { rootRunId: 'root', parentRunId: 'root' } } as Partial<RunRecord> });
    const wired = wiring();
    const off = wireUnmarkedWaits(ctx, wired);
    expect(probe()?.('child')).toBe(true);
    expect(wired.follows).toHaveBeenCalledWith('alpha', 'child', 'root');
    await tick();
    expect(surface).toHaveBeenCalledTimes(1);
    off();
    expect(probe()).toBeUndefined();
  });

  it('follows nothing with managers off, and sweeps nothing then or in trial mode', async () => {
    const off1 = project();
    wireUnmarkedWaits(off1.ctx, wiring({ managersOn: () => false }));
    expect(off1.probe()?.('run')).toBe(false);
    await tick();
    expect(off1.surface).not.toHaveBeenCalled();

    const trial = project();
    wireUnmarkedWaits(trial.ctx, wiring({ trial: () => true }));
    await tick();
    expect(trial.surface).not.toHaveBeenCalled();
  });

  it('an undo before the sweep cancels it, and a stub run manager is tolerated', async () => {
    const { ctx, surface } = project();
    wireUnmarkedWaits(ctx, wiring())();
    await tick();
    expect(surface).not.toHaveBeenCalled();
    expect(() => wireUnmarkedWaits({ manager: {}, store: { getRun: () => undefined } }, wiring())()).not.toThrow();
  });
});

describe('surfaceUnmarkedWaitIn', () => {
  it('raises the card in a built project', () => {
    const { ctx, surface } = project();
    const load = vi.fn(async () => undefined);
    expect(surfaceUnmarkedWaitIn({ built: (id) => (id === 'alpha' ? ctx : undefined), load }, 'alpha', 'run')).toBe(true);
    expect(surface).toHaveBeenCalledWith('run');
    expect(load).not.toHaveBeenCalled();
    surface.mockReturnValueOnce(0);
    expect(surfaceUnmarkedWaitIn({ built: () => ctx, load }, 'alpha', 'run')).toBe(false);
  });

  it('loads a project nobody opened yet and lets the ordinary report through meanwhile', async () => {
    const load = vi.fn(async () => { throw new Error('gone'); });
    expect(surfaceUnmarkedWaitIn({ built: () => undefined, load }, 'beta', 'run')).toBe(false);
    expect(load).toHaveBeenCalledWith('beta');
    await tick();
  });
});
