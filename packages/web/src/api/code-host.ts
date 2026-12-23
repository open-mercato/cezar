import { useQuery } from '@tanstack/react-query'
import { detectCodeHost } from '@/api/client'
import { queryKeys } from '@/api/queries'

export function useCodeHost(enabled = true) {
  return useQuery({
    queryKey: queryKeys.codeHost(),
    queryFn: ({ signal }) => detectCodeHost(false, { signal }),
    enabled,
    // The workspace event invalidates this query when the probe settles. This covers a missed event.
    refetchInterval: (query) => query.state.data?.question === 'checking' ? 15_000 : false,
  })
}
