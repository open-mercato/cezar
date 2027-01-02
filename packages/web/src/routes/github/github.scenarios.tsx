import type {
  ForgeKind, GithubCommentsData, GithubData, GithubItem, GithubPrChangesData, HealthResponse, ProjectsResponse, UiState,
} from '@open-mercato/cezar-api-client'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Route, Routes, useNavigate } from 'react-router'

import { queryKeys, workspaceQueryKeys } from '@/api/queries'

import { defineScenarios } from '../../../design/types'
import { GithubRoute } from './github'

// Synthetic project, people and servers only.
const PROJECT = 'widget'
const LIST_KEY = ['design', 'forge-list']
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString()

const WEB = {
  github: { pr: 'https://github.com/acme/widget/pull/', issue: 'https://github.com/acme/widget/issues/' },
  gitlab: { pr: 'https://gitlab.com/acme/shop/widget/-/merge_requests/', issue: 'https://gitlab.com/acme/shop/widget/-/issues/' },
} as const

const itemOf = (forge: ForgeKind, over: Pick<GithubItem, 'kind' | 'number' | 'title'> & Partial<GithubItem>): GithubItem => ({
  author: 'sam', createdAt: ago(over.number), labels: [], comments: 0, url: `${WEB[forge][over.kind]}${over.number}`,
  ...(over.kind === 'pr' ? { isDraft: false, additions: 48, deletions: 12, pushable: true, checks: null } : { assignees: [], linkedPrs: [] }),
  ...over,
})

const listOf = (forge: ForgeKind): GithubData => ({
  available: true,
  repo: forge === 'gitlab' ? 'acme/shop/widget' : 'acme/widget',
  syncedAt: ago(0),
  issues: [
    itemOf(forge, { kind: 'issue', number: 18, title: 'Cart total ignores the voucher', labels: ['bug'], comments: 2, assignees: ['robin'] }),
    itemOf(forge, { kind: 'issue', number: 15, title: 'Remember the last delivery address', labels: ['enhancement'] }),
  ],
  prs: [
    itemOf(forge, { kind: 'pr', number: 12, title: 'Apply vouchers before tax', labels: ['bug'], comments: 2 }),
    itemOf(forge, { kind: 'pr', number: 9, title: 'Split the checkout page', labels: ['draft'], isDraft: true, additions: 310, deletions: 96 }),
  ],
  labelColors: { bug: 'd73a4a', enhancement: '5cb85c' },
  issuesTotal: 2, prsTotal: 2, issuesNextCursor: null, prsNextCursor: null,
})

const thread = (forge: ForgeKind): GithubCommentsData => ({
  available: true,
  comments: [
    { id: 1, author: 'robin', createdAt: ago(5), body: 'Rounding looks right now.', kind: 'comment', url: `${WEB[forge].pr}12#note_1` },
    { id: 2, author: 'sam', createdAt: ago(3), body: 'Added a test for two vouchers.', kind: 'comment', url: `${WEB[forge].pr}12#note_2` },
  ],
  detail: { body: 'The voucher is taken off **before** tax, as on the receipt.', additions: 48, deletions: 12 },
})

const changes: GithubPrChangesData = {
  available: true, number: 12, headSha: '0123456789abcdef0123456789abcdef01234567', additions: 2, deletions: 1, truncated: true,
  reason: 'One or more patches exceeded the per-file limit.',
  files: [
    { path: 'src/cart/total.ts', status: 'modified', additions: 2, deletions: 1, patch: '@@ -1,3 +1,4 @@\n export function total(cart) {\n-  return tax(cart.sum)\n+  const sum = cart.sum - cart.voucher\n+  return tax(sum)\n }' },
    { path: 'src/cart/prices.json', status: 'modified', additions: 0, deletions: 0, patchUnavailableReason: 'too-large', truncated: true },
  ],
}

