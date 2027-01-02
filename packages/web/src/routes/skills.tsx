import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeftIcon, ListChevronsUpDownIcon, RefreshCwIcon, SparklesIcon, TriangleAlertIcon } from 'lucide-react'
import { useCallback, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'

import { Link, useActiveProjectId } from '@/lib/project-router'

import { putUiState } from '@/api/client'
import {
  queryKeys,
  useImportableSkills,
  useRefreshSkillCatalog,
  useRefreshSkillRepo,
  useSkillRepos,
  useSkills,
  useSkillsUpdate,
  useUiState,
  useWorkflows,
} from '@/api/queries'
import type { Skill, SkillRepo, UiState } from '@open-mercato/cezar-api-client'
import { CenteredState } from '@/components/centered-state'
import { SkillDetailBody, SkillSourceTag, SkillVersionLine } from '@/components/skill-detail'
import type { SkillActivation } from '@/components/skill-detail'
import { SkillEmptyHint } from '@/components/skill-empty-hint'
import { SkillRepoStatus } from '@/components/skill-repo-status'
import { SkillsUpdateCard } from '@/components/skills-update-card'
import { Button } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/components/ui/toaster'
import { LoadingState, RowsSkeleton } from '@/components/loading-state'
import { filterSkills, groupSkillsByRepo, isProjectSkill, orderSkills, skillUsedBy } from '@/lib/skills'
import { cn } from '@/lib/utils'

type SkillCatalogItem = Skill & { enabled: boolean }

function effectiveImported(uiState: UiState | undefined, allNames: readonly string[]): string[] {
  const value = uiState?.importedSkills
  return Array.isArray(value)
    ? value.filter((name): name is string => typeof name === 'string' && !!name)
    : [...allNames]
}

/** Why a source has no off switch. */
const ALWAYS_ON_REASON: Record<Exclude<Skill['source'], 'team'>, string> = {
  ai: 'Always on: its file is in this project.',
  cezar: 'Always on: its file is in this project.',
  agents: 'Always on: its file is in this project.',
  global: 'Always on: it is installed in your home folder.',
  builtin: 'Always on: it is built into Cezar.',
  bundled: 'Included while multi-model workflows are enabled.',
}

/** Every row gets a switch; one that cannot be changed carries the reason. */
function skillActivation(
  skill: SkillCatalogItem,
  importableNames: ReadonlySet<string>,
  pending: boolean,
  onToggle: (name: string) => void,
  importableStatus: 'pending' | 'error' | 'success',
): SkillActivation {
  const locked = (reason: string, ariaLabel: string): SkillActivation => ({
    ariaLabel,
    checked: skill.enabled,
    disabled: true,
    reason,
    onCheckedChange: () => {},
  })
  const action = `${skill.enabled ? 'Disable' : 'Enable'} ${skill.name}`

  if (skill.source === 'team') {
    // The server keeps a skill the project extends, whatever the selection says.
    if (skill.extension) return locked('Always on: this project extends it.', `${skill.name} is always enabled`)
    if (pending || importableStatus === 'pending') return locked('Loading your skill choices…', action)
    if (importableStatus === 'error' || !importableNames.has(skill.name)) {
      return locked('Cannot be changed until the skills catalog loads.', action)
    }
    return { ariaLabel: action, checked: skill.enabled, disabled: false, onCheckedChange: () => onToggle(skill.name) }
  }
  return locked(ALWAYS_ON_REASON[skill.source], `${skill.name} is always enabled`)
}

/**
 * `/skills` — the skills catalog and selected skill preview. Open Mercato activation stays inline
 * in the catalog; bookmarklets live in the skill preview that launches them.
 *
 * The standing feedback items stay built in:
 *  - #377 project-first and bold: the list renders through `orderSkills`/`filterSkills`, the
 *    same pure module every picker uses;
 *  - #384 stable scroll/selection: selection lives in the URL (`?skill=<name>`), the rows are
 *    keyed React elements inside one persistent scroll container — a refresh re-renders rows
 *    in place instead of rebuilding the pane, so neither the selection nor the scroll
 *    position can be lost (the legacy innerHTML rebuild lost both).
 */

export function SkillsRoute() {
  return (
    <div data-route="skills" className="flex min-h-full flex-col">
      {/* Desktop header — below `md` the shell's top bar already says "Skills". */}
      <header className="sticky top-0 z-10 hidden h-14 shrink-0 items-center gap-3 border-b border-border bg-background px-5 md:flex">
        <h1 className="text-base font-semibold">Skills</h1>
        <p className="text-ui text-muted-foreground">Markdown playbooks agents can follow.</p>
      </header>
      <SkillsCatalog />
    </div>
  )
}

function SkillsCatalog() {
  const projectId = useActiveProjectId() ?? ''
  const updateQuery = useSkillsUpdate(projectId, Boolean(projectId))
  const skillsQuery = useSkills()
  const workflowsQuery = useWorkflows()
  const importableQuery = useImportableSkills()
  const [searchParams] = useSearchParams()
  const [query, setQuery] = useState('')
  const [repoFilter, setRepoFilter] = useState<string | null>(null)
  // Session-only on purpose (#895): a view toggle is not worth a persisted setting.
  const [detailed, setDetailed] = useState(false)
  const queryClient = useQueryClient()
  const uiState = useUiState()
  const importable = importableQuery.data ?? []
  const importableNames = useMemo(() => new Set(importable.map((skill) => skill.name)), [importable])
  // Default-catalog skills are picked by `importedSkills`; added-repository skills are on unless
  // `disabledSkills` names them.
  const defaultNames = useMemo(() => importable.filter((skill) => !skill.added).map((skill) => skill.name), [importable])
  const addedNames = useMemo(() => new Set(importable.filter((skill) => skill.added).map((skill) => skill.name)), [importable])
  const enabledImportable = useMemo(() => {
    const imported = new Set(effectiveImported(uiState.data, defaultNames))
    const disabled = new Set(uiState.data?.disabledSkills)
    return new Set([...importableNames].filter((name) => (addedNames.has(name) ? !disabled.has(name) : imported.has(name))))
  }, [uiState.data, importableNames, defaultNames, addedNames])
  const writeChain = useRef<Promise<void>>(Promise.resolve())
  const latestWrite = useRef(0)
  const toggleSkill = useCallback((name: string) => {
    const key = queryKeys.uiState
    const skillsKey = queryKeys.skills
    const current = queryClient.getQueryData<UiState>(key)
    const flip = (names: readonly string[]) =>
      names.includes(name) ? names.filter((entry) => entry !== name) : [...names, name]
    const patch = addedNames.has(name)
      ? { disabledSkills: flip(current?.disabledSkills ?? []) }
      : { importedSkills: flip(effectiveImported(current, defaultNames)) }

    queryClient.setQueryData(key, { ...current, ...patch })
    const sequence = ++latestWrite.current
    writeChain.current = writeChain.current.then(async () => {
      try {
        const merged = await putUiState(patch, projectId)
        if (sequence !== latestWrite.current) return
        queryClient.setQueryData(key, merged)
        void queryClient.invalidateQueries({ queryKey: skillsKey })
      } catch (error: unknown) {
        if (sequence !== latestWrite.current) return
        toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
        void queryClient.invalidateQueries({ queryKey: key })
      }
    })
  }, [addedNames, defaultNames, projectId, queryClient])

  const skillRepos = useSkillRepos().data ?? []
  const refreshRepo = useRefreshSkillRepo()
  const refreshOne = (entry: SkillRepo) => refreshRepo.mutate({ repo: entry.repo, ref: entry.ref }, {
    onSuccess: (next) => {
      if (next.error) toast(`Could not refresh ${next.repo}. ${next.error}`, { tone: 'danger' })
      else if (next.commit === entry.commit) toast(`${next.repo} is already up to date.`)
      else toast(`${next.repo} updated to ${next.commit?.slice(0, 7)}.`)
    },
    onError: (error) => toast(error.message, { tone: 'danger' }),
  })
  const refresh = useRefreshSkillCatalog()
  const refreshTeamSkills = () => refresh.mutate(undefined, {
    onSuccess: () => toast('Team skills refreshed.'),
    onError: (error) => toast(error.message, { tone: 'danger' }),
  })

  if (skillsQuery.isError) {
    return (
      <CenteredState
        icon={<TriangleAlertIcon />}
        tone="danger"
        heading="h2"
        title="Could not load skills"
        subtitle={skillsQuery.error.message}
      />
    )
  }

  const skills = orderSkills(skillsQuery.data ?? [])
  const missingShared = skills.filter((skill) => skill.missingShared).map((skill) => skill.name)
  // A built-in or command that took over the name of a team skill turned off must not hide its switch.
  const active = skills.filter(
    (skill) => !(importableNames.has(skill.name) && (skill.source === 'builtin' || skill.kind === 'command')),
  )
  const activeNames = new Set(active.map((skill) => skill.name))
  const catalog = orderSkills<SkillCatalogItem>([
    ...active.map((skill) => ({
      ...skill,
      enabled: skill.source === 'team' && !skill.extension && importableNames.has(skill.name) ? enabledImportable.has(skill.name) : true,
    })),
    ...importable
      .filter((skill) => !activeNames.has(skill.name))
      .map((skill) => ({ ...skill, enabled: enabledImportable.has(skill.name) })),
  ].sort((a, b) => a.name.localeCompare(b.name)))
  const param = searchParams.get('skill')
  const selected = catalog.find((skill) => skill.name === param) ?? (param === null ? catalog.find((skill) => skill.enabled) : null) ?? null
  const selection = selected?.name ?? null
  const selectedActivation = selected
    ? skillActivation(selected, importableNames, uiState.data === undefined, toggleSkill, importableQuery.status)
    : undefined
  const repoGroups = groupSkillsByRepo(catalog)
  const groupKeys = repoGroups.map((group) => group.key)
  // A stale filter (repo removed, refresh) falls back to everything instead of an empty list.
  const activeRepo = repoFilter !== null && groupKeys.includes(repoFilter) ? repoFilter : null
  const shownGroups = groupSkillsByRepo(
    filterSkills(
      activeRepo === null ? catalog : catalog.filter((skill) => (skill.team?.repo ?? '') === activeRepo),
      query,
    ),
  )
  const shown = shownGroups.flatMap((group) => group.skills)
  // A repository with no skill to list (never cloned, or empty) still shows its state and Refresh.
  const emptyRepos =
    skillsQuery.isPending || query.trim() || activeRepo !== null
      ? []
      : [...new Set(skillRepos.map((entry) => entry.repo))].filter((repo) => !groupKeys.includes(repo))
  const repoHeader = (key: string, label: string) => (
    <>
      <h3 className="px-2.5 pt-2 pb-1 eyebrow text-soft-foreground">{label}</h3>
      {skillRepos.filter((entry) => entry.repo === key).map((entry, _, all) => (
        <SkillRepoStatus
          key={entry.ref}
          entry={entry}
          showRef={all.length > 1}
          refreshing={refreshRepo.isPending && refreshRepo.variables.repo === entry.repo && refreshRepo.variables.ref === entry.ref}
          disabled={refreshRepo.isPending || refresh.isPending}
          onRefresh={() => refreshOne(entry)}
        />
      ))}
    </>
  )

  return (
    <div data-slot="skills-section" className="flex min-h-full flex-1 items-stretch">
      {/* List pane. Below md it IS the page until a selection is in the URL — the GitHub
          tab's two-surfaces-one-URL rule. */}
      <section
        data-slot="skills-list"
        className={cn(
          'w-full flex-col border-border md:flex md:shrink-0 md:border-r',
          detailed ? 'md:w-[32rem]' : 'md:w-96',
          // Pin the pane below the sticky h-14 header so the ROWS scroll inside it (the #384
          // stable-scroll surface) — `var(--spacing)*14` tracks the density token.
          'md:sticky md:top-14 md:max-h-[calc(100dvh-(var(--spacing)*14))]',
          param === null || !selected ? 'flex' : 'hidden md:flex',
        )}
      >
        <div className="flex shrink-0 items-center gap-2 p-3 pb-2">
          <Input
            data-slot="skills-filter"
            placeholder="Filter skills…"
            aria-label="Filter skills"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-8 text-ui"
          />
          {/* Both buttons share the field's 32px height; their explanations are the one Tooltip,
              not a native title. */}
          <IconTooltip label={detailed ? 'Show short descriptions' : 'Show full descriptions'}>
            <button
              type="button"
              data-slot="skills-detailed"
              aria-pressed={detailed}
              onClick={() => setDetailed((value) => !value)}
              className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-label font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none aria-pressed:bg-muted aria-pressed:text-foreground"
            >
              <ListChevronsUpDownIcon aria-hidden="true" className="size-3" />
              Details
            </button>
          </IconTooltip>
          <IconTooltip label="Fetch every skill repository">
            <button
              type="button"
              data-slot="skills-refresh"
              disabled={refresh.isPending}
              onClick={refreshTeamSkills}
              className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-label font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-55"
            >
              <RefreshCwIcon
                aria-hidden="true"
                className={cn('size-3', refresh.isPending && 'motion-safe:animate-spin')}
              />
              Refresh
            </button>
          </IconTooltip>
        </div>
        {missingShared.length ? (
          <div
            data-slot="skills-missing-shared"
            role="status"
            className="mx-3 mb-2 flex shrink-0 flex-col gap-2 rounded-md border border-warning/40 bg-warning/10 p-2.5 text-meta"
          >
            <span className="flex items-start gap-1.5">
              <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
              <span>
                Only this repository's extension is here for {missingShared.join(', ')} — the shared skill is not
                installed, so a task cannot run it.
              </span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-action="skills-install-shared"
              className="self-start"
              disabled={refresh.isPending}
                onClick={refreshTeamSkills}
            >
              Install skills
            </Button>
          </div>
        ) : null}
        {repoGroups.length > 1 ? (
          <div className="shrink-0 px-3 pb-2">
            {/* The cockpit select (native `<select>` is retired): same name, same `__all__` sentinel. */}
            <Select
              value={activeRepo ?? '__all__'}
              onValueChange={(next) => setRepoFilter(next === '__all__' ? null : next)}
            >
              <SelectTrigger data-slot="skills-repo-filter" aria-label="Filter by repository" size="sm" className="w-full text-ui">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">All repositories</SelectItem>
                {repoGroups.map((group) => (
                  <SelectItem key={group.key} value={group.key}>
                    {group.label} ({group.skills.length})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
        {projectId ? (
          <div className="shrink-0 px-3 pb-2">
            <SkillsUpdateCard projectId={projectId} state={updateQuery.data} loadError={updateQuery.error} />
          </div>
        ) : null}
        {importableQuery.isError ? (
          <div
            data-slot="skills-importable-error"
            role="alert"
            className="mx-3 mb-2 flex shrink-0 items-center justify-between gap-3 rounded-md border border-danger/20 bg-danger/10 px-3 py-2 text-xs text-danger"
          >
            <p className="min-w-0">
              Could not load the skills catalog. Team skills may be missing until it loads.{' '}
              {importableQuery.error.message}
            </p>
            <Button
              type="button"
              data-action="skills-importable-retry"
              variant="ghost"
              size="sm"
              disabled={importableQuery.isFetching}
              onClick={() => void importableQuery.refetch()}
            >
              Retry
            </Button>
          </div>
        ) : null}

        <ul data-slot="skill-rows" className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-2">
          {skillsQuery.isPending ? (
            <LoadingState as="li" label="Loading skills…" className="list-none"><RowsSkeleton rows={5} /></LoadingState>
          ) : shown.length > 0 ? (
            shownGroups.map((group) => (
              <li key={group.key} data-slot="skill-group" data-group={group.key || 'local'} className="list-none">
                {repoGroups.length > 1 || group.key ? repoHeader(group.key, group.label) : null}
                <ul className="space-y-1">
                  {group.skills.map((skill) => (
                    <SkillRow
                      key={skill.name}
                      skill={skill}
                      active={selection === skill.name}
                      detailed={detailed}
                      activation={skillActivation(
                        skill,
                        importableNames,
                        uiState.data === undefined,
                        toggleSkill,
                        importableQuery.status,
                      )}
                    />
                  ))}
                </ul>
              </li>
            ))
          ) : (
            <li className="px-2.5 py-2 text-label leading-relaxed text-muted-foreground">
              {catalog.length > 0 ? '(no skills match)' : <SkillEmptyHint />}
            </li>
          )}
          {emptyRepos.map((repo) => (
            <li key={repo} data-slot="skill-group" data-group={repo} className="list-none">
              {repoHeader(repo, repo)}
            </li>
          ))}
        </ul>
      </section>

      {/* A selected skill is previewed beside the catalog, or replaces it on mobile. */}
      <section
        data-slot="skills-detail"
        className={cn('min-w-0 flex-1 flex-col', param === null || !selected ? 'hidden md:flex' : 'flex')}
      >
        <div className="min-w-0 flex-1 px-4 py-4 md:px-7 md:py-5">
          {selected ? (
            <>
              {param !== null ? (
                <Link
                  to="/skills"
                  data-slot="skills-back"
                  className="mb-3 inline-flex items-center gap-1.5 text-label font-medium text-muted-foreground hover:text-foreground md:hidden"
                >
                  <ArrowLeftIcon aria-hidden="true" className="size-3.5" />
                  Back to skills
                </Link>
              ) : null}
              <SkillDetailBody
                skill={selected}
                enabled={selected.enabled}
                activation={selectedActivation}
                usedBy={skillUsedBy(workflowsQuery.data?.workflows ?? [], selected.name)}
              />
            </>
          ) : skillsQuery.isPending ? null : (
            <CenteredState
              icon={<SparklesIcon />}
              tone="neutral"
              heading="h2"
              title="No skill selected"
              subtitle="Pick a skill from the catalog."
            />
          )}
        </div>
      </section>
    </div>
  )
}

function SkillRow({
  skill,
  active,
  detailed,
  activation,
}: {
  skill: SkillCatalogItem
  active: boolean
  detailed: boolean
  activation: SkillActivation
}) {
  const project = isProjectSkill(skill)
  const rowClassName = 'flex min-w-0 flex-1 flex-col gap-0.5 px-2.5 py-2'
  const contents = (
    <>
      <span className="flex min-w-0 items-center gap-2">
        {/* Enabled skills read bold; inactive importable skills are muted. */}
        <span
          className={cn(
            'min-w-0 truncate font-mono text-ui',
            skill.enabled ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground',
          )}
        >
          {skill.name}
        </span>
        <SkillSourceTag source={skill.source} teamRepo={skill.team?.repo} className="ml-auto" />
      </span>
      {skill.description ? <span
          data-slot="skill-description"
          className={cn('text-label text-muted-foreground', detailed ? 'whitespace-pre-line break-words' : 'line-clamp-2')}
        >
          {skill.description}
        </span> : null}
      <SkillVersionLine skill={skill} />
    </>
  )
  return (
    <li className={cn('flex min-w-0 items-start gap-0 rounded-md transition-colors hover:bg-muted', active && 'bg-muted')}>
      {/* The span takes the hover: a disabled switch fires no pointer events. */}
      <IconTooltip label={activation.reason ?? activation.ariaLabel}>
        <span className="mt-2.5 ml-2 flex shrink-0">
          <Switch
            data-slot="skill-activation"
            aria-label={activation.ariaLabel}
            aria-description={activation.reason}
            checked={activation.checked}
            disabled={activation.disabled}
            onCheckedChange={activation.onCheckedChange}
            size="sm"
          />
        </span>
      </IconTooltip>
      <Link
        to={`/skills?skill=${encodeURIComponent(skill.name)}`}
        data-slot="skill-row"
        data-skill={skill.name}
        data-project={project ? 'true' : undefined}
        data-enabled={skill.enabled ? 'true' : 'false'}
        aria-current={active ? 'page' : undefined}
        className={rowClassName}
      >
        {contents}
      </Link>
    </li>
  )
}
