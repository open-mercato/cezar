import { PlusIcon } from 'lucide-react'
import { lazy, Suspense, useEffect, useState } from 'react'

import { cn } from '@/lib/utils'

import { SAY_SOMETHING_LABEL, SAY_SOMETHING_SHORTCUT } from './say-something'
import { openSaySomething, useSayFlash, useSaySomethingOpen } from './say-something-store'
import './say-something.css'

const SaySomethingModal = lazy(() => import('./say-something-modal').then((module) => ({ default: module.SaySomethingModal })))

/** The shortcut as the button shows it ("C"), or null when unbound. */
export const SAY_SOMETHING_SHORTCUT_LABEL = SAY_SOMETHING_SHORTCUT
  ? [SAY_SOMETHING_SHORTCUT.meta ? '⌘' : '', SAY_SOMETHING_SHORTCUT.ctrl ? 'Ctrl+' : '', SAY_SOMETHING_SHORTCUT.alt ? '⌥' : '', SAY_SOMETHING_SHORTCUT.shift ? '⇧' : '', SAY_SOMETHING_SHORTCUT.key.toUpperCase()].join('')
  : null

function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.isContentEditable || target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !== null
}

/** True when `event` is the composer's shortcut: exact modifiers, and never while the user types in a field. */
export function isSaySomethingShortcut(event: KeyboardEvent): boolean {
  const shortcut = SAY_SOMETHING_SHORTCUT
  if (!shortcut || event.defaultPrevented || event.repeat || event.isComposing) return false
  if (event.key.toLowerCase() !== shortcut.key.toLowerCase()) return false
  if (event.metaKey !== Boolean(shortcut.meta) || event.ctrlKey !== Boolean(shortcut.ctrl) || event.altKey !== Boolean(shortcut.alt) || event.shiftKey !== Boolean(shortcut.shift)) return false
  return !typing(event.target) && !typing(document.activeElement)
}

/** Mounts the modal once it is first opened, so the cockpit does not load it up front. */
export function SaySomethingHost() {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isSaySomethingShortcut(event)) return
      event.preventDefault()
      openSaySomething()
    }
    // Capture phase: claim `C` before the global new-task `c` (command palette) sees it and navigates.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  const open = useSaySomethingOpen()
  const [loaded, setLoaded] = useState(open)
  useEffect(() => { if (open) setLoaded(true) }, [open])
  return loaded ? <Suspense fallback={null}><SaySomethingModal /></Suspense> : null
}

/** Prototype `.say-btn`: the primary button (item-5c5f77) at the top of the sidebar, and on the first-run page. */
export function SaySomethingButton({ className }: { className?: string | undefined }) {
  return (
    <button
      type="button"
      data-slot="say-something-button"
      onClick={() => openSaySomething()}
      title={SAY_SOMETHING_SHORTCUT_LABEL ? `${SAY_SOMETHING_LABEL} (${SAY_SOMETHING_SHORTCUT_LABEL})` : undefined}
      aria-keyshortcuts={SAY_SOMETHING_SHORTCUT_LABEL ?? undefined}
      className={cn(
        'flex h-[34px] w-full items-center gap-2 rounded-[9px] bg-primary px-2.5 text-ui font-semibold text-primary-foreground outline-none transition-[filter] hover:brightness-[.92] focus-visible:ring-[3px] focus-visible:ring-ring/50',
        className,
      )}
    >
      <PlusIcon className="size-3.5" aria-hidden="true" />
      <span>{SAY_SOMETHING_LABEL}</span>
      {SAY_SOMETHING_SHORTCUT_LABEL ? (
        <kbd data-slot="say-something-shortcut" className="ml-auto rounded-[5px] border border-primary-foreground/30 px-1.5 font-sans text-meta font-medium leading-[18px] text-primary-foreground/75">{SAY_SOMETHING_SHORTCUT_LABEL}</kbd>
      ) : null}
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
