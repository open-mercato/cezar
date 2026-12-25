import { ChevronRightIcon, CodeXmlIcon, PencilIcon, TriangleAlertIcon } from 'lucide-react'
import { useId, useRef, useState } from 'react'

import { hasReviewDraftBody, previewItemIds, type GithubReviewThread, type QuestionPreview } from '@open-mercato/cezar-api-client'
import { useHeightTransition } from '@/lib/use-height-transition'
import { cn } from '@/lib/utils'

import { STATE_LABEL, EarlierText, HunkDiff, ReviseNote, RevisionActions, StaleWarning, draftWhere, severitySummary, useDraftMark, type AskPreviewProps, type PreviewRevise } from './ask-preview'
import type { DraftRevisions } from './ask-revision'
import { REVIEW_BODY_DRAFT } from './publish-revise'
import { BOX_ACTION, BOX_DISCLOSURE, BOX_TARGET, BoxCheck, STATE_ICON } from './review-box'
import { ReviewDraftLocation, ReviewDraftText } from './review-draft-presentation'
import { ReviewThreadCard, ReviewThreadsStatus, type useReviewThreads } from './review-threads'

/** The drafts in the goal's review box: the recommendation, then one list with its ticks in the margin. */
export function BoxPreview({ preview, kept, onToggle, onSelectAll, edits, bodyKept = true, disabled, fold, revise, header, earlierThreads, revisions, stale }: AskPreviewProps) {
  const ids = previewItemIds(preview)
  const items = preview.items ?? []
  const body = hasReviewDraftBody(preview) ? preview.body : undefined
  const staleSet = new Set(stale?.items)
  const total = items.length + (body === undefined ? 0 : 1)
  const selected = ids.filter((id) => kept.has(id)).length + (body !== undefined && bodyKept ? 1 : 0)
  const open = fold?.open ?? true
  const section = useRef<HTMLElement>(null)
  const captureFold = useHeightTransition(section, open, (el, isOpen) => (isOpen ? el.querySelector<HTMLElement>('[data-slot="ask-preview-items"]') : null))
  const { recommendation } = preview
  const state = recommendation?.state
  const Icon = state ? STATE_ICON[state].icon : undefined
  return (
    <section ref={section} data-slot="ask-preview" data-collapsed={!open} aria-label="What would be posted" className="flex min-w-0 flex-col text-ui">
      {header}
      {stale ? <div className="mb-3 rounded-xl bg-warning/10 px-3.5 py-3"><StaleWarning stale={stale} /></div> : null}
      {recommendation ? (
        <div data-slot="ask-preview-recommendation" className="mb-2 flex min-w-0 items-start gap-3 rounded-[14px] bg-foreground/4 px-3.5 py-3">
          {Icon && state ? <span className={cn('grid size-8 shrink-0 place-items-center rounded-[10px] bg-card', STATE_ICON[state].className)}><Icon aria-hidden="true" className="size-4" /></span> : null}
          <p className="min-w-0 break-words text-muted-foreground">
            <span className="block font-semibold text-foreground">{state ? <>{STATE_LABEL[state]} <span className="text-label font-normal text-muted-foreground">recommended</span></> : 'Recommended'}</span>
            {recommendation.reason}
          </p>
        </div>
      ) : null}
      {preview.summary ? <ReviewDraftText text={preview.summary} slot="ask-preview-summary" className="py-1.5" /> : null}
      {total > 0 ? (
        <div className="flex min-w-0 items-center gap-2">
          <button type="button" data-slot="ask-preview-fold" aria-expanded={open} className={cn(BOX_DISCLOSURE, 'flex-1')}
            onClick={() => { captureFold(); fold?.onToggle() }}>
            <Chevron open={open} />
            <span className="shrink-0">What gets posted</span>
            <span data-slot={open ? 'ask-preview-count' : 'ask-preview-fold-summary'} className="min-w-0 truncate text-label font-normal text-muted-foreground">
              {open ? `${selected} of ${total}` : items.length > 0 ? severitySummary(items) : 'summary'}
            </span>
            {!open && stale ? <span data-slot="ask-preview-fold-stale" className="shrink-0 text-label font-normal text-warning">{stale.items.length} obsolete</span> : null}
          </button>
          {onSelectAll && open ? (
            <BoxCheck aria-label="Select all" checked={selected === total} mixed={selected > 0 && selected < total} disabled={disabled} onChange={() => onSelectAll(selected < total)} className="pr-0 pl-2.5">
              <span className="text-label text-muted-foreground">All</span>
            </BoxCheck>
          ) : null}
        </div>
      ) : null}
      {open ? (
        <ol data-slot="ask-preview-items" className="flex min-w-0 flex-col">
          {body === undefined ? null : (
            <BoxDraft id={REVIEW_BODY_DRAFT} text={body} kept={bodyKept} disabled={disabled} onToggle={onToggle} revise={revise} revisions={revisions} />
          )}
          {items.map((item, index) => (
            <BoxDraft key={ids[index]} id={ids[index]!} item={item} text={edits?.get(ids[index]!) ?? item.body} edited={edits?.has(ids[index]!) ?? false} kept={kept.has(ids[index]!)}
              disabled={disabled} onToggle={onToggle} revise={revise} revisions={revisions}
              obsolete={stale && staleSet.has(draftWhere(item) ?? '') ? stale.unsure ? 'unsure' : 'stale' : undefined} />
          ))}
        </ol>
      ) : null}
      {revise && total > 0 ? <RevisionActions revise={revise} inline={items.length > 0} box /> : null}
      {earlierThreads}
    </section>
  )
}

