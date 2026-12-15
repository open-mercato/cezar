import { describe, expect, it } from 'vitest'

import { MODEL_DISCOVERY_RUNNERS, runnerDiscoversModels } from '@open-mercato/cezar-api-client'
import type {
  BackendCheck,
  HarnessProbeResponse,
  HarnessStatusResponse,
  Skill,
  WorkflowDef,
} from '@open-mercato/cezar-api-client'

import {
  looksLikeQuestion,
  projectDefaultSource,
  buildAutomationTask,
  availableRunners,
  buildCreateRunBody,
  harnessSetupPrefill,
  runsInPlace,
  harnessWorkflowName,
  withoutHarnessWorkflows,
  MODELS_BY_RUNNER,
  modelsForRunner,
  modelCatalogStatus,
  modelConflictsWithRunner,
  pushRecentSource,
  reasoningEffortsForModel,
  resolveReasoningEffort,
  resolveModel,
  resolveRunner,
  resolveSource,
  sourceExists,
  startedRunPath,
  type TaskSource,
} from './new-task-form'
import {
  HARNESS_MODES,
  HARNESS_PRESETS_MAX,
  canSaveHarnessPreset,
  visibleHarnessPresets,
  advisorHarnessOptions,
  defaultHarnessRoles,
  freeTierReviewerWarning,
  groupHarnessOptions,
  harnessRolesIssue,
  modelFamilyOf,
  normalizeHarnessPresets,
  rolesEqual,
  sessionRoleOptions,
  harnessStartBlock,
  probeReadinessFor,
} from './new-task-harness-form'

const check = (name: BackendCheck['name'], available: boolean): BackendCheck => ({ name, available })

const skill = (name: string, source: Skill['source'] = 'ai'): Skill => ({
  name,
  body: '',
  path: `/skills/${name}.md`,
  source,
})

const workflow = (name: string): WorkflowDef => ({ name, source: 'built-in', steps: [] })

describe('availableRunners (legacy renderChrome rule)', () => {
  it('offers exactly the detected backends, in RUNNERS order', () => {
    const checks = [check('opencode', true), check('git', true), check('claude', true), check('codex', false)]
    expect(availableRunners(checks)).toEqual(['claude', 'opencode'])
  })

  it('falls back to claude when nothing is detected — the form always has a runner', () => {
    expect(availableRunners([])).toEqual(['claude'])
    expect(availableRunners([check('git', true), check('gh', true)])).toEqual(['claude'])
  })
})

describe('resolveRunner (legacy preselection order)', () => {
  it('keeps the user pick while it is installed', () => {
    expect(resolveRunner('codex', ['claude', 'codex'], 'claude')).toBe('codex')
  })

  it('falls back to the configured default when the pick is gone', () => {
    expect(resolveRunner('opencode', ['claude', 'codex'], 'codex')).toBe('codex')
  })

  it('falls back to the first available when even the default is missing', () => {
    expect(resolveRunner(null, ['codex', 'opencode'], 'claude')).toBe('codex')
  })
})

