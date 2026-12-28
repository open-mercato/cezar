import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckIcon, ChevronRightIcon, CopyIcon, RefreshCwIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import { forgeHostOf, forgeHostSchema, forgeTerms } from '@open-mercato/cezar-api-client'
import type { CodeHostCheck, CodeHostResponse, ForgeKind, ForgeSetting, ProjectListEntry } from '@open-mercato/cezar-api-client'
import { checkCodeHost } from '@/api/client'
import { useCodeHost } from '@/api/code-host'
import { queryKeys, useHealth, useUpdateProject } from '@/api/queries'
import { FORGE_ICONS } from '@/components/icons'
import { LoadingState } from '@/components/loading-state'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { toast } from '@/components/ui/toaster'
import { writeClipboard } from '@/lib/clipboard'
import { cn } from '@/lib/utils'
import { FormRow } from './form-row'
import { GitlabSignIn } from './gitlab-sign-in'

/**
 * General → Code host: one line that says where this project's issues and code reviews live and how
 * cezar knows. The override, the address and the sign-in check open from it. When the sign-in
 * breaks, the same line says so and its button turns into Fix.
 */

type Choice = ForgeKind | 'none'

const GITHUB = 'github.com'
const GITLAB = 'gitlab.com'
const ADDRESS_DEBOUNCE_MS = 500

const VIA = { remote: 'detected from remote', gh: 'detected from gh', glab: 'detected from glab', server: 'detected from server', choice: 'from your choice for this server' } as const
const VIA_LONG = { remote: 'Detected from the git remote', gh: 'Detected from your gh sign-in', glab: 'Detected from your glab sign-in', server: 'Detected from the server', choice: 'From your choice for this server' } as const

const nameOf = (kind: ForgeKind) => forgeTerms(kind)?.name ?? kind
const isHost = (host: string) => forgeHostSchema.safeParse(host).success

const problemOf = (check: CodeHostCheck | undefined) => (check && !check.ok ? check : null)

