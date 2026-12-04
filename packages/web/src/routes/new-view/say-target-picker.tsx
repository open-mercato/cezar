import type { SayTarget } from '@open-mercato/cezar-api-client'
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'

import { cn } from '@/lib/utils'

import { flatSayPicker, sameSayTarget, type SayPickerEntry, type SayPickerGroup } from './say-target'

/**
 * Arrow keys move, Enter picks, for the filter field and for the composer while an `@word` drives
 * the picker. True when the key was used.
 */
export function sayPickerKey(event: Pick<KeyboardEvent, 'key' | 'preventDefault'>, entries: readonly SayPickerEntry[], index: number, onIndex: (index: number) => void, onPick: (entry: SayPickerEntry) => void): boolean {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const last = entries.length - 1
    onIndex(event.key === 'ArrowDown' ? Math.min(last, index + 1) : Math.max(0, index - 1))
    return true
  }
  if (event.key === 'Enter' && entries[index]) {
    event.preventDefault()
    onPick(entries[index])
    return true
  }
  return false
}

/** Prototype `.picker`: a filter field (when opened by click) over workspaces and their goals. */
export function SayTargetPicker({ groups, current, index, query, filter, avatarOf, onIndex, onQuery, onPick, className }: {
  groups: readonly SayPickerGroup[]
  current: SayTarget | null
  index: number
  query: string
  /** Opened by click: it has its own filter field. Opened by `@`: the composer's text filters it. */
  filter: boolean
  avatarOf?: ((workspaceId: string) => ReactNode) | undefined
  onIndex: (index: number) => void
  onQuery: (query: string) => void
  onPick: (entry: SayPickerEntry) => void
  className?: string | undefined
}) {
  const entries = flatSayPicker(groups)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current?.querySelector('[data-active]')?.scrollIntoView?.({ block: 'nearest' })
  }, [index])
  let i = 0
  return (
    <div
      data-slot="say-picker"
      className={cn('absolute z-10 flex max-h-[360px] w-[340px] flex-col overflow-hidden rounded-[10px] border border-border bg-card shadow-modal', className)}
    >
      {filter ? (
        <input
          autoFocus
          value={query}
          onChange={(event) => { onQuery(event.target.value); onIndex(0) }}
          onKeyDown={(event) => { sayPickerKey(event, entries, index, onIndex, onPick) }}
          placeholder="Workspace or goal…"
          aria-label="Filter destinations"
          className="h-9 border-b border-border bg-transparent px-3 text-ui outline-none placeholder:text-soft-foreground"
        />
      ) : null}
      <div ref={list} role="listbox" aria-label="Choose where it goes" className="overflow-y-auto p-1">
        {groups.length === 0 ? <p className="m-0 px-2.5 py-2 text-ui text-soft-foreground">No match.</p> : null}
        {groups.map((group) => (
          <div key={group.workspace.id} role="group" aria-label={group.workspace.name}>
            <div className="flex items-center gap-1.5 px-2 pt-2 pb-[3px] text-[11.5px] text-soft-foreground">
              {avatarOf?.(group.workspace.id)}
              <span className="truncate">{group.workspace.name}</span>
              {group.workspace.paused ? <span>· paused</span> : null}
            </div>
            {group.entries.map((entry) => {
              const at = i++
              const cur = sameSayTarget(entry.target, current)
              return (
                <button
                  key={`${entry.target.workspaceId}:${entry.target.goalId ?? ''}`}
                  type="button"
                  role="option"
                  aria-selected={at === index}
                  data-active={at === index ? '' : undefined}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => onIndex(at)}
                  onClick={() => onPick(entry)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-[7px] py-1.5 pr-2 pl-3.5 text-left text-ui text-muted-foreground outline-none',
                    at === index && 'bg-muted text-foreground',
                    cur && 'font-medium text-foreground',
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                  <span className="shrink-0 text-meta text-soft-foreground">{entry.hint}</span>
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
