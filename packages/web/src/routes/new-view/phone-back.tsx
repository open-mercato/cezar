import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from 'react'
import { useLocation, useNavigate, useNavigationType, type Location } from 'react-router'

import { backLabel, isNewViewPathname, NEW_VIEW_HOME } from './paths'
import { loadPhoneTabs, phoneStackBack, phoneStackLabel, questionStackWorkspace, savePhoneTabs, visitPhoneTab, type PhoneTabState, type PhoneVisit } from './phone-navigation'

const PhoneOrigin = createContext<Location | null>(null)

/** A push records its in-app origin. A replace (paging, redirects) keeps that same origin.
 * A cold link starts with an empty map, even if the browser has history from outside the app. */
export function PhoneHistory({ children }: { children: ReactNode }) {
  const location = useLocation()
  const type = useNavigationType()
  const history = useRef<{ current?: Location; origins: Map<string, Location | null> }>({ origins: new Map() })
  const { current, origins } = history.current
  const origin = current?.key === location.key || type === 'POP' ? origins.get(location.key) ?? null
    : type === 'REPLACE' ? origins.get(current?.key ?? '') ?? null
      : current && isNewViewPathname(current.pathname) ? current : null
  useLayoutEffect(() => {
    if (history.current.current?.key === location.key) return
    if (origins.size >= 100) origins.delete(origins.keys().next().value!)
    origins.set(location.key, origin)
    history.current.current = location
  }, [location, origin, origins])
  return (
    <PhoneOrigin.Provider value={origin}>
      <PhoneTabs>{children}</PhoneTabs>
    </PhoneOrigin.Provider>
  )
}

/** Location state a bottom-bar tap carries, so the visit restores that tab's stack instead of resetting it. */
export interface PhoneTabTapState { phoneTab: true }

const PhoneTabsContext = createContext<PhoneTabState | null>(null)

/** The bottom bar's per-tab back stacks (spec 2026-12-04-phone-bottom-nav), one entry per page visited. */
function PhoneTabs({ children }: { children: ReactNode }) {
  const location = useLocation()
  const type = useNavigationType()
  const committed = useRef<{ key?: string; state: PhoneTabState } | null>(null)
  committed.current ??= { state: loadPhoneTabs() }
  const how: PhoneVisit = (location.state as Partial<PhoneTabTapState> | null)?.phoneTab ? 'tab' : type === 'POP' ? 'pop' : type === 'REPLACE' ? 'replace' : 'push'
  const state = committed.current.key === location.key
    ? committed.current.state
    : visitPhoneTab(committed.current.state, `${location.pathname}${location.search}${location.hash}`, how)
  useLayoutEffect(() => {
    if (committed.current?.key === location.key) return
    committed.current = { key: location.key, state }
    savePhoneTabs(state)
  }, [location.key, state])
  return <PhoneTabsContext.Provider value={state}>{children}</PhoneTabsContext.Provider>
}

export function usePhoneTabs(): PhoneTabState | null {
  return useContext(PhoneTabsContext)
}

/** Names for the stack's Back labels; the phone shell supplies them from the workspace index. */
export interface PhoneNames {
  workspace: (id: string) => string | undefined
  goal: (workspaceId: string, goalId: string) => string | undefined
}
export const PhoneNamesContext = createContext<PhoneNames | null>(null)

export interface PageBack {
  to: string
  label: string
  /** The words beside the chevron (prototype `.back`): the page Back returns to. */
  text: string
  /** Back steps down the current tab's stack rather than browser history alone. */
  fromStack?: boolean
  action?: () => void
}

export function usePhoneBack(fallback = NEW_VIEW_HOME): PageBack {
  const origin = useContext(PhoneOrigin)
  const tabs = useContext(PhoneTabsContext)
  const names = useContext(PhoneNamesContext)
  const navigate = useNavigate()
  const originTo = origin ? `${origin.pathname}${origin.search}${origin.hash}` : null
  const stacked = tabs && names ? phoneStackBack(tabs) : null
  if (stacked) {
    const text = phoneStackLabel(stacked, names!)
    const viaHistory = originTo === stacked
    const label = viaHistory && questionStackWorkspace(origin!.state) ? 'Back to question stack' : text === 'Back' ? 'Back' : `Back to ${text}`
    return { to: stacked, label, text, fromStack: true, ...(viaHistory ? { action: () => void navigate(-1) } : {}) }
  }
  if (!origin || !originTo) return { to: fallback, label: 'Back', text: 'Back' }
  const label = questionStackWorkspace(origin.state) ? 'Back to question stack' : backLabel(originTo)
  return { to: originTo, label, text: 'Back', action: () => void navigate(-1) }
}