const Chevron = ({ open }: { open: boolean }) => (
  <ChevronRightIcon aria-hidden="true" className={cn('size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
)

const SEVERITY = [
  [/^(important|critical|major|blocking|blocker|high)$/, 'text-conflict'],
  [/^(suggestion|minor|medium|optional)$/, 'text-info'],
] as const

function Severity({ value }: { value: string }) {
  const tone = SEVERITY.find(([words]) => words.test(value.trim().toLowerCase()))?.[1] ?? 'text-muted-foreground'
  return <span data-slot="ask-preview-severity" className={cn('inline-flex max-w-[50%] shrink-0 items-center gap-1.5 text-label font-semibold first-letter:uppercase', tone)}><span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-current" /><span className="truncate first-letter:uppercase">{value}</span></span>
}

/** One draft: its tick, what it is and where, the text, then its code and Revise. */
function BoxDraft({ id, item, text, edited = false, kept, disabled, onToggle, revise, revisions, obsolete }: {
  id: string
  /** Absent for the review's own body. */
  item?: NonNullable<QuestionPreview['items']>[number]
  text: string
  edited?: boolean
  kept: boolean
  disabled: boolean
  onToggle: (id: string) => void
  revise: PreviewRevise | undefined
  revisions: DraftRevisions | undefined
  obsolete?: 'stale' | 'unsure' | undefined
}) {
  const body = item === undefined
  const [revising, setRevising] = useState(() => (revise?.notes[id] ?? '') !== '')
  const [code, setCode] = useState(false)
  const mark = useDraftMark(id, revisions)
  const label = useId()
  const where = item ? draftWhere(item) : undefined
  return (
    <li data-slot={body ? 'ask-preview-review-body' : 'ask-preview-item'} data-item={body ? undefined : id} data-kept={kept} data-revision={mark.state} data-obsolete={obsolete}
      className={cn('-ml-[11px] grid min-w-0 grid-cols-[2.75rem_minmax(0,1fr)] border-t border-border/60 pt-1 pb-2', mark.state === 'revising' && 'rounded-xl bg-info/5')}>
      <BoxCheck checked={kept} disabled={disabled} aria-label={body ? 'Post review summary' : 'Post'} aria-describedby={body ? undefined : label} data-slot={body ? undefined : 'ask-preview-keep'} onChange={() => onToggle(id)} className="size-11 justify-center" />
      <div className="min-w-0">
        <div data-slot="ask-preview-item-header" className={cn('flex min-h-11 min-w-0 items-center gap-2.5', !kept && 'opacity-50')}>
          {body ? <span className="inline-flex items-center gap-1.5 text-label font-semibold text-violet"><span aria-hidden="true" className="size-2 rounded-full bg-current" />Review summary</span> : null}
          {item?.severity ? <Severity value={item.severity} /> : null}
          {where ? <ReviewDraftLocation id={label} where={where} className={cn(BOX_TARGET, 'text-label no-underline sm:text-label')} /> : !body ? <span id={label} className="sr-only">Item {id}</span> : null}
        </div>
        {obsolete ? (
          <p data-slot="ask-preview-item-obsolete" className="mb-1 flex items-center gap-1.5 text-label text-warning">
            <TriangleAlertIcon aria-hidden="true" className="size-3.5 shrink-0" />
            {obsolete === 'unsure' ? 'May be obsolete: GitHub could not place one of these lines.' : 'Obsolete: this line is no longer in the pull request diff.'}
          </p>
        ) : null}
        {edited ? <p className="text-meta text-muted-foreground">Edited</p> : null}
        {mark.earlier !== undefined ? <EarlierText text={mark.earlier} /> : <ReviewDraftText text={text} slot={body ? 'ask-preview-body' : 'ask-preview-text'} className={cn(!kept && 'opacity-50')} />}
        <div className="-ml-2.5 mt-0.5 flex min-w-0 flex-wrap items-center gap-1">
          {item?.hunk ? (
            <button type="button" data-slot="ask-preview-code" aria-expanded={code} className={BOX_ACTION} onClick={() => setCode((value) => !value)}>
              <CodeXmlIcon aria-hidden="true" />{code ? 'Hide code' : 'See code'}
            </button>
          ) : null}
          {revise ? (
            <button type="button" data-slot={body ? 'ask-preview-revise-body' : 'ask-preview-revise-item'} aria-expanded={revising} aria-label={body ? 'Revise review body' : `Revise item ${id}`}
              disabled={disabled || revise.sending} className={BOX_ACTION} onClick={() => setRevising((value) => !value)}>
              <PencilIcon aria-hidden="true" />Revise
            </button>
          ) : null}
          {mark.node}
        </div>
        {item?.hunk && code ? (
          // The draft names the file already: no second file header over its lines.
          <div data-slot="ask-preview-hunk" className="mt-1 min-w-0 overflow-x-auto [&_header]:hidden"><HunkDiff hunk={item.hunk} file={item.file} line={item.line} /></div>
        ) : null}
        {revise && revising ? <ReviseNote id={id} revise={revise} slot={body ? 'ask-preview-revise-body-note' : 'ask-preview-revise-note'} label={body ? 'What should change in the review body' : `What should change in item ${id}`} placeholder={body ? 'What should change in the review body?' : 'What should change in this comment?'} /> : null}
      </div>
    </li>
  )
}

/** Earlier threads, folded unless they are all there is. */
export function BoxThreads({ earlier, startOpen, disabled }: { earlier: ReturnType<typeof useReviewThreads>; startOpen: boolean; disabled: boolean }) {
  const [toggled, setToggled] = useState<boolean>()
  const open = toggled ?? startOpen
  const { threads } = earlier as { threads: readonly GithubReviewThread[] }
  const resolving = earlier.selected.length
  return (
    <section aria-label="Earlier review threads" className="flex min-w-0 flex-col gap-2 border-t border-border/60 pt-1">
      <ReviewThreadsStatus loading={earlier.loading} reason={earlier.reason} />
      {threads.length > 0 ? (
        <>
          <button type="button" data-slot="earlier-review-threads" aria-expanded={open} className={BOX_DISCLOSURE} onClick={() => setToggled(!open)}>
            <Chevron open={open} />Earlier review threads ({threads.length})
            {resolving ? <span className="min-w-0 truncate text-label font-normal text-muted-foreground">{resolving} will be resolved</span> : null}
          </button>
          {open ? threads.map((thread) => <ReviewThreadCard key={thread.id} thread={thread} showLocation selected={earlier.selection?.ids.includes(thread.id) ?? false} disabled={disabled} onToggle={() => earlier.toggle(thread.id)} />) : null}
        </>
      ) : null}
    </section>
  )
}
