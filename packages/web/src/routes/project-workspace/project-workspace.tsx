import { TerminalIcon } from 'lucide-react'
import { lazy, Suspense, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'

import { useHealth } from '@/api/queries'
import { CenteredState } from '@/components/centered-state'
import { LoadingState } from '@/components/loading-state'
import { useActiveProjectId } from '@/lib/project-router'

import { Button } from '@/components/ui/button'

import { BrowserView, isLoopback, normalizeAddress, type BrowserState } from '../task-preview/browser-view'
import { projectTerminalScope } from '../task-workspace/terminal-scope'

const TerminalDrawer = lazy(() =>
  import('../task-workspace/terminal-drawer').then((m) => ({ default: m.TerminalDrawer })),
)

const noop = () => {}

/**
 * The project workspace (#1608): the Preview beside the project-checkout terminal, with no run.
 * `?preview=<url>` is untrusted input — it is re-validated here (http/https only) whatever the
 * launcher already checked. Nothing is persisted and nothing is started: the shells are the
 * project terminal's, opened in the project root by the user, and the app is never launched.
 * A non-loopback address waits for a click, so a crafted link cannot frame a remote page unasked.
 */
export function ProjectWorkspaceRoute() {
  const [params] = useSearchParams()
  const raw = params.get('preview')
  // Keyed on the address so a second launch into the same tab opens the new one.
  return <ProjectWorkspace key={raw ?? ''} raw={raw} />
}

function ProjectWorkspace({ raw }: { raw: string | null }) {
  const projectId = useActiveProjectId() ?? 'default'
  const health = useHealth()
  const initial = useMemo(() => (raw ? normalizeAddress(raw) : null), [raw])
  const rejected = raw !== null && initial === null
  const [pending, setPending] = useState<string | null>(() => (initial && !isLoopback(initial) ? initial : null))
  const [browser, setBrowser] = useState<BrowserState>(() => ({
    tabs: initial && isLoopback(initial) ? [initial] : [],
    active: 0,
  }))
  const scope = useMemo(() => projectTerminalScope(projectId), [projectId])
  const terminalAllowed = health.data ? health.data.capabilities.terminal === true : true

  return (
    <div data-route="project-workspace" className="flex h-full min-h-0 flex-col gap-2 pt-1">
      {rejected ? (
        <p role="alert" data-slot="preview-rejected" className="px-3 text-sm text-destructive">
          The preview address was not opened: only http:// and https:// addresses can be previewed.
        </p>
      ) : null}
      {pending ? (
        <div data-slot="preview-confirm" className="flex flex-wrap items-center gap-2 px-3 text-sm">
          <span className="min-w-0 break-all">
            Open <code>{pending}</code> in the Preview? It is not on this machine's loopback address.
          </span>
          <Button
            size="sm"
            onClick={() => {
              setBrowser({ tabs: [pending], active: 0 })
              setPending(null)
            }}
          >
            Open
          </Button>
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col gap-2 lg:flex-row">
        <section data-slot="workspace-preview" aria-label="Preview" className="flex min-h-0 min-w-0 flex-1 flex-col">
          <BrowserView state={browser} onChange={setBrowser} />
        </section>
        <section data-slot="workspace-terminal" aria-label="Terminal" className="flex min-h-0 min-w-0 flex-1 flex-col">
          {terminalAllowed ? (
            <Suspense fallback={<LoadingState label="Loading terminal…" />}>
              <TerminalDrawer key={scope.key} scope={scope} height={0} onHeightChange={noop} fill />
            </Suspense>
          ) : (
            <CenteredState
              icon={<TerminalIcon />}
              tone="neutral"
              heading="h2"
              title="Terminal disabled"
              subtitle="The terminal is off on this cockpit: CEZ_TERMINAL=0, or hosted mode without CEZ_TERMINAL=1."
            />
          )}
        </section>
      </div>
    </div>
  )
}
