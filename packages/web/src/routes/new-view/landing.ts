import type { ManagerMessageLanding } from '@open-mercato/cezar-api-client'

/** Where a manager turn filed the user's message (item-a7bf0f), in the prototype's outcome words (`wcDo`). */
export function landingText(landed: ManagerMessageLanding): string {
  if (landed.kind === 'new-goal') return `New goal “${landed.goalTitle}”, tracking it`
  if (landed.kind === 'quick-task') return 'Started as a quick task'
  return landed.task ? `Added to “${landed.goalTitle}”, a task started` : `Added to “${landed.goalTitle}”`
}
