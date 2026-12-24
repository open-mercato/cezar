/**
 * AskUser payload — the structured multiple-choice question an agent asks the
 * user, so the cockpit can render clickable option chips instead of the prose
 * fallback ("AskUserQuestion isn't available…"). See the spec
 * `.ai/specs/2026-07-18-askuser-across-runners.md`.
 *
 * The agent emits this as a `CEZ:ASK <compact-json>` control marker (a sibling
 * of `CEZ:DONE` / `CEZ:MONITORING`), parsed on the assembled turn text in
 * `src/workflows/run.ts` — uniform across claude, codex and opencode with no
 * per-backend mapper work. The shape is modeled on Claude Code's built-in
 * `AskUserQuestion` (`header` ≤12 chars, unique question texts and unique
 * option labels) so a native bridge can map onto it later. A free-text "Other"
 * is always available via the composer, so it is never an explicit option.
 */
import { z } from 'zod';
import {
  QUESTION_ABOUT_MAX,
  QUESTION_ASSETS_MAX,
  QUESTION_PREVIEW_ITEMS_MAX,
  questionAboutSchema,
  questionAssetsSchema,
  questionAssetViewSchema,
  questionCardIdSchema,
  questionPreviewItemSchema,
  questionPreviewSchema,
  type QuestionPreview,
  type QuestionPreviewItem,
  type QuestionReviewState,
} from '@open-mercato/cezar-contract';

/**
 * How many questions one card may carry, and how many options one question may
 * offer. Finite for payload size and for a card that stays scrollable — NOT for
 * parity with `AskUserQuestion`'s 1–4 / 2–4. That parity was the only reason
 * the bounds used to be 4 and 4, and it cost a real run its question: an agent
 * with five decisions for the user had the whole payload refused and its
 * questions rendered as raw JSON. `CEZ:ASK` is cezar's own marker, rendered by
 * cezar's own cockpit, and both the `ask.requested` event types and the ask
 * card already handle any count.
 *
 * Declared here as the single source of truth: a second copy of either number
 * elsewhere is a bound that silently fails to move (`codexAskQuestions` kept
 * one). A bridge onto a backend with narrower native limits clamps at that
 * bridge, never by narrowing the schema back.
 */
export const ASK_MAX_QUESTIONS = 20;
export const ASK_MAX_OPTIONS = 10;

/**
 * A manager writes PRs, issues and tasks as `[[pr:<project>/<n>]]` markers, and the cockpit paints
 * each as a chip that reads `#n`. The text limits below are what the user reads, so they measure
 * the text with every marker swapped for that; the raw cap only bounds the payload.
 */
const REFERENCE_MARKER_RE = /\[\[(task|pr|issue):[^\]/\s]+\/([^\]\s]+)\]\]/g;
const RAW_TEXT_FACTOR = 4;

/** What a card text reads as once its reference markers are chips. */
export function askVisibleText(text: string): string {
  // The cockpit's fallback words (`markerText` in web `lib/managers.ts`). A PR or issue chip reads the
  // same `#N`; a task chip shows the task's title instead, truncated to one chip's width.
  return text.replace(REFERENCE_MARKER_RE, (_marker, kind: string, id: string) => {
    if (kind === 'task') return `task ${id.slice(0, 8)}`;
    return /^\d{1,7}$/.test(id) ? `#${id}` : `${kind === 'pr' ? 'PR' : 'issue'} ${id}`;
  });
}

function cardText(min: number, max: number) {
  return z
    .string()
    .min(min)
    .max(max * RAW_TEXT_FACTOR)
    .refine((text) => askVisibleText(text).length <= max, {
      message: `must be at most ${max} characters, not counting reference markers`,
    });
}

/** Clip a display-only text to `max` visible characters without cutting a marker in half. */
function clipVisible(text: string, max: number): string {
  let visible = 0;
  let at = 0;
  for (const match of text.matchAll(REFERENCE_MARKER_RE)) {
    const before = match.index - at;
    if (visible + before >= max) return text.slice(0, at + (max - visible));
    const shown = askVisibleText(match[0]).length;
    if (visible + before + shown > max) return text.slice(0, match.index);
    visible += before + shown;
    at = match.index + match[0].length;
  }
  return text.slice(0, at + Math.max(0, max - visible));
}

/**
 * Longest option label, in visible characters. Equals the 120 the persisted `attentionRequest` and
 * the outbound webhook contract already carry, so no label is clipped there (#2658). Labels are the
 * answer values sent back to the agent, so they are refused above this, never clipped.
 */
export const ASK_OPTION_LABEL_MAX = 120;

export const askOptionSchema = z
  .object({
    label: cardText(1, ASK_OPTION_LABEL_MAX),
    description: cardText(0, 280).optional(),
    /** Where the option sits in its question's asset: the card's per-option View. */
    view: questionAssetViewSchema.optional(),
  })
  .strict();

