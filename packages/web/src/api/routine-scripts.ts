import type {
  RoutineScriptCopiesResponse, RoutineScriptFileResponse, RoutineScriptGitAttachInput, RoutineScriptGitResult,
  RoutineScriptHistoryResponse, RoutineScriptImprovementsResponse, RoutineScriptAgent, RoutineScriptAgentChoices, RoutineScriptImproveInput, RoutineScriptMigrateResponse,
  RoutineScriptRunInput, RoutineScriptRunsResponse, RoutineScriptsResponse,
} from '@open-mercato/cezar-api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { cez, unwrap } from './client'

/** The routine scripts store under ~/.cezar/scripts: one git repository, a folder per project. */

const scripts = () => cez.api.v1.p[':projectId']['routine-scripts']
const PATH = '/routine-scripts'

export const routineScriptKeys = {
  all: ['routine-scripts'] as const,
  list: (projectId: string) => ['routine-scripts', projectId, 'list'] as const,
  history: (projectId: string, path: string) => ['routine-scripts', projectId, 'history', path] as const,
  file: (projectId: string, path: string, sha?: string) => ['routine-scripts', projectId, 'file', path, sha ?? 'now'] as const,
  copies: (projectId: string, id: string) => ['routine-scripts', projectId, 'copies', id] as const,
}

export async function getRoutineScripts(projectId: string, fresh = false, signal?: AbortSignal): Promise<RoutineScriptsResponse> {
  return unwrap(await scripts().$get({ param: { projectId }, query: fresh ? { fresh: '1' } : {} }, { init: { signal } }), PATH)
}

export async function getRoutineScriptHistory(projectId: string, path: string, signal?: AbortSignal): Promise<RoutineScriptHistoryResponse> {
  return unwrap(await scripts().history.$get({ param: { projectId }, query: { path } }, { init: { signal } }), `${PATH}/history`)
}

export async function getRoutineScriptFile(projectId: string, path: string, sha?: string, signal?: AbortSignal): Promise<RoutineScriptFileResponse> {
  return unwrap(await scripts().file.$get({ param: { projectId }, query: { path, ...(sha ? { sha } : {}) } }, { init: { signal } }), `${PATH}/file`)
}

export async function saveRoutineScript(projectId: string, input: { path: string; content: string; message?: string }) {
  return unwrap(await scripts().file.$put({ param: { projectId }, json: input }), `${PATH}/file`)
}

export async function getRoutineScriptCopies(projectId: string, id: string, signal?: AbortSignal): Promise<RoutineScriptCopiesResponse> {
  return unwrap(await scripts().copies.$get({ param: { projectId }, query: { id } }, { init: { signal } }), `${PATH}/copies`)
}

export async function restoreRoutineScript(projectId: string, id: string, copyId: string) {
  return unwrap(await scripts().restore.$post({ param: { projectId }, json: { id, copyId } }), `${PATH}/restore`)
}

export async function migrateRoutineScripts(projectId: string, ids: string[]): Promise<RoutineScriptMigrateResponse> {
  return unwrap(await scripts().migrate.$post({ param: { projectId }, json: { ids } }), `${PATH}/migrate`)
}

export async function attachScriptsRepo(projectId: string, input: RoutineScriptGitAttachInput): Promise<RoutineScriptGitResult> {
  return unwrap(await scripts().git.attach.$post({ param: { projectId }, json: input }), `${PATH}/git/attach`)
}

export async function detachScriptsRepo(projectId: string) {
  return unwrap(await scripts().git.detach.$post({ param: { projectId } }), `${PATH}/git/detach`)
}

export async function pushScriptsRepo(projectId: string): Promise<RoutineScriptGitResult> {
  return unwrap(await scripts().git.push.$post({ param: { projectId } }), `${PATH}/git/push`)
}

export async function pullScriptsRepo(projectId: string): Promise<RoutineScriptGitResult> {
  return unwrap(await scripts().git.pull.$post({ param: { projectId } }), `${PATH}/git/pull`)
}

export async function setScriptsAutoPush(projectId: string, autoPush: boolean): Promise<RoutineScriptGitResult> {
  return unwrap(await scripts().git.settings.$put({ param: { projectId }, json: { autoPush } }), `${PATH}/git/settings`)
}

export function useRoutineScripts(projectId: string | undefined, options: { fresh?: boolean; enabled?: boolean } = {}) {
  return useQuery({
    queryKey: routineScriptKeys.list(projectId ?? ''),
    queryFn: ({ signal }) => getRoutineScripts(projectId!, options.fresh, signal),
    enabled: !!projectId && options.enabled !== false,
    networkMode: 'always',
  })
}

export function useRoutineScriptHistory(projectId: string | undefined, path: string | undefined, enabled = true) {
  return useQuery({
    queryKey: routineScriptKeys.history(projectId ?? '', path ?? ''),
    queryFn: ({ signal }) => getRoutineScriptHistory(projectId!, path!, signal),
    enabled: enabled && !!projectId && !!path,
    networkMode: 'always',
  })
}

export function useRoutineScriptFile(projectId: string | undefined, path: string | undefined, sha?: string, enabled = true) {
  return useQuery({
    queryKey: routineScriptKeys.file(projectId ?? '', path ?? '', sha),
    queryFn: ({ signal }) => getRoutineScriptFile(projectId!, path!, sha, signal),
    enabled: enabled && !!projectId && !!path,
    networkMode: 'always',
  })
}

export function useRoutineScriptCopies(projectId: string | undefined, automationId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: routineScriptKeys.copies(projectId ?? '', automationId ?? ''),
    queryFn: ({ signal }) => getRoutineScriptCopies(projectId!, automationId!, signal),
    enabled: enabled && !!projectId && !!automationId,
    networkMode: 'always',
  })
}

