import { Navigate, useSearchParams } from 'react-router'

import { NEW_VIEW_TASKS } from './paths'

/** The old phone Running / Queued page (`/w/running`, `?show=queued`) is the All tasks view's tab now. */
export function RunningRedirect() {
  const [search] = useSearchParams()
  return <Navigate to={`${NEW_VIEW_TASKS}?tab=${search.get('show') === 'queued' ? 'queued' : 'running'}`} replace />
}
