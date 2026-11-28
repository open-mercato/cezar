import { ArrowUpRightIcon, FileIcon, MousePointerClickIcon, TextQuoteIcon } from 'lucide-react'
import { createContext, useContext } from 'react'
import { useParams } from 'react-router'

import { IconTooltip } from '@/components/ui/icon-tooltip'
import { Link } from '@/lib/project-router'
import { cn } from '@/lib/utils'

import type { ReviewItem } from './diff-comments'

/** Jumps a sent quote card back to the message it quotes — provided by the view that can scroll
 *  to it (the task thread, the manager chat). Absent, or a quote with no `ref`: no button. */
export const QuoteJumpContext = createContext<((item: ReviewItem) => void) | undefined>(undefined)

/**
 * A sent review, as the transcript shows it: one card per comment — the file (a link that opens
 * the Changes tab at that line), the code it was left on, and the note, each visibly its own part.
 * As plain Markdown the three ran together, and the note read as more of the quoted code.
 *
 * The link is built from the route's task id; outside a task route (a fixture, a preview) the
 * path is plain text rather than a link to nowhere.
 */
export function ReviewCommentsBlock({ items }: { items: readonly ReviewItem[] }) {
  const { id } = useParams<{ id: string }>()
  const jump = useContext(QuoteJumpContext)
  return (
    <div data-slot="review-comments" className="mt-1 flex flex-col gap-2 text-left">
      <p className="text-label font-medium text-muted-foreground">
        {items.length} {items.length === 1 ? 'comment' : 'comments'} {whereLabel(items)}
      </p>
      {items.map((item, index) => item.quote ? (
        <div
          key={index}
          data-slot="review-comment"
          data-kind="quote"
          className="overflow-hidden rounded-lg border border-border bg-background/60"
        >
          <div className="flex min-w-0 items-center gap-1.5 border-b border-border/60 px-2.5 py-1.5 text-label text-muted-foreground">
            <TextQuoteIcon aria-hidden="true" className="size-3.5 shrink-0" />
            <span>On the agent’s reply</span>
            {jump && item.ref !== undefined ? (
              <button
                type="button"
                data-slot="review-comment-jump"
                aria-label={`Jump to the message quoted: ${quoteLabel(item.excerpt)}`}
                onClick={() => jump(item)}
                className="ml-auto flex shrink-0 items-center gap-1 rounded px-1 text-foreground underline-offset-2 hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                Jump to message
                <ArrowUpRightIcon aria-hidden="true" className="size-3.5" />
              </button>
            ) : null}
          </div>
          <blockquote
            data-slot="review-comment-quote"
            className={cn(
              'max-h-48 overflow-auto bg-muted/40 px-2.5 py-1.5 text-label leading-[1.6] break-words whitespace-pre-wrap text-muted-foreground',
              item.body !== '' && 'border-b border-border/60',
            )}
          >
            {item.excerpt}
          </blockquote>
          {item.body !== '' ? (
            <p data-slot="review-comment-body" className="px-2.5 py-2 break-words whitespace-pre-wrap text-foreground">
              {item.body}
            </p>
          ) : null}
        </div>
      ) : (
        <div
          key={index}
          data-slot="review-comment"
          className="overflow-hidden rounded-lg border border-border bg-background/60"
        >
          <div className="flex min-w-0 items-center gap-1.5 border-b border-border/60 px-2.5 py-1.5 text-label">
            {item.asset ? (
              <MousePointerClickIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <FileIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            {id ? (
              <IconTooltip label={`Open ${item.path} on the ${item.asset ? 'Assets' : 'Changes'} tab`}>
                <Link
                  to={item.asset ? assetCommentTarget(id, item.path) : reviewTarget(id, item)}
                  className="min-w-0 truncate font-mono font-medium text-foreground underline-offset-2 hover:underline"
                >
                  {item.path}
                </Link>
              </IconTooltip>
            ) : (
              <span className="min-w-0 truncate font-mono font-medium">{item.path}</span>
            )}
            {item.asset ? (
              <span data-slot="review-comment-element" className="min-w-0 truncate text-muted-foreground">
                · element <span className="font-mono">{item.asset.selector}</span>
              </span>
            ) : (
              <span className="shrink-0 text-muted-foreground">· {item.label}</span>
            )}
          </div>
          {item.excerpt !== '' ? (
            <pre
              data-slot="review-comment-code"
              className="max-h-48 overflow-auto border-b border-border/60 bg-muted/40 px-2.5 py-1.5 font-mono text-label leading-[1.6] whitespace-pre text-muted-foreground"
            >
              {item.excerpt}
            </pre>
          ) : null}
          <p data-slot="review-comment-body" className="px-2.5 py-2 break-words whitespace-pre-wrap text-foreground">
            {item.body}
          </p>
        </div>
      ))}
    </div>
  )
}

/** The passage's start on one line, so every card's jump button has its own accessible name. */
function quoteLabel(excerpt: string): string {
  const flat = excerpt.replace(/\s+/g, ' ').trim()
  return flat.length <= 40 ? flat : `${flat.slice(0, 40).trimEnd()}…`
}

function whereLabel(items: readonly ReviewItem[]): string {
  const quotes = items.filter((item) => item.quote).length
  if (quotes > 0) return quotes === items.length ? 'on the reply' : 'on the reply and changes'
  const assets = items.filter((item) => item.asset).length
  if (assets === 0) return 'on the diff'
  return assets === items.length ? (assets === 1 ? 'on an asset' : 'on assets') : 'on the diff and assets'
}

/** The Assets tab, opened on the asset a comment is pinned to. */
export function assetCommentTarget(runId: string, asset: string): string {
  return `/tasks/${runId}/assets/${encodeURIComponent(asset)}`
}

/** The Changes tab, asked to reveal this comment (or line) — it reads these params on arrival. */
export function reviewTarget(
  runId: string,
  at: { path: string; side: 'old' | 'new'; line?: number; commentId?: string },
): string {
  const params = new URLSearchParams({ file: at.path, side: at.side })
  if (at.line !== undefined) params.set('line', String(at.line))
  if (at.commentId !== undefined) params.set('comment', at.commentId)
  return `/tasks/${runId}/changes?${params.toString()}`
}

/** The reveal target a Changes-tab URL asks for (`reviewTarget`'s inverse), if any. */
export function revealFromSearch(search: URLSearchParams):
  | { path: string; side: 'old' | 'new'; line?: number; commentId?: string }
  | undefined {
  const path = search.get('file')
  if (!path) return undefined
  const line = Number(search.get('line'))
  const comment = search.get('comment')
  return {
    path,
    side: search.get('side') === 'old' ? 'old' : 'new',
    ...(Number.isInteger(line) && line > 0 ? { line } : {}),
    ...(comment ? { commentId: comment } : {}),
  }
}
