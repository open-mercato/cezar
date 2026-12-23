import type { CodeHostCheck, CodeHostResponse, ForgeSetting, HealthResponse, ProjectListEntry, ProjectsResponse } from '@open-mercato/cezar-api-client'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'

import { queryKeys, workspaceQueryKeys } from '@/api/queries'

import { defineScenarios } from '../../../design/types'
import { ProjectGeneral } from './project-general'

// Synthetic project and servers only.
const PROJECT = 'widget'

const github: CodeHostResponse = {
  remote: { host: 'github.com', path: 'acme/widget' },
  detected: { kind: 'github', host: 'github.com', via: 'remote' },
  setting: null,
}
const unknown: CodeHostResponse = { remote: { host: 'git.example.com', path: 'acme/platform/widget' }, detected: null, setting: null }
const gitlab: CodeHostResponse = { ...unknown, setting: { kind: 'gitlab', host: 'git.example.com' } }

const signedIn: CodeHostCheck = { ok: true, text: 'Signed in as sam' }
const missing: CodeHostCheck = {
  ok: false, code: 'missing', text: 'glab isn’t installed',
  help: 'cezar reads GitLab through glab, GitLab’s own command line tool.', command: 'brew install glab',
}
const signedOut: CodeHostCheck = {
  ok: false, code: 'signed-out', text: 'Not signed in to git.example.com',
  help: 'Run this on the computer running cezar.', command: 'glab auth login --hostname git.example.com',
}

interface Host { info: CodeHostResponse; check: CodeHostCheck }
const HOST_KEY = ['design', 'code-host']

const entryOf = ({ detected, setting }: CodeHostResponse): ProjectListEntry => {
  const kind = setting ? (setting.kind === 'none' ? undefined : setting.kind) : detected?.kind
  return {
    id: PROJECT, name: 'widget', root: '/work/widget', addedAt: '2026-11-03T09:00:00Z', lastOpenedAt: '2026-12-20T09:00:00Z',
    source: 'local', status: 'ok', branch: 'main', tags: ['storefront'], ...(kind ? { forge: kind } : {}),
  }
}

/** The canvas mounts one MemoryRouter at `/`; the page reads its project from the URL. */
function General({ info = github, check = signedIn, dialog = false, login = false }: Partial<Host> & { dialog?: boolean; login?: boolean }) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const [ready, setReady] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    client.setQueryData<Host>(HOST_KEY, { info, check })
    client.setQueryData(queryKeys.health, {
      bootProject: 'home', repoRoot: '/work/home', repo: { root: '/work/home', branch: 'main' },
      capabilities: { localHandoff: true, terminal: false, followups: false, singleProject: false, webhooks: false },
    } as unknown as HealthResponse)
    client.setQueryData<ProjectsResponse>(workspaceQueryKeys.projects, { projects: [entryOf(info)], bootProject: 'home', projectsDir: '/work' })
    client.setQueryData(workspaceQueryKeys.config, { resources: { maxParallel: 4 } })
    void navigate(`/p/${PROJECT}/settings`, { replace: true })
    setReady(true)
  }, [check, client, info, navigate])
  useEffect(() => {
    if (!ready || !dialog) return
    const timer = setInterval(() => {
      const button = root.current?.querySelector<HTMLButtonElement>('[data-action="code-host-change"]')
      if (!button) return
      clearInterval(timer)
      button.click()
    }, 20)
    return () => clearInterval(timer)
  }, [ready, dialog])
  useEffect(() => {
    if (!ready || !login) return
    const timer = setInterval(() => {
      const button = document.querySelector<HTMLButtonElement>('[data-action="gitlab-sign-in"]')
      if (!button) return
      clearInterval(timer)
      button.click()
    }, 20)
    return () => clearInterval(timer)
  }, [ready, login])
  return <div ref={root}>{ready ? <ProjectGeneral capabilities={{ singleProject: false }} /> : null}</div>
}

export default defineScenarios({
  component: 'ProjectGeneral',
  tags: ['form', 'card', 'dialog'],
  scenarios: [
    { id: 'github', label: 'GitHub project', group: 'GitHub', render: () => <General /> },
    { id: 'github-dialog', label: 'Change opens the dialog', group: 'GitHub', render: () => <General dialog /> },
    { id: 'gitlab', label: 'Signed in', group: 'GitLab', render: () => <General info={gitlab} /> },
    { id: 'gitlab-detected', label: 'Detected from the server', group: 'GitLab', render: () => <General info={{ ...unknown, detected: { kind: 'gitlab', host: 'git.example.com', via: 'server' } }} /> },
    { id: 'gitlab-dialog', label: 'Signed in, dialog', group: 'GitLab', render: () => <General info={gitlab} dialog /> },
    { id: 'gitlab-missing', label: 'glab missing', group: 'GitLab needs a fix', render: () => <General info={gitlab} check={missing} /> },
    { id: 'gitlab-missing-dialog', label: 'glab missing, dialog', group: 'GitLab needs a fix', render: () => <General info={gitlab} check={missing} dialog /> },
    { id: 'gitlab-signed-out', label: 'Signed out, dialog', group: 'GitLab needs a fix', render: () => <General info={gitlab} check={signedOut} dialog /> },
    { id: 'gitlab-login', label: 'Sign in with a device code', group: 'GitLab needs a fix', render: () => <General info={gitlab} check={signedOut} dialog login /> },
    { id: 'unknown', label: 'Unknown server', group: 'No code host', render: () => <General info={unknown} /> },
    { id: 'unknown-dialog', label: 'Unknown server, dialog', group: 'No code host', render: () => <General info={unknown} check={signedOut} dialog /> },
    { id: 'none', label: 'None, set by you', group: 'No code host', render: () => <General info={{ ...unknown, setting: { kind: 'none' } }} /> },
  ],
  api: ({ method, path, body }, { queryClient }) => {
    const host = queryClient.getQueryData<Host>(HOST_KEY) ?? { info: github, check: signedIn }
    if (path === '/open-targets') return { targets: [] }
    if (path === '/code-host/detect') return host.info
    if (path === '/code-host/check') return host.check
    if (path === '/code-host/login') return { status: 'pending', host: 'git.example.com', code: 'DEMO1234', url: 'https://git.example.com/oauth/device' }
    if (method === 'PATCH' && path === `/projects/${PROJECT}`) {
      const forge = (body as { forge?: ForgeSetting | null }).forge ?? null
      const { detected } = host.info
      const same = forge !== null && forge.kind !== 'none' && forge.kind === detected?.kind && forge.host === detected.host
      const info = { ...host.info, setting: same ? null : forge }
      queryClient.setQueryData<Host>(HOST_KEY, { ...host, info })
      return { project: entryOf(info) }
    }
    return undefined
  },
})
