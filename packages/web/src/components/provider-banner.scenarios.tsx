import type { ProviderStatusResponse } from '@open-mercato/cezar-api-client'
import { useState } from 'react'
import { z } from 'zod'

import type { ProviderAuthDismissals } from '@/lib/provider-auth-alert'

import { defineScenarios } from '../../design/types'
import { ProviderBanner } from './provider-banner'

const providers = ['claude', 'codex', 'opencode'] as const
const rowSchema = z.object({
  provider: z.enum(providers),
  status: z.enum(['connected', 'disconnected', 'unknown']),
  enabled: z.boolean(),
  /** Set on a disconnected row: a task hit a sign-out (the red banner). */
  authFailureId: z.string(),
})
const dataSchema = z.object({ rows: z.array(rowSchema), pending: z.boolean(), error: z.boolean() })
type Data = z.infer<typeof dataSchema>

const ok = (provider: (typeof providers)[number], enabled = true) => ({ provider, status: 'connected' as const, enabled, authFailureId: '' })
const out = (provider: (typeof providers)[number], authFailureId = '') => ({ provider, status: 'disconnected' as const, enabled: true, authFailureId })

function statusOf(data: Data): ProviderStatusResponse {
  return {
    providers: data.rows.map((row) => ({
      provider: row.provider,
      status: row.status,
      enabled: row.enabled,
      ...(row.authFailureId ? { authFailureId: row.authFailureId } : {}),
    })),
  } as ProviderStatusResponse
}

function Banner({ data }: { data: Data }) {
  const [dismissals, setDismissals] = useState<ProviderAuthDismissals>({})
  return (
    <>
      <ProviderBanner
        status={statusOf(data)}
        pending={data.pending}
        error={data.error}
        dismissals={dismissals}
        onDismissAuthFailures={(incidents) => setDismissals((current) => ({ ...current, ...Object.fromEntries(incidents.map((i) => [i.provider, i.authFailureId])) }))}
      />
      <p className="px-4 pt-3 text-label text-muted-foreground">(page content below the banner)</p>
    </>
  )
}

export default defineScenarios<Data>({
  component: 'ProviderBanner',
  tags: ['banner', 'status', 'button'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  controls: { schema: dataSchema, render: (data) => <Banner data={data} /> },
  scenarios: [
    { id: 'auth-failed-one', label: 'A task hit a sign-out · Reconnect', group: 'Sign-in failed', data: { rows: [out('claude', 'fail-1'), ok('codex')], pending: false, error: false } },
    { id: 'auth-failed-two', label: 'Two providers signed out', group: 'Sign-in failed', data: { rows: [out('claude', 'fail-1'), out('codex', 'fail-2')], pending: false, error: false } },
    { id: 'none-enabled', label: 'Signed in, none enabled', group: 'No usable provider', data: { rows: [ok('claude', false), ok('codex', false)], pending: false, error: false } },
    { id: 'none-verified', label: 'Could not verify', group: 'No usable provider', data: { rows: [{ provider: 'claude', status: 'unknown', enabled: true, authFailureId: '' }], pending: false, error: false } },
    { id: 'no-credentials', label: 'No credentials found', group: 'No usable provider', data: { rows: [out('claude'), out('codex')], pending: false, error: false } },
    { id: 'connected-hidden', label: 'A provider works (no banner)', group: 'Hidden', data: { rows: [ok('claude'), out('codex')], pending: false, error: false } },
  ],
})
