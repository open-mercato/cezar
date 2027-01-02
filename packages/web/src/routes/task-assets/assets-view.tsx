import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FileIcon,
  HistoryIcon,
  LayersIcon,
  LoaderCircleIcon,
  MessageSquarePlusIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  RotateCwIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { useParams } from 'react-router'

import { runArtifactRawUrl } from '@/api/client'
import { useRunArtifacts, useRunArtifactText } from '@/api/queries'
import type { ApiRun, RunArtifact, RunArtifactVersion } from '@open-mercato/cezar-api-client'
import { CenteredState } from '@/components/centered-state'
import { CommentCount } from '@/components/comment-count'
import { useResolvedTheme } from '@/components/theme-provider'
import { Button } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { toast } from '@/components/ui/toaster'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { writeClipboard } from '@/lib/clipboard'
import { useEnterInsertsNewline } from '@/lib/enter-key'
import { shortAge } from '@/lib/format'
import { useNavigate } from '@/lib/project-router'
import { holdSidebarRail } from '@/lib/sidebar-rail'
import { cn } from '@/lib/utils'

import { CodeLines } from '../task-git/file-preview'
import { Markdown } from '../task-thread/markdown'
import { useDiffComments } from '../task-thread/diff-comments'
import {
  ARTIFACT_IFRAME_SANDBOX,
  artifactLabel,
  byNewest,
  KIND_LABELS,
  pickArtifact,
  readViewFocus,
  writeViewFocus,
} from './assets-model'
import { useArtifactBridge, type ArtifactReference } from './artifact-bridge'
import { AssetsAskComposer } from './ask-composer'
import { holdStepReport } from './pending-steps'
import { AssetCommentsLayer, withPicker } from './asset-comments'

export const ASSETS_EMPTY_TITLE = 'No assets yet'
export const ASSETS_EMPTY_SUBTITLE =
  "Agents publish pages here when they write to the run's artifacts folder."

/**
 * The task's Assets view (spec 2026-10-22-html-artifacts-and-impact § UI/UX, R2): ONE toolbar row —
 * the asset switcher, Focus, Copy (text assets), Open, Download, Reload — and the asset at full width below it.
 *
 * `routed`: the view fills its layout on its own (the Assets tab), so the selection lives in the
 * URL (`tasks/:id/assets/:name`). In a split layout it stays local — navigating there would swap
 * the user's arrangement for the Assets tab.
 */
