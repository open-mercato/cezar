import type { AttachmentEntry, ProjectListEntry, ProviderId, SayTarget } from '@open-mercato/cezar-api-client'

import { ApiError } from '@/api/client'
import { createGoal, sendGoalMessage } from '@/api/goals'
import { createManager, sendManagerMessage } from '@/api/managers'

import { workspaceNameFor } from './onboarding/goal-step'
import { goalPath, workspaceChatPath } from './paths'
import { tidyTitle } from './say-route'

/** The Options row: empty means the workspace's own default (item-7d3375: reset on every open). */
export interface SayOptions {
  runner: ProviderId | ''
  model: string
  workflow: string
}

export const NO_SAY_OPTIONS: SayOptions = { runner: '', model: '', workflow: '' }

export interface SayReceipt {
  text: string
  to: string
  workspaceId: string
  goalId?: string | undefined
}

/** The workspace is paused and an older server refused the message (current servers hold it with `hold`). */
export class SayPausedError extends Error {
  constructor(readonly workspaceName: string) {
    super(`${workspaceName} is paused, so it did not take this yet.`)
  }
}

/**
 * A message to an existing workspace carries its options as one plain line: the send routes take no
 * runner, model or workflow, and only tasks and new goals the workspace starts use them.
 */
export function withSayOptions(text: string, options: SayOptions, runnerLabel?: string): string {
  const parts = [
    options.runner ? `runner ${runnerLabel ?? options.runner}` : '',
    options.model.trim() ? `model ${options.model.trim()}` : '',
    options.workflow ? `workflow ${options.workflow}` : '',
  ].filter(Boolean)
  return parts.length ? `${text}\n\n(For any task this starts: ${parts.join(', ')}.)` : text
}

function pausedRefusal(failure: unknown): boolean {
  return failure instanceof ApiError && failure.status === 409 && /inactive|paused/i.test(failure.message)
}

/** Sends to the chosen goal's chat or the workspace's chat, as their own pages do. */
export async function deliverSay(target: SayTarget, text: string, images: AttachmentEntry[]): Promise<SayReceipt> {
  try {
    // No `reactivate`: a paused workspace holds the message until Resume (user decision, item-7d3375).
    const hold = target.paused ? { hold: true as const } : {}
    if (target.goalId) {
      await sendGoalMessage(target.workspaceId, target.goalId, { text, ...(images.length ? { images } : {}), ...hold })
      return { text: `Added to “${target.goalTitle ?? 'the goal'}” in ${target.workspaceName}`, to: goalPath(target.workspaceId, target.goalId), workspaceId: target.workspaceId, goalId: target.goalId }
    }
    // The workspace chat's own send: work-like words come back as a goal proposal there.
    await sendManagerMessage(target.workspaceId, text, images, undefined, { propose: true, ...hold })
    return { text: `Sent to ${target.workspaceName}`, to: workspaceChatPath(target.workspaceId), workspaceId: target.workspaceId }
  } catch (failure) {
    if (pausedRefusal(failure)) throw new SayPausedError(target.workspaceName)
    throw failure
  }
}

/**
 * First run (no workspace yet): make one for the project cezar runs in, a goal from the text, and
 * send the text as the goal's first message, as onboarding's goal step does.
 */
export async function deliverFirstSay(
  text: string,
  images: AttachmentEntry[],
  projects: readonly ProjectListEntry[],
  bootProject: string | undefined,
  options: SayOptions,
): Promise<SayReceipt> {
  const usable = projects.filter((project) => project.status === 'ok' && !project.unregistered)
  const project = usable.find((entry) => entry.id === bootProject) ?? usable[0]
  if (!project) throw new Error('Add a project first: cezar has no repository to work in.')
  const manager = await createManager({
    name: workspaceNameFor([project]).name.slice(0, 80),
    instructions: '',
    projects: [project.id],
    projectAccess: { [project.id]: 'write' },
    autonomy: 'routine',
    notifyMode: 'decisions',
    // Workspaces in the new view wake on events only, never on the 15-minute check timer.
    cronMinutes: 0,
    ...(options.runner ? { runner: options.runner, taskRunner: options.runner } : {}),
    ...(options.model.trim() ? { model: options.model.trim() } : {}),
  })
  const said = text.trim() || images[0]?.name || 'Attached files'
  const { goal } = await createGoal(manager.id, {
    title: tidyTitle(said.split('\n', 1)[0] ?? said),
    kind: /^(keep|always|each|every)\b/i.test(said) ? 'ongoing' : 'once',
    projects: [project.id],
    ...(said.length > 120 || said.includes('\n') ? { purpose: said } : {}),
  })
  await sendGoalMessage(manager.id, goal.id, { text: withSayOptions(text.trim(), { ...options, runner: '', model: '' }), ...(images.length ? { images } : {}) })
  return { text: `New workspace ${manager.name} › ${goal.title}`, to: goalPath(manager.id, goal.id), workspaceId: manager.id, goalId: goal.id }
}
