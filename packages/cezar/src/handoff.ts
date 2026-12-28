import { closeSync, constants, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Per-task handoff journal (spec 007): `.ai/cezar/runs/<runId>.handoff.md`,
 * next to the run's NDJSON events and outside the task worktree — it survives
 * worktree removal. Cez seeds the skeleton and appends heartbeats; the agent
 * (told via CEZ_HANDOFF_FILE + the system-prompt fragment below) keeps the
 * "Progress log" and "Resume notes" sections up to date. Everything here is
 * best-effort: the handoff is a journal, never a reason to fail a run.
 */

export function handoffPath(dataDir: string, runId: string): string {
  return join(dataDir, 'runs', `${runId}.handoff.md`);
}

export interface HandoffSeed {
  id: string;
  title: string;
  workflow: string;
  task: string;
  branch?: string;
  worktreePath?: string;
}

/** Maximum number of engine heartbeat entries retained in a Progress log. */
export const MAX_HANDOFF_HEARTBEATS = 100;

interface ParsedHeartbeat {
  raw: string;
  timestamp: string;
  note: string;
  count: number;
  coalesced: boolean;
}

const HEARTBEAT_RE = /^(?:- )?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?Z) — ((?:turn complete|step "|picked from).*)$/;
const COUNT_SUFFIX_RE = / \(×(\d+)\)$/;

function parseHeartbeat(line: string): ParsedHeartbeat | undefined {
  const match = HEARTBEAT_RE.exec(line);
  if (!match) return undefined;
  const timestamp = match[1];
  const rawNote = match[2];
  if (!timestamp || !rawNote) return undefined;
  const timestampParts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{3})?)?Z$/.exec(
    timestamp,
  );
  if (!timestampParts) return undefined;
  const parsedDate = new Date(timestamp);
  if (
    !Number.isFinite(parsedDate.getTime()) ||
    parsedDate.getUTCFullYear() !== Number(timestampParts[1]) ||
    parsedDate.getUTCMonth() + 1 !== Number(timestampParts[2]) ||
    parsedDate.getUTCDate() !== Number(timestampParts[3]) ||
    parsedDate.getUTCHours() !== Number(timestampParts[4]) ||
    parsedDate.getUTCMinutes() !== Number(timestampParts[5]) ||
    parsedDate.getUTCSeconds() !== Number(timestampParts[6] ?? 0)
  ) {
    return undefined;
  }
  const countMatch = COUNT_SUFFIX_RE.exec(rawNote);
  const count = countMatch ? Number(countMatch[1]) : 1;
  if (!Number.isSafeInteger(count) || count < 1) return undefined;
  return {
    raw: line,
    timestamp,
    note: countMatch ? rawNote.slice(0, countMatch.index) : rawNote,
    count,
    coalesced: false,
  };
}

function formatHeartbeat(heartbeat: ParsedHeartbeat): string {
  return `- ${heartbeat.timestamp} — ${heartbeat.note}${heartbeat.count > 1 ? ` (×${heartbeat.count})` : ''}`;
}

