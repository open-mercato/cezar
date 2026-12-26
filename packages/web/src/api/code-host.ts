import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { detectCodeHost, getCodeHost } from '@/api/client'
import { queryKeys } from '@/api/queries'

export function useCodeHost(enabled = true) {
  const key = queryKeys.codeHost()
  const [projectId] = key
  const client = useQueryClient()
  const openedProject = useRef<string | null>(null)
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getCodeHost({ signal }, projectId),
    enabled,
    refetchOnMount: 'always',
    // The workspace event invalidates this query when the probe settles. This covers a missed event.
    refetchInterval: (query) => query.state.data?.question === 'checking' ? 15_000 : false,
  })

  useEffect(() => {
    if (!enabled || !query.isFetchedAfterMount || !query.isSuccess || openedProject.current === projectId) return
    openedProject.current = projectId
    if (!query.data.probeNeeded) return
    // Only the opening read can start a check. Read the current state again because the probe
    // can finish and send its workspace event before the POST response arrives.
    void detectCodeHost(false, undefined, projectId)
      .then(() => client.invalidateQueries({ queryKey: queryKeys.codeHost(projectId), exact: true }))
      .catch(() => { /* Keep the read result. The user can retry from the code host question. */ })
  }, [client, enabled, projectId, query.data, query.isFetchedAfterMount, query.isSuccess])

  return query
}
