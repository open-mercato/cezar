/**
 * `scrollIntoView` without its side effect: it scrolls every clipping ancestor up to the page,
 * `overflow: hidden` ones included, so a layout box a few pixels too small shifts the whole app
 * (item-fd376e). These move only the one container that is meant to scroll.
 */

/** The nearest ancestor that scrolls on its own (`auto`/`scroll`), never a `hidden` or `clip` box. */
export function scrollParent(node: HTMLElement): HTMLElement | null {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent)
    if (overflowY === 'auto' || overflowY === 'scroll') return parent
  }
  return null
}

/** Scroll `container` vertically so `target` sits at the given block position; nothing else moves. */
export function scrollWithin(container: HTMLElement, target: HTMLElement, block: 'start' | 'center' = 'center'): void {
  const box = container.getBoundingClientRect()
  const rect = target.getBoundingClientRect()
  const offset = rect.top - box.top + container.scrollTop
  const top = block === 'start' ? offset : offset - (container.clientHeight - rect.height) / 2
  const max = Math.max(0, container.scrollHeight - container.clientHeight)
  container.scrollTop = Math.min(max, Math.max(0, top))
}

/** `scrollIntoView({ block })` confined to the target's own scroll container. */
export function scrollIntoOwnContainer(target: HTMLElement, block: 'start' | 'center' = 'center'): void {
  const container = scrollParent(target)
  if (container) scrollWithin(container, target, block)
}
