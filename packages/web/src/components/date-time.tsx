import { IconTooltip } from '@/components/ui/icon-tooltip'

let short: Intl.DateTimeFormat | undefined
let full: Intl.DateTimeFormat | undefined

/** `29 Dec 2026, 17:02` in local time, with the full timestamp on hover. */
export function DateTime({ iso }: { iso: string }) {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return null
  // One formatter each: building one per row is slow.
  short ??= new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  full ??= new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeStyle: 'long' })
  return (
    <IconTooltip label={full.format(at)}>
      <time dateTime={iso} className="whitespace-nowrap">{short.format(at)}</time>
    </IconTooltip>
  )
}
