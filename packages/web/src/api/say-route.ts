import type { SayRouteResponse } from '@open-mercato/cezar-api-client'

import { cez, unwrap } from './client'

/** Where the Say something composer would send `text`, across every workspace. Reads only. */
export async function routeSay(text: string, currentWorkspaceId?: string): Promise<SayRouteResponse> {
  const json = { text, ...(currentWorkspaceId ? { currentWorkspaceId } : {}) }
  return unwrap(await cez.api.v1.workspace.say.route.$post({ json }), '/workspace/say/route')
}
