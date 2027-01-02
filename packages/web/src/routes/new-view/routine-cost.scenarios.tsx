import type { AutomationConversionProposal, AutomationProposalResponse } from '@open-mercato/cezar-api-client'

import { defineScenarios, type DesignApiRequest } from '../../../design/types'
import { Button } from '@/components/ui/button'

import { RoutineConversionHint, RoutineCostSection } from './routine-cost'
import type { TaskActivityStore } from './goal/goal-working-line'
import type { Routine } from './routines-source'

// Synthetic fixtures only: one nightly audit routine and one manager job, in every Cost state.
const NOW = Date.parse('2026-12-18T12:00:00.000Z')
const day = (n: number) => new Date(NOW - n * 24 * 60 * 60_000).toISOString()

const automation: Routine = {
  id: 'automation:widget-kit:audit',
  title: 'Nightly dependency audit',
  source: { kind: 'automation', projectId: 'widget-kit', projectName: 'widget-kit', automationId: 'audit', automationKind: 'schedule' },
  goalId: 'dependencies',
  on: true,
  pausedWithGoal: false,
  pending: false,
  when: 'Every day at 03:00',
  what: { kind: 'task', workflow: 'quick-task', project: 'widget-kit', prompt: 'Run npm audit. Fix high advisories and open a pull request.' },
  report: 'fail',
  whenValue: null,
  raw: '0 3 * * *',
  triggerKind: 'schedule',
  runs7d: 7,
  runs: [],
  canRunNow: true,
}

const job: Routine = {
  ...automation,
  id: 'job:check-in',
  title: 'Dependency check-in',
  source: { kind: 'job', managerId: 'sample', job: { id: 'check-in', name: 'Dependency check-in', enabled: true, prompt: 'Summarise the latest dependency updates.', everyMinutes: 240 } },
  what: { kind: 'ask', prompt: 'Summarise the latest dependency updates.' } as Routine['what'],
  when: 'Every 4 hours',
  triggerKind: 'interval',
  conversion: { status: 'idle', hostProjectId: 'widget-kit', tokensThisWeek: 1_260_000, tokensPerRun: 210_000, nothingShare: 0, signal: { kind: 'high-cost', reason: 'Uses about 1.3 M tokens a week.' } },
}

const weeks = (base: number, post?: number[]) => {
  const pre = [0, 1, 2, 3, 4, 5].map((i) => ({ label: `W${i + 1}`, at: day(70 - i * 7), tokens: Math.round(base * (1 + 0.1 * Math.sin(i))), postConversion: false, failed: false }))
  const after = (post ?? []).map((tokens, i) => ({ label: `W${i + 7}`, at: day(28 - i * 7), tokens, postConversion: true, failed: false }))
  return [...pre, ...after]
}

const cost = (extra: Partial<AutomationProposalResponse['cost']> = {}): AutomationProposalResponse['cost'] => ({
  tokensThisWeek: 273_000,
  tokensPerRun: 39_000,
  nothingShare: 70,
  runsSampled: 10,
  perWeek: 7,
  signal: { kind: 'often-idle', reason: 'Found nothing to do in 7 of 10 runs.' },
  trend: { weeks: weeks(273_000), runs: [] },
  consecutiveScriptFailures: 0,
  ...extra,
})

const proposal = (extra: Partial<AutomationConversionProposal> = {}): AutomationConversionProposal => ({
  automationId: 'audit',
  baseRevision: 3,
  choice: 'gate',
  summary: 'npm audit runs first; the agent starts only when a high advisory appears, with the advisories as its input.',
  change: {
    prepare: { run: 'npm audit --json --audit-level=high | jq -e ".metadata.vulnerabilities.high > 0" >/dev/null && npm audit --json', output: 'json', agentWhen: 'always' },
    prompt: 'Fix these high advisories and open one pull request:\n{{script.output}}',
  },
  replay: [
    { occurrenceAt: day(1), actual: 'nothing', predicted: 'nothing', tokensUsed: 36_000 },
    { occurrenceAt: day(2), actual: 'acted', predicted: 'agent', tokensUsed: 52_000, summary: 'Opened a pull request for one advisory' },
    { occurrenceAt: day(3), actual: 'nothing', predicted: 'nothing', tokensUsed: 35_000 },
    { occurrenceAt: day(4), actual: 'nothing', predicted: 'nothing', tokensUsed: 37_000 },
  ],
  estimate: { tokensPerOccurrenceNow: 39_000, tokensPerOccurrenceAfter: [7_000, 14_000], agentRunsPerWeekAfter: 2, confidence: 'high', dependsOn: 'how often advisories appear' },
  risks: ['Needs registry access from the script, as the runs already had.'],
  sideEffects: false,
  converterRunId: 'conv-run-1',
  converterTokensUsed: 58_000,
  createdAt: day(0),
  ...extra,
})

