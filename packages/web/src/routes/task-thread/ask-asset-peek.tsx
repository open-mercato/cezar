import { changeUrl } from '@open-mercato/cezar-api-client'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeftIcon, FileTextIcon, XIcon } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router'

import { getProjectRun, getProjectRunArtifacts, projectRunArtifactUrl } from '@/api/client'
import { useProjectRepoBase } from '@/api/queries'
import { useResolvedTheme } from '@/components/theme-provider'
import { isEditableTarget } from '@/lib/use-command-shortcut'
import { cn } from '@/lib/utils'
import { ARTIFACT_IFRAME_SANDBOX } from '@/routes/task-assets/assets-model'

import { cardPr, cardTask, declaredAsset, inferredAsset, taskRoute, type AskAssetCard, type AskAssetTarget, type AskTaskRef } from './ask-assets'

/**
 * A question card's asset row and side pane (design `question-card-asset-link.html`, Variant A):
 * one quiet row under the question names what the user is choosing about; Look and an option's
 * View open it beside the card (a full sheet on a phone) without leaving the card.
 */

const runKey = (task: AskTaskRef) => [task.projectId, 'runs', 'detail', task.runId] as const

/** The task's record, for its title and branch; shares the Source task block's cache entry. */
function useTaskRun(task: AskTaskRef | undefined) {
  return useQuery({
    queryKey: task ? runKey(task) : ['ask-asset', 'none'],
    queryFn: ({ signal }) => getProjectRun(task!.projectId, task!.runId, { signal }),
    enabled: task !== undefined,
    retry: false,
    staleTime: 60_000,
  })
}

/**
 * What question `index` of the card is about: named, inferred, a PR's changes, or nothing.
 * `infer` (the new view only) lists the task's assets to guess one the card does not name;
 * Classic shows only what the card names itself (#2924 review).
 */
export function useAskAssetTarget(card: AskAssetCard, index: number, askingTask: string | undefined, { enabled = true, infer }: { enabled?: boolean; infer: boolean }): AskAssetTarget | undefined {
  const declared = declaredAsset(card, index, askingTask)
  const task = cardTask(card, askingTask)
  // `asset: 0`: this question has no asset at all, not even a guessed one (a merged card).
  const none = card.questions[index]?.asset === 0
  const listing = useQuery({
    queryKey: [task?.projectId ?? '', 'runs', 'artifacts', task?.runId ?? '', 'ask-asset'] as const,
    queryFn: ({ signal }) => getProjectRunArtifacts(task!.projectId, task!.runId, { signal }),
    enabled: enabled && infer && !none && !declared && task !== undefined,
    retry: false,
    staleTime: 30_000,
  })
  if (!enabled || none) return undefined
  if (declared) return declared
  // Never trust the listing's shape: a card must render whatever the endpoint answers.
  const artifacts = infer && Array.isArray(listing.data?.artifacts) ? listing.data.artifacts : undefined
  const inferred = task && artifacts ? inferredAsset(artifacts, card.questions[index]?.question ?? '', card.askedAt) : undefined
  if (task && inferred) return { kind: 'asset', task, file: inferred.file, ...(inferred.guessed ? { guessed: true } : {}) }
  const pr = cardPr(card)
  return pr === undefined ? undefined : { kind: 'pr', number: pr, ...(task ? { task } : {}) }
}

const rowClass = 'mb-2.5 flex w-fit min-w-0 max-w-full items-center gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-1.5 text-label text-muted-foreground outline-none transition-colors hover:border-foreground/25 focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11'

/** The one quiet row: the asset, where it is from, and Look. A PR gives a link to its changes. */
export function AskAssetRow({ target, onLook }: { target: AskAssetTarget; onLook: () => void }) {
  if (target.kind === 'pr') return <AskPrChangesRow number={target.number} task={target.task} />
  return <AskAssetFileRow target={target} onLook={onLook} />
}

function AskAssetFileRow({ target, onLook }: { target: Extract<AskAssetTarget, { kind: 'asset' }>; onLook: () => void }) {
  const run = useTaskRun(target.task).data
  const title = typeof run?.titleSummary === 'string' ? run.titleSummary : typeof run?.title === 'string' ? run.title : undefined
  const where = [target.label, title ? `from task “${title}”` : undefined].filter(Boolean).join(' · ')
  return (
    <button type="button" data-slot="ask-asset-row" data-guessed={target.guessed || undefined} className={rowClass} onClick={onLook}>
      <FileTextIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="shrink-0 font-medium text-foreground">{target.file}</span>
      {where ? <span className="min-w-0 truncate text-soft-foreground">· {where}</span> : null}
      {target.guessed ? (
        <span
          data-slot="ask-asset-guessed"
          title="The question names no asset; this is the newest page of the task it is about."
          className="shrink-0 rounded-full border border-warning/40 px-1.5 text-micro text-warning"
        >
          guessed
        </span>
      ) : null}
      <span className="shrink-0 font-medium text-info">Look ↗</span>
    </button>
  )
}

