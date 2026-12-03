import type { RunForecast, RunForecastBasis } from '@open-mercato/cezar-api-client'
import { GaugeIcon } from 'lucide-react'
import { compactTokens } from '@/lib/format'

const BASIS_LABEL: Record<RunForecastBasis, string> = {
  'source-runner-model': 'this workflow, agent and model',
  'source-runner': 'this workflow and agent',
  source: 'this workflow',
  runner: 'this agent',
  project: 'this project',
}

/** Whole minutes read as a forecast; seconds would claim a precision the history does not have. */
export function forecastMinutes(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

export function forecastCost(usd: number): string {
  return usd < 0.01 ? '<$0.01' : `$${usd < 10 ? usd.toFixed(2) : Math.round(usd)}`
}

/** Spec 2026-11-30-run-forecast: the median in the chip, the quartiles and the basis on hover. */
export function RunForecastChip({ forecast }: { forecast: RunForecast | undefined }) {
  if (!forecast?.available) return null
  const parts = [`~${compactTokens(forecast.tokens.median)} tok`, `~${forecastMinutes(forecast.durationMs.median)}`]
  if (forecast.costUsd) parts.push(`~${forecastCost(forecast.costUsd.median)}`)
  const title = [
    `Forecast from ${forecast.samples} finished run${forecast.samples === 1 ? '' : 's'} on ${BASIS_LABEL[forecast.basis]}.`,
    `Tokens ${compactTokens(forecast.tokens.p25)}–${compactTokens(forecast.tokens.p75)}`,
    `Time ${forecastMinutes(forecast.durationMs.p25)}–${forecastMinutes(forecast.durationMs.p75)}`,
    ...(forecast.costUsd ? [`Cost ${forecastCost(forecast.costUsd.p25)}–${forecastCost(forecast.costUsd.p75)}`] : []),
  ].join('\n')
  return (
    // Focusable, with the tooltip's text in the label: keyboard and screen-reader users get the
    // quartiles and the basis too, not only a mouse hover.
    <span data-slot="run-forecast" role="note" tabIndex={0} title={title}
      aria-label={`Forecast: ${parts.join(', ')}. ${title.replaceAll('\n', '. ')}`}
      className="flex max-w-[16rem] items-center gap-1 truncate rounded-md px-1.5 py-1 text-xs text-muted-foreground tabular-nums focus-visible:outline-2 focus-visible:outline-ring">
      <GaugeIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="truncate">{parts.join(' · ')}</span>
    </span>
  )
}
