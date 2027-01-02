import { MessageSquareIcon } from 'lucide-react'

import { GithubIcon } from '@/components/icons'
import { cn } from '@/lib/utils'

/**
 * "💬 2" — how many drafted line comments for the agent sit in a file (or a collapsed folder).
 * One badge for the Changes sidebar and the diff's file headers, so the two always read alike.
 * `github` counts the task PR's read-only review comments instead: the GitHub mark, neutral tone.
 * Renders nothing at zero.
 */
export function CommentCount({
  count,
  variant = 'own',
  className,
}: {
  count: number
  variant?: 'own' | 'github'
  className?: string
}) {
  if (count === 0) return null
  const github = variant === 'github'
  const noun = count === 1 ? 'comment' : 'comments'
  const label = github ? `${count} GitHub review ${noun}` : `${count} ${noun}`
  const Icon = github ? GithubIcon : MessageSquareIcon
  return (
    <span
      data-slot={github ? 'github-comment-count' : 'comment-count'}
      aria-label={label}
      title={github ? label : undefined}
      className={cn(
        'flex shrink-0 items-center gap-1 text-meta font-medium tabular-nums',
        github ? 'text-muted-foreground' : 'text-primary',
        className,
      )}
    >
      <Icon aria-hidden="true" className="size-3" />
      {count}
    </span>
  )
}