describe('model option resolution', () => {
  it('every runner leads with auto (empty id — no model flag sent)', () => {
    for (const models of Object.values(MODELS_BY_RUNNER)) {
      expect(models[0]).toMatchObject({ id: '', label: 'auto' })
    }
  })

  it('claude falls back to the tier aliases when there is no host catalog', () => {
    expect(modelsForRunner('claude').map((m) => m.id)).toEqual(['', 'fable', 'opus', 'sonnet', 'haiku'])
    // No dated id may be hard-coded any more (#784) — that drift is what discovery replaced.
    expect(modelsForRunner('claude').some((m) => /^claude-\w+-\d/.test(m.id))).toBe(false)
  })

  it('claude: a live catalog REPLACES the fallback aliases, keeping auto and the CLI order', () => {
    const catalog = {
      runner: 'claude' as const,
      source: 'live' as const,
      stale: false,
      models: [
        { id: 'opus[1m]', label: 'Opus (1M context)', description: 'Opus 5 with 1M context' },
        { id: 'sonnet', label: 'Sonnet', description: 'Sonnet 5' },
      ],
    }
    const options = modelsForRunner('claude', catalog)
    expect(options.map((m) => m.id)).toEqual(['', 'opus[1m]', 'sonnet'])
    // The CLI's own description wins over the static one it replaced.
    expect(options.find((m) => m.id === 'sonnet')?.desc).toBe('Sonnet 5')
  })

  it('claude: a model pinned to a retired id stays selectable', () => {
    const catalog = {
      runner: 'claude' as const,
      source: 'live' as const,
      stale: false,
      models: [{ id: 'opus', label: 'Opus', description: 'Opus 5' }],
    }
    const options = modelsForRunner('claude', catalog, ['claude-opus-4-8'])
    expect(options.map((m) => m.id)).toEqual(['', 'opus', 'claude-opus-4-8'])
    expect(options.at(-1)?.desc).toBe('Custom or legacy model')
  })

  it('an empty catalog is not an empty picker — the presets come back', () => {
    const empty = { runner: 'claude' as const, models: [], source: 'unavailable' as const, stale: false }
    expect(modelsForRunner('claude', empty).map((m) => m.id)).toEqual(['', 'fable', 'opus', 'sonnet', 'haiku'])
  })

  it('codex: auto plus host-discovered and custom ids', () => {
    const catalog = { runner: 'codex' as const, models: [{ id: 'gpt-future', label: 'Future', description: 'New' }], source: 'live' as const, stale: false }
    expect(modelsForRunner('codex', catalog, ['legacy-id']).map((m) => m.id)).toEqual(['', 'gpt-future', 'legacy-id'])
    expect(modelsForRunner('codex', catalog, ['legacy-id']).at(-1)?.desc).toBe('Custom or legacy model')
  })

  it('junie: auto plus host-discovered models', () => {
    const catalog = { runner: 'junie' as const, models: [{ id: 'v1:model:junie:sonnet', label: 'Sonnet', description: 'Junie model' }], source: 'live' as const, stale: false }
    expect(modelsForRunner('junie', catalog).map((m) => m.id)).toEqual(['', 'v1:model:junie:sonnet'])
  })

  it('cursor: auto alone until the host catalog answers, plus host-discovered ids once it does', () => {
    expect(modelsForRunner('cursor').map((m) => m.id)).toEqual([''])
    expect(
      modelsForRunner('cursor', {
        runner: 'cursor',
        models: [{ id: 'composer-2.5', label: 'Composer 2.5', description: '' }],
        source: 'live',
        stale: false,
      }).map((m) => m.id),
    ).toEqual(['', 'composer-2.5'])
  })

  it('a pinned Cursor id the host no longer offers stays selectable', () => {
    expect(
      modelsForRunner(
        'cursor',
        { runner: 'cursor', models: [], source: 'unavailable', stale: false },
        ['composer-2.5'],
      ).map((m) => m.id),
    ).toEqual(['', 'composer-2.5'])
  })

  it.each([
    ['codex', 'Codex'],
    ['claude', 'Claude'],
    ['junie', 'Junie'],
    ['cursor', 'Cursor'],
  ] as const)('names %s in its stale/unavailable rows without exposing raw reasons', (runner, label) => {
    expect(modelCatalogStatus(runner, { runner, models: [], source: 'cache', stale: true, reason: 'raw' })).toBe(`Using cached ${label} model list`)
    expect(modelCatalogStatus(runner, { runner, models: [], source: 'unavailable', stale: false, reason: 'raw' })).toBe(`Latest ${label} models unavailable`)
    expect(modelCatalogStatus(runner, undefined, true)).toBe(`Latest ${label} models unavailable`)
  })

  it('rejects another vendor\'s bare id even after the presets stopped naming releases', () => {
    // The list-membership half of the guard cannot see these any more — the shape half can.
    expect(modelConflictsWithRunner('claude-opus-4-8', 'codex')).toBe(true)
    expect(modelConflictsWithRunner('claude-opus-99', 'opencode')).toBe(true)
    expect(modelConflictsWithRunner('gpt-6', 'claude')).toBe(true)
    // A runner's own vendor, an explicit gateway id, and an unfamiliar custom id all pass.
    expect(modelConflictsWithRunner('claude-opus-4-8', 'claude')).toBe(false)
    // A gateway id names its provider, so the shape half never fires on it.
    expect(modelConflictsWithRunner('openai/gpt-6', 'claude')).toBe(false)
    expect(modelConflictsWithRunner('anthropic/claude-opus-9', 'opencode')).toBe(false)
    expect(modelConflictsWithRunner('my-org/custom-tune', 'codex')).toBe(false)
  })

  it('accepts the vendor ids Copilot and Cursor host as their own', () => {
    expect(modelConflictsWithRunner('claude-sonnet-4', 'copilot')).toBe(false)
    expect(modelConflictsWithRunner('gpt-5.4', 'copilot')).toBe(false)
    expect(modelConflictsWithRunner('gpt-5', 'cursor')).toBe(false)
    // Still a mismatch on a single-vendor runner.
    expect(modelConflictsWithRunner('claude-sonnet-4', 'codex')).toBe(true)
  })

  it('exactly the runners with a host catalog discover their models', () => {
    // #794 gave OpenCode a catalog, #784 gave Claude one and #807 gave Cursor one. The contract's
    // list is the single source both the route and the picker compile against — this asserts they
    // still agree on who discovers, and that a runner is never added to it by accident.
    expect(MODEL_DISCOVERY_RUNNERS).toEqual(['claude', 'codex', 'opencode', 'cursor', 'junie', 'antigravity', 'kimi'])
    expect(MODEL_DISCOVERY_RUNNERS.every((runner) => runnerDiscoversModels(runner))).toBe(true)
  })

  it('reports Cursor catalog status the same way', () => {
    expect(modelCatalogStatus('cursor', { runner: 'cursor', models: [], source: 'unavailable', stale: false })).toBe('Latest Cursor models unavailable')
    expect(modelCatalogStatus('cursor', undefined, true)).toBe('Latest Cursor models unavailable')
  })

  it('copilot stays OUT of discovery: free text plus its own presets, and no /models request', () => {
    // Copilot's catalog is fetched from GitHub per account, so cezar cannot list it truthfully and
    // `GET /models?runner=copilot` would 400. The picker therefore offers Copilot's own documented
    // `auto` and whatever the user types (#582; spec § API Contracts, same rule as pi).
    expect(runnerDiscoversModels('copilot')).toBe(false)
    expect(MODEL_DISCOVERY_RUNNERS).not.toContain('copilot')
    expect(modelsForRunner('copilot').map((m) => m.id)).toEqual([''])
    // …and a host catalog handed in anyway is ignored rather than rendered.
    expect(
      modelsForRunner('copilot', {
        runner: 'copilot',
        models: [{ id: 'gpt-5.4', label: 'gpt-5.4', description: 'via GitHub' }],
        source: 'live',
        stale: false,
      }).map((m) => m.id),
    ).toEqual([''])
  })

  it('gemini stays OUT of discovery: its presets plus free text, and no /models request', () => {
    // Gemini CLI has no host catalog in cezar, so `GET /models?runner=gemini` would 400 and the
    // picker offers `MODELS_BY_RUNNER.gemini` — the server's `KNOWN_PRESETS_BY_RUNNER.gemini` plus
    // the implicit `auto` (#581; spec § API Contracts, same rule as pi and copilot).
    expect(runnerDiscoversModels('gemini')).toBe(false)
    expect(MODEL_DISCOVERY_RUNNERS).not.toContain('gemini')
    expect(modelsForRunner('gemini').map((m) => m.id)).toEqual([
      '',
      'gemini-3.5-flash',
      'gemini-3-flash-preview',
      'gemini-3.1-flash-lite',
      'gemini-2.5-pro',
    ])
  })

  it('opencode: auto alone until the host catalog answers (#794)', () => {
    expect(modelsForRunner('opencode').map((m) => m.id)).toEqual([''])
    expect(
      modelsForRunner('opencode', {
        runner: 'opencode',
        models: [
          { id: 'openai/gpt-5.4', label: 'openai/gpt-5.4', description: 'via openai' },
          { id: 'anthropic/claude-sonnet-5', label: 'anthropic/claude-sonnet-5', description: 'via anthropic' },
        ],
        source: 'live',
        stale: false,
      }).map((m) => m.id),
    ).toEqual(['', 'openai/gpt-5.4', 'anthropic/claude-sonnet-5'])
  })

  it('a pinned OpenCode id the host no longer offers stays selectable', () => {
    expect(
      modelsForRunner(
        'opencode',
        { runner: 'opencode', models: [], source: 'unavailable', stale: false },
        ['openai/gpt-5.1'],
      ).map((m) => m.id),
    ).toEqual(['', 'openai/gpt-5.1'])
  })

  it('never reads a provider-spanning runner’s preset as another runner’s exclusive model', () => {
    // pi lists `openai/gpt-5.1` and `anthropic/claude-sonnet-5` as presets, and OpenCode serves
    // the very same models from the very same providers. Counting pi's list as evidence of
    // "belongs to another runner" would silently strip those ids from OpenCode's picker — the
    // #794 bug, reintroduced through the back door.
    for (const model of ['openai/gpt-5.1', 'anthropic/claude-sonnet-5']) {
      expect(modelConflictsWithRunner(model, 'opencode')).toBe(false)
      expect(modelConflictsWithRunner(model, 'pi')).toBe(false)
    }
    // The guard it must NOT lose: a bare id that is unmistakably one single-provider runner's.
    expect(modelConflictsWithRunner('opus', 'codex')).toBe(true)
  })

  it('names the runner whose catalog is stale or unavailable', () => {
    expect(
      modelCatalogStatus('opencode', { runner: 'opencode', models: [], source: 'cache', stale: true, reason: 'raw' }),
    ).toBe('Using cached OpenCode model list')
    expect(modelCatalogStatus('opencode', undefined, true)).toBe('Latest OpenCode models unavailable')
  })

  it('opencode: merges the live host catalog — a configured harness jury shows up (2026-07-24)', () => {
    const catalog = {
      runner: 'opencode' as const,
      models: [
        { id: 'deepseek/deepseek-v4-pro', label: 'deepseek-v4-pro', description: 'via deepseek' },
        { id: 'opencode/kimi-k2.7-code', label: 'kimi-k2.7-code', description: 'via opencode' },
        { id: 'anthropic/claude-opus-4-8', label: 'dupe', description: 'already a preset' },
      ],
      source: 'live' as const,
      stale: false,
    }
    const ids = modelsForRunner('opencode', catalog, ['custom/model']).map((m) => m.id)
    expect(ids).toEqual([
      '',
      'deepseek/deepseek-v4-pro',
      'opencode/kimi-k2.7-code',
      'anthropic/claude-opus-4-8',
      'custom/model',
    ])
  })

  it('reports stale and unavailable OpenCode catalogs with matching wording', () => {
    expect(modelCatalogStatus('opencode', { runner: 'opencode', models: [], source: 'cache', stale: true, reason: 'raw' })).toBe('Using cached OpenCode model list')
    expect(modelCatalogStatus('opencode', { runner: 'opencode', models: [], source: 'unavailable', stale: false, reason: 'raw' })).toBe('Latest OpenCode models unavailable')
  })

  it('resolveModel keeps known picks and arbitrary native model pins', () => {
    expect(resolveModel('opus', 'claude')).toBe('opus')
    expect(resolveModel('custom-codex-id', 'codex')).toBe('custom-codex-id')
    expect(resolveModel(null, 'opencode', { opencode: 'provider/custom-model' })).toBe('provider/custom-model')
    expect(resolveModel(null, 'claude')).toBe('')
  })

  it('resolveModel falls back to the Settings → Agents per-runner preset (R6 1.5)', () => {
    const defaults = { claude: 'opus', codex: 'not-a-preset' }
    // Untouched pill: the configured preset for THIS runner preselects.
    expect(resolveModel(null, 'claude', defaults)).toBe('opus')
    // An explicit pick — including explicitly picking auto ('') — beats the preset.
    expect(resolveModel('sonnet', 'claude', defaults)).toBe('sonnet')
    expect(resolveModel('', 'claude', defaults)).toBe('')
    // Configured custom ids remain representable even when discovery is unavailable.
    expect(resolveModel(null, 'codex', defaults)).toBe('not-a-preset')
    // No preset for the runner → auto, exactly as before.
    expect(resolveModel(null, 'opencode', defaults)).toBe('')
  })
})

