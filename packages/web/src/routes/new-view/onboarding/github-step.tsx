import { AlertCircleIcon, CheckCircle2Icon, CopyIcon } from 'lucide-react'
import { useState } from 'react'

import { useGithubOwners } from '@/api/queries'
import { signInErrorMissing, useGithubSignIn, type GithubSignIn } from '@/components/first-run'
import { toast } from '@/components/ui/toaster'

import { Spinner } from './frame'

const GH_INSTALL_URL = 'https://cli.github.com'

/**
 * Step 2: GitHub. Cloning, pull requests and reviews need a signed-in GitHub CLI; cezar runs
 * `gh auth login` itself (Classic's ConnectGithubDialog flow, framed as a step). Skippable: local
 * folders work without it.
 */
export function GithubStep({ onNext }: { onNext: () => void }) {
  const owners = useGithubOwners()
  const [started, setStarted] = useState(false)
  const signedIn = owners.data?.available === true
  const login = owners.data?.available ? owners.data.owners[0]?.login : undefined

  return (
    <>
      <h2>{signedIn ? 'GitHub is connected' : 'Connect GitHub'}</h2>
      <p className="lead">
        {signedIn
          ? 'cezar can clone your repositories, open pull requests and read reviews.'
          : 'So cezar can clone your repositories, open pull requests and read reviews. It signs the GitHub CLI in for you; no token to paste.'}
      </p>
      <div className="agx-list">
        <div className={`agx big${signedIn ? ' ok' : ''}`} data-slot="gh-card">
          <div className="agx-h">
            <div className="grow">
              <b>GitHub</b>
              {owners.isPending ? (
                <span className="agx-st">
                  <Spinner />
                  Checking…
                </span>
              ) : signedIn ? (
                <span className="agx-st ok">
                  <CheckCircle2Icon className="size-3" aria-hidden="true" />
                  Signed in{login ? ` as ${login}` : ''}
                </span>
              ) : (
                <span className="agx-st">Not connected</span>
              )}
            </div>
            {!signedIn && !owners.isPending && !started ? (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setStarted(true)} data-slot="gh-signin">
                Sign in to GitHub
              </button>
            ) : null}
          </div>
          {!signedIn && !started && !owners.isPending ? <p className="agx-how">Opens github.com in your browser with a one-time code.</p> : null}
          {started && !signedIn ? <GithubSignInFlow onCancel={() => setStarted(false)} onDone={() => void owners.refetch()} /> : null}
        </div>
      </div>
      <div className="ag-acts">
        <button type="button" className="btn btn-primary" onClick={onNext} disabled={!signedIn} data-slot="gh-next">
          Next: your first goal
        </button>
      </div>
      <p className="ag-links">
        <button type="button" className="linkbtn" onClick={() => void owners.refetch()} data-slot="gh-check">
          {owners.isFetching ? 'Checking…' : 'Check again'}
        </button>
        {signedIn ? null : (
          <button type="button" className="linkbtn" onClick={onNext} data-slot="gh-skip">
            Skip for now
          </button>
        )}
      </p>
    </>
  )
}

function GithubSignInFlow({ onCancel, onDone }: { onCancel: () => void; onDone: () => void }) {
  const signIn = useGithubSignIn(true, () => {
    toast('GitHub connected')
    onDone()
  })
  return (
    <div data-slot="gh-flow">
      <FlowBody signIn={signIn} />
      <div className="si-acts">
        {signIn.start.error || signIn.state?.status === 'failed' ? (
          <button type="button" className="btn btn-primary btn-sm" onClick={() => signIn.start.mutate()} disabled={signIn.start.isPending} data-slot="gh-retry">
            Try again
          </button>
        ) : signIn.state?.status === 'pending' ? (
          <a className="btn btn-primary btn-sm" href={signIn.state.url} target="_blank" rel="noopener noreferrer">
            Open GitHub again
          </a>
        ) : null}
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => {
            if (signIn.state?.status !== 'done') signIn.cancel.mutate()
            onCancel()
          }}
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

function FlowBody({ signIn }: { signIn: GithubSignIn }) {
  const state = signIn.state
  if (signIn.start.error) {
    if (signInErrorMissing(signIn.start.error)) {
      return (
        <p className="si-fail">
          <AlertCircleIcon className="size-3.5" aria-hidden="true" />
          <span>
            The GitHub CLI is not installed.{' '}
            <a href={GH_INSTALL_URL} target="_blank" rel="noopener noreferrer" className="linkbtn">
              Install it
            </a>
            , then Try again.
          </span>
        </p>
      )
    }
    return (
      <p className="si-fail" role="alert">
        <AlertCircleIcon className="size-3.5" aria-hidden="true" />
        {signIn.start.error.message} Nothing changed.
      </p>
    )
  }
  if (state?.status === 'failed') {
    return (
      <p className="si-fail" role="alert">
        <AlertCircleIcon className="size-3.5" aria-hidden="true" />
        {state.error} Nothing changed.
      </p>
    )
  }
  if (state?.status === 'pending') {
    return (
      <>
        <p className="agx-how">Enter this code on GitHub. It opened in your browser.</p>
        <div className="gh-code">
          <b data-testid="github-login-code">{state.code}</b>
          <button
            type="button"
            className="iconbtn"
            aria-label="Copy code"
            onClick={() => void navigator.clipboard?.writeText(state.code).then(() => toast('Copied'), () => toast('Select the code and copy it'))}
          >
            <CopyIcon className="size-4" aria-hidden="true" />
          </button>
        </div>
        <p className="si-now" role="status">
          <Spinner />
          Waiting for GitHub…
        </p>
      </>
    )
  }
  if (state?.status === 'done') {
    return (
      <p className="si-now" role="status">
        <CheckCircle2Icon className="size-4 text-success" aria-hidden="true" />
        Signed in{state.login ? ` as ${state.login}` : ''}.
      </p>
    )
  }
  return (
    <p className="si-now" role="status">
      <Spinner />
      Starting the sign-in…
    </p>
  )
}