/**
 * A question's visible length. The prompts ask for 400; the schema tolerates up to the 2000 the
 * persisted `attentionRequest` keeps, because a refused card used to reach the user as raw JSON
 * (a manager's 830-character question with five reply drafts). Longer still is clipped by
 * `normalizeAskRequest`, never refused, and the full text stays in the transcript.
 */
export const ASK_QUESTION_MAX = 2000;

export const askQuestionSchema = z
  .object({
    /** Stable key for the answer; defaults to the array index when omitted. */
    id: z.string().min(1).max(64).optional(),
    /** ≤12-char chip label (matches AskUserQuestion's `header`). */
    header: z.string().min(1).max(12),
    question: cardText(1, ASK_QUESTION_MAX),
    options: z
      .array(askOptionSchema)
      .min(2)
      .max(ASK_MAX_OPTIONS)
      .refine((opts) => new Set(opts.map((o) => o.label)).size === opts.length, {
        message: 'option labels must be unique within a question',
      }),
    multiSelect: z.boolean().optional(),
    /** 1-based index into the card's `assets`; the first when absent. 0: none (what `mergeAskRequests`
     *  writes for a question whose own card had no asset), so a merged card re-validates. */
    asset: z.number().int().min(0).max(QUESTION_ASSETS_MAX).optional(),
  })
  .strict();

export const askRequestSchema = z
  .object({
    /** The card's stable name (Questions inbox spec): re-asking with it replaces the older card. */
    id: questionCardIdSchema.optional(),
    /** The PR, issue or task the card is about; its end expires the card. */
    about: questionAboutSchema.optional(),
    /** The task assets the card asks about (files in that task's Assets), shown beside the options. */
    assets: questionAssetsSchema.optional(),
    /** What a publishing question would publish, shown in the card before the user picks. */
    preview: questionPreviewSchema.optional(),
    questions: z
      .array(askQuestionSchema)
      .min(1)
      .max(ASK_MAX_QUESTIONS)
      .refine((qs) => new Set(qs.map((q) => q.question)).size === qs.length, {
        message: 'question texts must be unique',
      }),
  })
  .strict();

export type AskOption = z.infer<typeof askOptionSchema>;
export type AskQuestion = z.infer<typeof askQuestionSchema>;
export type AskRequest = z.infer<typeof askRequestSchema>;

export interface AskParseIssue {
  code: string;
  path: PropertyKey[];
  message: string;
}

/** The diagnostic parse result used at turn-end. The compatibility wrapper
 * below deliberately keeps returning `AskRequest | null`. `repaired` marks a
 * card that only exists because the payload's missing closers were appended
 * (#936) — callers surface it as a note rather than claiming a clean parse. */
export type AskMarkerParseResult =
  | { kind: 'none' }
  | { kind: 'invalid-json'; message: string }
  | { kind: 'invalid-structure'; issues: AskParseIssue[] }
  | { kind: 'valid'; request: AskRequest; normalized: boolean; repaired?: boolean };

/**
 * Parse a value into a validated `AskRequest`, or `null` when it does not match
 * (bad counts, over-length header, non-unique labels/questions, extra keys).
 * Callers degrade to plain text on `null` — the feature never makes the prose
 * fallback worse.
 */
