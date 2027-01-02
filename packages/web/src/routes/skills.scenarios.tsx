import type { Skill, SkillRepo } from '@open-mercato/cezar-api-client'

import { defineScenarios, type DesignApiRequest } from '../../design/types'
import { SkillsRoute } from './skills'

const VENDOR = 'open-mercato/skills'
const ADDED = 'https://github.com/acme/runbook-skills.git'

const team = (name: string, repo: string, description: string, updatedAt: string, version?: string): Skill => ({
  name,
  description,
  ...(version ? { version } : {}),
  body: `# ${name}\n\n${description}`,
  path: `${repo}@main:skills/${name}/SKILL.md`,
  source: 'team',
  team: { repo, ref: 'main', path: `skills/${name}/SKILL.md`, dir: true, updatedAt },
})

const local = (name: string, source: Skill['source'], description: string): Skill => ({
  name,
  description,
  body: `# ${name}\n\n${description}`,
  path: `.ai/skills/${name}/SKILL.md`,
  source,
})

const REVIEW = team('om-auto-review-pr', VENDOR, 'Review a pull request by number in an isolated worktree.', '2026-12-21T09:14:00Z')
const CONTEXT = team('om-ai-context-maintenance', VENDOR, 'Rotate old run folders into one verified archive.', '2026-11-30T16:40:00Z')
const RUNBOOK = team('release-runbook', ADDED, 'Walk through a release step by step, with checks and rollback notes.', '2026-12-29T16:02:00Z', '1.4.0')

const HANDOVER = team('on-call-handover', ADDED, 'Summarise open incidents for the next person on call.', '2026-12-02T08:25:00Z')

const LOCAL = [
  local('changelog', 'ai', 'Write a changelog entry for the current branch.'),
  local('interview-me', 'global', 'Ask questions about a plan until it is clear.'),
  local('cezar-automations', 'builtin', 'Create and manage automations from a task.'),
]

let repos: SkillRepo[] = [
  { repo: ADDED, ref: 'main', added: true, commit: '4295d6d73ff1278e09fa9817f5bd0beedb606f7d', committedAt: '2026-12-29T16:02:00Z', refreshedAt: '2026-12-29T16:20:00Z' },
  { repo: VENDOR, ref: 'main', added: false, commit: 'c19344f0a5be0e1d6c1a2f3b4c5d6e7f8091a2b3', committedAt: '2026-12-27T20:34:00Z', refreshedAt: '2026-12-29T13:57:00Z' },
]
const UPDATED: SkillRepo = { ...repos[0]!, commit: '9b1c0de73ff1278e09fa9817f5bd0beedb606f7d', committedAt: '2026-12-29T17:31:00Z', refreshedAt: '2026-12-29T17:40:00Z' }
const FAILED: SkillRepo = { ...repos[1]!, error: 'Could not reach the git server. Check your network and try again.' }

let uiState = { importedSkills: [REVIEW.name], disabledSkills: [HANDOVER.name] }

function api({ method, path, body }: DesignApiRequest): unknown {
  if (path === '/skills/repos') return repos
  // The added repository moves to a new commit; the default one cannot be reached.
  if (path === '/skills/repos/refresh') {
    if ((body as { repo?: string }).repo === VENDOR) return FAILED
    repos = [UPDATED, ...repos.slice(1)]
    return UPDATED
  }
  if (path === '/skills') {
    return [
      ...LOCAL,
      ...[REVIEW, CONTEXT].filter((skill) => uiState.importedSkills.includes(skill.name)),
      ...[RUNBOOK, HANDOVER].filter((skill) => !uiState.disabledSkills.includes(skill.name)),
    ]
  }
  if (path === '/skills/importable') {
    return [REVIEW, CONTEXT, { ...RUNBOOK, added: true }, { ...HANDOVER, added: true }]
  }
  if (path === '/workflows') return { workflows: [], issues: [] }
  if (path === '/ui-state') {
    if (method === 'PUT') uiState = { ...uiState, ...(body as Partial<typeof uiState>) }
    return uiState
  }
  return undefined
}

/** Clicks a control the way a user does, once it is there. */
function Clicked({ selector }: { selector: string }) {
  return (
    <div
      ref={(node) => {
        if (!node) return
        const observer = new MutationObserver(() => {
          const target = node.querySelector<HTMLElement>(selector)
          if (!target) return
          observer.disconnect()
          target.click()
        })
        observer.observe(node, { childList: true, subtree: true })
        return () => observer.disconnect()
      }}
    >
      <SkillsRoute />
    </div>
  )
}

export default defineScenarios({
  component: 'SkillsRoute',
  tags: ['list', 'input', 'markdown'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api,
  scenarios: [
    { id: 'catalog', label: 'Catalog', render: () => <SkillsRoute /> },
    { id: 'added-repo', label: 'Skill from an added repository', render: () => <Clicked selector={`[data-skill="${RUNBOOK.name}"]`} /> },
    {
      id: 'refresh-failed',
      label: 'Refresh failed',
      render: () => <Clicked selector={`[data-repo="${VENDOR}"] [data-action="skill-repo-refresh"]`} />,
    },
  ],
})
