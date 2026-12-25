/**
 * For you, Next up (spec 2026-12-18-for-you-next-up): the one ranked list of what only the user can
 * do, from the attention list and the goals' branches. Pure: the route reads, this decides.
 */
import {
  branchesNeedingYou,
  FOR_YOU_RANK,
  forYouActionVerb,
  parseQuestionKey,
  questionSummary,
  reviewDraftPreview,
  splitQuestionText,
  type AttentionItem,
  type AttentionResponse,
  type ForYouHistoryEntry,
  type ForYouItem,
  type ForYouResponse,
  type GoalSummary,
  type GoalTaskEntry,
} from '@open-mercato/cezar-contract';

export interface ForYouGoal {
  workspace: { id: string; name: string };
  goal: Pick<GoalSummary, 'id' | 'title' | 'status' | 'doneAt'>;
  tasks: readonly GoalTaskEntry[];
}

export interface ForYouInput {
  attention: Pick<AttentionResponse, 'items'>;
  goals: readonly ForYouGoal[];
  managers: ReadonlyArray<{ id: string; name: string }>;
  since: string;
  /** The history, newest first: reopened entries come back, and its counts feed the quiet line. */
  history?: readonly ForYouHistoryEntry[];
  now?: Date;
}

const LIVE = new Set<GoalTaskEntry['taskState']>(['in_progress', 'queued']);
const runKey = (projectId: string, runId: string) => `${projectId}/${runId}`;
const lastOf = <T>(list: readonly T[] | undefined): T | undefined => (list?.length ? list[list.length - 1] : undefined);
const after = (at: string | undefined, since: string) => at !== undefined && Date.parse(at) > Date.parse(since);

/** The user's own word on a task's need: hand-backs newer than the task's last activity hold it. */
const handedBack = (task: GoalTaskEntry, since: string) => task.handedBack !== undefined && Date.parse(task.handedBack.at) >= Date.parse(since);

function taskRef(task: GoalTaskEntry): NonNullable<ForYouItem['task']> {
  return {
    projectId: task.projectId,
    runId: task.runId,
    ...(task.branch ? { branch: task.branch } : {}),
    ...(task.prNumber !== undefined ? { prNumber: task.prNumber } : {}),
    ...(task.prUrl ? { prUrl: task.prUrl } : {}),
  };
}

function sourceOf(item: AttentionItem, task: GoalTaskEntry | undefined): ForYouItem['source'] {
  if (item.kind === 'approval' && item.actionId) return { messageId: item.actionId };
  const key = item.questionKey ? parseQuestionKey(item.questionKey) : undefined;
  if (key?.kind === 'manager') return { messageId: key.messageId };
  const fromTask = lastOf(task?.fromMessageIds);
  return fromTask ? { messageId: fromTask } : undefined;
}

function attentionKind(item: AttentionItem): ForYouItem['kind'] | undefined {
  if (item.settled || item.kind === 'message') return undefined;
  // Only a manager's `retrying` call takes a failure off the user (spec 2026-12-18-for-you-next-up).
  if (item.kind === 'failed') return item.failureCall?.call === 'retrying' ? undefined : 'failed';
  if (item.kind === 'approval') return 'approve';
  if (item.kind === 'question') return reviewDraftPreview(item.preview) ? 'publish' : 'ask';
  return 'wait';
}

