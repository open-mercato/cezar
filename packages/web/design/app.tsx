import { useEffect, useMemo, useState } from 'react'

import type { ResolvedTheme } from '@/lib/theme'

import { findEntry, FrameHost, loadEntry } from './frame'
import { parsePatch } from './patch'
import type { RenderMode } from './static'
import type { DesignScenarioEntry, DesignScenarioModule } from './types'
import { Workbench } from './workbench'

export { findEntry as findDesignEntry, FRAME_BREATHING_PX, isHeightOnlyOverlayResize, measureFrameExtent, OVERLAY_BREATHING_PX, shouldSuppressOverlayResize } from './frame'
export { enqueueIframeBoot, isTrustedDesignMessage, resetIframeBootQueue } from './frames'

function EmptyDesignHost({ message = 'No matching *.scenarios.tsx module found.', alert = false }: { message?: string; alert?: boolean }) {
  useEffect(() => {
    // A load error is published so captureDesignScreenshots throws it instead of timing out.
    window.__cezDesign = { list: () => [], set: () => {}, measureHeight: () => 0, ...(alert ? { loadError: message } : {}) }
    return () => {
      delete window.__cezDesign
    }
  }, [alert, message])
  return (
    <div role={alert ? 'alert' : undefined} className="p-6 font-mono text-sm text-danger">
      {message}
    </div>
  )
}

/** `mode=frame`: one scenario in one theme, switched in place by the gallery or screenshot.ts. */
function FrameMode({ entries }: { entries: readonly DesignScenarioEntry[] }) {
  const params = new URLSearchParams(window.location.search)
  // An explicit but unmatched name must fail (EmptyDesignHost), never show another component.
  const requested = params.get('component')
  const entry = requested ? findEntry(entries, requested) : entries[0]
  const [mod, setMod] = useState<DesignScenarioModule>()
  const [error, setError] = useState<string>()

  useEffect(() => {
    if (!entry) return
    let cancelled = false
    loadEntry(entry).then(
      (m) => !cancelled && setMod(m),
      (e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)),
    )
    return () => {
      cancelled = true
    }
  }, [entry])

  if (!entry) return <EmptyDesignHost />
  if (error) return <EmptyDesignHost alert message={`Failed to load ${entry.component}: ${error}`} />
  if (!mod) return null
  const scenario = mod.scenarios.find((s) => s.id === params.get('scenario')) ?? mod.scenarios[0]
  if (!scenario) return <EmptyDesignHost />
  const theme: ResolvedTheme = params.get('theme') === 'light' ? 'light' : 'dark'
  const { patch } = parsePatch(params.get('patch'))
  return <FrameHost entries={entries} initial={{ mod, scenario, theme, ...(patch ? { patch } : {}) }} />
}

export function DesignApp({
  entries: rawEntries,
  modules,
  renderMode,
}: {
  entries?: readonly DesignScenarioEntry[]
  modules?: readonly DesignScenarioModule[]
  renderMode?: RenderMode
}) {
  const entries = useMemo<readonly DesignScenarioEntry[]>(
    () =>
      rawEntries ??
      (modules ?? []).map((mod) => ({
        component: mod.component,
        scenarioCount: mod.scenarios.length,
        scenarios: mod.scenarios.map((s) => ({ id: s.id, label: s.label })),
        load: () => Promise.resolve(mod),
      })),
    [rawEntries, modules],
  )
  const isFrame = new URLSearchParams(window.location.search).get('mode') === 'frame'
  if (isFrame) return <FrameMode entries={entries} />
  return <Workbench entries={entries} {...(renderMode ? { renderMode } : {})} />
}