const data = (extra: Partial<AutomationProposalResponse> = {}): AutomationProposalResponse => ({
  proposal: null,
  analysing: null,
  scriptFilesStatus: [],
  cost: cost(),
  conversion: null,
  stale: false,
  converterEstimate: 58_000,
  ...extra,
})

const applied = { previous: { prompt: automation.what.prompt }, appliedAt: day(28), appliedRevision: 4, choice: 'gate' as const, proposalRunId: 'conv-run-1' }
// The same 7-day units on both sides: the job's last week before the routine, the routine's latest week.
const comparison: NonNullable<AutomationProposalResponse['comparison']> = {
  job: { managerId: 'sample', jobId: 'check-in' },
  routine: { projectId: 'widget-kit', automationId: 'check-in-script' },
  since: day(28),
  agent: { tokens: 1_260_000, runs: 6, tokensPerRun: 210_000, from: day(35), to: day(28) },
  script: { tokens: 42_000, runs: 14, tokensPerRun: 3_000, from: day(7), to: day(0) },
}
const analysing: AutomationProposalResponse['analysing'] = { runId: 'conv-run-2', projectId: 'widget-kit', startedAt: new Date(NOW - 90_000).toISOString(), branch: 'cez/cheaper-audit', step: 2, runner: 'codex', model: 'gpt-5.2' }
// The converter's latest step, as the `/workspace/activity` stream reports it (shown shortened).
const converterActivity: TaskActivityStore = {
  subscribe: () => () => {},
  get: () => ({ 'widget-kit/conv-run-2': { recent: [{ text: 'Ran cd /home/sample/widget-kit/.ai/cezar/worktrees/conv-run-2 && cat .ai/cezar/automations/audit.json', at: NOW - 4_000 }], heardAt: NOW - 4_000 } }),
}

// Stands in for the sheet's script review, which Cost shows while a converted routine waits for it.
const approval = (
  <div className="flex flex-col gap-2">
    <pre className="rounded-md border border-border bg-muted/50 p-2 font-mono text-xs whitespace-pre-wrap">{proposal().change!.prepare!.run}</pre>
    <div className="grid grid-cols-[96px_1fr] gap-x-2 gap-y-0.5 text-xs">
      <span className="text-soft-foreground">Runs in</span><span>widget-kit (project checkout)</span>
      <span className="text-soft-foreground">Pinned files</span><span>None named. The command itself is pinned by revision.</span>
      <span className="text-soft-foreground">Agent starts</span><span>only if it fails</span>
    </div>
    <div className="flex gap-2"><Button size="sm" variant="primary">Approve and turn on</Button><Button size="sm" variant="ghost">Keep paused</Button></div>
  </div>
)