function AskPrChangesRow({ number, task }: { number: number; task: AskTaskRef | undefined }) {
  const repoBase = useProjectRepoBase(task?.projectId)
  const content = (
    <>
      <FileTextIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="shrink-0 font-medium text-foreground">Changes in #{number}</span>
      <span className="shrink-0 font-medium text-info">Open ↗</span>
    </>
  )
  if (task) return <Link data-slot="ask-asset-row" to={`${taskRoute(task)}/changes`} className={rowClass}>{content}</Link>
  if (!repoBase) return null
  return <a data-slot="ask-asset-row" href={`${changeUrl(repoBase, number)}/files`} target="_blank" rel="noreferrer" className={rowClass}>{content}</a>
}

// The pane is about 40% of the viewport, clamped (`w-[clamp(360px,40vw,640px)]`, mirrored by the
// `[data-ask-pane-open]` rule in styles/index.css), so the page beside it keeps its desktop layout.

export interface AskAssetPaneProps {
  target: Extract<AskAssetTarget, { kind: 'asset' }>
  /** The option's place in the page: scrolled to and outlined. */
  anchor?: string | undefined
  phone: boolean
  /** "Question 1 of 2", on a card with several questions. */
  step?: string | undefined
  header: string
  options: ReadonlyArray<{ label: string; selected: boolean; view?: string | undefined }>
  disabled?: boolean
  onPick: (label: string, view: string | undefined) => void
  onClose: () => void
  /** The card: its scroller makes room for the pane on desktop. */
  cardRef?: RefObject<HTMLElement | null> | undefined
}

/**
 * The asset beside the card (desktop) or over it (phone), with the current question's options in
 * its footer, so the user picks while looking. The card's picks are the same state.
 */
