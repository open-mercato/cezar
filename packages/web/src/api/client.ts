import { apiKeyProblemResponseSchema, type ApiKeyConnectionInput, type ApiKeyRecheckInput, type CreateApiKeyAccountInput, type SignOutApiKeyAccountResponse } from '@open-mercato/cezar-api-client'
import type { GithubAssetResponse, GithubMergeInput } from '@open-mercato/cezar-api-client'
import { desktopForgeOptions, desktopReviewReceiptOptions } from './review-receipts'
import type { GoalReviewReceiptInput, TaskReviewReceiptResponse } from '@open-mercato/cezar-api-client'
import type { z } from 'zod'
import type {
  lifecycleListResponseSchema, lifecycleDetailResponseSchema, lifecycleOperationResponseSchema,
  lifecyclePreviewInputSchema, lifecycleListQuerySchema, LifecycleOutputResponse,
  LifecyclePreviewResponse, LifecycleActionInput, StartLifecycleRemovalInput,
} from '@open-mercato/cezar-api-client'
import { AGENT_SETUP_FORCE_HEADER, AGENT_SETUP_JOINED_HEADER, AGENT_SETUP_LATEST_HEADER, cancelResponseSchema, deferredAlreadyStartedSchema, trackerReadScope, resolveApiUrl, workspaceBrandingLogoResponseSchema } from '@open-mercato/cezar-api-client'
import type {
  DetectedUrlsResponse,
  DiscoveredCommandsResponse,
  StartAppSet,
  StartAppState,
  TerminalCreateInput,
  TerminalOutput,
  TerminalSession,
  TerminalState,
  TerminalsBusyResponse,
  WorkspaceLayouts,
  WorkspaceLayoutsResponse,
} from '@open-mercato/cezar-api-client'
import type { TaskActionSurface, TrackerAutomationOptions } from '@open-mercato/cezar-api-client'
import type { LoginSession, LoginSessionInput, LoginSessionStartInput } from '@open-mercato/cezar-api-client'
import { trackerWatchHandleSchema, trackerWatchSnapshotSchema, type TrackerWatchInput } from "@open-mercato/cezar-api-client"
import type {
  AgentConfigFileContent,
  AgentAccountDetailsResponse,
  AgentAccountStatusResponse,
  AgentProfileResponse,
  AgentProfileSelectionsResponse,
  AgentProfilesResponse,
  CreateAgentProfileInput,
  OpenAgentAccountFileInput,
  OpenAgentAccountFileResponse,
  RemoveAgentProfileResponse,
  SelectAgentProfileInput,
  UpdateAgentProfileInput,
  AgentFallbackPolicy,
  GetAgentFallbackPolicyQuery,
  PutAgentFallbackPolicy,
  AutomationsResponse,
  AutomationCheck,
  AutomationCheckQueuedResponse,
  AutomationEnableInput,
  AutomationLogResponse,
  AutomationResponse,
  AutomationRetryResponse,
  AutomationRunResponse,
  AutomationScriptFilesResponse,
  PrepareTryInput,
  PrepareTryResponse,
  AutomationWork,
  AutomationCancelQueuedResponse,
  AutomationTemplatesResponse,
  AutomationsFile,
  AutomationImportInput,
  AutomationImportPreview,
  AutomationImportPreviewInput,
  AutomationImportResult,
  CreateAutomationInput,
  UpdateAutomationInput,
  SetAutomationReportInput,
  AgentConfigListing,
  ApiRun,
  ArchiveFinishedResponse,
  BulkRunsResponse,
  MarkAllReadResponse,
  CancelAutoResumeResponse,
  CancelResponse,
  ChangesPayload,
  RunArtifactsResponse,
  ArtifactsBySubjectResponse,
  ProjectAssetsResponse,
  ImpactSubjectInput,
  StartImpactInput,
  StartImpactResponse,
  CheckoutProjectInput,
  CodeHostCheck,
  CodeHostCheckInput,
  CodeHostLoginInput,
  CodeHostLoginState,
  CodeHostResponse,
  CreateProjectInput,
  GithubOwnersResponse,
  ConfigResponse,
  ReclaimWorktreesResponse,
  RemoveWorktreeResponse,
  WorktreesResponse,
  ContinueResponse,
  CreatePrResponse,
  AdoptPrResponse,
  CreateRunInput,
  CreateRunResponse,
  DeleteDraftResponse,
  DeleteRunResponse,
  DeleteWorkflowResponse,
  DraftEntry,
  DraftImage,
  DraftImageContent,
  DraftImageInput,
  RunDraftsResponse,
  SetRunDraftInput,
  FinishResponse,
  StartNowResponse,
  LandResponse,
  FsBrowseResponse,
  GithubLoginState,
  InitProjectGitResponse,
  PublishProjectGithubInput,
  PublishProjectGithubResponse,
  RepoSuggestionsResponse,
  GitCommitResponse,
  GitPushResponse,
  GitStatusResponse,
  GithubChecksData,
  GithubSearchData,
  GithubRefStatusData,
  GithubCommentsData,
  GithubReviewCommentsData,
  GithubReviewReplyResponse,
  GithubData,
  GithubMergeResponse,
  GithubPrMergeStateResponse,
  GithubPrChangesData,
  GithubReviewThreads,
  GroupResponse,
  HealthResponse,
  HostUsage,
  AttachmentEntry,
  AttachmentInput,
  DeleteUploadResponse,
  StagedUpload,
  LaunchKeyResponse,
  MessageInput,
  EditQueuedMessageResponse,
  MessageResponse,
  RemoveQueuedMessageResponse,
  OpenInCliResponse,
  OpenProjectInResponse,
  OpenTargetsResponse,
  ParsedWorkflow,
  PatchRunInput,
  PickVariantResponse,
  PlanResponse,
  AgentSetupProvider,
  AgentSetupAction,
  AgentSetupSession,
  AgentSetupState,
  ProviderConnectResponse,
  ProviderUpdateResponse,
  ProviderId,
  ProviderStatusResponse,
  ProjectsResponse,
  RegisterProjectResponse,
  RemoveProjectResponse,
  UpdateProjectInput,
  UpdateProjectResponse,
  RemoveTodoResponse,
  RepoBranchResponse,
  RepoSync,
  RepoSyncActionResponse,
  RepoCommitPayload,
  RunCommitsResponse,
  RunHistoryContext,
  RunHistoryPage,
  RepoResponse,
  RepoTree,
  Runner,
  ModelDiscoveryRunner,
  RunnerModelCatalogResponse,
  RunRecord,
  RunsIndexQuery,
  RunsIndexResponse,
  StarCountPayload,
  DesignProxyRequest,
  DesignProxyResponse,
  PreviewHeartbeatRequest,
  PreviewHeartbeatResponse,
  SetTelemetryConsentInput,
  TelemetryConsentPayload,
  WorktreeEntry,
  SaveWorkflowInput,
  SaveWorkflowResponse,
  SaveWorkflowGraphInput,
  ValidateWorkflowGraphResponse,
  WorkflowGraph,
  WorkflowNodeCatalogResponse,
  SetConfigInput,
  SetConfigResponse,
  SetAgentConfigInput,
  SetWorkspaceConfigInput,
  SetWorkspaceUiStateInput,
  ImportableSkill,
  Skill,
  StartTodoInput,
  StartTodoResponse,
  TodoItem,
  UiState,
  PatchPromptTemplatesInput,
  WorkflowsResponse,
  WorkspaceConfigResponse,
  WorkspaceUiState,
  SkillsUpdateState,
  SelfUpdateDevelopment,
  SelfUpdateStatus,
  UpdateChannel,
  TrackerAssociation,
  TrackerAssociationInput,
  TrackerAssociationResponse,
  TrackerAssociationSavedResponse,
  TrackerCandidatesResponse,
  TrackerClearedResponse,
  TrackerItemResponse,
  TrackerItemsResponse,
  TrackerKind, TrackerConnectionInput, TrackerConnectionResponse, TrackerSharedConnectionsResponse,
  SecretsList, SecretValueInput,
  E2eStatus, E2eSetupInput, E2eSetupResponse,
  ManagerJobRunResponse,
} from '@open-mercato/cezar-api-client'
import { parseProviderStatusResponse } from '@/lib/provider-status'
import {
  API_PREFIX,
  apiPath,
  createCezarClient,
  getApiBaseUrl,
  getApiScope,
  queryScope,
  runHistoryContextSchema,
  managerJobRunResponseSchema,
  runHistoryPageSchema,
  runUserMessagesSchema,
  artifactsBySubjectResponseSchema,
  githubOwnersResponseSchema,
  githubReviewThreadsSchema,
  projectAssetsResponseSchema,
} from '@open-mercato/cezar-api-client'
import type { Ok, OkJson, RunUserMessages } from '@open-mercato/cezar-api-client'
import type { ClientResponse } from 'hono/client'
import type { ResponseFormat } from 'hono/types'
import type { AppType } from '@open-mercato/cezar/app-type'
import type { CreateTaskTagInput, PatchTaskTagInput, RunTagsDeltaInput, RunTagsResponse, TaskTag, TaskTagsList } from '@open-mercato/cezar-api-client'
import { SID_HEADER, sid, uuidv7 } from '@/lib/sid'
import { noteFailedRequest } from '@/lib/failed-request'
import { forgetTaskDrafts } from '@/lib/chat-drafts'
import { BUILD_HEADER, diskBuildFromHeaders, noteServerBuild } from '@/lib/build-identity'
import { answeredByCezar, connectionStatus, nativeConnectionStatus } from './connection-status'

/**
 * The cockpit's client for its own HTTP API.
 *
 * Same-origin by construction: the Hono server serves this bundle and owns `/api/v1/*`, and the
 * Vite dev server proxies `/api` to it. So every URL here is root-relative — there is no base
 * URL to configure and no cross-origin case to get wrong.
 *
 * Calls name a ROUTE (`/runs/:id/diff`), never a URL: `apiPath` (api-client) adds the version
 * and, when a project scope is active, the `/p/<id>` segment. That is why the version appears
 * once in this repo rather than at every call site. `runFileRawUrl` is the one URL this module
 * hands out instead of fetching itself, so it resolves the route at build time.
 *
 * This module is the boundary. It parses responses, turns every non-2xx into an `ApiError`
 * carrying the server's own words, and does nothing else: no caching, no retries, no
 * reconnect. Freshness is SSE's job and TanStack Query's (queries.ts, and Step 3.2's reconcile).
 *
 * Every call goes through the typed client (`cez`/`unwrap` below), which checks the route against
 * the server's own handlers. Three functions keep their own `fetch` for a reason `hc` cannot
 * express, and each says which in its own comment: `registerProject` (a 409 is a SUCCESS for the
 * add-project flow), `requestText` (the routes that answer `text/plain`), and `runFileRawUrl`
 * (a URL handed to an `<img>`, never fetched). All of them end in the same `ApiError` contract,
 * so a caller cannot tell which path a given function uses.
 */

/**
 * A failed API call.
 *
 * `message` is the server's `{ error }` verbatim wherever it sent one, because it writes those
 * for the person reading them — "run is active — cancel it first", "no terminal emulator
 * found". Rewording them here would be inventing a worse error. The extras are the fields the
 * server pairs with specific 409s so the UI can offer the manual way out.
 */
export class ApiError extends Error {
  /** HTTP status, or 0 when the request never reached the server (offline, server stopped). */
  readonly status: number
  /** `POST /api/runs/:id/pr`: the `git merge <branch>` to run by hand when the PR failed. */
  readonly manual?: string
  /** `POST /api/runs/:id/open-in-cli`: the resume command, when no terminal could be opened. */
  readonly command?: string
  /** A cancellation lost to launch; links survive removal of the scheduled entry. */
  readonly runIds?: import('@open-mercato/cezar-api-client').DeferredAlreadyStarted['runIds']
  /** `POST /api/workflows`: the file is already there — the caller may retry with `overwrite`. */
  readonly exists?: boolean
  /** The machine-readable `{ code }` some families pair with `error` (chat routes: `rate_limited`, `bot_conflict`). */
  readonly code?: string

  constructor(
    status: number,
    message: string,
    extras: { manual?: string; command?: string; exists?: boolean; code?: string; runIds?: import('@open-mercato/cezar-api-client').DeferredAlreadyStarted['runIds']; cause?: unknown } = {},
  ) {
    super(message, extras.cause !== undefined ? { cause: extras.cause } : undefined)
    this.name = 'ApiError'
    this.status = status
    this.manual = extras.manual
    this.command = extras.command
    this.exists = extras.exists
    this.code = extras.code
    this.runIds = extras.runIds
  }
}

export type ReadOptions = {
  /** Wired to TanStack Query's per-query signal, so an unmounted view stops its fetch. */
  signal?: AbortSignal
}

type Json = Record<string, unknown>

/** JSON.parse that answers "not JSON" instead of throwing — an error body is untrusted input:
 *  a proxy's HTML 502 page is as likely as the server's own `{ error }`. */
