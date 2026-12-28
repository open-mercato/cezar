import { ChevronDownIcon, ChevronRightIcon, ExternalLinkIcon, PencilIcon, RotateCcwIcon, TriangleAlertIcon } from 'lucide-react'
import { type ReactNode, useId, useMemo, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'

import { hasReviewDraftBody, previewItemIds, type QuestionPreview, type ReviewPublishReceipt } from '@open-mercato/cezar-api-client'
import { Diff, type DiffFileChange } from '@/components/diff'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { PHONE_QUERY, useMediaQuery } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { taskPath } from '@/routes/manager/manager-session-card'
import { goalIdOf, goalTaskPath, isNewViewPathname, newViewTaskPath, workspaceIdOf } from '@/routes/new-view/paths'
import { useHeightTransition } from '@/lib/use-height-transition'

import { BOX_ACTION, BOX_TARGET } from './review-box'
import { reviewDraftVersion } from './draft-selection'
import { REVISE_ALL, REVIEW_BODY_DRAFT, hasReviseNotes } from './publish-revise'
import { DraftRevisionMark, type DraftRevisions } from './ask-revision'
import { ReviewDraftLocation, ReviewDraftText } from './review-draft-presentation'

/** Notes asking the drafting task to change single drafts (or all of them) before anything posts. */
export interface PreviewRevise {
  notes: Readonly<Record<string, string>>
  onNote: (id: string, text: string) => void
  onSend: () => void
  sending: boolean
}

/** A folded drafts section's one line: "5 comments · 2 important · 3 nits". */
export function severitySummary(items: readonly { severity?: string | undefined }[]): string {
  const counts = new Map<string, number>()
  for (const item of items) {
    const severity = item.severity?.trim().toLowerCase()
    if (severity) counts.set(severity, (counts.get(severity) ?? 0) + 1)
  }
  const parts = [`${items.length} ${items.length === 1 ? 'comment' : 'comments'}`]
  for (const [severity, count] of counts) parts.push(`${count} ${count > 1 && !ADJECTIVE.test(severity) ? `${severity}s` : severity}`)
  return parts.join(' · ')
}

/** Severities that read as adjectives take no plural ("2 important", but "3 nits"). */
const ADJECTIVE = /^(important|critical|major|minor|optional|high|medium|low|blocking|pre[-_ ]?existing)$/

/** The drafts section's fold, held by the caller so a remount or a new version keeps it. */
export interface PreviewFold {
  open: boolean
  onToggle: () => void
}

/** The last publish posted nothing: these selected comments (`file:line`) no longer match the PR diff (#2818). */
export interface StaleDrafts {
  items: readonly string[]
  headMoved?: boolean | undefined
  /** GitHub refused one of them without naming it: each listed one is only a suspect. */
  unsure?: boolean | undefined
}

/** A failed publish's stale comments as the card shows them; a 422 names none, so each is a suspect. */
export function staleDraftsOf(receipt: Extract<ReviewPublishReceipt, { status: 'failed' }>): StaleDrafts {
  return {
    items: receipt.staleComments ?? [],
    ...(receipt.headMoved ? { headMoved: true } : {}),
    ...(receipt.staleUnsure ? { unsure: true } : {}),
  }
}

export const draftWhere = (item: { file?: string | undefined; line?: number | undefined }) =>
  item.file ? `${item.file}${item.line ? `:${item.line}` : ''}` : undefined

export function StaleWarning({ stale }: { stale: StaleDrafts }) {
  const count = stale.items.length
  return (
    <div role="alert" data-slot="ask-preview-stale" className="flex min-w-0 items-start gap-2 text-label">
      <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
      <p className="min-w-0 break-words text-muted-foreground">
        <span className="font-semibold text-foreground">
          Nothing was posted: {stale.unsure
            ? 'GitHub could not place one of the selected comments.'
            : `${count === 1 ? '1 selected comment no longer matches' : `${count} selected comments no longer match`} the pull request.`}
        </span>
        {' '}{stale.headMoved ? 'The pull request changed since this review. ' : ''}Revise the comments for the new changes, or untick the obsolete ones and post the rest.
      </p>
    </div>
  )
}

export interface AskPreviewProps {
  preview: QuestionPreview
  kept: ReadonlySet<string>
  onToggle: (id: string) => void
  edits?: ReadonlyMap<string, string>
  onSelectAll?: ((selected: boolean) => void) | undefined
  bodyKept?: boolean
  disabled: boolean
  fold?: PreviewFold | undefined
  /** Revise single drafts or the whole set (a publishing card whose drafting task can be asked). */
  revise?: PreviewRevise | undefined
  /** Sits under the title: the "v1 · v2" switch, the Revising… line. */
  header?: ReactNode
  earlierThreads?: ReactNode
  /** Drafts being revised, and what the last revision changed (item-69c7b5). */
  revisions?: DraftRevisions | undefined
  /** The last publish refused these comments: one warning here, an obsolete note on each. */
  stale?: StaleDrafts | undefined
}

/** Where the drafts can be read elsewhere: on the task's diff, on GitHub, in the review's report. */
export function usePreviewLinks(preview: QuestionPreview, disabled: boolean) {
  const { pathname, search, hash } = useLocation()
  const report = preview.report?.split('/')
  const managerId = workspaceIdOf(pathname)
  const goalId = goalIdOf(pathname)
  const reportChanges = report?.length === 2 && preview.kind === 'review' && !disabled
    ? managerId && goalId ? goalTaskPath(managerId, goalId, report[0]!, report[1]!, 'changes')
      : isNewViewPathname(pathname) ? newViewTaskPath(report[0]!, report[1]!, 'changes')
        : `${taskPath(report[0]!, report[1]!)}/changes`
    : undefined
  return {
    onDiff: reportChanges ? { to: `${reportChanges}?review=${reviewDraftVersion(preview)}`, state: { from: `${pathname}${search}${hash}` } } : undefined,
    links: [
      ...(preview.prUrl ? [{ label: 'PR diff', href: `${preview.prUrl.replace(/\/+$/, '')}/files`, external: true }] : []),
      ...(report?.length === 2 ? [{ label: 'Review report', href: `${taskPath(report[0]!, report[1]!)}/chat`, external: false }] : []),
      ...(preview.links ?? []).map((link) => ({ label: link.label, href: link.url, external: true })),
    ],
  }
}

/**
 * What a publishing question would publish, shown before the user picks: the review's one-line
 * finding, the recommended state and why, the exact body, and each draft item with file:line, its
 * text, severity and the hunk it sits on. Items are kept by default; a skipped one is left out of
 * the answer's `Post items:` line, so only the kept subset is posted.
 *
 * `fold` (a publishing card): the whole drafts section folds to one line with the severity counts;
 * the ticks live with the caller so folding never resets them.
 */
export function AskPreview({ preview, kept, onToggle, onSelectAll, edits, bodyKept = true, disabled, fold, revise, header, earlierThreads, revisions, stale }: AskPreviewProps) {
  const ids = previewItemIds(preview)
  const staleSet = new Set(stale?.items)
  const items = preview.items ?? []
  const { onDiff, links } = usePreviewLinks(preview, disabled)
  const reviewBody = hasReviewDraftBody(preview)
  const includeId = useId()
  const keptCount = ids.filter((id) => kept.has(id)).length
  const count = items.length > 0
    ? keptCount === items.length ? `${items.length} ${items.length === 1 ? 'comment' : 'comments'}` : `${keptCount} of ${items.length} comments kept`
    : undefined
  // Folding eases the section's height; the drafts it opens fade in (#2818).
  const section = useRef<HTMLElement>(null)
  const captureFold = useHeightTransition(section, fold?.open, (el, open) => (open ? el.querySelector<HTMLElement>(':scope > [data-slot="ask-preview-open"]') : null))
  const toggleFold = () => {
    captureFold()
    fold?.onToggle()
  }
  if (fold && !fold.open) {
    return (
      <section ref={section} data-slot="ask-preview" data-collapsed="true" aria-label="What would be posted" className="rounded-lg border border-border/70 bg-card text-label">
        <button
          type="button"
          data-slot="ask-preview-fold"
          aria-expanded={false}
          onClick={toggleFold}
          className="flex w-full items-center gap-2 px-3 py-2 text-left outline-none hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11"
        >
          <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-semibold text-foreground">What would be posted</span>
          <span data-slot="ask-preview-fold-summary" className="min-w-0 truncate text-soft-foreground">{items.length > 0 ? severitySummary(items) : 'the draft'}</span>
          {stale ? <span data-slot="ask-preview-fold-stale" className="shrink-0 text-warning">{stale.items.length} obsolete</span> : null}
          {items.length > 0 && keptCount < items.length ? <span data-slot="ask-preview-kept" className="ml-auto shrink-0 text-soft-foreground">{keptCount} of {items.length} kept</span> : null}
        </button>
      </section>
    )
  }
  const drafts = (
    <>
      {reviewBody ? (
        <ReviewBodyDraft body={preview.body} kept={bodyKept} disabled={disabled} onToggle={() => onToggle(REVIEW_BODY_DRAFT)} revise={revise} revisions={revisions} />
      ) : preview.kind !== 'review' && preview.body ? <PreviewBodyText body={preview.body} /> : null}
      {items.length > 0 ? (
        <ol data-slot="ask-preview-items" className="flex min-w-0 flex-col">
          {items.map((item, index) => (
            <PreviewItem key={ids[index]} id={ids[index]!} item={item} editedBody={edits?.get(ids[index]!)} kept={kept.has(ids[index]!)} disabled={disabled} onToggle={onToggle} revise={revise} revisions={revisions}
              obsolete={stale && staleSet.has(draftWhere(item) ?? '') ? stale.unsure ? 'unsure' : 'stale' : undefined} />
          ))}
        </ol>
      ) : null}
    </>
  )
  return (
    <section ref={section} data-slot="ask-preview" data-collapsed={fold ? 'false' : undefined} aria-label="What would be posted" className={cn('flex min-w-0 flex-col gap-3 text-label', !fold && 'mb-3 rounded-lg border border-border/70 bg-card p-3 sm:p-4')}>
      <header className="flex min-w-0 flex-col gap-2">
        {fold ? (
          <button
            type="button"
            data-slot="ask-preview-fold"
            aria-expanded={true}
            onClick={toggleFold}
            className="flex items-center gap-2 rounded py-0.5 text-left outline-none hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11"
          >
            <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="font-semibold text-foreground">What would be posted</span>
            {count ? <span data-slot="ask-preview-count" className="text-soft-foreground">{count}</span> : null}
            <span className="ml-auto shrink-0 text-micro font-medium text-muted-foreground">Fold</span>
          </button>
        ) : (
          <p className="flex flex-wrap items-baseline gap-x-2 text-soft-foreground">
            <span className="font-semibold text-foreground">What would be posted</span>
            {count ? <span data-slot="ask-preview-count">{count}</span> : null}
          </p>
        )}
        {header}
      </header>
      {/* What a fold opens: one body, so it fades in as one. */}
      <div data-slot="ask-preview-open" className="flex min-w-0 flex-col gap-3">
      {stale ? <StaleWarning stale={stale} /> : null}
      {preview.summary ? (
        preview.kind === 'review'
          ? <ReviewDraftText text={preview.summary} slot="ask-preview-summary" />
          : <p data-slot="ask-preview-summary" className="break-words text-foreground">{preview.summary}</p>
      ) : null}
      {preview.recommendation ? (
        <p data-slot="ask-preview-recommendation" className="break-words text-muted-foreground">
          <span className="font-medium text-foreground">Recommended{preview.recommendation.state ? `: ${STATE_LABEL[preview.recommendation.state]}` : ''}</span>
          {' — '}{preview.recommendation.reason}
        </p>
      ) : null}
      {links.length > 0 || onDiff ? (
        <p data-slot="ask-preview-links" className="flex flex-wrap gap-x-3 gap-y-1">
          {onDiff ? (
            <Link {...onDiff} className="font-medium text-foreground underline underline-offset-4">
              Review on diff
            </Link>
          ) : null}
          {links.map((link, index) => link.external ? (
            <a key={index} href={link.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4">
              {link.label}<ExternalLinkIcon aria-hidden="true" className="size-3" />
            </a>
          ) : (
            <Link key={index} to={link.href} className="font-medium text-foreground underline underline-offset-4">{link.label}</Link>
          ))}
        </p>
      ) : null}
      {onSelectAll ? (
        <div role="group" aria-labelledby={includeId} className="flex min-w-0 flex-col gap-1">
          {/* Sentence case and quiet text actions: a label, not a banner (item-86672d). */}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <h3 id={includeId} className="text-label font-medium text-foreground">What to include</h3>
            <div data-slot="ask-preview-select" className="flex shrink-0 items-center gap-4">
              <button type="button" disabled={disabled} className={TEXT_ACTION} onClick={() => onSelectAll(true)}>Select all</button>
              <button type="button" disabled={disabled} className={TEXT_ACTION} onClick={() => onSelectAll(false)}>Select none</button>
            </div>
          </div>
          {drafts}
        </div>
      ) : drafts}
      {revise && (items.length > 0 || reviewBody) ? <RevisionActions revise={revise} inline={items.length > 0} /> : null}
      {earlierThreads}
      </div>
    </section>
  )
}

// One surface: drafts sit on the card, parted by soft dividers, no box in a box (item-86672d). A skipped
// draft dims (never strikes through) and stays readable; one being revised wears a soft tint.
const DRAFT_CARD = 'flex min-w-0 flex-col gap-2 border-t border-border/50 py-3 transition-colors motion-reduce:transition-none'
const DRAFT_SKIPPED = 'text-muted-foreground'
const DRAFT_REVISING = '-mx-2 rounded-md border-transparent bg-info/5 px-2'
const TEXT_ACTION = 'rounded text-label text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 pointer-coarse:min-h-11'
const REVISE_BUTTON = 'ml-auto inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-micro font-medium whitespace-nowrap text-muted-foreground outline-none hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 pointer-coarse:min-h-11'

export const STATE_LABEL = { comment: 'Comment', approve: 'Approve', 'request-changes': 'Request changes' } as const

function PreviewBodyText({ body }: { body: string }) {
  return <div data-slot="ask-preview-body" className="max-h-64 overflow-auto rounded bg-muted px-2 py-1.5 whitespace-pre-wrap break-words text-foreground">{body}</div>
}

function ReviewBodyDraft({ body, kept, disabled, onToggle, revise, revisions }: {
  body: string
  kept: boolean
  disabled: boolean
  onToggle: () => void
  revise: PreviewRevise | undefined
  revisions?: DraftRevisions | undefined
}) {
  const [revising, setRevising] = useState(() => (revise?.notes[REVIEW_BODY_DRAFT] ?? '') !== '')
  const mark = useDraftMark(REVIEW_BODY_DRAFT, revisions)
  return (
    <div data-slot="ask-preview-review-body" data-kept={kept} data-revision={mark.state} className={cn(DRAFT_CARD, !kept && DRAFT_SKIPPED, mark.state === 'revising' && DRAFT_REVISING)}>
      <header className="flex min-w-0 flex-nowrap items-center gap-2">
        <label className="inline-flex shrink-0 items-center gap-1.5 font-medium text-foreground pointer-coarse:min-h-11">
          <input type="checkbox" aria-label="Post review summary" checked={kept} disabled={disabled} onChange={onToggle} className="size-4 accent-primary" />
          Review summary
        </label>
        {mark.node}
        {revise ? (
          <button type="button" data-slot="ask-preview-revise-body" className={REVISE_BUTTON} aria-label="Revise review body" aria-expanded={revising} disabled={disabled || revise.sending} onClick={() => setRevising((value) => !value)}>
            <PencilIcon aria-hidden="true" className="size-3" />Revise
          </button>
        ) : null}
      </header>
      {mark.earlier !== undefined ? <EarlierText text={mark.earlier} /> : <ReviewDraftText text={body} slot="ask-preview-body" className={cn(!kept && 'text-muted-foreground')} />}
      {revise && revising ? <ReviseNote id={REVIEW_BODY_DRAFT} revise={revise} slot="ask-preview-revise-body-note" label="What should change in the review body" placeholder="What should change in the review body?" /> : null}
    </div>
  )
}

/** A note field opened by its own quiet button; the text lives with the caller so a fold keeps it. */
export function ReviseNote({ id, revise, label, placeholder, slot }: { id: string; revise: PreviewRevise; label: string; placeholder: string; slot: string }) {
  return (
    <Textarea
      rows={2}
      data-slot={slot}
      aria-label={label}
      placeholder={placeholder}
      value={revise.notes[id] ?? ''}
      onChange={(event) => revise.onNote(id, event.target.value)}
      className="min-h-14 text-label"
    />
  )
}

/** "Redo drafts" (a note for the whole set), and the one Send that carries every note at once. */
export function RevisionActions({ revise, inline, box = false }: { revise: PreviewRevise; inline: boolean; box?: boolean }) {
  const [open, setOpen] = useState(() => (revise.notes[REVISE_ALL] ?? '') !== '')
  const ready = hasReviseNotes(revise.notes)
  const count = Object.entries(revise.notes).filter(([, note]) => note.trim() !== '').length
  if (!inline && !ready) return null
  return (
    <div data-slot="ask-preview-revise" className="flex flex-col gap-2">
      {open ? <ReviseNote id={REVISE_ALL} revise={revise} slot="ask-preview-revise-all-note" label="A revision note for all drafts" placeholder="What should change across all drafts? The task redoes them." /> : null}
      <div className="flex flex-wrap items-center gap-2">
        {open || !inline ? null : (
          <Button type="button" size="sm" variant="ghost" data-slot="ask-preview-revise-all" className={box ? cn(BOX_ACTION, '-ml-2.5') : 'text-muted-foreground'} onClick={() => setOpen(true)}>
            <RotateCcwIcon aria-hidden="true" />Redo {box ? 'all ' : ''}drafts
          </Button>
        )}
        {ready ? (
          <Button type="button" size="sm" variant="outline" data-slot="ask-preview-revise-send" className={box ? BOX_TARGET : undefined} disabled={revise.sending} onClick={revise.onSend}>
            {revise.sending ? 'Sending…' : `Ask for a revision${count > 1 ? ` (${count} notes)` : ''}`}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

function PreviewItem({ id, item, editedBody, kept, disabled, onToggle, revise, revisions, obsolete }: {
  id: string
  item: NonNullable<QuestionPreview['items']>[number]
  editedBody?: string | undefined
  kept: boolean
  disabled: boolean
  onToggle: (id: string) => void
  revise?: PreviewRevise | undefined
  revisions?: DraftRevisions | undefined
  /** The last publish found this comment's line gone from the diff ('unsure': GitHub named none). */
  obsolete?: 'stale' | 'unsure' | undefined
}) {
  const [revising, setRevising] = useState(() => (revise?.notes[id] ?? '') !== '')
  const mark = useDraftMark(id, revisions)
  const label = useId()
  const phone = useMediaQuery(PHONE_QUERY)
  const where = draftWhere(item)
  return (
    <li data-slot="ask-preview-item" data-item={id} data-kept={kept} data-revision={mark.state} data-obsolete={obsolete} className={cn(DRAFT_CARD, !kept && DRAFT_SKIPPED, mark.state === 'revising' && DRAFT_REVISING)}>
      <header data-slot="ask-preview-item-header" className="flex min-w-0 flex-nowrap items-center gap-2">
        <label className="inline-flex shrink-0 items-center gap-1.5 font-medium text-foreground pointer-coarse:min-h-11">
          <input
            type="checkbox"
            checked={kept}
            disabled={disabled}
            aria-describedby={label}
            data-slot="ask-preview-keep"
            onChange={() => onToggle(id)}
            className="size-4 accent-primary"
          />
          Post
        </label>
        {where && !phone ? (
          <ReviewDraftLocation id={label} where={where} />
        ) : !where ? <span id={label} className="sr-only">Item {id}</span> : null}
        {item.severity ? <span data-slot="ask-preview-severity" className="shrink-0 rounded-full bg-muted px-1.5 py-px text-micro font-medium text-muted-foreground">{item.severity}</span> : null}
        {mark.node}
        {revise ? (
          <button
            type="button"
            data-slot="ask-preview-revise-item"
            aria-expanded={revising}
            aria-label={`Revise item ${id}`}
            onClick={() => setRevising((value) => !value)}
            className={REVISE_BUTTON}
          >
            <PencilIcon aria-hidden="true" className="size-3" />Revise
          </button>
        ) : null}
      </header>
      {/* Phone: the path gets its own row, middle-truncated, full path on tap (item-86672d). */}
      {where && phone ? <div data-slot="ask-preview-where-row" className="flex min-w-0"><ReviewDraftLocation id={label} where={where} /></div> : null}
      {obsolete ? (
        <p data-slot="ask-preview-item-obsolete" className="flex items-center gap-1.5 text-label text-warning">
          <TriangleAlertIcon aria-hidden="true" className="size-3.5 shrink-0" />
          {obsolete === 'unsure' ? 'May be obsolete: GitHub could not place one of these lines.' : 'Obsolete: this line is no longer in the pull request diff.'}
        </p>
      ) : null}
      {editedBody !== undefined ? <p className="text-meta text-muted-foreground">Edited</p> : null}
      {mark.earlier !== undefined ? <EarlierText text={mark.earlier} /> : <ReviewDraftText text={editedBody ?? item.body} slot="ask-preview-text" className={cn(!kept && 'text-muted-foreground')} />}
      {item.hunk ? (
        <details data-slot="ask-preview-hunk">
          <summary className="cursor-pointer text-muted-foreground">Diff hunk</summary>
          <HunkDiff hunk={item.hunk} file={item.file} line={item.line} />
        </details>
      ) : null}
      {revise && revising ? <ReviseNote id={id} revise={revise} slot="ask-preview-revise-note" label={`What should change in item ${id}`} placeholder="What should change in this comment?" /> : null}
    </li>
  )
}

/** One draft's revision mark and its own v1 · v2: the earlier text replaces the shown one while v1 is pressed. */
export function useDraftMark(id: string, revisions: DraftRevisions | undefined) {
  const [showEarlier, setShowEarlier] = useState(false)
  const revisingNow = revisions?.revising?.has(id) ?? false
  const previous = revisions?.previous?.get(id)
  const revised = !revisingNow && previous !== undefined
  const earlier = revised && showEarlier && previous !== null ? previous : undefined
  return {
    state: revisingNow ? 'revising' as const : revised ? 'revised' as const : undefined,
    earlier,
    node: <DraftRevisionMark revising={revisingNow} revised={revised} showingEarlier={previous === null || previous === undefined ? null : showEarlier} onShowEarlier={setShowEarlier} />,
  }
}

export function EarlierText({ text }: { text: string }) {
  return <ReviewDraftText text={text} slot="ask-preview-earlier" className="text-muted-foreground" />
}

/**
 * A draft's hunk through the Changes tab's renderer: gutters, green/red rows and syntax colour. A
 * bare hunk without its `@@` header gets one at the item's line, so the parser keeps every row.
 */
export function HunkDiff({ hunk, file, line }: { hunk: string; file?: string | undefined; line?: number | undefined }) {
  const files = useMemo<DiffFileChange[]>(() => [hunkFile(hunk, file, line)], [hunk, file, line])
  return <Diff files={files} wrap className="mt-1 text-micro [&_[data-slot=diff-totals]]:hidden" />
}

export function hunkFile(hunk: string, file: string | undefined, line: number | undefined): DiffFileChange {
  const lines = hunk.replace(/\n+$/, '').split('\n')
  const body = lines.filter((text) => !/^(diff --git|index |--- |\+\+\+ |@@ )/.test(text))
  const adds = body.filter((text) => text.startsWith('+')).length
  const dels = body.filter((text) => text.startsWith('-')).length
  const start = Math.max(1, line ?? 1)
  const patch = lines.some((text) => text.startsWith('@@ '))
    ? hunk
    : `@@ -${start},${body.length - adds} +${start},${body.length - dels} @@\n${lines.join('\n')}`
  return { path: file ?? 'diff', status: 'modified', adds, dels, patch }
}
