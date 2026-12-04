import { sayRouteResponseSchema, type SayRouteInput, type SayRouteResponse } from '@open-mercato/cezar-api-client'

import { ApiError } from './client'

/**
 * Stub until the server child lands `POST /api/v1/workspace/say/route` (item-7d3375); its typed-client
 * version replaces this file on merge.
 */
export async function routeSay(text: string, currentWorkspaceId?: string): Promise<SayRouteResponse> {
  const input: SayRouteInput = { text, ...(currentWorkspaceId ? { currentWorkspaceId } : {}) }
  const response = await fetch('/api/v1/workspace/say/route', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) throw new ApiError(response.status, `Could not choose where this goes (${response.status}).`)
  return sayRouteResponseSchema.parse(await response.json())
}