function parseJson(body: string): unknown {
  try {
    return JSON.parse(body) as unknown
  } catch {
    return undefined
  }
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** Build the ApiError for a non-2xx, preferring the server's own message. */
/** A 413 with no `{ error }` is a proxy's page — cezar's own answers are JSON (#1735). */
const PAYLOAD_TOO_LARGE_MESSAGE =
  'the request was too large for the server, or for a proxy in front of it — attach fewer or smaller files, or raise the proxy body limit (nginx: client_max_body_size 32m)'

function errorFor(status: number, statusText: string, body: string): ApiError {
  const parsed = parseJson(body)
  const json: Json = parsed && typeof parsed === 'object' ? (parsed as Json) : {}
  const message =
    str(json.error) ??
    // No `{ error }` — a proxy error page, an empty body, a crash. Say what we know rather
    // than leak a page of HTML into a toast.
    (status === 413 ? PAYLOAD_TOO_LARGE_MESSAGE : `${status} ${statusText || 'request failed'}`.trim())
  const started = status === 409 ? deferredAlreadyStartedSchema.safeParse(parsed) : undefined
  return new ApiError(status, message, {
    ...(started?.success ? { runIds: started.data.runIds } : {}),
    manual: str(json.manual),
    command: str(json.command),
    exists: typeof json.exists === 'boolean' ? json.exists : undefined,
    code: str(json.code),
  })
}

/**
 * The typed client over the same service (`@open-mercato/cezar-api-client`).
 *
 * Routes are being moved onto this one at a time. What it buys is compile-time checking of the
 * path, the request body and the response shape against the server's OWN handlers — the thing
 * the hand-written DTOs in this package approximate by hand and can drift from.
 *
 * It does NOT replace this module. `client.ts` stays the boundary: it owns `ApiError` (with the
 * server's own words), the credentials policy, and the non-JSON-body case. The typed client
 * only builds and sends the request; `unwrap` applies the same answer contract to whatever
 * comes back, so a migrated call behaves identically to a hand-written one.
 *
 * Not every route is ready. A handler that returns a loose type (`/health` answers
 * `Record<string, unknown>`) infers a weaker response than the DTO it replaces, so those wait
 * until the server tightens its own return types.
 */
export const cez = createCezarClient<AppType>({
  // The base URL is resolved per request, not baked in at construction: this module is imported
  // before `main.tsx` configures it, and a `<meta>`-configured deployment must still take
  // effect. `hc` builds a root-relative URL, so prefixing here is the whole job.
  fetch: (input: string | URL | Request, init?: RequestInit) =>
    fetchOrThrow(withApiBase(String(input)), init),
})

/**
 * Prefix a root-relative URL the typed client built with the configured service origin.
 *
 * Also the one place the two request paths are reconciled on the wire. `hc` appends a `?` for
 * any `query` argument it is given, even one whose every value was optional and absent — an
 * equivalent URL, but not the one `apiPath` writes, and the stubs in this app's tests match on
 * the path they see.
 */
function withApiBase(url: string): string {
  const path = unscoped(url.endsWith('?') ? url.slice(0, -1) : url)
  return path.startsWith('/') ? `${getApiBaseUrl()}${path}` : path
}

/** The scoped spelling `hc` always builds for a project-scoped route, with no project mounted. */
const DEFAULT_SCOPE = `${API_PREFIX}/p/default`

/**
 * Drop the `/p/default` segment when no project scope is active.
 *
 * `hc` paths are static: a project-scoped route is spelled `p[':projectId']` at every call site
 * and the active scope goes in as `queryScope()`, which answers `'default'` when there is none.
 * That keeps ONE code path per call (the alternative was a branch per call), and the server
 * reserves `default` as the alias for the boot project, so both spellings reach the same handler.
 *
 * They are not the same URL, though, and this module's other half (`apiPath`) emits the
 * unprefixed one when unscoped. Normalising here — the single point every typed-client request
 * passes through — is what keeps an unscoped request byte-identical whichever half sent it, so
 * migrating a route never moves it on the wire.
 */
function unscoped(url: string): string {
  if (getApiScope() !== null || !url.startsWith(DEFAULT_SCOPE)) return url
  const rest = url.slice(DEFAULT_SCOPE.length)
  // Only a whole segment: a project genuinely called `default-ish` must keep its own prefix.
  return rest === '' || rest.startsWith('/') || rest.startsWith('?') ? `${API_PREFIX}${rest}` : url
}

/**
 * Apply this module's answer contract to a Response the typed client produced.
 *
 * Same three outcomes as `request()`: a non-2xx becomes an `ApiError` carrying the server's own
 * message, a non-JSON body becomes an `ApiError` naming the URL, anything else is the parsed
 * value — whose type the caller gets from the route, not from a hand-written declaration.
 */
/** The per-request options `hc` takes, from this module's `ReadOptions`. */
const init = (opts?: ReadOptions) => ({ init: { signal: opts?.signal } })

/**
 * Accepts a route that answers more than one FORMAT — `/repo/commit/:sha` serves a structured
 * payload or a raw blob on the same path, `/runs/:id/files` a listing or image bytes — and reads
 * the JSON branch. `OkJson` keeps that from becoming a hole: a route with no JSON branch at all
 * resolves to a branded error type rather than to `never`, which would have been assignable to
 * every caller's declared return type and failed only at runtime.
 */
/**
 * A response's body, where a connection that drops AFTER the headers is the same `ApiError(0)` as
 * one that never answered — not the bare `TypeError: Failed to fetch` it would otherwise escape
 * `fetchOrThrow` as (telemetry 2e454012), unreported and never retried.
 */
async function readBody(res: { text(): Promise<string>; url: string }): Promise<string> {
  try {
    return await res.text()
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause
    noteFailedRequest(res.url, undefined, 0, undefined, cause)
    throw new ApiError(0, `cannot reach the cezar server (${res.url})`, { cause })
  }
}

export async function unwrap<R extends ClientResponse<unknown, number, ResponseFormat>>(
  res: R,
  label: string,
): Promise<OkJson<R>> {
  const body = await readBody(res)
  if (!res.ok) throw errorFor(res.status, res.statusText, body)
  const parsed = parseJson(body)
  if (parsed === undefined) {
    throw new ApiError(res.status, `the cezar server answered ${label} with a non-JSON body`)
  }
  return parsed as OkJson<R>
}

/**
 * The `safeParse` half of a contract schema, spelled structurally.
 *
 * Keeps this package free of a direct `zod` dependency: the schemas arrive through the
 * api-client barrel as runtime values (`contract-pipeline.test.ts` pins that), and this is the
 * only part of them `unwrapValidated` uses.
 */
type ResponseValidator<T> = {
  safeParse: (value: unknown) => { success: true; data: T } | { success: false }
}

/**
 * `unwrap`, plus the shape check its cast cannot make.
 *
 * `unwrap` ends in `parsed as OkJson<R>` — a compile-time claim about a body the server sent at
 * runtime. For most routes the claim is harmless: a caller reading a missing field gets
 * `undefined` and renders nothing. The history routes are different — `useRunHistory` iterates
 * `page.events`, so a 200 whose body is not a page throws a `TypeError` mid-render and takes the
 * session view down with it, bypassing the hook's own full-replay fallback (which only triggers
 * on a REJECTED query). Validating here turns that body into the same `ApiError` a non-JSON body
 * already produces, so the malformed case degrades exactly like the unreachable one.
 *
 * Its own server cannot produce such a body (`contract-parity.test.ts` pins both response types
 * to these schemas) — this guards the boundary against a proxy, a stale server, or a stub.
 */
async function unwrapValidated<R extends ClientResponse<unknown, number, ResponseFormat>>(
  res: R,
  label: string,
  schema: ResponseValidator<OkJson<R>>,
): Promise<OkJson<R>> {
  const status = res.status
  const parsed = await unwrap(res, label)
  const result = schema.safeParse(parsed)
  if (!result.success) {
    throw new ApiError(status, `the cezar server answered ${label} with an unexpected body`)
  }
  return result.data
}

/**
 * The one `fetch` both request paths go through — hand-written and typed alike.
 *
 * Shared rather than duplicated because the two behaviours below are the contract, and a
 * migrated route that quietly lost either of them would be a regression nobody sees until a
 * server is down:
 *
 * - **Credentials.** Remote installations are commonly behind reverse-proxy Basic Auth, and
 *   every background query/mutation must reuse that authenticated browser session just like
 *   navigation does. `include` is harmless for the root-relative, same-origin paths used here.
 * - **Unreachable is an `ApiError`, not a `TypeError`.** The request never got an answer — not
 *   an HTTP failure, hence status 0 — but callers get one error type either way instead of two.
 *   An abort is re-thrown untouched: that is the caller cancelling, not the server failing.
 */
async function fetchOrThrow(url: string, init?: RequestInit): Promise<Response> {
  try {
    // The device id rides every request, so whatever this device does server-side (start a
    // task, hit an error) is attributed to it — see lib/sid.ts.
    const headers = new Headers(init?.headers)
    headers.set(SID_HEADER, sid())
    const res = await fetch(url, { ...init, headers, credentials: 'include' })
    noteServerBuild(res.headers?.get(BUILD_HEADER) ?? null, diskBuildFromHeaders(res.headers))
    nativeConnectionStatus.fromResponse(res)
    connectionStatus.requestSettled(answeredByCezar(res.status))
    if (!res.ok) noteFailedRequest(url, init?.method, res.status, init?.body)
    return res
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause
    connectionStatus.requestSettled(false)
    noteFailedRequest(url, init?.method, 0, init?.body, cause)
    throw new ApiError(0, `cannot reach the cezar server (${url})`, { cause })
  }
}

async function send(path: string, init: RequestInit): Promise<Response> {
  // Resolved here so the error names the URL that actually failed, not the route the caller
  // asked for — "cannot reach /health" would send someone looking for the wrong thing.
  return fetchOrThrow(apiPath(path), init)
}

/**
 * For the endpoints that answer `text/plain` (diffs, the handoff journal).
 *
 * These say so in `Accept`. Two of the server's routes now negotiate the representation from that
 * header when no query flag decides it (`/repo/commit/:sha`, `/runs/:id/files`), and a reader that
 * wants text should ASK for text rather than rely on a default — `fetch` would otherwise send
 * `*<slash>*`, which those routes deliberately read as "no preference". None of the callers here
 * is on a negotiating route today; the header is what keeps that true if one ever moves.
 */
async function requestText(path: string, init: RequestInit = {}): Promise<string> {
  const headers = new Headers(init.headers)
  headers.set('accept', 'text/plain')
  const res = await send(path, { ...init, headers })
  const body = await readBody(res)
  if (!res.ok) throw errorFor(res.status, res.statusText, body)
  return body
}

const runPath = (id: string, suffix = ''): string => `/runs/${encodeURIComponent(id)}${suffix}`

// ---- reads --------------------------------------------------------------------------------

/** Version, update check, repo/branch, and the tool probes behind the Tools menu. */
export async function getHealth(opts?: ReadOptions): Promise<HealthResponse> {
  return unwrap(await cez.api.v1.health.$get({}, init(opts)), '/health')
}

/** cezar's own GitHub star count, behind the sidebar's ⭐ ask. Workspace-level: the number is
 *  about cezar, never about the project on screen. `available: false` is the ordinary offline
 *  answer and the chip renders nothing for it. */
export async function getStarCount(opts?: ReadOptions): Promise<StarCountPayload> {
  return unwrap(await cez.api.v1['star-count'].$get({}, init(opts)), '/star-count')
}

/**
 * The Design Mode proxy origin for a loopback dev server (`POST /api/v1/preview/design-proxy`).
 * Idempotent, so the Preview tab asks before every load instead of tracking whether its proxy is
 * still alive. Workspace-level — the dev server belongs to the machine, not to the project.
 */
export async function openDesignProxy(input: DesignProxyRequest): Promise<DesignProxyResponse> {
  return unwrap(await cez.api.v1.preview['design-proxy'].$post({ json: input }), '/preview/design-proxy')
}

/** The Preview tab still shows this loopback address (`POST /api/v1/preview/heartbeat`), so the
 *  idle process stop spares its dev server. Workspace-level, like the design proxy. */
export async function sendPreviewHeartbeat(input: PreviewHeartbeatRequest): Promise<PreviewHeartbeatResponse> {
  return unwrap(await cez.api.v1.preview.heartbeat.$post({ json: input }), '/preview/heartbeat')
}

/** The opt-in telemetry answer (`~/.cezar/config.json`), behind the consent bar and
 *  Settings → Privacy. */
export async function getTelemetryConsent(opts?: ReadOptions): Promise<TelemetryConsentPayload> {
  return unwrap(await cez.api.v1.telemetry.consent.$get({}, init(opts)), '/telemetry/consent')
}

export async function putTelemetryConsent(input: SetTelemetryConsentInput): Promise<TelemetryConsentPayload> {
  return unwrap(await cez.api.v1.telemetry.consent.$put({ json: input }), '/telemetry/consent')
}

/** Host-local catalog for one discovery runner (`claude`, `codex`, `opencode`, `cursor` — #794, #784).
 *  Workspace-level: one CLI/account serves every project. */
export async function getRunnerModels(
  runner: ModelDiscoveryRunner,
  opts?: ReadOptions & { refresh?: boolean },
): Promise<RunnerModelCatalogResponse> {
  const query: { runner: ModelDiscoveryRunner; refresh?: string } = { runner }
  if (opts?.refresh) query.refresh = '1'
  return unwrap(await cez.api.v1.models.$get({ query }, init(opts)), '/models')
}

/** Host-local authentication state shared by every project. */
export async function getProviderStatus(
  refresh = false,
  opts?: ReadOptions,
): Promise<ProviderStatusResponse> {
  return parseProviderStatusResponse(
    await unwrap(
      await cez.api.v1.providers.status.$get(
        { query: refresh ? { refresh: '1' } : {} },
        init(opts),
      ),
      '/providers/status',
    ),
  )
}

/** The bookmarklet auto-start secret (spec 011). Fetched to compare against `/new?key=` —
 *  never rendered, never logged, never put back into a URL. */
export async function getLaunchKey(opts?: ReadOptions): Promise<LaunchKeyResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId']['launch-key'].$get(
      { param: { projectId: queryScope() } },
      init(opts),
    ),
    '/launch-key',
  )
}

/** The workspace project registry (multi-project spec). Workspace-level — one registry no
 *  matter which project is active, so it has no project-scoped spelling.
 *
 *  Migrated to the typed client: the path and the response shape are checked against the
 *  server's handler, and `ProjectsResponse` here is an assertion that the inferred type still
 *  matches the DTO rather than the source of it. */
export async function getProjects(opts?: ReadOptions): Promise<ProjectsResponse> {
  return unwrap(await cez.api.v1.projects.$get({}, init(opts)), '/projects')
}

/** One directory listing for the folder picker (`GET /api/fs/browse`, step 4.1). `path`
 *  omitted means the independently configured browse root, so the dialog never has to know
 *  or duplicate that workspace setting. */
export async function browseFs(
  path?: string,
  opts?: ReadOptions & {
    /** Include dot-directories. Off by default (project folders are not hidden); ON for the
     *  agent-account picker, where EVERY candidate is one — `~/.claude-klaudiusz` and friends. */
    showHidden?: boolean
  },
): Promise<FsBrowseResponse> {
  return unwrap(
    // An absent `path` stays absent rather than becoming `?path=`: the server distinguishes
    // "no path" (the configured browse root) from an empty one only by `?? ''`, but `hc` drops
    // an `undefined` value entirely, which keeps the URL the one this call always sent. Same
    // reason `showHidden` is omitted rather than sent as `0`.
    await cez.api.v1.fs.browse.$get(
      {
        query: {
          path: path === '' ? undefined : path,
          ...(opts?.showHidden ? { showHidden: '1' } : {}),
        },
      },
      init(opts),
    ),
    '/fs/browse',
  )
}

/** The first-run "Pick a project" list (spec 2026-10-26-first-run-onboarding). */
export async function getRepoSuggestions(opts?: ReadOptions): Promise<RepoSuggestionsResponse> {
  return unwrap(await cez.api.v1.fs.repos.$get({}, init(opts)), '/fs/repos')
}

/** "Initialize git here" — a `not-git` project becomes a repository with its files committed. */
export async function initProjectGit(projectId: string): Promise<InitProjectGitResponse> {
  return unwrap(
    await cez.api.v1.projects[':projectId']['git-init'].$post({ param: { projectId: encodeURIComponent(projectId) } }),
    `/projects/${encodeURIComponent(projectId)}/git-init`,
  )
}

/** "Publish to GitHub" — a local repository with no remote becomes a new private GitHub repo. */
export async function publishProjectGithub(projectId: string, input: PublishProjectGithubInput): Promise<PublishProjectGithubResponse> {
  return unwrap(
    await cez.api.v1.projects[':projectId']['publish-github'].$post({ param: { projectId: encodeURIComponent(projectId) }, json: input }),
    `/projects/${encodeURIComponent(projectId)}/publish-github`,
  )
}

/** The GitHub device flow run by cezar: start (or join the login already waiting), poll, cancel. */
export async function startGithubLogin(): Promise<GithubLoginState> {
  return unwrap(await cez.api.v1.github.login.$post(), '/github/login')
}

export async function getGithubLogin(opts?: ReadOptions): Promise<GithubLoginState> {
  return unwrap(await cez.api.v1.github.login.$get({}, init(opts)), '/github/login')
}

export async function cancelGithubLogin(): Promise<GithubLoginState> {
  return unwrap(await cez.api.v1.github.login.$delete(), '/github/login')
}

/** Installing and signing in to an agent on the first-run page: the state, and one setup terminal. */
export async function getAgentSetup(opts?: ReadOptions & { latest?: boolean }): Promise<AgentSetupState> {
  return unwrap(
    await cez.api.v1.providers.setup.$get({}, { ...init(opts), ...(opts?.latest ? { headers: { [AGENT_SETUP_LATEST_HEADER]: '1' } } : {}) }),
    '/providers/setup',
  )
}

/** `joined` (client-side only, from a response header) marks a session someone else started. */
export async function startAgentSetup(provider: AgentSetupProvider, action: AgentSetupAction, force?: boolean): Promise<AgentSetupSession & { joined?: true }> {
  const res = await cez.api.v1.providers.setup.sessions.$post({ json: { provider, action } }, force ? { headers: { [AGENT_SETUP_FORCE_HEADER]: '1' } } : undefined)
  const joined = res.headers.get(AGENT_SETUP_JOINED_HEADER) === '1'
  const session = await unwrap(res, '/providers/setup/sessions')
  return joined ? { ...session, joined: true } : session
}

export async function readAgentSetup(sessionId: string, cursor: number): Promise<TerminalOutput> {
  return unwrap(
    await cez.api.v1.providers.setup.sessions[':sessionId'].output.$get({ param: { sessionId }, query: { cursor: String(cursor) } }),
    `/providers/setup/sessions/${sessionId}/output`,
  )
}

export async function writeAgentSetup(sessionId: string, data: string): Promise<void> {
  await unwrap(
    await cez.api.v1.providers.setup.sessions[':sessionId'].input.$post({ param: { sessionId }, json: { data } }),
    `/providers/setup/sessions/${sessionId}/input`,
  )
}

export async function resizeAgentSetup(sessionId: string, cols: number, rows: number): Promise<void> {
  await unwrap(
    await cez.api.v1.providers.setup.sessions[':sessionId'].resize.$post({ param: { sessionId }, json: { cols, rows } }),
    `/providers/setup/sessions/${sessionId}/resize`,
  )
}

export async function cancelAgentSetup(sessionId: string): Promise<void> {
  await unwrap(
    await cez.api.v1.providers.setup.sessions[':sessionId'].$delete({ param: { sessionId } }),
    `/providers/setup/sessions/${sessionId}`,
  )
}

/** The authoritative run list — sorted newest-first by the server. */
export async function getRuns(opts?: ReadOptions): Promise<ApiRun[]> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs.$get({ param: { projectId: queryScope() }, query: {} }, init(opts)),
    '/runs',
  )
}

/** One project's run list by EXPLICIT id (`GET /api/p/:projectId/runs`, step 3.3): the sidebar
 *  reads non-active projects' tasks, which the active-scope `send()` prefix cannot reach. An
 *  already-`/api/p/`-prefixed path passes through `apiPath` untouched, so this stays
 *  correct whatever scope is mounted. */
export async function getProjectRuns(projectId: string, opts?: ReadOptions): Promise<ApiRun[]> {
  return unwrap(await cez.api.v1.p[':projectId'].runs.$get({ param: { projectId }, query: {} }, init(opts)), '/runs')
}

/** The cross-project task index (`GET /api/v1/workspace/runs-index`) — what lets ⌘K find a task
 *  without knowing which project it lives in. Workspace-level like the registry, so it has no
 *  project-scoped spelling and never takes `queryScope()`. */
export async function getRunsIndex(opts?: ReadOptions): Promise<RunsIndexResponse> {
  return unwrap(await cez.api.v1.workspace['runs-index'].$get({ query: {} }, init(opts)), '/workspace/runs-index')
}

/** The All tasks view's page: filtered, cursor-paged and counted server-side (spec all-tasks Variant A). */
export async function getRunsIndexPage(query: RunsIndexQuery, opts?: ReadOptions): Promise<RunsIndexResponse> {
  return unwrap(await cez.api.v1.workspace['runs-index'].$get({ query: { paged: '1', ...query } }, init(opts)), '/workspace/runs-index')
}

/** `projectScope`: a caller outside the run's project (the goal view's branch list) names it. */
export async function getRun(id: string, opts?: ReadOptions, projectScope = queryScope()): Promise<ApiRun> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].$get(
      { param: { projectId: projectScope, id: encodeURIComponent(id) } },
      init(opts),
    ),
    runPath(id),
  )
}

/**
 * The same read by EXPLICIT project — the twin of `getRun`, for the reason `archiveProjectRun`
 * spells out: the global Tasks page stands outside every `/p/:projectId`, so `queryScope()` would
 * name the BOOT project for a row that belongs to another one. It is also the only way that page
 * can learn a run's steps: its own index ships a deliberately slim entry (no `steps`, no
 * `runner`), and whether a finished task can be reopened is a question only the full record
 * answers.
 */
export async function getProjectRun(projectId: string, id: string, opts?: ReadOptions): Promise<ApiRun> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].$get(
      { param: { projectId, id: encodeURIComponent(id) } },
      init(opts),
    ),
    runPath(id),
  )
}

export async function getReviewThreads(projectId: string, runId: string, prUrl?: string, opts?: ReadOptions): Promise<GithubReviewThreads> {
  return unwrapValidated(
    await cez.api.v1.p[':projectId'].runs[':id']['review-threads'].$get({
      param: { projectId, id: encodeURIComponent(runId) },
      query: { prUrl },
    }, init(opts)),
    '/runs/:id/review-threads',
    githubReviewThreadsSchema,
  )
}

/** One reverse-paged history page. Validated (not merely cast) because `useRunHistory` iterates
 *  `events`: see `unwrapValidated`. */
export async function getRunHistory(
  id: string,
  cursor?: string,
  opts?: ReadOptions,
): Promise<RunHistoryPage> {
  return unwrapValidated(
    await cez.api.v1.p[':projectId'].runs[':id'].history.$get(
      {
        param: { projectId: queryScope(), id: encodeURIComponent(id) },
        query: { ...(cursor !== undefined ? { cursor } : {}) },
      },
      init(opts),
    ),
    `${runPath(id)}/history`,
    runHistoryPageSchema,
  )
}

/** The user's own messages in a run, for the "your messages" list (spec 2026-11-17-my-message-navigation). */
export async function getRunUserMessages(id: string, opts?: ReadOptions): Promise<RunUserMessages> {
  return unwrapValidated(
    await cez.api.v1.p[':projectId'].runs[':id']['user-messages'].$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) } },
      init(opts),
    ),
    `${runPath(id)}/user-messages`,
    runUserMessagesSchema,
  )
}

/** The compact current-state context for a run. Validated for the same reason as the page above. */
export async function getRunHistoryContext(id: string, opts?: ReadOptions): Promise<RunHistoryContext> {
  return unwrapValidated(
    await cez.api.v1.p[':projectId'].runs[':id']['history-context'].$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) } },
      init(opts),
    ),
    `${runPath(id)}/history-context`,
    runHistoryContextSchema,
  )
}

export async function getUiState(opts?: ReadOptions): Promise<UiState> {
  return unwrap(
    await cez.api.v1.p[':projectId']['ui-state'].$get(
      { param: { projectId: queryScope() } },
      init(opts),
    ),
    '/ui-state',
  )
}

export async function getWorkflows(opts?: ReadOptions): Promise<WorkflowsResponse> {
  return getWorkflowsForProject(queryScope(), opts)
}

export async function getWorkflowsForProject(projectId: string, opts?: ReadOptions): Promise<WorkflowsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].workflows.$get(
      { param: { projectId } },
      init(opts),
    ),
    '/workflows',
  )
}

export async function getSkills(opts?: ReadOptions): Promise<Skill[]> {
  return getSkillsForProject(queryScope(), opts)
}

export async function getSkillsForProject(projectId: string, opts?: ReadOptions): Promise<Skill[]> {
  return unwrap(
    await cez.api.v1.p[':projectId'].skills.$get(
      // `query` is required once the route declares one, even when every key in it is optional
      // — `hc` drops the empty search string, so the URL is the one this call always sent.
      { param: { projectId }, query: {} },
      init(opts),
    ),
    '/skills',
  )
}

/** Wait for the server's already-started team-skill load. Used only after the fast catalog
 * read has rendered, so a cold clone never delays opening a skill picker. */
export async function getSkillsWhenReady(opts?: ReadOptions): Promise<Skill[]> {
  return unwrap(
    await cez.api.v1.p[':projectId'].skills.$get(
      { param: { projectId: queryScope() }, query: { wait: '1' } },
      init(opts),
    ),
    '/skills',
  )
}

/** Refresh the team skills repos (spec 005: clone/fetch, degrade quietly offline) and answer
 *  the merged catalog — the Settings → Skills "Refresh" button. */
export async function refreshSkills(): Promise<Skill[]> {
  return unwrap(
    await cez.api.v1.p[':projectId'].skills.refresh.$post({ param: { projectId: queryScope() } }),
    '/skills/refresh',
  )
}

/** Full definitions from the default (vendor) repo — every skill the catalog can preview,
 *  regardless of enabled state. Empty once a repo configures its own `skillsRepos`. */
export async function getImportableSkills(opts?: ReadOptions): Promise<ImportableSkill[]> {
  return unwrap(
    await cez.api.v1.p[':projectId'].skills.importable.$get(
      { param: { projectId: queryScope() }, query: {} },
      init(opts),
    ),
    '/skills/importable',
  )
}

/** Wait for the server's already-started team-skill load before listing importable skills —
 *  the same cold-cache convergence as `getSkillsWhenReady`, off the panel's first render. */
