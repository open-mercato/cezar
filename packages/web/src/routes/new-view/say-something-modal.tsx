import { useQueries } from '@tanstack/react-query'
import type { ManagerGoalProposalChoice, ManagerSummary, SayRouteResponse, SayTarget } from '@open-mercato/cezar-api-client'
import { ArrowRightIcon, ChevronDownIcon, FileIcon, PaperclipIcon, PlusIcon, XIcon } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react'
import { useLocation, useNavigate } from 'react-router'

import { getGoals, goalQueryKeys } from '@/api/goals'
import { useSetManagerActive } from '@/api/managers'
import { useProjects } from '@/api/queries'
import { routeSay } from '@/api/say-route'
import { releaseStaged, sendWithStaged, stageAttachment } from '@/components/composer/attachment-staging'
import { attachedImageBytes, fileToPendingAttachment, screenFiles, type PendingAttachment } from '@/components/composer/composer-attachments'
import { Kbd } from '@/components/kbd'
import { DialogOverlay } from '@/components/ui/dialog'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'

import { AddRepoMenu, wantsAddRepo } from './add-repo'
import { useWorkspaces } from './new-view-sidebar'
import { workspaceIdOf } from './paths'
import { SayAnswerCard, SayAskChoices, SayHeading, SaySuggestions } from './say-answer'
import { SayOptionsRow, sayOptionsSummary } from './say-options'
import { deliverFirstSay, deliverSay, NO_SAY_OPTIONS, SayPausedError, type SayOptions, type SayReceipt } from './say-send'
import { SAY_SOMETHING_LABEL, SAY_SOMETHING_UNDO_MS } from './say-something'
import { clearSayDraft, closeSaySomething, flashSayTarget, getSayDraft, setSayDraft, useSayDraft, useSaySomethingOpen } from './say-something-store'
import { flatSayPicker, sayAtQuery, sayDestination, sayPickerGroups, sayTargetLabel, stripSayAt, type SayPickerEntry } from './say-target'
import { sayPickerKey, SayTargetPicker } from './say-target-picker'
import { resolveWorkspaceProjects } from './use-workspace-workflows'

const LINK = 'text-muted-foreground underline decoration-foreground/30 underline-offset-2 hover:text-foreground'
const ROUTE_DEBOUNCE_MS = 250
// A long paste becomes a file chip (prototype: 12+ lines or 600+ characters), with "Keep as text".
const LONG_PASTE_LINES = 12
const LONG_PASTE_CHARS = 600
const PASTED = /^pasted\.(log|md)$/

type Picker = { via: 'click' | 'at'; query: string; index: number } | null
type Receipt = SayReceipt & { paused: SayTarget | null }

/** The desktop Do something modal (item-7d3375, prototype Variant A). Mounted by the shell; opens from the sidebar. */
export function SaySomethingModal() {
  const open = useSaySomethingOpen()
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => { if (!next) closeSaySomething() }}>
      {open ? <SayModalBody /> : null}
    </DialogPrimitive.Root>
  )
}

function decodeText(file: PendingAttachment): string {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0)))
  } catch {
    return ''
  }
}

function useRouted(text: string, pinned: boolean, firstRun: boolean, currentWorkspaceId: string | undefined): SayRouteResponse | null {
  const [routed, setRouted] = useState<SayRouteResponse | null>(null)
  const said = text.trim()
  useEffect(() => {
    if (firstRun) { setRouted({ target: null, sure: true, alternative: null, reason: '' }); return }
    if (pinned || !said) { setRouted(null); return }
    let live = true
    const timer = setTimeout(() => {
      routeSay(said, currentWorkspaceId).then((answer) => { if (live) setRouted(answer) }, () => { if (live) setRouted(null) })
    }, ROUTE_DEBOUNCE_MS)
    return () => { live = false; clearTimeout(timer) }
  }, [said, pinned, firstRun, currentWorkspaceId])
  return routed
}

