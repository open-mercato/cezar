import { createContext, type ReactNode } from 'react'

/** How a card paints the asker's words. Every card turns its PR, issue and task markers into the
 *  chat's chips (`manager/manager-reference.tsx`); this default is only the fallback outside one. */
export interface AskTextRenderer {
  /** `option`: inside a pick button, where a chip must not reach past its own edges. */
  render: (text: string, where?: 'option') => ReactNode
  /** The same words with no markup, for accessible names. */
  plain: (text: string) => string
  /** Whether `render` paints something the user can click. */
  interactive: (text: string) => boolean
}

export const PLAIN_ASK_TEXT: AskTextRenderer = { render: (text) => text, plain: (text) => text, interactive: () => false }

export const AskTextContext = createContext<AskTextRenderer>(PLAIN_ASK_TEXT)
