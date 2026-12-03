import { randomUUID } from 'node:crypto';
import { managerAccessOf, type AttachmentInput, type Manager, type ManagerCreateTaskInput, type ManagerCreateTaskResponse, type ManagerMessage, type ManagerTaskMessageInput, type ManagerTaskMessageResponse } from '@open-mercato/cezar-contract';

import type { ManagerRefusal } from './engine.ts';
import { canRouteToGoal, existingWorkInstruction, goalProjectMatches, goalTracks, resolveExistingWork, type WorkOwner, type WorkPr, type WorkRoutingChoice } from './existing-work.ts';
import { GOAL_TASK_REFS_MAX, type GoalsStore } from './goals-store.ts';
import { openAsk, type AssistantMessage } from './questions.ts';
import type { ManagerProjectSource } from './snapshot.ts';
import type { ManagerStore } from './store.ts';

export type WorkThread = { workspaceId: string; goalId?: string };
type RoutedWork = { message: ManagerMessage; routing: AssistantMessage };
type GoalDelivery = NonNullable<AssistantMessage['routedGoal']> & { goalTitle: string; workspaceName: string };
type WorkDelivery = (WorkOwner & { started?: true; unfiled?: true }) | GoalDelivery;

interface ExistingWorkChatDeps {
  store: ManagerStore;
  goalsStore: GoalsStore | undefined;
  sources: (manager: Manager) => Promise<ManagerProjectSource[]>;
  workPullRequest: ((root: string, number: number) => Promise<WorkPr | undefined>) | undefined;
  now: () => string;
  inactiveError: string;
  publish: (thread: WorkThread, message: ManagerMessage) => ManagerMessage;
  deliver: (id: string, input: ManagerTaskMessageInput, attachments: AttachmentInput[]) => Promise<ManagerTaskMessageResponse | ManagerRefusal>;
  deliverGoal: (thread: NonNullable<AssistantMessage['routedGoal']>, text: string, attachments: AttachmentInput[]) => ManagerMessage | ManagerRefusal;
  start: (id: string, input: ManagerCreateTaskInput, attachments: AttachmentInput[]) => Promise<ManagerCreateTaskResponse | ManagerRefusal>;
  readAttachments: (id: string, source: Extract<ManagerMessage, { kind: 'user' }>) => { images: AttachmentInput[]; missing: boolean };
}

/** Handles only user-authored instructions and answers to its own routing cards. */
export class ExistingWorkChat {
  private readonly answering = new Set<string>();

  constructor(private readonly deps: ExistingWorkChatDeps) {}

  isAnswering(id: string): boolean {
    return this.answering.has(id);
  }

  private workSeq({ workspaceId, goalId }: WorkThread): number {
    return goalId ? this.deps.goalsStore!.nextSeq(workspaceId, goalId) : this.deps.store.nextSeq(workspaceId);
  }

  private workUser(thread: WorkThread, text: string, attachments: AttachmentInput[]): ManagerMessage {
    const seq = this.workSeq(thread);
    const saved = attachments.map((attachment) => this.deps.store.saveAttachment(thread.workspaceId, attachment, seq).saved);
    return this.deps.publish(thread, { id: randomUUID(), seq, at: this.deps.now(), kind: 'user', text, ...(saved.length > 0 ? { attachments: saved } : {}) });
  }

  private workReply(thread: WorkThread, text: string, extra: Pick<AssistantMessage, 'ask' | 'workRouting' | 'sourceTasks' | 'routedGoal'> = {}): AssistantMessage {
    const reply: AssistantMessage = { id: randomUUID(), seq: this.workSeq(thread), at: this.deps.now(), kind: 'assistant', turn: 'chat', streaming: false, commands: [], text, ...extra };
    return this.deps.publish(thread, reply) as AssistantMessage;
  }

  private workMessage({ workspaceId, goalId }: WorkThread, messageId: string): ManagerMessage | undefined {
    return goalId ? this.deps.goalsStore?.message(workspaceId, goalId, messageId) : this.deps.store.message(workspaceId, messageId);
  }

