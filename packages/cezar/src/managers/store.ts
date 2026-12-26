import {
  appendFileSync,
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, join } from 'node:path';
import { z } from 'zod';
import {
  managerActionRequestSchema,
  managerMessageSchema,
  managerPrWatchSchema,
  managerSchema,
  managerTaskSourceSchema,
  sanitizeAttachmentName,
  storedAttachmentExtension,
  type AttachmentInput,
  type Manager,
  type ManagerAsk,
  type ManagerAttachment,
  type ManagerMessage,
  type QuestionClosed,
} from '@open-mercato/cezar-contract';
import { collectSecretValues, CredentialPublication, redactDeep } from '../core/secret-redaction.ts';
import { assertCezarHomeWriteIsSandboxed, managersDir, managersPath } from '../paths.ts';
import { redactPreview } from '../runs/task-asks.ts';
import { atomicWriteJsonSync } from '../workspace/config.ts';

/**
 * `~/.cezar/managers.json` plus `~/.cezar/managers/<id>/` (spec 2026-10-31-managers § Model).
 *
 * Nothing is cached across calls except the chat tail, and that is re-synced from the file before
 * every read: `~/.cezar` is shared by every cezar process on the machine, so a second cockpit's
 * write must show up here without an event.
 */

const sessionMetaSchema = z
  .object({
    startedAt: z.string(),
    lastAt: z.string(),
    turns: z.number().int().min(0),
    contextTokens: z.number().int().min(0).optional(),
    /** The open cards this transcript was last shown in full (`openCardsDigest`). */
    cardsDigest: z.string().optional(),
  })
  .optional()
  .catch(undefined);

const checksHoldSchema = z.object({
  id: z.string(),
  action: managerActionRequestSchema,
  reason: z.string().optional(),
  sources: z.array(managerTaskSourceSchema).catch([]),
  since: z.number(),
  /** The held card had commits nobody judged: once checks finish it comes back as a card, never an automatic merge. */
  unjudged: z.literal(true).optional(),
});

/** A PR watch as stored: the public shape plus its fired keys (PR head + condition) and recent wakes. */
const prWatchStateSchema = managerPrWatchSchema.extend({
  fired: z.array(z.string()).catch([]),
  /** When its recent wakes were owed: at most `PR_WATCH_TURNS_PER_HOUR` an hour. */
  turns: z.array(z.string()).catch([]),
});
export type StoredPrWatch = z.infer<typeof prWatchStateSchema>;

