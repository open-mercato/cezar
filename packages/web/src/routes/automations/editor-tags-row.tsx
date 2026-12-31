import { RUN_TAGS_MAX, type AutomationTaskTag, type RunTag } from '@open-mercato/cezar-api-client'
import { useActiveProjectId, useTaskTags } from '@/api/task-tags'
import { AddTagButton, TaskTagChip, TaskTagPicker, type TagRowState } from '@/components/task-tag-picker'
import { resolveAutomationTags } from '@/lib/task-tags'

/** The task tags every launched run gets (spec 2026-11-23-automation-task-tags). */
export function EditorTagsRow({ tags, onChange }: { tags: AutomationTaskTag[]; onChange: (tags: AutomationTaskTag[]) => void }) {
  const projectId = useActiveProjectId()
  const registry = useTaskTags()
  const resolved = resolveAutomationTags(tags, registry.data, projectId)
  // Until the registry loads (or when it fails), no tag can be called missing.
  const shown = registry.data ? resolved : resolved.map((tag) => ({ ...tag, snapshot: false }))
  const missing = shown.filter((tag) => tag.snapshot).length
  const stateOf = (id: string): TagRowState => (shown.some((tag) => tag.id === id && !tag.snapshot) ? 'checked' : 'empty')
  const removeAt = (index: number) => onChange(tags.filter((_, i) => i !== index))
  const toggle = (tag: RunTag, add: boolean) => {
    if (!add) {
      onChange(tags.filter((_, i) => shown[i]?.id !== tag.id))
      return
    }
    if (shown.some((t) => t.id === tag.id && !t.snapshot)) return
    onChange([...tags, { id: tag.id, name: tag.name }])
  }
  return (
    <div data-slot="editor-tags" className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-label text-muted-foreground">Tag each run</span>
        {shown.map((tag, index) => (
          <TaskTagChip key={`${tag.id}-${index}`} tag={tag} onRemove={() => removeAt(index)} />
        ))}
        <TaskTagPicker projectId={projectId} stateOf={stateOf} onToggle={toggle}>
          <AddTagButton compact={shown.length > 0} disabled={tags.length >= RUN_TAGS_MAX} />
        </TaskTagPicker>
      </div>
      {missing > 0 ? (
        <p data-slot="editor-tags-missing" className="m-0 text-label text-muted-foreground">
          {/* Deleted, or from another project's template; saving creates it by name (spec 2026-11-23-automation-task-tags, decisions 2 and 4). */}
          {missing === 1
            ? "A gray tag doesn't exist in this project; runs start without it. Saving creates it unless you remove it here."
            : "Gray tags don't exist in this project; runs start without them. Saving creates them unless you remove them here."}
        </p>
      ) : null}
    </div>
  )
}
