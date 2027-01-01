import { goalSettingsPath, workspaceSettingsPath } from './paths'

/** Where a setting lives; shown beside the row so "Merges" in a workspace and in a goal differ. */
export type SettingScope = 'workspace' | 'goal' | 'global'

export interface SettingEntry {
  id: string
  title: string
  scope: SettingScope
  /** Words people type for it that its title does not contain. */
  synonyms: string[]
  /** Screen the row opens; carries the section anchor where the page has one. */
  href: string
}

interface Template {
  id: string
  title: string
  synonyms: string[]
  anchor: string
}

// Anchors are the section ids of workspace-settings-page.tsx and goal-settings-page.tsx.
const WORKSPACE: Template[] = [
  { id: 'merges', title: 'Merges', anchor: 'merges', synonyms: ['merge', 'automatic merge', 'auto merge', 'auto-merge', 'merge automatically', 'approval', 'approve', 'ask first', 'pull request', 'pr'] },
  { id: 'autonomy', title: 'How much it does alone', anchor: 'rules', synonyms: ['autonomy', 'autonomous', 'wait for checks', 'checks', 'ci', 'rules', 'approval', 'ask before', 'permissions'] },
  { id: 'notify', title: 'Notifications', anchor: 'notify', synonyms: ['notify', 'notification', 'alerts', 'push', 'questions'] },
  { id: 'agent', title: 'Agent and accounts', anchor: 'agent', synonyms: ['agent', 'model', 'account', 'claude', 'codex', 'backend'] },
  { id: 'projects', title: 'Projects', anchor: 'projects', synonyms: ['repos', 'repositories', 'folders'] },
  { id: 'memory', title: 'Shared memory', anchor: 'memory', synonyms: ['memory', 'notes', 'instructions'] },
  { id: 'pause', title: 'Pause or delete', anchor: 'pause', synonyms: ['pause', 'delete', 'remove', 'archive'] },
]

const GOAL: Template[] = [
  { id: 'merges', title: 'Merges', anchor: 'merges', synonyms: ['merge', 'automatic merge', 'auto merge', 'auto-merge', 'approval', 'approve', 'inherit', 'override'] },
  { id: 'autonomy', title: 'Does alone', anchor: 'rules', synonyms: ['autonomy', 'autonomous', 'wait for checks', 'checks', 'approval', 'rules'] },
  { id: 'notify', title: 'Notify me', anchor: 'notify', synonyms: ['notify', 'notification', 'alerts', 'questions'] },
  { id: 'memory', title: 'Memory', anchor: 'memory', synonyms: ['memory', 'rules', 'notes'] },
]

/** Global rows reuse the `/settings/global/<id>` screens (routes/settings/registry.tsx). */
const GLOBAL: Array<{ id: string; title: string; synonyms: string[] }> = [
  { id: 'notifications', title: 'Notifications', synonyms: ['notify', 'alerts', 'push', 'sound', 'questions', 'approval'] },
  { id: 'behaviour', title: 'Behaviour', synonyms: ['checks', 'wait for checks', 'merge', 'automatic merge', 'autonomy', 'timeout', 'stalled', 'worktrees', 'disk', 'parallel'] },
  { id: 'agents', title: 'Agents and accounts', synonyms: ['agent', 'account', 'login', 'sign in', 'claude', 'codex', 'model', 'limits'] },
  { id: 'appearance', title: 'Appearance', synonyms: ['theme', 'dark', 'light', 'colour', 'color', 'font'] },
  { id: 'view', title: 'View', synonyms: ['classic', 'new view', 'layout'] },
  { id: 'keyboard', title: 'Keyboard', synonyms: ['shortcuts', 'keys', 'hotkeys'] },
  { id: 'data-privacy', title: 'Data and privacy', synonyms: ['telemetry', 'privacy', 'analytics', 'data'] },
  { id: 'phones', title: 'Connect a phone', synonyms: ['phone', 'pairing', 'qr', 'relay', 'mobile'] },
  { id: 'projects', title: 'Projects', synonyms: ['repos', 'repositories', 'folders'] },
  { id: 'task-tags', title: 'Task tags', synonyms: ['tags', 'labels'] },
  { id: 'scripts', title: 'Scripts', synonyms: ['script', 'commands'] },
]

export interface SettingsIndexScope {
  workspaces: ReadonlyArray<{ id: string; name: string }>
  /** The goal on screen, if any: its own overrides become findable. */
  goal?: { workspaceId: string; id: string; title: string } | undefined
}

/** One row per setting, built from navigation targets that already exist; nothing is fetched. */
export function buildSettingsIndex({ workspaces, goal }: SettingsIndexScope): SettingEntry[] {
  const rows: SettingEntry[] = []
  for (const workspace of workspaces) {
    for (const t of WORKSPACE) {
      rows.push({ id: `workspace:${workspace.id}:${t.id}`, title: t.title, scope: 'workspace', synonyms: [workspace.name, ...t.synonyms], href: `${workspaceSettingsPath(workspace.id)}#${t.anchor}` })
    }
  }
  if (goal) {
    for (const t of GOAL) {
      rows.push({ id: `goal:${goal.id}:${t.id}`, title: t.title, scope: 'goal', synonyms: [goal.title, ...t.synonyms], href: `${goalSettingsPath(goal.workspaceId, goal.id)}#${t.anchor}` })
    }
  }
  for (const g of GLOBAL) {
    rows.push({ id: `global:${g.id}`, title: g.title, scope: 'global', synonyms: g.synonyms, href: `/settings/global/${g.id}` })
  }
  return rows
}

export function scopeLabel(entry: SettingEntry, workspaces: ReadonlyArray<{ id: string; name: string }>, goalTitle?: string): string {
  if (entry.scope === 'global') return 'Global'
  if (entry.scope === 'goal') return `Goal${goalTitle ? ` · ${goalTitle}` : ''}`
  const name = workspaces.find((w) => entry.id.startsWith(`workspace:${w.id}:`))?.name
  return `Workspace${name ? ` · ${name}` : ''}`
}
