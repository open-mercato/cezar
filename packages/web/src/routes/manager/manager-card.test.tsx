import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { ManagerCard } from './manager-card'

describe('ManagerCard', () => {
  it('keeps the header icon from shrinking so a long title truncates instead', () => {
    render(<ManagerCard icon={<svg data-testid="icon" />} title="A very long synthetic card title that cannot fit">Body</ManagerCard>)
    const slot = document.querySelector('[data-slot="manager-card-icon"]') as HTMLElement
    expect(slot.className).toContain('shrink-0')
    expect(slot.querySelector('svg')).toBeTruthy()
    const title = slot.nextElementSibling as HTMLElement
    expect(title.className).toContain('truncate')
    expect(title.className).toContain('min-w-0')
  })

  it('renders no icon slot without an icon', () => {
    const { container } = render(<ManagerCard title="Plain">Body</ManagerCard>)
    expect(container.querySelector('[data-slot="manager-card-icon"]')).toBeNull()
  })
})