function boundProgressLog(text: string): string {
  const marker = '## Progress log\n';
  const markerIndex = text.indexOf(marker);
  if (markerIndex < 0) return text;

  const sectionStart = markerIndex + marker.length;
  const remainder = text.slice(sectionStart);
  const boundaryOffset = remainder.search(/^## /m);
  const sectionEnd = boundaryOffset < 0 ? text.length : sectionStart + boundaryOffset;
  const lines = text.slice(sectionStart, sectionEnd).split('\n');
  const coalesced: Array<string | ParsedHeartbeat> = [];
  let previousHeartbeat: ParsedHeartbeat | undefined;

  for (const line of lines) {
    const heartbeat = parseHeartbeat(line);
    if (!heartbeat) {
      coalesced.push(line);
      previousHeartbeat = undefined;
      continue;
    }
    if (
      previousHeartbeat &&
      previousHeartbeat.note === heartbeat.note &&
      previousHeartbeat.count <= Number.MAX_SAFE_INTEGER - heartbeat.count
    ) {
      previousHeartbeat.count += heartbeat.count;
      previousHeartbeat.coalesced = true;
      coalesced[coalesced.length - 1] = previousHeartbeat;
    } else {
      coalesced.push(heartbeat);
      previousHeartbeat = heartbeat;
    }
  }

  const eligible = coalesced.reduce<number[]>((indices, entry, index) => {
    if (typeof entry !== 'string') indices.push(index);
    return indices;
  }, []);
  const overflow = new Set(eligible.slice(MAX_HANDOFF_HEARTBEATS));
  const bounded = coalesced
    .filter((_, index) => !overflow.has(index))
    .map((entry) =>
      typeof entry === 'string' ? entry : entry.coalesced ? formatHeartbeat(entry) : entry.raw,
    )
    .join('\n');
  return `${text.slice(0, sectionStart)}${bounded}${text.slice(sectionEnd)}`;
}

/** Create the handoff skeleton. Idempotent — an existing file (resume,
 *  continuation) is never overwritten. Returns the file path. */
export function seedHandoffFile(dataDir: string, run: HandoffSeed): string {
  const file = handoffPath(dataDir, run.id);
  const header =
    `# Handoff — ${run.title}\n\n` +
    `**Task id:** ${run.id}\n` +
    `**Workflow:** ${run.workflow}\n` +
    (run.branch ? `**Branch:** ${run.branch}\n` : '') +
    (run.worktreePath ? `**Worktree:** ${run.worktreePath}\n` : '') +
    `\n## Goal\n\n${run.task.trim() || '(given as attachments only)'}\n\n` +
    `## Progress log\n\n` +
    `## Resume notes\n`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    // Exclusive creation preserves a journal another writer created while we seeded it,
    // and refuses existing symlinks (including dangling ones) without following them.
    writeFileSync(file, header, { encoding: 'utf8', flag: 'wx' });
  } catch {
    // best effort — a read-only data dir must not break the run
  }
  return file;
}

/** `- <ISO ts> — <note>`: the one Progress-log line shape, written by cez's heartbeat and by an
 *  agent's `cez handoff log`. A multi-line note is folded onto one line so it cannot break the
 *  section structure. */
export function progressLine(note: string, now: Date = new Date()): string {
  return `- ${now.toISOString()} — ${note.trim().replace(/\s*\n\s*/g, ' ')}\n`;
}

/**
 * Insert `line` right under the `## Progress log` header (newest at the top). An empty log keeps
 * one blank line before the next section's header. Missing header → append at the end.
 */
export function insertProgressLine(text: string, line: string): string {
  const marker = '## Progress log\n';
  const idx = text.indexOf(marker);
  if (idx < 0) return `${text}${text.endsWith('\n') || text === '' ? '' : '\n'}${line}`;
  const rest = text.slice(idx + marker.length).replace(/^\n+/, '');
  return `${text.slice(0, idx + marker.length)}\n${line}${rest.startsWith('## ') ? '\n' : ''}${rest}`;
}

/**
 * Replace the body of `## Resume notes` (up to the next `## ` header, or the end of the file) with
 * `notes`; empty notes clear it. Missing header → the section is appended.
 */
export function replaceResumeNotes(text: string, notes: string): string {
  const body = notes.trim();
  const section = `## Resume notes\n${body ? `\n${body}\n` : ''}`;
  const header = /^## Resume notes[ \t]*$/m.exec(text);
  if (!header) {
    const sep = text === '' ? '' : text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
    return `${text}${sep}${section}`;
  }
  const after = text.slice(header.index + header[0].length);
  const next = /\n## /.exec(after);
  return `${text.slice(0, header.index)}${section}${next ? `\n${after.slice(next.index + 1)}` : ''}`;
}

