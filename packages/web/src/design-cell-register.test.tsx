import { useQuery } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { installDesignFetch } from '../design/api'
import { InlineFrame } from '../design/frame'
import type { DesignScenarioModule } from '../design/types'

function Asks() {
  const answer = useQuery({
    queryKey: ['sample-answer'],
    queryFn: async () => (await (await fetch('/api/v1/p/sample/answer')).json()) as { text: string },
  })
  return <p>{answer.data?.text ?? 'waiting'}</p>
}

const mod: DesignScenarioModule = {
  component: 'Asks',
  scenarios: [{ id: 'ready', label: 'Ready', render: () => <Asks /> }],
  api: (request) => (request.path === '/answer' ? { text: 'answered' } : undefined),
}

describe('design cells', () => {
  let uninstall: (() => void) | undefined
  afterEach(() => {
    uninstall?.()
    cleanup()
  })

  // Registered in a useEffect, the cell came after its child's query had already fetched on mount,
  // so the request had no owner and stayed pending forever.
  it('answer a query that fetches on mount from the scenario api', async () => {
    uninstall = installDesignFetch(window)
    render(<InlineFrame mod={mod} target={{ component: 'Asks', scenario: 'ready', theme: 'dark' }} width={400} title="Asks" storageScope="sample" />)
    expect(await screen.findByText('answered', {}, { timeout: 2_000 })).toBeTruthy()
  })
})