describe('Codex reasoning effort option resolution', () => {
  const catalog = {
    runner: 'codex' as const,
    models: [
      {
        id: 'gpt-future',
        label: 'Future',
        description: 'Future Codex model',
        reasoningEfforts: [
          { id: 'low', description: 'Faster' },
          { id: 'high', description: 'More thorough' },
        ],
      },
    ],
    source: 'live' as const,
    stale: false,
  }

  it('exposes levels only for the selected discovered Codex model', () => {
    expect(reasoningEffortsForModel('codex', 'gpt-future', catalog).map((option) => option.id)).toEqual([
      'low',
      'high',
    ])
    expect(reasoningEffortsForModel('codex', '', catalog)).toEqual([])
    expect(reasoningEffortsForModel('claude', 'gpt-future', catalog)).toEqual([])
    expect(reasoningEffortsForModel('codex', 'custom-id', catalog)).toEqual([])
  })

  it('keeps a valid pick and clears a stale or absent one back to the native default', () => {
    expect(resolveReasoningEffort('high', 'codex', 'gpt-future', catalog)).toBe('high')
    expect(resolveReasoningEffort('medium', 'codex', 'gpt-future', catalog)).toBe('')
    expect(resolveReasoningEffort(null, 'codex', 'gpt-future', catalog)).toBe('')
    expect(resolveReasoningEffort('high', 'claude', 'gpt-future', catalog)).toBe('')
  })
})

describe('Claude reasoning effort option resolution (#808)', () => {
  const catalog = {
    runner: 'claude' as const,
    models: [
      { id: 'opus', label: 'Opus', description: '', reasoningEfforts: [{ id: 'high', description: '' }, { id: 'max', description: '' }] },
      { id: 'old', label: 'Old', description: '' },
    ],
    source: 'live' as const,
    stale: false,
  }

  it('exposes levels for a discovered Claude model that advertises them, and nowhere else', () => {
    expect(reasoningEffortsForModel('claude', 'opus', catalog).map((option) => option.id)).toEqual(['high', 'max'])
    expect(reasoningEffortsForModel('claude', '', catalog)).toEqual([])
    expect(reasoningEffortsForModel('claude', 'old', catalog)).toEqual([])
    // A catalog for another runner never lends its levels.
    expect(reasoningEffortsForModel('codex', 'opus', catalog)).toEqual([])
    expect(reasoningEffortsForModel('opencode', 'opus', { ...catalog, runner: 'opencode' as const })).toEqual([])
  })

  it('keeps a valid Claude pick and drops one the model does not advertise', () => {
    expect(resolveReasoningEffort('max', 'claude', 'opus', catalog)).toBe('max')
    expect(resolveReasoningEffort('minimal', 'claude', 'opus', catalog)).toBe('')
  })
})

describe('resolveSource (the draft pick, validated — no cold default)', () => {
  const skills = [skill('om-fix'), skill('deploy', 'global')]
  const workflows = [workflow('quick-task'), workflow('fix-and-verify')]

  it('keeps a pick the catalog still has', () => {
    expect(resolveSource({ source: 'workflow', ref: 'fix-and-verify' }, skills, workflows))
      .toEqual({ source: 'workflow', ref: 'fix-and-verify' })
    expect(resolveSource({ source: 'skill', ref: 'om-fix' }, skills, workflows))
      .toEqual({ source: 'skill', ref: 'om-fix' })
  })

  it('resolves to NOTHING when there is no pick, or the pick is gone', () => {
    // The empty composer state: `/new` opens here, and nothing preselects it away.
    expect(resolveSource(null, skills, workflows)).toBeNull()
    expect(resolveSource(undefined, skills, workflows)).toBeNull()
    // A skill deleted since it was drafted must not stay in the pill.
    expect(resolveSource({ source: 'skill', ref: 'gone' }, skills, workflows)).toBeNull()
    expect(resolveSource({ source: 'workflow', ref: 'gone' }, skills, workflows)).toBeNull()
    // An empty catalog is the same answer, with no quick-task/first-skill fallback left.
    expect(resolveSource({ source: 'skill', ref: 'om-fix' }, [], [])).toBeNull()
  })

  it('sourceExists checks the matching catalog only', () => {
    // A workflow name does not validate a skill ref, and vice versa.
    expect(sourceExists({ source: 'skill', ref: 'quick-task' }, skills, workflows)).toBe(false)
    expect(sourceExists({ source: 'workflow', ref: 'om-fix' }, skills, workflows)).toBe(false)
  })
})

