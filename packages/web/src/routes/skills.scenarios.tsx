import type { Skill } from '@open-mercato/cezar-api-client'

import { defineScenarios, type DesignApiRequest } from '../../design/types'
import { SkillsRoute } from './skills'

const VENDOR = 'open-mercato/skills'
const ADDED = 'https://github.com/acme/runbook-skills.git'

const team = (name: string, repo: string, description: string): Skill => ({
  name,
  description,
  body: `# ${name}\n\n${description}`,
  path: `${repo}@main:skills/${name}/SKILL.md`,
  source: 'team',
  team: { repo, ref: 'main', path: `skills/${name}/SKILL.md`, dir: true },
})

const local = (name: string, source: Skill['source'], description: string): Skill => ({
  name,
  description,
  body: `# ${name}\n\n${description}`,
  path: `.ai/skills/${name}/SKILL.md`,
  source,
})

const REVIEW = team('om-auto-review-pr', VENDOR, 'Review a pull request by number in an isolated worktree.')
const CONTEXT = team('om-ai-context-maintenance', VENDOR, 'Rotate old run folders into one verified archive.')
const RUNBOOK = team('release-runbook', ADDED, 'Walk through a release step by step, with checks and rollback notes.')

const HANDOVER = team('on-call-handover', ADDED, 'Summarise open incidents for the next person on call.')

const LOCAL = [
  local('changelog', 'ai', 'Write a changelog entry for the current branch.'),
  local('interview-me', 'global', 'Ask questions about a plan until it is clear.'),
  local('cezar-automations', 'builtin', 'Create and manage automations from a task.'),
]

let uiState = { importedSkills: [REVIEW.name], disabledSkills: [HANDOVER.name] }

function api({ method, path, body }: DesignApiRequest): unknown {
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

/** Selects a row the way a user does, so the detail pane shows that skill. */
function Selected({ name }: { name: string }) {
  return (
    <div
      ref={(node) => {
        if (!node) return
        const observer = new MutationObserver(() => {
          const row = node.querySelector<HTMLElement>(`[data-skill="${name}"]`)
          if (!row) return
          observer.disconnect()
          row.click()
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
    { id: 'added-repo', label: 'Skill from an added repository', render: () => <Selected name={RUNBOOK.name} /> },
  ],
})
