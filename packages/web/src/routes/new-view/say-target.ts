import type { SayRouteResponse, SayTarget } from '@open-mercato/cezar-api-client'

import { goalPath, workspaceChatPath } from './paths'

/**
 * The Say something composer's "Goes to" line (item-7d3375, prototype Variant A), with no React and
 * no DOM: the desktop modal and the phone sheet share it. What cezar routed, what the user pinned,
 * and the picker.
 */

/** What the line shows. `pinned`: the user chose it, so more typing never moves it. */
export interface SayDestination {
  target: SayTarget | null
  pinned: boolean
  /** cezar is guessing: the line says so and offers `alternative`. */
  guess: boolean
  alternative: SayTarget | null
  /** Why cezar routed it there ("as a message · matches …"); empty when pinned or an older server. */
  reason: string
}

/** A pin wins; else the route's answer; null route (still asking, or nothing typed) shows nothing yet. */
export function sayDestination(routed: SayRouteResponse | null | undefined, pinned: SayTarget | null): SayDestination | null {
  if (pinned) return { target: pinned, pinned: true, guess: false, alternative: null, reason: '' }
  if (!routed) return null
  const alternative = !routed.sure && routed.alternative && !sameSayTarget(routed.alternative, routed.target) ? routed.alternative : null
  return { target: routed.target, pinned: false, guess: routed.target !== null && !routed.sure, alternative, reason: routed.reason ?? '' }
}

/** Where a sent message can be opened: the goal's chat, else the workspace chat. */
export function sayTargetHref(target: SayTarget): string {
  return target.goalId ? goalPath(target.workspaceId, target.goalId) : workspaceChatPath(target.workspaceId)
}

/** "Workspace › Goal". No goal: the workspace's own chat takes it. No workspace: the first one is made. */
export function sayTargetLabel(target: SayTarget | null): { workspace: string; rest: string } {
  if (!target) return { workspace: 'New workspace', rest: 'New goal' }
  return { workspace: target.workspaceName, rest: target.goalTitle ?? (target.goalId ? 'Goal' : 'Workspace chat') }
}

export function sameSayTarget(a: SayTarget | null, b: SayTarget | null): boolean {
  return a?.workspaceId === b?.workspaceId && (a?.goalId ?? null) === (b?.goalId ?? null)
}

const AT = /(^|\s)@([\w-]*)$/

/** The `@word` being typed right before the caret, or null. Opens the picker filtered by it. */
export function sayAtQuery(text: string, caret = text.length): string | null {
  return AT.exec(text.slice(0, caret))?.[2] ?? null
}

/** The text with the `@word` before the caret removed, once a destination is picked from it. */
export function stripSayAt(text: string, caret = text.length): { text: string; caret: number } {
  const head = text.slice(0, caret).replace(AT, '$1')
  return { text: head + text.slice(caret), caret: head.length }
}

export interface SayPickerWorkspace {
  id: string
  name: string
  paused: boolean
  closed: boolean
}

export interface SayPickerGoal {
  id: string
  title: string
}

export interface SayPickerEntry {
  target: SayTarget
  label: string
  hint: string
}

export interface SayPickerGroup {
  workspace: SayPickerWorkspace
  entries: SayPickerEntry[]
}

/**
 * Every place a message can go: each workspace's chat, then its open goals. Closed workspaces are
 * left out (they take no messages); paused ones stay pickable and say so. `query` matches either
 * the workspace's name or the entry's label.
 */
export function sayPickerGroups(
  workspaces: readonly SayPickerWorkspace[],
  goalsOf: (workspaceId: string) => readonly SayPickerGoal[],
  query = '',
): SayPickerGroup[] {
  const q = query.trim().toLowerCase()
  const out: SayPickerGroup[] = []
  for (const workspace of workspaces) {
    if (workspace.closed) continue
    const base = { workspaceId: workspace.id, workspaceName: workspace.name, paused: workspace.paused }
    const entries: SayPickerEntry[] = [
      { target: base, label: 'Workspace chat', hint: 'workspace decides' },
      ...goalsOf(workspace.id).map((goal) => ({ target: { ...base, goalId: goal.id, goalTitle: goal.title }, label: goal.title, hint: 'goal' })),
    ]
    const nameHit = workspace.name.toLowerCase().includes(q)
    const shown = entries.filter((entry) => !q || nameHit || entry.label.toLowerCase().includes(q))
    if (shown.length) out.push({ workspace, entries: shown })
  }
  return out
}

/** The picker's rows in order, for arrow-key moves. */
export function flatSayPicker(groups: readonly SayPickerGroup[]): SayPickerEntry[] {
  return groups.flatMap((group) => group.entries)
}
