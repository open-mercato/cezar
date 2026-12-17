import {
  GitCompareArrowsIcon,
  GlobeIcon,
  ImagesIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  NotebookPenIcon,
  TerminalIcon,
  XIcon,
} from 'lucide-react'
import { lazy, Suspense, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'

import { useHealth, useRunArtifacts } from '@/api/queries'
import type { ApiRun } from '@open-mercato/cezar-api-client'
import { CenteredState } from '@/components/centered-state'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useActiveProjectId } from '@/lib/project-router'
import { publishTaskWorkspace, takeQueuedFileOpen, withdrawTaskWorkspace, type TaskWorkspaceBridge } from '@/lib/task-workspace-bridge'
import { compactTokens } from '@/lib/format'
import { isEditableTarget } from '@/lib/use-command-shortcut'
import { DiffStatLabel } from '@/components/diff-stat'
import { BranchChip } from '@/routes/task-git/diff-controls'
import { GitToolbarSwitchContext } from '@/routes/task-git/git-toolbar'
import { cn } from '@/lib/utils'
import { TOOL_BAND } from '../layout-bands'
import { rememberViewState } from '@/lib/view-memory'
import { ChangesView } from '@/routes/task-git/task-changes'
import { CommitsView } from '@/routes/task-git/task-commits'
import { FilesView } from '@/routes/task-git/task-files'
import { BrowserView } from '@/routes/task-preview/browser-view'
import { DesignNotePopup, DesignNotesTray } from '@/routes/task-preview/design-note-popup'
import { useDesignNotes } from '@/routes/task-preview/design-notes'
import { RunAppPanel } from '@/routes/task-preview/run-app'
import { latestOpenAskCard, revealAskCard } from '@/routes/task-thread/ask-card'
import { ThreadChatStyleContext } from '@/routes/task-thread/chat-style'
import { RunHeader } from '@/routes/task-thread/run-header'
import { RunHeaderChromeContext, useRunHeaderChrome } from '@/routes/task-thread/run-header-chrome'
import { NotesBody } from '@/routes/task-thread/task-notes'
import { readDrawerState, writeDrawerState, type DrawerState } from '@/routes/task-workspace/drawer-state'
import { emptyBrowserState, type BrowserState, type ViewId } from '@/routes/task-workspace/layout-state'
import { ConversationColumn, TaskWorkspaceRoute } from '@/routes/task-workspace/task-workspace'
import { taskTerminalScope } from '@/routes/task-workspace/terminal-scope'

import { useNewViewPhone } from '../new-view-shell'
import { BranchModeContext } from './branch-mode'
import { TerminalStatusBar } from './branch-terminal'
import { useTaskApp, WorkCards } from './work-cards'

const TerminalDrawer = lazy(() =>
  import('@/routes/task-workspace/terminal-drawer').then((m) => ({ default: m.TerminalDrawer })),
)
const AssetsView = lazy(() => import('@/routes/task-assets/assets-view').then((m) => ({ default: m.AssetsView })))

/** What can open beside the chat. Changes, Commits and Files share one pane behind a switch. */
export type TaskPane = 'changes' | 'commits' | 'files' | 'app' | 'assets' | 'notes'

const GIT_PANES = ['changes', 'commits', 'files'] as const
const isGitPane = (pane: TaskPane | null): pane is (typeof GIT_PANES)[number] =>
  pane === 'changes' || pane === 'commits' || pane === 'files'

/** A workspace deep link (`/changes`, `/preview`, …) → the pane it opens; null = the chat alone. */
export function paneOfView(view: ViewId | undefined): TaskPane | null {
  switch (view) {
    case 'changes':
    case 'commits':
    case 'files':
    case 'assets':
      return view
    case 'browser':
      return 'app'
    default:
      return null
  }
}

const VIEW_OF_PANE: Record<TaskPane, ViewId> = {
  changes: 'changes',
  commits: 'commits',
  files: 'files',
  app: 'browser',
  assets: 'assets',
  notes: 'session',
}

const EMPTY_TABS = <></>

