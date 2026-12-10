import { useLayoutEffect, useRef, type ReactNode } from 'react'

import { nowDecisionAnchorId } from './now-decision-target'

/** The scoped Now link can name one row even after the list loads or the user navigates back. */
export function NowDecisionRow({ itemKey, focusNavigation, children }: {
  itemKey: string
  focusNavigation: string | null
  children: ReactNode
}) {
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (focusNavigation === null) return
    row.current?.focus({ preventScroll: true })
    row.current?.scrollIntoView?.({ block: 'nearest' })
  }, [focusNavigation])
  const focused = focusNavigation !== null
  return (
    <div
      ref={row}
      id={nowDecisionAnchorId(itemKey)}
      tabIndex={focused ? -1 : undefined}
      className={focused ? 'relative z-[1] rounded-[10px] outline-2 outline-offset-2 outline-primary' : undefined}
      data-now-decision-focused={focused || undefined}
    >
      {children}
    </div>
  )
}
