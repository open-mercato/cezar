import { useLocation } from 'react-router'

import { useHealth } from '@/api/queries'
import { useWebhookList } from '@/hooks/use-webhooks'
import { chatProviderDescriptors } from '@/lib/chat-providers'
import { Navigate, useActiveProjectId } from '@/lib/project-router'

// Its own module: the route table imports it at startup, and the gallery itself loads lazily.
const tileByFormat: Partial<Record<string, string>> = {
  'slack.v1': 'slack',
  'discord.v1': 'discord',
  ...Object.fromEntries(chatProviderDescriptors.map(provider => [provider.format, provider.id])),
}

/**
 * Old `/settings/webhooks` bookmarks land on the gallery; receiver/history links land on the
 * tile that lists that receiver (Slack, Discord, else Webhooks, which also keeps deleted receivers' history).
 */
export function LegacyWebhooksRedirect() {
  const location = useLocation()
  const projectId = useActiveProjectId() ?? 'default'
  const health = useHealth()
  const search = new URLSearchParams(location.search)
  const endpoint = search.get('endpoint')
  const lookup = Boolean(endpoint) && health.data?.capabilities?.webhooks === true
  const list = useWebhookList(projectId, lookup)
  if (endpoint && ((!health.data && !health.isError) || (lookup && list.isPending))) return null
  if (endpoint) {
    const row = [...(list.data?.receivers ?? []), ...(list.data?.history ?? [])].find(item => item.id === endpoint)
    search.set('integration', (row?.format && tileByFormat[row.format]) || 'webhooks')
  } else {
    search.delete('integration')
    search.delete('tab')
  }
  return <Navigate replace to={{ pathname: '/settings/integrations', search: `?${search}`, hash: location.hash }} />
}
