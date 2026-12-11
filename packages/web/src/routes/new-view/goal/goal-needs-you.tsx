import { Link } from 'react-router'

import { githubReviewPrRef } from '@open-mercato/cezar-api-client'

import { goalPath } from '../paths'
import { todoNeedsYou } from '../todos-model'
import type { GoalSummary } from './goal-data'
import type { GoalScope } from './goal-panel'
import type { WhatsLeftItem } from './goal-whats-left'

export interface NeedsYouEntry {
  id: string
  label: string
  href?: string
}

const VERBS: ReadonlyArray<[RegExp, string]> = [
  [/^posting\b.*\bfailed\b/i, 'check the failed post on'],
  [/^post\b/i, 'post'],
  [/^approve\b/i, 'approve'],
  [/^reply\b/i, 'reply on'],
  [/^merge\b/i, 'merge'],
  [/^decide\b/i, 'decide on'],
  [/^review\b/i, 'review'],
]

function prNumberOf(item: WhatsLeftItem): number | undefined {
  const subject = item.routine?.subject
  if (subject?.kind === 'pr') return subject.number
  const named = /\b(?:PR\s*#?|#)(\d+)\b/i.exec(item.title)?.[1]
  return item.pr?.number ?? githubReviewPrRef(item.routine?.resultUrl)?.number ?? (named ? Number(named) : undefined)
}

/** A short verb phrase for one row: "post #22426", else its title. */
export function needsYouLabel(item: WhatsLeftItem): string {
  const number = prNumberOf(item)
  const title = item.title.trim()
  if (number !== undefined) {
    const verb = VERBS.find(([pattern]) => pattern.test(title))?.[1] ?? (title.endsWith('?') ? 'answer' : 'act on')
    return `${verb} #${number}`
  }
  const short = title.length > 48 ? `${title.slice(0, 47).trimEnd()}…` : title
  return short.charAt(0).toLowerCase() + short.slice(1)
}

/**
 * What still needs the user on a goal: its open checklist rows the To-dos bold rule (`todoNeedsYou`)
 * marks, so the line, the bold rows and For you count the same thing (item-226b11).
 */
export function needsYouEntries(items: readonly WhatsLeftItem[], goal: Pick<GoalSummary, 'attention'>, scope?: GoalScope | null): NeedsYouEntry[] {
  return items.filter((item) => todoNeedsYou(item, goal)).map((item) => {
    // A declared action with no card opens the message that reported it.
    const href = item.decisionHref ?? item.href ?? item.sourceHref
      ?? (scope && item.fromMessageId ? `${goalPath(scope.workspaceId, scope.goalId)}#message-${encodeURIComponent(item.fromMessageId)}` : undefined)
    return { id: item.id, label: needsYouLabel(item), ...(href ? { href } : {}) }
  })
}

/** "All caught up · next run at 09:00" (item-e188be): plain words for a routine goal with nothing left for the user. */
export function caughtUpLine(nextRunAt: string | undefined, now: Date = new Date()): string {
  const when = nextRunWhen(nextRunAt, now)
  return when ? `All caught up · next run ${when}` : 'All caught up'
}

/** "Next run at 14:00" for a routine goal whose checklist is still empty: nothing to be caught up on yet. */
export function nextRunLine(nextRunAt: string | undefined, now: Date = new Date()): string | undefined {
  const when = nextRunWhen(nextRunAt, now)
  return when ? `Next run ${when}` : undefined
}

/** "at 14:00", "tomorrow at 14:00", "Fri at 14:00". */
function nextRunWhen(nextRunAt: string | undefined, now: Date): string | undefined {
  const at = nextRunAt ? new Date(nextRunAt) : undefined
  if (!at || !Number.isFinite(at.getTime())) return undefined
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const sameDay = at.toDateString() === now.toDateString()
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toDateString() === at.toDateString()
  const day = sameDay || at.getTime() < now.getTime() ? '' : tomorrow ? 'tomorrow ' : `${at.toLocaleDateString([], { weekday: 'short' })} `
  return `${day}at ${time}`
}

export function needsYouSentence(entries: readonly NeedsYouEntry[]): string {
  if (!entries.length) return 'Nothing needs you'
  return `${entries.length} ${entries.length === 1 ? 'thing needs' : 'things need'} you: ${entries.map((entry) => entry.label).join(', ')}`
}

/** One short line on top of a routine goal's checklist: what is left for the user, or that nothing is. */
export function GoalNeedsYouLine({ items, goal, scope }: { items: readonly WhatsLeftItem[]; goal: Pick<GoalSummary, 'attention' | 'nextRoutineRunAt'>; scope?: GoalScope | null }) {
  const entries = needsYouEntries(items, goal, scope)
  if (!entries.length) {
    return <p data-slot="goal-needs-you" className="px-2 pb-1 text-meta text-success-strong">{caughtUpLine(goal.nextRoutineRunAt)}</p>
  }
  return (
    <p data-slot="goal-needs-you" aria-label={needsYouSentence(entries)} className="px-2 pb-1 text-meta text-foreground">
      <span className="font-semibold">{entries.length} {entries.length === 1 ? 'thing needs' : 'things need'} you:</span>{' '}
      {entries.map((entry, index) => (
        <span key={entry.id}>
          {index > 0 ? ', ' : null}
          {entry.href ? (
            <Link to={entry.href} className="underline decoration-muted-foreground/50 underline-offset-2 hover:decoration-foreground">{entry.label}</Link>
          ) : entry.label}
        </span>
      ))}
    </p>
  )
}
