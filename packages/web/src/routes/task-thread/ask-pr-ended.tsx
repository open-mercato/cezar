import type { QuestionPrEnded } from '@open-mercato/cezar-api-client'
import { GitMergeIcon, GitPullRequestClosedIcon } from 'lucide-react'

import { StaticChip } from '@/components/chip'
import { Button } from '@/components/ui/button'

import { DONT_POST_ANSWER } from './dont-post-answer'

/** The answer Discard sends: the card's existing no-post choice, so no forge write and no agent turn. */
export function prEndedDiscardAnswer(questions: ReadonlyArray<{ header: string }>): string {
  return `${questions[0]?.header ?? 'Review'}: ${DONT_POST_ANSWER}`
}

/**
 * A review card whose PR was confirmed merged or closed while its project was not open (#2616):
 * the card stays, this row says why, and Discard settles it. Mounted above `AskForm`.
 */
export function AskPrEnded({ prEnded, questions, disabled = false, onDecline }: {
  prEnded: QuestionPrEnded | undefined
  questions: ReadonlyArray<{ header: string }>
  disabled?: boolean
  onDecline: (answer: string) => void
}) {
  if (!prEnded) return null
  const merged = prEnded.state === 'merged'
  const Icon = merged ? GitMergeIcon : GitPullRequestClosedIcon
  return (
    <div data-slot="ask-pr-ended" data-state={prEnded.state} className="flex flex-wrap items-center gap-2">
      <StaticChip icon={<Icon aria-hidden="true" className="size-3.5" />}>{merged ? 'PR merged' : 'PR closed'}</StaticChip>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        data-slot="ask-pr-ended-discard"
        aria-label="Discard review (post nothing)"
        disabled={disabled}
        className="pointer-coarse:min-h-11"
        onClick={() => onDecline(prEndedDiscardAnswer(questions))}
      >
        Discard
      </Button>
    </div>
  )
}