export async function getImportableSkillsWhenReady(opts?: ReadOptions): Promise<ImportableSkill[]> {
  return unwrap(
    await cez.api.v1.p[':projectId'].skills.importable.$get(
      { param: { projectId: queryScope() }, query: { wait: '1' } },
      init(opts),
    ),
    '/skills/importable',
  )
}

export async function getTodos(opts?: ReadOptions): Promise<TodoItem[]> {
  return unwrap(
    await cez.api.v1.p[':projectId'].todos.$get({ param: { projectId: queryScope() } }, init(opts)),
    '/todos',
  )
}

export async function getRepo(opts?: ReadOptions): Promise<RepoResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].repo.$get({ param: { projectId: queryScope() } }, init(opts)),
    '/repo',
  )
}

/** The Settings → Agents knobs in one read (`GET /api/config`, additive R6 route). */
export async function getConfig(opts?: ReadOptions, projectScope = queryScope()): Promise<ConfigResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].config.$get({ param: { projectId: projectScope } }, init(opts)),
    '/config',
  )
}

/** The selected project's agent-owned config catalog and current file state. */
export async function getAgentConfig(opts: ReadOptions = {}): Promise<AgentConfigListing> {
  return unwrap(
    await cez.api.v1.p[':projectId']['agent-config'].$get(
      { param: { projectId: queryScope() } },
      init(opts),
    ),
    '/agent-config',
  )
}

/** One selected-project config file's raw contents and optimistic version. */
export async function getAgentConfigFile(
  id: string,
  opts: ReadOptions = {},
): Promise<AgentConfigFileContent> {
  return unwrap(
    await cez.api.v1.p[':projectId']['agent-config'][':id'].$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) } },
      init(opts),
    ),
    `/agent-config/${encodeURIComponent(id)}`,
  )
}

/** Save inside the selected project scope; send() adds /api/p/:projectId. */
export async function putAgentConfigFile(
  id: string,
  body: SetAgentConfigInput,
): Promise<AgentConfigFileContent> {
  return unwrap(
    await cez.api.v1.p[':projectId']['agent-config'][':id'].$put({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: body,
    }),
    `/agent-config/${encodeURIComponent(id)}`,
  )
}

/** The main working tree's structured uncommitted diff vs HEAD (R5 repo view). 409 (as an
 *  ApiError with the reason) when the server runs outside a git repository. */
export async function getRepoChanges(opts?: ReadOptions): Promise<ChangesPayload> {
  return unwrap(
    await cez.api.v1.p[':projectId'].repo.changes.$get(
      { param: { projectId: queryScope() } },
      init(opts),
    ),
    '/repo/changes',
  )
}

/** The project repository's whole path index for the Git tab's Files sub-tab (#1279) — tracked
 *  plus untracked-not-ignored, sorted, with `truncated` saying whether the server capped it. One
 *  read backs both the tree and its filter, so expanding a folder and typing in the filter box
 *  cost nothing. 409 (as an ApiError) outside a git repository. */
export async function getRepoTree(opts?: ReadOptions): Promise<RepoTree> {
  return unwrap(
    await cez.api.v1.p[':projectId'].repo.tree.$get({ param: { projectId: queryScope() } }, init(opts)),
    '/repo/tree',
  )
}

/** One repository file for the Files sub-tab's viewer. Only a path the index lists is served —
 *  an ignored untracked `.env` 409s with the server's own wording, which is why this route is
 *  safe to point at the real checkout. Always the `file` member: every indexed path is a file. */
export async function getRepoFile(path: string, opts?: ReadOptions): Promise<WorktreeEntry> {
  return unwrap(
    await cez.api.v1.p[':projectId'].repo.files.$get(
      { param: { projectId: queryScope() }, query: { path } },
      init(opts),
    ),
    '/repo/files',
  )
}

/** The same-origin URL an `<img>` loads a repository image's bytes from — `runFileRawUrl`'s
 *  sibling. Same server-side protections: image extensions only, inside the size cap, `nosniff`
 *  and the no-script CSP. Handed to an `<img>`, never fetched, so it is built here. */
export function repoFileRawUrl(path: string): string {
  return apiPath(`/repo/files?path=${encodeURIComponent(path)}&raw=1`)
}

/** One commit's structured diff (R5 repo view): `?structured=1` on the legacy commit route —
 *  additive, the text-blob answer stays for the legacy UI. 409 + reason for unknown shas. */
/*  NOT on the typed client, and it is the route that cannot be: the same handler answers the
 *  legacy `text/plain` blob when `?structured=1` is absent (a protected surface —
 *  BACKWARD_COMPATIBILITY.md §2), so `hc` infers a text member alongside the JSON one — one path,
 *  two formats. `unwrap` reads the JSON branch; `OkJson` is what stops that from also silently
 *  accepting a route that has no JSON branch at all. */
export async function getRepoCommit(sha: string, opts?: ReadOptions): Promise<RepoCommitPayload> {
  return unwrap(
    await cez.api.v1.p[':projectId'].repo.commit[':sha'].$get(
      { param: { projectId: queryScope(), sha: encodeURIComponent(sha) }, query: { structured: '1' } },
      init(opts),
    ),
    '/repo/commit/:sha',
  )
}

/** A run's whole path index (`/repo/tree`'s shape, read from its worktree) — the ⌘P palette's
 *  `#` file search. 409 when the run has no working directory. */
export async function getRunTree(id: string, opts?: ReadOptions): Promise<RepoTree> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].tree.$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) } },
      init(opts),
    ),
    runPath(id, '/tree'),
  )
}

/** A run's own commits (`<base>..HEAD`, newest first) for the task's Commits tab. */
export async function getRunCommits(id: string, opts?: ReadOptions): Promise<RunCommitsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].commits.$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) } },
      init(opts),
    ),
    runPath(id, '/commits'),
  )
}

/** One of a run's commits, structured like the Changes tab. 409 for unknown shas. */
export async function getRunCommit(
  id: string,
  sha: string,
  opts?: ReadOptions,
): Promise<RepoCommitPayload> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].commit[':sha'].$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id), sha: encodeURIComponent(sha) } },
      init(opts),
    ),
    runPath(id, `/commit/${encodeURIComponent(sha)}`),
  )
}

/** Issues + PRs via the logged-in `gh`. Degrades to `{ available: false, reason }` server-side —
 *  an unreachable forge is a hint in the tab, not an ApiError. */
export async function getGithub(
  params: { limit?: number; refresh?: boolean; issuesCursor?: string; prsCursor?: string; issuesDone?: boolean; prsDone?: boolean } = {},
  opts?: ReadOptions,
): Promise<GithubData> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.$get(
      {
        param: { projectId: queryScope() },
        // `refresh: false` sends nothing at all — the server tests `=== '1'`, and a parameter we
        // do not mean is how a "false" ends up read as truthy somewhere downstream.
        query: {
          limit: params.limit === undefined ? undefined : String(params.limit),
          refresh: params.refresh ? '1' : undefined,
          issuesCursor: params.issuesCursor,
          prsCursor: params.prsCursor,
          issuesDone: params.issuesDone ? '1' : undefined,
          prsDone: params.prsDone ? '1' : undefined,
        },
      },
      init(opts),
    ),
    '/github',
  )
}

// ---- read-only issue trackers --------------------------------------------------------------

export async function getTrackerAutomationOptions(query: { search?: string; cursor?: string } = {}, opts?: ReadOptions): Promise<TrackerAutomationOptions> {
  return unwrap(await cez.api.v1.p[':projectId'].tracker['automation-options'].$get(
    { param: { projectId: queryScope() }, query }, init(opts)), '/tracker/automation-options')
}

export async function getTrackerConnection(opts?: ReadOptions): Promise<TrackerConnectionResponse> {
  return unwrap(await cez.api.v1.p[':projectId'].tracker.connection.$get(
    { param: { projectId: queryScope() } }, init(opts)), '/tracker/connection')
}
export async function saveTrackerConnection(input: TrackerConnectionInput): Promise<TrackerConnectionResponse> {
  return unwrap(await cez.api.v1.p[':projectId'].tracker.connection.$put(
    { param: { projectId: queryScope() }, json: input }), '/tracker/connection')
}
/** Shared connections (spec 2026-11-18-shared-tracker-connections): metadata only. */
export async function getTrackerSharedConnections(opts?: ReadOptions): Promise<TrackerSharedConnectionsResponse> {
  return unwrap(await cez.api.v1.p[':projectId'].tracker.connection.shared.$get(
    { param: { projectId: queryScope() } }, init(opts)), '/tracker/connection/shared')
}
export async function linkTrackerSharedConnection(id: string): Promise<TrackerConnectionResponse> {
  return unwrap(await cez.api.v1.p[':projectId'].tracker.connection.shared.$put(
    { param: { projectId: queryScope() }, json: { id } }), '/tracker/connection/shared')
}
export async function promoteTrackerConnection(): Promise<TrackerConnectionResponse> {
  return unwrap(await cez.api.v1.p[':projectId'].tracker.connection.promote.$post(
    { param: { projectId: queryScope() } }), '/tracker/connection/promote')
}
export async function removeTrackerConnection(): Promise<TrackerClearedResponse> {
  return unwrap(await cez.api.v1.p[':projectId'].tracker.connection.$delete(
    { param: { projectId: queryScope() } }), '/tracker/connection')
}

// ---- project and workspace secrets (metadata only; a value goes in once and never comes back) ----

export async function getProjectSecrets(opts?: ReadOptions): Promise<SecretsList> {
  return unwrap(await cez.api.v1.p[':projectId'].secrets.$get(
    { param: { projectId: queryScope() } }, init(opts)), '/secrets')
}
export async function getWorkspaceSecrets(opts?: ReadOptions): Promise<SecretsList> {
  return unwrap(await cez.api.v1.workspace.secrets.$get({}, init(opts)), '/workspace/secrets')
}
/** Every write answers 204, which has no body for `unwrap` to parse — only the status matters. */
async function expectNoContent(res: Response): Promise<void> {
  if (!res.ok) throw errorFor(res.status, res.statusText, await readBody(res))
}
export async function saveProjectSecret(name: string, input: SecretValueInput): Promise<void> {
  await expectNoContent(await cez.api.v1.p[':projectId'].secrets[':name'].$put(
    { param: { projectId: queryScope(), name }, json: input }))
}
export async function removeProjectSecret(name: string): Promise<void> {
  await expectNoContent(await cez.api.v1.p[':projectId'].secrets[':name'].$delete(
    { param: { projectId: queryScope(), name } }))
}
export async function saveWorkspaceSecret(name: string, input: SecretValueInput): Promise<void> {
  await expectNoContent(await cez.api.v1.workspace.secrets[':name'].$put({ param: { name }, json: input }))
}
export async function removeWorkspaceSecret(name: string): Promise<void> {
  await expectNoContent(await cez.api.v1.workspace.secrets[':name'].$delete({ param: { name } }))
}

// ---- one-click e2e setup (spec 2026-10-10-e2e-one-click-setup) ----

export async function getE2eStatus(opts?: ReadOptions): Promise<E2eStatus> {
  return unwrap(await cez.api.v1.p[':projectId'].e2e.$get(
    { param: { projectId: queryScope() } }, init(opts)), '/e2e')
}
export async function startE2eSetup(input: E2eSetupInput): Promise<E2eSetupResponse> {
  return unwrap(await cez.api.v1.p[':projectId'].e2e.setup.$post(
    { param: { projectId: queryScope() }, json: input }), '/e2e/setup')
}

export async function getTrackerAssociation(opts?: ReadOptions): Promise<TrackerAssociationResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].tracker.association.$get(
      { param: { projectId: queryScope() } },
      init(opts),
    ),
    '/tracker/association',
  )
}

export async function getTrackerCandidates(
  kind: TrackerKind,
  params: { q?: string; cursor?: string; limit?: number } = {},
  opts?: ReadOptions,
): Promise<TrackerCandidatesResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].tracker.candidates.$get(
      { param: { projectId: queryScope() }, query: { kind, q: params.q, cursor: params.cursor, limit: params.limit === undefined ? undefined : String(params.limit) } },
      init(opts),
    ),
    '/tracker/candidates',
  )
}

export async function saveTrackerAssociation(
  input: TrackerAssociationInput,
): Promise<TrackerAssociationSavedResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].tracker.association.$put({
      param: { projectId: queryScope() },
      json: input,
    }),
    '/tracker/association',
  )
}

export async function clearTrackerAssociation(): Promise<TrackerClearedResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].tracker.association.$delete({
      param: { projectId: queryScope() },
    }),
    '/tracker/association',
  )
}

export type TrackerBrowseParams = {
  association?: TrackerAssociation
  cursor?: string
  limit?: number
  refresh?: boolean
  state?: 'active' | 'all'
  labels?: readonly string[]
}

function trackerBrowseQuery(params: TrackerBrowseParams) {
  return {
    expectedScope: params.association ? trackerReadScope(params.association) : undefined,
    cursor: params.cursor,
    limit: params.limit === undefined ? undefined : String(params.limit),
    refresh: params.refresh ? ('1' as const) : undefined,
    state: params.state,
    labels: params.labels?.length ? JSON.stringify(params.labels) : undefined,
  }
}

export async function getTrackerItems(
  params: TrackerBrowseParams = {},
  opts?: ReadOptions,
): Promise<TrackerItemsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].tracker.$get(
      { param: { projectId: queryScope() }, query: trackerBrowseQuery(params) },
      init(opts),
    ),
    '/tracker',
  )
}

export async function searchTrackerItems(
  q: string,
  params: TrackerBrowseParams = {},
  opts?: ReadOptions,
): Promise<TrackerItemsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].tracker.search.$get(
      { param: { projectId: queryScope() }, query: { ...trackerBrowseQuery(params), q } },
      init(opts),
    ),
    '/tracker/search',
  )
}

export async function getTrackerItem(id: string, opts?: ReadOptions & { association?: TrackerAssociation }): Promise<TrackerItemResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].tracker[':id'].$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) }, query: { expectedScope: opts?.association ? trackerReadScope(opts.association) : undefined } },
      init(opts),
    ),
    `/tracker/${encodeURIComponent(id)}`,
  )
}

/** Lazy PR checks glyphs for on-screen rows (#664). The list call no longer ships
 *  `statusCheckRollup`; this fills the glyph in per visible PR. Degrades to
 *  `{ available: false, reason }` server-side — a missing glyph, never an ApiError. */
export async function getGithubChecks(
  prNumbers: number[],
  opts?: ReadOptions,
): Promise<GithubChecksData> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.checks.$get(
      { param: { projectId: queryScope() }, query: { prs: prNumbers.join(',') } },
      init(opts),
    ),
    '/github/checks',
  )
}

/** Search issues/PRs in ANY state (#730). `getGithub` lists the open set only, so the tab's
 *  in-memory filter cannot reach a closed or merged item — this is the fallback it calls when the
 *  local filter comes up empty. Degrades to `{ available: false, reason }` server-side. */
export async function getGithubSearch(
  kind: 'issue' | 'pr',
  query: string,
  params: { limit?: number } = {},
  opts?: ReadOptions,
): Promise<GithubSearchData> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.search.$get(
      {
        param: { projectId: queryScope() },
        // The search route validates `limit` with `z.coerce.number()`, so the typed client's
        // query input is `number | undefined` — pass the number, not a stringified copy (the
        // `/github` list route below coerces from a bare string, hence the difference).
        query: { kind, q: query, limit: params.limit },
      },
      init(opts),
    ),
    '/github/search',
  )
}

/**
 * Batched status for the PR/issue chips on screen. Takes its project EXPLICITLY, like
 * `getProjectRuns` and `archiveProjectRun` and for the same reason: the global Tasks page stands
 * outside every `/p/:projectId`, and its rows belong to different projects — `queryScope()` would
 * ask the boot project about another project's PR number and get a confident wrong answer.
 * Callers standing in one project pass their own id.
 *
 * Degrades to `{ available: false, reason }` server-side; an absent number is "nothing known",
 * which the chip renders exactly as it did before statuses existed.
 */
export async function getGithubRefStatus(
  projectId: string,
  refs: { prs?: readonly number[]; issues?: readonly number[] },
  opts?: ReadOptions,
): Promise<GithubRefStatusData> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github['ref-status'].$get(
      {
        param: { projectId },
        query: {
          // Spread conditionally: the route reads an ABSENT key as "not asked for", and an empty
          // string would be a malformed list (a 400) rather than a silent no-op.
          ...(refs.prs?.length ? { prs: refs.prs.join(',') } : {}),
          ...(refs.issues?.length ? { issues: refs.issues.join(',') } : {}),
        },
      },
      init(opts),
    ),
    '/github/ref-status',
  )
}

/** A PR's inline review comments for the task Changes tab; re-asked on the server's `recheckAfterMs`. */
export async function getGithubReviewComments(
  number: number,
  opts?: ReadOptions,
  head?: string,
): Promise<GithubReviewCommentsData> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.prs[':number']['review-comments'].$get(
      {
        param: { projectId: queryScope(), number: String(number) },
        query: head === undefined ? {} : { head },
      },
      init(opts),
    ),
    `/github/prs/${number}/review-comments`,
  )
}

/** The full comment thread for one issue/PR (#499). Degrades to `{ available: false, reason }`
 *  server-side — an unreachable thread is a one-line hint in the detail view, not an ApiError. */
export async function getGithubComments(
  kind: 'issue' | 'pr',
  number: number,
  params: { refresh?: boolean } = {},
  opts?: ReadOptions,
): Promise<GithubCommentsData> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.comments[':kind'][':number'].$get(
      {
        param: { projectId: queryScope(), kind, number: String(number) },
        // `refresh=1` is what busts the route's 60 s `commentsCache` (server.ts). Without it a
        // manual refresh re-requests and is handed the same cached object — the caller must be
        // able to say "actually go and ask gh", exactly as `getGithub` can.
        query: { refresh: params.refresh ? '1' : undefined },
      },
      init(opts),
    ),
    `/github/comments/${kind}/${number}`,
  )
}

export async function getGithubPrMergeState(
  number: number,
  params: { refresh?: boolean } = {},
  opts?: ReadOptions,
): Promise<GithubPrMergeStateResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.prs[':number']['merge-state'].$get(
      {
        param: { projectId: queryScope(), number: String(number) },
        query: { refresh: params.refresh ? '1' : undefined },
      },
      init(opts),
    ),
    `/github/prs/${number}/merge-state`,
  )
}

/** A merge card's PR in its own project, as GitHub says now: mergeability and push access. */
/** `refresh` reads GitHub past the server's merge-state, method and rule caches. */
export async function getMergeCardState(projectId: string, number: number, opts?: ReadOptions & { refresh?: boolean }): Promise<GithubPrMergeStateResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.prs[':number']['merge-state'].$get(
      { param: { projectId, number: String(number) }, query: { people: '1', ...(opts?.refresh ? { refresh: '1' } : {}) } },
      init(opts),
    ),
    `/github/prs/${number}/merge-state`,
  )
}

/** A merge card's live head in its own project, with the commits since the head it pinned. */
export async function getMergeCardHead(
  projectId: string,
  number: number,
  since: string,
  opts?: ReadOptions,
): Promise<GithubPrMergeStateResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.prs[':number']['merge-state'].$get(
      { param: { projectId, number: String(number) }, query: { since } },
      init(opts),
    ),
    `/github/prs/${number}/merge-state`,
  )
}

export async function mergeGithubPr(
  number: number,
  input: GithubMergeInput,
): Promise<GithubMergeResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.prs[':number'].merge.$post({
      param: { projectId: queryScope(), number: String(number) },
      json: input,
    }, desktopForgeOptions()),
    '/github/prs/:number/merge',
  )
}

/** Reply in a PR review thread with the user's own `gh` login. `commentId` is the thread's root. */
export async function replyToGithubReviewComment(
  number: number,
  commentId: number,
  body: string,
): Promise<GithubReviewReplyResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.prs[':number']['review-comments'][':commentId'].replies.$post({
      param: { projectId: queryScope(), number: String(number), commentId: String(commentId) },
      json: { body },
    }),
    '/github/prs/:number/review-comments/:commentId/replies',
  )
}

