import { describe, expect, it, vi } from 'vitest';
import type { ScheduleAutomationDefinition } from '../automations/types.ts';
import type { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { fanOutHandles, type ItemProject } from './fan-out-handles.ts';

// The one helper both Run now/Retry (createApp) and the timer (startServer) build their fan-out handles from.
describe('fanOutHandles', () => {
  const project = (name: string): ItemProject => ({ root: `/synthetic/${name}`, manager: { name } as unknown as RunManager, store: { name } as unknown as RunStore });
  const projects: Record<string, ItemProject> = { web: project('web'), api: project('api') };
  const definition = { id: 'self-review', name: 'Self-review', timeZone: 'Europe/Warsaw' } as unknown as ScheduleAutomationDefinition;
  const occurrence = { at: '2026-12-01T04:00:00.000Z', trigger: 'schedule' as const };

  it('starts an item\'s task in the project that printed it, in the routine\'s zone', async () => {
    const launch = vi.fn(async () => ({ runId: 'run-1' }));
    const handles = fanOutHandles({ project: async (id) => projects[id], root: async (id) => projects[id]?.root, timeZone: () => 'UTC', dispatchEnabled: () => true, launch });
    await expect(handles.launchItem(definition, occurrence, 'receipt-1', 'api')).resolves.toEqual({ runId: 'run-1' });
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({
      root: '/synthetic/api', manager: projects.api!.manager, store: projects.api!.store, receiptId: 'receipt-1', projectName: 'api', timeZone: 'Europe/Warsaw', dispatchEnabled: true,
    }));
  });

  it('refuses an item in a project not available here', async () => {
    const launch = vi.fn(async () => ({ runId: 'never' }));
    const handles = fanOutHandles({ project: async () => undefined, root: async () => undefined, timeZone: () => 'UTC', dispatchEnabled: () => false, launch });
    await expect(handles.launchItem(definition, occurrence, 'receipt-1', 'gone')).rejects.toThrow('project gone is not available');
    expect(launch).not.toHaveBeenCalled();
  });

  it('reads an item task\'s status in the project that printed it', async () => {
    const store = { getRun: (id: string) => (id === 'run-1' ? { status: 'failed' } : undefined) } as unknown as RunStore;
    const handles = fanOutHandles({ project: async (id) => (id === 'api' ? { ...projects.api!, store } : undefined), root: async () => undefined, timeZone: () => 'UTC', dispatchEnabled: () => false });
    await expect(handles.itemRunStatus('api', 'run-1')).resolves.toBe('failed');
    await expect(handles.itemRunStatus('api', 'run-2')).resolves.toBeUndefined();
    await expect(handles.itemRunStatus('gone', 'run-1')).resolves.toBeUndefined();
  });

  it('places each script leg in its project\'s root and data dir, with that root\'s base ref', async () => {
    const baseRef = vi.fn(async (root: string) => `${root}#main`);
    const handles = fanOutHandles({ project: async (id) => projects[id], root: async (id) => projects[id]?.root, timeZone: () => 'UTC', dispatchEnabled: () => false, baseRef });
    const place = await handles.resolveProject('api');
    expect(place).toMatchObject({ root: '/synthetic/api', dataDir: '/synthetic/api/.ai/cezar' });
    await expect(place!.baseRef()).resolves.toBe('/synthetic/api#main');
    await expect(handles.resolveProject('gone')).resolves.toBeUndefined();
  });
});