export function AssetsView({ runId, routed, run }: { runId: string; routed: boolean; run?: ApiRun }) {
  const listing = useRunArtifacts(runId)
  const params = useParams<{ name?: string }>()
  const navigate = useNavigate()
  const [localName, setLocalName] = useState<string | undefined>(undefined)
  const wanted = routed ? params.name : localName
  const artifacts = listing.data?.artifacts ?? []
  const current = pickArtifact(artifacts, wanted)

  const select = useCallback(
    (name: string) => {
      if (routed) navigate(`/tasks/${runId}/assets/${encodeURIComponent(name)}`, { replace: true })
      else setLocalName(name)
    },
    [navigate, routed, runId],
  )

  const [focus, setFocus] = useFocus()
  const [reloads, setReloads] = useState(0)

  // An older kept revision of the open file (R4), or undefined for the current one. Belongs to the
  // file it was picked on: switching asset returns to current.
  const [picked, setPicked] = useState<{ name: string; version: number } | undefined>(undefined)
  const versions = current?.kind === 'html' ? versionsOf(listing.data?.versions, current.name) : []
  const newest = versions.at(-1)?.version
  const viewing =
    picked && current && picked.name === current.name && picked.version !== newest && versions.some((v) => v.version === picked.version)
      ? picked.version
      : undefined

  // The Ask bridge (R4): a reference from THIS frame becomes a chip and a step update a held row,
  // nothing more. A kept old revision reports no steps: its plan is not the current one.
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const [reference, setReference] = useState<ArtifactReference | null>(null)
  useArtifactBridge(frameRef, {
    onReference: setReference,
    onStep: (report) => {
      if (run && current && viewing === undefined) holdStepReport(runId, current.name, report)
    },
  })

  // Comment mode (HTML only, current version only): the run's review comments, pinned to elements.
  const comments = useDiffComments(run ? runId : '')
  const commentable = run !== undefined && current?.kind === 'html' && viewing === undefined
  const [commenting, setCommenting] = useState<{ name: string } | null>(null)
  const commentMode = commentable && commenting?.name === current?.name
  // Touch-primary (a phone): no Esc key and no click, so the hint says tap and offers a Done.
  const touch = useEnterInsertsNewline()
  const setCommentMode = useCallback(
    (on: boolean) => setCommenting(on && current ? { name: current.name } : null),
    [current],
  )
  const countsByAsset = new Map<string, number>()
  for (const comment of comments.assetComments) countsByAsset.set(comment.asset, (countsByAsset.get(comment.asset) ?? 0) + 1)
  const frameKey = current ? `${current.name}@${current.updatedAt}#${reloads}v${viewing ?? ''}` : ''
  const isTextAsset = current?.kind === 'markdown' || current?.kind === 'json'
  const artifactText = useRunArtifactText(
    runId,
    isTextAsset ? current.name : undefined,
    isTextAsset ? current.updatedAt : undefined,
  )

  if (listing.isPending) {
    return (
      <CenteredState
        icon={<LoaderCircleIcon className="motion-safe:animate-spin" />}
        tone="neutral"
        heading="h2"
        title="Loading assets…"
      />
    )
  }
  if (listing.isError) {
    return (
      <CenteredState
        icon={<TriangleAlertIcon />}
        tone="danger"
        heading="h2"
        title="Could not load this task's assets"
        subtitle={listing.error.message}
      />
    )
  }

  return (
    <section data-slot="assets-view" className="flex h-full min-h-0 flex-col bg-background">
      <div
        data-slot="assets-toolbar"
        role="toolbar"
        aria-label="Assets"
        className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border px-2 sm:px-3"
      >
        {current ? (
          <AssetSwitcher artifacts={artifacts} current={current} onSelect={select} counts={countsByAsset} />
        ) : (
          <span className="px-1 text-xs text-muted-foreground">Assets</span>
        )}
        {current?.kind === 'html' ? (
          <IconTooltip label="Runs in a sandbox: no access to cezar, your cookies or the network beyond pinned CDN scripts">
            <span
              data-slot="assets-sandboxed"
              tabIndex={0}
              className="hidden items-center gap-1 rounded-sm border border-border px-1.5 py-px text-meta text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none sm:inline-flex"
            >
              <ShieldCheckIcon aria-hidden="true" className="size-3" />
              sandboxed
            </span>
          </IconTooltip>
        ) : null}
        {current && versions.length > 1 ? (
          <VersionMenu
            versions={versions}
            viewing={viewing}
            onSelect={(version) => setPicked(version === newest ? undefined : { name: current.name, version })}
          />
        ) : null}
        {viewing !== undefined ? (
          <span data-slot="assets-viewing-version" className="inline-flex items-center gap-1.5 text-meta text-muted-foreground">
            Viewing v{viewing}
            <span aria-hidden="true">—</span>
            <button
              type="button"
              data-action="assets-version-current"
              onClick={() => setPicked(undefined)}
              className="font-medium text-foreground underline underline-offset-2"
            >
              back to current
            </button>
          </span>
        ) : null}
        {listing.data.truncated ? (
          <span className="hidden text-meta text-muted-foreground md:inline">
            Showing the newest {listing.data.artifacts.length} files; the folder has more
          </span>
        ) : null}
        {/* One height for the whole row (h-[30px] `sm`); the secondary actions carry their
            names from `sm` up — only Focus, a maximize-like toggle, stays icon-only. */}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {commentable && current ? (
            <IconTooltip label={commentMode ? 'Stop commenting (Esc)' : 'Comment — click an element of the page to leave a comment for the agent'}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-action="assets-comment"
                aria-pressed={commentMode}
                disabled={!comments.ready}
                className={cn('text-muted-foreground max-sm:px-1.5', commentMode && 'bg-muted text-foreground')}
                onClick={() => setCommentMode(!commentMode)}
              >
                <MessageSquarePlusIcon aria-hidden="true" />
                <span className="max-sm:sr-only">Comment</span>
                <CommentCount count={countsByAsset.get(current.name) ?? 0} />
              </Button>
            </IconTooltip>
          ) : null}
          <IconTooltip label={focus ? 'Leave focus — bring the sidebar back' : 'Focus — fold the sidebar to icons while Assets is open'}>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              data-action="assets-focus"
              aria-pressed={focus}
              aria-label={focus ? 'Leave focus' : 'Focus'}
              className={cn('text-muted-foreground max-sm:hidden', focus && 'bg-muted text-foreground')}
              onClick={() => setFocus(!focus)}
            >
              {focus ? <PanelLeftOpenIcon aria-hidden="true" /> : <PanelLeftCloseIcon aria-hidden="true" />}
            </Button>
          </IconTooltip>
          {current ? (
            <>
              {isTextAsset ? (
                <CopyAssetButton
                  text={artifactText.isError ? undefined : artifactText.data}
                  resetKey={`${runId}:${current.name}@${current.updatedAt}#${reloads}`}
                />
              ) : null}
              <Button asChild variant="ghost" size="sm" className="text-muted-foreground max-sm:size-[30px] max-sm:px-0">
                <a
                  data-action="assets-open"
                  href={runArtifactRawUrl(runId, current.name, viewing)}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Open in new tab"
                  title="Open in new tab (still sandboxed)"
                >
                  <ExternalLinkIcon aria-hidden="true" />
                  <span className="max-sm:sr-only">Open in new tab</span>
                </a>
              </Button>
              <Button asChild variant="ghost" size="sm" className="text-muted-foreground max-sm:size-[30px] max-sm:px-0">
                <a
                  data-action="assets-download"
                  href={runArtifactRawUrl(runId, current.name, viewing)}
                  download={current.name}
                  aria-label="Download"
                >
                  <DownloadIcon aria-hidden="true" />
                  <span className="max-sm:sr-only">Download</span>
                </a>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-action="assets-reload"
                aria-label="Reload"
                className="text-muted-foreground max-sm:size-[30px] max-sm:px-0"
                onClick={() => {
                  setReloads((count) => count + 1)
                  if (isTextAsset) void artifactText.refetch()
                }}
              >
                <RotateCwIcon aria-hidden="true" />
                <span className="max-sm:sr-only">Reload</span>
              </Button>
            </>
          ) : null}
        </div>
      </div>
      {current && commentable ? (
        // The popup is placed over the frame, in the frame's own coordinates.
        <div data-slot="assets-comment-area" className="relative flex min-h-0 flex-1 flex-col">
          <AssetBody key={frameKey} runId={runId} artifact={current} version={viewing} frameRef={frameRef} picker />
          <AssetCommentsLayer
            frameRef={frameRef}
            frameKey={frameKey}
            asset={current.name}
            store={comments}
            active={commentMode}
            onActiveChange={setCommentMode}
          />
          {commentMode && touch ? (
            <div
              data-slot="assets-comment-hint"
              className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-background/95 py-1 pr-1 pl-3 text-label whitespace-nowrap text-muted-foreground shadow-sm"
            >
              Tap an element to comment
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-action="assets-comment-done"
                className="h-8 rounded-full px-3"
                onClick={() => setCommentMode(false)}
              >
                Done
              </Button>
            </div>
          ) : commentMode ? (
            <p
              data-slot="assets-comment-hint"
              className="pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full border border-border bg-background/95 px-3 py-1 text-label whitespace-nowrap text-muted-foreground shadow-sm"
            >
              Click an element to comment · Esc to stop
            </p>
          ) : null}
        </div>
      ) : current ? (
        <AssetBody key={frameKey} runId={runId} artifact={current} version={viewing} frameRef={frameRef} textQuery={artifactText} />
      ) : (
        <CenteredState
          icon={<LayersIcon />}
          tone="neutral"
          heading="h2"
          title={ASSETS_EMPTY_TITLE}
          subtitle={ASSETS_EMPTY_SUBTITLE}
        />
      )}
      {run && current ? (
        <AssetsAskComposer
          run={run}
          asset={current.name}
          reference={reference}
          onClearReference={() => setReference(null)}
          comments={comments}
        />
      ) : null}
    </section>
  )
}