export async function getGithubPrChanges(
  number: number,
  params: { refresh?: boolean; projectId?: string } = {},
  opts?: ReadOptions,
): Promise<GithubPrChangesData> {
  return unwrap(
    await cez.api.v1.p[':projectId'].github.prs[':number'].changes.$get(
      {
        param: { projectId: params.projectId ?? queryScope(), number: String(number) },
        query: { refresh: params.refresh ? '1' : undefined },
      },
      init(opts),
    ),
    `/github/prs/${number}/changes`,
  )
}

/** The run's worktree diff against its base, as unified-diff text. Also the plain-text
 *  "(no worktree — …)" sentence for runs that executed in the repo working tree. */
export function getRunDiff(id: string, opts?: ReadOptions): Promise<string> {
  return requestText(runPath(id, '/diff'), { method: 'GET', signal: opts?.signal })
}

/** The run's handoff journal (spec 007) as markdown text. `''` until the file is seeded —
 *  the server only 404s for an unknown run, never for a missing file. */
export function getRunHandoff(id: string, opts?: ReadOptions): Promise<string> {
  return requestText(runPath(id, '/handoff'), { method: 'GET', signal: opts?.signal })
}

/** The run's structured working-directory-vs-base diff (R5): per-file status/±/patch + the
 *  aggregate stat. Worktree-off runs read the repo checkout they executed in. */
export async function getRunChanges(id: string, opts?: ReadOptions, projectScope = queryScope()): Promise<ChangesPayload> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].changes.$get(
      { param: { projectId: projectScope, id: encodeURIComponent(id) } },
      init(opts),
    ),
    runPath(id, '/changes'),
  )
}

/** One worktree path (R5 Files tab; also the Changes tab's expandable-context source):
 *  a directory listing, or a file with content unless binary/too large. */
export async function getRunFile(id: string, path: string, opts?: ReadOptions): Promise<WorktreeEntry> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].files.$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) }, query: { path } },
      init(opts),
    ),
    '/runs/:id/files',
  )
}

/** The same-origin URL an `<img>` can load an image file's bytes from (R5 Files tab). The
 *  server serves raw ONLY for image extensions within the size cap — everything else 409s.
 *  Scoped here rather than in send() — this URL is handed to an `<img>`, never fetched. */
export function runFileRawUrl(id: string, path: string, rev?: string): string {
  const at = rev ? `&rev=${encodeURIComponent(rev)}` : ''
  return apiPath(runPath(id, `/files?path=${encodeURIComponent(path)}&raw=1${at}`))
}

/** The files the run's agent published for the user (spec 2026-10-22-html-artifacts-and-impact). */
export async function getRunArtifacts(id: string, opts?: ReadOptions, projectScope = queryScope()): Promise<RunArtifactsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].artifacts.$get(
      { param: { projectId: projectScope, id: encodeURIComponent(id) } },
      init(opts),
    ),
    runPath(id, '/artifacts'),
  )
}

/** The same listing by EXPLICIT project: a question card can name a task in another project. */
export async function getProjectRunArtifacts(projectId: string, id: string, opts?: ReadOptions): Promise<RunArtifactsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].artifacts.$get(
      { param: { projectId, id: encodeURIComponent(id) } },
      init(opts),
    ),
    runPath(id, '/artifacts'),
  )
}

/** One artifact of a task in a named project, for a question card's side pane (never fetched here).
 *  `focus`: an element id the page scrolls to and outlines. */
export function projectRunArtifactUrl(projectId: string, id: string, name: string, focus?: string): string {
  const query = focus ? `?focus=${encodeURIComponent(focus)}` : ''
  return `${getApiBaseUrl()}${API_PREFIX}/p/${encodeURIComponent(projectId)}/runs/${encodeURIComponent(id)}/artifacts/${artifactPath(name)}${query}`
}

/** A listed name (`file` or `folder/file`) as URL path segments, so a nested page's relative
 *  `<img src>` resolves inside its own folder. */
function artifactPath(name: string): string {
  return name.split('/').map(encodeURIComponent).join('/')
}

/** A text artifact's body (markdown, JSON) — the same raw route, read as text. */
export function getRunArtifactText(id: string, name: string, opts?: ReadOptions): Promise<string> {
  return requestText(runPath(id, `/artifacts/${artifactPath(name)}`), { method: 'GET', signal: opts?.signal })
}

/** One artifact's raw bytes, for an iframe/`<img>`/new tab — never fetched here. HTML is served
 *  with a CSP `sandbox` header, so even opened directly it gets an opaque origin (spec Q3). */
export function runArtifactRawUrl(id: string, name: string, version?: number): string {
  const kept = version === undefined ? '' : `?v=${version}`
  return apiPath(runPath(id, `/artifacts/${artifactPath(name)}${kept}`))
}

/** `pr:<n>` / `spec:<path>` — the `GET /artifacts?subject=` spelling of a subject. */
export function impactSubjectKey(subject: ImpactSubjectInput): string {
  return subject.kind === 'pr' ? `pr:${subject.number}` : `spec:${subject.path}`
}

/** Start an `assess-impact` run on a PR or a spec; the server resolves and pins the subject.
 *  409/404 carry one human line (no gh, PR not open, spec not committed…). */
export async function startImpact(input: StartImpactInput): Promise<StartImpactResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].impact.$post({ param: { projectId: queryScope() }, json: input }),
    '/impact',
  )
}

/** The newest run that assessed this subject, its artifacts, versions and staleness. */
export async function getImpactForSubject(
  subject: ImpactSubjectInput,
  opts?: ReadOptions,
): Promise<ArtifactsBySubjectResponse> {
  const key = impactSubjectKey(subject)
  return unwrapValidated(
    await cez.api.v1.p[':projectId'].artifacts.$get(
      { param: { projectId: queryScope() }, query: { subject: key } },
      init(opts),
    ),
    `/artifacts?subject=${encodeURIComponent(key)}`,
    artifactsBySubjectResponseSchema,
  )
}

/** Every artifact across the project's runs, newest first (the project Assets page, Phase 3). */
export async function getProjectAssets(opts?: ReadOptions): Promise<ProjectAssetsResponse> {
  return unwrapValidated(
    await cez.api.v1.p[':projectId'].assets.$get({ param: { projectId: queryScope() } }, init(opts)),
    '/assets',
    projectAssetsResponseSchema,
  )
}

/** The variant-compare data (spec 010): one entry per variant of the group, with the legacy
 *  `git diff --stat` text and the handoff Progress excerpt. 404 for an unknown group. */
export async function getGroup(groupId: string, opts?: ReadOptions): Promise<GroupResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].groups[':groupId'].$get(
      { param: { projectId: queryScope(), groupId: encodeURIComponent(groupId) } },
      init(opts),
    ),
    `/groups/${encodeURIComponent(groupId)}`,
  )
}

// ---- workspace mutations ------------------------------------------------------------------

/**
 * Open a terminal signed in to `provider`, optionally for a NAMED account.
 *
 * `profileId` aims the login at one agent account (spec 2026-07-29-agent-profiles): the server
 * renders `CLAUDE_CONFIG_DIR=… claude /login` for it and fails closed rather than running the bare
 * command, because a terminal silently pointed at the wrong account is invisible to the user.
 * Omitted means the discovered account, which is how the Providers card has always called this.
 */
export async function connectProvider(
  provider: ProviderId,
  profileId?: string,
  reconnect?: boolean,
): Promise<ProviderConnectResponse> {
  return unwrap(
    await cez.api.v1.providers.connect.$post({
      json: { provider, ...(profileId ? { profileId } : {}), ...(reconnect ? { reconnect } : {}) },
    }),
    '/providers/connect',
  )
}

/** Start an inline sign-in (spec 2026-11-18-inline-account-reconnect). A 4xx carries `command`
 *  for the terminal fallback (hosted cockpit without `CEZ_REMOTE_AGENT_ACCOUNTS=1`). */
export async function startLoginSession(input: LoginSessionStartInput): Promise<LoginSession> {
  return unwrap(await cez.api.v1.providers.login.$post({ json: input }), '/providers/login')
}

/** A pasted code or API key, straight to the CLI. The caller must not keep `input` anywhere. */
export async function sendLoginSessionInput(sessionId: string, input: LoginSessionInput): Promise<LoginSession> {
  return unwrap(
    await cez.api.v1.providers.login[':sessionId'].input.$post({ param: { sessionId }, json: input }),
    '/providers/login/:sessionId/input',
  )
}

export async function cancelLoginSession(sessionId: string): Promise<LoginSession> {
  return unwrap(
    await cez.api.v1.providers.login[':sessionId'].$delete({ param: { sessionId } }),
    '/providers/login/:sessionId',
  )
}

/** Opens a terminal running the agent CLI's own update (`opencode upgrade`). A 409 carries
 *  `command` for the clipboard fallback, or none when the CLI cannot update itself. */
export async function updateProvider(provider: ProviderId): Promise<ProviderUpdateResponse> {
  return unwrap(
    await cez.api.v1.providers[':provider'].update.$post({ param: { provider } }),
    `/providers/${encodeURIComponent(provider)}/update`,
  )
}

export async function setProviderEnabled(
  provider: ProviderId,
  enabled: boolean,
): Promise<ProviderStatusResponse> {
  return parseProviderStatusResponse(
    await unwrap(
      await cez.api.v1.providers[':provider'].enabled.$put({
        param: { provider },
        json: { enabled },
      }),
      `/providers/${encodeURIComponent(provider)}/enabled`,
    ),
  )
}

export async function retryProviderAuth(
  provider: ProviderId,
  authFailureId: string,
): Promise<ProviderStatusResponse> {
  return parseProviderStatusResponse(
    await unwrap(
      await cez.api.v1.providers[':provider'].retry.$post({
        param: { provider },
        json: { authFailureId },
      }),
      `/providers/${encodeURIComponent(provider)}/retry`,
    ),
  )
}

/**
 * Register an existing folder (`POST /api/projects`, step 4.2).
 *
 * The one call in this module that does not funnel through `request()`: a 409 (already
 * registered) is NOT a failure for the add-project flow — the server answers it with the
 * EXISTING entry, which is exactly what the dialog needs to navigate to. Every other non-2xx
 * still becomes the same ApiError as anywhere else.
 */
export async function registerProject(root: string): Promise<RegisterProjectResponse> {
  const path = '/projects'
  const res = await send(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ root }),
  })
  const body = await readBody(res)
  const parsed = parseJson(body)
  const project = (parsed as { project?: unknown } | undefined)?.project
  if ((res.ok || res.status === 409) && project !== undefined && project !== null) {
    return parsed as RegisterProjectResponse
  }
  if (!res.ok) throw errorFor(res.status, res.statusText, body)
  throw new ApiError(res.status, `the cezar server answered ${path} without a project`)
}

/**
 * Clone a GitHub repo into the checkout root and register it (`POST /api/projects/checkout`,
 * step 4.3).
 *
 * On the typed client, unlike `registerProject` above: every non-2xx here IS a failure the dialog
 * must show (a 409 means the target folder exists, and there is no entry to navigate to), so
 * `unwrap`'s ordinary contract is the right one. It surfaces the server's `{ error }` string as
 * the ApiError message, which is exactly what the dialog renders — a clone fails for reasons only
 * the server can name.
 *
 * No timeout of our own: cloning a large repo legitimately takes minutes, and the request is
 * what the dialog waits on. Progress meanwhile comes from `checkout-progress` on the workspace
 * stream, keyed by `input.checkoutId`.
 */
export async function checkoutProject(input: CheckoutProjectInput): Promise<RegisterProjectResponse> {
  return unwrap(await cez.api.v1.projects.checkout.$post({ json: input }), '/projects/checkout')
}

/**
 * Create a new project — a fresh git repo, optionally backed by a new private GitHub repo
 * (`POST /api/projects/create`, spec 2026-09-29-create-new-project). Same contract as
 * `checkoutProject`: every non-2xx is a failure whose `{ error }` the dialog shows verbatim, and
 * progress arrives as `checkout-progress` keyed by `input.checkoutId`.
 */
export async function createProject(input: CreateProjectInput): Promise<RegisterProjectResponse> {
  return unwrap(await cez.api.v1.projects.create.$post({ json: input }), '/projects/create')
}

/** Who a new GitHub repository may belong to (`GET /api/projects/github-owners`). Workspace-level.
 *  Validated, not cast: the dialog iterates `owners`, so a body of another shape — a server
 *  started before the owner cards, a proxy — must reject the query rather than throw mid-render. */
export async function getGithubOwners(opts?: ReadOptions): Promise<GithubOwnersResponse> {
  return unwrapValidated(
    await cez.api.v1.projects['github-owners'].$get({}, init(opts)),
    '/projects/github-owners',
    githubOwnersResponseSchema,
  )
}

/**
 * Deregister a project (`DELETE /api/projects/:projectId`, step 4.4).
 *
 * Registry-only by contract — the server deletes NOTHING under the project root — so this
 * never needs an "are you sure you have a backup" ceremony beyond the pane's own confirm.
 * Ordinary `unwrap`: the 409s (running tasks, the boot project) are real failures whose
 * `{ error }` message is what the pane shows, and `errorFor` already surfaces it.
 */
export async function removeProject(projectId: string): Promise<RemoveProjectResponse> {
  return unwrap(
    await cez.api.v1.projects[':projectId'].$delete({ param: { projectId: encodeURIComponent(projectId) } }),
    `/projects/${encodeURIComponent(projectId)}`,
  )
}

/**
 * Set or clear a project's per-project concurrency ceiling
 * (`PATCH /api/v1/projects/:projectId`, spec 2026-07-22). `maxParallel: null`
 * clears the override back to "inherit the workspace cap"; an integer pins it.
 * The server applies the new ceiling live (semaphore refresh), so the answer is
 * the updated entry the pane swaps into its list.
 *
 * Deliberately NOT where a project's agent account is set — that is
 * `selectAgentProfile` (`PUT /api/v1/workspace/agent-profiles/selection`), so
 * the selection is stored beside the accounts it names.
 */
export async function updateProject(
  projectId: string,
  input: UpdateProjectInput,
): Promise<UpdateProjectResponse> {
  return unwrap(
    await cez.api.v1.projects[':projectId'].$patch({
      param: { projectId: encodeURIComponent(projectId) },
      json: input,
    }),
    `/projects/${encodeURIComponent(projectId)}`,
  )
}

// ---- run mutations ------------------------------------------------------------------------

/** ×1 answers the run record; ×2/×3 answers `{ runs }` — narrow on `'runs' in result`. */
export async function createRun(input: CreateRunInput): Promise<CreateRunResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs.$post({ param: { projectId: queryScope() }, json: input }),
    '/runs',
  )
}

export async function cancelRun(id: string): Promise<CancelResponse> {
  return cancelResponseSchema.parse(await unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].cancel.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: {},
    }),
    runPath(id, '/cancel'),
  ))
}

/** Stop a run of a named project (a goal's branch menu has no project scope). Its commits stay. */
export async function cancelProjectRun(projectId: string, id: string): Promise<CancelResponse> {
  return cancelResponseSchema.parse(await unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].cancel.$post({
      param: { projectId, id: encodeURIComponent(id) },
      json: {},
    }),
    runPath(id, '/cancel'),
  ))
}

/**
 * "Run First": move a queued task to the front of its queue so it takes the first free slot
 * (never past a cap). Answers the updated record; a run that is no longer queued is a 409.
 */
export async function promoteRun(id: string): Promise<RunRecord> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].promote.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/promote'),
  )
}

/** "Start now": run a queued task over the `maxParallel` cap. 409 when it is no longer queued. */
export async function startRunNow(id: string, projectId = queryScope()): Promise<StartNowResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id']['start-now'].$post({
      param: { projectId, id: encodeURIComponent(id) },
    }),
    runPath(id, '/start-now'),
  )
}

/** Archives by default; pass `false` to bring a run back into the live list. */
export async function archiveRun(id: string, archived = true, surface?: TaskActionSurface): Promise<RunRecord> {
  const projectId = queryScope()
  const record = await unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].archive.$post({
      param: { projectId, id: encodeURIComponent(id) },
      json: { archived, ...(surface ? { surface } : {}) },
    }),
    runPath(id, '/archive'),
  )
  // Its unsent drafts go with it, screenshots included.
  if (archived) forgetTaskDrafts(projectId, id)
  return record
}

/** Pins by default; pass `false` to drop the task back into its ordinary bucket (#935). */
export async function pinRun(id: string, pinned = true, surface?: TaskActionSurface): Promise<RunRecord> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].pin.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: { pinned, ...(surface ? { surface } : {}) },
    }),
    runPath(id, '/pin'),
  )
}

/**
 * The same pin by EXPLICIT project — the twin of `archiveProjectRun` below, and needed for the
 * same reason one step closer to home: the multi-project sidebar paints a quick-list per
 * REGISTERED project, so a pin toggle on another project's row would otherwise be sent with the
 * scope of whichever project the URL happens to name.
 */
export async function pinProjectRun(
  projectId: string,
  id: string,
  pinned = true,
  surface?: TaskActionSurface,
): Promise<RunRecord> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].pin.$post({
      param: { projectId, id: encodeURIComponent(id) },
      json: { pinned, ...(surface ? { surface } : {}) },
    }),
    runPath(id, '/pin'),
  )
}

/**
 * The same route by EXPLICIT project — the twin of `getProjectRuns`, and for the same reason:
 * the global Tasks page stands outside every `/p/:projectId`, so `queryScope()` would send the
 * BOOT project's id for a row that belongs to another project, and the archive would either 404
 * or (with a colliding id) land on the wrong task. Every caller that is already standing in the
 * run's own project keeps using `archiveRun`.
 */
export async function archiveProjectRun(
  projectId: string,
  id: string,
  archived = true,
  surface?: TaskActionSurface,
): Promise<RunRecord> {
  const record = await unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].archive.$post({
      param: { projectId, id: encodeURIComponent(id) },
      json: { archived, ...(surface ? { surface } : {}) },
    }),
    runPath(id, '/archive'),
  )
  if (archived) forgetTaskDrafts(projectId, id)
  return record
}

/**
 * The read receipt by EXPLICIT project — the twin of `archiveProjectRun`, and for the same
 * reason: the global Tasks page stands outside every `/p/:projectId`, so `queryScope()` would
 * stamp the receipt on the boot project. `read: false` is the inverse route (#775).
 */
export async function setProjectRunRead(
  projectId: string,
  id: string,
  read: boolean,
): Promise<RunRecord> {
  const route = read ? 'read' : 'unread'
  return unwrap(
    await (read
      ? cez.api.v1.p[':projectId'].runs[':id'].read.$post({
          param: { projectId, id: encodeURIComponent(id) },
        })
      : cez.api.v1.p[':projectId'].runs[':id'].unread.$post({
          param: { projectId, id: encodeURIComponent(id) },
        })),
    runPath(id, `/${route}`),
  )
}

/** Stop THIS task from resuming itself after a usage limit (spec
 *  2026-08-03-auto-resume-after-usage-limit) — the per-task twin of the workspace setting.
 *  Idempotent: a task with nothing scheduled answers the same way. */
export async function cancelAutoResume(id: string): Promise<CancelAutoResumeResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id']['auto-resume'].$delete({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/auto-resume'),
  )
}

/** Sweep every finished (done/failed/cancelled) active run into the archive in one call —
 *  the Tasks header's "Archive finished" button. `projectId` pins it from outside a scope (the bottom bar). */
export async function archiveFinished(projectId: string = queryScope()): Promise<ArchiveFinishedResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs['archive-finished'].$post({
      param: { projectId },
    }),
    '/runs/archive-finished',
  )
}

export type BulkRunAction = 'cancel' | 'archive' | 'delete'

