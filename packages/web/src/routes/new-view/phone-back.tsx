import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from 'react'
import { useLocation, useNavigate, useNavigationType, type Location } from 'react-router'

import { backLabel, isNewViewPathname, NEW_VIEW_HOME } from './paths'
import { questionStackWorkspace } from './phone-navigation'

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
  return <PhoneOrigin.Provider value={origin}>{children}</PhoneOrigin.Provider>
}

export interface PageBack {
  to: string
  label: string
  action?: () => void
}

export function usePhoneBack(fallback = NEW_VIEW_HOME): PageBack {
  const origin = useContext(PhoneOrigin)
  const navigate = useNavigate()
  if (!origin) return { to: fallback, label: 'Back' }
  const to = `${origin.pathname}${origin.search}${origin.hash}`
  const label = questionStackWorkspace(origin.state) ? 'Back to question stack' : backLabel(to)
  return { to, label, action: () => void navigate(-1) }
}