/** The kept revisions that hold `name`, oldest first (the listing's own order). */
function versionsOf(all: readonly RunArtifactVersion[] | undefined, name: string): RunArtifactVersion[] {
  return (all ?? []).filter((version) => version.files.includes(name))
}

/** R4's version menu: `vN · age`, newest first; the newest is the current file. */
function VersionMenu({
  versions,
  viewing,
  onSelect,
}: {
  versions: readonly RunArtifactVersion[]
  viewing: number | undefined
  onSelect: (version: number) => void
}) {
  const newest = versions.at(-1)
  const shown = viewing ?? newest?.version
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-action="assets-versions"
          aria-label={`Version v${shown} — pick another version`}
          className="h-7 gap-1 px-2 text-label text-muted-foreground"
        >
          <HistoryIcon aria-hidden="true" className="size-3.5" />
          v{shown}
          {newest && viewing === undefined ? <span className="hidden sm:inline">· {shortAge(newest.updatedAt)} ago</span> : null}
          <ChevronDownIcon aria-hidden="true" className="size-3.5 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel>Versions</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={String(shown)} onValueChange={(value) => onSelect(Number(value))}>
          {[...versions].reverse().map((version) => (
            <DropdownMenuRadioItem key={version.version} value={String(version.version)} data-version={version.version}>
              v{version.version} · {shortAge(version.updatedAt)} ago
              {version.version === newest?.version ? <span className="ml-auto text-meta text-muted-foreground">current</span> : null}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Focus (R2), remembered per view in this browser; held only while this view is mounted and
 *  visible — a hidden kept layout's effects are cleaned up, which releases the rail. */
function useFocus(): [boolean, (on: boolean) => void] {
  const [focus, setFocusState] = useState(() => readViewFocus('assets'))
  const setFocus = useCallback((on: boolean) => {
    writeViewFocus('assets', on)
    setFocusState(on)
  }, [])
  useEffect(() => {
    if (!focus) return
    return holdSidebarRail(() => setFocus(false))
  }, [focus, setFocus])
  return [focus, setFocus]
}

function AssetSwitcher({
  artifacts,
  current,
  onSelect,
  counts,
}: {
  artifacts: readonly RunArtifact[]
  current: RunArtifact
  onSelect: (name: string) => void
  /** Unsent comments per asset name. */
  counts?: ReadonlyMap<string, number>
}) {
  const sorted = byNewest(artifacts)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-action="assets-switcher"
          aria-label={`Asset: ${artifactLabel(current)} — switch asset`}
          className="h-7 min-w-0 max-w-[min(28rem,60vw)] gap-1.5 px-2 text-ui font-medium"
        >
          <span className="truncate">{artifactLabel(current)}</span>
          <span className="shrink-0 text-meta font-normal text-muted-foreground">{KIND_LABELS[current.kind]}</span>
          <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 w-80 overflow-y-auto">
        <DropdownMenuLabel>
          {artifacts.length} {artifacts.length === 1 ? 'asset' : 'assets'}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={current.name} onValueChange={onSelect}>
          {sorted.map((artifact) => (
            <DropdownMenuRadioItem key={artifact.name} value={artifact.name} data-asset={artifact.name}>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate">{artifactLabel(artifact)}</span>
                  <CommentCount count={counts?.get(artifact.name) ?? 0} />
                </span>
                <span className="truncate font-mono text-meta text-muted-foreground">
                  {artifact.name} · {KIND_LABELS[artifact.kind]} · {shortAge(artifact.updatedAt)}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Copies a text asset's raw content synchronously inside the click handler (required on iOS). */
function CopyAssetButton({ text, resetKey }: { text: string | undefined; resetKey: string }) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedRef = useRef(true)
  const latestKeyRef = useRef(resetKey)
  latestKeyRef.current = resetKey

  useEffect(() => {
    setCopied(false)
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [resetKey])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (timerRef.current !== null) clearTimeout(timerRef.current)
    }
  }, [])

  const handleCopy = () => {
    if (text === undefined) return
    const keyAtClick = resetKey
    void writeClipboard(text)
      .then(() => {
        toast('Copied to clipboard')
        if (!mountedRef.current || latestKeyRef.current !== keyAtClick) return
        setCopied(true)
        if (timerRef.current !== null) clearTimeout(timerRef.current)
        timerRef.current = setTimeout(() => {
          timerRef.current = null
          if (mountedRef.current) setCopied(false)
        }, 1500)
      })
      .catch(() => {
        toast('Copy failed — the browser blocked clipboard access.', { tone: 'danger' })
      })
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-action="assets-copy"
      disabled={text === undefined}
      aria-label={copied ? 'Copied' : 'Copy'}
      title={copied ? 'Copied' : 'Copy raw content'}
      className={cn('text-muted-foreground max-sm:size-[30px] max-sm:px-0', copied && 'text-foreground')}
      onClick={handleCopy}
    >
      {copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
      <span className="max-sm:sr-only">{copied ? 'Copied' : 'Copy'}</span>
    </Button>
  )
}

/** One asset, by kind. Keyed by name + `updatedAt` + reloads above, so a rewrite or Reload
 *  remounts it — the frame re-requests the page. */
function AssetBody({
  runId,
  artifact,
  version,
  frameRef,
  picker = false,
  textQuery,
}: {
  runId: string
  artifact: RunArtifact
  /** A kept revision (`?v=`), or undefined for the current file. */
  version?: number
  frameRef?: RefObject<HTMLIFrameElement | null>
  /** Serve the page with the element picker, for comment mode. */
  picker?: boolean
  textQuery?: ReturnType<typeof useRunArtifactText>
}) {
  const theme = useResolvedTheme()
  const raw = runArtifactRawUrl(runId, artifact.name, version)
  switch (artifact.kind) {
    case 'html':
      // Never `srcdoc`, never `allow-same-origin`: the served page carries its own CSP sandbox too
      // (spec Q3), and `#theme=` lets the page match the cockpit without reaching into it.
      return (
        <iframe
          ref={frameRef}
          data-slot="assets-frame"
          title={artifactLabel(artifact)}
          src={`${picker ? withPicker(raw) : raw}#theme=${theme}`}
          sandbox={ARTIFACT_IFRAME_SANDBOX}
          referrerPolicy="no-referrer"
          className="min-h-0 w-full flex-1 border-0 bg-background"
        />
      )
    case 'image':
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
          <img data-slot="assets-image" src={raw} alt={artifactLabel(artifact)} className="max-w-full rounded-sm" />
        </div>
      )
    case 'markdown':
    case 'json':
      return <TextAsset runId={runId} artifact={artifact} query={textQuery} />
    case 'other':
      return (
        <CenteredState
          icon={<FileIcon />}
          tone="neutral"
          heading="h2"
          title="No preview for this file"
          subtitle={`${artifact.name} — download it to open it locally.`}
          actions={
            <Button asChild variant="outline">
              <a data-action="assets-download-file" href={raw} download={artifact.name}>
                <DownloadIcon aria-hidden="true" />
                Download
              </a>
            </Button>
          }
        />
      )
  }
}

function TextAsset({
  runId,
  artifact,
  query,
}: {
  runId: string
  artifact: RunArtifact
  query?: ReturnType<typeof useRunArtifactText>
}) {
  const fallback = useRunArtifactText(
    runId,
    query ? undefined : artifact.name,
    query ? undefined : artifact.updatedAt,
  )
  const text = query ?? fallback
  if (text.isPending) {
    return <p className="px-4 py-6 text-center text-label text-soft-foreground">Loading {artifact.name}…</p>
  }
  if (text.isError) {
    return (
      <CenteredState
        icon={<TriangleAlertIcon />}
        tone="danger"
        heading="h2"
        title="Could not load this asset"
        subtitle={text.error.message}
      />
    )
  }
  return (
    <div data-slot={`assets-${artifact.kind}`} className="min-h-0 flex-1 overflow-auto">
      {artifact.kind === 'markdown' ? (
        <div className="mx-auto max-w-3xl px-4 py-4">
          <Markdown>{text.data}</Markdown>
        </div>
      ) : (
        <CodeLines path={artifact.name} text={text.data} />
      )}
    </div>
  )
}