/** Any store change refreshes every store read and the routines that name a script. */
export function useInvalidateRoutineScripts() {
  const client = useQueryClient()
  return () => Promise.all([
    client.invalidateQueries({ queryKey: routineScriptKeys.all }),
    client.invalidateQueries({ queryKey: ['workspace', 'managers'] }),
    client.invalidateQueries({ predicate: (query) => query.queryKey[1] === 'routine-automation' || query.queryKey[0] === 'routine-script-files' }),
  ])
}

export function useScriptsMutation<A extends unknown[], R>(work: (...args: A) => Promise<R>) {
  const invalidate = useInvalidateRoutineScripts()
  return useMutation({ mutationFn: (args: A) => work(...args), onSettled: () => invalidate() })
}

// ---- Run and Edit with agent (design 2026-12-21 scripts-run-improve) ---------------------------

export const scriptRunKeys = {
  runs: (projectId: string, path: string) => ['routine-scripts', projectId, 'runs', path] as const,
  improvements: (projectId: string) => ['routine-scripts', projectId, 'improvements'] as const,
  agents: (projectId: string, automationId: string, automatic: boolean) => ['routine-scripts', projectId, 'agents', automationId, automatic] as const,
}

export async function runRoutineScript(projectId: string, input: RoutineScriptRunInput): Promise<{ runId: string }> {
  return unwrap(await scripts().run.$post({ param: { projectId }, json: input }), `${PATH}/run`)
}

export async function getRoutineScriptRuns(projectId: string, path: string, signal?: AbortSignal): Promise<RoutineScriptRunsResponse> {
  return unwrap(await scripts().runs.$get({ param: { projectId }, query: { path } }, { init: { signal } }), `${PATH}/runs`)
}

export async function stopRoutineScriptRun(projectId: string, runId: string) {
  return unwrap(await scripts().runs[':runId'].stop.$post({ param: { projectId, runId } }), `${PATH}/runs/stop`)
}

export async function getRoutineScriptImprovements(projectId: string, signal?: AbortSignal): Promise<RoutineScriptImprovementsResponse> {
  return unwrap(await scripts().improvements.$get({ param: { projectId } }, { init: { signal } }), `${PATH}/improvements`)
}

export async function improveRoutineScript(projectId: string, input: RoutineScriptImproveInput): Promise<{ taskId: string }> {
  return unwrap(await scripts().improve.$post({ param: { projectId }, json: input }), `${PATH}/improve`)
}

/** `draftSha256` names the reviewed draft: the server refuses a draft that changed since. */
export async function keepRoutineScriptChange(projectId: string, taskId: string, draftSha256: string, message?: string) {
  return unwrap(await scripts().improve[':taskId'].keep.$post({ param: { projectId, taskId }, json: { draftSha256, ...(message ? { message } : {}) } }), `${PATH}/improve/keep`)
}

export async function getRoutineScriptAgentChoices(projectId: string, automationId?: string, automatic = true, signal?: AbortSignal): Promise<RoutineScriptAgentChoices> {
  const query = { ...(automationId ? { automationId } : {}), ...(automatic ? {} : { automatic: '0' as const }) }
  return unwrap(await scripts().agents.$get({ param: { projectId }, query }, { init: { signal } }), `${PATH}/agents`)
}

/** Which accounts are out of limits and, with `automatic`, what Automatic would pick now; read while a picker shows. */
export function useRoutineScriptAgentChoices(projectId: string | undefined, automationId?: string, automatic = true, enabled = true) {
  return useQuery({
    queryKey: scriptRunKeys.agents(projectId ?? '', automationId ?? '', automatic),
    queryFn: ({ signal }) => getRoutineScriptAgentChoices(projectId!, automationId, automatic, signal),
    enabled: enabled && !!projectId,
    networkMode: 'always',
    staleTime: 30_000,
  })
}

/** Move a live Edit with agent round to another agent; its conversation is handed over. */
export async function switchRoutineScriptAgent(projectId: string, taskId: string, agent: RoutineScriptAgent): Promise<{ summary: string }> {
  return unwrap(await scripts().improve[':taskId'].agent.$post({ param: { projectId, taskId }, json: agent }), `${PATH}/improve/agent`)
}

export async function discardRoutineScriptChange(projectId: string, taskId: string) {
  return unwrap(await scripts().improve[':taskId'].discard.$post({ param: { projectId, taskId } }), `${PATH}/improve/discard`)
}

/** A script's newest test runs; polled while one is running. */
export function useRoutineScriptRuns(projectId: string | undefined, path: string | undefined, enabled = true) {
  return useQuery({
    queryKey: scriptRunKeys.runs(projectId ?? '', path ?? ''),
    queryFn: ({ signal }) => getRoutineScriptRuns(projectId!, path!, signal),
    enabled: enabled && !!projectId && !!path,
    networkMode: 'always',
    refetchInterval: (query) => (query.state.data?.runs.some((run) => run.status === 'running') ? 1000 : false),
  })
}

/** Open Edit with agent rounds in a project; polled while an agent works. */
export function useRoutineScriptImprovements(projectId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: scriptRunKeys.improvements(projectId ?? ''),
    queryFn: ({ signal }) => getRoutineScriptImprovements(projectId!, signal),
    enabled: enabled && !!projectId,
    networkMode: 'always',
    refetchInterval: (query) => (query.state.data?.improvements.some((row) => row.status === 'working' || row.status === 'waiting') ? 4000 : false),
  })
}
