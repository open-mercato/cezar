import { CircleAlertIcon, MessageCircleQuestionIcon } from 'lucide-react'

import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'

import { defineScenarios } from '../../../design/types'
import { ManagerCard } from './manager-card'

// Synthetic copy only: the shared chat card shell, one scenario per tone and slot combination.
export default defineScenarios({
  component: 'ManagerCard',
  tags: ['card', 'chat', 'button'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  scenarios: [
    {
      id: 'info-approval',
      label: 'Waiting approval (info)',
      group: 'Tones',
      render: () => (
        <ManagerCard
          tone="info"
          className="max-w-2xl"
          icon={<StatusDot tone="info" pulse />}
          title="Start a task in widget?"
          status="Waiting for you"
          actions={<><Button size="sm">Start</Button><Button size="sm" variant="ghost">Dismiss</Button></>}
        >
          <p>Fix the flaky checkout snapshot test: it fails one run in five on the CI runners.</p>
        </ManagerCard>
      ),
    },
    {
      id: 'danger-check-failed',
      label: 'Check failed (danger)',
      group: 'Tones',
      render: () => (
        <ManagerCard
          tone="danger"
          className="max-w-2xl"
          icon={<StatusDot tone="danger" />}
          title="Check failed"
          status="10:42"
          actions={<Button size="sm" variant="outline">Retry now</Button>}
        >
          <p>The agent could not start. The next check retries.</p>
          <p className="font-mono text-xs text-muted-foreground">widget-agent exited with code 1</p>
        </ManagerCard>
      ),
    },
    {
      id: 'plain-done',
      label: 'Settled (plain)',
      group: 'Tones',
      render: () => (
        <ManagerCard className="max-w-2xl" icon={<MessageCircleQuestionIcon aria-hidden="true" className="size-4 text-muted-foreground" />} title="Retry policy" status="Answered">
          <p>Exponential backoff, capped at two minutes.</p>
        </ManagerCard>
      ),
    },
    {
      id: 'long-title',
      label: 'Long title truncates, icon keeps its size',
      group: 'Edge content',
      render: () => (
        <ManagerCard
          tone="info"
          className="max-w-2xl"
          icon={<CircleAlertIcon aria-hidden="true" className="size-4 text-info" />}
          title="Merge #24821: make every dialog in the storefront and the admin panel reachable from the keyboard"
          status="Waiting for you"
        >
          <p>A body with a long unbroken token: acme/widget/packages/storefront/src/components/dialogs/keyboard-focus-trap-provider.tsx</p>
        </ManagerCard>
      ),
    },
    {
      id: 'long-title-no-status',
      label: 'Long title, no status, narrow',
      group: 'Edge content',
      render: () => (
        <ManagerCard
          tone="danger"
          className="max-w-xs"
          icon={<CircleAlertIcon aria-hidden="true" className="size-4 text-danger" />}
          title="Check failed: storefront-keyboard-navigation-end-to-end-suite-on-the-nightly-schedule"
        >
          <p>The icon stays 16 px wide while the title truncates.</p>
        </ManagerCard>
      ),
    },
  ],
})