/** The Tasks list's bulk Stop / Archive / Delete: one result per id (`ok`/`skipped`/`error`). */
export async function bulkRunAction(
  action: BulkRunAction,
  ids: string[],
  projectId: string = queryScope(),
  // `keepalive` lets a tab-close flush (All tasks' pending Cancel) finish after the page is gone.
  opts?: { keepalive?: boolean },
): Promise<BulkRunsResponse> {
  const runs = cez.api.v1.p[':projectId'].runs
  const args = { param: { projectId }, json: { ids } }
  const init = opts?.keepalive ? { init: { keepalive: true } } : undefined
  const res = action === 'cancel' ? await runs['bulk-cancel'].$post(args, init)
    : action === 'archive' ? await runs['bulk-archive'].$post(args, init)
    : await runs['bulk-delete'].$post(args, init)
  return unwrap(res, `/runs/bulk-${action}`)
}

/** Read receipt (#unread-done-items): opening a task's thread marks it read. Bodyless —
 *  the server stamps `seenAt = now` and answers with the updated record. */
export async function markRunSeen(id: string): Promise<RunRecord> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].read.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/read'),
  )
}

/** Put a finished task back to unread (#775): the inverse of `markRunSeen`. Bodyless — the
 *  server CLEARS `seenAt` (an absent receipt is what every reader already treats as unread)
 *  and answers with the updated record. */
export async function markRunUnseen(id: string): Promise<RunRecord> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].unread.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/unread'),
  )
}

/** "Mark all read": stamp every currently-unread finished run in one call. */
export async function markAllRunsSeen(): Promise<MarkAllReadResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs['read-all'].$post({
      param: { projectId: queryScope() },
    }),
    '/runs/read-all',
  )
}

/** Close a waiting session gracefully — the run completes as done. 409 when nothing is open. */
export async function landRun(id: string): Promise<LandResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].land.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/land'),
  )
}

export async function finishRun(id: string): Promise<FinishResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].finish.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/finish'),
  )
}

/** The follow-up composer's optional overrides for a Continue (#401): pick which backend, model
 *  and agent account handle the reopened session. Omitted fields keep the run's current
 *  backend/model/account. `text`/`images` are the prompt the reopened session starts on — omitted,
 *  the engine opens with its plain "Continue.". */
export interface ContinueOptions {
  text?: string
  images?: AttachmentEntry[]
  runner?: Runner
  model?: string
  /** Codex effort for the reopened session; `''` returns to the native default, omission keeps the run's choice. */
  reasoningEffort?: string
  /** Which login of that agent reopens it (spec 2026-07-29-agent-profiles). Switching account
   *  starts a fresh session server-side — a session id lives inside ONE account's config dir. */
  agentProfile?: string
  /** One per Continue, reused by its retries: a key that already landed is not continued again. */
  idempotencyKey?: string
  /** Sent from an ask card: the reopened session answers that card (Questions inbox spec). */
  askRequestId?: string
}

/** Reopen a finished run's session. 409 (with the reason) when it cannot be resumed. An optional
 *  runner/model/effort override lets the follow-up choose the engine; omission preserves continuity. */
export async function continueRun(id: string, opts: ContinueOptions = {}): Promise<ContinueResponse> {
  const body = {
    ...(opts.text !== undefined ? { text: opts.text } : {}),
    ...(opts.images !== undefined ? { images: opts.images } : {}),
    ...(opts.runner !== undefined ? { runner: opts.runner } : {}),
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    ...(opts.reasoningEffort !== undefined ? { reasoningEffort: opts.reasoningEffort } : {}),
    ...(opts.agentProfile !== undefined ? { agentProfile: opts.agentProfile } : {}),
    ...(opts.idempotencyKey !== undefined ? { idempotencyKey: opts.idempotencyKey } : {}),
    ...(opts.askRequestId !== undefined ? { askRequestId: opts.askRequestId } : {}),
  }
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].continue.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: body,
    }),
    runPath(id, '/continue'),
  )
}

/** The same reopen by EXPLICIT project — see `archiveProjectRun`. */
export async function continueProjectRun(
  projectId: string,
  id: string,
  opts: ContinueOptions = {},
): Promise<ContinueResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].continue.$post({
      param: { projectId, id: encodeURIComponent(id) },
      json: {
        ...(opts.text !== undefined ? { text: opts.text } : {}),
        ...(opts.images !== undefined ? { images: opts.images } : {}),
        ...(opts.runner !== undefined ? { runner: opts.runner } : {}),
        ...(opts.model !== undefined ? { model: opts.model } : {}),
        ...(opts.agentProfile !== undefined ? { agentProfile: opts.agentProfile } : {}),
        ...(opts.idempotencyKey !== undefined ? { idempotencyKey: opts.idempotencyKey } : {}),
        ...(opts.askRequestId !== undefined ? { askRequestId: opts.askRequestId } : {}),
      },
    }),
    runPath(id, '/continue'),
  )
}

const PR_RETRY_DELAY_MS = 1_000

/** Open the run's PR (spec 009): push the branch, `gh pr create`; the run completes as done with
 *  the PR badge. Draft unless `draft: false` — the review gate's Draft PR omits it, the run
 *  header's Create PR asks for a ready one. On 409 the ApiError's `manual` carries the
 *  `git merge <branch>` fallback to show copyable.
 *
 *  A publish runs push + `gh pr create` for up to minutes, so a lost response (status 0) says
 *  nothing about the PR: ask once more — the server joins a publish still running and adopts a
 *  PR the first one opened (telemetry 9119d21a). */
export async function createRunPr(id: string, opts: { draft?: boolean } = {}): Promise<CreatePrResponse> {
  const projectId = queryScope()
  const post = async () =>
    unwrap(
      await cez.api.v1.p[':projectId'].runs[':id'].pr.$post({
        param: { projectId, id: encodeURIComponent(id) },
        json: opts,
      }),
      runPath(id, '/pr'),
    )
  try {
    return await post()
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 0) throw error
    await new Promise((resolve) => setTimeout(resolve, PR_RETRY_DELAY_MS))
    try {
      return await post()
    } catch (retry) {
      throw retry instanceof ApiError && retry.status === 0 ? error : retry
    }
  }
}

/** Record the PR the run's agent opened, found on the forge by the run's branch. */
export async function adoptRunPr(id: string): Promise<AdoptPrResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].pr.adopt.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/pr/adopt'),
  )
}

/** Rename a run (#389): the edit becomes the display title and wins over any auto-summary. */
export async function patchRun(id: string, patch: PatchRunInput): Promise<RunRecord> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].$patch({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: patch,
    }),
    runPath(id),
  )
}

/** Deletes the run, its transcript, its worktree and its branch. 409 while it is still active. */
export async function deleteRun(id: string, projectScope = queryScope()): Promise<DeleteRunResponse> {
  const deleted = await unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].$delete({
      param: { projectId: projectScope, id: encodeURIComponent(id) },
    }),
    runPath(id),
  )
  forgetTaskDrafts(projectScope, id)
  return deleted
}

/** Inbox "Dismiss" (spec 007): check the follow-up off — the server deletes the entry. */
export async function removeTodo(id: string): Promise<RemoveTodoResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].todos[':id'].$delete({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    `/todos/${encodeURIComponent(id)}`,
  )
}

/**
 * The contract's optional `/todos/:id/start` body. Unlike `ContinueOptions`, an omitted
 * `runner`/`model`/`reasoningEffort` starts a NEW run on the host's defaults rather than keeping
 * an existing session. `prompt` is extra instructions appended to the suggestion.
 */
export type StartTodoOptions = NonNullable<StartTodoInput>

/** Inbox "Run" (spec 007): the server turns the entry into a task — a one-off single-step
 *  workflow around the suggested skill when it exists, plain quick-task otherwise — and
 *  answers 201 with the new run. 409 when the entry was already started. An optional
 *  runner/model/reasoningEffort picks the Codex engine settings and an optional `prompt` appends
 *  instructions; with neither, sends no body at all — the historic bodyless POST, kept for
 *  compatibility. */
export async function startTodo(
  id: string,
  opts: StartTodoOptions = {},
): Promise<StartTodoResponse> {
  const body = {
    ...(opts.runner !== undefined ? { runner: opts.runner } : {}),
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    ...(opts.reasoningEffort !== undefined ? { reasoningEffort: opts.reasoningEffort } : {}),
    ...(opts.prompt !== undefined ? { prompt: opts.prompt } : {}),
  }
  // No override → no body at all, exactly the bodyless POST this endpoint has always sent
  // (`continueRun` posts `{}` because it always carried one). The server tolerates either, and
  // `hc` sends nothing for an `undefined` json — no body AND no content-type, which is the same
  // request `mutate(…, undefined)` used to build.
  return unwrap(
    await cez.api.v1.p[':projectId'].todos[':id'].start.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: Object.keys(body).length > 0 ? body : undefined,
    }),
    `/todos/${encodeURIComponent(id)}/start`,
  )
}

/** "Pick this one" (spec 010): the winner rests at `review` for the gate; the losers are
 *  cancelled if alive, archived, and their worktrees + branches removed. 409 while the picked
 *  variant is still active — the server's words come back verbatim in the ApiError. */
export async function pickVariant(groupId: string, runId: string): Promise<PickVariantResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].groups[':groupId'].pick.$post({
      param: { projectId: queryScope(), groupId: encodeURIComponent(groupId) },
      json: { runId },
    }),
    `/groups/${encodeURIComponent(groupId)}/pick`,
  )
}

/** Hand the session off to a real terminal (spec 003), in the run's worktree when it still
 *  exists. On 409 the ApiError's `command` carries the manual `cd … && <resume>` to copy. */
export async function openRunInCli(id: string): Promise<OpenInCliResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id']['open-in-cli'].$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/open-in-cli'),
  )
}

/** What the project's git remote says about its code host, and the user's own choice. */
export async function getCodeHost(opts?: ReadOptions, projectScope = queryScope()): Promise<CodeHostResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId']['code-host'].$get({ param: { projectId: projectScope } }, init(opts)),
    '/code-host',
  )
}

/** Ask the cockpit to check its configured remote, reusing a fresh answer unless requested. */
export async function detectCodeHost(refresh = false, opts?: ReadOptions, projectScope = queryScope()): Promise<CodeHostResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId']['code-host'].detect.$post({
      param: { projectId: projectScope }, query: refresh ? { refresh: '1' } : {},
    }, init(opts)),
    '/code-host/detect',
  )
}

/** Can cezar read this project on that GitLab server? Cached by the server unless `refresh`. */
export async function checkCodeHost(input: CodeHostCheckInput, opts?: ReadOptions): Promise<CodeHostCheck> {
  return unwrap(
    await cez.api.v1.p[':projectId']['code-host'].check.$post({ param: { projectId: queryScope() }, json: input }, init(opts)),
    '/code-host/check',
  )
}

/** Signs `glab` in to one GitLab server: starts a one-time code, or hands it a pasted token. */
export async function startCodeHostLogin(input: CodeHostLoginInput): Promise<CodeHostLoginState> {
  return unwrap(
    await cez.api.v1.p[':projectId']['code-host'].login.$post({ param: { projectId: queryScope() }, json: input }),
    '/code-host/login',
  )
}

export async function getCodeHostLogin(opts?: ReadOptions): Promise<CodeHostLoginState> {
  return unwrap(
    await cez.api.v1.p[':projectId']['code-host'].login.$get({ param: { projectId: queryScope() } }, init(opts)),
    '/code-host/login',
  )
}

export async function cancelCodeHostLogin(): Promise<CodeHostLoginState> {
  return unwrap(
    await cez.api.v1.p[':projectId']['code-host'].login.$delete({ param: { projectId: queryScope() } }),
    '/code-host/login',
  )
}

/** The local editors / file-manager / terminal this machine can open a worktree in (#open-in).
 *  Empty in hosted mode (CEZ_REMOTE). */
export async function getOpenTargets(opts?: ReadOptions): Promise<OpenTargetsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId']['open-targets'].$get(
      { param: { projectId: queryScope() } },
      init(opts),
    ),
    '/open-targets',
  )
}

/** Open the ACTIVE PROJECT's own folder in the chosen local app (Settings → "Project folder").
 *  No path travels: the server opens the scoped project's registered root. 400 for an app this
 *  machine does not have or a `cli:` handoff, 409 in hosted mode or when the launch failed. */
export async function openProjectIn(target: string): Promise<OpenProjectInResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId']['open-in'].$post({
      param: { projectId: queryScope() },
      json: { target },
    }),
    '/open-in',
  )
}

/** Open the run's worktree in the chosen local app. 409 with `path` when it could not launch. */
export async function openRunIn(
  id: string,
  target: string,
): Promise<{ opened: boolean; path: string }> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id']['open-in'].$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: { target },
    }),
    runPath(id, '/open-in'),
  )
}

/** Diff pane "open in default app" (#365, LOCAL MODE ONLY): opens one worktree file with the
 *  OS's default handler for its type — not the file manager, a specific file. 409 (server's own
 *  words) in hosted mode, for a path outside the worktree, or when no app could be launched. */
export async function openRunFileInApp(
  id: string,
  path: string,
): Promise<{ opened: boolean; path: string }> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id']['open-in'].$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: { target: 'default', path },
    }),
    runPath(id, '/open-in'),
  )
}

/** `git add -A && git commit` in the run's worktree (R5). Every predictable git failure —
 *  clean tree, failing hook, missing identity — is a 409 whose ApiError speaks git's words. */
export async function commitRun(id: string, message: string): Promise<GitCommitResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].git.commit.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: { message },
    }),
    runPath(id, '/git/commit'),
  )
}

/** What the run's worktree holds that has not left it: uncommitted files, unpushed commits. */
export async function getRunGitStatus(id: string, opts?: ReadOptions, projectScope = queryScope()): Promise<GitStatusResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].git.status.$get(
      { param: { projectId: projectScope, id: encodeURIComponent(id) } },
      init(opts),
    ),
    runPath(id, '/git/status'),
  )
}

/** Push the worktree's branch, setting upstream when it has none (R5). No remote, detached
 *  HEAD and rejected pushes all come back as 409 + reason. */
export async function pushRun(id: string): Promise<GitPushResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].git.push.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/git/push'),
  )
}

/** Waits between re-posts of a message that got no answer at all (status 0). */
export const MESSAGE_RETRY_DELAYS_MS = [250, 750, 1_500] as const

const delayMessageRetry = (delayMs: number) => new Promise<void>((resolve) => setTimeout(resolve, delayMs))

/**
 * Post one message, re-posting it while the server gives no answer (telemetry 1a212342, 29c3ba11:
 * a remote cockpit's POST failing in ~2 ms on a socket its reverse proxy had already closed —
 * browsers never retry a POST, and each failure retires only one of the pool's stale sockets).
 * Every attempt carries the same `idempotencyKey`, so one that did land is never delivered twice.
 */
export async function postMessageWithRetry(
  post: (json: MessageInput & { idempotencyKey: string }) => Promise<MessageResponse>,
  message: MessageInput,
  wait: (delayMs: number) => Promise<void> = delayMessageRetry,
): Promise<MessageResponse> {
  const json = {
    text: message.text ?? '',
    images: message.images ?? [],
    idempotencyKey: message.idempotencyKey ?? uuidv7(),
    // An answer from an ask card names its card (Questions inbox); a composer reply does not.
    ...(message.askRequestId ? { askRequestId: message.askRequestId } : {}),
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await post(json)
    } catch (error) {
      const delayMs = MESSAGE_RETRY_DELAYS_MS[attempt]
      if (!(error instanceof ApiError) || error.status !== 0 || delayMs === undefined) throw error
      await wait(delayMs)
    }
  }
}

/** Deliver text and/or pasted screenshots into a run's live session. 409 once it has closed. */
export async function sendMessage(id: string, message: MessageInput): Promise<MessageResponse> {
  return postMessageWithRetry(async (json) =>
    unwrap(
      await cez.api.v1.p[':projectId'].runs[':id'].messages.$post({
        param: { projectId: queryScope(), id: encodeURIComponent(id) },
        json,
      }),
      runPath(id, '/messages'),
    ),
    message,
  )
}

/** The same delivery by EXPLICIT project — see `archiveProjectRun`. What lets a chip on the
 *  global Tasks page speak to a run in a project this page is not standing in. */
export async function sendProjectRunMessage(
  projectId: string,
  id: string,
  message: MessageInput,
): Promise<MessageResponse> {
  return postMessageWithRetry(async (json) =>
    unwrap(
      await cez.api.v1.p[':projectId'].runs[':id'].messages.$post({
        param: { projectId, id: encodeURIComponent(id) },
        json,
      }),
      runPath(id, '/messages'),
    ),
    message,
  )
}

/** Replace a stacked message on a still-queued run (#472). 404 unknown run/message,
 *  409 once the run has started. */
export async function editQueuedMessage(
  id: string,
  msgId: string,
  message: MessageInput,
): Promise<EditQueuedMessageResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id']['queued-messages'][':msgId'].$patch({
      param: { projectId: queryScope(), id: encodeURIComponent(id), msgId: encodeURIComponent(msgId) },
      json: message,
    }),
    runPath(id, `/queued-messages/${encodeURIComponent(msgId)}`),
  )
}

/** Drop a stacked message from a still-queued run (#472). */
export async function removeQueuedMessage(
  id: string,
  msgId: string,
): Promise<RemoveQueuedMessageResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id']['queued-messages'][':msgId'].$delete({
      param: { projectId: queryScope(), id: encodeURIComponent(id), msgId: encodeURIComponent(msgId) },
    }),
    runPath(id, `/queued-messages/${encodeURIComponent(msgId)}`),
  )
}

// ---- in-task drafts (#939) ------------------------------------------------------------------
//
// The unsent text and attachments of a task's editable inputs. Server-side so a draft follows the
// user across browsers and survives a reload and a `cez` restart — the one thing the localStorage
// stores behind `/new` and the GitHub hand-off box cannot do. `routes/task-thread/thread-draft.ts`
// is the cockpit's ONLY caller: no component talks to this API directly.

/** Every surface of one run that holds a draft. */
export async function getRunDrafts(id: string, opts?: ReadOptions): Promise<RunDraftsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].drafts.$get(
      { param: { projectId: queryScope(), id: encodeURIComponent(id) } },
      init(opts),
    ),
    runPath(id, '/drafts'),
  )
}

/**
 * The Fetch standard's ceiling on the TOTAL body of all in-flight `keepalive` requests. Past it
 * the browser REJECTS the request outright — so a long draft asked to fly `keepalive` would be
 * the one draft guaranteed not to be saved. Deliberately under the 64 KiB spec figure: other
 * `keepalive` requests share the same allowance.
 */
const KEEPALIVE_BODY_MAX = 56 * 1024

/** Replace one surface's draft. `images` are the ids `postRunDraftImage` minted; an empty write
 *  (no text, no images) DELETES the entry — that is the server's rule, not a client courtesy. */
export async function putRunDraft(
  id: string,
  surface: string,
  body: SetRunDraftInput,
  // `keepalive` is what makes the tab-close flush real: a page hidden mid-sentence dispatches one
  // last write, and the browser is allowed to finish it after the document is gone.
  opts?: { keepalive?: boolean; projectId?: string },
): Promise<DraftEntry> {
  // …but only while the body fits. Above the cap an ordinary request is strictly better: a tab
  // that is merely hidden (the common case) completes it normally, where `keepalive` would have
  // thrown before it left. `DRAFT_TEXT_MAX` is 100 000 characters, so this is reachable by typing.
  const keepalive =
    opts?.keepalive === true && new TextEncoder().encode(JSON.stringify(body)).length <= KEEPALIVE_BODY_MAX
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].drafts[':surface'].$put(
      {
        param: { projectId: opts?.projectId ?? queryScope(), id: encodeURIComponent(id), surface },
        json: body,
      },
      { init: { keepalive } },
    ),
    runPath(id, `/drafts/${surface}`),
  )
}

