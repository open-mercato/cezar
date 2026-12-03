/** Read state is independent of the goal’s actions. */
export function GoalUnreadDot() {
  return <>
    <span aria-hidden="true" data-slot="goal-unread" className="size-1.5 shrink-0 rounded-full bg-soft-foreground/70" />
    <span className="sr-only">Unread finished tasks</span>
  </>
}
