import type { QuestionPreview, RunEvent, RunStatus, Runner } from '@open-mercato/cezar-api-client'
import { runItemKey } from '@/api/run-events'
import { stripChatDirectives } from '@/components/chat/chat-protocol'
import { isOutdatedBackendError } from '@/lib/agent-errors'
import {
  questionPreviewSchema,
  runnerSchema,
  toolDisplay,
  type PlanEntry,
  type PlanStatus,
  type QuestionClosed,
  type StopReason,
  type UiAskQuestion,
  type UiItem,
  type UiToolItem,
} from '@open-mercato/cezar-api-client'

/**
 * The thread reducer: folds one run's ordered event list (`useRunEvents` — v1 lines and
 * protocol-v2 events over one `seq` clock) into renderable turns. Pure and total: called with
 * the full list on every render, it must never throw on a malformed line — one bad event costs
 * one event.
 *
 * Protocol v2 (`item.*`, `turn.*`, `plan.updated`) is primary. v1 lines fill two roles:
 *
 *  - Lines with NO v2 counterpart always render: `user-message` (the engine writes user turns
 *    as v1 only), `note`/`lifecycle` (dim lines), `error` (danger), `image` (persisted URL —
 *    the v2 `image` twin carries raw base64 and never reaches the file), `check-output`
 *    (check steps spawn no agent session, so v1 is all there is).
 *  - Item-ish lines (`text`, `tool-call`, `tool-result`) are a FALLBACK for old runs recorded
 *    before the v2 emitters existed. THE MIXED-FILE DEDUP RULE: within a turn, v2 wins — once
 *    any `item.*` event has been seen in the current turn, v1 item-ish lines are skipped, and
 *    any already-synthesized v1 items in that turn are dropped. This is grounded in the real
 *    wire order: the RunManager persists the mapper's v2 events *before* the v1 twin of the
 *    same content (observed in R2 dry-run transcripts: `item.completed` at seq N, its `text`
 *    twin at seq N+1), so the drop path also covers live streams, and the buffer-then-drop
 *    handles any interleaving the other way.
 *
 * v1-synthesized tool items are honest about what v1 knows: `running` on `tool-call`,
 * `completed` on `tool-result` — v1 has no failure/declined signal, so none is invented.
 */

/** A dim/danger transcript line (v1 note/lifecycle/error, v2 non-fatal session.error). */
export interface ThreadNote {
  kind: 'note'
  id: string
  text: string
  /** `info`: an event the user should notice without alarm — another agent taking a task over. */
  tone: 'dim' | 'danger' | 'info'
  /** Harness phase headings and driver commentary retain individual rows across history pages. */
  marker?: 'step-start' | 'driver-note'
  /** Long historical harness failures stay available without repeating the handoff's error dump. */
  detailsLabel?: string
  /** Only a boundary arriving after completion follows this turn's finish. */
  afterTurnEnd?: boolean
  action?: 'install-skills'
  skillNames?: string[]
}

/** An image the run persisted (v1 `image` line: served from `/api/runs/:id/images/…`). */
export interface ThreadImage {
  kind: 'image'
  id: string
  url: string
  name?: string
}

/**
 * A structured AskUser question the agent posed via `CEZ:ASK` (#473, v2
 * `ask.requested`). The cockpit renders it as clickable option chips. It closes on the
 * server's `ask.closed` (Questions inbox spec), so a reloaded thread draws the same state.
 */
/** A wire preview worth drawing; the server validated it, this only guards a corrupt line. */
const isPreview = (value: unknown): value is QuestionPreview =>
  questionPreviewSchema.safeParse(value).success

export interface ThreadAsk {
  kind: 'ask'
  id: string
  questions: UiAskQuestion[]
  resolved: boolean
  answer?: string
  /** Why it closed, from `ask.closed`. Absent on a recording made before that event existed. */
  closed?: Pick<QuestionClosed, 'reason' | 'detail' | 'replacedBy' | 'answer' | 'answeredIn'> & { at?: string }
  /** A workflow gate/question rather than the agent (spec 2026-09-30-workflow-node-editor). */
  fromWorkflow?: boolean
  /** What a publishing question would publish (`ask.requested`'s preview). */
  preview?: QuestionPreview
}

/** A persisted, cezar-owned recovery marker for a provider's runtime authentication failure. */
export interface ThreadProviderAuthRequired {
  kind: 'provider-auth-required'
  id: string
  provider: Runner
  authFailureId: string
  /** The named agent account the rejection came from; absent for the default login. */
  profileId?: string
  /** Absent = the live reconnect card. `older`: a later rejection on the same account draws it;
   *  `reconnected`: the account came back and the run resumed (spec 2026-11-18-inline-account-reconnect). */
  state?: 'older' | 'reconnected'
  /** When the run resumed after the reconnect. */
  reconnectedAt?: string
}

/** Offered after an agent error saying its CLI is too old ("1.18.0 or newer is required"). */
export interface ThreadAgentUpdateRequired {
  kind: 'agent-update-required'
  id: string
  provider: ThreadProviderAuthRequired['provider']
}

type ScopedItem = UiItem & {
  /** The item's own event scope, independent of its turn. */
  sourceKey?: string
  parentSourceKey?: string
}

export type ThreadEntry =
  | ScopedItem
  | ThreadNote
  | ThreadImage
  | ThreadAsk
  | ThreadProviderAuthRequired
  | ThreadAgentUpdateRequired

export interface ThreadTurn {
  /** Stable source-derived render key. The opening event sequence survives prepended pages;
   *  ordinal fallback exists only for malformed legacy content with no boundary event. */
  id: string
  /** The protocol-v2 turnId, once known. */
  turnId?: string
  /** The phase and concurrent reviewer owning this turn. */
  stepId?: string
  sessionKey?: string
  /** The v1 `user-message` that opened this turn. The FIRST turn usually has none — the initial
   *  prompt is the run's `task`, which the view renders from the run record. `ts` is when that
   *  line was persisted (#941). */
  userMessage?: { text: string; imageCount: number; images: string[]; ts?: string }
  /** Explicit harness queue intent distinguishes a pending message from Continue. */
  queued?: boolean
  /** Wall clock of the event that OPENED this turn — the `user-message` line when there is one,
   *  otherwise `turn.started` (#941). First stamp wins, so the v1 line and the v2 event that
   *  follow each other for the same turn produce one coherent start rather than two. This is the
   *  left-hand side of the turn duration. */
  startedAt?: string
  /** Compact history can omit the reviewer start needed to exclude old runs. */
  lastActivityAt?: string
  items: ThreadEntry[]
  /** Latest `plan.updated` snapshot seen during this turn (full-replacement semantics). */
  planEntries?: PlanEntry[]
  completed?: { stopReason: StopReason; costUsd?: number; ts?: string }
  /** Session closure can arrive without a turn completion. */
  sessionEnded?: { reason: StopReason; message?: string; ts?: string }
}

