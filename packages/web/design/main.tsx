import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { entries } from 'virtual:cezar-design-entries'

import '@/styles/index.css'

import { DesignApp } from './app'
import { installFrameStorage } from './frame'
import { DESIGN_STATIC } from './static'

// Intercept unseeded `/api/` calls so loading-state scenarios stay pending without hitting
// a nonexistent backend or producing network errors in headless Chromium.
const nativeFetch = window.fetch.bind(window)
window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (url.startsWith('/api/') || url.includes('/api/v1/')) {
    return new Promise<Response>(() => {})
  }
  return nativeFetch(input, init)
}

if (new URLSearchParams(window.location.search).get('mode') === 'frame') installFrameStorage()
else if (DESIGN_STATIC) {
  // The Assets view's sandbox has an opaque origin, where touching localStorage throws.
  try {
    window.localStorage.getItem('cez-design:probe')
  } catch {
    installFrameStorage()
  }
}

const root = document.getElementById('root')
if (root) {
  createRoot(root).render(
    <StrictMode>
      <DesignApp entries={entries} />
    </StrictMode>,
  )
}
