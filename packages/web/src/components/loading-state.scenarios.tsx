import { z } from 'zod'

import { defineScenarios } from '../../design/types'
import { ChatSkeleton, LinesSkeleton, ListSkeleton, LoadingState, RowsSkeleton, ScreenLoading, SettingsSkeleton, TreeSkeleton } from './loading-state'

const dataSchema = z.object({
  shape: z.enum(['list', 'rows', 'lines', 'chat', 'settings', 'tree', 'spinner', 'screen']),
  /** Rows, lines or cards, where the shape takes a count. */
  count: z.number().int().min(1).max(12),
  /** The reveal delay; 0 shows the placeholder at once. A longer one holds the space invisible. */
  delayMs: z.number().int().nonnegative(),
})
type Data = z.infer<typeof dataSchema>

function Shape({ data }: { data: Data }) {
  switch (data.shape) {
    case 'list': return <ListSkeleton rows={data.count} />
    case 'rows': return <RowsSkeleton rows={data.count} />
    case 'lines': return <LinesSkeleton lines={data.count} />
    case 'chat': return <ChatSkeleton />
    case 'settings': return <SettingsSkeleton cards={data.count} />
    case 'tree': return <TreeSkeleton rows={data.count} />
    default: return null
  }
}

export default defineScenarios<Data>({
  component: 'LoadingState',
  tags: ['empty-state', 'list', 'status'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  // A loading region is all this component ever shows.
  primaryStateIsEmptyOrError: true,
  controls: {
    schema: dataSchema,
    render: (data) =>
      data.shape === 'screen' ? (
        <div className="flex h-64"><ScreenLoading label="Loading the task…" /></div>
      ) : (
        <LoadingState label="Loading…" delayMs={data.delayMs} className="block">
          {data.shape === 'spinner' ? undefined : <Shape data={data} />}
        </LoadingState>
      ),
  },
  scenarios: [
    { id: 'list-skeleton', label: 'List (managers, conversations)', group: 'Skeletons', data: { shape: 'list', count: 4, delayMs: 0 } },
    { id: 'rows-skeleton', label: 'Rows (settings list, picker)', group: 'Skeletons', data: { shape: 'rows', count: 3, delayMs: 0 } },
    { id: 'lines-skeleton', label: 'Paragraph lines', group: 'Skeletons', data: { shape: 'lines', count: 4, delayMs: 0 } },
    { id: 'chat-skeleton', label: 'Conversation', group: 'Skeletons', data: { shape: 'chat', count: 1, delayMs: 0 } },
    { id: 'settings-skeleton', label: 'Settings page', group: 'Skeletons', data: { shape: 'settings', count: 2, delayMs: 0 } },
    { id: 'tree-skeleton', label: 'File tree', group: 'Skeletons', data: { shape: 'tree', count: 3, delayMs: 0 } },
    { id: 'spinner', label: 'Default spinner', group: 'Spinners', data: { shape: 'spinner', count: 1, delayMs: 0 } },
    { id: 'screen', label: 'Full-height screen wait', group: 'Spinners', data: { shape: 'screen', count: 1, delayMs: 0 } },
  ],
})
