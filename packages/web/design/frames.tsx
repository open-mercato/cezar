import { useEffect, useRef, useState } from 'react'

import type { ResolvedTheme } from '@/lib/theme'

import type { MergePatch } from './patch'

/** What one frame shows. Frames are reused: a new target is applied through the frame's `__cezDesign.set`. */
export interface FrameTarget {
  component: string
  scenario: string
  theme: ResolvedTheme
  patch?: MergePatch
}

export function frameSrc(target: FrameTarget): string {
  const qs = new URLSearchParams({ mode: 'frame', component: target.component, scenario: target.scenario, theme: target.theme })
  if (target.patch && Object.keys(target.patch).length > 0) qs.set('patch', JSON.stringify(target.patch))
  return `/design/index.html?${qs.toString()}`
}

// Frames are served by this same design server; anything else is not a height report (CodeQL #163).
export function isTrustedDesignMessage(e: Pick<MessageEvent, 'origin'>, ownOrigin: string): boolean {
  return e.origin === ownOrigin
}

// Concurrency-capped iframe boot queue: the very first iframe warms Vite's module graph solo
// (concurrency 1) so it never contends with sibling requests; once warm, up to 4 visible
// iframes boot concurrently.
let activeIframeBoots = 0
let warmedUp = false
const bootQueue: Array<() => void> = []

function drainBootQueue() {
  const limit = warmedUp ? 4 : 1
  while (activeIframeBoots < limit && bootQueue.length > 0) {
    const start = bootQueue.shift()!
    activeIframeBoots += 1
    start()
  }
}

export function resetIframeBootQueue(): void {
  activeIframeBoots = 0
  warmedUp = false
  bootQueue.length = 0
}

export function enqueueIframeBoot(onStart: () => void): (didFinish: boolean) => void {
  let started = false
  let released = false
  const run = () => {
    started = true
    onStart()
  }
  bootQueue.push(run)
  drainBootQueue()

  return (didFinish: boolean) => {
    if (released) return
    released = true
    if (started) {
      if (didFinish) warmedUp = true
      activeIframeBoots = Math.max(0, activeIframeBoots - 1)
      drainBootQueue()
    } else {
      const idx = bootQueue.indexOf(run)
      if (idx >= 0) bootQueue.splice(idx, 1)
    }
  }
}

const sameTarget = (a: FrameTarget, b: FrameTarget) =>
  a.component === b.component && a.scenario === b.scenario && a.theme === b.theme && JSON.stringify(a.patch ?? {}) === JSON.stringify(b.patch ?? {})

export function AutoIframe({
  target,
  width,
  frameId,
  title,
  zoom = 1,
}: {
  target: FrameTarget
  width: number
  frameId: string
  title: string
  zoom?: number
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined')
  const [mounted, setMounted] = useState(false)
  const [height, setHeight] = useState(220)
  const [sized, setSized] = useState(false)
  const releaseRef = useRef<((didFinish: boolean) => void) | null>(null)
  // The src is fixed at first mount; later targets go through the live frame's `set` (no reload).
  const [src, setSrc] = useState(() => frameSrc(target))
  const shownRef = useRef(target)

  useEffect(() => {
    if (visible) return
    const el = containerRef.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '250px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [visible])

  useEffect(() => {
    if (!visible) return
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined
    const release = enqueueIframeBoot(() => {
      setMounted(true)
      fallbackTimer = setTimeout(() => releaseRef.current?.(true), 5000)
    })
    releaseRef.current = (didFinish: boolean) => {
      if (fallbackTimer) clearTimeout(fallbackTimer)
      release(didFinish)
    }
    return () => {
      releaseRef.current?.(false)
      releaseRef.current = null
    }
  }, [visible])

  useEffect(() => {
    if (sameTarget(shownRef.current, target)) return
    // Typing in a control fires per keystroke; let it settle before re-rendering the frame.
    const timer = setTimeout(() => {
      shownRef.current = target
      const api = iframeRef.current?.contentWindow?.__cezDesign
      if (mounted && api) void api.set(target)
      else setSrc(frameSrc(target))
    }, 60)
    return () => clearTimeout(timer)
  }, [target, mounted])

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!isTrustedDesignMessage(e, window.location.origin)) return
      if (e.data?.type === 'cez-design-height' && e.data?.id === frameId && typeof e.data.height === 'number') {
        setHeight(Math.max(80, Math.ceil(e.data.height) + 2))
        setSized(true)
        releaseRef.current?.(true)
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [frameId])

  return (
    <div ref={containerRef} style={{ width: width * zoom, minHeight: height * zoom }}>
      <div style={{ width, zoom }}>
        {mounted ? (
          <iframe
            ref={iframeRef}
            name={frameId}
            title={title}
            src={src}
            data-sized={sized ? 'true' : 'false'}
            style={{ width, height }}
            className="block rounded-md border border-border bg-background"
          />
        ) : (
          <div data-slot="design-frame-placeholder" style={{ width, height }} className="rounded-md border border-border bg-card/50" />
        )}
      </div>
    </div>
  )
}
