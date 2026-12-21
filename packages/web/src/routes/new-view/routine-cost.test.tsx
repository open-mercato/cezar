import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { PROPOSAL_SCRIPT_CHANGED, type AutomationProposalResponse } from '@open-mercato/cezar-api-client'
import { ApiError } from '@/api/client'

import * as routinesSource from './routines-source'
import { CostComparison, RoutineConversionHint, RoutineCostSection, stepFromActivity } from './routine-cost'
import { attentionOf, needItems } from './routines-model'
import type { Routine } from './routines-source'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function makeRoutine(overrides: Partial<Routine> = {}): Routine {
  return {
    id: 'automation:proj-1:auto-1',
    title: 'Nightly dependency audit',
    source: { kind: 'automation', projectId: 'proj-1', projectName: 'web-app', automationId: 'auto-1', automationKind: 'schedule' },
    goalId: 'goal-1',
    on: true,
    pausedWithGoal: false,
    pending: false,
    when: 'Every day at 03:00',
    what: { kind: 'task', workflow: 'quick-task', project: 'web-app', prompt: 'Run npm audit and open a PR if needed.' },
    report: 'fail',
    whenValue: null,
    raw: '0 3 * * *',
    triggerKind: 'schedule',
    runs7d: 7,
    runs: [],
    canRunNow: true,
    ...overrides,
  }
}

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}

function baseCost(overrides: Partial<AutomationProposalResponse['cost']> = {}): AutomationProposalResponse['cost'] {
  return {
    tokensThisWeek: 240_000,
    tokensPerRun: 40_000,
    nothingShare: 70,
    runsSampled: 10,
    perWeek: 7,
    signal: null,
    trend: { weeks: [], runs: [] },
    consecutiveScriptFailures: 0,
    ...overrides,
  }
}

/** The current step sweeps like the manager's thinking line; done steps are checked, later ones plain. */
function expectWorkingProgress() {
  const items = [...document.querySelectorAll('[data-slot="routine-cost-steps"] li')]
  const now = items.find((li) => li.getAttribute('data-state') === 'now')!
  expect(now.querySelector('.shimmer.working-shimmer.shimmer-emphasis')?.textContent).toBe(now.textContent)
  for (const li of items.filter((item) => item.getAttribute('data-state') !== 'now')) expect(li.querySelector('.shimmer')).toBeNull()
  for (const li of items.filter((item) => item.getAttribute('data-state') === 'done')) expect(li.textContent).toContain('✓')
  expect(document.querySelector('[data-slot="routine-cost-progress-fill"]')?.classList.contains('progress-active')).toBe(true)
}

