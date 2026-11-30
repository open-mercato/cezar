import type { RunRecord, WorktreeEntry } from '@open-mercato/cezar-api-client'
import { useQuery } from '@tanstack/react-query'
import * as React from 'react'

import { getRunFile, runFileRawUrl } from '@/api/client'
import { useCardPreview, useStartCardPreview, useStopCardPreview } from '@/api/frameworks'
import { repoUrlTransform } from '@/components/diff/markdown-preview'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import type { CardRun } from '@/lib/cards'
import { useNavigate } from '@/lib/project-router'
import { cn } from '@/lib/utils'
import { queueFileOpen } from '@/lib/task-workspace-bridge'
import { runRoute } from '@/lib/task-route'
import { Markdown } from '../task-thread/markdown'

/**
 * A stage's "must leave" artifacts as real paths (spec 2026-11-15-framework-board D14): the
 * paths `stage.exit` recorded when it passed, else the framework's globs resolved here against
 * the card's worktree — a card that passed its exit before the engine recorded paths.
 */

/** `{{card.<field>}}` filled from the card's fields, the way compile renders it. */
export function renderCardGlob(glob: string, fields: CardRun['card']['fields']): string {
  return glob.replace(/\{\{\s*card\.([A-Za-z0-9_-]+)\s*\}\}/g, (whole, name: string) => {
    const value = fields?.[name]
    return value === undefined ? whole : String(value)
  })
}

/** The paths the stage's `stage.exit` node recorded on pass (`<stage>-exit`, compile's id). */
export function recordedStageFiles(run: RunRecord, stage: string): string[] | undefined {
  const files = run.graphState?.outputs?.[`${stage}-exit`]?.files
  return typeof files === 'string' && files ? files.split('\n') : undefined
}

const segmentRegex = (segment: string) =>
  new RegExp(`^${segment.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')}$`)

type ListDir = (path: string) => Promise<WorktreeEntry | null>

