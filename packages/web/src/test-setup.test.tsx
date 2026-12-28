import { notifyManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

afterEach(cleanup)

// The two tests are one scenario: the second observes what the setup's afterEach did to the first.
describe('test-setup: query notifications do not outlive their test', { shuffle: false }, () => {
  let delivered: boolean | undefined

  it('a test ends with a notification still queued', () => {
    const client = new QueryClient()
    function Probe() {
      useQuery({ queryKey: ['probe'], queryFn: () => 'a', initialData: 'a', staleTime: Infinity })
      return null
    }
    render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    )
    delivered = false
    notifyManager.schedule(() => {
      delivered = true
    })
    client.setQueryData(['probe'], 'b')
    expect(delivered).toBe(false)
  })

  it('it was delivered before the next test, while jsdom still existed', () => {
    expect(delivered).toBe(true)
  })
})
