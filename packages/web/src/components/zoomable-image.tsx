import { useState, type ImgHTMLAttributes } from 'react'

import { resolveApiUrl } from '@open-mercato/cezar-api-client'
import { ImageLightbox } from '@/components/image-lightbox'
import { cn } from '@/lib/utils'

/**
 * An image that enlarges to a full-screen lightbox on click (#image-zoom). Used for conversation
 * images — the agent's own screenshots and the user's attachments — so a thumbnail can be read
 * without leaving the thread, in the shared `ImageLightbox`.
 *
 * `src` is always a cockpit-served `/api/...` URL (the server persists them into the transcript
 * — `/api/runs/:id/images/…` — and `taskImages`/`runFileRawUrl` are the same origin), so the
 * project scope is applied HERE, at render time (multi-project spec, step 3.1): transcripts
 * store the unscoped legacy URL forever, and re-scoping on use keeps them valid under
 * `/api/p/<id>`. `apiPath` is the identity unscoped and skips already-scoped paths.
 */
export function ZoomableImage({
  src: rawSrc,
  alt = '',
  className,
  ...rest
}: {
  src: string
  alt?: string
  className?: string
} & Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'alt' | 'className' | 'onClick'>) {
  const [open, setOpen] = useState(false)
  const src = resolveApiUrl(rawSrc)

  return (
    <>
      <img
        {...rest}
        src={src}
        alt={alt}
        loading="lazy"
        onClick={() => setOpen(true)}
        className={cn('cursor-zoom-in', className)}
      />
      <ImageLightbox images={[{ src, alt }]} index={open ? 0 : null} onClose={() => setOpen(false)} />
    </>
  )
}