describe('buildCreateRunBody — the exact POST /api/v1/runs payloads legacy sends', () => {
  it('workflow source → { workflow, task }, defaults omitted', () => {
    const body = buildCreateRunBody({
      task: 'do the thing',
      source: { source: 'workflow', ref: 'quick-task' },
      model: '',
      runner: 'claude',
      defaultRunner: 'claude',
      variants: 1,
      images: [],
    })
    expect(body).toEqual({
      task: 'do the thing',
      workflow: 'quick-task',
      model: undefined,
      runner: undefined,
      variants: undefined,
      images: undefined,
    })
    // What actually goes over the wire: the undefineds vanish.
    expect(JSON.parse(JSON.stringify(body))).toEqual({ task: 'do the thing', workflow: 'quick-task' })
  })

  it('sends `harness` for the built-in harness workflow only, never for a file under its name', () => {
    const base = { task: 't', model: '', runner: 'claude' as const, defaultRunner: 'claude' as const, variants: 1, images: [] }
    const source = { source: 'workflow' as const, ref: 'harness-fix-issue' }
    expect(buildCreateRunBody({ ...base, source, workflows: [workflow('harness-fix-issue')] }).harness).toEqual({
      skillProfile: 'generic',
    })
    // Review round 2: main starts a repo's own `harness-fix-issue` file; a `harness` field with it 400s.
    expect(
      buildCreateRunBody({ ...base, source, workflows: [{ ...workflow('harness-fix-issue'), source: 'file' }] }).harness,
    ).toBeUndefined()
    expect(buildCreateRunBody({ ...base, source, workflows: [workflow('quick-task')] }).harness).toBeUndefined()
  })

  it('newBranch rides only an in-place single run (spec 2026-10-19-repo-git-sync)', () => {
    const base = { task: 't', source: null, model: '', runner: 'claude' as const, defaultRunner: 'claude' as const, images: [] }
    const wire = (opts: Partial<Parameters<typeof buildCreateRunBody>[0]>) =>
      JSON.parse(JSON.stringify(buildCreateRunBody({ ...base, variants: 1, ...opts })))
    expect(wire({ worktree: false, newBranch: true, branch: ' feat/x ' })).toMatchObject({
      worktree: false,
      newBranch: true,
      branch: 'feat/x',
    })
    expect(wire({ worktree: false, newBranch: true, branch: '' })).not.toHaveProperty('branch')
    expect(wire({ worktree: true, newBranch: true, branch: 'feat/x' })).not.toHaveProperty('newBranch')
    expect(wire({ worktree: false, newBranch: true, variants: 2 })).not.toHaveProperty('newBranch')
  })

  it('NO source → the built-in quick-task, because the route demands workflow XOR steps', () => {
    const body = buildCreateRunBody({
      task: 'just do it',
      source: null,
      model: '',
      runner: 'claude',
      defaultRunner: 'claude',
      variants: 1,
      images: [],
    })
    // Byte-identical to picking quick-task by hand — which is why the picker stopped offering
    // both. `POST /runs` 400s on a body carrying neither key, so "nothing" cannot go out bare.
    expect(JSON.parse(JSON.stringify(body))).toEqual({ task: 'just do it', workflow: 'quick-task' })
  })

  it('skill source → the one-step inline chain (spec 008: same shape as inbox/bookmarklet)', () => {
    const body = buildCreateRunBody({
      task: 'fix the flake',
      source: { source: 'skill', ref: 'om-fix' },
      model: 'sonnet',
      runner: 'claude',
      defaultRunner: 'codex',
      variants: 1,
      images: [],
    })
    expect(JSON.parse(JSON.stringify(body))).toEqual({
      task: 'fix the flake',
      steps: [{ id: 'task', name: 'om-fix', skill: 'om-fix', prompt: '{{task}}' }],
      model: 'sonnet',
      runner: 'claude',
    })
  })

  it('keeps a locked native default visible while omitting it from direct and automation requests', () => {
    const model = resolveModel(null, 'claude', { claude: 'native-sonnet' })
    expect(model).toBe('native-sonnet')

    const opts = {
      task: 'use the native model',
      source: { source: 'workflow' as const, ref: 'quick-task' },
      model,
      modelsLocked: true,
      runner: 'claude' as const,
      defaultRunner: 'claude' as const,
      variants: 1,
      images: [],
    }
    expect(buildCreateRunBody(opts).model).toBeUndefined()
    expect(buildAutomationTask(opts).model).toBeUndefined()
  })

  it('sends a selected Codex effort but keeps the native default implicit', () => {
    const base = {
      task: 'reason carefully',
      source: { source: 'workflow' as const, ref: 'quick-task' },
      model: 'gpt-future',
      runner: 'codex' as const,
      defaultRunner: 'codex' as const,
      variants: 1,
      images: [],
    }
    expect(buildCreateRunBody({ ...base, reasoningEffort: 'high' }).reasoningEffort).toBe('high')
    expect(buildCreateRunBody({ ...base, reasoningEffort: '' }).reasoningEffort).toBeUndefined()
    expect(buildCreateRunBody({ ...base, reasoningEffort: 'high', modelsLocked: true }).reasoningEffort).toBeUndefined()
  })

  it('omits runner when the chosen connected runner equals the server default', () => {
    const body = buildCreateRunBody({
      task: 't', source: { source: 'workflow', ref: 'quick-task' }, model: '',
      runner: 'codex', defaultRunner: 'codex', variants: 1, images: [],
    })
    expect(body.runner).toBeUndefined()
  })

  it('keeps an explicit runner pick even when it equals the default snapshot', () => {
    const body = buildCreateRunBody({
      task: 't', source: { source: 'workflow', ref: 'quick-task' }, model: '',
      runner: 'codex', runnerExplicit: true, defaultRunner: 'codex', variants: 1, images: [],
    })
    expect(body.runner).toBe('codex')
  })

  it('sends a connected fallback that differs from the server default, even when it is the only choice', () => {
    const body = buildCreateRunBody({
      task: 't', source: { source: 'workflow', ref: 'quick-task' }, model: '',
      runner: 'codex', defaultRunner: 'claude', variants: 1, images: [],
    })
    expect(body.runner).toBe('codex')
  })

  it('worktree=false is sent only for a single run; on/variants keep it implicit', () => {
    const off = buildCreateRunBody({
      task: 't', source: { source: 'skill', ref: 'om-review' }, model: '',
      runner: 'claude', defaultRunner: 'claude', variants: 1, images: [], worktree: false,
    })
    expect(off.worktree).toBe(false)
    // Default (on) never sends the flag.
    const on = buildCreateRunBody({
      task: 't', source: { source: 'skill', ref: 'om-review' }, model: '',
      runner: 'claude', defaultRunner: 'claude', variants: 1, images: [], worktree: true,
    })
    expect(on.worktree).toBeUndefined()
    // Variants always isolate — worktree=false is ignored.
    const variant = buildCreateRunBody({
      task: 't', source: { source: 'skill', ref: 'om-review' }, model: '',
      runner: 'claude', defaultRunner: 'claude', variants: 2, images: [], worktree: false,
    })
    expect(variant.worktree).toBeUndefined()
  })

  it('generateFollowups=false is sent only when follow-up generation is disabled', () => {
    const base = {
      task: 't', source: { source: 'skill' as const, ref: 'om-review' }, model: '',
      runner: 'claude' as const, defaultRunner: 'claude' as const, variants: 1, images: [],
    }
    expect(buildCreateRunBody({ ...base, generateFollowups: false }).generateFollowups).toBe(false)
    expect(buildCreateRunBody({ ...base, generateFollowups: true }).generateFollowups).toBeUndefined()
    expect(buildCreateRunBody(base).generateFollowups).toBeUndefined()
  })

  it('dispatch rides only when the toggle is on — the bare `{}` included (spec 2026-09-10-dispatch)', () => {
    const base = {
      task: 't', source: null, model: '',
      runner: 'claude' as const, defaultRunner: 'claude' as const, variants: 1, images: [],
    }
    // Off / never touched: no key at all — its PRESENCE is what the server keys the dispatch
    // prompt and the forced worktree off.
    expect(JSON.parse(JSON.stringify(buildCreateRunBody(base)))).not.toHaveProperty('dispatch')
    expect(JSON.parse(JSON.stringify(buildCreateRunBody({ ...base, dispatch: null })))).not.toHaveProperty('dispatch')
    // The bare toggle.
    expect(buildCreateRunBody({ ...base, dispatch: {} }).dispatch).toEqual({})
    expect(JSON.parse(JSON.stringify(buildCreateRunBody({ ...base, dispatch: {} })))).toHaveProperty('dispatch', {})
    // The limits from its settings, verbatim.
    expect(buildCreateRunBody({ ...base, dispatch: { maxSubtasks: 10, inFlight: 2, runner: 'codex', budgetUsd: 2.5 } }).dispatch)
      .toEqual({ maxSubtasks: 10, inFlight: 2, runner: 'codex', budgetUsd: 2.5 })
  })

  it('variants > 1 and images ride along; ×1 and no images are omitted', () => {
    const body = buildCreateRunBody({
      task: 't', source: { source: 'workflow', ref: 'quick-task' }, model: '',
      runner: 'claude', defaultRunner: 'claude', variants: 3,
      images: [{ mediaType: 'image/png', data: 'aGk=' }],
    })
    expect(body.variants).toBe(3)
    expect(body.images).toEqual([{ mediaType: 'image/png', data: 'aGk=' }])
  })
})

describe('startedRunPath (legacy handleStarted: select the first run)', () => {
  const record = { id: 'r1' } as never

  it('×1: the created run’s thread', () => {
    expect(startedRunPath(record)).toBe('/tasks/r1')
  })

  it('×2/×3: the FIRST variant’s thread', () => {
    expect(startedRunPath({ runs: [{ id: 'v-a' }, { id: 'v-b' }] as never })).toBe('/tasks/v-a')
  })
})

describe('pushRecentSource (recency, #picker)', () => {
  const s = (ref: string, source: TaskSource['source'] = 'skill'): TaskSource => ({ source, ref })

  it('prepends newest and dedups the same source+ref', () => {
    const after = pushRecentSource([s('a'), s('b')], s('b'))
    expect(after).toEqual([s('b'), s('a')])
  })

  it('treats skill and workflow with the same ref as distinct', () => {
    const after = pushRecentSource([s('x', 'skill')], s('x', 'workflow'))
    expect(after).toEqual([s('x', 'workflow'), s('x', 'skill')])
  })

  it('caps the list length', () => {
    const seed = Array.from({ length: 24 }, (_, i) => s(`k${i}`))
    const after = pushRecentSource(seed, s('new'), 24)
    expect(after).toHaveLength(24)
    expect(after[0]).toEqual(s('new'))
    expect(after.at(-1)).toEqual(s('k22')) // k23 fell off the end
  })

  it('handles an undefined starting list', () => {
    expect(pushRecentSource(undefined, s('a'))).toEqual([s('a')])
  })
})

