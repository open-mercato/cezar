import { describe, expect, it } from 'vitest'

import { cardRun } from './card-fixtures'
import { cardRound, derivedReturns, docSummary, inRound, parseReturnReason, returnLoop, stageRound, visitedStages } from './card-rounds'

/** Rounds (spec 2026-11-15-framework-board § Rounds). */

const SDD = ['discover', 'spec', 'mockup', 'secure', 'validate', 'implement']
const history = (...texts: string[]) => texts.map((text, i) => ({ at: `2026-11-30T08:0${i}:00.000Z`, text }))

/** Card 77481ca6 as it was recorded before `returns` existed: Validate said no-go, back to Spec. */
const wentBackBeforeReturns = () =>
  cardRun(
    { graphState: { loops: { 'validate-no-go-loop': 1 }, taken: [], outputs: { 'validate-no-go-loop': { iteration: 1, max: 2 } } } },
    {
      stage: 'spec',
      stageOrder: SDD,
      stages: { discover: 'done', spec: 'running', mockup: 'pending', secure: 'pending', validate: 'pending', implement: 'pending' },
      history: history('moved to Ready', 'moved to spec', 'spec approved (framework state)', 'moved to mockup', 'moved to secure', 'moved to validate', 'back to spec'),
    },
  )

describe('card rounds', () => {
  it('derives a return from history and loop counters for a card recorded before returns', () => {
    const run = wentBackBeforeReturns()
    expect(derivedReturns(run)).toEqual([{ at: '2026-11-30T08:06:00.000Z', from: 'validate', to: 'spec', reached: 'validate', reason: 'verdict no-go' }])
    expect(cardRound(run)).toMatchObject({ round: 2, last: { from: 'validate', to: 'spec' } })
    expect(returnLoop(run, cardRound(run)!.last)).toEqual({ iteration: 1, max: 2 })
  })

  it('derives reached across earlier rounds and a reject loop as changes requested', () => {
    const run = cardRun(
      { graphState: { loops: { 'build-reject-loop': 1 }, taken: [] } },
      { stage: 'plan', history: history('moved to build', 'moved to review', 'back to plan', 'moved to build', 'back to plan') },
    )
    expect(derivedReturns(run).map((r) => [r.from, r.to, r.reached, r.reason])).toEqual([
      ['review', 'plan', 'review', undefined],
      ['build', 'plan', 'review', 'changes requested'],
    ])
  })

  it('prefers the engine record; no history of going back is no round', () => {
    const recorded = cardRun({}, { returns: [{ at: 't', from: 'review', to: 'plan', reached: 'review', sha: 'abc1234' }], history: history('back to build') })
    expect(cardRound(recorded)).toEqual({ round: 2, last: { at: 't', from: 'review', to: 'plan', reached: 'review', sha: 'abc1234' } })
    expect(cardRound(cardRun({}, { history: history('moved to build', 'moved to review') }))).toBeUndefined()
    expect(cardRound(cardRun())).toBeUndefined()
  })

  it('marks the pending stages between the current one and the furthest reached as visited', () => {
    expect([...visitedStages(wentBackBeforeReturns())]).toEqual(['mockup', 'secure', 'validate'])
    const stale = cardRun({}, { ...wentBackBeforeReturns().card, stages: { ...wentBackBeforeReturns().card.stages, mockup: 'stale' } })
    expect([...visitedStages(stale)]).toEqual(['secure', 'validate'])
    expect(visitedStages(cardRun()).size).toBe(0)
  })

  it('a past stage diffs against the latest return into it; the round lasts from its target to the furthest reached', () => {
    const r = (to: string, sha: string) => ({ at: sha, from: 'review', to, reached: 'review', sha })
    const run = cardRun({}, { stage: 'build', returns: [r('plan', 'a1'), r('build', 'b2'), r('plan', 'c3')] })
    expect(stageRound(run, 'plan')).toEqual({ round: 4, last: r('plan', 'c3') })
    expect(stageRound(run, 'build')).toEqual({ round: 3, last: r('build', 'b2') })
    expect(stageRound(run, 'review')).toBeUndefined()
    expect(inRound(run, cardRound(run))).toBe(true)
    expect(inRound(cardRun({}, { ...run.card, stage: 'review' }), cardRound(run))).toBe(true)
    const past = cardRun({}, { ...run.card, stageOrder: ['plan', 'build', 'review', 'ship'], stage: 'ship' })
    expect(inRound(past, cardRound(past))).toBe(false)
    expect(inRound(run, undefined)).toBe(false)
  })

  it('reads a reason', () => {
    expect(parseReturnReason('verdict no-go')).toEqual({ verdict: 'no-go' })
    expect(parseReturnReason('changes requested: split it\nplease')).toEqual({ changesRequested: true, comment: 'split it\nplease' })
    expect(parseReturnReason('changes requested')).toEqual({ changesRequested: true })
    expect(parseReturnReason(undefined)).toEqual({})
  })

  it('summarises a document by its TLDR, else its first paragraph after the title', () => {
    expect(docSummary('# Spec\n\nIntro line.\n\n## TLDR\n\nShort.\nStill short.\n\n## Detail\n\nx')).toBe('Short.\nStill short.')
    expect(docSummary('---\nid: x\n---\n# Spec\n\nFirst para\ncontinues.\n\nSecond.')).toBe('First para\ncontinues.')
    expect(docSummary('# Only a title\n')).toBeUndefined()
  })
})
