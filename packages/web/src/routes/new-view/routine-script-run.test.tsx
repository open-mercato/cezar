import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RoutineScriptImprovement, RoutineScriptRun, RoutineScriptsResponse } from '@open-mercato/cezar-api-client'

import { createQueryClient } from '@/api/query-client'
import {
  discardRoutineScriptChange, getRoutineScriptImprovements, getRoutineScriptRuns, getRoutineScripts, improveRoutineScript, keepRoutineScriptChange, runRoutineScript, switchRoutineScriptAgent,
  useRoutineScriptAgentChoices,
} from '@/api/routine-scripts'

import { resetTime, runHeadline, runItems, ScriptImprovePanel, ScriptRunCard } from './routine-script-run'
import { lastRunLabel, ScriptEditor, ScriptsPage } from './routine-scripts-ui'

// The hooks call their fetchers inside the module, so they are rebuilt here over the mocked fetchers.
vi.mock('@/api/routine-scripts', async (importOriginal) => {
  const { useQuery } = await import('@tanstack/react-query')
  const actual = await importOriginal<typeof import('@/api/routine-scripts')>()
  const getRoutineScriptFile = vi.fn(async (_project: string, path: string) => ({ path, content: '#!/usr/bin/env bash\n# Prints open items\necho demo\n' }))
  const getRoutineScriptRuns = vi.fn(async () => ({ runs: [] as RoutineScriptRun[] }))
  const getRoutineScriptImprovements = vi.fn(async () => ({ improvements: [] as RoutineScriptImprovement[] }))
  return {
    ...actual,
    getRoutineScripts: vi.fn(),
    getRoutineScriptFile,
    getRoutineScriptRuns,
    getRoutineScriptImprovements,
    runRoutineScript: vi.fn(async () => ({ runId: 'run-new' })),
    improveRoutineScript: vi.fn(async () => ({ taskId: 'task-1' })),
    keepRoutineScriptChange: vi.fn(async () => ({ ok: true })),
    discardRoutineScriptChange: vi.fn(async () => ({ ok: true })),
    switchRoutineScriptAgent: vi.fn(async () => ({ summary: 'Switched' })),
    useRoutineScriptAgentChoices: vi.fn((_project: string, _automationId?: string, automatic = true) => useQuery({ queryKey: ['agents', automatic], queryFn: async () => ({
      automatic: { runner: 'claude', agentProfile: 'default', label: 'default account', model: 'sample-model' },
      limits: [{ runner: 'claude', agentProfile: 'default', until: new Date(Date.now() + 3_600_000).toISOString() }],
    }) })),
    useRoutineScriptFile: (projectId: string | undefined, path: string | undefined, _sha?: string, enabled = true) =>
      useQuery({ queryKey: ['file', projectId, path], queryFn: () => getRoutineScriptFile(projectId!, path!), enabled: enabled && !!path }),
    useRoutineScriptRuns: (projectId: string | undefined, path: string | undefined, enabled = true) =>
      useQuery({ queryKey: actual.scriptRunKeys.runs(projectId ?? '', path ?? ''), queryFn: () => getRoutineScriptRuns(), enabled: enabled && !!path }),
    useRoutineScriptImprovements: (projectId: string | undefined, enabled = true) =>
      useQuery({ queryKey: actual.scriptRunKeys.improvements(projectId ?? ''), queryFn: () => getRoutineScriptImprovements(), enabled }),
  }
})
// Two connected agents, so the agent pickers offer a choice.
vi.mock('@/lib/provider-status', async (importOriginal) => ({ ...(await importOriginal<object>()), usableRunners: () => ['claude', 'codex'] }))
vi.mock('@/api/queries', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useProviderStatus: () => ({ data: { providers: [] }, isSuccess: true, isPending: false, isError: false }),
}))
vi.mock('@/components/ui/toaster', async (importOriginal) => ({ ...(await importOriginal<object>()), toast: vi.fn() }))

