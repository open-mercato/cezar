import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { SendButton } from '@/components/send-button'

afterEach(cleanup)

describe('SendButton', () => {
  it('is an icon-only primary button labelled Send by default', () => {
    render(<SendButton />)
    const button = screen.getByRole('button', { name: 'Send' })
    expect(button.dataset.slot).toBe('send-button')
    expect(button.dataset.variant).toBe('primary')
    expect(button.querySelector('svg.lucide-arrow-up')).not.toBeNull()
  })

  it('shows a spinner instead of the arrow while busy', () => {
    render(<SendButton busy />)
    const button = screen.getByRole('button', { name: 'Send' })
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(button.querySelector('svg.lucide-arrow-up')).toBeNull()
  })

  it('keeps the arrow beside a visible label', () => {
    render(<SendButton>Continue</SendButton>)
    const button = screen.getByRole('button', { name: 'Continue' })
    expect(button.querySelector('svg.lucide-arrow-up')).not.toBeNull()
  })
})