export function parseAskRequest(value: unknown): AskRequest | null {
  const parsed = askRequestSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * The AskUser control marker: a trailing `CEZ:ASK <compact-json>` line (a
 * sibling of `CEZ:DONE` / `CEZ:MONITORING`). Detected on the *assembled* turn
 * text so delta-streaming backends can't split it — uniform across all three
 * backends. The JSON is greedily captured from the first `{` after the keyword
 * to the last `}` at end-of-text.
 */
export const ASK_MARKER_RE = /CEZ:ASK[ \t]+(\{[\s\S]*\})\s*$/;

/**
 * The payload candidate of the LAST `<keyword> ` occurrence in a turn — everything from there to
 * end-of-text — or `null` when the keyword never appears followed by whitespace.
 *
 * The LAST occurrence, deliberately. A model narrates: "as CEZ:ASK requires, here is my
 * question:" and then emits the real marker line. Anchoring on the first mention (what a
 * non-global `.exec()` does) captured that prose as the payload and refused a well-formed marker
 * as invalid JSON — observed on live unit runs, where the refusal was fatal. The candidate is
 * looser than the strict `*_MARKER_RE` shapes on purpose, so diagnostics can still distinguish a
 * malformed trailing marker from ordinary prose.
 *
 * Only a keyword that OPENS a line counts: a card whose own question text says `CEZ:ASK ` used to
 * anchor the parse inside its JSON and lose the whole card (review of #2616).
 */
function lastMarkerCandidate(turnText: string): string | null {
  const last = lastMarker(turnText);
  return last ? turnText.slice(last.index + last[0].length) : null;
}

/**
 * The marker a turn's card is read from: the last line-opening `CEZ:ASK `, unless its payload is no
 * JSON object, or there is none; then a mid-line `Some prose. CEZ:ASK {…}` whose object runs to
 * end-of-text, the shape `main` accepted before #2616.
 */
function lastMarker(text: string): RegExpExecArray | null {
  const line = lastMarkerLine(text);
  if (line && payloadIsObject(text.slice(line.index + line[0].length))) return line;
  return midLineMarker(text) ?? line;
}

function payloadIsObject(candidate: string): boolean {
  const payload = trimTrailingControlMarkers(candidate);
  for (const source of [payload, closeUnbalancedJson(payload)]) {
    if (source === null) continue;
    try {
      return isRecord(JSON.parse(source));
    } catch {
      // try the repaired payload (#936)
    }
  }
  return false;
}

/** Mid-line markers examined at most, from the end (bounds the scan). */
const ASK_MAX_MID_LINE_MARKERS = 50;
const ASK_MID_LINE_RE = /CEZ:ASK[ \t]+(?=\{)/g;

/**
 * The EARLIEST of the last mid-line markers whose JSON object closes exactly at end-of-text
 * (control markers after it aside). Earliest, so a `CEZ:ASK {` quoted inside the card's own text
 * never anchors the parse inside it.
 */
function midLineMarker(text: string): RegExpExecArray | null {
  const matches = [...text.matchAll(ASK_MID_LINE_RE)].slice(-ASK_MAX_MID_LINE_MARKERS);
  for (const match of matches) {
    const payload = trimTrailingControlMarkers(text.slice(match.index + match[0].length));
    if (objectEnd(payload) === payload.length) return match;
  }
  return null;
}

/** A `CEZ:ASK ` that opens a line (indentation allowed): the only shape that can become a card. */
const ASK_LINE_RE = /^[ \t]*CEZ:ASK[ \t]+/gm;

/** Does the text hold a line that opens with `CEZ:ASK `? */
export function hasAskMarkerLine(text: string): boolean {
  return lastMarkerLine(text) !== null;
}

function lastMarkerLine(text: string): RegExpExecArray | null {
  let last: RegExpExecArray | null = null;
  for (const match of text.matchAll(ASK_LINE_RE)) last = match;
  return last;
}

/**
 * Drop the control-marker lines a role prompt tells an agent to append AFTER its payload
 * (`CEZ:MONITORING` after a dispatch, `CEZ:DONE` after a report). They are protocol, not JSON, and
 * a candidate that runs to end-of-text would otherwise carry them into `JSON.parse` — a failure
 * `closeUnbalancedJson` cannot repair, because nothing is unbalanced.
 *
 * Peeled line by line rather than with one anchored regex: the old
 * `/(?:\s*\n\s*CEZ:(?:MONITORING|DONE)\s*)+$/` let three `\s*` runs fight over the same newlines,
 * so a turn ending in a few thousand blank lines backtracked cubically — 8,000 newlines held the
 * server's event loop for 85 s (CodeQL js/redos, alert #10). Only a marker on its OWN line is
 * dropped, as before.
 */
/** A `CEZ:ASK-CLOSE` line after the card is applied separately, never part of the JSON. */
const ASK_CLOSE_ONE_LINE_RE = /^CEZ:ASK-CLOSE[ \t]+\S/;

function trimTrailingControlMarkers(candidate: string): string {
  let text = candidate.trimEnd();
  for (;;) {
    const newline = text.lastIndexOf('\n');
    if (newline < 0) return text;
    const line = text.slice(newline + 1).trim();
    if (line !== 'CEZ:MONITORING' && line !== 'CEZ:DONE' && !ASK_CLOSE_ONE_LINE_RE.test(line)) return text;
    text = text.slice(0, newline).trimEnd();
  }
}

/**
 * Remove the LAST `<keyword> …` marker from a text, from the keyword to end-of-text (a repaired
 * payload, #936, may end short of the closers this module appended). The twin of
 * `lastMarkerCandidate`: an earlier prose mention of the keyword survives the strip.
 */
function stripLastMarker(text: string): string {
  const last = lastMarker(text);
  if (!last) return text;
  return text.slice(0, last.index).replace(/\s+$/, '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** GitHub's own spellings of a review state (`request_changes`, `REQUEST_CHANGES`, `CHANGES_REQUESTED`).
 *  Dropping them left a request-changes card with no recommended state, so it posted as a comment. */
const REVIEW_STATE_ALIASES: Record<string, QuestionReviewState> = {
  'comment': 'comment', 'commented': 'comment',
  'approve': 'approve', 'approved': 'approve',
  'request-changes': 'request-changes', 'changes-requested': 'request-changes',
};

function normalizeRecommendation(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.recommendation) || typeof value.recommendation.state !== 'string') return value;
  const state = REVIEW_STATE_ALIASES[value.recommendation.state.trim().toLowerCase().replace(/[\s_]+/g, '-')];
  return state && state !== value.recommendation.state ? { ...value, recommendation: { ...value.recommendation, state } } : value;
}

/**
 * A preview with every field that validates on its own, and every item that does: an empty `body`,
 * an over-long severity or one bad item drops only that part. `undefined` when nothing survives.
 */
export function salvagePreview(raw: unknown): QuestionPreview | undefined {
  const value = normalizeRecommendation(raw);
  const whole = questionPreviewSchema.safeParse(value);
  if (whole.success) return whole.data.items ? { ...whole.data, items: pinItemIds(whole.data.items) } : whole.data;
  if (!isRecord(value)) return undefined;
  const shape = questionPreviewSchema.shape;
  const kept: Record<string, unknown> = {};
  for (const key of Object.keys(shape) as Array<keyof typeof shape>) {
    if (key === 'items' || !hasOwn(value, key)) continue;
    const field = shape[key].safeParse(value[key]);
    if (field.success && field.data !== undefined) kept[key] = field.data;
  }
  if (isRecord(value.recommendation) && kept.recommendation === undefined && typeof value.recommendation.reason === 'string' && value.recommendation.reason.trim()) {
    kept.recommendation = { reason: value.recommendation.reason.trim().slice(0, 800) };
  }
  if (Array.isArray(value.items)) {
    const items = pinItemIds(value.items.map((item) => salvageItem(item)));
    if (items.length > 0) kept.items = items;
  }
  const result = questionPreviewSchema.safeParse(kept);
  return result.success && Object.keys(result.data).length > 0 ? result.data : undefined;
}

/**
 * Salvaged items with every id pinned to the item's position in the AGENT's list, before a broken
 * item drops out: "Post items: 2" must name the agent's own item 2, not whatever slid into that slot.
 * Only an id that collides is replaced; the rest keep theirs. When the agent mixed ids and no ids,
 * the ones cezar gives are `p<position>`, so "Post items: 2" cannot mean two items (review of #2616).
 */
function pinItemIds(salvaged: ReadonlyArray<QuestionPreviewItem | undefined>): QuestionPreviewItem[] {
  const explicit = new Set<string>();
  const firstOwner = new Map<string, number>();
  salvaged.forEach((item, index) => {
    if (item?.id === undefined) return;
    explicit.add(item.id);
    if (!firstOwner.has(item.id)) firstOwner.set(item.id, index);
  });
  const used = new Set<string>(explicit);
  const prefix = explicit.size > 0 && salvaged.some((item) => item !== undefined && item.id === undefined) ? 'p' : '';
  // The positions of every item that will need one: a collision skips them, so each keeps its own.
  const positions = new Set(salvaged.flatMap((item, index) => (item && (item.id === undefined || firstOwner.get(item.id) !== index) ? [index + 1] : [])));
  const pinned: QuestionPreviewItem[] = [];
  salvaged.forEach((item, index) => {
    if (!item || pinned.length >= QUESTION_PREVIEW_ITEMS_MAX) return;
    if (item.id !== undefined && firstOwner.get(item.id) === index) {
      pinned.push(item);
      return;
    }
    // Nothing dropped above it and its position is free: the position already is its id.
    if (prefix === '' && item.id === undefined && pinned.length === index && !used.has(String(index + 1))) {
      used.add(String(index + 1));
      pinned.push(item);
      return;
    }
    // No id, or a duplicate of an earlier one: its position, unless taken; then the next free number
    // no other such item sits at, never a made-up `1-2` the agent cannot map back (review of #2616).
    let n = index + 1;
    while (used.has(`${prefix}${n}`) || (n !== index + 1 && positions.has(n))) n += 1;
    const id = `${prefix}${n}`;
    used.add(id);
    pinned.push({ ...item, id });
  });
  return pinned;
}

function salvageItem(value: unknown): QuestionPreviewItem | undefined {
  const whole = questionPreviewItemSchema.safeParse(value);
  if (whole.success) return whole.data;
  if (!isRecord(value) || typeof value.body !== 'string' || !value.body.trim()) return undefined;
  const shape = questionPreviewItemSchema.shape;
  const kept: Record<string, unknown> = { body: value.body.slice(0, 8000) };
  for (const key of Object.keys(shape) as Array<keyof typeof shape>) {
    if (key === 'body' || !hasOwn(value, key)) continue;
    const field = shape[key].safeParse(value[key]);
    if (field.success && field.data !== undefined) kept[key] = field.data;
  }
  if (kept.severity === undefined && typeof value.severity === 'string' && value.severity.trim()) kept.severity = value.severity.trim().slice(0, 24);
  const result = questionPreviewItemSchema.safeParse(kept);
  return result.success ? result.data : undefined;
}

/**
 * Recover only presentation drift that cannot change the user's available
 * choices. Unknown keys are discarded, and the display-only header and option
 * description are clipped to their documented bounds. Counts, required text,
 * types, and uniqueness remain schema-enforced; questions/options are never
 * dropped to manufacture validity.
 */
function normalizeAskRequest(value: unknown, clipped: string[] = []): unknown {
  if (!isRecord(value)) return value;
  const request: Record<string, unknown> = {};
  // An invalid id or about is dropped, never the card: they only help close it later.
  if (questionCardIdSchema.safeParse(value.id).success) request.id = value.id;
  if (questionAboutSchema.safeParse(value.about).success) request.about = value.about;
  // Assets only point at what to look at: a bad one is dropped, never the card.
  if (questionAssetsSchema.safeParse(value.assets).success) request.assets = value.assets;
  // A malformed preview is salvaged field by field, never the card: `"body":""` once cost PR 4242 its drafts.
  const preview = salvagePreview(value.preview);
  if (preview) request.preview = preview;
  if (!hasOwn(value, 'questions')) return request;
  request.questions = Array.isArray(value.questions)
    ? value.questions.map((question) => {
        if (!isRecord(question)) return question;
        const normalized: Record<string, unknown> = {};
        for (const key of ['id', 'question', 'multiSelect'] as const) {
          if (hasOwn(question, key)) normalized[key] = question[key];
        }
        if (typeof question.asset === 'number' && Number.isInteger(question.asset) && question.asset >= 0 && question.asset <= QUESTION_ASSETS_MAX) {
          normalized.asset = question.asset;
        }
        if (typeof question.question === 'string' && askVisibleText(question.question).length > ASK_QUESTION_MAX) {
          normalized.question = `${clipVisible(question.question, ASK_QUESTION_MAX - 1).trimEnd()}…`;
          clipped.push(question.question);
        }
        if (hasOwn(question, 'header')) {
          normalized.header =
            typeof question.header === 'string' ? question.header.slice(0, 12) : question.header;
        }
        if (hasOwn(question, 'options')) {
          normalized.options = Array.isArray(question.options)
            ? question.options.map((option) => {
                if (!isRecord(option)) return option;
                const next: Record<string, unknown> = {};
                if (hasOwn(option, 'label')) next.label = option.label;
                if (questionAssetViewSchema.safeParse(option.view).success) next.view = option.view;
                if (hasOwn(option, 'description')) {
                  next.description =
                    typeof option.description === 'string'
                      ? clipVisible(option.description, 280)
                      : option.description;
                }
                return next;
              })
            : question.options;
        }
        return normalized;
      })
    : value.questions;
  return request;
}

/**
 * Repair the one syntax slip that actually happens (#936): a payload complete
 * except for its closing brackets, because an agent hand-writing a long
 * one-line JSON blob dropped a trailing `}` or the output-token limit cut the
 * stream. Scan `src` tracking string/escape state and the stack of open
 * `{` / `[`, then append the missing closers in reverse. Returns `null` when
 * the text is not *only* missing closers.
 *
 * The guards keep a genuinely truncated stream refused rather than silently
 * turned into a half-question: the payload must end on a **completed**
 * structural value (`}` or `]` — never mid-string, after a `,`, or after a
 * `:`), the scan must end outside a string literal, every closer must match its
 * opener, and at least one opener must still be unclosed (an already-balanced
 * payload has nothing to repair — it failed `JSON.parse` for some other reason,
 * e.g. a trailing comma, and stays rejected). Only syntax is repaired: the
 * result goes through the unchanged `askRequestSchema`, so a repair that yields
 * fewer than 2 options or a bad header still degrades to plain text.
 */
function closeUnbalancedJson(src: string): string | null {
  const text = src.trimEnd();
  if (!/[}\]]$/.test(text)) return null;
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (const ch of text) {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') stack.push('}');
    else if (ch === '[') stack.push(']');
    else if (ch === '}' || ch === ']') {
      if (stack.pop() !== ch) return null;
    }
  }
  if (inString || stack.length === 0) return null;
  return text + stack.reverse().join('');
}

