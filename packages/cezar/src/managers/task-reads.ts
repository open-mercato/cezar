/**
 * What a manager reads of one task beyond its snapshot row: its messages, its assets and the
 * directories its worktree and assets live in. Read-only, and every failure degrades to empty.
 */
import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import type { ManagerTaskDetail, ManagerTaskLog } from '@open-mercato/cezar-contract';
import { scanArtifacts } from '../runs/artifacts.ts';
import { artifactsDir, type RunRecord } from '../runs/store.ts';

/** How much of the event log a `task log` reads: the newest messages, not the whole history. */
const LOG_TAIL_BYTES = 4 * 1024 * 1024;
const MESSAGE_CHARS = 1_500;
const DEFAULT_LIMIT = 20;
/** Directories one turn grants at most, beyond the project roots. */
const MAX_TASK_DIRS = 64;

export function taskDataDir(source: { root: string; dataDir?: string }): string {
  return source.dataDir ?? join(source.root, '.ai', 'cezar');
}

/** A user message keeps its start (the ask); an assistant one its end (the conclusion), like
 *  `lastAssistantText`, plus a short head for context. */
function trimmed(role: 'user' | 'assistant', text: string): string {
  if (role === 'user') return `${text.slice(0, MESSAGE_CHARS)}…`;
  const head = 300;
  return `${text.slice(0, head)}\n…\n${text.slice(-(MESSAGE_CHARS - head))}`;
}

/** Messages to and from the task, oldest first: the newest `limit` that contain `grep`. */
export function taskMessages(dataDir: string, runId: string, opts: { limit?: number; grep?: string } = {}): ManagerTaskLog {
  const all: ManagerTaskLog['messages'] = [];
  let fd: number;
  try {
    fd = openSync(join(dataDir, 'runs', `${runId}.ndjson`), 'r');
  } catch {
    return { runId, messages: [] };
  }
  try {
    const { size } = fstatSync(fd);
    const length = Math.min(size, LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    for (const line of buffer.toString('utf8').split('\n')) {
      if (!line.includes('"type":"text"') && !line.includes('"type":"user-message"')) continue;
      try {
        const event = JSON.parse(line) as { type?: unknown; text?: unknown; ts?: unknown };
        if (typeof event.text !== 'string' || !event.text.trim()) continue;
        if (event.type !== 'text' && event.type !== 'user-message') continue;
        all.push({ role: event.type === 'text' ? 'assistant' : 'user', text: event.text, ...(typeof event.ts === 'string' ? { at: event.ts } : {}) });
      } catch {
        // a torn first line of the window
      }
    }
  } finally {
    closeSync(fd);
  }
  const needle = opts.grep?.toLowerCase();
  const matching = needle ? all.filter((message) => message.text.toLowerCase().includes(needle)) : all;
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const kept = matching.slice(-limit).map((message) => message.text.length > MESSAGE_CHARS
    ? { ...message, text: trimmed(message.role, message.text), truncated: true as const }
    : message);
  const omitted = matching.length - kept.length;
  return { runId, messages: kept, ...(omitted > 0 ? { omitted } : {}) };
}

/** The task's Assets, each with the absolute path a manager opens with Read. */
export async function taskAssets(dataDir: string, runId: string): Promise<NonNullable<ManagerTaskDetail['assets']>> {
  const dir = artifactsDir(dataDir, runId);
  if (!existsSync(dir)) return [];
  const { artifacts } = await scanArtifacts(dir).catch(() => ({ artifacts: [] }));
  return artifacts.map((artifact) => ({
    name: artifact.name,
    kind: artifact.kind,
    ...(artifact.title ? { title: artifact.title } : {}),
    path: join(dir, artifact.name),
    updatedAt: artifact.updatedAt,
  }));
}

const inside = (parent: string, child: string): boolean => {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/**
 * What a manager turn must be able to Read beyond a project's root: its task worktrees and asset
 * folders when the data dir lives elsewhere, and any worktree recorded outside both.
 */
export function taskReadDirs(source: { root: string; dataDir?: string; runs(): RunRecord[] }): string[] {
  const dataDir = taskDataDir(source);
  const dirs: string[] = [];
  const add = (dir: string) => {
    if (dirs.length >= MAX_TASK_DIRS || inside(source.root, dir) || dirs.some((known) => inside(known, dir))) return;
    if (existsSync(dir)) dirs.push(dir);
  };
  add(join(dataDir, 'worktrees'));
  add(join(dataDir, 'artifacts'));
  for (const run of source.runs()) if (run.worktreePath) add(run.worktreePath);
  return dirs;
}