const stateSchema = z
  .object({
    sessionId: z.string().optional().catch(undefined),
    /** Own transcripts: text a watch or job read must not be live in the next chat turn. */
    watchSessionId: z.string().optional().catch(undefined),
    jobSessionId: z.string().optional().catch(undefined),
    /** `runner|account` the session belongs to: a transcript does not follow either change. */
    sessionKey: z.string().optional().catch(undefined),
    /** Per transcript: when it started, its last turn, how many turns and how much context it holds
     *  (spec 2026-11-21-manager-short-sessions-and-memory § 2.2–2.3). */
    sessions: z.object({ chat: sessionMetaSchema, watch: sessionMetaSchema, job: sessionMetaSchema }).catch({}),
    lastCheckAt: z.string().optional().catch(undefined),
    /** Attention keys already spoken about, → when. A key that disappears is forgotten. */
    reported: z.record(z.string(), z.string()).catch({}),
    costUsd: z.number().min(0).catch(0),
    /** Highest `seq` the user has opened; -1 so a first message at seq 0 still counts as unread. */
    readSeq: z.number().int().min(-1).catch(-1),
    /** Replies still streaming at that read: at or under `readSeq`, yet unread once they settle. */
    readStreaming: z.array(z.string()).catch([]),
    watchFailures: z.number().int().min(0).catch(0),
    /** Diagnostics: the newest failed turn's cause, as the agent printed it. Never shown raw. */
    lastFailure: z
      .object({ at: z.string(), turn: z.string(), kind: z.string(), cause: z.string() })
      .optional()
      .catch(undefined),
    /** The one notice a run of failed watch checks keeps rewriting, rather than adding lines. */
    watchNoticeId: z.string().optional().catch(undefined),
    /** What the chat session has not heard yet (a decision, a question asked elsewhere). */
    notes: z.array(z.string()).catch([]),
    /** Dismissals the owning goal thread has yet to hear. Workspace chat keeps its own copy. */
    goalDismissals: z.array(z.object({ goalId: z.string(), messageId: z.string(), text: z.string() })).catch([]),
    /** Tasks this manager hears about, `<projectId>/<runId>` → since when (spec § Followed tasks). */
    follows: z.record(z.string(), z.object({
      at: z.string(),
      created: z.boolean().optional(),
      /** When its recent follow-up turns were owed: bounds a manager↔task ping-pong. */
      turns: z.array(z.string()).optional(),
      /** When its recent `cez task notify` turns were owed: a separate bound, so notifies never eat a settle's turn. */
      notifyTurns: z.array(z.string()).optional(),
      /** Ledgers of waits that asked nothing and got a follow-up turn: the manager handles them, not the user. */
      handedOff: z.array(z.string()).optional(),
      /** A routine's wait its linked manager took up: only waits post here, its settles arrive as routine reports. */
      waitsOnly: z.boolean().optional(),
    })).catch({}),
    /** Tasks it created, `<projectId>/<runId>` → when: kept past an unfollow (the Tasks table's manager facet). */
    created: z.record(z.string(), z.string()).catch({}),
    /** Followed-task events the follow-up turn has not taken up yet; `ledger` is the event's identity. */
    /** `goalId`: the goal that tracks the task, whose thread takes the turn (#2616 follow-up routing). */
    followups: z.array(z.object({
      ledger: z.string(), line: z.string(), goalId: z.string().optional().catch(undefined),
      // A turn-end park this follow-up takes: stamped `parkReportedAt` only once a turn really heard it (#3110).
      park: z.object({ projectId: z.string(), runId: z.string(), waitingSince: z.string() }).optional().catch(undefined),
    })).catch([]),
    /** Merges held while their PR's checks run (Merges › Wait for checks); survive a restart. */
    /** Per-entry salvage: one unreadable hold is dropped, the rest survive. */
    checksHolds: z.array(z.unknown()).catch([]).transform((entries) => entries.flatMap((entry) => {
      const parsed = checksHoldSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    })),
    /** PRs it watches (`cez-manager watch add`); salvaged per entry like `checksHolds`. */
    prWatches: z.array(z.unknown()).catch([]).transform((entries) => entries.flatMap((entry) => {
      const parsed = prWatchStateSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    })),
    /** The MCP servers the last Claude session reported (spec 2026-11-12-manager-connectors). */
    connectors: z
      .object({
        observedAt: z.string(),
        servers: z.array(z.object({ key: z.string(), name: z.string(), status: z.string(), tools: z.array(z.string()) })),
        claudeAiAbsentAt: z.string().optional().catch(undefined),
      })
      .optional()
      .catch(undefined),
    /** Bash commands the policy refused, newest first (spec 2026-10-31-managers, Safety). */
    bashDenials: z
      .array(z.object({ command: z.string(), reason: z.string(), at: z.string(), count: z.number().int().min(1) }))
      .catch([]),
    /** Chats the user sent while the workspace was paused (item-7d3375): stored, no turn; Resume runs them as one. */
    held: z
      .array(z.object({ goalId: z.string().optional(), text: z.string(), paths: z.array(z.string()), messageIds: z.array(z.string()) }))
      .catch([]),
    limitNotified: z.boolean().optional(),
    /** A usage limit's reset: no timed turn runs before it, then the chats it cut off replay. */
    resume: z
      .object({
        at: z.string(),
        /** The assistant messages showing the hint, cleared when it fires or is cancelled. */
        messageIds: z.array(z.string()),
        /** Goal-thread replies showing the hint, with their goal so clearing is a direct lookup. */
        goalMessages: z.array(z.object({ goalId: z.string(), messageId: z.string() })).optional(),
        chat: z.object({ text: z.string(), paths: z.array(z.string()), messageIds: z.array(z.string()) }).optional(),
        goalChats: z.array(z.object({ goalId: z.string(), text: z.string(), paths: z.array(z.string()), messageIds: z.array(z.string()) })).optional(),
      })
      .optional()
      .catch(undefined),
    /** The last limit-only reply: an automatic retry that hits the limit again updates it, not a new one. */
    lastLimit: z.object({
      messageId: z.string(),
      goalId: z.string().optional(),
      /** The typed messages it answered; absent for an automatic turn. Only their replay may reuse it. */
      chat: z.array(z.string()).optional(),
    }).optional().catch(undefined),
    /** The chat a rejected login cut off (spec 2026-11-18-inline-account-reconnect): a reconnect
     *  of that account replays it once. Cleared by the next chat turn either way. */
    authRetry: z
      .object({
        messageId: z.string(),
        chat: z.object({ text: z.string(), paths: z.array(z.string()), messageIds: z.array(z.string()) }),
      })
      .optional()
      .catch(undefined),
    /** `authRetry` for goal chats: one per goal. */
    goalAuthRetries: z
      .array(z.object({
        goalId: z.string(),
        messageId: z.string(),
        chat: z.object({ text: z.string(), paths: z.array(z.string()), messageIds: z.array(z.string()) }),
      }))
      .optional()
      .catch(undefined),
    /** The agent chain (spec 2026-11-25-manager-agent-chain): the row answering now and the rows that cannot. */
    chain: z
      .object({
        /** Absent = #1. */
        active: z.object({ slot: z.number().int().min(0).max(3), reason: z.string(), since: z.string() }).optional(),
        /** `runner|account` → why that row is skipped and until when. */
        holds: z.record(z.string(), z.object({
          until: z.string(),
          reason: z.enum(['usage-limit', 'held', 'auth', 'billing', 'missing-cli']),
          streak: z.number().int().min(1).optional(),
          accountKey: z.string().optional(),
          guessed: z.literal(true).optional(),
        })).catch({}),
      })
      .optional()
      .catch(undefined),
    /** Transcripts of the other chain rows, by session key: going back resumes a still-young one. */
    parkedSessions: z
      .record(z.string(), z.object({
        sessionId: z.string().optional(),
        watchSessionId: z.string().optional(),
        jobSessionId: z.string().optional(),
        sessions: z.object({ chat: sessionMetaSchema, watch: sessionMetaSchema, job: sessionMetaSchema }).catch({}),
        /** The chat's last seq when it was parked: a reply after it means the transcript missed turns. */
        parkedSeq: z.number().int().optional(),
      }))
      .optional()
      .catch(undefined),
  })
  .passthrough();

