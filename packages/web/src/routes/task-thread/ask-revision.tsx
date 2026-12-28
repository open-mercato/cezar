import { CheckIcon, Loader2Icon } from 'lucide-react'
import { createContext, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { hasReviewDraftBody, previewItemIds, type QuestionPreview } from '@open-mercato/cezar-api-client'
import { cn } from '@/lib/utils'

import { REVIEW_BODY_DRAFT, REVISE_ALL } from './publish-revise'
import { useReviewBox } from './review-box'

/**
 * Where a card's revision status goes when its host keeps a bar in sight (the goal reply line's
 * sticky head): the status is portalled there, so it never scrolls away (item-69c7b5).
 */
export const AskStatusSlotContext = createContext<HTMLElement | null>(null)

/** Per draft: what is being revised now, and what the last revision changed (its earlier text). */
export interface DraftRevisions {
  revising?: ReadonlySet<string> | undefined
  /** Changed drafts: the earlier text, or null for a draft the revision added. */
  previous?: ReadonlyMap<string, string | null> | undefined
}

/** The drafts the notes name; a note for all of them names every draft. */
export function revisingIds(ids: readonly string[] | undefined, preview: QuestionPreview | undefined): ReadonlySet<string> {
  if (!ids || !preview) return new Set()
  if (!ids.includes(REVISE_ALL)) return new Set(ids)
  return new Set([...previewItemIds(preview), ...(hasReviewDraftBody(preview) ? [REVIEW_BODY_DRAFT] : [])])
}

/** What changed between two versions of the drafts: each changed draft with its earlier text. */
export function revisionChanges(before: QuestionPreview | undefined, after: QuestionPreview | undefined): Map<string, string | null> {
  const changed = new Map<string, string | null>()
  if (!before || !after) return changed
  const beforeItems = before.items ?? []
  const afterItems = after.items ?? []
  if (hasReviewDraftBody(after) && after.body !== before.body) changed.set(REVIEW_BODY_DRAFT, before.body?.trim() ? before.body : null)
  const earlier = new Map(previewItemIds(before).map((id, index) => [id, beforeItems[index]!] as const))
  previewItemIds(after).forEach((id, index) => {
    const item = afterItems[index]!
    const was = earlier.get(id)
    if (!was) changed.set(id, null)
    else if (was.body !== item.body || was.file !== item.file || was.line !== item.line || was.severity !== item.severity) changed.set(id, was.body)
  })
  return changed
}

const plural = (count: number) => `${count} ${count === 1 ? 'draft' : 'drafts'}`

/** The one calm line: "Revising… 2 drafts", then "Revised · 2 drafts updated". */
export function RevisionStatus({ state, count, error }: {
  state: 'revising' | 'revised' | 'failed'
  count: number
  error?: string | undefined
}) {
  return (
    <div data-slot="ask-revision-status" data-state={state} role="status" aria-live="polite" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-label text-muted-foreground">
      {state === 'failed' ? (
        <span className="min-w-0 text-danger">Couldn’t ask for a revision: {error}</span>
      ) : state === 'revising' ? (
        <>
          <Loader2Icon aria-hidden="true" className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
          <span className="min-w-0"><span className="font-medium text-foreground">Revising…</span>{count > 0 ? ` ${plural(count)} · ` : ' '}you can still post meanwhile.</span>
        </>
      ) : (
        <>
          <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-success" />
          <span className="min-w-0"><span className="font-medium text-foreground">Revised</span>{count > 0 ? ` · ${plural(count)} updated` : ''}</span>
        </>
      )}
    </div>
  )
}

/** In the host's sticky bar when it offers one; otherwise where the card puts it. */
export function PlacedStatus({ children, fallback }: { children: ReactNode; fallback: (status: ReactNode) => ReactNode }) {
  const slot = useContext(AskStatusSlotContext)
  if (!children) return null
  return slot ? createPortal(children, slot) : fallback(children)
}

/** The quiet per-draft marks: a soft tint while it is revised, then "Revised" and its own v1 · v2. */
export function DraftRevisionMark({ revising, revised, showingEarlier, onShowEarlier }: {
  revising: boolean
  revised: boolean
  /** The draft's earlier text is on screen (null: no earlier text, a new draft). */
  showingEarlier: boolean | null
  onShowEarlier: (earlier: boolean) => void
}) {
  const box = useReviewBox()
  if (revising) {
    return <span data-slot="ask-draft-revising" className="inline-flex shrink-0 items-center gap-1 text-micro font-medium text-info"><Loader2Icon aria-hidden="true" className="size-3 animate-spin motion-reduce:animate-none" />Revising</span>
  }
  if (!revised) return null
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <span data-slot="ask-draft-revised" className="rounded-full bg-success/10 px-1.5 py-px text-micro font-medium text-success">Revised</span>
      {showingEarlier === null ? null : (
        <span role="group" aria-label="Draft version" className="inline-flex items-center text-micro text-muted-foreground">
          {(['v1', 'v2'] as const).map((label, index) => {
            const pressed = index === 0 ? showingEarlier : !showingEarlier
            return (
              <span key={label} className="inline-flex items-center">
                {index > 0 && !box ? <span aria-hidden="true" className="px-0.5">·</span> : null}
                <button
                  type="button"
                  data-slot="ask-draft-version"
                  aria-pressed={pressed}
                  aria-label={index === 0 ? 'Show the earlier version' : 'Show the revised version'}
                  onClick={() => onShowEarlier(index === 0)}
                  className={cn('rounded px-1 py-px font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11', box && 'min-h-8 min-w-8 max-md:min-h-11 max-md:min-w-11 pointer-coarse:min-w-11', pressed ? 'bg-muted text-foreground' : 'hover:text-foreground')}
                >
                  {label}
                </button>
              </span>
            )
          })}
        </span>
      )}
    </span>
  )
}
