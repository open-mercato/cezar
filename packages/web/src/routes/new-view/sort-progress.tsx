import { GitMergeIcon, TargetIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'

import type { SortAccount, SortJob } from '@/api/new-view-setup'
import { useAddAccount } from '@/components/add-account/add-account-host'
import { PickerPill } from '@/components/picker-pill'
import type { Runner } from '@open-mercato/cezar-api-client'

import './sort-review.css'

export function accountSummary(account: Pick<SortAccount, 'label' | 'model'>): string {
  return account.model ? `${account.label} (${account.model})` : account.label
}

function accountOptionDesc(account: SortAccount): string | undefined {
  const role = account.role === 'main' ? 'Main' : account.role === 'backup' ? 'Backup' : undefined
  if (!account.available && account.unavailableReason) {
    return role ? `${role} · ${account.unavailableReason}` : account.unavailableReason
  }
  return role
}

export function formatElapsed(startedAt: string | undefined, nowMs: number): string {
  if (!startedAt) return '0:00'
  const start = Date.parse(startedAt)
  if (!Number.isFinite(start)) return '0:00'
  const sec = Math.max(0, Math.floor((nowMs - start) / 1000))
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`
}

/**
 * Shared one-line agent + account select using the cockpit's `PickerPill`:
 * disabled accounts show their plain-words reason inside the menu, with "Add an account…"
 * and "Manage agents…" below a separator (prototype `prepAgentRow`).
 */
export function SortAccountSelect({
  accounts,
  selectedId,
  onSelect,
  disabled = false,
  prefix = 'Sort with',
  onManageAgents,
}: {
  accounts: readonly SortAccount[]
  selectedId: string | undefined
  onSelect: (id: string) => void
  disabled?: boolean
  prefix?: string
  onManageAgents?: () => void
}) {
  const navigate = useNavigate()
  const addAccount = useAddAccount()
  if (accounts.length === 0) return null
  const chosen = accounts.find((a) => a.id === selectedId) ?? accounts.find((a) => a.available)
  const addFor = (chosen?.runner as Runner | undefined) ?? 'claude'
  const menuActions: Array<{ label: string; slot: string; onSelect: () => void }> = []
  if (addAccount?.capable.includes(addFor)) {
    menuActions.push({
      label: 'Add an account…',
      slot: 'sort-account-add',
      onSelect: () => addAccount.open({ provider: addFor, onAdded: (profile) => onSelect(`${profile.provider}:${profile.id}`) }),
    })
  }
  menuActions.push({
    label: 'Manage agents…',
    slot: 'sort-account-manage',
    onSelect: () => {
      onManageAgents?.()
      void navigate('/settings/global/agents')
    },
  })

  return (
    <div className="srt-acc" data-slot="sort-account-picker">
      {prefix ? <span>{prefix}</span> : null}
      <PickerPill
        slot="sort-account-pill"
        ariaLabel="Agent and account for sorting"
        label={chosen ? accountSummary(chosen) : 'No working account'}
        value={chosen?.id ?? ''}
        disabled={disabled}
        options={accounts.map((account) => ({
          value: account.id,
          label: accountSummary(account),
          ...(accountOptionDesc(account) ? { desc: accountOptionDesc(account) } : {}),
          ...(!account.available ? { disabled: true } : {}),
        }))}
        actions={menuActions}
        onPick={onSelect}
      />
    </div>
  )
}

/**
 * Live progress of the migration sort (prototype `prepProgress`, #uc=prep):
 * shows the real batch reading count, goals as they emerge with item counts, a few real task
 * titles just placed under the newest goal, and real merge / filing lines — no fixed step list.
 */
export function SortProgressStream({
  job,
  footerNote = 'Nothing changes until you apply.',
  compact = false,
}: {
  job: SortJob
  footerNote?: string
  compact?: boolean
}) {
  const [nowMs, setNowMs] = useState(() => Date.now())
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (job.status !== 'running') return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [job.status])
  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [job.goals.length, job.notes.length, job.newestGoalId])

  const readLine =
    job.readUpto > 0
      ? `Reading ${job.readUpto} of ${job.readTotal} tasks and routines${job.parallel > 1 ? ` · ${job.parallel} batches at once` : ''}`
      : job.readTotal > 0
        ? `Starting: reading ${job.readTotal} tasks and routines${job.parallel > 1 ? ` · ${job.parallel} batches at once` : ''}`
        : 'Starting: reading your tasks and routines'
  const pct = job.readTotal > 0 ? Math.max(2, Math.min(100, Math.round((job.readUpto / job.readTotal) * 100))) : 2
  const acct = job.accountLabel ? (job.model ? `${job.accountLabel} (${job.model})` : job.accountLabel) : undefined

  return (
    <div className={compact ? 'srp srp-compact' : 'srp'} data-slot="sort-progress">
      <p className="srp-read" data-slot="srp-read">{readLine}</p>
      <div className="srp-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <i style={{ width: `${pct}%` }} />
      </div>
      <div ref={listRef} className="srp-list" data-slot="srp-list">
        {job.goals.length === 0 ? (
          <p className="text-meta text-muted-foreground">Goals show here as they form.</p>
        ) : (
          job.goals.map((goal) => {
            const isNewest = goal.id === job.newestGoalId
            return (
              <div key={goal.id}>
                <div className={`srp-g${isNewest ? ' new born' : ''}`} data-slot={`srp-goal-${goal.id}`}>
                  <TargetIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 flex-1"><b>{goal.title}</b></span>
                  <span className="shrink-0 whitespace-nowrap text-meta text-muted-foreground tabular-nums">
                    {goal.itemCount} {goal.itemCount === 1 ? 'item' : 'items'}
                  </span>
                </div>
                {isNewest && job.recentTitles.length > 0 ? (
                  <div
                    key={`${goal.id}-${job.recentTitles.join('|')}`}
                    className="srp-recent"
                    data-slot="srp-recent"
                  >
                    {job.recentTitles.map((title, idx) => (
                      <span key={`${idx}-${title}`}>{title}</span>
                    ))}
                  </div>
                ) : null}
              </div>
            )
          })
        )}
        {job.notes.map((note, idx) => (
          <p key={`${idx}-${note}`} className={`srp-m${idx === job.notes.length - 1 ? ' born' : ''}`} data-slot="srp-note">
            <GitMergeIcon className="size-3 shrink-0" aria-hidden="true" />
            <span>{note}</span>
          </p>
        ))}
      </div>
      <p className="srp-foot text-meta text-muted-foreground" data-slot="srp-foot">
        <span className="tabular-nums" data-slot="srp-time">{formatElapsed(job.startedAt, nowMs)}</span>
        {acct ? <> · on {acct}</> : null}
        {footerNote ? <> · {footerNote}</> : null}
      </p>
    </div>
  )
}
