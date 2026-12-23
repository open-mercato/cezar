import type { ManagerMessage } from '@open-mercato/cezar-api-client'
import { type QueryClient, useQuery } from '@tanstack/react-query'
import { z } from 'zod'

import { workspaceQueryKeys } from '@/api/queries'

import { defineScenarios, type DesignApiContext, type DesignApiRequest } from '../../../design/types'
import { ConnectorRetryGroupsContext, connectorRetryGroups } from './connector-call-guidance'
import { ActionCard } from './manager-approval'

// Synthetic fixtures only: a made-up manager, connector and events.
const MANAGER_ID = 'design-manager'
const CALLS = [
  { id: 'c1', summary: 'Sprint planning', start: '2030-03-04T09:00', end: '2030-03-04T10:00' },
  { id: 'c2', summary: 'Design review', start: '2030-03-05T13:00', end: '2030-03-05T14:00' },
  { id: 'c3', summary: 'Retro and demo', start: '2030-03-08T15:00', end: '2030-03-08T16:30' },
]
const cardState = z.enum(['failed', 'checking', 'retrying', 'done', 'still', 'unclassified'])

const dataSchema = z.object({
  cause: z.enum(['loading', 'disconnected', 'auth', 'tool']),
  /** A claude.ai connector (fix links to Claude's settings) or a local MCP server (the manager's Connectors dialog). */
  claudeAi: z.boolean(),
  /** What Retry ends in, in the preview. */
  retrySucceeds: z.boolean(),
  /** One state per card, in chat order. */
  cards: z.array(cardState).min(1).max(3),
})
type Data = z.infer<typeof dataSchema>
type ActionMessage = Extract<ManagerMessage, { kind: 'action' }>

const base: Data = { cause: 'disconnected', claudeAi: true, retrySucceeds: true, cards: ['failed', 'failed', 'failed'] }
const MESSAGES_KEY = ['design', 'connector-card', 'messages'] as const
const DATA_KEY = ['design', 'connector-card', 'data'] as const

function messageOf(data: Data, index: number, state: z.infer<typeof cardState>): ActionMessage {
  const call = CALLS[index]!
  const connector = data.claudeAi ? 'claude_ai_Example_Calendar' : 'example_calendar'
  const unavailable = 'Example Calendar is temporarily unavailable. Try again when it reconnects.'
  const status = state === 'checking' || state === 'retrying' ? 'running' : state === 'done' ? 'done' : 'failed'
  return {
    id: call.id,
    seq: index + 1,
    at: '2030-03-01T10:00:00Z',
    kind: 'action',
    action: { type: 'connector-call', connector, connectorName: 'Example Calendar', tool: 'create_event', args: { summary: call.summary, startTime: call.start, endTime: call.end } },
    proposedAt: '2030-03-01T10:00:00Z',
    reason: `Call ${index + 1} of ${CALLS.length}, the team planning week.`,
    status,
    result: state === 'done' ? `Added “${call.summary}” to Example Calendar.` : unavailable,
    ...(state === 'unclassified' ? {} : {
      connectorCall: {
        ...(state === 'done' ? {} : { cause: data.cause }),
        ...(state === 'checking' || state === 'retrying' ? { phase: state } : {}),
        ...(state === 'done' || state === 'still' ? { retries: 1 } : {}),
      },
    }),
  }
}

function seedAll(queryClient: QueryClient, data: Data) {
  queryClient.setQueryData(DATA_KEY, data)
  queryClient.setQueryData(MESSAGES_KEY, data.cards.map((state, index) => messageOf(data, index, state)))
  queryClient.setQueryData(workspaceQueryKeys.projects, { projects: [] })
  queryClient.setQueryData(workspaceQueryKeys.uiState, {})
  queryClient.setQueryData(['workspace', 'managers', 'list'], { managers: [{ id: MANAGER_ID, name: 'Planning desk', connectors: {} }] })
}

/** Retry in the preview: "Checking connector…" ~1 s, "Retrying…", then the outcome the controls pick, card by card. */
async function connectorCardApi({ method, path, body }: DesignApiRequest, { queryClient, wait }: DesignApiContext): Promise<unknown> {
  const data = queryClient.getQueryData<Data>(DATA_KEY)
  if (!data) return undefined
  if (method === 'GET' && path.endsWith('/connectors')) return { available: true, servers: [] }
  if (method !== 'POST' || !path.endsWith('/connector-retry')) return undefined
  const ids = (body as { actionIds: string[] }).actionIds
  const set = (id: string, state: z.infer<typeof cardState>) => queryClient.setQueryData<ActionMessage[]>(MESSAGES_KEY, (prev) => prev?.map((message, index) => (message.id === id ? messageOf(data, index, state) : message)))
  for (const id of ids) set(id, 'checking')
  void (async () => {
    await wait(1100)
    for (const id of ids) set(id, 'retrying')
    for (const id of ids) {
      await wait(700)
      set(id, data.retrySucceeds ? 'done' : 'still')
    }
  })()
  return { ok: true }
}

function ConnectorCardsPreview() {
  const { data: messages } = useQuery<ActionMessage[]>({ queryKey: MESSAGES_KEY, queryFn: () => new Promise(() => {}) })
  if (!messages) return null
  return (
    <ConnectorRetryGroupsContext.Provider value={connectorRetryGroups(messages)}>
      <div className="flex max-w-2xl flex-col gap-3">
        {messages.map((message) => (
          <ActionCard key={message.id} origin={{ id: MANAGER_ID, name: 'Planning desk' }} message={message} onDecide={async () => ({ ok: true })} />
        ))}
      </div>
    </ConnectorRetryGroupsContext.Provider>
  )
}

export default defineScenarios<Data>({
  component: 'ConnectorCallGuidance',
  tags: ['card', 'chat', 'button', 'status'],
  widths: [375, 768, 1280],
  themes: ['dark', 'light'],
  api: connectorCardApi,
  controls: {
    schema: dataSchema,
    seed: seedAll,
    render: () => <ConnectorCardsPreview />,
  },
  scenarios: [
    { id: 'disconnected', label: 'Connector disconnected', group: 'Failed', data: base },
    { id: 'loading', label: 'Connector still starting', group: 'Failed', data: { ...base, cause: 'loading' } },
    { id: 'auth', label: 'Sign-in expired', group: 'Failed', data: { ...base, cause: 'auth' } },
    { id: 'tool', label: 'Tool missing', group: 'Failed', data: { ...base, cause: 'tool' } },
    { id: 'local-server', label: 'Local MCP server disconnected', group: 'Failed', data: { ...base, claudeAi: false, cards: ['failed'] } },
    { id: 'checking', label: 'Checking the connector', group: 'Retrying', data: { ...base, cards: ['checking', 'checking', 'checking'] } },
    { id: 'retrying', label: 'Retrying', group: 'Retrying', data: { ...base, cards: ['done', 'retrying', 'retrying'] } },
    { id: 'done', label: 'Done on retry', group: 'After a retry', data: { ...base, cards: ['done', 'done', 'done'] } },
    { id: 'still', label: 'Still failing', group: 'After a retry', data: { ...base, retrySucceeds: false, cards: ['still', 'still', 'still'] } },
    { id: 'unclassified', label: 'Failed for another reason', group: 'After a retry', data: { ...base, cards: ['unclassified'] } },
  ],
})
