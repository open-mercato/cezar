import type { CardReturn } from '@open-mercato/cezar-api-client'

import type { CardRun } from './cards'

/**
 * Rounds — a card that went back (spec 2026-11-15-framework-board § Rounds). Pure, so the stepper,
 * the banner and their tests read one answer.
 */

/** compile.ts's `DEFAULT_LOOP_MAX`, for a stage that does not set `loopMax`. */
const DEFAULT_LOOP_MAX = 2

/**
 * Best-effort returns for a card that went back before the engine recorded `returns`: each
 * "back to <stage>" history entry, `from` = the stage the entry before it named, `reached` = the
 * furthest stage named so far; the verdict comes from a `<from>-<verdict>-loop` counter. No sha.
 */
export function derivedReturns(run: CardRun): CardReturn[] {
  const order = run.card.stageOrder
  const out: CardReturn[] = []
  let at: string | undefined
  let reached: string | undefined
  for (const h of run.card.history ?? []) {
    const m = /^(moved to|back to) (.+)$/.exec(h.text)
    const stage = m?.[2]
    if (!m || !stage || !order.includes(stage)) continue
    if (m[1] === 'back to' && at && order.indexOf(stage) < order.indexOf(at)) {
      out.push({ at: h.at, from: at, to: stage, reached: reached ?? at })
    }
    at = stage
    if (!reached || order.indexOf(stage) > order.indexOf(reached)) reached = stage
  }
  const last = out.at(-1)
  if (!last) return out
  const loops = run.graphState?.loops ?? {}
  const verdict = Object.keys(loops).flatMap((key) => {
    const v = key.startsWith(`${last.from}-`) && key.endsWith('-loop') ? key.slice(last.from.length + 1, -'-loop'.length) : ''
    return v && v !== 'check' && (loops[key] ?? 0) > 0 ? [v] : []
  })[0]
  if (verdict) last.reason = verdict === 'reject' ? 'changes requested' : `verdict ${verdict}`
  return out
}

/** The card's returns: the engine's record, else the history-derived fallback. */
export function cardReturns(run: CardRun): CardReturn[] {
  return run.card.returns?.length ? run.card.returns : derivedReturns(run)
}

export interface CardRound {
  /** `returns.length + 1`. */
  round: number
  last: CardReturn
}

export function cardRound(run: CardRun): CardRound | undefined {
  const returns = cardReturns(run)
  const last = returns.at(-1)
  return last ? { round: returns.length + 1, last } : undefined
}

/** The latest return into `stage`, as the round it started — a past stage's diff baseline. */
export function stageRound(run: CardRun, stage: string): CardRound | undefined {
  const returns = cardReturns(run)
  for (let i = returns.length - 1; i >= 0; i--) if (returns[i]!.to === stage) return { round: i + 2, last: returns[i]! }
  return undefined
}

/** The banner shows while the card is between the return's target and the furthest it reached. */
export function inRound(run: CardRun, round: CardRound | undefined): boolean {
  if (!round) return false
  const order = run.card.stageOrder
  const at = order.indexOf(run.card.stage)
  return at !== -1 && at >= order.indexOf(round.last.to) && at <= order.indexOf(round.last.reached)
}

/** What the reason says: a verdict, or changes requested with the reviewer's comment. */
export function parseReturnReason(reason: string | undefined): { verdict?: string; changesRequested?: boolean; comment?: string } {
  if (!reason) return {}
  if (reason.startsWith('verdict ')) return { verdict: reason.slice('verdict '.length) }
  const m = /^changes requested(?::\s*([\s\S]*))?$/.exec(reason)
  return m ? { changesRequested: true, ...(m[1]?.trim() ? { comment: m[1].trim() } : {}) } : {}
}

/** The loop node the return went through, for its `k/max` (compile.ts ids). */
export function returnLoop(run: CardRun, r: CardReturn, loopMax?: number): { iteration: number; max: number } | undefined {
  const why = parseReturnReason(r.reason)
  const id = why.verdict ? `${r.from}-${why.verdict}-loop` : why.changesRequested ? `${r.from}-reject-loop` : undefined
  if (!id) return undefined
  const out = run.graphState?.outputs?.[id]
  const iteration = typeof out?.iteration === 'number' ? out.iteration : run.graphState?.loops?.[id]
  if (!iteration) return undefined
  return { iteration, max: typeof out?.max === 'number' ? out.max : loopMax ?? DEFAULT_LOOP_MAX }
}

/**
 * Stages after the current one, up to the furthest reached, that are `pending` again: the
 * stepper shows them as visited (spec § Rounds · Stepper).
 */
export function visitedStages(run: CardRun, round: CardRound | undefined = cardRound(run)): Set<string> {
  const out = new Set<string>()
  if (!round) return out
  const order = run.card.stageOrder
  const from = order.indexOf(run.card.stage)
  const to = order.indexOf(round.last.reached)
  for (let i = from + 1; from !== -1 && i <= to; i++) {
    if (run.card.stages[order[i]!] === 'pending') out.add(order[i]!)
  }
  return out
}

/**
 * A Markdown document's summary: its `## TLDR` section, else its first paragraph after the
 * title. Undefined for an empty document.
 */
export function docSummary(markdown: string): string | undefined {
  const lines = markdown.replace(/^---\n[\s\S]*?\n---\n/, '').split('\n')
  const tldr = lines.findIndex((l) => /^#{1,6}\s*TL;?DR\b/i.test(l.trim()))
  if (tldr !== -1) {
    const end = lines.findIndex((l, i) => i > tldr && /^#{1,6}\s/.test(l.trim()))
    const body = lines.slice(tldr + 1, end === -1 ? undefined : end).join('\n').trim()
    if (body) return body
  }
  const para: string[] = []
  for (const line of lines) {
    const t = line.trim()
    if (!t) {
      if (para.length) break
      continue
    }
    if (/^#{1,6}\s/.test(t)) {
      if (para.length) break
      continue
    }
    para.push(line)
  }
  return para.length ? para.join('\n').trim() : undefined
}
