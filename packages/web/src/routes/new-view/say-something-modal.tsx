import { useQueries } from '@tanstack/react-query'
import type { ManagerSummary, ProjectListEntry, ProviderId, SayRouteResponse, SayTarget } from '@open-mercato/cezar-api-client'
import { ArrowRightIcon, CheckIcon, ChevronDownIcon, FileIcon, PaperclipIcon, PlusIcon, XIcon } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react'
import { useLocation, useNavigate } from 'react-router'

import { getGoals, goalQueryKeys } from '@/api/goals'
import { useSetManagerActive } from '@/api/managers'
import { useProjects, useProviderStatus } from '@/api/queries'
import { routeSay } from '@/api/say-route'
import { releaseStaged, sendWithStaged, stageAttachment } from '@/components/composer/attachment-staging'
import { attachedImageBytes, fileToPendingAttachment, screenFiles, type PendingAttachment } from '@/components/composer/composer-attachments'
import { Kbd } from '@/components/kbd'
import { toast } from '@/components/ui/toaster'
import { PROVIDER_LABELS } from '@/lib/provider-auth-alert'
import { cn } from '@/lib/utils'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'

import { useWorkspaces } from './new-view-sidebar'
import { workspaceIdOf } from './paths'
import { deliverFirstSay, deliverSay, NO_SAY_OPTIONS, SayPausedError, withSayOptions, type SayOptions, type SayReceipt } from './say-send'
import { SAY_SOMETHING_LABEL, SAY_SOMETHING_UNDO_MS } from './say-something'
import { clearSayDraft, closeSaySomething, flashSayTarget, getSayDraft, setSayDraft, useSayDraft, useSaySomethingOpen } from './say-something-store'
import { flatSayPicker, sayAtQuery, sayDestination, sayPickerGroups, sayTargetLabel, stripSayAt, type SayPickerEntry } from './say-target'
import { sayPickerKey, SayTargetPicker } from './say-target-picker'
import { resolveWorkspaceProjects, useWorkspaceWorkflows } from './use-workspace-workflows'

const LINK = 'text-muted-foreground underline decoration-foreground/30 underline-offset-2 hover:text-foreground'
const ROUTE_DEBOUNCE_MS = 250
// A long paste becomes a file chip (prototype: 12+ lines or 600+ characters), with "Keep as text".
const LONG_PASTE_LINES = 12
const LONG_PASTE_CHARS = 600
const PASTED = /^pasted\.(log|md)$/

type Picker = { via: 'click' | 'at'; query: string; index: number } | null
type Receipt = SayReceipt & { paused: SayTarget | null }

