import { useEffect, useMemo, useRef, useState } from 'react'

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

import type { PendingAttachment } from './composer-attachments'

/** A text preview is capped so a large log can't stall the dialog. */
export const TEXT_PREVIEW_LIMIT = 20_000

const TEXT_TYPES = /^(text\/|application\/(json|xml|x-yaml|yaml|x-sh|javascript|typescript))/

/** Decoded bytes of a base64 string, without the padding. */
function base64ByteLength(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  return Math.floor((data.length * 3) / 4) - padding
}

/** The first TEXT_PREVIEW_LIMIT bytes as text; a multibyte character cut at the limit is dropped, not mangled. */
export function decodeTextPreview(attachment: Pick<PendingAttachment, 'mediaType' | 'data'>): { text: string; truncated: boolean } | null {
  if (!TEXT_TYPES.test(attachment.mediaType)) return null
  try {
    const truncated = base64ByteLength(attachment.data) > TEXT_PREVIEW_LIMIT
    const binary = atob(attachment.data.slice(0, Math.ceil(TEXT_PREVIEW_LIMIT / 3) * 4)).slice(0, TEXT_PREVIEW_LIMIT)
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
    // `stream: true` holds back an incomplete trailing sequence instead of emitting U+FFFD.
    return { text: new TextDecoder().decode(bytes, { stream: truncated }), truncated }
  } catch {
    return null
  }
}

/** Opens a staged attachment from the composer: the image full size, or a text file's contents. */
export function AttachmentPreviewDialog({ attachment, onOpenChange, returnFocusTo, modal = true, still = false }: {
  attachment: PendingAttachment | null
  onOpenChange: (open: boolean) => void
  /** Where focus lands on close. */
  returnFocusTo?: () => HTMLElement | null
  /** Non-modal: no overlay, no focus trap, no focus steal on open (design scenarios stack several). */
  modal?: boolean
  /** No open animation, so a capture shows the settled dialog. */
  still?: boolean
}) {
  // Keep the last attachment while the dialog animates closed, then let it (and its bytes) go.
  const [shown, setShown] = useState(attachment)
  if (attachment && attachment !== shown) setShown(attachment)
  const open = attachment !== null
  const openRef = useRef(open)
  openRef.current = open
  const release = () => {
    if (!openRef.current) setShown(null)
  }
  const text = useMemo(() => (shown && !shown.isImage ? decodeTextPreview(shown) : null), [shown])
  return (
    <Dialog open={open} onOpenChange={onOpenChange} modal={modal}>
      {shown ? (
        <DialogContent
          data-slot="attachment-preview"
          className={cn('max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-3xl', still && 'data-[state=open]:animate-none')}
          onOpenAutoFocus={(event) => {
            if (!modal) event.preventDefault()
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            const target = returnFocusTo?.()
            if (target?.isConnected) target.focus({ preventScroll: true })
          }}
        >
          <ReleaseOnUnmount release={release} />
          <div className="min-w-0 pr-6">
            <DialogTitle className="truncate text-sm">{shown.name}</DialogTitle>
            <DialogDescription className="sr-only">Attachment preview</DialogDescription>
          </div>
          {shown.isImage && shown.preview ? (
            <img src={shown.preview} alt={shown.name} className="max-h-[75dvh] w-full rounded-md object-contain" />
          ) : text !== null ? (
            <pre className="min-h-0 overflow-auto rounded-md bg-muted/50 p-3 font-mono text-xs whitespace-pre-wrap break-words">{text.text}</pre>
          ) : (
            <p className="text-sm text-muted-foreground">No preview for this file type. It is sent as an attachment.</p>
          )}
          {text?.truncated ? (
            <p data-slot="attachment-preview-truncated" className="text-xs text-muted-foreground">
              Showing the first {TEXT_PREVIEW_LIMIT / 1000} KB. The whole file is sent.
            </p>
          ) : null}
        </DialogContent>
      ) : null}
    </Dialog>
  )
}

/** Unmounts when the dialog's exit animation has finished (Radix Presence), which is when the kept attachment can go. */
function ReleaseOnUnmount({ release }: { release: () => void }) {
  const ref = useRef(release)
  ref.current = release
  useEffect(() => () => ref.current(), [])
  return null
}
