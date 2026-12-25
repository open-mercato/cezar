import type { GithubPrMergeStateResponse } from '@open-mercato/cezar-api-client'

export function reviewPeopleFixture(number: number, url: string): GithubPrMergeStateResponse {
  return {
    available: true,
    mergeState: {
      number, url, title: 'Update the widget guide', state: 'open', isDraft: false,
      headRef: 'widget-guide', baseRef: 'main', headSha: 'a'.repeat(40), mergeable: 'mergeable',
      reviewDecision: 'changes-requested', checks: [], checksTier: 'detailed', methods: ['squash'], defaultMethod: 'squash',
      eligibility: 'blocked', blockers: [], canMerge: false, canOverride: false,
    },
    people: {
      author: { login: 'the-widget-workshop-contributor' },
      reviewers: [
        { login: 'gadget-room-night-shift-reviewer', state: 'changes-requested' },
        { login: 'widget-team', team: true, state: 'waiting' },
        { login: 'teo-lin', state: 'commented' },
        ...['ola-k', 'sam-w', 'ada-b', 'kit-m'].map((login) => ({ login, state: 'approved' as const })),
      ],
      labels: [
        'feature', 'ui', 'goal chat', 'backport 1.4', 'needs docs', 'priority: high', 'size: L', 'area: widgets',
        'area: gadgets', 'a11y checked', 'design approved', 'needs a release note before the next cut', 'telemetry', 'phone', 'desktop', 'qa passed',
      ].map((name, index) => ({ name, color: ['4f9d69', '5b8def', 'c06bd6', 'd9a441'][index % 4]! })),
    },
  }
}