export type ManagerState = z.infer<typeof stateSchema>;

const EMPTY_STATE = (): ManagerState => stateSchema.parse({});

const managersFileSchema = z.object({ managers: z.array(z.unknown()).catch([]) }).passthrough();

interface Row {
  raw: Record<string, unknown>;
  manager?: Manager;
}

/** A newer cezar's keys survive an older one: only the keys this version knows are overwritten. */
function mergeRow(row: Row): Record<string, unknown> {
  if (!row.manager) return row.raw;
  const extras = Object.fromEntries(Object.entries(row.raw).filter(([key]) => !(key in managerSchema.shape)));
  return { ...extras, ...row.manager };
}

class ChatLog {
  private readonly messages = new Map<string, ManagerMessage>();
  private offset = 0;
  private tail = '';

  constructor(
    private readonly path: string,
    private readonly warn: (message: string) => void,
  ) {}

  /** Read what was appended since last time, by anyone. Unparseable lines are skipped. */
  private sync(): void {
    let fd: number;
    try {
      fd = openSync(this.path, 'r');
    } catch {
      return;
    }
    try {
      const { size } = fstatSync(fd);
      if (size < this.offset) {
        this.messages.clear();
        this.offset = 0;
        this.tail = '';
      }
      if (size === this.offset) return;
      const buffer = Buffer.alloc(size - this.offset);
      readSync(fd, buffer, 0, buffer.length, this.offset);
      this.offset = size;
      const lines = `${this.tail}${buffer.toString('utf8')}`.split('\n');
      this.tail = lines.pop() ?? '';
      let corrupt = 0;
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = managerMessageSchema.safeParse(JSON.parse(line));
          if (parsed.success) this.messages.set(parsed.data.id, parsed.data);
          else corrupt += 1;
        } catch {
          corrupt += 1;
        }
      }
      if (corrupt > 0) this.warn(`[cezar] ${this.path}: skipped ${corrupt} unreadable line(s)`);
    } finally {
      closeSync(fd);
    }
  }

  all(): ManagerMessage[] {
    this.sync();
    return [...this.messages.values()].sort((a, b) => a.seq - b.seq);
  }

  get(id: string): ManagerMessage | undefined {
    this.sync();
    return this.messages.get(id);
  }

  nextSeq(): number {
    this.sync();
    let max = -1;
    for (const message of this.messages.values()) if (message.seq > max) max = message.seq;
    return max + 1;
  }

  /** The newest write of an id wins on replay, so a replace is one more appended line. */
  persist(message: ManagerMessage): void {
    this.sync();
    assertCezarHomeWriteIsSandboxed(this.path);
    appendFileSync(this.path, `${JSON.stringify(message)}\n`, { encoding: 'utf8', mode: 0o600 });
    this.messages.set(message.id, message);
  }

  /** A streaming frame: visible to this process now, written when the turn settles. */
  setLive(message: ManagerMessage): void {
    this.messages.set(message.id, message);
  }
}

