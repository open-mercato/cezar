import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

import {
  CHANGE_PATH, changeUrl, githubReviewPrRef,
  isReviewPreview,
  reviewAskIsSuccessor,
  reviewDraftPrKey,
  reviewRunPrPin,
  QUESTION_PREVIEW_ITEMS_MAX,
  questionPreviewItemSchema,
  questionPreviewSchema,
  type ManagerAsk,
  type QuestionPreview,
  type QuestionPreviewItem,
  type QuestionReviewState,
  type TaskAskRecord,
} from '@open-mercato/cezar-contract';

import { parseAskCloseMarkers, splitAskMarkers } from '../core/ask.ts';
import { handoffPath } from '../handoff.ts';
import { artifactsDir, type RunRecord } from './store.ts';

type TaskRef = { projectId: string; runId: string };
type PrRef = { projectId?: string; number: number };
type Card = Pick<ManagerAsk, 'id' | 'questions' | 'about' | 'preview'>
  & Partial<Pick<TaskAskRecord, 'cardId' | 'requestId' | 'askedAt'>>;
export type DraftsRun = Pick<RunRecord, 'id' | 'asks' | 'workflow' | 'graphState' | 'subject' | 'prHead' | 'pullRequestUrl' | 'referencedPullRequestUrl' | 'prRefs' | 'markerRefs'>
  & Partial<Pick<RunRecord, 'createdAt' | 'dispatch'>>;

export interface DraftsSource {
  projectId: string;
  dataDir: string;
  runs: () => readonly DraftsRun[];
}

const TASK = /\[\[task:([^/\]\s]+\/[^/\]\s]+)\]\]/g;
const PR = /\[\[pr:([^/\]\s]+)\/(\d+)\]\]/g;
const PUBLISH = /\b(?:post(?:ed|ing)?|publish)\b/i;
const REVIEW_ACTION = /\b(?:submit|approve|request changes|review state|inline comments?|drafts?|pr body|release note)\b/i;
const REVIEW_CONTENT = /\b(?:reviews?|comments?|drafts?|replies|pr body|release note)\b/i;

function cardText(card: Card): string {
  return card.questions.flatMap((question) => [
    question.header, question.question,
    ...question.options.flatMap((option) => [option.label, option.description ?? '']),
  ]).join('\n');
}

// Structured refs only: a `[[task:…]]` chip in the text is a reference, never the drafting task.
function taskRefs(card: Card): Set<string> {
  return new Set((card.about ?? []).flatMap((ref) => 'task' in ref ? [ref.task] : []));
}

/** Every task a card names, chips included: drafts on an ask that names another task are not this run's. */
function mentionedTasks(card: Card): Set<string> {
  const refs = new Set([...cardText(card).matchAll(TASK)].map((match) => match[1]!));
  for (const ref of taskRefs(card)) refs.add(ref);
  return refs;
}

