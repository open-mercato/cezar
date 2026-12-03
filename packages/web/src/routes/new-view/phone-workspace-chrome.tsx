import type { ManagerSummary } from '@open-mercato/cezar-api-client'
import { ChevronLeftIcon, ChevronRightIcon, EllipsisIcon, PlusIcon } from 'lucide-react'
import { createContext, Suspense, useContext, useEffect, useRef, useState, type ContextType } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'

import { openCommandPalette } from '@/components/command-palette'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useKeyboardOpen } from '@/lib/keyboard-inset'

import { briefRoute } from './cold-routes'
import { useQuestionCursor } from './goal/question-nav'
import { doneGoalsPath, NEW_VIEW_TASKS, NEW_VIEW_WELCOME, routinesPath, workspaceChatPath, workspacePath, workspaceSettingsPath } from './paths'
import { usePhoneQuestions, type PhoneQuestion } from './phone-questions'
import { useSwitchView } from './view-preference'

export const PhoneWorkspacesContext = createContext<{
  active: ManagerSummary | undefined
  all: readonly ManagerSummary[]
} | null>(null)

export function PhoneWorkspaceMenu() {
  const scope = useContext(PhoneWorkspacesContext)
  return scope ? <WorkspaceMenu {...scope} /> : null
}

function WorkspaceMenu({ active, all }: NonNullable<ContextType<typeof PhoneWorkspacesContext>>) {
  const switchView = useSwitchView()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0" aria-label="Workspace menu">
          <EllipsisIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-[65dvh] w-56 overflow-y-auto [&_[role=menuitem]]:min-h-11">
        <DropdownMenuItem asChild><Link to={NEW_VIEW_TASKS}>All tasks</Link></DropdownMenuItem>
        {active ? <>
          <DropdownMenuItem asChild><Link to={doneGoalsPath(active.id)}>Done goals</Link></DropdownMenuItem>
          <DropdownMenuItem asChild><Link to={workspaceChatPath(active.id)}>Workspace chat</Link></DropdownMenuItem>
          <DropdownMenuItem asChild><Link to={routinesPath(active.id)}>Routines</Link></DropdownMenuItem>
        </> : null}
        <DropdownMenuItem onSelect={() => openCommandPalette()}>Search everything</DropdownMenuItem>
        <DropdownMenuItem asChild><Link to={active ? workspaceSettingsPath(active.id) : '/settings/global'}>Settings</Link></DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Switch workspace</DropdownMenuLabel>
        {all.map((workspace) => (
          <DropdownMenuItem key={workspace.id} asChild>
            <Link to={workspacePath(workspace.id)} aria-current={workspace.id === active?.id ? 'true' : undefined}>{workspace.name}{workspace.closed ? ' (closed)' : ''}</Link>
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem asChild><Link to={NEW_VIEW_WELCOME}>New workspace</Link></DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => switchView('classic')}>Switch to Classic</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const Brief = briefRoute.Route

export function PhoneSay({ workspace }: { workspace: ManagerSummary }) {
  const [activated, setActivated] = useState(false)
  const keyboardOpen = useKeyboardOpen()
  return (
    <div hidden={keyboardOpen} className="border-t border-border bg-background px-4 py-2 text-center" data-slot="new-view-phone-say">
      {activated ? (
        <Suspense fallback={<Button disabled className="min-h-11 w-full max-w-64">Opening composer…</Button>}>
          <Brief workspace={workspace} inPhoneSheet />
        </Suspense>
      ) : (
        <Button className="min-h-11 w-full max-w-64" onClick={() => setActivated(true)}>
          <PlusIcon aria-hidden="true" /> Say something
        </Button>
      )}
    </div>
  )
}

export function PhoneQuestionPager({ workspace }: { workspace: ManagerSummary }) {
  const { cards } = usePhoneQuestions(workspace)
  const location = useLocation()
  const navigate = useNavigate()
  const href = `${location.pathname}${location.search}${location.hash}`
  const selected = cards.find((card) => card.href === href)
  const { index, current } = useQuestionCursor(cards, workspace.id, selected ? { id: selected.id, key: location.key } : undefined)
  const last = useRef<{ key: string; card: PhoneQuestion } | null>(null)
  useEffect(() => {
    const previous = last.current
    last.current = selected ? { key: location.key, card: selected } : null
    if (selected || !current || previous?.key !== location.key || previous.card.keepsReceipt) return
    // An ordinary closed card gives its place to the next live one. Review results stay on screen.
    void navigate(current.href, { replace: true, state: location.state })
  }, [selected, current, location.key, location.state, navigate])
  const go = (step: -1 | 1) => {
    const next = selected ? cards[(index + step + cards.length) % cards.length] : current
    if (next) void navigate(next.href, { replace: true, state: location.state })
  }
  if (cards.length === 0) return null
  return (
    <nav aria-label="Question stack" className="flex items-center justify-between border-b border-border bg-background px-3">
      <Button type="button" variant="ghost" className="size-11" aria-label="Previous question" disabled={!selected || cards.length < 2} onClick={() => go(-1)}>
        <ChevronLeftIcon aria-hidden="true" />
      </Button>
      <span className="text-label font-medium tabular-nums" aria-live="polite">
        {selected ? `Question ${index + 1} of ${cards.length}` : `${cards.length} remaining`}
      </span>
      <Button type="button" variant="ghost" className="size-11" aria-label="Next question" disabled={selected ? cards.length < 2 : !current} onClick={() => go(1)}>
        <ChevronRightIcon aria-hidden="true" />
      </Button>
    </nav>
  )
}

/** First-run pages have their own header. Keep the route to Classic reachable there. */
export function PhoneSetupMenu() {
  return (
    <div className="flex items-center justify-end px-3">
      <PhoneWorkspaceMenu />
    </div>
  )
}
