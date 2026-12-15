import { FolderOpenIcon, InboxIcon, LoaderCircleIcon, PauseIcon, SparklesIcon, TriangleAlertIcon } from 'lucide-react'
import { z } from 'zod'

import { Button } from '@/components/ui/button'

import { defineScenarios } from '../../design/types'
import { CenteredState } from './centered-state'

// Synthetic copy only: a made-up project and error line.
const ICONS = {
  inbox: <InboxIcon />,
  sparkles: <SparklesIcon />,
  pause: <PauseIcon />,
  alert: <TriangleAlertIcon />,
  folder: <FolderOpenIcon />,
  loader: <LoaderCircleIcon className="animate-spin" />,
}

const dataSchema = z.object({
  icon: z.enum(['inbox', 'sparkles', 'pause', 'alert', 'folder', 'loader']),
  tone: z.enum(['neutral', 'primary', 'danger']),
  title: z.string(),
  subtitle: z.string(),
  /** One mono line under the subtitle: the server's own words. */
  cause: z.string(),
  /** The ONE next step, rendered first in the actions row. */
  action: z.string(),
  /** A second, quieter action (hero/empty surfaces only). */
  secondary: z.string(),
  backdrop: z.boolean(),
  heading: z.enum(['h1', 'h2']),
})
type Data = z.infer<typeof dataSchema>

const base: Data = {
  icon: 'inbox',
  tone: 'neutral',
  title: 'Nothing needs you',
  subtitle: 'Tasks that finish or ask a question land here. Start one to get going.',
  cause: '',
  action: 'New task',
  secondary: '',
  backdrop: false,
  heading: 'h1',
}

export default defineScenarios<Data>({
  component: 'CenteredState',
  tags: ['empty-state', 'card', 'button'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  // Every use is an empty, paused or error surface: that IS this component's everyday state.
  primaryStateIsEmptyOrError: true,
  controls: {
    schema: dataSchema,
    render: (data) => (
      <div className="flex min-h-[420px]">
        <CenteredState
          icon={ICONS[data.icon]}
          tone={data.tone}
          title={data.title}
          heading={data.heading}
          backdrop={data.backdrop}
          {...(data.subtitle ? { subtitle: data.subtitle } : {})}
          {...(data.cause ? { cause: data.cause } : {})}
          {...(data.action ? { action: <Button>{data.action}</Button> } : {})}
          {...(data.secondary ? { actions: <Button variant="outline">{data.secondary}</Button> } : {})}
        />
      </div>
    ),
  },
  scenarios: [
    { id: 'nothing-waiting', label: 'Nothing waiting · one action', group: 'Empty', data: base },
    {
      id: 'hero-backdrop',
      label: 'Hero with twinkle backdrop · two actions',
      group: 'Empty',
      data: { ...base, icon: 'sparkles', tone: 'primary', title: 'Welcome to acme-widget', subtitle: 'Describe a change and cezar runs it in its own worktree.', action: 'Start a task', secondary: 'Browse skills', backdrop: true },
    },
    {
      id: 'no-subtitle',
      label: 'Title only, under a page heading',
      group: 'Empty',
      data: { ...base, icon: 'folder', title: 'No files changed', subtitle: '', action: '', heading: 'h2' },
    },
    {
      id: 'paused',
      label: 'Paused lifecycle',
      group: 'Paused',
      data: { ...base, icon: 'pause', tone: 'primary', title: 'Task paused', subtitle: 'It waits for the usage window to reset at 14:00.', action: 'Resume now' },
    },
    {
      id: 'error-with-cause',
      label: 'Error · cause line · one action',
      group: 'Error',
      data: { ...base, icon: 'alert', tone: 'danger', title: 'Tasks could not load', subtitle: 'cezar could not read this project’s task list.', cause: 'EACCES: permission denied, open runs.json', action: 'Try again' },
    },
    {
      id: 'error-long-cause',
      label: 'Error · long cause wraps under the title',
      group: 'Error',
      data: { ...base, icon: 'alert', tone: 'danger', title: 'The server stopped answering', subtitle: '', cause: 'fetch failed: connect ECONNREFUSED 127.0.0.1:4317 after 3 attempts while loading /api/v1/p/acme-widget/runs/list', action: 'Reconnect' },
    },
    {
      id: 'error-unbroken-cause',
      label: 'Error · unbroken cause clamps to three lines',
      group: 'Error',
      data: { ...base, icon: 'alert', tone: 'danger', title: 'The agent CLI exited', subtitle: 'Its last output line is below.', cause: 'Error:/tmp/acme-widget/node_modules/.cache/storefront-build/chunks/keyboard-focus-trap-provider-0123456789abcdef0123456789abcdef.js:1:48213:TypeError:Cannot-read-properties-of-undefined-reading-focusTrapStack-at-activateTrap-at-openDialog-at-onKeyDown-at-dispatchDiscreteEvent', action: 'Retry' },
    },
    {
      id: 'loading-tile',
      label: 'Waiting tile',
      group: 'Loading',
      data: { ...base, icon: 'loader', title: 'Starting cezar…', subtitle: 'This takes a few seconds on the first run.', action: '' },
    },
  ],
})
