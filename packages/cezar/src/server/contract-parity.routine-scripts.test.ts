import type { InferResponseType } from 'hono/client';
import { hc } from 'hono/client';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type {
  routineScriptCopiesResponseSchema,
  routineScriptDetachResponseSchema,
  routineScriptFileResponseSchema,
  routineScriptGitResultSchema,
  routineScriptHistoryResponseSchema,
  routineScriptMigrateResponseSchema,
  routineScriptRestoreResponseSchema,
  routineScriptsResponseSchema,
  routineScriptWriteResponseSchema,
} from '@open-mercato/cezar-contract';
import type { AppType } from './app-type.ts';

/** `contract/routine-scripts.ts` must describe exactly what the scripts store routes send (see contract-parity.automations.test.ts). */
describe('src/contract routine script schemas match the routes exactly', () => {
  const client = hc<AppType>('http://127.0.0.1');
  type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : 'route-is-wider') : 'schema-is-wider';
  type Assert<T extends true> = T;
  const scripts = client.api.v1['routine-scripts'];

  type List200 = InferResponseType<typeof scripts.$get, 200>;
  type History200 = InferResponseType<typeof scripts.history.$get, 200>;
  type File200 = InferResponseType<typeof scripts.file.$get, 200>;
  type Write200 = InferResponseType<typeof scripts.file.$put, 200>;
  type Copies200 = InferResponseType<typeof scripts.copies.$get, 200>;
  type Restore200 = InferResponseType<typeof scripts.restore.$post, 200>;
  type Migrate200 = InferResponseType<typeof scripts.migrate.$post, 200>;
  type Attach200 = InferResponseType<typeof scripts.git.attach.$post, 200>;
  type Detach200 = InferResponseType<typeof scripts.git.detach.$post, 200>;
  type Push200 = InferResponseType<typeof scripts.git.push.$post, 200>;
  type Pull200 = InferResponseType<typeof scripts.git.pull.$post, 200>;
  type Settings200 = InferResponseType<typeof scripts.git.settings.$put, 200>;

  type _Checks = [
    Assert<Mutual<z.infer<typeof routineScriptsResponseSchema>, List200>>,
    Assert<Mutual<z.infer<typeof routineScriptHistoryResponseSchema>, History200>>,
    Assert<Mutual<z.infer<typeof routineScriptFileResponseSchema>, File200>>,
    Assert<Mutual<z.infer<typeof routineScriptWriteResponseSchema>, Write200>>,
    Assert<Mutual<z.infer<typeof routineScriptCopiesResponseSchema>, Copies200>>,
    Assert<Mutual<z.infer<typeof routineScriptRestoreResponseSchema>, Restore200>>,
    Assert<Mutual<z.infer<typeof routineScriptMigrateResponseSchema>, Migrate200>>,
    Assert<Mutual<z.infer<typeof routineScriptGitResultSchema>, Attach200>>,
    Assert<Mutual<z.infer<typeof routineScriptDetachResponseSchema>, Detach200>>,
    Assert<Mutual<z.infer<typeof routineScriptGitResultSchema>, Push200>>,
    Assert<Mutual<z.infer<typeof routineScriptGitResultSchema>, Pull200>>,
    Assert<Mutual<z.infer<typeof routineScriptGitResultSchema>, Settings200>>,
  ];

  it('is enforced by tsc, not at runtime', () => {
    const wider: Mutual<{ a: string }, { a: string; b: number }> = 'schema-is-wider';
    expect(wider).toBe('schema-is-wider');
  });
});
