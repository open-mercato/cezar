import type { HealthResponse, WorktreeEntry } from '@open-mercato/cezar-api-client'
import type { QueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useRef } from 'react'

import { queryKeys } from '@/api/queries'

import { defineScenarios } from '../../../design/types'
import { FilePreview } from './file-preview'

const RUN_ID = 'r1'
const SOURCE = `import { greet } from './greet'

// Say hello to everyone on the team.
export function main(names: string[]): void {
  for (const name of names) {
    greet(name)
  }
}
`

const editable: Extract<WorktreeEntry, { type: 'file' }> = {
  type: 'file',
  path: 'src/main.ts',
  size: SOURCE.length,
  binary: false,
  tooLarge: false,
  content: SOURCE,
  hash: 'sha256:aaaa',
  editable: true,
}

const health = (fileEdit: boolean) =>
  ({
    version: '0.0.0-design',
    runtimeId: '00000000-0000-4000-8000-000000000001',
    projects: [],
    bootProject: 'default',
    repoRoot: '/repo',
    repo: null,
    checks: [],
    defaultRunner: 'claude',
    forge: null,
    capabilities: {
      localHandoff: fileEdit, terminal: false, designMode: false, tokenMetrics: true, tokenUsageMetrics: true,
      costMetrics: true, followups: false, phonePairing: false, singleProject: false, automations: false,
      webhooks: false, dispatch: false, fileEdit,
    },
  }) as HealthResponse

interface Data {
  entry: Extract<WorktreeEntry, { type: 'file' }>
  fileEdit: boolean
}

const render = () => <FilePreview source={{ kind: 'run', runId: RUN_ID }} path="src/main.ts" />

const seed = (queryClient: QueryClient, data: Data) => {
  queryClient.setQueryData(queryKeys.runs.file(RUN_ID, data.entry.path), data.entry)
  queryClient.setQueryData(queryKeys.health, health(data.fileEdit))
}

/** Clicks Edit (and optionally types and saves) once mounted, so a frame shows that state. */
function Drive({ children, type }: { children: ReactNode; type?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let cancelled = false
    const tick = (step: number) => {
      if (cancelled || step > 40) return
      const root = ref.current
      const edit = root?.querySelector<HTMLButtonElement>('[data-slot="file-edit-button"]')
      const area = root?.querySelector<HTMLTextAreaElement>('[data-slot="code-editor-input"]')
      if (edit && !area) {
        edit.click()
      } else if (area && type !== undefined && area.value !== type) {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(area, type)
        area.dispatchEvent(new Event('input', { bubbles: true }))
      } else if (area) {
        return
      }
      setTimeout(() => tick(step + 1), 50)
    }
    tick(0)
    return () => {
      cancelled = true
    }
  }, [type])
  return <div ref={ref}>{children}</div>
}

export default defineScenarios<never>({
  component: 'FilePreview',
  tags: ['code', 'button', 'editor'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  scenarios: [
    { id: 'view', label: 'Editable file — Edit button', group: 'Viewing', seed: (qc) => seed(qc, { entry: editable, fileEdit: true }),
      render, },
    {
      id: 'editing',
      label: 'Edit mode, clean',
      group: 'Editing',
      seed: (qc) => seed(qc, { entry: editable, fileEdit: true }),
      render,
      wrap: (children) => <Drive>{children}</Drive>,
    },
    {
      id: 'dirty',
      label: 'Edit mode, unsaved change',
      group: 'Editing',
      seed: (qc) => seed(qc, { entry: editable, fileEdit: true }),
      render,
      wrap: (children) => <Drive type={SOURCE.replace('hello', 'hi')}>{children}</Drive>,
    },
    {
      id: 'not-utf8',
      label: 'Not valid UTF-8 — no Edit',
      group: 'Read-only',
      seed: (qc) => seed(qc, { entry: { ...editable, path: 'src/main.ts', editable: false, editableReason: 'not valid UTF-8' }, fileEdit: true }),
      render,
    },
    { id: 'hosted', label: 'Hosted cockpit — no Edit', group: 'Read-only', seed: (qc) => seed(qc, { entry: editable, fileEdit: false }),
      render, },
  ],
})
