import { ArrowUpRightIcon, EyeIcon, GitMergeIcon, PlayIcon, PlusIcon, RocketIcon, WrenchIcon, type LucideIcon } from 'lucide-react'
import { useId, type ReactNode } from 'react'
import { Link } from 'react-router'

import type { WorkspacePrediction, WorkspacePredictionIcon } from './workspace-predictions'

const ICONS: Record<WorkspacePredictionIcon, LucideIcon> = {
  merge: GitMergeIcon,
  fix: WrenchIcon,
  continue: PlayIcon,
  review: EyeIcon,
  release: RocketIcon,
  open: ArrowUpRightIcon,
  start: PlusIcon,
}

const ROW = 'flex w-full min-w-0 items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-primary'

/** Workspace home V1: predicted next actions under the input (workspace-home/DECISIONS.md). Nothing while loading or empty. */
export function WorkspaceHomeSuggestions({ predictions, onPrefill, onOpen, className = 'mt-4' }: {
  predictions: readonly WorkspacePrediction[]
  onPrefill: (text: string) => void
  /** An open row was clicked (the composer closes itself; the link navigates). */
  onOpen?: (() => void) | undefined
  className?: string
}) {
  const titleId = useId()
  if (predictions.length === 0) return null
  return (
    <section data-slot="ws-suggestions" aria-labelledby={titleId} className={className}>
      <h2 id={titleId} className="eyebrow mb-1.5 px-2 text-soft-foreground">Suggested from your workspace</h2>
      <ul className="flex flex-col gap-0.5">
        {predictions.map((prediction) => (
          <li key={prediction.id}>
            {prediction.action.kind === 'open'
              ? <Link to={prediction.action.to} className={ROW} data-slot="ws-suggestion" onClick={onOpen}><RowBody prediction={prediction} /></Link>
              : <PrefillRow prediction={prediction} text={prediction.action.text} onPrefill={onPrefill} />}
          </li>
        ))}
      </ul>
    </section>
  )
}

function PrefillRow({ prediction, text, onPrefill }: { prediction: WorkspacePrediction; text: string; onPrefill: (text: string) => void }) {
  return <button type="button" className={ROW} data-slot="ws-suggestion" onClick={() => onPrefill(text)}><RowBody prediction={prediction} /></button>
}

function RowBody({ prediction }: { prediction: WorkspacePrediction }): ReactNode {
  const Icon = ICONS[prediction.icon]
  return (
    <>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
        <Icon className="size-4" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-body text-foreground"><span className="font-semibold">{prediction.label}:</span> {prediction.title}</span>
        <span className="block text-label text-muted-foreground">{prediction.detail}</span>
      </span>
    </>
  )
}
