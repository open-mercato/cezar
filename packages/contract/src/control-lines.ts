// Control lines (item-c466d0): the one registry of every directive an agent, manager or routine
// writes for cezar to act on, and the one parser every surface uses to keep them out of prose.
// Display only: the engines still read the original text. Node-free (bundled into the cockpit).

/** How a directive shows to the user. `card` is drawn from the server's own record (the ask card). */
export type ControlRender = 'card' | 'note' | 'hidden';

export interface ControlDirective {
  /** The directive as written, up to its first space, `=` or end: `CEZ:PR` for `CEZ:PR=12`. */
  name: string;
  render: ControlRender;
  /** What it is for, one line (the guard test prints it). */
  purpose: string;
}

/** Every directive cezar emits or asks for. `control-lines.guard.test.ts` fails on one missing here. */
export const CONTROL_DIRECTIVES: readonly ControlDirective[] = [
  { name: 'CEZ:ASK', render: 'card', purpose: 'A structured question; the server draws it as a card.' },
  { name: 'CEZ:ASK-CLOSE', render: 'hidden', purpose: 'Withdraws an open question card.' },
  { name: 'CEZ:DONE', render: 'hidden', purpose: 'Turn end: the task is finished.' },
  { name: 'CEZ:MONITORING', render: 'hidden', purpose: 'Turn end: waiting on its own downstream work.' },
  { name: 'CEZ:VERDICT', render: 'hidden', purpose: 'A review step’s verdict.' },
  { name: 'CEZ:PR', render: 'hidden', purpose: 'Declares the task’s pull request.' },
  { name: 'CEZ:ISSUE', render: 'hidden', purpose: 'Declares the task’s issue.' },
  { name: 'CEZ:TITLE', render: 'hidden', purpose: 'Names the task once.' },
  { name: 'CEZ:REVIEW-RESULT', render: 'hidden', purpose: 'A review child’s result for its parent.' },
  { name: 'CEZ:REVIEW-ERROR', render: 'hidden', purpose: 'A review child’s failure for its parent.' },
  { name: 'CEZ:NOTIFY', render: 'hidden', purpose: 'A running task wakes the manager that follows it.' },
  { name: 'CEZ:ROUTINE-FOLLOW-UP', render: 'note', purpose: 'A routine’s follow-up step for its goal.' },
  { name: 'MANAGER:IMPORTANT', render: 'hidden', purpose: 'Raises a manager message’s importance.' },
  { name: 'MANAGER:QUIET', render: 'hidden', purpose: 'Keeps a manager message quiet.' },
  // Legacy declarations, before the CEZ: spelling.
  { name: 'PR_NUMBER', render: 'hidden', purpose: 'Legacy PR declaration.' },
  { name: 'ISSUE_NUMBER', render: 'hidden', purpose: 'Legacy issue declaration.' },
  { name: 'PR_URL', render: 'hidden', purpose: 'Legacy PR declaration.' },
];

const BY_NAME = new Map(CONTROL_DIRECTIVES.map((directive) => [directive.name, directive]));

/** A directive's name at the start of `line`, known or not: `CEZ:` or `MANAGER:` and an upper-case word. */
const DIRECTIVE_NAME = /^(?:CEZ|MANAGER):[A-Z][A-Z0-9_-]*|^(?:PR_NUMBER|ISSUE_NUMBER|PR_URL)(?==)/;
/** A control prefix that is not a directive word (`CEZ:` alone, `CEZ:foo`): still never shown raw. */
const CONTROL_PREFIX = /^(?:CEZ|MANAGER):(?=\S|$)/;

export function controlDirective(name: string): ControlDirective | undefined {
  return BY_NAME.get(name);
}

export type ControlPiece =
  | { kind: 'text'; text: string }
  | { kind: 'control'; name: string; known: boolean; render: ControlRender; payload: string; raw: string };

const TURN_END = /^CEZ:(?:DONE|MONITORING|VERDICT[ \t:=]+[A-Za-z0-9][A-Za-z0-9_-]*)$/;
const TRAILING_ASK_CONTROL = /^(?:CEZ:(?:DONE|MONITORING|ASK-CLOSE[ \t]+\S.*))$/;
const ASK_PREFIX = /^CEZ:ASK[ \t]+/;
const INLINE_END_MARKERS = ['CEZ:ASK', 'CEZ:DONE', 'CEZ:MONITORING', 'CEZ:VERDICT'];
const LINE_MARKERS = [...INLINE_END_MARKERS, 'CEZ:ASK-CLOSE', 'CEZ:REVIEW-RESULT', 'CEZ:REVIEW-ERROR', 'CEZ:PR=', 'CEZ:ISSUE=', 'CEZ:TITLE=', 'CEZ:NOTIFY', 'MANAGER:IMPORTANT', 'MANAGER:QUIET'];