/**
 * Escape a `"` inside a string value that is not followed by what ends a string (`:`, `}`, `]`,
 * or `,` then the next value): a weak model closing `„text"` with an ASCII quote. Syntax only; the
 * caller keeps the result only when the ask schema accepts it.
 */
function escapeInnerQuotes(src: string): string | null {
  let out = '';
  let inString = false;
  let changed = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
    } else if (ch === '\\') {
      out += ch + (src[i + 1] ?? '');
      i += 1;
    } else if (ch === '"') {
      const m = /^\s*(.?)\s*(.?)/.exec(src.slice(i + 1, i + 40));
      const n1 = m?.[1] ?? '';
      const n2 = m?.[2] ?? '';
      const closes = n1 === '' || n1 === ':' || n1 === '}' || n1 === ']' || (n1 === ',' && (n2 === '"' || n2 === '{' || n2 === '['));
      if (!closes) {
        out += '\\';
        changed = true;
      } else inString = false;
      out += ch;
    } else out += ch;
  }
  return changed ? out : null;
}

function issuesOf(error: z.ZodError): AskParseIssue[] {
  return error.issues.map((issue) => ({
    code: issue.code,
    path: issue.path,
    message: issue.message,
  }));
}

/**
 * Parse a trailing marker with an actionable result for diagnostics. Two
 * bounded forgiveness layers sit under the schema, and neither loosens it: a
 * payload that fails `JSON.parse` only for missing closers is repaired
 * (`closeUnbalancedJson`, #936), then a parseable near-valid request gets one
 * normalization pass (`normalizeAskRequest`). Structural violations remain
 * rejected so the raw fallback stays readable.
 */