/** The new view's task page: `TaskWorkspaceRoute` (its loading, errors and read receipt) with the
 *  chat-first arrangement instead of the layout strip. */
export function ChatFirstTaskRoute({ view }: { view?: ViewId }) {
  return <TaskWorkspaceRoute {...(view ? { view } : {})} arrangement={ChatFirstTask} />
}

/**
 * The chat-first task (spec 2026-12-11-chat-first-task-view § 2): no tab row; the chat always in
 * the middle; work cards on the right, each opening its view as a pane beside the chat, which then
 * folds the cards into an icon rail; the terminal as a bottom strip. The views are the workspace's
 * own components, arranged differently.
 */
export function ChatFirstTask({
  run,
  deepLinkView,
  onMarkedUnread,
}: {
  run: ApiRun
  deepLinkView?: ViewId
  onMarkedUnread: (runId: string) => void
}) {
  const phone = useNewViewPhone()
  const projectId = useActiveProjectId()
  const terminalAllowed = useHealth().data?.capabilities?.terminal === true
  const app = useTaskApp(run)

  const branch = useContext(BranchModeContext)
  // A desktop branch opens on its task chat, or on the tool it was left with (item-79b9d1).
  // A phone branch, which has no strip of its own, still opens on Changes.
  const deskBranch = Boolean(branch) && !phone
  const initialPane = (view: ViewId | undefined) => paneOfView(view) ?? (deskBranch ? readBranchPane(run.id) : branch && phone ? 'changes' : null)
  const [pane, setPaneState] = useState<TaskPane | null>(() => initialPane(deepLinkView))
  const setPane = useCallback((next: TaskPane | null | ((current: TaskPane | null) => TaskPane | null)) => {
    setPaneState((current) => {
      const value = typeof next === 'function' ? next(current) : next
      return value === null && branch && phone ? current : value
    })
  }, [branch, phone])
  // A deep link that changes under the mounted page (the URL moved to /changes) opens its pane.
  const linked = useRef(deepLinkView)
  if (linked.current !== deepLinkView) {
    linked.current = deepLinkView
    const next = initialPane(deepLinkView)
    if (next !== pane) setPaneState(next)
  }
  useEffect(() => {
    if (deskBranch) writeBranchPane(run.id, pane)
  }, [deskBranch, pane, run.id])
  const closePane = useCallback(() => (branch ? branch.onClose() : setPane(null)), [branch, setPane])

  const [browser, setBrowser] = useState<BrowserState>(() => emptyBrowserState())
  const openApp = useCallback((url?: string) => {
    if (url) setBrowser((current) => (current.tabs.includes(url) ? { ...current, active: current.tabs.indexOf(url) } : { tabs: [url], active: 0 }))
    setPane('app')
  }, [])

  // The terminal strip: the workspace's drawer state, per task.
  const [drawer, setDrawer] = useState<DrawerState>(() => readDrawerState(run.id, { restoreOpen: deskBranch }))
  const updateDrawer = useCallback(
    (patch: Partial<DrawerState>) => {
      setDrawer((current) => {
        const next = { ...current, ...patch }
        writeDrawerState(run.id, next)
        return next
      })
    },
    [run.id],
  )
  const toggleTerminal = useCallback(() => updateDrawer({ open: !drawer.open }), [drawer.open, updateDrawer])
  // A desktop branch's terminal is its own toggle, docked under whatever tool is open (item-7bc3d4):
  // Ctrl+` shows or hides it, and a /terminal link opens it.
  const branchTerminal = deskBranch && terminalAllowed
  useEffect(() => {
    if (!branchTerminal) return
    const onKey = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.shiftKey || event.metaKey || event.altKey || event.code !== 'Backquote' || event.repeat) return
      event.preventDefault()
      toggleTerminal()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [branchTerminal, toggleTerminal])
  useEffect(() => {
    if (branchTerminal && deepLinkView === 'terminal') updateDrawer({ open: true })
  }, [branchTerminal, deepLinkView, updateDrawer])

  // A file named in the chat (or picked in the palette) opens in Files, at that file.
  const [filesEpoch, setFilesEpoch] = useState(0)
  const filesKey = `${run.id}:chat-first:files`
  const openFile = useCallback(
    (path: string) => {
      rememberViewState(filesKey, path)
      setFilesEpoch((epoch) => epoch + 1)
      setPane('files')
    },
    [filesKey],
  )
  const openReference = useCallback(
    (reference: { view: 'files' | 'commits'; value: string }) => {
      if (reference.view === 'files') return openFile(reference.value)
      rememberViewState(`${run.id}:chat-first:commits`, reference.value)
      setPane('commits')
    },
    [openFile, run.id],
  )
  useEffect(() => {
    const path = takeQueuedFileOpen(run.id)
    if (path) openFile(path)
  }, [openFile, run.id])

  // Esc closes the pane — never while typing, or while a dialog or menu has the keyboard.
  useEffect(() => {
    if (!pane) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isEditableTarget(event.target)) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return
      closePane()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pane, closePane])

  // The ⌘P palette's and the header's handle on this page (as the workspace publishes its own).
  const chatRef = useRef<HTMLDivElement>(null)
  const markedUnread = useCallback(() => onMarkedUnread(run.id), [onMarkedUnread, run.id])
  useEffect(() => {
    const composer = () => chatRef.current?.querySelector<HTMLElement>('[data-slot="composer"] textarea, [data-slot="composer-input"]') ?? null
    const openView = (view: ViewId) => {
      if (view === 'terminal') return updateDrawer({ open: true })
      setPane(view === 'browser' ? 'app' : paneOfView(view))
    }
    const bridge: TaskWorkspaceBridge = {
      runId: run.id,
      views: ['session', 'changes', 'commits', 'files', 'browser', 'assets', ...(terminalAllowed ? (['terminal'] as const) : [])],
      activeView: pane ? VIEW_OF_PANE[pane] : 'session',
      openView,
      openViewBeside: openView,
      layouts: [],
      selectLayout: () => {},
      maximized: false,
      toggleMaximized: () => {},
      splitView: null,
      terminal: {
        allowed: terminalAllowed,
        open: drawer.open,
        inColumn: false,
        toggle: toggleTerminal,
        openInColumn: () => updateDrawer({ open: true }),
      },
      get focusComposer() {
        return composer() ? () => composer()?.focus() : null
      },
      get focusQuestion() {
        const card = chatRef.current ? latestOpenAskCard(chatRef.current) : null
        return card ? () => revealAskCard(card) : null
      },
      openFile,
      markedUnread,
    }
    publishTaskWorkspace(bridge)
    return () => withdrawTaskWorkspace(bridge)
  })

  const designNotes = useDesignNotes(run)
  const { addDraft, discard: discardNote, note: noteFor, marks: designMarks } = designNotes
  const escapeNote = useCallback(
    (mark: string) => {
      const note = noteFor(mark)
      if (note?.phase === 'draft' && !note.added) discardNote(mark)
    },
    [discardNote, noteFor],
  )

  const paneView = (open: TaskPane): ReactNode => {
    switch (open) {
      case 'changes':
        return <ChangesView key={run.id} run={run} embedded stateKey={`${run.id}:chat-first:changes`} />
      case 'commits':
        return <CommitsView run={run} embedded stateKey={`${run.id}:chat-first:commits`} />
      case 'files':
        return <FilesView key={filesEpoch} run={run} embedded stateKey={filesKey} />
      case 'assets':
        return (
          <Suspense fallback={<PaneLoading title="Loading assets…" />}>
            <AssetsView runId={run.id} run={run} routed={false} />
          </Suspense>
        )
      case 'notes':
        return (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 md:px-6">
            <NotesBody runId={run.id} />
          </div>
        )
      case 'app':
        return (
          <BrowserView
            runId={run.id}
            state={browser}
            onChange={setBrowser}
            onPickElement={addDraft}
            designMarks={designMarks}
            onDesignEscape={escapeNote}
            designTray={designNotes.ready > 0 || designNotes.sending ? <DesignNotesTray notes={designNotes} /> : null}
            renderEmpty={
              terminalAllowed
                ? (open) => (
                    <RunAppPanel
                      runId={run.id}
                      projectId={projectId}
                      onOpen={open}
                      setup={run.worktreeLifecycle}
                      onShowTerminal={() => updateDrawer({ open: true })}
                    />
                  )
                : undefined
            }
            renderDesignNote={({ mark, close }) => {
              const note = noteFor(mark)
              return note ? <DesignNotePopup note={note} notes={designNotes} onClose={close} /> : null
            }}
          />
        )
    }
  }

  const parentChrome = useRunHeaderChrome()
  const gitTabs = pane && isGitPane(pane) ? (
    <Tabs value={pane} onValueChange={(value) => setPane(value as TaskPane)}>
      {/* A branch's switch sits in the branch chip's row, at its height (item-879fef). */}
      <TabsList data-slot="git-pane-switch" className={branch ? 'h-6 p-0.5' : 'h-7'}>
        <TabsTrigger value="changes" className={branch ? 'px-2 py-0 text-label' : undefined}>Diff</TabsTrigger>
        <TabsTrigger value="commits" className={branch ? 'px-2 py-0 text-label' : undefined}>Commits</TabsTrigger>
        <TabsTrigger value="files" className={branch ? 'px-2 py-0 text-label' : undefined}>Files</TabsTrigger>
      </TabsList>
    </Tabs>
  ) : null
  const closeButton = (
    <IconTooltip label={branch ? 'Close the branch (Esc)' : 'Close (Esc)'}>
      <Button type="button" variant="ghost" size="icon-sm" aria-label={branch ? 'Close the branch' : 'Close'} data-action="close-pane" onClick={closePane}>
        <XIcon aria-hidden="true" />
      </Button>
    </IconTooltip>
  )
  // The goal view's open branch (item-879fef): its tools lead the one strip under the goal's header.
  const branchTools = pane || deskBranch ? (
    <>
      {deskBranch ? (
        // The task chat is the branch's first view: the pane always has one selected (item-79b9d1).
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-pressed={!pane}
          data-action="branch-chat"
          onClick={() => setPane(null)}
          className={cn('h-8 shrink-0 gap-1.5 px-2 text-label text-muted-foreground', !pane && 'bg-muted text-foreground')}
        >
          <MessageSquareIcon aria-hidden="true" />
          Chat
        </Button>
      ) : null}
      <IconRail
        run={run}
        pane={pane}
        appRunning={app.running}
        terminal={terminalAllowed && !deskBranch ? { open: drawer.open, toggle: toggleTerminal } : null}
        onOpen={setPane}
        inline
      />
    </>
  ) : null
  // Outside the tool group, at the strip's right end, before Close (item-7bc3d4).
  const terminalToggle = branchTerminal ? (
    <IconTooltip label={drawer.open ? 'Hide the terminal (Ctrl+`)' : 'Show the terminal (Ctrl+`)'}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-pressed={drawer.open}
        data-action="branch-terminal"
        onClick={toggleTerminal}
        className={cn('h-8 gap-1.5 px-2 text-label text-muted-foreground', drawer.open && 'bg-muted text-foreground')}
      >
        <TerminalIcon aria-hidden="true" />
        Terminal
      </Button>
    </IconTooltip>
  ) : null
  const changesCard = () => setPane((current) => (isGitPane(current) ? current : 'changes'))
  // Handoff notes are for picking a task back up, not for working in it: the ⋯ menu, not the rail.
  const header = (strip?: { start?: ReactNode; lead?: ReactNode; end?: ReactNode }) => (
      <RunHeaderChromeContext.Provider
        value={{
          ...parentChrome,
          menu: (
            <>
              {parentChrome?.menu}
              <DropdownMenuItem data-command="handoff-notes" onSelect={() => setPane('notes')}>
                <NotebookPenIcon aria-hidden="true" />
                Handoff notes
              </DropdownMenuItem>
            </>
          ),
        }}
      >
        <RunHeader run={run} tab={isGitPane(pane) ? 'changes' : 'session'} onMarkedUnread={markedUnread} tabs={EMPTY_TABS} wide simple {...(strip ? { strip } : {})} />
      </RunHeaderChromeContext.Provider>
  )

  return (
    <div data-route="task-workspace" data-arrangement="chat-first" data-run-id={run.id} className="flex h-full min-h-0 min-w-0 flex-col">
      {branch ? null : header()}
      {phone && !pane ? (
        // A phone has no room for a panel: its cards ride on one scrolling row above the chat.
        <WorkCards run={run} app={app} onOpenChanges={changesCard} onOpenApp={openApp} className="shrink-0 flex-row overflow-x-auto border-b border-border p-2 [&>*]:min-w-[220px]" />
      ) : null}
      <div data-slot="chat-first-stage" className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {branch ? null : <div
          ref={chatRef}
          data-slot="chat-first-chat"
          className={cn(
            'flex min-h-0 min-w-0 flex-col',
            pane ? 'w-[clamp(300px,34%,520px)] shrink-0 border-r border-border max-md:hidden' : 'flex-1',
          )}
        >
          {/* The scroller a workspace column gives its view (`workspace-columns.tsx`): the chat's
              composer docks to it. */}
          <div className="relative flex min-h-0 min-w-0 flex-1">
            {/* pr-16 keeps the chat clear of the views card; the scrollbar stays at the right edge. */}
            <div data-slot="main" className={cn('min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain', !phone && 'pr-16')}>
              {/* The goal and workspace chats' column, bubbles and composer width. */}
              <ThreadChatStyleContext.Provider value={true}>
                <ConversationColumn run={run} onMarkedUnread={onMarkedUnread} onOpenReference={openReference} />
              </ThreadChatStyleContext.Provider>
            </div>
            {phone ? null : (
              // The views' card floats at the chat's top-right, left of the scrollbar, in the space the
              // scroller's padding keeps free: never over the chat or an open pane (task-view-compact).
              <div data-slot="task-rail-gutter" className="absolute top-3 right-[19px] z-20">
                <IconRail
                  run={run}
                  pane={pane}
                  appRunning={app.running}
                  terminal={terminalAllowed ? { open: drawer.open, toggle: toggleTerminal } : null}
                  onOpen={(next) => setPane((current) => (current === next || (next === 'changes' && isGitPane(current)) ? null : next))}
                />
              </div>
            )}
          </div>
        </div>}
        {pane || deskBranch ? (
          <section data-slot="task-pane" data-pane={pane ?? 'none'} aria-label={pane ? paneTitle(pane) : 'Branch tools'} className="flex min-h-0 min-w-0 flex-1 flex-col">
            {branch ? (
              <>
                {header({ start: branchTools, lead: terminalToggle, end: <>{branch.menu}{closeButton}</> })}
                {/* Diff / Commits / Files ride the branch chip's row: the Diff toolbar's own; Commits and
                    Files, which have none, get one row of the same shape (item-879fef). */}
                {gitTabs && pane !== 'changes' ? (
                  <div data-slot="branch-git-tabs" className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-border px-4 py-2 md:px-6">
                    {run.branch ? <BranchChip branch={run.branch} /> : null}
                    {run.diffStat ? <DiffStatLabel stat={run.diffStat} /> : null}
                    {gitTabs}
                  </div>
                ) : null}
              </>
            ) : pane ? (
              <div data-slot="task-pane-bar" className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
                <span className="text-label font-semibold">{isGitPane(pane) ? 'Changes' : paneTitle(pane)}</span>
                {gitTabs}
                <span className="flex-1" />
                {closeButton}
              </div>
            ) : null}
            {pane ? (
              <GitToolbarSwitchContext.Provider value={branch && pane === 'changes' ? gitTabs : null}>
                <div data-slot="main" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain">{paneView(pane)}</div>
              </GitToolbarSwitchContext.Provider>
            ) : (
              <div ref={chatRef} data-slot="branch-chat" className="flex min-h-0 min-w-0 flex-1 flex-col">
                <div className="relative flex min-h-0 min-w-0 flex-1">
                  <div data-slot="main" className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
                    <ThreadChatStyleContext.Provider value={true}>
                      <ConversationColumn run={run} onMarkedUnread={onMarkedUnread} onOpenReference={openReference} />
                    </ThreadChatStyleContext.Provider>
                  </div>
                </div>
              </div>
            )}
            {branchTerminal ? (
              drawer.open ? (
                // Docked under the chat or the tool, full width and resizable.
                <div data-slot="branch-terminal" className="flex min-h-0 shrink-0 flex-col">
                  <Suspense fallback={null}>
                    <TerminalDrawer
                      scope={taskTerminalScope(run.id)}
                      height={drawer.height}
                      onHeightChange={(height) => updateDrawer({ height })}
                      onClose={() => updateDrawer({ open: false })}
                      onOpenInBrowser={(url) => {
                        openApp(url)
                        return true
                      }}
                    />
                  </Suspense>
                </div>
              ) : (
                <TerminalStatusBar projectId={projectId} runId={run.id} onOpen={() => updateDrawer({ open: true })} />
              )
            ) : null}
          </section>
        ) : null}
      </div>
      {terminalAllowed && !deskBranch ? (
        drawer.open ? (
          <Suspense fallback={null}>
            <TerminalDrawer
              scope={taskTerminalScope(run.id)}
              height={drawer.height}
              onHeightChange={(height) => updateDrawer({ height })}
              onClose={() => updateDrawer({ open: false })}
              onOpenInBrowser={(url) => {
                openApp(url)
                return true
              }}
            />
          </Suspense>
        ) : phone ? (
          // Desktop opens the terminal from the rail; a phone has no rail, so it keeps the strip.
          <button
            type="button"
            data-slot="terminal-strip"
            aria-expanded={false}
            onClick={() => updateDrawer({ open: true })}
            className="flex h-8 shrink-0 items-center gap-2 border-t border-border px-4 text-meta text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <TerminalIcon aria-hidden="true" className="size-3.5" />
            Terminal
            {app.running ? (
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
                app running
              </span>
            ) : null}
          </button>
        ) : null
      ) : null}
    </div>
  )
}