/** The canvas mounts one MemoryRouter at `/`; the page reads its project and item from the URL. */
function Page({ forge, path, list = listOf(forge) }: { forge: ForgeKind; path: string; list?: GithubData }) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const [ready, setReady] = useState(false)
  useEffect(() => {
    client.setQueryData<GithubData>(LIST_KEY, list)
    client.setQueryData(queryKeys.health, {
      bootProject: PROJECT, repoRoot: '/work/widget', repo: { root: '/work/widget', branch: 'main' },
      forge: { kind: forge, available: list.available, ...(list.reason ? { reason: list.reason } : {}) },
      capabilities: { localHandoff: true, terminal: false, followups: false, singleProject: false, webhooks: false, automations: true },
    } as unknown as HealthResponse)
    client.setQueryData<ProjectsResponse>(workspaceQueryKeys.projects, {
      projects: [{ id: PROJECT, name: 'widget', root: '/work/widget', addedAt: ago(900), lastOpenedAt: ago(1), source: 'local', status: 'ok', branch: 'main', forge }],
      bootProject: PROJECT, projectsDir: '/work',
    })
    client.setQueryData<UiState>(queryKeys.uiState, {})
    void navigate(`/p/${PROJECT}/github${path}`, { replace: true })
    setReady(true)
  }, [client, forge, list, navigate, path])
  if (!ready) return null
  return (
    <div className="h-[760px] overflow-auto bg-background">
      <Routes>
        <Route path="/p/:projectId/github" element={<GithubRoute view="issues" />} />
        <Route path="/p/:projectId/github/issues/:n" element={<GithubRoute view="issues" />} />
        <Route path="/p/:projectId/github/prs" element={<GithubRoute view="prs" />} />
        <Route path="/p/:projectId/github/prs/:n" element={<GithubRoute view="prs" />} />
        <Route path="/p/:projectId/github/prs/:n/changes" element={<GithubRoute view="prs" changes />} />
        <Route path="*" element={null} />
      </Routes>
    </div>
  )
}

const signedOut: GithubData = { available: false, reason: 'Not signed in to gitlab.com', issues: [], prs: [] }
const noGh: GithubData = { available: false, reason: 'gh CLI not found — install it and run `gh auth login`', issues: [], prs: [] }

const LISTS = {
  github: listOf('github'),
  gitlab: listOf('gitlab'),
}

export default defineScenarios({
  component: 'GithubRoute',
  tags: ['list', 'card', 'navigation', 'diff'],
  scenarios: [
    { id: 'github-issues', label: 'Queue issue fixes', group: 'GitHub', render: () => <Page forge="github" path="" list={LISTS.github} /> },
    { id: 'github-prs', label: 'Pull requests', group: 'GitHub', render: () => <Page forge="github" path="/prs" list={LISTS.github} /> },
    { id: 'github-pr', label: 'One pull request', group: 'GitHub', render: () => <Page forge="github" path="/prs/12" list={LISTS.github} /> },
    { id: 'gitlab-mrs', label: 'Merge requests', group: 'GitLab', render: () => <Page forge="gitlab" path="/prs" list={LISTS.gitlab} /> },
    { id: 'gitlab-mr', label: 'One merge request', group: 'GitLab', render: () => <Page forge="gitlab" path="/prs/12" list={LISTS.gitlab} /> },
    { id: 'gitlab-changes', label: 'Changes', group: 'GitLab', render: () => <Page forge="gitlab" path="/prs/12/changes" list={LISTS.gitlab} /> },
    { id: 'gitlab-issue', label: 'One issue', group: 'GitLab', render: () => <Page forge="gitlab" path="/issues/18" list={LISTS.gitlab} /> },
    { id: 'gitlab-signed-out', label: 'GitLab signed out', group: 'Unavailable', render: () => <Page forge="gitlab" path="/prs" list={signedOut} /> },
    { id: 'github-no-cli', label: 'gh missing', group: 'Unavailable', render: () => <Page forge="github" path="/prs" list={noGh} /> },
  ],
  api: ({ path }, { queryClient }) => {
    const forge = queryClient.getQueryData<HealthResponse>(queryKeys.health)?.forge?.kind ?? 'github'
    if (path === '/github') return queryClient.getQueryData<GithubData>(LIST_KEY)
    if (path.startsWith('/github/comments/')) return thread(forge)
    if (path === '/github/checks') return forge === 'gitlab' ? { available: false, reason: 'not yet' } : { available: true, checks: { 12: 'passing', 9: 'pending' } }
    if (path.endsWith('/changes')) return changes
    if (path === '/workflows') return { workflows: [] }
    if (path === '/skills') return forge === 'github' ? [{ name: 'om-auto-fix-issue', source: 'ai', description: 'Fix an issue' }] : []
    if (path === '/providers/status') return { providers: [{ provider: 'codex', status: 'connected', enabled: true }] }
    if (path === '/runs') return []
    return undefined
  },
})
