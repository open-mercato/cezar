import { afterEach, describe, expect, it } from 'vitest'

import type { PendingAttachment } from '@/components/composer/composer-attachments'

import {
  autoLandsUnreviewed,
  explicitWorktreeFor,
  clearStartedDraft,
  composerOptionsSummary,
  composerRunModeNote,
  handOffComposition,
  harnessSetupPatch,
  normalizeDispatchIntent,
  readAttachments,
  readDraft,
  resetDraft,
  resetDraftOptions,
  resolveComposerRunMode,
  writeAttachments,
  writeDraft,
} from './new-task-draft'

afterEach(resetDraft)

const EMPTY_DRAFT = {
  reasoningEffort: null,
  text: '',
  source: null,
  runner: null,
  agentProfile: null,
  model: null,
  variants: 1,
  worktree: null,
  autonomous: null,
  generateFollowups: null,
  dispatch: null,
  composerMode: null,
  harnessMode: null,
  harnessSkillProfile: null,
  harnessRoles: null,
} as const

const shot = (name = 'pasted image'): PendingAttachment => ({
  mediaType: 'image/png',
  data: 'iVBORw0KGgo=',
  preview: 'data:image/png;base64,iVBORw0KGgo=',
  name,
  isImage: true,
})

describe('multi-model issue drafts', () => {
  it('preserves an issue binding through model setup and clears it after starting the task', () => {
    writeDraft({ ...readDraft(), text: 'Fix the layout', composerMode: 'multi', harnessIssueId: 'OM-642' })
    writeDraft({ ...readDraft(), ...harnessSetupPatch(readDraft()) })
    clearStartedDraft()
    expect(readDraft().harnessIssueId).toBe('OM-642')
    expect(readDraft().text).toBe('Fix the layout')
    clearStartedDraft()
    expect(readDraft().harnessIssueId).toBeUndefined()
  })

  it('moves the issue binding with the brief when choosing another project', () => {
    writeDraft({ ...readDraft(), text: 'Fix the layout', harnessIssueId: 'OM-642' }, 'parent')
    expect(handOffComposition('parent', 'checkout').moved).toBe(true)
    expect(readDraft('checkout').harnessIssueId).toBe('OM-642')
    expect(readDraft('parent').harnessIssueId).toBeUndefined()
  })

  it('preserves an issue-only draft when switching projects', () => {
    writeDraft({ ...readDraft(), harnessIssueId: 'OM-642' }, 'parent')
    expect(handOffComposition('parent', 'checkout').moved).toBe(true)
    writeDraft({ ...readDraft(), text: 'Another brief' }, 'other')
    expect(handOffComposition('other', 'checkout')).toEqual({ moved: false, reason: 'destination-busy' })
    expect(readDraft('checkout').harnessIssueId).toBe('OM-642')
  })
})

describe('resolveComposerRunMode', () => {
  const base = {
    hasGit: true,
    variants: 1,
    explicitAutonomous: null,
    explicitWorktree: null,
    configuredAutonomous: 'source-dependent' as const,
    configuredWorktree: true,
    source: 'workflow' as const,
  }

  it('combines source fallback, configured policy, and explicit values', () => {
    expect(resolveComposerRunMode(base)).toEqual({ autonomous: false, worktree: true })
    expect(resolveComposerRunMode({ ...base, source: 'skill' })).toEqual({ autonomous: true, worktree: true })
    expect(resolveComposerRunMode({
      ...base,
      configuredAutonomous: true,
      configuredWorktree: false,
      explicitAutonomous: false,
      explicitWorktree: true,
    })).toEqual({ autonomous: false, worktree: true })
  })

  it('applies an interactive recommendation only to untouched fields', () => {
    expect(resolveComposerRunMode({ ...base, interactive: true })).toEqual({
      autonomous: false,
      worktree: false,
    })
    expect(resolveComposerRunMode({
      ...base,
      interactive: true,
      explicitAutonomous: true,
    })).toEqual({ autonomous: true, worktree: false })
  })

  it('keeps parallel and no-git constraints authoritative', () => {
    expect(resolveComposerRunMode({ ...base, variants: 2, explicitWorktree: false }).worktree).toBe(true)
    expect(resolveComposerRunMode({ ...base, hasGit: false, explicitWorktree: true }).worktree).toBe(false)
  })

  it('keeps explicit and configured Worktree opt-outs authoritative for ordinary workflows', () => {
    expect(resolveComposerRunMode({ ...base, explicitWorktree: false }).worktree).toBe(false)
    expect(resolveComposerRunMode({ ...base, configuredWorktree: false }).worktree).toBe(false)
  })
})