export async function deleteRunDraft(id: string, surface: string): Promise<DeleteDraftResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].drafts[':surface'].$delete({
      param: { projectId: queryScope(), id: encodeURIComponent(id), surface },
    }),
    runPath(id, `/drafts/${surface}`),
  )
}

/** Upload one attachment. Called when the image is ATTACHED, not when the message is sent, so a
 *  draft record only ever references bytes the server already holds. */
export async function postRunDraftImage(
  id: string,
  surface: string,
  image: DraftImageInput,
  opts?: { projectId?: string },
): Promise<DraftImage> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].drafts[':surface'].images.$post({
      param: { projectId: opts?.projectId ?? queryScope(), id: encodeURIComponent(id), surface },
      json: image,
    }),
    runPath(id, `/drafts/${surface}/images`),
  )
}

/** Stage one attachment the moment it is attached; the message then references it by id
 *  (telemetry 7054e5f2). Workspace-level, so it survives a project switch on `/new`. */
export async function stageUpload(input: AttachmentInput): Promise<StagedUpload> {
  return unwrap(await cez.api.v1.workspace.uploads.$post({ json: input }), '/workspace/uploads')
}

export async function deleteStagedUpload(uploadId: string): Promise<DeleteUploadResponse> {
  return unwrap(
    await cez.api.v1.workspace.uploads[':uploadId'].$delete({ param: { uploadId } }),
    `/workspace/uploads/${uploadId}`,
  )
}

/** The bytes behind a restored thumbnail, base64. */
export async function getRunDraftImage(
  id: string,
  surface: string,
  imageId: string,
  opts?: ReadOptions & { projectId?: string },
): Promise<DraftImageContent> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].drafts[':surface'].images[':imageId'].$get(
      { param: { projectId: opts?.projectId ?? queryScope(), id: encodeURIComponent(id), surface, imageId } },
      init(opts),
    ),
    runPath(id, `/drafts/${surface}/images/${imageId}`),
  )
}

export async function deleteRunDraftImage(
  id: string,
  surface: string,
  imageId: string,
  opts?: { projectId?: string },
): Promise<DeleteDraftResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].drafts[':surface'].images[':imageId'].$delete({
      param: { projectId: opts?.projectId ?? queryScope(), id: encodeURIComponent(id), surface, imageId },
    }),
    runPath(id, `/drafts/${surface}/images/${imageId}`),
  )
}

/** Repo-view branch action (R5): switch to an existing branch, or create one (from `from` or
 *  HEAD) and switch. Invalid names, unknown start points and dirty-tree checkout conflicts
 *  all come back as 409 whose ApiError carries git's own reason. */
export async function createRepoBranch(input: { name: string; from?: string }): Promise<RepoBranchResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].repo.branch.$post({
      param: { projectId: queryScope() },
      json: input,
    }),
    '/repo/branch',
  )
}

/** The main checkout against its remote (Source-Control view): offline, as last fetched. */
export async function getRepoSync(opts?: ReadOptions): Promise<RepoSync> {
  return unwrap(
    await cez.api.v1.p[':projectId'].repo.sync.$get({ param: { projectId: queryScope() } }, init(opts)),
    '/repo/sync',
  )
}

export type RepoSyncAction = 'fetch' | 'pull' | 'push' | 'sync'

/** Fetch / pull (fast-forward only) / push / sync the main checkout. A diverged branch, no
 *  upstream or an auth failure is a 409 whose ApiError carries git's own reason. */
export async function runRepoSyncAction(action: RepoSyncAction): Promise<RepoSyncActionResponse> {
  const param = { param: { projectId: queryScope() } }
  const repo = cez.api.v1.p[':projectId'].repo
  const res =
    action === 'fetch'
      ? await repo.fetch.$post(param)
      : action === 'pull'
        ? await repo.pull.$post(param)
        : action === 'push'
          ? await repo.push.$post(param)
          : await repo.sync.$post(param)
  return unwrap(res, `/repo/${action}`)
}

// ---- plan mode (spec 008) -------------------------------------------------------------------

/** Chain-from-prompt: the planner proposes 1–5 steps for the task. Degraded answers come back
 *  as a one-step plan with `fallback: true`, never as an error — only transport/validation fail. */
export async function postPlan(task: string): Promise<PlanResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].plan.$post({
      param: { projectId: queryScope() },
      json: { task },
    }),
    '/plan',
  )
}

// ---- GitHub automations (#694) ---------------------------------------------------------------
//
// Project-scoped, like the runs family: the definitions, their state and the log are per-project
// files. The one exception is `getAutomationCheck` — a manual check lives in the server's memory
// under an id the POST handed back, and its route reads no project, so it has no scoped spelling.

/** Every automation with its runtime state, latest log row and tallies, plus the forge's
 *  availability and the scheduler summary — one read, the whole page. */
export async function getAutomations(opts?: ReadOptions): Promise<AutomationsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations.$get(
      { param: { projectId: queryScope() } },
      init(opts),
    ),
    '/automations',
  )
}

/** One named project's automations: "Add an existing routine…" lists those of projects outside the workspace. */
export async function getProjectAutomations(projectId: string, opts?: ReadOptions): Promise<AutomationsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations.$get({ param: { projectId } }, init(opts)),
    `/p/${encodeURIComponent(projectId)}/automations`,
  )
}

/** Create a definition. Always created PAUSED unless `enable` asks for a current-time baseline. */
export async function createAutomation(input: CreateAutomationInput): Promise<AutomationResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations.$post({
      param: { projectId: queryScope() },
      json: input,
    }),
    '/automations',
  )
}

/** Link to a manager, change the mode, or `null` to unlink. Bumps no revision. */
export async function setAutomationReport(id: string, report: SetAutomationReportInput['report']): Promise<AutomationResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].report.$put({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: { report },
    }),
    `/automations/${encodeURIComponent(id)}/report`,
  )
}

/** Edit a definition. `expectedRevision` is the one the editor read — a stale one answers 409
 *  rather than overwriting an edit made elsewhere. */
export async function updateAutomation(
  id: string,
  input: UpdateAutomationInput,
): Promise<AutomationResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].$put({
      // `hc` does not percent-encode a path param, so ids are pre-encoded at every call site.
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: input,
    }),
    `/automations/${encodeURIComponent(id)}`,
  )
}

/** Enable (from a current-time baseline — existing records never launch) or pause. Two routes,
 *  because they are two acts: only one of them establishes a baseline. */
export async function setAutomationEnabled(id: string, enabled: boolean, input: AutomationEnableInput): Promise<AutomationResponse> {
  const param = { projectId: queryScope(), id: encodeURIComponent(id) }
  const label = `/automations/${encodeURIComponent(id)}/${enabled ? 'enable' : 'pause'}`
  return unwrap(
    enabled
      ? await cez.api.v1.p[':projectId'].automations[':id'].enable.$post({ param, json: input })
      : await cez.api.v1.p[':projectId'].automations[':id'].pause.$post({ param }),
    label,
  )
}

/** What a pause leaves running (#1980): the queued and active tasks of the automation's trees. */
export async function getAutomationWork(id: string): Promise<AutomationWork> {
  const label = `/automations/${encodeURIComponent(id)}/work`
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].work.$get({ param: { projectId: queryScope(), id: encodeURIComponent(id) } }),
    label,
  )
}

/** Cancel the automation's queued tasks; a queued parent with running children is kept. */
export async function cancelAutomationQueued(id: string): Promise<AutomationCancelQueuedResponse> {
  const label = `/automations/${encodeURIComponent(id)}/cancel-queued`
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id']['cancel-queued'].$post({ param: { projectId: queryScope(), id: encodeURIComponent(id) } }),
    label,
  )
}

/** Start a manual check (202) — `preview` counts matches and launches nothing, `execute` runs
 *  the poll for real. Poll `getAutomationCheck` with the returned id. */
export async function checkAutomation(
  id: string,
  mode: 'preview' | 'execute',
): Promise<AutomationCheckQueuedResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].check.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: { mode },
    }),
    `/automations/${encodeURIComponent(id)}/check`,
  )
}

/** One manual check's progress. Workspace-level: the check registry is the server's, not a
 *  project's — the id is the whole address. */
export async function getAutomationCheck(id: string, opts?: ReadOptions): Promise<AutomationCheck> {
  return unwrap(
    await cez.api.v1['automation-checks'][':checkId'].$get(
      { param: { checkId: encodeURIComponent(id) } },
      init(opts),
    ),
    `/automation-checks/${encodeURIComponent(id)}`,
  )
}

/** One automation's execution log — newest first, capped server-side at 100 rows. */
export async function getAutomationLog(
  id: string,
  opts?: ReadOptions,
  projectId = queryScope(),
): Promise<AutomationLogResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId']['automation-log'].$get(
      { param: { projectId }, query: { automationId: id } },
      init(opts),
    ),
    `/automation-log?automationId=${encodeURIComponent(id)}`,
  )
}

/** Relaunch a receipt stuck in `launch-error` (spec 2026-09-14 § API, kind-aware): a schedule
 *  receipt fires its occurrence again as `manual`, a GitHub one relaunches its candidate. 409 with
 *  the server's reason when the receipt is not retryable. */
export async function retryAutomationReceipt(receiptId: string, projectId = queryScope()): Promise<AutomationRetryResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId']['automation-log'][':receiptId'].retry.$post({
      param: { projectId, receiptId: encodeURIComponent(receiptId) },
    }),
    `/automation-log/${encodeURIComponent(receiptId)}/retry`,
  )
}

/** Fire a SCHEDULED automation now, by hand (spec 2026-09-14 Q10) — paused or not; neither
 *  `enabled` nor the timer changes. A GitHub automation answers 409: it runs through `check`. */
export async function runAutomationNow(id: string, expectedRevision?: number): Promise<AutomationRunResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].run.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      query: expectedRevision ? { expectedRevision: String(expectedRevision) } : {},
    }),
    `/automations/${encodeURIComponent(id)}/run`,
  )
}

/** "Try it" (spec 2026-12-15-automation-prepare-scripts): run a prepare command now, launch nothing. */
export async function tryPrepareScript(body: PrepareTryInput, projectId = queryScope()): Promise<PrepareTryResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations.prepare.try.$post({ param: { projectId }, json: body }),
    '/automations/prepare/try',
  )
}

/** The repo files a prepare command runs, now, beside the hashes approved on enable. */
export async function getAutomationScript(id: string, projectId = queryScope()): Promise<AutomationScriptFilesResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].script.$get({ param: { projectId, id: encodeURIComponent(id) } }),
    `/automations/${encodeURIComponent(id)}/script`,
  )
}

/** Delete a definition. Its runs, receipts and log rows stay; the id is tombstoned. */
export async function deleteAutomation(id: string, expectedRevision?: number): Promise<void> {
  const res = await cez.api.v1.p[':projectId'].automations[':id'].$delete({
    param: { projectId: queryScope(), id: encodeURIComponent(id) },
      query: expectedRevision ? { expectedRevision: String(expectedRevision) } : {},
  })
  if (!res.ok) throw errorFor(res.status, res.statusText, await readBody(res))
}

/** An automations file (spec 2026-11-04-automations-and-config-export-import); all when `ids`
 *  is absent. Read as JSON so the cockpit names the download itself. */
export async function exportAutomations(ids?: string[]): Promise<AutomationsFile> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations.export.$get({
      param: { projectId: queryScope() },
      query: ids?.length ? { ids: ids.join(',') } : {},
    }),
    '/automations/export',
  )
}

/** Plan an import — writes nothing. 400 carries the server's reason for an invalid/newer file. */
export async function previewAutomationImport(input: AutomationImportPreviewInput): Promise<AutomationImportPreview> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations.import.preview.$post({
      param: { projectId: queryScope() },
      json: input,
    }),
    '/automations/import/preview',
  )
}

/** Apply the previewed plan. 409 when `planDigest` is stale or a row still has issues. */
export async function importAutomations(input: AutomationImportInput): Promise<AutomationImportResult> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations.import.$post({
      param: { projectId: queryScope() },
      json: input,
    }),
    '/automations/import',
  )
}

/** The other registered projects' automations, as the editor's template palette lists them
 *  (spec 2026-09-14 Q7). Workspace-level; `exclude` keeps the calling project out. */
export async function getAutomationTemplates(exclude: string | null, opts?: ReadOptions): Promise<AutomationTemplatesResponse> {
  return unwrap(
    await cez.api.v1.workspace['automation-templates'].$get(
      { query: exclude ? { exclude } : {} },
      init(opts),
    ),
    '/workspace/automation-templates',
  )
}

/** Save an approved plan as a reusable chain. A 409 carries `exists: true` on the ApiError —
 *  ask the user, then retry with `overwrite: true`. */
export async function createWorkflow(input: SaveWorkflowInput): Promise<SaveWorkflowResponse> {
  return createWorkflowForProject(queryScope(), input)
}

export async function createWorkflowForProject(projectId: string, input: SaveWorkflowInput): Promise<SaveWorkflowResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].workflows.$post({
      param: { projectId },
      json: input,
    }),
    '/workflows',
  )
}

/** Graph workflows (spec 2026-09-30-workflow-node-editor): the palette's node catalog. */
export async function getWorkflowNodes(opts?: ReadOptions): Promise<WorkflowNodeCatalogResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].workflows.nodes.$get({ param: { projectId: queryScope() } }, init(opts)),
    '/workflows/nodes',
  )
}

/** Structural problems of a graph (`[]` when sound) — the editor calls it as you edit. */
export async function validateWorkflowGraph(graph: WorkflowGraph): Promise<ValidateWorkflowGraphResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].workflows.validate.$post({
      param: { projectId: queryScope() },
      json: { graph },
    }),
    '/workflows/validate',
  )
}

/** Save a `version: 2` graph workflow. A 409 carries `exists: true` like `createWorkflow`. */
export async function saveWorkflowGraph(input: SaveWorkflowGraphInput): Promise<SaveWorkflowResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].workflows.graph.$post({
      param: { projectId: queryScope() },
      json: input,
    }),
    '/workflows/graph',
  )
}

/** Import support for the builder (spec 012): the server parses + validates pasted workflow
 *  YAML (either form) and answers the normalized definition. */
export async function parseWorkflow(yaml: string): Promise<ParsedWorkflow> {
  return unwrap(
    await cez.api.v1.p[':projectId'].workflows.parse.$post({
      param: { projectId: queryScope() },
      json: { yaml },
    }),
    '/workflows/parse',
  )
}

/** Delete a saved workflow file (spec 012 follow-up). Built-ins answer 400 — they have no
 *  file and always come back. */
export async function deleteWorkflow(name: string): Promise<DeleteWorkflowResponse> {
  return deleteWorkflowForProject(queryScope(), name)
}

export async function deleteWorkflowForProject(projectId: string, name: string): Promise<DeleteWorkflowResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].workflows[':name'].$delete({
      param: { projectId, name: encodeURIComponent(name) },
    }),
    `/workflows/${encodeURIComponent(name)}`,
  )
}

// ---- prefs ---------------------------------------------------------------------------------

/** Merges server-side (the stored object spread under the patch) and answers the merged state. */
export async function putUiState(patch: UiState, projectId = queryScope()): Promise<UiState> {
  return unwrap(
    await cez.api.v1.p[':projectId']['ui-state'].$put({
      param: { projectId },
      json: patch,
    }),
    '/ui-state',
  )
}

/** Merge one session's prompt-template edits into the stored list (#2749). */
export async function patchPromptTemplates(
  patch: PatchPromptTemplatesInput,
  projectId = queryScope(),
): Promise<UiState> {
  return unwrap(
    await cez.api.v1.p[':projectId']['ui-state']['prompt-templates'].$patch({
      param: { projectId },
      json: patch,
    }),
    '/ui-state/prompt-templates',
  )
}

/** The cross-project GUI state (`~/.cezar/ui-state.json`, step 2.7). Workspace-level:
 *  `apiPath` never prefixes `/api/workspace/*`. */
export async function getWorkspaceUiState(opts?: ReadOptions): Promise<WorkspaceUiState> {
  return unwrap(await cez.api.v1.workspace['ui-state'].$get({}, init(opts)), '/workspace/ui-state')
}

/** Shallow top-level merge server-side, same as its per-repo twin — send whole top-level
 *  objects (`{ sidebar: {...} }`), never a nested leaf alone. Answers the merged state. */
export async function putWorkspaceUiState(
  patch: SetWorkspaceUiStateInput,
  opts: { keepalive?: boolean } = {},
): Promise<WorkspaceUiState> {
  return unwrap(
    await cez.api.v1.workspace['ui-state'].$put(
      { json: patch },
      { init: { keepalive: opts.keepalive } },
    ),
    '/workspace/ui-state',
  )
}

/**
 * The global settings slice of `~/.cezar/config.json` (step 2.7) — Settings → Resources, (step 4.4)
 * the checkout-root field, and the agent defaults.
 *
 * `agentDefaults` is materialized HERE rather than guarded at each read site, for the same reason
 * the agent-accounts collections are: during development the cockpit and the server can be
 * different versions (Vite serves this bundle while `dist/` or another process serves the API), and
 * an older server answering without the key crashed the accounts page on `.runner`. One boundary,
 * one place a missing key becomes the empty answer it means.
 */
export async function getWorkspaceConfig(opts?: ReadOptions): Promise<WorkspaceConfigResponse> {
  const answer = await unwrap(
    await cez.api.v1.workspace.config.$get({}, init(opts)),
    '/workspace/config',
  )
  return {
    ...answer,
    // Brand settings are additive; a cockpit served against an older cezar build falls back
    // cleanly to its built-in identity instead of failing during shell render.
    branding: answer.branding
      ? { ...answer.branding, logoUrl: answer.branding.logoUrl ? resolveApiUrl(answer.branding.logoUrl) : null }
      : { name: 'cezar', logoUrl: null },
    agentDefaults: answer.agentDefaults ?? {},
    // Additive key: an older server omits it.
    orgSkillsRepos: answer.orgSkillsRepos ?? [],
    resources: {
      ...answer.resources,
      // Older servers omit this additive key; preserve an explicit null (disabled) while
      // defaulting only an absent value.
      idleTimeoutMinutes: answer.resources.idleTimeoutMinutes === undefined
        ? 15
        : answer.resources.idleTimeoutMinutes,
      stallTimeoutMinutes: answer.resources.stallTimeoutMinutes === undefined
        ? 10
        : answer.resources.stallTimeoutMinutes,
    },
  }
}

/** Upload the workspace logo through the shared API boundary (base URL, credentials, and errors). */
export async function uploadWorkspaceBrandingLogo(file: File): Promise<string | null> {
  const form = new FormData()
  form.set('file', file)
  const response = await send('/workspace/branding-logo', { method: 'POST', body: form })
  const body = await readBody(response)
  if (!response.ok) throw errorFor(response.status, response.statusText, body)
  const parsed = parseJson(body)
  const result = workspaceBrandingLogoResponseSchema.safeParse(parsed)
  if (!result.success) throw new ApiError(response.status, 'the cezar server answered /workspace/branding-logo with an unexpected body')
  return result.data.logoUrl ? resolveApiUrl(result.data.logoUrl) : null
}

/**
 * Run a manager job now, as its scheduler would (`POST /workspace/managers/:id/jobs/:jobId/run`).
 * 404 is an unknown job; 409 carries the server's reason (already running, manager inactive).
 * `queued`: it waits behind another turn.
 */
export async function runManagerJobNow(managerId: string, jobId: string): Promise<ManagerJobRunResponse> {
  return unwrapValidated(
    await cez.api.v1.workspace.managers[':id'].jobs[':jobId'].run.$post(
      { param: { id: encodeURIComponent(managerId), jobId: encodeURIComponent(jobId) } },
      init(),
    ),
    '/workspace/managers/:id/jobs/:jobId/run',
    managerJobRunResponseSchema,
  )
}