export interface ThreadState {
  turns: ThreadTurn[]
  /** v2 `session.ended` — the last one wins (each step runs its own session). */
  sessionEnded?: { reason: StopReason; message?: string }
  /** Wall clock of the newest stamped event — any kind, deltas included. The live Working…
   *  indicator reads it as "last activity", so a quiet session is told apart from a busy one. */
  lastEventAt?: string
  /** The newest `session.started.model` — the actual model of a run recorded before
   *  `RunRecord.actualModel` existed. */
  sessionModel?: string
}

export interface ThreadReduceOptions {
  /** The current assistant turn can still be streaming a directive. */
  activeTurn?: boolean
  /** The run's runner, naming an outdated-CLI error raised before any `session.started`. */
  runner?: string
  /** A harness run's step names by id: its phases share turns, so each phase boundary gets a
   *  divider labelled with the phase. Absent for every other run, whose transcript has none. */
  stepNames?: ReadonlyMap<string, string>
  /** Only a complete history window can label its first phase. */
  atHistoryStart?: boolean
  /** A harness run: its phase sessions never render an ask card, so a cardless `CEZ:ASK` reads as
   *  its questions (user reports 2026-07-27/28). Every other run keeps the raw fallback (#757). */
  askAsProse?: boolean
  /** The run record's `asks` (`[]` for a record without any). An ask it does not track and the
   *  stream never closes (a pre-inbox card, a graph gate, a native ask) keeps the old rule: the
   *  next user message closes it. Absent (record not loaded): no ask is read as legacy. */
  trackedAsks?: ReadonlyArray<{ requestId: string }>
}

/** What the strip under the thread says. Pure so the mapping is table-testable. */
export type ThreadFooter =
  | { state: 'waiting' }
  | { state: 'closed'; label: string; tone: 'dim' | 'danger' }
  | null

/**
 * The plan the dock shows: the LATEST snapshot across all turns (full-replacement semantics —
 * every `plan.updated` supersedes everything before it, including one from an earlier turn).
 * An empty latest snapshot is returned as-is: it replaced the plan with nothing, which is not
 * the same as never having had one.
 */
export function latestPlanEntries(state: ThreadState): PlanEntry[] | undefined {
  for (let i = state.turns.length - 1; i >= 0; i -= 1) {
    const entries = state.turns[i]!.planEntries
    if (entries !== undefined) return entries
  }
  return undefined
}

/**
 * Every file path the run's tool items are known to have touched (edit diffs + read/edit
 * locations), most recently touched first — TODAY'S source for the composer's `@` mentions.
 * R5's `/files` API replaces this with a worktree-wide search through the same composer seam
 * (`getMentionCandidates`); this stays as the offline-honest fallback.
 */
export function threadFilePaths(state: ThreadState): string[] {
  const seen: string[] = []
  for (const turn of state.turns) {
    for (const item of turn.items) {
      if (item.kind !== 'tool') continue
      for (const location of item.locations ?? []) seen.push(location.path)
      for (const diff of item.diffs ?? []) seen.push(diff.path)
    }
  }
  // Later mention beats earlier: keep each path's LAST occurrence, then newest first.
  const deduped: string[] = []
  for (let i = seen.length - 1; i >= 0; i -= 1) {
    if (!deduped.includes(seen[i]!)) deduped.push(seen[i]!)
  }
  return deduped
}

