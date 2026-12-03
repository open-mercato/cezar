import type { QueryClient } from '@tanstack/react-query'
import { matchPath, matchRoutes } from 'react-router'

import { goalDetailQuery, goalMessagesQuery } from '@/api/goals'
import { nowRunsQuery } from '@/api/new-view-runs'
import { preloadableRoute } from '@/lib/telemetry'

import { isNewViewPhoneViewport } from './phone-navigation'

export const newViewRoutes = preloadableRoute('new-view', () => import('./new-view-routes').then((module) => module.NewViewRoutes))
export const nowRoute = preloadableRoute('new-view/now', () => import('./now-page').then((module) => module.NowPage))
export const briefRoute = preloadableRoute('new-view/brief', () => import('./workspace-brief').then((module) => module.WorkspaceBrief))
export const goalRoute = preloadableRoute('new-view/goal', () => import('./goal/goal-page').then((module) => module.GoalPage))

/** Start the visible page's chunk alongside the shared new-view router on a direct load. */
export function preloadNewViewRoute(pathname: string): void {
  const segments = pathname.split('/').filter(Boolean)
  const [base, page, area, goal] = segments
  if (base !== 'w' && base !== 'ws') return
  void newViewRoutes.preload().catch(() => undefined)
  const route = base === 'w' && page === 'now' && !isNewViewPhoneViewport() ? nowRoute
    : base === 'ws' && area === 'goals' && goal && goal !== 'new' ? goalRoute
      : base === 'ws' && page && !area && !isNewViewPhoneViewport() ? briefRoute
        : undefined
  void route?.preload().catch(() => undefined)
}

const goalRoutes = [{ path: '/ws/:workspaceId/goals/:goalId' }]

/** Once managers are known to be available, start the direct hit's scoped reads alongside its code. */
export function prefetchNewViewData(client: QueryClient, pathname: string): void {
  if (matchPath('/w/now', pathname)) {
    if (!isNewViewPhoneViewport()) void client.prefetchQuery(nowRunsQuery)
    return
  }
  const params = matchRoutes(goalRoutes, pathname)?.[0]?.params
  if (!params?.workspaceId || !params.goalId || params.goalId.toLowerCase() === 'new') return
  void client.prefetchQuery(goalDetailQuery(params.workspaceId, params.goalId))
  void client.prefetchQuery(goalMessagesQuery(params.workspaceId, params.goalId))
}