export class ManagerStore {
  private readonly logs = new Map<string, ChatLog>();
  private readonly warned = new Set<string>();
  private readonly secrets = collectSecretValues();
  private readonly hostPublication = this.createPublication();

  constructor(private readonly warn: (message: string) => void = (message) => console.warn(message)) {}

  private warnOnce(message: string): void {
    if (this.warned.has(message)) return;
    this.warned.add(message);
    this.warn(message);
  }

  private readRows(): { file: Record<string, unknown>; rows: Row[]; corrupt: boolean } {
    const path = managersPath();
    if (!existsSync(path)) return { file: {}, rows: [], corrupt: false };
    let parsed: z.infer<typeof managersFileSchema>;
    try {
      parsed = managersFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    } catch {
      this.warnOnce(`[cezar] ${path} is unreadable; managers start empty`);
      return { file: {}, rows: [], corrupt: true };
    }
    const { managers, ...file } = parsed;
    const rows = managers.flatMap((entry): Row[] => {
      if (typeof entry !== 'object' || entry === null) return [];
      const result = managerSchema.safeParse(entry);
      if (!result.success) this.warnOnce(`[cezar] ${path}: skipped an invalid manager entry`);
      return [{ raw: entry as Record<string, unknown>, ...(result.success ? { manager: result.data } : {}) }];
    });
    return { file, rows, corrupt: false };
  }

  list(): Manager[] {
    return this.readRows().rows.flatMap((row) => (row.manager ? [row.manager] : []));
  }

  get(id: string): Manager | undefined {
    return this.list().find((manager) => manager.id === id);
  }

  /** Read-modify-write in one tick, atomic rename. A corrupt file is kept aside, never overwritten. */
  mutate(change: (managers: Manager[]) => Manager[]): Manager[] {
    const { file, rows, corrupt } = this.readRows();
    const path = managersPath();
    if (corrupt) renameSync(path, `${path}.corrupt-${Date.now()}`);
    const invalid = rows.filter((row) => !row.manager);
    const byId = new Map(rows.flatMap((row) => (row.manager ? [[row.manager.id, row] as const] : [])));
    const next = change(rows.flatMap((row) => (row.manager ? [row.manager] : [])));
    atomicWriteJsonSync(path, {
      ...file,
      managers: [...next.map((manager) => mergeRow({ raw: byId.get(manager.id)?.raw ?? {}, manager })), ...invalid.map(mergeRow)],
    });
    return next;
  }

  update(id: string, change: (manager: Manager) => Manager): Manager | undefined {
    let updated: Manager | undefined;
    this.mutate((managers) => managers.map((manager) => (manager.id === id ? (updated = change(manager)) : manager)));
    return updated;
  }

  dir(id: string): string {
    return join(managersDir(), id);
  }

  attachmentsDir(id: string): string {
    return join(this.dir(id), 'attachments');
  }

