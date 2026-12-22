import type { InferResponseType } from 'hono/client';
import { hc } from 'hono/client';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type {
  routineScriptCopiesResponseSchema,
  routineScriptDiscardResponseSchema,
  routineScriptSwitchAgentResponseSchema,
  routineScriptAgentChoicesResponseSchema,
  routineScriptImproveResponseSchema,
  routineScriptImprovementsResponseSchema,
  routineScriptKeepResponseSchema,
  routineScriptRunSchema,
  routineScriptRunStartResponseSchema,
  routineScriptRunStopResponseSchema,
  routineScriptRunsResponseSchema,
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
  type Run200 = InferResponseType<typeof scripts.run.$post, 200>;
  type Runs200 = InferResponseType<typeof scripts.runs.$get, 200>;
  type RunOne200 = InferResponseType<(typeof scripts.runs)[':runId']['$get'], 200>;
  type Stop200 = InferResponseType<(typeof scripts.runs)[':runId']['stop']['$post'], 200>;
  type Improvements200 = InferResponseType<typeof scripts.improvements.$get, 200>;
  type Improve200 = InferResponseType<typeof scripts.improve.$post, 200>;
  type Keep200 = InferResponseType<(typeof scripts.improve)[':taskId']['keep']['$post'], 200>;
  type Discard200 = InferResponseType<(typeof scripts.improve)[':taskId']['discard']['$post'], 200>;
  type SwitchAgent200 = InferResponseType<(typeof scripts.improve)[':taskId']['agent']['$post'], 200>;
  type AgentChoices200 = InferResponseType<typeof scripts.agents.$get, 200>;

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
    Assert<Mutual<z.infer<typeof routineScriptRunStartResponseSchema>, Run200>>,
    Assert<Mutual<z.infer<typeof routineScriptRunsResponseSchema>, Runs200>>,
    Assert<Mutual<z.infer<typeof routineScriptRunSchema>, RunOne200>>,
    Assert<Mutual<z.infer<typeof routineScriptRunStopResponseSchema>, Stop200>>,
    Assert<Mutual<z.infer<typeof routineScriptImprovementsResponseSchema>, Improvements200>>,
    Assert<Mutual<z.infer<typeof routineScriptImproveResponseSchema>, Improve200>>,
    Assert<Mutual<z.infer<typeof routineScriptKeepResponseSchema>, Keep200>>,
    Assert<Mutual<z.infer<typeof routineScriptDiscardResponseSchema>, Discard200>>,
    Assert<Mutual<z.infer<typeof routineScriptSwitchAgentResponseSchema>, SwitchAgent200>>,
    Assert<Mutual<z.infer<typeof routineScriptAgentChoicesResponseSchema>, AgentChoices200>>,
  ];

  it('is enforced by tsc, not at runtime', () => {
    const wider: Mutual<{ a: string }, { a: string; b: number }> = 'schema-is-wider';
    expect(wider).toBe('schema-is-wider');
  });
});