describe('harness form rules (spec 2026-07-23-harness-orchestration)', () => {
  it('harnessSetupPrefill selects the vendored setup skill, which runs in place by source', () => {
    const prefill = harnessSetupPrefill()
    expect(prefill.source).toEqual({ source: 'skill', ref: 'cez-setup-harness' })
    expect(prefill.composerMode).toBe('task')
    // Setup stages .ai/agentic.config.json + hooks in the real repo for the
    // human to review — a throwaway worktree would strand them on a cez/
    // branch (and a stale base once hid the config entirely: run 9788d87f).
    // That is the source's property, never a sticky draft choice.
    expect(prefill).not.toHaveProperty('worktree')
    expect(runsInPlace({ name: 'cez-setup-harness', source: 'bundled' })).toBe(true)
    expect(runsInPlace({ name: 'om-fix', source: 'bundled' })).toBe(false)
    // a user's own skill under that name ran in their checkout, flag off or not.
    expect(runsInPlace({ name: 'cez-setup-harness', source: 'ai' })).toBe(false)
    expect(runsInPlace(undefined)).toBe(false)
    expect(prefill.text).toContain('Configure the multi-model agent harness')
  })

  it('advisorHarnessOptions turns configured reviewer bindings into council options (2026-07-24)', () => {
    const status: HarnessStatusResponse = {
      enabled: true,
      configured: true,
      runtime: { installed: true, source: 'bundled' as const, commit: 'a'.repeat(40) },
      base: { configured: null, remoteDefault: null, stale: false },
      models: [
        { id: 'claude', family: 'anthropic', model: 'host app', adapter: 'host', roles: ['host', 'reviewer'] },
        { id: 'kimi', family: 'moonshot', model: 'kimi-code/k3', adapter: 'preset', roles: ['reviewer'] },
        { id: 'codex', family: 'openai', model: 'gpt-5.6-sol', adapter: 'command', roles: ['worker', 'reviewer'] },
        { id: 'mystery', roles: [] as string[] }, // no adapter → not an advisor binding
      ],
    }
    expect(advisorHarnessOptions(status)).toEqual([
      { runner: 'harness', model: 'kimi', label: 'kimi · kimi-code/k3', family: 'moonshot' },
      { runner: 'harness', model: 'codex', label: 'codex · gpt-5.6-sol', family: 'openai' },
    ])
    expect(advisorHarnessOptions(undefined)).toEqual([])
    expect(modelFamilyOf({ runner: 'harness', model: 'kimi', family: 'moonshot' })).toBe('moonshot')
  })

  it('defaultHarnessRoles never defaults to an advisor — they are an explicit choice', () => {
    const options = [
      { runner: 'claude' as const, model: 'sonnet', label: 'sonnet', family: 'anthropic' },
      { runner: 'codex' as const, model: '', label: 'auto', family: 'openai' },
      { runner: 'harness' as const, model: 'kimi', label: 'kimi', family: 'moonshot' },
    ]
    const defaults = defaultHarnessRoles(options)
    expect(defaults).not.toBeNull()
    const refs = [defaults!.orchestrator, defaults!.implementer, ...defaults!.reviewers]
    expect(refs.every((ref) => ref.runner !== 'harness')).toBe(true)
  })

  it('defaultHarnessRoles prefers a named model over the CLI default for every seat', () => {
    // A Codex ChatGPT login refuses its own default (`auto`), so a lineup seated on it opened
    // with a red implementer and Start disabled. The catalog order is the CLI's own ranking.
    const options = [
      { runner: 'claude' as const, model: '', label: 'auto', family: 'anthropic' },
      { runner: 'claude' as const, model: 'opus[1m]', label: 'Opus', family: 'anthropic' },
      { runner: 'claude' as const, model: 'sonnet', label: 'Sonnet', family: 'anthropic' },
      { runner: 'codex' as const, model: '', label: 'auto', family: 'openai' },
      { runner: 'codex' as const, model: 'gpt-5.6-sol', label: 'GPT-5.6-Sol', family: 'openai' },
      { runner: 'codex' as const, model: 'gpt-5.6-luna', label: 'GPT-5.6-Luna', family: 'openai' },
    ]
    const defaults = defaultHarnessRoles(options)
    expect(defaults).toEqual({
      orchestrator: { runner: 'claude', model: 'sonnet' },
      implementer: { runner: 'codex', model: 'gpt-5.6-sol' },
      reviewers: [
        { runner: 'claude', model: 'opus[1m]' },
        { runner: 'codex', model: 'gpt-5.6-sol' },
      ],
    })
  })

  it('probeReadinessFor finds the claude default under the id the probe gives it', () => {
    const probe: HarnessProbeResponse = {
      profile: 'multi-optimized',
      ready: true,
      models: [
        { id: 'claude', family: 'claude', binding: 'claude · default model', roles: [], readiness: 'ready' },
        { id: 'codex/auto', family: 'codex', binding: 'codex · default model', roles: [], readiness: 'failed' },
        { id: 'harness/deepseek', family: 'deepseek', binding: 'council · deepseek', roles: [], readiness: 'ready' },
      ],
    }
    expect(probeReadinessFor(probe, { runner: 'claude', model: '' })).toBe('ready')
    expect(probeReadinessFor(probe, { runner: 'codex', model: '' })).toBe('failed')
    expect(probeReadinessFor(probe, { runner: 'harness', model: 'deepseek' })).toBe('ready')
    expect(probeReadinessFor(probe, { runner: 'claude', model: 'opus' })).toBeUndefined()
    expect(probeReadinessFor(undefined, { runner: 'claude', model: '' })).toBeUndefined()
  })

  it('defaultHarnessRoles still seats `auto` for a family with no named model', () => {
    const defaults = defaultHarnessRoles([
      { runner: 'claude' as const, model: 'sonnet', label: 'sonnet', family: 'anthropic' },
      { runner: 'codex' as const, model: '', label: 'auto', family: 'openai' },
    ])
    expect(defaults?.implementer).toEqual({ runner: 'codex', model: '' })
  })

  it('defaultHarnessRoles never seats OpenCode on the orchestrator or implementer', () => {
    // The defect this pins: with claude + opencode connected, the picker defaulted the
    // orchestrator to `opencode/claude-fable-5`, probed it GREEN, and enabled Start on a
    // lineup the server answers 409 for — OpenCode has no seam to hold an agent session to
    // stage-only. Reviewers are unaffected: they resolve to a structured gateway call.
    const options = [
      { runner: 'claude' as const, model: 'haiku', label: 'haiku', family: 'anthropic' },
      { runner: 'opencode' as const, model: 'opencode/claude-fable-5', label: 'fable', family: 'anthropic' },
      { runner: 'opencode' as const, model: 'opencode/gpt-5.6-luna', label: 'luna', family: 'openai' },
      { runner: 'codex' as const, model: 'gpt-5.6-luna', label: 'luna', family: 'openai' },
    ]
    const defaults = defaultHarnessRoles(options)
    expect(defaults).not.toBeNull()
    expect(defaults!.orchestrator.runner).not.toBe('opencode')
    expect(defaults!.implementer.runner).not.toBe('opencode')
  })

  it('sessionRoleOptions drops advisors and OpenCode, and keeps the agent backends', () => {
    const options = [
      { runner: 'claude' as const, model: 'haiku', label: 'haiku', family: 'anthropic' },
      { runner: 'codex' as const, model: 'gpt-5.6-luna', label: 'luna', family: 'openai' },
      { runner: 'opencode' as const, model: 'opencode/muse-spark-1.2-contributor-free', label: 'muse', family: 'opencode' },
      { runner: 'harness' as const, model: 'kimi', label: 'kimi', family: 'moonshot' },
    ]
    expect(sessionRoleOptions(options).map((o) => o.runner)).toEqual(['claude', 'codex'])
  })

  // one agent backend is enough for the sessions — OpenCode cannot hold
  // one, but it can review, and the server asks only the council for two families.
  it('a workspace of only claude + opencode seats Claude and an OpenCode reviewer', () => {
    expect(
      defaultHarnessRoles([
        { runner: 'claude' as const, model: 'haiku', label: 'haiku', family: 'anthropic' },
        { runner: 'opencode' as const, model: 'opencode/gpt-5.6-luna', label: 'luna', family: 'openai' },
      ]),
    ).toEqual({
      orchestrator: { runner: 'claude', model: 'haiku' },
      implementer: { runner: 'claude', model: 'haiku' },
      reviewers: [
        { runner: 'claude', model: 'haiku' },
        { runner: 'opencode', model: 'opencode/gpt-5.6-luna' },
      ],
    })
  })

  it('falls back to an advisor reviewer only when no runner can bring a second family', () => {
    const defaults = defaultHarnessRoles([
      { runner: 'claude' as const, model: 'sonnet', label: 'sonnet', family: 'anthropic' },
      { runner: 'claude' as const, model: 'opus', label: 'opus', family: 'anthropic' },
      { runner: 'harness' as const, model: 'kimi', label: 'kimi', family: 'moonshot' },
    ])
    expect(defaults?.reviewers).toEqual([
      { runner: 'claude', model: 'opus' },
      { runner: 'harness', model: 'kimi', family: 'moonshot' },
    ])
  })

  it('guard: a single family with nothing else to review still fields no lineup', () => {
    expect(
      defaultHarnessRoles([
        { runner: 'claude' as const, model: 'haiku', label: 'haiku', family: 'anthropic' },
        { runner: 'opencode' as const, model: 'opencode/claude-fable-5', label: 'fable', family: 'anthropic' },
      ]),
    ).toBeNull()
  })

  it('harnessRolesIssue explains a stale OpenCode session role instead of leaving it to the 409', () => {
    const issue = harnessRolesIssue({
      orchestrator: { runner: 'opencode', model: 'opencode/claude-fable-5' },
      implementer: { runner: 'codex', model: 'gpt-5.6-luna' },
      reviewers: [
        { runner: 'claude', model: 'haiku' },
        { runner: 'codex', model: 'gpt-5.6-luna' },
      ],
    })
    expect(issue).toMatch(/^Orchestrator: OpenCode runs as an agent session/)
    expect(issue).toContain('OpenCode can still review')
  })

  it('harnessRolesIssue passes an OpenCode REVIEWER — it resolves to a structured call', () => {
    expect(
      harnessRolesIssue({
        orchestrator: { runner: 'claude', model: 'haiku' },
        implementer: { runner: 'codex', model: 'gpt-5.6-luna' },
        reviewers: [
          { runner: 'claude', model: 'haiku' },
          { runner: 'codex', model: 'gpt-5.6-luna' },
          { runner: 'opencode', model: 'opencode/muse-spark-1.2-contributor-free' },
        ],
      }),
    ).toBeNull()
  })

  it('harnessWorkflowName recognizes exactly the two BUILT-IN harness workflows', () => {
    const catalog = [workflow('quick-task'), workflow('harness-fix-issue'), workflow('harness-implement-feature')]
    expect(harnessWorkflowName({ source: 'workflow', ref: 'harness-fix-issue' }, catalog)).toBe('harness-fix-issue')
    expect(harnessWorkflowName({ source: 'workflow', ref: 'harness-implement-feature' }, catalog)).toBe(
      'harness-implement-feature',
    )
    expect(harnessWorkflowName({ source: 'workflow', ref: 'quick-task' }, catalog)).toBeNull()
    expect(harnessWorkflowName({ source: 'skill', ref: 'harness-fix-issue' }, catalog)).toBeNull()
    // Review round 2: a repo's own workflow file under the name is an ordinary workflow — the server
    // keys the harness on `source: 'built-in'` and 400s a `harness` body on anything else.
    const shadowed = [workflow('quick-task'), { ...workflow('harness-fix-issue'), source: 'file' as const }]
    expect(harnessWorkflowName({ source: 'workflow', ref: 'harness-fix-issue' }, shadowed)).toBeNull()
    // Multi-model off: the catalog carries no entry under the name.
    expect(harnessWorkflowName({ source: 'workflow', ref: 'harness-fix-issue' }, [workflow('quick-task')])).toBeNull()
    // No catalog (its fetch failed): the name alone, and the server judges.
    expect(harnessWorkflowName({ source: 'workflow', ref: 'harness-fix-issue' }, undefined)).toBe('harness-fix-issue')
  })

  it('exposes the two multi-model modes with plain names', () => {
    expect(HARNESS_MODES.map((m) => m.id)).toEqual(['fix-issue', 'implement-feature'])
    expect(HARNESS_MODES.map((m) => m.workflow)).toEqual(['harness-fix-issue', 'harness-implement-feature'])
    expect(HARNESS_MODES.map((m) => m.label)).toEqual(['Fix an issue', 'Build a feature'])
  })

  it('withoutHarnessWorkflows hides the harness entries from the Task tab picker', () => {
    const list = [workflow('quick-task'), workflow('harness-fix-issue'), workflow('harness-implement-feature')]
    expect(withoutHarnessWorkflows(list).map((w) => w.name)).toEqual(['quick-task'])
  })

  it('harnessStartBlock passes a ready probe and reports a blocked one', () => {
    expect(harnessStartBlock({ profile: 'standard', ready: true, models: [] })).toBeNull()
    expect(
      harnessStartBlock({ profile: 'multi', ready: false, reason: 'not yet driven', models: [] }),
    ).toBe('not yet driven')
    expect(harnessStartBlock({ profile: 'multi', ready: false, models: [] })).toMatch(/not ready/)
    expect(harnessStartBlock(undefined)).toMatch(/not been verified/)
  })

  it('buildCreateRunBody sends the role lineup for harness workflows only', () => {
    const base = {
      task: 'Fix issue #642',
      model: '',
      runner: 'claude' as const,
      runnerCount: 1,
      variants: 1,
      images: [],
    }
    const roles = {
      orchestrator: { runner: 'claude' as const, model: 'sonnet' },
      implementer: { runner: 'codex' as const, model: '' },
      reviewers: [
        { runner: 'claude' as const, model: 'opus' },
        { runner: 'codex' as const, model: 'gpt-5.6-sol' },
      ],
    }
    const harness = buildCreateRunBody({
      ...base,
      source: { source: 'workflow', ref: 'harness-fix-issue' },
      harnessRoles: roles,
    })
    expect(harness.workflow).toBe('harness-fix-issue')
    expect(harness.harness).toEqual({ skillProfile: 'generic', roles })
    const openMercato = buildCreateRunBody({
      ...base,
      source: { source: 'workflow', ref: 'harness-fix-issue' },
      harnessSkillProfile: 'open-mercato',
      harnessRoles: roles,
    })
    expect(openMercato.harness).toEqual({ skillProfile: 'open-mercato', roles })
    const plain = buildCreateRunBody({
      ...base,
      source: { source: 'workflow', ref: 'quick-task' },
      harnessRoles: roles,
    })
    expect(plain.harness).toBeUndefined()
    const skillRun = buildCreateRunBody({
      ...base,
      source: { source: 'skill', ref: 'om-fix' },
      harnessRoles: roles,
    })
    expect(skillRun.harness).toBeUndefined()
  })
})

