import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'

import { defineScenarios } from '../../design/types'
import { AppShell, type AppShellProps } from './app-shell'
import { ThemeProvider } from './theme-provider'

/** The canvas mounts one MemoryRouter at `/`: the shell reads its project and area from the URL. */
function Shell(props: Partial<AppShellProps>) {
  const navigate = useNavigate()
  const [ready, setReady] = useState(false)
  useEffect(() => {
    void navigate('/p/widget/github', { replace: true })
    setReady(true)
  }, [navigate])
  if (!ready) return null
  return (
    <ThemeProvider>
      <AppShell repo={{ name: 'widget', branch: 'main' }} inboxAvailable={false} {...props}>
        <p className="p-6 text-ui text-muted-foreground">The page goes here.</p>
      </AppShell>
    </ThemeProvider>
  )
}

export default defineScenarios({
  component: 'AppShell',
  tags: ['navigation', 'header'],
  scenarios: [
    { id: 'github', label: 'GitHub project', group: 'Code host', render: () => <Shell /> },
    { id: 'gitlab', label: 'GitLab project', group: 'Code host', render: () => <Shell forgeKind="gitlab" /> },
    { id: 'none', label: 'No code host', group: 'Code host', render: () => <Shell forgeAvailable={false} /> },
  ],
})