function paneTitle(pane: TaskPane): string {
  switch (pane) {
    case 'changes':
      return 'Changes'
    case 'commits':
      return 'Commits'
    case 'files':
      return 'Files'
    case 'app':
      return 'App'
    case 'assets':
      return 'Assets'
    case 'notes':
      return 'Notes'
  }
}

/** The task's views as one icon rail beside the chat; the open one is marked, badges say what
 *  is there (diff size, a running app, how many assets). */
function IconRail({
  run,
  pane,
  appRunning,
  terminal,
  onOpen,
  inline = false,
}: {
  run: ApiRun
  pane: TaskPane | null
  appRunning: boolean
  terminal: { open: boolean; toggle: () => void } | null
  onOpen: (pane: TaskPane) => void
  /** A branch's pane bar: the tools in a row, no floating card. */
  inline?: boolean
}) {
  const assets = useRunArtifacts(run.id).data?.artifacts.length ?? 0
  const stat = run.diffStat
  const changed = stat ? stat.adds + stat.dels > 0 : false
  const item = (target: TaskPane, label: string, icon: ReactNode, badge?: ReactNode, tip?: string) => {
    const active = target === 'changes' ? isGitPane(pane) : pane === target
    // A branch's strip names each tool and drops the counts; its diff size sits beside them (item-879fef).
    if (inline) {
      return (
        <Button
          key={target}
          type="button"
          variant="ghost"
          size="sm"
          aria-pressed={active}
          data-rail={target}
          title={tip ?? label}
          onClick={() => onOpen(target)}
          className={cn('relative h-8 gap-1.5 px-2 text-label text-muted-foreground', active && 'bg-muted text-foreground')}
        >
          {icon}
          {label}
          {target === 'app' ? badge : null}
        </Button>
      )
    }
    return (
      <IconTooltip key={target} label={tip ?? label} side={inline ? 'bottom' : 'left'}>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-pressed={active}
          data-rail={target}
          onClick={() => onOpen(target)}
          className={cn('relative text-muted-foreground', active && 'bg-muted text-foreground')}
        >
          {icon}
          {badge}
        </Button>
      </IconTooltip>
    )
  }
  const count = (text: string, tone?: string) => (
    <span data-slot="rail-badge" className={cn('pointer-events-none absolute -top-1.5 -right-2 rounded-full border border-border bg-card px-1 text-[9px] leading-[14px] tabular-nums', tone ?? 'text-muted-foreground')}>
      {text}
    </span>
  )
  return (
    <nav
      data-slot="task-rail"
      data-floating={inline ? undefined : ''}
      aria-label="Task views"
      className={inline ? 'flex items-center gap-1 border-r border-border pr-2' : 'flex flex-col items-center gap-1.5 rounded-lg border border-border bg-popover p-1 shadow-md'}
    >
      {item(
        'changes',
        'Changes',
        <GitCompareArrowsIcon aria-hidden="true" />,
        changed && stat ? count(`+${compactTokens(stat.adds)}`, 'text-success') : undefined,
        stat ? `Changes · +${stat.adds} −${stat.dels} in ${stat.files} ${stat.files === 1 ? 'file' : 'files'}` : 'Changes',
      )}
      {run.worktreePath
        ? item(
            'app',
            'App',
            <GlobeIcon aria-hidden="true" />,
            appRunning ? <span data-slot="rail-live" aria-hidden="true" className="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-success" /> : undefined,
            appRunning ? 'App · running — preview and Design mode' : 'App · run it, then preview and Design mode',
          )
        : null}
      {item('assets', 'Assets', <ImagesIcon aria-hidden="true" />, assets > 0 ? count(String(assets)) : undefined)}
      {terminal && inline ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-pressed={terminal.open}
          data-rail="terminal"
          onClick={terminal.toggle}
          className={cn('h-8 gap-1.5 px-2 text-label text-muted-foreground', terminal.open && 'bg-muted text-foreground')}
        >
          <TerminalIcon aria-hidden="true" />
          Terminal
        </Button>
      ) : terminal ? (
        <IconTooltip label="Terminal" side={inline ? 'bottom' : 'left'}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Terminal"
            aria-pressed={terminal.open}
            data-rail="terminal"
            onClick={terminal.toggle}
            className={cn('text-muted-foreground', terminal.open && 'bg-muted text-foreground')}
          >
            <TerminalIcon aria-hidden="true" />
          </Button>
        </IconTooltip>
      ) : null}
    </nav>
  )
}

/** A desktop branch with no tool picked yet (item-6ee25b): the strip above names them. */
function PaneLoading({ title }: { title: string }) {
  return <CenteredState icon={<LoaderCircleIcon className="motion-safe:animate-spin" />} tone="neutral" heading="h2" title={title} />
}

/** Which view a desktop branch was left on, per task, across visits (item-79b9d1). Notes are a
 *  detour from the ⋯ menu, so leaving on them reopens the chat. */
const branchPaneKey = (runId: string) => `cez-branch-pane:${runId}`
const REMEMBERED_PANES: readonly TaskPane[] = ['changes', 'commits', 'files', 'app', 'assets']

function readBranchPane(runId: string): TaskPane | null {
  try {
    const value = localStorage.getItem(branchPaneKey(runId))
    return REMEMBERED_PANES.find((pane) => pane === value) ?? null
  } catch {
    return null
  }
}

function writeBranchPane(runId: string, pane: TaskPane | null) {
  try {
    if (pane && REMEMBERED_PANES.includes(pane)) localStorage.setItem(branchPaneKey(runId), pane)
    else localStorage.removeItem(branchPaneKey(runId))
  } catch {
    // Private mode or a full quota: the branch opens on its chat next time.
  }
}
