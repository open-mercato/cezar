import {
  githubPrMergeStateResponseSchema,
  type GithubItem,
  type GithubMergeInput,
  type GithubMergeResponse,
  type GithubPrMergeState,
  type GithubPrMergeStateResponse,
} from '@open-mercato/cezar-api-client'
import { type ReactNode, useEffect, useRef } from 'react'

import { queryKeys } from '@/api/queries'

import { defineScenarios, type DesignApiContext, type DesignApiRequest } from '../../../design/types'
import { GithubMergeBox } from './github'

const basePr: GithubItem = {
  kind: 'pr',
  number: 42,
  title: 'Add keyboard navigation to command list',
  author: 'alice',
  createdAt: '2026-12-01T10:00:00Z',
  labels: ['ui'],
  comments: 2,
  url: 'https://github.com/acme/widget/pull/42',
  isDraft: false,
}

const baseMergeState: GithubPrMergeState = {
  number: 42,
  title: basePr.title,
  url: basePr.url,
  state: 'open',
  isDraft: false,
  headRef: 'feat/keyboard-nav',
  baseRef: 'main',
  headSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
  mergeable: 'mergeable',
  reviewDecision: 'approved',
  checks: [
    { name: 'unit-tests', state: 'passing', required: true, url: 'https://github.com/acme/widget/actions/runs/101' },
    { name: 'typecheck', state: 'passing', required: true },
  ],
  checksTier: 'detailed',
  methods: ['squash', 'merge', 'rebase'],
  defaultMethod: 'squash',
  eligibility: 'ready',
  blockers: [],
  canMerge: true,
  canOverride: false,
}

const noop = () => {}

// Opens the merge-method menu once mounted, so the overlay scenario shows it without a click.
function OpenMethodMenuOnMount({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      const trigger = ref.current?.querySelector<HTMLButtonElement>('[data-slot="gh-merge-method"]')
      if (!trigger || trigger.getAttribute('data-state') === 'open') return
      trigger.dispatchEvent(new PointerEvent('pointerdown', { button: 0, ctrlKey: false, pointerType: 'mouse', bubbles: true, cancelable: true }))
    })
    return () => cancelAnimationFrame(raf)
  }, [])
  return <div ref={ref}>{children}</div>
}

const blockedMergeState: GithubPrMergeState = {
  ...baseMergeState,
  reviewDecision: 'changes-requested',
  eligibility: 'blocked',
  canMerge: false,
  checks: [
    { name: 'unit-tests', state: 'failing', required: true, url: 'https://github.com/acme/widget/actions/runs/102' },
    { name: 'lint', state: 'pending', required: false },
  ],
  blockers: [{ code: 'review', message: 'Changes requested by a reviewer must be addressed.' }],
}

const mergeKey = queryKeys.githubMergeState(basePr.number)

// What a refresh finds a moment later: pending checks finish, a queued pull request has merged.
function afterRefresh(current: GithubPrMergeStateResponse): GithubPrMergeStateResponse {
  if (!current.available) return current
  const state = current.mergeState
  if (state.state === 'open' && state.eligibility === 'queued') {
    return { available: true, mergeState: { ...state, state: 'merged', eligibility: 'terminal', canMerge: false, blockers: [] } }
  }
  return { available: true, mergeState: { ...state, checks: state.checks.map((check) => check.state === 'pending' ? { ...check, state: 'passing' } : check) } }
}

/** Refresh settles in ~1 s and Merge in ~1.2 s, then the box shows the merged pull request. */
async function mergeBoxApi({ method, path, query, body }: DesignApiRequest, { queryClient, wait }: DesignApiContext): Promise<unknown> {
  const current = queryClient.getQueryData<GithubPrMergeStateResponse>(mergeKey)
  // No seeded state: the loading scenario keeps loading.
  if (!current) return undefined
  if (method === 'GET' && path === `/github/prs/${basePr.number}/merge-state`) {
    const refresh = query.get('refresh') === '1'
    await wait(refresh ? 1000 : 300)
    return refresh ? afterRefresh(current) : queryClient.getQueryData(mergeKey)
  }
  if (method === 'POST' && path === `/github/prs/${basePr.number}/merge` && current.available) {
    await wait(1200)
    const input = body as GithubMergeInput
    // The refetch that follows the merge reads this.
    queryClient.setQueryData(mergeKey, {
      available: true,
      mergeState: { ...current.mergeState, state: 'merged', eligibility: 'terminal', canMerge: false, blockers: [] },
    })
    return { number: basePr.number, url: basePr.url, outcome: 'merged', merged: true, method: input.method } satisfies GithubMergeResponse
  }
  return undefined
}