/**
 * Did the turn END on a card attempt? Only then is a refusal reported or the text replaced (#2586).
 * The last `CEZ:ASK` must open its own line, and nothing but whitespace may follow its JSON object
 * once it closes (an unclosed object counts: the stream cut it); a non-object payload must be the
 * last line. `Use CEZ:ASK {…} for questions` in prose is not an ask.
 */
export function askMarkerAttempted(turnText: string): boolean {
  const text = turnText.trimEnd();
  const last = lastMarker(text);
  if (!last) return false;
  const payload = trimTrailingControlMarkers(text.slice(last.index + last[0].length)).trimStart();
  // `CEZ:ASK not-json` as the turn's last line is a broken card, not prose.
  if (!payload.startsWith('{')) return !payload.includes('\n');
  const end = objectEnd(payload);
  return end === undefined || payload.slice(end).trim() === '';
}

/** Where the leading JSON object closes (string-aware), or `undefined` when it never does. */
function objectEnd(text: string): number | undefined {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth += 1;
    else if ((ch === '}' || ch === ']') && --depth === 0) return index + 1;
  }
  return undefined;
}

export function parseAskMarkerResult(turnText: string): AskMarkerParseResult {
  return parseMarker(turnText).result;
}

/** The parse result plus what `stripAskMarker` needs: the parsed payload and any clipped question texts. */
function parseMarker(turnText: string): { result: AskMarkerParseResult; raw?: unknown; clipped: string[] } {
  const clipped: string[] = [];
  const candidate = lastMarkerCandidate(turnText.trimEnd());
  if (candidate === null) return { result: { kind: 'none' }, clipped };
  const payload = trimTrailingControlMarkers(candidate);
  let raw: unknown;
  let repaired = false;
  try {
    raw = JSON.parse(payload);
  } catch (error) {
    const closed = closeUnbalancedJson(payload);
    try {
      if (closed === null) throw error;
      raw = JSON.parse(closed);
      repaired = true;
    } catch {
      // Trailing junk after the balanced object (a stray `|`) and/or an unescaped inner quote;
      // kept only when the ask schema accepts the result.
      const body = /^(\{[\s\S]*\})\s*[^\p{L}\p{N}{}\s]{1,8}$/u.exec(payload)?.[1] ?? payload;
      for (const attempt of [body, escapeInnerQuotes(body)]) {
        if (attempt === null || attempt === payload) continue;
        try {
          const parsed: unknown = JSON.parse(attempt);
          if (!isRecord(parsed)) continue;
          if (!askRequestSchema.safeParse(parsed).success && !askRequestSchema.safeParse(normalizeAskRequest(parsed, [])).success) continue;
          raw = parsed;
          repaired = true;
          break;
        } catch {
          // next repair
        }
      }
      if (!repaired) {
        return {
          result: { kind: 'invalid-json', message: error instanceof Error ? error.message : 'invalid JSON' },
          clipped,
        };
      }
    }
  }

  // `CEZ:ASK "card"` in prose parses as JSON but is no card: keep the text as written (#2586).
  if (!isRecord(raw)) return { result: { kind: 'invalid-json', message: 'the payload is not a JSON object' }, clipped };
  const strict = askRequestSchema.safeParse(raw);
  if (strict.success) return { result: { kind: 'valid', request: strict.data, normalized: false, repaired }, raw, clipped };

  const normalized = askRequestSchema.safeParse(normalizeAskRequest(raw, clipped));
  if (normalized.success)
    return { result: { kind: 'valid', request: normalized.data, normalized: true, repaired }, raw, clipped };
  return { result: { kind: 'invalid-structure', issues: issuesOf(normalized.error) }, raw, clipped: [] };
}

