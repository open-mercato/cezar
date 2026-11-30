import type { FrameworkFile } from '@open-mercato/cezar-api-client'
import { useQuery } from '@tanstack/react-query'
import * as React from 'react'

import { getRunFile } from '@/api/client'
import { useCardRoundDiff } from '@/api/frameworks'
import { cardRound, docSummary, inRound, parseReturnReason, returnLoop, stageRound, type CardRound } from '@/lib/card-rounds'
import { stageName, type CardRun, type StageNames } from '@/lib/cards'
import { cn } from '@/lib/utils'
import { Markdown } from '../task-thread/markdown'
import { StageArtifactRows, useStageArtifacts } from './stage-artifacts'

/**
 * Rounds (spec 2026-11-15-framework-board § Rounds): the banner saying why the card came back,
 * and what changes in the current stage's documents this round.
 */
export function RoundPanel({ run, framework, names }: { run: CardRun; framework?: FrameworkFile; names?: StageNames }) {
  const round = cardRound(run)
  const stage = framework?.stages.find((s) => s.id === run.card.stage)
  return (
    <>
      {round && inRound(run, round) ? <RoundBanner run={run} round={round} framework={framework} names={names} /> : null}
      <RoundChanges run={run} stage={run.card.stage} globs={stage?.artifacts} round={round} />
    </>
  )
}

function RoundBanner({ run, round, framework, names }: { run: CardRun; round: CardRound; framework?: FrameworkFile; names?: StageNames }) {
  const { last } = round
  const name = (id: string) => stageName(names, id)
  const fromDef = framework?.stages.find((s) => s.id === last.from)
  const why = parseReturnReason(last.reason)
  const loop = returnLoop(run, last, fromDef?.loopMax)
  const said = why.verdict ? `${name(last.from)} said ${why.verdict}` : why.changesRequested ? `${name(last.from)}: changes requested` : `${name(last.from)} sent it back`
  const summary = run.graphState?.outputs?.[`${last.from}-agent`]?.summary
  return (
    <section data-slot="card-round-banner" className="rounded-lg border border-pending/50 bg-pending/10 px-4 py-3">
      <h2 className="text-ui font-semibold text-pending-strong">
        ↺ Round {round.round} · {said} → back to {name(last.to)}
        {loop ? <span className="font-normal text-muted-foreground"> (loop {loop.iteration}/{loop.max})</span> : null}
      </h2>
      {why.comment ? <p className="mt-1 text-label whitespace-pre-wrap text-foreground">“{why.comment}”</p> : null}
      {fromDef?.artifacts?.length ? (
        <ul data-slot="card-round-from-files" className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
          <StageArtifactRows run={run} stage={last.from} globs={fromDef.artifacts} compact />
        </ul>
      ) : null}
      {typeof summary === 'string' && summary.trim() ? <Collapsed text={summary} /> : null}
    </section>
  )
}

/** A few lines, with Show more. */
function Collapsed({ text }: { text: string }) {
  const [open, setOpen] = React.useState(false)
  const long = text.split('\n').length > 4 || text.length > 400
  return (
    <div data-slot="card-round-summary" className="mt-2 text-label">
      <div className={cn('overflow-hidden', !open && long && 'line-clamp-4')}>
        <Markdown variant="document">{text}</Markdown>
      </div>
      {long ? (
        <button type="button" data-action="round-summary-toggle" className="mt-1 text-primary hover:underline" onClick={() => setOpen((v) => !v)}>
          {open ? 'Show less' : 'Show more'}
        </button>
      ) : null}
    </div>
  )
}

/**
 * Each Markdown artifact of `stage`: its summary, and its diff since `round`'s return. A past
 * stage passes no `round` and diffs against the latest return INTO it (spec § Rounds).
 */
export function RoundChanges({ run, stage, globs, round }: { run: CardRun; stage: string; globs?: readonly string[]; round?: CardRound }) {
  // All globs: the recorded exit paths line up with the stage's full artifact list.
  const produced = useStageArtifacts(run, stage, globs ?? [])
  const baseline = round ?? stageRound(run, stage)
  const paths = produced.flatMap((p) => (p.path && /\.(md|markdown)$/i.test(p.path) ? [p.path] : []))
  if (!paths.length) return null
  return (
    <section data-slot="card-round-changes" className="flex flex-col gap-2">
      <h3 className="eyebrow text-soft-foreground">What changes this round</h3>
      {paths.map((path) => (
        <DocChange key={path} run={run} round={baseline} path={path} />
      ))}
    </section>
  )
}

function DocChange({ run, round, path }: { run: CardRun; round?: CardRound; path: string }) {
  const file = useQuery({
    // Shared with the artifact sheet's read of the same file.
    queryKey: ['card-artifact-file', run.id, path],
    staleTime: 10_000,
    queryFn: ({ signal }) => getRunFile(run.id, path, { signal }),
  })
  const sha = round ? round.last.sha : undefined
  const diff = useCardRoundDiff(run.id, sha, path)
  const [showDiff, setShowDiff] = React.useState(false)
  const content = file.data?.type === 'file' ? file.data.content : undefined
  const summary = content ? docSummary(content) : undefined
  return (
    <article data-slot="card-round-doc" className="rounded-lg border border-border bg-card px-3 py-2 text-label">
      <p className="font-mono text-meta text-muted-foreground">{path}</p>
      {summary ? (
        <div className="mt-1">
          <Markdown variant="document">{summary}</Markdown>
        </div>
      ) : file.isPending ? (
        <p className="mt-1 text-muted-foreground">Loading…</p>
      ) : null}
      {round && diff.data ? (
        <div className="mt-2">
          <button type="button" data-action="round-diff-toggle" className="text-primary hover:underline" onClick={() => setShowDiff((v) => !v)}>
            Changes since round {round.round - 1}: <span className="text-success-strong">+{diff.data.added}</span>{' '}
            <span className="text-danger-strong">−{diff.data.removed}</span>
          </button>
          {showDiff ? <PatchView patch={diff.data.patch} /> : null}
        </div>
      ) : null}
    </article>
  )
}

/** A unified patch, one coloured line each (the full diff viewer wants a whole changes payload). */
function PatchView({ patch }: { patch: string }) {
  if (!patch.trim()) return <p className="mt-1 text-muted-foreground">No changes since then.</p>
  const lines = patch.replace(/\n$/, '').split('\n')
  const start = lines.findIndex((l) => l.startsWith('@@'))
  return (
    <pre data-slot="card-round-patch" className="mt-1 max-h-96 overflow-auto rounded-md border border-border bg-muted/30 py-1 font-mono text-meta">
      {lines.slice(start === -1 ? 0 : start).map((line, i) => (
        <div
          key={i}
          className={cn(
            'px-2 whitespace-pre-wrap',
            line.startsWith('@@') ? 'text-info' : line.startsWith('+') ? 'bg-diff-add' : line.startsWith('-') ? 'bg-diff-del' : 'text-muted-foreground',
          )}
        >
          {line || ' '}
        </div>
      ))}
    </pre>
  )
}