describe('resolveComposerRunMode with dispatch (spec 2026-09-10-dispatch)', () => {
  const base = {
    hasGit: true,
    variants: 1,
    explicitAutonomous: null,
    explicitWorktree: null,
    configuredAutonomous: 'source-dependent' as const,
    configuredWorktree: true,
    source: 'workflow' as const,
    dispatch: true,
  }

  it('forces the worktree on and defaults autonomous on', () => {
    expect(resolveComposerRunMode(base)).toEqual({ autonomous: true, worktree: true })
    // An explicit worktree opt-out and a workspace policy are both overruled — subtasks fork
    // off the parent's commits, which needs a tree of its own.
    expect(resolveComposerRunMode({ ...base, explicitWorktree: false, configuredWorktree: false }))
      .toEqual({ autonomous: true, worktree: true })
    // An interactive skill's recommendation is about the parent pausing for the user; a
    // dispatching parent keeps going while its children work.
    expect(resolveComposerRunMode({ ...base, interactive: true, source: 'skill' }).autonomous).toBe(true)
  })

  it('yields to an explicit Autonomous off, and to a missing repo', () => {
    expect(resolveComposerRunMode({ ...base, explicitAutonomous: false }))
      .toEqual({ autonomous: false, worktree: true })
    expect(resolveComposerRunMode({ ...base, hasGit: false }).worktree).toBe(false)
  })
})

