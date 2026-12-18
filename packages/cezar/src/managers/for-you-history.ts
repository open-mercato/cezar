import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  forYouActionLineSchema,
  parseReviewDraftEdits,
  previewItemIds,
  reviewDraftPreview,
  reviewPublishChoice,
  type ForYouActionContext,
  type ForYouActionLine,
  type ForYouActionRecord,
  type ForYouChange,
  type ForYouDecision,
  type ForYouHistoryEntry,
  type ForYouOutcome,
  type GoalTaskEntry,
  type QuestionItem,
} from '@open-mercato/cezar-contract';

import { managersDir } from '../paths.ts';

/**
 * For you history (spec 2026-12-18-for-you-history): one append-only `for-you-actions.ndjson` per
 * workspace (`managersDir()/<id>/`), plus one beside them for actions no workspace owns. An action
 * line is written by the route that acted; outcome and closed lines are appended when a read sees
 * the work move on. A missing or corrupt file is an empty history.
 */
export const FOR_YOU_HISTORY_DAYS = 90;
const FILE = 'for-you-actions.ndjson';
const DAY_MS = 86_400_000;

export class ForYouActionLog {
  private readonly compacted = new Set<string>();
  constructor(private readonly dir: () => string = managersDir) {}

  private path(workspaceId: string | undefined): string {
    return workspaceId ? join(this.dir(), workspaceId, FILE) : join(this.dir(), FILE);
  }

  append(workspaceId: string | undefined, lines: readonly ForYouActionLine[], now = new Date()): void {
    if (!lines.length) return;
    const path = this.path(workspaceId);
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      this.compactOnce(path, now);
      appendFileSync(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(''), { encoding: 'utf8', mode: 0o600 });
    } catch {
      // A read-only home loses the history, never the action itself.
    }
  }

  read(workspaceId: string | undefined, now = new Date()): ForYouActionLine[] {
    return keepRecent(readLines(this.path(workspaceId)), now);
  }

  /** The workspace-less file and every workspace directory that has a log. */
  readAll(now = new Date()): Array<{ workspaceId: string | undefined; lines: ForYouActionLine[] }> {
    const out: Array<{ workspaceId: string | undefined; lines: ForYouActionLine[] }> = [{ workspaceId: undefined, lines: this.read(undefined, now) }];
    let names: string[] = [];
    try {
      names = readdirSync(this.dir(), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    } catch {
      return out;
    }
    for (const name of names) if (existsSync(this.path(name))) out.push({ workspaceId: name, lines: this.read(name, now) });
    return out;
  }

  /** Once per file per process: drop what is past retention. */
  private compactOnce(path: string, now: Date): void {
    if (this.compacted.has(path)) return;
    this.compacted.add(path);
    if (!existsSync(path)) return;
    const all = readLines(path);
    const kept = keepRecent(all, now);
    if (kept.length === all.length) return;
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, kept.map((line) => `${JSON.stringify(line)}\n`).join(''), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, path);
  }
}

function readLines(path: string): ForYouActionLine[] {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return [];
  }
  const lines: ForYouActionLine[] = [];
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    try {
      const parsed = forYouActionLineSchema.safeParse(JSON.parse(raw));
      if (parsed.success) lines.push(parsed.data);
    } catch {
      // a torn or corrupt line is skipped
    }
  }
  return lines;
}

function keepRecent(lines: readonly ForYouActionLine[], now: Date): ForYouActionLine[] {
  const cutoff = now.getTime() - FOR_YOU_HISTORY_DAYS * DAY_MS;
  const old = new Set(lines.filter((line) => line.type === 'action' && Date.parse(line.at) < cutoff).map((line) => (line as ForYouActionRecord).id));
  return old.size ? lines.filter((line) => !old.has(line.type === 'action' ? line.id : line.actionId)) : [...lines];
}