// A gate whose script lives in a file, read from the converter's branch, and what each try returns.
const SCRIPT_FILE = `#!/usr/bin/env bash
# Lists high advisories as JSON; prints nothing when there are none.
set -euo pipefail
. "$(dirname "$0")/lib/json.sh"

report=$(npm audit --json --audit-level=high || true)
high=$(printf '%s' "$report" | jq '[.vulnerabilities[] | select(.severity == "high")]')
if [ "$(printf '%s' "$high" | jq length)" -eq 0 ]; then
  exit 0
fi
json_out "$(printf '%s' "$high" | jq '[.[] | {key: .name, name, range, fixAvailable}]')"
`
const LIB_FILE = `# Pretty-print JSON, or fail loudly.
json_out() {
  printf '%s\\n' "$1" | jq . || { echo "json: invalid output" >&2; return 3; }
}
`
const fileScript = (id: string) => ({
  command: `bash .ai/cezar/scripts/${id}.sh`,
  source: 'branch', branch: 'cez/cheaper-audit', runsIn: 'checkout', cwd: 'cez/cheaper-audit', timeoutSec: 300,
  env: { AUDIT_LEVEL: 'high' }, version: `v-${id}`,
  files: [
    { path: `.ai/cezar/scripts/${id}.sh`, content: SCRIPT_FILE, sha256: 'a'.repeat(64) },
    { path: '.ai/cezar/scripts/lib/json.sh', content: LIB_FILE, sha256: 'b'.repeat(64), calledBy: `.ai/cezar/scripts/${id}.sh` },
  ],
})
const TRIES: Record<string, unknown> = {
  'audit-file': {
    verdict: 'work', agentStarts: true, exitCode: 0, timedOut: false, durationMs: 2_340, stderr: '',
    stdout: JSON.stringify([{ key: 'left-pad-ng', name: 'left-pad-ng', range: '<1.4.2', fixAvailable: true }, { key: 'tiny-yaml', name: 'tiny-yaml', range: '<3.0.1', fixAvailable: false }]),
    prompt: 'Fix these high advisories and open one pull request:\n[…]',
  },
  'audit-quiet': { verdict: 'nothing', agentStarts: false, exitCode: 0, timedOut: false, durationMs: 1_120, stdout: '', stderr: '' },
  'audit-broken': { verdict: 'failed', agentStarts: true, exitCode: 3, timedOut: false, durationMs: 610, stdout: '', stderr: 'npm ERR! audit endpoint returned 503\njson: invalid output', summary: 'json: invalid output' },
}
function api(request: DesignApiRequest): unknown {
  const match = /\/automations\/([^/]+)\/proposal\/(script|try)$/.exec(request.path)
  if (!match) return undefined
  const id = match[1]!
  if (match[2] === 'script') {
    return id === 'audit'
      ? { command: proposal().change!.prepare!.run, source: 'project', runsIn: 'project', cwd: '/home/sample/widget-kit', timeoutSec: 300, env: {}, files: [], version: 'v-audit' }
      : fileScript(id)
  }
  return TRIES[id]
}
const withScript = (id: string): Routine => ({ ...automation, source: { ...automation.source, automationId: id } as Routine['source'] })
const fileProposal = (id: string) => proposal({ automationId: id, change: { ...proposal().change, prepare: { run: `bash .ai/cezar/scripts/${id}.sh`, output: 'json', agentWhen: 'always' } } })

const frame = (routine: Routine, initial: AutomationProposalResponse, requestConfirm = 0, withApproval = false, activity?: TaskActivityStore, canEditScripts = true) => (
  <div className="max-w-[520px] p-4">
    {withApproval ? <div className="mb-3 rounded-lg border border-border px-3 py-2 text-sm">{routine.title}<RoutineConversionHint routine={routine} workspaceId="sample" /></div> : null}
    <RoutineCostSection routine={routine} workspaceId="sample" canEditScripts={canEditScripts} currentPrompt={routine.what.kind === 'task' ? routine.what.prompt : routine.source.kind === 'job' ? routine.source.job.prompt : ''} initialData={initial} requestConfirm={requestConfirm} activity={activity} {...(withApproval ? { approval } : {})} />
  </div>
)

const jobData = (extra: Partial<AutomationProposalResponse> = {}) => data({
  cost: cost({ tokensThisWeek: 1_260_000, tokensPerRun: 210_000, nothingShare: 0, signal: { kind: 'high-cost', reason: 'Uses about 1.3 M tokens a week.' } }),
  ...extra,
})