/** Remove the workspace logo through the shared API boundary. */
export async function deleteWorkspaceBrandingLogo(): Promise<string | null> {
  const response = await send('/workspace/branding-logo', { method: 'DELETE' })
  const body = await readBody(response)
  if (!response.ok) throw errorFor(response.status, response.statusText, body)
  const result = workspaceBrandingLogoResponseSchema.safeParse(parseJson(body))
  if (!result.success) throw new ApiError(response.status, 'the cezar server answered /workspace/branding-logo with an unexpected body')
  return result.data.logoUrl ? resolveApiUrl(result.data.logoUrl) : null
}

/**
 * Live host totals (spec `.ai/specs/2026-09-20-host-resource-telemetry.md`) — the REMOTE
 * cockpit's snapshot of the machine's CPU/memory/swap/load. A local cockpit reads the same
 * sample pushed over the `host` WS topic and never calls this; a remote one cannot open that
 * socket (browser WebSocket carries no proxy credentials), so it reads here instead, on mount
 * and on the existing visibility/reconnect reconcile.
 */
export async function getWorkspaceHostUsage(opts?: ReadOptions): Promise<HostUsage> {
  return unwrap(
    await cez.api.v1.workspace['host-usage'].$get({}, init(opts)),
    '/workspace/host-usage',
  )
}

/**
 * Every agent account on this machine (spec 2026-07-29-agent-profiles) — the discovered defaults
 * plus any extra config dirs. Workspace-level, so never scope-prefixed. Hosted mode answers
 * `{editable: false, profiles: [], …}` rather than leaking host paths.
 *
 * The collections are filled in HERE rather than guarded at each of the ~5 read sites. During
 * development the cockpit and the server can be different versions (Vite serves this bundle while
 * `dist/` or another process serves the API), and an older server answering without `files` or
 * `selections` crashed the accounts pane on `.map` of undefined. Normalizing at the boundary — the
 * job this module already does for provider status — means every consumer can trust the shape, and
 * the next additive field is one line here instead of a hunt for missing `??`s.
 */
export async function getAgentProfiles(opts?: ReadOptions): Promise<AgentProfilesResponse> {
  const answer = await unwrap(
    await cez.api.v1.workspace['agent-profiles'].$get({}, init(opts)),
    '/workspace/agent-profiles',
  )
  return {
    ...answer,
    profileCapableProviders: answer.profileCapableProviders ?? [],
    selections: answer.selections ?? {},
    defaults: answer.defaults ?? {},
    profiles: (answer.profiles ?? []).map((profile) => ({ ...profile, files: profile.files ?? [] })),
  }
}

export async function getAgentFallbackPolicy(input: GetAgentFallbackPolicyQuery, opts?: ReadOptions): Promise<AgentFallbackPolicy> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles']['fallback-policy'].$get({ query: input }, init(opts)),
    '/workspace/agent-profiles/fallback-policy',
  )
}

export async function putAgentFallbackPolicy(input: PutAgentFallbackPolicy, opts?: ReadOptions): Promise<AgentFallbackPolicy> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles']['fallback-policy'].$put({ json: input }, init(opts)),
    '/workspace/agent-profiles/fallback-policy',
  )
}

/** Register an extra config dir as an account. The id is allocated server-side from the label. */
export async function createAgentProfile(
  input: CreateAgentProfileInput,
): Promise<AgentProfileResponse> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles'].$post({ json: input }),
    '/workspace/agent-profiles',
  )
}

export async function connectApiKeyAccount(input: CreateApiKeyAccountInput | { id: string; connection: ApiKeyConnectionInput }) {
  const routes = cez.api.v1.workspace['agent-profiles']
  const response = 'id' in input
    ? await routes[':id']['api-key'].$put({ param: { id: encodeURIComponent(input.id) }, json: input.connection })
    : await routes['api-key'].$post({ json: input })
  if (response.status === 422) {
    const problem = apiKeyProblemResponseSchema.safeParse(await response.clone().json().catch(() => undefined))
    if (problem.success) return problem.data
  }
  return unwrap(response, '/workspace/agent-profiles/api-key')
}

export async function recheckApiKeyAccount(id: string, input: ApiKeyRecheckInput) {
  const response = await cez.api.v1.workspace['agent-profiles'][':id']['api-key'].recheck.$post({
    param: { id: encodeURIComponent(id) },
    json: input,
  })
  if (response.status === 422) {
    const problem = apiKeyProblemResponseSchema.safeParse(await response.clone().json().catch(() => undefined))
    if (problem.success) return problem.data
  }
  return unwrap(response, '/workspace/agent-profiles/:id/api-key/recheck')
}

export async function signOutApiKeyAccount(id: string): Promise<SignOutApiKeyAccountResponse> {
  const response = await cez.api.v1.workspace['agent-profiles'][':id']['api-key'].$delete({ param: { id: encodeURIComponent(id) } })
  return unwrap(response, '/workspace/agent-profiles/:id/api-key')
}

/** One account's auth state, probed for real (spec 2026-07-29-agent-profiles). Off the listing on
 *  purpose: a probe shells out to an agent CLI, so the pane paints first and fills rows in as these
 *  land. `refresh` drops the server's cached answer for this account and re-probes. */
export async function getAgentAccountStatus(
  routeId: string,
  opts?: ReadOptions & { refresh?: boolean; recheck?: boolean },
): Promise<AgentAccountStatusResponse> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles'][':id'].status.$get(
      {
        param: { id: encodeURIComponent(routeId) },
        query: {
          ...(opts?.refresh || opts?.recheck ? { refresh: '1' } : {}),
          ...(opts?.recheck ? { recheck: '1' } : {}),
        },
      },
      init(opts),
    ),
    `/workspace/agent-profiles/${encodeURIComponent(routeId)}/status`,
  )
}

/** Who an account is signed in as (spec 2026-07-29-agent-profiles). Fetched only when the user
 *  asks for it — it is deliberately NOT part of the listing, so "hidden by default" means the data
 *  is absent rather than merely unrendered. Address discovered accounts via `agentAccountRouteId`. */
export async function getAgentAccountDetails(
  routeId: string,
  opts?: ReadOptions,
): Promise<AgentAccountDetailsResponse> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles'][':id'].details.$get(
      { param: { id: encodeURIComponent(routeId) } },
      init(opts),
    ),
    `/workspace/agent-profiles/${encodeURIComponent(routeId)}/details`,
  )
}

/** Open one of an account's own config files — or its folder — in a local app. `file` is a catalog
 *  id (or `folder`); this never sends a path, so the route has no traversal surface. */
export async function openAgentAccountFile(
  routeId: string,
  input: OpenAgentAccountFileInput,
): Promise<OpenAgentAccountFileResponse> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles'][':id'].open.$post({
      param: { id: encodeURIComponent(routeId) },
      json: input,
    }),
    `/workspace/agent-profiles/${encodeURIComponent(routeId)}/open`,
  )
}

/** Point one project's provider at an account. `profileId: null` clears it back to the
 *  discovered account. Lives on the accounts family, not `PATCH /projects`, because the selection
 *  is stored beside the accounts it names. */
export async function selectAgentProfile(
  input: SelectAgentProfileInput,
): Promise<AgentProfileSelectionsResponse> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles'].selection.$put({ json: input }),
    '/workspace/agent-profiles/selection',
  )
}

/** Rename an account or repoint its folder. Partial — send only what changed. */
export async function updateAgentProfile(
  id: string,
  input: UpdateAgentProfileInput,
): Promise<AgentProfileResponse> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles'][':id'].$patch({
      param: { id: encodeURIComponent(id) },
      json: input,
    }),
    `/workspace/agent-profiles/${encodeURIComponent(id)}`,
  )
}

/** Deregister an account. The folder is never touched, and projects using it fall back to the
 *  discovered default (the server scrubs their references in the same write). */
export async function removeAgentProfile(id: string): Promise<RemoveAgentProfileResponse> {
  return unwrap(
    await cez.api.v1.workspace['agent-profiles'][':id'].$delete({
      param: { id: encodeURIComponent(id) },
    }),
    `/workspace/agent-profiles/${encodeURIComponent(id)}`,
  )
}

/** Cached Open Mercato update state for one registered project. The GET is immediate; the
 * server may start a stale detection-only refresh after taking its snapshot. */
export async function getSkillsUpdate(
  projectId: string,
  opts?: ReadOptions,
): Promise<SkillsUpdateState> {
  return unwrap(
    await cez.api.v1.workspace['skills-update'].$get({ query: { projectId } }, init(opts)),
    `/workspace/skills-update?projectId=${encodeURIComponent(projectId)}`,
  )
}

/** Force a bounded detection pass. The browser supplies identity only, never executable input. */
export async function checkSkillsUpdate(projectId: string): Promise<SkillsUpdateState> {
  return unwrap(
    await cez.api.v1.workspace['skills-update'].check.$post({ json: { projectId } }),
    '/workspace/skills-update/check',
  )
}

/** Apply the server-owned, lock-authorized update set. Identity is the only browser input. */
export async function applySkillsUpdate(projectId: string): Promise<SkillsUpdateState> {
  return unwrap(
    await cez.api.v1.workspace['skills-update'].apply.$post({ json: { projectId } }),
    '/workspace/skills-update/apply',
  )
}

/** cezar's own update state: install kind, channel, what the registry has, installed versions
 *  and the in-flight job. The GET answers the cached registry view and refreshes it behind. */
export async function getSelfUpdate(opts?: ReadOptions): Promise<SelfUpdateStatus> {
  return unwrap(await cez.api.v1.workspace['self-update'].$get({}, init(opts)), '/workspace/self-update')
}

/** Force a registry round trip. */
export async function refreshSelfUpdate(): Promise<SelfUpdateStatus> {
  return unwrap(await cez.api.v1.workspace['self-update'].refresh.$post({}), '/workspace/self-update/refresh')
}

/** The development channel's pickers: cezar worktrees and open PRs with a preview build. */
export async function getSelfUpdateDevelopment(opts?: ReadOptions & { refresh?: boolean }): Promise<SelfUpdateDevelopment> {
  return unwrap(
    await cez.api.v1.workspace['self-update'].development.$get({ query: opts?.refresh ? { refresh: '1' } : {} }, init(opts)),
    '/workspace/self-update/development',
  )
}

/** Persist the release channel (`stable`, `nightly` or `development`) in `~/.cezar/config.json`. */
export async function setSelfUpdateChannel(channel: UpdateChannel): Promise<SelfUpdateStatus> {
  return unwrap(
    await cez.api.v1.workspace['self-update'].channel.$put({ json: { channel } }),
    '/workspace/self-update/channel',
  )
}

/** Install `version`, activate it and restart. A version string is the only browser input. */
export async function applySelfUpdate(version: string): Promise<SelfUpdateStatus> {
  return unwrap(
    await cez.api.v1.workspace['self-update'].apply.$post({ json: { version } }),
    '/workspace/self-update/apply',
  )
}

/** "Update when idle": the server applies `version` once no task is running or queued. */
export async function scheduleSelfUpdate(version: string): Promise<SelfUpdateStatus> {
  return unwrap(
    await cez.api.v1.workspace['self-update'].apply.$post({ json: { version, whenIdle: true } }),
    '/workspace/self-update/apply',
  )
}

/** Restart into the already-active managed install (works over the relay and in hosted mode too). */
export async function restartCezar(opts?: { whenIdle?: boolean }): Promise<SelfUpdateStatus> {
  return unwrap(
    await cez.api.v1.workspace['self-update'].restart.$post({ json: opts?.whenIdle ? { whenIdle: true } : {} }),
    '/workspace/self-update/restart',
  )
}

export async function cancelScheduledSelfUpdate(): Promise<SelfUpdateStatus> {
  return unwrap(
    await cez.api.v1.workspace['self-update'].scheduled.$delete({}),
    '/workspace/self-update/scheduled',
  )
}

/** Partial update — absent keys stay untouched; answers the merged config. A `projectsDir`
 *  the server cannot write to comes back as a 400 `ApiError` whose message is the reason,
 *  which is exactly what the Projects pane renders inline (step 4.4). */
export async function putWorkspaceConfig(
  patch: SetWorkspaceConfigInput,
): Promise<WorkspaceConfigResponse> {
  const answer = await unwrap(await cez.api.v1.workspace.config.$put({ json: patch }), '/workspace/config')
  // Same additive-key fallback as getWorkspaceConfig: an older server omits it.
  return { ...answer, orgSkillsRepos: answer.orgSkillsRepos ?? [] }
}

/** Set/clear the agents' config knobs — base branch, default runner, system prompt, per-runner
 *  model presets (Settings → Agents, R6 1.5). Merged into the raw config.json server-side so
 *  unrelated user keys survive; `null` clears a knob back to its default. */
export async function putConfig(patch: SetConfigInput): Promise<SetConfigResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].config.$put({
      param: { projectId: queryScope() },
      json: patch,
    }),
    '/config',
  )
}

/** The worktree management panel (#483): every materialized task worktree with disk usage,
 *  retention state, the total, and the current keep-limit. */
export async function getWorktrees(opts?: ReadOptions): Promise<WorktreesResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].worktrees.$get(
      { param: { projectId: queryScope() } },
      init(opts),
    ),
    '/worktrees',
  )
}

/** "Reclaim now": force the retention enforcer to reclaim over-limit finished worktrees
 *  (directory only — branch kept). Returns the reclaimed run ids. Always 200. */
export async function reclaimWorktrees(): Promise<ReclaimWorktreesResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].worktrees.reclaim.$post({
      param: { projectId: queryScope() },
      json: {},
    }),
    '/worktrees/reclaim',
  )
}

/** Per-row "Delete" in the worktrees panel: reclaim one run's worktree AND its branch
 *  (the existing spec-006 route). 409 while the run is active. */
export async function removeRunWorktree(id: string): Promise<RemoveWorktreeResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id']['remove-worktree'].$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/remove-worktree'),
  )
}

// Capture project at observer creation: async continuations never consult a newly selected project.
export async function openTrackerWatch(projectId: string, input: TrackerWatchInput, signal: AbortSignal) {
  return trackerWatchHandleSchema.parse(await unwrap(await cez.api.v1.p[':projectId'].tracker.watch.$post(
    { param: { projectId }, json: input }, { init: { signal } }), '/tracker/watch'))
}
export async function readTrackerWatch(projectId: string, watchId: string, signal: AbortSignal, after?: number) {
  return trackerWatchSnapshotSchema.parse(await unwrap(await cez.api.v1.p[':projectId'].tracker.watch[':watchId'].$get(
    { param: { projectId, watchId }, query: { after: after === undefined ? undefined : String(after) } }, { init: { signal } }), '/tracker/watch'))
}
export async function refreshTrackerWatch(projectId: string, watchId: string, signal: AbortSignal) {
  return trackerWatchSnapshotSchema.parse(await unwrap(await cez.api.v1.p[':projectId'].tracker.watch[':watchId'].$post(
    { param: { projectId, watchId } }, { init: { signal } }), '/tracker/watch'))
}

// Explicit scope parameters keep late responses and mutations tied to their original project.
export const webhookApi = {
  list: async (projectId: string, signal?: AbortSignal) => unwrap(await cez.api.v1.p[':projectId'].webhooks.$get({ param: { projectId } }, { init: { signal } }), '/webhooks'),
  create: async (projectId: string, json: import('@open-mercato/cezar-api-client').CreateWebhook) => unwrap(await cez.api.v1.p[':projectId'].webhooks.$post({ param: { projectId }, json }), '/webhooks'),
  update: async (projectId: string, id: string, json: import('@open-mercato/cezar-api-client').UpdateWebhook) => unwrap(await cez.api.v1.p[':projectId'].webhooks[':id'].$patch({ param: { projectId, id }, json }), '/webhooks'),
  remove: async (projectId: string, id: string, expectedRevision: number) => unwrap(await cez.api.v1.p[':projectId'].webhooks[':id'].$delete({ param: { projectId, id }, json: { expectedRevision } }), '/webhooks'),
  activate: async (projectId: string, id: string, expectedRevision: number) => unwrap(await cez.api.v1.p[':projectId'].webhooks[':id'].activate.$post({ param: { projectId, id }, json: { expectedRevision, confirmed: true } }), '/webhooks'),
  pause: async (projectId: string, id: string, expectedRevision: number) => unwrap(await cez.api.v1.p[':projectId'].webhooks[':id'].pause.$post({ param: { projectId, id }, json: { expectedRevision } }), '/webhooks'),
  resume: async (projectId: string, id: string, expectedRevision: number) => unwrap(await cez.api.v1.p[':projectId'].webhooks[':id'].resume.$post({ param: { projectId, id }, json: { expectedRevision, confirmed: true } }), '/webhooks'),
  rotate: async (projectId: string, id: string, expectedRevision: number, mode: 'graceful' | 'revoke_now') => unwrap(await cez.api.v1.p[':projectId'].webhooks[':id']['rotate-secret'].$post({ param: { projectId, id }, json: { expectedRevision, mode } }), '/webhooks'),
  test: async (projectId: string, id: string, json: import('@open-mercato/cezar-api-client').WebhookOperation) => unwrap(await cez.api.v1.p[':projectId'].webhooks[':id'].test.$post({ param: { projectId, id }, json }), '/webhooks'),
  retry: async (projectId: string, deliveryId: string, json: import('@open-mercato/cezar-api-client').WebhookOperation) => unwrap(await cez.api.v1.p[':projectId'].webhooks.deliveries[':deliveryId'].retry.$post({ param: { projectId, deliveryId }, json }), '/webhooks'),
  replay: async (projectId: string, deliveryId: string, json: import('@open-mercato/cezar-api-client').WebhookOperation) => unwrap(await cez.api.v1.p[':projectId'].webhooks.deliveries[':deliveryId'].replay.$post({ param: { projectId, deliveryId }, json: { ...json, confirmed: true } }), '/webhooks'),
  acknowledge: async (projectId: string, expectedChangeSequence: number) => unwrap(await cez.api.v1.p[':projectId'].webhooks.notice.acknowledge.$post({ param: { projectId }, json: { expectedChangeSequence } }), '/webhooks'),
  history: async (projectId: string, cursor?: string) => unwrap(await cez.api.v1.p[':projectId'].webhooks.history.$get({ param: { projectId }, query: { limit: '100', ...(cursor ? { cursor } : {}) } }), '/webhooks/history'),
  deliveries: async (projectId: string, id: string, cursor?: string, taskId?: string) => unwrap(await cez.api.v1.p[':projectId'].webhooks[':id'].deliveries.$get({ param: { projectId, id }, query: { limit: '100', ...(cursor ? { cursor } : {}), ...(taskId ? { taskId } : {}) } }), '/webhooks/deliveries'),
  activity: async (projectId: string, id: string) => unwrap(await cez.api.v1.p[':projectId'].webhooks[':id'].activity.$get({ param: { projectId, id } }), '/webhooks/activity'),
}

