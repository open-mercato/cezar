import { useEffect, useState } from 'react'

import { ApiError, getRunFile } from '@/api/client'
import { useSaveRunFile } from '@/api/queries'
import { CodeEditor } from '@/components/code-editor'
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
import { langForPath } from '@/lib/highlighter'

import { formatFileSize } from './worktree-files'

/** "Discard your unsaved changes?" — the design-system dialog, not a native confirm(). */
export function DiscardChangesDialog({
  open,
  onConfirm,
  onCancel,
}: {
  open: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next) onCancel() }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard your unsaved changes?</AlertDialogTitle>
          <AlertDialogDescription>The edits to this file have not been saved.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction
            data-variant="destructive"
            className={buttonVariants({ variant: 'destructive' })}
            onClick={onConfirm}
          >
            Discard
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/**
 * Edit mode of the Files preview (#530, spec 2026-07-20-worktree-file-editing). The server decides
 * `editable`; this pane only seeds a `CodeEditor` with the file's text and its `hash`, and saves
 * with that hash as `baseHash`. A stale base (the agent wrote the file meanwhile) is a 409 that
 * leaves the typed text in place — Reload (discard mine) or Copy my version, never auto-resolved.
 */
export function FileEditPane({
  runId,
  path,
  content,
  hash,
  onClose,
  onDirtyChange,
}: {
  runId: string
  path: string
  content: string
  hash: string
  /** Leave edit mode (after a save, or Cancel). */
  onClose: () => void
  onDirtyChange?: (dirty: boolean) => void
}) {
  const [draft, setDraft] = useState(content)
  const [base, setBase] = useState<{ content: string; hash: string }>({ content, hash })
  const [problem, setProblem] = useState<{ kind: 'conflict' | 'error'; message: string } | null>(null)
  const save = useSaveRunFile(runId)
  const dirty = draft !== base.content
  const [confirmingCancel, setConfirmingCancel] = useState(false)
  const tooBig = new TextEncoder().encode(draft).length > 512_000

  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])
  // A dirty editor must survive a stray reload/close.
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const submit = () => {
    setProblem(null)
    save.mutate(
      { path, content: draft, baseHash: base.hash },
      {
        onSuccess: () => onClose(),
        onError: (error) => {
          const message = error instanceof Error ? error.message : String(error)
          const stale = error instanceof ApiError && error.status === 409 && /changed on disk/.test(message)
          setProblem({ kind: stale ? 'conflict' : 'error', message })
        },
      },
    )
  }

  const reload = async () => {
    try {
      const fresh = await getRunFile(runId, path)
      if (fresh.type !== 'file' || fresh.content === undefined || fresh.hash === undefined || fresh.editable !== true) {
        setProblem({ kind: 'error', message: 'The file can no longer be edited.' })
        return
      }
      setBase({ content: fresh.content, hash: fresh.hash })
      setDraft(fresh.content)
      setProblem(null)
    } catch (error) {
      setProblem({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
    }
  }

  const cancel = () => {
    if (dirty) setConfirmingCancel(true)
    else onClose()
  }

  return (
    <div data-slot="file-edit-pane" className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center gap-2 text-label text-soft-foreground">
        <span data-slot="file-edit-note">
          {dirty ? 'Unsaved changes — ' : ''}saving writes the worktree file; nothing is committed.
        </span>
        <span className="ml-auto tabular-nums">{formatFileSize(new TextEncoder().encode(draft).length)}</span>
        <Button size="sm" variant="ghost" onClick={cancel} disabled={save.isPending}>
          Cancel
        </Button>
        <Button size="sm" onClick={submit} disabled={!dirty || save.isPending || tooBig}>
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
      </div>
      {tooBig ? (
        <p role="alert" className="text-label text-danger">
          Over the 512 kB editing limit — shorten the file to save it.
        </p>
      ) : null}
      {problem ? (
        <div
          role="alert"
          data-slot="file-edit-problem"
          data-kind={problem.kind}
          className="flex flex-wrap items-center gap-2 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-label"
        >
          <span className="min-w-0 flex-1">{problem.message}</span>
          {problem.kind === 'conflict' ? (
            <>
              <Button size="xs" variant="outline" onClick={() => void reload()}>
                Reload
              </Button>
              <Button size="xs" variant="outline" onClick={() => void navigator.clipboard?.writeText(draft)}>
                Copy my version
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
      <DiscardChangesDialog
        open={confirmingCancel}
        onConfirm={() => {
          setConfirmingCancel(false)
          onClose()
        }}
        onCancel={() => setConfirmingCancel(false)}
      />
      <CodeEditor
        value={draft}
        onChange={setDraft}
        language={langForPath(path) ?? 'plaintext'}
        aria-label={`Edit ${path}`}
        className="min-h-48"
      />
    </div>
  )
}