export function CodeHostRow({ project, editable }: { project: ProjectListEntry; editable: boolean }) {
  const [open, setOpen] = useState(false)
  const query = useCodeHost()
  const info = query.data
  const setting = info?.setting ?? null
  const kind = setting ? (setting.kind === 'none' ? null : setting.kind) : (info?.detected?.kind ?? null)
  const host = setting && setting.kind !== 'none' ? setting.host : (info?.detected?.host ?? info?.remote?.host)
  const check = useCodeHostCheck(host ?? '', kind === 'gitlab')

  if (query.isError) return null
  if (!info) {
    return (
      <FormRow slot="code-host-row" label="Code host">
        <LoadingState label="Loading code host…"><Skeleton className="my-1 h-3.5 w-44" /></LoadingState>
      </FormRow>
    )
  }
  const problem = kind === 'gitlab' ? problemOf(check.data) : null
  const Icon = kind ? FORGE_ICONS[kind] : null
  const canChange = editable && (info.remote !== null || setting !== null)
  return (
    <>
      <FormRow
        id="code-host"
        slot="code-host-row"
        label="Code host"
        description={
          <>
            <span className="block break-words">
              {!info.remote ? 'This project has no git remote.'
                : kind ? `${info.remote.path} on ${host}`
                : info.question === 'checking' ? `Checking ${info.remote.host}…`
                : setting || info.detectedNone ? 'Commits, diffs and pushing still work.'
                : `cezar can’t tell what runs on ${info.remote.host}.`}
            </span>
            {problem ? (
              <span data-slot="code-host-problem" className="mt-0.5 flex items-center gap-1.5 text-foreground">
                <StatusDot tone="pending" /> {problem.text}
              </span>
            ) : null}
          </>
        }
      >
        {kind && Icon ? (
          <span className="flex items-center gap-1.5 text-ui text-foreground">
            <Icon className="size-4 shrink-0" />
            <span data-slot="code-host-value">
              {nameOf(kind)}
              <span className="text-muted-foreground"> · {setting ? 'set by you' : VIA[info.detected!.via]}</span>
            </span>
            {kind === 'gitlab' ? <PreviewTag /> : null}
          </span>
        ) : (
          <span data-slot="code-host-value" className="text-ui text-muted-foreground">
            {setting ? 'None · set by you' : info.detectedNone ? 'None · from your choice for this server' : 'Not set'}
          </span>
        )}
        {canChange ? (
          <Button type="button" variant="outline" size="sm" data-action="code-host-change" onClick={() => setOpen(true)}>
            {problem ? 'Fix' : kind || setting || info.detectedNone ? 'Change' : 'Choose'}
          </Button>
        ) : null}
      </FormRow>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Code host for {project.name}</DialogTitle>
            <DialogDescription>Where this project’s issues and code reviews live.</DialogDescription>
          </DialogHeader>
          <CodeHostForm project={project} info={info} current={kind} host={host} onClose={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  )
}

function PreviewTag() {
  return (
    <span data-slot="preview-tag" className="rounded-full border border-border px-1.5 text-micro font-medium text-muted-foreground">
      Preview
    </span>
  )
}

interface Option { value: Choice; label: string; detail: string }

/** GitHub on its own server is offered only when the remote is on one: it is the case detection can miss. */
function optionsFor(info: CodeHostResponse): Option[] {
  const remote = info.remote?.host
  const options: Option[] = [
    ...(remote === GITHUB ? [{ value: 'github' as const, label: 'GitHub', detail: GITHUB }] : []),
    { value: 'gitlab', label: 'GitLab', detail: 'gitlab.com or your own server' },
    ...(remote && remote !== GITHUB && remote !== GITLAB
      ? [{ value: 'github' as const, label: 'GitHub Enterprise', detail: 'Your own GitHub server' }] : []),
    ...(remote !== GITHUB ? [{ value: 'none' as const, label: 'None', detail: 'Commits, diffs and pushing still work' }] : []),
  ]
  const { detected } = info
  return options.map((option) => (option.value === detected?.kind ? { ...option, detail: VIA_LONG[detected.via] } : option))
}

function CodeHostForm({ project, info, current, host: currentHost, onClose }: {
  project: ProjectListEntry
  info: CodeHostResponse
  current: ForgeKind | null
  host: string | undefined
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const update = useUpdateProject()
  const saved: Choice | '' = current ?? (info.setting || info.detectedNone ? 'none' : '')
  const remoteHost = info.remote?.host ?? GITLAB
  const [pick, setPick] = useState<Choice | ''>(saved)
  const [editedAddress, setAddress] = useState<string>()
  const initialAddress = current === 'gitlab' || info.setting ? (currentHost ?? remoteHost) : remoteHost === GITHUB ? GITLAB : remoteHost
  const address = editedAddress ?? (pick === 'github' ? initialAddress.replace(/:\d+$/, '') : initialAddress)
  const onGithubCom = pick === 'github' && remoteHost === GITHUB
  const authority = forgeHostOf(address)
  const host = onGithubCom ? GITHUB : pick === 'github' ? authority.replace(/:\d+$/, '') : authority
  const needsAddress = pick === 'gitlab' || (pick === 'github' && !onGithubCom)
  const dirty = pick !== saved || (needsAddress && host !== currentHost)
  const valid = pick === 'none' || (pick !== '' && isHost(host))
  const save = () => {
    if (pick === '' || !valid) return
    const forge: ForgeSetting = pick === 'none' ? { kind: 'none' } : { kind: pick, host }
    update.mutate({ id: project.id, forge }, {
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.codeHost() })
        void queryClient.invalidateQueries({ queryKey: queryKeys.health })
        void queryClient.invalidateQueries({ queryKey: queryKeys.githubAll() })
        toast(pick === 'none' ? `${project.name} has no code host` : `${project.name} uses ${nameOf(pick)}`)
        onClose()
      },
      onError: (error) => toast(error.message, { tone: 'danger' }),
    })
  }
  return (
    <>
      <div role="radiogroup" aria-label="Code host" className="grid gap-2">
        {optionsFor(info).map((option) => {
          const Icon = option.value === 'none' ? null : FORGE_ICONS[option.value]
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={pick === option.value}
              data-value={option.value}
              onClick={() => setPick(option.value)}
              className={cn(
                'flex items-start gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-left text-ui outline-none focus-visible:border-ring',
                pick === option.value && 'border-ring ring-[3px] ring-ring/25',
              )}
            >
              <span className="flex h-5 w-4 items-center justify-center text-foreground">
                {Icon ? <Icon className="size-4" /> : <span className="size-3 rounded-full border border-dashed border-muted-foreground" />}
              </span>
              <span className="min-w-0">
                <span className="flex items-center gap-2 font-medium">
                  {option.label}
                  {option.value === 'gitlab' ? <PreviewTag /> : null}
                </span>
                <span className="block text-meta text-muted-foreground">{option.detail}</span>
              </span>
            </button>
          )
        })}
      </div>
      {needsAddress ? (
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5 text-ui font-medium">
            {pick === 'gitlab' ? 'GitLab address' : 'GitHub address'}
            <Input
              value={address}
              spellCheck={false}
              autoCapitalize="none"
              placeholder={pick === 'gitlab' ? GITLAB : 'github.example.com'}
              aria-invalid={(address !== '' && !isHost(host)) || undefined}
              onChange={(event) => setAddress(event.target.value)}
              onBlur={() => host && setAddress(host)}
              className="h-9 text-base md:text-sm"
            />
          </label>
          <AddressCheck host={host} kind={pick === 'gitlab' ? 'gitlab' : 'github'} empty={address === ''} path={info.remote?.path} />
          {pick === 'gitlab' ? (
            <>
              <p className="text-meta text-muted-foreground">
                Browse issues and merge requests in cezar. Open GitLab to merge or comment.
              </p>
              <HowCezarSignsIn />
            </>
          ) : null}
        </div>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>{dirty ? 'Cancel' : 'Close'}</Button>
        {dirty ? (
          <Button type="button" variant="contrast" data-action="code-host-save" disabled={!valid || update.isPending} onClick={save}>
            {pick === 'none' || pick === '' ? 'Use none' : `Use ${nameOf(pick)}`}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  )
}

/** Waits for the typing to stop: each server is asked once, not once per key. */
function AddressCheck({ host, kind, empty, path }: { host: string; kind: ForgeKind; empty: boolean; path: string | undefined }) {
  const [settled, setSettled] = useState(host)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(host), ADDRESS_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [host])
  if (empty) return null
  if (!isHost(settled)) {
    return (
      <p role="alert" className="text-meta text-danger">
        Enter just the server, like {kind === 'gitlab' ? 'gitlab.example.com' : 'github.example.com'}.
      </p>
    )
  }
  return kind === 'gitlab' ? <SignInCheck key={settled} host={settled} path={path} /> : null
}

function useCodeHostCheck(host: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.codeHostCheck(host),
    queryFn: ({ signal }) => checkCodeHost({ host }, { signal }),
    enabled: enabled && isHost(host),
    staleTime: 60_000,
    retry: false,
  })
}