export function newForYouActionId(): string {
  return `act_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

/** The action line a route writes, from For you's context and the exact decision. */
export function forYouActionLine(
  context: ForYouActionContext,
  kind: ForYouActionRecord['kind'],
  decision: ForYouDecision,
  at: string,
  extra: { replaces?: string; workspace?: { id: string; name: string } } = {},
): ForYouActionRecord {
  const workspace = extra.workspace ?? context.workspace;
  return {
    type: 'action',
    id: newForYouActionId(),
    at,
    actor: 'user',
    ...(context.device ? { device: context.device } : {}),
    itemKey: context.itemKey,
    kind,
    title: context.title,
    ...(workspace ? { workspace } : {}),
    ...(context.goal ? { goal: context.goal } : {}),
    ...(context.sourceMessageId ? { source: { messageId: context.sourceMessageId } } : {}),
    ...(context.task ? { task: context.task } : {}),
    decision,
    ...(extra.replaces ? { replaces: extra.replaces } : {}),
  };
}

/** What a read knows about the goals the actions sit in. */
export interface ForYouHistoryContext {
  /** The goal's tasks, as For you sees them. */
  tasks(workspaceId: string, goalId: string): readonly GoalTaskEntry[] | undefined;
  /** The manager's first reply in the goal's chat after `at`. */
  replyAfter(workspaceId: string, goalId: string, at: string): { id: string; at: string; text: string } | undefined;
  managerName(workspaceId: string): string | undefined;
}

interface Folded {
  action: ForYouActionRecord;
  outcomes: Array<ForYouOutcome & { at: string }>;
  closed?: { at: string; why: Extract<ForYouActionLine, { type: 'closed' }>['why'] };
  /** The latest reopen or keep acting on it. */
  last?: ForYouActionRecord;
}

const outcomeKey = (outcome: ForYouOutcome) => `${outcome.type}\u0000${outcome.ref}\u0000${outcome.state ?? ''}`;

/** Newest first; entries logged in the same millisecond keep one order by id, so paging can resume between them. */
export function compareForYouHistory(a: Pick<ForYouHistoryEntry, 'at' | 'id'>, b: Pick<ForYouHistoryEntry, 'at' | 'id'>): number {
  return b.at.localeCompare(a.at) || b.id.localeCompare(a.id);
}

/**
 * One page of `entries` (sorted by `compareForYouHistory`) after `cursor`, and the cursor of the next.
 * The cursor is `<at>|<id>` of the last entry shown; a bare `<at>` (older cockpits) still pages by time.
 */
export function pageForYouHistory<T extends Pick<ForYouHistoryEntry, 'at' | 'id'>>(entries: readonly T[], cursor: string | undefined, size: number): { page: T[]; nextCursor?: string } {
  const bar = cursor?.indexOf('|') ?? -1;
  const after = !cursor ? entries
    : bar < 0 ? entries.filter((entry) => entry.at < cursor)
    : entries.filter((entry) => compareForYouHistory({ at: cursor.slice(0, bar), id: cursor.slice(bar + 1) }, entry) < 0);
  const page = after.slice(0, size);
  const last = page.at(-1);
  return after.length > page.length && last ? { page, nextCursor: `${last.at}|${last.id}` } : { page };
}

/**
 * Folds one workspace's lines into entries, newest first, and returns the outcome and closed lines
 * this read observed for the first time (the caller appends them, so they stay after the goal is gone).
 */
export function foldForYouHistory(lines: readonly ForYouActionLine[], context: ForYouHistoryContext, now: Date): {
  entries: ForYouHistoryEntry[];
  observed: ForYouActionLine[];
} {
  const byId = new Map<string, Folded>();
  for (const line of lines) {
    if (line.type === 'action') {
      if (line.kind === 'reopen' || line.kind === 'keep') {
        const target = line.replaces ? byId.get(line.replaces) : undefined;
        if (target) target.last = line;
        continue;
      }
      byId.set(line.id, { action: line, outcomes: [] });
      // A changed answer settles the one it replaces.
      if (line.replaces) {
        const old = byId.get(line.replaces);
        if (old) {
          old.last = undefined;
          old.closed ??= { at: line.at, why: 'replaced' };
        }
      }
      continue;
    }
    const target = byId.get(line.actionId);
    if (!target) continue;
    if (line.type === 'outcome') {
      if (!target.outcomes.some((known) => outcomeKey(known) === outcomeKey(line.outcome))) target.outcomes.push({ ...line.outcome, at: line.at });
    } else {
      target.closed ??= { at: line.at, why: line.why };
    }
  }

  const observed: ForYouActionLine[] = [];
  const at = now.toISOString();
  const entries: ForYouHistoryEntry[] = [];
  for (const folded of byId.values()) {
    const fresh = observe(folded, context);
    for (const outcome of fresh) {
      folded.outcomes.push({ ...outcome, at });
      observed.push({ type: 'outcome', actionId: folded.action.id, at, outcome });
    }
    const reopened = folded.last?.kind === 'reopen' && !folded.closed;
    const change = reopened ? { changeable: true, why: 'Back in For you', next: 'keep' as const } : changeOf(folded, context);
    if (!change.changeable && !folded.closed && change.closing) {
      folded.closed = { at, why: change.closing };
      observed.push({ type: 'closed', actionId: folded.action.id, at, why: change.closing });
    }
    const { type: _type, actor: _actor, ...action } = folded.action;
    entries.push({
      ...action,
      outcomes: folded.outcomes,
      change: { changeable: change.changeable, why: change.why, ...(change.next ? { next: change.next } : {}) },
      ...(reopened ? { reopened: true, reopenedAt: folded.last!.at } : {}),
    });
  }
  entries.sort((a, b) => b.at.localeCompare(a.at));
  return { entries, observed };
}

function goalTask(action: ForYouActionRecord, context: ForYouHistoryContext): GoalTaskEntry | undefined {
  if (!action.workspace || !action.goal || !action.task) return undefined;
  return context.tasks(action.workspace.id, action.goal.id)?.find((task) => task.projectId === action.task!.projectId && task.runId === action.task!.runId);
}

/** Outcomes the work shows now that the log has not recorded yet. No polling, no model call. */
function observe(folded: Folded, context: ForYouHistoryContext): ForYouOutcome[] {
  const { action } = folded;
  const known = new Set(folded.outcomes.map(outcomeKey));
  const out: ForYouOutcome[] = [];
  const add = (outcome: ForYouOutcome) => {
    if (known.has(outcomeKey(outcome))) return;
    known.add(outcomeKey(outcome));
    out.push(outcome);
  };
  if (!action.workspace || !action.goal) return out;
  const reply = context.replyAfter(action.workspace.id, action.goal.id, action.at);
  if (reply && (action.kind === 'ask' || action.kind === 'nopost' || action.kind === 'handback' || action.kind === 'try' || action.kind === 'restart')) {
    add({ type: 'message', ref: reply.id, label: firstLine(reply.text) });
  }
  const tasks = context.tasks(action.workspace.id, action.goal.id) ?? [];
  // Follow-ups: tasks started by the message this action sent (or answered).
  const cited = new Set([action.decision.messageId, action.source?.messageId].filter((id): id is string => Boolean(id)));
  for (const task of tasks) {
    if (task.createdAt <= action.at || (action.task && task.runId === action.task.runId)) continue;
    if (!(task.fromMessageIds ?? []).some((id) => cited.has(id))) continue;
    add({ type: 'task', ref: task.runId, state: 'started', label: task.title, task: { projectId: task.projectId, runId: task.runId } });
  }
  const task = goalTask(action, context);
  if (task && task.lastActivityAt > action.at) {
    if (task.taskState === 'done' || task.taskState === 'failed') add({ type: 'task', ref: task.runId, state: task.taskState, label: task.title, task: { projectId: task.projectId, runId: task.runId } });
    if (task.prNumber && task.prStatus === 'merged') add({ type: 'merge', ref: `#${task.prNumber}`, state: 'merged', label: task.title });
    else if (task.prNumber && action.kind !== 'approve') add({ type: 'pr', ref: `#${task.prNumber}`, state: 'open', label: task.title });
  }
  if (action.kind === 'try' && task?.tryIt && task.tryIt.at > action.at) add({ type: 'preview', ref: task.runId, state: 'ready', label: task.tryIt.label ?? 'A new Try it' });
  return out;
}

