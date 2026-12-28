import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { entries } from 'virtual:cezar-design-entries'

import '@/styles/index.css'

import { installDesignFetch } from './api'
import { DesignApp } from './app'
import { installFrameStorage, installInlineStorage } from './frame'
import { installSandboxStubs } from './sandbox'
import { DESIGN_STATIC } from './static'

// `/api/` calls go to the scenario's simulated `api` (or stay pending), never to a real server; the
// Locks API and sessionStorage the Assets sandbox denies are stubbed (design mode only).
installSandboxStubs()
installDesignFetch()

if (new URLSearchParams(window.location.search).get('mode') === 'frame') installFrameStorage()
else if (DESIGN_STATIC) installInlineStorage()

const root = document.getElementById('root')
if (root) {
  createRoot(root).render(
    <StrictMode>
      <DesignApp entries={entries} />
    </StrictMode>,
  )
}
