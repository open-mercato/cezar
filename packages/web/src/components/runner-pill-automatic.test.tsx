import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { RunnerPill } from '@/components/picker-pill'

/** An automation's runner pill can stay unpinned, so its tasks follow the workspace's accounts. */
describe('RunnerPill · Automatic', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  const mount = (props: Partial<Parameters<typeof RunnerPill>[0]>) => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
    const onPick = vi.fn()
    render(
      <QueryClientProvider client={createQueryClient()}>
        <RunnerPill runners={['claude', 'codex']} value="claude" onPick={onPick} {...props} />
      </QueryClientProvider>,
    )
    fireEvent.pointerDown(document.querySelector('[data-slot="runner-pill"]')!)
    return onPick
  }

  it('shows Automatic as the choice while nothing is pinned, and clears a pin when picked', async () => {
    const onAutomatic = vi.fn()
    mount({ automatic: true, onAutomatic })
    const row = await waitFor(() => screen.getByRole('menuitemradio', { name: /Automatic/ }))
    expect(row.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('menuitemradio', { name: /codex/ }))
    expect(onAutomatic).not.toHaveBeenCalled()
  })

  it('picks Automatic back from a pinned runner', async () => {
    const onAutomatic = vi.fn()
    const onPick = mount({ automatic: false, onAutomatic })
    fireEvent.click(await waitFor(() => screen.getByRole('menuitemradio', { name: /Automatic/ })))
    expect(onAutomatic).toHaveBeenCalledTimes(1)
    expect(onPick).not.toHaveBeenCalled()
  })

  it('offers no Automatic row on surfaces that always pin', async () => {
    mount({})
    await waitFor(() => expect(screen.getByRole('menuitemradio', { name: /codex/ })).toBeTruthy())
    expect(screen.queryByRole('menuitemradio', { name: /Automatic/ })).toBeNull()
  })
})
