import { FORGE_LINK, isChangePathWord, controlNoteText, splitControlLines, type ManagerCommand } from '@open-mercato/cezar-api-client'

import { parseReviewMessage, type ReviewItem } from '@/routes/task-thread/diff-comments'

type ManagerCommandRow = Pick<ManagerCommand, 'summary' | 'output' | 'isError'>

export type ChatMessageSegment =
  | { kind: 'markdown'; text: string }
  | { kind: 'task'; projectId: string; runId: string }
  | { kind: 'review'; items: ReviewItem[] }
  /** A control line shown as a calm line (`follow-up`), or one cezar does not know (`system`, item-c466d0). */
  | { kind: 'note'; tone: 'follow-up' | 'system'; text: string }

export const REFERENCE_TOKEN = /\[\[(task|pr|issue):([^\]/\s]+)\/([^\]\s]+)\]\]/g
/** A reference the stream has only half delivered; shown raw it flickers as literal brackets. */
const TRAILING_PARTIAL = /\[\[?(?:(?:task|pr|issue)(?::[^\]\n]*)?\]?)?$/

export const TASK_LINK_PREFIX = '#cez-task/'
export const PR_LINK_PREFIX = '#cez-pr/'
export const ISSUE_LINK_PREFIX = '#cez-issue/'
/** A bare `#12` in a chat that spans repositories: still a bubble, just not a link. */
export const UNKNOWN_PROJECT = '_'

export interface ManagerReferenceProject {
  id: string
  name?: string
  repoUrl?: string
}