  /** Keeps the bytes on disk; the chat file only names them. */
  saveAttachment(id: string, attachment: AttachmentInput, seq: number): { saved: ManagerAttachment; path: string } {
    const dir = this.attachmentsDir(id);
    assertCezarHomeWriteIsSandboxed(dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const name = attachment.name ? sanitizeAttachmentName(attachment.name, attachment.mediaType) : null;
    const file = `pasted-${seq}-${randomBytes(4).toString('hex')}.${storedAttachmentExtension(attachment.mediaType, name ?? undefined)}`;
    const path = join(dir, file);
    writeFileSync(path, Buffer.from(attachment.data, 'base64'), { mode: 0o600 });
    return { saved: { file, mediaType: attachment.mediaType, ...(name ? { name } : {}) }, path };
  }

  /** The agent's cwd. Created on demand: deleting the directory loses history, never a turn. */
  workdir(id: string): string {
    const dir = join(this.dir(id), 'workdir');
    assertCezarHomeWriteIsSandboxed(dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  /** The one place a Claude manager may Write: files it hands to a task with `--file`. */
  filesDir(id: string): string {
    const dir = join(this.workdir(id), 'files');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  /** Reads never create the directory: a read racing a delete must not bring the manager back. */
  private log(id: string): ChatLog {
    let log = this.logs.get(id);
    if (!log) {
      log = new ChatLog(join(this.dir(id), 'chat.ndjson'), (message) => this.warnOnce(message));
      this.logs.set(id, log);
    }
    return log;
  }

  private ensureDir(id: string): void {
    assertCezarHomeWriteIsSandboxed(this.dir(id));
    mkdirSync(this.dir(id), { recursive: true, mode: 0o700 });
    try {
      chmodSync(this.dir(id), 0o700);
    } catch {
      // best effort on filesystems without modes
    }
  }

  messages(id: string): ManagerMessage[] {
    return this.log(id).all();
  }

  message(id: string, messageId: string): ManagerMessage | undefined {
    return this.log(id).get(messageId);
  }

  nextSeq(id: string): number {
    return this.log(id).nextSeq();
  }

  createPublication(): CredentialPublication {
    return new CredentialPublication(this.secrets);
  }

  /** Apply the same text policy to live and durable messages while keeping routing values intact. */
  publishableMessage(message: ManagerMessage, publication = this.hostPublication): ManagerMessage {
    const text = (value: string) => publication.redactText(value);
    const optionalText = (value: string | undefined) => value === undefined ? undefined : text(value);
    if (message.kind === 'action') {
      const action = message.action;
      let safeAction: typeof action;
      switch (action.type) {
        case 'add-job':
          safeAction = { ...action, name: text(action.name).slice(0, 80), prompt: text(action.prompt).slice(0, 20_000) };
          break;
        case 'enable-automation':
          safeAction = { ...action, name: optionalText(action.name)?.slice(0, 1000), summary: optionalText(action.summary)?.slice(0, 20_000) };
          break;
        case 'merge-pr':
          safeAction = { ...action, title: optionalText(action.title)?.slice(0, 1000) };
          break;
        case 'connector-call':
          safeAction = { ...action, connectorName: optionalText(action.connectorName)?.slice(0, 200), args: publication.redactValue(action.args) };
          break;
        case 'split':
          safeAction = {
            ...action, title: text(action.title).slice(0, 160), text: optionalText(action.text)?.slice(0, 20_000),
            goalTitle: optionalText(action.goalTitle)?.slice(0, 160), targetTitle: optionalText(action.targetTitle)?.slice(0, 160),
          };
          break;
        case 'handoff':
          safeAction = {
            ...action, title: text(action.title).slice(0, 160), text: text(action.text).slice(0, 20_000),
            goalTitle: optionalText(action.goalTitle)?.slice(0, 160), workspaceName: optionalText(action.workspaceName)?.slice(0, 200),
          };
          break;
        case 'complete-goal':
          safeAction = { ...action, goalTitle: text(action.goalTitle).slice(0, 160), evidence: text(action.evidence).slice(0, 2000) };
          break;
        case 'goal-proposal':
          safeAction = {
            ...action, title: text(action.title).slice(0, 160), text: optionalText(action.text)?.slice(0, 20_000),
            goalTitle: optionalText(action.goalTitle)?.slice(0, 160), workspaceName: optionalText(action.workspaceName)?.slice(0, 200),
            failure: optionalText(action.failure)?.slice(0, 200),
            tasks: action.tasks?.map((task) => ({ ...task, title: text(task.title).slice(0, 200), fromGoalTitle: text(task.fromGoalTitle).slice(0, 160) })),
          };
          break;
        case 'cleanup-goals':
          safeAction = {
            ...action,
            goalTitles: action.goalTitles?.map((title) => text(title).slice(0, 160)),
            targetGoalTitle: optionalText(action.targetGoalTitle)?.slice(0, 160),
          };
          break;
      }
      return {
        ...message, action: safeAction, reason: optionalText(message.reason), result: optionalText(message.result),
        ...(message.mergeError ? { mergeError: { ...message.mergeError, reason: text(message.mergeError.reason).slice(0, 1000) } } : {}),
      };
    }
    if (message.kind === 'assistant') {
      const redactAsk = (ask: ManagerAsk): ManagerAsk => ({
        ...ask,
        preview: ask.preview && redactPreview(ask.preview, text),
        questions: ask.questions.map((question) => ({
          ...question, header: text(question.header), question: text(question.question),
          options: question.options.map((option) => ({
            ...option, label: text(option.label), description: optionalText(option.description),
          })),
        })),
      });
      const redactClose = (closed: QuestionClosed): QuestionClosed => ({
        ...closed, detail: optionalText(closed.detail)?.slice(0, 300),
        answer: optionalText(closed.answer)?.slice(0, 4000),
      });
      return {
        ...message, text: text(message.text), ask: message.ask && redactAsk(message.ask),
        headline: optionalText(message.headline), error: optionalText(message.error),
        askAnswer: optionalText(message.askAnswer), jobName: optionalText(message.jobName),
        askClosed: message.askClosed && redactClose(message.askClosed),
        askStale: message.askStale && { ...message.askStale, detail: text(message.askStale.detail).slice(0, 300) },
        stackedAsks: message.stackedAsks?.map(({ ask, closed }) => ({ ask: redactAsk(ask), closed: redactClose(closed) })),
        commands: (message.commands ?? []).map((command) => ({
          ...command, tool: text(command.tool), summary: text(command.summary), output: optionalText(command.output),
        })),
      };
    }
    if (message.kind === 'user' && message.attachments) {
      return {
        ...message, text: text(message.text),
        attachments: message.attachments.map((file) => ({ ...file, name: optionalText(file.name) })),
      };
    }
    return { ...message, text: text(message.text) };
  }

  persistMessage(id: string, message: ManagerMessage, publication = this.hostPublication): ManagerMessage {
    const clean = this.publishableMessage(message, publication);
    this.ensureDir(id);
    this.log(id).persist(clean);
    return clean;
  }

  setLiveMessage(id: string, message: ManagerMessage, publication = this.hostPublication): ManagerMessage {
    const clean = this.publishableMessage(message, publication);
    this.log(id).setLive(clean);
    return clean;
  }

  state(id: string): ManagerState {
    const path = join(this.dir(id), 'state.json');
    if (!existsSync(path)) return EMPTY_STATE();
    try {
      return stateSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    } catch {
      this.warnOnce(`[cezar] ${path} is unreadable; starting from an empty manager state`);
      return EMPTY_STATE();
    }
  }

  updateState(id: string, change: (state: ManagerState) => ManagerState): ManagerState {
    const next = change(this.state(id));
    atomicWriteJsonSync(join(this.dir(id), 'state.json'), next);
    return next;
  }

  /** Replace a manager's chat log (used by workspace merge & undo). */
  rewriteMessages(id: string, messages: readonly ManagerMessage[]): void {
    this.ensureDir(id);
    const path = join(this.dir(id), 'chat.ndjson');
    assertCezarHomeWriteIsSandboxed(path);
    const lines = messages.map((message) => JSON.stringify(redactDeep(message, this.secrets)));
    // tmp + rename: a crash mid-write must not truncate the chat.
    const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, lines.length > 0 ? `${lines.join('\n')}\n` : '', { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, path);
    this.logs.delete(id);
  }

  /** The attachment files a manager keeps on disk. */
  attachmentFiles(id: string): string[] {
    const dir = this.attachmentsDir(id);
    return existsSync(dir) ? readdirSync(dir) : [];
  }

  /**
   * Copies attachments (all, or the named ones) into another manager's directory so chat lines that
   * moved with a merge or goal move still resolve (#2616 review). A name already there is kept.
   */
  copyAttachments(fromId: string, toId: string, files?: Iterable<string>): void {
    const from = this.attachmentsDir(fromId);
    const names = files ? [...new Set(files)] : this.attachmentFiles(fromId);
    const to = this.attachmentsDir(toId);
    for (const name of names) {
      if (name !== basename(name)) continue;
      const src = join(from, name);
      const dest = join(to, name);
      if (!existsSync(src) || existsSync(dest)) continue;
      assertCezarHomeWriteIsSandboxed(dest);
      mkdirSync(to, { recursive: true, mode: 0o700 });
      copyFileSync(src, dest);
    }
  }

  /** Write a full manager state snapshot (used by workspace merge undo). */
  writeState(id: string, state: ManagerState): void {
    this.ensureDir(id);
    atomicWriteJsonSync(join(this.dir(id), 'state.json'), state);
  }

  removeFiles(id: string): void {
    this.logs.delete(id);
    assertCezarHomeWriteIsSandboxed(this.dir(id));
    rmSync(this.dir(id), { recursive: true, force: true });
  }
}
