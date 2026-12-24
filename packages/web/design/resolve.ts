import type { QueryClient } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import { applyDataPatch, type MergePatch } from './patch'
import type { DesignScenario, DesignScenarioModule } from './types'

export function isEditable(mod: DesignScenarioModule, scenario: DesignScenario | undefined): boolean {
  return Boolean(mod.controls && scenario && scenario.data !== undefined)
}

/** The scenario's data with the patch merged in; `undefined` for a scenario without `data`. */
export function scenarioData(mod: DesignScenarioModule, scenario: DesignScenario, patch?: MergePatch): unknown {
  if (!isEditable(mod, scenario)) return undefined
  return patch ? applyDataPatch(scenario.data, patch) : scenario.data
}

export interface ResolvedScenario {
  seed: (queryClient: QueryClient) => void
  render: () => ReactNode
  wrap?: (children: ReactNode) => ReactNode
}

/** Turn a scenario (+ an optional edit patch) into what a frame mounts. */
export function resolveScenario(mod: DesignScenarioModule, scenario: DesignScenario, patch?: MergePatch): ResolvedScenario {
  const controls = mod.controls
  if (controls && scenario.data !== undefined) {
    const data = scenarioData(mod, scenario, patch)
    return {
      seed: (qc) => {
        scenario.seed?.(qc)
        controls.seed?.(qc, data)
      },
      render: () => controls.render(data, { scenarioId: scenario.id }),
      ...(scenario.wrap ? { wrap: scenario.wrap } : {}),
    }
  }
  return {
    seed: (qc) => scenario.seed?.(qc),
    render: () => scenario.render?.() ?? null,
    ...(scenario.wrap ? { wrap: scenario.wrap } : {}),
  }
}
