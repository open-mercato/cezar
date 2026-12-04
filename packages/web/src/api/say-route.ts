import { sayRouteResponseSchema, type SayRouteInput, type SayRouteResponse } from '@open-mercato/cezar-api-client'

import { cez, unwrap } from './client'

// Stub (desktop Say something child): the server child owns this file and its version wins on merge.
// The route is not in `AppType` on this branch yet, hence the narrow cast.
type SayRouteClient = { say: { route: { $post: (args: { json: SayRouteInput }) => Promise<Response> } } }

/** Where a Say something message goes, across every workspace (`POST /api/v1/workspace/say/route`). */
export async function routeSay(text: string, currentWorkspaceId?: string): Promise<SayRouteResponse> {
  const json: SayRouteInput = { text, ...(currentWorkspaceId ? { currentWorkspaceId } : {}) }
  const workspace = cez.api.v1.workspace as unknown as SayRouteClient
  return sayRouteResponseSchema.parse(await unwrap(await workspace.say.route.$post({ json }) as never, '/workspace/say/route'))
}
