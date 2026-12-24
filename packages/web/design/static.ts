/**
 * The single-file build (`npm run design -- <name> --html`) renders scenarios inline: the Assets
 * view's CSP has no `frame-src`, and a `file://` page cannot talk to its own iframes.
 */
export const DESIGN_STATIC = import.meta.env.VITE_CEZ_DESIGN_STATIC === '1'

export type RenderMode = 'iframe' | 'inline'

/** History writes throw in an opaque-origin page (the Assets sandbox); the state still lives in React. */
export function writeHistory(kind: 'push' | 'replace', url: string): void {
  try {
    if (kind === 'push') window.history.pushState({}, '', url)
    else window.history.replaceState({}, '', url)
  } catch {
    // Opaque origin: the address stays in memory only.
  }
}
