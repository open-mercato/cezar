import { execFile } from 'node:child_process';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { Hono, type Context, type Next } from 'hono';
import {
  applySetupInputSchema,
  setupBranchesParamSchema,
  type SetupBranchesResponse,
  type SetupPlanResponse,
  type SetupResultResponse,
} from '@open-mercato/cezar-contract';
import type { GoalsStore } from '../managers/goals-store.ts';
import { applySetup, planSetup, skipSetup, undoSetup, type SetupProject } from '../managers/new-view-setup.ts';
import type { ManagerStore } from '../managers/store.ts';
import { readMemory } from '../managers/memory.ts';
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

export interface NewViewSetupDeps {
  requireManagers: (c: Context, next: Next) => Promise<Response | void>;
  managerStore: ManagerStore;
  goalsStore: GoalsStore;
  /** Every available registered project with its runs (read-only). */
  projects: () => Promise<SetupProject[]>;
  now?: () => Date;
}

/** The new view's first-visit review and its reversible setup step (spec 2026-11-26-manager-workspace, F7). */
export function newViewSetupRoutes(deps: NewViewSetupDeps) {
  const now = () => (deps.now ? deps.now() : new Date());
  return new Hono()
    .use('/workspace/new-view/setup', deps.requireManagers)
    .use('/workspace/new-view/setup/*', deps.requireManagers)
    .get('/workspace/new-view/setup', async (c) => {
      const body: SetupPlanResponse = planSetup({
        managers: deps.managerStore.list(),
        projects: await deps.projects(),
        goalsStore: deps.goalsStore,
        messages: (id) => deps.managerStore.messages(id),
        memoryCount: (id) => readMemory(deps.managerStore.dir(id))?.entries.length ?? 0,
        now: now(),
      });
      return c.json(body);
    })
    .post('/workspace/new-view/setup/apply', jsonZodValidator(applySetupInputSchema), (c) => {
      const body: SetupResultResponse = applySetup(c.req.valid('json'), {
        goalsStore: deps.goalsStore,
        managerExists: (id) => deps.managerStore.get(id) !== undefined,
        now: now(),
      });
      return c.json(body);
    })
    .get('/workspace/new-view/setup/branches/:projectId', paramZodValidator(setupBranchesParamSchema), async (c) => {
      const { projectId } = c.req.valid('param');
      const project = (await deps.projects()).find((p) => p.projectId === projectId);
      if (!project) return c.json({ error: 'project not found' }, 404);
      // dataDir is <root>/.ai/cezar.
      return c.json(await branchesOf(dirname(dirname(project.dataDir))));
    })
    .post('/workspace/new-view/setup/skip', (c) => c.json(skipSetup(now())))
    .post('/workspace/new-view/setup/undo', (c) => c.json(undoSetup({ goalsStore: deps.goalsStore })));
}
