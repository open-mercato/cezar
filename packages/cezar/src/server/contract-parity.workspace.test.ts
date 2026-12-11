import type { InferRequestType, InferResponseType } from 'hono/client';
import { hc } from 'hono/client';
import type { JSONParsed, JSONValue } from 'hono/utils/types';
import { describe, expect, it } from 'vitest';
import {
  configResponseSchema as configResponseValue,
  runnerSchema,
  setConfigInputSchema as setConfigInputValue,
  setWorkspaceConfigInputSchema as setWorkspaceConfigInputValue,
  workspaceConfigResponseSchema as workspaceConfigResponseValue,
} from '@open-mercato/cezar-contract';
import type { z } from 'zod';
import type { brandingLogoUploadSchema } from './server.ts';
import type {
  agentAccountDetailsResponseSchema,
  agentAccountStatusResponseSchema,
  apiKeyProblemResponseSchema,
  apiKeyRecheckInputSchema,
  agentProfileResponseSchema,
  agentProfileSelectionsResponseSchema,
  agentProfilesResponseSchema,
  openAgentAccountFileResponseSchema,
  agentFallbackPolicySchema,
  removeAgentProfileResponseSchema,
  signOutApiKeyAccountResponseSchema,
} from '@open-mercato/cezar-contract';
import type {
  fsBrowseResponseSchema,
  initProjectGitResponseSchema,
  publishProjectGithubResponseSchema,
  agentSetupSessionSchema,
  agentSetupStateSchema,
  githubLoginStateSchema,
  launchKeyResponseSchema,
  repoSuggestionsResponseSchema,
  projectsResponseSchema,
  registerProjectResponseSchema,
  removeProjectResponseSchema,
  updateProjectResponseSchema,
} from '@open-mercato/cezar-contract';
import type { runsIndexResponseSchema } from '@open-mercato/cezar-contract';
import type {
  configResponseSchema,
  diskGuardStatusSchema,
  hostUsageSchema,
  planUsageReportSchema,
  planUsageConsumersResponseSchema,
  planUsageTrackingSchema,
  openProjectInResponseSchema,
  openTargetsResponseSchema,
  providerConnectResponseSchema,
  providerConnectSchema,
  providerUpdateResponseSchema,
  providerStatusResponseSchema,
  runnerModelCatalogResponseSchema,
  setConfigResponseSchema,
  skillsUpdateStateSchema,
  selfUpdateStatusSchema,
  starCountSchema,
  designProxyResponseSchema,
  previewHeartbeatRequestSchema,
  previewHeartbeatResponseSchema,
  setTelemetryConsentInputSchema,
  telemetryConsentSchema,
  uiStateSchema,
  workspaceConfigResponseSchema,
  workspaceBrandingLogoResponseSchema,
  attachmentInputSchema,
  deleteUploadResponseSchema,
  stagedUploadSchema,
  workspaceUiStateSchema,
} from '@open-mercato/cezar-contract';
import type { AppType } from './app-type.ts';

/**
 * `src/contract/projects.ts` and `src/contract/workspace.ts` must describe EXACTLY what the
 * project-registry, workspace-settings, provider and catalog routes send — no wider, no narrower.
 *
 * Same guard as `contract-parity.test.ts`, same reasoning: each schema is checked against the
 * ROUTE's own inferred type, in BOTH directions, because one-way assignability is green on real
 * drift. `InferResponseType` reads what the route actually answers, which is why it is the right
 * side of every assertion — a schema compared against a handler it annotates is true by
 * construction and can never fail.
 *
 * Compile-time; `npm run typecheck` enforces it. The `it()` keeps the file visible as a test.
 */
