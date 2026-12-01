import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Hono, type Context, type Next } from 'hono';
import {
  applySetupInputSchema,
  setupBranchesParamSchema,
  type Manager,
  type SetupBranchesResponse,
  type SetupPlanResponse,
  type SetupResultResponse,
} from '@open-mercato/cezar-contract';
import type { GoalsStore } from '../managers/goals-store.ts';
import { applySetup, planSetup, skipSetup, undoSetup, type SetupProject } from '../managers/new-view-setup.ts';
import type { ManagerStore } from '../managers/store.ts';
import { readMemory } from '../managers/memory.ts';
import { resumePausedRoutines, type RoutineToggleDeps } from './goals-routes.ts';
import { jsonZodValidator, paramZodValidator } from './validators.ts';

const run = promisify(execFile);

/** HEAD and the local branches of one repo; never throws (an unreadable repo answers no branches). */
async function branchesOf(root: string): Promise<SetupBranchesResponse> {
  const git = async (args: string[]) => (await run('git', args, { cwd: root, timeout: 5_000 })).stdout.trim();
  const head = await git(['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '');
  const list = await git(['for-each-ref', '--format=%(refname:short)', '--sort=-committerdate', '--count=50', 'refs/heads']).catch(() => '');
  const branches = list.split('\n').filter(Boolean);
  const ordered = head ? [head, ...branches.filter((b) => b !== head)] : branches;
  return { ...(head ? { head } : {}), branches: ordered };
}

export interface NewViewSetupDeps extends Pick<RoutineToggleDeps, 'setAutomationEnabled' | 'onManagerJobsChanged'> {
  requireManagers: (c: Context, next: Next) => Promise<Response | void>;
  managerStore: ManagerStore;
  goalsStore: GoalsStore;
  /** Every available registered project with its runs (read-only). */
  projects: () => Promise<SetupProject[]>;
  /** One available project's repository root, without reading any runs. */
  projectRoot: (projectId: string) => Promise<string | undefined>;
  now?: () => Date;
}

/** A home that cannot be written (read-only, full) answers 409 instead of a bare 500. */
function unwritable(c: Context, error: unknown) {
  const reason = error instanceof Error ? error.message : String(error);
  return c.json({ error: `could not save the setup state: ${reason}` }, 409);
}

/** The new view's first-visit review and its reversible setup step (spec 2026-11-26-manager-workspace, F7). */
export function newViewSetupRoutes(deps: NewViewSetupDeps) {
  const now = () => (deps.now ? deps.now() : new Date());
  const plan = async (): Promise<SetupPlanResponse> =>
    planSetup({
      managers: deps.managerStore.list(),
      projects: await deps.projects(),
      goalsStore: deps.goalsStore,
      messages: (id) => deps.managerStore.messages(id),
      memoryCount: (id) => readMemory(deps.managerStore.dir(id))?.entries.length ?? 0,
      now: now(),
    });
  return new Hono()
    .use('/workspace/new-view/setup', deps.requireManagers)
    .use('/workspace/new-view/setup/*', deps.requireManagers)
    .get('/workspace/new-view/setup', async (c) => c.json(await plan()))
    .post('/workspace/new-view/setup/apply', jsonZodValidator(applySetupInputSchema), (c) => {
      try {
        const body: SetupResultResponse = applySetup(c.req.valid('json'), {
          goalsStore: deps.goalsStore,
          managerExists: (id) => deps.managerStore.get(id) !== undefined,
          now: now(),
        });
        return c.json(body);
      } catch (error) {
        return unwritable(c, error);
      }
    })
    .get('/workspace/new-view/setup/branches/:projectId', paramZodValidator(setupBranchesParamSchema), async (c) => {
      const root = await deps.projectRoot(c.req.valid('param').projectId);
      if (!root) return c.json({ error: 'project not found' }, 404);
      return c.json(await branchesOf(root));
    })
    .post('/workspace/new-view/setup/skip', (c) => {
      try {
        const body: SetupResultResponse = skipSetup(now());
        return c.json(body);
      } catch (error) {
        return unwritable(c, error);
      }
    })
    .post('/workspace/new-view/setup/undo', async (c) => {
      let result: Omit<SetupResultResponse, 'status'>;
      try {
        result = await undoSetup({
          goalsStore: deps.goalsStore,
          manager: (id) => deps.managerStore.get(id),
          resumeRoutines: (manager: Manager, goal) => resumePausedRoutines(deps, manager, goal, now().toISOString()),
        });
      } catch (error) {
        return unwritable(c, error);
      }
      // The status the review shows next: new, pending or nothing, as a fresh plan computes it.
      const body: SetupResultResponse = { status: (await plan()).status, ...result };
      return c.json(body);
    });
}