export function AskAssetPane({ target, anchor, phone, step, header, options, disabled, onPick, onClose, cardRef }: AskAssetPaneProps) {
  const theme = useResolvedTheme()
  const run = useTaskRun(target.task).data
  const back = useRef<HTMLButtonElement>(null)
  // The phone sheet is modal, so focus moves in; closing either pane hands it back to Look/View.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const pane = back.current?.closest('[data-slot="ask-asset-pane"]') ?? null
    if (phone) back.current?.focus()
    return () => {
      // Only focus the pane held (or lost with it): a user who moved on, say to the reply box, stays there.
      const active = document.activeElement
      const lost = !active || active === document.body || Boolean(pane?.contains(active))
      if (lost && opener?.isConnected) opener.focus()
    }
  // The opener is whatever had focus when the pane opened, not when it re-rendered.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Beside, not over: the card's own scroller makes room for the pane. Never the body or the shell:
  // the shell measures its width to pick its phone layout, and a narrower shell went phone (#2924 smoke).
  useLayoutEffect(() => {
    if (phone) return
    const card = cardRef?.current
    const scroller = card?.closest<HTMLElement>('[data-slot="main"]')
    if (!card || !scroller) return
    // A centred column would re-centre in the narrower room and slide left, under the bare shell's
    // footer icons (#2924 smoke): hold its left edge, so only the pane's room narrows it.
    const place = () => {
      scroller.removeAttribute('data-ask-pane-open')
      scroller.style.removeProperty('--ask-pane-hold')
      // …and clear of the bare footer's icons, which a narrow window already puts under the reply box.
      const foot = document.querySelector('[data-slot="new-view-bare-foot"]')?.getBoundingClientRect().right
      const left = Math.max(card.getBoundingClientRect().left, foot === undefined ? 0 : foot + 8)
      scroller.setAttribute('data-ask-pane-open', '')
      let hold = 0
      for (let pass = 0; pass < 6; pass += 1) {
        const drift = left - card.getBoundingClientRect().left
        if (Math.abs(drift) < 1) break
        hold = Math.max(0, hold + drift)
        scroller.style.setProperty('--ask-pane-hold', `${Math.round(hold)}px`)
      }
    }
    place()
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('resize', place)
      scroller.removeAttribute('data-ask-pane-open')
      scroller.style.removeProperty('--ask-pane-hold')
    }
  }, [phone, cardRef])
  useEffect(() => {
    // Capture phase, so this Esc is claimed before the branch pane's own Esc closes the branch;
    // never while typing, never an Esc something else already handled, and never while a menu or
    // dialog opened over the pane (portaled after it) has the keyboard: that layer closes first.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || isEditableTarget(event.target)) return
      if (layerAbovePane()) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  const src = `${projectRunArtifactUrl(target.task.projectId, target.task.runId, target.file, anchor)}#theme=${theme}`
  const openHref = `${taskRoute(target.task)}/assets/${encodeURIComponent(target.file)}`
  const branch = typeof run?.branch === 'string' ? <span data-slot="ask-asset-branch" className="truncate rounded border border-border px-1.5 font-mono text-micro text-muted-foreground">{run.branch}</span> : null
  const chips = (
    <div className="flex flex-wrap gap-1.5">
      {options.map((option) => (
        <button
          key={option.label}
          type="button"
          data-slot="ask-asset-pick"
          aria-pressed={option.selected}
          disabled={disabled}
          onClick={() => onPick(option.label, option.view)}
          className={cn(
            'rounded-full border px-3 py-1 text-label outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 pointer-coarse:min-h-11',
            option.selected ? 'border-primary/60 bg-primary/[0.08] text-foreground' : 'border-border text-foreground hover:border-foreground/30',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
  const frame = (
    <iframe
      key={src}
      data-slot="ask-asset-frame"
      title={target.file}
      src={src}
      sandbox={ARTIFACT_IFRAME_SANDBOX}
      referrerPolicy="no-referrer"
      className="min-h-0 w-full flex-1 border-0 bg-background"
    />
  )
  const pane = phone ? (
    <div role="dialog" aria-modal="true" aria-label={target.file} data-slot="ask-asset-pane" data-phone="true"
      className="fixed inset-0 z-50 flex flex-col bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <div className="flex min-w-0 items-center gap-2 border-b border-border px-3 py-2 text-label">
        <button ref={back} type="button" data-slot="ask-asset-back" onClick={onClose} className="inline-flex min-h-11 items-center gap-1 font-medium text-info">
          <ArrowLeftIcon aria-hidden="true" className="size-4" />Question{step ? ` ${step.replace(/^Question /, '')}` : ''}
        </button>
        <span className="flex-1" />
        {branch}
        <Link to={openHref} data-slot="ask-asset-open" className="inline-flex min-h-11 shrink-0 items-center text-muted-foreground hover:text-foreground">Open ↗</Link>
      </div>
      {frame}
      <div data-slot="ask-asset-dock" className="flex flex-col gap-2 border-t border-border px-3 pt-2.5 pb-3 text-label text-muted-foreground">
        <span>{header} — pick while you look</span>
        {chips}
      </div>
    </div>
  ) : (
    <aside aria-label={target.file} data-slot="ask-asset-pane"
      className="fixed inset-y-0 right-0 z-40 flex w-[clamp(360px,40vw,640px)] flex-col border-l border-border bg-background shadow-2xl">
      <div className="flex min-w-0 items-center gap-2.5 border-b border-border px-3.5 py-2.5 text-label">
        <span className="min-w-0 truncate font-semibold text-foreground">{target.file}</span>
        {branch}
        <span className="flex-1" />
        <Link to={openHref} data-slot="ask-asset-open" className="shrink-0 text-muted-foreground hover:text-foreground">Open in branch ↗</Link>
        <button type="button" data-slot="ask-asset-close" aria-label="Close" onClick={onClose} className="rounded p-1 text-muted-foreground hover:text-foreground">
          <XIcon aria-hidden="true" className="size-4" />
        </button>
      </div>
      {frame}
      <div data-slot="ask-asset-dock" className="flex flex-wrap items-center gap-2 border-t border-border px-3.5 py-2.5 text-label text-muted-foreground">
        <span>{step ? `${step} · ` : ''}{header}:</span>
        {chips}
      </div>
    </aside>
  )
  return createPortal(pane, document.body)
}

const LAYER = '[role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"]'

/** A menu or dialog opened after the pane (a later portal), outside it. */
function layerAbovePane(): boolean {
  const pane = document.querySelector('[data-slot="ask-asset-pane"]')
  if (!pane) return false
  return [...document.querySelectorAll(LAYER)].some((layer) =>
    layer !== pane && !pane.contains(layer) && (pane.compareDocumentPosition(layer) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0)
}
