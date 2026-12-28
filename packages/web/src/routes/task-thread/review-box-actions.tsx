import { ExternalLinkIcon, FileDiffIcon, FileTextIcon, RotateCcwIcon, Trash2Icon } from 'lucide-react'
import { useId, type ReactNode } from 'react'
import { Link } from 'react-router'

import type { QuestionPreview, QuestionReviewState } from '@open-mercato/cezar-api-client'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import { usePreviewLinks } from './ask-preview'
import { normalizeReviewPreview } from './draft-selection'
import { BOX_BUTTON, BoxMenu, MENU_ROW, MenuText, STATE_ICON, useReviewBox } from './review-box'
import { reviewPostContent, reviewPostLabel, reviewStateLabel } from './review-state'
import { ReviewStateGroup } from './review-state-group'

/** The read-only places a review points to; an older version has no matching diff page. */
function BoxLinks({ preview, older = false }: { preview: QuestionPreview; older?: boolean }) {
  const { onDiff, links } = usePreviewLinks(preview, older)
  const commit = preview.reviewHeadSha
  return (
    <>
      {onDiff ? <Link {...onDiff} className={MENU_ROW}><FileDiffIcon aria-hidden="true" /><MenuText>Review on diff</MenuText></Link> : null}
      {links.map((link, index) => link.external
        ? <a key={index} href={link.href} target="_blank" rel="noreferrer" className={MENU_ROW}><ExternalLinkIcon aria-hidden="true" /><MenuText>{link.label}</MenuText></a>
        : <Link key={index} to={link.href} className={MENU_ROW}><FileTextIcon aria-hidden="true" /><MenuText>{link.label}</MenuText></Link>)}
      {commit ? <p className="px-3 py-1.5 text-label text-muted-foreground" title={commit}>Reviewed commit <code>{commit.slice(0, 12)}</code></p> : null}
    </>
  )
}

const MenuRule = () => <div className="mx-3 my-1 h-px bg-border" />

/** The ⋯ of a box that is posting, revising or failed: nothing here changes the review. */
export function BoxReadMenu({ preview: raw, children }: { preview: QuestionPreview | undefined; children?: ReactNode }) {
  const box = useReviewBox()!
  const preview = normalizeReviewPreview(raw)
  const linked = Boolean(preview && (preview.prUrl || preview.report || preview.links?.length || preview.reviewHeadSha))
  if (!children && !linked) return null
  return (
    <BoxMenu phone={box.phone}>
      {children}
      {children && linked ? <MenuRule /> : null}
      {preview && linked ? <BoxLinks preview={preview} /> : null}
    </BoxMenu>
  )
}