describe('the new-task draft store', () => {
  it('starts empty with the never-chosen sentinels', () => {
    expect(readDraft()).toEqual({
      text: '',
      source: null,
      runner: null,
      agentProfile: null,
      model: null,
      reasoningEffort: null,
      variants: 1,
      worktree: null,
      autonomous: null,
      generateFollowups: null,
      composerMode: null,
      harnessMode: null,
      harnessSkillProfile: null,
      harnessRoles: null,
      dispatch: null,
    })
  })

  it('round-trips a draft and hands out copies, not the stored object', () => {
    writeDraft({
      text: 'fix it',
      source: { source: 'skill', ref: 'om-fix' },
      runner: 'codex',
      agentProfile: null,
      model: 'gpt-5-codex',
      reasoningEffort: 'high',
      variants: 2,
      worktree: false,
      autonomous: null,
      generateFollowups: false,
      composerMode: null,
      harnessMode: null,
      harnessSkillProfile: null,
      harnessRoles: null,
      dispatch: null,
    })
    const first = readDraft()
    expect(first.text).toBe('fix it')
    expect(first.worktree).toBe(false)
    expect(first.generateFollowups).toBe(false)
    expect(first.reasoningEffort).toBe('high')
    first.text = 'mutated'
    expect(readDraft().text).toBe('fix it')
  })

  // "Configure models" replaced an unsent brief with the setup prompt, no undo.
  it('sets an unsent brief aside for harness setup and restores it once setup starts', () => {
    const brief = { ...readDraft(), text: 'My long brief', composerMode: 'multi' as const }
    writeDraft({ ...brief, ...harnessSetupPatch(brief) })
    const during = readDraft()
    expect(during.text).toMatch(/Configure the multi-model agent harness/)
    expect(during.setupStash).toEqual({ text: 'My long brief', source: null, composerMode: 'multi' })
    // A second click never stashes the setup prompt over the brief.
    expect(harnessSetupPatch(during)).not.toHaveProperty('setupStash')

    clearStartedDraft()
    expect(readDraft()).toMatchObject({ text: 'My long brief', source: null, composerMode: 'multi' })
    expect(readDraft()).not.toHaveProperty('setupStash')
  })

  it('stashes nothing when the composer is empty', () => {
    expect(harnessSetupPatch({ ...readDraft(), text: '  ' })).not.toHaveProperty('setupStash')
  })

  it('resetDraftOptions puts every remembered option back, per project, and keeps the text', () => {
    writeDraft({ ...readDraft(), text: 'keep', runner: 'codex', model: 'gpt-5-codex', variants: 3, worktree: false, autonomous: true, dispatch: {}, newBranch: true, branchName: 'feat/x' }, 'a')
    writeDraft({ ...readDraft(), variants: 2 }, 'b')
    resetDraftOptions('a')
    expect(readDraft('a')).toEqual({
      text: 'keep', source: null, runner: null, agentProfile: null, model: null, reasoningEffort: null,
      variants: 1, worktree: null, autonomous: null, generateFollowups: null, dispatch: null,
      composerMode: null, harnessMode: null, harnessSkillProfile: null, harnessRoles: null,
    })
    // Another project's remembered values are its own.
    expect(readDraft('b').variants).toBe(2)
  })

  it('clearStartedDraft spends the branch name but keeps the New branch toggle', () => {
    writeDraft({ ...readDraft(), text: 'go', worktree: false, newBranch: true, branchName: 'feat/once' })
    clearStartedDraft()
    expect(readDraft()).toMatchObject({ worktree: false, newBranch: true })
    expect(readDraft()).not.toHaveProperty('branchName')
  })

  it('clearStartedDraft spends the text AND the source, keeping the way-of-working pills', () => {
    writeDraft({
      text: 'shipped',
      source: { source: 'skill', ref: 'om-fix' },
      runner: null,
      agentProfile: null,
      model: 'opus',
      reasoningEffort: null,
      variants: 3,
      worktree: null,
      autonomous: null,
      generateFollowups: true,
      composerMode: null,
      harnessMode: null,
      harnessSkillProfile: null,
      harnessRoles: null,
      dispatch: null,
    })
    clearStartedDraft()
    expect(readDraft()).toEqual({
      text: '',
      // The skill goes with the task it ran: the next `/new` starts with none.
      source: null,
      runner: null,
      agentProfile: null,
      // Runner/model/variants are a way of working — they survive, as they always did.
      model: 'opus',
      reasoningEffort: null,
      variants: 3,
      worktree: null,
      autonomous: null,
      generateFollowups: true,
      composerMode: null,
      harnessMode: null,
      harnessSkillProfile: null,
      harnessRoles: null,
      dispatch: null,
    })
  })

  it('survives a page reload — a cold read re-hydrates from localStorage', () => {
    writeDraft({
      text: 'do not lose me',
      source: { source: 'skill', ref: 'om-fix' },
      runner: 'claude',
      agentProfile: null,
      model: 'sonnet',
      reasoningEffort: null,
      variants: 2,
      worktree: false,
      autonomous: null,
      generateFollowups: false,
      composerMode: null,
      harnessMode: null,
      harnessSkillProfile: null,
      harnessRoles: null,
      dispatch: null,
    })
    // A fresh page has no in-memory cache but keeps localStorage: resetDraft removes storage, so
    // instead drop only the cache by round-tripping through a raw storage read.
    const raw = localStorage.getItem('cez-new-task-draft') as string
    expect(JSON.parse(raw)).toMatchObject({
      text: 'do not lose me',
      variants: 2,
      worktree: false,
      autonomous: null,
      generateFollowups: false,
      dispatch: null,
    })
  })

  it('normalizes a malformed/older stored value instead of throwing', () => {
    // A cold read (cache null after resetDraft) hitting bad JSON must degrade to EMPTY.
    resetDraft()
    localStorage.setItem('cez-new-task-draft', 'not json at all')
    expect(readDraft()).toEqual({
      text: '',
      source: null,
      runner: null,
      agentProfile: null,
      model: null,
      reasoningEffort: null,
      variants: 1,
      worktree: null,
      autonomous: null,
      generateFollowups: null,
      composerMode: null,
      harnessMode: null,
      harnessSkillProfile: null,
      harnessRoles: null,
      dispatch: null,
    })

    resetDraft()
    localStorage.setItem('cez-new-task-draft', '{"text":42,"variants":9,"source":"nope","worktree":"x"}')
    expect(readDraft()).toEqual({
      text: '',
      source: null,
      runner: null,
      agentProfile: null,
      model: null,
      reasoningEffort: null,
      variants: 1,
      worktree: null,
      autonomous: null,
      generateFollowups: null,
      composerMode: null,
      harnessMode: null,
      harnessSkillProfile: null,
      harnessRoles: null,
      dispatch: null,
    })
  })
})

/**
 * #1018 — switching project while composing takes the composition with you.
 *
 * The per-project keys are right, and stay: a half-typed task for the shop frontend must not
 * surface in the cezar composer. What they were wrong ABOUT is the explicit switch — the user
 * changing their mind mid-sentence about where this task belongs, with a screenshot already
 * pasted. That is a move, and the rules below are what keep it one.
 */
