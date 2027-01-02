import { SearchIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Virtualizer } from 'virtua'

import { DEFAULT_AGENT_ACCOUNT_ID, type Runner } from '@open-mercato/cezar-api-client'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { RUNNERS } from '@/routes/new-task-form'

/**
 * The composer's single-choice pill, factored out of new-task.tsx (#401) so the follow-up
 * surface reuses the exact same runner/model control — one pill grammar, one place to change it.
 */

/** The mockup's `.chip` — defined once in `components/chip.tsx` (spec 2026-09-14-automations-redesign
 *  § Primitives) and re-exported here for the composer's existing importers. */
import { chipChevron as chevron, chipClass } from '@/components/chip'
import { useAddAccount } from '@/components/add-account/add-account-host'
import { cn } from '@/lib/utils'

export { chevron, chipClass }

/** Searchable lists past this many rows go through virtua — a repo can carry thousands of branches. */
export const PICKER_VIRTUALIZE_THRESHOLD = 100

/** Lists longer than this get a filter box even without `searchPlaceholder`. */
export const PICKER_SEARCH_THRESHOLD = 15

/** A generic single-choice pill (runner / model / variants): DropdownMenu radio semantics,
 *  two-line items (label + quiet description), disabled state carries its reason as `title`. */
export function PickerPill({
  slot,
  ariaLabel,
  label,
  value,
  options,
  onPick,
  disabled = false,
  readOnly = false,
  hint,
  disabledHint,
  status,
  searchPlaceholder,
  className,
  action,
  actions,
}: {
  slot: string
  ariaLabel: string
  label: ReactNode
  value: string
  options: ReadonlyArray<{ value: string; label: string; desc?: string; disabled?: boolean }>
  onPick: (value: string) => void
  disabled?: boolean
  /** Display the resolved value without presenting a selector. */
  readOnly?: boolean
  /** Hover explanation for the enabled pill — what the setting does (e.g. the ×1 variants pill). */
  hint?: string
  disabledHint?: string
  /** Quiet non-selectable catalog state, kept inside the menu's accessible reading order. */
  status?: string
  /** Add a name filter above the options. Lists past `PICKER_SEARCH_THRESHOLD` get one anyway. */
  searchPlaceholder?: string
  /** Extra trigger classes — the composer joins two pills into one `agent · model` chip. */
  className?: string
  /** One command below the options (the runner pill's "Add account…", model pill's "Refresh models…"). */
  action?: { label: string; slot: string; disabled?: boolean; onSelect: () => void } | undefined
  /** Additional commands below the options, separated from the radio list (e.g. "Add an account…", "Manage agents…"). */
  actions?: ReadonlyArray<{ label: string; slot: string; disabled?: boolean; onSelect: () => void }> | undefined
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const searchLabel = searchPlaceholder ?? (options.length > PICKER_SEARCH_THRESHOLD ? 'Search…' : undefined)
  const visibleOptions = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return searchLabel && needle
      ? options.filter(
          (option) => option.label.toLowerCase().includes(needle) || option.value.toLowerCase().includes(needle),
        )
      : options
  }, [options, search, searchLabel])

  useEffect(() => {
    if (!open || !searchLabel) return
    const timeout = window.setTimeout(() => searchRef.current?.focus())
    return () => window.clearTimeout(timeout)
  }, [open, searchLabel])

  // The label truncates instead of wrapping (a model id can run to sixty characters): the pill
  // shrinks to its container, the chevron never does, and `hint` carries what the ellipsis hides.
  const title = readOnly ? disabledHint ?? hint : disabled ? disabledHint : hint
  const labelNode = <span className="min-w-0 truncate">{label}</span>
  if (readOnly) {
    return (
      <span
        data-slot={slot}
        aria-label={ariaLabel}
        title={title}
        className={cn(chipClass, 'min-w-0 max-w-full cursor-default hover:bg-card hover:text-muted-foreground', className)}
      >
        {labelNode}
      </span>
    )
  }
  const renderOption = (option: { value: string; label: string; desc?: string; disabled?: boolean }) => (
    <DropdownMenuRadioItem key={option.value} value={option.value} disabled={option.disabled} className="gap-2.5">
      <span className="flex min-w-0 flex-col">
        <span className="text-label font-medium">{option.label}</span>
        {option.desc ? (
          <span className="max-w-[calc(100vw-3rem)] whitespace-normal break-words text-meta text-muted-foreground in-data-[disabled]:text-foreground md:max-w-96">
            {option.desc}
          </span>
        ) : null}
      </span>
    </DropdownMenuRadioItem>
  )
  const trigger = (
    <button
      type="button"
      data-slot={slot}
      aria-label={ariaLabel}
      disabled={disabled}
      title={title}
      className={cn(chipClass, 'min-w-0 max-w-full', className)}
    >
      {labelNode}
      {chevron}
    </button>
  )
  // Radix never opens a disabled trigger, but `disabled:pointer-events-none` would also kill
  // the explanatory title tooltip — so the disabled pill renders bare, in a plain span wrapper
  // that still receives hover.
  if (disabled) {
    return (
      <span title={disabledHint} className="inline-flex min-w-0 max-w-full">
        {trigger}
      </span>
    )
  }
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setSearch('')
      }}
    >
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent ref={contentRef} align="start" data-testid={`${slot}-menu`}>
        {searchLabel ? (
          <div className="mb-1 flex h-9 items-center gap-2 border-b border-border px-2">
            <SearchIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              ref={searchRef}
              type="search"
              aria-label={searchLabel}
              placeholder={searchLabel}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault()
                  event.stopPropagation()
                  const options = contentRef.current?.querySelectorAll<HTMLElement>(
                    '[role="menuitemradio"]:not([data-disabled])',
                  )
                  const next = event.key === 'ArrowDown' ? options?.[0] : options?.[options.length - 1]
                  next?.focus()
                } else if (event.key === 'Enter' && !event.nativeEvent.isComposing && search.trim()) {
                  // Enter takes the top match of a typed filter.
                  event.preventDefault()
                  event.stopPropagation()
                  const first = visibleOptions.find((option) => !option.disabled)
                  if (!first) return
                  onPick(first.value)
                  setOpen(false)
                  setSearch('')
                } else if (event.key !== 'Escape') {
                  // Keep printable keys out of Radix's typeahead. Once an arrow moves focus into
                  // the menu, Radix owns the usual ArrowUp/ArrowDown/Enter interaction again.
                  event.stopPropagation()
                }
              }}
              // 16px on touch widths — iOS zooms any focused input below it.
              className="h-full min-w-48 bg-transparent text-base outline-none placeholder:text-muted-foreground md:text-sm"
            />
          </div>
        ) : null}
        <DropdownMenuRadioGroup value={value} onValueChange={onPick}>
          {searchLabel ? (
            // Its own scroller under the search row, so virtua can window the rows.
            <div
              ref={listRef}
              className="max-h-[min(20rem,calc(var(--radix-dropdown-menu-content-available-height)-3.5rem))] overflow-y-auto overscroll-contain"
            >
              {visibleOptions.length > PICKER_VIRTUALIZE_THRESHOLD ? (
                // `data` + a render function: only the windowed rows are ever built as elements.
                <Virtualizer scrollRef={listRef} itemSize={30} data={visibleOptions}>
                  {renderOption}
                </Virtualizer>
              ) : (
                visibleOptions.map(renderOption)
              )}
            </div>
          ) : (
            visibleOptions.map(renderOption)
          )}
        </DropdownMenuRadioGroup>
        {searchLabel && visibleOptions.length === 0 ? (
          <p className="px-2 py-5 text-center text-xs text-muted-foreground">No matches found.</p>
        ) : null}
        {status ? (
          <DropdownMenuItem disabled className="border-t border-border text-meta text-muted-foreground">
            {status}
          </DropdownMenuItem>
        ) : null}
        {action ? (
          <DropdownMenuItem
            data-action={action.slot}
            disabled={action.disabled}
            className="border-t border-border text-label"
            onSelect={action.onSelect}
          >
            {action.label}
          </DropdownMenuItem>
        ) : null}
        {actions?.map((item, idx) => (
          <DropdownMenuItem
            key={item.slot}
            data-action={item.slot}
            disabled={item.disabled}
            className={cn(idx === 0 && !action && 'border-t border-border', 'text-label')}
            onSelect={item.onSelect}
          >
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * One agent account, as this pill needs to show it (spec 2026-07-29-agent-profiles).
 *
 * `id` is the reserved `default` for the DISCOVERED account — the one `agentHomePaths()` finds —
 * and a stored slug otherwise.
 */
export interface RunnerAccountChoice {
  provider: Runner
  id: string
  label: string
  /** The folder, as written. The labels are cezar's invention; the folder IS the account. */
  configDir: string
}

/** How one row of the pill's menu is addressed: the agent, and which of its logins. */
const choiceValue = (runner: Runner, account: string | null): string =>
  account === null ? runner : `${runner}:${account}`

/**
 * Which agent — and, when there is more than one login for it, which account — in ONE flat list:
 *
 *     claude · Default
 *     claude · Klaudiusz
 *     codex
 *
 * Not a runner group with an account group nested under it. Every row is a concrete thing that can
 * run this task, so what will happen is readable at a glance instead of assembled from two
 * selections. An agent with a single login stays a single row, which is why a machine with no extra
 * accounts sees exactly the list it always saw.
 *
 * The pill renders for a CHOICE: more than one runner, or more than one account for one runner. A
 * host with one agent and one login has neither, and the caller leaves it out.
 *
 * Three wire states, and the difference between the first two matters:
 *   - `account === null` — follow the repo's setting. What an untouched pill means, and it stays
 *     true if that setting changes before the task starts.
 *   - `'default'` — the discovered account, EXPLICITLY. Beats the repo setting server-side
 *     (`selectProfile`), which is what makes "claude · Default" mean it in a repo set to another
 *     account.
 *   - a stored id — that account.
 */
export function RunnerPill({
  runners,
  value,
  onPick,
  automatic = false,
  onAutomatic,
  disabled = false,
  accounts = [],
  account = null,
  repoAccount,
  className,
}: {
  runners: readonly Runner[]
  value: Runner
  /** `account` is `null` only while the repo's own choice is still the one in force. */
  onPick: (runner: Runner, account: string | null) => void
  /** When `onAutomatic` is provided and `automatic` is true, neither runner nor account is pinned. */
  automatic?: boolean
  /** Offers an "Automatic" option that clears any explicit runner/account pin. */
  onAutomatic?: () => void
  disabled?: boolean
  /** Every login for every runner, discovered accounts included. Empty = the zero-config host. */
  accounts?: readonly RunnerAccountChoice[]
  /** The per-task override. */
  account?: string | null
  /** What the repo's setting resolves to per runner — the row that is selected until overridden. */
  repoAccount?: Partial<Record<Runner, string>>
  className?: string
}) {
  const available = RUNNERS.filter((r) => runners.includes(r.id))
  const addAccount = useAddAccount()
  const addFor = addAccount?.capable.includes(value) ? value : available.find((runner) => addAccount?.capable.includes(runner.id))?.id
  const runnerOptions = available.flatMap((runner) => {
    const logins = accounts.filter((entry) => entry.provider === runner.id)
    // One login is not a choice, so it does not become a row of its own — the agent is the row.
    if (logins.length < 2) return [{ value: choiceValue(runner.id, null), label: runner.id, desc: runner.desc }]
    return logins.map((login) => ({
      value: choiceValue(runner.id, login.id),
      label: `${runner.id} · ${login.label}`,
      // The folder, because the label is cezar's invention and the folder is the account.
      desc: login.configDir,
    }))
  })
  const options = onAutomatic
    ? [{ value: '', label: 'Automatic', desc: 'Follow workspace agent routing (or project default)' }, ...runnerOptions]
    : runnerOptions

  // What is selected right now: "Automatic" when unpinned on a surface that supports it, else the
  // override if the user made one, else whatever the repo resolves to, else the discovered account.
  // Falls back to the plain runner row for an agent with one login — and for an override naming an
  // account that has since been deleted, which must not leave the pill pointing at nothing.
  const selected = account ?? repoAccount?.[value] ?? DEFAULT_AGENT_ACCOUNT_ID
  const value_ = onAutomatic && automatic
    ? ''
    : options.some((option) => option.value === choiceValue(value, selected))
      ? choiceValue(value, selected)
      : choiceValue(value, null)

  return (
    <PickerPill
      slot="runner-pill"
      ariaLabel="Runner"
      label={options.find((option) => option.value === value_)?.label ?? value}
      value={value_}
      disabled={disabled}
      className={className}
      onPick={(next) => {
        if (next === '' && onAutomatic) {
          onAutomatic()
          return
        }
        const [runner, picked] = next.split(':')
        onPick(runner as Runner, picked ?? null)
      }}
      options={options}
      // A new login is selected here once it signs in (spec 2026-11-24-add-account-in-cockpit).
      action={addAccount && addFor ? {
        label: 'Add account…',
        slot: 'runner-pill-add-account',
        onSelect: () => addAccount.open({ provider: addFor, onAdded: (profile) => onPick(profile.provider as Runner, profile.id) }),
      } : undefined}
    />
  )
}

/** The two halves of one `agent · model` chip (design Proposal 5): the runner pill's right edge
 *  and the model pill's left edge meet in the middle, so the pair reads as a single value. */
export const engineLeftClass = 'shrink-0 rounded-r-none border-r-0 pr-1.5'
/** The model half is the one that truncates (#composer-row-wrap): capped so a long id — an
 *  `open-mercato-gateway/qwen/…` route — never pushes the row onto a second line. */
export const engineRightClass = 'max-w-[18rem] rounded-l-none pl-1.5'
/** A model pill standing alone (single-backend host): the same cap, with its own corners. */
export const modelPillClass = 'max-w-[18rem]'
