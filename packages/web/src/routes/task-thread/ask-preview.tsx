import { ChevronDownIcon, ExternalLinkIcon, PencilIcon } from 'lucide-react'
import { type ReactNode, useId, useState } from 'react'
import { Link } from 'react-router'

import { previewItemIds, type QuestionPreview } from '@open-mercato/cezar-api-client'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { taskPath } from '@/routes/manager/manager-session-card'

import { REVISE_ALL, hasReviseNotes } from './publish-revise'

/** Notes asking the drafting task to change single drafts (or all of them) before anything posts. */
export interface PreviewRevise {
  notes: Readonly<Record<string, string>>
  onNote: (id: string, text: string) => void
  onSend: () => void
  sending: boolean
}

/**
 * What a publishing question would publish, shown before the user picks: the review's one-line
 * finding, the recommended state and why, the exact body, and each draft item with file:line, its
 * text, severity and the hunk it sits on. Items are kept by default; a skipped one is left out of
 * the answer's `Post items:` line, so only the kept subset is posted.
 *
 * `collapsible` (a phone): the drafts fold under the question behind "Show N drafts", the kept
 * count stays in sight, and the ticks live with the caller so folding never resets them.
 */
export function AskPreview({ preview, kept, onToggle, disabled, collapsible = false, revise, header }: {
  preview: QuestionPreview
  kept: ReadonlySet<string>
  onToggle: (id: string) => void
  disabled: boolean
  collapsible?: boolean
  /** Revise single drafts or the whole set (a publishing card whose drafting task can be asked). */
  revise?: PreviewRevise | undefined
  /** Sits under the title: the "v1 · v2" switch, the Revising… line. */
  header?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const ids = previewItemIds(preview)
  const items = preview.items ?? []
  const keptCount = ids.filter((id) => kept.has(id)).length
  const disclosure = collapsible ? (
    <button
      type="button"
      data-slot="ask-preview-toggle"
      aria-expanded={open}
      onClick={() => setOpen((value) => !value)}
      className="flex w-full items-center gap-2 text-left text-label pointer-coarse:min-h-11"
    >
      <ChevronDownIcon aria-hidden="true" className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />
      <span className="font-semibold text-foreground">
        {open ? 'Hide drafts' : items.length > 0 ? `Show ${items.length} ${items.length === 1 ? 'draft' : 'drafts'}` : 'Show the draft'}
      </span>
      {items.length > 0 ? <span data-slot="ask-preview-kept" className="ml-auto shrink-0 text-soft-foreground">{keptCount} of {items.length} kept</span> : null}
    </button>
  ) : null
  if (collapsible && !open) {
    return (
      <section data-slot="ask-preview" data-collapsed="true" aria-label="What would be posted" className="mt-3 rounded-md border border-border bg-card px-3 py-1.5">
        {disclosure}
      </section>
    )
  }
  const report = preview.report?.split('/')
  const links = [
    ...(preview.prUrl ? [{ label: 'PR diff', href: `${preview.prUrl.replace(/\/+$/, '')}/files`, external: true }] : []),
    ...(report?.length === 2 ? [{ label: 'Review report', href: `${taskPath(report[0]!, report[1]!)}/chat`, external: false }] : []),
    ...(preview.links ?? []).map((link) => ({ label: link.label, href: link.url, external: true })),
  ]
  return (
    <section data-slot="ask-preview" data-collapsed={collapsible ? 'false' : undefined} aria-label="What would be posted" className={cn('flex flex-col gap-2 rounded-md border border-border bg-card px-3 py-2.5 text-label', collapsible ? 'mt-3 pt-1.5' : 'mb-3')}>
      {disclosure}
      <p className="flex flex-wrap items-baseline gap-x-2 text-soft-foreground">
        <span className="font-semibold text-foreground">What would be posted</span>
        {items.length > 0 ? (
          <span data-slot="ask-preview-count">{keptCount === items.length ? `${items.length} ${items.length === 1 ? 'comment' : 'comments'}` : `${keptCount} of ${items.length} comments kept`}</span>
        ) : null}
      </p>
      {header}
      {preview.summary ? <p data-slot="ask-preview-summary" className="break-words text-foreground">{preview.summary}</p> : null}
      {preview.recommendation ? (
        <p data-slot="ask-preview-recommendation" className="break-words text-muted-foreground">
          <span className="font-medium text-foreground">Recommended{preview.recommendation.state ? `: ${STATE_LABEL[preview.recommendation.state]}` : ''}</span>
          {' — '}{preview.recommendation.reason}
        </p>
      ) : null}
      {links.length > 0 ? (
        <p data-slot="ask-preview-links" className="flex flex-wrap gap-x-3 gap-y-1">
          {links.map((link, index) => link.external ? (
            <a key={index} href={link.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4">
              {link.label}<ExternalLinkIcon aria-hidden="true" className="size-3" />
            </a>
          ) : (
            <Link key={index} to={link.href} className="font-medium text-foreground underline underline-offset-4">{link.label}</Link>
          ))}
        </p>
      ) : null}
      {preview.body ? (
        <pre data-slot="ask-preview-body" className="max-h-64 overflow-auto rounded bg-muted px-2 py-1.5 font-sans whitespace-pre-wrap break-words text-foreground">{preview.body}</pre>
      ) : null}
      {items.length > 0 ? (
        <ol data-slot="ask-preview-items" className="flex flex-col gap-2">
          {items.map((item, index) => (
            <PreviewItem key={ids[index]} id={ids[index]!} item={item} kept={kept.has(ids[index]!)} disabled={disabled} onToggle={onToggle} revise={revise} />
          ))}
        </ol>
      ) : null}
      {revise && items.length > 0 ? <ReviseAll revise={revise} /> : null}
    </section>
  )
}

const STATE_LABEL = { comment: 'Comment', approve: 'Approve', 'request-changes': 'Request changes' } as const

/** A note field opened by its own quiet button; the text lives with the caller so a fold keeps it. */
function ReviseNote({ id, revise, label, placeholder, slot }: { id: string; revise: PreviewRevise; label: string; placeholder: string; slot: string }) {
  return (
    <Textarea
      rows={2}
      data-slot={slot}
      aria-label={label}
      placeholder={placeholder}
      value={revise.notes[id] ?? ''}
      onChange={(event) => revise.onNote(id, event.target.value)}
      className="min-h-14 text-label"
    />
  )
}

/** "Revise all", and the one Send that carries every note at once. */
function ReviseAll({ revise }: { revise: PreviewRevise }) {
  const [open, setOpen] = useState(() => (revise.notes[REVISE_ALL] ?? '') !== '')
  const ready = hasReviseNotes(revise.notes)
  const count = Object.entries(revise.notes).filter(([, note]) => note.trim() !== '').length
  return (
    <div data-slot="ask-preview-revise" className="flex flex-col gap-2">
      {open ? <ReviseNote id={REVISE_ALL} revise={revise} slot="ask-preview-revise-all-note" label="A revision note for all drafts" placeholder="What should change across all drafts?" /> : null}
      <div className="flex flex-wrap items-center gap-2">
        {open ? null : (
          <Button type="button" size="sm" variant="ghost" data-slot="ask-preview-revise-all" className="text-muted-foreground" onClick={() => setOpen(true)}>
            <PencilIcon aria-hidden="true" />Revise all
          </Button>
        )}
        {ready ? (
          <Button type="button" size="sm" variant="outline" data-slot="ask-preview-revise-send" disabled={revise.sending} onClick={revise.onSend}>
            {revise.sending ? 'Sending…' : `Ask for a revision${count > 1 ? ` (${count} notes)` : ''}`}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

function PreviewItem({ id, item, kept, disabled, onToggle, revise }: {
  id: string
  item: NonNullable<QuestionPreview['items']>[number]
  kept: boolean
  disabled: boolean
  onToggle: (id: string) => void
  revise?: PreviewRevise | undefined
}) {
  const [revising, setRevising] = useState(() => (revise?.notes[id] ?? '') !== '')
  const label = useId()
  const where = item.file ? `${item.file}${item.line ? `:${item.line}` : ''}` : undefined
  return (
    <li data-slot="ask-preview-item" data-item={id} data-kept={kept} className={cn('flex flex-col gap-1 rounded border border-border px-2.5 py-2', !kept && 'opacity-60')}>
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-1.5 font-medium text-foreground pointer-coarse:min-h-11">
          <input
            type="checkbox"
            checked={kept}
            disabled={disabled}
            aria-describedby={label}
            data-slot="ask-preview-keep"
            onChange={() => onToggle(id)}
            className="size-4 accent-primary"
          />
          {kept ? 'Post' : 'Skip'}
        </label>
        {where ? <code id={label} data-slot="ask-preview-where" className="min-w-0 break-all text-micro">{where}</code> : <span id={label} className="sr-only">Item {id}</span>}
        {item.severity ? <span data-slot="ask-preview-severity" className="rounded-full bg-muted px-2 py-px text-micro font-semibold text-foreground">{item.severity}</span> : null}
        {revise ? (
          <button
            type="button"
            data-slot="ask-preview-revise-item"
            aria-expanded={revising}
            aria-label={`Revise item ${id}`}
            onClick={() => setRevising((value) => !value)}
            className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-micro font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11"
          >
            <PencilIcon aria-hidden="true" className="size-3" />Revise
          </button>
        ) : null}
      </div>
      <p data-slot="ask-preview-text" className={cn('break-words whitespace-pre-wrap text-foreground', !kept && 'line-through')}>{item.body}</p>
      {item.hunk ? (
        <details data-slot="ask-preview-hunk">
          <summary className="cursor-pointer text-muted-foreground">Diff hunk</summary>
          <pre className="mt-1 max-h-60 overflow-auto rounded bg-muted px-2 py-1.5 text-micro">{item.hunk}</pre>
        </details>
      ) : null}
      {revise && revising ? <ReviseNote id={id} revise={revise} slot="ask-preview-revise-note" label={`What should change in item ${id}`} placeholder="What should change in this comment?" /> : null}
    </li>
  )
}
