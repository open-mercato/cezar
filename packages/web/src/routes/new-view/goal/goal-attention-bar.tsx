import { ArrowUpRightIcon, ChevronDownIcon } from 'lucide-react'
import { Link } from 'react-router'

import { usePendingDismissals, useQuestions } from '@/api/questions'
import { DismissQuestionButton, DismissQuestionMenuItem, closedQuestionKeys } from '@/routes/questions/dismiss-question-button'
import { useGoals } from '@/api/goals'
import { OpeningButton } from '@/components/open-feedback'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { inlineReferenceText } from '@/lib/managers'
import { ManagerReferenceText } from '@/routes/manager/manager-reference'

import { useWorkspaceGoalActions, type GoalAction } from '../goal-attention'
import { unfoldQuestion } from './question-fold'

const ACTION_TEXT = { question: 'Open question', approval: 'Open approval', failure: 'Open failed task', merge: 'Open pull request' }

function actionLink(action: GoalAction, concise: boolean) {
  // A link can't hold the chips' own links, so labels and menu rows read the markers as `#12`.
  const title = inlineReferenceText(action.title)
  const label = `${ACTION_TEXT[action.kind]} ${title}`
  const text = <span className={concise ? undefined : 'truncate'}>{concise ? ACTION_TEXT[action.kind] : title}</span>
  const { decisionId } = action
  const props = { 'aria-label': label, ...(decisionId ? { onClick: () => unfoldQuestion(decisionId) } : {}) }
  return action.kind === 'merge'
    ? <a {...props} href={action.href} target="_blank" rel="noreferrer">{text}<ArrowUpRightIcon aria-hidden="true" className="size-3" /></a>
    : <Link {...props} to={action.href}>{text}</Link>
}

/** A short route to each action. The existing goal reply and task pages handle the action itself. */
export function GoalAttentionBar({ workspaceId, goalId, openingId }: {
  workspaceId: string
  goalId: string
  /** The card a click asked for and the page is still reading: its button goes busy (item-845533). */
  openingId?: string | undefined
}) {
  const goals = useGoals(workspaceId).data?.goals
  const actions = useWorkspaceGoalActions(workspaceId, goals).get(goalId) ?? []
  const questions = useQuestions(actions.some((action) => action.kind === 'question')).data
  const hidden = closedQuestionKeys(questions, usePendingDismissals())
  const [first, ...more] = actions.filter((action) => !action.questionKey || !hidden.has(action.questionKey))
  if (!first) return null
  return (
    // `min-h-11` + the border is TOOL_BAND (layout-bands.ts): an open branch's tool row ends on this line.
    <section aria-label="Goal attention" data-slot="goal-attention" className="shrink-0 border-b border-border bg-muted/40">
      <div className="mx-auto flex min-h-11 w-full max-w-[860px] items-center gap-2 px-3 text-ui md:px-6">
        <p data-slot="goal-attention-title" className="min-w-0 flex-1 truncate font-medium"><ManagerReferenceText text={first.title} /></p>
        {openingId !== undefined && first.decisionId === openingId
          ? <OpeningButton className="pointer-coarse:min-h-11" />
          : <Button asChild size="sm" variant="outline" className="shrink-0 pointer-coarse:min-h-11">{actionLink(first, true)}</Button>}
        {first.questionKey ? <DismissQuestionButton questionKey={first.questionKey} compact /> : null}
        {more.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="sm" variant="ghost" className="shrink-0 pointer-coarse:min-h-11" aria-label={`${more.length} more ${more.length === 1 ? 'action' : 'actions'}`}>
                +{more.length}<ChevronDownIcon aria-hidden="true" className="size-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-w-[min(22rem,calc(100vw-1rem))]">
              {more.map((action) => (
                <div key={action.href} className="flex items-center gap-1">
                  <DropdownMenuItem asChild className="min-w-0 flex-1">{actionLink(action, false)}</DropdownMenuItem>
                  {action.questionKey ? <DismissQuestionMenuItem questionKey={action.questionKey} label={inlineReferenceText(action.title)} /> : null}
                </div>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    </section>
  )
}
