import { useRef, type ReactNode } from 'react'

import type { QuestionReviewState } from '@open-mercato/cezar-api-client'

import { REVIEW_STATES } from './review-state'

/** Comment / Approve / Request changes: one tap picks, arrows move (one tab stop). */
export function ReviewStateGroup({ state, onState, disabled, className, buttonClass, label }: {
  state: QuestionReviewState
  onState: (state: QuestionReviewState) => void
  disabled: boolean
  className: string
  buttonClass: (value: QuestionReviewState, checked: boolean) => string
  label: (entry: (typeof REVIEW_STATES)[number], checked: boolean) => ReactNode
}) {
  const group = useRef<HTMLDivElement>(null)
  const move = (delta: number) => {
    if (disabled) return
    const index = REVIEW_STATES.findIndex((entry) => entry.value === state)
    const next = REVIEW_STATES[(index + delta + REVIEW_STATES.length) % REVIEW_STATES.length]!
    onState(next.value)
    group.current?.querySelector<HTMLElement>(`[data-state="${next.value}"]`)?.focus()
  }
  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label="Review state"
      data-slot="ask-review-state"
      className={className}
      onKeyDown={(event) => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') { event.preventDefault(); move(1) }
        if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') { event.preventDefault(); move(-1) }
      }}
    >
      {REVIEW_STATES.map((entry) => {
        const checked = entry.value === state
        return (
          <button key={entry.value} type="button" role="radio" aria-checked={checked} tabIndex={checked ? 0 : -1} data-state={entry.value}
            disabled={disabled} onClick={() => onState(entry.value)} className={buttonClass(entry.value, checked)}>
            {label(entry, checked)}
          </button>
        )
      })}
    </div>
  )
}