/** Not a fragment, an entity or a markdown link's own text. */
const BARE_NUMBER = /(?<![\w/#&[])#(\d{1,7})\b/g
// Only a pull request merges: "Merge of storefront#212" (an approval's title) names a PR too.
const PR_WORD_BEFORE = /\b(?:PRs?|pull requests?|merge(?:s|d)? of)\s*$/i
const FORGE_URL = new RegExp(String.raw`(?<![("<[])${FORGE_LINK}(?![\w/])`, 'g')
const INLINE_CODE = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g
/** A link's text, one nested bracket level deep; never a `[[pr:…]]` marker, which stays a chip. */
const LINK_TEXT = String.raw`\[(?!\[(?:task|pr|issue):)(?:[^[\]\n]|\[[^[\]\n]*\])*\]`
/** A markdown link or image, `[PR #12](url)` or `[PR #12][ref]`, or a whole `[ref]: url`
 *  definition: its text and target stay one link, never split by a chip. */
const MARKDOWN_LINK = new RegExp([
  String.raw`!?${LINK_TEXT}\((?:[^()\s]|\([^()\s]*\))*(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)`,
  String.raw`!?${LINK_TEXT}\[[^[\]\n]*\]`,
  String.raw`^ {0,3}${LINK_TEXT}:[ \t][^\n]*`,
].join('|'), 'g')
/** Spans kept literal in markdown: code spans first, so a link written inside backticks stays code. */
const LITERAL_SPAN = new RegExp(`${INLINE_CODE.source}|${MARKDOWN_LINK.source}`, 'g')
/** `frontends/2902` or `frontends#2902`: it names its project, so it is safe to resolve when that
 *  project is connected. Not a path, a URL, a marker's inside or a markdown link's text or target. */
const PROJECT_NUMBER = /(?<![\w./:#@[-])(?<!\]\()([A-Za-z0-9][\w.-]*)[/#](\d{1,7})(?![\w/\]])/g
const REFERENCE_PATTERN = new RegExp([REFERENCE_TOKEN, FORGE_URL, PROJECT_NUMBER, BARE_NUMBER].map((token) => token.source).join('|'), 'g')

/** A connected project named by its id, else by a name no other connected project shares: two
 *  clones of one repo can both be `frontends`, and a guess would link the wrong one. */
function namedProject(name: string, projects: readonly ManagerReferenceProject[]): ManagerReferenceProject | undefined {
  const wanted = name.toLowerCase()
  const byId = projects.find((project) => project.id.toLowerCase() === wanted)
  if (byId) return byId
  const byName = projects.filter((project) => project.name?.toLowerCase() === wanted)
  return byName.length === 1 ? byName[0] : undefined
}

/** Bare numbers use a project already named in this chat, or its only project. */
function replyProject(text: string, projects: readonly ManagerReferenceProject[]): string {
  const named = [...text.matchAll(REFERENCE_TOKEN)].find((match) => projects.length === 0 || projects.some((project) => project.id === match[2]))?.[2]
  return named ?? (projects.length === 1 ? projects[0]!.id : UNKNOWN_PROJECT)
}

/** These links arrive in agent text that may quote anyone: a stray `%` must not crash the chat. */
function decoded(part: string): string | null {
  try {
    return decodeURIComponent(part)
  } catch {
    return null
  }
}

/** Every reference a reply paints, for the status lookup that colours its chips. */
export function managerReferences(segments: readonly ChatMessageSegment[]): Array<{ projectId: string; kind: 'PR' | 'Issue'; number: number }> {
  const seen = new Map<string, { projectId: string; kind: 'PR' | 'Issue'; number: number }>()
  for (const segment of segments) {
    if (segment.kind !== 'markdown') continue
    for (const match of segment.text.matchAll(/\(#cez-(pr|issue)\/([^/)]+)\/(\d+)\)/g)) {
      const projectId = decoded(match[2]!)
      if (projectId === null || projectId === UNKNOWN_PROJECT) continue
      const kind = match[1] === 'pr' ? 'PR' : 'Issue'
      seen.set(`${projectId} ${kind} ${match[3]}`, { projectId, kind, number: Number(match[3]) })
    }
  }
  return [...seen.values()]
}

/** What `cez-manager task create` printed. Only that command: other output is text anyone wrote. */
function startedTasks(commands: readonly ManagerCommandRow[]): Array<{ projectId: string; runId: string }> {
  return commands
    .filter((command) => !command.isError && /\btask create\b/.test(command.summary))
    .flatMap((command) => (command.output ?? '').split('\n').flatMap((line) => {
      const match = [...line.matchAll(REFERENCE_TOKEN)][0]
      return match?.[0] === line && match[1] === 'task' ? [{ projectId: match[2]!, runId: match[3]! }] : []
    }))
}

/** Where a control line stood, for the note drawn in its place; no text can contain a NUL. */
const NOTE_LINE = /^\u0000note:(\d+)$/

/** The reply's prose, every control line gone (the contract's one parser, item-c466d0); a line
 *  worth a note leaves a placeholder the line loop turns into a `note` segment. */
function proseWithNotes(text: string, streaming: boolean, notes: Array<Extract<ChatMessageSegment, { kind: 'note' }>>): string {
  const pieces = splitControlLines(text, { streaming })
  if (pieces.length === 1 && pieces[0]!.kind === 'text') return text
  let out = ''
  for (const piece of pieces) {
    if (piece.kind === 'text') {
      out += piece.text
      continue
    }
    const note = piece.render === 'note' ? controlNoteText(piece) : null
    if (!piece.known && import.meta.env?.DEV) console.warn('cezar: hid an unknown control line', piece.name)
    // A half-streamed directive is still growing into a known one: no chip for it yet.
    if (!note && (piece.known || streaming)) continue
    notes.push(note ? { kind: 'note', tone: 'follow-up', text: note } : { kind: 'note', tone: 'system', text: 'System note' })
    out += `${out && !out.endsWith('\n') ? '\n' : ''}\u0000note:${notes.length - 1}\n`
  }
  return out.trimEnd()
}

/**
 * Every task a reply names or started gets a card, however the agent worded it: alone on its line
 * the card replaces it, in a sentence the chip stays and the card follows that block, and a task
 * it started without naming closes the reply. One card per task. Fenced code is literal.
 */
export function parseChatMessage(
  text: string,
  commands: readonly ManagerCommandRow[] = [],
  projects: readonly ManagerReferenceProject[] = [],
  { user = false, streaming = false, taskCards = true }: { user?: boolean; streaming?: boolean; taskCards?: boolean } = {},
): ChatMessageSegment[] {
  const review = user ? parseReviewMessage(text) : undefined
  const notes: Array<Extract<ChatMessageSegment, { kind: 'note' }>> = []
  const body = user ? review?.lead ?? text : proseWithNotes(text, streaming, notes)
  const project = replyProject(body, projects)
  const segments: ChatMessageSegment[] = []
  const carded = new Set<string>()
  let pending: Array<{ projectId: string; runId: string }> = []
  let buffer: string[] = []
  let fence: string | undefined
  const card = (projectId: string, runId: string) => {
    if (carded.has(`${projectId}/${runId}`)) return
    carded.add(`${projectId}/${runId}`)
    segments.push({ kind: 'task', projectId, runId })
  }
  const flush = () => {
    const joined = buffer.join('\n').replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd()
    if (joined !== '') segments.push({ kind: 'markdown', text: joined })
    buffer = []
    for (const task of pending) card(task.projectId, task.runId)
    pending = []
  }
  const lines = body.split('\n')
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]!
    const note = fence ? undefined : NOTE_LINE.exec(line)
    if (note) {
      flush()
      const entry = notes[Number(note[1])]
      if (entry) segments.push(entry)
      continue
    }
    if (fence) {
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/.exec(line)?.[1]
      if (closing?.startsWith(fence)) fence = undefined
      buffer.push(line)
      continue
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (opening) {
      fence = opening
      buffer.push(line)
      continue
    }
    const prose = !user && at === lines.length - 1 ? line.replace(TRAILING_PARTIAL, '') : line
    const pieces = lexReferences(prose, project, projects, true, undefined, true)
    if (taskCards && onlyTaskReferences(pieces)) {
      flush()
      for (const ref of pieces) {
        if (ref.kind === 'task') card(ref.projectId, ref.runId)
      }
      continue
    }
    if (pending.length > 0 && prose.trim() === '') flush()
    const markdown = pieces.map((ref) => {
      if (ref.kind === 'text') return ref.text
      const path = encodeURIComponent(ref.projectId)
      if (ref.kind === 'task') {
        if (taskCards) pending.push(ref)
        return `[task](${TASK_LINK_PREFIX}${path}/${encodeURIComponent(ref.runId)})`
      }
      const prefix = ref.kind === 'pr' ? PR_LINK_PREFIX : ISSUE_LINK_PREFIX
      return `[#${ref.number}](${prefix}${path}/${ref.number})`
    }).join('')
    buffer.push(markdown)
  }
  flush()
  for (const task of startedTasks(commands)) card(task.projectId, task.runId)
  if (review) segments.push({ kind: 'review', items: review.items })
  return segments
}

// ---- references in card text ---------------------------------------------------------------

/** A run of card text: plain words, or a reference that paints as the chat's chip. */
export type InlineReference =
  | { kind: 'text'; text: string }
  | { kind: 'pr' | 'issue'; projectId: string; number: number }
  | { kind: 'task'; projectId: string; runId: string }

function onlyTaskReferences(pieces: readonly InlineReference[]): boolean {
  return pieces.some((piece) => piece.kind === 'task') && pieces.every((piece, index) =>
    piece.kind === 'task' || (piece.kind === 'text' && (index === 0 ? /^\s*(?:[-*]\s+)?$/ : /^\s*$/).test(piece.text)),
  )
}

const REFERENCE_NUMBER = /^\d{1,7}$/

/** The project a card's bare `#12` belongs to: the one any of its texts names, else the only one. */
export function referenceProjectOf(texts: readonly string[], projects: readonly ManagerReferenceProject[]): string {
  return replyProject(texts.join('\n'), projects)
}

/** What the user reads where a marker cannot be a chip: `#12`, never brackets or nothing. The
 *  server measures card limits with the same words (`askVisibleText` in `core/ask.ts`). */
function markerText(kind: string, id: string): string {
  if (kind === 'task') return `task ${id.slice(0, 8)}`
  if (REFERENCE_NUMBER.test(id)) return `#${id}`
  return `${kind === 'pr' ? 'PR' : 'issue'} ${id}`
}

/** Use the same tokens in prose and card fields. Code spans are kept as literal text, and so are
 *  markdown links in prose; a card field is plain text, so `[PR #12](url)` there still chips. */
function lexReferences(
  text: string,
  project: string,
  projects: readonly ManagerReferenceProject[],
  bare = true,
  registered?: readonly Pick<ManagerReferenceProject, 'id'>[],
  markdown = false,
): InlineReference[] {
  const out: InlineReference[] = []
  const pushText = (value: string) => {
    if (value === '') return
    const last = out.at(-1)
    if (last?.kind === 'text') last.text += value
    else out.push({ kind: 'text', text: value })
  }
  const pattern = bare ? REFERENCE_PATTERN : REFERENCE_TOKEN
  const words = (part: string) => {
    let at = 0
    for (const match of part.matchAll(pattern)) {
      const [raw, kind, projectId, id, repo, pathWord, linkNumber, name, projectNumber, bareNumber] = match
      const start = match.index
      const prefixedKind = PR_WORD_BEFORE.test(part.slice(0, start)) ? 'pr' : 'issue'
      let reference: InlineReference | undefined
      if (kind && projectId && id) {
        const known = registered === undefined || projects.some((candidate) => candidate.id === projectId) || registered.some((candidate) => candidate.id === projectId)
        if (known && kind === 'task') reference = { kind, projectId, runId: id }
        else if (known && REFERENCE_NUMBER.test(id)) reference = { kind: kind as 'pr' | 'issue', projectId, number: Number(id) }
        else reference = { kind: 'text', text: markerText(kind, id) }
      } else if (repo) {
        const owner = projects.find((candidate) => candidate.repoUrl === repo)
        if (owner) reference = { kind: isChangePathWord(pathWord) ? 'pr' : 'issue', projectId: owner.id, number: Number(linkNumber) }
      } else if (name) {
        const owner = namedProject(name, projects)
        if (owner) reference = { kind: prefixedKind, projectId: owner.id, number: Number(projectNumber) }
      } else if (bareNumber && (registered === undefined || project !== UNKNOWN_PROJECT)) {
        reference = { kind: prefixedKind, projectId: project, number: Number(bareNumber) }
      }
      if (!reference) continue
      pushText(part.slice(at, start))
      if (reference.kind === 'text') pushText(reference.text)
      else out.push(reference)
      at = start + raw.length
    }
    pushText(part.slice(at))
  }
  let at = 0
  for (const span of text.matchAll(markdown ? LITERAL_SPAN : INLINE_CODE)) {
    words(text.slice(at, span.index))
    pushText(span[0])
    at = span.index + span[0].length
  }
  words(text.slice(at))
  return out
}

/** Plain card text renders the same references inline, keeping unknown destinations as words. */
export function parseInlineReferences(
  text: string,
  projects: readonly ManagerReferenceProject[],
  project: string = referenceProjectOf([text], projects),
  bare = true,
  registered: readonly Pick<ManagerReferenceProject, 'id'>[] = [],
): InlineReference[] {
  return lexReferences(text, project, projects, bare, registered)
}

/** Whether a text carries a `[[task:…]]`, `[[pr:…]]` or `[[issue:…]]` marker. */
export function hasReferenceMarker(text: string): boolean {
  return new RegExp(REFERENCE_TOKEN.source).test(text)
}

/** The words a card text reads as, every marker swapped for what its chip says (`#12`). */
export function inlineReferenceText(text: string): string {
  return text.replace(REFERENCE_TOKEN, (_raw, kind: string, _project: string, id: string) => markerText(kind, id))
}

/** Every PR and issue some card texts paint, for the status lookup that colours their chips. */
export function inlineReferenceRequests(parts: readonly InlineReference[][]): Array<{ projectId: string; kind: 'PR' | 'Issue'; number: number }> {
  const seen = new Map<string, { projectId: string; kind: 'PR' | 'Issue'; number: number }>()
  for (const piece of parts.flat()) {
    if (piece.kind !== 'pr' && piece.kind !== 'issue') continue
    const kind = piece.kind === 'pr' ? 'PR' : 'Issue'
    seen.set(`${piece.projectId} ${kind} ${piece.number}`, { projectId: piece.projectId, kind, number: piece.number })
  }
  return [...seen.values()]
}

/** Read the generated path of a cockpit reference link. */
export function parseReferenceLink(href: string | undefined, prefix: string): { projectId: string; id: string } | null {
  if (!href?.startsWith(prefix)) return null
  const [project, id] = href.slice(prefix.length).split('/')
  const projectId = project ? decoded(project) : null
  const reference = id ? decoded(id) : null
  return projectId && reference ? { projectId, id: reference } : null
}
