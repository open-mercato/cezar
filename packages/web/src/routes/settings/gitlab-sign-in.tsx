import { useMutation, useQuery } from '@tanstack/react-query'
import { CopyIcon, ExternalLinkIcon, LoaderCircleIcon, RefreshCwIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import type { CodeHostLoginState } from '@open-mercato/cezar-api-client'
import { cancelCodeHostLogin, getCodeHostLogin, startCodeHostLogin } from '@/api/client'
import { queryKeys } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { toast } from '@/components/ui/toaster'
import { writeClipboard } from '@/lib/clipboard'

const POLL_MS = 2_000

/** Signs `glab` in to `host` without a terminal: a one-time code, or a pasted token where the server
 *  has no codes. `onDone` runs once `glab` is signed in; `onAgain` re-checks a sign-in made elsewhere. */
export function GitlabSignIn({ host, onDone, onAgain }: { host: string; onDone: () => void; onAgain: () => void }) {
  const [state, setState] = useState<CodeHostLoginState>({ status: 'idle' })
  const [token, setToken] = useState('')
  const start = useMutation({ mutationFn: (pasted?: string) => startCodeHostLogin({ host, ...(pasted ? { token: pasted } : {}) }), onSuccess: setState })
  const cancel = useMutation({ mutationFn: cancelCodeHostLogin, onMutate: () => setState({ status: 'idle' }) })
  const waiting = state.status === 'pending' || state.status === 'starting'
  const poll = useQuery({
    queryKey: queryKeys.codeHostLogin(host),
    queryFn: ({ signal }) => getCodeHostLogin({ signal }),
    enabled: waiting,
    refetchInterval: POLL_MS,
    gcTime: 0,
    staleTime: 0,
    retry: false,
  })
  const polled = poll.data
  useEffect(() => {
    // `idle` is another window's cancel; another server's state is another dialog's sign-in.
    if (waiting && polled && (polled.status === 'idle' || polled.host === host)) setState(polled)
  }, [waiting, polled, host])
  const done = state.status === 'done'
  useEffect(() => {
    if (done) onDone()
    // Once per sign-in: `onDone` is a new function on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done])

  if (start.isPending || state.status === 'starting' || done) {
    return (
      <p role="status" className="flex items-center gap-2 text-ui text-muted-foreground">
        <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
        {done ? 'Signed in.' : token ? 'Checking the token…' : `Asking ${host} for a code…`}
      </p>
    )
  }
  if (state.status === 'pending') {
    return (
      <div data-slot="gitlab-sign-in" data-state="pending" className="flex flex-col gap-2">
        <p className="text-meta text-muted-foreground">Open GitLab and enter this code.</p>
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-background py-1.5 pr-1.5 pl-3">
          <span aria-label="One-time code" className="font-mono text-lg tracking-widest text-foreground select-all">{state.code}</span>
          <Button
            type="button" variant="ghost" size="icon" className="size-8 shrink-0" aria-label="Copy code"
            onClick={() => void writeClipboard(state.code).then(() => toast('Copied')).catch(() => toast('Select the code and copy it'))}
          >
            <CopyIcon aria-hidden="true" />
          </Button>
        </div>
        <p role="status" className="flex items-center gap-2 text-meta text-muted-foreground">
          <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" /> Waiting for GitLab…
        </p>
        <div className="flex gap-2">
          <Button asChild variant="outline" size="sm">
            <a href={state.url} target="_blank" rel="noopener noreferrer">Open GitLab</a>
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => cancel.mutate()}>Cancel</Button>
        </div>
      </div>
    )
  }
  if (state.status === 'token') {
    return (
      <form
        data-slot="gitlab-sign-in" data-state="token" className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (token.trim()) start.mutate(token.trim(), { onSuccess: () => setToken('') })
        }}
      >
        <p className="text-meta text-muted-foreground">
          {host} can’t sign in with a code.{' '}
          <a href={state.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-foreground underline underline-offset-2">
            Create a token <ExternalLinkIcon aria-hidden="true" className="size-3" />
          </a>{' '}
          with the read_api scope and paste it here. glab keeps it, cezar doesn’t.
        </p>
        <div className="flex gap-2">
          <Input
            type="password" autoComplete="off" aria-label="GitLab token" value={token} className="h-9 text-base md:text-sm"
            aria-invalid={state.error !== undefined || undefined} onChange={(event) => setToken(event.target.value)}
          />
          <Button type="submit" variant="outline" className="h-9 shrink-0" disabled={token.trim().length < 8}>Sign in</Button>
        </div>
        {state.error ?? start.error ? <p role="alert" className="text-meta text-danger">{start.error?.message ?? state.error}</p> : null}
      </form>
    )
  }
  const problem = start.error?.message ?? (state.status === 'failed' ? state.error : undefined)
  return (
    <div data-slot="gitlab-sign-in" data-state={problem ? 'failed' : 'idle'} className="flex flex-col gap-2">
      {problem ? <p role="alert" className="text-meta break-words text-danger">{problem}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" data-action="gitlab-sign-in" onClick={() => start.mutate(undefined)}>
          {problem ? 'Try again' : 'Sign in with glab'}
        </Button>
        <Button type="button" variant="ghost" size="sm" data-action="code-host-check" onClick={onAgain}>
          <RefreshCwIcon aria-hidden="true" className="size-3.5" /> Check again
        </Button>
      </div>
    </div>
  )
}
