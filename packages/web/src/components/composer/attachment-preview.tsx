import { useMemo } from 'react'

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'

import type { PendingAttachment } from './composer-attachments'

/** A text preview is capped so a large log can't stall the dialog. */
const TEXT_PREVIEW_LIMIT = 20_000

const TEXT_TYPES = /^(text\/|application\/(json|xml|x-yaml|yaml|x-sh|javascript|typescript))/

function decodeText(attachment: PendingAttachment): string | null {
  if (!TEXT_TYPES.test(attachment.mediaType)) return null
  try {
    const bytes = Uint8Array.from(atob(attachment.data.slice(0, Math.ceil(TEXT_PREVIEW_LIMIT / 3) * 4)), (c) => c.charCodeAt(0))
    return new TextDecoder().decode(bytes)
  } catch {
    return null
  }
}

/** Opens a staged attachment from the composer: the image full size, or a text file's contents. */
export function AttachmentPreviewDialog({ attachment, onOpenChange }: { attachment: PendingAttachment | null; onOpenChange: (open: boolean) => void }) {
  const text = useMemo(() => (attachment && !attachment.isImage ? decodeText(attachment) : null), [attachment])
  return (
    <Dialog open={attachment !== null} onOpenChange={onOpenChange}>
      {attachment ? (
        <DialogContent data-slot="attachment-preview" className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)] sm:max-w-3xl">
          <div className="min-w-0 pr-6">
            <DialogTitle className="truncate text-sm">{attachment.name}</DialogTitle>
            <DialogDescription className="sr-only">Attachment preview</DialogDescription>
          </div>
          {attachment.isImage && attachment.preview ? (
            <img src={attachment.preview} alt={attachment.name} className="max-h-[75dvh] w-full rounded-md object-contain" />
          ) : text !== null ? (
            <pre className="min-h-0 overflow-auto rounded-md bg-muted/50 p-3 font-mono text-xs whitespace-pre-wrap break-words">{text}</pre>
          ) : (
            <p className="text-sm text-muted-foreground">No preview for this file type. It is sent as an attachment.</p>
          )}
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