function prsIn(text: string): PrRef[] {
  return [
    ...[...text.matchAll(PR)].map((match) => ({ projectId: match[1]!, number: Number(match[2]) })),
    ...[...text.matchAll(/\bPR\s+#?(\d+)\b/gi)].map((match) => ({ number: Number(match[1]) })),
  ];
}

function prRefs(card: Card): PrRef[] {
  return [
    ...prsIn(cardText(card)),
    ...(card.about ?? []).flatMap((ref) => 'pr' in ref ? [{ number: ref.pr }] : []),
  ];
}

function publishes(card: Card): boolean {
  const text = cardText(card);
  return PUBLISH.test(text) || (REVIEW_ACTION.test(text) && REVIEW_CONTENT.test(text));
}

/** Legacy review asks may link a report before their preview is available. */
export function isReviewQuestion(card: Card): boolean {
  return isReviewPreview(card.preview) || (!card.preview && publishes(card) && /\breviews?\b/i.test(cardText(card)));
}

const CHANGE_PATHNAME = new RegExp(String.raw`^\/(.+)${CHANGE_PATH}(\d+)\/?$`);
const CHANGE_LINK = new RegExp(String.raw`https?:\/\/[^\s)>]+${CHANGE_PATH}\d+`, 'i');
function prUrl(value: string | undefined) {
  if (!value || !questionPreviewSchema.shape.prUrl.safeParse(value).success) return undefined;
  try {
    const url = new URL(value);
    const match = CHANGE_PATHNAME.exec(url.pathname);
    if (!match || url.username || url.password) return undefined;
    return { value, key: changeUrl(`${url.host}/${match[1]!.toLowerCase()}`, match[2]!), number: Number(match[2]) };
  } catch {
    return undefined;
  }
}

function runPullRequests(run: DraftsRun) {
  return [run.referencedPullRequestUrl, run.pullRequestUrl, ...(run.prRefs ?? []).map((ref) => ref.url)]
    .flatMap((url) => {
      const parsed = prUrl(url);
      return parsed ? [parsed] : [];
    });
}

/** Only a single task can be the source. A conflicting reference leaves the card unchanged. */
export function taskDraftReference(card: Card, ownTask?: string): TaskRef | undefined {
  if (card.preview) return undefined;
  const refs = taskRefs(card);
  if (refs.size > 1) return undefined;
  const ref = refs.values().next().value ?? ownTask;
  const match = ref?.match(/^([^/\s]+)\/([^/\s]+)$/);
  if (!match) return undefined;
  const explicitAsk = card.about?.some((about) => 'task' in about && about.ask);
  if (!explicitAsk && (!publishes(card) || (!ownTask && !prRefs(card).length))) return undefined;
  return { projectId: match[1]!, runId: match[2]! };
}

// The persisted judge summary can contain both terse findings and separate, ready-to-paste drafts.
const DRAFT_SECTION = /^(?:drafts?|(?:draft|proposed|suggested) (?:(?:pr|inline|review) )*comments?|(?:inline |review )?comments? to post)(?: \([^)]*\))?$/i;
const FINDINGS_SECTION = /^(?:(?:review |confirmed )?findings)(?: \([^)]*\))?$/i;
const HEADING = /^(#{1,6})[ \t]+(.+)$/;
const VERDICT = /^\s*(?:#{1,6}[ \t]+)?(?:\*\*)?verdict(?:\*\*)?[ \t*:]+(approve|request[- ]changes|changes|reject|comment)\b[ \t*:—–-]*(.*)$/i;
const SEVERITY = '(critical|blocker|high|major|important|medium|moderate|minor|low|nitpick|nit|suggestion|non-blocking)';
const SEVERITY_TAG = new RegExp(`^(?:(?:\\*\\*|__|[[(])${SEVERITY}(?:\\*\\*|__|[\\])])(?:[ \\t]*[:—–-])?|${SEVERITY}[ \\t]*[:—–-])[ \\t]*`, 'i');
const LOCATION = /^(?:\*\*|__)?`?([A-Za-z0-9_@~+.\-/]+\.[A-Za-z0-9]+):(\d+)(?:[-–]\d+)?`?(?:\*\*|__)?(?=$|[ \t:—–(-])/;
const FENCE = /^[ \t]*(`{3,}|~{3,})[ \t]*([\w-]*)/;

function reviewState(word: string): QuestionReviewState {
  const lower = word.toLowerCase();
  if (lower === 'approve' || lower === 'comment') return lower;
  return 'request-changes';
}

function locationLine(raw: string) {
  let text = raw.replace(/^[ \t]*(?:#{1,6}[ \t]+)?(?:(?:[-*+]|\d+[.)])[ \t]+)?/, '');
  const before = SEVERITY_TAG.exec(text);
  if (before) text = text.slice(before[0].length);
  const location = LOCATION.exec(text);
  if (!location) return undefined;
  text = text.slice(location[0].length).replace(/^[ \t]*(?:[:—–-][ \t]?)?/, '');
  const after = before ? null : SEVERITY_TAG.exec(text);
  const severity = (before?.[1] ?? before?.[2] ?? after?.[1] ?? after?.[2])?.toLowerCase();
  return { file: location[1]!, line: Number(location[2]), severity, rest: after ? text.slice(after[0].length) : text };
}

type Entry = { file: string; line: number; severity?: string | undefined; body: string[]; quoted?: boolean; hunk?: string | undefined };

function entryBody(lines: string[], newline: string): string {
  // Remove separators outside the comment. Quoted blank lines and indentation within it survive.
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start]!.trim()) start += 1;
  while (end > start && !lines[end - 1]!.trim()) end -= 1;
  return lines.slice(start, end).map((line) => line.replace(/^[ \t]*>[ \t]?/, '')).join(newline);
}

/** A labeled draft section takes precedence as a whole, including when its locations differ. */
function parseDraftsMarkdown(text: string, allowFindings: boolean): QuestionPreview | undefined {
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split('\n').map((line) => line.endsWith('\r') ? line.slice(0, -1) : line);
  const drafts: Entry[] = [];
  const findings: Entry[] = [];
  let section: { kind: 'drafts' | 'findings'; depth: number } | undefined;
  let hasDraftSection = false;
  let current: Entry | undefined;
  let verdict: RegExpExecArray | null = null;
  let fence: { marker: string; quoted: boolean; hunk: boolean; lines: string[] } | undefined;
  for (const raw of lines) {
    const quoted = /^[ \t]*>/.test(raw);
    const unquoted = raw.replace(/^[ \t]*>[ \t]?/, '');
    if (fence) {
      if (fence.quoted === quoted && unquoted.trim() === fence.marker) {
        if (fence.hunk && current) current.hunk = fence.lines.join('\n');
        else current?.body.push(raw);
        fence = undefined;
      } else if (fence.hunk) fence.lines.push(raw);
      else current?.body.push(raw);
      continue;
    }
    if (quoted && current) current.quoted = true;
    const startFence = FENCE.exec(unquoted);
    if (startFence) {
      const hunk = !quoted && startFence[2]?.toLowerCase() === 'diff';
      fence = { marker: startFence[1]!, quoted, hunk, lines: [] };
      if (!hunk) current?.body.push(raw);
      continue;
    }
    if (quoted) {
      current?.body.push(raw);
      continue;
    }
    const heading = HEADING.exec(raw);
    const label = (heading?.[2] ?? raw).trim().replace(/^(?:\*\*|__)|(?:\*\*|__):?$/g, '').replace(/:$/, '');
    if (DRAFT_SECTION.test(label) || FINDINGS_SECTION.test(label)) {
      const kind = DRAFT_SECTION.test(label) ? 'drafts' : 'findings';
      if (kind === 'drafts') hasDraftSection = true;
      section = { kind, depth: heading?.[1]?.length ?? 0 };
      current = undefined;
      continue;
    }
    const nextVerdict = VERDICT.exec(raw);
    if (nextVerdict && !section) {
      verdict ??= nextVerdict;
      current = undefined;
      continue;
    }
    if (heading && section && heading[1]!.length <= section.depth) {
      section = undefined;
      current = undefined;
    }
    const at = locationLine(raw);
    if (at && (section || (allowFindings && verdict))) {
      current = { ...at, body: at.rest ? [at.rest] : [] };
      (section?.kind === 'drafts' ? drafts : findings).push(current);
      continue;
    }
    if (heading || (!section && current && !raw.trim())) current = undefined;
    else if (!current?.quoted) current?.body.push(raw);
  }

  const entries = hasDraftSection ? drafts : allowFindings ? findings : [];
  if (!entries.length || entries.length > QUESTION_PREVIEW_ITEMS_MAX) return undefined;
  if (entries.some((entry) => !Number.isSafeInteger(entry.line) || entry.line <= 0 || entry.file.length > 500)) return undefined;
  const items = entries.map(({ body, file, line, severity, hunk }) => {
    const exact = entryBody(body, newline);
    const finding = hasDraftSection ? findings.find((entry) => entry.file === file && entry.line === line) : undefined;
    return { file, line, body: exact, severity: severity ?? finding?.severity, hunk };
  });
  const reason = verdict?.[2]?.trim();
  return checkedPreview({
    kind: 'review', items,
    ...(reason ? { summary: reason.slice(0, 500), recommendation: { state: reviewState(verdict![1]!), reason: reason.slice(0, 800) } } : {}),
  }, 'recovered');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function identifyDrafts(items: QuestionPreviewItem[]): QuestionPreviewItem[] {
  const counts = new Map<string, number>();
  return items.map((item) => {
    if (item.id !== undefined) return item;
    const identity = JSON.stringify([item.file ?? null, item.line ?? null, item.body, item.hunk ?? null]);
    const digest = createHash('sha256').update(identity).digest('hex').slice(0, 32);
    const count = (counts.get(digest) ?? 0) + 1;
    counts.set(digest, count);
    // Only identical posting content shares the digest and needs a repeat number.
    return { ...item, id: count === 1 ? `draft-${digest}` : `draft-${digest}-${count}` };
  });
}

/** Invalid metadata can be omitted. Draft bodies and the order used to select them must survive whole. */
function checkedPreview(value: Record<string, unknown>, source: 'authored' | 'linked' | 'recovered' = 'authored'): QuestionPreview | undefined {
  const { items, ...metadata } = value;
  if (typeof metadata.body === 'string' && metadata.body.trim()
    && !questionPreviewSchema.shape.body.safeParse(metadata.body).success) return undefined;
  const kept: Record<string, unknown> = {};
  for (const key of Object.keys(questionPreviewSchema.shape) as Array<keyof QuestionPreview>) {
    if (key === 'items') continue;
    const field = questionPreviewSchema.shape[key].safeParse(metadata[key]);
    if (field.success && field.data !== undefined) kept[key] = field.data;
  }
  if (items !== undefined) {
    if (!Array.isArray(items) || items.length > QUESTION_PREVIEW_ITEMS_MAX) return undefined;
    const parsed: QuestionPreviewItem[] = [];
    for (const item of items) {
      if (!isRecord(item) || typeof item.body !== 'string' || !item.body.trim()) return undefined;
      const fields: Record<string, unknown> = {};
      for (const key of Object.keys(questionPreviewItemSchema.shape) as Array<keyof QuestionPreviewItem>) {
        const field = questionPreviewItemSchema.shape[key].safeParse(item[key]);
        if (field.success && field.data !== undefined) fields[key] = field.data;
      }
      const checked = questionPreviewItemSchema.safeParse(fields);
      if (!checked.success || (item.id !== undefined && checked.data.id !== item.id)) return undefined;
      parsed.push(checked.data);
    }
    kept.items = source === 'recovered' ? identifyDrafts(parsed) : parsed;
    if (source === 'recovered' && parsed.length) kept.recoveredItems = true;
  }
  const preview = questionPreviewSchema.safeParse(kept);
  return preview.success && (source === 'linked' || preview.data.items?.length || preview.data.body?.trim()) ? preview.data : undefined;
}

/** Impact models have findings for navigation. A review draft asset carries comment bodies. */
function parseDraftsJson(text: string, allowFindings: boolean): QuestionPreview | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (Array.isArray(value)) value = { items: value };
  if (!isRecord(value) || 'schema_version' in value) return undefined;
  if (!allowFindings && !isRecord(value.preview) && !value.kind && !value.drafts && !value.comments) return undefined;
  const draft = isRecord(value.preview) ? { ...value, ...value.preview } : value;
  const list = draft.items ?? draft.drafts ?? draft.comments ?? (allowFindings ? draft.findings : undefined);
  const items = Array.isArray(list) ? list.map((item) => {
    if (!isRecord(item)) return item;
    const line = item.line ?? item.startLine ?? item.original_line;
    return {
      id: item.id, file: item.file ?? item.path, line: typeof line === 'string' && /^\d+$/.test(line) ? Number(line) : line,
      body: item.body ?? item.draft ?? item.comment,
      hunk: item.hunk ?? item.diff_hunk, severity: item.severity, side: item.side, why: item.why,
    };
  }) : undefined;
  const verdict = draft.verdict;
  const recommendation = draft.recommendation ?? (typeof verdict === 'string' && /^(approve|changes|request[- ]changes|reject|comment)$/i.test(verdict)
    ? { state: reviewState(verdict), reason: draft.summary ?? verdict } : undefined);
  // A malformed target must not be reinterpreted as a preview for this task.
  if ((draft.prUrl !== undefined && !prUrl(typeof draft.prUrl === 'string' ? draft.prUrl : undefined))
    || !questionPreviewSchema.shape.report.safeParse(draft.report).success) return undefined;
  return checkedPreview({ ...draft, kind: draft.kind ?? 'review', recommendation, items }, 'recovered');
}

const FILE_BYTES = 512 * 1024;
const LAST_MESSAGES = 20;
const DRAFT_CACHE_MAX = 64;

function fileStamp(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

type DraftFileStamp = { directory: string; metadata: string };

async function draftFileStamps(dataDir: string, paths: readonly string[]): Promise<Map<string, DraftFileStamp | undefined>> {
  const root = await realpath(dataDir).catch(() => undefined);
  const directories = new Map<string, Promise<string>>();
  return new Map(await Promise.all(paths.map(async (path) => {
    try {
      if (!root) return [path, undefined] as const;
      const directory = join(root, relative(dataDir, dirname(path)));
      const actual = directories.get(directory) ?? realpath(directory);
      directories.set(directory, actual);
      if (await actual !== directory) return [path, undefined] as const;
      const stat = await lstat(path, { bigint: true });
      return [path, stat.isFile() ? { directory, metadata: fileStamp(stat) } : undefined] as const;
    } catch {
      return [path, undefined] as const;
    }
  })));
}

/** Async and bounded. O_NONBLOCK covers an open racing with a FIFO replacement. */
async function readFile(path: string, stamp: DraftFileStamp, tail = false): Promise<string | undefined> {
  if (await realpath(dirname(path)) !== stamp.directory) throw new Error('Review file directory changed before opening');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile() || fileStamp(stat) !== stamp.metadata) throw new Error('Review file changed before opening');
    if (!tail && stat.size > FILE_BYTES) return undefined;
    const size = Math.min(Number(stat.size), FILE_BYTES);
    const offset = Number(stat.size) - size;
    const buffer = Buffer.alloc(size);
    let read = 0;
    while (read < size) {
      const { bytesRead } = await file.read(buffer, read, size - read, offset + read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    if (read !== size || (!tail && fileStamp(await file.stat({ bigint: true })) !== stamp.metadata)) {
      throw new Error('Review file changed while reading');
    }
    const text = buffer.toString('utf8', 0, read);
    if (!offset) return text;
    const newline = text.indexOf('\n');
    return newline >= 0 ? text.slice(newline + 1) : undefined;
  } finally {
    await file.close();
  }
}

function lastMessages(tail: string | undefined, workflow: string): Array<{ text: string; judge: boolean }> {
  const messages: Array<{ text: string; judge: boolean }> = [];
  for (const line of (tail ?? '').split('\n').reverse()) {
    if (messages.length >= LAST_MESSAGES) break;
    if (!/"type"\s*:\s*"text"/.test(line)) continue;
    try {
      const event: unknown = JSON.parse(line);
      if (!isRecord(event) || event.type !== 'text' || typeof event.text !== 'string') continue;
      if (workflow === 'review-pr' && ['checkout', 'correctness', 'security', 'tests'].includes(String(event.stepId))) continue;
      messages.push({ text: event.text, judge: workflow === 'review-pr' && event.stepId === 'judge' });
    } catch {
      // The window can start or end partway through an event.
    }
  }
  return messages;
}

function stepSummaries(run: DraftsRun) {
  const outputs = run.graphState?.outputs ?? {};
  if (run.workflow === 'review-pr') return [outputs.judge?.summary];
  return Object.entries(outputs).filter(([id]) => id !== 'checkout').slice(-LAST_MESSAGES).reverse().map(([, output]) => output.summary);
}

function sameCard(marker: ManagerAsk, record: TaskAskRecord): boolean {
  return marker.id === record.cardId && marker.questions.length === record.questions.length
    && marker.questions.every((question, index) => question.question === record.questions[index]?.question);
}

const draftCache = new Map<string, {
  signature: string;
  summaries: string[];
  preview: Promise<QuestionPreview | undefined>;
}>();

/** Read the drafting task's own output. No project recovery, model turn, or task message. */
export async function readTaskDrafts(projectId: string, dataDir: string, run: DraftsRun, card: Card): Promise<QuestionPreview | undefined> {
  if (card.preview) return undefined;
  const report = `${projectId}/${run.id}`;
  if (!questionPreviewSchema.shape.report.safeParse(report).success || run.id.includes('\\') || run.id === '.' || run.id === '..') return undefined;
  const targets = prRefs(card);
  if (targets.some((ref) => ref.projectId !== undefined && ref.projectId !== projectId)) return undefined;
  const wanted = new Set(targets.map((ref) => ref.number));
  if (wanted.size > 1) return undefined;
  const urls = runPullRequests(run);
  const identities = new Set(urls.map((url) => url.key));
  const numbers = new Set([...urls.map((url) => url.number), ...(run.prRefs ?? []).map((ref) => ref.number), ...(run.markerRefs?.pr ? [run.markerRefs.pr] : [])]);
  const ownPr = identities.size <= 1 && numbers.size === 1 ? numbers.values().next().value : undefined;
  const askRefs = card.about?.flatMap((ref) => 'task' in ref && ref.task === report && ref.ask ? [ref.ask] : []) ?? [];
  if (new Set(askRefs).size > 1) return undefined;
  const askId = askRefs[0];

  const match = (preview: QuestionPreview, sourcePrs: PrRef[] = [], sourceTasks: Iterable<string> = [], linked = false): QuestionPreview | undefined => {
    const targetUrl = prUrl(preview.prUrl);
    const number = targetUrl?.number ?? ownPr;
    if (preview.report && preview.report !== report) return undefined;
    if (preview.prUrl && (!targetUrl || (identities.size && !identities.has(targetUrl.key)))) return undefined;
    if (targetUrl && numbers.size && !numbers.has(targetUrl.number)) return undefined;
    if ([...sourceTasks].some((task) => task !== report)) return undefined;
    if (sourcePrs.some((ref) => (ref.projectId !== undefined && ref.projectId !== projectId) || ref.number !== number)) return undefined;
    if (wanted.size && (number === undefined || !wanted.has(number))) return undefined;
    if (number === undefined && !askId) return undefined;
    return checkedPreview({ ...preview, report, prUrl: targetUrl?.value ?? (number === ownPr ? urls[0]?.value : undefined) }, linked ? 'linked' : 'authored');
  };

  const reportText = (text: string, allowFindings: boolean, json = false): QuestionPreview | undefined => {
    if (json || /^\s*[\[{]/.test(text)) {
      const preview = parseDraftsJson(text, allowFindings);
      return preview ? match(preview) : undefined;
    }
    // Review titles can name their own subject. Mentions inside a comment belong to its body.
    const subject = text.split('\n', 1)[0]?.trim();
    const heading = subject && /^#{1,2}\s+.*\b(?:review|drafts?)\b/i.test(subject) ? subject : '';
    const url = heading.match(CHANGE_LINK)?.[0];
    const preview = parseDraftsMarkdown(text, allowFindings);
    return preview ? match({ ...preview, prUrl: url }, prsIn(heading), [...heading.matchAll(TASK)].map((ref) => ref[1]!)) : undefined;
  };

  // An authored ASK bypasses cached recovery, including when a linked card was closed.
  const asks = run.asks ?? [];
  if (askId) {
    const linkedAt = card.askedAt ?? new Date().toISOString();
    const successor = asks.filter((ask) => !ask.closed && reviewAskIsSuccessor(asks, askId, ask.requestId, linkedAt)).at(-1);
    const linked = successor ?? [...asks].reverse().find((ask) => ask.requestId === askId || ask.cardId === askId);
    if (!linked || linked.closed) return undefined;
    if (linked.preview) return match(linked.preview, prRefs(linked), mentionedTasks(linked), true);
    // A linked question may itself be blind. Only its own legacy marker or a report can fill it.
    if (!publishes(linked)) return undefined;
  } else {
    const previews = asks.flatMap((ask) => {
      if (ask.closed || !ask.preview || !publishes(ask)) return [];
      const preview = match(ask.preview, prRefs(ask), mentionedTasks(ask));
      return preview ? [preview] : [];
    });
    if (previews.length) return previews.length === 1 ? previews[0] : undefined;
  }

  const summaries = stepSummaries(run).filter((value): value is string => typeof value === 'string' && value.length <= FILE_BYTES);
  const workflow = run.workflow;
  const transcript = join(dataDir, 'runs', `${run.id}.ndjson`);
  const directory = artifactsDir(dataDir, run.id);
  const reports = [join(directory, 'review.json'), join(directory, 'review-report.md'), handoffPath(dataDir, run.id)];
  const key = JSON.stringify([dataDir, report, card.requestId, card.cardId ?? card.id, card.askedAt, card.about, card.questions]);
  // Cold manager reads deserialize fresh objects. Key the snapshot on what extraction uses.
  const runSignature = [run.createdAt, workflow, urls, [...numbers], asks.map((ask) => [
    ask.requestId, ask.cardId, ask.askedAt, Boolean(ask.closed), ask.questions.map((question) => question.question),
  ])];
  const stamps = await draftFileStamps(dataDir, [transcript, ...reports]);
  // The paths stay fixed, including missing files, so a newly written report invalidates a miss.
  const signature = JSON.stringify([runSignature, [...stamps.values()]]);
  const cached = draftCache.get(key);
  draftCache.delete(key);
  if (cached?.signature === signature
    && cached.summaries.length === summaries.length && cached.summaries.every((summary, index) => summary === summaries[index])) {
    draftCache.set(key, cached);
    return cached.preview;
  }

  let cacheable = true;
  const read = async (path: string, tail = false) => {
    const stamp = stamps.get(path);
    if (!stamp) return undefined;
    try {
      return await readFile(path, stamp, tail);
    } catch {
      cacheable = false;
      return undefined;
    }
  };
  const preview = extract();
  draftCache.set(key, { signature, summaries, preview });
  if (draftCache.size > DRAFT_CACHE_MAX) draftCache.delete(draftCache.keys().next().value!);
  try {
    return await preview;
  } finally {
    if (!cacheable && draftCache.get(key)?.preview === preview) draftCache.delete(key);
  }

  async function extract(): Promise<QuestionPreview | undefined> {
    const messages = lastMessages(await read(transcript, true), workflow);
    const closed = new Set<string>();
    let sawMarker = false;
    const parseMarkers = (text: string) => {
      for (const marker of parseAskCloseMarkers(text)) closed.add(marker.id);
      const { results } = text.includes('CEZ:ASK') ? splitAskMarkers(text) : { results: [] };
      // Legacy marker text has no durable card metadata to check after a repair or normalization.
      const markers = results.flatMap((result) => result.kind === 'valid' && !result.repaired && !result.normalized ? [result.request] : []);
      if (results.length) {
        const wasNewer = sawMarker;
        sawMarker = true;
        const candidates = markers.flatMap((marker) => {
          if (!marker.preview || (marker.id && closed.has(marker.id)) || !publishes(marker)) return [];
          const record = [...asks].reverse().find((ask) => sameCard(marker, ask));
          if (record?.closed || (asks.length > 0 && !record) || (!record && wasNewer)) return [];
          if (askId && record?.cardId !== askId && record?.requestId !== askId) return [];
          const preview = match(marker.preview, prRefs(marker), mentionedTasks(marker));
          return preview ? [preview] : [];
        });
        return candidates.length === 1 ? candidates[0] : undefined;
      }
      return undefined;
    };
    const hasAsk = (text: string) => /^[ \t]*CEZ:ASK(?:-CLOSE)?(?:[ \t]|$)/m.test(text);

    for (const message of messages) {
      const found = parseMarkers(message.text);
      if (found) return found;
    }
    for (const message of messages) {
      const found = hasAsk(message.text) ? undefined : reportText(message.text, message.judge);
      if (found) return found;
    }
    for (const path of reports) {
      const text = await read(path);
      if (!text) continue;
      const found = reportText(text, true, path.endsWith('.json'));
      if (found) return found;
    }
    for (const summary of summaries) {
      const found = parseMarkers(summary) ?? (hasAsk(summary) ? undefined : reportText(summary, workflow === 'review-pr'));
      if (found) return found;
    }
    return undefined;
  }
}

/** Attach the reviewed commit to the displayed draft before the user can approve it. */
export function bindReviewDraftHead<P extends QuestionPreview>(preview: P, run: DraftsRun, root?: DraftsRun): P {
  if (!isReviewPreview(preview) || preview.reviewHeadSha) return preview;
  // A dispatched child on its root's PR reviewed the root's checkout.
  const head = (reviewRunPrPin(run) ?? (borrowsRootPin(run, root) ? reviewRunPrPin(root!) : undefined))?.headSha;
  return head && /^[a-f0-9]{40}$/i.test(head) ? { ...preview, reviewHeadSha: head } : preview;
}

/**
 * Whether a run without a PR pin reviewed its dispatch root's: it records no PR of its own, or only
 * the root's. A run on a different PR keeps its own.
 */
export function borrowsRootPin(run: DraftsRun, root: DraftsRun | undefined): boolean {
  if (!root || reviewRunPrPin(run)) return false;
  const numbers = (candidate: DraftsRun) => new Set([...runPullRequests(candidate).map((url) => url.number),
    ...(candidate.prRefs ?? []).map((ref) => ref.number), ...(candidate.markerRefs?.pr ? [candidate.markerRefs.pr] : [])]);
  const rootNumbers = numbers(root);
  const rootPin = reviewRunPrPin(root)?.number;
  if (rootPin) rootNumbers.add(rootPin);
  return [...numbers(run)].every((number) => rootNumbers.has(number));
}

/** The root run of `run`'s dispatch tree, when it is a dispatched child the source still holds. */
export function draftsTreeRoot(run: DraftsRun, find: (runId: string) => DraftsRun | undefined): DraftsRun | undefined {
  const root = run.dispatch?.rootRunId;
  return root && root !== run.id ? find(root) : undefined;
}

export function bindReviewAskHead<A extends Card>(ask: A, sources: readonly DraftsSource[]): A {
  if (!ask.preview || !isReviewPreview(ask.preview)) return ask;
  const refs = taskRefs(ask);
  if (ask.preview.report) refs.add(ask.preview.report);
  if (refs.size !== 1) return ask;
  const report = [...refs][0]!;
  const [projectId, runId] = report.split('/');
  if (!projectId || !runId || `${projectId}/${runId}` !== report) return ask;
  const runs = sources.find((source) => source.projectId === projectId)?.runs() ?? [];
  const find = (id: string) => runs.find((candidate) => candidate.id === id);
  const run = find(runId);
  if (!run) return ask;
  const preview = bindReviewDraftHead(ask.preview, run, draftsTreeRoot(run, find));
  const number = reviewRunPrPin(run)?.number;
  const known = new Map(runPullRequests(run).flatMap(({ value }) => {
    const target = githubReviewPrRef(value);
    return target ? [[target.url.toLowerCase(), target] as const] : [];
  }));
  const pr = known.size === 1 ? known.values().next().value : undefined;
  const targetUrl = !preview.prUrl && pr?.number === number ? pr?.url : undefined;
  return { ...ask, preview: { ...preview, report, ...(targetUrl ? { prUrl: targetUrl } : {}) } };
}

function latestTaskReviewAsk(ask: Card, sources: readonly DraftsSource[], askedAt?: string): QuestionPreview | undefined {
  if (!ask.preview || !isReviewPreview(ask.preview)) return undefined;
  const refs = taskRefs(ask);
  if (ask.preview.report) refs.add(ask.preview.report);
  if (refs.size !== 1) return undefined;
  const report = [...refs][0]!;
  const [projectId, runId] = report.split('/');
  if (!projectId || !runId || `${projectId}/${runId}` !== report) return undefined;
  const run = sources.find((source) => source.projectId === projectId)?.runs().find((candidate) => candidate.id === runId);
  if (!run) return undefined;
  const asks = run.asks ?? [];
  const askRefs = (ask.about ?? []).flatMap((ref) => 'task' in ref && ref.task === report && ref.ask ? [ref.ask] : []);
  if (new Set(askRefs).size > 1) return undefined;
  const linkedAskId = askRefs[0];
  const linkedAt = askedAt ?? ask.askedAt ?? new Date().toISOString();
  const open = asks.filter((candidate) => !candidate.closed && candidate.preview && isReviewPreview(candidate.preview)
    && (!linkedAskId || reviewAskIsSuccessor(asks, linkedAskId, candidate.requestId, linkedAt)));
  if (open.length !== 1) return undefined;
  const latest = open[0]!;
  const preview = latest.preview!;
  const cardPr = reviewDraftPrKey(ask.preview.prUrl);
  const taskPr = reviewDraftPrKey(preview.prUrl);
  if (cardPr && taskPr && cardPr !== taskPr) return undefined;
  const sameAsk = Date.parse(latest.askedAt) <= Date.parse(linkedAt)
    || (preview.body === ask.preview.body && JSON.stringify(preview.items) === JSON.stringify(ask.preview.items));
  const reviewHeadSha = preview.reviewHeadSha ?? (sameAsk ? ask.preview.reviewHeadSha : undefined);
  const prUrl = preview.prUrl ?? ask.preview.prUrl;
  return {
    ...preview,
    ...(prUrl ? { prUrl } : {}),
    ...(reviewHeadSha ? { reviewHeadSha } : {}),
  };
}

/**
 * The drafts' `report` as the agent wrote it, when it names a run in the drafting run's dispatch
 * tree; otherwise the drafting run itself, so the card and its receipt resolve one review.
 */
export function draftsReportFrom<P extends QuestionPreview>(preview: P, projectId: string, run: DraftsRun, find: (runId: string) => DraftsRun | undefined): P {
  const tree = (candidate: DraftsRun) => candidate.dispatch?.rootRunId ?? candidate.id;
  const [refProject, refRun, extra] = preview.report?.split('/') ?? [];
  const named = refProject === projectId && refRun && extra === undefined ? find(refRun) : undefined;
  return named && tree(named) === tree(run) ? preview : { ...preview, report: `${projectId}/${run.id}` };
}

export async function askWithTaskDrafts<A extends Card>(ask: A, sources: readonly DraftsSource[], askedAt?: string): Promise<A> {
  // Recomputed on every read: a stored card never keeps an old lookup's verdict.
  const { draftsLookup: verdict, ...base } = ask as A & Pick<ManagerAsk, 'draftsLookup'>;
  const plain = verdict === undefined ? ask : base as A;
  const card = askedAt ? { ...plain, askedAt } : plain;
  const task = taskDraftReference(plain);
  if (task) {
    const source = sources.find((candidate) => candidate.projectId === task.projectId);
    const root = source?.runs().find((candidate) => candidate.id === task.runId);
    const found = source && root ? await treeDrafts(source, root, card) : undefined;
    return found ? { ...plain, preview: found.preview } : plain;
  }
  // A card about one PR with no task ref: the review trees whose run names that PR.
  const pr = prDraftReference(plain);
  if (pr !== undefined) {
    const lookup = await prDrafts(pr, sources, card);
    if (lookup.found) return { ...plain, preview: lookup.found.preview };
    if (lookup.gaveUp) return { ...plain, draftsLookup: 'ambiguous' };
  }
  const latest = latestTaskReviewAsk(plain, sources, askedAt);
  return bindReviewAskHead(latest ? { ...plain, preview: latest } : plain, sources);
}

/** The one PR a blind publishing card is about, from `about` alone, when it names no task. */
export function prDraftReference(card: Card): number | undefined {
  if (card.preview || taskRefs(card).size || !publishes(card)) return undefined;
  const prs = new Set((card.about ?? []).flatMap((ref) => 'pr' in ref ? [ref.pr] : []));
  return prs.size === 1 ? prs.values().next().value : undefined;
}

type TreeDrafts = { preview: QuestionPreview; at: string };

/**
 * The newest drafts in a review's dispatch tree (the root and the children it dispatched).
 * Runs are read newest first by their own metadata, so the first drafts found are the newest.
 */
async function treeDrafts(source: DraftsSource, root: DraftsRun, card: Card): Promise<TreeDrafts | undefined> {
  const runs = source.runs();
  const find = (id: string) => runs.find((candidate) => candidate.id === id);
  const tree = [root, ...runs.filter((candidate) => candidate.dispatch?.rootRunId === root.id && candidate.id !== root.id)]
    .sort((a, b) => draftsAt(b).localeCompare(draftsAt(a))).slice(0, 9);
  for (const run of tree) {
    // A dispatched child records no PR of its own: it reviewed its root's.
    const subject = run === root || runPullRequests(run).length ? run : {
      ...run, pullRequestUrl: root.pullRequestUrl, referencedPullRequestUrl: root.referencedPullRequestUrl, prRefs: root.prRefs, markerRefs: root.markerRefs,
    };
    const preview = await readTaskDrafts(source.projectId, source.dataDir, subject, card);
    if (!preview) continue;
    const own = isReviewPreview(preview) ? draftsReportFrom(preview, source.projectId, run, find) : preview;
    return { preview: bindReviewDraftHead(own, run, draftsTreeRoot(run, find)), at: draftsAt(run) };
  }
  return undefined;
}

const PR_DRAFT_TREES_MAX = 12;
const PR_DRAFTS_TTL_MS = 30_000;
const PR_DRAFTS_CACHE_MAX = 64;
type PrDraftsLookup = { found?: TreeDrafts; gaveUp?: true };
const prDraftsCache = new Map<string, { at: number; lookup: Promise<PrDraftsLookup> }>();

/** Whether a run's own metadata names PR `number` at all (before any repository check). */
function recordsPr(run: DraftsRun, number: number): boolean {
  return runPullRequests(run).some((url) => url.number === number)
    || (run.prRefs ?? []).some((ref) => ref.number === number)
    || run.markerRefs?.pr === number || reviewRunPrPin(run)?.number === number;
}

/**
 * Drafts for a card that names only its PR: every review tree, in any project, whose run records a
 * URL for that PR number (its repository may differ from the project's own). A run whose
 * repository is unknown never matches, and the same number in two repositories gives up.
 * Memoized per card and candidate set for a short while: every read of a blind card asks again.
 */
async function prDrafts(number: number, sources: readonly DraftsSource[], card: Card): Promise<PrDraftsLookup> {
  const trees = new Map<string, { source: DraftsSource; root: DraftsRun; at: string }>();
  const repos = new Map<string, string>();
  for (const source of sources) {
    const runs = source.runs();
    for (const run of runs) {
      if (!recordsPr(run, number)) continue;
      const rootId = run.dispatch?.rootRunId ?? run.id;
      const root = rootId === run.id ? run : runs.find((candidate) => candidate.id === rootId) ?? run;
      // A dispatched child that records no PR URL reviewed its root's.
      const own = runPullRequests(run);
      const urls = (own.length || root === run ? own : runPullRequests(root)).filter((url) => url.number === number);
      if (!urls.length) continue;
      for (const url of urls) repos.set(url.key, url.value);
      const key = `${source.projectId}/${root.id}`;
      const at = draftsAt(run);
      const known = trees.get(key);
      if (!known || at > known.at) trees.set(key, { source, root, at });
    }
  }
  if (!trees.size) return {};
  // The same number in two repositories is two PRs: the card cannot say which.
  if (repos.size > 1 || trees.size > PR_DRAFT_TREES_MAX) return { gaveUp: true };
  const [repoKey, repoUrl] = [...repos][0]!;
  const ordered = [...trees.entries()].sort(([, a], [, b]) => b.at.localeCompare(a.at));
  const memo = JSON.stringify([card.id, card.cardId, card.askedAt, card.about, repoKey, ordered.map(([key, tree]) => [key, tree.source.dataDir, tree.at])]);
  const now = Date.now();
  const cached = prDraftsCache.get(memo);
  if (cached && now - cached.at < PR_DRAFTS_TTL_MS) return cached.lookup;
  // Text chips are references: only `about` narrows which PR the drafts must target.
  const structured = { ...card, questions: [] };
  const lookup = (async (): Promise<PrDraftsLookup> => {
    // Trees newest first by their runs' own metadata: the first drafts found are the newest.
    for (const [, { source, root }] of ordered) {
      const found = await treeDrafts(source, root, structured);
      if (!found) continue;
      const target = reviewDraftPrKey(found.preview.prUrl);
      if (target && target !== reviewDraftPrKey(repoUrl)) continue;
      return { found: { ...found, preview: { ...found.preview, prUrl: found.preview.prUrl ?? repoUrl } } };
    }
    return {};
  })();
  for (const [key, entry] of prDraftsCache) if (now - entry.at >= PR_DRAFTS_TTL_MS) prDraftsCache.delete(key);
  if (prDraftsCache.size >= PR_DRAFTS_CACHE_MAX) prDraftsCache.delete(prDraftsCache.keys().next().value!);
  prDraftsCache.set(memo, { at: now, lookup });
  lookup.catch(() => prDraftsCache.delete(memo));
  return lookup;
}

/** When a run's drafts were written: its newest open preview ask, else when the run started. */
function draftsAt(run: DraftsRun): string {
  const asked = (run.asks ?? []).filter((ask) => !ask.closed && ask.preview).map((ask) => ask.askedAt).sort().at(-1);
  return asked ?? run.createdAt ?? '';
}
