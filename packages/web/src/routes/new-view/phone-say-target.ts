import type { SayRouteResponse, SayTarget } from '@open-mercato/cezar-api-client'

import { goalPath, workspaceChatPath } from './paths'

/**
 * The phone composer's "Goes to" line (item-7d3375, prototype Variant A's route line). Pure, so the
 * desktop modal's own module can be folded into this one on integration.
 */
export interface PhoneSayLine {
  target: SayTarget | null
  /** The user chose it (tap, picker or @): typing no longer moves it, "Let cezar choose" resets. */
  pinned: boolean
  /** cezar is guessing: show "best guess" and the one alternative. */
  guess: boolean
  alternative: SayTarget | null
}

export function sayLine(route: SayRouteResponse | undefined, override: SayTarget | null): PhoneSayLine | null {
  if (override) return { target: override, pinned: true, guess: false, alternative: null }
  if (!route) return null
  const alternative = !route.sure && route.alternative && !sameTarget(route.alternative, route.target) ? route.alternative : null
  return { target: route.target, pinned: false, guess: !route.sure, alternative }
}

export function sameTarget(a: SayTarget | null | undefined, b: SayTarget | null | undefined): boolean {
  if (!a || !b) return a === b
  return a.workspaceId === b.workspaceId && (a.goalId ?? null) === (b.goalId ?? null)
}

/** "Workspace › Goal", or "Workspace › Workspace chat" when no goal fits. */
export function targetParts(target: SayTarget): { workspace: string; rest: string } {
  return { workspace: target.workspaceName, rest: target.goalTitle ?? 'Workspace chat' }
}

export function targetHref(target: SayTarget): string {
  return target.goalId ? goalPath(target.workspaceId, target.goalId) : workspaceChatPath(target.workspaceId)
}

const AT_TOKEN = /(^|\s)@([^\s@]*)$/

/** A trailing "@name" being typed opens the picker filtered by `name`; null when there is none. */
export function atQuery(text: string): string | null {
  const match = AT_TOKEN.exec(text)
  return match ? match[2] ?? '' : null
}

/** The text without the "@name" the picker just answered. */
export function stripAtQuery(text: string): string {
  return text.replace(AT_TOKEN, '$1')
}

export interface PickerWorkspace {
  id: string
  name: string
  paused: boolean
  closed: boolean
  goals: readonly { id: string; title: string; status: string }[]
}

export interface PickerGroup {
  workspace: PickerWorkspace
  entries: SayTarget[]
}

/** Every place a message can go, filtered by workspace or goal name; done goals are left out. */
export function pickerGroups(workspaces: readonly PickerWorkspace[], query: string): PickerGroup[] {
  const q = query.trim().toLowerCase()
  const groups: PickerGroup[] = []
  for (const workspace of workspaces) {
    const base = { workspaceId: workspace.id, workspaceName: workspace.name, paused: workspace.paused }
    const entries: SayTarget[] = [
      base,
      ...workspace.goals.filter((goal) => goal.status !== 'done').map((goal) => ({ ...base, goalId: goal.id, goalTitle: goal.title })),
    ]
    const nameHit = !q || workspace.name.toLowerCase().includes(q)
    const shown = nameHit ? entries : entries.filter((entry) => entry.goalTitle?.toLowerCase().includes(q))
    if (shown.length) groups.push({ workspace, entries: shown })
  }
  return groups
}
