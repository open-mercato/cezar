import { PlusIcon } from 'lucide-react'
import { lazy, Suspense, useEffect, useState } from 'react'

import { cn } from '@/lib/utils'

import { SAY_SOMETHING_LABEL } from './say-something'
import { openSaySomething, useSayFlash, useSaySomethingOpen } from './say-something-store'
import './say-something.css'

const SaySomethingModal = lazy(() => import('./say-something-modal').then((module) => ({ default: module.SaySomethingModal })))

/** Mounts the modal once it is first opened, so the cockpit does not load it up front. */
export function SaySomethingHost() {
  const open = useSaySomethingOpen()
  const [loaded, setLoaded] = useState(open)
  useEffect(() => { if (open) setLoaded(true) }, [open])
  return loaded ? <Suspense fallback={null}><SaySomethingModal /></Suspense> : null
}

/** Prototype `.say-btn`: the solid button at the top of the sidebar, and on the first-run page. */
export function SaySomethingButton({ className }: { className?: string | undefined }) {
  return (
    <button
      type="button"
      data-slot="say-something-button"
      onClick={() => openSaySomething()}
      className={cn(
        'flex h-[34px] w-full items-center gap-2 rounded-[9px] bg-foreground px-2.5 text-ui font-semibold text-background outline-none transition-[filter] hover:brightness-[.92] focus-visible:ring-[3px] focus-visible:ring-ring/50',
        className,
      )}
    >
      <PlusIcon className="size-3.5" aria-hidden="true" />
      <span>{SAY_SOMETHING_LABEL}</span>
    </button>
  )
}

/**
 * The `say-flash` class for the sidebar row a message just landed in: the goal's row, or the
 * workspace's row when it went to the workspace or its goals are folded away.
 */
export function useSayFlashClass(workspaceId: string, goalId?: string, goalsShown = false): string | undefined {
  const flash = useSayFlash()
  if (!flash || flash.workspaceId !== workspaceId) return undefined
  if (goalId !== undefined) return flash.goalId === goalId ? 'say-flash' : undefined
  return flash.goalId === null || !goalsShown ? 'say-flash' : undefined
}
