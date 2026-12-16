import { useQuery } from '@tanstack/react-query'
import {
  CopyIcon,
  EyeIcon,
  EllipsisIcon,
  ListXIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PowerIcon,
  ScrollTextIcon,
  TerminalIcon,
  Trash2Icon,
} from 'lucide-react'
import { useState, type SyntheticEvent } from 'react'
import { queryScope, type AutomationListEntry, type AutomationWork } from '@open-mercato/cezar-api-client'

import { getAutomationScript } from '@/api/client'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button, buttonVariants } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { useNavigate } from '@/lib/project-router'

import { hasPendingWork, PendingWorkDialog } from './pending-work-dialog'
import { ScriptReview, scriptReviewBlocked, scriptReviewOf } from './script-review'
import type { AutomationActions } from './use-automations'

/**
 * The actions cell of one list row (spec 2026-09-14-automations-redesign § UI/UX 1, column 9):
 * Run now · Pause|Enable · More (Edit · View log · Duplicate · Copy as CLI · Delete). Every
 * click in here stops at the cell — the row itself opens the editor, and a pause must never
 * also navigate. The menu and the confirm are portaled, so they stop propagation on their own
 * content too: React bubbles synthetic events through portals to the row.
 *
 * The icon buttons wear the one `Tooltip` instead of a native `title` (redesign 2026-11); the
 * `aria-label` stays their accessible name.
 */
export function RowActions({ automation, actions }: { automation: AutomationListEntry; actions: AutomationActions }) {
  const navigate = useNavigate()
  const [confirming, setConfirming] = useState(false)
  const [reviewing, setReviewing] = useState(false)
  // #1980: a pause discloses the queued and running work it leaves behind before it lands.
  const [work, setWork] = useState<{ work: AutomationWork; pausing: boolean }>()
  const togglePause = async () => {
    if (!automation.enabled) {
      if (automation.prepare) setReviewing(true)
      else await actions.toggleEnabled(automation)
      return
    }
    const pending = await actions.loadWork(automation)
    // A failed read (already toasted) never blocks the pause — pausing is the safe direction.
    if (pending && hasPendingWork(pending)) setWork({ work: pending, pausing: true })
    else await actions.toggleEnabled(automation)
  }
  const showPending = async () => {
    const pending = await actions.loadWork(automation)
    if (pending) setWork({ work: pending, pausing: false })
  }
  const confirmPending = async (cancelQueued: boolean) => {
    const pausing = work?.pausing ?? false
    setWork(undefined)
    if (pausing) await actions.toggleEnabled(automation)
    if (cancelQueued) await actions.cancelQueued(automation)
  }
  const stop = (event: SyntheticEvent) => event.stopPropagation()
  const editorPath = `/automations/${encodeURIComponent(automation.id)}`
  const pauseLabel = automation.enabled ? 'Pause' : automation.prepare ? 'Review script' : 'Enable'

  return (
    <span data-slot="row-actions" className="inline-flex gap-0.5" onClick={stop}>
      {automation.kind !== 'schedule' ? (
        <IconTooltip label="Preview matches">
          <Button variant="ghost" size="icon-sm" aria-label="Preview matches" disabled={actions.busy} onClick={() => void actions.preview(automation)}>
            <EyeIcon className="size-[13px]" />
          </Button>
        </IconTooltip>
      ) : null}
      <IconTooltip label="Run now">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Run now"
          disabled={actions.busy}
          onClick={() => void actions.runNow(automation)}
        >
          <PlayIcon className="size-[13px]" />
        </Button>
      </IconTooltip>
      <IconTooltip label={pauseLabel}>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={pauseLabel}
          disabled={actions.busy}
          onClick={() => void togglePause()}
        >
          {automation.enabled ? <PauseIcon className="size-[13px]" /> : <PowerIcon className="size-[13px]" />}
        </Button>
      </IconTooltip>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="More">
            <EllipsisIcon className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-[200px]" onClick={stop}>
          <DropdownMenuItem onSelect={() => navigate(editorPath)}>
            <PencilIcon />
            Edit
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => navigate(`${editorPath}/log`)}>
            <ScrollTextIcon />
            View log
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void actions.duplicate(automation)}>
            <CopyIcon />
            Duplicate
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void actions.copyCli(automation)}>
            <TerminalIcon />
            Copy as CLI
          </DropdownMenuItem>
          {!automation.enabled ? (
            <DropdownMenuItem onSelect={() => void showPending()}>
              <ListXIcon />
              Pending tasks…
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => setConfirming(true)}>
            <Trash2Icon />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <PendingWorkDialog
        automation={automation}
        work={work?.work}
        pausing={work?.pausing ?? false}
        onOpenChange={(open) => { if (!open) setWork(undefined) }}
        onConfirm={(cancelQueued) => void confirmPending(cancelQueued)}
      />
      {reviewing && automation.prepare && !automation.enabled ? <ApproveScriptDialog automation={automation} actions={actions} onClose={() => setReviewing(false)} /> : null}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent onClick={stop}>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{automation.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              The automation is deleted and cannot be undone. Tasks it already launched and its execution log stay.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              data-variant="destructive"
              className={buttonVariants({ variant: 'destructive' })}
              onClick={() => void actions.remove(automation)}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </span>
  )
}

function ApproveScriptDialog({ automation, actions, onClose }: { automation: AutomationListEntry; actions: AutomationActions; onClose: () => void }) {
  const projectId = queryScope()
  const [error, setError] = useState<string>()
  const files = useQuery({
    queryKey: ['classic-script-review', projectId, automation.id, automation.revision],
    queryFn: () => getAutomationScript(automation.id, projectId),
    refetchOnMount: 'always',
  })
  // A project of a routine across projects that could not be read: approval waits, as in the routine sheet.
  const blocked = scriptReviewBlocked(files.data?.projects)
  const approve = async () => {
    if (!files.isSuccess || files.isFetching || actions.busy || blocked) return
    setError(undefined)
    try {
      await actions.toggleEnabled(automation, scriptReviewOf(automation.revision, files.data.files, files.data.projects))
      onClose()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
      void files.refetch()
    }
  }
  return (
    <AlertDialog open onOpenChange={open => { if (!open) onClose() }}>
      <AlertDialogContent className="max-h-[90dvh] overflow-y-auto" onClick={event => event.stopPropagation()}>
        <AlertDialogHeader>
          <AlertDialogTitle>Enable “{automation.name}”?</AlertDialogTitle>
          <AlertDialogDescription>Review the saved command and its repository files before enabling.</AlertDialogDescription>
        </AlertDialogHeader>
        {files.data && automation.prepare ? <ScriptReview command={automation.prepare.run} files={files.data.files} {...(files.data.projects ? { projects: files.data.projects } : {})} /> : null}
        {files.isPending ? <p className="text-meta text-muted-foreground">Reading repository files…</p> : null}
        {files.isError ? <p role="alert" className="text-meta text-danger">{files.error.message} <button type="button" className="underline" onClick={() => void files.refetch()}>Reload files</button></p> : null}
        {error ? <p role="alert" className="text-meta text-danger">{error}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button type="button" disabled={!files.isSuccess || files.isFetching || actions.busy || Boolean(blocked)} onClick={() => void approve()}>Approve script</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
