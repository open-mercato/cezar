import { keepPreviousData, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AttachmentEntry, ManagerGoalProposalChoice, ManagerSummary, SayRouteResponse, SayTarget } from '@open-mercato/cezar-api-client'
import { CheckIcon, ChevronDownIcon, PlusIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { getGoals, goalQueryKeys } from '@/api/goals'
import { sendManagerMessage, useCreateManager, useManagers, useSetManagerActive } from '@/api/managers'
import { useProjects } from '@/api/queries'
import { routeSay } from '@/api/say-route'
import { Composer, type ComposerHandle } from '@/components/composer/composer'
import type { AttachmentsChangeReason, PendingAttachment } from '@/components/composer/composer-attachments'
import { useChatAttachments, useChatDraft } from '@/components/composer/held-draft'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { useKeyboardOpen } from '@/lib/keyboard-inset'
import { cn } from '@/lib/utils'

import { AddRepoMenu, wantsAddRepo } from './add-repo'
import { workspaceChatPath } from './paths'
import { SayOptionsRow, sayOptionsSummary } from './say-options'
import { SayAnswerCard, SayAskChoices, SayHeading, SaySuggestions } from './say-answer'
import { deliverSay, NO_SAY_OPTIONS, routedSayReceipt, SayPausedError, sayTaskDefaults, type SayOptions, type SayReceipt } from './say-send'
import { SAY_SOMETHING_LABEL, SAY_SOMETHING_UNDO_MS } from './say-something'
import { sameSayTarget, sayAtQuery, sayDestination, sayPickerGroups, sayTargetLabel, stripSayAt, type SayDestination } from './say-target'
import { resolveWorkspaceProjects } from './use-workspace-workflows'

const LINK = 'text-muted-foreground underline decoration-foreground/30 underline-offset-2 hover:text-foreground'
const LINE = 'flex flex-wrap items-baseline gap-x-2 gap-y-1 px-1 text-meta text-muted-foreground'
const DRAFT_KEY = 'phone-say'
const ROUTE_DEBOUNCE_MS = 300
const FIRST_WORKSPACE = { name: 'All projects', instructions: '', projects: 'all' as const }

type Receipt = SayReceipt & { paused?: SayTarget }
type Phase = 'queued' | 'sending' | null
type Ask = NonNullable<SayRouteResponse['ask']>

/** The router came back unsure after the send was queued: the sheet asks before anything is sent. */
class SayAskNeeded extends Error {
  constructor(readonly ask: Ask) {
    super(ask.question)
  }
}

/**
 * The phone's global composer (item-7d3375): what you write goes to any workspace, as on desktop.
 * The sheet unmounts on close, so the chosen destination resets each time; draft and files stay.
 */
export function PhoneSay({ workspace, open, onOpenChange }: {
  workspace?: ManagerSummary | undefined
  /** Controlled by the bottom bar's + (spec 2026-12-04-phone-bottom-nav): no button of its own then. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const keyboardOpen = useKeyboardOpen()
  const [activated, setActivated] = useState(false)
  const controlled = open !== undefined
  useEffect(() => {
    if (open) setActivated(true)
  }, [open])
  // Nothing loads until the first tap; afterwards it stays mounted so a queued send survives closing.
  if (controlled) {
    return activated ? (
      <div hidden={keyboardOpen && !open} className="bg-background px-4 text-center empty:hidden" data-slot="new-view-phone-say">
        <PhoneSayComposer workspace={workspace} open={open} onOpenChange={onOpenChange} />
      </div>
    ) : null
  }
  return (
    <div hidden={keyboardOpen} className="border-t border-border bg-background px-4 py-2 text-center" data-slot="new-view-phone-say">
      {activated ? <PhoneSayComposer workspace={workspace} /> : (
        <Button className="min-h-11 w-full max-w-64" onClick={() => setActivated(true)}>
          <PlusIcon aria-hidden="true" /> {SAY_SOMETHING_LABEL}
        </Button>
      )}
    </div>
  )
}

function PhoneSayComposer({ workspace, open: controlledOpen, onOpenChange }: { workspace: ManagerSummary | undefined; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const queryClient = useQueryClient()
  const createManager = useCreateManager()
  const [ownOpen, setOwnOpen] = useState(true)
  const open = controlledOpen ?? ownOpen
  const setOpen = (next: boolean) => {
    setOwnOpen(next)
    onOpenChange?.(next)
  }
  const [text, setText] = useChatDraft(DRAFT_KEY)
  const [images, setImages] = useChatAttachments(DRAFT_KEY)
  const imagesRef = useRef(images)
  imagesRef.current = images
  const textRef = useRef(text)
  textRef.current = text
  // The composer clears the box before it calls onSubmit: keep the exact draft for Undo.
  const submitted = useRef<{ text: string; images: PendingAttachment[] }>({ text: '', images: [] })
  const undo = useRef<(() => void) | null>(null)
  const [phase, setPhase] = useState<Phase>(null)
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const [blocked, setBlocked] = useState<SayTarget | null>(null)
  // The last request sent from here: a predicted row never echoes it.
  const [lastSent, setLastSent] = useState<string>()
  // Truly unclear where it goes (item-7fb3fc): the choices show in the sheet and the pick sends.
  const [asking, setAsking] = useState<Ask | null>(null)

  useEffect(() => () => undo.current?.(), [])

  const onImagesChange = (next: PendingAttachment[], reason: AttachmentsChangeReason) => {
    if (reason === 'submit') submitted.current = { text: textRef.current, images: imagesRef.current }
    setImages(next)
  }

  const deliver = async (body: string, wire: AttachmentEntry[], line: SayDestination | null, options: SayOptions, choice: ManagerGoalProposalChoice | undefined): Promise<Receipt> => {
    let target = line ? line.target : undefined
    if (target === undefined) {
      // Sent before the line came back: ask now, else the workspace on screen.
      const route = await routeSay(body, workspace?.id).catch(() => null)
      if (route?.ask && !choice && wire.length === 0) throw new SayAskNeeded(route.ask)
      target = route?.target ?? null
      if (!target && workspace) target = { workspaceId: workspace.id, workspaceName: workspace.name, paused: Boolean(workspace.inactive) }
    }
    if (!target) {
      const created = await createManager.mutateAsync(FIRST_WORKSPACE)
      const result = await sendManagerMessage(created.id, body, wire, undefined, { propose: true, taskDefaults: sayTaskDefaults(options) })
      return routedSayReceipt({
        request: body, headline: `Sent to ${created.name}`, text: `Sent to ${created.name}, your first workspace`,
        to: workspaceChatPath(created.id), workspaceId: created.id,
      }, result?.routing)
    }
    let receipt: SayReceipt
    try {
      receipt = await deliverSay(target, body, wire, options, target.goalId ? undefined : choice)
    } catch (failure) {
      if (failure instanceof SayPausedError) {
        setBlocked(target)
        throw new Error(`${target.workspaceName} is paused. Resume it to deliver this.`)
      }
      throw failure
    }
    void queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(target.workspaceId), exact: true })
    const { workspace: name, rest } = sayTargetLabel(target)
    // The goal line names the workspace too (e2e phone-workflow reads it).
    return { ...receipt, ...(target.goalId ? { text: `Sent to ${name} › ${rest}` } : {}), ...(target.paused ? { paused: target } : {}) }
  }

  // The composer cleared the box: an unclear request puts it back while the choices show.
  // `cleared`: right after the submit, before the render that empties the box, so refs still hold the old draft.
  const holdForChoice = (ask: Ask, draft: { text: string; images: PendingAttachment[] }, body: string, cleared = false) => {
    if (cleared || !textRef.current.trim()) setText(draft.text || body)
    if (cleared || imagesRef.current.length === 0) setImages(draft.images)
    setAsking(ask)
  }

  const submit = async (body: string, wire: AttachmentEntry[], line: SayDestination | null, options: SayOptions, ask: Ask | null, choice?: ManagerGoalProposalChoice) => {
    const draft = submitted.current
    submitted.current = { text: '', images: [] }
    setBlocked(null)
    setReceipt(null)
    // The router could not tell where it goes: the sheet asks, and the pick sends (item-7fb3fc).
    if (ask && !choice && wire.length === 0 && !line?.pinned) {
      holdForChoice(ask, draft, body, true)
      return
    }
    setAsking(null)
    setPhase('queued')
    const undone = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), SAY_SOMETHING_UNDO_MS)
      undo.current = () => {
        clearTimeout(timer)
        resolve(true)
      }
    })
    undo.current = null
    if (undone) {
      setPhase(null)
      if (!textRef.current.trim()) setText(draft.text || body)
      if (imagesRef.current.length === 0) setImages(draft.images)
      return
    }
    setPhase('sending')
    try {
      setReceipt(await deliver(body, wire, line, options, choice))
      setLastSent(body.trim())
    } catch (failure) {
      if (!(failure instanceof SayAskNeeded)) throw failure
      holdForChoice(failure.ask, draft, body)
    } finally {
      setPhase(null)
    }
  }
  const status = <PhaseLine phase={phase} onUndo={() => undo.current?.()} />
  return (
    <>
      {open ? null : status}
      <Sheet open={open} onOpenChange={(next) => {
        setOpen(next)
        if (!next) setReceipt(null)
      }}>
        {controlledOpen === undefined ? (
          <SheetTrigger asChild>
            <Button className="min-h-11 w-full max-w-64"><PlusIcon aria-hidden="true" /> {SAY_SOMETHING_LABEL}</Button>
          </SheetTrigger>
        ) : null}
        {/* A fixed height: the sheet grows from the bottom, so a growing one would push the input up. */}
        <SheetContent side="bottom" aria-describedby={undefined} className="h-[85dvh] gap-0 rounded-t-2xl" data-slot="phone-say-sheet">
          <SheetHeader><SheetTitle>{SAY_SOMETHING_LABEL}</SheetTitle></SheetHeader>
          <div className="flex min-h-0 flex-col gap-2.5 overflow-y-auto px-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-left" onClick={(event) => {
            if (event.target instanceof Element && event.target.closest('a[href^="/"]')) setOpen(false)
          }}>
            <SayBody
              current={workspace}
              text={text}
              onText={(next) => {
                setText(next)
                setAsking(null)
                if (next.trim()) setReceipt(null)
              }}
              images={images}
              onImagesChange={onImagesChange}
              busy={phase !== null}
              status={status}
              blocked={blocked}
              onSubmit={submit}
              asking={asking}
              onPick={(choice, line, options) => {
                const body = textRef.current.trim()
                if (!body) return
                setText('')
                void submit(body, [], line, options, null, choice)
              }}
              receipt={receipt}
              onReceipt={setReceipt}
              lastSent={lastSent}
            />
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}

function PhaseLine({ phase, onUndo }: { phase: Phase; onUndo: () => void }) {
  if (phase === 'queued') {
    return (
      <p className={LINE} data-slot="phone-say-pending">
        <span role="status">Sending shortly…</span>
        <button type="button" className={LINK} onClick={onUndo}>Undo</button>
      </p>
    )
  }
  return phase === 'sending' ? <p className={LINE} role="status">Sending…</p> : null
}

function SayBody({ current, text, onText, images, onImagesChange, busy, status, blocked, onSubmit, asking, onPick, receipt, onReceipt, lastSent }: {
  current: ManagerSummary | undefined
  text: string
  onText: (text: string) => void
  images: PendingAttachment[]
  onImagesChange: (images: PendingAttachment[], reason: AttachmentsChangeReason) => void
  busy: boolean
  status: ReactNode
  blocked: SayTarget | null
  onSubmit: (body: string, wire: AttachmentEntry[], line: SayDestination | null, options: SayOptions, ask: Ask | null) => Promise<void>
  asking: Ask | null
  onPick: (choice: ManagerGoalProposalChoice, line: SayDestination | null, options: SayOptions) => void
  receipt: Receipt | null
  onReceipt: (receipt: Receipt | null) => void
  lastSent: string | undefined
}) {
  const managers = useManagers().data?.managers
  const projects = useProjects().data
  const composer = useRef<ComposerHandle>(null)
  const [override, setOverride] = useState<SayTarget | null>(null)
  // Options reset on every open (the user's decision): this body unmounts with the sheet.
  const [options, setOptions] = useState<SayOptions>(NO_SAY_OPTIONS)
  const [optionsOpen, setOptionsOpen] = useState(false)
  const optionsRef = useRef(options)
  optionsRef.current = options
  const [picker, setPicker] = useState<{ query: string; fromAt: boolean } | null>(null)
  const [routed, setRouted] = useState(text.trim())
  useEffect(() => {
    const timer = setTimeout(() => setRouted(text.trim()), ROUTE_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [text])
  const noWorkspaces = managers !== undefined && managers.length === 0
  const route = useQuery({
    queryKey: ['workspace', 'say-route', routed, current?.id ?? null],
    queryFn: () => routeSay(routed, current?.id),
    enabled: routed !== '' && !override && !noWorkspaces,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  })
  const line = noWorkspaces ? { target: null, pinned: false, guess: false, alternative: null, reason: '' } : sayDestination(text.trim() ? route.data : undefined, override)
  const custom = sayOptionsSummary(options)
  const lineRef = useRef(line)
  lineRef.current = line
  // Only the answer for this very text may ask (a kept previous answer belongs to other words).
  const ask = !override && text.trim() && !route.isPlaceholderData ? route.data?.ask ?? null : null
  const askRef = useRef(ask)
  askRef.current = ask

  const changeText = (next: string) => {
    onText(next)
    const query = sayAtQuery(next)
    if (query !== null) setPicker({ query, fromAt: true })
    else if (picker?.fromAt) setPicker(null)
  }
  const hasText = text.trim() !== '' || images.length > 0
  // The heading and rows follow where the draft goes, else the workspace on screen.
  const targetId = line?.target && (hasText || line.pinned) ? line.target.workspaceId : current?.id
  const targetWorkspace = managers?.find((entry) => entry.id === targetId) ?? (targetId === current?.id ? current : undefined)
  // item-5b4756: the same Add a repo shortcut as the desktop modal.
  const connectedRepos = targetWorkspace && projects ? resolveWorkspaceProjects(targetWorkspace, projects.projects).length : undefined
  const showAddRepo = !busy && !noWorkspaces && targetWorkspace !== undefined && wantsAddRepo(text, connectedRepos)
  const prefill = (next: string) => {
    onText(next)
    requestAnimationFrame(() => composer.current?.focusAt(next.length))
  }
  const choose = (target: SayTarget) => {
    setOverride(target)
    if (picker?.fromAt) onText(stripSayAt(text).text)
    setPicker(null)
  }

  return (
    <>
      <SayHeading workspaceName={noWorkspaces ? undefined : targetWorkspace?.name} className="px-1 pt-1" />
      <Composer
        ref={composer}
        compact
        autoFocus
        dictation={false}
        autocompleteSkills={false}
        draftKey={DRAFT_KEY}
        value={text}
        onValueChange={changeText}
        images={images}
        onImagesChange={onImagesChange}
        submitDisabled={busy}
        onSubmit={(body, wire) => onSubmit(body, wire, lineRef.current, optionsRef.current, askRef.current)}
        placeholder="What do you want done?"
        ariaLabel="What do you want done?"
        sendShortcut="↵"
        sendHint={false}
      />
      {picker ? (
        <SayPicker
          workspaces={managers ?? []}
          query={picker.query}
          onQuery={(query) => setPicker({ query, fromAt: false })}
          current={line?.target ?? null}
          onPick={choose}
          onClose={() => setPicker(null)}
        />
      ) : (
        <TargetLine line={line} hasText={hasText} onPicker={() => setPicker({ query: '', fromAt: false })} onPin={setOverride} onUnpin={() => setOverride(null)} />
      )}
      {showAddRepo && targetWorkspace ? (
        <p className={LINE} data-slot="phone-say-add-repo">
          <span>{connectedRepos === 0 ? `${targetWorkspace.name} has no repos yet.` : 'Adding a repo?'}</span>
          <AddRepoMenu
            workspace={targetWorkspace}
            trigger={<button type="button" className={cn(LINK, 'min-h-8')} data-slot="phone-say-add-repo-open">Add a repo</button>}
          />
        </p>
      ) : null}
      {status}
      {asking && !busy ? <SayAskChoices ask={asking} className="px-1" onPick={(choice) => onPick(choice, lineRef.current, optionsRef.current)} /> : null}
      {blocked ? <PausedLine target={blocked} /> : null}
      <p className={LINE}>
        <button type="button" aria-expanded={optionsOpen} onClick={() => setOptionsOpen((value) => !value)} className={LINK}>
          Options{custom.length ? <span className="no-underline"> · {custom.join(' · ')}</span> : null}
        </button>
      </p>
      {optionsOpen ? (
        <SayOptionsRow compact options={options} onChange={setOptions} workspace={managers?.find((entry) => entry.id === line?.target?.workspaceId) ?? current} />
      ) : null}
      {receipt ? (
        <div className="pt-1">
          <SayAnswerCard
            receipt={receipt}
            onMoved={(moved) => onReceipt({ ...moved, ...(receipt.paused ? { paused: receipt.paused } : {}) })}
            onBack={() => {
              onReceipt(null)
              requestAnimationFrame(() => composer.current?.focusAt(text.length))
            }}
          >
            {receipt.paused ? <PausedLine target={receipt.paused} /> : null}
          </SayAnswerCard>
        </div>
      ) : busy || noWorkspaces ? null : (
        <SaySuggestions className="pt-1" workspace={targetWorkspace} exclude={[text, lastSent]} onPrefill={prefill} />
      )}
    </>
  )
}

function TargetLine({ line, hasText, onPicker, onPin, onUnpin }: {
  line: SayDestination | null
  hasText: boolean
  onPicker: () => void
  onPin: (target: SayTarget) => void
  onUnpin: () => void
}) {
  if (line && !line.target) return <p className={LINE} data-slot="phone-say-route">Sending creates your first workspace.</p>
  if (!line?.target || (!hasText && !line.pinned)) {
    return (
      <p className={LINE} data-slot="phone-say-route">
        <span>cezar picks the workspace and goal from what you write. Type <b className="text-foreground">@</b> or <button type="button" className={LINK} onClick={onPicker}>choose</button>.</span>
      </p>
    )
  }
  const { workspace, rest } = sayTargetLabel(line.target)
  return (
    <div className={LINE} data-slot="phone-say-route">
      <span>Goes to</span>
      <button type="button" data-slot="phone-say-dest" aria-haspopup="listbox" onClick={onPicker}
        className="inline-flex min-h-8 max-w-full items-center gap-1 rounded-md border border-border bg-card px-2 text-ui font-medium text-foreground">
        <span className="truncate">{workspace}</span>
        <span className="text-soft-foreground">›</span>
        <span className="truncate">{rest}</span>
        <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden="true" />
      </button>
      {line.pinned ? <button type="button" className={LINK} onClick={onUnpin}>Let cezar choose</button>
        : line.reason ? <span data-slot="phone-say-reason" className="text-soft-foreground">{line.reason}</span>
        : line.guess ? <span>best guess</span> : null}
      {line.alternative ? (
        <span>or <button type="button" className={LINK} onClick={() => onPin(line.alternative!)}>{sayTargetLabel(line.alternative).workspace}{line.alternative.goalTitle ? ` › ${line.alternative.goalTitle}` : ''}</button></span>
      ) : null}
      {line.target.paused ? <PausedLine target={line.target} inline /> : null}
    </div>
  )
}

function PausedLine({ target, inline = false }: { target: SayTarget; inline?: boolean }) {
  const setActive = useSetManagerActive()
  const [resumed, setResumed] = useState(false)
  const body = resumed ? <span>Resumed.</span> : (
    <>
      <span>{inline ? 'Paused.' : `${target.workspaceName} is paused.`}</span>
      <button type="button" className={LINK} disabled={setActive.isPending}
        onClick={() => setActive.mutate({ id: target.workspaceId, active: true }, { onSuccess: () => setResumed(true) })}>Resume</button>
    </>
  )
  return inline ? <span className="inline-flex gap-2" data-slot="phone-say-paused">{body}</span> : <p className={LINE} data-slot="phone-say-paused">{body}</p>
}

function SayPicker({ workspaces, query, onQuery, current, onPick, onClose }: {
  workspaces: readonly ManagerSummary[]
  query: string
  onQuery: (query: string) => void
  current: SayTarget | null
  onPick: (target: SayTarget) => void
  onClose: () => void
}) {
  const goals = useQueries({
    queries: workspaces.map((workspace) => ({
      queryKey: goalQueryKeys.list(workspace.id),
      queryFn: ({ signal }: { signal: AbortSignal }) => getGoals(workspace.id, { signal }),
    })),
  })
  const goalsOf = (workspaceId: string) => {
    const index = workspaces.findIndex((workspace) => workspace.id === workspaceId)
    return (goals[index]?.data?.goals ?? []).filter((goal) => goal.status !== 'done').map((goal) => ({ id: goal.id, title: goal.title }))
  }
  const rows = workspaces.map((workspace) => ({ id: workspace.id, name: workspace.name, paused: Boolean(workspace.inactive), closed: Boolean(workspace.closed) }))
  const groups = sayPickerGroups(rows, goalsOf, query)
  return (
    <div data-slot="phone-say-picker" className="flex flex-col gap-1 rounded-xl border border-border bg-card p-2">
      <div className="flex items-center gap-2">
        <input aria-label="Filter destinations" placeholder="Workspace or goal…" value={query} onChange={(event) => onQuery(event.target.value)}
          className="h-10 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-base outline-none" />
        <Button type="button" variant="ghost" size="sm" className="min-h-10" onClick={onClose}>Close</Button>
      </div>
      <div role="listbox" aria-label="Choose where it goes" className="max-h-[40dvh] overflow-y-auto">
        {groups.length === 0 ? <p className="px-2 py-2 text-meta text-muted-foreground">No match.</p> : groups.map(({ workspace, entries }) => (
          <div key={workspace.id}>
            <p className="px-2 pt-2 text-meta font-semibold text-muted-foreground">
              {workspace.name}{workspace.paused ? ' (paused)' : ''}
            </p>
            {entries.map((entry) => {
              const selected = sameSayTarget(entry.target, current)
              return (
                <button key={entry.target.goalId ?? 'chat'} type="button" role="option" aria-selected={selected} onClick={() => onPick(entry.target)}
                  className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-ui hover:bg-muted aria-selected:font-semibold">
                  <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                  <span className="text-meta text-soft-foreground">{entry.hint}</span>
                  {selected ? <CheckIcon className="size-4" aria-hidden="true" /> : null}
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
