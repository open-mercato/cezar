import { PaperclipIcon, XIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import { resolveApiUrl } from '@open-mercato/cezar-api-client'
import { ImageLightbox } from '@/components/image-lightbox'
import { cn } from '@/lib/utils'

export interface AttachmentPreviewItem {
  key: string
  /** The file's name; an image is labelled `image #N` instead. */
  name: string
  isImage: boolean
  /** Image source: a data URL while pending, a cockpit URL once sent. */
  src?: string | undefined
  /** A sent file's download link. */
  href?: string | undefined
  download?: string | boolean | undefined
  /** Extra control beside a removable item's chip (Say-something's "Keep as text"). */
  action?: ReactNode
}

/**
 * The one attachment row every chat shares: the composers (pending, removable) and the sent
 * messages (read-only). Removable items get a chip — `× image #1`, `× brief.md` — and every image
 * gets a numbered thumbnail that opens `ImageLightbox`, stepping through the row's images.
 */
export function AttachmentPreview({ items, onRemove, slots, className }: {
  items: readonly AttachmentPreviewItem[]
  /** Present on a composer: the chip removes. `chip` is the pressed chip, for focus hand-off. */
  onRemove?: (index: number, chip: HTMLElement) => void
  slots?: { file?: string }
  className?: string
}) {
  const [open, setOpen] = useState<number | null>(null)
  if (items.length === 0) return null
  const images = items.flatMap((item) => (item.isImage && item.src ? [{ item, src: resolveApiUrl(item.src) }] : []))
  const imageNumber = (item: AttachmentPreviewItem) => images.findIndex((image) => image.item === item) + 1
  const label = (item: AttachmentPreviewItem) => (item.isImage ? `image #${imageNumber(item)}` : item.name)

  const thumbnails = images.map(({ item, src }, index) => (
    <button
      key={item.key}
      type="button"
      data-slot="attachment-thumb"
      aria-label={`Preview image #${index + 1}`}
      title={item.name}
      onClick={() => setOpen(index)}
      className={cn(
        'relative shrink-0 cursor-zoom-in overflow-hidden rounded-md border border-border bg-muted/40',
        'focus-visible:outline-2 focus-visible:outline-ring',
        onRemove ? 'size-14' : 'h-24 w-32 md:h-28 md:w-40',
      )}
    >
      <img src={src} alt={item.name} loading="lazy" className={cn('size-full', onRemove ? 'object-cover' : 'object-contain')} />
      <span aria-hidden="true" className="absolute bottom-0.5 left-0.5 flex h-4 min-w-4 items-center justify-center rounded bg-black/70 px-1 text-[10px] font-medium text-white">
        {index + 1}
      </span>
    </button>
  ))

  const lightbox = (
    <ImageLightbox
      images={images.map(({ item, src }, index) => ({ src, alt: item.name || `image #${index + 1}` }))}
      index={open}
      onIndexChange={setOpen}
      onClose={() => setOpen(null)}
    />
  )

  if (onRemove) {
    return (
      <div data-slot="attachment-preview" className={cn('flex flex-col gap-2', className)}>
        <div className="flex flex-wrap items-center gap-1.5">
          {items.map((item, index) => (
            <span key={item.key} className="inline-flex h-7 max-w-[240px] items-center overflow-hidden rounded-md border border-border bg-muted/40 text-xs text-muted-foreground">
              <button
                type="button"
                data-slot="attachment-remove"
                aria-label={`Remove ${item.name}`}
                title="Remove"
                onClick={(event) => onRemove(index, event.currentTarget)}
                className="flex h-full items-center gap-1.5 px-2 hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <XIcon aria-hidden="true" className="size-3.5 shrink-0" />
                {item.isImage ? null : <PaperclipIcon aria-hidden="true" className="size-3 shrink-0" />}
                <span className="truncate">{label(item)}</span>
              </button>
              {item.action ? <span className="flex items-center pr-1.5">{item.action}</span> : null}
            </span>
          ))}
        </div>
        {thumbnails.length > 0 ? <div className="flex flex-wrap items-center gap-2">{thumbnails}</div> : null}
        {lightbox}
      </div>
    )
  }

  return (
    <div data-slot="attachment-preview" className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {items.map((item) => {
        if (item.isImage && item.src) return thumbnails[imageNumber(item) - 1]
        return (
          <a
            key={item.key}
            href={item.href}
            download={item.download}
            data-slot={slots?.file}
            className="inline-flex max-w-[220px] items-center gap-1.5 rounded-md border border-border bg-background/60 px-2 py-1 text-xs text-muted-foreground no-underline hover:text-foreground"
          >
            <PaperclipIcon aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="truncate">{item.name}</span>
          </a>
        )
      })}
      {lightbox}
    </div>
  )
}