function SignInCheck({ host, path }: { host: string; path: string | undefined }) {
  const queryClient = useQueryClient()
  const check = useCodeHostCheck(host, true)
  const again = useMutation({
    mutationFn: () => checkCodeHost({ host, refresh: true }),
    onSuccess: (data) => queryClient.setQueryData<CodeHostCheck>(queryKeys.codeHostCheck(host), data),
  })
  const localHandoff = useHealth().data?.capabilities.localHandoff === true
  const failure = again.error ?? check.error
  if (check.isPending || again.isPending) {
    return (
      <p data-slot="code-host-check" data-state="busy" className="flex items-center gap-2 text-ui text-muted-foreground">
        <StatusDot tone="neutral" /> Checking {host}…
      </p>
    )
  }
  const result = check.data
  if (result?.ok && !failure) {
    return (
      <div data-slot="code-host-check" data-state="ok" className="flex items-start gap-2 text-ui">
        <span className="flex h-5 items-center"><StatusDot tone="success" /></span>
        <p className="min-w-0">
          <span className="text-foreground">{result.text}</span>
          {path ? <span className="block text-meta break-words text-muted-foreground">{path}</span> : null}
        </p>
      </div>
    )
  }
  const problem = failure ? null : problemOf(result)
  // A refused environment token has no command: signing in would not replace it.
  if (problem?.code === 'signed-out' && problem.command && localHandoff) {
    return (
      <div data-slot="code-host-check" data-state={problem.code} className="flex flex-col gap-2 text-ui">
        <p className="flex items-start gap-2">
          <span className="flex h-5 items-center"><StatusDot tone="pending" /></span>
          <span className="min-w-0 break-words text-foreground">{problem.text}</span>
        </p>
        <GitlabSignIn
          host={host}
          onAgain={() => again.mutate()}
          onDone={() => {
            again.mutate()
            void queryClient.invalidateQueries({ queryKey: queryKeys.health })
            void queryClient.invalidateQueries({ queryKey: queryKeys.githubAll() })
          }}
        />
      </div>
    )
  }
  return (
    <div data-slot="code-host-check" data-state={problem?.code ?? 'error'} className="flex flex-col gap-2 text-ui">
      <div className="flex items-start gap-2">
        <span className="flex h-5 items-center"><StatusDot tone="pending" /></span>
        <p className="min-w-0 break-words">
          <span className="text-foreground">{problem?.text ?? 'Couldn’t check the sign-in'}</span>
          <span className="block text-meta text-muted-foreground">{problem?.help ?? failure?.message}</span>
        </p>
      </div>
      {problem?.command ? <Command command={problem.command} /> : null}
      <div>
        <Button type="button" variant="outline" size="sm" data-action="code-host-check" onClick={() => again.mutate()}>
          <RefreshCwIcon aria-hidden="true" className="size-3.5" /> Check again
        </Button>
      </div>
    </div>
  )
}

function Command({ command }: { command: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  const Icon = copied ? CheckIcon : CopyIcon
  return (
    <div className="flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-background py-1 pr-1 pl-2">
      <code data-slot="code-host-command" className="min-w-0 flex-1 overflow-auto font-mono text-xs whitespace-nowrap">{command}</code>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => void writeClipboard(command).then(() => setCopied(true)).catch(() => toast(command))}
      >
        <Icon aria-hidden="true" className="size-3.5" /> {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  )
}

function HowCezarSignsIn() {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex items-center gap-1 text-meta text-muted-foreground hover:text-foreground">
        <ChevronRightIcon aria-hidden="true" className="size-3.5 transition-transform group-data-[state=open]:rotate-90" /> How cezar signs in
      </CollapsibleTrigger>
      <CollapsibleContent>
        <p className="pt-1.5 pl-[18px] text-meta text-muted-foreground">
          Sign in with <code>glab</code> on this computer, or set <code>GITLAB_HOST</code> alongside <code>GITLAB_TOKEN</code> for your own server.
          cezar keeps your Code host choice in <code>~/.cezar/config.json</code>. Credentials stay with <code>glab</code> or in the host environment.
        </p>
      </CollapsibleContent>
    </Collapsible>
  )
}
