import { useEffect, useRef, type RefObject } from 'react'

import { artifactRefMessageSchema, artifactStepMessageSchema, type ArtifactStepStatus } from '@open-mercato/cezar-api-client'

/**
 * The Assets frame's two inbound messages (spec 2026-10-22-html-artifacts-and-impact, R4 "Ask and
 * correct"). A reference becomes a removable chip in the docked composer, a step update a removable
 * row above it: the cockpit never sends, navigates or acts on the frame's behalf.
 */

export const ARTIFACT_REF_LABEL_MAX = 200

export interface ArtifactReference {
  ref: string
  label: string
}

/** The schema from the contract, then the label cap. Anything else — `{type:'send'}`, a bare
 *  string, an over-long ref — is `null` and dropped. */
export function parseArtifactRef(data: unknown): ArtifactReference | null {
  const parsed = artifactRefMessageSchema.safeParse(data)
  if (!parsed.success) return null
  return { ref: parsed.data.ref, label: parsed.data.label.slice(0, ARTIFACT_REF_LABEL_MAX) }
}

/** What the agent receives: `About <ref> ("<label>"): <text>` — the plain text without a chip. */
export function askMessage(reference: ArtifactReference | null, text: string): string {
  return reference ? `About ${reference.ref} ("${reference.label}"): ${text}` : text
}

export const ARTIFACT_STEP_NOTE_MAX = 500

/** A step the user reported on a plan page, not sent to the task yet. */
export interface StepUpdate {
  plan: string
  step: string
  status: ArtifactStepStatus
  note?: string
  /** When the user acted: ISO 8601 to the second, with their timezone offset. */
  at: string
}

/** `status: null` withdraws the update held for that step; no `at`: the page gave no usable time. */
export type StepReport = Omit<StepUpdate, 'status' | 'at'> & { status: ArtifactStepStatus | null; at?: string }

const STEP_AT_FUTURE_MS = 5 * 60_000
const STEP_AT_PAST_MS = 365 * 24 * 3600_000

/** `2026-12-29T14:03:12+01:00`: the instant in this browser's timezone. */
export function localIso(ms: number): string {
  const offset = -new Date(ms).getTimezoneOffset()
  const pad = (n: number) => String(n).padStart(2, '0')
  const zone = `${offset < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
  return `${new Date(ms + offset * 60_000).toISOString().slice(0, 19)}${zone}`
}

/** A believable click time, or undefined. `Z` (what `toISOString()` writes) names no timezone, so it
 *  becomes this browser's offset, the user's own; an explicit offset is kept. */
function stepAt(at: string | undefined, now: number): string | undefined {
  const ms = at === undefined ? NaN : Date.parse(at)
  if (at === undefined || !(ms <= now + STEP_AT_FUTURE_MS && ms >= now - STEP_AT_PAST_MS)) return undefined
  return at.endsWith('Z') ? localIso(ms) : at.replace(/\.\d+/, '')
}

// Control characters and bidi overrides: what the user reads in the row must be what is sent.
// Lone surrogates too: JSON.stringify writes each as six characters, which would break the size cap.
const UNSAFE_NOTE_CHARS =
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g

/** The schema from the contract, then the note cap. Anything else is `null` and dropped. */
export function parseArtifactStep(data: unknown, now: number = Date.now()): StepReport | null {
  const parsed = artifactStepMessageSchema.safeParse(data)
  if (!parsed.success) return null
  const { plan, step, status } = parsed.data
  // Bounded before the clean-up, so an enormous note costs nothing.
  const raw = parsed.data.note ?? ''
  const cleaned = raw.slice(0, ARTIFACT_STEP_NOTE_MAX).replace(UNSAFE_NOTE_CHARS, '').trim()
  const note = raw.length > ARTIFACT_STEP_NOTE_MAX && cleaned !== '' ? `${cleaned}…` : cleaned
  const at = stepAt(parsed.data.at, now)
  return { plan, step, status, ...(note === '' ? {} : { note }), ...(at === undefined ? {} : { at }) }
}

/** What the agent receives. Ids are inert by schema; the note is page text, so it stays one quoted
 *  JSON string and can never read as another line of the message. */
export function stepUpdatesMessage(asset: string, updates: readonly StepUpdate[]): string {
  const lines = updates.map(
    ({ plan, step, status, note, at }) =>
      `- plan \`${plan}\`, step \`${step}\`: ${status} at ${at}${note === undefined ? '' : `. Note: ${JSON.stringify(note)}`}`,
  )
  return `Step updates from the page \`${asset}\`:\n${lines.join('\n')}`
}

/**
 * Listen for messages from THIS frame only: `event.source` must be the iframe's own window,
 * so another tab, a popup or a second frame can never place a chip or a step update.
 */
export function useArtifactBridge(
  frameRef: RefObject<HTMLIFrameElement | null>,
  handlers: { onReference: (reference: ArtifactReference) => void; onStep: (report: StepReport) => void },
): void {
  const latest = useRef(handlers)
  latest.current = handlers
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current?.contentWindow
      if (!frame || event.source !== frame) return
      const reference = parseArtifactRef(event.data)
      if (reference) return latest.current.onReference(reference)
      const report = parseArtifactStep(event.data)
      if (report) latest.current.onStep(report)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [frameRef])
}
