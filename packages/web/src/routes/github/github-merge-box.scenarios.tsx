import {
  githubPrMergeStateResponseSchema,
  type GithubItem,
  type GithubPrMergeState,
  type GithubPrMergeStateResponse,
} from '@open-mercato/cezar-api-client'
import { type ReactNode, useEffect, useRef } from 'react'

import { queryKeys } from '@/api/queries'

import { defineScenarios } from '../../../design/types'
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

// `data` is the seeded merge-state response; `null` leaves the query pending (the loading state).
export default defineScenarios<GithubPrMergeStateResponse | null>({
  component: 'GithubMergeBox',
  widths: [375, 768, 1280],
  themes: ['dark', 'light'],
  controls: {
    schema: githubPrMergeStateResponseSchema.nullable(),
    seed: (queryClient, data) => {
      if (data) queryClient.setQueryData(queryKeys.githubMergeState(basePr.number), data)
    },
    render: () => <GithubMergeBox item={basePr} retainSelection={noop} />,
  },
  scenarios: [
    {
      id: 'loading',
      label: 'Loading',
      data: null,
    },
    {
      id: 'unavailable',
      label: 'Merge status unavailable',
      data: {
        available: false,
        reason: 'GitHub CLI is not authenticated for this repository.',
      },
    },
    {
      id: 'ready',
      label: 'Ready to merge',
      data: {
        available: true,
        mergeState: baseMergeState,
      },
    },
    {
      id: 'blocked',
      label: 'Blocked (changes requested + failing CI)',
      data: { available: true, mergeState: blockedMergeState },
    },
    {
      id: 'blocked-method-menu-open',
      label: 'Blocked · merge method menu open',
      data: { available: true, mergeState: blockedMergeState },
      wrap: (children) => <OpenMethodMenuOnMount>{children}</OpenMethodMenuOnMount>,
    },
    {
      id: 'conflicts',
      label: 'Conflicts must be resolved',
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
      id: 'degraded-aggregate',
      label: 'Degraded checks (aggregate tier)',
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
      id: 'no-checks',
      label: 'No checks configured',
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
  ],
})
