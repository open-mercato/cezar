import {
  ChevronDownIcon,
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
  ZoomInIcon,
  ZoomOutIcon,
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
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
import { useArtifactRefBridge, useArtifactZoomBridge, withZoomRelay, type ArtifactReference } from './artifact-bridge'
import { AssetsAskComposer } from './ask-composer'
import { AssetCommentsLayer, withPicker } from './asset-comments'

export const ASSETS_EMPTY_TITLE = 'No assets yet'
export const ASSETS_EMPTY_SUBTITLE =
  "Agents publish pages here when they write to the run's artifacts folder."

/**
 * The task's Assets view (spec 2026-10-22-html-artifacts-and-impact § UI/UX, R2): ONE toolbar row —
 * the asset switcher, Focus, Open, Download, Reload — and the asset at full width below it.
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
  // Zoom belongs to the asset it was set on: switching asset returns to 100%.
  const [zoomed, setZoomed] = useState<{ name: string; zoom: number } | undefined>(undefined)

  // An older kept revision of the open file (R4), or undefined for the current one. Belongs to the
  // file it was picked on: switching asset returns to current.
  const [picked, setPicked] = useState<{ name: string; version: number } | undefined>(undefined)
  const versions = current?.kind === 'html' ? versionsOf(listing.data?.versions, current.name) : []
  const newest = versions.at(-1)?.version
  const viewing =
    picked && current && picked.name === current.name && picked.version !== newest && versions.some((v) => v.version === picked.version)
      ? picked.version
      : undefined

  // The Ask bridge (R4): a reference from THIS frame becomes a chip, nothing more.
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const [reference, setReference] = useState<ArtifactReference | null>(null)
  useArtifactRefBridge(frameRef, setReference)

  // Comment mode (HTML only, current version only): the run's review comments, pinned to elements.
  const comments = useDiffComments(run ? runId : '')
  const commentable = run !== undefined && current?.kind === 'html' && viewing === undefined
  const [commenting, setCommenting] = useState<{ name: string } | null>(null)
  const commentMode = commentable && commenting?.name === current?.name
  const setCommentMode = useCallback(
    (on: boolean) => setCommenting(on && current ? { name: current.name } : null),
    [current],
  )
  const countsByAsset = new Map<string, number>()
  for (const comment of comments.assetComments) countsByAsset.set(comment.asset, (countsByAsset.get(comment.asset) ?? 0) + 1)
  const zoomable = current?.kind === 'html' || current?.kind === 'image'
  // Comment pins are placed in the frame's own coordinates, so commenting views at 100%.
  const zoom = zoomable && !commentMode && zoomed && zoomed.name === current?.name ? zoomed.zoom : 1
  const zoomTo = (next: number) => {
    if (current) setZoomed({ name: current.name, zoom: next })
  }
  // A pinch inside the page arrives through the relay; commenting stays at 100%.
  useArtifactZoomBridge(frameRef, (direction) => {
    if (current?.kind === 'html' && !commentMode) zoomTo(nextAssetZoom(zoom, direction))
  })
  const frameKey = current ? `${current.name}@${current.updatedAt}#${reloads}v${viewing ?? ''}` : ''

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
          {zoomable ? <ZoomControls zoom={zoom} disabled={commentMode} onZoom={zoomTo} /> : null}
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
              className={cn('text-muted-foreground', focus && 'bg-muted text-foreground')}
              onClick={() => setFocus(!focus)}
            >
              {focus ? <PanelLeftOpenIcon aria-hidden="true" /> : <PanelLeftCloseIcon aria-hidden="true" />}
            </Button>
          </IconTooltip>
          {current ? (
            <>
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
                onClick={() => setReloads((count) => count + 1)}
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
          <AssetBody key={frameKey} runId={runId} artifact={current} version={viewing} frameRef={frameRef} zoom={zoom} onZoom={zoomTo} picker />
          <AssetCommentsLayer
            frameRef={frameRef}
            frameKey={frameKey}
            asset={current.name}
            store={comments}
            active={commentMode}
            onActiveChange={setCommentMode}
          />
          {commentMode ? (
            <p
              data-slot="assets-comment-hint"
              className="pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full border border-border bg-background/95 px-3 py-1 text-label whitespace-nowrap text-muted-foreground shadow-sm"
            >
              Click an element to comment · Esc to stop
            </p>
          ) : null}
        </div>
      ) : current ? (
        <AssetBody key={frameKey} runId={runId} artifact={current} version={viewing} frameRef={frameRef} zoom={zoom} onZoom={zoomTo} />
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

/** One asset, by kind. Keyed by name + `updatedAt` + reloads above, so a rewrite or Reload
 *  remounts it — the frame re-requests the page. */
function AssetBody({
  runId,
  artifact,
  version,
  frameRef,
  zoom = 1,
  onZoom,
  picker = false,
}: {
  runId: string
  artifact: RunArtifact
  /** A kept revision (`?v=`), or undefined for the current file. */
  version?: number
  frameRef?: RefObject<HTMLIFrameElement | null>
  /** Serve the page with the element picker, for comment mode. */
  picker?: boolean
  /** 1 = as laid out; the html page keeps its layout width and is magnified, so it pans sideways. */
  zoom?: number
  onZoom?: (zoom: number) => void
}) {
  const theme = useResolvedTheme()
  const raw = runArtifactRawUrl(runId, artifact.name, version)
  switch (artifact.kind) {
    case 'html':
      // Never `srcdoc`, never `allow-same-origin`: the served page carries its own CSP sandbox too
      // (spec Q3), and `#theme=` lets the page match the cockpit without reaching into it.
      // The sandboxed page cannot be zoomed from here, so the frame itself is scaled: its height
      // shrinks by the same factor so it still fills the pane, and its own scrollbar pans down.
      return (
        <div data-slot="assets-frame-viewport" className="relative min-h-0 flex-1 overflow-x-auto overflow-y-hidden">
          <iframe
            ref={frameRef}
            data-slot="assets-frame"
            title={artifactLabel(artifact)}
            src={`${withZoomRelay(picker ? withPicker(raw) : raw)}#theme=${theme}`}
            sandbox={ARTIFACT_IFRAME_SANDBOX}
            referrerPolicy="no-referrer"
            className="absolute top-0 left-0 h-full w-full border-0 bg-background"
            style={zoom === 1 ? undefined : { height: `${100 / zoom}%`, transform: `scale(${zoom})`, transformOrigin: '0 0' }}
          />
        </div>
      )
    case 'image':
      return <ZoomableImage src={raw} alt={artifactLabel(artifact)} zoom={zoom} onZoom={onZoom} />
    case 'markdown':
    case 'json':
      return <TextAsset runId={runId} artifact={artifact} />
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

function TextAsset({ runId, artifact }: { runId: string; artifact: RunArtifact }) {
  const text = useRunArtifactText(runId, artifact.name, artifact.updatedAt)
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

export const ASSET_ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const

/** The next step from `zoom` in `direction` (+1 in, -1 out), clamped to the ends. */
export function nextAssetZoom(zoom: number, direction: 1 | -1): number {
  const steps: readonly number[] = ASSET_ZOOM_STEPS
  if (direction > 0) return steps.find((step) => step > zoom + 1e-6) ?? steps[steps.length - 1]!
  return [...steps].reverse().find((step) => step < zoom - 1e-6) ?? steps[0]!
}

function ZoomControls({ zoom, disabled, onZoom }: { zoom: number; disabled: boolean; onZoom: (zoom: number) => void }) {
  const steps: readonly number[] = ASSET_ZOOM_STEPS
  return (
    <div data-slot="assets-zoom" role="group" aria-label="Zoom" className="mr-1 flex items-center">
      <IconTooltip label="Zoom out">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          data-action="assets-zoom-out"
          aria-label="Zoom out"
          disabled={disabled || zoom <= steps[0]!}
          className="text-muted-foreground"
          onClick={() => onZoom(nextAssetZoom(zoom, -1))}
        >
          <ZoomOutIcon aria-hidden="true" />
        </Button>
      </IconTooltip>
      <IconTooltip label="Reset to 100%">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-action="assets-zoom-reset"
          aria-label={`Zoom ${Math.round(zoom * 100)}%, reset to 100%`}
          disabled={disabled || zoom === 1}
          className="min-w-12 px-1 text-muted-foreground tabular-nums disabled:opacity-100"
          onClick={() => onZoom(1)}
        >
          {Math.round(zoom * 100)}%
        </Button>
      </IconTooltip>
      <IconTooltip label="Zoom in">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          data-action="assets-zoom-in"
          aria-label="Zoom in"
          disabled={disabled || zoom >= steps[steps.length - 1]!}
          className="text-muted-foreground"
          onClick={() => onZoom(nextAssetZoom(zoom, 1))}
        >
          <ZoomInIcon aria-hidden="true" />
        </Button>
      </IconTooltip>
    </div>
  )
}

/** An image fitted to the pane at 100%; zoom scales that fitted size and the pane scrolls.
 *  Pinch (ctrl + wheel) zooms too. */
function ZoomableImage({ src, alt, zoom, onZoom }: { src: string; alt: string; zoom: number; onZoom?: (zoom: number) => void }) {
  const [fitted, setFitted] = useState<number | undefined>(undefined)
  const paneRef = useRef<HTMLDivElement | null>(null)
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const onZoomRef = useRef(onZoom)
  onZoomRef.current = onZoom
  useEffect(() => {
    const pane = paneRef.current
    if (!pane) return
    // A trackpad pinch arrives as many small ctrl+wheel deltas: one step per ~50px of them.
    let pending = 0
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || !onZoomRef.current) return
      event.preventDefault()
      pending += event.deltaY
      if (Math.abs(pending) < 50) return
      onZoomRef.current(nextAssetZoom(zoomRef.current, pending < 0 ? 1 : -1))
      pending = 0
    }
    // WebKit (the desktop app) sends a pinch as gesture events instead.
    let last = 1
    const onGestureStart = (event: Event) => {
      event.preventDefault()
      last = 1
    }
    const onGestureChange = (event: Event) => {
      event.preventDefault()
      const scale = (event as Event & { scale?: number }).scale ?? 1
      if (!onZoomRef.current) return
      if (scale / last > 1.15) onZoomRef.current(nextAssetZoom(zoomRef.current, 1))
      else if (last / scale > 1.15) onZoomRef.current(nextAssetZoom(zoomRef.current, -1))
      else return
      last = scale
    }
    pane.addEventListener('wheel', onWheel, { passive: false })
    pane.addEventListener('gesturestart', onGestureStart)
    pane.addEventListener('gesturechange', onGestureChange)
    return () => {
      pane.removeEventListener('wheel', onWheel)
      pane.removeEventListener('gesturestart', onGestureStart)
      pane.removeEventListener('gesturechange', onGestureChange)
    }
  }, [])
  return (
    // `m-auto` (not justify-center) centres the image without clipping its left edge once it overflows.
    <div ref={paneRef} data-slot="assets-image-pane" className="flex min-h-0 flex-1 overflow-auto p-4">
      <img
        data-slot="assets-image"
        src={src}
        alt={alt}
        onLoad={(event) => {
          if (zoomRef.current === 1) setFitted(event.currentTarget.getBoundingClientRect().width)
        }}
        className={cn('m-auto shrink-0 rounded-sm', zoom === 1 || fitted === undefined ? 'max-w-full' : 'max-w-none')}
        style={zoom !== 1 && fitted ? { width: fitted * zoom } : undefined}
      />
    </div>
  )
}