const firstLine = (text: string) => {
  const line = text.split('\n').find((part) => part.trim())?.trim() ?? '';
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
};

type Change = ForYouChange & { closing?: Extract<ForYouActionLine, { type: 'closed' }>['why'] };

const CLOSED_WHY: Record<Extract<ForYouActionLine, { type: 'closed' }>['why'], string> = {
  'manager-read': 'The manager read it',
  'task-moved': 'The work moved on',
  merged: 'Merged',
  kept: 'You kept it',
  replaced: 'You changed it',
};

/** Each kind's window (spec § Reversibility): computed on read, never guessed by the UI. */
function changeOf(folded: Folded, context: ForYouHistoryContext): Change {
  const { action } = folded;
  const name = (action.workspace && context.managerName(action.workspace.id)) || action.workspace?.name || 'the manager';
  const settledNext = action.kind === 'approve' && action.decision.decision === 'approve' ? 'revert-request' as const : 'follow-up' as const;
  if (folded.closed) {
    const why = folded.closed.why === 'manager-read' ? `${name} read it` : CLOSED_WHY[folded.closed.why];
    return { changeable: false, why, ...(action.workspace && action.goal ? { next: settledNext } : {}) };
  }
  switch (action.kind) {
    case 'ask': {
      if (!action.workspace || !action.goal) return { changeable: false, why: action.workspace ? `Sent to ${name}` : 'The task read it' };
      const reply = context.replyAfter(action.workspace.id, action.goal.id, action.at);
      if (reply) return { changeable: false, why: `${name} read it`, next: 'follow-up', closing: 'manager-read' };
      return { changeable: true, why: `Until ${name} reads it`, next: 'reopen' };
    }
    case 'try': {
      const task = goalTask(action, context);
      if (!task) return { changeable: false, why: 'The task left the goal' };
      if (task.prStatus === 'merged') return { changeable: false, why: 'Merged', next: 'follow-up', closing: 'merged' };
      if (task.tryVerdict?.at !== action.at) return { changeable: false, why: 'Moved on: a new Try it', next: 'follow-up', closing: 'task-moved' };
      return { changeable: true, why: 'Until the fix merges', next: 'reopen' };
    }
    case 'handback': {
      const task = goalTask(action, context);
      if (!task) return { changeable: false, why: 'The task left the goal' };
      if (task.handedBack?.at !== action.at || task.lastActivityAt > action.at) {
        return { changeable: false, why: `${name} is on it`, next: 'follow-up', closing: 'task-moved' };
      }
      return { changeable: true, why: `Until ${name} starts on it`, next: 'reopen' };
    }
    case 'approve':
      return { changeable: false, why: action.decision.decision === 'approve' ? 'Approved; it went ahead' : 'Decided', ...(action.workspace && action.goal ? { next: settledNext } : {}) };
    case 'publish':
      return { changeable: false, why: 'Posted on GitHub', ...(action.workspace && action.goal ? { next: 'follow-up' as const } : {}) };
    case 'nopost':
      return { changeable: false, why: 'Not posted; ask in the chat to post it', ...(action.workspace && action.goal ? { next: 'follow-up' as const } : {}) };
    case 'restart':
      return { changeable: false, why: 'Restart asked' };
    case 'reopen':
    case 'keep':
      return { changeable: false, why: '' };
  }
}

