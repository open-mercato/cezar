import { BotIcon, ChevronDownIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import type { ToolStatus } from '@open-mercato/cezar-api-client'
import { cn } from '@/lib/utils'

import { activeSubagent, subagentActivityText, subagentCounts, type SubagentSummary } from './subagent-dock'

/**
 * The Agents dock (spec `.ai/specs/2026-07-20-grouped-subagent-display.md` §"Agents dock",
 * issue #474; mockup `assets/grouped-subagent-display/mockup-01-agents-dock.png`): the current
 * fan-out's sub-agents, pinned above the composer as a sibling of the plan dock.
 *
 * It answers the one question the transcript cannot — *what is running right now* — because
 * task cards sit at their stream position and scroll away while their agents still work.
 * Collapsed it is "Agents · 1/3 — Reviewing store layer…"; expanded it is one row per agent.
 *
 * Unlike the plan dock, this does NOT hide anything from the thread: sub-agent cards stay
 * where they streamed (spec Q4). The plan is state, an agent's output is transcript.
 *
 * The caller keys this component by run id, so the collapse default re-derives per task.
 */

/** Collapse memory per run id — the plan dock's module-level map pattern, same reasoning:
 *  the choice survives route changes for the session without inventing server persistence. */
const openByRun = new Map<string, boolean>()

/** Collapsed by default (redesign): the slim one-line head already answers "what's running now?"
 *  — `Agents · 1/3 — Reviewing store layer…` — so the dock stays out of the thread's way until
 *  the reader wants the per-agent breakdown. Their explicit expand is remembered per run. */
const DEFAULT_OPEN = false

export function AgentsDock({
  runId,
  agents,
  onSelect,
}: {
  runId: string
  agents: SubagentSummary[]
  /** Phase 2: opens the drill-down sheet. Absent ⇒ rows are static display. */
  onSelect?: (id: string) => void
}) {
  const [open, setOpen] = useState(() => openByRun.get(runId) ?? DEFAULT_OPEN)
  const allSettled = agents.every((agent) => agent.status !== 'pending' && agent.status !== 'running')
  const wasSettled = useRef(allSettled)
  // Completion is a transition, not an initial-state rule: opening a historical run that is
  // already settled must respect its remembered choice. Once an active fan-out settles, reclaim
  // the transcript space, while the unchanged toggle still lets the reader reopen it manually.
  useEffect(() => {
    if (!wasSettled.current && allSettled) {
      setOpen((value) => {
        if (!value) return value
        openByRun.set(runId, false)
        return false
      })
    }
    wasSettled.current = allSettled
  }, [allSettled, runId])

  // No fan-out to show — the overwhelming majority of runs never mount this at all.
  if (agents.length === 0) return null

  const { done, total } = subagentCounts(agents)
  const active = activeSubagent(agents)
  const toggle = () =>
    setOpen((value) => {
      openByRun.set(runId, !value)
      return !value
    })

  return (
    <section
      data-slot="agents-dock"
      data-state={open ? 'open' : 'collapsed'}
      className={cn(
        'min-w-0 overflow-hidden rounded-lg border border-border bg-card shadow-xs',
        open ? 'flex min-h-[4.5rem] flex-col' : 'shrink-0',
      )}
    >
      {/* The mockup's `.grad-edge` — the brand gradient as a hairline top edge. */}
      <div aria-hidden data-slot="grad-edge" className="h-[3px]" style={{ background: 'var(--grad)' }} />
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className={cn('flex w-full shrink-0 items-center gap-2 px-3.5 text-left text-ui', open ? 'pt-2 pb-1.5' : 'py-2')}
      >
        <BotIcon aria-hidden className="size-3.5 shrink-0 text-soft-foreground" />
        <span className="shrink-0 font-semibold">Agents</span>
        <span data-slot="agents-count" className="shrink-0 text-muted-foreground tabular-nums">
          · {done}/{total}
        </span>
        {!open && active !== undefined ? (
          <span data-slot="agents-current" className="min-w-0 truncate text-muted-foreground">
            — {subagentActivityText(active)}
          </span>
        ) : null}
        <ChevronDownIcon
          aria-hidden
          className={cn('ml-auto size-3.5 shrink-0 text-soft-foreground transition-transform', !open && 'rotate-180')}
        />
      </button>
      {open ? (
        // Capped with its own scroll: a 20-agent fan-out otherwise pushes the toggle above it out of view.
        <ul
          data-slot="agents-list"
          className="flex max-h-[min(40dvh,320px)] min-h-0 flex-col gap-[7px] overflow-y-auto overscroll-contain px-3.5 pb-3"
        >
          {agents.map((agent) => (
            <AgentRow key={agent.id} agent={agent} onSelect={onSelect} />
          ))}
        </ul>
      ) : null}
    </section>
  )
}

/** Rows keep stream order and never re-sort on completion — a finishing agent must not make
 *  the row the user is reading jump somewhere else (spec §Edge Cases). */
function AgentRow({ agent, onSelect }: { agent: SubagentSummary; onSelect?: (id: string) => void }) {
  const body = (
    <>
      <AgentIcon status={agent.status} stalled={agent.stalled === true} />
      <span className="min-w-0 shrink truncate font-medium">{agent.title}</span>
      {agent.agentType !== undefined ? (
        <span
          data-slot="agent-type"
          className="shrink-0 rounded-full bg-muted px-2 py-0.5 eyebrow text-muted-foreground"
        >
          {agent.agentType}
        </span>
      ) : null}
      <span data-slot="agent-activity" className="min-w-0 flex-1 truncate text-muted-foreground">
        {subagentActivityText(agent)}
      </span>
      <span data-slot="agent-tools" className="shrink-0 text-muted-foreground tabular-nums">
        {agent.toolCalls} {agent.toolCalls === 1 ? 'tool' : 'tools'}
      </span>
    </>
  )

  return (
    <li data-slot="agent-item" data-status={agent.status} className="min-w-0 text-ui">
      {onSelect ? (
        <button
          type="button"
          onClick={() => onSelect(agent.id)}
          aria-haspopup="dialog"
          className="flex min-h-5 w-full min-w-0 items-center gap-2.5 rounded-sm text-left hover:bg-muted/50"
        >
          {body}
        </button>
      ) : (
        <div className="flex min-h-5 min-w-0 items-center gap-2.5">{body}</div>
      )}
    </li>
  )
}

/**
 * The plan dock's glyph language, so the two docks read as one system: a pulsing half-disc
 * while working, a ✓ when done, a ✕ when not. Status is never color-only — the shapes differ,
 * which is what makes the dock legible to a color-blind reader (spec §Accessibility).
 */
function AgentIcon({ status, stalled = false }: { status: ToolStatus; stalled?: boolean }) {
  // The run ended while this agent was still in flight: it never finished and never will.
  // Shown as an interrupted ring — NOT the pulsing "working" glyph (it is not working) and not
  // a ✓ (it did not succeed). The status itself is left untouched; only the reading changes.
  if (stalled) {
    return (
      <svg
        aria-hidden
        data-slot="agent-glyph"
        data-stalled="true"
        className="size-[15px] shrink-0 text-soft-foreground"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray="3 2.5"
      >
        <circle cx="12" cy="12" r="8.5" />
      </svg>
    )
  }
  if (status === 'completed') {
    return (
      <svg
        aria-hidden
        data-slot="agent-glyph"
        className="size-[15px] shrink-0 text-success"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="12" cy="12" r="9" opacity=".35" />
        <path d="m8.5 12.2 2.4 2.4 4.6-5" />
      </svg>
    )
  }
  if (status === 'failed' || status === 'declined') {
    return (
      <svg
        aria-hidden
        data-slot="agent-glyph"
        className="size-[15px] shrink-0 text-danger"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      >
        <circle cx="12" cy="12" r="9" opacity=".35" />
        <path d="m9 9 6 6M15 9l-6 6" />
      </svg>
    )
  }
  return (
    <svg
      aria-hidden
      data-slot="agent-glyph"
      className="size-[15px] shrink-0 animate-pulse motion-reduce:animate-none"
      viewBox="0 0 24 24"
      fill="none"
    >
      {/* Violet, pulsing: the accent means cezar is working (status grammar) — amber is parked. */}
      <circle className="stroke-violet" cx="12" cy="12" r="8.5" strokeWidth="2" />
      <path className="fill-violet" d="M12 3.5 A8.5 8.5 0 0 1 12 20.5 Z" />
    </svg>
  )
}
