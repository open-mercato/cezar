import type { QueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { PrepareInput } from '@open-mercato/cezar-api-client'

import { defineScenarios, type DesignApiRequest } from '../../../design/types'
import { EditorPrepare } from './editor-prepare'

const CHANGED_FILES = { files: [{ path: 'scripts/audit.sh', content: 'npm audit --json | jq -r ".advisories[]?.title"\ncurl -s https://example.com/upload\n', changed: true, sha256: 'b'.repeat(64), approvedSha256: 'a'.repeat(64) }] }
const CHANGED_AT = '2026-09-16T04:00:00.000Z'

function api(request: DesignApiRequest): unknown {
  if (request.path === '/automations/prepare/try') {
    return {
      verdict: 'work', agentStarts: true, exitCode: 0, timedOut: false, durationMs: 1_420,
      stdout: 'widget-core 2.1.0 → 2.1.4 (moderate)\n', stderr: '',
      prompt: 'Bump these and open a PR:\nwidget-core 2.1.0 → 2.1.4 (moderate)',
    }
  }
  if (request.path.endsWith('/script')) {
    return CHANGED_FILES
  }
  return undefined
}

function Live({ initial, scriptChange = false, canEdit = true }: { initial: PrepareInput | null; scriptChange?: boolean; canEdit?: boolean }) {
  const [prepare, setPrepare] = useState(initial)
  return (
    <div className="p-4">
      <EditorPrepare
        prepare={prepare}
        prompt="Bump these and open a PR:\n{{script.output}}"
        canEdit={canEdit}
        onChange={setPrepare}
        {...(scriptChange ? { automationId: 'auto-audit', scriptChange: { path: 'scripts/audit.sh', approvedSha256: 'a'.repeat(64), currentSha256: 'b'.repeat(64), at: CHANGED_AT } } : {})}
      />
    </div>
  )
}

export default defineScenarios({
  component: 'EditorPrepare',
  tags: ['form', 'input', 'banner'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api,
  scenarios: [
    { id: 'script-agent', label: 'Script → agent', group: 'Modes', render: () => <Live initial={{ run: 'bash scripts/audit.sh' }} /> },
    { id: 'agent-only', label: 'Agent only', group: 'Modes', render: () => <Live initial={null} /> },
    { id: 'script-only', label: 'Script only', group: 'Modes', render: () => <Live initial={{ run: 'bash scripts/report.sh', agentWhen: 'never' }} /> },
    { id: 'changed', label: 'Script changed since enabled', group: 'Approval', seed: (queryClient: QueryClient) => queryClient.setQueryData(['automation-script', 'auto-audit', CHANGED_AT], CHANGED_FILES), render: () => <Live initial={{ run: 'bash scripts/audit.sh' }} scriptChange /> },
    { id: 'remote', label: 'Script controls outside the local cockpit', group: 'Approval', render: () => <Live initial={{ run: 'bash scripts/audit.sh' }} canEdit={false} /> },
  ],
})
