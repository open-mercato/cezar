import { useCallback, useSyncExternalStore } from 'react'

import { localIso, parseArtifactStep, type StepReport, type StepUpdate } from './artifact-bridge'

/**
 * Step updates a plan page reported and the user has not sent yet, per task and asset. They live
 * here because the sandboxed page has no storage and is remounted on every plan rewrite.
 * sessionStorage: they outlast a cockpit reload and end with the tab.
 */
const PREFIX = 'cez-asset-steps:'

/** Full of longest ids and notes, the message still fits the 100 000 characters `/messages` takes.
 *  At the cap a step already held can still change. */
export const PENDING_STEPS_MAX = 70

const NONE: readonly StepUpdate[] = []
const cache = new Map<string, readonly StepUpdate[]>()
const listeners = new Set<() => void>()

const keyOf = (runId: string, asset: string) => `${PREFIX}${runId}:${asset}`
const sameStep = (a: Pick<StepUpdate, 'plan' | 'step'>, b: Pick<StepUpdate, 'plan' | 'step'>) =>
  a.plan === b.plan && a.step === b.step
const sameReport = (a: StepReport, b: StepReport) => sameStep(a, b) && a.status === b.status && a.note === b.note
const sameUpdate = (a: StepUpdate, b: StepUpdate) => sameReport(a, b) && a.at === b.at

/** Stored text goes through the bridge's own validation again. */
function load(key: string): readonly StepUpdate[] {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]')
    if (!Array.isArray(raw)) return NONE
    return raw.slice(0, PENDING_STEPS_MAX).flatMap((item: unknown) => {
      const report = parseArtifactStep({ ...(item as object), type: 'cezar.artifact.step' })
      return report && report.status !== null ? [{ ...report, status: report.status, at: report.at ?? localIso(Date.now()) }] : []
    })
  } catch {
    return NONE
  }
}

export function readPendingSteps(runId: string, asset: string): readonly StepUpdate[] {
  const key = keyOf(runId, asset)
  const held = cache.get(key) ?? load(key)
  cache.set(key, held)
  return held
}

function write(runId: string, asset: string, next: readonly StepUpdate[]): void {
  const key = keyOf(runId, asset)
  cache.set(key, next)
  try {
    if (next.length === 0) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, JSON.stringify(next))
  } catch {
    // Blocked or full storage: the updates last as long as this page.
  }
  for (const listener of [...listeners]) listener()
}

/** Hold the latest report per step; `status: null` withdraws it. Without a click time it is stamped
 *  now, unless it only repeats what is held: a page may post all its ticks again on every change. */
export function holdStepReport(runId: string, asset: string, report: StepReport): void {
  const held = readPendingSteps(runId, asset)
  const index = held.findIndex((item) => sameStep(item, report))
  const { status } = report
  if (status === null) {
    if (index >= 0) write(runId, asset, held.filter((_, at) => at !== index))
    return
  }
  const kept = index >= 0 && sameReport(held[index]!, report) ? held[index]!.at : undefined
  const update: StepUpdate = { ...report, status, at: report.at ?? kept ?? localIso(Date.now()) }
  if (index < 0) {
    if (held.length < PENDING_STEPS_MAX) write(runId, asset, [...held, update])
  } else if (!sameUpdate(held[index]!, update)) {
    write(runId, asset, held.map((item, at) => (at === index ? update : item)))
  }
}

/** Let go of exactly these updates: one the page changed while they were being sent stays held. */
export function dropPendingSteps(runId: string, asset: string, gone: readonly StepUpdate[]): void {
  const held = readPendingSteps(runId, asset)
  const next = held.filter((item) => !gone.some((other) => sameUpdate(item, other)))
  if (next.length !== held.length) write(runId, asset, next)
}

export function usePendingSteps(runId: string, asset: string | undefined): readonly StepUpdate[] {
  const subscribe = useCallback((listener: () => void) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }, [])
  return useSyncExternalStore(subscribe, () => (asset === undefined ? NONE : readPendingSteps(runId, asset)))
}
