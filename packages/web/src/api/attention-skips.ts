import {
  attentionSkipsResponseSchema,
  type AttentionResponse,
  type AttentionSkip,
  type SkipCard,
} from '@open-mercato/cezar-api-client'
import { useQuery, type QueryClient } from '@tanstack/react-query'

import { attentionKeys, countAttentionItems } from './attention'
import { ApiError, cez, unwrap } from './client'
import { goalQueryKeys } from './goals'
import { questionKeys } from './questions'

/**
 * Skip on a decision card (item-cfec0d): "not now", stored on the computer so it holds on reload,
 * on a phone and after a restart. Under the attention key, so every attention re-read refreshes it.
 */
export const attentionSkipKeys = { all: ['workspace', 'attention', 'skips'] as const }

const parse = (path: string, body: unknown): AttentionSkip[] => {
  const result = attentionSkipsResponseSchema.safeParse(body)
  if (!result.success) throw new ApiError(200, `the cezar server answered ${path} with an unexpected body`)
  return result.data.skips
}

export async function getAttentionSkips(signal?: AbortSignal): Promise<AttentionSkip[]> {
  const path = '/workspace/attention/skips'
  return parse(path, await unwrap(await cez.api.v1.workspace.attention.skips.$get({}, signal ? { init: { signal } } : undefined), path))
}

const NO_SKIPS: readonly AttentionSkip[] = []

export function useAttentionSkips(enabled = true): readonly AttentionSkip[] {
  return useQuery({ queryKey: attentionSkipKeys.all, queryFn: ({ signal }) => getAttentionSkips(signal), ...(enabled ? {} : { enabled: false }) }).data ?? NO_SKIPS
}

/** The goal stacks, For you and the badges re-read: each filters by the same skips. */
function refresh(client: QueryClient, managerId: string | undefined) {
  void client.invalidateQueries({ queryKey: attentionKeys.all })
  void client.invalidateQueries({ queryKey: questionKeys.all })
  if (managerId) void client.invalidateQueries({ queryKey: goalQueryKeys.list(managerId) })
}

/** Skip: the card leaves at once (stack, For you, badges), then the server keeps it skipped. */
export async function skipCard(client: QueryClient, managerId: string, card: SkipCard): Promise<void> {
  const entry: AttentionSkip = { key: card.key, at: new Date().toISOString(), managerId, ...(card.head ? { head: card.head } : {}) }
  client.setQueryData<AttentionSkip[]>(attentionSkipKeys.all, (skips = []) => [...skips.filter((skip) => skip.key !== card.key), entry])
  try {
    const path = '/workspace/attention/skips'
    const skips = parse(path, await unwrap(await cez.api.v1.workspace.attention.skips.$post({ json: { key: card.key, managerId, ...(card.head ? { head: card.head } : {}) } }), path))
    client.setQueryData(attentionSkipKeys.all, skips)
  } finally {
    refresh(client, managerId)
  }
}

/** Reopen from Skipped: the card is back where it was asked, and counts again. */
export async function reopenSkippedCard(client: QueryClient, key: string, managerId?: string): Promise<void> {
  client.setQueryData<AttentionSkip[]>(attentionSkipKeys.all, (skips = []) => skips.filter((skip) => skip.key !== key))
  client.setQueryData<AttentionResponse>(attentionKeys.all, (data) => {
    if (!data?.skipped) return data
    const back = data.skipped.filter((item) => item.skipKey === key).map(({ skipKey: _skipKey, ...item }) => item)
    const items = [...data.items, ...back]
    return { ...data, items, counts: countAttentionItems(items), skipped: data.skipped.filter((item) => item.skipKey !== key) }
  })
  try {
    const path = '/workspace/attention/skips/clear'
    client.setQueryData(attentionSkipKeys.all, parse(path, await unwrap(await cez.api.v1.workspace.attention.skips.clear.$post({ json: { key } }), path)))
  } finally {
    refresh(client, managerId)
  }
}