describe('harness role selection (role-based multi-model, 2026-07-24)', () => {
  const ref = (runner: 'claude' | 'codex' | 'opencode', model: string) => ({ runner, model })

  it('derives the provider family from the runner and model', () => {
    expect(modelFamilyOf(ref('claude', 'sonnet'))).toBe('anthropic')
    expect(modelFamilyOf(ref('codex', 'gpt-5.6-sol'))).toBe('openai')
    expect(modelFamilyOf(ref('opencode', 'deepseek/deepseek-v4'))).toBe('deepseek')
    expect(modelFamilyOf(ref('opencode', 'anthropic/claude-sonnet-5'))).toBe('anthropic')
    expect(modelFamilyOf(ref('opencode', ''))).toBe('opencode')
  })

  // Mirrors model-family.test.ts.
  it('reads gateway-nested vendors and normalises vendor slugs like the server', () => {
    expect(modelFamilyOf(ref('opencode', 'openrouter/anthropic/claude-sonnet-5'))).toBe('anthropic')
    expect(modelFamilyOf(ref('opencode', 'openrouter/acme/new-model'))).toBe('acme')
    expect(modelFamilyOf(ref('opencode', 'moonshotai/kimi-k2'))).toBe('moonshot')
    expect(modelFamilyOf(ref('opencode', 'moonshotai/brand-new'))).toBe('moonshot')
    expect(modelFamilyOf(ref('opencode', 'opencode/brand-new-thing'))).toBe('opencode')
  })

  it('validates a sound role selection', () => {
    expect(
      harnessRolesIssue({
        orchestrator: ref('claude', 'sonnet'),
        implementer: ref('codex', ''),
        reviewers: [ref('claude', 'opus'), ref('codex', 'gpt-5.6-sol')],
      }),
    ).toBeNull()
  })

  it('requires 2–5 reviewers', () => {
    const roles = {
      orchestrator: ref('claude', 'sonnet'),
      implementer: ref('claude', 'opus'),
      reviewers: [ref('claude', 'opus')],
    }
    expect(harnessRolesIssue(roles)).toMatch(/at least 2 reviewers/i)
    expect(
      harnessRolesIssue({
        ...roles,
        reviewers: [
          ref('claude', 'opus'),
          ref('claude', 'sonnet'),
          ref('claude', 'haiku'),
          ref('codex', ''),
          ref('opencode', 'openai/gpt-5.1'),
          ref('opencode', 'deepseek/deepseek-v4'),
        ],
      }),
    ).toMatch(/at most 5/i)
  })

  it('rejects duplicate reviewers', () => {
    expect(
      harnessRolesIssue({
        orchestrator: ref('claude', 'sonnet'),
        implementer: ref('codex', ''),
        reviewers: [ref('claude', 'opus'), ref('claude', 'opus')],
      }),
    ).toMatch(/unique/i)
  })

  it('rejects a single-family council — the tab is strictly multi-model', () => {
    expect(
      harnessRolesIssue({
        orchestrator: ref('claude', 'sonnet'),
        implementer: ref('claude', 'opus'),
        reviewers: [ref('claude', 'opus'), ref('claude', 'haiku')],
      }),
    ).toMatch(/different model famil/i)
  })

  it('builds default roles from the available catalog, spanning two families', () => {
    const options = [
      { runner: 'claude' as const, model: 'sonnet', label: 'sonnet', family: 'anthropic' },
      { runner: 'claude' as const, model: 'opus', label: 'opus', family: 'anthropic' },
      { runner: 'codex' as const, model: '', label: 'auto', family: 'openai' },
    ]
    const roles = defaultHarnessRoles(options)
    expect(roles).not.toBeNull()
    expect(roles?.orchestrator.runner).toBe('claude')
    expect(harnessRolesIssue(roles!)).toBeNull()
  })

  it('returns null defaults when fewer than two families exist — the modal case', () => {
    expect(
      defaultHarnessRoles([
        { runner: 'claude' as const, model: 'sonnet', label: 'sonnet', family: 'anthropic' },
        { runner: 'claude' as const, model: 'opus', label: 'opus', family: 'anthropic' },
      ]),
    ).toBeNull()
  })

  it('buildCreateRunBody carries roles for the multi tab', () => {
    const roles = {
      orchestrator: ref('claude', 'sonnet'),
      implementer: ref('codex', ''),
      reviewers: [ref('claude', 'opus'), ref('codex', 'gpt-5.6-sol')],
    }
    const body = buildCreateRunBody({
      task: 'Build the CSV export module',
      source: { source: 'workflow', ref: 'harness-implement-feature' },
      model: '',
      runner: 'claude',
      variants: 1,
      images: [],
      harnessRoles: roles,
    })
    expect(body.harness).toEqual({ skillProfile: 'generic', roles })
  })
})

