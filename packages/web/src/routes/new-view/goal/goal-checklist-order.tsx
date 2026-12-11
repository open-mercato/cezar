import { closestCenter, DndContext, type ClientRect, type CollisionDetection, KeyboardSensor, PointerSensor, pointerWithin, useSensor, useSensors } from '@dnd-kit/core'
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon } from 'lucide-react'
import { useId, useRef, useState, type ReactNode } from 'react'
import { goalChecklistDueState, sortGoalChecklistItems, type GoalChecklistFinalRole } from '@open-mercato/cezar-api-client'

import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

import { useReorderGoalChecklist } from './goal-data'

type OpenRow = { id: string; title: string; finalRole?: GoalChecklistFinalRole | undefined; routine?: { due?: string | undefined } | undefined }

/** The viewer's own calendar day, `YYYY-MM-DD`. */
export function localDay(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

/** Overdue, then due today, ahead of the rest; a row the user placed keeps its place (item-ebb93d). */
export function dueFirst<T extends OpenRow>(items: readonly T[], order: readonly string[] | undefined, today = localDay()): T[] {
  const placed = new Set(order)
  const rank = (item: T) => {
    if (placed.has(item.id)) return 2
    const state = goalChecklistDueState(item.routine?.due, today)
    return state === 'overdue' ? 0 : state === 'today' ? 1 : 2
  }
  const urgent = items.filter((item) => rank(item) < 2)
    .sort((a, b) => rank(a) - rank(b) || a.routine!.due!.localeCompare(b.routine!.due!))
  return [...urgent, ...items.filter((item) => rank(item) === 2)]
}

/** The desktop grip overlays this much of the gutter left of the rows (`-left-3`). */
export const CHECKLIST_GRIP_GUTTER = 12

/**
 * A straight drag on the overlaid grip leaves every row's box, so a pointer still over the
 * list or its grip gutter falls back to the nearest row. Anywhere else it hits nothing and
 * the release cancels, as before. A keyboard drag has no pointer and keeps the nearest row.
 */
export function checklistCollision(listRect: () => ClientRect | null | undefined): CollisionDetection {
  return (args) => {
    const pointer = args.pointerCoordinates
    if (!pointer) return closestCenter(args)
    const within = pointerWithin(args)
    if (within.length) return within
    const list = listRect()
    if (!list) return []
    const inside = pointer.x >= list.left - CHECKLIST_GRIP_GUTTER && pointer.x <= list.right && pointer.y >= list.top && pointer.y <= list.bottom
    return inside ? closestCenter(args) : []
  }
}

export function useGoalChecklistOrder<T extends OpenRow>(
  managerId: string,
  goalId: string,
  rows: readonly T[],
  savedOrder?: readonly string[],
) {
  const write = useReorderGoalChecklist(managerId, goalId)
  const writing = useRef(false)
  const [announcement, setAnnouncement] = useState('')
  const pendingOrder = write.isPending ? write.variables.order : undefined
  const pendingIds = pendingOrder && new Set(pendingOrder)
  // A concurrent add can arrive with a saved placement the earlier drag didn't include.
  const order = pendingIds && rows.every((row) => pendingIds.has(row.id)) ? pendingOrder : savedOrder
  const items = dueFirst(sortGoalChecklistItems(rows, order), order)
  const ids = items.map((item) => item.id)

  async function move(id: string, to: number) {
    const from = ids.indexOf(id)
    const item = items[from]
    if (writing.current || !item || to < 0 || to >= ids.length || from === to) return
    writing.current = true
    setAnnouncement('')
    try {
      const { goal } = await write.mutateAsync({ order: arrayMove(ids, from, to) })
      const position = sortGoalChecklistItems(items, goal.checklistOrder).findIndex((row) => row.id === id)
      setAnnouncement(position === from ? 'Checklist order refreshed.' : `${item.title} moved to position ${position + 1} of ${ids.length}.`)
    } catch {
      // The mutation error is rendered below the list and the detail is refetched on settle.
    } finally {
      writing.current = false
    }
  }

  return { items, ids, move, pending: write.isPending, announcement, error: write.error }
}

/** The open list hands each row its reorder control; the row decides where it sits. */
export function GoalChecklistOrderList<T extends OpenRow>({ managerId, goalId, items, savedOrder, className, touch = false, reordering = false, isRunning, renderRow }: {
  managerId: string
  goalId: string
  items: readonly T[]
  savedOrder?: readonly string[] | undefined
  className?: string | undefined
  touch?: boolean
  reordering?: boolean
  isRunning: (item: T) => boolean
  renderRow: (item: T, control: ReactNode, running: boolean) => ReactNode
}) {
  const order = useGoalChecklistOrder(managerId, goalId, items, savedOrder)
  const id = useId()
  const listRef = useRef<HTMLDivElement>(null)
  // Measured once when a drag starts, not on every pointer move.
  const listRect = useRef<ClientRect | null>(null)
  const [collision] = useState(() => checklistCollision(() => listRect.current))
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const canReorder = order.ids.length > 1 && (!touch || reordering)

  return (
    <DndContext
      id={id}
      sensors={sensors}
      collisionDetection={collision}
      onDragStart={() => { listRect.current = listRef.current?.getBoundingClientRect() ?? null }}
      onDragCancel={() => { listRect.current = null }}
      onDragEnd={({ active, over }) => {
        listRect.current = null
        if (over) void order.move(String(active.id), order.ids.indexOf(String(over.id)))
      }}
    >
      <SortableContext items={order.ids} strategy={verticalListSortingStrategy}>
        <div ref={listRef} className={className} data-slot="whats-left-open">
          {order.items.map((item, index) => (
            <SortableChecklistRow key={item.id} item={item} index={index} count={order.ids.length} pending={order.pending} touch={touch} canReorder={canReorder} running={isRunning(item)} move={order.move} renderRow={renderRow} />
          ))}
        </div>
      </SortableContext>
      <output className={order.error ? 'block px-2 text-label text-destructive' : 'sr-only'} aria-live="polite" aria-atomic="true">
        {order.error ? `Could not reorder checklist. ${order.error.message}` : order.announcement}
      </output>
    </DndContext>
  )
}

function SortableChecklistRow<T extends OpenRow>({ item, index, count, pending, touch, canReorder, running, move, renderRow }: {
  item: T
  index: number
  count: number
  pending: boolean
  touch: boolean
  canReorder: boolean
  running: boolean
  move: (id: string, index: number) => Promise<void>
  renderRow: (item: T, control: ReactNode, running: boolean) => ReactNode
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const { active, attributes, listeners, setActivatorNodeRef, setNodeRef, transform, transition, isDragging, isSorting } = useSortable({
    id: item.id,
    disabled: pending || !canReorder,
    // Default layout animation keeps a compositor layer after a drag. A later title
    // update (task prompt → PR title) then paints the old string on top of the new one.
    animateLayoutChanges: () => false,
  })
  const dragging = isSorting || isDragging
  const reorderHint = touch ? 'Drag to reorder or tap for options' : 'Drag to reorder or press ↑ / ↓'
  const handle = (
    <Button
      ref={setActivatorNodeRef}
      {...attributes}
      {...listeners}
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={`Reorder ${item.title}`}
      aria-keyshortcuts={touch ? 'Space Enter' : 'Space ArrowUp ArrowDown'}
      title={reorderHint}
      className="size-full cursor-grab focus-visible:ring-inset touch-none text-muted-foreground opacity-[var(--checklist-grip-opacity,1)] transition-opacity [pointer-events:var(--checklist-grip-events,auto)] active:cursor-grabbing"
      data-slot="goal-checklist-order-handle"
      onClick={touch ? () => setMenuOpen((open) => !open) : undefined}
      onKeyDown={(event) => {
        if (event.code === 'Space') {
          listeners?.onKeyDown?.(event)
          event.preventDefault()
          return
        }
        if (active) {
          // The keyboard sensor handles drag keys on the document, including keys Radix uses to open the menu.
          if (touch && (event.key === 'ArrowDown' || event.key === 'Enter')) event.preventDefault()
          return
        }
        if (touch) return
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        event.preventDefault()
        void move(item.id, index + (event.key === 'ArrowUp' ? -1 : 1))
      }}
    >
      <GripVerticalIcon aria-hidden="true" className="size-4" />
    </Button>
  )
  const control = !canReorder ? undefined : touch ? (
    <DropdownMenu modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger asChild onPointerDown={(event) => {
        // A tap opens the menu on click, leaving pointerdown available to start a drag.
        if (event.button !== 0 || event.ctrlKey) return
        event.preventDefault()
        event.currentTarget.focus({ preventScroll: true })
      }}>
        {handle}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem disabled={pending || index === 0} onSelect={() => void move(item.id, index - 1)}>
          <ArrowUpIcon aria-hidden="true" /> Move up
        </DropdownMenuItem>
        <DropdownMenuItem disabled={pending || index === count - 1} onSelect={() => void move(item.id, index + 1)}>
          <ArrowDownIcon aria-hidden="true" /> Move down
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : handle
  return (
    <div
      ref={setNodeRef}
      data-slot="goal-checklist-sortable-row"
      data-checklist-dragging={isDragging || undefined}
      // Idle rows must not keep a transform: identity translate3d still promotes a layer
      // that can retain the previous title after React updates the span.
      style={dragging ? { transform: CSS.Transform.toString(transform), transition } : undefined}
      className={isDragging ? 'relative z-10 rounded-lg bg-background shadow-md' : undefined}
    >
      {renderRow(item, control, running)}
    </div>
  )
}
