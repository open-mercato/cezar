import { FlaskConicalIcon } from 'lucide-react'

import { useHealth } from '@/api/queries'

export const TRIAL_RESET_COMMAND = 'npm run new-view:try-my-data -- --reset'

/** A quiet line while the server runs on a trial copy of the user's data (`CEZ_TRIAL=1`,
 *  .ai/specs/2026-11-26-manager-workspace/TRY-ON-MY-DATA.md). */
export function TrialBanner() {
  const trial = useHealth().data?.capabilities?.trial === true
  if (!trial) return null
  return (
    <div
      role="note"
      data-slot="trial-banner"
      className="flex min-h-8 items-center gap-2 border-b border-border bg-muted/40 px-4 py-1 text-xs text-muted-foreground"
    >
      <FlaskConicalIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="min-w-0">
        <span className="font-medium text-foreground">Trial copy of your data</span> · nothing here changes your real cezar
      </span>
      {/* A phone cannot run the command; the desktop that started the trial shows it. */}
      <span className="ml-auto shrink-0 max-sm:hidden">
        Start over: <code className="font-mono text-[11px]">{TRIAL_RESET_COMMAND}</code>
      </span>
    </div>
  )
}