  private async resolveWork(thread: WorkThread, text: string) {
    const instruction = existingWorkInstruction(text);
    const manager = this.deps.store.get(thread.workspaceId);
    const goals = this.deps.goalsStore;
    if (!instruction || !manager || !goals) return undefined;
    const ownGoal = thread.goalId ? goals.get(manager.id, thread.goalId) : undefined;
    const goalScopes = this.deps.store.list()
      .filter((workspace) => (instruction.goalAddress && !ownGoal) || workspace.id === manager.id || (!workspace.inactive && !workspace.closed))
      .flatMap((workspace) => goals.list(workspace.id).map((goal) => ({ manager: workspace, goal })));
    return resolveExistingWork(instruction, manager, ownGoal, () => this.deps.sources(manager), goalScopes,
      (source, number) => this.deps.workPullRequest?.(source.root, number) ?? Promise.resolve(undefined));
  }

  async route(thread: WorkThread, text: string, attachments: AttachmentInput[], askId?: string): Promise<RoutedWork | ManagerRefusal | undefined> {
    const trimmed = thread.goalId ? text : text.trim();
    if (askId !== undefined) {
      const card = this.workMessage(thread, askId);
      return card?.kind === 'assistant' && card.workRouting ? this.answer(thread, card, trimmed, attachments) : undefined;
    }
    const resolution = await this.resolveWork(thread, text);
    if (!resolution) return undefined;
    if (this.deps.store.get(thread.workspaceId)?.inactive) return { error: this.deps.inactiveError, status: 409 };
    if ('owner' in resolution) {
      const owner = await this.sendWork(thread, resolution.owner, trimmed, attachments);
      if ('error' in owner) return owner;
      const message = this.workUser(thread, trimmed, attachments);
      return { message, routing: this.recordWork(thread, owner, trimmed, attachments) };
    }
    const choices = resolution.choices?.slice(0, 9);
    const choice = choices?.[0];
    const message = this.workUser(thread, choice && 'kind' in choice ? text : trimmed, attachments);
    const routing = this.workReply(thread, resolution.text, choices?.length ? {
      ask: {
        id: message.id,
        questions: [{
          header: 'Work',
          question: resolution.text,
          options: [...choices.map(({ label, description }) => ({ label, description })), { label: 'Leave it' }],
        }],
      },
      workRouting: {
        sourceMessageId: message.id,
        choices: choices.map(({ label, workspaceId, goalId, ...choice }) => 'kind' in choice
          ? { label, workspaceId, goalId, kind: choice.kind }
          : { label, workspaceId, goalId, projectId: choice.projectId, ...(choice.runId ? { runId: choice.runId } : {}) }),
      },
    } : {});
    return { message, routing };
  }

  private async sendWork(thread: WorkThread, target: WorkRoutingChoice | WorkOwner, text: string, attachments: AttachmentInput[]): Promise<WorkDelivery | ManagerRefusal> {
    const { workspaceId, goalId } = target;
    const origin = this.deps.store.get(thread.workspaceId);
    const workspace = this.deps.store.get(workspaceId);
    const goals = this.deps.goalsStore;
    const goal = goals?.get(workspaceId, goalId);
    if ('kind' in target) {
      if (!origin || !workspace || !goal || !canRouteToGoal(origin, { manager: workspace, goal })) {
        return { error: 'That goal is no longer available for this follow-up.', status: 403 };
      }
      const sent = this.deps.deliverGoal({ workspaceId, goalId }, text, attachments);
      return 'error' in sent ? sent : { workspaceId, goalId, goalTitle: goal.title, workspaceName: workspace.name };
    }
    const { projectId, runId } = target;
    const source = origin && (await this.deps.sources(origin)).find((candidate) => candidate.available && candidate.id === projectId);
    if (!origin || origin.inactive || !workspace || workspace.inactive || (workspace.id !== origin.id && workspace.closed)
      || !goal || !source || (workspace.projects !== 'all' && !workspace.projects.includes(projectId))) {
      return { error: 'That goal or project is no longer available.', status: 403 };
    }
    if (runId) {
      const run = source.runs().find((candidate) => candidate.id === runId && !candidate.archived);
      if (!run || !goalTracks(goal, projectId, run)) return { error: 'That task no longer belongs to the goal. Name the task again.', status: 409 };
      if (managerAccessOf(origin, projectId) === 'read' && !run.enforceReadOnly) return { error: 'This workspace can only message read-only tasks in that project.', status: 403 };
      const sent = await this.deps.deliver(workspaceId, { projectId, runId, text }, attachments);
      return 'error' in sent ? sent : { workspaceId, goalId, projectId, runId, title: run.titleSummary ?? run.title, goalTitle: goal.title };
    }
    if (goal.status !== 'active' || workspaceId !== origin.id || managerAccessOf(origin, projectId) !== 'write'
      || (goal.projects?.length && !goalProjectMatches(goal, projectId))) {
      return { error: 'That goal can no longer start work in this project.', status: 403 };
    }
    if (goal.taskRefs.length >= GOAL_TASK_REFS_MAX) return { error: 'That goal has reached its task limit.', status: 409 };
    // Recheck because an owning task may have appeared while the user was answering.
    const latest = await this.resolveWork(thread, text);
    if (!latest || 'owner' in latest || !latest.choices?.some((choice) => 'projectId' in choice && !choice.runId && choice.goalId === goalId && choice.projectId === projectId)) {
      return { error: 'The available work changed. Send the original instruction again to find its owner.', status: 409 };
    }
    const created = await this.deps.start(workspaceId, { projectId, task: text, workflow: 'quick-task', goalId }, attachments);
    if ('error' in created) return created;
    const filed = goals!.linkTask(workspaceId, goalId, { projectId, runId: created.runId }, this.deps.now());
    return { workspaceId, goalId, projectId, runId: created.runId, title: 'a quick task', goalTitle: goal.title, started: true, ...(!filed || 'error' in filed ? { unfiled: true as const } : {}) };
  }

