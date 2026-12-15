export function GoalAttentionDot({ unread }: { unread: boolean }) {
  return <>
    <span aria-hidden="true" data-slot={unread ? 'goal-unread' : 'goal-attention'} className="size-1.5 shrink-0 rounded-full bg-soft-foreground/70" />
    {unread ? <span className="sr-only">Unread finished tasks</span> : null}
  </>
}
