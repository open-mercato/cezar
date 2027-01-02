import { RefreshCwIcon, TriangleAlertIcon } from 'lucide-react'

import type { SkillRepo } from '@open-mercato/cezar-api-client'
import { DateTime } from '@/components/date-time'
import { Button } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { cn } from '@/lib/utils'

/** Which version of a skills repository is in use, and the button that moves it to the latest. */
export function SkillRepoStatus({
  entry,
  showRef,
  refreshing,
  disabled,
  onRefresh,
}: {
  entry: SkillRepo
  /** The same repository is configured at several refs, so each line names its own. */
  showRef: boolean
  refreshing: boolean
  disabled: boolean
  onRefresh: () => void
}) {
  return (
    <div data-slot="skill-repo-status" data-repo={entry.repo} className="flex flex-col gap-1 px-2.5 pb-1.5 text-micro text-muted-foreground">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p>
            {showRef ? <span className="font-mono">{entry.ref} · </span> : null}
            {entry.commit ? (
              <>
                <IconTooltip label={`Commit ${entry.commit}`}>
                  <span data-slot="skill-repo-commit" className="font-mono text-foreground">{entry.commit.slice(0, 7)}</span>
                </IconTooltip>
                {entry.committedAt ? <> from <DateTime iso={entry.committedAt} /></> : null}
              </>
            ) : (
              'Not downloaded yet'
            )}
          </p>
          {entry.refreshedAt ? <p>Last refreshed <DateTime iso={entry.refreshedAt} /></p> : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-action="skill-repo-refresh"
          aria-label={`Refresh ${entry.repo}${showRef ? ` at ${entry.ref}` : ''}`}
          disabled={disabled}
          onClick={onRefresh}
        >
          <RefreshCwIcon aria-hidden="true" className={cn('size-3', refreshing && 'motion-safe:animate-spin')} />
          Refresh
        </Button>
      </div>
      {entry.error ? (
        <p data-slot="skill-repo-error" role="alert" className="flex items-start gap-1.5 text-label text-danger">
          <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
          <span>
            Last refresh failed. {entry.error}
            {entry.commit ? ' The version above stays in use.' : ''}
          </span>
        </p>
      ) : null}
    </div>
  )
}