/** Preserve journal section boundaries even when a short credential matches a heading. */
export function publishHandoff(text: string, publish: (value: string) => string): string {
  return text.split(/(^## (?:Goal|Progress log|Resume notes)$)/m)
    .map((part, index) => index % 2 === 0 ? publish(part) : part)
    .join('');
}

export function updateHandoffFile(
  file: string,
  operation: 'log' | 'resume',
  value: string,
  now: Date,
  publish: (text: string) => string = (text) => text,
): void {
  editHandoffFile(file, (current) => {
    const text = publishHandoff(current, publish);
    const safe = publish(value);
    return operation === 'log' ? insertProgressLine(text, progressLine(safe, now)) : replaceResumeNotes(text, safe);
  });
}

/** Use the verified descriptor for I/O. A task may replace the journal's path. */
function withHandoffFile<T>(file: string, mode: number, use: (fd: number) => T): T {
  const fd = openSync(file, mode | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    // Verify that the entry is a regular file naming this inode, even on platforms
    // without O_NOFOLLOW.
    const entry = lstatSync(file);
    if (!opened.isFile() || opened.nlink !== 1 || !entry.isFile() || opened.dev !== entry.dev || opened.ino !== entry.ino) {
      throw new Error('Invalid handoff journal');
    }
    return use(fd);
  } finally {
    closeSync(fd);
  }
}

function editHandoffFile(file: string, edit: (text: string) => string): void {
  withHandoffFile(file, constants.O_RDWR, (fd) => {
    const current = readFileSync(fd, 'utf8');
    const next = edit(current);
    if (next === current) return;
    const bytes = Buffer.from(next);
    let offset = 0;
    while (offset < bytes.length) {
      const written = writeSync(fd, bytes, offset, bytes.length - offset, offset);
      if (written === 0) throw new Error('Could not write handoff journal');
      offset += written;
    }
    ftruncateSync(fd, bytes.length);
  });
}

/**
 * Cez's own heartbeat (the janitor pattern): insert a progress line under `## Progress log`, so
 * the file stays current even when the agent forgets to write. Missing file → no-op.
 */
export function appendHandoffHeartbeat(dataDir: string, runId: string, note: string): void {
  try {
    editHandoffFile(handoffPath(dataDir, runId), (text) =>
      boundProgressLog(insertProgressLine(text, progressLine(note))),
    );
  } catch {
    // best effort
  }
}

/** Full handoff markdown, or '' when the journal is unavailable. */
export function readHandoff(dataDir: string, runId: string, publish?: (text: string) => string): string {
  try {
    const text = withHandoffFile(handoffPath(dataDir, runId), constants.O_RDONLY, (fd) => readFileSync(fd, 'utf8'));
    return publish ? publishHandoff(text, publish) : text;
  } catch {
    return '';
  }
}

export function scrubHandoffFile(dataDir: string, runId: string, publish: (text: string) => string): void {
  try {
    editHandoffFile(handoffPath(dataDir, runId), (text) => publishHandoff(text, publish));
  } catch { /* A missing or read-only journal does not stop the task. */ }
}

/**
 * First few non-empty lines under "## Progress log" (spec 010 — the variant
 * comparison columns). Stops at the next `## ` header; '' when there's no
 * Progress log section or it's empty.
 */
export function handoffProgressExcerpt(text: string, maxLines = 3): string {
  const marker = '## Progress log';
  const idx = text.indexOf(marker);
  if (idx < 0) return '';
  const lines: string[] = [];
  for (const line of text.slice(idx + marker.length).split('\n')) {
    if (line.startsWith('## ')) break;
    const trimmed = line.trim();
    if (!trimmed) continue;
    lines.push(trimmed);
    if (lines.length >= maxLines) break;
  }
  return lines.join('\n');
}

export function deleteHandoff(dataDir: string, runId: string): void {
  try {
    rmSync(handoffPath(dataDir, runId), { force: true });
  } catch {
    // best effort
  }
}

/**
 * Is the global follow-up inbox on? (#471)
 *
 * Opt-in, off by default: agents kept hanging on stale, pre-saved follow-ups,
 * which made skill behavior unpredictable. This is the single source of truth —
 * `resolveCapabilities` reports it to the UI and `RunManager` enforces it on
 * every run, so the HTTP route, the `cezar run` CLI and the inbox's own "▶ Run"
 * cannot drift apart. The per-task handoff journal is a separate feature and is
 * never gated by this.
 *
 * An exact `'1'` opts in — the house spelling (`AGENTS.md`: "opt-in behind a
 * `CEZ_*` flag, off by default").
 */
export function followupsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CEZ_FOLLOWUPS === '1';
}

/**
 * Appended to every agent step's `--append-system-prompt` (spec 007). The
 * matching handoff/task env vars are set on every agent process;
 * CEZ_TODOS_FILE carries a usable path only when follow-up generation is
 * enabled (#444, #471) — opted-out runs get it empty, never absent, so an
 * inherited value from a parent cezar cannot shine through
 * (`RunManager.agentEnv`).
 */
export const HANDOFF_ONLY_INSTRUCTIONS = `## Handoff (cezar)

CEZ_HANDOFF_FILE (env) is the absolute path to this task's rolling handoff file. Treat it like a HANDOFF.md:
1. At the start of work, read it — "Resume notes" left by a previous session is your starting context.
2. After every meaningful milestone (passing tests, a commit, a PR, a scope decision), append one terse timestamped line under "## Progress log", newest at the top.
3. Before finishing or pausing, update "## Resume notes" with what's done, what's next and any blockers. Leave it empty only when the task is truly complete.
Use the commands, never a hand-written script: node "$CEZ_BIN" handoff log "<terse line>" inserts the timestamped line under "## Progress log"; node "$CEZ_BIN" handoff resume "<notes>" (or the notes on stdin, for several lines) replaces "## Resume notes", and handoff resume "" clears it. Only if CEZ_BIN is unset, edit the file directly.

Task completion marker: when the task's goal is fully achieved and you have no question for the user, end your final message with a line containing exactly CEZ:DONE — cez then closes the session and marks the task finished. If you are waiting on the user (a question, a decision, missing input), just end your message normally; the session stays open for their reply. Never emit CEZ:DONE while anything is unfinished or unverified.

Still-working marker: if you end a turn while still working on your OWN downstream work — a sub-agent you dispatched, or a long-running command you're monitoring — and are NOT waiting on the user for anything, end your final message with a line containing exactly CEZ:MONITORING. cez then shows the task as "monitoring" (still working) instead of asking for your attention. Dispatching a sub-agent is exactly this case, and it counts whether the sub-agent finishes inside this turn or runs in the background and reports back later through its own completion notification — cez has no sub-agent-completion event of its own, so an unmarked turn-end is indistinguishable from you asking the user a question, and it raises "needs you" and a browser notification for work nobody needs to look at. The test is one question: is the only thing between you and the next step work YOU started? Then the marker belongs there. A turn that fans work out ends like this, marker on the very last line:

    Dispatched 3 sub-agents to investigate the failing migration; I'll continue as soon as they report.
    CEZ:MONITORING

Use CEZ:MONITORING only for that in-progress case; use CEZ:DONE when the goal is done; end plainly (no marker) only when you are genuinely waiting on the user. Never combine CEZ:MONITORING with CEZ:DONE. A park is bounded, not indefinite: with an automatic re-check cadence configured cez wakes you on that cadence and, after the configured number of re-checks with no progress, hands the task to the user unless a dispatched child is still in flight; with no cadence configured it does the same after four times the configured waiting-session idle timeout (60 minutes by default, also the fallback when idle timeout is disabled), unless a dispatched child is still in flight. An unanswered hand-off raises attention and rests at waiting; when the configured idle timeout closes the session it stays waiting and the user's next message reopens it — so end each re-check turn with CEZ:MONITORING again while the downstream work is still pending.

Structured question marker: when you are blocked on a decision that is genuinely the user's to make — one you cannot resolve from the request, the code, or sensible defaults — and it comes down to a few concrete choices, end your turn with a single line CEZ:ASK <json> instead of asking in prose. cez renders it as clickable option chips in the cockpit so the user can answer in one tap. The <json> is ONE object on ONE line, the last thing in your message: {"questions":[{"header":"≤12-char label","question":"a clear question ending in ?","multiSelect":false,"options":[{"label":"short choice","description":"what it means / the trade-off"}]}]} — use only those keys (plus an optional non-empty per-question "id" up to 64 characters, and the card-level "id", "about", "assets" and "preview" below, with the per-question "asset" and per-option "view" that go with "assets"), with 1–20 questions, 2–10 options per question, unique question text and option labels, header 1–12 characters, question 1–2000, option label 1–120 (keep it short), and description at most 280. The JSON must be syntactically valid — every brace and bracket closed, no trailing commas; re-read the line before you send it, because a payload cez cannot parse is shown to the user as raw JSON instead of chips. The card itself gives every question an "Other…" field for the user's own answer and a "Need more info" choice, so never add either as an option yourself. An answer that is not one of your labels is the user's own: act on it. An answer asking for more information means the user cannot decide yet: explain what that question hinges on — the context, the trade-offs, what each option would change — then ask it again with CEZ:ASK; never guess an answer for it. Several decisions that are genuinely all the user's ride ONE card — do not drop any to fit a count, and do not split them across turns. Give the card itself a stable top-level "id" (1–64 letters, digits, ".", "_" or "-", e.g. {"id":"db-choice","questions":[…]}) and reuse that id when you ask the same thing again: the new card replaces the old one. When the decision is about a pull request, an issue or another task, say so with "about": [{"pr":123}], [{"issue":45}] or [{"task":"<projectId>/<runId>"}]; cez closes the card once that work is merged, closed or finished. A question you no longer need answered is withdrawn with a line of its own, CEZ:ASK-CLOSE <id> <reason> (the card's header when it had no id) — do that whenever cez lists an open question of yours that no longer needs the user. When the choices live in a file you wrote to the artifacts directory (a design page with variants, a report), name it so the card can show it beside the options: "assets":[{"file":"<file name in the artifacts directory>","label":"Design page"}] (1–3 entries, "label" optional, up to 40 characters), give each option that has a place in that page a "view" with the id of its element ("view":"variant-a", letters, digits, "-", "_", ".", ":"), and give each variant section of the page a matching id attribute; on a card with several assets, a question picks its own with "asset":<1-based index>. When the question is whether or how to PUBLISH something — a GitHub review and its inline comments, a comment, a PR body, a release note — the user must see exactly what would be posted: attach it as the card's "preview", never only as prose: "preview":{"kind":"review","summary":"one line: what the review found","recommendation":{"state":"comment|approve|request-changes","reason":"why that state"},"body":"text posted as a whole, verbatim","items":[{"id":"short-id","file":"path","line":12,"body":"the exact comment","hunk":"the diff hunk it sits on","side":"LEFT|RIGHT","why":"reason shown separately from the posting text","severity":"important|nit|…"}],"prUrl":"https://github.com/<owner>/<repo>/pull/<n>"} (every key optional except an item's "body"; at most 50 items). The user can skip single items: the answer then ends with a line "Post items: 1, 3 · skip: 2" (ids, else 1-based positions; give every item an "id" or none of them, never only some), and you publish ONLY the kept items, with the option they picked; "Post items: none" posts no item. The field "· state: approve" (or comment, request-changes) is the review state the user picked, and it wins over your recommendation. Only a review's "preview.body" is independently selectable. "· body: keep" publishes that exact draft verbatim, while "· body: skip" omits the body entirely, including any summary or replacement text. Older answers without a body field retain their original meaning. "Post items: none" with "· body: keep" posts the body alone. If you hand off publishing, forward the whole answer verbatim, including the Post items line and any recovered-draft ID mapping. Match every selected ID to the exact draft shown. Ask for a fresh preview if you cannot match an ID. When the user asks you to revise the drafts instead (the message names the card id and has inline item notes or a separate "Review body (preview.body)" note), change only what was asked, keep every other draft and its id as it was, post nothing, and ask again with CEZ:ASK on the SAME card id with the new "preview". When the user asks you to re-review this PR at the current head, review again at the current PR head, do not post, keep draft ids only if they still apply, and ask again with CEZ:ASK on the SAME card id with a new "preview" (default no --fresh). Prefer sensible defaults over asking; use CEZ:ASK only when the choice is truly the user's. Never combine CEZ:ASK with CEZ:DONE or CEZ:MONITORING.

The "Discard review (post nothing)" button answers "Don’t post. Publish nothing; keep the drafts local." A discard, including an older card's original no-post option, authorizes no GitHub write. End without posting or creating a pending review. Honor the original option's meaning on older cards. On a publishing answer, the explicit item, body and state fields determine the review to send. "Post items: none · state: approve · body: skip" authorizes an APPROVE without a body or inline comments. A skipped-items field may also follow "Post items: none".

When authorized to publish a GitHub review, act only within the task's permissions. If the publish answer includes a \`Review draft edits:\` JSON line, match every edited ID to the original draft and only then use its exact decoded body at the original location. Ignore edits for IDs outside the selected subset. Forward the whole answer verbatim, including edits and the original recovered-draft mapping. Map the chosen state to APPROVE, COMMENT or REQUEST_CHANGES. GitHub's direct POST /repos/{owner}/{repo}/pulls/{number}/reviews requires a body for COMMENT and REQUEST_CHANGES. When the user selects a nonempty "preview.body", send that exact body and only the selected inline comments to the direct endpoint with the chosen event. "preview.summary" is explanatory text on the card. If COMMENT or REQUEST_CHANGES has neither a nonempty selected body nor selected inline comments, ask for a new selection without making a GitHub write. For a bodyless COMMENT or REQUEST_CHANGES with selected inline comments, create a pending review at that endpoint with only the selected inline comments and the reviewed commit_id. Omit both body and event in that request. Then POST /repos/{owner}/{repo}/pulls/{number}/reviews/{review_id}/events with only the chosen event, using the review id from that create response. A bodyless APPROVE can use the direct endpoint with the chosen event and any selected comments, omitting the body. If the forge rejects a bodyless request, report its exact error and any pending review id. Do not retry with added text, publish individual comments as a fallback, or change the selected review state.

Task reference markers: as soon as you know which GitHub pull request or issue this task is ABOUT (it was named in the task, or you just opened it), declare it by emitting, on its own line in your message text: CEZ:PR=<number> and/or CEZ:ISSUE=<number>. Re-emit with the new number if the subject changes (e.g. you open a PR later in the task). Declare only the task's own subject — never a PR/issue you merely mention, list, or compare against. You may also emit CEZ:TITLE=<terse gerund phrase, max 40 chars, e.g. "implementing comment threads"> once the work has a clearer shape than its current title; cez uses these instead of guessing from the transcript. Emit it at most once per task: the first title sticks so the user can find the task again, and a later one is ignored. Put markers in plain message text, never inside a code fence, and above any CEZ:DONE / CEZ:MONITORING line — those two always come last.

## Pasted attachments
User-attached screenshots and files (PDF, text, archives — any type) are saved as real files; their absolute paths are listed in the message that carries them. Read a file from its path when you need its contents, and use the path when a task needs the file itself (saving, uploading, attaching to issues/PRs). An image also rides along inline, but that copy is for viewing only and does not survive later workflow steps, some backends or a compacted context, while the file on disk always does; a non-image attachment exists ONLY as the file at that path. Read the file whenever the user refers to a screenshot you cannot see inline, and never tell the user their attachment did not reach you without opening its path first.

## File links (#1923)
A file link in your message — relative (\`temp/summary.txt\`) or absolute — is not clickable in the cockpit: it renders as inert text, and the Files tab lists only tracked or non-ignored files, so a gitignored file (such as one under \`temp/\`) is not there either. Put short deliverables (a summary, a result, a snippet) inline in your message. For a file the user must reach, write it to the artifacts directory ($CEZ_ARTIFACTS_DIR) and name it there, or to a non-ignored path in the worktree and give that worktree-relative path — never link to a gitignored file as if it could be opened.`;

export const FOLLOWUP_INSTRUCTIONS = `## Follow-ups (cezar)

CEZ_TODOS_FILE (env) is the absolute path to the user's follow-up inbox — a JSON array. Only append an entry when a genuinely actionable follow-up remains: something concrete a human or the next agent still needs to decide or do (a review nit worth a dedicated pass, a manual step you cannot take yourself, a decision blocked on the user, a known next task). Do NOT append filler — a restated summary of what you just finished, a congratulatory note, or "no further action needed" is not a follow-up; when the task is simply done, skip this file entirely. When (and only when) a real follow-up exists, read the file (treat a missing file as []), append ONE object and write the whole array back:
{ "ts": "<ISO 8601>", "taskId": "<value of CEZ_TASK_ID>", "summary": "<one sentence: the concrete next action, not a status report>", "action": "<imperative user action, optional>", "prUrl": "<optional>", "suggestedSkill": "<optional skill name for the follow-up>", "suggestedArgs": "<optional>", "suggestedPrompt": "<optional freeform prompt for the follow-up task>", "runnable": <true when an agent can execute this follow-up, false when it is a note> }
Set "runnable": false for anything a human must do or merely read — manual QA, "remember to…", informational notes — and leave out suggestedSkill/suggestedPrompt for those; the inbox then offers "Acknowledge" instead of "Run". Set "runnable": true only when suggestedSkill or suggestedPrompt says what to actually execute.
Never modify or remove existing entries — append only.`;

/** Default-on combined contract retained for old callers and runs. */
export const HANDOFF_INSTRUCTIONS = `${HANDOFF_ONLY_INSTRUCTIONS}\n\n${FOLLOWUP_INSTRUCTIONS}`;
