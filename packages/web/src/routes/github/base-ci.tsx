import type { GithubBaseCi, GithubPrCheck } from '@open-mercato/cezar-api-client'
import { useGithubBaseCi } from '@/api/queries'
import { Pill } from '@/components/pill'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { shortAge } from '@/lib/format'
import { isHttpUrl } from '@/lib/utils'

/**
 * The base branch's CI verdict (spec 2026-12-01-base-branch-ci-status): the newest decisive push
 * run per workflow, so a branch whose CI cancels on every push still has an answer.
 */

const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

/** Oldest "red since" across failing workflows. */
function failingSince(baseCi: GithubBaseCi): string | undefined {
  return baseCi.workflows
    .flatMap((w) => (w.state === 'failing' && w.failingSince ? [w.failingSince] : []))
    .sort()[0]
}

export function baseCiSummary(baseCi: GithubBaseCi, now = Date.now()): string {
  const failing = baseCi.workflows.filter((w) => w.state === 'failing')
  if (baseCi.state === 'failing') {
    const since = failingSince(baseCi)
    return `${baseCi.branch} CI failing${since ? ` for ${shortAge(since, now)}` : ''}: ${failing.map((w) => w.name).join(', ')}`
  }
  if (baseCi.state === 'passing') {
    const latest = baseCi.workflows.map((w) => w.completedAt).sort().at(-1)
    return `${baseCi.branch} CI passing${latest ? ` · ${shortAge(latest, now)} ago` : ''}`
  }
  return `${baseCi.branch} CI: no finished push run yet`
}

/** Failing PR checks that also fail on the base branch — matched by job name. */
export function inheritedFailures(checks: Pick<GithubPrCheck, 'name' | 'state'>[], baseCi: GithubBaseCi | null | undefined): Set<string> {
  if (!baseCi) return new Set()
  const failingOnBase = new Set(baseCi.workflows.flatMap((w) => (w.state === 'failing' ? w.failedJobs ?? [] : [])))
  return new Set(checks.filter((c) => c.state === 'failing' && failingOnBase.has(c.name)).map((c) => c.name))
}

/** The GitHub tab header's pill: the default branch's verdict. Silent while loading or unavailable. */
export function BaseCiPill() {
  const query = useGithubBaseCi()
  const baseCi = query.data?.available ? query.data.baseCi : null
  if (!baseCi) return null
  const summary = baseCiSummary(baseCi)
  const tone = baseCi.state === 'failing' ? 'danger' : baseCi.state === 'passing' ? 'success' : 'neutral'
  const running = baseCi.workflows.some((w) => w.running)
  const url = baseCi.workflows.find((w) => w.state === 'failing')?.runUrl ?? baseCi.workflows[0]?.runUrl
  const since = baseCi.state === 'failing' ? failingSince(baseCi) : undefined
  const pill = (
    <Pill dot={tone} pulse={running} data-slot="gh-base-ci" data-state={baseCi.state} aria-label={summary} className="shrink-0">
      <span className="font-mono">{baseCi.branch}</span>
      {baseCi.state === 'failing' ? (since ? `red since ${clock(since)}` : 'red') : baseCi.state === 'passing' ? 'green' : '—'}
    </Pill>
  )
  return (
    <IconTooltip label={`${summary}${running ? ' · a newer run is in progress' : ''}`}>
      {url && isHttpUrl(url) ? (
        <a href={url} target="_blank" rel="noopener noreferrer" className="shrink-0 rounded-full">{pill}</a>
      ) : pill}
    </IconTooltip>
  )
}