const TOKENS = /^ {0,3}(?<fence>`{3,}(?=[^`\n]*$)|~{3,})|(?<![\\`])(?<ticks>`+)|CEZ:|MANAGER:|^(?:PR_(?:NUMBER|URL)=|ISSUE_NUMBER=)/gm;
const INLINE_SPAN = /(`+)(?!`)(?:(?!\n(?:[ \t]*\r?\n| {0,3}(?:`{3,}(?=[^`\n]*$)|~{3,})))[\s\S])*?(?<!`)\1(?!`)/my;
const FENCE_END = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/gm;

// A damaged payload must not swallow a new paragraph or a later directive. JSON strings cannot
// contain literal newlines, and continued payload lines start with JSON tokens.
const JSON_CONTINUATION = /[ \t\r]*(?:\n|["{}[\],:]|-?\d+(?=[ \t\r\n,}\]]|$)|(?:true|false|null)(?=[ \t\r\n,}\]]|$))/y;

function jsonObject(text: string, start: number): { end: number; closed: boolean } {
  let depth = 0;
  let inString = false;
  const continuation = new RegExp(JSON_CONTINUATION);
  for (let at = start; at < text.length; at += 1) {
    const ch = text[at];
    if (ch === '\n') {
      continuation.lastIndex = at + 1;
      if (inString || !continuation.test(text)) return { end: at, closed: false };
    } else if (inString) {
      if (ch === '\\' && text[at + 1] !== '\n' && text[at + 1] !== '\r') at += 1;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}' && --depth === 0) return { end: at + 1, closed: true };
  }
  return { end: text.length, closed: false };
}

function lineEnd(text: string, at: number): number {
  const newline = text.indexOf('\n', at);
  return newline < 0 ? text.length : newline;
}

function onlyTrailingAskControl(text: string, at: number): boolean {
  while (at < text.length) {
    const end = lineEnd(text, at);
    const line = text.slice(at, end).trim();
    if (line && !TRAILING_ASK_CONTROL.test(line)) return false;
    at = end + 1;
  }
  return true;
}

function control(raw: string): Extract<ControlPiece, { kind: 'control' }> {
  const trimmed = raw.trim();
  const name = DIRECTIVE_NAME.exec(trimmed)?.[0] ?? trimmed.split(/[\s=]/, 1)[0] ?? trimmed;
  const directive = BY_NAME.get(name);
  const payload = trimmed.slice(name.length).replace(/^[ \t]*=?/, '').trim();
  return { kind: 'control', name, known: Boolean(directive), render: directive?.render ?? 'hidden', payload, raw };
}

/** The directives of a fenced block that holds nothing else, or null. */
function controlOnlyFence(text: string, contentStart: number, contentEnd: number): Array<Extract<ControlPiece, { kind: 'control' }>> | null {
  const inner = text.slice(contentStart, contentEnd);
  if (!inner.trim()) return null;
  const pieces = splitControlLines(inner);
  if (pieces.some((piece) => piece.kind === 'text' && piece.text.trim())) return null;
  const controls = pieces.filter((piece): piece is Extract<ControlPiece, { kind: 'control' }> => piece.kind === 'control');
  return controls.length ? controls : null;
}

/**
 * The text cut into prose and control lines. A line that starts with `CEZ:`/`MANAGER:` is never
 * prose, known or not, its wrapped JSON payload included; mid-sentence mentions and code stay
 * literal, except a fence that holds nothing but directives.
 */
export function splitControlLines(text: string, { streaming = false }: { streaming?: boolean } = {}): ControlPiece[] {
  if (!text.includes('CEZ:') && !text.includes('MANAGER:') && !/(?:PR_(?:NUMBER|URL)|ISSUE_NUMBER)=/.test(text)) return [{ kind: 'text', text }];
  const tokens = new RegExp(TOKENS);
  const inlineSpan = new RegExp(INLINE_SPAN);
  const fenceEnd = new RegExp(FENCE_END);
  const pieces: ControlPiece[] = [];
  let from = 0;
  const cut = (textEnd: number, resume: number, found: Array<Extract<ControlPiece, { kind: 'control' }>>, trimBefore: boolean) => {
    const before = text.slice(from, textEnd);
    const kept = trimBefore ? before.trimEnd() : before;
    if (kept) pieces.push({ kind: 'text', text: kept });
    pieces.push(...found);
    from = resume;
    tokens.lastIndex = resume;
  };
  for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
    const fence = token.groups?.fence;
    if (fence) {
      const contentStart = lineEnd(text, token.index) + 1;
      fenceEnd.lastIndex = contentStart;
      let closing = fenceEnd.exec(text);
      while (closing && !closing[1]!.startsWith(fence)) closing = fenceEnd.exec(text);
      const closeEnd = closing ? fenceEnd.lastIndex : text.length;
      const found = contentStart <= text.length ? controlOnlyFence(text, contentStart, closing ? closing.index : text.length) : null;
      if (found) {
        const start = text.lastIndexOf('\n', token.index - 1) + 1;
        cut(start, closeEnd < text.length ? closeEnd + 1 : closeEnd, found, false);
      } else tokens.lastIndex = closeEnd;
      continue;
    }
    if (token.groups?.ticks) {
      inlineSpan.lastIndex = token.index;
      if (inlineSpan.test(text)) tokens.lastIndex = inlineSpan.lastIndex;
      continue;
    }

    const start = text.lastIndexOf('\n', token.index - 1) + 1;
    const ownLine = /^[ \t]*$/.test(text.slice(start, token.index));
    let end = lineEnd(text, token.index);
    const line = text.slice(token.index, end).trimEnd();
    const atEnd = text.slice(end).trim() === '';
    const ask = ASK_PREFIX.exec(text.slice(token.index, end));
    if (ask) {
      const payload = token.index + ask[0].length;
      // The backend accepts a JSON object after horizontal whitespace, even if it wraps.
      const objectStart = payload + (ownLine ? /^\s*/.exec(text.slice(payload))![0].length : 0);
      if (text[objectStart] === '{') {
        const { end: objectEnd, closed } = jsonObject(text, objectStart);
        const payloadEnd = lineEnd(text, objectEnd);
        if (!ownLine && (text.slice(objectEnd, payloadEnd).trim() || !(closed || streaming) || !onlyTrailingAskControl(text, payloadEnd))) continue;
        end = payloadEnd;
      } else if (!ownLine && !(streaming && atEnd && INLINE_END_MARKERS.some((marker) => marker.startsWith(line)))) continue;
    } else if (ownLine && (DIRECTIVE_NAME.test(line) || CONTROL_PREFIX.test(line))) {
      // Any directive on its own line, its JSON payload too when it wraps.
      const name = DIRECTIVE_NAME.exec(line)?.[0] ?? '';
      const after = token.index + name.length;
      const objectStart = after + (/^[ \t]*=?[ \t]*/.exec(text.slice(after))?.[0].length ?? 0);
      if (name && text[objectStart] === '{') end = lineEnd(text, jsonObject(text, objectStart).end);
    } else if (ownLine && streaming && atEnd && LINE_MARKERS.some((marker) => marker.startsWith(line))) {
      // A directive the stream has only half delivered.
    } else if (!(TURN_END.test(line) && (ownLine || onlyTrailingAskControl(text, end))) &&
      !(streaming && atEnd && (INLINE_END_MARKERS.some((marker) => marker.startsWith(line)) || /^CEZ:VERDICT[ \t:=]+$/.test(line)))) continue;

    const raw = text.slice(token.index, end);
    cut(ownLine ? start : token.index, ownLine && end < text.length ? end + 1 : end, [control(raw)], !ownLine);
  }
  if (pieces.length === 0) return [{ kind: 'text', text }];
  const rest = text.slice(from);
  if (rest) pieces.push({ kind: 'text', text: rest });
  return pieces;
}

/** Prose only: every control line gone, Markdown and code kept literal. */
export function stripControlLines(text: string, options: { streaming?: boolean } = {}): string {
  const pieces = splitControlLines(text, options);
  if (pieces.length === 1 && pieces[0]!.kind === 'text') return text;
  return pieces.map((piece) => (piece.kind === 'text' ? piece.text : '')).join('').trimEnd();
}

/** The calm line a `note` directive shows, or null when it shows nothing. */
export function controlNoteText(piece: Extract<ControlPiece, { kind: 'control' }>): string | null {
  if (piece.name !== 'CEZ:ROUTINE-FOLLOW-UP') return null;
  try {
    const data = JSON.parse(piece.payload) as { state?: unknown; title?: unknown; owner?: unknown; key?: unknown };
    const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : typeof data.key === 'string' ? data.key : null;
    if (!title) return null;
    if (data.state === 'resolved') return `Follow-up done: ${title}`;
    const owner = typeof data.owner === 'string' && data.owner.trim()
      ? /^(?:user|me|you|yours)$/i.test(data.owner.trim()) ? 'yours' : data.owner.trim()
      : null;
    return `Follow-up: ${title}${owner ? ` · ${owner}` : ''}`;
  } catch {
    return null;
  }
}

/** One line of prose for a preview, a notification or a row: control lines gone, whitespace folded. */
export function controlFreePreview(text: string): string {
  return stripControlLines(text).replace(/\s+/g, ' ').trim();
}