describe('harness picker grouping and presets (2026-07-24)', () => {
  const opts = [
    { runner: 'opencode' as const, model: 'deepseek/deepseek-v4', label: 'deepseek-v4', family: 'deepseek' },
    { runner: 'claude' as const, model: 'sonnet', label: 'sonnet', family: 'anthropic' },
    { runner: 'codex' as const, model: '', label: 'auto', family: 'openai' },
    { runner: 'opencode' as const, model: 'anthropic/claude-sonnet-5', label: 'claude-sonnet-5', family: 'anthropic' },
  ]

  it('groups options by provider family, anthropic and openai first', () => {
    const groups = groupHarnessOptions(opts)
    expect(groups.map((g) => g.family)).toEqual(['anthropic', 'openai', 'deepseek'])
    expect(groups[0]?.options.map((o) => o.label)).toEqual(['sonnet', 'claude-sonnet-5'])
  })

  it('ranks model and provider matches ahead of description-only matches while searching', () => {
    const searchable = [
      { runner: 'claude' as const, model: 'sonnet', label: 'Sonnet', family: 'anthropic', desc: 'Compares results with DeepSeek' },
      ...opts,
    ]
    const groups = groupHarnessOptions(searchable, '  DEEPSEEK  ')
    expect(groups.map((group) => group.family)).toEqual(['deepseek', 'anthropic'])
    expect(groups[0]?.options[0]?.model).toBe('deepseek/deepseek-v4')
    expect(groups[1]?.options.map((option) => option.desc)).toEqual(['Compares results with DeepSeek'])
  })

  it('requires every query word and supports model ids, runners and descriptions', () => {
    expect(groupHarnessOptions(opts, 'deepseek v4').flatMap((group) => group.options).map((option) => option.model))
      .toEqual(['deepseek/deepseek-v4'])
    expect(groupHarnessOptions(opts, 'opencode sonnet').flatMap((group) => group.options).map((option) => option.model))
      .toEqual(['anthropic/claude-sonnet-5'])
    expect(groupHarnessOptions(opts, 'deepseek api').flatMap((group) => group.options).map((option) => option.model))
      .toEqual(['deepseek/deepseek-v4'])
    expect(groupHarnessOptions(opts, 'deepseek unavailable')).toEqual([])
  })

  it('normalizes presets from loose ui-state data and caps them', () => {
    const roles = {
      orchestrator: { runner: 'claude', model: 'sonnet' },
      implementer: { runner: 'codex', model: '' },
      reviewers: [
        { runner: 'claude', model: 'opus' },
        { runner: 'codex', model: '' },
      ],
    }
    const good = { id: 'p1', name: 'Council of two', roles }
    expect(normalizeHarnessPresets([good])).toEqual([good])
    expect(normalizeHarnessPresets(undefined)).toEqual([])
    expect(normalizeHarnessPresets([{ id: 'x', name: 'bad', roles: { nope: true } }, good])).toEqual([good])
    const many = Array.from({ length: HARNESS_PRESETS_MAX + 4 }, (_, i) => ({ ...good, id: `p${i}`, name: `P${i}` }))
    expect(normalizeHarnessPresets(many)).toHaveLength(HARNESS_PRESETS_MAX)
  })

  /**
   * Review finding (2026-07-27): `isModelRefShape` accepted only the three
   * runner ids, so a preset whose council contained a configured advisor failed
   * the whole shape check and vanished on the very next refetch — silently,
   * because the write path swallows errors. The draft store already accepted
   * all four runners, so the lineup survived where the preset did not.
   */
  it('keeps presets whose reviewers are configured advisors', () => {
    const withAdvisor = {
      id: 'p2',
      name: 'Cheap council',
      roles: {
        orchestrator: { runner: 'claude', model: 'sonnet' },
        implementer: { runner: 'codex', model: '' },
        reviewers: [
          { runner: 'harness', model: 'deepseek-api', family: 'deepseek' },
          { runner: 'claude', model: 'opus' },
        ],
      },
    }

    const [kept] = normalizeHarnessPresets([withAdvisor])

    expect(kept).toEqual(withAdvisor)
    expect(kept?.roles.reviewers[0]).toHaveProperty('family', 'deepseek')
  })

  it('still rejects an advisor ref with no provider family', () => {
    const noFamily = {
      id: 'p3',
      name: 'Broken',
      roles: {
        orchestrator: { runner: 'claude', model: 'sonnet' },
        implementer: { runner: 'codex', model: '' },
        reviewers: [
          { runner: 'harness', model: 'deepseek-api' },
          { runner: 'claude', model: 'opus' },
        ],
      },
    }

    expect(normalizeHarnessPresets([noFamily])).toEqual([])
  })

  it('rolesEqual compares selections structurally', () => {
    const a = {
      orchestrator: { runner: 'claude' as const, model: 'sonnet' },
      implementer: { runner: 'codex' as const, model: '' },
      reviewers: [
        { runner: 'claude' as const, model: 'opus' },
        { runner: 'codex' as const, model: '' },
      ],
    }
    expect(rolesEqual(a, { ...a })).toBe(true)
    expect(rolesEqual(a, { ...a, reviewers: [...a.reviewers].reverse() })).toBe(false)
    expect(rolesEqual(a, { ...a, orchestrator: { runner: 'claude', model: 'opus' } })).toBe(false)
  })
})

describe('harness reasoning effort (2026-07-24)', () => {
  const base = {
    orchestrator: { runner: 'claude' as const, model: 'sonnet' },
    implementer: { runner: 'codex' as const, model: '' },
    reviewers: [
      { runner: 'claude' as const, model: 'opus' },
      { runner: 'codex' as const, model: '' },
    ],
  }

  it('rolesEqual distinguishes effort — a preset restores the whole dial', () => {
    const withEffort = { ...base, implementer: { ...base.implementer, effort: 'max' as const } }
    expect(rolesEqual(base, withEffort)).toBe(false)
    expect(rolesEqual(withEffort, { ...withEffort })).toBe(true)
  })

  it('uniqueness ignores effort — the same model twice is still a duplicate reviewer', () => {
    expect(
      harnessRolesIssue({
        ...base,
        reviewers: [
          { runner: 'claude', model: 'opus', effort: 'low' },
          { runner: 'claude', model: 'opus', effort: 'max' },
        ],
      }),
    ).toMatch(/unique/i)
  })

  it('preset normalization keeps a valid effort and strips an invalid one', () => {
    const presets = normalizeHarnessPresets([
      {
        id: 'p1',
        name: 'Dialed',
        roles: {
          ...base,
          implementer: { runner: 'codex', model: '', effort: 'max' },
          orchestrator: { runner: 'claude', model: 'sonnet', effort: 'turbo' },
        },
      },
    ])
    expect(presets[0]?.roles.implementer.effort).toBe('max')
    expect(presets[0]?.roles.orchestrator.effort).toBeUndefined()
  })
})