export function buildForYou(input: ForYouInput): ForYouResponse {
  const names = new Map(input.managers.map((manager) => [manager.id, manager.name]));
  const open = input.goals.filter((entry) => entry.goal.status !== 'done');
  // Where each run sits: its goal, and its entry (for the message that started it).
  const placed = new Map<string, { entry: ForYouGoal; task: GoalTaskEntry }>();
  for (const entry of open) for (const task of entry.tasks) placed.set(runKey(task.projectId, task.runId), { entry, task });
  const goalOf = (workspaceId: string | undefined, goalId: string | undefined) =>
    workspaceId && goalId ? open.find((entry) => entry.workspace.id === workspaceId && entry.goal.id === goalId) : undefined;
  const place = (entry: ForYouGoal | undefined) => entry
    ? { workspace: entry.workspace, goal: { id: entry.goal.id, title: entry.goal.title } }
    : {};

  const items: ForYouItem[] = [];
  const asked = new Set<string>();
  let retrying = 0;
  const retryingIn = new Map<string, number>();
  const retry = (workspaceId: string | undefined) => {
    retrying += 1;
    if (workspaceId) retryingIn.set(workspaceId, (retryingIn.get(workspaceId) ?? 0) + 1);
  };
  for (const item of input.attention.items) {
    const at = item.projectId && item.runId ? placed.get(runKey(item.projectId, item.runId)) : undefined;
    if (item.kind === 'failed' && !item.settled && item.failureCall?.call === 'retrying') retry(at?.entry.workspace.id ?? item.managerId);
    const kind = attentionKind(item);
    if (!kind) continue;
    // A failure the user handed back is the manager's until the run fails again.
    if (kind === 'failed' && at && at.task.handedBack && Date.parse(at.task.handedBack.at) >= Date.parse(item.since)) {
      retry(at.entry.workspace.id);
      continue;
    }
    const entry = at?.entry ?? goalOf(item.managerId, item.goalId);
    const workspace = entry?.workspace ?? (item.managerId ? { id: item.managerId, name: item.managerName ?? names.get(item.managerId) ?? '' } : undefined);
    const source = sourceOf(item, at?.task);
    if (item.runId) asked.add(item.runId);
    items.push({
      key: item.key,
      kind,
      title: item.title,
      ...(kind === 'failed' && item.failureCall?.why ? { detail: item.failureCall.why } : item.detail ? { detail: item.detail } : {}),
      since: item.since,
      ...(workspace ? { workspace } : {}),
      ...(entry ? { goal: { id: entry.goal.id, title: entry.goal.title } } : {}),
      ...(source ? { source } : {}),
      ...(at ? { task: taskRef(at.task) } : {}),
      attention: item,
      ...(kind === 'failed' && entry && at ? { handBack: 'failed' as const } : {}),
    });
  }

  for (const entry of open) {
    for (const task of entry.tasks) {
      if (task.archived) continue;
      const id = `${entry.workspace.id}/${entry.goal.id}/${task.projectId}/${task.runId}`;
      const source = lastOf(task.fromMessageIds);
      const base = { ...place(entry), ...(source ? { source: { messageId: source } } : {}), task: taskRef(task) };
      if (task.previewReady) {
        if (task.previewReady.restartRequestedAt) retry(entry.workspace.id);
        else {
          asked.add(task.runId);
          items.push({
            key: `restart:${id}`, kind: 'restart', title: task.previewReady.label ?? `Preview rebuilt: ${task.title}`,
            ...(task.previewReady.note ? { detail: task.previewReady.note } : {}),
            since: task.previewReady.at, ...base, previewReady: task.previewReady,
          });
          continue;
        }
      }
      const answered = task.tryVerdict && task.tryIt && task.tryVerdict.at >= task.tryIt.at;
      if (task.tryIt && !answered && !asked.has(task.runId)) {
        asked.add(task.runId);
        items.push({
          key: `try:${id}`, kind: 'try', title: task.tryIt.label ? `${task.tryIt.label} · ${task.title}` : task.title,
          ...(task.tryIt.note ? { detail: task.tryIt.note } : {}),
          since: task.tryIt.at, ...base, tryIt: task.tryIt,
        });
      }
    }
    for (const { task, need } of branchesNeedingYou(entry.tasks)) {
      if (asked.has(task.runId)) continue;
      // A branch the manager asked the user to try is the manager's to carry on, PR included.
      if (need === 'create-pr' && task.tryIt) continue;
      const since = task.awaitingAnswerSince ?? task.lastActivityAt;
      if (handedBack(task, task.lastActivityAt)) {
        retry(entry.workspace.id);
        continue;
      }
      const source = lastOf(task.fromMessageIds);
      const id = `${entry.workspace.id}/${entry.goal.id}/${task.projectId}/${task.runId}`;
      items.push({
        key: `branch:${id}`,
        kind: need === 'waiting' ? 'wait' : 'branch',
        title: task.prTitle ?? task.title,
        since,
        ...place(entry),
        ...(source ? { source: { messageId: source } } : {}),
        task: taskRef(task),
        ...(need === 'waiting' ? {} : { branchNeed: need, handBack: need }),
      });
    }
  }

  // Reopened from the history (spec 2026-12-18-for-you-history): an answer comes back as its own
  // item; a try or hand-back came back above when reopening cleared its verdict or hand-back.
  for (const entry of input.history ?? []) {
    if (!entry.reopened) continue;
    const what = `${forYouActionVerb(entry)}${entry.decision.text && !entry.decision.chosen ? `: ${entry.decision.text}` : ''}`;
    const reopenedFrom = { actionId: entry.id, at: entry.at, what, reopenedAt: entry.reopenedAt ?? entry.at };
    const existing = items.find((item) => item.key === entry.itemKey);
    if (existing) {
      existing.reopenedFrom = reopenedFrom;
      continue;
    }
    if (entry.kind !== 'ask') continue;
    const { details } = splitQuestionText(entry.decision.question ?? entry.title);
    items.push({
      key: `reopen:${entry.id}`,
      kind: 'ask',
      title: questionSummary(entry.decision.question ?? entry.title),
      since: entry.at,
      ...(entry.workspace ? { workspace: entry.workspace } : {}),
      ...(entry.goal ? { goal: entry.goal } : {}),
      ...(entry.source ? { source: entry.source } : {}),
      reopenedFrom,
      options: entry.decision.options ?? [],
      ...(details ? { questionDetails: details } : {}),
    });
  }

  items.sort((a, b) => FOR_YOU_RANK[a.kind] - FOR_YOU_RANK[b.kind] || a.since.localeCompare(b.since));

  const briefingOf = (goals: readonly ForYouGoal[]) => {
    let goalsMoving = 0;
    const running = new Set<string>();
    const merged = new Map<string, { projectId: string; number: number; title: string }>();
    for (const entry of goals) {
      if (entry.goal.status === 'done') continue;
      let moving = false;
      for (const task of entry.tasks) {
        if (LIVE.has(task.taskState) && !task.archived) {
          running.add(runKey(task.projectId, task.runId));
          moving = true;
        }
      }
      if (moving) goalsMoving += 1;
    }
    for (const entry of goals) {
      for (const task of entry.tasks) {
        if (task.prNumber !== undefined && task.prStatus === 'merged' && after(task.prEndedAt, input.since)) {
          merged.set(`${task.projectId}#${task.prNumber}`, { projectId: task.projectId, number: task.prNumber, title: task.prTitle ?? task.title });
        }
      }
    }
    const goalsDone = goals.filter((entry) => entry.goal.status === 'done' && after(entry.goal.doneAt, input.since)).length;
    return { briefing: { since: input.since, merged: [...merged.values()], goalsDone, goalsMoving }, running };
  };
  const overall = briefingOf(input.goals);
  const now = input.now ?? new Date();
  const history = input.history ?? [];
  // The phone's workspace stack (spec 2026-12-18-for-you-next-up): each workspace's own header and quiet line.
  const workspaces = input.managers.map((manager) => {
    const own = briefingOf(input.goals.filter((entry) => entry.workspace.id === manager.id));
    return {
      id: manager.id,
      name: manager.name,
      briefing: own.briefing,
      running: own.running.size,
      retrying: retryingIn.get(manager.id) ?? 0,
      today: historyCounts(history.filter((entry) => entry.workspace?.id === manager.id), now).today,
    };
  });
  return {
    items,
    moving: { running: overall.running.size, retrying },
    briefing: overall.briefing,
    history: historyCounts(history, now),
    workspaces,
  };
}

function historyCounts(entries: readonly ForYouHistoryEntry[], now: Date): ForYouResponse['history'] {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return {
    today: entries.filter((entry) => Date.parse(entry.at) >= start).length,
    changeable: entries.filter((entry) => entry.change.changeable && !entry.reopened).length,
  };
}
