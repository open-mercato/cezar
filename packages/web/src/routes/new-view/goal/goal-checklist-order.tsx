import { closestCenter, DndContext, KeyboardSensor, PointerSensor, pointerWithin, useSensor, useSensors } from '@dnd-kit/core'
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon } from 'lucide-react'
import { useId, useRef, useState, type ReactNode } from 'react'
import { sortGoalChecklistItems, type GoalChecklistFinalRole } from '@open-mercato/cezar-api-client'

import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

import { useNewViewPhone } from '../new-view-shell'
import { useReorderGoalChecklist } from './goal-data'

type OpenRow = { id: string; title: string; finalRole?: GoalChecklistFinalRole | undefined }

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
  const items = sortGoalChecklistItems(rows, pendingIds && rows.every((row) => pendingIds.has(row.id)) ? pendingOrder : savedOrder)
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

/** Use for the open list only. renderRow puts the control alongside the row's checkbox or actions. */
export function GoalChecklistOrderList<T extends OpenRow>({ managerId, goalId, items, savedOrder, className, renderRow }: {
  managerId: string
  goalId: string
  items: readonly T[]
  savedOrder?: readonly string[] | undefined
  className?: string | undefined
  renderRow: (item: T, control?: ReactNode) => ReactNode
}) {
  const order = useGoalChecklistOrder(managerId, goalId, items, savedOrder)
  const id = useId()
  const phone = useNewViewPhone()
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  return (
    <DndContext
      id={id}
      sensors={sensors}
      collisionDetection={(args) => args.pointerCoordinates ? pointerWithin(args) : closestCenter(args)}
      onDragEnd={({ active, over }) => {
        if (over) void order.move(String(active.id), order.ids.indexOf(String(over.id)))
      }}
    >
      <SortableContext items={order.ids} strategy={verticalListSortingStrategy}>
        <div className={className} data-slot="whats-left-open">
          {order.items.map((item, index) => (
            <SortableChecklistRow key={item.id} item={item} index={index} count={order.ids.length} pending={order.pending} phone={phone} move={order.move} renderRow={renderRow} />
          ))}
        </div>
      </SortableContext>
      <output className={order.error ? 'block px-2 text-label text-destructive' : 'sr-only'} aria-live="polite" aria-atomic="true">
        {order.error ? `Could not reorder checklist. ${order.error.message}` : order.announcement}
      </output>
    </DndContext>
  )
}

function SortableChecklistRow<T extends OpenRow>({ item, index, count, pending, phone, move, renderRow }: {
  item: T
  index: number
  count: number
  pending: boolean
  phone: boolean
  move: (id: string, index: number) => Promise<void>
  renderRow: (item: T, control?: ReactNode) => ReactNode
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const { active, attributes, listeners, setActivatorNodeRef, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
    disabled: pending || count < 2,
  })
  const handle = (
    <Button
      ref={setActivatorNodeRef}
      {...attributes}
      {...listeners}
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={`Reorder ${item.title}`}
      aria-keyshortcuts={phone ? 'Space Enter' : 'Space ArrowUp ArrowDown'}
      title={phone ? 'Drag to reorder or tap for options' : 'Drag to reorder or press ↑ / ↓'}
      className="relative z-10 size-[var(--checklist-grip-size,30px)] cursor-grab touch-none text-muted-foreground active:cursor-grabbing"
      data-slot="goal-checklist-order-handle"
      onClick={phone ? () => setMenuOpen((open) => !open) : undefined}
      onKeyDown={(event) => {
        if (event.code === 'Space') {
          listeners?.onKeyDown?.(event)
          event.preventDefault()
          return
        }
        if (active) {
          // The keyboard sensor handles drag keys on the document, including keys Radix uses to open the menu.
          if (phone && (event.key === 'ArrowDown' || event.key === 'Enter')) event.preventDefault()
          return
        }
        if (phone) return
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        event.preventDefault()
        void move(item.id, index + (event.key === 'ArrowUp' ? -1 : 1))
      }}
    >
      <GripVerticalIcon aria-hidden="true" />
    </Button>
  )
  const control = count < 2 ? undefined : phone ? (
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
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={isDragging ? 'relative z-10 rounded-lg bg-background shadow-md' : undefined}
    >
      {renderRow(item, control)}
    </div>
  )
}
