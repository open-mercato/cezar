import { isImageAttachmentName } from '@open-mercato/cezar-api-client'

import { cn } from '@/lib/utils'
import { AttachmentPreview } from './attachment-preview'

export interface ChatAttachment {
  url: string
  file: string
  name?: string | undefined
}

/** A sent message's attachments, through the same row and lightbox as the composer. */
export function ChatAttachments({ attachments, surface }: {
  attachments: readonly ChatAttachment[]
  surface: 'manager' | 'task'
}) {
  if (attachments.length === 0) return null
  const manager = surface === 'manager'
  return (
    <div data-slot={manager ? 'manager-attachments' : 'user-images'} className={cn('flex justify-end', manager ? 'max-w-[80%]' : 'mt-2')}>
      <AttachmentPreview
        className="justify-end"
        slots={{ file: manager ? 'manager-file' : 'user-file' }}
        items={attachments.map(({ url, file, name }) => {
          const isImage = isImageAttachmentName(file)
          return {
            key: url,
            name: name ?? file,
            isImage,
            ...(isImage ? { src: url } : { href: url, download: name ?? (manager ? file : true) }),
          }
        })}
      />
    </div>
  )
}