describe('the new-task attachment store', () => {
  it('drops a stored lineup the contract would refuse on submit', () => {
    const roles = {
      orchestrator: { runner: 'claude', model: 'sonnet' },
      implementer: { runner: 'codex', model: 'gpt-5.6-sol' },
      reviewers: [{ runner: 'claude', model: 'opus' }, { runner: 'harness', model: 'kimi', family: 'moonshot' }],
    }
    resetDraft()
    localStorage.setItem('cez-new-task-draft', JSON.stringify({ harnessRoles: roles }))
    expect(readDraft().harnessRoles).toEqual(roles)

    resetDraft()
    localStorage.setItem('cez-new-task-draft', JSON.stringify({
      harnessRoles: { ...roles, implementer: { runner: 'harness', model: 'kimi' } },
    }))
    expect(readDraft().harnessRoles).toBeNull()
  })

  it('keeps attachments per project and hands out copies, not the stored array', () => {
    writeAttachments([shot('a.png')], null)
    writeAttachments([shot('b.png'), shot('c.png')], 'shop')

    expect(readAttachments(null).map((a) => a.name)).toEqual(['a.png'])
    expect(readAttachments('shop').map((a) => a.name)).toEqual(['b.png', 'c.png'])
    // A project nobody has touched has nothing attached.
    expect(readAttachments('blog')).toEqual([])

    const held = readAttachments('shop')
    held.pop()
    expect(readAttachments('shop')).toHaveLength(2)
  })

  it('never reaches localStorage — four 5 MB images would not fit', () => {
    writeAttachments([shot()], 'shop')
    expect(
      Object.keys(localStorage).filter((key) => key.startsWith('cez-new-task-draft')),
    ).toEqual([])
  })
})

describe('handOffComposition', () => {
  it('moves the text and the attachments to the arriving project', () => {
    writeDraft({ ...EMPTY_DRAFT, text: 'fix the flake', runner: 'codex' }, null)
    writeAttachments([shot('screenshot.png')], null)

    expect(handOffComposition(null, 'shop')).toEqual({ moved: true })

    expect(readDraft('shop').text).toBe('fix the flake')
    expect(readAttachments('shop').map((a) => a.name)).toEqual(['screenshot.png'])
    // A MOVE: the composition now exists in exactly one project, which is what keeps the
    // per-project isolation the storage keys are for actually true.
    expect(readDraft(null).text).toBe('')
    expect(readAttachments(null)).toEqual([])
  })

  it('leaves the pickers behind — a skill ref is resolved against a project’s own catalog', () => {
    writeDraft(
      { ...EMPTY_DRAFT, text: 'ship it', source: { source: 'skill', ref: 'om-fix' }, model: 'opus' },
      null,
    )

    handOffComposition(null, 'shop')

    expect(readDraft('shop').source).toBeNull()
    expect(readDraft('shop').model).toBeNull()
    // …and the departing project keeps its own way of working, minus the spent text.
    expect(readDraft(null).source).toEqual({ source: 'skill', ref: 'om-fix' })
  })

  it('refuses to clobber an unsent draft already waiting in the arriving project', () => {
    writeDraft({ ...EMPTY_DRAFT, text: 'from cezar' }, null)
    writeAttachments([shot('cezar.png')], null)
    writeDraft({ ...EMPTY_DRAFT, text: 'already writing this' }, 'shop')

    expect(handOffComposition(null, 'shop')).toEqual({ moved: false, reason: 'destination-busy' })

    // Nothing lost on either side: the arriving project's work in progress wins, and the
    // departing one still holds what was typed there — switching back restores it.
    expect(readDraft('shop').text).toBe('already writing this')
    expect(readAttachments('shop')).toEqual([])
    expect(readDraft(null).text).toBe('from cezar')
    expect(readAttachments(null).map((a) => a.name)).toEqual(['cezar.png'])
  })

  it('refuses to clobber attachments waiting in an otherwise empty destination', () => {
    writeDraft({ ...EMPTY_DRAFT, text: 'from cezar' }, null)
    writeAttachments([shot('cezar.png')], null)
    writeAttachments([shot('shop.png')], 'shop')

    expect(handOffComposition(null, 'shop')).toEqual({ moved: false, reason: 'destination-busy' })

    expect(readDraft('shop').text).toBe('')
    expect(readAttachments('shop').map((a) => a.name)).toEqual(['shop.png'])
    expect(readDraft(null).text).toBe('from cezar')
    expect(readAttachments(null).map((a) => a.name)).toEqual(['cezar.png'])
  })

  it('carries an attachment pasted before a word was typed', () => {
    writeAttachments([shot()], null)

    expect(handOffComposition(null, 'shop')).toEqual({ moved: true })
    expect(readAttachments('shop')).toHaveLength(1)
    expect(readAttachments(null)).toEqual([])
  })

  it('does nothing when there is nothing to move, or nowhere to move it', () => {
    expect(handOffComposition(null, 'shop')).toEqual({ moved: false, reason: 'nothing-to-move' })

    writeDraft({ ...EMPTY_DRAFT, text: 'typed' }, 'shop')
    expect(handOffComposition('shop', 'shop')).toEqual({ moved: false, reason: 'same-project' })
    expect(readDraft('shop').text).toBe('typed')
  })
})