export default defineScenarios({
  component: 'RoutineCostSection',
  tags: ['card', 'chart', 'button'],
  widths: [560],
  themes: ['dark'],
  api,
  scenarios: [
    { id: 'idle', group: 'Automation', label: 'Idle with a savings signal', render: () => frame(automation, data()) },
    { id: 'gate', group: 'Automation', label: 'Already a script gate, quiet checks cost nothing', render: () => frame(automation, data({ cost: cost({ tokensThisWeek: 5_220_000, tokensPerRun: 130_500, nothingShare: 93, perWeek: 572, perAgentRun: true, agentRunsSampled: 40, signal: null }) })) },
    { id: 'gate-quiet', group: 'Automation', label: 'Script gate that has not started an agent yet', render: () => frame(automation, data({ cost: cost({ tokensThisWeek: 0, tokensPerRun: 0, nothingShare: 100, perWeek: 2_016, perAgentRun: true, agentRunsSampled: 0, signal: null }) })) },
    { id: 'confirm', group: 'Automation', label: 'Confirm before starting', render: () => frame(automation, data(), 1) },
    { id: 'analysing', group: 'Automation', label: 'Converter running, live steps', render: () => frame(automation, data({ analysing }), 0, false, converterActivity) },
    { id: 'queued-any-account', group: 'Automation', label: 'Converter queued: every listed account at its limit', render: () => frame(automation, data({ analysing: { ...analysing!, step: undefined, status: 'queued', queueWaitReason: { kind: 'usage-reset', until: new Date(NOW + 2 * 60 * 60_000).toISOString(), timeZone: 'UTC', anyAccount: true } } })) },
    { id: 'proposal', group: 'Automation', label: 'Proposal ready', render: () => frame(automation, data({ proposal: proposal() })) },
    { id: 'proposal-file', group: 'Automation', label: 'Proposal with a script file: see it and run it', render: () => frame(withScript('audit-file'), data({ proposal: fileProposal('audit-file') })) },
    { id: 'proposal-file-quiet', group: 'Automation', label: 'Script file that finds nothing to do', render: () => frame(withScript('audit-quiet'), data({ proposal: fileProposal('audit-quiet') })) },
    { id: 'proposal-file-broken', group: 'Automation', label: 'Script file that fails when run', render: () => frame(withScript('audit-broken'), data({ proposal: { ...fileProposal('audit-broken'), sideEffects: true } })) },
    { id: 'proposal-remote', group: 'Automation', label: 'Script proposal on a cockpit that cannot run scripts', render: () => frame(withScript('audit-remote'), data({ proposal: fileProposal('audit-remote') }), 0, false, undefined, false) },
    { id: 'proposal-inline', group: 'Automation', label: 'Script written inline in the command', render: () => frame(withScript('audit-inline'), data({ proposal: proposal({ automationId: 'audit-inline', change: { ...proposal().change, prepare: { run: `node -e 'console.log(JSON.stringify([]))'`, output: 'json', agentWhen: 'always' } } }) })) },
    { id: 'keep', group: 'Automation', label: 'Already cheap', render: () => frame(automation, data({ proposal: proposal({ choice: 'keep', change: undefined, summary: 'Every run needs judgement and costs little; a script would not help.' }) })) },
    { id: 'applied', group: 'Automation', label: 'Applied, tokens drop in the graph', render: () => frame(automation, data({ conversion: applied, cost: cost({ tokensThisWeek: 42_000, signal: null, trend: { weeks: weeks(273_000, [61_000, 48_000, 42_000]), runs: [], convertedAt: day(28) } }) })) },
    { id: 'replaced-job', group: 'Automation', label: 'Routine that replaced a manager job, compared with it', render: () => frame(automation, data({ conversion: { ...applied, previous: { prompt: 'Summarise the latest dependency updates.', replacedJob: { managerId: 'sample', jobId: 'check-in' } } }, replacedJob: { managerId: 'sample', jobId: 'check-in', tokensPerRun: 210_000 }, comparison, cost: cost({ tokensThisWeek: 42_000, tokensPerRun: 14_000, perAgentRun: true, agentRunsSampled: 3, signal: null, trend: { weeks: weeks(273_000, [61_000, 48_000, 42_000]), runs: [], convertedAt: day(28) } }) })) },
    { id: 'waitfile', group: 'Automation', label: 'Waiting for the script file', render: () => frame(automation, data({ proposal: proposal({ scriptFiles: [{ path: '.ai/cezar/scripts/audit.sh', branch: 'cez/cheaper-audit' }] }), scriptFilesStatus: [{ path: '.ai/cezar/scripts/audit.sh', branch: 'cez/cheaper-audit', landed: false, prNumber: 412, prUrl: 'https://example.invalid/pull/412' }] })) },
    { id: 'approve', group: 'Automation', label: 'Applied, script waits for approval', render: () => frame({ ...automation, on: false, canRunNow: false, conversion: { status: 'applied', appliedChoice: 'script', appliedAt: day(0), tokensThisWeek: 0, tokensPerRun: 0, nothingShare: null, signal: null } }, data({ conversion: applied }), 0, true) },
    { id: 'approve-optimize', group: 'Automation', label: 'Optimize usage while the script waits for approval', render: () => frame({ ...automation, on: false, canRunNow: false }, data({ conversion: applied }), 1, true) },
    { id: 'reverted', group: 'Automation', label: 'Reverted to the agent version', render: () => frame(automation, data({ conversion: { ...applied, revertedAt: day(3) } })) },
    { id: 'failed', group: 'Automation', label: 'Script failing three rounds in a row', render: () => frame(automation, data({ conversion: applied, cost: cost({ signal: null, consecutiveScriptFailures: 3, failingSince: day(3), lastScriptError: 'npm ERR! audit endpoint returned 503', trend: { weeks: weeks(273_000, [55_000, 120_000]), runs: [], convertedAt: day(28) } }) })) },
    { id: 'job-idle', group: 'Manager job', label: 'Manager job, idle', render: () => frame(job, jobData()) },
    { id: 'job-confirm', group: 'Manager job', label: 'Manager job, confirm', render: () => frame(job, jobData(), 1) },
    { id: 'job-analysing', group: 'Manager job', label: 'Manager job, converter running', render: () => frame(job, jobData({ analysing }), 0, false, converterActivity) },
    { id: 'job-queued', group: 'Manager job', label: 'Manager job, converter queued behind a usage limit', render: () => frame(job, jobData({ analysing: { ...analysing!, step: undefined, status: 'queued', queueWaitReason: { kind: 'usage-reset', until: new Date(NOW + 3 * 60 * 60_000).toISOString(), timeZone: 'UTC' } } })) },
    { id: 'job-queued-one-account', group: 'Manager job', label: 'Manager job, converter queued on one account while others have capacity', render: () => frame(job, jobData({ analysing: { ...analysing!, step: undefined, status: 'queued', runner: 'claude', model: 'opus', queueWaitReason: { kind: 'usage-reset', until: new Date(NOW + 9 * 60 * 60_000).toISOString(), timeZone: 'UTC' } } })) },
    { id: 'job-proposal', group: 'Manager job', label: 'Manager job, proposal to move into a routine', render: () => frame(job, jobData({ proposal: proposal({ automationId: 'job~sample~check-in', summary: 'A weekday script lists new dependency releases; the agent summarises only when there are some.', change: { ...proposal().change, schedules: [{ type: 'cron', expr: '0 9 * * 1-5' }] } }) })) },
    { id: 'job-applied', group: 'Manager job', label: 'Manager job, replaced by a script routine', render: () => frame(job, jobData({ conversion: { ...applied, previous: { prompt: 'Summarise the latest dependency updates.', replacedJob: { managerId: 'sample', jobId: 'check-in' } } }, job: { managerId: 'sample', jobId: 'check-in', goalId: 'dependencies', replacedBy: { projectId: 'widget-kit', automationId: 'check-in-script' }, costAsOf: applied.appliedAt }, comparison })) },
    { id: 'job-applied-optimize', group: 'Manager job', label: 'Optimize usage on a replaced job', render: () => frame(job, jobData({ conversion: { ...applied, previous: { prompt: 'Summarise the latest dependency updates.', replacedJob: { managerId: 'sample', jobId: 'check-in' } } }, job: { managerId: 'sample', jobId: 'check-in', goalId: 'dependencies', replacedBy: { projectId: 'widget-kit', automationId: 'check-in-script' }, costAsOf: applied.appliedAt }, comparison }), 1) },
    { id: 'job-reverted', group: 'Manager job', label: 'Manager job, back on the agent version', render: () => frame(job, jobData({ conversion: { ...applied, revertedAt: day(1) }, job: { managerId: 'sample', jobId: 'check-in', goalId: 'dependencies' } })) },
  ],
})
