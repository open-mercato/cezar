import { ChevronLeftIcon, ChevronRightIcon, XIcon } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import type { KeyboardEvent, MouseEvent } from 'react'

import { usePortalContainer } from '@/components/ui/portal-container'

export interface LightboxImage {
  src: string
  alt: string
}

/**
 * The one full-screen image preview: conversation images, pending composer attachments, sent
 * attachments. A Radix dialog rather than a bare portal so it stacks over another dialog (the
 * Say-something modal) — Escape closes only the lightbox, and a click in it is not "outside".
 * Click anywhere closes; ←/→ step through a gallery.
 */
export function ImageLightbox({ images, index, onIndexChange, onClose }: {
  images: readonly LightboxImage[]
  /** The open image, or null when closed. */
  index: number | null
  onIndexChange?: (index: number) => void
  onClose: () => void
}) {
  const portalContainer = usePortalContainer()
  const image = index === null ? undefined : images[index]
  const many = images.length > 1 && onIndexChange !== undefined
  const step = (delta: number) => {
    if (index === null || !onIndexChange) return
    onIndexChange((index + delta + images.length) % images.length)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (!many) return
    if (event.key === 'ArrowLeft') { event.preventDefault(); step(-1) }
    if (event.key === 'ArrowRight') { event.preventDefault(); step(1) }
  }
  const nav = (delta: number) => (event: MouseEvent) => { event.stopPropagation(); step(delta) }
  const round = 'absolute flex size-10 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80 focus-visible:outline-2 focus-visible:outline-white'
  const navClass = `${round} top-1/2 -translate-y-1/2`

  return (
    <DialogPrimitive.Root open={image !== undefined} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogPrimitive.Portal container={portalContainer}>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-sm" />
        <DialogPrimitive.Content
          data-slot="image-lightbox"
          aria-describedby={undefined}
          onKeyDown={onKeyDown}
          onClick={onClose}
          className="fixed inset-0 z-[100] flex cursor-zoom-out items-center justify-center p-4 outline-none"
        >
          <DialogPrimitive.Title className="sr-only">
            {many && index !== null ? `Image ${index + 1} of ${images.length}` : 'Image preview'}
          </DialogPrimitive.Title>
          {image ? (
            <img src={image.src} alt={image.alt} className="max-h-full max-w-full rounded-md object-contain shadow-2xl" />
          ) : null}
          <DialogPrimitive.Close aria-label="Close preview" className={`${round} top-4 right-4`} onClick={(event) => event.stopPropagation()}>
            <XIcon aria-hidden="true" className="size-5" />
          </DialogPrimitive.Close>
          {many ? (
            <>
              <button type="button" aria-label="Previous image" className={`${navClass} left-4`} onClick={nav(-1)}>
                <ChevronLeftIcon aria-hidden="true" className="size-5" />
              </button>
              <button type="button" aria-label="Next image" className={`${navClass} right-4`} onClick={nav(1)}>
                <ChevronRightIcon aria-hidden="true" className="size-5" />
              </button>
              <span data-slot="image-lightbox-counter" className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-3 py-1 text-xs text-white">
                {index! + 1} / {images.length}
              </span>
            </>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
