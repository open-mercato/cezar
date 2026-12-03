import { PaperclipIcon } from 'lucide-react'
import { isImageAttachmentName } from '@open-mercato/cezar-api-client'

import { ZoomableImage } from '@/components/zoomable-image'
import { cn } from '@/lib/utils'

export interface ChatAttachment {
  url: string
  file: string
  name?: string | undefined
}

export function ChatAttachments({ attachments, surface }: {
  attachments: readonly ChatAttachment[]
  surface: 'manager' | 'task'
}) {
  if (attachments.length === 0) return null
  const manager = surface === 'manager'
  return (
    <div data-slot={manager ? 'manager-attachments' : 'user-images'} className={cn('flex flex-wrap items-center justify-end gap-1.5', manager ? 'max-w-[80%]' : 'mt-2')}>
      {attachments.map(({ url, file, name }) => isImageAttachmentName(file) ? (
        <ZoomableImage key={url} src={url} alt={name ?? 'attached'} className="max-h-40 max-w-[220px] rounded-md border border-border object-contain" />
      ) : (
        <a
          key={url}
          href={url}
          download={name ?? (manager ? file : true)}
          data-slot={manager ? 'manager-file' : 'user-file'}
          className="inline-flex max-w-[220px] items-center gap-1.5 rounded-md border border-border bg-background/60 px-2 py-1 text-xs text-muted-foreground no-underline hover:text-foreground"
        >
          <PaperclipIcon aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">{name ?? file}</span>
        </a>
      ))}
    </div>
  )
}
