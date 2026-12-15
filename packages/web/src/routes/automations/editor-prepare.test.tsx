import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PrepareInput } from '@open-mercato/cezar-api-client'

const mocks = vi.hoisted(() => ({ tryScript: vi.fn() }))
vi.mock('@/api/client', async importOriginal => ({ ...(await importOriginal<typeof import('@/api/client')>()), tryPrepareScript: mocks.tryScript }))

import { EditorPrepare, prepareModeOf, withMode } from './editor-prepare'

afterEach(cleanup)

function Harness({ initial, onChange }: { initial: PrepareInput | null; onChange?: (value: PrepareInput | null) => void }) {
  const [prepare, setPrepare] = useState(initial)
  return (
    <QueryClientProvider client={new QueryClient()}>
      <EditorPrepare prepare={prepare} prompt="Fix: {{script.output}}" onChange={(value) => { setPrepare(value); onChange?.(value) }} />
    </QueryClientProvider>
  )
}

describe('prepare modes', () => {
  it('maps a prepare block to its mode and keeps the command across switches', () => {
    expect(prepareModeOf(null)).toBe('agent')
    expect(prepareModeOf({ run: 'x' })).toBe('script-agent')
    expect(prepareModeOf({ run: 'x', agentWhen: 'never' })).toBe('script')
    const script = withMode({ run: 'x', agentWhen: 'always' }, 'script', null)
    expect(script).toEqual({ run: 'x', agentWhen: 'never' })
    expect(withMode(script, 'script-agent', null)).toEqual({ run: 'x' })
    expect(withMode(null, 'script-agent', { run: 'kept' })).toEqual({ run: 'kept' })
  })
})

describe('EditorPrepare', () => {
  it('shows the real default timeout and the gate labels', () => {
    render(<Harness initial={{ run: 'bash scripts/audit.sh' }} />)
    expect(screen.getByText(/300 s timeout/)).toBeTruthy()
    expect(screen.getByText('when it prints something')).toBeTruthy()
  })

  it('switches to agent only and back without losing the command', () => {
    const onChange = vi.fn()
    render(<Harness initial={{ run: 'bash scripts/audit.sh' }} onChange={onChange} />)
    fireEvent.click(screen.getByRole('radio', { name: /Agent only/ }))
    expect(onChange).toHaveBeenLastCalledWith(null)
    fireEvent.click(screen.getByRole('radio', { name: /Script → agent/ }))
    expect(onChange).toHaveBeenLastCalledWith({ run: 'bash scripts/audit.sh' })
  })

  it('moves focus and selection with arrow keys and keeps one tab stop', () => {
    render(<Harness initial={null} />)
    const agent = screen.getByRole('radio', { name: /Agent only/ })
    const script = screen.getByRole('radio', { name: /Script only/ })
    const pipeline = screen.getByRole('radio', { name: /Script → agent/ })
    expect([agent.tabIndex, script.tabIndex, pipeline.tabIndex]).toEqual([0, -1, -1])
    agent.focus()
    fireEvent.keyDown(agent, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(script)
    expect(script.getAttribute('aria-checked')).toBe('true')
    fireEvent.keyDown(script, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(pipeline)
    expect([agent.tabIndex, script.tabIndex, pipeline.tabIndex]).toEqual([-1, -1, 0])
    fireEvent.keyDown(pipeline, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(script)
  })

  it('tries the script and shows the verdict and prompt', async () => {
    mocks.tryScript.mockResolvedValue({ verdict: 'nothing', agentStarts: false, exitCode: 0, timedOut: false, durationMs: 1500, stdout: '', stderr: '' })
    render(<Harness initial={{ run: 'bash scripts/audit.sh' }} />)
    fireEvent.click(screen.getByRole('button', { name: /Try it/ }))
    await waitFor(() => expect(screen.getByText('Nothing to do in 1.5 s — no agent would start.')).toBeTruthy())
    expect(mocks.tryScript).toHaveBeenCalledWith({ prepare: { run: 'bash scripts/audit.sh' }, prompt: 'Fix: {{script.output}}' })
  })
})
