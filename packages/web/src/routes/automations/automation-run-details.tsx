import type { AutomationLogRecord, AutomationLogResponse } from '@open-mercato/cezar-api-client'
import { cn } from '@/lib/utils'

/** A retryable receipt belongs to its latest row, before any view filters are applied. */
export function retryableAutomationRows(log: AutomationLogResponse | undefined): Map<number, string> {
  const retryable = new Map<number, string>()
  const eligible = log?.retryableReceiptIds && new Set(log.retryableReceiptIds)
  const seen = new Set<string>()
  for (const row of log?.records ?? []) {
    if (!row.receiptId || seen.has(row.receiptId)) continue
    seen.add(row.receiptId)
    if (row.runId === undefined && (row.result === 'skipped' || row.result === 'failed')
      && (eligible?.has(row.receiptId) ?? row.result === 'failed')) retryable.set(row.seq, row.receiptId)
  }
  return retryable
}

/** The prepare script's output tails (spec 2026-12-15-automation-prepare-scripts), folded by default. */
export function ScriptOutput({ script, className }: { script: NonNullable<AutomationLogRecord['script']>; className?: string }) {
  if (!script.stdoutTail && !script.stderrTail) return null
  const seconds = (script.durationMs / 1000).toFixed(1)
  return (
    <details data-slot="log-script" className={cn('min-w-0 text-label text-muted-foreground', className)}>
      <summary className="cursor-pointer select-none">
        Script output · exit {script.exitCode} · {seconds} s{script.agentStarted ? ' · agent started' : ''}
      </summary>
      {script.stderrTail ? <pre className={`mt-1.5 max-h-48 overflow-auto break-all rounded-md bg-muted px-2.5 py-2 font-mono text-meta whitespace-pre-wrap ${script.verdict === 'failed' ? 'text-danger' : 'text-muted-foreground'}`}>{script.stderrTail}</pre> : null}
      {script.stdoutTail ? <pre className="mt-1.5 max-h-48 overflow-auto break-all rounded-md bg-muted px-2.5 py-2 font-mono text-meta whitespace-pre-wrap">{script.stdoutTail}</pre> : null}
    </details>
  )
}
