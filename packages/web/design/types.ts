import type { QueryClient } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import type { ResolvedTheme } from '@/lib/theme'

export interface DesignScenario {
  /** Stable id used in URLs and screenshot filenames (kebab-case). */
  id: string
  /** Short human label shown above the cell. */
  label: string
  /** Optional React Query cache seeding run before mount. */
  seed?: (queryClient: QueryClient) => void
  /** Optional extra provider wrapper (e.g. AppearanceProvider, ReferenceStatusRegistry). */
  wrap?: (children: ReactNode) => ReactNode
  /** Render the component under test. */
  render: () => ReactNode
}

export interface DesignScenarioModule {
  /** Component name matched by `npm run design -- <Component>`. */
  component: string
  /** Optional default viewport widths (defaults to [375, 768, 1280]). */
  widths?: readonly number[]
  /** Optional default themes (defaults to ['dark', 'light']). */
  themes?: readonly ResolvedTheme[]
  /** Scenarios to render in the matrix. */
  scenarios: readonly DesignScenario[]
}

export function defineScenarios(def: DesignScenarioModule): DesignScenarioModule {
  return def
}