describe('src/contract projects/workspace schemas match the routes exactly', () => {
  const client = hc<AppType>('http://127.0.0.1');

  /** `true` only when the two types are assignable BOTH ways. */
  type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : 'route-is-wider') : 'schema-is-wider';
  type Exact<Schema, Route> = Mutual<Schema, Route>;
  type Assert<T extends true> = T;

  /**
   * Every dotted key path, optional keys included. `Mutual` is blind to an omitted OPTIONAL key
   * (absent is assignable both ways), which is how the route's `models` lost two providers while
   * the suite stayed green (#1234); comparing path sets closes that for the pair it is used on.
   * Index signatures are skipped: the stored `models` is a passthrough bag, so the route's type
   * carries `[x: string]: JSONValue` that the closed schema rightly does not name.
   */
  type Named<T> = { [K in keyof T as string extends K ? never : K]: T[K] };
  type KeyPaths<T, P extends string = ''> = T extends readonly unknown[]
    ? KeyPaths<T[number], `${P}[].`>
    : T extends object
      ? {
          [K in keyof Named<T> & string]-?: `${P}${K}` | KeyPaths<NonNullable<Named<T>[K]>, `${P}${K}.`>;
        }[keyof Named<T> & string]
      : never;
  type SameKeys<Schema, Route> = Mutual<KeyPaths<Schema>, KeyPaths<Route>>;

  /**
   * `Exact`, for the two OPEN bags — the only schemas here with a catchall.
   *
   * `c.json(x)` types its route as `JSONParsed<x>` (hono's `context.d.ts`), and for every CLOSED
   * schema in this file that mapping is the identity, which is why `Exact` compares the raw
   * `z.infer` everywhere else. It is not the identity for a catchall: `z.looseObject` infers
   * `[k: string]: unknown`, and `JSONParsed<unknown>` is hono's `JSONValue`. `unknown` is not
   * assignable to `JSONValue`, so the raw comparison reports `schema-is-wider` — truthfully, since
   * `unknown` admits a bigint the wire cannot carry, but about the CATCHALL rather than about any
   * key either side names. Zod cannot spell `JSONValue` (contract rule 2 forbids importing hono):
   * `z.json()` is the closest, and `JSONParsed` of its recursive type is TS2589 — measured, not
   * assumed. So the schema is compared as its own JSON image, which is the value a consumer
   * actually parses.
   *
   * What that still proves, measured against this app type: a named key whose TYPE drifts fails
   * (`runsView: z.number()` → `schema-is-wider`), and a key the schema makes REQUIRED that the
   * route does not send fails (`route-is-wider`). What it cannot prove is an extra OPTIONAL key —
   * but that is not drift here: an open bag round-trips whatever it was PUT (§3), so a key the
   * server has never heard of is a key it may genuinely answer with.
   */
  type ExactOpen<Schema, Route> = Mutual<JSONParsed<Schema>, Route>;

  // ---- the project registry --------------------------------------------------------------
  type Projects200 = InferResponseType<typeof client.api.v1.projects.$get, 200>;
  type RegisterProject200 = InferResponseType<typeof client.api.v1.projects.$post, 200>;
  type Checkout200 = InferResponseType<typeof client.api.v1.projects.checkout.$post, 200>;
  type UpdateProject200 = InferResponseType<(typeof client.api.v1.projects)[':projectId']['$patch'], 200>;
  type RemoveProject200 = InferResponseType<(typeof client.api.v1.projects)[':projectId']['$delete'], 200>;
  type FsBrowse200 = InferResponseType<typeof client.api.v1.fs.browse.$get, 200>;
  type FsRepos200 = InferResponseType<typeof client.api.v1.fs.repos.$get, 200>;
  type InitProjectGit200 = InferResponseType<(typeof client.api.v1.projects)[':projectId']['git-init']['$post'], 200>;
  type PublishGithub200 = InferResponseType<(typeof client.api.v1.projects)[':projectId']['publish-github']['$post'], 200>;
  type AgentSetupRead200 = InferResponseType<typeof client.api.v1.providers.setup.$get, 200>;
  type AgentSetupStart201 = InferResponseType<typeof client.api.v1.providers.setup.sessions.$post, 201>;
  type GithubLoginStart200 = InferResponseType<typeof client.api.v1.github.login.$post, 200>;
  type GithubLoginRead200 = InferResponseType<typeof client.api.v1.github.login.$get, 200>;
  type GithubLoginCancel200 = InferResponseType<typeof client.api.v1.github.login.$delete, 200>;
  type LaunchKey200 = InferResponseType<(typeof client.api.v1)['launch-key']['$get'], 200>;

  // ---- workspace settings + the per-repo agent knobs ---------------------------------------
  type WorkspaceConfig200 = InferResponseType<typeof client.api.v1.workspace.config.$get, 200>;
  type SetWorkspaceConfig200 = InferResponseType<typeof client.api.v1.workspace.config.$put, 200>;
  type BrandingLogoUpload200 = InferResponseType<(typeof client.api.v1.workspace)['branding-logo']['$post'], 200>;
  type BrandingLogoUploadBody = InferRequestType<(typeof client.api.v1.workspace)['branding-logo']['$post']>['form'];
  type BrandingLogoDelete200 = InferResponseType<(typeof client.api.v1.workspace)['branding-logo']['$delete'], 200>;
  type StageUpload200 = InferResponseType<typeof client.api.v1.workspace.uploads.$post, 200>;
  type StageUploadBody = InferRequestType<typeof client.api.v1.workspace.uploads.$post>['json'];
  type DeleteUpload200 = InferResponseType<(typeof client.api.v1.workspace.uploads)[':uploadId']['$delete'], 200>;
  type HostUsage200 = InferResponseType<(typeof client.api.v1.workspace)['host-usage']['$get'], 200>;
  type PlanUsage200 = InferResponseType<(typeof client.api.v1.workspace)['plan-usage']['$get'], 200>;
  type PlanUsageConsumers200 = InferResponseType<(typeof client.api.v1.workspace)['plan-usage']['consumers']['$get'], 200>;
  type PlanUsageTracking200 = InferResponseType<(typeof client.api.v1.workspace)['plan-usage']['tracking']['$get'], 200>;
  type DiskGuard200 = InferResponseType<(typeof client.api.v1.workspace)['disk-guard']['$get'], 200>;
  type UiState200 = InferResponseType<(typeof client.api.v1)['ui-state']['$get'], 200>;
  type SetUiState200 = InferResponseType<(typeof client.api.v1)['ui-state']['$put'], 200>;
  type WorkspaceUiState200 = InferResponseType<(typeof client.api.v1.workspace)['ui-state']['$get'], 200>;
  type SetWorkspaceUiState200 = InferResponseType<(typeof client.api.v1.workspace)['ui-state']['$put'], 200>;
  type Config200 = InferResponseType<typeof client.api.v1.config.$get, 200>;
  type SetConfig200 = InferResponseType<typeof client.api.v1.config.$put, 200>;

  // ---- skills updates ---------------------------------------------------------------------
  type SkillsUpdate200 = InferResponseType<(typeof client.api.v1.workspace)['skills-update']['$get'], 200>;
  type SkillsUpdateCheck200 = InferResponseType<
    (typeof client.api.v1.workspace)['skills-update']['check']['$post'],
    200
  >;
  type SkillsUpdateApply200 = InferResponseType<
    (typeof client.api.v1.workspace)['skills-update']['apply']['$post'],
    200
  >;

  // ---- self-update (PoC) --------------------------------------------------------------------
  type SelfUpdate200 = InferResponseType<(typeof client.api.v1.workspace)['self-update']['$get'], 200>;
  type SelfUpdateRefresh200 = InferResponseType<(typeof client.api.v1.workspace)['self-update']['refresh']['$post'], 200>;
  type SelfUpdateChannel200 = InferResponseType<(typeof client.api.v1.workspace)['self-update']['channel']['$put'], 200>;
  type SelfUpdateApply200 = InferResponseType<(typeof client.api.v1.workspace)['self-update']['apply']['$post'], 200>;
  type SelfUpdateCancelScheduled200 = InferResponseType<(typeof client.api.v1.workspace)['self-update']['scheduled']['$delete'], 200>;

  // ---- the star ask -------------------------------------------------------------------------
  type StarCount200 = InferResponseType<(typeof client.api.v1)['star-count']['$get'], 200>;

  // ---- Design Mode --------------------------------------------------------------------------
  type DesignProxy200 = InferResponseType<(typeof client.api.v1.preview)['design-proxy']['$post'], 200>;
  type PreviewHeartbeat200 = InferResponseType<typeof client.api.v1.preview.heartbeat.$post, 200>;
  type PreviewHeartbeatBody = InferRequestType<typeof client.api.v1.preview.heartbeat.$post>['json'];

  // ---- telemetry consent --------------------------------------------------------------------
  type TelemetryConsent200 = InferResponseType<typeof client.api.v1.telemetry.consent.$get, 200>;
  type SetTelemetryConsent200 = InferResponseType<typeof client.api.v1.telemetry.consent.$put, 200>;
  type SetTelemetryConsentBody = InferRequestType<typeof client.api.v1.telemetry.consent.$put>['json'];

  // ---- providers, models, open targets ----------------------------------------------------
  type ProviderStatus200 = InferResponseType<typeof client.api.v1.providers.status.$get, 200>;
  type ProviderEnabled200 = InferResponseType<
    (typeof client.api.v1.providers)[':provider']['enabled']['$put'],
    200
  >;
  type ProviderRetry200 = InferResponseType<
    (typeof client.api.v1.providers)[':provider']['retry']['$post'],
    200
  >;
  type ProviderConnect200 = InferResponseType<typeof client.api.v1.providers.connect.$post, 200>;
  type ProviderConnectBody = InferRequestType<typeof client.api.v1.providers.connect.$post>['json'];
  type ProviderUpdate200 = InferResponseType<
    (typeof client.api.v1.providers)[':provider']['update']['$post'],
    200
  >;
  type Models200 = InferResponseType<typeof client.api.v1.models.$get, 200>;
  type OpenTargets200 = InferResponseType<(typeof client.api.v1)['open-targets']['$get'], 200>;
  type OpenProjectIn200 = InferResponseType<(typeof client.api.v1)['open-in']['$post'], 200>;

  // ---- agent profiles / accounts (spec 2026-07-29-agent-profiles) --------------------------
  type AgentProfiles200 = InferResponseType<
    (typeof client.api.v1.workspace)['agent-profiles']['$get'],
    200
  >;
  type CreateAgentProfile201 = InferResponseType<
    (typeof client.api.v1.workspace)['agent-profiles']['$post'],
    201
  >;
  type CreateApiKey201 = InferResponseType<(typeof client.api.v1.workspace)['agent-profiles']['api-key']['$post'], 201>;
  type CreateApiKey422 = InferResponseType<(typeof client.api.v1.workspace)['agent-profiles']['api-key']['$post'], 422>;
  type ReplaceApiKey200 = InferResponseType<(typeof client.api.v1.workspace)['agent-profiles'][':id']['api-key']['$put'], 200>;
  type ReplaceApiKey422 = InferResponseType<(typeof client.api.v1.workspace)['agent-profiles'][':id']['api-key']['$put'], 422>;
  type RecheckApiKeyBody = InferRequestType<(typeof client.api.v1.workspace)['agent-profiles'][':id']['api-key']['recheck']['$post']>['json'];
  type RecheckApiKey200 = InferResponseType<(typeof client.api.v1.workspace)['agent-profiles'][':id']['api-key']['recheck']['$post'], 200>;
  type RecheckApiKey422 = InferResponseType<(typeof client.api.v1.workspace)['agent-profiles'][':id']['api-key']['recheck']['$post'], 422>;
  type SignOutApiKey200 = InferResponseType<(typeof client.api.v1.workspace)['agent-profiles'][':id']['api-key']['$delete'], 200>;
  type UpdateAgentProfile200 = InferResponseType<
    (typeof client.api.v1.workspace)['agent-profiles'][':id']['$patch'],
    200
  >;
  type RemoveAgentProfile200 = InferResponseType<
    (typeof client.api.v1.workspace)['agent-profiles'][':id']['$delete'],
    200
  >;
  type SelectAgentProfile200 = InferResponseType<
    (typeof client.api.v1.workspace)['agent-profiles']['selection']['$put'],
    200
  >;
  type AgentAccountDetails200 = InferResponseType<
    (typeof client.api.v1.workspace)['agent-profiles'][':id']['details']['$get'],
    200
  >;
  type AgentAccountStatus200 = InferResponseType<
    (typeof client.api.v1.workspace)['agent-profiles'][':id']['status']['$get'],
    200
  >;
  type AgentFallbackPolicy200 = InferResponseType<
    (typeof client.api.v1.workspace)['agent-profiles']['fallback-policy']['$get'],
    200
  >;
  type OpenAgentAccountFile200 = InferResponseType<
    (typeof client.api.v1.workspace)['agent-profiles'][':id']['open']['$post'],
    200
  >;

  type RunsIndex200 = InferResponseType<
    (typeof client.api.v1.workspace)['runs-index']['$get'],
    200
  >;

  type _Checks = [
    // the registry
    Assert<Exact<z.infer<typeof projectsResponseSchema>, Projects200>>,
    // the cross-project task index behind ⌘K
    Assert<Exact<z.infer<typeof runsIndexResponseSchema>, RunsIndex200>>,
    Assert<Exact<z.infer<typeof registerProjectResponseSchema>, RegisterProject200>>,
    Assert<Exact<z.infer<typeof registerProjectResponseSchema>, Checkout200>>,
    Assert<Exact<z.infer<typeof updateProjectResponseSchema>, UpdateProject200>>,
    Assert<Exact<z.infer<typeof removeProjectResponseSchema>, RemoveProject200>>,
    Assert<Exact<z.infer<typeof fsBrowseResponseSchema>, FsBrowse200>>,
    Assert<Exact<z.infer<typeof repoSuggestionsResponseSchema>, FsRepos200>>,
    Assert<Exact<z.infer<typeof initProjectGitResponseSchema>, InitProjectGit200>>,
    Assert<Exact<z.infer<typeof publishProjectGithubResponseSchema>, PublishGithub200>>,
    Assert<Exact<z.infer<typeof agentSetupStateSchema>, AgentSetupRead200>>,
    Assert<Exact<z.infer<typeof agentSetupSessionSchema>, AgentSetupStart201>>,
    Assert<Exact<z.infer<typeof githubLoginStateSchema>, GithubLoginStart200>>,
    Assert<Exact<z.infer<typeof githubLoginStateSchema>, GithubLoginRead200>>,
    Assert<Exact<z.infer<typeof githubLoginStateSchema>, GithubLoginCancel200>>,
    Assert<Exact<z.infer<typeof launchKeyResponseSchema>, LaunchKey200>>,
    // workspace settings + prefs
    Assert<Exact<z.infer<typeof workspaceConfigResponseSchema>, WorkspaceConfig200>>,
    Assert<Exact<z.infer<typeof workspaceConfigResponseSchema>, SetWorkspaceConfig200>>,
    Assert<SameKeys<z.infer<typeof workspaceConfigResponseSchema>, WorkspaceConfig200>>,
    Assert<SameKeys<z.infer<typeof workspaceConfigResponseSchema>, SetWorkspaceConfig200>>,
    Assert<Exact<z.infer<typeof agentFallbackPolicySchema>, AgentFallbackPolicy200>>,
    Assert<Exact<z.infer<typeof workspaceBrandingLogoResponseSchema>, BrandingLogoUpload200>>,
    Assert<Exact<z.infer<typeof workspaceBrandingLogoResponseSchema>, BrandingLogoDelete200>>,
    Assert<Exact<z.infer<typeof stagedUploadSchema>, StageUpload200>>,
    Assert<Exact<z.input<typeof attachmentInputSchema>, StageUploadBody>>,
    Assert<Exact<z.infer<typeof deleteUploadResponseSchema>, DeleteUpload200>>,
    // the request half: a real `File`, not whatever `parseBody()` used to hand the handler
    Assert<Exact<z.input<typeof brandingLogoUploadSchema>, BrandingLogoUploadBody>>,
    Assert<Exact<z.infer<typeof hostUsageSchema>, HostUsage200>>,
    Assert<Exact<z.infer<typeof planUsageReportSchema>, PlanUsage200>>,
    Assert<Exact<z.infer<typeof planUsageConsumersResponseSchema>, PlanUsageConsumers200>>,
    Assert<Exact<z.infer<typeof planUsageTrackingSchema>, PlanUsageTracking200>>,
    Assert<Exact<z.infer<typeof diskGuardStatusSchema>, DiskGuard200>>,
    // the two open GUI-pref bags — GET and the merged answer the PUT sends back
    Assert<ExactOpen<z.infer<typeof uiStateSchema>, UiState200>>,
    Assert<ExactOpen<z.infer<typeof uiStateSchema>, SetUiState200>>,
    Assert<ExactOpen<z.infer<typeof workspaceUiStateSchema>, WorkspaceUiState200>>,
    Assert<ExactOpen<z.infer<typeof workspaceUiStateSchema>, SetWorkspaceUiState200>>,
    Assert<Exact<z.infer<typeof configResponseSchema>, Config200>>,
    Assert<Exact<z.infer<typeof setConfigResponseSchema>, SetConfig200>>,
    // skills updates
    Assert<Exact<z.infer<typeof skillsUpdateStateSchema>, SkillsUpdate200>>,
    Assert<Exact<z.infer<typeof skillsUpdateStateSchema>, SkillsUpdateCheck200>>,
    Assert<Exact<z.infer<typeof skillsUpdateStateSchema>, SkillsUpdateApply200>>,
    // self-update
    Assert<Exact<z.infer<typeof selfUpdateStatusSchema>, SelfUpdate200>>,
    Assert<Exact<z.infer<typeof selfUpdateStatusSchema>, SelfUpdateRefresh200>>,
    Assert<Exact<z.infer<typeof selfUpdateStatusSchema>, SelfUpdateChannel200>>,
    Assert<Exact<z.infer<typeof selfUpdateStatusSchema>, SelfUpdateApply200>>,
    Assert<Exact<z.infer<typeof selfUpdateStatusSchema>, SelfUpdateCancelScheduled200>>,
    // the star ask
    Assert<Exact<z.infer<typeof starCountSchema>, StarCount200>>,
    // Design Mode
    Assert<Exact<z.infer<typeof designProxyResponseSchema>, DesignProxy200>>,
    Assert<Exact<z.infer<typeof previewHeartbeatResponseSchema>, PreviewHeartbeat200>>,
    Assert<Exact<z.input<typeof previewHeartbeatRequestSchema>, PreviewHeartbeatBody>>,
    // telemetry consent
    Assert<Exact<z.infer<typeof telemetryConsentSchema>, TelemetryConsent200>>,
    Assert<Exact<z.infer<typeof telemetryConsentSchema>, SetTelemetryConsent200>>,
    Assert<Exact<z.input<typeof setTelemetryConsentInputSchema>, SetTelemetryConsentBody>>,
    // providers, models, open targets
    Assert<Exact<z.infer<typeof providerStatusResponseSchema>, ProviderStatus200>>,
    Assert<Exact<z.infer<typeof providerStatusResponseSchema>, ProviderEnabled200>>,
    Assert<Exact<z.infer<typeof providerStatusResponseSchema>, ProviderRetry200>>,
    Assert<Exact<z.infer<typeof providerConnectResponseSchema>, ProviderConnect200>>,
    Assert<Exact<z.infer<typeof providerConnectSchema>, ProviderConnectBody>>,
    Assert<Exact<z.infer<typeof providerUpdateResponseSchema>, ProviderUpdate200>>,
    Assert<Exact<z.infer<typeof runnerModelCatalogResponseSchema>, Models200>>,
    Assert<Exact<z.infer<typeof openTargetsResponseSchema>, OpenTargets200>>,
    Assert<Exact<z.infer<typeof openProjectInResponseSchema>, OpenProjectIn200>>,
    // agent profiles
    Assert<Exact<z.infer<typeof agentProfilesResponseSchema>, AgentProfiles200>>,
    Assert<Exact<z.infer<typeof agentProfileResponseSchema>, CreateAgentProfile201>>,
    Assert<Exact<z.infer<typeof agentProfileResponseSchema>, UpdateAgentProfile200>>,
    Assert<Exact<z.infer<typeof agentProfileResponseSchema>, CreateApiKey201>>,
    Assert<Exact<z.infer<typeof apiKeyProblemResponseSchema>, CreateApiKey422>>,
    Assert<Exact<z.infer<typeof agentProfileResponseSchema>, ReplaceApiKey200>>,
    Assert<Exact<z.infer<typeof apiKeyProblemResponseSchema>, ReplaceApiKey422>>,
    Assert<Exact<z.input<typeof apiKeyRecheckInputSchema>, RecheckApiKeyBody>>,
    Assert<Exact<z.infer<typeof agentProfileResponseSchema>, RecheckApiKey200>>,
    Assert<Exact<z.infer<typeof apiKeyProblemResponseSchema>, RecheckApiKey422>>,
    Assert<Exact<z.infer<typeof signOutApiKeyAccountResponseSchema>, SignOutApiKey200>>,
    Assert<Exact<z.infer<typeof removeAgentProfileResponseSchema>, RemoveAgentProfile200>>,
    Assert<Exact<z.infer<typeof agentProfileSelectionsResponseSchema>, SelectAgentProfile200>>,
    Assert<Exact<z.infer<typeof agentAccountDetailsResponseSchema>, AgentAccountDetails200>>,
    Assert<Exact<z.infer<typeof agentAccountStatusResponseSchema>, AgentAccountStatus200>>,
    Assert<Exact<z.infer<typeof openAgentAccountFileResponseSchema>, OpenAgentAccountFile200>>,
  ];

  it('is enforced by tsc, not at runtime', () => {
    // Pins the comparator itself: a `Mutual` that degenerated to `true` would make every
    // assertion above vacuous, exactly the trap this file is meant to avoid.
    const wider: Mutual<{ a: string }, { a: string; b: number }> = 'schema-is-wider';
    const narrower: Mutual<{ a: string; b: number }, { a: string }> = 'route-is-wider';
    // The blind spot `SameKeys` exists for: an omitted optional key is invisible to `Mutual`.
    const blind: Mutual<{ m?: { a?: string; b?: string } }, { m?: { a?: string } }> = true;
    const caught: SameKeys<{ m?: { a?: string; b?: string } }, { m?: { a?: string } }> = 'schema-is-wider';
    // And `ExactOpen`, which normalizes ONLY the JSON round trip: an open bag still fails when a
    // key it names disagrees with the route (here `a: number` against the route's `a: string`),
    // and still fails when it makes a key required that the route never sends. (Both pins spell
    // the key as required: a hand-written index signature must cover its own named properties, and
    // `undefined` is not a `JSONValue` — a constraint mapped types like `JSONParsed` do not apply.)
    const openDrift: ExactOpen<
      { a: number; [k: string]: unknown },
      { a: string; [k: string]: JSONValue }
    > = 'schema-is-wider';
    const openRequired: ExactOpen<{ a: string; [k: string]: unknown }, { [k: string]: JSONValue }> =
      'route-is-wider';
    expect([wider, narrower, openDrift, openRequired]).toEqual([
      'schema-is-wider',
      'route-is-wider',
      'schema-is-wider',
      'route-is-wider',
    ]);
  });

  it('pins the Claude permission-mode vocabulary: machine = manual | acceptEdits, project adds off (input only)', () => {
    // Machine default: optional on the wire (absent = no opinion); PUT may clear it with null, never with 'off'.
    const response = workspaceConfigResponseValue.shape.agentDefaults;
    expect(response.safeParse({}).success).toBe(true);
    expect(response.safeParse({ claudePermissionMode: 'manual' }).success).toBe(true);
    expect(response.safeParse({ claudePermissionMode: 'off' }).success).toBe(false);
    for (const ok of ['manual', 'acceptEdits', null]) {
      expect(setWorkspaceConfigInputValue.safeParse({ agentDefaults: { claudePermissionMode: ok } }).success, String(ok)).toBe(true);
    }
    for (const bad of ['off', 'auto']) {
      expect(setWorkspaceConfigInputValue.safeParse({ agentDefaults: { claudePermissionMode: bad } }).success, bad).toBe(false);
    }
    // Project PUT: 'off' is the explicit opt-out; null deletes the key.
    for (const ok of ['manual', 'acceptEdits', 'off', null]) {
      expect(setConfigInputValue.safeParse({ claudePermissionMode: ok }).success, String(ok)).toBe(true);
    }
    expect(setConfigInputValue.safeParse({ claudePermissionMode: 'auto' }).success).toBe(false);
    // Project GET: the EFFECTIVE mode (never 'off') plus whether the repo file holds an own key.
    const shape = configResponseValue.shape;
    expect(shape.claudePermissionMode.safeParse('off').success).toBe(false);
    expect(shape.claudePermissionMode.safeParse(null).success).toBe(true);
    expect(shape.claudePermissionModeOwn.safeParse(true).success).toBe(true);
    expect(shape.claudePermissionModeOwn.safeParse(null).success).toBe(false);
  });

  it('names a default-model key for every runner', () => {
    // The `models` keys are spelled by hand, so a new runner would otherwise drift it silently (#1234).
    const models = workspaceConfigResponseValue.shape.agentDefaults.shape.models.unwrap();
    expect(Object.keys(models.shape).sort()).toEqual([...runnerSchema.options].sort());
  });
});