/** Worktree lifecycle reads/actions share the existing scope and authenticated transport. */
export async function getWorktreeLifecycle(query: z.output<typeof lifecycleListQuerySchema> = { limit: 50 }, opts?: ReadOptions): Promise<z.infer<typeof lifecycleListResponseSchema>> {
  return unwrap(await cez.api.v1.p[':projectId']['worktree-lifecycle'].$get({
    param: { projectId: queryScope() },
    query: { cursor: query.cursor, limit: query.limit, attentionOnly: query.attentionOnly === undefined ? undefined : query.attentionOnly ? 'true' : 'false' },
  }, init(opts)), '/worktree-lifecycle')
}
export async function getWorktreeLifecycleDetail(worktreeId: string, opts?: ReadOptions): Promise<z.infer<typeof lifecycleDetailResponseSchema>> {
  return unwrap(await cez.api.v1.p[':projectId']['worktree-lifecycle'][':worktreeId'].$get({ param: { projectId: queryScope(), worktreeId } }, init(opts)), '/worktree-lifecycle')
}
export async function getLifecycleOperation(operationId: string, opts?: ReadOptions): Promise<z.infer<typeof lifecycleOperationResponseSchema>> {
  return unwrap(await cez.api.v1.p[':projectId']['worktree-lifecycle'].operations[':operationId'].$get({ param: { projectId: queryScope(), operationId } }, init(opts)), '/worktree-lifecycle/operations')
}
export async function getLifecycleOutput(operationId: string, afterSeq = 0, opts?: ReadOptions): Promise<LifecycleOutputResponse> {
  return unwrap(await cez.api.v1.p[':projectId']['worktree-lifecycle'].operations[':operationId'].output.$get({ param: { projectId: queryScope(), operationId }, query: { afterSeq, limit: 100 } }, init(opts)), '/worktree-lifecycle/operations/output')
}
export async function startLifecycleRemoval(input: StartLifecycleRemovalInput, projectScope = queryScope()): Promise<z.infer<typeof lifecycleOperationResponseSchema>> {
  return unwrap(await cez.api.v1.p[':projectId']['worktree-lifecycle'].operations.$post({ param: { projectId: projectScope }, json: input }), '/worktree-lifecycle/operations')
}
export async function actOnLifecycleOperation(operationId: string, input: LifecycleActionInput): Promise<z.infer<typeof lifecycleOperationResponseSchema>> {
  return unwrap(await cez.api.v1.p[':projectId']['worktree-lifecycle'].operations[':operationId'].actions.$post({ param: { projectId: queryScope(), operationId }, json: input }), '/worktree-lifecycle/operations/actions')
}
export async function previewLifecycleCommand(input: z.infer<typeof lifecyclePreviewInputSchema>): Promise<LifecyclePreviewResponse> {
  return unwrap(await cez.api.v1.p[':projectId']['worktree-lifecycle'].preview.$post({ param: { projectId: queryScope() }, json: input }), '/worktree-lifecycle/preview')
}

/** Hand the session off to a real terminal (spec 003), in the run's worktree when it still
 *  exists. On 409 the ApiError's `command` carries the manual `cd … && <resume>` to copy. */
/* ── The workspace terminal (spec `2026-10-07-task-workspace` §6) ──────────────────────────────
 *
 * Output is read with a CURSOR rather than streamed: the same call serves a local cockpit (woken
 * by the session's WebSocket topic, which carries only the cursor) and a hosted one (polling,
 * because a browser WebSocket cannot carry reverse-proxy credentials). One format, one replay
 * rule, and terminal bytes never touch the workspace-level socket bus.
 */

export async function getRunTerminal(id: string, projectScope = queryScope()): Promise<TerminalState> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].terminal.$get({
      param: { projectId: projectScope, id: encodeURIComponent(id) },
    }),
    runPath(id, '/terminal'),
  )
}

/** The project's tasks whose terminal has a command running (the branch list's dots). */
export async function getBusyTerminals(projectScope = queryScope()): Promise<TerminalsBusyResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].terminals.busy.$get({ param: { projectId: projectScope } }),
    '/terminals/busy',
  )
}

export async function createRunTerminal(id: string, body: TerminalCreateInput): Promise<TerminalSession> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].terminal.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: body,
    }),
    runPath(id, '/terminal'),
  )
}

export async function readRunTerminal(id: string, sessionId: string, cursor: number): Promise<TerminalOutput> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].terminal[':sessionId'].output.$get({
      param: { projectId: queryScope(), id: encodeURIComponent(id), sessionId },
      query: { cursor: String(cursor) },
    }),
    runPath(id, `/terminal/${sessionId}/output`),
  )
}

export async function writeRunTerminal(id: string, sessionId: string, data: string): Promise<void> {
  await unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].terminal[':sessionId'].input.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id), sessionId },
      json: { data },
    }),
    runPath(id, `/terminal/${sessionId}/input`),
  )
}

export async function resizeRunTerminal(id: string, sessionId: string, cols: number, rows: number): Promise<void> {
  await unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].terminal[':sessionId'].resize.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id), sessionId },
      json: { cols, rows },
    }),
    runPath(id, `/terminal/${sessionId}/resize`),
  )
}

export async function stopRunTerminal(id: string, sessionId: string): Promise<void> {
  await unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].terminal[':sessionId'].$delete({
      param: { projectId: queryScope(), id: encodeURIComponent(id), sessionId },
    }),
    runPath(id, `/terminal/${sessionId}`),
  )
}

/** Addresses this task's terminals printed, each probed for whether anything is listening
 *  (spec §7). Nothing is opened by reading this — that is the user's click. */
export async function getRunTerminalUrls(id: string): Promise<DetectedUrlsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].terminal.urls.$get({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/terminal/urls'),
  )
}

/** Commands the task's own project defines, each with the file it came from (spec §6). */
export async function getRunTerminalCommands(id: string): Promise<DiscoveredCommandsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].terminal.commands.$get({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/terminal/commands'),
  )
}

/* ── The project terminal (#1526): the same shells, opened in the project root ──────────────── */

export async function getProjectTerminal(): Promise<TerminalState> {
  return unwrap(await cez.api.v1.p[':projectId'].terminal.$get({ param: { projectId: queryScope() } }), '/terminal')
}

export async function createProjectTerminal(body: TerminalCreateInput): Promise<TerminalSession> {
  return unwrap(
    await cez.api.v1.p[':projectId'].terminal.$post({ param: { projectId: queryScope() }, json: body }),
    '/terminal',
  )
}

export async function readProjectTerminal(sessionId: string, cursor: number): Promise<TerminalOutput> {
  return unwrap(
    await cez.api.v1.p[':projectId'].terminal[':sessionId'].output.$get({
      param: { projectId: queryScope(), sessionId },
      query: { cursor: String(cursor) },
    }),
    `/terminal/${sessionId}/output`,
  )
}

export async function writeProjectTerminal(sessionId: string, data: string): Promise<void> {
  await unwrap(
    await cez.api.v1.p[':projectId'].terminal[':sessionId'].input.$post({
      param: { projectId: queryScope(), sessionId },
      json: { data },
    }),
    `/terminal/${sessionId}/input`,
  )
}

export async function resizeProjectTerminal(sessionId: string, cols: number, rows: number): Promise<void> {
  await unwrap(
    await cez.api.v1.p[':projectId'].terminal[':sessionId'].resize.$post({
      param: { projectId: queryScope(), sessionId },
      json: { cols, rows },
    }),
    `/terminal/${sessionId}/resize`,
  )
}

export async function stopProjectTerminal(sessionId: string): Promise<void> {
  await unwrap(
    await cez.api.v1.p[':projectId'].terminal[':sessionId'].$delete({ param: { projectId: queryScope(), sessionId } }),
    `/terminal/${sessionId}`,
  )
}

/** Commands the project root defines, each with the file it came from. */
export async function getProjectTerminalCommands(): Promise<DiscoveredCommandsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].terminal.commands.$get({ param: { projectId: queryScope() } }),
    '/terminal/commands',
  )
}

/** The project's start recipes, the team's and this user's (spec `2026-10-09-design-mode` §7c). */
export async function getStartApp(): Promise<StartAppState> {
  return unwrap(
    await cez.api.v1.p[':projectId']['start-app'].$get({ param: { projectId: queryScope() } }),
    '/start-app',
  )
}

/** Save or (with `recipe: null`) remove one scope's start recipe. */
export async function setStartApp(body: StartAppSet): Promise<StartAppState> {
  return unwrap(
    await cez.api.v1.p[':projectId']['start-app'].$put({ param: { projectId: queryScope() }, json: body }),
    '/start-app',
  )
}

/**
 * A task's saved workspace layouts, from the cezar that owns the task (spec
 * `.ai/specs/2026-10-07-task-workspace.md` §5.3). `layouts: null` means the task has never been
 * opened — distinct from an empty list, which is a workspace the user emptied on purpose.
 */
export async function getRunLayouts(id: string): Promise<WorkspaceLayoutsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].layouts.$get({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
    }),
    runPath(id, '/layouts'),
  )
}

export async function putRunLayouts(
  id: string,
  body: WorkspaceLayouts,
  // The pagehide flush, as for `putRunDraft` — and with the same fallback: a body over the
  // keepalive allowance is REJECTED by the browser, so it goes as an ordinary request instead.
  opts?: { keepalive?: boolean },
): Promise<WorkspaceLayoutsResponse> {
  const keepalive =
    opts?.keepalive === true && new TextEncoder().encode(JSON.stringify(body)).length <= KEEPALIVE_BODY_MAX
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].layouts.$put(
      {
        param: { projectId: queryScope(), id: encodeURIComponent(id) },
        json: body,
      },
      { init: { keepalive } },
    ),
    runPath(id, '/layouts'),
  )
}

export async function previewDeferredStart(body: import('@open-mercato/cezar-api-client').DeferredPreviewInput) {
  return unwrap(await cez.api.v1.p[':projectId']['deferred-start'].preview.$post({ param: { projectId: queryScope() }, json: body }), '/deferred-start/preview')
}
export async function createDeferredStart(body: import('@open-mercato/cezar-api-client').DeferredCreateInput) {
  return unwrap(await cez.api.v1.p[':projectId']['deferred-start'].$post({ param: { projectId: queryScope() }, json: body }), '/deferred-start')
}

export async function getDeferredStartOptions(body: import('@open-mercato/cezar-api-client').DeferredOptionsInput) {
  return unwrap(await cez.api.v1.p[':projectId']['deferred-start'].options.$post({ param: { projectId: queryScope() }, json: body }), '/deferred-start/options')
}

/** Image data goes through the same credentials, API base and project scope as the thread. */
export async function getGithubAsset(url: string, opts?: ReadOptions, projectScope = queryScope()): Promise<GithubAssetResponse> {
  return unwrap(await cez.api.v1.p[':projectId'].github.asset.$post({
    param: { projectId: projectScope }, json: { url },
  }, init(opts)), '/github/asset')
}

export async function updateTaskReviewReceipt(
  id: string, requestId: string, input: GoalReviewReceiptInput, projectId = queryScope(),
): Promise<TaskReviewReceiptResponse> {
  return unwrap(await cez.api.v1.p[':projectId'].runs[':id']['review-receipts'][':requestId'].$post({
    param: { projectId: encodeURIComponent(projectId), id: encodeURIComponent(id), requestId: encodeURIComponent(requestId) }, json: input,
  }, desktopReviewReceiptOptions(input)), `/runs/${id}/review-receipts/${requestId}`)
}

// ---- task tags (spec 2026-11-23-task-tags) ------------------------------------------------

/** The personal task-tag registry. Workspace-level: one list, whichever project is on screen. */
export async function getTaskTags(opts?: ReadOptions): Promise<TaskTagsList> {
  return unwrap(await cez.api.v1.workspace['task-tags'].$get({}, init(opts)), '/workspace/task-tags')
}

export async function createTaskTag(input: CreateTaskTagInput): Promise<{ tag: TaskTag }> {
  return unwrap(await cez.api.v1.workspace['task-tags'].$post({ json: input }), '/workspace/task-tags')
}

export async function updateTaskTag(tagId: string, patch: PatchTaskTagInput): Promise<{ tag: TaskTag }> {
  return unwrap(
    await cez.api.v1.workspace['task-tags'][':tagId'].$patch({ param: { tagId }, json: patch }),
    `/workspace/task-tags/${tagId}`,
  )
}

export async function deleteTaskTag(tagId: string): Promise<{ deleted: true }> {
  return unwrap(
    await cez.api.v1.workspace['task-tags'][':tagId'].$delete({ param: { tagId } }),
    `/workspace/task-tags/${tagId}`,
  )
}

/** A delta on one run's tags — never a whole-list replacement (D8). */
export async function editRunTags(id: string, delta: RunTagsDeltaInput): Promise<RunTagsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].runs[':id'].tags.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: delta,
    }),
    `${runPath(id)}/tags`,
  )
}
/** Provider administration keeps project scope explicit and orphan recovery workspace-wide. */
function createChatApi(provider: 'telegram' | 'slack' | 'discord') { return {
  bindings: async (signal?: AbortSignal) => unwrap(await cez.api.v1[provider]['bot-bindings'].$get({}, { init: { signal } }), `/${provider}/bot-bindings`),
  releaseBinding: async (botId: string, expectedRevision: string) => unwrap(await cez.api.v1[provider]['bot-bindings'][':botId'].$delete({ param: { botId }, query: { expectedRevision, confirmOrphanRelease: 'true' } }), `/${provider}/bot-bindings`),
  list: async (projectId: string, signal?: AbortSignal) => unwrap(await cez.api.v1.p[':projectId'][provider].$get({ param: { projectId } }, { init: { signal } }), `/${provider}`),
  activity: async (projectId: string, signal?: AbortSignal, before?: string) => unwrap(await cez.api.v1.p[':projectId'][provider].activity.$get({ param: { projectId }, query: { limit: '50', ...(before ? { before } : {}) } }, { init: { signal } }), `/${provider}/activity`),
  enable: async (projectId: string, id: string, expectedRevision: string, enabled: boolean, groupVisibilityAccepted = false) => unwrap(await cez.api.v1.p[':projectId'][provider].receivers[':id'].$patch({ param: { projectId, id }, json: { expectedRevision, enabled, ...(groupVisibilityAccepted ? { groupVisibilityAccepted: true as const } : {}) } }), `/${provider}/receivers`),
  permissions: async (projectId: string, id: string, expectedRevision: string, permissions: import('@open-mercato/cezar-api-client').ChatInboundGrant['permissions']) => unwrap(await cez.api.v1.p[':projectId'][provider].grants[':id'].$patch({ param: { projectId, id }, json: { expectedRevision, permissions } }), `/${provider}/grants`),
  revoke: async (projectId: string, id: string, expectedRevision: string) => unwrap(await cez.api.v1.p[':projectId'][provider].grants[':id'].$delete({ param: { projectId, id }, query: { expectedRevision } }), `/${provider}/grants`),
  reset: async (projectId: string, botId: string, expectedRevision: string) => unwrap(await cez.api.v1.p[':projectId'][provider].bots[':botId'].reset.$post({ param: { projectId, botId }, json: { expectedRevision, confirmReset: true } }), `/${provider}/reset`),
  disconnect: async (projectId: string, botId: string, expectedRevision: string) => unwrap(await cez.api.v1.p[':projectId'][provider].bots[':botId'].binding.$delete({ param: { projectId, botId }, query: { expectedRevision } }), `/${provider}/binding`),
  setup: {
    begin: async (projectId: string, json: import('@open-mercato/cezar-api-client').ChatSetupBegin) => unwrap(await cez.api.v1.p[':projectId'][provider].setup.$post({ param: { projectId }, json }), `/${provider}/setup`),
    status: async (projectId: string, id: string, signal?: AbortSignal) => unwrap(await cez.api.v1.p[':projectId'][provider].setup[':id'].$get({ param: { projectId, id } }, { init: { signal } }), `/${provider}/setup`),
    activate: async (projectId: string, id: string, json: Omit<import('@open-mercato/cezar-api-client').ChatSetupActivate, 'activate'>) => unwrap(await cez.api.v1.p[':projectId'][provider].setup[':id'].activate.$post({ param: { projectId, id }, json: { ...json, activate: true } }), `/${provider}/setup/activate`),
    cancel: async (projectId: string, id: string) => unwrap(await cez.api.v1.p[':projectId'][provider].setup[':id'].$delete({ param: { projectId, id } }), `/${provider}/setup`),
  },
} }
export const telegramApi = createChatApi('telegram')
export const slackApi = createChatApi('slack')
export const discordApi = createChatApi('discord')

export function createExtensionChatApi(extensionId: string, providerId: string) { return {
  bindings: async (signal?: AbortSignal) => unwrap(await cez.api.v1['extension-chat'][':extensionId'][':providerId']['bot-bindings'].$get({ param: { extensionId, providerId } }, { init: { signal } }), `/${extensionId}/${providerId}/bot-bindings`),
  releaseBinding: async (botId: string, expectedRevision: string) => unwrap(await cez.api.v1['extension-chat'][':extensionId'][':providerId']['bot-bindings'][':botId'].$delete({ param: { extensionId, providerId, botId }, query: { expectedRevision, confirmOrphanRelease: 'true' } }), `/${extensionId}/${providerId}/bot-bindings`),
  list: async (projectId: string, signal?: AbortSignal) => unwrap(await cez.api.v1.p[':projectId'].extensions[':extensionId'].chat[':providerId'].$get({ param: { extensionId, providerId, projectId } }, { init: { signal } }), `/${extensionId}/${providerId}`),
  activity: async (projectId: string, signal?: AbortSignal, before?: string) => unwrap(await cez.api.v1.p[':projectId'].extensions[':extensionId'].chat[':providerId'].activity.$get({ param: { extensionId, providerId, projectId }, query: { limit: '50', ...(before ? { before } : {}) } }, { init: { signal } }), `/${extensionId}/${providerId}/activity`),
  enable: async (projectId: string, id: string, expectedRevision: string, enabled: boolean, groupVisibilityAccepted = false) => unwrap(await cez.api.v1.p[':projectId'].extensions[':extensionId'].chat[':providerId'].receivers[':id'].$patch({ param: { extensionId, providerId, projectId, id }, json: { expectedRevision, enabled, ...(groupVisibilityAccepted ? { groupVisibilityAccepted: true as const } : {}) } }), `/${extensionId}/${providerId}/receivers`),
  permissions: async (projectId: string, id: string, expectedRevision: string, permissions: import('@open-mercato/cezar-api-client').ChatInboundGrant['permissions']) => unwrap(await cez.api.v1.p[':projectId'].extensions[':extensionId'].chat[':providerId'].grants[':id'].$patch({ param: { extensionId, providerId, projectId, id }, json: { expectedRevision, permissions } }), `/${extensionId}/${providerId}/grants`),
  revoke: async (projectId: string, id: string, expectedRevision: string) => unwrap(await cez.api.v1.p[':projectId'].extensions[':extensionId'].chat[':providerId'].grants[':id'].$delete({ param: { extensionId, providerId, projectId, id }, query: { expectedRevision } }), `/${extensionId}/${providerId}/grants`),
  reset: async (projectId: string, botId: string, expectedRevision: string) => unwrap(await cez.api.v1.p[':projectId'].extensions[':extensionId'].chat[':providerId'].bots[':botId'].reset.$post({ param: { extensionId, providerId, projectId, botId }, json: { expectedRevision, confirmReset: true } }), `/${extensionId}/${providerId}/reset`),
  disconnect: async (projectId: string, botId: string, expectedRevision: string) => unwrap(await cez.api.v1.p[':projectId'].extensions[':extensionId'].chat[':providerId'].bots[':botId'].binding.$delete({ param: { extensionId, providerId, projectId, botId }, query: { expectedRevision } }), `/${extensionId}/${providerId}/binding`),
  setup: {
    begin: async (projectId: string, json: import('@open-mercato/cezar-api-client').ChatSetupBegin) => unwrap(await cez.api.v1.p[':projectId'].extensions[':extensionId'].chat[':providerId'].setup.$post({ param: { extensionId, providerId, projectId }, json }), `/${extensionId}/${providerId}/setup`),
    status: async (projectId: string, id: string, signal?: AbortSignal) => unwrap(await cez.api.v1.p[':projectId'].extensions[':extensionId'].chat[':providerId'].setup[':id'].$get({ param: { extensionId, providerId, projectId, id } }, { init: { signal } }), `/${extensionId}/${providerId}/setup`),
    activate: async (projectId: string, id: string, json: Omit<import('@open-mercato/cezar-api-client').ChatSetupActivate, 'activate'>) => unwrap(await cez.api.v1.p[':projectId'].extensions[':extensionId'].chat[':providerId'].setup[':id'].activate.$post({ param: { extensionId, providerId, projectId, id }, json: { ...json, activate: true } }), `/${extensionId}/${providerId}/setup/activate`),
    cancel: async (projectId: string, id: string) => unwrap(await cez.api.v1.p[':projectId'].extensions[':extensionId'].chat[':providerId'].setup[':id'].$delete({ param: { extensionId, providerId, projectId, id } }), `/${extensionId}/${providerId}/setup`),
  },
} }
