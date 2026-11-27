import type { RunRecord, WorktreeEntry } from '@open-mercato/cezar-api-client'
import { useQuery } from '@tanstack/react-query'

import { getRunFile } from '@/api/client'
import type { CardRun } from '@/lib/cards'
import { useNavigate } from '@/lib/project-router'
import { queueFileOpen } from '@/lib/task-workspace-bridge'
import { runRoute } from '@/lib/task-route'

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

function useStageArtifacts(run: CardRun, stage: string, globs: readonly string[]): Produced[] {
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

/** One row per artifact: the real path, opened in the task view's Files tab. */
export function StageArtifactRows({ run, stage, globs }: { run: CardRun; stage: string; globs: readonly string[] }) {
  const produced = useStageArtifacts(run, stage, globs)
  const navigate = useNavigate()
  return produced.map(({ glob, path }) => (
    <li key={glob} data-slot="card-artifact" className="flex items-center gap-2 border-b border-border px-3 py-2 last:border-b-0">
      📄{' '}
      {path ? (
        <button
          type="button"
          data-action="open-artifact"
          className="font-mono text-label text-primary hover:underline"
          title={`Open ${path} in the task view`}
          onClick={() => {
            queueFileOpen(run.id, path)
            navigate(runRoute(run, { taskView: true }))
          }}
        >
          {path}
        </button>
      ) : (
        <span className="font-mono text-label text-muted-foreground" title="Not found in the card’s worktree yet">
          {glob}
        </span>
      )}
    </li>
  ))
}