describe('preset cap + overflow (2026-07-24, "what if 100 presets?")', () => {
  const roles = {
    orchestrator: { runner: 'claude' as const, model: 'sonnet' },
    implementer: { runner: 'codex' as const, model: '' },
    reviewers: [
      { runner: 'claude' as const, model: 'opus' },
      { runner: 'codex' as const, model: '' },
    ],
  }
  const preset = (i: number) => ({ id: `p${i}`, name: `P${i}`, roles })
  const many = (n: number) => Array.from({ length: n }, (_, i) => preset(i))

  it('caps at 12 with an explicit refusal — never silent eviction', () => {
    expect(HARNESS_PRESETS_MAX).toBe(12)
    expect(canSaveHarnessPreset(many(11), 'fresh').ok).toBe(true)
    const full = canSaveHarnessPreset(many(12), 'fresh')
    expect(full.ok).toBe(false)
    expect(full.ok === false && full.reason).toMatch(/12 presets/i)
  })

  it('replacing an existing name is allowed even at the cap', () => {
    expect(canSaveHarnessPreset(many(12), 'P3').ok).toBe(true)
  })

  it('normalization tolerates a hoard (e.g. a hand-edited 100) by keeping the first 12', () => {
    expect(normalizeHarnessPresets(many(100))).toHaveLength(12)
  })

  it('splits presets into 3 visible chips and an overflow', () => {
    const { visible, overflow } = visibleHarnessPresets(many(7), null)
    expect(visible.map((p) => p.name)).toEqual(['P0', 'P1', 'P2'])
    expect(overflow).toHaveLength(4)
  })

  it('keeps the ACTIVE preset visible even when it lives in the overflow', () => {
    const presets = many(7)
    const activeRoles = { ...roles, implementer: { runner: 'codex' as const, model: '', effort: 'max' as const } }
    presets[5] = { ...presets[5]!, roles: activeRoles }
    const { visible, overflow } = visibleHarnessPresets(presets, activeRoles)
    expect(visible.map((p) => p.name)).toEqual(['P0', 'P1', 'P2', 'P5'])
    expect(overflow.map((p) => p.name)).not.toContain('P5')
  })

  it('shows everything inline when at or under the visible budget', () => {
    const { visible, overflow } = visibleHarnessPresets(many(3), null)
    expect(visible).toHaveLength(3)
    expect(overflow).toHaveLength(0)
  })
})

describe('freeTierReviewerWarning', () => {
  const roles = (reviewers: Array<{ runner: string; model: string }>) =>
    ({
      orchestrator: { runner: 'claude', model: 'sonnet' },
      implementer: { runner: 'codex', model: 'gpt-5.6-sol' },
      reviewers,
    }) as Parameters<typeof freeTierReviewerWarning>[0]

  it('warns when a free-tier model is bound to a reviewer slot', () => {
    const warning = freeTierReviewerWarning(
      roles([
        { runner: 'claude', model: 'opus' },
        { runner: 'opencode', model: 'opencode/mimo-v2.5-free' },
      ]),
    )
    expect(warning).toContain('mimo-v2.5-free')
    expect(warning).toMatch(/free-tier/)
  })

  it('says nothing when every reviewer is a paid tier', () => {
    expect(
      freeTierReviewerWarning(
        roles([
          { runner: 'claude', model: 'opus' },
          { runner: 'opencode', model: 'opencode/glm-5.2' },
        ]),
      ),
    ).toBeNull()
  })

  it('ignores a free-tier model outside the reviewer slots', () => {
    const r = roles([{ runner: 'claude', model: 'opus' }])
    r!.implementer = { runner: 'opencode', model: 'opencode/mimo-v2.5-free' }
    expect(freeTierReviewerWarning(r)).toBeNull()
  })

  it('names each distinct free model once', () => {
    const warning = freeTierReviewerWarning(
      roles([
        { runner: 'opencode', model: 'opencode/mimo-v2.5-free' },
        { runner: 'opencode', model: 'opencode/mimo-v2.5-free' },
        { runner: 'opencode', model: 'opencode/deepseek-v4-flash-free' },
      ]),
    )
    expect(warning!.match(/mimo-v2\.5-free/g)).toHaveLength(1)
    expect(warning).toContain('deepseek-v4-flash-free')
    expect(warning).toContain('are free-tier models')
  })

  it('handles no lineup at all', () => {
    expect(freeTierReviewerWarning(null)).toBeNull()
  })
})

describe('buildAutomationTask', () => {
  it('uses the New task serializer while dropping one-shot transport fields', () => {
    expect(buildAutomationTask({
      task: 'Review {{github.url}}',
      source: { source: 'skill', ref: 'om-code-review' },
      model: 'opus',
      runner: 'claude',
      defaultRunner: 'claude',
      variants: 2,
      images: [{ mediaType: 'image/png', data: 'ignored' }],
      autonomous: true,
      todoId: 'ignored',
    })).toEqual({
      prompt: 'Review {{github.url}}',
      steps: [{ id: 'task', name: 'om-code-review', skill: 'om-code-review', prompt: '{{task}}' }],
      model: 'opus',
      variants: 2,
      autonomous: true,
    })
  })
})

describe('trunk-based projects (spec 2026-10-20-trunk-based-projects)', () => {
  const base = { task: 'x', source: null, model: '', runner: 'claude' as const, defaultRunner: 'claude' as const, images: [] }
  const wire = (opts: Partial<Parameters<typeof buildCreateRunBody>[0]>) =>
    JSON.parse(JSON.stringify(buildCreateRunBody({ ...base, variants: 1, ...opts })))

  it('sends an Ask task as readOnly, with no worktree or branch keys', () => {
    expect(wire({ readOnly: true, worktree: false, newBranch: true })).toEqual({ task: 'x', workflow: 'quick-task', readOnly: true })
    // Variants and dispatch always isolate, so they win over Ask.
    expect(wire({ readOnly: true, variants: 2 })).not.toHaveProperty('readOnly')
    expect(wire({ readOnly: true, dispatch: {} })).not.toHaveProperty('readOnly')
  })

  it('asks for a worktree explicitly only against an in-place project default', () => {
    expect(wire({ worktree: true, inPlaceByDefault: true })).toMatchObject({ worktree: true })
    expect(wire({ worktree: false, inPlaceByDefault: true })).toMatchObject({ worktree: false })
    expect(wire({ worktree: true })).not.toHaveProperty('worktree')
  })

  it("preselects the project's default or Ask skill, only when it exists", () => {
    const skills = [{ name: 'ingest' }, { name: 'ask' }] as Skill[]
    const config = { defaultSkill: 'ingest', askSkill: 'ask' }
    expect(projectDefaultSource(config, false, skills)).toEqual({ source: 'skill', ref: 'ingest' })
    expect(projectDefaultSource(config, true, skills)).toEqual({ source: 'skill', ref: 'ask' })
    expect(projectDefaultSource({ defaultSkill: 'gone' }, false, skills)).toBeNull()
    expect(projectDefaultSource(undefined, false, skills)).toBeNull()
  })

  it('keeps the configured skill when the catalog failed to load, instead of dropping to quick-task', () => {
    const config = { defaultSkill: 'ingest', askSkill: 'ask' }
    expect(projectDefaultSource(config, false, null)).toEqual({ source: 'skill', ref: 'ingest' })
    expect(projectDefaultSource(config, true, null)).toEqual({ source: 'skill', ref: 'ask' })
    expect(projectDefaultSource(undefined, false, null)).toBeNull()
  })

  it('reads a trailing question mark as a question', () => {
    expect(looksLikeQuestion("what's open with Daniel? ")).toBe(true)
    expect(looksLikeQuestion('1on1 with Bjorn — I owe him the deck by Friday')).toBe(false)
  })
})

describe('buildCreateRunBody — task tags (spec 2026-11-23-task-tags § 7.2)', () => {
  const base = { task: 't', source: null, model: '', runner: 'claude' as const, defaultRunner: 'claude' as const, images: [], variants: 1 }
  it('sends tag ids as refs, and nothing when there are none', () => {
    expect(buildCreateRunBody({ ...base, tagIds: ['tt-aaaaaaaa01'] }).tags).toEqual([{ id: 'tt-aaaaaaaa01' }])
    expect(JSON.parse(JSON.stringify(buildCreateRunBody({ ...base, tagIds: [] })))).not.toHaveProperty('tags')
  })
})
