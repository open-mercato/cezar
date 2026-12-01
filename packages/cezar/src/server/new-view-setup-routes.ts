import { Hono, type Context, type Next } from 'hono';
import { applySetupInputSchema, type SetupPlanResponse, type SetupResultResponse } from '@open-mercato/cezar-contract';
import type { GoalsStore } from '../managers/goals-store.ts';
import { applySetup, planSetup, skipSetup, undoSetup, type SetupProject } from '../managers/new-view-setup.ts';
import type { ManagerStore } from '../managers/store.ts';
import { readMemory } from '../managers/memory.ts';
import { jsonZodValidator } from './validators.ts';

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
    .post('/workspace/new-view/setup/skip', (c) => c.json(skipSetup(now())))
    .post('/workspace/new-view/setup/undo', (c) => c.json(undoSetup({ goalsStore: deps.goalsStore })));
}
