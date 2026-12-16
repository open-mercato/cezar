import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

import { NewViewPill, TryNewViewMenuItem } from './new-view-pill'

function wrap(children: ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(cleanup)

describe('new view is marked experimental', () => {
  it('labels the header pill and its tooltip experimental', () => {
    wrap(<NewViewPill />)
    const pill = screen.getByRole('button', { name: 'New view · experimental' })
    expect(pill.getAttribute('title')).toBe('You are trying the experimental new view')
  })

  it('tags the Try new view menu item Experimental', () => {
    wrap(
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger>more</DropdownMenuTrigger>
        <DropdownMenuContent>
          <TryNewViewMenuItem />
        </DropdownMenuContent>
      </DropdownMenu>,
    )
    const item = screen.getByRole('menuitem', { name: /Try new view/ })
    expect(item.querySelector('[data-slot="experimental-tag"]')?.textContent).toBe('Experimental')
    expect(item.textContent).toContain('Workspaces and goals')
    expect(item.textContent?.match(/experimental/gi)).toHaveLength(1)
  })
})