/** The review box's footer: the review state in one tap, one post button, the rest behind ⋯. */
export function BoxPublishActions({ preview, older, state, onState, keptCount, body, threadCount, disabled, posting, publicationPaused, onPost, onDecline, onRereview, onReviseStale, rereviewBusy, rereviewDisabled, extra }: {
  preview: QuestionPreview
  /** An earlier version is shown, read only. */
  older: boolean
  state: QuestionReviewState
  onState: (state: QuestionReviewState) => void
  keptCount: number
  body: boolean
  threadCount: number
  disabled: boolean
  posting: boolean
  publicationPaused: boolean
  onPost: () => void
  onDecline: () => void
  onRereview?: (() => void) | undefined
  onReviseStale?: (() => void) | undefined
  rereviewBusy?: boolean
  rereviewDisabled?: boolean
  /** A stale card's way on (Next). */
  extra?: ReactNode
}) {
  const box = useReviewBox()!
  const contentId = useId()
  const postLabel = reviewPostLabel(state, keptCount, body, threadCount)
  const postable = keptCount > 0 || body || state === 'approve'
  const locked = disabled || publicationPaused
  const post = (
    <Button type="button" data-slot="ask-post-selected" disabled={locked || !postable} aria-busy={posting || undefined}
      aria-label={posting ? undefined : onReviseStale ? `Post the others: ${postLabel}` : postLabel} aria-describedby={postable ? undefined : contentId}
      variant={onReviseStale ? 'outline' : 'primary'} onClick={onPost}
      className={cn(BOX_BUTTON, 'max-md:flex-1 max-md:px-2.5 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100')}>
      {posting ? 'Posting…' : (
        <span className="flex min-w-0 flex-col items-center py-1 leading-tight">
          <span className="truncate">{onReviseStale ? 'Post the others' : reviewStateLabel(state)}</span>
          <span id={contentId} className="max-w-full text-center text-meta leading-tight font-medium text-balance whitespace-normal opacity-85">{postable ? reviewPostContent(keptCount, body, threadCount) : 'Select something to post'}</span>
        </span>
      )}
    </Button>
  )
  const menu = (
    <BoxMenu phone={box.phone} disabled={posting}>
      {onRereview && !onReviseStale ? (
        <button type="button" data-slot="ask-rereview" aria-label="Re-review at the current PR head" className={MENU_ROW} disabled={rereviewDisabled} aria-busy={rereviewBusy || undefined} onClick={onRereview}>
          <RotateCcwIcon aria-hidden="true" /><MenuText hint="Check again at the newest commit">Re-review</MenuText>
        </button>
      ) : null}
      {box.phone || onReviseStale ? box.skip?.('menu') : null}
      {box.phone || onReviseStale ? (
        <button type="button" data-slot="ask-dont-post" aria-label="Discard review (post nothing)" className={MENU_ROW} disabled={locked} onClick={onDecline}>
          <Trash2Icon aria-hidden="true" /><MenuText hint="Posts nothing">Discard</MenuText>
        </button>
      ) : null}
      {box.dismiss?.('menu')}
      <MenuRule />
      <BoxLinks preview={preview} older={older} />
    </BoxMenu>
  )
  return (
    <div data-slot="ask-publish-actions" className="@container min-w-0">
      {/* A wide box fits the switcher beside the buttons; otherwise it takes its own row. */}
      <div className="flex min-w-0 flex-col gap-2 @min-[50rem]:flex-row @min-[50rem]:items-center">
        <ReviewStateGroup state={state} onState={onState} disabled={locked} className="flex min-w-0 rounded-xl bg-muted @min-[50rem]:flex-1"
          buttonClass={(value, checked) => cn(
            'relative isolate inline-flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-xl px-1.5 text-label font-semibold whitespace-nowrap outline-none transition-colors before:absolute before:inset-[3px] before:-z-10 before:rounded-[9px] focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:min-h-11 pointer-coarse:min-h-11 motion-reduce:transition-none md:text-ui',
            value === 'request-changes' && 'flex-[1.35]',
            checked ? 'text-foreground before:bg-card before:shadow-sm' : 'text-muted-foreground hover:text-foreground',
          )}
          label={({ value, label }, checked) => {
            const { icon: Icon, className } = STATE_ICON[value]
            return <><Icon aria-hidden="true" className={cn('size-4 shrink-0 @max-[20rem]:hidden', checked && className)} />{label}</>
          }} />
        <div data-slot="ask-publish-buttons" className="flex min-w-0 flex-wrap items-center gap-1.5">
          {onReviseStale ? (
            <Button type="button" data-slot="ask-revise-stale" disabled={rereviewDisabled} aria-busy={rereviewBusy || undefined} className={cn(BOX_BUTTON, 'max-md:w-full')} onClick={onReviseStale}>
              {rereviewBusy ? 'Revising the comments…' : 'Revise comments for the new changes'}
            </Button>
          ) : null}
          {post}
          {extra}
          {box.phone || onReviseStale ? null : (
            <Button type="button" variant="ghost" data-slot="ask-dont-post" aria-label="Discard review (post nothing)" disabled={locked} className={cn(BOX_BUTTON, 'px-3')} onClick={onDecline}>Discard</Button>
          )}
          {box.phone || onReviseStale ? null : box.skip?.('box')}
          {menu}
        </div>
      </div>
    </div>
  )
}