  private recordWork(thread: WorkThread, owner: WorkDelivery, text: string, attachments: AttachmentInput[]): AssistantMessage {
    const target = { workspaceId: owner.workspaceId, goalId: owner.goalId };
    if (!('runId' in owner)) {
      const workspace = target.workspaceId === thread.workspaceId ? '' : ` in ${owner.workspaceName}`;
      return this.workReply(thread, `Passed to “${owner.goalTitle}”${workspace}.`, { routedGoal: target });
    }
    const sourceTasks = [{ projectId: owner.projectId, runId: owner.runId }];
    const result = owner.unfiled ? `Started a quick task, but couldn’t file it in ${owner.goalTitle}.`
      : owner.started ? `Started a quick task in ${owner.goalTitle}` : `Sent to ${owner.title} in ${owner.goalTitle}`;
    const reply = `${result}\n\n[[task:${owner.projectId}/${owner.runId}]]`;
    const destination = { sourceTasks, ...(!owner.unfiled ? { routedGoal: target } : {}) };
    if (!owner.unfiled && (thread.workspaceId !== target.workspaceId || thread.goalId !== target.goalId)) {
      this.workUser(target, text, attachments);
      this.workReply(target, reply, destination);
    }
    return this.workReply(thread, reply, destination);
  }

  async answer(thread: WorkThread, card: AssistantMessage, text: string, attachments: AttachmentInput[]): Promise<RoutedWork | ManagerRefusal> {
    const work = card.workRouting;
    if (!work) return { error: 'question not found', status: 404 };
    if (!openAsk(card) || this.answering.has(card.id)) return { error: 'question already closed or being answered', status: 409 };
    const source = this.workMessage(thread, work.sourceMessageId);
    if (source?.kind !== 'user') return { error: 'The instruction is no longer available.', status: 404 };
    const label = text.trim().replace(/^Work:\s*/, '');
    const choice = work.choices.find((candidate) => candidate.label === label);
    if (attachments.length || (!choice && label !== 'Leave it')) return { error: 'Choose one of the listed tasks or goals, or leave it.', status: 400 };
    this.answering.add(card.id);
    try {
      const original = this.deps.readAttachments(thread.workspaceId, source);
      if (choice && original.missing) return { error: 'An attachment is unavailable. Send the original instruction and its attachments again.', status: 409 };
      const owner = choice ? await this.sendWork(thread, choice, source.text, original.images) : undefined;
      if (owner && 'error' in owner) return owner;
      this.deps.publish(thread, { ...card, askAnswer: text });
      const message = this.workUser(thread, text, []);
      return { message, routing: owner ? this.recordWork(thread, owner, source.text, original.images) : this.workReply(thread, 'Left it.') };
    } finally {
      this.answering.delete(card.id);
    }
  }
}