beforeEach(() => {
  vi.mocked(getRoutineScriptRuns).mockResolvedValue({ runs: [] })
  vi.mocked(getRoutineScriptImprovements).mockResolvedValue({ improvements: [] })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

const wrap = (children: ReactNode, entry = '/') => (
  <QueryClientProvider client={createQueryClient()}><MemoryRouter initialEntries={[entry]}>{children}</MemoryRouter></QueryClientProvider>
)
const commit = { sha: 'a'.repeat(40), at: '2026-12-01T09:00:00.000Z', message: 'Add check.sh', author: { kind: 'you' as const, label: 'you' }, files: ['demo/check.sh'] }
const listing: RoutineScriptsResponse = {
  dir: '/home/demo/.cezar/scripts', project: 'demo', commits: 2,
  files: [
    { path: 'demo/check.sh', size: 20, lastCommit: commit, routines: [{ id: 'a1', name: 'Sample check', enabled: true }] },
    { path: 'demo/other.sh', size: 20, lastCommit: commit, routines: [] },
  ],
  routines: [{ id: 'a1', name: 'Sample check', enabled: true, refs: [{ kind: 'store', path: 'demo/check.sh', exists: true }] }],
}
const run = (patch: Partial<RoutineScriptRun> = {}): RoutineScriptRun => ({
  id: 'run-1', path: 'demo/check.sh', draft: false, gate: true, automationId: 'a1', automationName: 'Sample check',
  command: 'bash "$CEZ_SCRIPTS_DIR/demo/check.sh"', cwd: 'the project folder', timeoutSec: 300,
  startedAt: new Date(Date.now() - 5_000).toISOString(), finishedAt: new Date().toISOString(), status: 'done',
  result: { verdict: 'work', agentStarts: true, exitCode: 0, timedOut: false, durationMs: 2_400, stdout: '[{"number":12,"title":"Sample item","reason":"new"}]\n', stderr: '' },
  ...patch,
})
const improvement = (patch: Partial<RoutineScriptImprovement> = {}): RoutineScriptImprovement => ({
  taskId: 'task-1', path: 'demo/check.sh', request: 'Also print the count', createdAt: commit.at, status: 'working', base: 'echo demo\n', ...patch,
})

describe('script run card', () => {
  it('says whether a gate would start the agent, and with what', () => {
    expect(runHeadline(run()).text).toBe('Would start the agent with 1 item')
    expect(runHeadline(run({ result: { ...run().result!, verdict: 'nothing', agentStarts: false, stdout: '' } })).text).toBe('Would skip the agent: nothing to do')
    expect(runHeadline(run({ result: { ...run().result!, verdict: 'failed', exitCode: 2 } }))).toEqual({ text: 'Failed: the routine would stop here (exit 2)', tone: 'bad' })
    expect(runHeadline(run({ gate: false, result: { ...run().result!, exitCode: 1 } })).text).toBe('Failed with exit 1')
    expect(runHeadline(run({ status: 'running', result: undefined })).tone).toBe('busy')
    expect(runItems('[{"number":3,"title":"A","reason":"new"},{"id":"x","name":"B"}]')).toEqual([
      { key: '#3', title: 'A', note: 'new' }, { key: 'x', title: 'B' },
    ])
    expect(runItems('plain text')).toBeNull()
  })

  it('shows the duration and exit code, and offers a fix for a failed run', () => {
    const onFix = vi.fn()
    render(wrap(<ScriptRunCard projectId="demo" run={run({ result: { ...run().result!, verdict: 'failed', exitCode: 3, summary: 'jq: parse error' } })} onFix={onFix} />))
    expect(screen.getByText(/2\.4 s · exit 3/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Ask the agent to fix it/ }))
    expect(onFix).toHaveBeenCalledWith('Fix it: it failed with exit 3: jq: parse error')
  })
})

describe('Scripts page: Run and Edit with agent', () => {
  it('has no per-row Edit with agent button, and shows the agent row states', async () => {
    vi.mocked(getRoutineScripts).mockResolvedValue(listing)
    vi.mocked(getRoutineScriptImprovements).mockResolvedValue({ improvements: [
      improvement(), improvement({ taskId: 'task-2', path: 'demo/other.sh', status: 'ready', draft: 'echo two\n' }),
    ] })
    render(wrap(<ScriptsPage workspaceId="w1" projects={[{ id: 'demo', name: 'Demo' }]} />))
    expect(await screen.findByText('Agent working')).toBeTruthy()
    expect(await screen.findByRole('button', { name: /Change ready · Review/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Edit with agent' })).toBeNull()
  })

  it('opens the describe-a-change box focused beside Run, and starts an agent task', async () => {
    vi.mocked(getRoutineScripts).mockResolvedValue(listing)
    render(wrap(<ScriptsPage workspaceId="w1" projects={[{ id: 'demo', name: 'Demo' }]} />, '/?project=demo&script=demo%2Fcheck.sh'))
    fireEvent.click(await screen.findByRole('button', { name: 'Edit with agent' }))
    const box = screen.getByRole('textbox', { name: 'Describe a change' })
    await waitFor(() => expect(document.activeElement).toBe(box))
    fireEvent.change(box, { target: { value: 'Skip drafts' } })
    fireEvent.submit(box.closest('form')!)
    await waitFor(() => expect(improveRoutineScript).toHaveBeenCalledWith('demo', { path: 'demo/check.sh', request: 'Skip drafts', automationId: 'a1' }))
  })

  it('runs the script as its routine', async () => {
    vi.mocked(getRoutineScripts).mockResolvedValue(listing)
    render(wrap(<ScriptsPage workspaceId="w1" projects={[{ id: 'demo', name: 'Demo' }]} />, '/?project=demo&script=demo%2Fcheck.sh'))
    fireEvent.click(await screen.findByRole('button', { name: 'Run' }))
    await waitFor(() => expect(runRoutineScript).toHaveBeenCalledWith('demo', { path: 'demo/check.sh', automationId: 'a1' }))
  })

  it('reviews a ready change: diff, new output, Keep and Discard', async () => {
    vi.mocked(getRoutineScripts).mockResolvedValue(listing)
    vi.mocked(getRoutineScriptImprovements).mockResolvedValue({ improvements: [improvement({ status: 'ready', draft: 'echo demo\necho count\n', draftSha256: 'd'.repeat(64) })] })
    vi.mocked(getRoutineScriptRuns).mockResolvedValue({ runs: [run({ id: 'run-d', draft: true, taskId: 'task-1' })] })
    render(wrap(<ScriptsPage workspaceId="w1" projects={[{ id: 'demo', name: 'Demo' }]} />, '/?project=demo&script=demo%2Fcheck.sh'))
    expect(await screen.findByText(/New output/)).toBeTruthy()
    expect(document.querySelector('[data-slot="script-improve-diff"]')?.textContent).toContain('echo count')
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    await waitFor(() => expect(keepRoutineScriptChange).toHaveBeenCalledWith('demo', 'task-1', 'd'.repeat(64), 'Also print the count'))
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(discardRoutineScriptChange).toHaveBeenCalledWith('demo', 'task-1'))
  })

  it('runs the agent’s version only on a click', async () => {
    vi.mocked(getRoutineScripts).mockResolvedValue(listing)
    vi.mocked(getRoutineScriptImprovements).mockResolvedValue({ improvements: [improvement({ status: 'ready', draft: 'echo demo\necho count\n', draftSha256: 'd'.repeat(64) })] })
    render(wrap(<ScriptsPage workspaceId="w1" projects={[{ id: 'demo', name: 'Demo' }]} />, '/?project=demo&script=demo%2Fcheck.sh'))
    const button = await screen.findByRole('button', { name: /Test run this version/ })
    expect(screen.getByText(/has not run here yet/)).toBeTruthy()
    expect(runRoutineScript).not.toHaveBeenCalled()
    fireEvent.click(button)
    await waitFor(() => expect(runRoutineScript).toHaveBeenCalledWith('demo', { path: 'demo/check.sh', content: 'echo demo\necho count\n', taskId: 'task-1' }))
  })

  it('names a stopped or interrupted last run, never "Nothing to do"', () => {
    const stopped = run({ status: 'stopped', result: undefined })
    expect(lastRunLabel(stopped, runHeadline(stopped).tone)).toBe('Stopped')
    const restarted = run({ status: 'stopped', result: undefined, error: 'cezar restarted during the run.' })
    expect(lastRunLabel(restarted, runHeadline(restarted).tone)).toBe('Interrupted')
    const quiet = run({ result: { ...run().result!, verdict: 'nothing', agentStarts: false, stdout: '' } })
    expect(lastRunLabel(quiet, runHeadline(quiet).tone)).toBe('Nothing to do')
  })

  it('test-runs an unsaved draft from Edit', async () => {
    render(wrap(<ScriptEditor projectId="demo" path="demo/check.sh" onDone={() => {}} />))
    const editor = await screen.findByRole('textbox', { name: 'Edit check.sh' })
    fireEvent.change(editor, { target: { value: 'echo changed\n' } })
    fireEvent.click(screen.getByRole('button', { name: /Test run/ }))
    await waitFor(() => expect(runRoutineScript).toHaveBeenCalledWith('demo', { path: 'demo/check.sh', content: 'echo changed\n' }))
  })
})

describe('Edit with agent: which agent runs it', () => {
  it('shows a reset time with its day unless it is today', () => {
    const now = new Date('2026-12-18T09:00:00')
    expect(resetTime(new Date('2026-12-18T14:30:00').toISOString(), now)).not.toMatch(/Dec/)
    expect(resetTime(new Date('2026-12-19T14:30:00').toISOString(), now)).toMatch(/Dec/)
  })

  it('labels the agent in the describe-a-change box, says what Automatic picks, and starts on a picked account', async () => {
    vi.mocked(getRoutineScripts).mockResolvedValue(listing)
    render(wrap(<ScriptsPage workspaceId="w1" projects={[{ id: 'demo', name: 'Demo' }]} />, '/?project=demo&script=demo%2Fcheck.sh'))
    fireEvent.click(await screen.findByRole('button', { name: 'Edit with agent' }))
    const picker = document.querySelector('[data-slot="script-edit-agent-engine"]')!
    expect(picker.textContent).toContain('Agent')
    await waitFor(() => expect(picker.textContent).toContain('Automatic (claude · default) · sample-model'))
    fireEvent.pointerDown(picker.querySelector('[data-slot="script-agent-pill"]')!)
    expect((await screen.findByRole('menuitemradio', { name: /^claude · default/ })).textContent).toContain('Out of limits')
    fireEvent.click(screen.getByRole('menuitemradio', { name: /codex · default/ }))
    const box = screen.getByRole('textbox', { name: 'Describe a change' })
    fireEvent.change(box, { target: { value: 'Skip drafts' } })
    fireEvent.submit(box.closest('form')!)
    await waitFor(() => expect(improveRoutineScript).toHaveBeenCalledWith('demo', expect.objectContaining({ request: 'Skip drafts', agent: { runner: 'codex', agentProfile: 'default' } })))
  })

  it('names the account that ran out of limits and switches it to another account', async () => {
    render(wrap(<ScriptImprovePanel projectId="demo" onChangeFurther={() => {}}
      improvement={improvement({ status: 'waiting', limitResetsAt: new Date(Date.now() + 3_600_000).toISOString(), agent: { runner: 'claude', agentProfile: 'default', model: 'sample-model' } })} />))
    expect(screen.getByText('claude · default is out of limits')).toBeTruthy()
    // A live round's picker has no Automatic row, so it asks only for the limits.
    expect(vi.mocked(useRoutineScriptAgentChoices).mock.calls.every(([, , automatic]) => automatic === false)).toBe(true)
    const pill = document.querySelector('[data-slot="script-improve-agent"] [data-slot="script-agent-pill"]')!
    expect(pill.textContent).toContain('claude · default · sample-model')
    fireEvent.pointerDown(pill)
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /codex · default/ }))
    await waitFor(() => expect(switchRoutineScriptAgent).toHaveBeenCalledWith('demo', 'task-1', { runner: 'codex', agentProfile: 'default' }))
  })

  it('sends no switch for the account the round is already on, even when it names no account', async () => {
    render(wrap(<ScriptImprovePanel projectId="demo" onChangeFurther={() => {}} improvement={improvement({ agent: { runner: 'claude' } })} />))
    fireEvent.pointerDown(document.querySelector('[data-slot="script-agent-pill"]')!)
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /claude · default/ }))
    await new Promise((done) => setTimeout(done, 20))
    expect(switchRoutineScriptAgent).not.toHaveBeenCalled()
  })

  it('shows a passing retry neutrally, not as out of limits', () => {
    render(wrap(<ScriptImprovePanel projectId="demo" onChangeFurther={() => {}}
      improvement={improvement({ status: 'waiting', retryAt: new Date(Date.now() + 60_000).toISOString(), agent: { runner: 'claude' } })} />))
    expect(screen.getByText('Retrying after a provider error')).toBeTruthy()
    expect(screen.queryByText(/out of limits/)).toBeNull()
  })
})