/** An answer's exact decision: the question and options, or a review's posted and skipped comments verbatim. */
export function answerDecision(text: string, card: QuestionItem | undefined): { kind: 'ask' | 'publish' | 'nopost'; decision: ForYouDecision; title?: string } {
  const question = card?.questions[0];
  const preview = reviewDraftPreview(card?.preview);
  const choice = reviewPublishChoice(text);
  if (preview && choice) {
    const ids = previewItemIds(preview);
    const edits = new Map((parseReviewDraftEdits(text) ?? []).map((edit) => [edit.id, edit.body]));
    const comments = (preview.items ?? []).map((item, index) => ({
      id: ids[index]!,
      ...(item.file ? { file: item.file } : {}),
      ...(item.line ? { line: item.line } : {}),
      body: edits.get(ids[index]!) ?? item.body,
    }));
    if (choice.action === 'discard') {
      return { kind: 'nopost', decision: { review: { ...(preview.body ? { body: preview.body } : {}), posted: [], skipped: comments, ...(preview.prUrl ? { prUrl: preview.prUrl } : {}) } } };
    }
    const kept = new Set(choice.selection.kept);
    return {
      kind: 'publish',
      decision: {
        review: {
          state: choice.action,
          ...(preview.body && choice.selection.body !== 'skip' ? { body: preview.body } : {}),
          posted: comments.filter((comment) => kept.has(comment.id)),
          skipped: comments.filter((comment) => !kept.has(comment.id)),
          ...(preview.prUrl ? { prUrl: preview.prUrl } : {}),
        },
      },
    };
  }
  const options = question?.options?.map((option) => option.label) ?? [];
  const chosen = options.find((label) => text === label || text.startsWith(`${label}\n`) || text.startsWith(`${label}:`) || text.startsWith(`${label} —`));
  return {
    kind: 'ask',
    decision: {
      ...(question ? { question: question.question.slice(0, 2000) } : {}),
      ...(options.length ? { options: options.slice(0, 20).map((label) => label.slice(0, 300)) } : {}),
      ...(chosen ? { chosen: chosen.slice(0, 300) } : {}),
      text: text.slice(0, 20_000),
    },
  };
}
