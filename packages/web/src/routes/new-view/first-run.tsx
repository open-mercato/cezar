import { CheckCircle2Icon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'

import { useGithubOwners, useProviderStatus, useWorkspaceUiState } from '@/api/queries'
import { hasSignedInAgent } from '@/lib/onboarding'

import { goalPath, NEW_VIEW_HOME, workspaceChatPath } from './paths'
import { useWorkspaces } from './new-view-sidebar'
import { AgentStep } from './onboarding/agent-step'
import { BackButton, OnboardingScreen, Spinner, StepRail, type RailStep } from './onboarding/frame'
import { GithubStep } from './onboarding/github-step'
import { GoalStep, type FirstRunResult } from './onboarding/goal-step'

export { workspaceNameFor } from './onboarding/goal-step'

type Step = 'agent' | 'github' | 'goal' | 'done'
const STEPS: ReadonlyArray<{ id: Exclude<Step, 'done'>; label: string }> = [
  { id: 'agent', label: 'Agent' },
  { id: 'github', label: 'GitHub' },
  { id: 'goal', label: 'First goal' },
]
const GH_SKIPPED = 'cez-nv-github-skipped'

function githubSkipped(): boolean {
  try {
    return sessionStorage.getItem(GH_SKIPPED) === '1'
  } catch {
    return false
  }
}

/**
 * The new view's first run (prototype `firstRun()` and `agentStep()`, scenarios `first` and
 * `first-ready`), in the bare layout: Agent → GitHub → First goal → ready. The step lives in the
 * URL (`?step=`), so the browser's Back and the rail's done steps both go back.
 */
export function NewViewFirstRun({ note }: { note?: string | undefined }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const providers = useProviderStatus()
  const owners = useGithubOwners()
  const { workspaces } = useWorkspaces()
  const agentSkipped = useWorkspaceUiState().data?.onboarding?.agentCheckSkipped === true
  const [result, setResult] = useState<FirstRunResult | null>(null)
  const [goalSeen, setGoalSeen] = useState(false)
  const stateNote = (location.state as { note?: string } | null)?.note
  const agentDone = hasSignedInAgent(providers.data) === true
  const githubDone = owners.data?.available === true

  const go = (step: Step) => {
    const next = new URLSearchParams(params)
    next.set('step', step)
    setParams(next, { state: location.state })
  }
  const asked = params.get('step') as Step | null
  const loading = providers.data === undefined || owners.isPending
  // Unasked: the first step not done yet (an agent already signed in skips straight on).
  const step: Step = asked && ['agent', 'github', 'goal', 'done'].includes(asked)
    ? asked
    : !agentDone && !agentSkipped
      ? 'agent'
      : !githubDone && !githubSkipped()
        ? 'github'
        : 'goal'

  useEffect(() => {
    if (step === 'goal') setGoalSeen(true)
    if (step === 'done') setGoalSeen(false)
  }, [step])
  // Pin the step once known, so signing in shows "You're signed in" instead of jumping ahead.
  useEffect(() => {
    if (asked || loading) return
    const next = new URLSearchParams(params)
    next.set('step', step)
    setParams(next, { replace: true, state: location.state })
  }, [asked, loading, step, params, setParams, location.state])
  const index = STEPS.findIndex((s) => s.id === step)
  const rail: RailStep[] = STEPS.map((s, i) => {
    const done = step === 'done' || i < index || (s.id === 'agent' && agentDone) || (s.id === 'github' && githubDone)
    return {
      id: s.id,
      label: s.label,
      state: s.id === step ? 'current' : done ? 'done' : 'next',
      ...(step !== 'done' && s.id !== step ? { onOpen: () => go(s.id) } : {}),
    }
  })
  const back = index > 0 && step !== 'done' ? () => go(STEPS[index - 1]!.id) : null

  if (loading && !asked) {
    return (
      <OnboardingScreen slot="new-view-first-run">
        <p className="si-now" role="status"><Spinner />Getting things ready…</p>
      </OnboardingScreen>
    )
  }

  return (
    <OnboardingScreen slot={`new-view-first-run-${step}`}>
      <StepRail steps={rail} />
      {back ? <BackButton onClick={back} /> : null}
      {step === 'agent' ? <AgentStep onNext={() => go('github')} /> : null}
      {step === 'github' ? (
        <GithubStep
          onNext={() => {
            if (!githubDone) {
              try { sessionStorage.setItem(GH_SKIPPED, '1') } catch { /* private mode */ }
            }
            go('goal')
          }}
        />
      ) : null}
      {/* Keep the workspace draft when returning to the Agent or GitHub step. */}
      {step === 'goal' || goalSeen ? (
        <div hidden={step !== 'goal'}>
          <GoalStep
            note={note ?? stateNote}
            onAgents={() => go('agent')}
            onGithub={() => go('github')}
            onCancel={workspaces.length ? () => navigate(NEW_VIEW_HOME) : undefined}
            onDone={(made) => {
              setResult(made)
              go('done')
            }}
          />
        </div>
      ) : null}
      {step === 'done' ? (
        result ? <Finished result={result} onOpen={() => navigate(goalPath(result.workspaceId, result.goalId), { replace: true })} onWorkspace={() => navigate(workspaceChatPath(result.workspaceId), { replace: true })} /> : <Lost onRestart={() => go('goal')} />
      ) : null}
    </OnboardingScreen>
  )
}

const AUTO_OPEN_MS = 4_000

/** What Start made, said once; then the new goal opens on its own chat (prototype `first`; decided 1 Dec). */
function Finished({ result, onOpen, onWorkspace }: { result: FirstRunResult; onOpen: () => void; onWorkspace: () => void }) {
  const [paused, setPaused] = useState(false)
  // `onOpen` is a fresh closure every parent render; the ref keeps the countdown from restarting.
  const openRef = useRef(onOpen)
  openRef.current = onOpen
  useEffect(() => {
    if (paused) return
    const timer = window.setTimeout(() => openRef.current(), AUTO_OPEN_MS)
    return () => window.clearTimeout(timer)
  }, [paused])
  const tick = <CheckCircle2Icon className="ic size-4" aria-hidden="true" />
  return (
    <div data-slot="first-done" onPointerDown={() => setPaused(true)}>
      <h2>Your workspace is ready</h2>
      <p className="lead">Your first goal has its own chat.</p>
      <div className="fr-done">
        <p>{tick}<span>Workspace <b>{result.workspaceName}</b></span></p>
        <p>
          {tick}
          <span>
            {result.projects.map((p, i) => (
              <span key={p.name}>{i ? ', ' : ''}<span className="mono">{p.name}</span> <span className="soft">({p.branch})</span></span>
            ))}
          </span>
        </p>
        <p>{tick}<span>Agent <b>{result.agent}</b></span></p>
        <p>{tick}<span>First goal <b>{result.goalTitle}</b></span></p>
      </div>
      <div className="ob-acts">
        <button type="button" className="btn btn-primary" onClick={onOpen} data-slot="first-open-goal">Open the goal</button>
        <button type="button" className="btn btn-ghost" onClick={onWorkspace} data-slot="first-open">Open the workspace</button>
      </div>
      <p className="soft small">{paused ? 'Take your time.' : 'Opening its chat in a moment…'}</p>
    </div>
  )
}

function Lost({ onRestart }: { onRestart: () => void }) {
  return (
    <>
      <h2>Nothing to show here</h2>
      <p className="lead">This page lost what it was about (it was reloaded). Your workspace, if you started one, is in the sidebar.</p>
      <div className="ob-acts">
        <Link className="btn btn-primary" to={NEW_VIEW_HOME}>Open my workspaces</Link>
        <button type="button" className="btn btn-ghost" onClick={onRestart}>Start another goal</button>
      </div>
    </>
  )
}