// `data` is the seeded merge-state response; `null` leaves the query pending (the loading state).
export default defineScenarios<GithubPrMergeStateResponse | null>({
  component: 'GithubMergeBox',
  tags: ['card', 'button', 'status'],
  widths: [375, 768, 1280],
  themes: ['dark', 'light'],
  api: mergeBoxApi,
  controls: {
    schema: githubPrMergeStateResponseSchema.nullable(),
    seed: (queryClient, data) => {
      if (data) queryClient.setQueryData(mergeKey, data)
    },
    render: () => <GithubMergeBox item={basePr} retainSelection={noop} />,
  },
  scenarios: [
    {
      id: 'ready',
      label: 'Ready to merge',
      group: 'Ready',
      data: {
        available: true,
        mergeState: baseMergeState,
      },
    },
    {
      id: 'blocked',
      label: 'Blocked (changes requested + failing CI)',
      group: 'Blocked',
      data: { available: true, mergeState: blockedMergeState },
    },
    {
      id: 'blocked-method-menu-open',
      label: 'Blocked · merge method menu open',
      group: 'Blocked',
      data: { available: true, mergeState: blockedMergeState },
      wrap: (children) => <OpenMethodMenuOnMount>{children}</OpenMethodMenuOnMount>,
    },
    {
      id: 'conflicts',
      label: 'Conflicts must be resolved',
      group: 'Blocked',
      data: {
        available: true,
        mergeState: {
          ...baseMergeState,
          mergeable: 'conflicting',
          eligibility: 'blocked',
          canMerge: false,
          blockers: [{ code: 'conflicts', message: 'Rebase or merge main to resolve conflicts.' }],
        },
      },
    },
    {
      id: 'draft',
      label: 'Draft pull request',
      group: 'Blocked',
      data: {
        available: true,
        mergeState: {
          ...baseMergeState,
          isDraft: true,
          reviewDecision: 'review-required',
          eligibility: 'blocked',
          canMerge: false,
          blockers: [{ code: 'draft', message: 'Mark this pull request ready for review before merging.' }],
        },
      },
    },
    {
      id: 'queued',
      label: 'Queued to merge',
      group: 'Finished',
      data: {
        available: true,
        mergeState: {
          ...baseMergeState,
          eligibility: 'queued',
          canMerge: false,
        },
      },
    },
    {
      id: 'merged',
      label: 'Merged',
      group: 'Finished',
      data: {
        available: true,
        mergeState: {
          ...baseMergeState,
          state: 'merged',
          eligibility: 'terminal',
          canMerge: false,
        },
      },
    },
    {
      id: 'closed',
      label: 'Closed',
      group: 'Finished',
      data: {
        available: true,
        mergeState: {
          ...baseMergeState,
          state: 'closed',
          eligibility: 'terminal',
          canMerge: false,
        },
      },
    },
    {
      id: 'no-checks',
      label: 'No checks configured',
      group: 'Ready',
      data: {
        available: true,
        mergeState: {
          ...baseMergeState,
          checks: [],
          checksTier: 'detailed',
        },
      },
    },
    {
      id: 'no-methods',
      label: 'No merge methods allowed',
      group: 'Blocked',
      data: {
        available: true,
        mergeState: {
          ...baseMergeState,
          methods: [],
          defaultMethod: null,
          eligibility: 'blocked',
          canMerge: false,
          blockers: [{ code: 'methods', message: 'Repository settings disallow all merge methods.' }],
        },
      },
    },
    {
      id: 'degraded-aggregate',
      label: 'Degraded checks (aggregate tier)',
      group: 'Checks degraded',
      data: {
        available: true,
        mergeState: {
          ...baseMergeState,
          checks: [{ name: 'status rollup', state: 'passing', required: null }],
          checksTier: 'aggregate',
          checksReason: 'Fine-grained token lacks checks:read.',
        },
      },
    },
    {
      id: 'degraded-none',
      label: 'Degraded checks (no access)',
      group: 'Checks degraded',
      data: {
        available: true,
        mergeState: {
          ...baseMergeState,
          checks: [],
          checksTier: 'none',
          checksReason: 'Token cannot query status checks on this repository.',
          eligibility: 'unknown',
          canMerge: false,
          blockers: [{ code: 'checks-unknown', message: 'Required check status could not be verified.' }],
        },
      },
    },
    {
      id: 'unavailable',
      label: 'Merge status unavailable',
      group: 'Loading & errors',
      data: {
        available: false,
        reason: 'GitHub CLI is not authenticated for this repository.',
      },
    },
    {
      id: 'loading',
      label: 'Loading',
      group: 'Loading & errors',
      data: null,
    },
  ],
})