/** One line per issue, for the agent that has to fix its card: `questions.0.question: …`. */
export function describeAskIssues(result: AskMarkerParseResult, limit = 5): string | undefined {
  if (result.kind === 'invalid-json') return `the payload is not valid JSON (${result.message})`;
  if (result.kind !== 'invalid-structure') return undefined;
  const lines = result.issues.slice(0, limit).map((issue) => `${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}`);
  const more = result.issues.length > limit ? `; and ${result.issues.length - limit} more` : '';
  return `${lines.join('; ')}${more}`;
}

const stringOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

/**
 * A card the schema refused, as readable prose instead of its JSON: every question and option
 * the payload carried, so the user can still answer in the composer.
 */
function askFallbackProse(raw: unknown): string {
  const questions = isRecord(raw) && Array.isArray(raw.questions) ? raw.questions.filter(isRecord) : [];
  const blocks = questions.flatMap((question) => {
    const header = stringOf(question.header);
    const text = stringOf(question.question);
    if (!header && !text) return [];
    const options = (Array.isArray(question.options) ? question.options : []).filter(isRecord).flatMap((option) => {
      const label = stringOf(option.label);
      const description = stringOf(option.description);
      return label ? [`- ${label}${description ? ` — ${description}` : ''}`] : [];
    });
    return [[header && text ? `**${header}** — ${text}` : `**${header ?? text}**`, ...options].join('\n')];
  });
  if (blocks.length === 0) return '_(The question card could not be shown.)_';
  return blocks.join('\n\n');
}