describe('RoutineCostSection', () => {
  it('shows an automation’s converter at work: the current step shines and the bar moves', () => {
    wrap(
      <RoutineCostSection
        routine={makeRoutine()}
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Run checks."
        initialData={{ proposal: null, analysing: { runId: 'conv-1', projectId: 'proj-1', step: 2 }, scriptFilesStatus: [], cost: baseCost(), conversion: null, stale: false, converterEstimate: 58_000 }}
      />,
    )
    expect([...document.querySelectorAll('[data-slot="routine-cost-steps"] li')].map((li) => li.getAttribute('data-state'))).toEqual(['done', 'now', 'todo', 'todo', 'todo', 'todo'])
    expectWorkingProgress()
  })

  it('names the converter’s agent and model, and a limit wait across every listed account', () => {
    const until = '2026-12-18T12:00:00.000Z'
    wrap(
      <RoutineCostSection
        routine={makeRoutine()}
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Run checks."
        initialData={{ proposal: null, analysing: { runId: 'conv-1', projectId: 'proj-1', status: 'queued', runner: 'codex', model: 'gpt-5.2', queueWaitReason: { kind: 'usage-reset', until, timeZone: 'UTC', anyAccount: true } }, scriptFilesStatus: [], cost: baseCost(), conversion: null, stale: false, converterEstimate: 58_000 }}
      />,
    )
    expect(document.querySelector('[data-slot="routine-cost-agent"]')?.textContent).toBe(' on Codex · gpt-5.2')
    expect(document.querySelector('[data-slot="routine-cost-queued"]')?.textContent).toBe('Not started yet · Waiting for any account’s limit to reset · 12:00 · UTC')
    expect(document.querySelector('[data-slot="routine-cost-queued"]')?.getAttribute('title')).toBe('Waiting for any account’s limit to reset · 12:00 · UTC')
  })

  it('shows the converter’s latest activity under the current step only, shortened and live', () => {
    class FakeSource {
      static all: FakeSource[] = []
      listeners: ((message: { data: string }) => void)[] = []
      constructor(readonly url: string) { FakeSource.all.push(this) }
      addEventListener(_name: string, listener: (message: { data: string }) => void) { this.listeners.push(listener) }
      close() {}
      emit(text: string) {
        const event = { type: 'item.started', ts: new Date().toISOString(), item: { kind: 'tool', id: text, name: 'Bash', toolKind: 'execute', title: text } }
        act(() => { for (const listener of this.listeners) listener({ data: JSON.stringify({ projectId: 'proj-1', runId: 'conv-1', events: [event] }) }) })
      }
    }
    vi.stubGlobal('EventSource', FakeSource)
    onTestFinished(() => { vi.unstubAllGlobals() })
    wrap(
      <RoutineCostSection
        routine={makeRoutine()}
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Run checks."
        initialData={{ proposal: null, analysing: { runId: 'conv-1', projectId: 'proj-1', step: 2 }, scriptFilesStatus: [], cost: baseCost(), conversion: null, stale: false, converterEstimate: 58_000 }}
      />,
    )
    // Nothing heard yet: no line, no placeholder.
    expect(document.querySelector('[data-slot="routine-cost-step-activity"]')).toBeNull()
    expect(decodeURIComponent(FakeSource.all[0]!.url)).toContain('runs=proj-1/conv-1')

    FakeSource.all[0]!.emit('Ran cd /tmp/sample-repo/.ai/cezar/worktrees/conv-1 && npm test')
    const line = () => document.querySelector('[data-slot="routine-cost-step-activity"]')
    expect(line()?.textContent).toBe('Ran npm test')
    expect(line()?.closest('li')?.getAttribute('data-state')).toBe('now')
    expect(line()?.classList.contains('truncate')).toBe(true)
    expect(line()?.closest('.shimmer')).toBeNull()
    expect(line()?.querySelector('.shimmer')).toBeNull()

    FakeSource.all[0]!.emit('Read src/sample.ts')
    expect(line()?.textContent).toBe('Read src/sample.ts')
    expect(document.querySelectorAll('[data-slot="routine-cost-step-activity"]')).toHaveLength(1)
  })


  it('shows only the numbers without a signal, and the Optimize usage menu still opens the confirm', () => {
    wrap(
      <RoutineCostSection
        routine={makeRoutine()}
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Run checks."
        initialData={{
          proposal: null,
          analysing: null,
          scriptFilesStatus: [],
          cost: baseCost({ tokensThisWeek: 3_000, tokensPerRun: 1_000, nothingShare: 0, signal: null }),
          conversion: null,
          stale: false,
          converterEstimate: 58_000,
        }}
      />,
    )
    expect(screen.getByText('Tokens this week')).toBeTruthy()
    expect(screen.getByText('3 k')).toBeTruthy()
    expect(screen.queryByText(/Nothing to optimise/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /Optimize automation/ })).toBeNull()
    expect(document.querySelector('[data-slot="routine-cost-confirm"]')).toBeNull()
  })

  it('shows a script gate per agent run, with its quiet checks as nothing to do and no Optimize nudge', () => {
    wrap(
      <RoutineCostSection
        routine={makeRoutine()}
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Review the pull request."
        initialData={{
          proposal: null,
          analysing: null,
          scriptFilesStatus: [],
          cost: baseCost({ tokensThisWeek: 5_220_000, tokensPerRun: 130_500, nothingShare: 93, perWeek: 572, perAgentRun: true, signal: null }),
          conversion: null,
          stale: false,
          converterEstimate: 58_000,
        }}
      />,
    )
    expect(screen.getByText('Per agent run')).toBeTruthy()
    expect(screen.getByText('131 k')).toBeTruthy()
    expect(screen.getByText('93 %')).toBeTruthy()
    expect(document.querySelector('[data-slot="routine-cost-gate"]')?.textContent).toContain('quiet checks start no agent and cost nothing')
    expect(screen.queryByRole('button', { name: /Optimize automation/ })).toBeNull()
  })

  it('nudges a gate only for what its agent runs cost, never as often idle, and says when no agent ran', () => {
    const data = (cost: Partial<AutomationProposalResponse['cost']>): AutomationProposalResponse => ({
      proposal: null, analysing: null, scriptFilesStatus: [], conversion: null, stale: false, converterEstimate: 58_000,
      cost: baseCost({ tokensThisWeek: 900_000, tokensPerRun: 450_000, nothingShare: 98, perWeek: 600, perAgentRun: true, agentRunsSampled: 2, ...cost }),
    })
    const view = (cost: Partial<AutomationProposalResponse['cost']>) => (
      <RoutineCostSection routine={makeRoutine()} workspaceId="mgr-1" canEditScripts currentPrompt="Review the pull request." initialData={data(cost)} />
    )
    const idle = wrap(view({ signal: { kind: 'often-idle', reason: 'Found nothing to do in 2 of 2 runs.' } }))
    expect(screen.queryByText(/Found nothing to do in 2 of 2 runs/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Optimize automation/ })).toBeNull()
    idle.unmount()

    const costly = wrap(view({ signal: { kind: 'high-cost', reason: 'Uses about 450 k tokens each time the agent starts.' } }))
    expect(screen.getByText(/450 k tokens each time the agent starts/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Optimize automation…' })).toBeTruthy()
    costly.unmount()

    wrap(view({ tokensThisWeek: 0, tokensPerRun: 0, agentRunsSampled: 0, signal: null }))
    // The stat says so instead of a misleading 0 k.
    expect(screen.getByText('No agent runs yet').previousElementSibling?.textContent).toBe('Per agent run')
    cleanup()

    // Agent runs exist, but all from before the script: say that instead of "yet".
    wrap(view({ tokensThisWeek: 0, tokensPerRun: 0, agentRunsSampled: 0, agentRunsBeforeScript: true, signal: null }))
    expect(screen.getByText('No agent runs since the script was added').previousElementSibling?.textContent).toBe('Per agent run')
    expect(screen.queryByText('No agent runs yet')).toBeNull()
  })

  it('opens the confirm from the Optimize usage menu request with no signal', () => {
    wrap(
      <RoutineCostSection
        routine={makeRoutine({ source: { kind: 'automation', projectId: 'proj-1', projectName: 'web-app', automationId: 'auto-1', automationKind: 'github' } })}
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Review the opened pull request."
        requestConfirm={1}
        initialData={{
          proposal: null,
          analysing: null,
          scriptFilesStatus: [],
          cost: baseCost({ tokensThisWeek: 3_000, tokensPerRun: 1_000, nothingShare: 0, signal: null }),
          conversion: null,
          stale: false,
          converterEstimate: 58_000,
        }}
      />,
    )
    expect(screen.getByText(/A converter task reads the last 10 runs and proposes a cheaper version\. Nothing changes until you apply it\./)).toBeTruthy()
    expect(screen.getByText(/may propose a schedule with a script that finds the work/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(document.querySelector('[data-slot="routine-cost-confirm"]')).toBeNull()
  })

  it('acts on Optimize usage in every state: confirm to optimize again when applied, scroll to work in progress or a proposal', () => {
    const scroll = vi.fn()
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scroll
    onTestFinished(() => { Element.prototype.scrollIntoView = original })
    const response = (extra: Partial<AutomationProposalResponse>): AutomationProposalResponse => ({
      proposal: null, analysing: null, scriptFilesStatus: [], cost: baseCost(), conversion: null, stale: false, converterEstimate: 58_000, ...extra,
    }) as AutomationProposalResponse
    const section = (data: AutomationProposalResponse, request: number) => (
      <RoutineCostSection routine={makeRoutine()} workspaceId="mgr-1" canEditScripts currentPrompt="Run checks." initialData={data} requestConfirm={request} />
    )

    const applied = response({ conversion: { previous: { prompt: 'Original prompt' }, appliedAt: '2026-12-14T00:00:00.000Z', appliedRevision: 2, choice: 'gate', proposalRunId: 'conv-1' } })
    const first = wrap(section(applied, 0))
    expect(document.querySelector('[data-slot="routine-cost-confirm"]')).toBeNull()
    first.rerender(<QueryClientProvider client={new QueryClient()}><MemoryRouter>{section(applied, 1)}</MemoryRouter></QueryClientProvider>)
    expect(screen.getByText(/The current version stays until you apply a new one\./)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy()
    first.unmount()

    const analysing = response({ analysing: { runId: 'conv-run-2', projectId: 'proj-1', startedAt: '2026-12-18T10:00:00.000Z' } as AutomationProposalResponse['analysing'] })
    const second = wrap(section(analysing, 1))
    expect(document.querySelector('[data-slot="routine-cost-confirm"]')).toBeNull()
    expect(scroll).toHaveBeenCalled()
    expect(scroll.mock.contexts.at(-1)).toBe(document.querySelector('[data-slot="routine-cost-analysing"]'))
    second.unmount()

    scroll.mockClear()
    const keep = response({ proposal: {
      automationId: 'auto-1', baseRevision: 1, choice: 'keep', summary: 'Already cheap.', replay: [],
      estimate: { tokensPerOccurrenceNow: 1_000, tokensPerOccurrenceAfter: [1_000, 1_000], agentRunsPerWeekAfter: 1, confidence: 'high' },
      risks: [], sideEffects: false, converterRunId: 'conv-run-3', createdAt: '2026-12-18T10:00:00.000Z',
    } })
    wrap(section(keep, 1))
    expect(document.querySelector('[data-slot="routine-cost-confirm"]')).toBeNull()
    expect(scroll.mock.contexts.at(-1)).toBe(document.querySelector('[data-slot="routine-cost-keep"]'))
  })

  it('offers Optimize automation with the high-cost reason for an expensive routine that acts every run', () => {
    wrap(
      <RoutineCostSection
        routine={makeRoutine()}
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Triage new issues."
        initialData={{
          proposal: null,
          analysing: null,
          scriptFilesStatus: [],
          cost: baseCost({
            tokensThisWeek: 220_000_000,
            tokensPerRun: 2_400_000,
            nothingShare: 0,
            signal: { kind: 'high-cost', reason: 'Uses about 220 M tokens a week.' },
          }),
          conversion: null,
          stale: false,
          converterEstimate: 58_000,
        }}
      />,
    )
    expect(screen.getByText(/Uses about 220 M tokens a week\./)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Optimize automation…' }).closest('[data-slot="routine-cost-signal"]')).toBeTruthy()
  })

  it('shows subtle Optimize automation link and inline confirmation when a savings signal fires', () => {
    wrap(
      <RoutineCostSection
        routine={makeRoutine()}
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Run npm audit."
        initialData={{
          proposal: null,
          analysing: null,
          scriptFilesStatus: [],
          cost: baseCost({
            signal: { kind: 'often-idle', reason: 'Found nothing to do in 7 of 10 runs.' },
          }),
          conversion: null,
          stale: false,
          converterEstimate: 58_000,
        }}
      />,
    )
    expect(screen.getByText(/Found nothing to do in 7 of 10 runs\./)).toBeTruthy()
    const link = screen.getByRole('button', { name: 'Optimize automation…' })
    expect(screen.queryByText('Start')).toBeNull()
    fireEvent.click(link)
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
  })

  it('never starts replay of a sideEffects: true proposal without explicit confirmation', async () => {
    const spy = vi.spyOn(routinesSource, 'tryPrepareReplay').mockResolvedValue({
      verdict: 'work',
      agentStarts: false,
      exitCode: 0,
      timedOut: false,
      durationMs: 12,
      stdout: 'would delete 2 branches',
      stderr: '',
    })

    wrap(
      <RoutineCostSection
        routine={makeRoutine({ title: 'Stale branch cleanup' })}
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Delete stale merged branches."
        initialData={{
          proposal: {
            automationId: 'auto-1',
            baseRevision: 1,
            choice: 'script',
            summary: 'A script deletes merged branches; the agent starts only if it fails.',
            change: {
              prepare: { run: 'git push origin --delete stale', output: 'text', agentWhen: 'failure' },
              prompt: 'Fallback prompt.',
            },
            replay: [
              { occurrenceAt: '2026-12-14T22:00:00.000Z', actual: 'acted', predicted: 'script-only', tokensUsed: 29_000 },
            ],
            estimate: {
              tokensPerOccurrenceNow: 27_000,
              tokensPerOccurrenceAfter: [0, 2_000],
              agentRunsPerWeekAfter: 0,
              confidence: 'high',
            },
            risks: ['Deletes remote branches under the same rules.'],
            sideEffects: true,
            converterRunId: 'conv-run-1',
            createdAt: '2026-12-18T10:00:00.000Z',
          },
          analysing: null,
          scriptFilesStatus: [],
          cost: baseCost(),
          conversion: null,
          stale: false,
          converterEstimate: 58_000,
        }}
      />,
    )

    // Replay is off by default; clicking the link opens confirmation, NOT tryPrepareReplay
    const trigger = screen.getByRole('button', { name: /Run replay anyway, with CEZ_REPLAY=1/i })
    fireEvent.click(trigger)
    expect(spy).not.toHaveBeenCalled()
    expect(screen.getByText(/cezar cannot enforce it/i)).toBeTruthy()

    // Only clicking Confirm replay calls tryPrepareReplay with replay: true
    const confirmBtn = screen.getByRole('button', { name: 'Confirm replay' })
    fireEvent.click(confirmBtn)
    await waitFor(() => {
      expect(spy).toHaveBeenCalledTimes(1)
    })
    expect(spy).toHaveBeenCalledWith('proj-1', expect.objectContaining({
      replay: true,
      occurrenceAt: '2026-12-14T22:00:00.000Z',
    }))
  })

  it('shows before/after token trend graph and failing banner after 3 consecutive script failures', () => {
    wrap(
      <RoutineCostSection
        routine={makeRoutine()}
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Fallback prompt"
        currentPrepareRun="sh check.sh"
        initialData={{
          proposal: null,
          analysing: null,
          scriptFilesStatus: [],
          cost: baseCost({
            consecutiveScriptFailures: 3,
            failingSince: '2026-12-15T03:00:00.000Z',
            lastScriptError: 'HTTP 401 token expired',
            trend: {
              convertedAt: '2026-12-14T00:00:00.000Z',
              weeks: [
                { label: 'Dec 7', at: '2026-12-07T00:00:00.000Z', tokens: 280_000, postConversion: false, failed: false },
                { label: 'Dec 14', at: '2026-12-14T00:00:00.000Z', tokens: 40_000, postConversion: true, failed: true },
              ],
              runs: [],
            },
          }),
          conversion: {
            previous: { prompt: 'Original prompt' },
            appliedAt: '2026-12-14T00:00:00.000Z',
            appliedRevision: 2,
            choice: 'script',
            proposalRunId: 'conv-1',
          },
          stale: false,
          converterEstimate: 58_000,
        }}
      />,
    )
    expect(screen.getByText(/The script failed 3 rounds in a row/)).toBeTruthy()
    expect(screen.getByText('HTTP 401 token expired')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Fix script' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Revert to agent version' })).toBeTruthy()
    expect(screen.getByText('Tokens per week')).toBeTruthy()
  })

  it('offers Revert on a remote cockpit only for a trim that has no script', () => {
    const applied = (choice: 'trim' | 'script'): AutomationProposalResponse => ({
      proposal: null,
      analysing: null,
      scriptFilesStatus: [],
      cost: baseCost(),
      conversion: { previous: { prompt: 'Original prompt' }, appliedAt: '2026-12-14T00:00:00.000Z', appliedRevision: 2, choice, proposalRunId: 'conv-1' },
      stale: false,
      converterEstimate: 58_000,
    })
    const { unmount } = wrap(
      <RoutineCostSection routine={makeRoutine()} workspaceId="mgr-1" canEditScripts={false} currentPrompt="Short prompt" initialData={applied('trim')} />,
    )
    expect(screen.getByRole('button', { name: 'Revert to agent version' })).toBeTruthy()
    unmount()
    wrap(
      <RoutineCostSection routine={makeRoutine()} workspaceId="mgr-1" canEditScripts={false} currentPrompt="Gate prompt" currentPrepareRun="sh check.sh" initialData={applied('script')} />,
    )
    expect(screen.queryByRole('button', { name: 'Revert to agent version' })).toBeNull()
  })

  it('counts ready proposals and failing scripts in needItems for the sidebar badge', () => {
    const withProposal = makeRoutine({
      id: 'r-prop',
      conversion: {
        status: 'proposal',
        tokensThisWeek: 100_000,
        tokensPerRun: 20_000,
        nothingShare: 70,
        signal: null,
        proposalChoice: 'gate',
        pctSaved: 75,
      },
    })
    const withFailing = makeRoutine({
      id: 'r-fail',
      conversion: {
        status: 'applied',
        tokensThisWeek: 120_000,
        tokensPerRun: 40_000,
        nothingShare: 0,
        signal: null,
        appliedChoice: 'script',
        appliedAt: '2026-12-14T00:00:00.000Z',
        consecutiveScriptFailures: 3,
      },
    })
    const map = new Map([
      [withProposal.id, attentionOf(withProposal, [])],
      [withFailing.id, attentionOf(withFailing, [])],
    ])
    const items = needItems([withProposal, withFailing], map, [])
    expect(items).toEqual(['Optimization ready · ~75 % fewer tokens', 'Script failing'])
  })

  it('shows the script approval it is handed in every state: loading, failed read, analysing and a new proposal', async () => {
    const approval = <button type="button">Approve and turn on</button>
    const approveShown = () => document.querySelector('[data-slot="routine-cost-approve"]') !== null
    const props = { routine: makeRoutine(), workspaceId: 'mgr-1', canEditScripts: true, currentPrompt: 'Run checks.', approval }

    vi.spyOn(routinesSource, 'fetchAutomationProposal').mockReturnValueOnce(new Promise(() => {}))
    const loading = wrap(<RoutineCostSection {...props} />)
    expect(approveShown()).toBe(true)
    loading.unmount()

    vi.spyOn(routinesSource, 'fetchAutomationProposal').mockRejectedValueOnce(new Error('offline'))
    const failed = wrap(<RoutineCostSection {...props} />)
    await waitFor(() => expect(routinesSource.fetchAutomationProposal).toHaveBeenCalled())
    expect(approveShown()).toBe(true)
    failed.unmount()

    const data = (extra: Partial<AutomationProposalResponse>): AutomationProposalResponse => ({
      proposal: null, analysing: null, scriptFilesStatus: [], cost: baseCost(), conversion: null, stale: false, converterEstimate: 58_000, ...extra,
    })
    const analysing = wrap(<RoutineCostSection {...props} initialData={data({ analysing: { runId: 'conv-1', projectId: 'proj-1', step: 2 } })} />)
    expect(screen.getByText('Looking for a cheaper version')).toBeTruthy()
    expect(approveShown()).toBe(true)
    analysing.unmount()

    wrap(<RoutineCostSection {...props} initialData={data({
      proposal: {
        automationId: 'auto-1', baseRevision: 1, choice: 'gate', summary: 'A cheap check gates the agent.',
        change: { prepare: { run: 'node scripts/check.mjs', output: 'text', agentWhen: 'output' }, prompt: 'Run checks.' },
        replay: [],
        estimate: { tokensPerOccurrenceNow: 40_000, tokensPerOccurrenceAfter: [0, 4_000], agentRunsPerWeekAfter: 1, confidence: 'high' },
        risks: [], sideEffects: false, converterRunId: 'conv-1', createdAt: '2026-12-14T00:00:00.000Z',
      },
    })} />)
    expect(approveShown()).toBe(true)
    expect(screen.getByRole('button', { name: 'Approve and turn on' })).toBeTruthy()
  })
})

describe('RoutineCostSection proposal script', () => {
  const scriptProposal = (sideEffects = false): AutomationProposalResponse => ({
    proposal: {
      automationId: 'auto-1', baseRevision: 1, choice: 'gate', summary: 'A script checks first.',
      change: { prepare: { run: 'bash scripts/gate.sh', output: 'json' }, prompt: 'Handle:\n{{script.output}}' },
      replay: [], estimate: { tokensPerOccurrenceNow: 10_000, tokensPerOccurrenceAfter: [1_000, 2_000], agentRunsPerWeekAfter: 1, confidence: 'low' },
      risks: [], sideEffects, converterRunId: 'conv-run-1', createdAt: '2026-12-18T10:00:00.000Z',
    },
    analysing: null, scriptFilesStatus: [], cost: baseCost(), conversion: null, stale: false, converterEstimate: 58_000,
  })
  const files = {
    command: 'bash scripts/gate.sh', source: 'branch' as const, branch: 'cez/sample', runsIn: 'checkout' as const, cwd: 'cez/sample', timeoutSec: 300,
    env: { SAMPLE_LEVEL: 'high' }, version: 'v1',
    files: [
      { path: 'scripts/gate.sh', content: Array.from({ length: 20 }, (_, i) => `echo line-${i + 1}`).join('\n'), sha256: 'a'.repeat(64) },
      { path: 'scripts/lib.sh', content: 'helper() { :; }', sha256: 'b'.repeat(64), calledBy: 'scripts/gate.sh' },
    ],
  }
  const section = (sideEffects = false, canEditScripts = true) => wrap(
    <RoutineCostSection routine={makeRoutine()} workspaceId="mgr-1" canEditScripts={canEditScripts} currentPrompt="Check things." initialData={scriptProposal(sideEffects)} />,
  )

  it('says why Apply is off on a cockpit that cannot run scripts, instead of a silently dead button', () => {
    vi.spyOn(routinesSource, 'getProposalScript').mockResolvedValue(files)
    wrap(<RoutineCostSection routine={makeRoutine()} workspaceId="mgr-1" canEditScripts={false} currentPrompt="Check things." initialData={scriptProposal()} />)
    expect((screen.getByRole('button', { name: 'Apply…' }) as HTMLButtonElement).disabled).toBe(true)
    expect(document.querySelector('[data-slot="proposal-apply-blocked"]')?.textContent).toMatch(/cockpit on that computer/)
  })

  it('keeps Apply off for a script inlined into the command and asks for it as a file', () => {
    vi.spyOn(routinesSource, 'getProposalScript').mockResolvedValue(files)
    const inline = scriptProposal()
    inline.proposal!.change!.prepare!.run = `node --input-type=module-typescript -e 'console.log("[]")'`
    wrap(<RoutineCostSection routine={makeRoutine()} workspaceId="mgr-1" canEditScripts currentPrompt="Check things." initialData={inline} />)
    expect((screen.getByRole('button', { name: 'Apply…' }) as HTMLButtonElement).disabled).toBe(true)
    expect(document.querySelector('[data-slot="proposal-apply-blocked"]')?.textContent).toMatch(/inline.*Ask for changes/s)
  })

  it('leaves Apply on with no blocked note for a script file on a local cockpit', () => {
    vi.spyOn(routinesSource, 'getProposalScript').mockResolvedValue(files)
    wrap(<RoutineCostSection routine={makeRoutine()} workspaceId="mgr-1" canEditScripts currentPrompt="Check things." initialData={scriptProposal()} />)
    expect((screen.getByRole('button', { name: 'Apply…' }) as HTMLButtonElement).disabled).toBe(false)
    expect(document.querySelector('[data-slot="proposal-apply-blocked"]')).toBeNull()
  })

  it('keeps replay as predictions for a script the store takes from the converter, but lets it apply', () => {
    vi.spyOn(routinesSource, 'getProposalScript').mockResolvedValue(files)
    const data = scriptProposal()
    data.proposal!.replay = [{ occurrenceAt: '2026-12-17T03:00:00Z', actual: 'nothing', predicted: 'nothing', note: '' }]
    const withFile = (status: AutomationProposalResponse['scriptFilesStatus'][number]) => ({ ...data, scriptFilesStatus: [status] })
    const view = wrap(<RoutineCostSection routine={makeRoutine()} workspaceId="mgr-1" canEditScripts currentPrompt="Check things." initialData={withFile({ path: '.ai/cezar/scripts/gate.sh', branch: 'cez/sample', landed: true, movesToStore: true })} />)
    expect(document.querySelector('[data-slot="proposal-replay-run"]')).toBeNull()
    expect(document.querySelector('[data-slot="proposal-replay"]')?.textContent).toMatch(/Predictions only/)
    expect((screen.getByRole('button', { name: 'Apply…' }) as HTMLButtonElement).disabled).toBe(false)
    view.unmount()
    wrap(<RoutineCostSection routine={makeRoutine()} workspaceId="mgr-1" canEditScripts currentPrompt="Check things." initialData={withFile({ path: 'scripts/gate.sh', branch: 'cez/sample', landed: true })} />)
    expect(document.querySelector('[data-slot="proposal-replay-run"]')).not.toBeNull()
  })

  it('shows the script’s files on the card, clipped, with where they come from', async () => {
    vi.spyOn(routinesSource, 'getProposalScript').mockResolvedValue(files)
    section()
    await screen.findByText('scripts/gate.sh')
    expect(screen.getByText('echo line-16')).toBeTruthy()
    expect(screen.queryByText('echo line-17')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show all 20 lines' }))
    expect(screen.getByText('echo line-20')).toBeTruthy()
    expect(screen.getByText('scripts/lib.sh')).toBeTruthy()
    expect(screen.queryByText('helper() { :; }')).toBeNull()
    expect(screen.getByText(/Changes from the converter’s branch/)).toBeTruthy()
  })

  it('runs the script only after the modal shows the command and folder, then shows the verdict and reruns', async () => {
    vi.spyOn(routinesSource, 'getProposalScript').mockResolvedValue(files)
    const tryIt = vi.spyOn(routinesSource, 'tryProposalScript').mockResolvedValue({
      verdict: 'work', agentStarts: true, exitCode: 0, timedOut: false, durationMs: 2_300, stdout: '[{"key":"a"},{"key":"b"}]', stderr: '',
    })
    section()
    fireEvent.click(await screen.findByRole('button', { name: 'Run script…' }))
    expect(tryIt).not.toHaveBeenCalled()
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('bash scripts/gate.sh')
    expect(dialog.textContent).toContain('A temporary checkout of cez/sample')
    expect(dialog.textContent).toContain('SAMPLE_LEVEL=high')
    fireEvent.click(screen.getByRole('button', { name: 'Run script' }))
    await screen.findByText('The agent would start')
    expect(tryIt).toHaveBeenCalledWith('proj-1', 'auto-1', { replay: false, version: 'v1' })
    expect(screen.getByText('The script printed 2 items.')).toBeTruthy()
    expect(screen.getByText(/"key": "a"/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Run again' }))
    await waitFor(() => expect(tryIt).toHaveBeenCalledTimes(2))
  })

  it('says an empty output starts no agent, shows stderr on failure, and passes CEZ_REPLAY=1 for a script that changes things', async () => {
    vi.spyOn(routinesSource, 'getProposalScript').mockResolvedValue(files)
    const tryIt = vi.spyOn(routinesSource, 'tryProposalScript')
      .mockResolvedValueOnce({ verdict: 'nothing', agentStarts: false, exitCode: 0, timedOut: false, durationMs: 900, stdout: '', stderr: '' })
      .mockResolvedValueOnce({ verdict: 'failed', agentStarts: true, exitCode: 4, timedOut: false, durationMs: 400, stdout: '', stderr: 'not signed in' })
    section(true)
    fireEvent.click(await screen.findByRole('button', { name: 'Run script…' }))
    expect((await screen.findByRole('dialog')).textContent).toContain('This script changes things.')
    fireEvent.click(screen.getByRole('button', { name: 'Run script' }))
    await screen.findByText('Nothing to do — the agent would not start')
    expect(tryIt).toHaveBeenLastCalledWith('proj-1', 'auto-1', { replay: true, version: 'v1' })
    expect(screen.getByText(/An empty output means there is nothing to do/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Run again' }))
    await screen.findByText('Failed with exit code 4 — the agent would start')
    expect(screen.getByText('not signed in')).toBeTruthy()
    expect(screen.queryByText(/An empty output means there is nothing to do/)).toBeNull()
  })

  it('runs nothing once the script changed, and Reload reads it again before a new run', async () => {
    const read = vi.spyOn(routinesSource, 'getProposalScript').mockResolvedValueOnce(files).mockResolvedValue({ ...files, version: 'v2' })
    const tryIt = vi.spyOn(routinesSource, 'tryProposalScript')
      .mockRejectedValueOnce(new ApiError(409, PROPOSAL_SCRIPT_CHANGED))
      .mockResolvedValue({ verdict: 'nothing', agentStarts: false, exitCode: 0, timedOut: false, durationMs: 300, stdout: '', stderr: '' })
    section()
    fireEvent.click(await screen.findByRole('button', { name: 'Run script…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Run script' }))
    await screen.findByText('The script changed since you opened it.')
    expect(screen.queryByRole('button', { name: 'Run again' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reload script' }))
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    fireEvent.click(await screen.findByRole('button', { name: 'Run script' }))
    await screen.findByText('Nothing to do — the agent would not start')
    expect(tryIt).toHaveBeenLastCalledWith('proj-1', 'auto-1', { replay: false, version: 'v2' })
  })

  it('neither reads nor offers to run the script on a remote cockpit', () => {
    const read = vi.spyOn(routinesSource, 'getProposalScript')
    section(false, false)
    expect(read).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Run script…' })).toBeNull()
  })
})

describe('RoutineCostSection while the script waits for approval', () => {
  const applied = { status: 'applied' as const, appliedChoice: 'script' as const, appliedAt: '2026-12-14T00:00:00.000Z', tokensThisWeek: 0, tokensPerRun: 0, nothingShare: null, signal: null }

  it('says the script waits for approval in the row hint, in warning colour', () => {
    wrap(<RoutineConversionHint routine={makeRoutine({ on: false, canRunNow: false, conversion: applied })} workspaceId="mgr-1" />)
    const hint = document.querySelector('[data-slot="routine-conversion-hint"]')!
    expect(hint.textContent).toBe('Script waits for your approval')
    expect(hint.className).toContain('text-warning')
    cleanup()
    wrap(<RoutineConversionHint routine={makeRoutine({ on: true, conversion: applied })} workspaceId="mgr-1" />)
    expect(document.querySelector('[data-slot="routine-conversion-hint"]')!.textContent).toContain('since')
  })

  it('highlights the approval when Optimize usage is asked for, loaded or not', () => {
    vi.spyOn(routinesSource, 'fetchAutomationProposal').mockReturnValue(new Promise(() => {}))
    const approval = <button type="button">Approve and turn on</button>
    const view = (request: number) => (
      <RoutineCostSection routine={makeRoutine({ on: false, conversion: applied })} workspaceId="mgr-1" canEditScripts currentPrompt="" approval={approval} requestConfirm={request} />
    )
    const { rerender } = wrap(view(0))
    expect(document.querySelector('[data-slot="routine-cost-approve"][data-flash]')).toBeNull()
    rerender(<QueryClientProvider client={new QueryClient()}><MemoryRouter>{view(1)}</MemoryRouter></QueryClientProvider>)
    expect(document.querySelector('[data-slot="routine-cost-approve"][data-flash]')).toBeTruthy()
    expect(document.querySelector('[data-slot="routine-cost-confirm"]')).toBeNull()
  })
})

describe('RoutineCostSection waiting for the script file', () => {
  it('scrolls to and highlights the wait-file card when Optimize usage is asked for', () => {
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    const data: AutomationProposalResponse = {
      proposal: {
        automationId: 'auto-1', baseRevision: 1, choice: 'script', summary: 'A script lists advisories.',
        change: { prepare: { run: 'bash .ai/cezar/scripts/audit.sh', output: 'text', agentWhen: 'failure' }, prompt: 'Fix advisories.' },
        scriptFiles: [{ path: '.ai/cezar/scripts/audit.sh', branch: 'cez/sample' }],
        replay: [],
        estimate: { tokensPerOccurrenceNow: 40_000, tokensPerOccurrenceAfter: [0, 4_000], agentRunsPerWeekAfter: 0, confidence: 'high' },
        risks: [], sideEffects: false, converterRunId: 'conv-1', createdAt: '2026-12-14T00:00:00.000Z',
      },
      analysing: null,
      scriptFilesStatus: [{ path: '.ai/cezar/scripts/audit.sh', branch: 'cez/sample', landed: false }],
      cost: baseCost(), conversion: null, stale: false, converterEstimate: 58_000,
    }
    const view = (request: number) => <RoutineCostSection routine={makeRoutine()} workspaceId="mgr-1" canEditScripts currentPrompt="Run checks." initialData={data} requestConfirm={request} />
    const { rerender } = wrap(view(0))
    expect(document.querySelector('[data-slot="routine-cost-waitfile"][data-flash]')).toBeNull()
    rerender(<QueryClientProvider client={new QueryClient()}><MemoryRouter>{view(1)}</MemoryRouter></QueryClientProvider>)
    const card = document.querySelector('[data-slot="routine-cost-waitfile"]')
    expect(card?.hasAttribute('data-flash')).toBe(true)
    expect(scroll.mock.contexts[0]).toBe(card)
    expect(document.querySelector('[data-slot="routine-cost-confirm"]')).toBeNull()
  })
})

describe('RoutineCostSection on a routine that replaced a manager job', () => {
  const applied = { previous: { prompt: 'Review open PRs.', replacedJob: { managerId: 'mgr-1', jobId: 'job-1' } }, appliedAt: '2026-12-01T00:00:00.000Z', appliedRevision: 1, choice: 'gate' as const, proposalRunId: 'conv-1' }
  const data = (extra: Partial<AutomationProposalResponse> = {}): AutomationProposalResponse => ({
    proposal: null, analysing: null, scriptFilesStatus: [], conversion: applied, stale: false, converterEstimate: 46_000,
    cost: baseCost({ tokensPerRun: 14_000, perAgentRun: true, agentRunsSampled: 3, trend: { weeks: [], runs: [], convertedAt: applied.appliedAt } }),
    ...extra,
  })

  const comparison = {
    job: { managerId: 'mgr-1', jobId: 'job-1' },
    routine: { projectId: 'proj-1', automationId: 'auto-1' },
    since: applied.appliedAt,
    agent: { tokens: 8_400_000, runs: 7, tokensPerRun: 1_200_000, from: '2026-11-24T00:00:00.000Z', to: applied.appliedAt },
    script: { tokens: 42_000, runs: 14, tokensPerRun: 3_000, from: '2026-12-01T00:00:00.000Z', to: '2026-12-04T00:00:00.000Z' },
  }
  const sides = () => [...document.querySelectorAll('[data-slot="routine-cost-compare"] tbody tr')].map((row) =>
    [row.getAttribute('data-side'), ...[...row.querySelectorAll('td')].map((cell) => cell.textContent)])

  it('sets its own week beside the job’s last agent week, in the same units, linking back to the job', () => {
    wrap(<RoutineCostSection workspaceId="mgr-1" canEditScripts currentPrompt="Review open PRs." routine={makeRoutine()} initialData={data({ comparison })} />)
    expect(sides()).toEqual([['script', '3 k', '42 k', '14'], ['agent', '1.2 M', '8.4 M', '7']])
    const compare = document.querySelector('[data-slot="routine-cost-compare"]') as HTMLElement
    expect(compare.textContent).toMatch(/Script routinesince /)
    expect(compare.textContent).toMatch(/Agent job7 days to /)
    expect(screen.getByRole('link', { name: 'Open the job' }).getAttribute('href')).toContain('routine=job%3Ajob-1')
    expect(document.querySelector('[data-slot="routine-cost-was"]')).toBeNull()
  })

  it('hides the comparison when the job has no runs to compare, as the per-run line did', () => {
    wrap(<RoutineCostSection workspaceId="mgr-1" canEditScripts currentPrompt="Review open PRs." routine={makeRoutine()} initialData={data({ comparison: { ...comparison, agent: { ...comparison.agent, tokens: 0, runs: 0, tokensPerRun: 0 } } })} />)
    expect(document.querySelector('[data-slot="routine-cost-compare"]')).toBeNull()
    expect(document.querySelector('[data-slot="routine-cost-was"]')).toBeNull()
  })

  it('says an empty agent row had no runs that week, never “No runs yet”', () => {
    wrap(<CostComparison comparison={{ ...comparison, agent: { ...comparison.agent, tokens: 0, runs: 0, tokensPerRun: 0 } }} viewing="agent" other="" />)
    expect(sides()).toEqual([['agent', 'No runs that week'], ['script', '3 k', '42 k', '14']])
  })

  it('says a routine with no runs yet has none, beside the job’s figures', () => {
    wrap(<RoutineCostSection workspaceId="mgr-1" canEditScripts currentPrompt="Review open PRs." routine={makeRoutine()} initialData={data({ comparison: { ...comparison, script: { ...comparison.script, tokens: 0, runs: 0, tokensPerRun: 0 } } })} />)
    expect(sides()).toEqual([['script', 'No runs yet'], ['agent', '1.2 M', '8.4 M', '7']])
  })

  it('compares its cost with the job it replaced, linking back to the job', () => {
    wrap(<RoutineCostSection workspaceId="mgr-1" canEditScripts currentPrompt="Review open PRs." routine={makeRoutine()} initialData={data({ replacedJob: { managerId: 'mgr-1', jobId: 'job-1', tokensPerRun: 1_200_000 } })} />)
    const line = document.querySelector('[data-slot="routine-cost-was"]') as HTMLElement
    expect(line.textContent).toBe('As a manager job it used 1.2 M tokens a run; now 14 k per agent run. Open the job')
    expect(screen.getByRole('link', { name: 'Open the job' }).getAttribute('href')).toContain('routine=job%3Ajob-1')
  })

  it('shows no comparison without a replaced job', () => {
    wrap(<RoutineCostSection workspaceId="mgr-1" canEditScripts currentPrompt="Review open PRs." routine={makeRoutine()} initialData={data()} />)
    expect(document.querySelector('[data-slot="routine-cost-applied"]')).toBeTruthy()
    expect(document.querySelector('[data-slot="routine-cost-was"]')).toBeNull()
  })
})

describe('RoutineCostSection for a manager job', () => {
  const jobRoutine = (conversion: Routine['conversion']): Routine => makeRoutine({
    id: 'job:job-1',
    title: 'Daily PR review',
    source: { kind: 'job', managerId: 'mgr-1', job: { id: 'job-1', name: 'Daily PR review', enabled: true, prompt: 'Review open PRs.', everyMinutes: 1440 } } as Routine['source'],
    what: { kind: 'ask', prompt: 'Review open PRs.' } as Routine['what'],
    ...(conversion ? { conversion } : {}),
  })
  const jobData = (extra: Partial<AutomationProposalResponse> = {}): AutomationProposalResponse => ({
    proposal: null,
    analysing: null,
    scriptFilesStatus: [],
    cost: baseCost({ tokensThisWeek: 8_400_000, tokensPerRun: 1_200_000, nothingShare: 0, signal: { kind: 'high-cost', reason: 'Uses about 8.4 M tokens a week.' } }),
    conversion: null,
    stale: false,
    converterEstimate: 46_000,
    job: { managerId: 'mgr-1', jobId: 'job-1', goalId: 'goal-1' },
    ...extra,
  })

  it('starts a real converter task on the job’s host project, not a chat message', async () => {
    const start = vi.spyOn(routinesSource, 'startAutomationConvert').mockResolvedValue({ runId: 'conv-1', projectId: 'proj-1' })
    wrap(
      <RoutineCostSection
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Review open PRs."
        routine={jobRoutine({ status: 'idle', hostProjectId: 'proj-1', tokensThisWeek: 8_400_000, tokensPerRun: 1_200_000, nothingShare: 0, signal: { kind: 'high-cost', reason: 'Uses about 8.4 M tokens a week.' }, estimated: true })}
        initialData={jobData()}
      />,
    )
    expect(screen.getByText('about 8.4 M')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Optimize automation…' }))
    expect(screen.getByText(/the job pauses when you apply it/)).toBeTruthy()
    expect(screen.getByText(/About 46 k tokens, once\./)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => expect(start).toHaveBeenCalledWith('proj-1', 'job~mgr-1~job-1', {}))
  })

  it('advances the steps as the converter reports them for a job hosted in another project', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    onTestFinished(() => { vi.useRealTimers() })
    const reported = (step: number) => jobData({ analysing: { runId: 'conv-2', projectId: 'proj-2', status: 'running', step } })
    const fetch = vi.spyOn(routinesSource, 'fetchAutomationProposal').mockResolvedValueOnce(reported(1)).mockResolvedValue(reported(3))
    wrap(
      <RoutineCostSection
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Review open PRs."
        routine={jobRoutine({ status: 'analysing', hostProjectId: 'proj-2', tokensThisWeek: 1, tokensPerRun: 1, nothingShare: null, signal: null })}
      />,
    )
    const now = () => document.querySelector('[data-slot="routine-cost-steps"] li[data-state="now"]')?.textContent
    await waitFor(() => expect(now()).toBe('Reading the definition and the last runs'))
    expect(fetch).toHaveBeenCalledWith('proj-2', 'job~mgr-1~job-1', expect.anything())
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100) })
    await waitFor(() => expect(now()).toBe('Separating judgement from mechanical work'))
  })

  it('shows a queued converter as not started: no step under way, and why it waits', () => {
    wrap(
      <RoutineCostSection
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Review open PRs."
        routine={jobRoutine({ status: 'analysing', hostProjectId: 'proj-2', tokensThisWeek: 1, tokensPerRun: 1, nothingShare: null, signal: null })}
        initialData={jobData({ analysing: { runId: 'conv-2', projectId: 'proj-2', status: 'queued', queueWaitReason: { kind: 'usage-reset', until: '2026-12-20T00:01:00.000Z', timeZone: 'UTC' } } })}
      />,
    )
    expect(document.querySelector('[data-slot="routine-cost-analysing"]')?.getAttribute('data-state')).toBe('queued')
    expect(document.querySelector('[data-slot="routine-cost-queued"]')?.textContent).toBe('Not started yet · Waiting for usage limit reset · 00:01 · UTC')
    expect([...document.querySelectorAll('[data-slot="routine-cost-steps"] li')].map((li) => li.getAttribute('data-state'))).toEqual(Array(6).fill('todo'))
    expect(document.querySelector('[data-slot="routine-cost-steps"] .shimmer')).toBeNull()
    expect(document.querySelector('[data-slot="routine-cost-progress-fill"]')?.classList.contains('progress-active')).toBe(false)
  })

  it('never leaves a queued converter without an action: Start now re-routes it, the rest sits under More', async () => {
    const startNow = vi.spyOn(routinesSource, 'startConverterNow').mockResolvedValue({ started: true })
    onTestFinished(() => startNow.mockRestore())
    wrap(
      <RoutineCostSection
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Review open PRs."
        routine={jobRoutine({ status: 'analysing', hostProjectId: 'proj-2', tokensThisWeek: 1, tokensPerRun: 1, nothingShare: null, signal: null })}
        initialData={jobData({ analysing: { runId: 'conv-2', projectId: 'proj-2', status: 'queued', queueWaitReason: { kind: 'usage-reset', until: '2026-12-20T00:01:00.000Z', timeZone: 'UTC' } } })}
      />,
    )
    expect(document.querySelector('[data-slot="routine-cost-queued-more"]')).not.toBeNull()
    fireEvent.click(document.querySelector('[data-slot="routine-cost-start-now"]')!)
    await waitFor(() => expect(startNow).toHaveBeenCalledWith('proj-2', 'job~mgr-1~job-1'))
  })

  it('keeps a re-queued converter’s finished steps and says it waits to continue', () => {
    wrap(
      <RoutineCostSection
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Review open PRs."
        routine={jobRoutine({ status: 'analysing', hostProjectId: 'proj-2', tokensThisWeek: 1, tokensPerRun: 1, nothingShare: null, signal: null })}
        initialData={jobData({ analysing: { runId: 'conv-2', projectId: 'proj-2', status: 'queued', step: 3, queueWaitReason: { kind: 'usage-reset', until: '2026-12-20T00:01:00.000Z', timeZone: 'UTC' } } })}
      />,
    )
    expect(document.querySelector('[data-slot="routine-cost-queued"]')?.textContent).toBe('Waiting to continue · Waiting for usage limit reset · 00:01 · UTC')
    expect([...document.querySelectorAll('[data-slot="routine-cost-steps"] li')].map((li) => li.getAttribute('data-state'))).toEqual(['done', 'done', 'todo', 'todo', 'todo', 'todo'])
    expect(document.querySelector('[data-slot="routine-cost-steps"] .shimmer')).toBeNull()
    expect(document.querySelector('[data-slot="routine-cost-progress-fill"]')?.classList.contains('progress-active')).toBe(false)
  })

  it('moves on from the converter’s own progress call in its activity before the report lands', () => {
    const activity = {
      subscribe: () => () => {},
      get: () => ({ 'proj-2/conv-2': { recent: [{ text: 'Ran node "$CEZ_BIN" automation progress job~mgr-1~job-1 4', at: 0 }], heardAt: 0 } }),
    }
    wrap(
      <RoutineCostSection
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Review open PRs."
        routine={jobRoutine({ status: 'analysing', hostProjectId: 'proj-2', tokensThisWeek: 1, tokensPerRun: 1, nothingShare: null, signal: null })}
        initialData={jobData({ analysing: { runId: 'conv-2', projectId: 'proj-2', status: 'running', step: 2 } })}
        activity={activity}
      />,
    )
    expect(document.querySelector('[data-slot="routine-cost-steps"] li[data-state="now"]')?.textContent).toContain('Writing the cheaper version')
  })

  it('never moves back once the progress call drops out of the short activity feed', () => {
    let feeds = { 'proj-2/conv-2': { recent: [{ text: 'Ran node "$CEZ_BIN" automation progress job~mgr-1~job-1 4', at: 0 }], heardAt: 0 } }
    const listeners = new Set<() => void>()
    const activity = { subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }, get: () => feeds }
    wrap(
      <RoutineCostSection
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Review open PRs."
        routine={jobRoutine({ status: 'analysing', hostProjectId: 'proj-2', tokensThisWeek: 1, tokensPerRun: 1, nothingShare: null, signal: null })}
        initialData={jobData({ analysing: { runId: 'conv-2', projectId: 'proj-2', status: 'running', step: 2 } })}
        activity={activity}
      />,
    )
    const now = () => document.querySelector('[data-slot="routine-cost-steps"] li[data-state="now"]')?.textContent
    expect(now()).toContain('Writing the cheaper version')
    // Four newer steps push the call out of the feed before the 3 s poll reports step 4.
    feeds = { 'proj-2/conv-2': { recent: ['Read src/a.ts', 'Read src/b.ts', 'Ran git status', 'Thinking'].map((text) => ({ text, at: 1 })), heardAt: 1 } }
    act(() => { for (const listener of listeners) listener() })
    expect(document.querySelector('[data-slot="routine-cost-step-activity"]')?.textContent).toBe('Thinking')
    expect(now()).toContain('Writing the cheaper version')
    expect(document.querySelector('[data-slot="routine-cost-progress-fill"]')?.getAttribute('style')).toContain(`width: ${Math.round((3.5 / 6) * 100)}%`)
  })

  it('says a queued converter the queue has not reached yet, and opens no activity stream while it waits', () => {
    const opened: string[] = []
    vi.stubGlobal('EventSource', class { constructor(url: string) { opened.push(url) } addEventListener() {} close() {} })
    onTestFinished(() => { vi.unstubAllGlobals() })
    wrap(
      <RoutineCostSection
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Review open PRs."
        routine={jobRoutine({ status: 'analysing', hostProjectId: 'proj-2', tokensThisWeek: 1, tokensPerRun: 1, nothingShare: null, signal: null })}
        initialData={jobData({ analysing: { runId: 'conv-2', projectId: 'proj-2', status: 'queued' } })}
      />,
    )
    expect(document.querySelector('[data-slot="routine-cost-queued"]')?.textContent).toBe('Not started yet · the queue has not reached it')
    expect(opened).toEqual([])
  })

  it('shows the converter’s reported step, the branch link and the one-time cost', () => {
    wrap(
      <RoutineCostSection
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Review open PRs."
        routine={jobRoutine({ status: 'analysing', hostProjectId: 'proj-1', tokensThisWeek: 1, tokensPerRun: 1, nothingShare: null, signal: null })}
        initialData={jobData({ analysing: { runId: 'conv-1', projectId: 'proj-1', step: 3 } })}
      />,
    )
    expect(screen.getByText('Looking for a cheaper version')).toBeTruthy()
    const steps = [...document.querySelectorAll('[data-slot="routine-cost-steps"] li')].map((li) => li.getAttribute('data-state'))
    expect(steps).toEqual(['done', 'done', 'now', 'todo', 'todo', 'todo'])
    expectWorkingProgress()
    expect(screen.getByRole('link', { name: 'its branch in the goal panel' }).getAttribute('href')).toContain('conv-1')
    expect(screen.getByText(/one-time cost ≈ 46 k tokens/)).toBeTruthy()
  })

  it('says which routine replaced an applied job and offers Revert; renders nothing without a host project', () => {
    const { unmount } = wrap(
      <RoutineCostSection
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Review open PRs."
        routine={jobRoutine({ status: 'applied', hostProjectId: 'proj-1', tokensThisWeek: 1, tokensPerRun: 1, nothingShare: null, signal: null })}
        initialData={jobData({
          conversion: { previous: { prompt: 'Review open PRs.' }, appliedAt: '2026-12-01T00:00:00.000Z', appliedRevision: 1, choice: 'gate', proposalRunId: 'conv-1' },
          job: { managerId: 'mgr-1', jobId: 'job-1', goalId: 'goal-1', replacedBy: { projectId: 'proj-1', automationId: 'auto-9' } },
        })}
      />,
    )
    expect(screen.getByText(/A scheduled routine under the same goal does this job now/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Revert to agent version' })).toBeTruthy()
    unmount()
    wrap(<RoutineCostSection workspaceId="mgr-1" canEditScripts currentPrompt="" routine={jobRoutine(undefined)} />)
    expect(document.querySelector('[data-slot="routine-cost"]')).toBeNull()
  })

  it('keeps a replaced job’s agent-version cost beside the notice, dated to the conversion', () => {
    wrap(
      <RoutineCostSection
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Review open PRs."
        // The live window's flag is not the frozen figures' own: no "about" from it.
        routine={jobRoutine({ status: 'applied', hostProjectId: 'proj-1', tokensThisWeek: 1, tokensPerRun: 1, nothingShare: null, signal: null, estimated: true })}
        initialData={jobData({
          cost: baseCost({ tokensThisWeek: 8_400_000, tokensPerRun: 1_200_000, nothingShare: 40 }),
          conversion: { previous: { prompt: 'Review open PRs.' }, appliedAt: '2026-12-01T00:00:00.000Z', appliedRevision: 1, choice: 'gate', proposalRunId: 'conv-1' },
          job: { managerId: 'mgr-1', jobId: 'job-1', goalId: 'goal-1', replacedBy: { projectId: 'proj-1', automationId: 'auto-9' }, costAsOf: '2026-12-01T00:00:00.000Z' },
        })}
      />,
    )
    const before = document.querySelector('[data-slot="routine-cost-before"]') as HTMLElement
    expect(before.textContent).toMatch(/^Before the conversion, as an agent \(until /)
    expect(before.textContent).toContain('8.4 M')
    expect(before.textContent).toContain('1.2 M')
    expect(before.textContent).toContain('40 %')
    expect(before.textContent).not.toContain('about')
    expect(screen.getByText(/A scheduled routine under the same goal does this job now/)).toBeTruthy()
  })

  it('compares a replaced job’s last agent week with the routine’s, the job first', () => {
    wrap(
      <RoutineCostSection
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Review open PRs."
        routine={jobRoutine({ status: 'applied', hostProjectId: 'proj-1', tokensThisWeek: 0, tokensPerRun: 0, nothingShare: null, signal: null })}
        initialData={jobData({
          conversion: { previous: { prompt: 'Review open PRs.' }, appliedAt: '2026-12-01T00:00:00.000Z', appliedRevision: 1, choice: 'gate', proposalRunId: 'conv-1' },
          job: { managerId: 'mgr-1', jobId: 'job-1', goalId: 'goal-1', replacedBy: { projectId: 'proj-1', automationId: 'auto-9' }, costAsOf: '2026-12-01T00:00:00.000Z' },
          comparison: {
            job: { managerId: 'mgr-1', jobId: 'job-1' }, routine: { projectId: 'proj-1', automationId: 'auto-9' }, since: '2026-12-01T00:00:00.000Z',
            agent: { tokens: 8_400_000, runs: 7, tokensPerRun: 1_200_000, from: '2026-11-24T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z', estimated: true },
            script: { tokens: 70_000, runs: 14, tokensPerRun: 5_000, from: '2026-12-01T00:00:00.000Z', to: '2026-12-08T00:00:00.000Z' },
          },
        })}
      />,
    )
    const rows = [...document.querySelectorAll('[data-slot="routine-cost-compare"] tbody tr')].map((row) => [row.getAttribute('data-side'), ...[...row.querySelectorAll('td')].map((cell) => cell.textContent)])
    expect(rows).toEqual([['agent', 'about 1.2 M', 'about 8.4 M', '7'], ['script', '5 k', '70 k', '14']])
    expect(document.querySelector('[data-slot="routine-cost-compare"]')?.textContent).toContain('last 7 days')
    expect(screen.getByText(/A scheduled routine under the same goal does this job now/)).toBeTruthy()
    expect(document.querySelector('[data-slot="routine-cost-before"]')).toBeNull()
  })

  it('keeps the frozen per-run figures on a replaced job whose comparison has no agent runs', () => {
    wrap(
      <RoutineCostSection
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Review open PRs."
        routine={jobRoutine({ status: 'applied', hostProjectId: 'proj-1', tokensThisWeek: 0, tokensPerRun: 0, nothingShare: null, signal: null })}
        initialData={jobData({
          cost: baseCost({ tokensThisWeek: 0, tokensPerRun: 1_200_000, nothingShare: null }),
          conversion: { previous: { prompt: 'Review open PRs.' }, appliedAt: '2026-12-01T00:00:00.000Z', appliedRevision: 1, choice: 'gate', proposalRunId: 'conv-1' },
          job: { managerId: 'mgr-1', jobId: 'job-1', goalId: 'goal-1', replacedBy: { projectId: 'proj-1', automationId: 'auto-9' }, costAsOf: '2026-12-01T00:00:00.000Z' },
          comparison: {
            job: { managerId: 'mgr-1', jobId: 'job-1' }, routine: { projectId: 'proj-1', automationId: 'auto-9' }, since: '2026-12-01T00:00:00.000Z',
            agent: { tokens: 0, runs: 0, tokensPerRun: 0, from: '2026-11-24T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z' },
            script: { tokens: 70_000, runs: 14, tokensPerRun: 5_000, from: '2026-12-01T00:00:00.000Z', to: '2026-12-08T00:00:00.000Z' },
          },
        })}
      />,
    )
    expect(document.querySelector('[data-slot="routine-cost-compare"]')).toBeNull()
    expect(document.querySelector('[data-slot="routine-cost-before"]')?.textContent).toContain('1.2 M')
    expect(document.body.textContent).not.toContain('No runs yet')
  })

  it('says “about” on the frozen figures when the server’s cost as of the conversion is estimated', () => {
    wrap(
      <RoutineCostSection
        workspaceId="mgr-1"
        canEditScripts
        currentPrompt="Review open PRs."
        routine={jobRoutine({ status: 'applied', hostProjectId: 'proj-1', tokensThisWeek: 1, tokensPerRun: 1, nothingShare: null, signal: null })}
        initialData={jobData({
          conversion: { previous: { prompt: 'Review open PRs.' }, appliedAt: '2026-12-01T00:00:00.000Z', appliedRevision: 1, choice: 'gate', proposalRunId: 'conv-1' },
          job: { managerId: 'mgr-1', jobId: 'job-1', goalId: 'goal-1', replacedBy: { projectId: 'proj-1', automationId: 'auto-9' }, costAsOf: '2026-12-01T00:00:00.000Z', costEstimated: true },
        })}
      />,
    )
    expect(document.querySelector('[data-slot="routine-cost-before"]')?.textContent).toContain('about 1.2 M')
  })

  it('highlights the replaced job when Optimize usage is asked for, instead of a confirm it cannot draw', () => {
    const data = jobData({
      conversion: { previous: { prompt: 'Review open PRs.' }, appliedAt: '2026-12-01T00:00:00.000Z', appliedRevision: 1, choice: 'gate', proposalRunId: 'conv-1' },
      job: { managerId: 'mgr-1', jobId: 'job-1', goalId: 'goal-1', replacedBy: { projectId: 'proj-1', automationId: 'auto-9' } },
    })
    const routine = jobRoutine({ status: 'applied', hostProjectId: 'proj-1', tokensThisWeek: 1, tokensPerRun: 1, nothingShare: null, signal: null })
    const view = (request: number) => <RoutineCostSection workspaceId="mgr-1" canEditScripts currentPrompt="Review open PRs." routine={routine} initialData={data} requestConfirm={request} />
    const { rerender } = wrap(view(0))
    expect(document.querySelector('[data-slot="routine-cost-applied"][data-flash]')).toBeNull()
    rerender(<QueryClientProvider client={new QueryClient()}><MemoryRouter>{view(1)}</MemoryRouter></QueryClientProvider>)
    expect(document.querySelector('[data-slot="routine-cost-applied"][data-flash]')).toBeTruthy()
    expect(screen.getByText(/optimize the routine that does it now/)).toBeTruthy()
  })
})

describe('stepFromActivity', () => {
  const ran = (command: string) => ({ text: `Ran ${command}` })
  it('reads only this routine’s progress calls, in shell commands, within 1–6', () => {
    expect(stepFromActivity([ran('node "$CEZ_BIN" automation progress auto-1 3')], 'auto-1')).toBe(3)
    // Another routine's id, a longer id sharing the prefix, or a quoted form of it.
    expect(stepFromActivity([ran('node "$CEZ_BIN" automation progress auto-2 5')], 'auto-1')).toBe(0)
    expect(stepFromActivity([ran('node "$CEZ_BIN" automation progress auto-10 5')], 'auto-1')).toBe(0)
    expect(stepFromActivity([ran(`node "$CEZ_BIN" automation progress 'auto-1' 2`)], 'auto-1')).toBe(2)
    // A read or a search that only mentions the phrase is not a call.
    expect(stepFromActivity([{ text: 'Read notes mentioning automation progress auto-1 5' }, { text: 'Searched for "automation progress auto-1 6"' }], 'auto-1')).toBe(0)
    // Out of range.
    expect(stepFromActivity([ran('node "$CEZ_BIN" automation progress auto-1 7'), ran('node "$CEZ_BIN" automation progress auto-1 0'), ran('node "$CEZ_BIN" automation progress auto-1 12')], 'auto-1')).toBe(0)
    // Ids with regex characters match literally.
    expect(stepFromActivity([ran('node "$CEZ_BIN" automation progress job~a.b~c 4')], 'job~a.b~c')).toBe(4)
    expect(stepFromActivity([ran('node "$CEZ_BIN" automation progress job~axb~c 4')], 'job~a.b~c')).toBe(0)
  })

  it('takes the highest of every call, chained ones included', () => {
    expect(stepFromActivity([ran('node "$CEZ_BIN" automation progress auto-1 4 && node "$CEZ_BIN" automation progress auto-1 5'), ran('node "$CEZ_BIN" automation progress auto-1 2')], 'auto-1')).toBe(5)
    expect(stepFromActivity(undefined, 'auto-1')).toBe(0)
    expect(stepFromActivity([ran('automation progress  3')], '')).toBe(0)
  })
})