function SayModalBody() {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const currentWorkspaceId = workspaceIdOf(pathname) ?? undefined
  const { workspaces, loading } = useWorkspaces()
  const projects = useProjects().data
  const setActive = useSetManagerActive()
  const draft = useSayDraft()
  const firstRun = !loading && workspaces.length === 0
  const routed = useRouted(draft.text, draft.pinned !== null, firstRun, currentWorkspaceId)
  const destination = sayDestination(routed, draft.pinned)
  const [picker, setPicker] = useState<Picker>(null)
  const [optionsOpen, setOptionsOpen] = useState(false)
  // Options reset on every open (the user's decision): they live in this body, which unmounts on close.
  const [options, setOptions] = useState<SayOptions>(NO_SAY_OPTIONS)
  const [phase, setPhase] = useState<'queued' | 'sending' | null>(null)
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  // The last request sent from here: a predicted row never echoes it.
  const [lastSent, setLastSent] = useState<string>()
  const [error, setError] = useState<string>()
  const [refused, setRefused] = useState<SayTarget | null>(null)
  // Truly unclear where it goes (item-7fb3fc): the choices show here and the pick sends.
  const [asking, setAsking] = useState<NonNullable<SayRouteResponse['ask']> | null>(null)
  const [dragging, setDragging] = useState(false)
  const [resumed, setResumed] = useState<ReadonlySet<string>>(() => new Set())
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const filePick = useRef<HTMLInputElement>(null)
  const has = draft.text.trim() !== '' || draft.files.length > 0
  const busy = phase !== null

  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current) }, [])

  const byId = useMemo(() => new Map(workspaces.map((workspace) => [workspace.id, workspace])), [workspaces])
  const live = useMemo(() => workspaces.filter((workspace) => !workspace.closed), [workspaces])
  const goalLists = useQueries({
    queries: live.map((workspace) => ({
      queryKey: goalQueryKeys.list(workspace.id),
      queryFn: ({ signal }: { signal: AbortSignal }) => getGoals(workspace.id, { signal }),
      enabled: picker !== null,
    })),
  })
  const goalsOf = (workspaceId: string) => {
    const index = live.findIndex((workspace) => workspace.id === workspaceId)
    return (goalLists[index]?.data?.goals ?? []).filter((goal) => goal.status !== 'done').map((goal) => ({ id: goal.id, title: goal.title }))
  }
  const groups = picker ? sayPickerGroups(live.map((w) => ({ id: w.id, name: w.name, paused: Boolean(w.inactive), closed: Boolean(w.closed) })), goalsOf, picker.query) : []
  const entries = flatSayPicker(groups)

  const custom = sayOptionsSummary(options)

  const focusInput = () => requestAnimationFrame(() => input.current?.focus({ preventScroll: true }))

  const pick = (entry: SayPickerEntry) => {
    const patch: Parameters<typeof setSayDraft>[0] = { pinned: entry.target }
    if (picker?.via === 'at') patch.text = stripSayAt(getSayDraft().text, input.current?.selectionStart ?? undefined).text
    setSayDraft(patch)
    setPicker(null)
    focusInput()
  }

  const onText = (text: string, caret: number) => {
    setSayDraft({ text })
    if (text.trim()) setReceipt(null)
    setError(undefined)
    setRefused(null)
    setAsking(null)
    const at = firstRun ? null : sayAtQuery(text, caret)
    if (at !== null) setPicker({ via: 'at', query: at, index: 0 })
    else if (picker?.via === 'at') setPicker(null)
  }

  const addFiles = async (files: File[]) => {
    if (!files.length) return
    const current = getSayDraft().files
    const { accepted, rejected } = screenFiles(files, current.length, attachedImageBytes(current))
    for (const reason of rejected) toast(reason, { tone: 'danger' })
    const added = await Promise.all(accepted.map((file) => fileToPendingAttachment(file)))
    for (const file of added) void stageAttachment(file)
    if (added.length) setSayDraft({ files: [...getSayDraft().files, ...added] })
  }

  const removeFile = (index: number) => {
    const files = getSayDraft().files
    const gone = files[index]
    if (gone) releaseStaged([gone])
    setSayDraft({ files: files.filter((_, i) => i !== index) })
  }

  const keepAsText = (index: number) => {
    const { files, text } = getSayDraft()
    const file = files[index]
    if (!file) return
    releaseStaged([file])
    setSayDraft({ files: files.filter((_, i) => i !== index), text: (text ? `${text}\n\n` : '') + decodeText(file) })
  }

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files]
    if (files.length) {
      event.preventDefault()
      void addFiles(files)
      return
    }
    const text = event.clipboardData.getData('text')
    if (text.split('\n').length >= LONG_PASTE_LINES || text.length >= LONG_PASTE_CHARS) {
      event.preventDefault()
      const log = /error|\bat |\[\d|warn|exit/i.test(text)
      void addFiles([new File([text], log ? 'pasted.log' : 'pasted.md', { type: log ? 'text/plain' : 'text/markdown' })])
    }
  }

  const send = async (choice?: ManagerGoalProposalChoice) => {
    timer.current = null
    setPhase('sending')
    const { text, files, pinned } = getSayDraft()
    let target: SayTarget | null = null
    try {
      const fresh = pinned || firstRun || destination?.target ? undefined : await routeSay(text.trim(), currentWorkspaceId)
      // Sent before the route came back, and it is unclear: ask first, send nothing yet.
      if (fresh?.ask && !choice && files.length === 0) { setAsking(fresh.ask); return }
      target = pinned ?? (firstRun ? null : destination?.target ?? fresh?.target ?? null)
      const to = target
      const delivered = await sendWithStaged(files, (wire) => to
        ? deliverSay(to, text.trim(), wire, options, to.goalId ? undefined : choice)
        : deliverFirstSay(text, wire, projects?.projects ?? [], projects?.bootProject, options))
      releaseStaged(files)
      setLastSent(text.trim())
      setAsking(null)
      clearSayDraft()
      setReceipt({ ...delivered, paused: to?.paused ? to : null })
      flashSayTarget(delivered)
    } catch (failure) {
      if (failure instanceof SayPausedError && target) setRefused(target)
      else setError(failure instanceof Error ? failure.message : 'Could not send this.')
    } finally {
      setPhase(null)
    }
  }

  const queueSend = (choice?: ManagerGoalProposalChoice) => {
    if (!has || busy) return
    setError(undefined)
    setRefused(null)
    setPicker(null)
    setReceipt(null)
    // The router could not tell where it goes: the modal asks, and the pick sends (item-7fb3fc).
    const ask = draft.pinned || draft.files.length ? undefined : routed?.ask
    if (ask && !choice) { setAsking(ask); return }
    setAsking(null)
    setPhase('queued')
    timer.current = setTimeout(() => void send(choice), SAY_SOMETHING_UNDO_MS)
  }

  const cancelSend = () => {
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
    setPhase(null)
    focusInput()
  }

  // Esc: undo a queued send first, then close the picker, then close (the draft stays).
  const onEscape = (event: { preventDefault: () => void }) => {
    if (phase === 'queued') { event.preventDefault(); cancelSend(); return }
    if (picker) { event.preventDefault(); setPicker(null); focusInput() }
  }

  const openResult = () => {
    if (!receipt) return
    void navigate(receipt.to)
    closeSaySomething()
  }

  const onTextKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (picker?.via === 'at' && sayPickerKey(event, entries, picker.index, (index) => setPicker({ ...picker, index }), pick)) return
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      // With the answer showing and nothing new typed, Enter opens it (as the old receipt's ↵).
      if (receipt && !has) openResult()
      else queueSend()
    }
  }

  const resume = (target: SayTarget) => setActive.mutate({ id: target.workspaceId, active: true }, {
    onSuccess: () => setResumed((ids) => new Set(ids).add(target.workspaceId)),
    onError: (failure) => toast(failure.message, { tone: 'danger' }),
  })
  const isResumed = (target: SayTarget) => resumed.has(target.workspaceId)
  const pausedLine = (target: SayTarget, sent: boolean) => (
    <span data-slot="say-paused" className="text-muted-foreground">
      {sent ? `${target.workspaceName} is paused: it reads this when you resume it.` : `${target.workspaceName} is paused, so it did not take this yet.`}{' '}
      {isResumed(target)
        ? <span>Resumed.</span>
        : <button type="button" className={LINK} disabled={setActive.isPending} onClick={() => resume(target)}>Resume</button>}
    </span>
  )

  const avatar = (workspace: ManagerSummary | undefined, size: string) => workspace
    ? <ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} inactive={Boolean(workspace.inactive)} className={size} sizes="16px" />
    : <span className={cn('flex shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground', size)}><PlusIcon className="size-2.5" aria-hidden="true" /></span>

  const header = (
    <div className="flex items-center gap-2 px-4 pt-3 pr-3.5">
      <DialogPrimitive.Title className="text-ui font-semibold">{SAY_SOMETHING_LABEL}</DialogPrimitive.Title>
      <span className="flex-1" />
      <Kbd>esc</Kbd>
    </div>
  )

  const prefill = (text: string) => {
    setSayDraft({ text })
    setReceipt(null)
    requestAnimationFrame(() => {
      const box = input.current
      if (!box) return
      box.focus({ preventScroll: true })
      box.setSelectionRange(text.length, text.length)
    })
  }
  const backToSuggestions = () => { setReceipt(null); focusInput() }
  // The heading and rows follow where the draft goes, else the workspace on screen.
  const targetWorkspace = destination?.target && (has || destination.pinned)
    ? byId.get(destination.target.workspaceId)
    : currentWorkspaceId ? byId.get(currentWorkspaceId) : undefined

  // item-5b4756: a one-tap Add a repo when the workspace has none or the draft asks for one.
  const connectedRepos = targetWorkspace && projects ? resolveWorkspaceProjects(targetWorkspace, projects.projects).length : undefined
  const showAddRepo = !firstRun && !busy && targetWorkspace !== undefined && wantsAddRepo(draft.text, connectedRepos)
  const label = destination ? sayTargetLabel(destination.target) : null
  const alternative = destination?.alternative

  return (
    <DialogPrimitive.Portal>
      <DialogOverlay data-slot="say-overlay" />
      <DialogPrimitive.Content
        data-slot="say-modal"
        aria-describedby={undefined}
        onEscapeKeyDown={onEscape}
        onPointerDownOutside={(event) => { if (phase === 'queued') { event.preventDefault(); cancelSend() } }}
        onOpenAutoFocus={(event) => { event.preventDefault(); input.current?.focus() }}
        onDragOver={(event: DragEvent) => { event.preventDefault(); setDragging(true) }}
        onDragLeave={(event: DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
        onDrop={(event: DragEvent) => { event.preventDefault(); setDragging(false); void addFiles([...event.dataTransfer.files]) }}
        className="fixed top-[13vh] left-1/2 z-50 flex max-h-[84vh] w-[620px] max-w-[calc(100%-40px)] -translate-x-1/2 flex-col rounded-[14px] border border-border bg-card text-foreground shadow-modal outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[.98]"
      >
        {dragging ? (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-[14px] border-2 border-dashed border-violet bg-card/90 font-medium">Drop files to attach</div>
        ) : null}
        {header}
        <SayHeading workspaceName={firstRun ? undefined : targetWorkspace?.name} className="px-4 pt-3" />
        {/* The input block keeps its place: the answer card, rows and errors only ever grow below it. */}
        <div data-slot="say-input" className="flex shrink-0 flex-col">
            <textarea
              ref={input}
              rows={3}
              value={draft.text}
              readOnly={busy}
              onChange={(event) => onText(event.target.value, event.target.selectionStart)}
              onKeyDown={onTextKey}
              onPaste={onPaste}
              placeholder="What do you want done?"
              aria-label="What do you want done?"
              className="block max-h-[260px] min-h-24 w-full resize-none [field-sizing:content] bg-transparent px-4 pt-3 pb-2 text-lead leading-normal outline-none placeholder:text-soft-foreground"
            />
            <div data-slot="say-route" className="relative flex flex-wrap items-center gap-x-2 gap-y-1.5 px-4 pt-0.5 pb-2.5 text-label text-muted-foreground">
              {destination && label && (has || destination.pinned || firstRun) ? (
                <>
                  <span>Goes to</span>
                  <button
                    type="button"
                    data-slot="say-dest"
                    aria-haspopup="listbox"
                    aria-expanded={picker !== null}
                    disabled={firstRun || busy}
                    onClick={() => setPicker(picker ? null : { via: 'click', query: '', index: 0 })}
                    className={cn(
                      'inline-flex h-[26px] max-w-[360px] items-center gap-1.5 rounded-[8px] border bg-card-2 pr-1.5 pl-1 font-medium text-foreground outline-none hover:border-primary/55 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:hover:border-border',
                      destination.pinned ? 'border-primary/55' : 'border-border',
                    )}
                  >
                    {avatar(destination.target ? byId.get(destination.target.workspaceId) : undefined, 'size-4')}
                    <span className="truncate">{label.workspace}</span>
                    <span className="font-normal text-soft-foreground">›</span>
                    <span className="truncate">{label.rest}</span>
                    {firstRun ? null : <ChevronDownIcon className="size-3 shrink-0" aria-hidden="true" />}
                  </button>
                  {destination.target?.paused ? <span className="text-pending-strong">paused</span> : null}
                  {destination.pinned
                    ? <button type="button" className={LINK} onClick={() => { setSayDraft({ pinned: null }); focusInput() }}>Let cezar choose</button>
                    : destination.reason ? <span data-slot="say-reason" className="text-soft-foreground">{destination.reason}</span>
                    : destination.guess ? <span className="text-soft-foreground">best guess</span>
                    : firstRun ? <span className="text-soft-foreground">a workspace for the repository cezar runs in</span> : null}
                  {alternative ? (
                    <span>or <button type="button" className={LINK} onClick={() => { setSayDraft({ pinned: alternative }); focusInput() }}>{sayTargetLabel(alternative).workspace}{alternative.goalTitle ? ` › ${alternative.goalTitle}` : ''}</button></span>
                  ) : null}
                </>
              ) : has && !firstRun ? (
                <span className="text-soft-foreground">Finding where it goes…</span>
              ) : workspaces.length > 0 ? (
                <span className="text-soft-foreground">cezar picks the workspace and goal from what you write. Type <b className="text-muted-foreground">@</b> to choose.</span>
              ) : null}
              {picker ? (
                <SayTargetPicker
                  className="top-full left-4 mt-1"
                  groups={groups}
                  current={destination?.target ?? null}
                  index={picker.index}
                  query={picker.query}
                  filter={picker.via === 'click'}
                  avatarOf={(id) => avatar(byId.get(id), 'size-4')}
                  onIndex={(index) => setPicker({ ...picker, index })}
                  onQuery={(query) => setPicker({ ...picker, query, index: 0 })}
                  onPick={pick}
                />
              ) : null}
            </div>
            {draft.files.length ? (
              <div data-slot="say-files" className="flex flex-wrap gap-1.5 px-4 pb-2.5">
                {draft.files.map((file, index) => (
                  <span key={`${file.name}:${index}`} className="inline-flex h-6 max-w-[260px] items-center gap-1.5 rounded-[7px] border border-border bg-card-2 pr-1 pl-2 text-label">
                    <FileIcon className="size-3 shrink-0" aria-hidden="true" />
                    <span className="truncate">{file.name}</span>
                    {PASTED.test(file.name) ? <button type="button" className={cn(LINK, 'text-meta')} onClick={() => keepAsText(index)}>Keep as text</button> : null}
                    <button type="button" aria-label={`Remove ${file.name}`} onClick={() => removeFile(index)} className="flex size-[18px] items-center justify-center rounded-[5px] text-soft-foreground hover:bg-muted hover:text-foreground">
                      <XIcon className="size-3" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
            {phase === 'queued' ? (
              <div data-slot="say-pending" className="flex items-baseline gap-2.5 px-4 pb-2.5 text-label text-muted-foreground">
                <span role="status">Sending shortly…</span>
                <button type="button" className={LINK} onClick={cancelSend}>Undo</button>
                <span className="text-soft-foreground">esc</span>
              </div>
            ) : null}
            {phase === 'sending' ? <p role="status" className="m-0 px-4 pb-2.5 text-label text-muted-foreground">Sending…</p> : null}
            {asking && !busy ? <SayAskChoices ask={asking} className="px-4 pb-3" onPick={(choice) => queueSend(choice)} /> : null}
            {refused ? <p role="alert" className="m-0 px-4 pb-2.5 text-label">{pausedLine(refused, false)}</p> : null}
            {error ? <p role="alert" className="m-0 px-4 pb-2.5 text-label text-danger">{error}</p> : null}
            {showAddRepo && targetWorkspace ? (
              <p data-slot="say-add-repo" className="m-0 flex flex-wrap items-center gap-x-2 px-4 pb-2.5 text-label text-muted-foreground">
                <span>{connectedRepos === 0 ? `${targetWorkspace.name} has no repos yet.` : 'Adding a repo?'}</span>
                <AddRepoMenu
                  workspace={targetWorkspace}
                  trigger={(
                    <button type="button" className={cn(LINK, 'inline-flex items-center gap-1')} data-slot="say-add-repo-open">
                      <PlusIcon className="size-3" aria-hidden="true" />Add a repo
                    </button>
                  )}
                />
              </p>
            ) : null}
            {optionsOpen ? (
              <SayOptionsRow
                options={options}
                onChange={setOptions}
                workspace={destination?.target ? byId.get(destination.target.workspaceId) : undefined}
              />
            ) : null}
            <div className="flex items-center gap-1.5 border-t border-border py-2 pr-2.5 pl-3">
              <button type="button" aria-label="Attach files" title="Attach files (or paste, or drop)" disabled={busy} onClick={() => filePick.current?.click()} className="flex size-7 items-center justify-center rounded-[7px] text-soft-foreground hover:bg-muted hover:text-foreground">
                <PaperclipIcon className="size-3.5" aria-hidden="true" />
              </button>
              <input ref={filePick} type="file" multiple hidden onChange={(event) => { void addFiles([...(event.target.files ?? [])]); event.target.value = '' }} />
              <button type="button" aria-expanded={optionsOpen} onClick={() => setOptionsOpen((value) => !value)} className="inline-flex h-7 items-center gap-1.5 rounded-[8px] px-2.5 text-label font-medium text-muted-foreground hover:bg-muted">
                Options{custom.length ? <span className="font-normal text-soft-foreground">· {custom.join(' · ')}</span> : null}
              </button>
              <span className="ml-1.5 flex items-center gap-2.5 text-label text-soft-foreground">
                <span><Kbd>↵</Kbd> send</span>
                <span><Kbd>⇧↵</Kbd> new line</span>
              </span>
              <span className="flex-1" />
              <button type="button" aria-label="Send" disabled={!has || busy} onClick={() => queueSend()} className="flex size-[30px] items-center justify-center rounded-[8px] bg-primary text-primary-foreground disabled:cursor-not-allowed disabled:opacity-40">
                <ArrowRightIcon className="size-3.5" aria-hidden="true" />
              </button>
            </div>
        </div>
        <div data-slot="say-below" className="min-h-0 overflow-y-auto empty:hidden">
          {receipt ? (
            <div className="border-t border-border px-4 py-3.5">
              <SayAnswerCard receipt={receipt} onOpen={closeSaySomething} onMoved={(moved) => setReceipt({ ...moved, paused: receipt.paused })} onBack={backToSuggestions}>
                {receipt.paused ? <p className="m-0 text-meta">{pausedLine(receipt.paused, true)}</p> : null}
              </SayAnswerCard>
            </div>
          ) : busy || firstRun ? null : (
            <SaySuggestions
              className="border-t border-border px-2 pt-2.5 pb-2"
              workspace={targetWorkspace}
              exclude={[draft.text, lastSent]}
              onPrefill={prefill}
              onOpen={closeSaySomething}
            />
          )}
        </div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}
