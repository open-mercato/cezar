import type { QueryClient } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { ZodType } from 'zod'

import type { ResolvedTheme } from '@/lib/theme'

import type { DesignTag } from './catalog'

export interface DesignScenario<D = unknown> {
  /** Stable id used in URLs and screenshot filenames (kebab-case). */
  id: string
  /** Short human label shown above the cell. */
  label: string
  /**
   * The state this scenario belongs to ("Blocked", "Loading & errors"), a plain string literal so
   * discovery reads it from the text. Groups keep their first-use order; ungrouped ones go to Other.
   */
  group?: string
  /**
   * Editable state for a module with `controls`: the panel edits it, `--patch` / `?patch=` merge
   * into it, and `controls.seed` / `controls.render` turn it into the rendered component.
   */
  data?: D
  /** Optional React Query cache seeding run before mount (runs before `controls.seed`). */
  seed?: (queryClient: QueryClient) => void
  /** Optional extra provider wrapper (e.g. AppearanceProvider, ReferenceStatusRegistry). */
  wrap?: (children: ReactNode) => ReactNode
  /** Render the component under test. Optional when `data` + `controls.render` render it. */
  render?: () => ReactNode
}

// Method syntax keeps a module typed over its own `D` assignable to `DesignScenarioModule<unknown>`.
/** Live controls for a module whose scenarios carry `data` (see AGENTS.md § Design mode). */
export interface DesignControls<D = unknown> {
  /** zod schema of a scenario's `data`; the controls panel is generated from it. */
  schema: ZodType<D>
  /** Seed the query cache from `data` (query-driven components). */
  seed?(queryClient: QueryClient, data: D): void
  /** Render the component from `data` (props-driven components, or a shared render). */
  render(data: D, ctx: { scenarioId: string }): ReactNode
}

/** A component's `/api/v1` request as a scenario's `api` sees it (project scope removed). */
export interface DesignApiRequest {
  method: string
  /** Path after `/api/v1` and `/p/<project>`, e.g. `/github/prs/42/merge-state`. */
  path: string
  query: URLSearchParams
  headers: Headers
  /** Parsed JSON body (the raw text when it is not JSON). */
  body: unknown
}

export interface DesignApiContext {
  /** The rendered scenario's own query cache. */
  queryClient: QueryClient
  /** Simulated latency. The whole answer is capped at 3 s (`DESIGN_MAX_WAIT_MS`); a slower one answers 500. */
  wait(ms: number): Promise<void>
  /** Aborts when the 3 s cap fires; `queryClient` writes are ignored from then on. */
  signal: AbortSignal
}

export interface DesignScenarioModule<D = unknown> {
  /** Component name matched by `npm run design -- <Component>`. */
  component: string
  /**
   * What the component is or contains, 2–4 from the fixed set in `catalog.ts` (the index's tag
   * filters and search). Keep it a plain array literal: discovery reads it from the file text.
   */
  tags?: readonly DesignTag[]
  /** Optional default viewport widths (defaults to [375, 768, 1280]). */
  widths?: readonly number[]
  /** Optional default themes (defaults to ['dark', 'light']). */
  themes?: readonly ResolvedTheme[]
  /** Optional live controls generated from a zod schema over each scenario's `data`. */
  controls?: DesignControls<D>
  /**
   * Scenarios to render in the matrix. The first one opens by default: make it the most common
   * state, never loading, empty or error (unless `primaryStateIsEmptyOrError` is set).
   */
  scenarios: readonly DesignScenario<D>[]
  /**
   * Set on a component whose everyday state IS an error or empty surface (an error banner, an empty
   * state), so the first-scenario guard in `design-html-build.test.ts` lets it open on one.
   */
  primaryStateIsEmptyOrError?: true
  /**
   * Simulated API, so every control clicks through to its next state: answers the component's
   * requests with a JSON body. `undefined` leaves a request pending (a loading scenario stays loading).
   * A request belongs to the cell whose query or mutation function (or click handler) made it. With
   * two or more inline cells, a request made outside React Query and not in the same task as a click
   * (a debounced search, an await before the fetch) stays pending; frames and one-cell views are unaffected.
   * Claims reset at each timer, animation frame, idle callback, press and window `message`; tasks started by
   * a MessageChannel port, BroadcastChannel, WebSocket, XHR/real-network or IndexedDB callback do not reset
   * them, so a fetch there may still be answered from a cell that claimed the task before it.
   */
  api?(request: DesignApiRequest, ctx: DesignApiContext): unknown
}

export interface DesignScenarioEntry {
  /** Component name matched by `npm run design -- <Component>` and shown in the switcher. */
  component: string
  /** Source path relative to `packages/web/src`, shown and searched in the switcher. */
  file?: string
  /** Number of scenarios when statically known (shown before the module is loaded). */
  scenarioCount?: number
  /** Tags read statically from the module (`tags: [...]`). */
  tags?: string[]
  /** Scenario ids and labels read statically, so the switcher can search them unloaded. */
  scenarios?: Array<{ id: string; label: string; group?: string }>
  /** Lazy loader for the scenario module; nothing is compiled until it is called. */
  load: () => Promise<DesignScenarioModule>
}

export function defineScenarios<D>(def: DesignScenarioModule<D>): DesignScenarioModule<D> {
  return def
}
