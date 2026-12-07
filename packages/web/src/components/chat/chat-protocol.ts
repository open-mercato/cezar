import { stripControlLines } from '@open-mercato/cezar-api-client'

// The one control-line parser lives in the contract (item-c466d0): every surface strips the same set.
/** Strip the engine's directive syntax from assistant prose, keeping Markdown and code literal. */
export function stripChatDirectives(text: string, streaming = false): string {
  return stripControlLines(text, { streaming })
}
