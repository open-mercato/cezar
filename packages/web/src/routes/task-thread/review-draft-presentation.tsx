import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

import { Markdown } from './markdown'

export function ReviewDraftText({ text, slot, className }: { text: string; slot: string; className?: string }) {
  return (
    <div
      data-slot={slot}
      className={cn(
        'w-full min-w-0 max-w-[70ch] select-text text-body text-foreground',
        '[&>.thread-markdown]:leading-[1.7]! [&>.thread-markdown>:first-child]:mt-0! [&>.thread-markdown>:last-child]:mb-0! [&>.thread-markdown>p+p]:mt-3!',
        className,
      )}
    >
      <Markdown>{text}</Markdown>
    </div>
  )
}

export function ReviewDraftLocation({ id, where, className }: { id: string; where: string; className?: string | undefined }) {
  // Middle truncation: the directories give way first, the file name and :line stay whole.
  const lastSlash = where.lastIndexOf('/')
  const head = lastSlash > 0 ? where.slice(0, lastSlash + 1) : ''

  return (
    <Popover>
      <PopoverTrigger
        id={id}
        data-slot="ask-preview-where"
        data-truncate="middle"
        title={where}
        aria-label={where}
        className={cn('flex min-w-0 cursor-pointer items-center rounded font-mono text-micro whitespace-nowrap text-muted-foreground underline decoration-dotted underline-offset-2 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11 sm:text-meta', className)}
      >
        {head ? <span data-slot="ask-preview-where-head" className="min-w-[2ch] shrink-[1000] truncate">{head}</span> : null}
        {/* A file name too long on its own clips from its start, so the :line stays in sight. */}
        <span data-slot="ask-preview-where-tail" className="min-w-0 truncate [direction:rtl]"><bdi dir="ltr">{where.slice(head.length)}</bdi></span>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={12} aria-label="Full file path" className="max-w-[calc(100vw-1.5rem)] p-3">
        <code className="select-text text-label [overflow-wrap:anywhere]">{where}</code>
      </PopoverContent>
    </Popover>
  )
}