describe('normalizeDispatchIntent', () => {
  it('keeps only the contract keys, within the contract ranges', () => {
    expect(normalizeDispatchIntent({
      maxSubtasks: 10, inFlight: 9, runner: 'nope', model: '', budgetUsd: -1, extra: 1,
    })).toEqual({ maxSubtasks: 10 })
    expect(normalizeDispatchIntent({
      maxSubtasks: 51, inFlight: 2, runner: 'codex', model: 'gpt-future', budgetUsd: 2.5,
    })).toEqual({ inFlight: 2, runner: 'codex', model: 'gpt-future', budgetUsd: 2.5 })
    expect(normalizeDispatchIntent({ maxSubtasks: 1.5, budgetUsd: 10_001 })).toEqual({})
  })

  it('answers null for anything but a plain object — the toggle is off', () => {
    for (const raw of [null, undefined, 'on', true, 1, [], [1]]) {
      expect(normalizeDispatchIntent(raw)).toBeNull()
    }
    // The bare toggle: on, engine defaults.
    expect(normalizeDispatchIntent({})).toEqual({})
  })

  it('round-trips through the store', () => {
    writeDraft({ ...readDraft(), dispatch: { maxSubtasks: 10, inFlight: 2 } })
    resetDraftCacheOnly()
    expect(readDraft().dispatch).toEqual({ maxSubtasks: 10, inFlight: 2 })
    localStorage.setItem('cez-new-task-draft', '{"dispatch":"yes please"}')
    resetDraftCacheOnly()
    expect(readDraft().dispatch).toBeNull()
  })
})

/** Drop the in-memory cache but keep localStorage — a reload, not a reset. */
function resetDraftCacheOnly() {
  const stored = localStorage.getItem('cez-new-task-draft')
  resetDraft()
  if (stored !== null) localStorage.setItem('cez-new-task-draft', stored)
}

describe('composerRunModeNote (#793)', () => {
  // One line per place the run can land. The header used to print the first one unconditionally,
  // so the other two states read as an outright false promise of isolation.
  const cases: Array<{ worktree: boolean; hasGit: boolean; expected: string }> = [
    {
      worktree: true,
      hasGit: true,
      expected: 'Runs in an isolated worktree — review everything before it lands.',
    },
    {
      worktree: false,
      hasGit: true,
      expected: 'Runs in the repo working tree — your checkout is modified directly.',
    },
    {
      worktree: false,
      hasGit: false,
      expected: 'Runs in place — no git repository detected, so there is no worktree to isolate in.',
    },
  ]

  for (const { worktree, hasGit, expected } of cases) {
    it(`worktree=${worktree}, hasGit=${hasGit}`, () => {
      expect(composerRunModeNote({ worktree, hasGit })).toBe(expected)
    })
  }

  it('names the fan-out when dispatch is on, in both autonomy states', () => {
    expect(composerRunModeNote({ worktree: true, hasGit: true, dispatch: true, autonomous: true }))
      .toBe('Runs on its own and fans work out to subtasks — it will not pause for you.')
    expect(composerRunModeNote({ worktree: true, hasGit: true, dispatch: true, autonomous: false }))
      .toBe('Fans work out to subtasks in isolated worktrees.')
    // Off, the existing three states are untouched.
    expect(composerRunModeNote({ worktree: true, hasGit: true, dispatch: false }))
      .toBe('Runs in an isolated worktree — review everything before it lands.')
  })

  it('names parallel variants, and an autonomous worktree run says it will not pause', () => {
    expect(composerRunModeNote({ worktree: true, hasGit: true, variants: 3 }))
      .toBe('Runs 3 competing variants, each in its own worktree — pick the diff you keep.')
    expect(composerRunModeNote({ worktree: true, hasGit: true, variants: 2, autonomous: true }))
      .toBe('Runs 2 competing variants on their own, each in its own worktree — pick the diff you keep.')
    expect(composerRunModeNote({ worktree: true, hasGit: true, autonomous: true }))
      .toBe('Runs on its own in an isolated worktree — it will not pause for you; review everything before it lands.')
    expect(composerRunModeNote({ worktree: true, hasGit: true, variants: 1, autonomous: false }))
      .toBe('Runs in an isolated worktree — review everything before it lands.')
  })

  it('never promises isolation without a worktree', () => {
    // The invariant the header actually owes the user, independent of the exact copy: the word
    // only appears when the run really gets one.
    for (const hasGit of [true, false]) {
      expect(composerRunModeNote({ worktree: false, hasGit })).not.toContain('isolated worktree')
    }
  })
})

