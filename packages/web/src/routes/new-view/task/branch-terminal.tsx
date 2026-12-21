import { useQueries, useQuery } from '@tanstack/react-query'
import { TerminalIcon } from 'lucide-react'
import { useMemo } from 'react'

import { getBusyTerminals, getRunTerminal } from '@/api/client'
import { useHealth } from '@/api/queries'
import type { TerminalState } from '@open-mercato/cezar-api-client'

/** A branch's terminal (item-7bc3d4): what its shells are doing, for the collapsed bar and the
 *  branch list's dots. Each read runs one `ps` on the host, so it is polled slowly and only
 *  while the page is visible. */
const STATUS_REFRESH_MS = 5_000
const DOTS_REFRESH_MS = 10_000

const terminalKey = (projectId: string, runId: string) => ['branch-terminal', projectId, runId] as const
const busyTerminalsKey = (projectId: string) => ['busy-terminals', projectId] as const

/** The running command of a branch's shells, null when they are idle or unknown. */
export function runningCommand(state: TerminalState | undefined): string | null {
  const busy = state?.sessions.find((session) => session.exitCode === null && session.busy === true)
  return busy ? busy.label : null
}

/**
 * The terminal's collapsed bar: the running command, or Idle. A click opens the terminal again.
 * Absent where the host has no terminal.
 */
export function TerminalStatusBar({ projectId, runId, onOpen }: { projectId: string | null; runId: string; onOpen: () => void }) {
  // No project id: the page's own scope (the boot project) answers.
  const state = useQuery({
    queryKey: terminalKey(projectId ?? '', runId),
    queryFn: () => (projectId ? getRunTerminal(runId, projectId) : getRunTerminal(runId)),
    refetchInterval: STATUS_REFRESH_MS,
  }).data
  if (state && !state.available) return null
  const running = runningCommand(state)
  return (
    <button
      type="button"
      data-slot="terminal-status-bar"
      data-running={running ? '' : undefined}
      aria-label={running ? `Terminal: ${running} running. Open the terminal` : 'Terminal idle. Open the terminal'}
      title="Open the terminal (Ctrl+`)"
      onClick={onOpen}
      className="flex h-7 shrink-0 items-center gap-2 border-t border-border px-4 text-meta text-muted-foreground outline-none hover:bg-muted/50 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 md:px-6"
    >
      <TerminalIcon aria-hidden="true" className="size-3.5 shrink-0" />
      {running ? (
        <>
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
          <code className="min-w-0 truncate font-mono text-foreground">{running}</code>
          <span className="shrink-0">running</span>
        </>
      ) : (
        <span>Idle</span>
      )}
      <span className="ml-auto shrink-0 text-soft-foreground">Ctrl+`</span>
    </button>
  )
}

/** The branches (`projectId/runId`) whose terminal has a command running: their rows get a dot.
 *  One read per project (`GET /terminals/busy`, one `ps`), however many rows the list shows. */
export function useBusyTerminals(branches: ReadonlyArray<{ projectId: string; runId: string }>): ReadonlySet<string> {
  const allowed = useHealth().data?.capabilities?.terminal === true
  const projectIds = useMemo(() => [...new Set(branches.map((branch) => branch.projectId))].sort(), [branches])
  return useQueries({
    queries: projectIds.map((projectId) => ({
      queryKey: busyTerminalsKey(projectId),
      queryFn: () => getBusyTerminals(projectId),
      enabled: allowed,
      refetchInterval: DOTS_REFRESH_MS,
      retry: false,
    })),
    combine: (results) => new Set(results.flatMap((result, index) => (result.data?.runIds ?? []).map((runId) => `${projectIds[index]!}/${runId}`))),
  })
}
