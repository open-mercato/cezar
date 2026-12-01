import type { InferRequestType, InferResponseType } from 'hono/client';
import { hc } from 'hono/client';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type {
  applySetupInputSchema,
  setupBranchesResponseSchema,
  setupPlanResponseSchema,
  setupResultResponseSchema,
} from '@open-mercato/cezar-contract';
import type { AppType } from './app-type.ts';

/** `packages/contract/src/new-view-setup.ts` must match the first-visit setup routes in both directions. */
describe('src/contract/new-view-setup.ts matches the new view setup routes exactly', () => {
  const client = hc<AppType>('http://127.0.0.1');

  type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : 'route-is-wider') : 'schema-is-wider';
  type Assert<T extends true> = T;

  type Setup = (typeof client.api.v1.workspace)['new-view']['setup'];
  type Result = z.infer<typeof setupResultResponseSchema>;
  type Body<R extends { json: unknown }> = R['json'];

  type _Checks = [
    Assert<Mutual<z.infer<typeof setupPlanResponseSchema>, InferResponseType<Setup['$get'], 200>>>,
    Assert<Mutual<Result, InferResponseType<Setup['apply']['$post'], 200>>>,
    Assert<Mutual<Result, InferResponseType<Setup['skip']['$post'], 200>>>,
    Assert<Mutual<Result, InferResponseType<Setup['undo']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof setupBranchesResponseSchema>, InferResponseType<Setup['branches'][':projectId']['$get'], 200>>>,
    Assert<Mutual<z.input<typeof applySetupInputSchema>, Body<InferRequestType<Setup['apply']['$post']>>>>,
  ];

  it('is enforced by tsc, not at runtime', () => {
    type Wrong = Mutual<{ id: string }, { id: number }>;
    const wrong: Wrong = 'schema-is-wider';
    expect(wrong).toBe('schema-is-wider');
  });
});
