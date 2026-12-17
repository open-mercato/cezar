import { createContext, useContext } from 'react'

/**
 * Where overlays portal to. Unset in the cockpit (document.body); design mode's single-file build sets
 * it per inline cell so menus and dialogs stay inside the cell they belong to.
 */
export const PortalContainerContext = createContext<HTMLElement | null>(null)

export function usePortalContainer(): HTMLElement | undefined {
  return useContext(PortalContainerContext) ?? undefined
}
