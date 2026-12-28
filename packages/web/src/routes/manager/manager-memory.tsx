import { PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link } from 'react-router'
import {
  MANAGER_MEMORY_LIMITS,
  managerMemoryKeySchema,
  managerMemoryKindSchema,
  type GoalSummary,
  type ManagerMemoryKind,
  type ManagerMemoryResponse,
  type ManagerSummary,
  type PutManagerMemoryInput,
} from '@open-mercato/cezar-api-client'
import { useGoalMemory, useGoalMemoryWrite, useGoals } from '@/api/goals'
import { useManagerMemory, useManagerMemoryWrite } from '@/api/managers'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

const KIND_LABEL: Record<ManagerMemoryKind, string> = {
  preference: 'Preference',
  feedback: 'Feedback',
  decision: 'Decision',
  pointer: 'Ongoing work',
}

interface Draft { key: string; kind: ManagerMemoryKind; text: string; why: string; isNew: boolean }

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '')

/** Radix refuses `''` as an item value, so workspace scope rides this sentinel. */
const WORKSPACE_SCOPE = '__workspace__'

function EntryForm({ draft, onChange, onCancel, onSave, saving, taken = [] }: {
  draft: Draft
  /** Keys already saved: a new entry under one would silently replace it. */
  taken?: string[]
  onChange: (draft: Draft) => void
  onCancel: () => void
  onSave: () => void
  saving: boolean
}) {
  const key = draft.isNew ? (draft.key || slug(draft.text)) : draft.key
  const keyValid = managerMemoryKeySchema.safeParse(key).success
  const keyTaken = draft.isNew && taken.includes(key)
  const valid = keyValid && !keyTaken && draft.text.trim().length > 0
  return (
    <form
      data-slot="manager-memory-form"
      className="flex flex-col gap-2 rounded-md border p-3"
      onSubmit={(event) => { event.preventDefault(); if (valid && !saving) onSave() }}
    >
      <div className="flex gap-2">
        <Select value={draft.kind} onValueChange={(kind) => onChange({ ...draft, kind: kind as ManagerMemoryKind })}>
          <SelectTrigger aria-label="Kind" className="w-32 shrink-0"><SelectValue /></SelectTrigger>
          <SelectContent>
            {managerMemoryKindSchema.options.map((kind) => <SelectItem key={kind} value={kind}>{KIND_LABEL[kind]}</SelectItem>)}
          </SelectContent>
        </Select>
        {draft.isNew ? (
          <Input
            aria-label="Key"
            placeholder={slug(draft.text) || 'key, e.g. full-prs-not-drafts'}
            value={draft.key}
            onChange={(event) => onChange({ ...draft, key: event.target.value })}
            className="min-w-0 flex-1 font-mono text-xs"
          />
        ) : <span className="flex-1 self-center truncate font-mono text-xs text-muted-foreground">{draft.key}</span>}
      </div>
      <Textarea
        aria-label="What to remember"
        placeholder="Open full PRs, not drafts"
        maxLength={MANAGER_MEMORY_LIMITS.text}
        value={draft.text}
        onChange={(event) => onChange({ ...draft, text: event.target.value })}
        rows={2}
      />
      <Input
        aria-label="Why (optional)"
        placeholder="Why (optional)"
        maxLength={MANAGER_MEMORY_LIMITS.why}
        value={draft.why}
        onChange={(event) => onChange({ ...draft, why: event.target.value })}
      />
      {draft.isNew && draft.key && !keyValid ? <p className="text-xs text-danger">Use lowercase letters, digits and dashes.</p> : null}
      {keyTaken ? <p className="text-xs text-danger">“{key}” is already saved: edit that entry instead.</p> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" disabled={!valid || saving}>Save</Button>
      </div>
    </form>
  )
}

function MemoryRules({ data, loading, error, saving = false, onWrite, goal = false }: {
  data?: ManagerMemoryResponse
  loading: boolean
  error?: Error | null
  saving?: boolean
  goal?: boolean
  onWrite?: (change: { key: string; input?: PutManagerMemoryInput }) => Promise<ManagerMemoryResponse>
}) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const save = async () => {
    if (!draft || !onWrite) return
    const key = draft.isNew ? (draft.key || slug(draft.text)) : draft.key
    const why = draft.why.trim()
    try {
      await onWrite({
        key,
        input: { kind: draft.kind, text: draft.text.trim(), ...(!draft.isNew || why ? { why } : {}), source: 'user' },
      })
      setDraft(null)
    } catch (error) {
      toast(errorMessage(error), { tone: 'danger' })
    }
  }
  const remove = (key: string) => void onWrite?.({ key }).catch((error) => toast(errorMessage(error), { tone: 'danger' }))
  const budget = data ? Math.min(1, Math.max(data.usedBytes / data.limits.bytes, data.entries.length / data.limits.entries)) : 0
  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3">
      {loading ? <p role="status" className="text-sm text-muted-foreground">Loading memory…</p> : null}
      {error ? <p role="alert" className="wrap-anywhere text-sm text-danger">{errorMessage(error)}</p> : null}
      {onWrite && data?.full ? (
        <div role="status" className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
          <p className="font-medium">{goal ? 'Goal memory full' : 'Manager memory full'}</p>
          <p className="text-muted-foreground">Shorten or delete a rule to make room.</p>
        </div>
      ) : null}
      {onWrite && data ? (
        <div className="flex flex-col gap-1">
          <p data-slot="manager-memory-budget" aria-live="polite" className="text-xs text-muted-foreground">
            {data.entries.length} of {data.limits.entries} entries · {data.usedBytes} of {data.limits.bytes} bytes
          </p>
          <div className="h-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
            <div className="h-full rounded-full bg-primary" style={{ width: `${budget * 100}%` }} />
          </div>
        </div>
      ) : null}
      <div className="-mx-1 flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain px-1 py-1">
        {data && data.entries.length === 0 && !draft ? (
          <p className="text-sm text-muted-foreground">
            {onWrite ? 'Nothing yet. Tell the manager “remember …”, or add an entry.' : 'Nothing shared yet.'}
          </p>
        ) : null}
        <ul className="divide-y divide-border">
          {data?.entries.map((entry) => draft && !draft.isNew && draft.key === entry.key ? (
            <li key={entry.key}>
              <EntryForm draft={draft} onChange={setDraft} onCancel={() => setDraft(null)} onSave={save} saving={saving} />
            </li>
          ) : (
            <li key={entry.key} data-slot="manager-memory-entry" className="flex items-start gap-1 py-2">
              <div className="flex min-w-0 flex-1 flex-col gap-1 wrap-anywhere py-0.5">
                <p className="text-sm">{entry.text}</p>
                {entry.why ? (
                  <details className="text-xs text-muted-foreground">
                    <summary className="w-fit cursor-pointer hover:text-foreground">Why</summary>
                    <p className="pt-1">{entry.why}</p>
                  </details>
                ) : null}
              </div>
              {onWrite ? (
                <>
                  <Button
                    type="button" variant="ghost" size="icon" aria-label={`Edit ${entry.key}`} disabled={saving}
                    onClick={() => setDraft({ key: entry.key, kind: entry.kind, text: entry.text, why: entry.why ?? '', isNew: false })}
                  >
                    <PencilIcon aria-hidden="true" />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" aria-label={`Delete ${entry.key}`} disabled={saving} onClick={() => remove(entry.key)}>
                    <Trash2Icon aria-hidden="true" />
                  </Button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
        {draft?.isNew ? (
          <EntryForm draft={draft} onChange={setDraft} onCancel={() => setDraft(null)} onSave={save} saving={saving} taken={data?.entries.map((entry) => entry.key)} />
        ) : onWrite && data && !draft ? (
          <Button type="button" variant="outline" size="sm" className="self-start" disabled={data.entries.length >= data.limits.entries || data.usedBytes >= data.limits.bytes} onClick={() => setDraft({ key: '', kind: 'preference', text: '', why: '', isNew: true })}>
            <PlusIcon aria-hidden="true" />
            Add
          </Button>
        ) : null}
      </div>
    </div>
  )
}

function WorkspaceMemoryRules({ managerId, open }: { managerId: string; open: boolean }) {
  const query = useManagerMemory(managerId, open, { staleTime: 0 })
  const write = useManagerMemoryWrite(managerId)
  return <MemoryRules data={query.data} loading={query.isPending} error={query.error} saving={write.isPending} onWrite={write.mutateAsync} />
}

function GoalMemoryRules({ managerId, goalId, open }: { managerId: string; goalId: string; open: boolean }) {
  const query = useGoalMemory(managerId, open ? goalId : undefined, { staleTime: 0 })
  const write = useGoalMemoryWrite(managerId, goalId)
  return <MemoryRules goal data={query.data} loading={query.isPending} error={query.error} saving={write.isPending} onWrite={write.mutateAsync} />
}

export function GoalMemoryDialog({ manager, goal, sharedMemoryHref, onClose, onCloseAutoFocus }: {
  manager: ManagerSummary
  goal: Pick<GoalSummary, 'id' | 'title' | 'status'>
  sharedMemoryHref: string
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
}) {
  const shared = useManagerMemory(manager.id, true, { staleTime: 0 })
  const titleRef = useRef<HTMLHeadingElement>(null)
  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose() }}>
      <SheetContent
        data-slot="manager-memory"
        className="grid w-full grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-0 border-l-0 bg-card sm:w-[560px] sm:max-w-[92vw] sm:border-l"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          titleRef.current?.focus({ preventScroll: true })
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <SheetHeader className="border-b px-4 py-4 sm:px-6">
          <SheetTitle ref={titleRef} tabIndex={-1} className="outline-none">Goal memory</SheetTitle>
          <SheetDescription className="wrap-anywhere">
            {goal.status === 'done'
              ? `Archived memory for ${goal.title}. Reopen the goal to use these rules again.`
              : `Rules for ${goal.title}.`}
          </SheetDescription>
        </SheetHeader>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6">
          <section aria-labelledby="goal-memory-own">
            <h3 id="goal-memory-own" className="font-semibold">What this goal remembers</h3>
            <p className="mt-1 mb-3 text-sm text-muted-foreground">Used only by this goal.</p>
            <GoalMemoryRules key={`${manager.id}/${goal.id}`} managerId={manager.id} goalId={goal.id} open />
          </section>
          <section aria-labelledby="goal-memory-shared" className="mt-4 border-t pt-4">
            <h3 id="goal-memory-shared" className="wrap-anywhere font-semibold">Shared with {manager.name}</h3>
            <p className="mt-1 mb-3 text-sm text-muted-foreground">Every goal in this workspace can use these rules.</p>
            <MemoryRules data={shared.data} loading={shared.isPending} error={shared.error} />
            <Button asChild size="sm" variant="outline" className="mt-2">
              <Link to={sharedMemoryHref} state={{ closeMemoryToPrevious: true }}>Manage shared memory</Link>
            </Button>
          </section>
        </div>
      </SheetContent>
    </Sheet>
  )
}

export function MemoryDialog({ manager, open, onOpenChange, onCloseAutoFocus }: {
  manager: ManagerSummary
  open: boolean
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus?: (event: Event) => void
}) {
  const [pickedGoal, setPickedGoal] = useState('')
  const goalsQuery = useGoals(open ? manager.id : undefined)
  const availableGoals = goalsQuery.data?.goals ?? []
  const selection = availableGoals.find(({ id }) => id === pickedGoal)
  const titleRef = useRef<HTMLHeadingElement>(null)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="manager-memory"
        className="grid max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)] p-4 sm:max-w-xl sm:p-6"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          titleRef.current?.focus({ preventScroll: true })
        }}
        {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
      >
        <DialogHeader className="pr-6 text-left">
          <DialogTitle ref={titleRef} tabIndex={-1} className="outline-none">Memory</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {selection
              ? selection.status === 'done'
                ? `Archived memory for ${selection.title}. Reopen the goal to use these rules again.`
                : `Rules for ${selection.title}.`
              : `Rules shared across ${manager.name}.`}
          </DialogDescription>
          {availableGoals.length > 0 ? (
            <div className="flex min-w-0 flex-col gap-1 text-xs font-medium">
              Memory scope
              <Select
                value={selection?.id ?? WORKSPACE_SCOPE}
                onValueChange={(value) => setPickedGoal(value === WORKSPACE_SCOPE ? '' : value)}
              >
                <SelectTrigger aria-label="Memory scope" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={WORKSPACE_SCOPE}>Workspace</SelectItem>
                  <SelectGroup>
                    <SelectLabel>Goals</SelectLabel>
                    {availableGoals.map(({ id, title, status }) => (
                      <SelectItem key={id} value={id}>{title}{status === 'done' ? ' (done)' : ''}</SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {goalsQuery.isError ? <p role="alert" className="text-xs text-danger">Goals unavailable.</p> : null}
        </DialogHeader>
        {selection
          ? <GoalMemoryRules key={`${manager.id}/${selection.id}`} managerId={manager.id} goalId={selection.id} open={open} />
          : <WorkspaceMemoryRules key={manager.id} managerId={manager.id} open={open} />}
      </DialogContent>
    </Dialog>
  )
}
