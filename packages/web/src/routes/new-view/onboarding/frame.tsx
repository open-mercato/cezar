import { CheckIcon, ChevronLeftIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { useWorkspaceConfig } from '@/api/queries'
import { BrandLockup } from '@/components/brand-mark'
import { cn } from '@/lib/utils'

import { useNewViewPhone, useNewViewSidebarMode } from '../new-view-shell'
import './onboarding.css'

/**
 * One onboarding screen in the prototype's bare layout (`render()` with no workspace yet). The shell
 * draws the bare chrome (`.app.nosidebar`: lockup top left, footer bottom left) once asked; on a
 * phone the screen keeps the prototype's top bar with the lockup. The body is `.firstrun .fr-in`.
 */
export function OnboardingScreen({ children, slot }: { children: ReactNode; slot: string }) {
  useNewViewSidebarMode('bare')
  const phone = useNewViewPhone()
  const branding = useWorkspaceConfig().data?.branding
  return (
    <div data-slot={slot} className={cn('nvob', phone && 'is-phone')}>
      {phone ? (
        <div className="ptop">
          <BrandLockup name={branding?.name ?? 'cezar'} logoUrl={branding?.logoUrl ?? null} />
        </div>
      ) : null}
      <div className="firstrun">
        <div className="fr-in">{children}</div>
      </div>
    </div>
  )
}

export interface RailStep {
  id: string
  label: string
  state: 'done' | 'current' | 'next'
  /** A done step can be reopened (going back). */
  onOpen?: () => void
}

/** Prototype `.fr-steps`: numbered, a check on what is done, the current one ringed. */
export function StepRail({ steps }: { steps: readonly RailStep[] }) {
  return (
    <ol className="fr-steps" aria-label="Setup steps" data-slot="nvob-steps">
      {steps.map((step, index) => {
        const mark = <span className="n">{step.state === 'done' ? <CheckIcon className="size-3" aria-hidden="true" /> : index + 1}</span>
        return (
          <li key={step.id} className={step.state === 'done' ? 'done' : undefined} aria-current={step.state === 'current' ? 'step' : undefined}>
            {step.state === 'done' && step.onOpen ? (
              <button type="button" onClick={step.onOpen} title={`Back to ${step.label.toLowerCase()}`}>
                {mark}
                {step.label}
              </button>
            ) : (
              <>
                {mark}
                {step.label}
              </>
            )}
          </li>
        )
      })}
    </ol>
  )
}

export function BackButton({ onClick, label = 'Back' }: { onClick: () => void; label?: string }) {
  return (
    <p className="fr-back">
      <button type="button" className="tbtn" onClick={onClick} data-slot="nvob-back">
        <ChevronLeftIcon className="size-3.5" aria-hidden="true" />
        {label}
      </button>
    </p>
  )
}

export function Spinner() {
  return <span className="spin" aria-hidden="true" />
}