/**
 * Extract and validate a trailing `CEZ:ASK <json>` marker from assembled turn
 * text. Returns a strict or safely normalized `AskRequest`, or `null` when
 * there is no marker or its payload remains invalid (caller degrades to plain
 * text — the prose fallback is never made worse).
 */
export function parseAskMarker(turnText: string): AskRequest | null {
  const parsed = parseAskMarkerResult(turnText);
  return parsed.kind === 'valid' ? parsed.request : null;
}

/**
 * Replace a trailing `CEZ:ASK <json>` marker in one text event so transcripts stay free of
 * protocol noise. A valid card is stripped (it renders as the ask card), with the full text of any
 * question `normalizeAskRequest` clipped kept below. A card the schema refused becomes readable
 * prose — its questions and options, never the JSON — so the user can still answer in the
 * composer. A payload that is not JSON at all stays as written: nothing in it can be read safely.
 * Delta backends may split the marker across events — then it stays visible; detection on the
 * assembled turn text is unaffected (same best-effort caveat as the `CEZ:DONE` / `CEZ:MONITORING`
 * strippers).
 *
 * The strip runs from the `CEZ:ASK` keyword to end-of-text rather than to a trailing `}`: a
 * repaired payload (#936) may end on `]`, or on the last character before the closers this module
 * appended, and half a marker left under a rendered card is protocol noise the card replaced.
 */
export function stripAskMarker(text: string): string {
  const { result, raw, clipped } = parseMarker(text);
  if (result.kind === 'none' || result.kind === 'invalid-json') return text;
  // A refused payload the turn did not end on is a prose mention: left as written.
  if (result.kind === 'invalid-structure' && !askMarkerAttempted(text)) return text;
  const before = stripLastMarker(text);
  const after = result.kind === 'valid' ? clipped.join('\n\n') : askFallbackProse(raw);
  return [before, after].filter(Boolean).join('\n\n');
}

/** How many stacked `CEZ:ASK` lines one reply may turn into cards. */
export const ASK_MAX_CARDS = 10;

/** Marker lines one split reads at all; past them the text stays as written (bounds the scan). */
const ASK_MAX_MARKER_LINES = ASK_MAX_CARDS * 5;

/**
 * A card that sits on its own line with prose after it, in a stack the turn ended on: the card
 * text and that prose. `undefined` when the last marker line is not one whole JSON object.
 */
function ownLineCard(text: string): { card: string; after: string } | undefined {
  const last = lastMarkerLine(text);
  if (!last) return undefined;
  const start = last.index + last[0].length;
  if (text[start] !== '{') return undefined;
  const end = objectEnd(text.slice(start));
  if (end === undefined) return undefined;
  const lineEnd = text.indexOf('\n', start + end);
  if (text.slice(start + end, lineEnd < 0 ? text.length : lineEnd).trim() !== '') return undefined;
  return { card: text.slice(0, start + end), after: text.slice(start + end).trim() };
}

/**
 * Every card a turn ends on, oldest first, and the text without them (PR 4242: a manager reply
 * carried two `CEZ:ASK` lines; only the last became a card and the first stayed raw JSON). Each
 * result is read like `stripAskMarker` reads its one: a valid card leaves only its clipped question
 * texts, a refused one its prose, and a payload that is not JSON at all stays as written, for the
 * cockpit to fold behind "View source" — and the cards above it are still read.
 *
 * Once the turn ended on a card, an earlier card on its own line may have prose after it, and a
 * card past `ASK_MAX_CARDS` is refused as prose rather than left as JSON (review of #2616).
 */
export function splitAskMarkers(turnText: string): { text: string; results: AskMarkerParseResult[] } {
  let rest = turnText;
  // `verbatim`: the tail is the original text from `rest`'s end, separator included.
  const found: Array<{ result: AskMarkerParseResult; tail: string; verbatim?: boolean }> = [];
  for (let lines = 0; lines < ASK_MAX_MARKER_LINES; lines += 1) {
    let { result, raw, clipped } = parseMarker(rest);
    if (result.kind === 'none') break;
    let source = rest;
    let after = '';
    // A refused payload the turn did not end on is a prose mention, as in `stripAskMarker`.
    if (result.kind !== 'valid' && !askMarkerAttempted(rest)) {
      const own = found.length > 0 ? ownLineCard(rest) : undefined;
      if (!own) break;
      ({ result, raw, clipped } = parseMarker(own.card));
      source = own.card;
      after = own.after;
    }
    const before = stripLastMarker(source);
    if (result.kind === 'invalid-json') {
      // Nothing in it reads safely: it stays where it was, as written.
      found.unshift({ result, tail: rest.slice(before.length), verbatim: true });
    } else if (found.filter((entry) => !entry.verbatim).length >= ASK_MAX_CARDS) {
      const tooMany: AskMarkerParseResult = {
        kind: 'invalid-structure',
        issues: [{ code: 'too_big', path: [], message: `one reply may stack at most ${ASK_MAX_CARDS} cards` }],
      };
      found.unshift({ result: tooMany, tail: [askFallbackProse(raw), after].filter(Boolean).join('\n\n') });
    } else {
      const shown = result.kind === 'valid' ? clipped.join('\n\n') : askFallbackProse(raw);
      found.unshift({ result, tail: [shown, after].filter(Boolean).join('\n\n') });
    }
    rest = before;
  }
  let text = rest;
  for (const entry of found) {
    text = entry.verbatim ? text + entry.tail : [text, entry.tail].filter(Boolean).join('\n\n');
  }
  return { text, results: found.map((entry) => entry.result) };
}

