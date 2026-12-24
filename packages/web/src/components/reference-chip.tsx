import { CHANGE_PATH, changeUrl, ISSUE_PATH, issueUrl } from '@open-mercato/cezar-api-client'
import {
  ArrowUpRightIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleSlashIcon,
  CircleXIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  MessageSquareWarningIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from 'lucide-react'
import { QueryClientContext } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type * as React from 'react'
import type { ReferenceStatus } from '@open-mercato/cezar-api-client'

import { useReferenceStatus } from '@/components/reference-status'
import type { ReferenceStatusEntry } from '@/api/queries'
import { StatusDot } from '@/components/status-dot'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import {
  REFERENCE_CONFLICT,
  referenceStatusPresentation,
  type ReferenceStatusPresentation,
  type ReferenceStatusTone,
} from '@/lib/reference-status'
import { useProjectScope } from '@/api/project-scope-context'
import { cn, isHttpUrl } from '@/lib/utils'

/** The ink per status tone — the chip's text and the status card's headline. The `-strong`
 *  tokens, not the fills: emerald-500 and red-500 fail AA as words on the light theme. */
const TONE_TEXT: Record<ReferenceStatusTone, string> = {
  success: 'text-success-strong',
  danger: 'text-danger-strong',
  merged: 'text-merged',
  closed: 'text-closed',
  neutral: 'text-muted-foreground',
  info: 'text-info',
  pending: 'text-pending-strong',
  conflict: 'text-conflict',
}

type ChipReference = { kind: 'PR' | 'Issue'; number?: number; url?: string }

/** Resolve the same destination for a chip and any menu that offers its link. */
export function useReferenceLink(reference: ChipReference, projectId?: string, lookupStatus = true) {
  const { number } = reference
  const entry = useReferenceStatus(reference.kind, lookupStatus ? number : undefined, projectId)
  // The forge can tell us that a reference was entered as the wrong kind.
  const kind = entry.kind ?? reference.kind
  const scopeProjectId = useProjectScope().projectId
  const repoUrl = useRegisteredRepoUrl(reference.url || !number ? undefined : projectId ?? scopeProjectId ?? undefined)
  const given = reference.url ?? (repoUrl && number ? `${repoUrl}/${reference.kind === 'PR' ? 'pull' : 'issues'}/${number}` : undefined)
  const url = kind === reference.kind ? given : retargetReferenceUrl(given, kind)
  return { entry, kind, url: url && isHttpUrl(url) ? url : undefined }
}

/** Border + text per status tone (see `REFERENCE_STATUS`). A reference with no status known is
 *  the NEUTRAL chip: nothing has been learned, so nothing is claimed. The accent violet is not here
 *  on purpose — `merged` is GitHub's redder purple, its own token. */
const TONE_CLASS: Record<ReferenceStatusTone, string> = {
  success: 'border-success/40 text-success-strong',
  danger: 'border-danger/40 text-danger-strong',
  merged: 'border-merged/45 text-merged',
  closed: 'border-closed/45 text-closed',
  neutral: 'border-border text-muted-foreground',
  info: 'border-info/40 text-info',
  // The WHOLE chip goes amber while checks run, not just its dot: "something is happening to this
  // right now" is the state a table is scanned for, and a neutral chip with a coloured dot reads
  // as neutral at a glance. `text-pending-strong`, not `text-pending` — the dot's amber-400 is a
  // fill colour and fails contrast as ink on the light theme, so the ink token darkens per theme.
  pending: 'border-pending-strong/45 text-pending-strong',
  // Orange, and its own token: this is the mergeability axis, not a shade of failure. See
  // `REFERENCE_CONFLICT`.
  conflict: 'border-conflict/45 text-conflict',
}

/** The hover wash, per tone — a LINK chip only; the inert one has nothing to hover into. It
 *  follows the tone rather than staying violet, or a red "checks failing" chip would light up
 *  purple under the pointer. */
const TONE_HOVER: Record<ReferenceStatusTone, string> = {
  success: 'hover:bg-success/10',
  danger: 'hover:bg-danger/10',
  merged: 'hover:bg-merged/10',
  closed: 'hover:bg-closed/10',
  info: 'hover:bg-info/10',
  neutral: 'hover:bg-muted',
  pending: 'hover:bg-pending-strong/10',
  conflict: 'hover:bg-conflict/10',
}

/** One glyph per status, borrowed from the vocabulary GitHub itself uses, so the icon is legible
 *  before the tooltip is read. `checks-pending` has none: it renders the pulsing dot instead,
 *  which is the design system's own mark for a state that is still moving. */
const STATUS_ICON: Record<ReferenceStatus, LucideIcon | null> = {
  draft: GitPullRequestDraftIcon,
  'review-required': GitPullRequestIcon,
  'changes-requested': MessageSquareWarningIcon,
  'checks-pending': null,
  'checks-failing': CircleXIcon,
  ready: CircleCheckIcon,
  merged: GitMergeIcon,
  closed: GitPullRequestClosedIcon,
  open: CircleDotIcon,
  completed: CircleCheckIcon,
  'not-planned': CircleSlashIcon,
}

/**
 * Family: CHIP (static fact) — an inline chip (h-5, rounded-full, `text-ui font-mono` because a
 * `#402` is an identifier) that is also a link. Its tone is the forge's answer, not the task's
 * attention state; the hover card is a Popover with labelled lines, not a tooltip.
 *
 * A task's out-of-app tracker link.
 *
 * Without a `status` this is the neutral chip it has always been: the record itself carries no
 * open/closed state, so PR and issue references share one treatment and say nothing they cannot
 * know. With one — hydrated in batch by `useReferenceStatuses` — the chip additionally carries
 * the state of the thing it points at, in three redundant channels: color (tone), an icon, and a
 * tooltip that spells the status out in words. Three because one is not enough for any of them
 * alone: color is invisible to a colorblind reader, an icon is a rebus until you have learned it,
 * and a tooltip is not there until you go looking for it.
 */
export function ReferenceChip({
  reference,
  taskTitle,
  status: explicitStatus,
  lookupStatus = true,
  conflicting: explicitConflicting,
  conflictAction,
  projectId,
  className,
  compact = false,
  statusIcons,
}: {
  reference: ChipReference
  taskTitle: string
  /** Absent = nothing known (not fetched, forge unreachable, number not found) — NOT "fine".
   *  Normally left unset: the chip reads its own status from `ReferenceStatusProvider`. */
  status?: ReferenceStatus
  /** Whether the surface can supplement an exact reference with its project/number lookup. */
  lookupStatus?: boolean
  /** The mergeability axis, same escape hatch as `status` and the same rule: absent means nothing
   *  is known, never "merges cleanly". Only `true` paints. */
  conflicting?: boolean
  /** What to offer the user about a conflict — rendered INSIDE the panel, and only when this
   *  chip is conflicting, so it is mounted only while the panel is open. Passed by the surfaces
   *  that have something to offer (the task page and the tasks tables, which can send the agent
   *  a prompt); everywhere else the panel stays a plain tooltip. */
  conflictAction?: ReactNode
  /** Only the global Tasks page needs this: its rows come from different projects, and two of
   *  them may each have a #42. Elsewhere the provider's own project is right. */
  projectId?: string
  className?: string
  /**
   * The narrow sidebar row (#788, option C): the number ALONE — `#402` — with no `Issue ` word
   * and no `PR` label. There the chip is the row's leading identifier and every glyph it spends
   * is a glyph the task's name does not get, and which kind of reference it is stays carried by
   * the accessible name ("Open the pull request for …" / "Open the issue for …") and the
   * `data-slot` — plus the `title` (the URL) on a chip with no status, where nothing richer has
   * claimed the hover. Without a number there is nothing shorter to say, so the kind is the
   * label, exactly as in the full treatment.
   */
  compact?: boolean
  statusIcons?: Partial<Record<ReferenceStatus, LucideIcon>>
}) {
  const { number } = reference
  // An explicit `status` wins — it is what a test or a one-off caller passes — and otherwise the
  // surface's provider answers. Outside a provider neither exists and this is the chip the cockpit
  // has always painted.
  const { entry, kind, url } = useReferenceLink(reference, projectId, lookupStatus)
  const status = explicitStatus ?? entry.status
  // A status this bundle has never heard of resolves to `undefined` here and is then treated
  // exactly like no status at all — the neutral chip, no glyph, no claim in the accessible name.
  // That is what the vocabulary being ADDITIVE means in practice (BACKWARD_COMPATIBILITY.md):
  // a value added server-side after this bundle shipped, or restored from a `sessionStorage`
  // payload a newer bundle wrote, must not be able to take a table down.
  const statusPresentation = referenceStatusPresentation(status)
  // The second axis, and it takes the chip over when it is true. A pull request that will not
  // merge is the thing to say about it first — `ready` next to a PR GitHub is refusing is the
  // exact reading this fixes — and it is only ever a PR: an issue has no base branch. `true`
  // alone paints; `undefined` (never asked, unreachable, a server from before the field) means
  // nothing is known, and nothing known must never colour a chip.
  const conflicting = kind === 'PR' && (explicitConflicting ?? entry.conflicting) === true
  const presentation = conflicting ? REFERENCE_CONFLICT : statusPresentation
  const chipClass = cn(
    'inline-flex h-5 items-center gap-1 rounded-full border px-2 font-mono text-ui font-medium',
    TONE_CLASS[presentation?.tone ?? 'neutral'],
    className,
  )
  // The overridden status rides along into the tooltip whenever the conflict took the chip.
  const tooltip = statusTooltip(entry, presentation, conflicting ? statusPresentation : undefined)
  const label = number ? `${!compact && kind === 'Issue' ? 'Issue ' : ''}#${number}` : kind
  const kindWord = kind === 'PR' ? 'pull request' : 'issue'
  // The accessible name carries the status too — a screen reader gets what the color says.
  const ariaLabel = `Open the ${kindWord} for ${taskTitle}${presentation ? ` — ${presentation.label}` : ''}`

  const body = (
    <>
      {/* `presentation ? status : undefined` — one gate for every status channel, so an unknown
          value cannot paint a glyph either. The conflict overrides the glyph as it overrides the
          colour, including `checks-pending`'s pulsing dot: a branch that will not merge is not a
          state that is still moving. */}
      {conflicting ? (
        <TriangleAlertIcon className="size-2.5 shrink-0" aria-hidden="true" />
      ) : (
        <StatusGlyph status={presentation ? status : undefined} icons={statusIcons} />
      )}
      {label}
    </>
  )

  // href protocol guard (#431): a transcript-scraped non-http URL degrades to inert text.
  const chip = !url ? (
      <span
        data-slot={kind === 'PR' ? 'pr-chip' : 'issue-chip'}
        // The STATUS stays here even when the conflict has taken the paint: it is still what the
        // forge answered, and a test or a stylesheet keying off it must not lose it because a
        // second axis turned true. What the conflict adds is its own attribute.
        data-status={status}
        {...(conflicting ? { 'data-conflicting': 'true' } : {})}
        aria-label={presentation ? `${kindWord} ${label} — ${presentation.label}` : undefined}
        className={chipClass}
      >
        {body}
      </span>
    ) : (
      <a
        data-slot={kind === 'PR' ? 'pr-chip' : 'issue-chip'}
        data-status={status}
        {...(conflicting ? { 'data-conflicting': 'true' } : {})}
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        // The native `title` is the URL only while there is no richer panel to show. Once the
        // hover card below owns the hover it carries the URL itself, and two tooltips on one
        // element is a browser popup fighting a designed one.
        title={tooltip ? undefined : url}
        aria-label={ariaLabel}
        className={cn(chipClass, TONE_HOVER[presentation?.tone ?? 'neutral'])}
      >
        {body}
        <ArrowUpRightIcon className="size-2.5" aria-hidden="true" />
      </a>
    )

  if (!tooltip) return chip

  const panel = (
    <>
      <span className="block font-medium">
        {kind === 'PR' ? 'Pull request' : 'Issue'}
        {number ? ` #${number}` : ''} ·{' '}
        {/* The status word in the chip's own ink and glyph, so the card and the chip agree. */}
        <span data-slot="reference-status-headline" className={presentation && TONE_TEXT[presentation.tone]}>
          {presentation ? (
            <span className="mr-1 inline-flex align-middle">
              {conflicting ? (
                <TriangleAlertIcon className="size-2.5 shrink-0" aria-hidden="true" />
              ) : (
                <StatusGlyph status={status} icons={statusIcons} />
              )}
            </span>
          ) : null}
          {tooltip.headline}
        </span>
      </span>
      <span className="block">{tooltip.detail}</span>
      {/* The status the conflict painted over. It is still true — a conflicting PR can also be
          green and approved — and burying it would trade one hidden fact for another. */}
      {tooltip.also ? <span className="block opacity-70">{tooltip.also}</span> : null}
      {/* The URL the native `title` used to carry. Worth keeping: a reference can name a
          DIFFERENT repository than the project on screen (#526), and the host is the only
          thing that says so. */}
      {url ? (
        // One line inside the card: a long repository path is cut in the middle, the whole URL in its title.
        <span data-slot="reference-card-url" title={url} className="block overflow-hidden whitespace-nowrap opacity-70">{middleEllipsis(url.replace(/^https?:\/\//, ''), URL_CHARS)}</span>
      ) : null}
    </>
  )

  // ONE panel, for every chip on every surface. It was a tooltip until a conflict needed a button
  // in it, and then briefly both — which is how the same `#5196` came to behave differently
  // depending on which page you were looking at and what GitHub happened to say about it. A hover
  // card opens on the same hover and the same focus a tooltip did, and the only difference the
  // user can find is that this one can be reached into when there is something in it to press.
  return (
    <ReferenceChipCard
      chip={chip}
      action={conflicting ? conflictAction : undefined}
      state={entry.state}
    >
      {panel}
    </ReferenceChipCard>
  )
}

/**
 * The chip stays a chip.
 *
 * It is rendered by four surfaces that know four different things about what they are painting,
 * and only the ones holding a run record know there is a conversation to send a prompt into.
 * Teaching this component about that would put a mutation in the sidebar's import graph to serve
 * two callers — so what it takes is a NODE, rendered inside the panel, and it never learns what
 * is in it.
 *
 * A node rather than a `{label, onSelect}` object for a second reason that turned out to matter
 * more: the panel only exists while it is open, so a node is only ever mounted then. An object
 * would have had to be BUILT on every render of every row — and building it means calling the
 * delivery hooks, which is a react-query client the tasks table does not otherwise need and, on a
 * hundred-row list, a hundred idle mutations to paint chips nobody has hovered.
 *
 * `useCloseReferenceCard` is how that node dismisses the panel it lives in once its work is done.
 */
const ReferenceCardCloseContext = createContext<() => void>(() => {})

/** Shuts the panel this node is rendered in. A no-op anywhere else, so an action component is
 *  still renderable on its own (a test, a story) without a card around it. */
export function useCloseReferenceCard(): () => void {
  return useContext(ReferenceCardCloseContext)
}

/** How long the pointer has to rest on a chip before its panel opens, and how long it may stray
 *  before it closes — the tooltip's own feel, kept. The close delay is what lets the pointer
 *  travel from the chip INTO the panel without it evaporating on the way. */
const OPEN_DELAY_MS = 150
const CLOSE_DELAY_MS = 120

/**
 * The panel every chip opens — a POPOVER driven by our own hover intent, not a hover card.
 *
 * The primitive matters here, and the first version got it wrong in two ways that only a real
 * device shows. Radix's hover card is built for sighted pointer users and says so in code: its
 * trigger `preventDefault()`s `touchstart` — which on a chip that IS a link means a tap stops
 * opening the pull request — and its content re-writes `tabindex="-1"` onto every focusable thing
 * inside it on each render, which made the "Resolve conflicts" button unreachable by keyboard.
 * Neither is a bug to work around; it is the primitive stating what it is for.
 *
 * A popover ANCHOR attaches no handlers at all, so the chip keeps every native behaviour it had
 * before this feature existed — tap, click, middle-click, Enter — and popover content leaves
 * focus alone, so a button in it is a button. The hover behaviour is then ours: open on a rested
 * pointer or on focus, close when both the chip and the panel are left.
 *
 * Focus is never STOLEN (`onOpenAutoFocus` is prevented): a panel that opens because the pointer
 * paused must not move the caret. Instead, when there is something in it to press, Tab from the
 * chip goes into it — the DOM order a portal took away, put back by hand — and Escape comes back
 * out. A panel with only words does not intercept Tab, so the other several hundred chips in the
 * cockpit keep exactly the tab order they have always had.
 *
 * On a TOUCH device the panel does not open at all, and that is the trade rather than an
 * oversight: a tap on a chip belongs to the link it is, and there is no second gesture to spend
 * without taking that back. Everything the panel says is also on the chip — its colour, its glyph
 * and its accessible name — and the action it holds is reachable from the task's own composer.
 */
function ReferenceChipCard({
  chip,
  action,
  state,
  children,
}: {
  chip: ReactNode
  /** Absent on almost every chip — the panel is then exactly the label it always was, just in the
   *  one surface the cockpit now uses for all of them. */
  action?: ReactNode
  state: ReferenceStatusEntry['state']
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  // `HTMLDivElement` only to satisfy the anchor's own ref type — what it actually holds is the
  // chip, which is an `<a>` or a `<span>` (`asChild`), and every use here is on `Element`.
  const anchorRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const settle = useCallback((next: boolean, delay: number) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setOpen(next), delay)
  }, [])
  const close = useCallback(() => {
    clearTimeout(timer.current)
    setOpen(false)
  }, [])
  useEffect(() => () => clearTimeout(timer.current), [])

  /** Did focus land somewhere that should KEEP the panel open — inside it, or back on the chip? */
  const holdsFocus = (node: EventTarget | null) =>
    node instanceof Node && (contentRef.current?.contains(node) || anchorRef.current?.contains(node))

  return (
    <Popover open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
      <PopoverAnchor
        asChild
        ref={anchorRef}
        // A touch pointer never "hovers": it would open the panel on the way to following the
        // link, over the very thing the tap was aimed at.
        onPointerEnter={(event: React.PointerEvent) => {
          if (event.pointerType !== 'touch') settle(true, OPEN_DELAY_MS)
        }}
        onPointerLeave={(event: React.PointerEvent) => {
          if (event.pointerType !== 'touch') settle(false, CLOSE_DELAY_MS)
        }}
        onFocus={() => setOpen(true)}
        onBlur={(event: React.FocusEvent) => {
          if (!holdsFocus(event.relatedTarget)) close()
        }}
        onKeyDown={(event: React.KeyboardEvent) => {
          if (event.key === 'Escape') return close()
          // The one interception, and only when there is something to reach: the panel is
          // portalled, so it sits at the end of the document and Tab would sail straight past it.
          if (event.key !== 'Tab' || event.shiftKey || !action) return
          const target = contentRef.current?.querySelector<HTMLElement>(
            'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
          )
          if (!target) return
          event.preventDefault()
          target.focus()
        }}
        // Announced as what it is only when it holds a control; a panel of words is described by
        // the chip's own accessible name, which already carries the status.
        {...(action ? { 'aria-haspopup': 'dialog' as const, 'aria-expanded': open } : {})}
      >
        {chip}
      </PopoverAnchor>
      <PopoverContent
        ref={contentRef}
        side="top"
        // Words only, unless there is something to press: `dialog` is the popover's default, and
        // claiming one for a hover label is noise in a screen reader.
        role={action ? 'dialog' : 'tooltip'}
        data-slot="reference-status-card"
        data-tooltip-state={state}
        // Never wider than the screen (a 390 px phone included), every word wrapped inside it, and
        // kept 8 px off the viewport's edges: Radix flips and shifts it within that padding.
        className="w-64 max-w-[calc(100vw-1rem)] space-y-2 p-3 text-xs wrap-anywhere"
        collisionPadding={8}
        // Opening because a pointer paused must never move the caret.
        onOpenAutoFocus={(event) => event.preventDefault()}
        // Radix would hand focus back to a TRIGGER; this panel is anchored, not triggered, so the
        // return trip is ours to make — and only when focus is actually inside, or a pointer-only
        // dismissal would yank the caret across the page.
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (holdsFocus(document.activeElement)) anchorRef.current?.focus()
        }}
        onPointerEnter={() => clearTimeout(timer.current)}
        onPointerLeave={(event: React.PointerEvent) => {
          if (event.pointerType !== 'touch') settle(false, CLOSE_DELAY_MS)
        }}
      >
        <div className="space-y-0.5">{children}</div>
        {action ? (
          <ReferenceCardCloseContext.Provider value={close}>{action}</ReferenceCardCloseContext.Provider>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

/**
 * What the tooltip says — for a known status, and for each of the four ways there can be none.
 *
 * A chip with nothing to show used to say nothing at all, which made every one of these look like
 * the same shrug. They are not: "GitHub is unreachable" is a thing to go and fix, "no such number
 * in this repository" usually means the reference points at another repo, and "checking" is over
 * in a moment. `null` — and only `null` — leaves the chip with its plain URL tooltip, which is the
 * honest answer when nothing has asked about it at all.
 *
 * Takes the PRESENTATION rather than the status, so a value this bundle cannot describe falls
 * through to the state below instead of being described wrongly — or, on a `ready` state, to the
 * plain URL tooltip, which is precisely the pre-status chip.
 *
 * `overridden` is the status a conflict took the chip away from, and it comes back as a third
 * line: the two axes are both true at once, and the tooltip is where the one that lost the colour
 * still gets said.
 */
function statusTooltip(
  entry: ReferenceStatusEntry,
  presentation: ReferenceStatusPresentation | undefined,
  overridden?: ReferenceStatusPresentation,
): { headline: string; detail: string; also?: string } | null {
  if (presentation) {
    const { label, hint } = presentation
    const also = overridden ? `also ${lowerFirst(overridden.label)} — ${overridden.hint}` : undefined
    // A remembered status while the forge is down is still the best answer there is — but it is
    // dated, and saying so is the difference between trusted and merely confident.
    if (entry.state === 'unavailable') {
      return {
        headline: label,
        detail: `last known — GitHub is unreachable${entry.reason ? ` (${entry.reason})` : ''}`,
        ...(also ? { also } : {}),
      }
    }
    return { headline: label, detail: hint, ...(also ? { also } : {}) }
  }
  switch (entry.state) {
    case 'loading':
      return { headline: 'Checking GitHub…', detail: 'the status of this reference is on its way' }
    case 'unavailable':
      return {
        headline: 'Status unavailable',
        detail: entry.reason ?? 'GitHub could not be reached — the chip says nothing rather than guessing',
      }
    case 'unknown':
      return {
        headline: 'Not found on this repository',
        detail: 'GitHub has no such number here — the reference may point at another repo',
      }
    default:
      return null
  }
}

/** `Ready to merge` → `ready to merge`, so it reads as the clause it now is. Only the first
 *  character, so an acronym a future label opens with keeps its case. */
function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1)
}

const NO_SUBSCRIPTION = () => () => {}
/** `workspaceQueryKeys.projects`, spelled out: a type-only import keeps the chip loadable under a
 *  test's partial `@/api/queries` mock (the chip test pins the two together). */
const PROJECTS_KEY = ['workspace', 'projects'] as const

/** The registered project's repository, read from the projects query when one is cached. Outside a
 *  query client (a bare render, a test) there is none, and the chip stays as it was. */
function useRegisteredRepoUrl(projectId: string | undefined): string | undefined {
  const client = useContext(QueryClientContext)
  const subscribe = useCallback(
    (onChange: () => void) => (client && projectId ? client.getQueryCache().subscribe(onChange) : NO_SUBSCRIPTION()),
    [client, projectId],
  )
  return useSyncExternalStore(subscribe, () => {
    if (!client || !projectId) return undefined
    const data = client.getQueryData<{ projects?: readonly { id: string; repoUrl?: string | undefined }[] }>(PROJECTS_KEY)
    const repoUrl = data?.projects?.find((project) => project.id === projectId)?.repoUrl
    return repoUrl?.replace(/\/+$/, '')
  })
}

/** How many characters of a URL fit one line of the 16rem card at `text-xs`. */
const URL_CHARS = 42

/** `github.com/shopw…/pull/466`: the start and the end, which say the host and the number, kept. */
export function middleEllipsis(text: string, max: number): string {
  if (text.length <= max) return text
  const tail = Math.ceil((max - 1) * 0.45)
  return `${text.slice(0, max - 1 - tail)}…${text.slice(text.length - tail)}`
}

/** `…/issues/12` ⇄ `…/pull/12` on a github-shaped URL; anything else is left alone. */
export function retargetReferenceUrl(url: string | undefined, kind: 'PR' | 'Issue'): string | undefined {
  if (!url) return url
  const from = new RegExp(String.raw`${kind === 'PR' ? ISSUE_PATH : CHANGE_PATH}(\d+)(?=$|[?#/])`)
  return url.replace(from, (_path, number: string) => (kind === 'PR' ? changeUrl : issueUrl)('', number))
}

/** The status channel that is not color: an icon, or — for checks still running — the pulsing dot
 *  the design system reserves for a transitioning state, inside its now-amber chip. */
function StatusGlyph({ status, icons }: { status?: ReferenceStatus | undefined; icons?: Partial<Record<ReferenceStatus, LucideIcon>> | undefined }) {
  if (!status) return null
  if (status === 'checks-pending') {
    return <StatusDot tone="pending" pulse className="size-[6px]" aria-hidden="true" />
  }
  const Icon = icons?.[status] ?? STATUS_ICON[status]
  return Icon ? <Icon className="size-2.5 shrink-0" aria-hidden="true" /> : null
}
