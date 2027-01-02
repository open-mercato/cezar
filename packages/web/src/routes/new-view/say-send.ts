import type { AttachmentEntry, ManagerGoalProposalChoice, ManagerMessage, ProjectListEntry, ProviderId, SayTarget, SayTaskDefaults } from '@open-mercato/cezar-api-client'

import { ApiError } from '@/api/client'
import { createGoal, sendGoalMessage } from '@/api/goals'
import { createManager, sendManagerMessage } from '@/api/managers'

import { workspaceNameFor } from './onboarding/goal-step'
import { goalPath, goalTaskPath, newViewTaskPath, workspaceChatPath } from './paths'
import { tidyTitle } from './say-route'
import { randomUUID } from '../../lib/uuid'

/** The Options row: empty means the workspace's own default (item-7d3375: reset on every open). */
export interface SayOptions {
  runner: ProviderId | ''
  model: string
  workflow: string
}

export const NO_SAY_OPTIONS: SayOptions = { runner: '', model: '', workflow: '' }

/** What the composer's answer card shows after a send (workspace-home/DECISIONS.md Round 2). */
export interface SayReceipt {
  /** The request, quoted at the top of the card. */
  request: string
  /** "Added to <goal>", "New goal: …", "Started task: …", "Sent to <workspace>". */
  headline: string
  /** A goal title the headline ends with: its colour swatch goes before it. */
  goalTitle?: string | undefined
  /** The one explanation line. */
  text: string
  /** Where Open goes. */
  to: string
  workspaceId: string
  goalId?: string | undefined
  /** A task the send started: Move can file it under another goal of the workspace. */
  task?: { projectId: string; runId: string } | undefined
  /** A send to the workspace chat: the card follows that message until it says where it landed (item-a7bf0f). */
  follow?: { workspaceId: string; messageId: string } | undefined
}

/** A routed send that started a task or landed in another goal (the V1 brief's `showRouted`). */
export function routedSayReceipt(base: SayReceipt, routing: ManagerMessage | null | undefined): SayReceipt {
  if (routing?.kind !== 'assistant') return base
  const task = routing.sourceTasks?.[0]
  const goal = routing.routedGoal
  const goalId = goal?.goalId ?? base.goalId
  const workspaceId = goal?.workspaceId ?? base.workspaceId
  const goalTitle = goal && goal.goalId !== base.goalId ? /^Passed to “(.+?)”(?: in .*)?\.$/s.exec(routing.text)?.[1] : base.goalTitle
  if (task) {
    return {
      ...base,
      workspaceId,
      goalId,
      goalTitle,
      headline: goalId && goalTitle ? `Added to ${goalTitle}` : `Started task: ${tidyTitle(base.request.split('\n', 1)[0] ?? base.request)}`,
      to: goalId ? goalTaskPath(workspaceId, goalId, task.projectId, task.runId) : newViewTaskPath(task.projectId, task.runId),
      task,
    }
  }
  if (goal && goal.goalId !== base.goalId) {
    return { ...base, workspaceId, goalId, goalTitle, headline: goalTitle ? `Added to ${goalTitle}` : base.headline, to: goalPath(workspaceId, goal.goalId) }
  }
  return base
}

/** The workspace is paused and an older server refused the message (current servers hold it with `hold`). */
export class SayPausedError extends Error {
  constructor(readonly workspaceName: string) {
    super(`${workspaceName} is paused, so it did not take this yet.`)
  }
}

/** The Options as the send routes take them: a task the message's turn starts runs on them. Undefined when all default. */
export function sayTaskDefaults(options: SayOptions): SayTaskDefaults | undefined {
  const defaults: SayTaskDefaults = {
    ...(options.runner ? { runner: options.runner } : {}),
    ...(options.model.trim() ? { model: options.model.trim() } : {}),
    ...(options.workflow ? { workflow: options.workflow } : {}),
  }
  return Object.keys(defaults).length ? defaults : undefined
}

function pausedRefusal(failure: unknown): boolean {
  return failure instanceof ApiError && failure.status === 409 && /inactive|paused/i.test(failure.message)
}

/**
 * Sends to the chosen goal's chat or the workspace's chat, as their own pages do. The workspace chat
 * files the work at once (item-7fb3fc): `choice` is the user's pick when the modal had to ask.
 */
export async function deliverSay(target: SayTarget, text: string, images: AttachmentEntry[], options: SayOptions = NO_SAY_OPTIONS, choice?: ManagerGoalProposalChoice): Promise<SayReceipt> {
  try {
    // No `reactivate`: a paused workspace holds the message until Resume (user decision, item-7d3375).
    const hold = target.paused ? { hold: true as const } : {}
    const taskDefaults = sayTaskDefaults(options)
    const extra = { ...hold, ...(taskDefaults ? { taskDefaults } : {}) }
    const request = text || images[0]?.name || 'Attached files'
    if (target.goalId) {
      const goalTitle = target.goalTitle ?? 'the goal'
      const result = await sendGoalMessage(target.workspaceId, target.goalId, { text, ...(images.length ? { images } : {}), idempotencyKey: randomUUID(), ...extra })
      return routedSayReceipt({
        request, headline: `Added to ${goalTitle}`, goalTitle,
        text: `Sent to ${target.workspaceName} › ${goalTitle}`,
        to: goalPath(target.workspaceId, target.goalId), workspaceId: target.workspaceId, goalId: target.goalId,
      }, result?.routing)
    }
    // The workspace chat decides where the work goes and starts it; a paused one holds it for Resume.
    const result = await sendManagerMessage(target.workspaceId, text, images, undefined, { propose: true, ...(target.paused ? {} : { decide: { always: true, ...(choice ? { choice } : {}) } }), ...extra })
    return routedSayReceipt({
      request, headline: `Sent to ${target.workspaceName}`,
      text: 'It went to the workspace chat, which files it and starts the work.',
      to: workspaceChatPath(target.workspaceId), workspaceId: target.workspaceId,
      ...(result?.messageId ? { follow: { workspaceId: target.workspaceId, messageId: result.messageId } } : {}),
    }, result?.routing)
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
  const taskDefaults = sayTaskDefaults(options)
  await sendGoalMessage(manager.id, goal.id, { text: text.trim(), ...(images.length ? { images } : {}), ...(taskDefaults ? { taskDefaults } : {}) })
  return {
    request: said, headline: `New goal: ${goal.title}`, goalTitle: goal.title,
    text: `New workspace ${manager.name} › ${goal.title}`,
    to: goalPath(manager.id, goal.id), workspaceId: manager.id, goalId: goal.id,
  }
}