/**
 * The stacked cards of one task turn as the ONE card a run can raise: every valid card's
 * questions in order (a repeated question text once), up to `ASK_MAX_QUESTIONS`. `about` is the
 * union of every card's (the last card's first when it overflows `QUESTION_ABOUT_MAX`), so the merged
 * card still closes when any of their work ends. The preview is the last card's that has one, and
 * the assets are every card's, up to `QUESTION_ASSETS_MAX`.
 *
 * The `id` is the LAST card's alone: a run holds one card, so an earlier card's id names nothing
 * once merged, and a later `CEZ:ASK-CLOSE` or re-ask with it does not reach the merged card.
 */
export function mergeAskRequests(requests: readonly AskRequest[]): AskRequest | null {
  if (requests.length <= 1) return requests[0] ?? null;
  const questions: AskQuestion[] = [];
  const texts = new Set<string>();
  const ids = new Set<string>();
  // Every card's assets, once each; a question's `asset` is re-pointed into the merged list.
  const assets: NonNullable<AskRequest['assets']> = [];
  for (const request of requests) {
    const at = (request.assets ?? []).map((asset) => {
      const key = JSON.stringify(asset);
      let index = assets.findIndex((entry) => JSON.stringify(entry) === key);
      if (index < 0 && assets.length < QUESTION_ASSETS_MAX) index = assets.push(asset) - 1;
      return index;
    });
    for (const original of request.questions) {
      const own = at[(original.asset ?? 1) - 1];
      const { asset: _asset, ...base } = original;
      // `asset: 0` (merged cards only): this question has none here, so the cockpit never shows another card's.
      const question: AskQuestion = own === 0 ? base : { ...base, asset: own === undefined || own < 0 ? 0 : own + 1 };
      if (texts.has(question.question) || questions.length >= ASK_MAX_QUESTIONS) continue;
      texts.add(question.question);
      // Two cards may both name a question `scope`: the second answers by position instead.
      if (question.id !== undefined && ids.has(question.id)) {
        const { id: _id, ...rest } = question;
        questions.push(rest);
        continue;
      }
      if (question.id !== undefined) ids.add(question.id);
      questions.push(question);
    }
  }
  const last = requests.at(-1)!;
  const newestFirst = [...requests].reverse();
  const preview = newestFirst.find((request) => request.preview)?.preview;
  const refs = new Map<string, NonNullable<AskRequest['about']>[number]>();
  for (const ref of newestFirst.flatMap((request) => [...(request.about ?? [])].reverse())) {
    const key = JSON.stringify(ref);
    if (!refs.has(key)) refs.set(key, ref);
  }
  const about = [...refs.values()].slice(0, QUESTION_ABOUT_MAX).reverse();
  return {
    ...(last.id ? { id: last.id } : {}),
    ...(about.length > 0 ? { about } : {}),
    ...(assets.length > 0 ? { assets } : {}),
    ...(preview ? { preview } : {}),
    questions: assets.length > 0 ? questions : questions.map(({ asset: _asset, ...question }) => question),
  };
}

/** One `CEZ:ASK-CLOSE <id> [reason]` line: the agent withdraws its own card (Questions inbox spec). */
export interface AskCloseMarker {
  /** The card's `id`, or a header when the card had none. */
  id: string;
  reason?: string;
}

const ASK_CLOSE_LINE_RE = /^[ \t]*CEZ:ASK-CLOSE[ \t]+(\S{1,64})(?:[ \t]+([^\n]*?))?[ \t]*$/gm;
export const ASK_CLOSE_REASON_MAX = 140;

/** Every `CEZ:ASK-CLOSE` line in a turn, each on its own line, in order. */
export function parseAskCloseMarkers(turnText: string): AskCloseMarker[] {
  const found: AskCloseMarker[] = [];
  for (const match of turnText.matchAll(ASK_CLOSE_LINE_RE)) {
    const reason = match[2]?.trim().slice(0, ASK_CLOSE_REASON_MAX);
    found.push({ id: match[1]!, ...(reason ? { reason } : {}) });
  }
  return found;
}

/** Drop `CEZ:ASK-CLOSE` lines from text the user reads: protocol, not prose. */
export function stripAskCloseMarkers(text: string): string {
  return text.replace(ASK_CLOSE_LINE_RE, '').replace(/\n{3,}/g, '\n\n').trimEnd();
}
