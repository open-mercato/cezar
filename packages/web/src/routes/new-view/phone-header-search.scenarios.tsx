import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { defineScenarios } from '../../../design/types'
import { PhoneWorkspaceMenu, PhoneWorkspacesContext } from './phone-workspace-chrome'

const studio = { id: 'ws-studio', name: 'Synthetic studio' } as ManagerSummary

/** The phone header's right edge: search (opens the palette) beside ⋯ More (#3023). */
function Header({ title }: { title: string }) {
  return (
    <PhoneWorkspacesContext.Provider value={{ active: studio, all: [studio] }}>
      <header className="flex min-h-[58px] items-center gap-2 border-b border-border bg-background px-3 pt-3 pb-2.5">
        <h1 className="min-w-0 flex-1 truncate text-base font-[650]">{title}</h1>
        <PhoneWorkspaceMenu />
      </header>
    </PhoneWorkspacesContext.Provider>
  )
}

export default defineScenarios({
  component: 'PhoneWorkspaceMenu',
  tags: ['header', 'navigation', 'button'],
  widths: [375, 1280],
  themes: ['dark'],
  scenarios: [
    { id: 'header', label: 'Header with search and More', group: 'Header', render: () => <Header title="Checkout speedup" /> },
    { id: 'long-title', label: 'Long title truncates', group: 'Header', render: () => <Header title="Rework the catalogue import so partner feeds share one queue" /> },
  ],
})