/** The first worktree path a glob matches, walking directory listings; `**` is not resolved. */
export async function resolveGlob(glob: string, list: ListDir): Promise<string | null> {
  const segments = glob.trim().replace(/^\.\//, '').split('/').filter(Boolean)
  if (!segments.length || segments.some((s) => s === '..' || s === '**' || s.includes('{{'))) return null
  const walk = async (rel: string[], i: number): Promise<string | null> => {
    if (i === segments.length) return rel.join('/')
    const segment = segments[i]!
    if (!/[*?]/.test(segment)) {
      if (i < segments.length - 1) return walk([...rel, segment], i + 1)
      const entry = await list([...rel, segment].join('/'))
      return entry ? [...rel, segment].join('/') : null
    }
    const dir = await list(rel.join('/'))
    if (dir?.type !== 'dir') return null
    const re = segmentRegex(segment)
    for (const e of dir.entries.filter((e) => re.test(e.name)).sort((a, b) => b.name.localeCompare(a.name))) {
      if (i === segments.length - 1) return [...rel, e.name].join('/')
      if (e.type !== 'dir') continue
      const found = await walk([...rel, e.name], i + 1)
      if (found) return found
    }
    return null
  }
  return walk([], 0)
}

interface Produced {
  glob: string
  path: string | null
}

export function useStageArtifacts(run: CardRun, stage: string, globs: readonly string[]): Produced[] {
  const rendered = globs.map((g) => renderCardGlob(g, run.card.fields))
  const recorded = recordedStageFiles(run, stage)
  const query = useQuery({
    queryKey: ['card-stage-artifacts', run.id, stage, rendered],
    enabled: !recorded && rendered.length > 0 && Boolean(run.worktreePath),
    staleTime: 30_000,
    queryFn: async ({ signal }) => {
      const list: ListDir = (path) => getRunFile(run.id, path, { signal }).catch(() => null)
      return Promise.all(rendered.map((glob) => resolveGlob(glob, list)))
    },
  })
  if (recorded && recorded.length === rendered.length) return rendered.map((glob, i) => ({ glob, path: recorded[i] ?? null }))
  return rendered.map((glob, i) => ({ glob, path: query.data?.[i] ?? null }))
}

/** One row per artifact: the real path, read in a side sheet without leaving the wizard. */
export function StageArtifactRows({ run, stage, globs, compact = false }: { run: CardRun; stage: string; globs: readonly string[]; compact?: boolean }) {
  const produced = useStageArtifacts(run, stage, globs)
  const [reading, setReading] = React.useState<string | null>(null)
  return (
    <>
      {produced.map(({ glob, path }) => (
        <li key={glob} data-slot="card-artifact" className={compact ? 'flex items-center gap-1.5' : 'flex items-center gap-2 border-b border-border px-3 py-2 last:border-b-0'}>
          {compact ? null : '📄 '}
          {path ? (
            <button
              type="button"
              data-action="open-artifact"
              className="font-mono text-label text-primary hover:underline"
              title={`Read ${path}`}
              onClick={() => setReading(path)}
            >
              {path}
            </button>
          ) : (
            <span className="font-mono text-label text-muted-foreground" title="Not found in the card’s worktree yet">
              {glob}
            </span>
          )}
        </li>
      ))}
      <ArtifactSheet run={run} path={reading} onClose={() => setReading(null)} />
    </>
  )
}

/**
 * The stage's live mockup (spec § Live mockup preview): started only on a click, opened in a new
 * tab, and shown as live until one of its exits stops it.
 */
export function LivePreviewRow({ run, compact = false }: { run: CardRun; compact?: boolean }) {
  const status = useCardPreview(run)
  const start = useStartCardPreview()
  const stop = useStopCardPreview()
  const rowClass = compact ? 'flex flex-wrap items-center gap-1.5' : 'flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 last:border-b-0'
  const open = () => {
    // Opened before the request so the browser treats it as the click's own tab, not a popup.
    const tab = window.open('about:blank', '_blank')
    start.mutate(run.id, {
      onSuccess: ({ url }) => {
        if (tab) {
          tab.opener = null
          tab.location.href = url
        } else window.open(url, '_blank', 'noopener')
      },
      onError: () => tab?.close(),
    })
  }
  const data = status.data
  if (!data) return null
  const hint = (text: string, tone: 'muted' | 'danger' = 'muted') => (
    <li data-slot="card-live-preview" className={cn(rowClass, 'text-label', tone === 'danger' ? 'text-destructive' : 'text-muted-foreground')}>
      {text}
    </li>
  )
  if (data.launch === 'missing') return hint('No live mockup: this card’s mockup stage predates live previews.')
  if (data.launch === 'unavailable') return hint('The live mockup opens on the machine that runs cezar.')
  if (data.launch === 'invalid') return hint(`The mockup’s launch file is invalid — ${data.error ?? ''}`, 'danger')
  const host = data.url ? new URL(data.url).host : ''
  return (
    <li data-slot="card-live-preview" className={cn(rowClass, 'text-label')}>
      {data.running && !start.isPending ? (
        <>
          <span className="text-success">●</span> Live at <span className="font-mono">{host}</span> ·
          <button type="button" data-action="open-live-preview" className="text-primary hover:underline" onClick={open}>
            Open
          </button>
          ·
          <button type="button" data-action="stop-live-preview" className="text-primary hover:underline" disabled={stop.isPending} onClick={() => stop.mutate(run.id)}>
            Stop
          </button>
        </>
      ) : start.isPending ? (
        <span data-slot="live-preview-starting" className="text-muted-foreground" role="status">
          <span className="mr-1 inline-block size-3 animate-spin rounded-full border-2 border-current border-t-transparent align-[-2px]" aria-hidden />
          Starting the mockup…
        </span>
      ) : (
        <button type="button" data-action="start-live-preview" className="font-medium text-primary hover:underline" title={data.command} onClick={open}>
          ▶ Open live mockup
        </button>
      )}
      {start.isError ? <pre className="w-full font-mono text-meta whitespace-pre-wrap text-destructive">{start.error.message}</pre> : null}
      {!data.running && !start.isPending && !start.isError && data.output ? (
        <pre data-slot="live-preview-output" className="w-full font-mono text-meta whitespace-pre-wrap text-muted-foreground">{data.output}</pre>
      ) : null}
    </li>
  )
}

const IMAGE_PATH = /\.(png|jpe?g|gif|webp|svg)$/i
const MARKDOWN_PATH = /\.(md|markdown)$/i

/**
 * A produced file read in place: Markdown rendered (its relative images served from the
 * worktree), images shown, a folder listed with thumbnails. Entries open in the same sheet;
 * Back walks the trail.
 */
function ArtifactSheet({ run, path, onClose }: { run: CardRun; path: string | null; onClose: () => void }) {
  const navigate = useNavigate()
  const [trail, setTrail] = React.useState<string[]>([])
  React.useEffect(() => setTrail(path ? [path] : []), [path])
  const current = trail[trail.length - 1] ?? null
  const open = (next: string) => setTrail((t) => [...t, next])
  return (
    <Sheet open={path !== null} onOpenChange={(isOpen) => { if (!isOpen) onClose() }}>
      <SheetContent data-slot="card-artifact-sheet" side="right" className="flex min-h-0 w-full gap-0 p-0 sm:max-w-3xl">
        <SheetHeader className="border-b border-border">
          <SheetTitle className="font-mono text-label break-all">{current}</SheetTitle>
          <SheetDescription className="flex items-center gap-3">
            {trail.length > 1 ? (
              <button type="button" data-action="artifact-back" className="text-primary hover:underline" onClick={() => setTrail((t) => t.slice(0, -1))}>
                ← Back
              </button>
            ) : null}
            <span>From the card’s worktree</span>
            <button
              type="button"
              data-action="open-artifact-in-task-view"
              className="text-primary hover:underline"
              onClick={() => {
                if (!current) return
                queueFileOpen(run.id, current)
                navigate(runRoute(run, { taskView: true }))
              }}
            >
              Open in task view
            </button>
          </SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {current ? <ArtifactBody runId={run.id} path={current} onOpen={open} /> : null}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function ArtifactBody({ runId, path, onOpen }: { runId: string; path: string; onOpen: (path: string) => void }) {
  const isImage = IMAGE_PATH.test(path)
  const file = useQuery({
    queryKey: ['card-artifact-file', runId, path],
    enabled: !isImage,
    staleTime: 10_000,
    queryFn: ({ signal }) => getRunFile(runId, path, { signal }),
  })
  const transform = React.useMemo(() => repoUrlTransform(path, (target) => (IMAGE_PATH.test(target) ? runFileRawUrl(runId, target) : undefined)), [runId, path])
  if (isImage) return <img src={runFileRawUrl(runId, path)} alt={path} className="max-w-full rounded-md border border-border" />
  if (file.isPending) return <p className="text-label text-muted-foreground">Loading…</p>
  if (file.isError) return <p className="text-label text-destructive">Could not read this file: {file.error.message}</p>
  const entry = file.data
  if (entry.type === 'dir') {
    const join = (name: string) => (entry.path ? `${entry.path}/${name}` : name)
    const images = entry.entries.filter((e) => e.type === 'file' && IMAGE_PATH.test(e.name))
    const others = entry.entries.filter((e) => !images.includes(e))
    return (
      <div className="flex flex-col gap-4">
        {others.length ? (
          <ul className="flex flex-col gap-1 text-label">
            {others.map((e) => (
              <li key={e.name}>
                <button type="button" className="font-mono text-primary hover:underline" onClick={() => onOpen(join(e.name))}>
                  {e.type === 'dir' ? '📁' : '📄'} {e.name}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {images.length ? (
          <ul data-slot="artifact-thumbnails" className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {images.map((e) => (
              <li key={e.name}>
                <button type="button" title={e.name} className="flex w-full flex-col gap-1 text-left" onClick={() => onOpen(join(e.name))}>
                  <img src={runFileRawUrl(runId, join(e.name))} alt={e.name} loading="lazy" className="aspect-video w-full rounded-md border border-border bg-muted object-cover object-top" />
                  <span className="truncate font-mono text-meta text-muted-foreground">{e.name}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {!entry.entries.length ? <p className="text-label text-muted-foreground">This folder is empty.</p> : null}
      </div>
    )
  }
  if (entry.content === undefined) {
    return <p className="text-label text-muted-foreground">{entry.binary ? 'A binary file — open it in the task view.' : 'Too large to show here — open it in the task view.'}</p>
  }
  if (MARKDOWN_PATH.test(entry.path)) return <Markdown variant="document" urlTransform={transform}>{entry.content}</Markdown>
  return <pre className="font-mono text-meta whitespace-pre-wrap">{entry.content}</pre>
}
