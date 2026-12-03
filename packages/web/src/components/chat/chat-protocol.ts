// Display only. The workflow and manager engines still interpret the original assistant text.
const CONTROL_LINE = /^(?:CEZ:(?:ASK-CLOSE[ \t]+\S{1,64}(?:[ \t]+.*)?|REVIEW-(?:RESULT|ERROR)[ \t]+[a-f\d-]{36}[ \t]+.+|(?:PR|ISSUE)=\d+|TITLE=.*\S)|MANAGER:(?:IMPORTANT(?:[ \t:].*)?|QUIET)|(?:PR_NUMBER|ISSUE_NUMBER)=\d+|PR_URL=\S*\/pull\/\d+)$/
const TURN_END = /^CEZ:(?:DONE|MONITORING|VERDICT[ \t:=]+[A-Za-z0-9][A-Za-z0-9_-]*)$/
const TRAILING_ASK_CONTROL = /^(?:CEZ:(?:DONE|MONITORING|ASK-CLOSE[ \t]+\S.*))$/
const ASK_PREFIX = /^CEZ:ASK[ \t]+/
const INLINE_END_MARKERS = ['CEZ:ASK', 'CEZ:DONE', 'CEZ:MONITORING', 'CEZ:VERDICT']
const LINE_MARKERS = [...INLINE_END_MARKERS, 'CEZ:ASK-CLOSE', 'CEZ:REVIEW-RESULT', 'CEZ:REVIEW-ERROR', 'CEZ:PR=', 'CEZ:ISSUE=', 'CEZ:TITLE=', 'MANAGER:IMPORTANT', 'MANAGER:QUIET']

const TOKENS = /^ {0,3}(?<fence>`{3,}(?=[^`\n]*$)|~{3,})|(?<![\\`])(?<ticks>`+)|CEZ:|MANAGER:|^(?:PR_(?:NUMBER|URL)=|ISSUE_NUMBER=)/gm
const INLINE_SPAN = /(`+)(?!`)(?:(?!\n(?:[ \t]*\r?\n| {0,3}(?:`{3,}(?=[^`\n]*$)|~{3,})))[\s\S])*?(?<!`)\1(?!`)/my
const FENCE_END = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/gm

// A damaged card must not swallow a new paragraph or a later card. JSON strings cannot contain
// literal newlines, and continued payload lines start with JSON tokens.
const JSON_CONTINUATION = /[ \t\r]*(?:\n|["{}\[\],:]|-?\d+(?=[ \t\r\n,}\]]|$)|(?:true|false|null)(?=[ \t\r\n,}\]]|$))/y

function askObject(text: string, start: number): { end: number; closed: boolean } {
  let depth = 0
  let inString = false
  const continuation = new RegExp(JSON_CONTINUATION)
  for (let at = start; at < text.length; at += 1) {
    const ch = text[at]
    if (ch === '\n') {
      continuation.lastIndex = at + 1
      if (inString || !continuation.test(text)) return { end: at, closed: false }
    } else if (inString) {
      if (ch === '\\' && text[at + 1] !== '\n' && text[at + 1] !== '\r') at += 1
      else if (ch === '"') inString = false
    } else if (ch === '"') inString = true
    else if (ch === '{') depth += 1
    else if (ch === '}' && --depth === 0) return { end: at + 1, closed: true }
  }
  return { end: text.length, closed: false }
}

function lineEnd(text: string, at: number): number {
  const newline = text.indexOf('\n', at)
  return newline < 0 ? text.length : newline
}

function onlyTrailingAskControl(text: string, at: number): boolean {
  while (at < text.length) {
    const end = lineEnd(text, at)
    const line = text.slice(at, end).trim()
    if (line && !TRAILING_ASK_CONTROL.test(line)) return false
    at = end + 1
  }
  return true
}

/** Strip the engine's directive syntax from assistant prose, keeping Markdown and code literal. */
export function stripChatDirectives(text: string, streaming = false): string {
  if (!text.includes('CEZ:') && !text.includes('MANAGER:') && !/(?:PR_(?:NUMBER|URL)|ISSUE_NUMBER)=/.test(text)) return text
  const tokens = new RegExp(TOKENS)
  const inlineSpan = new RegExp(INLINE_SPAN)
  const fenceEnd = new RegExp(FENCE_END)
  const kept: string[] = []
  let from = 0
  for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
    const fence = token.groups?.fence
    if (fence) {
      fenceEnd.lastIndex = lineEnd(text, token.index) + 1
      let closing = fenceEnd.exec(text)
      while (closing && !closing[1]!.startsWith(fence)) closing = fenceEnd.exec(text)
      tokens.lastIndex = closing ? fenceEnd.lastIndex : text.length
      continue
    }
    if (token.groups?.ticks) {
      inlineSpan.lastIndex = token.index
      if (inlineSpan.test(text)) tokens.lastIndex = inlineSpan.lastIndex
      continue
    }

    const start = text.lastIndexOf('\n', token.index - 1) + 1
    const ownLine = /^[ \t]*$/.test(text.slice(start, token.index))
    let end = lineEnd(text, token.index)
    const line = text.slice(token.index, end).trimEnd()
    const ask = ASK_PREFIX.exec(text.slice(token.index, end))
    const partial = streaming && text.slice(end).trim() === '' &&
      ((ownLine ? LINE_MARKERS : INLINE_END_MARKERS).some((marker) => marker.startsWith(line)) || /^CEZ:VERDICT[ \t:=]+$/.test(line))
    if (ask) {
      const payload = token.index + ask[0].length
      // The backend accepts a JSON object after horizontal whitespace, even if it wraps.
      const objectStart = payload + (ownLine ? /^\s*/.exec(text.slice(payload))![0].length : 0)
      if (text[objectStart] === '{') {
        const { end: objectEnd, closed } = askObject(text, objectStart)
        const payloadEnd = lineEnd(text, objectEnd)
        if (text.slice(objectEnd, payloadEnd).trim() || (
          !ownLine && (!(closed || streaming) || !onlyTrailingAskControl(text, payloadEnd))
        )) continue
        end = payloadEnd
      } else if (!ownLine || (line !== 'CEZ:ASK' && !onlyTrailingAskControl(text, end))) continue
    } else if (!(partial || (ownLine && (CONTROL_LINE.test(line) || line === 'CEZ:ASK')) ||
      (TURN_END.test(line) && (ownLine || onlyTrailingAskControl(text, end))))) continue

    const before = text.slice(from, ownLine ? start : token.index)
    kept.push(ownLine ? before : before.trimEnd())
    from = ownLine && end < text.length ? end + 1 : end
    tokens.lastIndex = from
  }
  if (kept.length === 0) return text
  return (kept.join('') + text.slice(from)).trimEnd()
}
