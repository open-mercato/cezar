import { createContext, useContext, type ReactNode } from 'react'

/**
 * What a host page adds to the simple run header (the new view's task page): `lead` before the
 * status dot (the goal breadcrumb), `trail` after the ⋯ (goal controls), and `menu` as the ⋯
 * menu's last group (Move to…, Handoff notes). Unset everywhere else, so Classic is unchanged.
 */
export interface RunHeaderChrome {
  lead?: ReactNode
  trail?: ReactNode
  menu?: ReactNode
}

export const RunHeaderChromeContext = createContext<RunHeaderChrome | null>(null)

export const useRunHeaderChrome = (): RunHeaderChrome | null => useContext(RunHeaderChromeContext)
