import { useQuery } from '@tanstack/react-query'
import { getCodeHost } from '@/api/client'
import { queryKeys } from '@/api/queries'

export function useCodeHost(enabled = true) {
  return useQuery({
    queryKey: queryKeys.codeHost(),
    queryFn: ({ signal }) => getCodeHost({ signal }),
    enabled,
    refetchInterval: (query) => query.state.data?.question === 'checking' ? 1000 : false,
  })
}
