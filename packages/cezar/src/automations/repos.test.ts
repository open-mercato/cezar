import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CombineProject } from './combine.ts';
import { changeRoutineRepos, type RoutineReposDeps } from './repos.ts';
import { AutomationStore, itemEventId } from './store.ts';
import type { AutomationDefinition } from './types.ts';
import type { RunRecord } from '../runs/store.ts';

// A routine's repo list: one script checks every repo on it.
const dirs: string[] = [];
afterEach(async () => Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))));

async function workspace(runs: Record<string, RunRecord[]> = {}) {
  const projects: CombineProject[] = [];
  for (const projectId of ['web', 'api', 'docs']) {
    const dir = await mkdtemp(join(tmpdir(), `cezar-repos-${projectId}-`));
    dirs.push(dir);
    projects.push({ projectId, dataDir: dir, store: AutomationStore.open(dir), runs: () => runs[projectId] ?? [], repoUrl: async () => `https://example.test/acme/${projectId}` });
  }
  const store = (id: string) => projects.find((project) => project.projectId === id)!.store;
  const pause = (project: CombineProject, id: string) => { const current = project.store.get(id)!; project.store.update(id, current.revision, { ...current, enabled: false }); return true; };
  const changed: string[] = [];
  const unlinked: string[] = [];
  const deps: RoutineReposDeps = {
    inScope: (id) => id !== 'docs',
    project: async (id) => projects.find((project) => project.projectId === id),
    pause,
    resume: async (project, id) => { const current = project.store.get(id)!; project.store.update(id, current.revision, { ...current, enabled: true }); return true; },
    editable: ({ id: _id, revision: _revision, createdAt: _createdAt, updatedAt: _updatedAt, ...rest }: AutomationDefinition) => rest,
    changed: (project, id) => { changed.push(`${project.projectId}:${id}`); },
    unlink: (projectId, id) => { unlinked.push(`${projectId}:${id}`); },
  };
  return { projects, store, deps, changed, unlinked };
}

const scriptRoutine = (store: AutomationStore, id = 'review', extra: Partial<AutomationDefinition> = {}) => store.create({
  name: 'Review ready PRs', enabled: true, kind: 'schedule', schedule: { type: 'daily', hour: 9, minute: 0 },
  task: { prompt: 'Review {{item.url}}' }, prepare: { run: 'scripts/ready-prs.sh', output: 'json', fanOut: 'items' },
  ...extra,
} as never, id);

describe('changeRoutineRepos', () => {
  it('adds a repo: the script runs once for every repo, the new one starts from now, and the routine keeps running', async () => {
    const { store, deps } = await workspace();
    scriptRoutine(store('web'));
    const result = await changeRoutineRepos({ projectId: 'web', automationId: 'review', add: 'api' }, deps);
    expect(result).toEqual({ projects: ['web', 'api'] });
    const updated = store('web').get('review')!;
    expect(updated).toMatchObject({ enabled: true, projects: ['web', 'api'], prepare: { runsIn: 'once' } });
    expect(store('web').state('review')?.itemsBaseline).toEqual(['api']);
  });

  it('removes a repo: it leaves the list and its start-from-now mark, and the home repo cannot leave', async () => {
    const { store, deps } = await workspace();
    scriptRoutine(store('web'));
    await changeRoutineRepos({ projectId: 'web', automationId: 'review', add: 'api' }, deps);
    expect(await changeRoutineRepos({ projectId: 'web', automationId: 'review', remove: 'web' }, deps)).toMatchObject({ status: 400 });
    expect(await changeRoutineRepos({ projectId: 'web', automationId: 'review', remove: 'api' }, deps)).toEqual({ projects: ['web'] });
    expect(store('web').get('review')?.projects).toEqual(['web']);
    expect(store('web').state('review')?.itemsBaseline).toBeUndefined();
  });

  it('refuses a read-only repo, a repo already listed, and a routine whose script prints no items', async () => {
    const { store, deps } = await workspace();
    scriptRoutine(store('web'));
    scriptRoutine(store('web'), 'plain', { prepare: { run: 'scripts/check.sh' } } as never);
    expect(await changeRoutineRepos({ projectId: 'web', automationId: 'review', add: 'docs' }, deps)).toMatchObject({ status: 403, error: expect.stringContaining('read-only') });
    expect(await changeRoutineRepos({ projectId: 'web', automationId: 'review', add: 'web' }, deps)).toMatchObject({ status: 409 });
    expect(await changeRoutineRepos({ projectId: 'web', automationId: 'plain', add: 'api' }, deps)).toMatchObject({ status: 400, error: expect.stringContaining('print items') });
    expect(store('web').get('review')?.projects).toBeUndefined();
  });

  it('pauses a routine that runs its script in each repo until the new repo\'s script is approved', async () => {
    const { store, deps } = await workspace();
    scriptRoutine(store('web'), 'review', { projects: ['web', 'api'] });
    const result = await changeRoutineRepos({ projectId: 'web', automationId: 'review', add: 'docs' }, { ...deps, inScope: () => true });
    expect(result).toEqual({ projects: ['web', 'api', 'docs'], paused: true });
    expect(store('web').get('review')).toMatchObject({ enabled: false, projects: ['web', 'api', 'docs'] });
    expect(store('web').get('review')?.prepare?.runsIn).toBeUndefined();
  });

  it('folds in the added repo\'s own routine: paused, marked replaced, and its handled PRs never start again', async () => {
    const handled = [{ id: 'r1', automationTrigger: { automationId: 'own' }, prNumber: 4 }] as unknown as RunRecord[];
    const { store, deps, unlinked } = await workspace({ api: handled });
    scriptRoutine(store('web'));
    scriptRoutine(store('api'), 'own');
    const result = await changeRoutineRepos({ projectId: 'web', automationId: 'review', add: 'api', foldIn: 'own' }, deps);
    expect(result).toEqual({ projects: ['web', 'api'], seen: 1 });
    expect(store('api').get('own')).toMatchObject({ enabled: false, replacedBy: { projectId: 'web', automationId: 'review' } });
    expect(store('web').receiptFor('review', itemEventId('api', 'https://example.test/acme/api/pull/4'))).toBeDefined();
    expect(unlinked).toEqual(['api:own']);
  });
  it('turns the folded-in routine back on when the routine changed meanwhile and the add did not save', async () => {
    const { store, deps } = await workspace();
    scriptRoutine(store('web'));
    scriptRoutine(store('api'), 'own');
    const home = store('web');
    home.update = () => { throw new Error('automation revision conflict'); };
    const result = await changeRoutineRepos({ projectId: 'web', automationId: 'review', add: 'api', foldIn: 'own' }, deps);
    expect(result).toMatchObject({ status: 409, error: 'automation revision conflict' });
    expect(store('api').get('own')).toMatchObject({ enabled: true });
    expect(store('api').get('own')?.replacedBy).toBeUndefined();
  });
});
