import { preloadableRoute } from '@/lib/telemetry'

export const nowRoute = preloadableRoute('new-view/now', () => import('./now-page').then((module) => module.NowPage))
export const briefRoute = preloadableRoute('new-view/brief', () => import('./workspace-brief').then((module) => module.WorkspaceBrief))
export const goalRoute = preloadableRoute('new-view/goal', () => import('./goal/goal-page').then((module) => module.GoalPage))

/** Start the visible page's chunk alongside the shared new-view router on a direct load. */
export function preloadNewViewRoute(pathname: string): void {
  const segments = pathname.split('/').filter(Boolean)
  const [base, page, area, goal] = segments
  const route = base === 'w' && page === 'now' ? nowRoute
    : base === 'ws' && area === 'goals' && goal && goal !== 'new' ? goalRoute
      : base === 'ws' && page && !area ? briefRoute
        : undefined
  void route?.preload().catch(() => undefined)
}