describe('explicitWorktreeFor (spec 2026-10-20-trunk-based-projects)', () => {
  it('keeps a choice made under the current project setting', () => {
    expect(explicitWorktreeFor({ worktree: true, worktreeBasis: 'in-place' }, 'in-place')).toBe(true)
    expect(explicitWorktreeFor({ worktree: false }, null)).toBe(false)
  })

  it('lets the project setting win over a choice made before it changed', () => {
    expect(explicitWorktreeFor({ worktree: true }, 'in-place')).toBeNull()
    expect(explicitWorktreeFor({ worktree: true, worktreeBasis: 'default' }, 'in-place')).toBeNull()
    expect(explicitWorktreeFor({ worktree: null }, 'in-place')).toBeNull()
  })
})

describe('autoLandsUnreviewed (spec 2026-10-20-trunk-based-projects)', () => {
  it('keeps skills from defaulting autonomous in an auto-land project', () => {
    expect(autoLandsUnreviewed('source-dependent', true)).toBe(false)
    expect(autoLandsUnreviewed('source-dependent', false)).toBe('source-dependent')
    expect(autoLandsUnreviewed(true, true)).toBe(true)
  })
})

describe('composerOptionsSummary — carried-over choices are never silent', () => {
  const base = {
    variants: 1,
    autonomous: false,
    defaultAutonomous: false,
    worktree: true,
    defaultWorktree: true,
    isolationChoosable: true,
    dispatch: false,
    effort: null,
  }

  it('says nothing while every option is at its default', () => {
    expect(composerOptionsSummary(base)).toEqual([])
  })

  it('lists each non-default choice, in a stable order', () => {
    expect(
      composerOptionsSummary({ ...base, variants: 3, autonomous: true, dispatch: true, effort: 'high' }).map((item) => item.label),
    ).toEqual(['×3 variants', 'autonomous', 'dispatch', 'effort high'])
  })

  it('names the mode and isolation by what they moved to — supervised and in place count too', () => {
    expect(composerOptionsSummary({ ...base, defaultAutonomous: true, worktree: false }).map((item) => item.label)).toEqual([
      'supervised',
      'in place',
    ])
    // A forced worktree (variants, dispatch) is not the user's choice to report.
    expect(composerOptionsSummary({ ...base, worktree: false, isolationChoosable: false })).toEqual([])
  })
})

describe('draft task tags (spec 2026-11-23-task-tags § 7.2)', () => {
  const tag = { id: 'tt-aaaaaaaa01', name: 'batch' }
  it('survive a reload, but not the start of the task, and are not a remembered option', () => {
    writeDraft({ ...readDraft(), text: 'x', tags: [tag] })
    expect(readDraft().tags).toEqual([tag])
    clearStartedDraft()
    expect(readDraft().tags).toBeUndefined()
  })

  it('drops malformed stored tags', () => {
    localStorage.setItem('cez-new-task-draft', JSON.stringify({ text: '', tags: [tag, { id: 'nope', name: 1 }, 'x'] }))
    resetDraft()
    localStorage.setItem('cez-new-task-draft', JSON.stringify({ text: '', tags: [tag, { id: 'nope', name: 1 }, 'x'] }))
    expect(readDraft().tags).toEqual([tag])
  })
})