const FAILURE_PREFIX = /^(?:continue failed|run failed|run stopped|step (?:"[^"]+"|\S+) failed)(?: — |: )/

/** `CodexToolPolicyError`'s refusal: it is decided before the model starts, so every step repeats it. */
const PRE_TURN_REFUSAL = /no model turn was started/

/** Engine failure summaries wrap the provider text; compare the detail, not its wrapper. */
function failureText(text: string): string {
  let detail = text.trim()
  while (FAILURE_PREFIX.test(detail)) detail = detail.replace(FAILURE_PREFIX, '').trim()
  return detail
}

export function threadFooter(
  status: RunStatus,
  error?: string,
  awaitingAnswer = false,
  idleClosed = false,
  thread?: ThreadState,
  cancel?: { reason?: string | undefined; by?: string | undefined },
): ThreadFooter {
  switch (status) {
    case 'waiting':
      return { state: 'waiting' }
    case 'failed':
      // The session closed on an unanswered question: the header says "needs you", so the footer
      // must not announce a failure — the answer is the way forward, not a retry.
      if (awaitingAnswer) {
        return { state: 'closed', tone: 'dim', label: 'Session closed — waiting for your answer, which reopens it' }
      }
      // Legacy idle close: housekeeping, so it reads like `done` (spec 2026-11-04-idle-closed-attention-state).
      if (idleClosed) {
        return { state: 'closed', tone: 'dim', label: 'Session closed' }
      }
      const alreadyShown = error && thread?.turns.at(-1)?.items.some((item) =>
        item.kind === 'note' && (item.tone === 'danger' || FAILURE_PREFIX.test(item.text)) &&
        failureText(item.text) === failureText(error),
      )
      return { state: 'closed', tone: 'danger', label: error && !alreadyShown ? `Session failed — ${error}` : 'Session failed' }
    case 'review':
      return { state: 'closed', tone: 'dim', label: 'Session closed — waiting for your review' }
    case 'cancelled':
      // A manager's `task cancel` says why (spec 2026-10-31-managers).
      if (cancel?.reason || cancel?.by) {
        return { state: 'closed', tone: 'dim', label: `Cancelled${cancel.by ? ` by ${cancel.by}` : ''}${cancel.reason ? ` — ${cancel.reason}` : ''}` }
      }
      return { state: 'closed', tone: 'dim', label: 'Session closed' }
    case 'done':
      return { state: 'closed', tone: 'dim', label: 'Session closed' }
    default:
      // queued/running: the stream itself is the status.
      return null
  }
}

// ---- internals ----------------------------------------------------------------------------

/** `origin` is fold-internal: it is what lets the mixed-file rule drop exactly the v1-derived
 *  items and nothing else when a turn turns out to be v2-covered. */
interface DraftEntry {
  origin: 'v1' | 'v2' | 'meta'
  entry: ThreadEntry
  failure?: { message: string; stepId: unknown; summary: boolean }
}

interface DraftTurn {
  id: string
  turnId?: string
  stepId?: string
  userMessage?: { text: string; imageCount: number; images: string[]; ts?: string }
  startedAt?: string
  lastActivityAt?: string
  entries: DraftEntry[]
  planEntries?: PlanEntry[]
  completed?: { stopReason: StopReason; costUsd?: number; ts?: string }
  sessionEnded?: ThreadTurn['sessionEnded']
  /** True once any v2 `item.*` event landed in this turn — the dedup latch. */
  v2Items: boolean
  /** The concurrent council session this turn belongs to, when it has one. */
  sessionKey?: string
  /** Later council activity distinguishes a queued message from Continue. */
  councilAfterMessage?: boolean
  /** Explicit queue intent survives partial history windows. */
  queuedForPhase?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/**
 * A wall-clock stamp the thread is willing to render (#941). `ts` is required on the wire and
 * has always been written, but `runEventSchema` is deliberately loose and NDJSON transcripts are
 * plain files people edit — so an absent, non-string or unparseable stamp becomes `undefined`
 * here, and the turn renders exactly as it did before rather than printing `Invalid Date`.
 *
 * `parse()` in `thread-time.tsx` applies the same test at the render layer and returns the `Date`;
 * this one keeps the string, because the reduced thread carries stamps rather than formats them.
 */
function stamp(value: unknown): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined
  return Number.isFinite(new Date(value).getTime()) ? value : undefined
}

function providerId(value: unknown): ThreadProviderAuthRequired['provider'] | undefined {
  const parsed = runnerSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

const CLOSE_REASONS: ReadonlySet<string> = new Set<QuestionClosed['reason']>(['answered', 'dismissed', 'replaced', 'retracted', 'expired', 'ended', 'pr-ended'])
const isCloseReason = (value: string | undefined): value is QuestionClosed['reason'] => value !== undefined && CLOSE_REASONS.has(value)

const isAskQuestion = (value: unknown): value is UiAskQuestion =>
  isRecord(value) && typeof value.header === 'string' && Array.isArray(value.options)

/** `CEZ:ASK-CLOSE` lines (#2310): the server strips them from the v1 twin, so the v2 copy must
 *  lose them too or the dedup misses and the reply renders twice. Mirrors `stripAskCloseMarkers`. */
function withoutAskCloseLines(text: string): string {
  if (!text.includes('CEZ:ASK-CLOSE')) return text
  return text
    .replace(/^[ \t]*CEZ:ASK-CLOSE[ \t]+\S{1,64}(?:[ \t]+[^\n]*?)?[ \t]*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()
}

/** End index (exclusive) of the balanced `{…}` opening `text`, strings respected; else undefined. */
function jsonObjectEnd(text: string): number | undefined {
  let depth = 0
  let inString = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (ch === '\\') i += 1
      else if (ch === '"') inString = false
    } else if (ch === '"') inString = true
    else if (ch === '{') depth += 1
    else if (ch === '}' && --depth === 0) return i + 1
  }
  return undefined
}

/** Every line-opening `CEZ:ASK {…}` whose payload is JSON, stacked ones included, the way the
 *  server's `splitAskMarkers` reads them; a broken line or a mid-sentence mention stays
 *  (review of #2616: the old regex ran from the FIRST `CEZ:ASK` and hid everything after it). */
function stripAskCardLines(text: string): string {
  if (!text.includes('CEZ:ASK')) return text
  const marker = /(^|\n)[ \t]*CEZ:ASK[ \t]+(?=\{)/g
  const kept: string[] = []
  let from = 0
  for (let match = marker.exec(text); match; match = marker.exec(text)) {
    const start = match.index + match[0].length
    const end = jsonObjectEnd(text.slice(start))
    if (end === undefined) continue
    try {
      JSON.parse(text.slice(start, start + end))
    } catch {
      continue
    }
    kept.push(text.slice(from, match.index))
    from = start + end
    marker.lastIndex = from
  }
  if (kept.length === 0) return text
  kept.push(text.slice(from))
  // Each removed card takes the blank lines around it; what is left joins as paragraphs.
  return kept
    .map((part, i) => (i === 0 ? part.trimEnd() : part.replace(/^\s*\n/, '').trimEnd()))
    .filter(Boolean)
    .join('\n\n')
}

/** Normalize for replay deduplication using the same marker stripping as historical v1 text. */
function textForLegacyMatch(text: string): string {
  const trailing = stripAskCardLines(withoutAskCloseLines(text)
    .replace(/\s*CEZ:DONE\s*$/, '')
    .replace(/\s*CEZ:MONITORING\s*$/, ''))
  if (!trailing.includes('CEZ:')) return trailing
  return trailing
    .split('\n')
    .filter((line) => !/^CEZ:(?:PR=\d+|ISSUE=\d+|TITLE=.+)\s*$/.test(line))
    .join('\n')
}

function askMarkerAsProse(trailing: string): string | null {
  const match = /CEZ:ASK[ \t]+(\{[\s\S]*\})\s*$/.exec(trailing.trimEnd())
  if (!match) return null
  let raw: unknown
  try {
    raw = JSON.parse(match[1]!)
  } catch {
    return null
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const questions = (raw as { questions?: unknown }).questions
  if (!Array.isArray(questions) || questions.length === 0) return null
  const blocks: string[] = []
  for (const entry of questions) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
    const question = entry as Record<string, unknown>
    const text = typeof question.question === 'string' ? question.question.trim() : ''
    if (!text) continue
    const header = typeof question.header === 'string' ? question.header.trim() : ''
    const lines = [header ? `**${header}** — ${text}` : `**${text}**`]
    for (const rawOption of Array.isArray(question.options) ? question.options : []) {
      if (rawOption === null || typeof rawOption !== 'object' || Array.isArray(rawOption)) continue
      const option = rawOption as Record<string, unknown>
      const label = typeof option.label === 'string' ? option.label.trim() : ''
      if (!label) continue
      const description = typeof option.description === 'string' ? option.description.trim() : ''
      lines.push(description ? `- ${label} — ${description}` : `- ${label}`)
    }
    blocks.push(lines.join('\n'))
  }
  if (blocks.length === 0) return null
  // A replacer: ask text may hold `$&`-style patterns a replacement string would expand.
  return trailing.replace(/CEZ:ASK[ \t]+\{[\s\S]*\}\s*$/, () => blocks.join('\n\n'))
}

/**
 * Repair for legacy per-delta transcripts: codex/opencode runs recorded before the runners
 * coalesced v1 `text` per item persisted one `text` line PER STREAMING TOKEN, so the fold
 * synthesized one message per token ("github" / ".com" / "merc" / "ato" …, each its own
 * paragraph) and the exact-match dedup never fired — no single token equals the v2 message.
 * The tokens ARE the v2 message, just cut up: a run of consecutive v1 messages whose
 * concatenation reassembles a v2 message of the turn (or all of them in order, when v1 tool
 * suppression made several messages adjacent) is dropped as a whole; the v2 twin renders.
 * The comparison ignores whitespace — the server dropped whitespace-only deltas at persist
 * time — and strips markers on the CONCATENATION, catching `CEZ:DONE` split across tokens,
 * which per-event stripping let through. A run that reassembles nothing is kept untouched.
 */
function dropLegacyDeltaRuns(draft: DraftTurn): void {
  const norm = (text: string) => textForLegacyMatch(text).replace(/\s+/g, '')
  const v2Norms = new Set<string>()
  const inOrder: string[] = []
  for (const { origin, entry } of draft.entries) {
    if (origin === 'v2' && entry.kind === 'message') {
      const n = norm(entry.text)
      v2Norms.add(n)
      inOrder.push(n)
    }
  }
  if (inOrder.length === 0) return
  v2Norms.add(inOrder.join(''))
  const kept: DraftEntry[] = []
  let run: { entries: DraftEntry[]; texts: string[] } = { entries: [], texts: [] }
  const flushRun = () => {
    // Single entries already had their chance in the exact-match filter above — only a
    // genuine run (≥2 fragments) is a delta artifact worth reassembling.
    if (run.entries.length >= 2 && v2Norms.has(norm(run.texts.join('')))) {
      run = { entries: [], texts: [] }
      return
    }
    kept.push(...run.entries)
    run = { entries: [], texts: [] }
  }
  for (const e of draft.entries) {
    if (e.origin === 'v1' && e.entry.kind === 'message') {
      run.entries.push(e)
      run.texts.push(e.entry.text)
    } else {
      flushRun()
      kept.push(e)
    }
  }
  flushRun()
  draft.entries = kept
}

/** v1 tool results are strings today; anything else is rendered as JSON rather than dropped. */
function resultText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return ''
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

const isUiItem = (entry: ThreadEntry): entry is UiItem =>
  entry.kind === 'message' || entry.kind === 'reasoning' || entry.kind === 'tool'

/** Every `PlanStatus`, so an unrecognized status is the only thing that falls back to
 *  `pending` below. `Set<PlanStatus>` accepts a subset without complaint, so this list
 *  has to be kept honest by hand when the union grows. */
const PLAN_STATUSES: ReadonlySet<string> = new Set<PlanStatus>(['pending', 'in_progress', 'completed', 'cancelled'])

/**
 * Pre-v2 transcripts carry the plan only as TodoWrite input (`{todos: [{content, status,
 * activeForm}]}` — the documented Claude wire shape). Recovered so old runs get the dock too;
 * v2-covered turns never need this (their mappers emit `plan.updated`). All-or-nothing: one
 * malformed entry means the input is not the shape we claim to understand.
 */
function planFromTodos(input: unknown): PlanEntry[] | undefined {
  if (!isRecord(input) || !Array.isArray(input.todos)) return undefined
  const entries: PlanEntry[] = []
  for (const todo of input.todos) {
    if (!isRecord(todo) || typeof todo.content !== 'string') return undefined
    entries.push({
      content: todo.content,
      status: PLAN_STATUSES.has(todo.status as string) ? (todo.status as PlanStatus) : 'pending',
      ...(typeof todo.activeForm === 'string' ? { activeForm: todo.activeForm } : {}),
    })
  }
  return entries
}

/** A council round stamps its number onto the event's step id (`spec-review-1`). */
function stepDividerLabel(names: ReadonlyMap<string, string>, stepId: string): string {
  const exact = names.get(stepId)
  if (exact) return exact
  const round = /^(.+)-(\d+)$/.exec(stepId)
  const base = round ? names.get(round[1]!) : undefined
  return base ? `${base} · round ${round![2]}` : stepId
}
const NO_ASKS: ReadonlyArray<{ requestId: string }> = []
/** `trackedAsks` for `reduceThread`: undefined until the record loads, then its `asks` (or none). */
export const trackedAsks = (run: { asks?: ReadonlyArray<{ requestId: string }> | undefined } | undefined) =>
  run === undefined ? undefined : run.asks ?? NO_ASKS

export function reduceThread(events: RunEvent[], options: ThreadReduceOptions = {}): ThreadState {
  const turns: DraftTurn[] = []
  /** stepId:itemId → live item. Runner sessions restart ids at `item_1`, while every current
   *  persisted event is stamped with its workflow step. Old recordings without a step id keep
   *  the historical bare-id lookup semantics. */
  const itemsById = new Map<string, { turn: DraftTurn; entry: DraftEntry }>()
  // One live reconnect card per account: later rejections and reconnects restyle earlier ones.
  const authEntries: ThreadProviderAuthRequired[] = []
  const sameAccount = (entry: ThreadProviderAuthRequired, provider: string, profileId: string | undefined) =>
    entry.provider === provider && (entry.profileId ?? 'default') === (profileId ?? 'default')
  let sessionEnded: ThreadState['sessionEnded']
  let turnSeq = 0
  /** The latest unresolved AskUser card (#473). The next `user-message` resolves
   *  it client-side (only one ask is ever pending — the agent asks once, then
   *  parks `waiting` until the user answers). */
  let pendingAsk: ThreadAsk | undefined
  const asksById = new Map<string, ThreadAsk>()
  // Decided per ask: a pre-inbox card closed on the next reply; a tracked one stays open, flagged.
  const tracked = options.trackedAsks === undefined ? undefined : new Set(options.trackedAsks.map((ask) => ask.requestId))
  const legacyAsks = new WeakSet<ThreadAsk>()
  // Graph gates and native asks are never tracked nor closed server-side, whatever closed before them.
  const serverClosed = new Set(events.flatMap((event) => event.type === 'ask.closed' && typeof event.requestId === 'string' ? [event.requestId] : []))
  let lastEventAt: string | undefined
  let sessionModel: string | undefined

  const newTurn = (sourceSeq?: number, stepId?: string): DraftTurn => {
    turnSeq += 1
    const turn: DraftTurn = {
      id: sourceSeq === undefined ? `turn-fallback-${turnSeq}` : `turn-seq-${sourceSeq}`,
      ...(stepId !== undefined ? { stepId } : {}),
      entries: [],
      v2Items: false,
    }
    turns.push(turn)
    return turn
  }
  const currentTurn = (): DraftTurn => turns.at(-1) ?? newTurn()
  /** Each concurrent council session's turn. */
  const sessionTurns = new Map<string, DraftTurn>()
  const sessionOf = (event: RunEvent): string | undefined =>
    typeof event.sessionKey === 'string' ? event.sessionKey : undefined
  const recordActivity = (turn: DraftTurn, event: RunEvent) => {
    if (turn.sessionKey !== undefined && turn.sessionKey === sessionOf(event)) turn.lastActivityAt = stamp(event.ts) ?? turn.lastActivityAt
  }
  const openSessionTurn = (key: string, event: RunEvent): DraftTurn => {
    const turn = newTurn(event.seq, str(event.stepId))
    turn.sessionKey = key
    recordActivity(turn, event)
    sessionTurns.set(key, turn)
    return turn
  }
  const turnFor = (event: RunEvent): DraftTurn => {
    const key = sessionOf(event)
    const stepId = str(event.stepId)
    let turn: DraftTurn
    if (key !== undefined) turn = sessionTurns.get(key) ?? openSessionTurn(key, event)
    else {
      const current = turns.at(-1)
      // Driver commentary must not split a reviewer's stream.
      const peersOpen = stepId !== undefined && [...sessionTurns.values()].some((peer) =>
        peer.stepId === stepId && peer.completed === undefined && peer.sessionEnded === undefined,
      )
      turn = peersOpen && (current?.sessionKey !== undefined ||
        (current?.stepId !== stepId && !(current?.userMessage !== undefined && current.stepId === undefined)))
        ? newTurn(event.seq, stepId)
        : currentTurn()
    }
    turn.stepId ??= str(event.stepId)
    recordActivity(turn, event)
    return turn
  }

  /** The backend of the latest session, which an outdated-CLI error is about. */
  let sessionBackend: ThreadProviderAuthRequired['provider'] | undefined = providerId(options.runner)
  /** One update card per turn: the v1 `error` and v2 `session.error` twins both match. */
  const offeredUpdate = new WeakSet<DraftTurn>()
  const offerAgentUpdate = (turn: DraftTurn, text: string, noteId: string) => {
    if (sessionBackend === undefined || offeredUpdate.has(turn) || !isOutdatedBackendError(text)) return
    offeredUpdate.add(turn)
    turn.entries.push({
      origin: 'meta',
      entry: { kind: 'agent-update-required', id: `${noteId}:update`, provider: sessionBackend },
    })
  }

  // Pair only opposite-channel copies, within the same turn and workflow step.
  // Same-channel repetitions and unrelated failures must remain visible.
  const errorTwins = new WeakMap<DraftTurn, Map<string, { v1: number; v2: number }>>()
  const isErrorTwin = (event: RunEvent, text: string, origin: 'v1' | 'v2'): boolean => {
    const turn = turnFor(event)
    let counts = errorTwins.get(turn)
    if (!counts) {
      counts = new Map()
      errorTwins.set(turn, counts)
    }
    const key = JSON.stringify([event.stepId, text])
    const pending = counts.get(key) ?? { v1: 0, v2: 0 }
    counts.set(key, pending)
    const opposite = origin === 'v1' ? 'v2' : 'v1'
    if (pending[opposite] > 0) {
      pending[opposite] -= 1
      return true
    }
    pending[origin] += 1
    return false
  }

  const itemKey = (event: RunEvent, itemId: string) => {
    return runItemKey(event.stepId, itemId, event.sessionKey)
  }

  const scopedItem = (event: RunEvent, raw: UiItem): ScopedItem => {
    // Harness phases and concurrent council sessions restart their item ids; an ordinary run keeps
    // main's bare ids.
    if (options.stepNames === undefined && sessionOf(event) === undefined) return { ...raw }
    const key = itemKey(event, raw.id)
    return {
      ...raw,
      ...(key !== raw.id ? {
        sourceKey: key,
        ...(raw.parentItemId !== undefined ? { parentSourceKey: itemKey(event, raw.parentItemId) } : {}),
      } : {}),
    }
  }

  const upsertV2 = (turn: DraftTurn, raw: UiItem, key: string, event: RunEvent) => {
    recordActivity(turn, event)
    // Clone: deltas append in place, and the event object off the wire must stay untouched.
    const item = scopedItem(event, raw)
    if (!turn.v2Items) {
      // The dedup latch flips: this turn is v2-covered, so every v1-synthesized TOOL in it is
      // a duplicate of something v2 already describes (or is about to). Tools can be dropped
      // sight-unseen because v2 tool coverage is total across backends and ids are shared —
      // `tool-call`'s own `turn.v2Items` guard already suppresses the rest.
      //
      // v1 MESSAGES are deliberately NOT dropped here (#agent-log-vanishing-text): a turn being
      // v2-covered for tools does NOT prove its prose has a v2 twin. Claude's result fallback
      // (claude-cli-runner.ts emits a v1 `text` from `msg.result`) had no v2 counterpart, so
      // this blanket drop deleted the agent's only message a moment after it rendered. The
      // twinned ones are removed by text at the end of the fold, where the evidence exists.
      turn.v2Items = true
      for (const dropped of turn.entries) {
        if (dropped.origin === 'v1' && dropped.entry.kind === 'tool') itemsById.delete(dropped.entry.id)
      }
      turn.entries = turn.entries.filter((e) => !(e.origin === 'v1' && e.entry.kind === 'tool'))
    }
    const existing = itemsById.get(key)
    if (existing && existing.turn === turn) {
      existing.entry.entry = item
      itemsById.set(key, existing)
      return
    }
    const draft: DraftEntry = { origin: 'v2', entry: item }
    turn.entries.push(draft)
    itemsById.set(key, { turn, entry: draft })
  }

  // A partial window's first step is context, not a transition.
  const stepNames = options.stepNames
  let currentStepId: string | undefined
  for (const event of events) {
    const session = sessionOf(event)
    if (stepNames !== undefined && session !== undefined) {
      const current = turns.at(-1)
      if (current?.userMessage !== undefined && current.turnId === undefined) current.councilAfterMessage = true
    }
    const sessionTurn = session === undefined ? undefined : sessionTurns.get(session)
    if (sessionTurn) recordActivity(sessionTurn, event)
    const runningPhase = event.type === 'harness.phase.updated' && isRecord(event.phase) && event.phase.status === 'running' &&
      stepNames?.has(str(event.stepId) ?? '')
    const eventStepId = stepNames && (!str(event.type)?.startsWith('harness.') || runningPhase) ? str(event.stepId) : undefined
    if (stepNames && eventStepId !== undefined && eventStepId !== currentStepId) {
      if (currentStepId !== undefined || options.atHistoryStart === true) {
        const turn = currentTurn()
        turn.entries.push({
          origin: 'meta',
          entry: {
            kind: 'note', id: `step-start:${event.seq}`, text: stepDividerLabel(stepNames, eventStepId), tone: 'dim', marker: 'step-start',
            ...(turn.completed !== undefined ? { afterTurnEnd: true } : {}),
          },
        })
      }
      currentStepId = eventStepId
    }
    lastEventAt = stamp(event.ts) ?? lastEventAt
    switch (event.type) {
      // ---- turn boundaries ------------------------------------------------------------
      case 'user-message': {
        const text = str(event.text) ?? ''
        // Legacy recordings only: the reply that followed an ask closed it (#473).
        if (pendingAsk && !pendingAsk.resolved && legacyAsks.has(pendingAsk)) {
          pendingAsk.resolved = true
          if (text !== '') pendingAsk.answer = text
          pendingAsk = undefined
        }
        const turn = newTurn(event.seq, str(event.stepId))
        if (event.queued === true) turn.queuedForPhase = true
        const ts = stamp(event.ts)
        turn.userMessage = {
          text,
          imageCount: typeof event.imageCount === 'number' ? event.imageCount : 0,
          images: Array.isArray(event.images) ? event.images.filter((u): u is string => typeof u === 'string') : [],
          ...(ts !== undefined ? { ts } : {}),
        }
        if (ts !== undefined) turn.startedAt = ts
        break
      }
      case 'turn.started': {
        const turnId = str(event.turnId)
        const session = sessionOf(event)
        if (session !== undefined) {
          const current = sessionTurns.get(session)
          const opened = current && current.turnId === undefined && !current.v2Items && current.sessionEnded === undefined
            ? current
            : openSessionTurn(session, event)
          opened.stepId ??= str(event.stepId)
          opened.turnId = turnId
          const sessionStartedAt = stamp(event.ts)
          if (sessionStartedAt !== undefined) opened.startedAt = sessionStartedAt
          break
        }
        const current = turns.at(-1)
        // Queued phase messages keep their own clock and row keys.
        const attached = current && current.sessionKey === undefined && current.turnId === undefined && !current.v2Items &&
          (stepNames === undefined || (!current.queuedForPhase && !current.councilAfterMessage &&
            (current.userMessage === undefined || current.stepId === undefined || current.stepId === str(event.stepId)))) &&
          (current.userMessage !== undefined || sessionTurns.size === 0) ? current : newTurn(event.seq, str(event.stepId))
        attached.stepId ??= str(event.stepId)
        attached.turnId = turnId
        // First stamp wins: when the v1 line opened this turn a moment ago, when the user sent
        // it is the honest start — and the two must not disagree on one turn.
        const startedAt = stamp(event.ts)
        if (attached.startedAt === undefined && startedAt !== undefined) attached.startedAt = startedAt
        break
      }
      case 'turn.completed': {
        const turnId = str(event.turnId)
        // Newest match first (lib is ES2022, so no findLast): per-session turn ids repeat
        // across steps, and a completion always belongs to the most recent turn wearing it.
        const session = sessionOf(event)
        let matched: DraftTurn | undefined
        for (let i = turns.length - 1; i >= 0 && !matched; i -= 1) {
          if (turns[i]!.turnId === turnId && turns[i]!.sessionKey === session) matched = turns[i]
        }
        const turn = matched ?? (session === undefined ? turns.at(-1) : sessionTurns.get(session))
        if (turn) {
          recordActivity(turn, event)
          const ts = stamp(event.ts)
          turn.completed = {
            stopReason: (str(event.stopReason) ?? 'end_turn') as StopReason,
            ...(typeof event.costUsd === 'number' ? { costUsd: event.costUsd } : {}),
            ...(ts !== undefined ? { ts } : {}),
          }
        }
        break
      }

      // ---- v2 items ---------------------------------------------------------------------
      case 'item.started':
      case 'item.updated':
      case 'item.completed': {
        // Validate the discriminant AND the id before trusting the cast: an unknown `kind` would
        // render a blank row, and a missing `id` would key every such item to the same
        // `${turn}:undefined` (duplicate React keys) — #minor-item-ingress-guard.
        if (!isRecord(event.item)) break
        const kind = event.item.kind
        const id = event.item.id
        if (
          (kind !== 'message' && kind !== 'reasoning' && kind !== 'tool') ||
          typeof id !== 'string' ||
          id === ''
        ) {
          break
        }
        const item = event.item as unknown as UiItem
        const key = itemKey(event, item.id)
        const located = itemsById.get(key)
        upsertV2(located?.turn ?? turnFor(event), item, key, event)
        break
      }
      case 'item.delta': {
        const itemId = str(event.itemId) ?? ''
        const located = itemsById.get(itemKey(event, itemId))
        const delta = str(event.delta) ?? ''
        if (!located || delta === '' || !isUiItem(located.entry.entry)) break
        recordActivity(located.turn, event)
        const item = located.entry.entry
        if (event.field === 'output' && item.kind === 'tool') {
          item.output = (item.output ?? '') + delta
        } else if (event.field !== 'output' && item.kind !== 'tool') {
          item.text += delta
        }
        break
      }

      // ---- v1 fallback items (skipped once the turn is v2-covered) -----------------------
      case 'text': {
        // No `v2Items` guard, unlike `tool-call` below: whether this line has a v2 twin is
        // decided by TEXT at the end of the fold, not by the latch. Suppressing it here would
        // lose any prose v2 never described (claude's `msg.result` fallback).
        const turn = turnFor(event)
        const text = str(event.text) ?? ''
        if (text === '') break
        turn.entries.push({
          origin: 'v1',
          entry: scopedItem(event, { kind: 'message', id: `v1:${event.seq}`, role: 'assistant', text }),
        })
        break
      }
      case 'tool-call': {
        const turn = turnFor(event)
        if (turn.v2Items) break
        const name = str(event.tool) ?? 'Tool'
        // Codex collaboration bookkeeping has no user-facing meaning. Protocol
        // v2 normalizes it into task rows and parented child tools; old/mixed
        // recordings can still carry a receiver-less v1 wait in a child turn.
        if (CODEX_COLLAB_BOOKKEEPING.has(name)) break
        const display = toolDisplay(name, event.input)
        if (display.toolKind === 'plan') {
          // v1-only fallback: the dock's data lives in the TodoWrite input on old transcripts.
          const plan = planFromTodos(event.input)
          if (plan !== undefined) turn.planEntries = plan
        }
        const item: UiToolItem = {
          kind: 'tool',
          id: str(event.id) ?? `v1:${event.seq}`,
          name,
          toolKind: display.toolKind,
          title: display.title,
          status: 'running',
          input: event.input,
        }
        const draft: DraftEntry = { origin: 'v1', entry: scopedItem(event, item) }
        turn.entries.push(draft)
        itemsById.set(item.id, { turn, entry: draft })
        break
      }
      case 'tool-result': {
        const located = itemsById.get(str(event.toolCallId) ?? '')
        if (!located || located.turn.v2Items || located.entry.origin !== 'v1') break
        const item = located.entry.entry
        if (item.kind !== 'tool') break
        recordActivity(located.turn, event)
        item.status = 'completed'
        item.output = resultText(event.result)
        break
      }

      // ---- lines that always render -------------------------------------------------------
      case 'note':
      case 'lifecycle': {
        const text = str(event.message) ?? ''
        if (text === '') break
        // Notes are dim by default — they are commentary. A note may opt into
        // `tone: 'danger'` when it reports something the user actually lost, so
        // it does not render as the dimmest line in the thread (#936). Events
        // written before that field exists carry no `tone` and stay dim.
        const tone = event.tone === 'danger' ? 'danger' : event.tone === 'info' ? 'info' : 'dim'
        const installSkills = event.type === 'note' && event.action === 'install-skills'
        const names = installSkills && Array.isArray(event.skillNames)
          ? event.skillNames.filter((name): name is string => typeof name === 'string') : undefined
        turnFor(event).entries.push({
          origin: 'meta',
          ...(event.type === 'lifecycle' && FAILURE_PREFIX.test(text)
            ? { failure: { message: failureText(text), stepId: event.stepId, summary: true } } : {}),
          entry: { kind: 'note', id: `v1:${event.seq}`, text, tone,
            ...(stepNames && event.origin === 'driver' ? { marker: 'driver-note' as const } : {}),
            ...(options.stepNames !== undefined && event.type === 'lifecycle' &&
              (FAILURE_PREFIX.test(text) || text.startsWith('run failed — ')) && text.length > 400
              ? { detailsLabel: 'Recorded failure details' } : {}),
            ...(installSkills ? { action: 'install-skills', ...(names?.length ? { skillNames: names } : {}) } : {}),
          },
        })
        break
      }
      case 'error': {
        const text = str(event.message) ?? ''
        if (text === '' || isErrorTwin(event, text, 'v1')) break
        const turn = turnFor(event)
        turn.entries.push({
          origin: 'meta',
          failure: { message: failureText(text), stepId: event.stepId, summary: false },
          entry: { kind: 'note', id: `v1:${event.seq}`, text, tone: 'danger' },
        })
        offerAgentUpdate(turn, text, `v1:${event.seq}`)
        break
      }
      case 'session.error': {
        const text = str(event.message) ?? ''
        if (text === '' || (event.fatal === true && isErrorTwin(event, text, 'v2'))) break
        const turn = turnFor(event)
        turn.entries.push({
          origin: 'meta',
          ...(event.fatal === true
            ? { failure: { message: failureText(text), stepId: event.stepId, summary: false } } : {}),
          entry: { kind: 'note', id: `v2:${event.seq}`, text, tone: 'danger' },
        })
        offerAgentUpdate(turn, text, `v2:${event.seq}`)
        break
      }
      case 'session.started': {
        sessionBackend = providerId(event.backend) ?? sessionBackend
        sessionModel = str(event.model)?.trim() || sessionModel
        const key = sessionOf(event)
        const turn = key !== undefined ? sessionTurns.get(key) : turns.at(-1)
        if (turn) errorTwins.delete(turn)
        break
      }
      case 'step-end': {
        // Steps stay out of the thread (they are header material) except the one thing the
        // transcript must not hide: a step that failed — mirroring the legacy renderer.
        if (event.status !== 'failed') break
        // An idle close is not a failure: the "session closed after Nm of inactivity" note already
        // says what happened (spec 2026-11-04-idle-closed-attention-state).
        if (event.idleClosed === true) break
        const suffix = str(event.error) ? ` — ${str(event.error)}` : ''
        turnFor(event).entries.push({
          origin: 'meta',
          ...(str(event.error)
            ? { failure: { message: failureText(str(event.error)!), stepId: event.stepId, summary: true } } : {}),
          entry: { kind: 'note', id: `v1:${event.seq}`, text: `step ${str(event.stepId) ?? '?'} failed${suffix}`, tone: 'danger' },
        })
        break
      }
      case 'check-output': {
        // A check step's command run (`src/workflows/run.ts` — v1-only: check steps spawn no
        // agent session, so no v2 twin exists). Rendered as an execute tool card so the
        // pass/fail verdict rides the exit-code pill; origin `meta` because it is not an
        // agent item and must survive the mixed-file dedup.
        const command = str(event.command) ?? 'check'
        const exitCode = typeof event.exitCode === 'number' ? event.exitCode : -1
        const item: UiToolItem = {
          kind: 'tool',
          id: `v1:${event.seq}`,
          name: 'check',
          toolKind: 'execute',
          title: `Ran ${command}`,
          status: exitCode === 0 ? 'completed' : 'failed',
          output: str(event.text) ?? '',
          exitCode,
        }
        turnFor(event).entries.push({ origin: 'meta', entry: scopedItem(event, item) })
        break
      }
      case 'provider-auth-required': {
        // Cezar-owned persisted metadata: accept only the closed provider set and an opaque,
        // bounded incident id. A malformed historical/future line costs itself, never a turn.
        const provider = providerId(event.provider)
        const authFailureId = str(event.authFailureId)
        if (provider === undefined || authFailureId === undefined || authFailureId.length < 1 || authFailureId.length > 128) break
        const profileId = str(event.profileId)
        const entry: ThreadProviderAuthRequired = {
          kind: 'provider-auth-required',
          id: `v1:${event.seq}`,
          provider,
          authFailureId,
          ...(profileId !== undefined && profileId.length <= 128 ? { profileId } : {}),
        }
        for (const earlier of authEntries) {
          if (earlier.state === undefined && sameAccount(earlier, provider, entry.profileId)) earlier.state = 'older'
        }
        authEntries.push(entry)
        turnFor(event).entries.push({ origin: 'meta', entry })
        break
      }
      case 'account-reconnected': {
        // The run was resumed after its account signed in again: its cards become quiet lines.
        const provider = providerId(event.provider)
        if (provider === undefined) break
        const profileId = str(event.profileId)
        const at = stamp(event.ts)
        for (const earlier of authEntries) {
          if (earlier.state === 'reconnected' || !sameAccount(earlier, provider, profileId)) continue
          earlier.state = 'reconnected'
          if (at !== undefined) earlier.reconnectedAt = at
        }
        break
      }
      case 'image': {
        // Only the v1 line carries a served URL; the v2 twin is raw base64 and is dropped by
        // the sink before persistence anyway. No URL → nothing honest to render.
        const url = str(event.url)
        if (url === undefined) break
        const entry: ThreadImage = { kind: 'image', id: `v1:${event.seq}`, url }
        const name = str(event.name)
        if (name !== undefined) entry.name = name
        turnFor(event).entries.push({ origin: 'meta', entry })
        break
      }

      // ---- session-level --------------------------------------------------------------------
      case 'plan.updated': {
        if (Array.isArray(event.entries)) {
          turnFor(event).planEntries = event.entries as PlanEntry[]
        }
        break
      }
      case 'session.ended': {
        sessionEnded = {
          reason: (str(event.reason) ?? 'end_turn') as StopReason,
          ...(str(event.message) !== undefined ? { message: str(event.message) } : {}),
        }
        const key = sessionOf(event)
        const turn = key === undefined ? undefined : sessionTurns.get(key)
        if (turn) {
          const ts = stamp(event.ts)
          turn.sessionEnded = { ...sessionEnded, ...(ts !== undefined ? { ts } : {}) }
        }
        break
      }
      case 'ask.requested': {
        // A structured question (#473) — render it as an ask card in the current
        // turn. Guard the payload (a bad line costs one event, never a throw).
        const requestId = str(event.requestId)
        if (requestId === undefined || !Array.isArray(event.questions)) break
        const rawQuestions = event.questions as unknown[]
        // Keep the wire array for the normal valid case. `reduceThread` runs again for every live
        // batch, and a fresh filtered array would defeat the transcript row comparator.
        const questions = rawQuestions.every(isAskQuestion)
          ? rawQuestions as UiAskQuestion[]
          : rawQuestions.filter(isAskQuestion)
        if (questions.length === 0) break
        const ask: ThreadAsk = {
          kind: 'ask',
          id: requestId,
          questions,
          resolved: false,
          ...(event.source === 'workflow' ? { fromWorkflow: true } : {}),
          ...(isPreview(event.preview) ? { preview: event.preview } : {}),
        }
        turnFor(event).entries.push({ origin: 'meta', entry: ask })
        pendingAsk = ask
        asksById.set(requestId, ask)
        if (tracked !== undefined && !tracked.has(requestId) && !serverClosed.has(requestId)) legacyAsks.add(ask)
        break
      }
      case 'ask.closed': {
        // The server closed the card: answered (on the card or its linked copy), dismissed,
        // replaced, withdrawn, expired or ended. The card redraws in its quiet closed state.
        const requestId = str(event.requestId)
        const reason = str(event.reason)
        const ask = requestId === undefined ? undefined : asksById.get(requestId)
        if (!ask || !isCloseReason(reason)) break
        const answer = str(event.answer)
        ask.resolved = true
        ask.closed = {
          reason,
          ...(str(event.detail) !== undefined ? { detail: str(event.detail) } : {}),
          ...(str(event.replacedBy) !== undefined ? { replacedBy: str(event.replacedBy) } : {}),
          ...(answer !== undefined ? { answer } : {}),
          ...(str(event.answeredIn) !== undefined ? { answeredIn: str(event.answeredIn) } : {}),
          ...(stamp(event.ts) !== undefined ? { at: stamp(event.ts) } : {}),
        }
        if (reason === 'answered' && answer !== undefined && answer !== '') ask.answer = answer
        if (pendingAsk === ask) pendingAsk = undefined
        break
      }

      // ---- THE v1 VOCABULARY SWEEP (cezar-code-map §3.2) — deliberate suppressions ---------
      // Every persisted v1 type is either rendered above or named here with the surface that
      // owns it instead, so an old transcript reads complete without transcript noise:
      //  - `step-start` / non-failed `step-end`: the run header's step rail (step-rail.tsx)
      //    is the steps surface, same as the legacy divider-free design choice for step ends.
      //  - `token-usage` / `cost`: the header meta line renders the RECORD's running totals;
      //    per-event ticks in the body would just repaint the same numbers.
      //  - `turn-end` / `done`: pure engine control flow — completion already reads from the
      //    run status footer (and `done` is always shadowed by a `lifecycle` line).
      //  - `session`: the backend's session id, surfaced by the header's take-over hint via
      //    the record's `sessionId` — an id line in the transcript helps no one.
      case 'step-start':
      case 'token-usage':
      case 'cost':
      case 'turn-end':
      case 'done':
      case 'session':
        break

      // usage.updated, permission.* and anything future: header/telemetry
      // material or not yet rendered — never guessed at in the thread body. (Deliberate
      // divergence from the legacy raw-JSON-note fallback: an unknown type renders as
      // nothing rather than as debug output.)
      default:
        break
    }
  }

  // The message half of the mixed-file dedup, resolved once the whole turn is known: a v1
  // `text` line is a duplicate exactly when some v2 message item in the same turn carries the
  // same prose — which is the normal claude/codex/opencode path, where the v2 item lands first
  // and its v1 twin one line later. Comparison is on marker-stripped, trimmed text because the
  // two arrive differently normalized: the server strips `CEZ:` markers from v1 `text` before
  // persisting, while v2 items carry the raw text and are stripped below at render time.
  // Anything left unmatched is prose that exists ONLY in v1 — it renders rather than vanishing.
  for (const draft of turns) {
    // Match summaries after replay so event order cannot hide the only error detail.
    const failures = draft.entries.flatMap(({ failure }) => failure && !failure.summary ? [failure] : [])
    draft.entries = draft.entries.filter(({ failure }) => !failure?.summary || !failures.some((source) =>
      source.message === failure.message && (failure.stepId === undefined || source.stepId === failure.stepId),
    ))
    // Steps refused before any model turn say it once, not once per step (#2330 printed it 4×).
    draft.entries = draft.entries.filter((entry, index, entries) => {
      const previous = entries[index - 1]?.failure
      return !entry.failure || entry.failure.summary || !PRE_TURN_REFUSAL.test(entry.failure.message)
        || !previous || previous.summary || previous.message !== entry.failure.message
    })
    if (!draft.v2Items) continue
    const v2Texts = new Set<string>()
    for (const { origin, entry } of draft.entries) {
      if (origin === 'v2' && entry.kind === 'message') v2Texts.add(textForLegacyMatch(entry.text).trim())
    }
    if (v2Texts.size === 0) continue
    draft.entries = draft.entries.filter(
      (e) =>
        !(e.origin === 'v1' && e.entry.kind === 'message' && v2Texts.has(textForLegacyMatch(e.entry.text).trim())),
    )
    dropLegacyDeltaRuns(draft)
  }

  return {
    turns: turns.map((draft, index) => {
      const streaming = options.activeTurn === true && index === turns.length - 1
      return {
        id: draft.id,
        ...(draft.turnId !== undefined ? { turnId: draft.turnId } : {}),
        ...(draft.stepId !== undefined ? { stepId: draft.stepId } : {}),
        ...(draft.sessionKey !== undefined ? { sessionKey: draft.sessionKey } : {}),
        ...(draft.userMessage !== undefined ? { userMessage: draft.userMessage } : {}),
        ...(stepNames !== undefined && draft.queuedForPhase === true ? { queued: true } : {}),
        ...(draft.startedAt !== undefined ? { startedAt: draft.startedAt } : {}),
        ...(draft.lastActivityAt !== undefined ? { lastActivityAt: draft.lastActivityAt } : {}),
        ...(draft.planEntries !== undefined ? { planEntries: draft.planEntries } : {}),
        ...(draft.completed !== undefined ? { completed: draft.completed } : {}),
        ...(draft.sessionEnded !== undefined ? { sessionEnded: draft.sessionEnded } : {}),
        items: draft.entries.map(({ entry }) =>
          entry.kind === 'message' && entry.role === 'assistant'
            ? { ...entry, text: stripChatDirectives(options.askAsProse ? askMarkerAsProse(entry.text) ?? entry.text : entry.text, streaming) }
            : entry,
        ),
      }
    }),
    ...(sessionEnded !== undefined ? { sessionEnded } : {}),
    ...(lastEventAt !== undefined ? { lastEventAt } : {}),
    ...(sessionModel !== undefined ? { sessionModel } : {}),
  }
}

const CODEX_COLLAB_BOOKKEEPING = new Set(['subAgentActivity', 'collabAgentToolCall', 'collabToolCall'])