/** The desktop Say something modal (item-7d3375, prototype Variant A). Mounted by the shell; opens from the sidebar. */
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
    if (firstRun) { setRouted({ target: null, sure: true, alternative: null }); return }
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
  const providers = useProviderStatus().data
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
  const [error, setError] = useState<string>()
  const [refused, setRefused] = useState<SayTarget | null>(null)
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

  const runnerLabel = options.runner ? PROVIDER_LABELS[options.runner] : undefined
  const connected = (providers?.providers ?? []).filter((row) => row.status === 'connected' && row.enabled !== false).map((row) => row.provider)
  const custom = [runnerLabel, options.model.trim(), options.workflow].filter(Boolean)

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
    setError(undefined)
    setRefused(null)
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

  const send = async () => {
    timer.current = null
    setPhase('sending')
    const { text, files, pinned } = getSayDraft()
    let target: SayTarget | null = null
    try {
      target = pinned ?? (firstRun ? null : destination?.target ?? (await routeSay(text.trim(), currentWorkspaceId)).target)
      const to = target
      const delivered = await sendWithStaged(files, (wire) => to
        ? deliverSay(to, withSayOptions(text.trim(), options, runnerLabel), wire)
        : deliverFirstSay(text, wire, projects?.projects ?? [], projects?.bootProject, options))
      releaseStaged(files)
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

  const queueSend = () => {
    if (!has || busy) return
    setError(undefined)
    setRefused(null)
    setPicker(null)
    setPhase('queued')
    timer.current = setTimeout(() => void send(), SAY_SOMETHING_UNDO_MS)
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
      queueSend()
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

  const label = destination ? sayTargetLabel(destination.target) : null
  const alternative = destination?.alternative

  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay data-slot="say-overlay" className="fixed inset-0 z-50 bg-black/55 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
      <DialogPrimitive.Content
        data-slot="say-modal"
        aria-describedby={undefined}
        onEscapeKeyDown={onEscape}
        onPointerDownOutside={(event) => { if (phase === 'queued') { event.preventDefault(); cancelSend() } }}
        onOpenAutoFocus={(event) => { event.preventDefault(); input.current?.focus() }}
        onKeyDown={(event) => { if (receipt && event.key === 'Enter') { event.preventDefault(); openResult() } }}
        onDragOver={(event: DragEvent) => { event.preventDefault(); setDragging(true) }}
        onDragLeave={(event: DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
        onDrop={(event: DragEvent) => { event.preventDefault(); setDragging(false); void addFiles([...event.dataTransfer.files]) }}
        className="fixed top-[13vh] left-1/2 z-50 flex w-[620px] max-w-[calc(100%-40px)] -translate-x-1/2 flex-col rounded-[14px] border border-border bg-card text-foreground shadow-modal outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[.98]"
      >
        {dragging ? (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-[14px] border-2 border-dashed border-violet bg-card/90 font-medium">Drop files to attach</div>
        ) : null}
        {header}
        {receipt ? (
          <div data-slot="say-done" className="flex flex-col gap-2.5 px-4 py-3.5 text-ui">
            <div className="flex flex-wrap items-baseline gap-2.5">
              <span className="flex size-[18px] shrink-0 translate-y-[3px] items-center justify-center rounded-full bg-success/20 text-success"><CheckIcon className="size-[11px]" aria-hidden="true" /></span>
              <span role="status" className="min-w-0 flex-1 wrap-anywhere">{receipt.text}</span>
              <button type="button" className={LINK} onClick={openResult}>Open</button>
              <Kbd>↵</Kbd>
            </div>
            {receipt.paused ? <p className="m-0 text-meta">{pausedLine(receipt.paused, true)}</p> : null}
            <div className="flex items-center gap-1.5 text-meta text-soft-foreground">
              <button type="button" className={LINK} onClick={() => { setReceipt(null); focusInput() }}>{SAY_SOMETHING_LABEL} else</button>
              <span>·</span>
              <span>esc to close</span>
            </div>
          </div>
        ) : (
          <>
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
              className="block max-h-[260px] min-h-24 w-full resize-none [field-sizing:content] bg-transparent px-4 pt-3 pb-2 text-[15px] leading-normal outline-none placeholder:text-soft-foreground"
            />
            <div data-slot="say-route" className="relative flex flex-wrap items-center gap-x-2 gap-y-1.5 px-4 pt-0.5 pb-2.5 text-[12.5px] text-muted-foreground">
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
                    {PASTED.test(file.name) ? <button type="button" className={cn(LINK, 'text-[11px]')} onClick={() => keepAsText(index)}>Keep as text</button> : null}
                    <button type="button" aria-label={`Remove ${file.name}`} onClick={() => removeFile(index)} className="flex size-[18px] items-center justify-center rounded-[5px] text-soft-foreground hover:bg-muted hover:text-foreground">
                      <XIcon className="size-3" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
            {phase === 'queued' ? (
              <div data-slot="say-pending" className="flex items-baseline gap-2.5 px-4 pb-2.5 text-[12.5px] text-muted-foreground">
                <span role="status">Sending shortly…</span>
                <button type="button" className={LINK} onClick={cancelSend}>Undo</button>
                <span className="text-soft-foreground">esc</span>
              </div>
            ) : null}
            {phase === 'sending' ? <p role="status" className="m-0 px-4 pb-2.5 text-[12.5px] text-muted-foreground">Sending…</p> : null}
            {refused ? <p role="alert" className="m-0 px-4 pb-2.5 text-[12.5px]">{pausedLine(refused, false)}</p> : null}
            {error ? <p role="alert" className="m-0 px-4 pb-2.5 text-[12.5px] text-danger">{error}</p> : null}
            {optionsOpen ? (
              <SayOptionsRow
                options={options}
                onChange={setOptions}
                runners={connected}
                workspace={destination?.target ? byId.get(destination.target.workspaceId) : undefined}
                projects={projects?.projects ?? []}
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
              <span className="ml-1.5 flex items-center gap-2.5 text-[11.5px] text-soft-foreground">
                <span><Kbd>↵</Kbd> send</span>
                <span><Kbd>⇧↵</Kbd> new line</span>
              </span>
              <span className="flex-1" />
              <button type="button" aria-label="Send" disabled={!has || busy} onClick={queueSend} className="flex size-[30px] items-center justify-center rounded-[8px] bg-primary text-primary-foreground disabled:cursor-not-allowed disabled:opacity-40">
                <ArrowRightIcon className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          </>
        )}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}

/** Loads the target workspace's workflows only while the row is open. */
function SayOptionsRow({ options, onChange, runners, workspace, projects }: {
  options: SayOptions
  onChange: (options: SayOptions) => void
  runners: readonly ProviderId[]
  workspace: ManagerSummary | undefined
  projects: readonly ProjectListEntry[]
}) {
  const scoped = useMemo(() => (workspace ? resolveWorkspaceProjects(workspace, projects) : projects.filter((project) => project.status === 'ok')), [workspace, projects])
  const { allItems } = useWorkspaceWorkflows(scoped)
  const names = [...new Set(allItems.map((item) => item.workflow.name))]
  const select = 'h-[26px] rounded-[8px] border border-border bg-card px-1.5 text-label'
  return (
    <div data-slot="say-options" className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 border-t border-border px-4 py-2.5 text-label text-muted-foreground">
      <span className="w-full text-soft-foreground">For tasks and new goals this starts. They reset next time.</span>
      <label className="flex items-center gap-1.5">Runner
        <select value={options.runner} onChange={(event) => onChange({ ...options, runner: event.target.value as ProviderId | '' })} className={select}>
          <option value="">Workspace default</option>
          {runners.map((provider) => <option key={provider} value={provider}>{PROVIDER_LABELS[provider] ?? provider}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-1.5">Model
        <input value={options.model} onChange={(event) => onChange({ ...options, model: event.target.value })} placeholder="Default" className="h-[26px] w-28 rounded-[8px] border border-border bg-card px-1.5 text-label outline-none placeholder:text-soft-foreground" />
      </label>
      <label className="flex items-center gap-1.5">Workflow
        <select value={options.workflow} onChange={(event) => onChange({ ...options, workflow: event.target.value })} className={select}>
          <option value="">Workspace default</option>
          {names.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
    </div>
  )
}
